// Nạp trước mỗi service khi chạy bộ test (node --require). Không sửa code dự án.
// - Dời cổng 4000-4005 -> 5000-5005: service test không đụng service thật đang chạy.
// - Chặn mọi kết nối ra ngoài máy (Gemini, Cloudinary, SMTP, SePay...): test không gửi gì ra Internet.
const net = require('net');
const Module = require('module');

const LOCAL = new Set(['localhost', '127.0.0.1', '::1', undefined, null, '']);
const shift = (p) => { const n = Number(p); return n >= 4000 && n <= 4005 ? n + 1000 : p; };

const listen = net.Server.prototype.listen;
net.Server.prototype.listen = function (...a) {
  if (typeof a[0] === 'number' || /^\d+$/.test(String(a[0]))) a[0] = shift(a[0]);
  else if (a[0] && typeof a[0] === 'object' && 'port' in a[0]) a[0] = { ...a[0], port: shift(a[0].port) };
  return listen.apply(this, a);
};

const connect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function (...a) {
  const o = Array.isArray(a[0]) ? a[0][0] : a[0];
  if (o && typeof o === 'object' && 'port' in o) {
    if (!LOCAL.has(o.host)) { process.nextTick(() => this.destroy(new Error(`Test chặn kết nối ngoài: ${o.host}`))); return this; }
    const copy = { ...o, port: shift(o.port) }; // bản sao: không sửa options dùng chung của http.Agent
    if (Array.isArray(a[0])) a[0][0] = copy; else a[0] = copy;
  }
  return connect.apply(this, a);
};

// axios gọi URL ngoài máy => báo lỗi ngay thay vì chờ hết hạn kết nối
const load = Module._load;
Module._load = function (request, ...rest) {
  const m = load.call(this, request, ...rest);
  if (request === 'axios' && !m.__e2e) {
    m.__e2e = true;
    for (const k of ['get', 'post', 'put', 'patch', 'delete']) {
      const orig = m[k].bind(m);
      m[k] = async (url, ...args) => {
        if (!/^https?:\/\/(localhost|127\.0\.0\.1)/.test(String(url))) throw new Error(`Test chặn gọi ngoài: ${url}`);
        // ghi lại lời gọi nội bộ giữa các service bị lỗi (để biết vì sao 1 yêu cầu hỏng)
        return orig(url, ...args).catch((err) => {
          if (process.env.E2E_AXIOS_LOG) {
            require('fs').appendFileSync(process.env.E2E_AXIOS_LOG, `${JSON.stringify({ luc: new Date().toISOString(), method: k, url: String(url), status: err.response?.status, code: err.code, message: err.response?.data?.message || err.message })}\n`);
          }
          throw err;
        });
      };
    }
  }
  return m;
};
