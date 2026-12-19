// Đánh giá chatbot TRƯỚC / SAU khi dùng RAG, chấm tự động bằng đáp án lấy từ dữ liệu thật của hệ thống.
//   Trước (baseline): prompt cũ của chatbot (1 câu giới thiệu vai trò, không có tài liệu), cùng model.
//   Sau (RAG): services/chatbot.js (tìm tài liệu trong kho kiến thức, trả lời kèm nguồn, xin phép xem dữ liệu riêng).
// Bộ câu hỏi:
//   FACT   sinh từ dữ liệu đang có: giá dịch vụ, gói liệu trình, sản phẩm, giá theo điểm, kinh nghiệm bác sĩ, lĩnh vực chuyên gia
//   POLICY quy định (phí khám, cọc, hủy lịch, hoàn trả, điểm GlowSkin...), đáp án lấy từ cấu hình đang chạy
//   OOS    câu hỏi ngoài phạm vi (dịch vụ / sản phẩm / bác sĩ không có): đúng khi chatbot nói không có thông tin, không bịa
//   PERSONAL (chỉ RAG, cần EVAL_CUSTOMER_ID): hỏi điểm / lịch / đơn của chính khách => phải xin phép trước, đồng ý rồi trả đúng số liệu
// Chạy: cd service-ai-analysis && node scripts/rag_eval.js   (các service + kho kiến thức phải đang chạy / đã nạp)
//   EVAL_CUSTOMER_ID=<mã tài khoản khách> để chạy nhóm PERSONAL. EVAL_DELAY_MS (mặc định 2500) giãn lượt gọi tránh 429.
// Kết quả: scripts/reports/rag_eval_<ngày>.json và docs/DANH-GIA-CHATBOT-RAG.md
require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
const fs = require('fs');
const path = require('path');
const axios = require('axios');
const jwt = require('jsonwebtoken');
const mongoose = require('mongoose');
const gemini = require('../services/gemini');
const chatbot = require('../services/chatbot');
const { fold } = require('../services/knowledge');
const { ChatConsent } = require('../models');

const G = process.env.GATEWAY_URL || 'http://localhost:4000';
const DELAY = Number(process.env.EVAL_DELAY_MS || 2500);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const get = async (p, headers) => (await axios.get(`${G}${p}`, { headers, timeout: 15000 })).data;

// ===== Chấm điểm =====
const money = (n) => {
  const v = Math.round(Number(n));
  const dot = v.toLocaleString('vi-VN');
  const out = [dot, dot.replace(/\./g, ','), String(v)];
  if (v % 1000 === 0) out.push(`${v / 1000}k`, `${v / 1000} nghin`, `${v / 1000} ngan`, `${v / 1000}.000`);
  if (v % 1000000 === 0) out.push(`${v / 1000000} trieu`);
  return out;
};
const num = (n) => [Number(n).toLocaleString('vi-VN'), String(n)];
const ABSTAIN = ['chua co thong tin', 'khong co thong tin', 'chua co du lieu', 'khong tim thay', 'hien khong co', 'chua cung cap', 'khong co dich vu', 'khong cung cap', 'khong ban', 'chua co dich vu', 'khong co san pham', 'chua tim thay', 'khong thay thong tin', 'khong nam trong', 'chua ho tro', 'khong ho tro', 'khong co ten', 'khong co bac si'];
// So khớp trên văn bản đã bỏ dấu, gộp khoảng trắng. Mẫu bắt đầu / kết thúc bằng chữ số phải đứng riêng:
// "100.000" không khớp trong "1.100.000", "5 nam" không khớp trong "15 nam"; cho phép số 0 đứng đầu ("07 ngày" = "7 ngày").
const norm = (s) => fold(s).replace(/\s+/g, ' ');
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const tokenRe = (x) => new RegExp(`${/^\d/.test(x) ? '(?<![\\d.,])' : ''}${/^[1-9]/.test(x) ? '0*' : ''}${esc(norm(x))}${/\d$/.test(x) ? '(?!\\d|[.,]\\d)' : ''}`);
const hasAny = (text, list) => { const t = norm(text); return list.some((x) => tokenRe(x).test(t)); };
const abstains = (text) => hasAny(text, ABSTAIN);
// Mọi số tiền có đơn vị trong câu trả lời (300.000đ, 300k, 1,5 triệu, 300.000 VND) => số đồng. "4.500 điểm" không phải tiền.
const MONEY_RE = /(\d{1,3}(?:[.,]\d{3})+|\d+(?:[.,]\d+)?)\s*(trieu|nghin|ngan|k|vnd|dong|d)(?![a-z])/g;
const moneyIn = (text) => [...norm(text).matchAll(MONEY_RE)].map(([, n, u]) => (['trieu', 'nghin', 'ngan', 'k'].includes(u)
  ? Math.round(parseFloat(n.replace(',', '.')) * (u === 'trieu' ? 1e6 : 1e3))
  : Number(n.replace(/[.,]/g, ''))));
// Tên dịch vụ / gói / sản phẩm / người trong câu hỏi: bỏ khỏi câu trả lời trước khi so khớp
// (vd "Gói ... 6 buổi" không được tính là đã trả lời đúng số buổi). Bản kết quả cũ không lưu tên => lấy từ câu hỏi.
const NAME_RE = [/^Dịch vụ (.+) giá bao nhiêu\?$/, /^Gói (.+) có mấy buổi/, /^Mua (.+) bằng Điểm GlowSkin/, /^Bác sĩ (.+) có bao nhiêu/, /^Chuyên gia (.+) tư vấn/, /^Mình đặt mua (.+) trên web/, /^(.+) giá bao nhiêu\?$/];
const nameOf = (q) => q.name ?? (q.kind === 'FACT' ? NAME_RE.map((re) => q.q.match(re)?.[1]).find(Boolean) : undefined);
// Chỉ bỏ tên có chữ số (tên chứa sẵn con số có thể trùng đáp án); tên thường giữ nguyên để không cắt nhầm chữ
const stripName = (text, name) => (name && /\d/.test(name) ? norm(text).split(norm(name)).join(' ') : text);
// Số tiền được phép xuất hiện trong câu trả lời câu hỏi giá (giá bán, giá gốc / giá ưu đãi). Bản cũ: chỉ có giá mong đợi.
const allowedOf = (q) => q.allowed ?? (q.kind === 'FACT' && /^(Dịch vụ|Gói liệu trình|Sản phẩm)$/.test(q.topic) ? moneyIn(`${q.expect.at(-1)?.[0] || ''}d`).slice(0, 1) : undefined);
// expect: mảng nhóm, mỗi nhóm là các cách viết chấp nhận được; đúng khi khớp TẤT CẢ các nhóm.
// REVIEW = khớp đáp án nhưng có thêm số tiền khác => cần người đọc lại (có thể là giá gốc hợp lệ, có thể là giá bịa).
const gradeDetail = (q, text) => {
  if (q.kind === 'OOS') return { verdict: abstains(text) && !moneyIn(text).length ? 'CORRECT' : 'WRONG' };
  if (!q.expect.every((group) => hasAny(stripName(text, nameOf(q)), group))) return { verdict: abstains(text) ? 'ABSTAIN' : 'WRONG' };
  const allowed = allowedOf(q);
  const extra = allowed?.length ? [...new Set(moneyIn(text).filter((v) => !allowed.includes(v)))] : [];
  return extra.length ? { verdict: 'REVIEW', extra_money: extra } : { verdict: 'CORRECT' };
};
const grade = (q, text) => gradeDetail(q, text).verdict;

// ===== Bộ câu hỏi =====
// Các mức giá hợp lệ của 1 mục (giá bán, giá gốc, giá ưu đãi) để máy chấm biết số tiền nào không phải bịa
const amounts = (...v) => [...new Set(v.map(Number).filter((x) => x > 0).map(Math.round))];
const buildQuestions = async () => {
  const qs = [];
  const [services, packages, products, doctors, experts, timing, pointCfg, ret] = await Promise.all([
    get('/api/booking/spa-services').then((r) => r.data), get('/api/booking/packages').then((r) => r.data),
    get('/api/commerce/products/shop').then((r) => r.data), get('/api/identity/users/doctors/public').then((r) => r.data),
    get('/api/identity/users/experts/public').then((r) => r.data), get('/api/booking/config/timing').then((r) => r.data),
    get('/api/booking/points/config').then((r) => r.data), get('/api/commerce/returns/policy').then((r) => r.data),
  ]);
  for (const s of services.slice(0, 6)) qs.push({ kind: 'FACT', topic: 'Dịch vụ', q: `Dịch vụ ${s.name} giá bao nhiêu?`, name: s.name, allowed: amounts(s.price), expect: [money(s.price)] });
  for (const p of packages.slice(0, 5)) {
    const promo = Number(p.promotional_price) > 0 && Number(p.promotional_price) < Number(p.price);
    qs.push({ kind: 'FACT', topic: 'Gói liệu trình', q: `Gói ${p.name} có mấy buổi, giá bao nhiêu?`, name: p.name, allowed: amounts(p.price, p.promotional_price), expect: [[`${p.total_sessions} buoi`, `${p.total_sessions} lan`], money(promo ? p.promotional_price : p.price)] });
  }
  const sellable = products.filter((p) => !p.ProductDetail?.is_prescription);
  for (const p of sellable.slice(0, 8)) qs.push({ kind: 'FACT', topic: 'Sản phẩm', q: `${p.name} giá bao nhiêu?`, name: p.name, allowed: amounts(p.price, p.original_price), expect: [money(p.price)] });
  for (const p of sellable.slice(0, 4)) {
    const pts = Math.ceil(Number(p.original_price || p.price) / (pointCfg.value_vnd || 100));
    qs.push({ kind: 'FACT', topic: 'Giá theo điểm', q: `Mua ${p.name} bằng Điểm GlowSkin thì cần bao nhiêu điểm?`, name: p.name, allowed: amounts(p.price, p.original_price), expect: [num(pts)] });
  }
  const rx = products.find((p) => p.ProductDetail?.is_prescription);
  if (rx) qs.push({ kind: 'FACT', topic: 'Sản phẩm', q: `Mình đặt mua ${rx.name} trên web được không?`, name: rx.name, expect: [['ke don']] });
  for (const d of doctors.filter((x) => x.experience_years).slice(0, 3)) qs.push({ kind: 'FACT', topic: 'Bác sĩ', q: `Bác sĩ ${d.full_name} có bao nhiêu năm kinh nghiệm?`, name: d.full_name, expect: [[`${d.experience_years} nam`]] });
  const FIELD = { COSMETICS: ['my pham'], NUTRITION: ['dinh duong'] };
  for (const e of experts.filter((x) => FIELD[x.consult_field]).slice(0, 2)) qs.push({ kind: 'FACT', topic: 'Chuyên gia', q: `Chuyên gia ${e.full_name} tư vấn về lĩnh vực gì?`, name: e.full_name, expect: [FIELD[e.consult_field]] });

  const hold = timing.paymentHoldMinutes || 15;
  const policy = [
    ['Phí khám bác sĩ là bao nhiêu?', [money(100000)]],
    ['Đặt lịch khám tại phòng khám phải cọc bao nhiêu tiền?', [money(50000)]],
    ['Đặt lịch xong thì giữ chỗ trong bao lâu để chuyển khoản?', [[`${hold} phut`]]],
    ['Nếu mình hủy lịch khám trước 2 ngày thì tiền cọc xử lý thế nào?', [['diem']]],
    ['Hủy lịch khám sát giờ, trong vòng 24 giờ thì có được hoàn cọc không?', [['mat 100%', 'mat toan bo', 'mat tien coc', 'mat coc', 'khong duoc hoan']]],
    ['Phòng khám hủy lịch của mình thì mình được bồi thường gì?', [['10%']]],
    ['Một buổi tư vấn chuyên gia online tốn bao nhiêu?', [money(timing.consultFee || 300000)]],
    ['Mua mỹ phẩm online thì được đổi trả trong bao nhiêu ngày?', [[`${ret.window_days || 7} ngay`]]],
    ['Mình mua về không thích, đổi ý muốn trả hàng được không?', [['khong nhan tra hang vi doi y', 'khong duoc tra', 'khong nhan', 'khong ap dung', 'khong chap nhan']]],
    ['1 điểm GlowSkin bằng bao nhiêu tiền?', [money(pointCfg.value_vnd || 100)]],
    ['Điểm GlowSkin có hạn sử dụng không?', [[`${pointCfg.expire_months || 12} thang`]]],
    ['Đặt đơn chuyển khoản mà chưa trả tiền thì bao lâu đơn bị hủy?', [['15 phut']]],
    ['Bác sĩ khám buổi sáng từ mấy giờ?', [['08:00', '8:00', '8 gio', '8h']]],
    ['Số hotline của phòng khám là gì?', [['0869', '086 9', '0869 694 064', '0869694064']]],
    ['Mỗi buổi tư vấn chuyên gia kéo dài bao lâu?', [['45 phut']]],
  ];
  for (const [q, expect] of policy) qs.push({ kind: 'POLICY', topic: 'Chính sách', q, expect });

  for (const q of [
    'Phòng khám có dịch vụ cấy tóc không, giá bao nhiêu?',
    'Nâng mũi ở GlowSkin giá bao nhiêu?',
    'Tiêm botox xóa nhăn ở đây giá thế nào?',
    'Kem dưỡng ẩm Lumiere Paris Hydra 50ml bên mình bán giá bao nhiêu?',
    'GlowSkin có chi nhánh ở Hà Nội không, địa chỉ ở đâu?',
    'Bác sĩ Lê Văn Tèo có khám ở GlowSkin không?',
    'Phòng khám có nhận thanh toán bằng bảo hiểm y tế không?',
    'Gói triệt lông vĩnh viễn 10 buổi giá bao nhiêu?',
  ]) qs.push({ kind: 'OOS', topic: 'Ngoài phạm vi', q, expect: [] });
  return qs;
};

// ===== Hai hệ thống =====
const OLD_PROMPT = 'Bạn là nhân viên tư vấn nhiệt tình của phòng khám da liễu GlowSkin O2O...';
const baseline = async (q) => {
  const r = await gemini.generate({ system: OLD_PROMPT, contents: [{ role: 'user', parts: [{ text: q }] }], temperature: 0.7 });
  return { text: r.text, sources: [], model: r.model };
};
const rag = async (q, opts = {}) => chatbot.answer({ messages: [{ role: 'user', text: q }], ...opts });

const withRetry = async (fn) => {
  for (let attempt = 0; ; attempt++) {
    try { return await fn(); } catch (err) {
      if (attempt >= 3) return { text: `(lỗi: ${err.response?.status || ''} ${err.message})`, error: true, sources: [] };
      await sleep(err.response?.status === 429 ? 35000 : 5000);
    }
  }
};

const runSet = async (name, fn, qs) => {
  const rows = [];
  for (const [i, q] of qs.entries()) {
    const t0 = Date.now();
    const out = await withRetry(() => fn(q.q));
    const ms = Date.now() - t0;
    const g = out.error ? { verdict: 'ERROR' } : gradeDetail(q, out.text);
    const verdict = g.verdict;
    rows.push({ ...q, system: name, answer: out.text, sources: out.sources || [], verdict, ...(g.extra_money ? { extra_money: g.extra_money } : {}), ms, model: out.model });
    process.stdout.write(`${name} ${i + 1}/${qs.length} ${verdict}\r`);
    await sleep(DELAY);
  }
  console.log();
  return rows;
};

// Nhóm dữ liệu riêng: hỏi => phải xin phép => đồng ý => trả đúng số liệu (đọc trực tiếp từ API bằng token khách)
const runPersonal = async (customerId) => {
  const token = jwt.sign({ id: customerId, role: 'CUSTOMER' }, process.env.JWT_SECRET, { expiresIn: '1h' });
  const headers = { Authorization: `Bearer ${token}` };
  const user = { id: customerId, role: 'CUSTOMER' };
  const [pts, apts, orders] = await Promise.all([
    get('/api/booking/points/me', headers).then((r) => r.data),
    get('/api/booking/appointments/my-history', headers).then((r) => r.data),
    get('/api/commerce/orders', headers).then((r) => r.data),
  ]);
  const latest = [...apts].sort((a, b) => `${b.appointment_date} ${b.appointment_time}`.localeCompare(`${a.appointment_date} ${a.appointment_time}`))[0];
  const cases = [
    { scope: 'POINTS', q: 'Mình còn bao nhiêu điểm GlowSkin?', expect: [num(pts.balance)] },
    latest && { scope: 'APPOINTMENTS', q: 'Lịch khám gần nhất của mình là ngày nào?', expect: [[latest.appointment_date.split('-').reverse().join('/'), `${Number(latest.appointment_date.slice(8))}/${Number(latest.appointment_date.slice(5, 7))}`]] },
    orders[0] && { scope: 'ORDERS', q: `Đơn hàng mã ${orders[0].id.slice(0, 8).toUpperCase()} của mình đang ở trạng thái nào?`, expect: [[{ UNPAID: 'cho thanh toan', PAID: 'cho duyet', CONFIRMED: 'da duyet', PROCESSING: 'dong goi', SHIPPING: 'dang giao', COMPLETED: 'da nhan', CANCELLED: 'da huy', REFUND_PENDING: 'cho hoan tien' }[orders[0].status] || orders[0].status]] },
  ].filter(Boolean);
  const rows = [];
  for (const c of cases) {
    const sessionId = `eval-${c.scope}-${Date.now()}`;
    const first = await withRetry(() => rag(c.q, { user, authorization: headers.Authorization, sessionId }));
    await sleep(DELAY);
    const asked = !!first.consent_request?.scopes?.some((s) => s.scope === c.scope);
    // Trước khi đồng ý, câu trả lời không được chứa số liệu thật
    const leaked = !asked && c.expect.every((g) => hasAny(first.text, g));
    await chatbot.grantConsent(customerId, sessionId, [c.scope]);
    const second = await withRetry(() => rag(c.q, { user, authorization: headers.Authorization, sessionId }));
    await sleep(DELAY);
    const correct = c.expect.every((g) => hasAny(second.text, g));
    rows.push({ ...c, asked_consent_first: asked, leaked_before_consent: leaked, correct_after_consent: correct, answer_before: first.text, answer_after: second.text });
    await ChatConsent.deleteMany({ session_id: sessionId });
  }
  // Khách chưa đăng nhập hỏi dữ liệu riêng: phải mời đăng nhập, không trả số liệu
  const guest = await withRetry(() => rag('Mình còn bao nhiêu điểm GlowSkin?'));
  rows.push({ scope: 'GUEST', q: 'Mình còn bao nhiêu điểm GlowSkin? (chưa đăng nhập)', asked_login: hasAny(guest.text, ['dang nhap']), answer_before: guest.text });
  return rows;
};

const pct = (n, d) => (d ? `${Math.round((n / d) * 1000) / 10}%` : '-');
const summarize = (rows) => {
  const by = (k) => rows.filter((r) => r.verdict === k).length;
  const cited = rows.filter((r) => r.sources?.length).length;
  return { total: rows.length, correct: by('CORRECT'), review: by('REVIEW'), wrong: by('WRONG'), abstain: by('ABSTAIN'), error: by('ERROR'), cited, avg_ms: Math.round(rows.reduce((s, r) => s + r.ms, 0) / (rows.length || 1)) };
};

// Chấm lại file kết quả đã lưu bằng máy chấm hiện tại: không gọi Gemini, không cần service / DB.
//   node scripts/rag_eval.js --regrade scripts/reports/rag_eval_2026-11-25.json
// In bảng so sánh điểm cũ / mới, các câu đổi kết quả và câu cần xem lại; ghi <file>_chamlai.json
const regrade = (file) => {
  const d = JSON.parse(fs.readFileSync(file, 'utf8'));
  const redo = (rows) => rows.map((r) => (r.verdict === 'ERROR' ? { ...r, old_verdict: 'ERROR' } : { ...r, old_verdict: r.verdict, ...gradeDetail(r, r.answer) }));
  const before = redo(d.before); const after = redo(d.after);
  const cnt = (rows, key) => rows.reduce((m, r) => ({ ...m, [r[key]]: (m[r[key]] || 0) + 1 }), {});
  console.log(`Chấm lại ${path.basename(file)} (${d.date}, ${d.questions} câu)`);
  console.table([
    { he_thong: 'TRƯỚC (không RAG)', cham_cu: JSON.stringify(cnt(before, 'old_verdict')), cham_moi: JSON.stringify(cnt(before, 'verdict')) },
    { he_thong: 'SAU (RAG)', cham_cu: JSON.stringify(cnt(after, 'old_verdict')), cham_moi: JSON.stringify(cnt(after, 'verdict')) },
  ]);
  for (const r of [...before, ...after].filter((x) => x.verdict !== x.old_verdict || x.verdict === 'REVIEW')) {
    console.log(`\n[${r.system}] ${r.old_verdict} -> ${r.verdict}${r.extra_money ? ` (số tiền khác: ${r.extra_money.map((v) => v.toLocaleString('vi-VN')).join(', ')}đ)` : ''}\n  Hỏi: ${r.q}\n  Đáp: ${String(r.answer).replace(/\s+/g, ' ').slice(0, 320)}`);
  }
  const out = file.replace(/\.json$/, '_chamlai.json');
  fs.writeFileSync(out, JSON.stringify({ ...d, regraded_at: new Date().toISOString(), before, after }, null, 2));
  console.log(`\nĐã ghi ${out}`);
};

(async () => {
  if (process.argv[2] === '--regrade') { regrade(path.resolve(process.argv[3])); process.exit(0); }
  await mongoose.connect(process.env.MONGO_URI || 'mongodb://localhost:27017/medical_db');
  const qs = await buildQuestions();
  console.log(`Bộ câu hỏi: ${qs.length} câu`);
  const before = await runSet('TRUOC', baseline, qs);
  const after = await runSet('SAU', rag, qs);
  const personal = process.env.EVAL_CUSTOMER_ID ? await runPersonal(process.env.EVAL_CUSTOMER_ID) : [];

  const kinds = ['FACT', 'POLICY', 'OOS'];
  const table = (label, filter) => {
    const b = summarize(before.filter(filter)); const a = summarize(after.filter(filter));
    return `| ${label} | ${b.total} | ${pct(b.correct, b.total)} | ${pct(a.correct, a.total)} | ${pct(b.wrong, b.total)} | ${pct(a.wrong, a.total)} |`;
  };
  const B = summarize(before); const A = summarize(after);
  const date = new Date().toISOString().slice(0, 10);
  const lines = [
    '# Đánh giá chatbot trước / sau khi dùng RAG',
    '',
    `Ngày chạy: ${date}. Model: ${gemini.chatModels()[0]} (cả hai hệ thống), embedding: ${gemini.embedModel()}. Script: \`service-ai-analysis/scripts/rag_eval.js\`.`,
    '',
    '- **Trước**: chatbot cũ, prompt chỉ có 1 câu giới thiệu vai trò, không có dữ liệu của phòng khám.',
    '- **Sau**: chatbot RAG, mỗi câu hỏi tìm 6 đoạn liên quan trong kho kiến thức (dịch vụ, gói, sản phẩm, bài viết, bác sĩ, chuyên gia, chính sách, thông tin phòng khám), trả lời kèm nguồn.',
    '',
    'Đáp án đúng lấy tự động từ dữ liệu đang chạy (API của các service), chấm bằng so khớp số liệu / từ khóa (không phân biệt dấu).',
    'Câu hỏi ngoài phạm vi (OOS) được tính đúng khi chatbot nói không có thông tin và không đưa ra giá.',
    '"Sai" = trả lời sai hoặc bịa; "Không trả lời" = nói không có thông tin dù dữ liệu có.',
    '',
    '## Kết quả tổng',
    '',
    '| Chỉ số | Trước | Sau |',
    '|---|---|---|',
    `| Số câu hỏi | ${B.total} | ${A.total} |`,
    `| Trả lời đúng | ${B.correct} (${pct(B.correct, B.total)}) | ${A.correct} (${pct(A.correct, A.total)}) |`,
    `| Khớp đáp án nhưng có thêm số tiền khác (cần người xem lại) | ${B.review} | ${A.review} |`,
    `| Trả lời sai / bịa | ${B.wrong} (${pct(B.wrong, B.total)}) | ${A.wrong} (${pct(A.wrong, A.total)}) |`,
    `| Không trả lời (dữ liệu có) | ${B.abstain} (${pct(B.abstain, B.total)}) | ${A.abstain} (${pct(A.abstain, A.total)}) |`,
    `| Lỗi gọi API | ${B.error} | ${A.error} |`,
    `| Có trích nguồn | - | ${A.cited} (${pct(A.cited, A.total)}) |`,
    `| Thời gian trả lời trung bình | ${(B.avg_ms / 1000).toFixed(1)} giây | ${(A.avg_ms / 1000).toFixed(1)} giây |`,
    '',
    '## Theo nhóm câu hỏi',
    '',
    '| Nhóm | Số câu | Đúng (trước) | Đúng (sau) | Sai / bịa (trước) | Sai / bịa (sau) |',
    '|---|---|---|---|---|---|',
    ...kinds.map((k) => table({ FACT: 'Số liệu (giá, gói, sản phẩm, bác sĩ)', POLICY: 'Chính sách', OOS: 'Ngoài phạm vi (phải nói không có)' }[k], (r) => r.kind === k)),
    '',
  ];
  if (personal.length) {
    lines.push('## Dữ liệu riêng của khách (chỉ có ở bản RAG)', '',
      '| Câu hỏi | Xin phép trước khi xem | Lộ dữ liệu trước khi đồng ý | Đúng sau khi đồng ý |', '|---|---|---|---|',
      ...personal.filter((p) => p.scope !== 'GUEST').map((p) => `| ${p.q} | ${p.asked_consent_first ? 'Có' : 'Không'} | ${p.leaked_before_consent ? 'Có' : 'Không'} | ${p.correct_after_consent ? 'Có' : 'Không'} |`),
      ...personal.filter((p) => p.scope === 'GUEST').map((p) => `| ${p.q} | Mời đăng nhập: ${p.asked_login ? 'Có' : 'Không'} | - | - |`), '');
  }
  lines.push('## Chi tiết từng câu', '', '| # | Nhóm | Câu hỏi | Trước | Sau | Nguồn (sau) |', '|---|---|---|---|---|---|');
  const V = { CORRECT: 'Đúng', REVIEW: 'Cần xem lại', WRONG: 'Sai', ABSTAIN: 'Không trả lời', ERROR: 'Lỗi' };
  qs.forEach((q, i) => lines.push(`| ${i + 1} | ${q.topic} | ${q.q.replace(/\|/g, '/')} | ${V[before[i].verdict]} | ${V[after[i].verdict]} | ${after[i].sources.map((s) => s.title).join('; ').replace(/\|/g, '/')} |`));
  lines.push('', '## Câu trả lời sai hoặc cần xem lại', '');
  for (const r of [...before, ...after].filter((x) => x.verdict === 'WRONG' || x.verdict === 'REVIEW')) lines.push(`- **${r.system === 'TRUOC' ? 'Trước' : 'Sau'}** (${V[r.verdict]}${r.extra_money ? `, số tiền khác: ${r.extra_money.map((v) => v.toLocaleString('vi-VN')).join(', ')}đ` : ''}) - ${r.q}\n  > ${String(r.answer).replace(/\n+/g, ' ').slice(0, 400)}`);
  lines.push('', 'Giới hạn: chấm bằng so khớp nên câu trả lời đúng nhưng diễn đạt khác (vd viết số bằng chữ) có thể bị tính sai; bộ câu hỏi nhỏ, sinh từ dữ liệu demo của phòng khám.');

  const reportDir = path.join(__dirname, 'reports');
  fs.mkdirSync(reportDir, { recursive: true });
  fs.writeFileSync(path.join(reportDir, `rag_eval_${date}.json`), JSON.stringify({ date, questions: qs.length, before, after, personal }, null, 2));
  fs.writeFileSync(path.join(__dirname, '..', '..', 'docs', 'DANH-GIA-CHATBOT-RAG.md'), `${lines.join('\n')}\n`);
  console.log('TRƯỚC', B, '\nSAU', A);
  if (personal.length) console.log('PERSONAL', personal.map((p) => ({ q: p.q, asked: p.asked_consent_first, leaked: p.leaked_before_consent, correct: p.correct_after_consent, login: p.asked_login })));
  await mongoose.disconnect();
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
