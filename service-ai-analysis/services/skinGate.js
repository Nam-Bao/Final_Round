// Lớp 2 kiểm tra ảnh soi da: ảnh KHÔNG thấy khuôn mặt (face-api) có thể là ảnh chụp cận da (hợp lệ) hoặc ảnh khác (dép, đồ vật...).
// Hỏi nhanh Gemini "ảnh có phải da / khuôn mặt người không" ngay khi khách tải ảnh, để chặn trước khi phân tích (không mất lượt).
// Ảnh thấy khuôn mặt thì không gọi (không tốn lượt Gemini).
// Kết quả lưu tạm theo URL 1 giờ: lúc bấm phân tích dùng lại, không gọi Gemini lần nữa.
// Gemini lỗi / hết lượt / chưa cấu hình => null (cho qua; lớp 3 sau khi phân tích sẽ bắt và không trừ lượt).
const sharp = require('sharp');
const { generate } = require('./gemini');

const DAILY_CAP = Number(process.env.SKIN_GATE_DAILY_CAP || 200);
const MAX_WAIT_MS = Number(process.env.SKIN_GATE_MAX_WAIT_MS || 8000); // tổng thời gian chờ (generate tự thử lại / đổi model nên phải chặn tổng)
const TTL_MS = 60 * 60 * 1000;
const cache = new Map(); // url => { isSkin, at }
let day = new Date().toDateString();
let calls = 0;

const PROMPT = `Ảnh này có phải là ảnh chụp người thật, thấy khuôn mặt hoặc cận cảnh một vùng da trên mặt (má, trán, cằm, mũi) không?
Ảnh đồ vật, động vật, phong cảnh, đồ ăn, ảnh sản phẩm, tranh vẽ, ảnh chụp màn hình, ảnh có chữ là KHÔNG.
Chỉ trả JSON: {"is_skin": true} hoặc {"is_skin": false}`;

const remember = (url, isSkin) => {
  cache.set(url, { isSkin, at: Date.now() });
  if (cache.size > 2000) cache.delete(cache.keys().next().value);
  return isSkin;
};

// => true (đúng là da / mặt người) | false (không phải) | null (không kiểm tra được)
const isSkin = async (url, buffer) => {
  const hit = cache.get(url);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.isSkin;
  if (!process.env.GEMINI_API_KEY || !buffer) return null;
  if (day !== new Date().toDateString()) { day = new Date().toDateString(); calls = 0; }
  if (calls >= DAILY_CAP) return null;
  calls++;
  try {
    const small = await sharp(buffer, { failOn: 'none' }).rotate().resize({ width: 512, height: 512, fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 80 }).toBuffer();
    const ask = generate({
      contents: [{ role: 'user', parts: [{ inlineData: { mimeType: 'image/jpeg', data: small.toString('base64') } }, { text: PROMPT }] }],
      maxOutputTokens: 256, temperature: 0, timeout: MAX_WAIT_MS, json: true,
    });
    ask.catch(() => {}); // hết giờ chờ thì bỏ, lỗi đến sau không làm sập tiến trình
    let timer;
    const late = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`quá ${MAX_WAIT_MS / 1000} giây`)), MAX_WAIT_MS); });
    const { text } = await Promise.race([ask, late]).finally(() => clearTimeout(timer));
    const v = JSON.parse(text.replace(/^```(json)?|```$/g, '').trim())?.is_skin;
    return typeof v === 'boolean' ? remember(url, v) : null;
  } catch (e) {
    console.error('[Kiểm tra ảnh da] Gemini không trả lời, cho qua:', e.message);
    return null;
  }
};

module.exports = { isSkin };
