const express = require('express');
const { getStaffNames, getAuditActors, lookupCustomerByPhone, createWalkInCustomer, renewClaimCode, getAllUsers, createUser, updateUser, deleteUser, getDoctors, getPublicDoctors, getTechnicianIds, getCustomers, getEmployees, createQuickCustomer, getCusProfile } = require('../controllers/user.controller.js');
const { getPublicDoctorDetail, getPublicExperts, getExpertsForAdmin, getMyProfessionalProfile } = require('../controllers/doctorProfile.controller.js');
const { verifyToken, authorizeRoles } = require('../middlewares/auth.middleware.js');

const router = express.Router();

// Chuỗi phòng thủ: Request -> verifyToken -> authorizeRoles -> getAllUsers
router.get('/', verifyToken, authorizeRoles('ADMIN', 'GEN_MANAGER', 'DOCTOR', 'CONSULTANT', 'TECHNICIAN'), getAllUsers);
// Lễ tân, CSKH, Bác sĩ, Quản lý đều được xem danh sách khách
router.get('/customers', verifyToken, authorizeRoles('ADMIN', 'GEN_MANAGER', 'DOCTOR', 'CONSULTANT', 'SALES', 'TECHNICIAN'), getCustomers);
router.get('/profile', verifyToken, getCusProfile);
// Khách bật / tắt email nhắc lịch (nhắc khám, tư vấn, tái khám, gói liệu trình). Email giao dịch / bảo mật vẫn gửi.
const { User: UserModel } = require('../models');
router.get('/me/email-preferences', verifyToken, async (req, res) => {
  const u = await UserModel.findByPk(req.user.id, { attributes: ['email', 'email_reminders'] });
  if (!u) return res.status(404).json({ message: 'Không tìm thấy tài khoản' });
  res.json({ data: { email: /@walkin\.glowskin\.local$/i.test(u.email) ? null : u.email, email_reminders: u.email_reminders !== false } });
});
router.put('/me/email-preferences', verifyToken, async (req, res) => {
  if (typeof req.body?.email_reminders !== 'boolean') return res.status(400).json({ message: 'Giá trị không hợp lệ' });
  await UserModel.update({ email_reminders: req.body.email_reminders }, { where: { id: req.user.id } });
  res.json({ message: req.body.email_reminders ? 'Đã bật email nhắc lịch' : 'Đã tắt email nhắc lịch', data: { email_reminders: req.body.email_reminders } });
});

// Chỉ Quản lý và Admin được xem danh sách toàn bộ nhân viên
router.get('/employees', verifyToken, authorizeRoles('ADMIN', 'GEN_MANAGER'), getEmployees);

// Các đường dẫn API
// Công khai cho trang Đội ngũ bác sĩ (chỉ tên + ảnh); đặt trước các route có tham số
router.get('/doctors/public', getPublicDoctors);
router.get('/doctors/public/:id', getPublicDoctorDetail); // Hồ sơ chuyên môn (bằng cấp, nơi công tác...) của bác sĩ / chuyên gia
// Chuyên gia tư vấn thỉnh giảng: danh sách công khai theo lĩnh vực; bản đầy đủ (kèm thù lao) cho quản lý
router.get('/experts/public', getPublicExperts);
router.get('/experts', verifyToken, authorizeRoles('ADMIN', 'GEN_MANAGER'), getExpertsForAdmin);
router.get('/me/professional-profile', verifyToken, authorizeRoles('DOCTOR', 'EXPERT'), getMyProfessionalProfile);
router.get('/doctors', verifyToken, getDoctors);
router.get('/audit-actors', verifyToken, authorizeRoles('ADMIN', 'GEN_MANAGER'), getAuditActors); // tên người thực hiện trong nhật ký thao tác
router.get('/staff-names', verifyToken, authorizeRoles('ADMIN', 'GEN_MANAGER', 'DOCTOR', 'CONSULTANT', 'TECHNICIAN', 'SALES', 'EXPERT'), getStaffNames); // tên + vai trò người gửi / người duyệt
// Mã KTV đang làm việc (service-booking dùng khi khách đặt buổi liệu trình)
router.get('/technician-ids', verifyToken, getTechnicianIds);
router.post('/quick-customer', verifyToken, authorizeRoles('ADMIN', 'CONSULTANT', 'SALES'), createQuickCustomer);
// Khách đến thẳng phòng khám: hồ sơ theo SĐT, không cần email
const walkInStaff = [verifyToken, authorizeRoles('ADMIN', 'GEN_MANAGER', 'CONSULTANT')];
router.get('/walk-in/lookup', ...walkInStaff, lookupCustomerByPhone);
router.post('/walk-in', ...walkInStaff, createWalkInCustomer);
router.post('/walk-in/:id/claim-code', ...walkInStaff, renewClaimCode);
// Quản lý tài khoản: chỉ ADMIN (trang Quản lý Người dùng)
// Chứng từ in (service khác gọi bằng token hệ thống)
const { systemOnly, printInfo } = require('../controllers/printInfo.controller.js');
router.post('/print-info', systemOnly, printInfo);
router.post('/', verifyToken, authorizeRoles('ADMIN'), createUser);
router.put('/:id', verifyToken, authorizeRoles('ADMIN'), updateUser);
router.delete('/:id', verifyToken, authorizeRoles('ADMIN'), deleteUser);

module.exports = router;
