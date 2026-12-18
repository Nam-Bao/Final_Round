// Vẽ sơ đồ lớp thực thể (theo nhóm) và mô hình quan hệ (theo dịch vụ) từ model trong mã nguồn
const fs = require('fs');
const ELK = require('../render/node_modules/elkjs');
const puppeteer = require('../render/node_modules/puppeteer-core');
const SP = 'D:/claude-tmp/claude/8d8bcaf40e94809c/71aa6ab9-85e3-4ae2-98dc-42c0bc5afd6d/scratchpad';
const OUT = SP + '/bc10/erd';
const METH = JSON.parse(fs.readFileSync(SP + '/bc10/methods.json', 'utf8'));
const ROUTES = ['identity','booking','commerce','media','ai-analysis'].map((v) => require('fs').readdirSync(`D:/MonQuyetDinh/skincare-o2o-platform/service-${v}/routes`).map((f) => fs.readFileSync(`D:/MonQuyetDinh/skincare-o2o-platform/service-${v}/routes/${f}`, 'utf8')).join(String.fromCharCode(10))).join(String.fromCharCode(10));
const SKIP = new Set(['selfScansOfDay', 'imagesInUse']);
const methodsOf = (svc, n) => { const all = ((METH[svc === 'ai' ? 'ai-analysis' : svc] || {})[n] || []).filter((m) => !SKIP.has(m) && new RegExp('\\b' + m + '\\b').test(ROUTES)); const pri = (m) => /^(create|update|cancel|finish|start|checkout|confirm|save|submit|approve|review|generate|lock|mark|check|enroll|analyze|receive|record)/.test(m) ? 0 : 1; all.sort((p, q) => pri(p) - pri(q)); const top = all.slice(0, 6); if (all.length > 6) top.push(`… (+${all.length - 6} hàm)`); return top; };
fs.mkdirSync(OUT, { recursive: true });
const M = JSON.parse(fs.readFileSync(SP + '/bc4/models.json', 'utf8'));
const MG = JSON.parse(fs.readFileSync(SP + '/bc4/mongo.json', 'utf8'));
const elk = new ELK();

const snake = (n) => n.replace(/(?<!^)([A-Z])/g, '_$1').toLowerCase();
const typeOf = (t) => {
  let m = /^([A-Z]+)(?:\((\d+)\))?/.exec(t || '') || [];
  const k = m[1], n = m[2];
  return ({ STRING: `VARCHAR(${n || 255})`, DATE: 'TIMESTAMPTZ', DATEONLY: 'DATE', CHAR: `CHAR(${n || 1})` })[k] || k || '?';
};
// Tham chiếu logic (lưu mã, không khai báo khóa ngoại) trong cùng dịch vụ
const ALIAS = {
  identity: { ChatMessage: { session_id: 'ChatSession' }, ChatSession: { customer_id: 'User', consultant_id: 'User' }, MedicalRecord: { doctor_id: 'User' }, Attendance: { employee_id: 'User' } },
  booking: { ShiftRequest: { from_shift_id: 'WorkShift' }, Appointment: { package_id: 'TreatmentPackage' }, CustomerPackage: { package_id: 'TreatmentPackage' },
    ServiceReview: { session_id: 'ServiceSession', service_id: 'SpaService' }, Consultation: { credit_appointment_id: 'Appointment' }, SafetyRule: { target_id: 'SafetyTarget', replaces_rule_id: 'SafetyRule' },
    SafetyRuleReview: { rule_id: 'SafetyRule' }, SafetyRuleEvent: { rule_id: 'SafetyRule' }, AttendanceQr: { kiosk_id: 'AttendanceKiosk' },
    AttendanceRecord: { shift_id: 'WorkShift', qr_id: 'AttendanceQr', kiosk_id: 'AttendanceKiosk', explanation_id: 'AttendanceExplanation' },
    AttendanceCheckoutRequest: { shift_id: 'WorkShift' }, AttendanceExplanation: { shift_id: 'WorkShift' }, RefundClaim: { bank_tx_id: 'BankTransaction' }, ShiftRequest2: {} },
  commerce: { MaterialLot: { purchase_request_id: 'InventoryRequest', receipt_id: 'GoodsReceipt' }, StockAdjustment: { lot_id: 'MaterialLot' }, PurchaseOrder: { request_id: 'InventoryRequest' }, OrderReturn: { exchange_order_id: 'Order' } },
  media: { Article: { submission_id: 'ArticleSubmission' }, ArticleReview: { submission_id: 'ArticleSubmission' } },
};
// Quan hệ: { from: bảng con (giữ khóa), col, to: bảng cha, fk: có ràng buộc khóa ngoại, one: 1-1 }
const REL = {};
const KEYCOLS = {};
for (const [s, T] of Object.entries(M)) {
  const rels = [];
  const byName = Object.fromEntries(Object.keys(T).map((n) => [snake(n) + '_id', n]));
  for (const [n, t] of Object.entries(T)) {
    for (const c of t.cols) {
      if (c.pk || !c.name.endsWith('_id')) continue;
      const assoc = t.assoc.find((a) => a.type === 'BelongsTo' && a.fk === c.name);
      let to = assoc ? assoc.target : (ALIAS[s][n] || {})[c.name] || byName[c.name];
      if (!to || !T[to]) continue;
      const one = !!T[to].assoc.find((a) => a.type === 'HasOne' && a.target === n && a.fk === c.name);
      const fk = !!assoc || !!T[to].assoc.find((a) => (a.type === 'HasMany' || a.type === 'HasOne') && a.target === n && a.fk === c.name);
      if (!rels.find((r) => r.from === n && r.col === c.name)) rels.push({ from: n, col: c.name, to, fk, one });
    }
  }
  REL[s] = rels;
  for (const [n, t] of Object.entries(T)) KEYCOLS[s + '.' + n] = new Set([...t.cols.filter((c) => c.pk).map((c) => c.name), ...rels.filter((r) => r.from === n).map((r) => r.col)]);
}

const GROUPS = [
  { key: 'lop-identity-1', svc: 'identity', title: 'Sơ đồ lớp thực thể: identity (tài khoản, hồ sơ, bệnh án)', names: ['User', 'Profile', 'DoctorProfile', 'EmployeeRecord', 'PatientProfile', 'MedicalRecord'] },
  { key: 'lop-identity-2', svc: 'identity', title: 'Sơ đồ lớp thực thể: identity (chat, email, khách đến thẳng)', names: ['ChatSession', 'ChatMessage', 'EmailLog', 'WalkInClaim', 'Attendance'], refs: ['User'] },
  { key: 'lop-booking-lich', svc: 'booking', title: 'Sơ đồ lớp thực thể: booking (lịch hẹn, hóa đơn)', names: ['Appointment', 'AppointmentCancellation', 'FollowUpLog', 'AppointmentReview', 'Invoice', 'Transaction'], refs: ['TreatmentPackage'] },
  { key: 'lop-booking-dichvu', svc: 'booking', title: 'Sơ đồ lớp thực thể: booking (dịch vụ, gói liệu trình)', names: ['TreatmentPackage', 'CustomerPackage', 'TreatmentSession', 'SpaService', 'ServiceSession', 'ServiceReview'] },
  { key: 'lop-booking-tuvan', svc: 'booking', title: 'Sơ đồ lớp thực thể: booking (tư vấn, điểm, đối soát)', names: ['ExpertShift', 'Consultation', 'ExpertPayout', 'PointTransaction', 'BankTransaction', 'RefundClaim'], refs: ['Appointment'] },
  { key: 'lop-booking-antoan', svc: 'booking', title: 'Sơ đồ lớp thực thể: booking (an toàn khi kê đơn)',
    names: ['PatientSafety', 'SafetySource', 'SafetyTarget', 'SafetyRule', 'SafetyRuleReview', 'SafetyRuleEvent', 'AiReviewLog', 'SafetyOverride'], refs: ['Appointment'] },
  { key: 'lop-booking-chamcong', svc: 'booking', title: 'Sơ đồ lớp thực thể: booking (ca làm, chấm công)',
    names: ['WorkShift', 'ShiftRequest', 'AttendanceKiosk', 'AttendanceQr', 'AttendanceRecord', 'ShiftHourOverride', 'AttendanceCheckoutRequest', 'AttendanceExplanation'] },
  { key: 'lop-booking-luong', svc: 'booking', title: 'Sơ đồ lớp thực thể: booking (lương, kỷ luật)', names: ['SalaryRate', 'Payroll', 'PayrollItem', 'PayrollAdjustment', 'DisciplinaryAction'] },
  { key: 'lop-commerce-sanpham', svc: 'commerce', title: 'Sơ đồ lớp thực thể: commerce (sản phẩm, giỏ hàng)', names: ['Category', 'Product', 'ProductDetail', 'Review', 'Cart', 'CartItem'] },
  { key: 'lop-commerce-donhang', svc: 'commerce', title: 'Sơ đồ lớp thực thể: commerce (đơn hàng, khuyến mãi)', names: ['Order', 'OrderDetail', 'OrderReturn', 'UserAddress', 'Promotion', 'SavedPromotion', 'PromotionUsage'], refs: ['Product'] },
  { key: 'lop-commerce-kho', svc: 'commerce', title: 'Sơ đồ lớp thực thể: commerce (kho, vật tư, mua hàng)',
    names: ['InventoryRequest', 'MaterialLot', 'StockAdjustment', 'Supplier', 'PurchaseOrder', 'GoodsReceipt', 'StockCount', 'StockCountDraft', 'MaterialSpec', 'MaterialNorm'], refs: ['Product'] },
  { key: 'lop-media', svc: 'media', title: 'Sơ đồ lớp thực thể: dịch vụ media', names: Object.keys(M.media) },
  { key: 'lop-ai', svc: 'ai', title: 'Sơ đồ lớp thực thể: dịch vụ ai-analysis (MongoDB)', names: Object.keys(MG) },
];

const FS = 19, ROW = 25, HEAD = 46, CH = 10.6; // Consolas 19px ~ 10.5px/ký tự
function nodeOf(svc, n, mode, isRef) {
  let rows;
  if (isRef) rows = [];
  else if (svc === 'ai') {
    const seen = new Set(); rows = [];
    for (const c of MG[n].cols) {
      const top = c.name.split('.')[0];
      if (seen.has(top)) continue; seen.add(top);
      const t = c.name.includes('.') ? 'Object' : c.type;
      rows.push({ t: `${top === '_id' ? '«id» ' : ''}${top} : ${t}`, k: top === '_id' ? 'pk' : '' });
    }
  } else {
    const t = M[svc][n];
    const rel = REL[svc].filter((r) => r.from === n);
    let cols = t.cols;

    rows = cols.map((c) => {
      const r = rel.find((x) => x.col === c.name);
      const tag = c.pk ? 'PK' : r ? 'FK' : '';
      return mode === 'erd' ? { t: `${tag.padEnd(3)} ${c.name} : ${typeOf(c.type)}`, k: c.pk ? 'pk' : r ? (r.fk ? 'fk' : 'lfk') : '' }
        : { t: `${tag ? `«${tag}» ` : ''}${c.name} : ${typeOf(c.type)}`, k: c.pk ? 'pk' : tag ? 'fk' : '' };
    });
  }
  let meth = [];
  if (mode === 'class' && !isRef) meth = methodsOf(svc, n).map((m) => ({ t: m.startsWith('…') ? m : `+ ${m}()`, k: 'meth' }));
  const label = svc === 'ai' ? `${n} (${MG[n].collection})` : mode === 'erd' ? M[svc][n].table : n;
  const nAttr = rows.length; rows = rows.concat(meth);
  const w = Math.max(label.length * 13 + 40, ...rows.map((r) => r.t.length * CH + 30), 170);
  const h = HEAD + rows.length * ROW + (rows.length ? 10 : 0) + (mode === 'class' && !isRef ? 10 : 0);
  return { id: n, width: Math.ceil(w), height: h, label, rows, isRef, nAttr, mode };
}

async function layout(nodes, edges, aspect) {
  const g = { id: 'root', layoutOptions: {
    'elk.algorithm': 'layered', 'elk.direction': 'DOWN', 'elk.edgeRouting': 'ORTHOGONAL', 'elk.aspectRatio': String(aspect),
    'elk.spacing.nodeNode': '45', 'elk.layered.spacing.nodeNodeBetweenLayers': '70', 'elk.spacing.edgeNode': '25', 'elk.spacing.edgeEdge': '14',
    'elk.separateConnectedComponents': 'true', 'elk.spacing.componentComponent': '60', 'elk.layered.nodePlacement.strategy': 'NETWORK_SIMPLEX',
    'elk.layered.considerModelOrder.strategy': 'NODES_AND_EDGES' },
    children: nodes.map((n) => ({ id: n.id, width: n.width, height: n.height })),
    edges: edges.map((e, i) => ({ id: 'e' + i, sources: [e.to], targets: [e.from] })) };
  return elk.layout(g);
}

const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
function svgOf(title, nodes, edges, L, mode) {
  const pad = 40, top = 90;
  const LEG = mode === 'erd'
    ? [['#b91c1c', 'PK: khóa chính'], ['#1d4ed8', 'FK: khóa ngoại có ràng buộc (nét liền)'], ['#7c3aed', 'FK: cột lưu mã, không khai báo ràng buộc (nét đứt)']]
    : [['#b91c1c', '«PK» khóa chính'], ['#1d4ed8', '«FK» tham chiếu lớp khác'], ['#555', 'Nét liền: quan hệ khai báo trong model; nét đứt: chỉ lưu mã. 1 / * : bản số']];
  const W = Math.max(L.width + pad * 2, title.length * 15 + 80);
  const STACK = LEG.reduce((n, [, t]) => n + t.length * 10.5 + 70, 0) > W - pad; // chú thích dài hơn khung => xếp thành nhiều dòng
  const H = L.height + top + 90 + (STACK ? 32 * (LEG.length - 1) : 0);
  const pos = Object.fromEntries(L.children.map((c) => [c.id, c]));
  let s = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" font-family="Arial">`;
  s += `<rect width="100%" height="100%" fill="#fff"/><text x="${W / 2}" y="50" text-anchor="middle" font-size="30" font-weight="bold" fill="#222">${esc(title)}</text>`;
  s += `<g transform="translate(${pad},${top})">`;
  L.edges.forEach((le, i) => {
    const e = edges[i];
    for (const sec of le.sections || []) {
      const pts = [sec.startPoint, ...(sec.bendPoints || []), sec.endPoint];
      s += `<polyline points="${pts.map((p) => `${p.x},${p.y}`).join(' ')}" fill="none" stroke="#555" stroke-width="2.2" ${e.fk ? '' : 'stroke-dasharray="9 6"'}/>`;
      const lab = (p, q, txt) => { const dx = Math.sign(q.x - p.x), dy = Math.sign(q.y - p.y); s += `<text x="${p.x + dx * 16 + (dy ? 9 : 0)}" y="${p.y + dy * 22 + (dx ? -6 : 0)}" font-size="20" font-weight="bold" fill="#0f766e">${txt}</text>`; };
      lab(pts[0], pts[1], '1');
      lab(pts[pts.length - 1], pts[pts.length - 2], e.one ? '1' : mode === 'erd' ? 'n' : '*');
    }
  });
  for (const n of nodes) {
    const p = pos[n.id];
    s += `<rect x="${p.x}" y="${p.y}" width="${n.width}" height="${n.height}" rx="6" fill="#fff" stroke="${n.isRef ? '#888' : '#333'}" stroke-width="2.2" ${n.isRef ? 'stroke-dasharray="8 5"' : ''}/>`;
    s += `<rect x="${p.x + 1}" y="${p.y + 1}" width="${n.width - 2}" height="${HEAD - 2}" rx="5" fill="${n.isRef ? '#f3f4f6' : '#e6f4f1'}"/>`;
    s += `<text x="${p.x + n.width / 2}" y="${p.y + 31}" text-anchor="middle" font-size="22" font-weight="bold" fill="#111">${esc(n.label)}</text>`;
    if (n.rows.length) s += `<line x1="${p.x}" y1="${p.y + HEAD}" x2="${p.x + n.width}" y2="${p.y + HEAD}" stroke="#333" stroke-width="1.5"/>`;
    if (n.mode === 'class' && !n.isRef) { const sy = p.y + HEAD + n.nAttr * ROW + 8; s += `<line x1="${p.x}" y1="${sy}" x2="${p.x + n.width}" y2="${sy}" stroke="#333" stroke-width="1.5"/>`; }
    n.rows.forEach((r, i) => {
      const col = r.k === 'meth' ? '#14532d' : r.k === 'pk' ? '#b91c1c' : r.k === 'fk' ? '#1d4ed8' : r.k === 'lfk' ? '#7c3aed' : r.k === 'more' ? '#777' : '#222';
      s += `<text x="${p.x + 14}" y="${p.y + HEAD + 24 + i * ROW + (r.k === 'meth' || r.t.startsWith('… (') ? 10 : 0)}" font-family="Consolas, monospace" font-size="${FS}" fill="${col}" ${r.k === 'pk' ? 'font-weight="bold"' : ''}>${esc(r.t)}</text>`;
    });
  }
  s += '</g>';
  let ly = H - 40 - (STACK ? 32 * (LEG.length - 1) : 0);
  let lx = pad;
  for (const [c, t] of LEG) {
    s += `<rect x="${lx}" y="${ly - 16}" width="18" height="18" fill="${c}"/><text x="${lx + 26}" y="${ly}" font-size="20" fill="#222">${esc(t)}</text>`;
    if (STACK) ly += 32; else lx += t.length * 10.5 + 70;
  }
  return { svg: s + '</svg>', W, H };
}

(async () => {
  const jobs = [];
  for (const g of GROUPS) {
    const set = new Set([...g.names, ...(g.refs || [])]);
    const nodes = [...g.names.map((n) => nodeOf(g.svc, n, 'class')), ...(g.refs || []).map((n) => nodeOf(g.svc, n, 'class', true))];
    const edges = g.svc === 'ai' ? [] : REL[g.svc].filter((r) => set.has(r.from) && set.has(r.to) && !(g.refs || []).includes(r.from));
    jobs.push({ key: g.key, title: g.title, nodes, edges, mode: 'class', aspect: 2.2 });
  }
  for (const g of GROUPS) {
    if (g.svc === 'ai') continue;
    const set = new Set([...g.names, ...(g.refs || [])]);
    const nodes = [...g.names.map((n) => nodeOf(g.svc, n, 'erd')), ...(g.refs || []).map((n) => ({ ...nodeOf(g.svc, n, 'erd', true), label: M[g.svc][n].table }))];
    const edges = REL[g.svc].filter((r) => set.has(r.from) && set.has(r.to) && !(g.refs || []).includes(r.from));
    const title = g.title.replace('Sơ đồ lớp thực thể: dịch vụ ', 'Mô hình quan hệ: ').replace('Sơ đồ lớp thực thể: ', 'Mô hình quan hệ: ').replace(/^Mô hình quan hệ: (identity|booking|commerce|media)/, 'Mô hình quan hệ: $1_db');
    jobs.push({ key: g.key.replace('lop-', 'qh-'), title, nodes, edges, mode: 'erd', aspect: 2.2 });
  }
  const b = await puppeteer.launch({ executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: 'new' });
  const p = await b.newPage();
  const info = [];
  for (const j of jobs) {
    const L = await layout(j.nodes, j.edges, j.aspect);
    const { svg, W, H } = svgOf(j.title, j.nodes, j.edges, L, j.mode);
    fs.writeFileSync(`${OUT}/${j.key}.svg`, svg);
    await p.setViewport({ width: Math.ceil(W), height: Math.ceil(H), deviceScaleFactor: 1.4 });
    await p.setContent(`<html><body style="margin:0">${svg}</body></html>`);
    await p.screenshot({ path: `${OUT}/${j.key}.png`, clip: { x: 0, y: 0, width: Math.ceil(W), height: Math.ceil(H) } });
    info.push(`${j.key} ${j.nodes.length} lớp, ${j.edges.length} quan hệ, ${Math.ceil(W)}x${Math.ceil(H)}`);
  }
  await b.close();
  fs.writeFileSync(`${OUT}/rels.json`, JSON.stringify(REL, null, 1));
  console.log(info.join('\n'));
})().catch((e) => { console.error(e); process.exit(1); });
