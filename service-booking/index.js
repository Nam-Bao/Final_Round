require('dotenv').config(); // Nạp .env (JWT_SECRET, SEPAY_API_KEY, DB_*) trước khi load các module khác
if (!process.env.JWT_SECRET) throw new Error('Thiếu JWT_SECRET trong file .env của service');
const express = require('express');
const { sequelize } = require('./models');
const packageRoute = require('./routes/package.route.js');
const shiftRoute = require('./routes/shift.route.js');
const appointmentRoute = require('./routes/appointment.route.js');
const sessionRoute = require('./routes/session.route.js');
const spaServiceRoute = require('./routes/spaService.route.js');
const reviewRoutes = require('./routes/review.route');

const app = express();
const PORT = Number(process.env.PORT) || 4002;

app.set('trust proxy', 'loopback'); // tin X-Forwarded-For từ gateway chạy cùng máy => req.ip là IP thật của khách
app.use(express.json());
// Nhật ký thao tác: ghi ai đã thêm / sửa / xóa dữ liệu gì (utils/audit.js); quản lý xem qua GET /audit-logs
const { verifyToken, authorizeRoles } = require('./middlewares/auth.middleware');
const audit = require('./utils/audit');
const { auditStore } = require('./models');
const auditGuard = [verifyToken, authorizeRoles('GEN_MANAGER', 'ADMIN')];
app.use(audit.middleware({ service: 'booking', write: auditStore.write, ...require('./utils/auditLabels') }));
app.use('/audit-logs', audit.router(express, auditStore, auditGuard));
app.use('/packages', packageRoute);
app.use('/shifts', shiftRoute);
app.use('/appointments', appointmentRoute);
app.use('/sessions', sessionRoute);
app.use('/spa-services', spaServiceRoute);
app.use('/reviews', reviewRoutes);
app.use('/stats', require('./routes/stats.route'));
app.use('/config', require('./routes/config.route')); // mốc thời gian chờ (đổi được qua .env khi demo)
app.use('/reports', require('./routes/report.route')); // Báo cáo doanh thu cho quản lý
app.use('/consultations', require('./routes/consultation.route')); // Tư vấn chuyên gia (thỉnh giảng)
app.use('/attendance', require('./routes/attendance.route')); // chấm công
app.use('/payroll', require('./routes/payroll.route')); // lương
app.use('/bank-transactions', require('./routes/bankTransaction.route')); // đối soát tiền vào
app.use('/follow-ups', require('./routes/followUp.route')); // CSKH gọi chăm sóc khách
app.use('/safety', require('./routes/safety.route')); // sàng lọc an toàn, cảnh báo chống chỉ định
app.use('/patient-record', require('./routes/patientRecord.route')); // sổ y bạ đầy đủ của 1 hồ sơ (bác sĩ, quản lý; AI tóm tắt dùng lại)
app.use('/safety-rules', require('./routes/safetyRule.route')); // quản lý quy tắc: quản lý soạn -> bác sĩ xem xét -> quản lý duyệt
app.use('/tasks', require('./routes/task.route')); // việc đang chờ (chuông thông báo)
app.use('/points', require('./routes/points.route')); // Điểm GlowSkin: hoàn cọc bằng điểm, trả cọc bằng điểm

app.listen(PORT, async() => {
    console.log(`🚀 [Booking Service] đang chạy tại port ${PORT}`);
    try {
        await sequelize.authenticate();
        // Mặc định chỉ tạo bảng còn thiếu. DB_SYNC_ALTER=true mới sửa cấu trúc bảng theo model —
        // chế độ này có thể XÓA cột không còn trong model, chỉ bật khi cần và nên backup DB trước.
        const alter = process.env.DB_SYNC_ALTER === 'true';
        if (alter) console.warn('⚠️  DB_SYNC_ALTER=true: đang cập nhật cấu trúc bảng theo model');
        // sync không thêm giá trị mới cho ENUM đã có => tự bổ sung trạng thái "khách không đến" cho DB cũ
        await sequelize.query(`DO $$ BEGIN
          IF EXISTS (SELECT 1 FROM pg_type WHERE typname = 'enum_Appointments_status') THEN
            ALTER TYPE "enum_Appointments_status" ADD VALUE IF NOT EXISTS 'NO_SHOW';
          END IF;
        END $$;`);
        // Điểm GlowSkin: cọc đổi thành điểm (deposit_outcome = POINTS), trả cọc bằng điểm (payment_method = POINTS)
        await sequelize.query(`DO $$ BEGIN
          IF EXISTS (SELECT 1 FROM pg_type WHERE typname = 'enum_AppointmentCancellations_deposit_outcome') THEN
            ALTER TYPE "enum_AppointmentCancellations_deposit_outcome" ADD VALUE IF NOT EXISTS 'POINTS';
            ALTER TYPE "enum_AppointmentCancellations_deposit_outcome" ADD VALUE IF NOT EXISTS 'TRANSFERRED';
          END IF;
          IF EXISTS (SELECT 1 FROM pg_type WHERE typname = 'enum_Consultations_deposit_outcome') THEN
            ALTER TYPE "enum_Consultations_deposit_outcome" ADD VALUE IF NOT EXISTS 'POINTS';
          END IF;
          IF EXISTS (SELECT 1 FROM pg_type WHERE typname = 'enum_Invoices_payment_method') THEN
            ALTER TYPE "enum_Invoices_payment_method" ADD VALUE IF NOT EXISTS 'POINTS';
          END IF;
          IF EXISTS (SELECT 1 FROM pg_type WHERE typname = 'enum_Consultations_payment_method') THEN
            ALTER TYPE "enum_Consultations_payment_method" ADD VALUE IF NOT EXISTS 'POINTS';
          END IF;
        END $$;`);
        await sequelize.sync({ alter });
        await auditStore.protect(); // nhật ký thao tác chỉ được thêm, không sửa / xóa
        // sync thường không thêm cột vào bảng đã có => tự bổ sung cột mới cho DB cũ
        await sequelize.query('ALTER TABLE "Invoices" ADD COLUMN IF NOT EXISTS "breakdown" JSONB');
        const added = await require('./models').addMissingColumns();
        if (added.length) console.log(`➕ Đã thêm cột mới: ${added.join(', ')}`);
        console.log('✅ Đã kết nối DB và tạo xong bảng phân hệ Booking!');
        await require('./utils/safetyRules').init(); // nạp quy tắc chống chỉ định (lần đầu: nạp bộ khởi tạo)
        // Mỗi phút dọn lịch giữ chỗ quá hạn chưa thanh toán (khách đóng tab, không quay lại)
        const { releaseExpiredHolds } = require('./controllers/appointment.controller.js');
        releaseExpiredHolds();
        setInterval(releaseExpiredHolds, 60 * 1000);
        // Lịch tư vấn: trả chỗ chưa cọc quá hạn + chốt vắng mặt khi phòng đã đóng
        const { runMaintenance } = require('./controllers/consultation.controller.js');
        runMaintenance();
        setInterval(runMaintenance, 60 * 1000);
        // Mỗi 5 phút ghi vắng các ca đã quá hạn giải trình mà không chấm công
        const { markAbsences, loadShiftOverrides } = require('./controllers/attendance.controller.js');
        // Giờ ca điều chỉnh theo ngày: nạp vào bộ nhớ lúc khởi động và mỗi phút
        await loadShiftOverrides();
        setInterval(loadShiftOverrides, 60 * 1000);
        markAbsences();
        setInterval(markAbsences, 5 * 60 * 1000);
        // Email nhắc lịch khám / tư vấn / tái khám / gói liệu trình + báo CSKH lịch quá giờ chưa đến (giờ Việt Nam)
        require('./utils/reminders').start();
    } catch (error) {
        console.error('❌ Lỗi DB Booking:', error.message);
    }
});