require('dotenv').config(); // Nạp .env (JWT_SECRET, DB_*) trước khi load các module khác
if (!process.env.JWT_SECRET) throw new Error('Thiếu JWT_SECRET trong file .env của service');
const express = require('express');
const { sequelize } = require('./models');
const http = require('http'); // THÊM DÒNG NÀY
const { Server } = require('socket.io'); // THÊM DÒNG NÀY

// Import các Routes
const authRoute = require('./routes/auth.route.js');
const profileRoute = require('./routes/profile.route.js');
const userRoute = require('./routes/user.route.js');
const medicalRecordRoutes = require('./routes/medical-record.route.js');


const app = express();
app.set('trust proxy', 'loopback'); // tin X-Forwarded-For từ gateway chạy cùng máy => req.ip là IP thật của khách
const PORT = Number(process.env.PORT) || 4001;

// Khởi tạo HTTP Server và Socket.io
const server = http.createServer(app);
// Chỉ cho 2 frontend kết nối chat (cùng danh sách với CORS của gateway)
// Web được kết nối Socket.IO (chat, thông báo), cách nhau dấu phẩy
const SOCKET_ORIGINS = (process.env.CORS_ORIGINS || 'http://localhost:3000,http://localhost:3001').split(',').map((s) => s.trim()).filter(Boolean);
const io = new Server(server, { cors: { origin: SOCKET_ORIGINS } });

// Kích hoạt bộ não xử lý Chat (Sẽ tạo ở file dưới)
require('./chat.socket.js')(io);

// Gắn Route vào ứng dụng
// Email nội bộ có thể kèm file PDF (đơn đặt hàng gửi nhà cung cấp) => giới hạn riêng 5mb
app.use('/internal', express.json({ limit: '5mb' }));
app.use(express.json());
// Nhật ký thao tác: ghi ai đã thêm / sửa / xóa dữ liệu gì và các lần đăng nhập (utils/audit.js)
const { verifyToken, authorizeRoles } = require('./middlewares/auth.middleware');
const audit = require('./utils/audit');
const { auditStore } = require('./models');
const auditGuard = [verifyToken, authorizeRoles('GEN_MANAGER', 'ADMIN')];
app.use(audit.middleware({ service: 'identity', write: auditStore.write, loginPath: '/auth/login', ...require('./utils/auditLabels') }));
app.use('/audit-logs', audit.router(express, auditStore, auditGuard));
// Thông báo real-time cho trang quản trị (namespace /notify + POST /notify/emit cho các service)
require('./notify.socket.js')(io, app);
app.use('/auth', authRoute);
app.use('/profile', profileRoute);
app.use('/users', userRoute);
app.use('/hr', require('./routes/hr.route.js')); // hồ sơ nhân sự
app.use('/medical-records', medicalRecordRoutes);
app.use('/internal', require('./routes/internal.route.js')); // service khác nhờ gửi email (token hệ thống)
app.use('/emails', require('./routes/email.route.js'));       // quản lý xem lịch sử email, gửi lại

server.listen(PORT, async () => {
  console.log(`🚀 [Identity & Socket] đang chạy tại port ${PORT}`);
  try {
    await sequelize.authenticate();
    // sync thường không thêm giá trị mới cho ENUM đã có => tự bổ sung vai trò EXPERT cho DB cũ (DB mới sync tạo đủ)
    await sequelize.query(`DO $$ BEGIN
      IF EXISTS (SELECT 1 FROM pg_type WHERE typname = 'enum_Users_role') THEN
        ALTER TYPE "enum_Users_role" ADD VALUE IF NOT EXISTS 'EXPERT';
      END IF;
    END $$;`);
    // Mặc định chỉ tạo bảng còn thiếu. DB_SYNC_ALTER=true mới sửa cấu trúc bảng theo model —
    // chế độ này có thể XÓA cột không còn trong model, chỉ bật khi cần và nên backup DB trước.
    const alter = process.env.DB_SYNC_ALTER === 'true';
    if (alter) console.warn('⚠️  DB_SYNC_ALTER=true: đang cập nhật cấu trúc bảng theo model');
    await sequelize.sync({ alter });
    await auditStore.protect(); // nhật ký thao tác chỉ được thêm, không sửa / xóa
    // sync thường không thêm cột vào bảng đã có => tự thêm cột tệp đính kèm cho chat
    await sequelize.query('ALTER TABLE "ChatMessages" ADD COLUMN IF NOT EXISTS "attachments" JSONB');
    await sequelize.query('ALTER TABLE "Users" ADD COLUMN IF NOT EXISTS "reset_password_attempts" INTEGER DEFAULT 0');
    await sequelize.query('ALTER TABLE "Users" ADD COLUMN IF NOT EXISTS "email_reminders" BOOLEAN DEFAULT true');
    // Mã hồ sơ người khám: hồ sơ cũ được cấp theo thứ tự tạo, hồ sơ mới DB tự cấp (BN + 6 số)
    await sequelize.query(`DO $$ DECLARE r RECORD; BEGIN
      CREATE SEQUENCE IF NOT EXISTS patient_record_code_seq;
      ALTER TABLE "PatientProfiles" ADD COLUMN IF NOT EXISTS "record_code" VARCHAR(12);
      FOR r IN SELECT id FROM "PatientProfiles" WHERE "record_code" IS NULL ORDER BY "createdAt", id LOOP
        UPDATE "PatientProfiles" SET "record_code" = 'BN' || lpad(nextval('patient_record_code_seq')::text, 6, '0') WHERE id = r.id;
      END LOOP;
      ALTER TABLE "PatientProfiles" ALTER COLUMN "record_code" SET DEFAULT ('BN' || lpad(nextval('patient_record_code_seq')::text, 6, '0'));
      CREATE UNIQUE INDEX IF NOT EXISTS "patient_profiles_record_code_uq" ON "PatientProfiles" ("record_code");
    END $$;`);
    require('./services/email').startJobs(); // gửi lại email lỗi, dọn mã OTP hết hạn
    require('./utils/chatFiles').startRetentionJob(require('./models').ChatMessage); // xoá tệp chat quá hạn lưu 2 năm
  } catch (error) { console.error(error); }
});