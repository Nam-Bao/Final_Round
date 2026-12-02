// Giả lập SePay báo "tiền đã về" khi demo (không cần chuyển khoản thật).
// Gửi đúng dữ liệu SePay gửi tới cả 2 webhook (đặt lịch + mỹ phẩm), kèm API key lấy từ .env của service; hệ thống xử lý như tiền thật:
//   O2O xxxxxx  cọc lịch khám        TV xxxxxx  cọc tư vấn chuyên gia
//   HD xxxxxx   thu tiền sau khám    SP xxxxxx  đơn mỹ phẩm chuyển khoản
//
// Chạy ở thư mục gốc dự án (backend đang chạy):
//   node devops/seed-demo/gia-lap-sepay.js                      liệt kê các khoản đang chờ tiền + lệnh để giả lập
//   node devops/seed-demo/gia-lap-sepay.js HD1A2B3C              tiền về đúng số còn chờ của mã đó
//   node devops/seed-demo/gia-lap-sepay.js "HD 1A2B3C" 500000    tiền về theo số tự nhập (thử chuyển thiếu / thừa)
// Tùy chọn: --e2e (đọc DB bản sao, gateway http://localhost:5000), --gateway <url>
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const L = require('./lib');

const args = process.argv.slice(2);
const flag = (name) => { const i = args.indexOf(name); if (i < 0) return null; const v = args[i + 1]; args.splice(i, v && !v.startsWith('--') ? 2 : 1); return v || true; };
const target = flag('--e2e') ? 'e2e' : 'real';
const gateway = String(flag('--gateway') || (target === 'e2e' ? 'http://localhost:5000' : 'http://localhost:4000')).replace(/\/$/, '');
const ROOT = path.join(__dirname, '..', '..');

// API key webhook SePay của từng service (không in ra màn hình)
const envKey = (svc) => {
  const file = path.join(ROOT, `service-${svc}`, '.env');
  if (!fs.existsSync(file)) return null;
  const line = fs.readFileSync(file, 'utf8').split(/\r?\n/).find((l) => /^\s*SEPAY_API_KEY\s*=/.test(l));
  return line ? line.split('=').slice(1).join('=').trim().replace(/^["']|["']$/g, '') : null;
};

const vnd = (n) => `${Math.round(Number(n)).toLocaleString('vi-VN')}đ`;
const short = (id) => String(id).replace(/-/g, '').slice(0, 6).toUpperCase();

// Các khoản đang chờ tiền: { code: 'HD 1A2B3C', amount, label }
const pendingList = () => {
  const out = [];
  for (const r of L.query('booking', target, `select id, appointment_date, appointment_time, (select total_amount from "Invoices" i where i.appointment_id = a.id limit 1) as amount from "Appointments" a where status = 'PENDING_PAYMENT' order by "createdAt" desc limit 20`)) {
    out.push({ code: `O2O ${short(r.id)}`, amount: Number(r.amount || 0), label: `Cọc lịch khám ${r.appointment_date} ${String(r.appointment_time).slice(0, 5)}` });
  }
  for (const r of L.query('booking', target, `select id, appointment_date, deposit_amount from "Consultations" where status = 'PENDING_PAYMENT' order by "createdAt" desc limit 20`)) {
    out.push({ code: `TV ${short(r.id)}`, amount: Number(r.deposit_amount || 0), label: `Cọc tư vấn chuyên gia ${r.appointment_date}` });
  }
  for (const r of L.query('booking', target, `select appointment_id, pending_checkout from "Invoices" where pending_checkout is not null order by "updatedAt" desc limit 20`)) {
    const p = r.pending_checkout || {};
    if (p.code) out.push({ code: `HD ${p.code}`, amount: Number(p.amount || 0), label: 'Thu tiền sau khám (bill CSKH đã lập)' });
  }
  for (const r of L.query('commerce', target, `select id, total_amount, discount_amount, shipping_fee, recipient_name from "Orders" where status = 'UNPAID' and payment_method = 'VIETQR_SEPAY' order by "createdAt" desc limit 20`)) {
    out.push({ code: `SP ${short(r.id)}`, amount: Number(r.total_amount) - Number(r.discount_amount || 0) + Number(r.shipping_fee || 0), label: `Đơn mỹ phẩm của ${r.recipient_name}` });
  }
  return out;
};

const send = async (url, key, body) => {
  const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Apikey ${key}` }, body: JSON.stringify(body) }).catch((e) => ({ ok: false, status: 0, text: async () => e.message }));
  return { status: r.status, text: (await r.text()).slice(0, 200) };
};

(async () => {
  const [rawCode, rawAmount] = args;
  if (!rawCode) {
    const list = pendingList();
    console.log(list.length ? `Đang chờ tiền (${target === 'real' ? 'database thật' : 'bản sao e2e'}):` : 'Không có khoản nào đang chờ tiền.');
    for (const p of list) console.log(`  ${p.code.padEnd(11)} ${vnd(p.amount).padStart(12)}  ${p.label}\n      node devops/seed-demo/gia-lap-sepay.js ${p.code.replace(' ', '')}${target === 'e2e' ? ' --e2e' : ''}`);
    return;
  }
  const m = String(rawCode).toUpperCase().match(/^(O2O|TV|HD|SP)\s?([A-Z0-9]{6})$/);
  if (!m) throw new Error('Mã phải dạng O2O/TV/HD/SP + 6 ký tự, vd HD1A2B3C');
  const code = `${m[1]} ${m[2]}`;
  let amount = rawAmount ? Number(String(rawAmount).replace(/[.,đ\s]/g, '')) : null;
  if (!amount) {
    const found = pendingList().find((p) => p.code === code);
    if (!found) throw new Error(`Không thấy khoản nào đang chờ mã ${code}. Chạy không tham số để xem danh sách, hoặc nhập số tiền`);
    amount = found.amount;
  }
  if (!(amount > 0)) throw new Error('Số tiền phải lớn hơn 0');

  const keys = { booking: envKey('booking'), commerce: envKey('commerce') };
  if (!keys.booking && !keys.commerce) throw new Error('Chưa có SEPAY_API_KEY trong service-booking/.env và service-commerce/.env');
  const now = new Date(Date.now() + 7 * 3600000).toISOString().replace('T', ' ').slice(0, 19);
  const body = {
    id: Number(`9${Date.now().toString().slice(-8)}`), // mã giao dịch giả, không trùng giao dịch thật
    gateway: 'GiaLapDemo', transactionDate: now, accountNumber: 'DEMO', code: null,
    content: `KHACH DEMO CHUYEN TIEN ${code} ${crypto.randomBytes(2).toString('hex').toUpperCase()}`,
    transferType: 'in', transferAmount: amount, accumulated: 0, subAccount: null,
    referenceCode: `DEMO${Date.now().toString().slice(-9)}`, description: 'Giao dịch giả lập khi demo',
  };
  console.log(`Giả lập SePay: +${vnd(amount)}, nội dung "${body.content}"`);
  // SePay gửi mọi giao dịch tới cả 2 webhook; mỗi service chỉ nhận mã của mình
  if (keys.booking) {
    const r = await send(`${gateway}/api/booking/appointments/sepay-webhook`, keys.booking, body);
    console.log(`  webhook đặt lịch: HTTP ${r.status} ${r.text}`);
  }
  if (keys.commerce) {
    const r = await send(`${gateway}/api/commerce/orders/sepay-webhook`, keys.commerce, body);
    console.log(`  webhook mỹ phẩm:  HTTP ${r.status} ${r.text}`);
  }
  console.log('Xong. Màn hình đang mở sẽ tự cập nhật; xem kết quả khớp ở Đối soát & hoàn tiền.');
})().catch((e) => { console.error('DỪNG LẠI:', e.message); process.exit(1); });
