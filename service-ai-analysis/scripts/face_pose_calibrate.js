// Đo hướng mặt trên ảnh bộ dữ liệu để chọn ngưỡng kiểm tra ảnh đúng ô (services/facePose.js)
// Chạy: node scripts/face_pose_calibrate.js [thư mục ảnh, mặc định data/test] [--sheet]
// --sheet: ghép ảnh theo từng nhóm (không thấy mặt / nhìn thẳng / chưa chắc / quay nghiêng) vào .cache/pose_*.jpg để xem bằng mắt.
const fs = require('fs');
const path = require('path');
const sharp = require('sharp');
const { poseOf, FRONT_MAX, TURNED_MIN, MIN_SCORE } = require('../services/facePose');

const dir = process.argv.find((a, i) => i > 1 && !a.startsWith('--')) || path.join(__dirname, '..', 'data', 'test');
const sheet = process.argv.includes('--sheet');

(async () => {
  const files = fs.readdirSync(dir).filter((f) => /\.(jpe?g|png)$/i.test(f));
  const rows = [];
  for (const f of files) rows.push({ file: f, ...(await poseOf(fs.readFileSync(path.join(dir, f)))) });
  const count = (p) => rows.filter((r) => r.pose === p).length;
  console.log(`${rows.length} ảnh | ngưỡng: nhìn thẳng |yaw| < ${FRONT_MAX}, quay nghiêng >= ${TURNED_MIN}, độ tin cậy >= ${MIN_SCORE}`);
  console.log(`Nhìn thẳng ${count('FRONT')} | quay nghiêng ${count('TURNED')} | chưa chắc ${count('UNSURE')} | không thấy khuôn mặt ${count('NONE')}`);
  if (!sheet) return process.exit(0);
  fs.mkdirSync('.cache', { recursive: true });
  const W = 200;
  for (const pose of ['NONE', 'FRONT', 'UNSURE', 'TURNED']) {
    const sel = rows.filter((r) => r.pose === pose).slice(0, 24);
    if (!sel.length) continue;
    const tiles = await Promise.all(sel.map(async (r) => {
      const img = await sharp(path.join(dir, r.file)).rotate().resize(W, W, { fit: 'cover' }).toBuffer();
      const label = Buffer.from(`<svg width="${W}" height="24"><rect width="100%" height="100%" fill="black" opacity="0.7"/><text x="4" y="17" font-size="14" fill="white" font-family="Arial">yaw ${r.yaw ?? '-'} · ${r.score}</text></svg>`);
      return sharp(img).composite([{ input: label, top: W - 24, left: 0 }]).toBuffer();
    }));
    const cols = 6;
    const out = await sharp({ create: { width: cols * W, height: Math.ceil(tiles.length / cols) * W, channels: 3, background: '#fff' } })
      .composite(tiles.map((t, i) => ({ input: t, left: (i % cols) * W, top: Math.floor(i / cols) * W }))).jpeg({ quality: 80 }).toBuffer();
    fs.writeFileSync(path.join('.cache', `pose_${pose}.jpg`), out);
  }
  console.log('Đã ghép ảnh vào .cache/pose_*.jpg');
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
