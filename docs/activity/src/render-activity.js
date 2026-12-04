// Vẽ sơ đồ hoạt động (swimlane) - bản 11: nhánh rẽ đi qua nhiều làn, có điều kiện lồng nhau
// Luồng chính thẳng cột (cột 0 của mỗi làn); nhánh rẽ ra các cột bên ngoài (1, 2, ...); hình thoi rỗng, điều kiện ghi trên mũi tên
// node act11.js [UCxx ...]
const fs = require('fs');
const path = require('path');
const puppeteer = require('puppeteer-core');
const SPECS = require('./activity-uc01-38.js');
const OUT = path.join(__dirname, 'out');
fs.mkdirSync(OUT, { recursive: true });

function pageCode(spec) {
  const F = 15, LH = 19, MW = 210, SW = 180, PADX = 26, GAP = 30, SGAP = 22, HEAD = 40, DH = 15, TOPM = 18, CG = 24;
  const cv = document.createElement('canvas').getContext('2d');
  cv.font = `${F}px Arial`;
  const wrap = (t, w) => {
    const out = []; let line = '';
    for (const word of t.split(' ')) {
      const tryL = line ? line + ' ' + word : word;
      if (cv.measureText(tryL).width > w && line) { out.push(line); line = word; } else line = tryL;
    }
    if (line) out.push(line);
    return out;
  };
  const lanes = spec.lanes; const L = lanes.length;
  const laneIdx = Object.fromEntries(lanes.map((l, i) => [l.k, i]));
  const outward = (li) => (li === 0 && L > 1 ? -1 : 1);
  const nodes = []; const byId = {}; const edges = []; const loops = []; const merges = [];
  const occ = lanes.map(() => []);           // occ[li][c]: đáy ô thấp nhất ở cột c (Infinity: cột đang giữ cho đường nhập về)
  const pending = [];                         // {id, li, c, bottom}
  const tracks = lanes.map(() => 0); const trackOf = {};
  const mk = (o) => { nodes.push(o); if (o.id) byId[o.id] = o; return o; };
  const act = (laneKey, text, c) => { const w = c ? SW : MW; const lines = wrap(text, w - 20); return { kind: 'act', lane: laneKey, lines, w, h: Math.max(38, lines.length * LH + 16), col: c }; };
  const norm = (it, dl) => (typeof it === 'string' ? { lane: dl, t: it } : it);
  const lanesOf = (items, dl) => { const s = new Set([laneIdx[dl]]); for (const it of items || []) { const n = norm(it, dl); s.add(laneIdx[n.lane]); if (n.d) for (const x of lanesOf(n.steps, n.lane)) s.add(x); } return [...s]; };
  const finite = (li, from) => occ[li].slice(from).filter((v) => v !== undefined && v !== Infinity);
  const usedCol = (li, c) => { while (occ[li].length <= c) occ[li].push(undefined); };

  // chạy một chuỗi hoạt động ở cột c; start: {prev, guard, side: dec nếu ô đầu nối từ nhánh của hình thoi}
  function chain(items, dlane, c, y, prev, guard, sideDec, sideGuard) {
    let first = true;
    for (const raw of items) {
      const it = norm(raw, dlane);
      if (it.d) {
        const dl = laneIdx[it.lane];
        if (c === 0) { const lis = lanesOf(it.steps, it.lane); const f = lis.flatMap((li) => finite(li, 1)).concat(pending.filter((q) => lis.includes(q.li) && occ[q.li][q.c] === Infinity).map((q) => q.bottom)); if (f.length) y = Math.max(y, Math.max(...f) + 16 - DH); }
        else { usedCol(dl, c); if (occ[dl][c] !== undefined && occ[dl][c] !== Infinity) y = Math.max(y, occ[dl][c] + SGAP); }
        const d = mk({ kind: 'dec', lane: it.lane, w: DH * 2, h: DH * 2, y, col: c });
        const nBefore = nodes.length;
        if (c > 0) { usedCol(dl, c); occ[dl][c] = Math.max(occ[dl][c] || 0, y + 2 * DH); }
        if (first && sideDec) edges.push({ from: sideDec, to: d, side: true, guard: sideGuard }); else edges.push({ from: prev, to: d, guard });
        first = false;
        const cy = d.y + DH;
        // cột cho nhánh: cột ngoài kế tiếp còn trống ở làn của hình thoi
        let sc = c + 1; usedCol(dl, sc); while (occ[dl][sc] === Infinity) { sc++; usedCol(dl, sc); }
        const steps = it.steps || [];
        let last = null; let lastGuard = null;
        if (steps.length) {
          const r = chain(steps, it.lane, sc, cy + 26, null, null, d, it.g);
          last = r.prev; lastGuard = r.guard;
        }
        if (it.end === 'end') {
          const li = last ? laneIdx[last.lane] : dl; usedCol(li, sc);
          let ey = last ? last.y + last.h + SGAP - 4 : cy + 26;
          if (occ[li][sc] !== undefined && occ[li][sc] !== Infinity) ey = Math.max(ey, occ[li][sc] + SGAP - 4);
          const e = mk({ kind: 'end', lane: lanes[li].k, col: sc, w: 26, h: 26, y: ey });
          occ[li][sc] = Math.max(occ[li][sc] || 0, ey + 26);
          if (last) edges.push({ from: last, to: e, guard: lastGuard }); else edges.push({ from: d, to: e, side: true, guard: it.g });
        } else if (it.end && it.end.to) {
          const src = last || d; const li = laneIdx[src.lane];
          const tk = li + ':' + it.end.to; if (trackOf[tk] === undefined) trackOf[tk] = tracks[li]++;
          loops.push({ from: src, toId: it.end.to, lane: li, track: trackOf[tk], guard: last ? lastGuard : it.g, fromSide: !last });
        } else if (it.end && it.end.merge) {
          const src = last || d; const li = laneIdx[src.lane]; usedCol(li, sc);
          const bottom = last ? last.y + last.h : cy + 6;
          pending.push({ id: it.end.merge, li, c: sc, bottom });
          occ[li][sc] = Infinity;
          merges.push({ from: src, toId: it.end.merge, col: sc, guard: last ? lastGuard : it.g, fromSide: !last });
        }
        prev = d; guard = it.mg;
        y = d.y + 2 * DH + (c === 0 ? GAP + 8 : SGAP + 8);
        // nhánh đi qua nhiều làn: luồng tiếp theo đặt dưới đáy nhánh để đường nối ngang không cắt ô
        const brNodes = nodes.slice(nBefore);
        if (new Set(brNodes.map((n) => n.lane)).size > 1) y = Math.max(y, ...brNodes.map((n) => n.y + n.h + (c === 0 ? GAP : SGAP)));
        continue;
      }
      const li = laneIdx[it.lane];
      if (c > 0) { usedCol(li, c); if (occ[li][c] !== undefined && occ[li][c] !== Infinity) y = Math.max(y, occ[li][c] + SGAP); }
      const pm = pending.filter((q) => q.id === it.id);
      if (pm.length) y = Math.max(y, ...pm.map((q) => q.bottom + 26));
      const n = mk({ ...act(it.lane, it.t, c), id: it.id, y });
      for (const q of pm) occ[q.li][q.c] = Math.max(n.y - 30, 0);
      if (c > 0) occ[li][c] = Math.max(occ[li][c] || 0, n.y + n.h);
      if (first && sideDec) edges.push({ from: sideDec, to: n, side: true, guard: sideGuard }); else if (prev) edges.push({ from: prev, to: n, guard });
      first = false;
      prev = n; guard = null; y = n.y + n.h + (c === 0 ? GAP : SGAP);
    }
    return { prev, guard, y };
  }
  let y = HEAD + TOPM;
  const start = mk({ kind: 'start', lane: spec.flow[0].lane, w: 24, h: 24, y, col: 0 });
  y += 24 + GAP - 6;
  const r = chain(spec.flow, spec.flow[0].lane, 0, y, start, null, null, null);
  const end = mk({ kind: 'end', lane: r.prev.lane, w: 26, h: 26, y: r.y, col: 0 });
  edges.push({ from: r.prev, to: end, guard: r.guard });
  const H = Math.max(...nodes.map((n) => n.y + n.h)) + 30;
  // ---- x ----
  cv.font = '13.5px Arial';
  const sideLab = lanes.map(() => 0);
  for (const e of edges) if (e.side && e.guard) { const li = laneIdx[e.from.lane]; sideLab[li] = Math.max(sideLab[li], cv.measureText(e.guard).width * 0.95); }
  cv.font = `${F}px Arial`;
  const nCols = lanes.map((_, li) => Math.max(0, occ[li].length - 1, ...nodes.filter((n) => laneIdx[n.lane] === li).map((n) => n.col || 0)));
  const sideSpan = (li) => nCols[li] * (SW + CG) + (tracks[li] ? tracks[li] * 16 + 14 : 0);
  const laneW = lanes.map((l, li) => Math.max(PADX + MW / 2 + DH + 6 + sideLab[li] + 16, MW + PADX * 2 + sideSpan(li), cv.measureText(l.name).width + 40));
  const laneX = []; let ax = 0; laneW.forEach((w) => { laneX.push(ax); ax += w; });
  const W = ax;
  const mainX = lanes.map((_, li) => (outward(li) < 0 ? laneX[li] + laneW[li] - PADX - MW / 2 : laneX[li] + PADX + MW / 2));
  const colX = (li, c) => (c ? mainX[li] + outward(li) * (MW / 2 + CG + SW / 2 + (c - 1) * (SW + CG)) : mainX[li]);
  for (const n of nodes) { const li = laneIdx[n.lane]; n.cx = colX(li, n.col || 0); n.x = n.cx - n.w / 2; }
  const trackX = (li, t) => mainX[li] + outward(li) * (MW / 2 + CG + nCols[li] * (SW + CG) + 4 + t * 16);
  // ---- vẽ ----
  const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  let s = `<svg xmlns="http://www.w3.org/2000/svg" width="${W + 2}" height="${H + 2}" font-family="Arial"><defs><marker id="ar" viewBox="0 0 10 10" refX="9.5" refY="5" markerWidth="9" markerHeight="9" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" fill="#222"/></marker></defs>`;
  s += `<rect x="0" y="0" width="${W + 2}" height="${H + 2}" fill="#fff"/><g transform="translate(1,1)">`;
  lanes.forEach((l, i) => {
    s += `<rect x="${laneX[i]}" y="0" width="${laneW[i]}" height="${H}" fill="none" stroke="#222" stroke-width="1.4"/>`;
    s += `<rect x="${laneX[i]}" y="0" width="${laneW[i]}" height="${HEAD - 6}" fill="#eef2f6" stroke="#222" stroke-width="1.4"/>`;
    s += `<text x="${laneX[i] + laneW[i] / 2}" y="${HEAD - 14}" text-anchor="middle" font-size="16" font-weight="bold">${esc(l.name)}</text>`;
  });
  let curEnds = [];
  const P = (pts) => { for (let i = 1; i < pts.length; i++) SEG.push({ a: pts[i - 1], b: pts[i], ends: curEnds }); return Pr(pts); };
  const Pr = (pts) => `<polyline points="${pts.map((p) => p.join(',')).join(' ')}" fill="none" stroke="#222" stroke-width="1.4" marker-end="url(#ar)"/>`;
  const labels = []; const LR = []; const SEG = [];
  const label = (x, yy, t, anchor = 'start') => {
    cv.font = '13.5px Arial'; const w = cv.measureText(t).width * 0.95; cv.font = `${F}px Arial`;
    const x0 = anchor === 'start' ? x : x - w;
    LR.push({ x0, x1: x0 + w, y0: yy - 12, y1: yy + 3, t });
    labels.push(`<rect x="${x0 - 2}" y="${yy - 12}" width="${w + 4}" height="15" fill="#fff"/><text x="${x}" y="${yy}" font-size="13.5" text-anchor="${anchor}" fill="#111">${esc(t)}</text>`);
  };
  const vtx = (d, dir) => [d.cx + dir * DH, d.y + DH];
  // hướng nhánh rẽ của mỗi hình thoi -> chữ điều kiện luồng chính ghi phía ngược lại
  for (const e of edges) if (e.side) e.from.sideDir = e.to.cx >= e.from.cx ? 1 : -1;
  for (const m of merges) if (m.fromSide) m.from.sideDir = colX(laneIdx[m.from.lane], m.col) >= m.from.cx ? 1 : -1;
  for (const lp of loops) if (lp.fromSide) lp.from.sideDir = outward(lp.lane);
  const mainLab = (a, x1, y1, g) => { const sd = a.sideDir || outward(laneIdx[a.lane]); label(x1 - sd * 6, y1 + 15, g, sd > 0 ? 'end' : 'start'); };
  for (const e of edges) {
    const a = e.from, b = e.to; curEnds = [a, b];
    if (e.side) {
      const dir = b.cx >= a.cx ? 1 : -1; const [vx, cy] = vtx(a, dir);
      s += P([[vx, cy], [b.cx, cy], [b.cx, b.y]]);
      if (e.guard) label(vx + dir * 6, cy - 6, e.guard, dir > 0 ? 'start' : 'end');
      continue;
    }
    const x1 = a.cx, y1 = a.y + a.h, x2 = b.cx, y2 = b.y;
    if (Math.abs(x1 - x2) < 1) s += P([[x1, y1], [x2, y2]]);
    else { const ym = y2 - 15; s += P([[x1, y1], [x1, ym], [x2, ym], [x2, y2]]); }
    if (e.guard && a.kind === 'dec') mainLab(a, x1, y1, e.guard);
  }
  for (const m of merges) {
    const t = byId[m.toId]; if (!t) throw new Error('missing merge target ' + m.toId);
    const a = m.from; curEnds = [a, t]; const yy = t.y - 15;
    if (m.fromSide) {
      const li = laneIdx[a.lane]; const cx = colX(li, m.col); const dir = cx >= a.cx ? 1 : -1; const [vx, cy] = vtx(a, dir);
      s += P([[vx, cy], [cx, cy], [cx, yy], [t.cx, yy], [t.cx, t.y]]);
      if (m.guard) label(vx + dir * 6, cy - 6, m.guard, dir > 0 ? 'start' : 'end');
    } else {
      s += P([[a.cx, a.y + a.h], [a.cx, yy], [t.cx, yy], [t.cx, t.y]]);
      if (a.kind === 'dec' && m.guard) mainLab(a, a.cx, a.y + a.h, m.guard);
    }
  }
  for (const lp of loops) {
    const a = lp.from; const t = byId[lp.toId]; if (!t) throw new Error('missing loop target ' + lp.toId); curEnds = [a, t];
    const li = lp.lane; const o = outward(li); const tx = trackX(li, lp.track);
    const fromBottom = a.kind === 'dec' && !lp.fromSide;
    const ay = fromBottom ? a.y + a.h + 16 : a.kind === 'dec' ? a.y + DH : a.y + a.h / 2;
    const ax0 = fromBottom ? a.cx : a.kind === 'dec' ? a.cx + o * DH : o > 0 ? a.x + a.w : a.x;
    if (fromBottom) { s += `<line x1="${a.cx}" y1="${a.y + a.h}" x2="${a.cx}" y2="${ay}" stroke="#222" stroke-width="1.4"/>`; if (lp.guard) mainLab(a, a.cx, a.y + a.h, lp.guard); }
    const enter0 = tx > t.cx ? t.x + t.w : t.x;
    const xa = Math.min(enter0, tx), xb = Math.max(enter0, tx);
    const cands = [t.h / 2, t.h / 2 - 8, t.h / 2 + 8, 10, t.h - 10].map((d) => t.y + d);
    const hit = (yy) => nodes.some((m) => m !== t && m.kind !== 'start' && m.x < xb && m.x + m.w > xa && yy > m.y - 4 && yy < m.y + m.h + 4);
    const ty = cands.find((yy) => !hit(yy)) ?? cands[0];
    s += P([[ax0, ay], [tx, ay], [tx, ty], [enter0, ty]]);
    if (lp.fromSide && lp.guard) label(ax0 + o * 6, ay - 6, lp.guard, o > 0 ? 'start' : 'end');
  }
  for (const n of nodes) {
    if (n.kind === 'start') s += `<circle cx="${n.cx}" cy="${n.y + 12}" r="12" fill="#111"/>`;
    else if (n.kind === 'end') s += `<circle cx="${n.cx}" cy="${n.y + 13}" r="13" fill="#fff" stroke="#111" stroke-width="1.6"/><circle cx="${n.cx}" cy="${n.y + 13}" r="8" fill="#111"/>`;
    else if (n.kind === 'dec') s += `<polygon points="${n.cx},${n.y} ${n.cx + DH},${n.y + DH} ${n.cx},${n.y + 2 * DH} ${n.cx - DH},${n.y + DH}" fill="#fff" stroke="#222" stroke-width="1.5"/>`;
    else {
      s += `<rect x="${n.x}" y="${n.y}" width="${n.w}" height="${n.h}" rx="14" fill="#f4f6f8" stroke="#222" stroke-width="1.4"/>`;
      const y0 = n.y + n.h / 2 - (n.lines.length - 1) * LH / 2 + 5;
      n.lines.forEach((ln, i) => { s += `<text x="${n.cx}" y="${y0 + i * LH}" text-anchor="middle" font-size="${F}">${esc(ln)}</text>`; });
    }
  }
  s += labels.join('') + '</g></svg>';
  const warn = [];
  const box = (n) => ({ x0: n.x + 2, x1: n.x + n.w - 2, y0: n.y + 2, y1: n.y + n.h - 2 });
  const ov = (A, B) => A.x0 < B.x1 && A.x1 > B.x0 && A.y0 < B.y1 && A.y1 > B.y0;
  for (const l of LR) for (const n of nodes) if (n.kind === 'act' && ov(l, box(n))) warn.push(`nhãn ${l.t} đè ô ${n.lines.join(' ').slice(0, 30)}`);
  for (let i = 0; i < LR.length; i++) for (let j = i + 1; j < LR.length; j++) if (ov(LR[i], LR[j])) warn.push(`nhãn ${LR[i].t} đè nhãn ${LR[j].t}`);
  for (const sg of SEG) {
    const r = { x0: Math.min(sg.a[0], sg.b[0]) - 0.5, x1: Math.max(sg.a[0], sg.b[0]) + 0.5, y0: Math.min(sg.a[1], sg.b[1]) - 0.5, y1: Math.max(sg.a[1], sg.b[1]) + 0.5 };
    for (const n of nodes) if (n.kind !== 'start' && !sg.ends.includes(n) && ov(r, box(n))) warn.push(`đường cắt ô ${(n.lines || [n.kind]).join(' ').slice(0, 30)}`);
  }
  return { svg: s, W: W + 2, H: H + 2, warn: [...new Set(warn)] };
}

(async () => {
  const only = process.argv.slice(2);
  const b = await puppeteer.launch({ executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: 'new' });
  const p = await b.newPage();
  await p.setContent('<html><body style="margin:0"></body></html>');
  for (const [key, spec] of Object.entries(SPECS)) {
    if (only.length && !only.includes(key)) continue;
    const { svg, W, H, warn } = await p.evaluate(`(${pageCode.toString()})(${JSON.stringify(spec)})`);
    fs.writeFileSync(`${OUT}/${key}.svg`, svg);
    await p.setViewport({ width: Math.ceil(W), height: Math.ceil(H), deviceScaleFactor: 2 });
    await p.setContent(`<html><body style="margin:0">${svg}</body></html>`);
    await p.screenshot({ path: `${OUT}/${key}.png`, clip: { x: 0, y: 0, width: Math.ceil(W), height: Math.ceil(H) } });
    console.log(key, Math.ceil(W), 'x', Math.ceil(H)); for (const w of warn) console.log('   ! ' + w);
  }
  await b.close();
})().catch((e) => { console.error(e); process.exit(1); });
