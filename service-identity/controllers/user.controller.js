// 1. ĐÃ SỬA: Import thêm 'sequelize' vào đây!
const crypto = require('crypto');
const { User, Profile, DoctorProfile, PatientProfile, WalkInClaim, sequelize } = require('../models');
const { normEmail, findUserByEmail } = require('../utils/normEmail');

// Thông tin chuyên môn rút gọn hiển thị trên thẻ bác sĩ
const DOCTOR_CARD_FIELDS = ['title', 'specialty', 'workplace', 'experience_years'];
const { Op } = require('sequelize'); // getEmployees, resetPassword dùng Op (trước đây thiếu => lỗi 500)
const bcrypt = require('bcryptjs');

const getAllUsers = async (req, res) => {
  try {
    const users = await User.findAll({
      attributes: ['id', 'email', 'role', 'status'],
      include: [{
        model: Profile,
        attributes: ['full_name', 'phone']
      }]
    });

    res.status(200).json({
      message: 'Lấy danh sách người dùng thành công',
      total: users.length,
      data: users
    });
  } catch (error) {
    console.error('Lỗi API GetAllUsers:', error);
    res.status(500).json({ message: 'Lỗi server' });
  }
};

const createUser = async (req, res) => {
  try {
    const { password, role, full_name, phone } = req.body;
    const email = normEmail(req.body?.email);
    if (!email || !password || !full_name || !role) {
      return res.status(400).json({ message: 'Vui lòng nhập đủ email, mật khẩu, họ tên và vai trò' });
    }
    if (String(password).length < 6) {
      return res.status(400).json({ message: 'Mật khẩu tối thiểu 6 ký tự' });
    }
    if (await findUserByEmail(email)) {
      return res.status(409).json({ message: 'Email này đã được sử dụng' });
    }

    const salt = await bcrypt.genSalt(10);
    const password_hash = await bcrypt.hash(password, salt);

    const result = await sequelize.transaction(async (t) => {
      const newUser = await User.create(
        { email, password_hash, role }, 
        { transaction: t }
      );
      await Profile.create(
        { user_id: newUser.id, full_name, phone }, 
        { transaction: t }
      );
      return newUser;
    });

    res.status(201).json({ message: 'Tạo tài khoản nhân viên thành công' });
  } catch (error) {
    // 2. ĐÃ SỬA: Thêm dòng console.error để nếu lỗi sẽ in ra Terminal màu đỏ!
    console.error("LỖI TẠO USER:", error);
    res.status(500).json({ message: 'Lỗi khi tạo tài khoản', error: error.message });
  }
};

const createQuickCustomer = async (req, res) => {
  try {
    const { full_name, phone, dob, gender } = req.body;
    const email = normEmail(req.body?.email);
    if (!email || !full_name || !phone) {
       return res.status(400).json({ message: 'Vui lòng cung cấp đủ Email, Họ tên và SĐT' });
    }
    if (await findUserByEmail(email)) return res.status(409).json({ message: 'Email này đã được sử dụng' });

    // Set mật khẩu mặc định là 12345
    const salt = await bcrypt.genSalt(10);
    const password_hash = await bcrypt.hash('12345', salt);

    const result = await sequelize.transaction(async (t) => {
      // 1. Tạo Account
      const newUser = await User.create({ email, password_hash, role: 'CUSTOMER' }, { transaction: t });
      // 2. Tạo Profile định danh Account
      await Profile.create({ user_id: newUser.id, full_name, phone, dob, gender: gender || 'OTHER' }, { transaction: t });
      // 3. Tự động sinh PatientProfile "Bản thân"
      const patientProfile = await PatientProfile.create({
        user_id: newUser.id, full_name, relationship: 'Bản thân', phone, dob, gender: gender || 'OTHER'
      }, { transaction: t });

      return { userId: newUser.id, patientProfileId: patientProfile.id };
    });

    res.status(201).json({ message: 'Tạo khách hàng thành công', data: result });
  } catch (error) { res.status(500).json({ message: 'Lỗi server', error: error.message }); }
};

// ===== KHÁCH ĐẾN THẲNG PHÒNG KHÁM: hồ sơ theo SĐT, chưa có tài khoản đăng nhập =====
const PHONE_RE = /^0\d{9}$/;
const newClaimCode = () => String(crypto.randomInt(100000, 1000000));

// Kiểu từ khóa tra cứu khách tại quầy: mã hồ sơ (BN000123 / 123), SĐT, email hoặc tên
const RECORD_CODE_RE = /^(?:BN)?\s*(\d{1,6})$/i;
const lookupKind = (q) => {
  if (PHONE_RE.test(q)) return { kind: 'phone', value: q };
  const m = q.replace(/\s+/g, '').match(RECORD_CODE_RE);
  if (m) return { kind: 'code', value: `BN${m[1].padStart(6, '0')}` };
  if (q.includes('@')) return { kind: 'email', value: q.toLowerCase() };
  if (q.length >= 2) return { kind: 'name', value: q };
  return null;
};

// [CSKH] GET /users/walk-in/lookup?q= — tìm khách theo mã hồ sơ, SĐT, email hoặc tên (chủ tài khoản hoặc người khám).
// Giữ ?phone= cho bản cũ. Theo tên: tối đa 20 khách.
const lookupCustomerByPhone = async (req, res) => {
  try {
    const q = String(req.query.q ?? req.query.phone ?? '').trim().slice(0, 100);
    const key = lookupKind(q);
    if (!key) return res.status(400).json({ message: 'Nhập mã hồ sơ, SĐT, email hoặc tên khách (ít nhất 2 ký tự)' });
    let ids = [];
    if (key.kind === 'phone') {
      const [owners, patients] = await Promise.all([
        Profile.findAll({ where: { phone: key.value }, attributes: ['user_id'], raw: true }),
        PatientProfile.findAll({ where: { phone: key.value }, attributes: ['user_id'], raw: true }),
      ]);
      ids = [...owners, ...patients].map((p) => p.user_id);
    } else if (key.kind === 'code') {
      ids = (await PatientProfile.findAll({ where: { record_code: key.value }, attributes: ['user_id'], raw: true })).map((p) => p.user_id);
    } else if (key.kind === 'email') {
      ids = (await User.findAll({ where: sequelize.where(sequelize.fn('lower', sequelize.col('email')), key.value), attributes: ['id'], raw: true })).map((u) => u.id);
    } else {
      const like = { [Op.iLike]: `%${key.value.replace(/[%_\\]/g, '\\$&')}%` };
      const [owners, patients] = await Promise.all([
        Profile.findAll({ where: { full_name: like }, attributes: ['user_id'], limit: 50, raw: true }),
        PatientProfile.findAll({ where: { full_name: like }, attributes: ['user_id'], limit: 50, raw: true }),
      ]);
      ids = [...owners, ...patients].map((p) => p.user_id);
    }
    const users = await User.findAll({
      where: { id: { [Op.in]: [...new Set(ids)] }, role: 'CUSTOMER' },
      include: [{ model: Profile, attributes: ['full_name', 'phone'] }, { model: PatientProfile, as: 'PatientProfiles', attributes: ['id', 'full_name', 'relationship', 'dob', 'phone', 'record_code'] }],
      limit: 20,
    });
    const claims = await WalkInClaim.findAll({ where: { user_id: { [Op.in]: users.map((u) => u.id) }, claimed_at: null }, raw: true });
    res.status(200).json({
      kind: key.kind,
      data: users.map((u) => ({
        id: u.id, full_name: u.Profile?.full_name, phone: u.Profile?.phone || null, profiles: u.PatientProfiles,
        claim_code: claims.find((c) => c.user_id === u.id)?.code || null,
      })),
    });
  } catch (error) { res.status(500).json({ message: 'Lỗi server', error: error.message }); }
};

// [CSKH] POST /users/walk-in { full_name, phone, dob, gender } — tạo hồ sơ tại quầy, không cần email
const createWalkInCustomer = async (req, res) => {
  try {
    const full_name = String(req.body.full_name || '').trim();
    const phone = String(req.body.phone || '').trim();
    const dob = req.body.dob || null;
    const gender = ['MALE', 'FEMALE', 'OTHER'].includes(req.body.gender) ? req.body.gender : 'OTHER';
    if (full_name.length < 2 || full_name.length > 100) return res.status(400).json({ message: 'Nhập họ tên khách' });
    if (!PHONE_RE.test(phone)) return res.status(400).json({ message: 'SĐT gồm 10 số, bắt đầu bằng 0' });
    if (await Profile.count({ where: { phone } }) || await PatientProfile.count({ where: { phone } })) {
      return res.status(409).json({ message: 'SĐT này đã có hồ sơ, vui lòng chọn hồ sơ có sẵn' });
    }
    // Tài khoản tạm: email nội bộ, mật khẩu ngẫu nhiên nên chưa ai đăng nhập được
    const password_hash = await bcrypt.hash(crypto.randomBytes(32).toString('hex'), await bcrypt.genSalt(10));
    const code = newClaimCode();
    const result = await sequelize.transaction(async (t) => {
      const user = await User.create({ email: `walkin-${crypto.randomUUID()}@walkin.glowskin.local`, password_hash, role: 'CUSTOMER' }, { transaction: t });
      await Profile.create({ user_id: user.id, full_name, phone, dob, gender }, { transaction: t });
      const patient = await PatientProfile.create({ user_id: user.id, full_name, relationship: 'Bản thân', phone, dob, gender }, { transaction: t });
      await WalkInClaim.create({ user_id: user.id, phone, code }, { transaction: t });
      return { userId: user.id, patientProfileId: patient.id, record_code: patient.record_code || null, claim_code: code };
    });
    res.status(201).json({ message: 'Đã tạo hồ sơ khách', data: result });
  } catch (error) {
    if (error.name === 'SequelizeUniqueConstraintError') return res.status(409).json({ message: 'SĐT này đã có hồ sơ, vui lòng chọn hồ sơ có sẵn' });
    res.status(500).json({ message: 'Lỗi server', error: error.message });
  }
};

// [CSKH] POST /users/walk-in/:id/claim-code — cấp lại mã liên kết (khách làm mất hoặc nhập sai quá số lần)
const renewClaimCode = async (req, res) => {
  try {
    const code = newClaimCode();
    const [count] = await WalkInClaim.update({ code, attempts: 0 }, { where: { user_id: req.params.id, claimed_at: null } });
    if (!count) return res.status(404).json({ message: 'Hồ sơ này không còn chờ liên kết' });
    res.status(200).json({ message: 'Đã cấp mã mới', data: { claim_code: code } });
  } catch (error) { res.status(500).json({ message: 'Lỗi server', error: error.message }); }
};

const updateUser = async (req, res) => {
  try {
    const { id } = req.params;
    const { role, status, full_name, phone } = req.body;

    // Admin không tự hạ quyền/khóa chính mình (tránh mất hết tài khoản quản trị)
    if (String(req.user.id) === String(id) && ((role && role !== req.user.role) || (status && status !== 'ACTIVE'))) {
      return res.status(400).json({ message: 'Bạn không thể tự đổi vai trò hoặc khóa tài khoản của chính mình!' });
    }

    await sequelize.transaction(async (t) => {
      await User.update(
        { role, status },
        { where: { id }, transaction: t }
      );
      await Profile.update(
        { full_name, phone },
        { where: { user_id: id }, transaction: t }
      );
    });

    // Khoá tài khoản (nghỉ việc) => xoá dữ liệu khuôn mặt chấm công
    if (status && status !== 'ACTIVE') require('../utils/faceCleanup').removeStaffFace(id, req.headers.authorization);
    res.status(200).json({ message: 'Cập nhật thành công' });
  } catch (error) {
    console.error("LỖI CẬP NHẬT USER:", error);
    res.status(500).json({ message: 'Lỗi khi cập nhật', error: error.message });
  }
};

const deleteUser = async (req, res) => {
  try {
    const { id } = req.params;
    
    // 3. ĐÃ SỬA: ID là UUID (chuỗi), nên không dùng parseInt nữa, chỉ so sánh thẳng chuỗi
    if (String(req.user.id) === String(id)) {
      return res.status(400).json({ message: 'Bạn không thể tự xóa chính mình!' });
    }

    await User.destroy({ where: { id } });
    require('../utils/faceCleanup').removeStaffFace(id, req.headers.authorization); // xoá dữ liệu khuôn mặt chấm công (nếu có)
    res.status(200).json({ message: 'Đã xóa tài khoản vĩnh viễn' });
  } catch (error) {
    console.error("LỖI XÓA USER:", error);
    res.status(500).json({ message: 'Lỗi khi xóa tài khoản', error: error.message });
  }
};

// Quên mật khẩu: xem controllers/passwordReset.controller.js

// [PUBLIC] Đội ngũ bác sĩ cho trang giới thiệu: chỉ tên và ảnh, không lộ email / số điện thoại
const getPublicDoctors = async (req, res) => {
  try {
    const doctors = await User.findAll({
      where: { role: 'DOCTOR', status: 'ACTIVE' },
      attributes: ['id'],
      include: [
        { model: Profile, attributes: ['full_name', 'avatar', 'gender'] },
        { model: DoctorProfile, attributes: DOCTOR_CARD_FIELDS }
      ],
      order: [['createdAt', 'ASC']]
    });
    res.status(200).json({
      data: doctors.map(d => ({
        id: d.id, full_name: d.Profile?.full_name || 'Bác sĩ', avatar: d.Profile?.avatar || null, gender: d.Profile?.gender || null,
        ...Object.fromEntries(DOCTOR_CARD_FIELDS.map(f => [f, d.DoctorProfile?.[f] ?? null]))
      }))
    });
  } catch (error) { res.status(500).json({ message: 'Lỗi server', error: error.message }); }
};

// Chỉ trả về mã các kỹ thuật viên đang làm việc (không kèm thông tin cá nhân).
// service-booking dùng để biết ngày nào có KTV trực khi khách đặt buổi liệu trình.
const getTechnicianIds = async (req, res) => {
  try {
    const technicians = await User.findAll({ where: { role: 'TECHNICIAN', status: 'ACTIVE' }, attributes: ['id'], raw: true });
    res.status(200).json({ data: technicians.map(t => t.id) });
  } catch (error) { res.status(500).json({ message: 'Lỗi server', error: error.message }); }
};

// [NHÂN VIÊN] GET /users/staff-names?ids=a,b — tên + vai trò của nhân viên (hiện "người gửi / người duyệt" ở các màn quy trình).
// Chỉ trả nhân viên (không trả khách), chỉ tên và vai trò.
const STAFF_ROLE_LABELS = { ADMIN: 'Quản trị hệ thống', GEN_MANAGER: 'Quản lý chung', DOCTOR: 'Bác sĩ', CONSULTANT: 'Nhân viên CSKH', TECHNICIAN: 'Kỹ thuật viên', SALES: 'Nhân viên bán hàng', EXPERT: 'Chuyên gia' };
const getStaffNames = async (req, res) => {
  try {
    const ids = [...new Set(String(req.query.ids || '').split(',').filter((id) => /^[0-9a-f-]{36}$/i.test(id)))].slice(0, 200);
    if (!ids.length) return res.status(200).json({ data: [] });
    const users = await User.findAll({
      where: { id: { [Op.in]: ids }, role: { [Op.in]: Object.keys(STAFF_ROLE_LABELS) } },
      attributes: ['id', 'role', 'email'], include: [{ model: Profile, attributes: ['full_name'] }],
    });
    res.status(200).json({ data: users.map((u) => ({ id: u.id, role: u.role, role_label: STAFF_ROLE_LABELS[u.role], name: u.Profile?.full_name || u.email })) });
  } catch (error) { res.status(500).json({ message: 'Lỗi server', error: error.message }); }
};

// [QUẢN LÝ] GET /users/audit-actors?ids=a,b — tên người thực hiện trong nhật ký thao tác (nhân viên và khách)
const getAuditActors = async (req, res) => {
  try {
    const ids = [...new Set(String(req.query.ids || '').split(',').filter((id) => /^[0-9a-f-]{36}$/i.test(id)))].slice(0, 300);
    if (!ids.length) return res.status(200).json({ data: [] });
    const users = await User.findAll({ where: { id: { [Op.in]: ids } }, attributes: ['id', 'role', 'email'], include: [{ model: Profile, attributes: ['full_name'] }] });
    res.status(200).json({ data: users.map((u) => ({ id: u.id, role: u.role, role_label: STAFF_ROLE_LABELS[u.role] || 'Khách hàng', name: u.Profile?.full_name || u.email })) });
  } catch (error) { res.status(500).json({ message: 'Lỗi server', error: error.message }); }
};

const getDoctors = async (req, res) => {
  try {
    const doctors = await User.findAll({
      where: { 
        role: 'DOCTOR',
        status: 'ACTIVE' // Chỉ lấy Bác sĩ đang còn làm việc
      },
      attributes: ['id', 'email', 'role'], // CHỈ trả về thông tin công khai an toàn
      include: [
        { 
          model: Profile, 
          attributes: ['full_name', 'avatar'] // Chỉ lấy tên và avatar để hiển thị
        },
        { model: DoctorProfile, attributes: DOCTOR_CARD_FIELDS }
      ]
    });

    res.status(200).json({ data: doctors });
  } catch (error) {
    console.error("Lỗi lấy danh sách bác sĩ:", error);
    res.status(500).json({ message: 'Lỗi server nội bộ', error: error.message });
  }
};

// Lấy danh sách Khách hàng
const getCustomers = async (req, res) => {
  try {
    const customers = await User.findAll({
      where: { role: 'CUSTOMER' },
      attributes: ['id', 'email', 'status'], 
      include: [{ model: Profile, attributes: ['full_name', 'phone', 'dob'] }, { model: PatientProfile, as: 'PatientProfiles' }]
      
    });
    res.status(200).json({ data: customers });
  } catch (error) {
    res.status(500).json({ message: 'Lỗi server', error: error.message });
  }
};

const getCusProfile = async (req, res) => {
  try {
    const user = await User.findByPk(req.user.id, {
      attributes: ['id', 'email', 'role', 'status'],
      include: [
        { model: Profile, attributes: ['full_name', 'phone', 'dob', 'gender', 'avatar'] },
        { model: PatientProfile, as: 'PatientProfiles' }
      ]
    });
    if (!user) return res.status(404).json({ message: 'Không tìm thấy tài khoản' });
    res.status(200).json({ data: user });
  } catch (error) { res.status(500).json({ message: 'Lỗi server', error: error.message }); }
};

// Lấy danh sách Nhân sự nội bộ
const getEmployees = async (req, res) => {
  try {
    const employees = await User.findAll({
      // Nhân viên chính thức: trừ khách và chuyên gia thỉnh giảng (chuyên gia không xếp ca / chấm công)
      where: { role: { [Op.notIn]: ['CUSTOMER', 'GUEST', 'EXPERT'] } },
      attributes: ['id', 'email', 'role', 'status'], 
      include: [{ model: Profile, attributes: ['full_name', 'phone'] }]
    });
    res.status(200).json({ data: employees });
  } catch (error) {
    res.status(500).json({ message: 'Lỗi server', error: error.message });
  }
};

module.exports = {
  getStaffNames,
  getAuditActors,
  lookupCustomerByPhone,
  createWalkInCustomer,
  renewClaimCode, getAllUsers, createUser, updateUser, deleteUser, getDoctors, getPublicDoctors, getTechnicianIds, getCustomers, getEmployees, createQuickCustomer, getCusProfile };