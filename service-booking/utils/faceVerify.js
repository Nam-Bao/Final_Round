// So ảnh chấm công với ảnh gốc khuôn mặt của nhân viên (service AI giữ dữ liệu khuôn mặt, booking chỉ lưu kết quả).
// Không chặn chấm công: lỗi / AI không trả lời => status ERROR, lượt chấm được gắn cờ để quản lý xem (có nút "So lại").
const axios = require('axios');
const jwt = require('jsonwebtoken');

const GATEWAY = () => process.env.GATEWAY_URL || 'http://localhost:4000';
// Các kết quả cần quản lý xác nhận (NO_REFERENCE: nhân viên chưa có ảnh gốc được duyệt => quản lý xem ảnh như trước, không gắn cờ)
const FLAGGED = ['REVIEW', 'NO_MATCH', 'NO_FACE', 'MULTI_FACE', 'ERROR'];
const TIMEOUT_MS = Number(process.env.FACE_VERIFY_TIMEOUT_MS) || 30000; // mỗi lần gọi AI
const ATTEMPTS = 2; // lỗi / quá thời gian thì thử lại 1 lần

const ask = async (userId, photoUrl) => {
  const token = jwt.sign({ sys: true }, process.env.JWT_SECRET, { expiresIn: '2m' });
  const res = await axios.post(`${GATEWAY()}/api/ai/faces/verify`, { user_id: userId, photo_url: photoUrl }, { headers: { Authorization: `Bearer ${token}` }, timeout: TIMEOUT_MS });
  return res.data.data;
};

const verifyFace = async (userId, photoUrl) => {
  let reason = '';
  for (let i = 1; i <= ATTEMPTS; i += 1) {
    try {
      const data = await ask(userId, photoUrl);
      if (data?.status && data.status !== 'ERROR') return { ...data, checked_at: new Date().toISOString() };
      reason = 'AI báo lỗi khi so';
    } catch (e) {
      reason = e.response?.data?.message || e.message;
    }
    console.warn(`Không so được khuôn mặt chấm công (lần ${i}/${ATTEMPTS}):`, reason);
  }
  return { status: 'ERROR', checked_at: new Date().toISOString() };
};

module.exports = { verifyFace, FLAGGED };
