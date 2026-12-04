// Sơ đồ use case tổng quát MỘT hình (như bản v1), tác nhân chia hai bên, nét đen trắng theo mẫu.
// Cột ngoài: use case nối trực tiếp tác nhân; cột trong: use case «include»/«extend» đặt cùng hàng với use case gốc.
// "Đăng nhập" ở giữa, đường nối đi theo khe giữa các hàng nên không cắt elip.
const fs = require('fs');
const puppeteer = require('puppeteer-core');
const src = fs.readFileSync(__dirname + '/usecase-data.js', 'utf8');
const bands = eval(src.slice(src.indexOf('const bands = ') + 14, src.indexOf('];', src.indexOf('const bands = ')) + 1));
const B = Object.fromEntries(bands.map((b) => [b.id, b]));
const ORDER = { Customer: ['c0', 'c1', 'c4', 'c12', 'c2', 'c3', 'c6', 'c7', 'c5', 'c8', 'c9', 'c10', 'c13', 'c14', 'c15', 'c11', 'c16', 'c17', 'c18', 'c19'] };
for (const [id, ord] of Object.entries(ORDER)) { const u = B[id].u; B[id].u = [...ord.map((k) => u.find((x) => x[0] === k)).filter(Boolean), ...u.filter((x) => !ord.includes(x[0]))]; }
const LOGIN = new Set(['c0', 's0', 'e0', 'm0']);
const LEFT = ['Guest', 'Customer', 'Manager'], RIGHT = ['Staff', 'Doctor', 'CSKH', 'Tech', 'Sales', 'Expert'];
const OUT = process.argv[2] || __dirname + '/../usecase.png';
const W = 1500, ROW = 54, EH = 38, FS = 16, GAPB = 18, TOP = 96;
const AXL = 62, AXR = W - 62;
const OUTW = 310, INW = 210;
const cxOL = 150 + OUTW / 2, cxIL = 150 + OUTW + 38 + INW / 2;
const cxOR = W - 150 - OUTW / 2, cxIR = W - 150 - OUTW - 38 - INW / 2;
const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
const isPartner = (rel) => rel === 'target' || (Array.isArray(rel) && rel[0] === 'extend');
// Xếp hàng cho từng bên
function layout(ids, left) {
  const cxO = left ? cxOL : cxOR, cxI = left ? cxIL : cxIR;
  const pos = {}, actors = {}, inner = {};
  let r = 0, y = TOP + 40 + ROW + 6;
  for (const id of ids) {
    const u = B[id].u.filter(([k]) => !LOGIN.has(k));
    const outer = u.filter(([, , rel]) => !isPartner(rel));
    const partners = u.filter(([, , rel]) => isPartner(rel));
    const y0 = y;
    outer.forEach(([k]) => { pos[k] = { x: cxO, y, w: OUTW }; y += ROW; });
    // đối tác: cùng hàng với use case liên quan (gốc của extend / nguồn include)
    for (const [k, , rel] of partners) {
      let anchor;
      if (rel === 'target') anchor = u.filter(([, , r2]) => Array.isArray(r2) && r2[0] === 'include' && r2[1] === k).map(([kk]) => pos[kk]);
      else anchor = [pos[rel[1]]];
      anchor = anchor.filter(Boolean);
      let yy = anchor.length ? anchor.reduce((s, p) => s + p.y, 0) / anchor.length : y0;
      yy = y0 + Math.round((yy - y0) / ROW) * ROW;
      while (inner[yy]) yy += ROW;
      inner[yy] = k; pos[k] = { x: cxI, y: yy, w: INW };
    }
    const yEnd = Math.max(y, ...Object.keys(inner).map(Number).filter((v) => v >= y0).map((v) => v + ROW));
    actors[id] = { x: left ? AXL : AXR, y: (y0 + yEnd - ROW) / 2 };
    y = yEnd + GAPB;
  }
  return { pos, actors, h: y };
}
const L = layout(LEFT, true), R = layout(RIGHT, false);
const pos = { ...L.pos, ...R.pos }, actors = { ...L.actors, ...R.actors };
const H0 = Math.max(L.h, R.h);
// Đăng nhập ở giữa, chỗ trống giữa hai cột trong
const login = { x: W / 2, y: TOP + 34, w: 220 };
const lines = [], shapes = [], rels = [];
const ell = (p, label, bold) => {
  const ww = p.w; const lns = []; let cur = '';
  label.split(' ').forEach((w) => { const t = (cur + ' ' + w).trim(); if (t.length * FS * 0.5 > ww - 30 && cur) { lns.push(cur); cur = w; } else cur = t; });
  lns.push(cur);
  const fs2 = lns.length > 1 ? FS - 1.5 : FS;
  return `<ellipse cx="${p.x}" cy="${p.y}" rx="${ww / 2}" ry="${EH / 2}" fill="#fff" stroke="#000" stroke-width="1.4"/>` +
    lns.map((l, i) => `<text x="${p.x}" y="${p.y + fs2 * 0.36 + (i - (lns.length - 1) / 2) * (fs2 + 1)}" text-anchor="middle" font-size="${fs2}" ${bold ? 'font-weight="bold"' : ''} fill="#000">${esc(l)}</text>`).join('');
};
// điểm trên mép elip theo hướng (dx, dy)
const edge = (p, dx, dy) => { const len = Math.hypot(dx, dy) || 1, ux = dx / len, uy = dy / len; const t = 1 / Math.sqrt((ux * ux) / ((p.w / 2) ** 2) + (uy * uy) / ((EH / 2) ** 2)); return [p.x + ux * t, p.y + uy * t]; };
for (const [ids, side] of [[LEFT, 'L'], [RIGHT, 'R']]) {
  for (const id of ids) {
    const a = actors[id];
    for (const [k, label, rel] of B[id].u) {
      if (LOGIN.has(k)) continue;
      const p = pos[k];
      if (!isPartner(rel)) {
        const ex = side === 'L' ? p.x - p.w / 2 : p.x + p.w / 2;
        lines.push(`<line x1="${a.x + (side === 'L' ? 22 : -22)}" y1="${a.y}" x2="${ex}" y2="${p.y}" stroke="#000" stroke-width="1"/>`);
      }
      shapes.push(ell(p, label));
      if (Array.isArray(rel)) {
        const q = pos[rel[1]];
        const [x1, y1] = edge(p, q.x - p.x, q.y - p.y), [x2, y2] = edge(q, p.x - q.x, p.y - q.y);
        const mx = (x1 + x2) / 2, my = (y1 + y2) / 2;
        const vertical = Math.abs(x1 - x2) < 10;
        const lx = vertical ? mx + 6 : mx, ly = vertical ? my + 4 : (Math.abs(y1 - y2) < 6 ? p.y - EH / 2 - 3 : my - 4);
        const clash = (globalThis.LBLS = globalThis.LBLS || []).some(([a, b, t]) => t === rel[0] && Math.abs(a - lx) < 70 && Math.abs(b - ly) < 30);
        globalThis.LBLS.push([lx, ly, rel[0]]);
        rels.push(`<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="#000" stroke-width="1.1" stroke-dasharray="6 4" marker-end="url(#open)"/>` + (clash ? '' :
          `<text x="${vertical ? mx + 6 : mx}" y="${vertical ? my + 4 : (Math.abs(y1 - y2) < 6 ? p.y - EH / 2 - 3 : my - 4)}" text-anchor="${vertical ? 'start' : 'middle'}" font-size="12.5" fill="#000" stroke="#fff" stroke-width="3" paint-order="stroke">«${rel[0]}»</text>`));
      }
    }
  }
}
// Đăng nhập: đường gấp khúc theo khe giữa các hàng
shapes.push(ell(login, 'Đăng nhập', true));
const loginActors = ['Customer', 'Manager', 'Staff', 'Expert'];
const occupiedInner = (side, y) => Object.values(side === 'L' ? L.pos : R.pos).some((p) => p.x === (side === 'L' ? cxIL : cxIR) && Math.abs(p.y - y) < EH / 2 + 3);
loginActors.forEach((id, i) => {
  const a = actors[id], side = LEFT.includes(id) ? 'L' : 'R';
  // khe ngay dưới tác nhân (giữa hai hàng)
  const ys = Object.values(side === 'L' ? L.pos : R.pos).map((p) => p.y).sort((m, n) => m - n);
  let gy = ys.reduce((best, y) => (Math.abs(y + ROW / 2 - a.y) < Math.abs(best - a.y) ? y + ROW / 2 : best), ys[0] + ROW / 2);
  const gxs = side === 'L' ? 150 - 22 - i * 7 : W - 150 + 22 + i * 7;
  const cx = W / 2 + (i - 2) * 8;
  const ty = login.y + EH / 2;
  lines.push(`<path d="M ${a.x + (side === 'L' ? 22 : -22)} ${a.y + 14} L ${gxs} ${a.y + 14} L ${gxs} ${gy} L ${cx} ${gy} L ${cx} ${ty}" fill="none" stroke="#000" stroke-width="1"/>`);
});
// tác nhân
const actorSvg = Object.entries(actors).map(([id, { x, y }]) => {
  const t = y - 40;
  const nm = B[id].name.split(' ').reduce((acc, w) => { const l = acc[acc.length - 1]; if (l && (l + ' ' + w).length <= 12) acc[acc.length - 1] = l + ' ' + w; else acc.push(w); return acc; }, []);
  return `<g stroke="#000" stroke-width="1.6" fill="#fff"><circle cx="${x}" cy="${t}" r="10"/><line x1="${x}" y1="${t + 10}" x2="${x}" y2="${t + 40}"/><line x1="${x - 18}" y1="${t + 20}" x2="${x + 18}" y2="${t + 20}"/><line x1="${x}" y1="${t + 40}" x2="${x - 14}" y2="${t + 62}"/><line x1="${x}" y1="${t + 40}" x2="${x + 14}" y2="${t + 62}"/></g>` +
    nm.map((l, i) => `<text x="${x}" y="${t + 80 + i * 17}" text-anchor="middle" font-size="${FS}" fill="#000">${esc(l)}</text>`).join('');
}).join('');
// tổng quát hóa: đi theo lề ngoài
let gens = '';
const gen = (c, p, side, k) => {
  const a = actors[c], b = actors[p];
  const gx = side === 'L' ? 14 + k * 6 : W - 14 - k * 6;
  const ax = side === 'L' ? a.x - 20 : a.x + 20, bx = side === 'L' ? b.x - 20 : b.x + 20;
  gens += `<path d="M ${ax} ${a.y - 30} L ${gx} ${a.y - 30} L ${gx} ${b.y - 30} L ${bx - (side === 'L' ? 0 : 0)} ${b.y - 30}" fill="none" stroke="#000" stroke-width="1.1" marker-end="url(#tri)"/>`;
};
gen('Customer', 'Guest', 'L', 0);
['Doctor', 'CSKH', 'Tech', 'Sales'].forEach((c, i) => gen(c, 'Staff', 'R', i));
const H = H0 + 20;
const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}">
<defs><marker id="open" viewBox="0 0 12 12" refX="11" refY="6" markerWidth="10" markerHeight="10" orient="auto"><path d="M0,0 L12,6 L0,12" fill="none" stroke="#000" stroke-width="1.6"/></marker>
<marker id="tri" viewBox="0 0 14 14" refX="13" refY="7" markerWidth="13" markerHeight="13" orient="auto"><path d="M0,0 L14,7 L0,14 Z" fill="#fff" stroke="#000" stroke-width="1.4"/></marker></defs>
<rect width="100%" height="100%" fill="#fff"/>
<rect x="130" y="${TOP - 30}" width="${W - 260}" height="${H0 - TOP + 20}" fill="#fff" stroke="#000" stroke-width="1.6"/>
<text x="${W / 2}" y="${TOP - 8}" text-anchor="middle" font-size="18" font-weight="bold" fill="#000">HỆ THỐNG CHĂM SÓC VÀ KHÁM DA LIỄU GLOWSKIN O2O</text>
${lines.join('')}${shapes.join('')}${rels.join('')}${actorSvg}${gens}</svg>`;
(async () => {
  const b = await puppeteer.launch({ executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: 'new' });
  const p = await b.newPage();
  await p.setViewport({ width: W, height: H, deviceScaleFactor: 2 });
  await p.setContent(`<html><body style="margin:0;font-family:Arial,Helvetica,sans-serif">${svg}</body></html>`);
  await p.screenshot({ path: OUT });
  await b.close();
  console.log('ok', W, H, OUT);
})();
