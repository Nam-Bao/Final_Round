// Sơ đồ use case tổng quát (vẽ bằng SVG, xuất PNG). Mỗi dải = 1 tác nhân + các use case của tác nhân đó.
// u: [mã, tên, quan hệ?] — quan hệ: ['include'|'extend', mã đích]; use case là đích include / nguồn extend không nối trực tiếp với tác nhân
const fs = require('fs');
const puppeteer = require('puppeteer-core');
const OUT = 'D:/claude-tmp/claude/8d8bcaf40e94809c/71aa6ab9-85e3-4ae2-98dc-42c0bc5afd6d/scratchpad/shots/report/usecase.png';
const bands = [
  { id: 'Guest', name: 'Khách vãng lai', u: [['g1', 'Xem tin tức, thông tin phòng khám'], ['g2', 'Tìm kiếm'], ['g3', 'Đăng ký tài khoản'], ['g4', 'Xem sản phẩm, dịch vụ, gói liệu trình'], ['g5', 'Xem đội ngũ bác sĩ, đánh giá'], ['g6', 'Xem khuyến mãi'], ['g7', 'Sàng lọc da bằng AI (giới hạn lượt)'], ['g8', 'Hỏi chatbot AI (có trích nguồn)']] },
  { id: 'Customer', name: 'Khách hàng', parent: 'Guest', u: [
    ['c0', 'Đăng nhập'], ['c1', 'Đặt lịch khám bác sĩ', ['include', 'c2']], ['c2', 'Thanh toán (VietQR)', 'target'], ['c3', 'Dùng điểm GlowSkin', ['extend', 'c2']],
    ['c7', 'Hủy / đổi lịch', ['extend', 'c6']], ['c6', 'Quản lý lịch khám'], ['c4', 'Đặt lịch tư vấn chuyên gia', ['include', 'c2']], ['c12', 'Mua mỹ phẩm', ['include', 'c2']],
    ['c5', 'Khám trực tiếp / trực tuyến'], ['c8', 'Xem kết quả khám, sổ lịch khám'], ['c9', 'Tải phiếu thanh toán PDF', ['extend', 'c8']], ['c10', 'Theo dõi gói liệu trình'],
    ['c14', 'Tự hủy đơn, hoàn trả / đổi hàng', ['extend', 'c13']], ['c13', 'Quản lý đơn hàng'], ['c15', 'Tải hóa đơn PDF', ['extend', 'c13']], ['c11', 'Quản lý hồ sơ người khám hộ'],
    ['c16', 'Cho chatbot xem dữ liệu riêng (đồng ý / thu hồi)'], ['c17', 'Chat với CSKH'], ['c18', 'Đánh giá dịch vụ, sản phẩm'], ['c19', 'Quản lý thông tin cá nhân, điểm'] ] },
  { id: 'Staff', name: 'Nhân viên', u: [['s0', 'Đăng nhập'], ['s1', 'Xem lịch làm việc'], ['s2', 'Gửi đơn nghỉ / đổi ca / về sớm'], ['s3', 'Chấm công QR + khuôn mặt, giải trình'], ['s4', 'Xem phiếu lương'], ['s5', 'Hỏi quy trình nội bộ (AI)'], ['s6', 'Đăng ký ảnh khuôn mặt chấm công']] },
  { id: 'Doctor', name: 'Bác sĩ', parent: 'Staff', u: [
    ['d1', 'Quản lý hàng chờ khám'], ['d2', 'Xem sổ y bạ'], ['d3', 'Tóm tắt hồ sơ bằng AI', ['extend', 'd2']], ['d6', 'Xác nhận soi da AI'],
    ['d4', 'Chẩn đoán, kê đơn, chỉ định liệu trình', ['include', 'd5']], ['d5', 'Kiểm tra chống chỉ định, AI rà soát đơn', 'target'], ['d7', 'Xem xét / đề xuất quy tắc an toàn'], ['d8', 'Viết bài gửi duyệt']] },
  { id: 'CSKH', name: 'Chăm sóc khách hàng', parent: 'Staff', u: [
    ['k1', 'Tiếp nhận khách (hẹn, đến thẳng)'], ['k2', 'Sàng lọc an toàn, ghi đồng ý AI'], ['k3', 'Quản lý lịch hẹn, hoàn cọc'], ['k4', 'Gọi chăm sóc khách'],
    ['k5', 'Thu tiền, chốt hóa đơn'], ['k6', 'Đối soát tiền vào, ghi hoàn tiền'], ['k7', 'Tư vấn khách qua chat'], ['k8', 'Nháp trả lời bằng AI', ['extend', 'k7']],
    ['k9', 'Quản lý lịch tư vấn chuyên gia'], ['k10', 'Quản lý hồ sơ khách hàng']] },
  { id: 'Tech', name: 'Kỹ thuật viên', parent: 'Staff', u: [
    ['t1', 'Xem khách làm dịch vụ'], ['t2', 'Thực hiện buổi dịch vụ', ['include', 't3']], ['t3', 'Ghi vật tư, ảnh sau buổi', 'target'], ['t4', 'Đề xuất nhập vật tư'], ['t5', 'Kiểm vật tư hàng tháng']] },
  { id: 'Sales', name: 'Nhân viên bán hàng', parent: 'Staff', u: [
    ['b1', 'Xử lý đơn hàng (duyệt, GHN)'], ['b2', 'Hủy đơn, hoàn tiền / hoàn điểm', ['extend', 'b1']], ['b3', 'Xử lý hoàn trả, đổi hàng'], ['b8', 'Đề xuất nhập mỹ phẩm'],
    ['b4', 'Bán tại quầy có sàng lọc an toàn'], ['b5', 'Gợi ý sản phẩm bằng AI', ['extend', 'b4']], ['b6', 'Nhận hàng nhập, lập biên bản'], ['b7', 'Kiểm kho mỹ phẩm hàng tuần']] },
  { id: 'Expert', name: 'Chuyên gia', u: [['e0', 'Đăng nhập'], ['e1', 'Tư vấn trực tuyến qua video'], ['e2', 'Gửi kết quả tư vấn'], ['e3', 'Xem lịch tư vấn, thù lao']] },
  { id: 'Manager', name: 'Quản lý chung', u: [
    ['m0', 'Đăng nhập'], ['m1', 'Xem tổng quan, báo cáo doanh thu / điểm'], ['m2', 'Phân ca, duyệt đơn nghỉ'], ['m3', 'Quản lý chấm công, duyệt giải trình'],
    ['m4', 'Tính lương, chi trả'], ['m5', 'Quản lý hồ sơ nhân sự'], ['m6', 'Quản lý dịch vụ, gói, tư vấn chuyên gia'], ['m7', 'Quản lý kho, sản phẩm, vật tư, lô'],
    ['m8', 'Duyệt đề xuất nhập hàng'], ['m9', 'Đặt hàng nhà cung cấp (email + PDF)', ['include', 'm10']], ['m10', 'Quản lý nhà cung cấp', 'target'], ['m11', 'Kiểm tra biên bản nhận hàng, chốt kiểm kho / vật tư'],
    ['m12', 'Quản lý khuyến mãi, mã nội bộ'], ['m13', 'Quản lý trang, kho kiến thức AI'], ['m14', 'Soạn, duyệt quy tắc an toàn'], ['m15', 'Đối chiếu hoàn tiền'],
    ['m16', 'Quản lý người dùng, phân quyền'], ['m17', 'Xem lịch sử email, gửi lại']] },
];

const W = 2000, LEFT = 290, RIGHT = 1960, COLS = 4, EW = 370, EH = 78, ROWH = 104, PAD = 26;
const colX = (c) => LEFT + (RIGHT - LEFT) / COLS * (c + 0.5);
let y = 110;
const pos = {}, actors = {};
for (const b of bands) {
  const rows = Math.ceil(b.u.length / COLS);
  const h = rows * ROWH + PAD * 2;
  b.y = y; b.h = h;
  b.u.forEach(([id], i) => { pos[id] = { x: colX(i % COLS), y: y + PAD + Math.floor(i / COLS) * ROWH + ROWH / 2 }; });
  actors[b.id] = { x: 120, y: y + h / 2 };
  y += h;
}
pos.g8x = pos.g8;
const H = y + 90;
const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
const lines = [], shapes = [], rels = [];
for (const b of bands) {
  const a = actors[b.id];
  for (const [id, , rel] of b.u) {
    const direct = !(rel === 'target' || (Array.isArray(rel) && rel[0] === 'extend'));
    if (direct) lines.push(`<line x1="${a.x + 34}" y1="${a.y - 10}" x2="${pos[id].x}" y2="${pos[id].y}" stroke="#7b8794" stroke-width="1.6"/>`);
    if (Array.isArray(rel)) {
      const p = pos[id], q = pos[rel[1]];
      const dx = q.x - p.x, dy = q.y - p.y, len = Math.hypot(dx, dy) || 1;
      // từ mép elip này tới mép elip kia (xấp xỉ theo bán kính elip)
      const rr = (ux, uy) => 1 / Math.sqrt((ux * ux) / ((EW / 2) ** 2) + (uy * uy) / ((EH / 2) ** 2));
      const ux = dx / len, uy = dy / len;
      const s = rr(ux, uy), e = rr(ux, uy);
      const x1 = p.x + ux * s, y1 = p.y + uy * s, x2 = q.x - ux * e, y2 = q.y - uy * e;
      rels.push(`<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="#0f766e" stroke-width="2" stroke-dasharray="8 6" marker-end="url(#open)"/>` +
        `<text x="${(x1 + x2) / 2}" y="${(y1 + y2) / 2 - 8}" text-anchor="middle" font-size="16" fill="#0f766e" font-style="italic">«${rel[0]}»</text>`);
    }
  }
  b.u.forEach(([id, label]) => {
    const p = pos[id];
    const words = label.split(' '); const lns = []; let cur = '';
    words.forEach((w) => { if ((cur + ' ' + w).trim().length > 30) { lns.push(cur.trim()); cur = w; } else cur += ' ' + w; });
    lns.push(cur.trim());
    shapes.push(`<ellipse cx="${p.x}" cy="${p.y}" rx="${EW / 2}" ry="${EH / 2}" fill="#fff" stroke="#0f766e" stroke-width="2"/>` +
      lns.map((l, i) => `<text x="${p.x}" y="${p.y + 6 + (i - (lns.length - 1) / 2) * 21}" text-anchor="middle" font-size="18" fill="#111">${esc(l)}</text>`).join(''));
  });
}
const actorSvg = bands.map((b) => {
  const { x, y: ay } = actors[b.id];
  const t = ay - 46;
  return `<g stroke="#222" stroke-width="2.4" fill="none"><circle cx="${x}" cy="${t}" r="13"/><line x1="${x}" y1="${t + 13}" x2="${x}" y2="${t + 50}"/><line x1="${x - 22}" y1="${t + 26}" x2="${x + 22}" y2="${t + 26}"/><line x1="${x}" y1="${t + 50}" x2="${x - 18}" y2="${t + 76}"/><line x1="${x}" y1="${t + 50}" x2="${x + 18}" y2="${t + 76}"/></g>` +
    b.name.split(' ').reduce((acc, w) => { const last = acc[acc.length - 1]; if (last && (last + ' ' + w).length <= 14) acc[acc.length - 1] = last + ' ' + w; else acc.push(w); return acc; }, [])
      .map((l, i) => `<text x="${x}" y="${t + 100 + i * 21}" text-anchor="middle" font-size="18" font-weight="bold" fill="#111">${esc(l)}</text>`).join('');
}).join('');
// Tổng quát hóa tác nhân (mũi tên tam giác rỗng), vẽ vòng bên trái
const gens = bands.filter((b) => b.parent).map((b, i) => {
  const c = actors[b.id], p = actors[b.parent];
  const gx = 34 + (i % 3) * 10;
  return `<path d="M ${c.x - 26} ${c.y - 20} H ${gx} V ${p.y - 6} H ${p.x - 30}" fill="none" stroke="#444" stroke-width="1.8" marker-end="url(#tri)"/>`;
}).join('');
const sep = bands.slice(1).map((b) => `<line x1="${LEFT - 30}" y1="${b.y}" x2="${RIGHT + 10}" y2="${b.y}" stroke="#cfe3df" stroke-width="1.5" stroke-dasharray="6 6"/>`).join('');

const html = `<!doctype html><html><body style="margin:0;background:#fff;font-family:Arial,Helvetica,sans-serif">
<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}">
<defs><marker id="open" viewBox="0 0 12 12" refX="11" refY="6" markerWidth="12" markerHeight="12" orient="auto"><path d="M0,0 L12,6 L0,12" fill="none" stroke="#0f766e" stroke-width="2"/></marker>
<marker id="tri" viewBox="0 0 14 14" refX="13" refY="7" markerWidth="16" markerHeight="16" orient="auto"><path d="M0,0 L14,7 L0,14 Z" fill="#fff" stroke="#444" stroke-width="1.6"/></marker></defs>
<text x="${W / 2}" y="44" text-anchor="middle" font-size="30" font-weight="bold" fill="#222">Sơ đồ use case tổng quát hệ thống GlowSkin O2O</text>
<rect x="${LEFT - 30}" y="80" width="${RIGHT - LEFT + 40}" height="${y - 60}" rx="18" fill="#f2faf8" stroke="#0f766e" stroke-width="2.5"/>
<text x="${RIGHT}" y="104" text-anchor="end" font-size="18" font-weight="bold" fill="#0f766e">Hệ thống chăm sóc và khám da liễu O2O</text>
${sep}${lines.join('')}${shapes.join('')}${rels.join('')}${actorSvg}${gens}
<text x="${LEFT - 30}" y="${y + 50}" font-size="17" fill="#444">Khách hàng kế thừa use case của khách vãng lai; bác sĩ, CSKH, kỹ thuật viên, nhân viên bán hàng kế thừa use case của nhân viên (mũi tên tam giác rỗng). Nét đứt: «include» / «extend».</text>
</svg></body></html>`;
(async () => {
  const b = await puppeteer.launch({ executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: 'new' });
  const p = await b.newPage();
  await p.setViewport({ width: W, height: H, deviceScaleFactor: 1.5 });
  await p.setContent(html);
  await p.screenshot({ path: OUT });
  await b.close();
  console.log('ok', W, H, Object.keys(pos).length - 1, 'use case');
})();
