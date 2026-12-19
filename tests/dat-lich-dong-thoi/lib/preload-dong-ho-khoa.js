// Gắn "đồng hồ" đo khóa cho service-booking khi chạy test (node --require). Không sửa code dự án.
// Mỗi transaction gọi pg_advisory_xact_lock được ghi 3 mốc vào file LOCK_LOG (mỗi dòng 1 JSON):
//   xin  = ngay trước khi gửi câu xin khóa xuống PostgreSQL
//   duoc = khi câu xin khóa trả về (đã có khóa; nếu người khác đang giữ thì PostgreSQL bắt chờ tới lúc này)
//   gui_nha = ngay trước khi gửi COMMIT / ROLLBACK xuống PostgreSQL
//   nha     = khi COMMIT / ROLLBACK trả về. PostgreSQL nhả khóa xact ở giữa gui_nha và nha
//             (nhả xong mới gửi trả lời, nên người chờ kế tiếp có thể "được khóa" trước mốc nha chút ít)
// => thời gian CHỜ khóa = duoc - xin, thời gian GIỮ khóa = nha - duoc (cận trên)
const Module = require('module');
const fs = require('fs');

const LOG = process.env.LOCK_LOG;
const now = () => performance.timeOrigin + performance.now(); // mốc tuyệt đối (ms), chính xác dưới 1 ms

const load = Module._load;
Module._load = function (request, ...rest) {
  const m = load.call(this, request, ...rest);
  if (LOG && request === 'sequelize' && m.Sequelize && !m.Sequelize.__dongHoKhoa) {
    m.Sequelize.__dongHoKhoa = true;
    const query = m.Sequelize.prototype.query;
    m.Sequelize.prototype.query = async function (sql, opts) {
      const t = opts?.transaction;
      if (!t || !String(typeof sql === 'string' ? sql : sql?.query).includes('pg_advisory_xact_lock')) return query.call(this, sql, opts);
      const xin = now();
      const result = await query.call(this, sql, opts);
      const duoc = now();
      for (const fn of ['commit', 'rollback']) {
        const orig = t[fn].bind(t);
        t[fn] = async (...a) => {
          const guiNha = now();
          const out = await orig(...a);
          fs.appendFileSync(LOG, `${JSON.stringify({ khoa: opts.replacements?.key, xin, duoc, gui_nha: guiNha, nha: now(), ket_thuc: fn })}\n`);
          return out;
        };
      }
      return result;
    };
  }
  return m;
};
