// Sơ đồ domain: thực thể chính theo dịch vụ, mọi thực thể đều có quan hệ (nét liền: khóa ngoại; nét đứt: lưu mã tham chiếu)
const fs = require('fs');
const path = require('path');
const R = path.join(__dirname, '../render/node_modules/');
const ELK = require(R + 'elkjs');
const puppeteer = require(R + 'puppeteer-core');
const OUT = path.join(__dirname, 'domain');
fs.mkdirSync(OUT, { recursive: true });

const G = {
  identity: ['User', 'Profile', 'DoctorProfile', 'EmployeeRecord', 'PatientProfile', 'MedicalRecord'],
  booking: ['Appointment', 'Invoice', 'Transaction', 'AppointmentReview', 'TreatmentPackage', 'CustomerPackage', 'TreatmentSession', 'SpaService', 'ServiceSession',
    'Consultation', 'PatientSafety', 'SafetyRule', 'PointTransaction', 'WorkShift', 'AttendanceRecord', 'Payroll', 'PayrollItem'],
  commerce: ['Category', 'Product', 'ProductDetail', 'MaterialLot', 'Order', 'OrderDetail', 'OrderReturn', 'Supplier', 'PurchaseOrder', 'GoodsReceipt', 'StockCount'],
  'ai-analysis': ['AiAnalysis', 'StaffFace', 'KnowledgeChunk', 'ChatConsent', 'PatientSummary'],
  media: ['Article', 'Banner'],
};
// [con, cha, bản số phía con, bản số phía cha, nét liền?, nhãn]
const E = [
  ['Profile', 'User', '1', '1', 1], ['DoctorProfile', 'User', '0..1', '1', 1], ['EmployeeRecord', 'User', '0..1', '1', 1],
  ['PatientProfile', 'User', '*', '1', 1], ['MedicalRecord', 'PatientProfile', '*', '1', 1],
  ['Invoice', 'Appointment', '1', '1', 1], ['Transaction', 'Invoice', '*', '1', 1], ['AppointmentReview', 'Appointment', '0..1', '1', 1],
  ['Appointment', 'TreatmentPackage', '*', '0..1', 1], ['CustomerPackage', 'TreatmentPackage', '*', '1', 1], ['TreatmentSession', 'CustomerPackage', '*', '1', 1],
  ['ServiceSession', 'SpaService', '*', '1', 1], ['Consultation', 'Appointment', '*', '0..1', 0], ['SafetyRule', 'SafetyRule', '*', '0..1', 0],
  ['AttendanceRecord', 'WorkShift', '*', '1', 1], ['PayrollItem', 'Payroll', '*', '1', 1],
  ['Product', 'Category', '*', '1', 1], ['ProductDetail', 'Product', '0..1', '1', 1], ['MaterialLot', 'Product', '*', '1', 1],
  ['OrderDetail', 'Order', '*', '1', 1], ['OrderDetail', 'Product', '*', '1', 1], ['OrderReturn', 'Order', '*', '1', 1],
  ['PurchaseOrder', 'Supplier', '*', '1', 0], ['GoodsReceipt', 'PurchaseOrder', '*', '1', 0], ['MaterialLot', 'GoodsReceipt', '*', '0..1', 0], ['StockCount', 'MaterialLot', '*', '*', 0],
  // tham chiếu giữa các dịch vụ (lưu mã UUID / ObjectId, không có khóa ngoại)
  ['Appointment', 'PatientProfile', '*', '1', 0], ['Appointment', 'User', '*', '1', 0], ['Consultation', 'User', '*', '1', 0],
  ['CustomerPackage', 'User', '*', '1', 0], ['ServiceSession', 'PatientProfile', '*', '1', 0], ['PatientSafety', 'PatientProfile', '0..1', '1', 0],
  ['SafetyRule', 'Product', '*', '*', 0], ['PointTransaction', 'User', '*', '1', 0], ['WorkShift', 'User', '*', '1', 0], ['PayrollItem', 'User', '*', '1', 0],
  ['Order', 'User', '*', '1', 0], ['AiAnalysis', 'PatientProfile', '*', '1', 0], ['AiAnalysis', 'Appointment', '*', '0..1', 0],
  ['StaffFace', 'User', '0..1', '1', 0], ['ChatConsent', 'User', '0..1', '1', 0], ['PatientSummary', 'PatientProfile', '0..1', '1', 0],
  ['KnowledgeChunk', 'Product', '*', '0..1', 0], ['KnowledgeChunk', 'Article', '*', '0..1', 0], ['Article', 'User', '*', '1', 0], ['Banner', 'User', '*', '1', 0],
];
const W = (n) => Math.max(130, n.length * 11.5 + 34), H = 44;
const svcOf = Object.fromEntries(Object.entries(G).flatMap(([s, ns]) => ns.map((n) => [n, s])));

(async () => {
  const elk = new ELK();
  const COL = { identity: '#dbeafe', booking: '#dcfce7', commerce: '#fef3c7', 'ai-analysis': '#f3e8ff', media: '#fde2e4' };
  const graph = { id: 'root', layoutOptions: {
    'elk.algorithm': 'layered', 'elk.direction': 'LEFT', 'elk.edgeRouting': 'ORTHOGONAL',
    'elk.spacing.nodeNode': '22', 'elk.layered.spacing.nodeNodeBetweenLayers': '90', 'elk.spacing.edgeNode': '16', 'elk.spacing.edgeEdge': '10',
    'elk.layered.spacing.edgeNodeBetweenLayers': '14', 'elk.aspectRatio': '1.3', 'elk.layered.nodePlacement.strategy': 'NETWORK_SIMPLEX',
    'elk.layered.crossingMinimization.strategy': 'LAYER_SWEEP', 'elk.layered.thoroughness': '30', 'elk.layered.wrapping.strategy': 'MULTI_EDGE', 'elk.layered.wrapping.additionalEdgeSpacing': '20' },
    children: Object.keys(svcOf).map((n) => ({ id: n, width: W(n), height: Math.max(H, 22 * E.filter((e) => e[0] !== e[1] && (e[0] === n || e[1] === n)).length) })),
    edges: E.filter((e) => e[0] !== e[1]).map((e, i) => ({ id: 'e' + i, sources: [e[0]], targets: [e[1]] })) };
  const L = await elk.layout(graph);
  const pos = {}; const groups = [];
  for (const c of L.children) pos[c.id] = { x: c.x, y: c.y, w: c.width, h: c.height };
  const edges = (L.edges || []).map((e) => ({ e, ox: 0, oy: 0 }));
  const pad = 30, top = 110;
  const Wt = L.width + pad * 2, Ht = L.height + top + 80;
  const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
  let s = `<svg xmlns="http://www.w3.org/2000/svg" width="${Wt}" height="${Ht}" font-family="Arial"><rect width="100%" height="100%" fill="#fff"/>`;
  s += `<text x="${Wt / 2}" y="42" text-anchor="middle" font-size="26" font-weight="bold">Sơ đồ domain: các thực thể chính và quan hệ</text><g transform="translate(${pad},${top})">`;
  { let lx = 0; s = s.replace('<g transform', Object.entries(COL).map(([k, c]) => { const t = `<rect x="${pad + lx}" y="62" width="22" height="22" fill="${c}" stroke="#222"/><text x="${pad + lx + 30}" y="80" font-size="17">${k}${k === 'ai-analysis' ? ' (MongoDB)' : ''}</text>`; lx += k.length * 10 + 120; return t; }).join('') + '<g transform'); }
  for (const g of groups) {
    s += `<rect x="${g.x}" y="${g.y}" width="${g.width}" height="${g.height}" rx="10" fill="#f6f8fa" stroke="#9aa5b1" stroke-width="1.6"/>`;
    s += `<text x="${g.x + 16}" y="${g.y + 28}" font-size="19" font-weight="bold" fill="#0f5e59">${g.id.slice(2)}${g.id === 'g_ai-analysis' ? ' (MongoDB)' : ''}</text>`;
  }
  const lab = (p, q, t) => {
    const dx = Math.sign(q.x - p.x), dy = Math.sign(q.y - p.y);
    const x = p.x + dx * 6 + (dy ? 5 : 0), y = p.y + dy * 18 + (dx ? -4 : 0);
    return `<text x="${x}" y="${y}" font-size="14" font-weight="bold" fill="#0f766e" text-anchor="${dx < 0 ? 'end' : 'start'}">${t}</text>`;
  };
  const idx = Object.fromEntries(E.filter((e) => e[0] !== e[1]).map((e, i) => ['e' + i, e]));
  for (const { e, ox, oy } of edges) {
    const d = idx[e.id];
    for (const sec of e.sections || []) {
      const pts = [sec.startPoint, ...(sec.bendPoints || []), sec.endPoint].map((p) => ({ x: p.x + ox, y: p.y + oy }));
      s += `<polyline points="${pts.map((p) => `${p.x},${p.y}`).join(' ')}" fill="none" stroke="#444" stroke-width="1.6" ${d[4] ? '' : 'stroke-dasharray="7 5"'}/>`;
      s += lab(pts[0], pts[1], d[2]) + lab(pts[pts.length - 1], pts[pts.length - 2], d[3]);
    }
  }
  // quan hệ tự thân SafetyRule (thay thế bản cũ)
  const sr = pos.SafetyRule;
  s += `<path d="M${sr.x + sr.w},${sr.y + 12} h22 v${sr.h - 24} h-22" fill="none" stroke="#444" stroke-width="1.6" stroke-dasharray="7 5"/><text x="${sr.x + sr.w + 4}" y="${sr.y + 10}" font-size="13" font-weight="bold" fill="#0f766e">0..1</text><text x="${sr.x + sr.w + 4}" y="${sr.y + sr.h + 2}" font-size="13" font-weight="bold" fill="#0f766e">*</text>`;
  for (const [n, p] of Object.entries(pos)) {
    s += `<rect x="${p.x}" y="${p.y}" width="${p.w}" height="${p.h}" rx="6" fill="${COL[svcOf[n]]}" stroke="#222" stroke-width="1.6"/><text x="${p.x + p.w / 2}" y="${p.y + p.h / 2 + 6}" text-anchor="middle" font-size="17" font-weight="bold">${esc(n)}</text>`;
  }
  s += '</g>';
  const ly = Ht - 34;
  s += `<line x1="${pad}" y1="${ly}" x2="${pad + 50}" y2="${ly}" stroke="#444" stroke-width="1.6"/><text x="${pad + 60}" y="${ly + 5}" font-size="16">Khóa ngoại trong cùng cơ sở dữ liệu</text>`;
  s += `<line x1="${pad + 360}" y1="${ly}" x2="${pad + 410}" y2="${ly}" stroke="#444" stroke-width="1.6" stroke-dasharray="7 5"/><text x="${pad + 420}" y="${ly + 5}" font-size="16">Tham chiếu bằng mã (UUID / ObjectId), gồm cả giữa các dịch vụ. 1, 0..1, * : bản số</text>`;
  s += '</svg>';
  fs.writeFileSync(OUT + '/domain.svg', s);
  const b = await puppeteer.launch({ executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: 'new' });
  const p = await b.newPage();
  await p.setViewport({ width: Math.ceil(Wt), height: Math.ceil(Ht), deviceScaleFactor: 1.6 });
  await p.setContent(`<html><body style="margin:0">${s}</body></html>`);
  await p.screenshot({ path: OUT + '/domain.png', clip: { x: 0, y: 0, width: Math.ceil(Wt), height: Math.ceil(Ht) } });
  await b.close();
  console.log('domain', Math.ceil(Wt), 'x', Math.ceil(Ht), 'edges', E.length);
})().catch((e) => { console.error(e); process.exit(1); });
