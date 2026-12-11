// Kiểm tra ảnh soi da có đúng ô chụp không (Chính diện / Má trái / Má phải) bằng khuôn mặt + 68 điểm mốc.
// Độ quay mặt (yaw) đo theo khoảng cách mũi tới 2 đầu đường viền hàm: (trái - phải) / (trái + phải).
// Ngưỡng chọn trên 203 ảnh bộ test (scripts/face_pose_calibrate.js, xem ảnh theo từng nhóm độ quay):
//   nhìn thẳng |yaw| < 0.25, quay nghiêng ~45° |yaw| 0.45 - 0.7; 0.25 - 0.3 coi là chưa chắc.
//   Độ tin cậy dò mặt < 0.8 (ảnh cận nghiêng, đeo kính) thì điểm mốc hay sai => không kết luận,
//   TRỪ khi quay rất rõ (|yaw| >= 0.45, độ tin cậy >= 0.5): 5/5 ảnh như vậy trong bộ test đều là ảnh nghiêng
//   (ảnh cận má thường cắt mất mắt nên độ tin cậy thấp, trước đây lọt qua ô Chính diện không cảnh báo).
// Ảnh chụp cận da (má, cằm, trán) không thấy khuôn mặt là ảnh soi da hợp lệ => không chặn, chỉ cảnh báo ở ô Chính diện.
// Không phân biệt má trái / má phải theo dấu của yaw: ảnh selfie có máy lưu lật gương, có máy không.
const sharp = require('sharp');
const { faceApi } = require('./faceModels');

const FRONT_MAX = 0.25;
const TURNED_MIN = 0.3;
const MIN_SCORE = 0.8;
const TURNED_SURE = 0.45;     // độ quay chắc chắn là nghiêng dù độ tin cậy thấp
const MIN_SCORE_TURNED = 0.5;

const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

// => { pose: FRONT | TURNED | UNSURE | NONE, yaw, score }
const poseOf = async (buffer) => {
  const faceapi = await faceApi();
  const { data, info } = await sharp(buffer, { failOn: 'none' }).rotate().resize({ width: 640, withoutEnlargement: true }).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const input = faceapi.tf.tensor3d(new Uint8Array(data), [info.height, info.width, 3], 'int32');
  let faces;
  try {
    faces = await faceapi.detectAllFaces(input, new faceapi.SsdMobilenetv1Options({ minConfidence: 0.3 })).withFaceLandmarks();
  } finally {
    input.dispose();
  }
  const best = faces.sort((a, b) => b.detection.score - a.detection.score)[0];
  if (!best) return { pose: 'NONE', yaw: null, score: 0 };
  const p = best.landmarks.positions;
  const nose = p[30];
  const dl = dist(nose, p[0]); const dr = dist(nose, p[16]);
  const yaw = Math.round(((dl - dr) / (dl + dr)) * 100) / 100;
  const score = Math.round(best.detection.score * 100) / 100;
  const a = Math.abs(yaw);
  if (score < MIN_SCORE) return { pose: score >= MIN_SCORE_TURNED && a >= TURNED_SURE ? 'TURNED' : 'UNSURE', yaw, score };
  return { pose: a < FRONT_MAX ? 'FRONT' : a >= TURNED_MIN ? 'TURNED' : 'UNSURE', yaw, score };
};

const NAME = { front: 'Chính diện', left: 'Má trái', right: 'Má phải' };
// Cảnh báo cho cả lượt soi: [{ index, angle, code, message }]
const warningsOf = (images, poses) => {
  const out = [];
  images.forEach((im, i) => {
    const p = poses[i];
    if (!p) return;
    if (im.angle === 'front' && p.pose === 'NONE') out.push({ index: i, angle: im.angle, code: 'NO_FACE', message: 'Ảnh Chính diện chưa thấy cả khuôn mặt. Chụp nhìn thẳng vào máy, thấy đủ trán, hai má và cằm (ảnh chụp cận một vùng da thì đặt vào ô Má trái / Má phải)' });
    if (im.angle === 'front' && p.pose === 'TURNED') out.push({ index: i, angle: im.angle, code: 'FRONT_TURNED', message: 'Ảnh Chính diện đang quay nghiêng, giống ảnh chụp má. Hãy nhìn thẳng vào máy' });
    if (im.angle !== 'front' && p.pose === 'FRONT') out.push({ index: i, angle: im.angle, code: 'SIDE_FRONT', message: `Ảnh ${NAME[im.angle]} đang nhìn thẳng, giống ảnh Chính diện. Hãy quay mặt sang để thấy rõ ${NAME[im.angle].toLowerCase()}` });
  });
  // 2 ảnh má quay cùng một phía (thường là chụp 1 bên má 2 lần)
  const left = images.findIndex((im) => im.angle === 'left'); const right = images.findIndex((im) => im.angle === 'right');
  if (left >= 0 && right >= 0 && poses[left]?.pose === 'TURNED' && poses[right]?.pose === 'TURNED' && Math.sign(poses[left].yaw) === Math.sign(poses[right].yaw)) {
    out.push({ index: right, angle: 'right', code: 'SAME_SIDE', message: 'Ảnh Má trái và Má phải đang cùng một bên mặt. Hãy chụp lại một ảnh quay sang phía còn lại' });
  }
  return out;
};

module.exports = { poseOf, warningsOf, FRONT_MAX, TURNED_MIN, MIN_SCORE };
