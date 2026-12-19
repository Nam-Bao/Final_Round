const GATEWAY_URL = process.env.GATEWAY_URL || 'http://localhost:4000';
const { SafetyOverride, sequelize, Appointment, AppointmentCancellation, WorkShift, Invoice, Transaction, CustomerPackage, TreatmentPackage, TreatmentSession, ServiceSession, SpaService, Consultation } = require('../models');
const { Op } = require('sequelize');
const dayjs = require('dayjs');
const axios = require('axios');
const clinicScan = require('../utils/clinicScan');
const { isOnlineAppointment } = require('./video.controller');
// Khung giờ khám theo ca (khớp với getAvailableSlots và trang đặt lịch)
const { EXAM_SLOTS, EXAM_SHIFT_HOURS } = require('../utils/shiftSlots');
// Cọc buổi tư vấn chuyên gia đã hoàn thành được trừ vào phí khám
const { findAvailableCredit, getCreditForAppointment, releaseCredit, handleConsultTransfer } = require('./consultation.controller');
const { isDuplicateTransaction, recordTransaction } = require('../utils/bankLog');
const { recordOutgoing, recordClaim, validateClaimInput } = require('../utils/refunds');
const points = require('../utils/points'); // Điểm GlowSkin: hoàn cọc bằng điểm, trả cọc bằng điểm

// Phí khám bác sĩ 100k. Khám online trả trước toàn bộ; khám tại phòng khám cọc 50k, phần còn lại thu khi chốt sale.
// Server tự quyết định, không tin số tiền / ghi chú từ client.
const EXAM_FEE = 100000;
const OFFLINE_DEPOSIT = 50000;

// "Khách cũ" (miễn cọc + miễn phí khám) xét theo HỒ SƠ NGƯỜI ĐƯỢC KHÁM, không theo tài khoản:
// người thân lần đầu khám vẫn phải cọc và trả phí khám. Chỉ tính lịch BÁC SĨ ĐÃ KHÁM XONG
// (chờ thu tiền hoặc hoàn thành). Lịch mới đặt cọc, đang chờ, đang khám, cần đổi lịch, đã hủy, không đến KHÔNG tính:
// trước đây tính cả lịch đã cọc chưa khám => khách mới cọc 1 lịch là đặt thêm lịch khác miễn phí.
const EXAMINED_STATUSES = ['WAITING_FOR_SALE', 'COMPLETED'];
const SELF_RELATIONSHIP = 'Bản thân';
// Ca còn hiệu lực: chấm công xong ca chuyển sang ATTENDED nhưng bác sĩ vẫn đang làm
const WORKING_SHIFT_STATUSES = ['SCHEDULED', 'ATTENDED'];
const WALK_IN = 'WALK_IN';
// Khách đến thẳng không giữ khung giờ: chỉ lịch đặt trước mới chiếm chỗ của khách đặt online / CSKH
const occupiesSlot = { status: { [Op.notIn]: ['CANCELLED', 'NO_SHOW'] }, [Op.or]: [{ source: null }, { source: { [Op.ne]: 'WALK_IN' } }] };

// Lịch tạo trước khi model có cột patient_profile_id bị lưu null => coi là lịch của hồ sơ "Bản thân"
const isOldPatient = async (customer_id, profile) => {
  const profileMatch = profile.relationship === SELF_RELATIONSHIP
    ? { [Op.or]: [{ patient_profile_id: profile.id }, { patient_profile_id: null }] }
    : { patient_profile_id: profile.id };
  // Áp dụng như nhau cho lịch đặt online, CSKH tạo và khách đến thẳng (ngồi chờ rồi bỏ về thì chưa phải khách cũ)
  return (await Appointment.count({ where: { customer_id, ...profileMatch, status: { [Op.in]: EXAMINED_STATUSES } } })) > 0;
};

const calculateDeposit = async (customer_id, profile, preNotes) => {
  if (await isOldPatient(customer_id, profile)) return { amount: 0, isReturningCustomer: true };
  return { amount: isOnlineAppointment({ pre_notes: preNotes }) ? EXAM_FEE : OFFLINE_DEPOSIT, isReturningCustomer: false };
};

// Lấy hồ sơ người bệnh của 1 tài khoản từ service-identity (khách: hồ sơ của chính mình; nhân viên: theo userId).
// Trả về hồ sơ (null nếu không thuộc tài khoản); không gọi được identity => ném lỗi để trả 503.
const findPatientProfile = async (req, customer_id, patient_profile_id) => {
  const url = req.user.role === 'CUSTOMER'
    ? `${GATEWAY_URL}/api/identity/profile/patients`
    : `${GATEWAY_URL}/api/identity/profile/patients/user/${encodeURIComponent(customer_id)}`;
  // identity trả lỗi 4xx (không có quyền / không tìm thấy) -> coi như hồ sơ không hợp lệ;
  // lỗi 5xx (gateway/identity trục trặc) -> ném lỗi để báo khách thử lại, không báo nhầm "hồ sơ không hợp lệ"
  const profRes = await axios.get(url, { headers: { Authorization: req.headers.authorization } })
    .catch(err => { if (err.response && err.response.status < 500) return { data: { data: [] } }; throw err; });
  return (profRes.data?.data || []).find(p => p.id === patient_profile_id) || null;
};

// ===== GIỮ CHỖ CHỜ THANH TOÁN =====
// Lịch khách tự đặt ở trạng thái PENDING_PAYMENT chỉ giữ ca khám trong PAYMENT_HOLD_MINUTES phút.
// Khách rời trang thanh toán (bấm quay lại) hoặc quá hạn mà chưa trả => xóa hẳn lịch + hóa đơn cọc, trả ca về trống.
const { TIMING, durationLabel } = require('../utils/timing');
const PAYMENT_HOLD_MINUTES = TIMING.paymentHoldMinutes;
const holdExpiresAt = (apt) => new Date(new Date(apt.createdAt).getTime() + PAYMENT_HOLD_MINUTES * 60 * 1000);

const discardUnpaid = (where) => sequelize.transaction(async (t) => {
  const apts = await Appointment.findAll({ where: { ...where, status: 'PENDING_PAYMENT' }, transaction: t, lock: t.LOCK.UPDATE });
  if (!apts.length) return 0;
  const ids = apts.map(a => a.id);
  await releaseCredit(ids, t); // phần cọc tư vấn đã gắn vào lịch bỏ dở được trả lại cho khách
  await Invoice.destroy({ where: { appointment_id: { [Op.in]: ids }, payment_status: 'PENDING' }, transaction: t });
  await Appointment.destroy({ where: { id: { [Op.in]: ids } }, transaction: t });
  return ids.length;
});

const releaseExpiredHolds = async () => {
  try {
    const n = await discardUnpaid({ createdAt: { [Op.lt]: new Date(Date.now() - PAYMENT_HOLD_MINUTES * 60 * 1000) } });
    if (n) console.log(`🧹 [HOLD] Đã giải phóng ${n} lịch quá ${PAYMENT_HOLD_MINUTES} phút chưa thanh toán`);
  } catch (err) { console.warn('[HOLD] Lỗi giải phóng lịch quá hạn:', err.message); }
};

// Khách rời trang thanh toán mà chưa trả tiền => hủy giữ chỗ ngay
const abandonUnpaidAppointment = async (req, res) => {
  try {
    const { id } = req.params;
    const apt = await Appointment.findByPk(id);
    if (!apt) return res.status(200).json({ message: 'Lịch giữ chỗ đã được giải phóng' });
    if (apt.customer_id !== req.user.id) return res.status(403).json({ message: 'Bạn không có quyền với lịch hẹn này' });
    if (apt.status !== 'PENDING_PAYMENT') return res.status(409).json({ message: 'Lịch hẹn đã được thanh toán, không thể hủy giữ chỗ' });
    await discardUnpaid({ id });
    res.status(200).json({ message: 'Đã hủy giữ chỗ, ca khám được trả lại' });
  } catch (error) { res.status(500).json({ message: 'Lỗi server', error: error.message }); }
};

// Báo giá cọc cho màn hình đặt lịch (cùng công thức với lúc tạo lịch => số hiển thị luôn khớp số phải trả)
const getDepositQuote = async (req, res) => {
  try {
    const { patient_profile_id } = req.query;
    if (!patient_profile_id) return res.status(400).json({ message: 'Thiếu hồ sơ người khám' });
    let profile;
    try { profile = await findPatientProfile(req, req.user.id, patient_profile_id); }
    catch (err) { return res.status(503).json({ message: 'Không xác minh được hồ sơ người bệnh, vui lòng thử lại' }); }
    if (!profile) return res.status(403).json({ message: 'Hồ sơ người bệnh không thuộc tài khoản của bạn' });

    const old = await isOldPatient(req.user.id, profile);
    // Cọc tư vấn chuyên gia còn hạn => trừ vào phí khám (khám online trả trước nên trừ ngay; tại quầy trừ lúc chốt bill)
    const credit = old ? null : await findAvailableCredit(req.user.id);
    const consultCredit = credit ? Number(credit.deposit_amount) : 0;
    const online = old ? 0 : Math.max(EXAM_FEE - consultCredit, 0);
    const offline = old ? 0 : OFFLINE_DEPOSIT;
    res.status(200).json({
      data: {
        isOldCustomer: old, examFee: EXAM_FEE, consultCredit, online, offline,
        // Điểm GlowSkin: số điểm cần để trả cọc từng hình thức (đủ điểm mới trả được bằng điểm)
        points: { balance: await points.balanceOf(req.user.id), value_vnd: points.POINT_VALUE_VND, online: points.pointsToPay(online), offline: points.pointsToPay(offline) },
      }
    });
  } catch (error) { res.status(500).json({ message: 'Lỗi server', error: error.message }); }
};

// Hóa đơn cọc 0đ nghĩa là khách cũ được miễn phí khám
const getExamFee = (invoice) => (invoice && Number(invoice.total_amount) === 0 ? 0 : EXAM_FEE);
const getDepositPaid = (invoice) => (invoice?.payment_status === 'PAID' ? Number(invoice.total_amount) : 0);

// Đánh dấu đã thu tiền cọc: lịch online vào thẳng hàng chờ bác sĩ, lịch tại phòng khám chờ check-in
const { sendEmail } = require('../utils/mail');
// Dữ liệu email của 1 lịch khám (chỉ mã + giờ, không gửi thông tin y tế)
const aptMail = (apt) => ({ appointment_id: apt.id, date: apt.appointment_date, time: String(apt.appointment_time).slice(0, 5), online: isOnlineAppointment(apt), doctor_id: apt.doctor_id, patient_profile_id: apt.patient_profile_id });

const markDepositPaid = async (apt, invoice, paymentMethod, note, transaction) => {
  apt.status = isOnlineAppointment(apt) ? 'WAITING' : 'CONFIRMED';
  await apt.save({ transaction });
  // Email xác nhận đặt lịch (key theo lịch => gọi lại không gửi trùng)
  sendEmail('APPOINTMENT_BOOKED', apt.customer_id, `APT_BOOKED:${apt.id}`, { ...aptMail(apt), paid: Number(invoice?.total_amount || 0) });
  if (invoice && invoice.payment_status === 'PENDING') {
    invoice.payment_status = 'PAID';
    invoice.payment_method = paymentMethod;
    await invoice.save({ transaction });
    if (Number(invoice.total_amount) > 0) {
      await Transaction.create({ invoice_id: invoice.id, amount: invoice.total_amount, transaction_type: 'INCOME', note }, { transaction });
    }
  }
};

// Đơn thuốc / mỹ phẩm: [{ product_id, quantity }]. Vẫn nhận dữ liệu cũ dạng mảng mã sản phẩm (mỗi mã = 1 sản phẩm).
// Gộp dòng trùng, số lượng 1 - 20.
const normalizeMedicines = (list) => {
  const qty = {};
  const usage = {}; // cách dùng bác sĩ ghi cho từng sản phẩm (in trên đơn thuốc)
  (Array.isArray(list) ? list : []).forEach((m) => {
    const productId = typeof m === 'string' ? m : (m?.product_id || m?.id);
    const quantity = typeof m === 'string' ? 1 : Math.min(Math.max(parseInt(m?.quantity, 10) || 1, 1), 20);
    if (productId) qty[productId] = Math.min((qty[productId] || 0) + quantity, 20);
    const text = typeof m === 'object' ? String(m?.usage || '').replace(/\s+/g, ' ').trim().slice(0, 300) : '';
    if (productId && text) usage[productId] = text;
  });
  return Object.entries(qty).map(([product_id, quantity]) => ({ product_id, quantity, ...(usage[product_id] ? { usage: usage[product_id] } : {}) }));
};

class CheckoutError extends Error {}

// Tính hóa đơn chốt sale từ giá trong DB: phí khám + dịch vụ/gói/thuốc, tiền cọc đã thu được trừ đúng 1 lần.
// selected_medicines đã được normalizeMedicines; báo lỗi nếu sản phẩm không còn bán hoặc không đủ hàng.
const calculateCheckoutBill = async ({ invoice, selected_services, selected_packages, selected_medicines, transferred = 0 }) => {
  const [services, packages, productsRes] = await Promise.all([
    selected_services.length ? SpaService.findAll({ where: { id: selected_services }, raw: true }) : [],
    selected_packages.length ? TreatmentPackage.findAll({ where: { id: selected_packages }, raw: true }) : [],
    selected_medicines.length ? axios.get(`${GATEWAY_URL}/api/commerce/products`) : { data: { data: [] } },
  ]);
  const catalog = productsRes.data.data || [];
  const productLines = selected_medicines.map((m) => {
    const product = catalog.find(p => p.id === m.product_id);
    if (!product) throw new CheckoutError('Có sản phẩm trong đơn không còn bán, vui lòng chọn lại');
    if (Number(product.stock_quantity || 0) < m.quantity) {
      throw new CheckoutError(`Sản phẩm ${product.name} chỉ còn ${product.stock_quantity || 0} trong kho`);
    }
    return { id: product.id, name: product.name, price: Number(product.price), quantity: m.quantity, amount: Number(product.price) * m.quantity };
  });

  const scope_values = {
    SPA_SERVICE: services.reduce((s, x) => s + Number(x.price), 0),
    TREATMENT_PACKAGE: packages.reduce((s, x) => s + Number(x.promotional_price || x.price), 0),
    PRODUCT: productLines.reduce((s, x) => s + x.amount, 0),
  };
  const items_total = scope_values.SPA_SERVICE + scope_values.TREATMENT_PACKAGE + scope_values.PRODUCT;
  const exam_fee = getExamFee(invoice);
  // Cọc của lịch này + cọc chuyển từ lịch hẹn ngày sau (khách khám sớm tại quầy thay cho lịch đó)
  const transferred_deposit = Number(transferred || 0);
  const deposit_paid = getDepositPaid(invoice) + transferred_deposit;
  // Cọc buổi tư vấn chuyên gia đã gắn vào lịch khám này = tiền khách đã trả trước
  const consult_credit = invoice?.appointment_id ? await getCreditForAppointment(invoice.appointment_id) : 0;

  return {
    exam_fee, deposit_paid, transferred_deposit, consult_credit, items_total, scope_values, gross: exam_fee + items_total,
    // Dòng chi tiết để lưu vào hoá đơn (báo cáo doanh thu theo dịch vụ / gói)
    service_items: services.map((s) => ({ id: s.id, name: s.name, price: Number(s.price) })),
    package_items: packages.map((p) => ({ id: p.id, name: p.name, price: Number(p.promotional_price || p.price), sessions: p.total_sessions })),
    product_items: productLines.map(({ amount, ...p }) => p),
  };
};

class WalkInError extends Error {
  constructor(message, status = 400, extra = {}) { super(message); this.status = status; this.extra = extra; }
}
// Lớp chặn cuối trong CSDL: unique index "appointments_slot_uq" (devops/sql/lich-kham-khong-trung-gio.sql) không cho 2 lịch
// còn hiệu lực cùng bác sĩ + ngày + giờ. Bình thường khóa bác sĩ + ngày đã chặn trước; lỗi này chỉ xảy ra nếu có đường ghi quên khóa.
const SLOT_UNIQUE_INDEX = 'appointments_slot_uq';
const isSlotTaken = (error) => error?.name === 'SequelizeUniqueConstraintError' && (error.original || error.parent)?.constraint === SLOT_UNIQUE_INDEX;
const walkInFail = (res, error) => {
  if (error instanceof WalkInError || error instanceof points.PointError) return res.status(error.status).json({ message: error.message, ...error.extra });
  if (isSlotTaken(error)) return res.status(409).json({ message: 'Giờ này vừa có người đặt, vui lòng chọn giờ khác' });
  return res.status(500).json({ message: 'Lỗi server', error: error.message });
};

// Thứ tự vào phòng: khách đến thẳng theo giờ được chuyển vào hàng chờ. Khách đặt trước tính theo giờ hẹn, sớm hơn NEXT_BOOKED_WARNING_MINUTES phút
// nên khách hẹn sắp tới giờ đã có mặt được khám trước khách đến thẳng, còn khách hẹn đến rất sớm không chen trước người hẹn sớm hơn.
const NEXT_BOOKED_WARNING_MINUTES = 15;
const scheduledAt = (a) => dayjs(`${a.appointment_date} ${String(a.appointment_time).slice(0, 5)}`);
const queueTime = (a) => {
  if (a.source === WALK_IN) return dayjs(a.queued_at || a.arrived_at);
  const queued = a.queued_at ? dayjs(a.queued_at) : null;
  const at = scheduledAt(a);
  return (queued && queued.isAfter(at) ? queued : at).subtract(NEXT_BOOKED_WARNING_MINUTES, 'minute');
};
const byQueue = (a, b) => queueTime(a).valueOf() - queueTime(b).valueOf();
// Khóa lịch của 1 bác sĩ trong 1 ngày (khóa của transaction: commit / rollback là tự nhả).
// Chờ khóa tối đa LOCK_WAIT_MS: khóa bị giữ bất thường (phiên treo, ai đó khóa tay trong pgAdmin...) thì báo khách thử lại
// thay vì quay "đang tải" mãi, và trả kết nối về pool để các chức năng khác của booking không bị treo theo.
const LOCK_WAIT_MS = 5000;
const lockDoctor = async (doctorId, day, transaction) => {
  await sequelize.query(`SET LOCAL lock_timeout = '${LOCK_WAIT_MS}ms'`, { transaction });
  try {
    await sequelize.query('SELECT pg_advisory_xact_lock(hashtext(:key))', { replacements: { key: `${doctorId}:${day}` }, transaction });
  } catch (error) {
    if ((error.original || error.parent)?.code === '55P03') { // lock_not_available: hết thời gian chờ khóa
      throw new WalkInError('Lịch của bác sĩ ngày này đang được cập nhật, vui lòng thử lại sau ít phút', 503, { code: 'SLOT_BUSY' });
    }
    throw error;
  }
  await sequelize.query('SET LOCAL lock_timeout = DEFAULT', { transaction }); // chỉ giới hạn câu xin khóa, các câu sau như cũ
};

// [DOCTOR] PUT /appointments/:id/start-exam — bác sĩ bấm Bắt đầu khám: mỗi bác sĩ chỉ khám 1 khách tại một thời điểm
const startExam = async (req, res) => {
  try {
    await sequelize.transaction(async (t) => {
      const apt = await Appointment.findByPk(req.params.id, { transaction: t, lock: t.LOCK.UPDATE });
      if (!apt || apt.doctor_id !== req.user.id) throw new WalkInError('Không tìm thấy khách trong hàng chờ của bạn', 404);
      if (apt.status !== 'WAITING') throw new WalkInError('Khách này không ở hàng chờ', 409);
      await lockDoctor(req.user.id, apt.appointment_date, t);
      const busy = await Appointment.count({ where: { doctor_id: req.user.id, appointment_date: apt.appointment_date, status: 'IN_PROGRESS' }, transaction: t });
      if (busy) throw new WalkInError('Bạn đang khám một khách khác, hãy hoàn tất hoặc trả khách đó về hàng chờ trước', 409);
      await apt.update({ status: 'IN_PROGRESS', exam_started_at: new Date() }, { transaction: t });
      // Khám trực tiếp: khách soi da trong lúc chờ mà tại quầy không chụp ảnh => đính ảnh lượt soi đúng ngày khám
      if (!isOnlineAppointment(apt)) {
        t.afterCommit(async () => { try { if (await clinicScan.attachSelfScanIfNoPhotos(apt)) await apt.save(); } catch (e) { console.warn('Đính ảnh lượt soi da:', e.message); } });
      }
    });
    res.status(200).json({ message: 'Đã bắt đầu khám' });
  } catch (error) { walkInFail(res, error); }
};

// [DOCTOR] PUT /appointments/:id/return-to-queue — bấm nhầm hoặc khách cần chờ thêm: trả khách về hàng chờ
const returnToQueue = async (req, res) => {
  try {
    const [count] = await Appointment.update({ status: 'WAITING', exam_started_at: null }, { where: { id: req.params.id, doctor_id: req.user.id, status: 'IN_PROGRESS' } });
    if (!count) throw new WalkInError('Khách này không ở trạng thái đang khám', 409);
    res.status(200).json({ message: 'Đã trả khách về hàng chờ' });
  } catch (error) { walkInFail(res, error); }
};

const getMyTodayAppointments = async (req, res) => {
  try {
    const today = dayjs().format('YYYY-MM-DD');
    const myDoctorId = req.user.id; 

    const appointments = await Appointment.findAll({
      where: {
        doctor_id: myDoctorId,
        appointment_date: today,
        status: { [Op.in]: ['WAITING', 'IN_PROGRESS', 'COMPLETED'] }
      },
      order: [['appointment_time', 'ASC']],
      raw: true 
    });

    if (appointments.length === 0) return res.status(200).json({ data: [] });

    const token = req.headers.authorization; 
    let allUsers = [];
    try {
      const identityResponse = await axios.get(`${GATEWAY_URL}/api/identity/users/customers`, { headers: { 'Authorization': token } });
      allUsers = identityResponse.data.data;
    } catch (identityError) {
      console.warn("Không thể gọi sang service-identity:", identityError.message);
    }

    // Phí khám và tiền đã cọc: bác sĩ xem tạm tính số tiền khách phải trả khi tư vấn dịch vụ / gói / mỹ phẩm
    const invoices = await Invoice.findAll({ where: { appointment_id: appointments.map((a) => a.id) }, raw: true });

    const enrichedAppointments = appointments.map(apt => {
      const customerInfo = allUsers.find(u => u.id === apt.customer_id);
      const patientProfile = customerInfo?.PatientProfiles?.find(p => p.id === apt.patient_profile_id);
      const invoice = invoices.find((inv) => inv.appointment_id === apt.id);

      return {
        ...apt,
        exam_fee: getExamFee(invoice),
        deposit_paid: getDepositPaid(invoice) + Number(apt.transferred_deposit || 0),
        customer_name: patientProfile?.full_name || customerInfo?.Profile?.full_name || 'Khách vãng lai',
        customer_phone: patientProfile?.phone || customerInfo?.Profile?.phone || 'Chưa cập nhật',
        dob: patientProfile?.dob || customerInfo?.Profile?.dob || null,
        gender: patientProfile?.gender || customerInfo?.Profile?.gender || 'OTHER',
        patient_profile_id: apt.patient_profile_id, 
        pre_notes: apt.pre_notes || '',
        pre_exam_images: apt.pre_exam_images || [],
        pre_exam_image_meta: apt.pre_exam_image_meta || {},
        ai_consent: apt.ai_consent || null,
      };
    });

    // Đang khám ở đầu, rồi tới hàng chờ theo thứ tự vào phòng, khách đã xong ở cuối
    const rank = { IN_PROGRESS: 0, WAITING: 1 };
    enrichedAppointments.sort((a, b) => (rank[a.status] ?? 2) - (rank[b.status] ?? 2) || byQueue(a, b));
    res.status(200).json({ data: enrichedAppointments });
  } catch (error) {
    res.status(500).json({ message: 'Lỗi server', error: error.message });
  }
};

// Trạng thái lịch CHƯA khám: hóa đơn lúc này chỉ chứa tiền cọc (sau khi chốt bill mới thành tổng hóa đơn)
const PRE_EXAM_STATUSES = ['PENDING_PAYMENT', 'PENDING', 'CONFIRMED', 'NEEDS_RESCHEDULE', 'CHECK_IN', 'WAITING'];

const getMyHistory = async (req, res) => {
  try {
    const history = await Appointment.findAll({
      where: { customer_id: req.user.id },
      include: [
        { model: Invoice, attributes: ['payment_status', 'total_amount'] },
        { model: AppointmentCancellation, attributes: ['initiator', 'reason', 'deposit_paid', 'deposit_outcome', 'refund_ref', 'refund_note', 'refunded_at', 'createdAt'] }
      ],
      order: [['createdAt', 'DESC']]
    });
    // Lịch đang được giữ cho lượt khám tại quầy hôm nay => trang khách ẩn nút Hủy / Đổi và hiện lý do
    const today = dayjs().format('YYYY-MM-DD');
    const held = new Set(history.filter((a) => a.transfer_from_id && a.source === WALK_IN && a.appointment_date === today && OPEN_WALK_IN_STATUSES.includes(a.status)).map((a) => a.transfer_from_id));
    // Tiền cọc đã đóng của lịch chưa khám => trang khách cảnh báo trước khi tự hủy (hủy sẽ mất cọc)
    const data = history.map((apt) => {
      const { Invoice: invoice, ...rest } = apt.toJSON();
      const deposit = getDepositPaid(invoice);
      return { ...rest, deposit_paid: PRE_EXAM_STATUSES.includes(apt.status) ? deposit : 0, held_message: held.has(apt.id) ? reservedCustomerMessage(deposit) : null };
    });
    res.status(200).json({ data });
  } catch (error) {
    res.status(500).json({ message: 'Lỗi server', error: error.message });
  }
};

const getTakenSlots = async (req, res) => {
  try {
    await releaseExpiredHolds(); // Ca của lịch quá hạn thanh toán phải hiện trống ngay, không chờ job định kỳ
    const { doctorId, date } = req.query;
    if (!doctorId || !date) return res.status(400).json({ message: 'Thiếu doctorId hoặc date' });

    const takenAppointments = await Appointment.findAll({
      where: { doctor_id: doctorId, appointment_date: date, ...occupiesSlot },
      attributes: ['appointment_time'], raw: true
    });

    const takenTimes = takenAppointments.map(apt => apt.appointment_time);
    res.status(200).json({ data: takenTimes });
  } catch (error) {
    res.status(500).json({ message: 'Lỗi server', error: error.message });
  }
};

// Trả về { status, message } nếu không đặt được, null nếu hợp lệ. Giờ tính theo múi giờ của server (VN).
const validateAppointmentSlot = async ({ doctor_id, appointment_date, appointment_time, isCustomer, excludeId, transaction, allowPastTime = false }) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(appointment_date) || !/^\d{2}:\d{2}(:\d{2})?$/.test(appointment_time)) {
    return { status: 400, message: 'Ngày hoặc giờ khám không hợp lệ' };
  }
  const time = appointment_time.slice(0, 5);
  const slotStart = dayjs(`${appointment_date} ${time}`);
  if (!slotStart.isValid() || slotStart.format('YYYY-MM-DD') !== appointment_date) {
    return { status: 400, message: 'Ngày hoặc giờ khám không hợp lệ' };
  }
  // Chỉ đặt giờ trong tương lai (khách vãng lai đã có danh sách chờ riêng, không cần giờ). Riêng đổi bác sĩ mà giữ nguyên
  // ngày giờ của lịch hôm nay (allowPastTime) thì vẫn được, để CSKH chuyển khách sang bác sĩ khác khi khách tới trễ.
  if (allowPastTime ? slotStart.isBefore(dayjs(), 'day') : !slotStart.isAfter(dayjs())) {
    return { status: 400, message: 'Không thể đặt lịch vào thời gian đã qua, vui lòng chọn ngày giờ khác' };
  }
  if (!doctor_id) return null;

  // Phải đi cùng transaction: gọi trong lúc giữ khóa bác sĩ mà xin kết nối mới thì khi nhiều người đặt cùng lúc,
  // mọi kết nối của pool đều đang chờ khóa => kẹt (deadlock pool) tới khi hết hạn chờ kết nối
  const shifts = await WorkShift.findAll({ where: { employee_id: doctor_id, date: appointment_date, status: { [Op.in]: WORKING_SHIFT_STATUSES } }, raw: true, transaction });
  if (!shifts.some(s => (EXAM_SLOTS[s.shift_type] || []).includes(time))) {
    return { status: 400, message: 'Bác sĩ không có lịch làm việc vào giờ này, vui lòng chọn giờ khác' };
  }
  const taken = await Appointment.count({
    where: {
      doctor_id, appointment_date, appointment_time: { [Op.in]: [time, `${time}:00`] }, ...occupiesSlot,
      ...(excludeId ? { id: { [Op.ne]: excludeId } } : {})
    },
    transaction
  });
  if (taken > 0) return { status: 409, message: 'Giờ này vừa có người đặt, vui lòng chọn giờ khác' };
  return null;
};

// Khi nhân viên đổi bác sĩ / ngày / giờ của lịch có sẵn: kiểm tra lại khung giờ mới
const validateSlotChange = (apt, { doctor_id, appointment_date, appointment_time }, transaction) => {
  const next = {
    doctor_id: doctor_id !== undefined ? doctor_id : apt.doctor_id,
    appointment_date: appointment_date || apt.appointment_date,
    appointment_time: String(appointment_time || apt.appointment_time)
  };
  const sameTime = next.appointment_date === apt.appointment_date && next.appointment_time.slice(0, 5) === String(apt.appointment_time).slice(0, 5);
  const changed = next.doctor_id !== apt.doctor_id || !sameTime;
  return changed ? validateAppointmentSlot({ ...next, isCustomer: false, excludeId: apt.id, transaction, allowPastTime: sameTime }) : null;
};

// Khoá lịch của bác sĩ trong ngày rồi mới kiểm tra và ghi: 2 người đặt / đổi vào cùng 1 giờ thì người sau thấy giờ đã có người
const lockSlot = (doctorId, date, transaction) => (doctorId && date ? lockDoctor(doctorId, date, transaction) : null);
const throwSlotError = (slotError) => { if (slotError) throw new WalkInError(slotError.message, slotError.status); };

const createAppointment = async (req, res) => {
  try {
    const customer_id = req.user.role === 'CUSTOMER' ? req.user.id : req.body.customer_id; 
    const { patient_profile_id, doctor_id, type, appointment_date, appointment_time, symptoms, pre_notes, pre_exam_images } = req.body;

    if (!appointment_date || !appointment_time || !customer_id || !patient_profile_id) {
       return res.status(400).json({ message: 'Vui lòng điền đủ thông tin hồ sơ và thời gian' });
    }
    // Ảnh da khách tự tải: chỉ cho khám online (bác sĩ không gặp trực tiếp) và BẮT BUỘC khi khách tự đặt;
    // khám trực tiếp thì CSKH chụp tại quầy nên không nhận ảnh lúc đặt lịch
    const online = isOnlineAppointment({ pre_notes });
    let customerImages = online ? clinicScan.normalize(pre_exam_images, 5) : [];
    // Khám online: khách có lượt tự soi da đúng ngày khám thì được dùng ảnh lượt soi đó thay vì tải ảnh (server tự lấy ảnh từ service AI)
    let imageSource = { source: 'customer' };
    if (online && req.body.scan_id) {
      let scans = [];
      try { scans = await clinicScan.selfScansOfDay({ customerId: customer_id, profileId: patient_profile_id, date: appointment_date }); }
      catch (err) { return res.status(503).json({ message: 'Không lấy được ảnh lượt soi da, vui lòng thử lại hoặc tải ảnh' }); }
      const scan = scans.find((x) => x.id === String(req.body.scan_id));
      if (!scan) return res.status(400).json({ code: 'SCAN_NOT_FOUND', message: 'Lượt soi da không thuộc hồ sơ này hoặc không cùng ngày khám, vui lòng tải ảnh' });
      customerImages = clinicScan.normalize(scan.images, 3);
      imageSource = { source: 'ai_self', analysisId: scan.id, at: new Date(scan.created_at).toISOString() };
    }
    if (online && req.user.role === 'CUSTOMER' && !customerImages.length) {
      return res.status(400).json({ code: 'PHOTOS_REQUIRED', message: 'Khám online cần ít nhất 1 ảnh tình trạng da để bác sĩ xem trước' });
    }

    // Ngày giờ hợp lệ, không ở quá khứ, đúng ca làm của bác sĩ và chưa ai đặt (lịch giữ chỗ quá hạn thanh toán không tính)
    await releaseExpiredHolds();
    const slotError = await validateAppointmentSlot({ doctor_id, appointment_date, appointment_time, isCustomer: req.user.role === 'CUSTOMER' });
    if (slotError) return res.status(slotError.status).json({ message: slotError.message });

    // Hồ sơ người khám phải là hồ sơ thật thuộc tài khoản khách (cần cả quan hệ "Bản thân"/người thân để tính cọc)
    let profile;
    try { profile = await findPatientProfile(req, customer_id, patient_profile_id); }
    catch (err) { return res.status(503).json({ message: 'Không kiểm tra được hồ sơ người khám, vui lòng thử lại sau' }); }
    if (!profile) {
      return res.status(400).json({ message: 'Hồ sơ người khám không hợp lệ, vui lòng chọn lại' });
    }

    let finalPreNotes = pre_notes;
    if (isOnlineAppointment({ pre_notes }) && symptoms) {
       const formattedSymptomsForDoctor = symptoms.replace(/\n/g, ' - ');
       finalPreNotes = `${pre_notes} - ${formattedSymptomsForDoctor}`;
    }

    const deposit = await calculateDeposit(customer_id, profile, finalPreNotes);

    // Khách trả cọc bằng Điểm GlowSkin: chỉ khi đủ điểm cho toàn bộ cọc => xác nhận lịch ngay, không giữ chỗ chờ QR
    const usePoints = req.user.role === 'CUSTOMER' && req.body.use_points === true;
    const { newAppointment, invoice, consultCredit, pointsUsed } = await sequelize.transaction(async (t) => {
      await lockSlot(doctor_id, appointment_date, t);
      throwSlotError(await validateAppointmentSlot({ doctor_id, appointment_date, appointment_time, isCustomer: req.user.role === 'CUSTOMER', transaction: t }));
      const created = await Appointment.create({
        customer_id,
        patient_profile_id,
        doctor_id: doctor_id || null,
        consultant_id: req.user.role !== 'CUSTOMER' ? req.user.id : null,
        type: type || 'NEW_EXAM',
        appointment_date,
        appointment_time,
        symptoms: '',
        pre_notes: finalPreNotes,
        status: req.user.role === 'CUSTOMER' ? 'PENDING_PAYMENT' : 'PENDING',
        // Ảnh da khách tự tải khi đặt lịch online (chỉ ảnh Cloudinary của hệ thống, tối đa 5) => pre_exam_images + pre_exam_image_meta
        ...(() => { const o = {}; clinicScan.setCustomerImages(o, customerImages, imageSource); return o; })(),
      }, { transaction: t });

      // Gắn 1 khoản cọc tư vấn chuyên gia (nếu có) vào lịch khám này; khách cũ được miễn phí khám nên không cần
      let credit = 0;
      if (!deposit.isReturningCustomer) {
        const consult = await findAvailableCredit(customer_id, t);
        if (consult) {
          await consult.update({ credit_appointment_id: created.id }, { transaction: t });
          credit = Number(consult.deposit_amount);
        }
      }
      // Khám online trả trước toàn bộ phí khám => trừ cọc tư vấn ngay; khám tại quầy vẫn cọc như cũ, trừ lúc chốt bill
      const amount = isOnlineAppointment(created) ? Math.max(deposit.amount - credit, 0) : deposit.amount;
      const inv = await Invoice.create({ customer_id, appointment_id: created.id, total_amount: amount, payment_status: 'PENDING' }, { transaction: t });
      let used = 0;
      if (usePoints && amount > 0) {
        used = points.pointsToPay(amount);
        await points.spend({ customerId: customer_id, points: used, type: 'SPEND_APPOINTMENT', referenceType: 'APPOINTMENT', referenceId: created.id, note: `Trả cọc lịch khám ${created.id.slice(0, 6).toUpperCase()}` }, t);
        // Không ghi Transaction INCOME: không có tiền mới vào, điểm là khoản phòng khám đã nợ khách từ trước
        await created.update({ status: isOnlineAppointment(created) ? 'WAITING' : 'CONFIRMED' }, { transaction: t });
        await inv.update({ payment_status: 'PAID', payment_method: 'POINTS' }, { transaction: t });
      }
      return { newAppointment: created, invoice: inv, consultCredit: credit, pointsUsed: used };
    });
    if (pointsUsed) sendEmail('APPOINTMENT_BOOKED', newAppointment.customer_id, `APT_BOOKED:${newAppointment.id}`, { ...aptMail(newAppointment), paid: Number(invoice.total_amount) });

    // Khách cũ miễn phí cọc: chốt lịch luôn, không cần qua trang thanh toán
    if (deposit.amount === 0 && req.user.role === 'CUSTOMER') {
      await markDepositPaid(newAppointment, invoice, 'UNKNOWN', 'Khách cũ miễn phí phí khám');
    }

    res.status(201).json({
      message: 'Tạo lịch khám thành công',
      data: newAppointment,
      deposit_amount: Number(invoice.total_amount),
      consult_credit: consultCredit,
      is_returning_customer: deposit.isReturningCustomer,
      points_used: pointsUsed,
      paid: pointsUsed > 0 || deposit.amount === 0,
    });
  } catch (error) { walkInFail(res, error); }
};

// Khách hỏi trạng thái thanh toán + số tiền cần chuyển (lấy từ hóa đơn, không lấy từ URL)
const checkPaymentStatus = async (req, res) => {
  try {
    const { id } = req.params;
    const apt = await Appointment.findByPk(id);
    if (!apt || (req.user.role === 'CUSTOMER' && apt.customer_id !== req.user.id)) {
      return res.status(404).json({ message: 'Lịch giữ chỗ đã hết hạn hoặc đã bị hủy, vui lòng đặt lại' });
    }
    const invoice = await Invoice.findOne({ where: { appointment_id: id } });
    res.status(200).json({
      isPaid: apt.status !== 'PENDING_PAYMENT',
      amount: invoice ? Number(invoice.total_amount) : 0,
      exam_fee: getExamFee(invoice),
      is_online: isOnlineAppointment(apt),
      holdExpiresAt: apt.status === 'PENDING_PAYMENT' ? holdExpiresAt(apt) : null // Trang thanh toán đếm ngược
    });
  } catch (error) { res.status(500).json({ message: 'Lỗi server', error: error.message }); }
};

// [STAFF] Nhân viên xác nhận khách đã đóng cọc bằng tiền mặt tại quầy
const confirmPayment = async (req, res) => {
  try {
    const { id } = req.params;
    const apt = await Appointment.findByPk(id);
    if (!apt) return res.status(404).json({ message: 'Không tìm thấy lịch hẹn' });
    if (apt.status !== 'PENDING_PAYMENT') return res.status(400).json({ message: 'Lịch hẹn này không ở trạng thái chờ thanh toán' });

    const invoice = await Invoice.findOne({ where: { appointment_id: id } });
    await markDepositPaid(apt, invoice, 'CASH', `Thu cọc tiền mặt tại quầy (NV ${req.user.id})`);
    res.status(200).json({ message: 'Xác nhận thanh toán thành công!', data: apt });
  } catch (error) { res.status(500).json({ message: 'Lỗi server', error: error.message }); }
};

// Webhook SePay báo có tiền chuyển khoản vào tài khoản.
// API key SePay đã được kiểm tra ở route (middleware verifySepay) để chống giả mạo.
const sepayWebhook = async (req, res) => {
  try {
    const { id: externalId, transferAmount, content, transferType, transactionDate, referenceCode } = req.body;
    const amount = Number(transferAmount);
    if (!(amount > 0)) return res.status(200).json({ success: true });
    // Tiền ra: dùng để xác minh các khoản nhân viên báo "đã hoàn tiền" (nội dung "HOAN <mã>")
    if (transferType === 'out') {
      if (!(await isDuplicateTransaction(externalId))) await recordOutgoing({ externalId, amount, content, receivedAt: transactionDate, referenceCode });
      return res.status(200).json({ success: true });
    }
    if (transferType && transferType !== 'in') return res.status(200).json({ success: true });
    // Mã đơn mỹ phẩm "SP xxxxxx": service-commerce xử lý và tự lưu sổ
    if (/(?<![a-z0-9])SP\s?[a-z0-9]{6}/i.test(String(content || ''))) return res.status(200).json({ success: true });
    // SePay gửi lại giao dịch đã xử lý => bỏ qua
    if (await isDuplicateTransaction(externalId)) return res.status(200).json({ success: true });

    // SePay gửi MỌI giao dịch tới cả webhook đặt lịch lẫn webhook mỹ phẩm => chỉ nhận mã đứng riêng
    let outcome = await handleConsultTransfer(content, amount); // cọc tư vấn "TV xxxxxx"
    // Thu tiền sau khám "HD xxxxxx": tiền về đủ thì tự chốt bill CSKH đã lập
    if (!outcome) outcome = await handleCheckoutTransfer(content, amount, externalId);
    const match = !outcome && String(content || '').match(/(?<![a-z0-9])O2O\s?([a-z0-9]{6})/i);
    if (match) {
      const orderCode = match[1].toLowerCase();
      const pendingApts = await Appointment.findAll({ where: { status: 'PENDING_PAYMENT' } });
      const candidates = pendingApts.filter(a => a.id.toLowerCase().startsWith(orderCode));
      // Mã 6 ký tự có thể trùng giữa 2 lịch => không tự đoán, để nhân viên đối soát tay
      if (candidates.length !== 1) {
        outcome = { code_type: 'APPOINTMENT', code: orderCode, status: 'UNMATCHED', reason: candidates.length ? 'Mã trùng nhiều lịch hẹn' : 'Không còn lịch chờ thanh toán (giữ chỗ đã hết hạn hoặc đã hủy)' };
      } else {
        const apt = candidates[0];
        const invoice = await Invoice.findOne({ where: { appointment_id: apt.id } });
        if (invoice && amount >= Number(invoice.total_amount)) {
          // Khóa lịch và kiểm tra lại: việc dọn giữ chỗ hết hạn / khách rời trang có thể vừa xóa lịch này.
          // Không khóa thì giao dịch bị ghi "đã khớp" cho lịch không còn => khách mất tiền mà không có lịch.
          const paid = await sequelize.transaction(async (t) => {
            const locked = await Appointment.findByPk(apt.id, { transaction: t, lock: t.LOCK.UPDATE });
            if (!locked || locked.status !== 'PENDING_PAYMENT') return false;
            const lockedInvoice = await Invoice.findOne({ where: { appointment_id: apt.id }, transaction: t, lock: t.LOCK.UPDATE });
            await markDepositPaid(locked, lockedInvoice, 'VIETQR', `Khách thanh toán cọc VietQR cho đơn ${orderCode.toUpperCase()}`, t);
            return true;
          });
          const excess = amount - Number(invoice.total_amount);
          outcome = !paid
            ? { code_type: 'APPOINTMENT', code: orderCode, status: 'UNMATCHED', reason: 'Giữ chỗ vừa hết hạn trước khi tiền về, cần hoàn tiền cho khách' }
            : excess > 0
              ? { code_type: 'APPOINTMENT', code: orderCode, status: 'OVERPAID', matched_id: apt.id, reason: `Chuyển thừa ${excess.toLocaleString('vi-VN')}đ, cần hoàn phần dư` }
              : { code_type: 'APPOINTMENT', code: orderCode, status: 'MATCHED', matched_id: apt.id };
        } else {
          outcome = { code_type: 'APPOINTMENT', code: orderCode, status: 'PARTIAL', matched_id: apt.id, reason: `Chuyển thiếu: cần ${Number(invoice?.total_amount || 0).toLocaleString('vi-VN')}đ` };
        }
      }
    }
    await recordTransaction({
      externalId, amount, content, receivedAt: transactionDate, referenceCode,
      ...(outcome || { code_type: 'NONE', status: 'UNMATCHED', reason: 'Nội dung chuyển khoản không có mã lịch' }),
    });
    res.status(200).json({ success: true });
  } catch (error) {
    res.status(200).json({ success: false, message: error.message });
  }
};

const getConsultantQueues = async (req, res) => {
  try {
    const today = dayjs().format('YYYY-MM-DD');
    await releaseStaleWalkIns(today);
    const appointments = await Appointment.findAll({
      where: { status: { [Op.in]: ['PENDING', 'CONFIRMED', 'WAITING_FOR_SALE', 'NEEDS_RESCHEDULE', 'CHECK_IN'] } }, raw: true
    });
    
    const invoices = await Invoice.findAll({ raw: true });
    const token = req.headers.authorization;
    let allUsers = [];
    try {
      allUsers = (await axios.get(`${GATEWAY_URL}/api/identity/users/customers`, { headers: { 'Authorization': token } })).data.data;
    } catch (error) {}

    const queues = { checkIn: [], walkIn: [], hotLeads: [], reschedule: [] };
    // Cọc tư vấn chuyên gia đã gắn vào các lịch khám đang chờ (trừ khi chốt bill)
    const credits = await Consultation.findAll({
      where: { credit_appointment_id: { [Op.in]: appointments.map(a => a.id) } }, attributes: ['credit_appointment_id', 'deposit_amount'], raw: true
    });
    // Lượt khám tại quầy thay cho lịch hẹn ngày sau: CSKH thấy lịch cũ và cọc dự kiến / đã chuyển
    const fromIds = appointments.map((a) => a.transfer_from_id).filter(Boolean);
    const fromApts = fromIds.length ? await Appointment.findAll({ where: { id: fromIds }, raw: true }) : [];
    const transferOf = (apt) => {
      const from = apt.transfer_from_id && fromApts.find((x) => x.id === apt.transfer_from_id);
      if (!from) return null;
      const transferred = Number(apt.transferred_deposit || 0);
      return {
        id: from.id, appointment_date: from.appointment_date, appointment_time: String(from.appointment_time).slice(0, 5), status: from.status,
        // Đã hoàn tất khám: số đã chuyển; chưa: số dự kiến (cọc hiện có của lịch cũ)
        done: apt.status !== 'CHECK_IN' && from.status === 'CANCELLED' && transferred > 0,
        deposit: transferred || getDepositPaid(invoices.find((inv) => inv.appointment_id === from.id)),
      };
    };
    // Bill chờ chuyển khoản mà khách đã chuyển thiếu: CSKH thấy số đã nhận và số còn thiếu
    const partials = await partialCheckoutTxs(invoices.filter((inv) => inv.pending_checkout).map((inv) => inv.appointment_id));
    const withReceived = (aptId, p) => {
      if (!p) return null;
      const txs = partials.filter((x) => x.matched_id === aptId);
      return { ...p, received_amount: txs.reduce((s, x) => s + Number(x.amount), 0), received_tx_ids: txs.map((x) => x.id) };
    };

    appointments.forEach(apt => {
      const customerInfo = allUsers.find(u => u.id === apt.customer_id);
      const patientProfile = customerInfo?.PatientProfiles?.find(p => p.id === apt.patient_profile_id);
      const invoice = invoices.find(inv => inv.appointment_id === apt.id);
      const exam_fee = getExamFee(invoice);
      const deposit_paid = getDepositPaid(invoice) + Number(apt.transferred_deposit || 0);

      const enrichedApt = {
        ...apt,
        customer_name: patientProfile?.full_name || customerInfo?.Profile?.full_name || 'Khách hàng',
        customer_phone: patientProfile?.phone || customerInfo?.Profile?.phone || '',
        exam_fee,
        deposit_paid,
        consult_credit: credits.filter(c => c.credit_appointment_id === apt.id).reduce((s, c) => s + Number(c.deposit_amount), 0),
        transfer_from: transferOf(apt),
        // Bill đã lập, chờ khách chuyển khoản (nội dung "HD xxxxxx")
        pending_transfer: withReceived(apt.id, invoice?.pending_checkout),
        // Đơn bác sĩ kê (để CSKH biết mục nào thêm ngoài đơn, thuốc kê đơn nào được bán)
        doctor_medicines: (apt.doctor_prescription?.medicines || apt.prescribed_medicines || []).map((m) => (typeof m === 'string' ? m : m.product_id))
      };

      if (apt.status === 'CHECK_IN' && apt.source === WALK_IN) queues.walkIn.push(enrichedApt);
      else if (apt.status === 'NEEDS_RESCHEDULE') queues.reschedule.push(enrichedApt);
      else if (apt.status === 'WAITING_FOR_SALE') queues.hotLeads.push(enrichedApt);
      else if ((apt.status === 'PENDING' || apt.status === 'CONFIRMED') && apt.appointment_date === today) queues.checkIn.push(enrichedApt);
    });
    queues.walkIn.sort((a, b) => new Date(a.arrived_at) - new Date(b.arrived_at));
    res.status(200).json({ data: queues });
  } catch (error) { res.status(500).json({ message: 'Lỗi server', error: error.message }); }
};

// Lịch đã vào khám hoặc đã đóng: không sửa / dời / đón lại được, tránh lịch đã hủy hoặc khách không đến bị mở lại sau khi đã xử lý tiền cọc
const CLOSED_STATUSES = ['IN_PROGRESS', 'WAITING_FOR_SALE', 'COMPLETED', 'CANCELLED', 'NO_SHOW'];
const CLOSED_MESSAGE = 'Lịch hẹn đang khám hoặc đã đóng, không thay đổi được nữa';
const WALK_IN_TODAY_ONLY = 'Lượt khám tại quầy chỉ dùng trong hôm nay, không đổi ngày giờ được. Nếu khách không khám nữa, hãy ghi "Khách đã rời đi"; muốn khám ngày khác thì tạo lịch hẹn mới.';

// Lượt khám tại quầy: giữ nguyên ngày giờ (dời sang ngày khác thì lịch hẹn đang giữ bị mở khóa, và lượt này không chiếm khung giờ nên dễ trùng).
// Chỉ đổi được bác sĩ, khi khách đã ở hàng chờ bác sĩ; bác sĩ mới phải còn ca hôm nay.
const assertWalkInChange = async (apt, { doctor_id, appointment_date, appointment_time }, transaction) => {
  const moved = (appointment_date && appointment_date !== apt.appointment_date)
    || (appointment_time && String(appointment_time).slice(0, 5) !== String(apt.appointment_time).slice(0, 5));
  if (moved) throw new WalkInError(WALK_IN_TODAY_ONLY, 409);
  if (doctor_id === undefined || (doctor_id || null) === (apt.doctor_id || null)) return;
  if (apt.status !== 'WAITING' || !doctor_id) throw new WalkInError('Chọn bác sĩ cho khách ở mục Danh sách chờ (Mời khách vào phòng)', 409);
  const shifts = await WorkShift.findAll({ where: { employee_id: doctor_id, date: apt.appointment_date, status: { [Op.in]: WORKING_SHIFT_STATUSES } }, raw: true, transaction });
  if (!shifts.some((s) => EXAM_SHIFT_HOURS[s.shift_type] && dayjs(`${apt.appointment_date} ${EXAM_SHIFT_HOURS[s.shift_type][1]}`).isAfter(dayjs()))) throw new WalkInError('Bác sĩ này không còn ca hôm nay');
};

const rescheduleAppointment = async (req, res) => {
  try {
    const { id } = req.params;
    const { doctor_id, appointment_date, appointment_time, note } = req.body;
    const apt = await Appointment.findByPk(id);
    if (!apt) return res.status(404).json({ message: 'Không tìm thấy lịch hẹn' });
    if (CLOSED_STATUSES.includes(apt.status)) return res.status(409).json({ message: CLOSED_MESSAGE });
    const before = aptMail(apt);
    // Dời lịch chuyển lịch sang "đã xác nhận": lịch chưa trả cọc hoặc khách đang ở danh sách chờ không đi qua đây
    if (['PENDING_PAYMENT', 'CHECK_IN'].includes(apt.status)) return res.status(409).json({ message: 'Lịch này chưa đủ điều kiện dời: đang chờ cọc hoặc đang ở danh sách chờ' });
    if (apt.source === WALK_IN) return res.status(409).json({ message: WALK_IN_TODAY_ONLY });
    await sequelize.transaction(async (t) => {
      await lockForReservation(apt, t);
      await lockSlot(doctor_id || apt.doctor_id, appointment_date || apt.appointment_date, t);
      throwSlotError(await validateSlotChange(apt, { doctor_id: doctor_id || undefined, appointment_date, appointment_time }, t));
      apt.doctor_id = doctor_id || apt.doctor_id;
      apt.appointment_date = appointment_date || apt.appointment_date;
      apt.appointment_time = appointment_time || apt.appointment_time;
      // Khám online đã trả tiền đi thẳng vào hàng chờ bác sĩ (không qua quầy tiếp nhận) => giữ ở hàng chờ của bác sĩ mới;
      // khám tại phòng khám về "đã xác nhận", chờ khách tới quầy
      if (isOnlineAppointment(apt)) {
        apt.status = 'WAITING';
        apt.queued_at = apt.queued_at || new Date();
      } else apt.status = 'CONFIRMED';
      if (note) apt.pre_notes = `[ĐÃ DỜI LỊCH: ${note}] - ` + (apt.pre_notes || '');
      await apt.save({ transaction: t });
    });
    // Email báo khách lịch đã đổi (CSKH đã liên hệ trực tiếp, email để khách lưu lại thông tin mới)
    const after = aptMail(apt);
    if (after.date !== before.date || after.time !== before.time || after.doctor_id !== before.doctor_id) {
      sendEmail('APPOINTMENT_RESCHEDULED', apt.customer_id, `APT_RESCHEDULED:${apt.id}:${after.date}T${after.time}:${after.doctor_id}`,
        { ...after, old_date: before.date, old_time: before.time, by: 'CLINIC', note: String(note || '').slice(0, 200) || null });
    }
    res.status(200).json({ message: 'Dời lịch thành công!', data: apt });
  } catch (error) { walkInFail(res, error); }
};

// Ghi thông tin CSKH hỏi trước khám và chuyển khách vào hàng chờ của bác sĩ
const applyPreCheck = (apt, body, consultantId) => {
  const { budget, pre_notes, current_skincare, reason, lifestyle, pre_exam_images } = body;
  const notesArray = [];
  if (reason) notesArray.push(`Lý do khám: ${reason}`);
  if (current_skincare) notesArray.push(`Skincare: ${current_skincare}`);
  if (lifestyle) notesArray.push(`Thói quen: ${lifestyle}`);
  if (pre_notes) notesArray.push(`Ghi chú CSKH: ${pre_notes}`);

  apt.pre_notes = notesArray.join(' - ');
  apt.budget = budget || apt.budget;
  apt.consultant_id = consultantId;
  // Ảnh CSKH chụp tại quầy (giữ ảnh khách đã tự tải khi đặt lịch) + khách có đồng ý cho phân tích ảnh bằng AI không
  if (Array.isArray(pre_exam_images)) clinicScan.setCounterImages(apt, pre_exam_images, consultantId);
  if (typeof body.ai_consent === 'boolean') {
    apt.ai_consent = body.ai_consent ? { accepted: true, at: new Date().toISOString(), by: consultantId } : { accepted: false, at: new Date().toISOString(), by: consultantId };
  }
  apt.status = 'WAITING';
  apt.queued_at = new Date();
};

const preCheckAppointment = async (req, res) => {
  try {
    const { id } = req.params;
    const apt = await Appointment.findByPk(id);
    if (!apt) return res.status(404).json({ message: 'Không tìm thấy lịch hẹn' });
    if (!['PENDING', 'CONFIRMED'].includes(apt.status)) return res.status(409).json({ message: 'Lịch này không còn ở bước đón khách' });
    const { isScreenedForVisit, SCREENING_REQUIRED } = require('./safety.controller');
    if (!(await isScreenedForVisit(apt.patient_profile_id))) return res.status(409).json({ code: 'NOT_SCREENED', message: SCREENING_REQUIRED });

    const online = isOnlineAppointment(apt); // xét trước khi applyPreCheck ghi đè pre_notes
    applyPreCheck(apt, req.body, req.user.id);
    // Khám trực tiếp, CSKH không chụp ảnh mới => đính ảnh lượt khách tự soi đúng ngày khám (lỗi lấy ảnh thì bỏ qua, không chặn đón khách)
    if (!online) await clinicScan.attachSelfScanIfNoPhotos(apt).catch((e) => console.warn('Đính ảnh lượt soi da:', e.message));
    await apt.save();
    clinicScan.scanInBackground(apt); // có đồng ý + ảnh tại quầy => AI quét sẵn cho bác sĩ

    res.status(200).json({ message: 'Đã lưu hồ sơ', data: apt });
  } catch (error) { res.status(500).json({ message: 'Lỗi server', error: error.message }); }
};

// [CSKH] GET /appointments/customer/:customerId/upcoming — lịch sắp tới của khách đang chat (để đính ảnh khách gửi vào hồ sơ khám)
const UPCOMING_STATUSES = ['PENDING_PAYMENT', 'PENDING', 'CONFIRMED', 'NEEDS_RESCHEDULE', 'CHECK_IN', 'WAITING', 'IN_PROGRESS'];
const getCustomerUpcoming = async (req, res) => {
  try {
    const rows = await Appointment.findAll({
      where: { customer_id: req.params.customerId, status: { [Op.in]: UPCOMING_STATUSES }, appointment_date: { [Op.gte]: dayjs().format('YYYY-MM-DD') } },
      order: [['appointment_date', 'ASC'], ['appointment_time', 'ASC']], limit: 10, raw: true,
    });
    res.status(200).json({
      data: rows.map((a) => ({
        id: a.id, appointment_date: a.appointment_date, appointment_time: String(a.appointment_time).slice(0, 5), status: a.status,
        online: isOnlineAppointment(a), patient_profile_id: a.patient_profile_id, doctor_id: a.doctor_id, images: (a.pre_exam_images || []).length,
      })),
    });
  } catch (error) { res.status(500).json({ message: 'Lỗi server', error: error.message }); }
};

// [HỆ THỐNG] POST /appointments/internal/images-in-use { urls } — ảnh nào đang nằm trong hồ sơ khám (pre_exam_images).
// Service AI hỏi trước khi xoá ảnh của lượt khách tự soi (khách xoá / hết hạn lưu): ảnh đã đính vào hồ sơ khám thì giữ lại.
const imagesInUse = async (req, res) => {
  try {
    const urls = [...new Set((Array.isArray(req.body?.urls) ? req.body.urls : []).map(String))].slice(0, 50);
    if (!urls.length) return res.status(200).json({ data: [] });
    const rows = await sequelize.query(
      `SELECT DISTINCT u FROM "Appointments", jsonb_array_elements_text(COALESCE(pre_exam_images, '[]'::jsonb)) AS u WHERE u IN (:urls)`,
      { replacements: { urls }, type: sequelize.QueryTypes.SELECT },
    );
    res.status(200).json({ data: rows.map((r) => r.u) });
  } catch (error) { res.status(500).json({ message: 'Không kiểm tra được ảnh hồ sơ khám', error: error.message }); }
};

// [CSKH] PUT /appointments/:id/attach-images { customer_id, urls } — đính ảnh khách gửi qua chat vào hồ sơ khám (bác sĩ xem trước khi khám)
const attachChatImages = async (req, res) => {
  try {
    const apt = await Appointment.findByPk(req.params.id);
    if (!apt || apt.customer_id !== String(req.body?.customer_id || '')) return res.status(404).json({ message: 'Không tìm thấy lịch hẹn của khách này' });
    if (!UPCOMING_STATUSES.includes(apt.status)) return res.status(409).json({ message: 'Lịch hẹn đã kết thúc hoặc đã hủy' });
    const r = clinicScan.addChatImages(apt, req.body?.urls, req.user.id);
    if (!r.added) return res.status(400).json({ message: r.skipped ? 'Hồ sơ khám đã đủ 15 ảnh' : 'Ảnh đã có trong hồ sơ hoặc không phải ảnh gửi qua chat' });
    await apt.save();
    res.status(200).json({ message: `Đã đính ${r.added} ảnh vào hồ sơ khám${r.skipped ? ` (bỏ ${r.skipped} ảnh vì hồ sơ đã đủ 15 ảnh)` : ''}`, data: { images: apt.pre_exam_images.length } });
  } catch (error) { res.status(500).json({ message: 'Lỗi server', error: error.message }); }
};

// [BÁC SĨ] PUT /appointments/:id/ai-scan { force } — quét AI ảnh CSKH chụp tại quầy (khách đã đồng ý); force: quét lại khi lượt trước đã xác nhận
const scanCounterImages = async (req, res) => {
  try {
    const apt = await Appointment.findByPk(req.params.id);
    if (!apt) return res.status(404).json({ message: 'Không tìm thấy lịch hẹn' });
    if (req.user.role === 'DOCTOR' && apt.doctor_id !== req.user.id) return res.status(403).json({ message: 'Lịch khám này không phải của bạn' });
    if (['CANCELLED', 'NO_SHOW', 'PENDING_PAYMENT'].includes(apt.status)) return res.status(409).json({ message: 'Lịch hẹn không ở trạng thái khám' });
    const data = await clinicScan.requestScan(apt, { force: req.body?.force === true });
    res.status(200).json({ message: 'Đã quét AI ảnh tại phòng khám', data: data.data });
  } catch (error) {
    const r = error.response; // lỗi từ service AI (axios cũng có error.status nên xét response trước)
    if (r) return res.status(r.status || 502).json({ code: r.data?.code, message: r.data?.message || 'Không quét được ảnh bằng AI, vui lòng thử lại' });
    if (error.status) return res.status(error.status).json({ code: error.code, message: error.message }); // lỗi kiểm tra trong booking
    res.status(502).json({ message: 'Không quét được ảnh bằng AI, vui lòng thử lại' });
  }
};

const finishExam = async (req, res) => {
  try {
    const { id } = req.params;
    const { symptoms, diagnosis, doctor_notes, follow_up_date, post_exam_images, spa_services, treatment_package, prescriptions } = req.body; 
    const apt = await Appointment.findByPk(id);
    if (!apt) return res.status(404).json({ message: 'Không tìm thấy lịch hẹn' });
    // Chỉ bác sĩ phụ trách (hoặc quản lý) kết thúc buổi khám đang diễn ra; lịch đã chốt sale không mở lại được
    if (req.user.role === 'DOCTOR' && apt.doctor_id !== req.user.id) {
      return res.status(403).json({ message: 'Lịch khám này không phải của bạn' });
    }
    if (apt.status !== 'IN_PROGRESS') {
      return res.status(400).json({ message: 'Cần bấm Bắt đầu khám trước khi lưu bệnh án' });
    }

    // Lượt soi da AI chưa xác nhận KHÔNG chặn hoàn tất khám: khách da nặng cần nhiều thời gian, bác sĩ xác nhận sau (giao việc ở cuối hàm).

    // Có cảnh báo chống chỉ định thì bác sĩ phải xem và ghi lý do mới kê được; server tự kiểm tra lại, không tin giao diện
    const { checkPrescription, aiWarningsFor } = require('./safety.controller');
    const rx = {
      services: spa_services || [], packages: treatment_package ? [treatment_package] : [],
      medicines: normalizeMedicines(prescriptions).map((m) => m.product_id), authorization: req.headers.authorization,
    };
    // Bảng quy tắc + cảnh báo của lần AI rà soát gần nhất (mục còn trong đơn): đều phải ghi lý do
    const safetyWarnings = [
      ...(await checkPrescription({ patient_profile_id: apt.patient_profile_id, ...rx })).filter((w) => w.severity !== 'INFO'),
      ...await aiWarningsFor({ appointment_id: apt.id, ...rx }),
    ];
    const safetyReason = String(req.body.safety_reason || '').trim().slice(0, 1000);
    if (safetyWarnings.length && safetyReason.length < 10) {
      return res.status(409).json({ code: 'SAFETY_WARNINGS', message: 'Đơn kê có cảnh báo an toàn, cần ghi lý do (ít nhất 10 ký tự)', warnings: safetyWarnings });
    }

    try {
      await axios.post(`${GATEWAY_URL}/api/identity/medical-records`, {
        patient_profile_id: apt.patient_profile_id, 
        doctor_id: apt.doctor_id, 
        appointment_id: apt.id,
        symptoms: symptoms || apt.symptoms || apt.pre_notes,
        diagnosis, 
        doctor_notes, 
        follow_up_date,
        pre_exam_images: apt.pre_exam_images,
        post_exam_images: post_exam_images || []
      }, { headers: { 'Authorization': req.headers.authorization } });
    } catch (err) { console.warn('Lỗi khi đồng bộ Hồ sơ y tế:', err.message); }

    if (symptoms) apt.symptoms = symptoms;
    apt.diagnosis = diagnosis;
    apt.doctor_notes = doctor_notes;
    apt.prescribed_services = spa_services || [];
    apt.prescribed_packages = treatment_package ? [treatment_package] : []; 
    apt.prescribed_medicines = normalizeMedicines(prescriptions);
    // Giữ nguyên đơn bác sĩ kê để in đơn thuốc (prescribed_* sẽ thành thứ khách mua khi chốt bill)
    apt.doctor_prescription = { medicines: apt.prescribed_medicines, services: apt.prescribed_services, packages: apt.prescribed_packages, doctor_id: req.user.id, at: new Date() };
    apt.follow_up_date = /^\d{4}-\d{2}-\d{2}$/.test(String(follow_up_date || '').slice(0, 10)) ? String(follow_up_date).slice(0, 10) : null;
    
    // Chuyển sang chờ thu ngân + (khám tại quầy thay cho lịch ngày sau) hủy lịch cũ, chuyển cọc: cùng 1 transaction.
    // Khóa dòng lịch và kiểm tra lại trạng thái: bấm Hoàn tất 2 lần thì lần sau bị từ chối, cọc không chuyển 2 lần.
    let transfer = null;
    try {
      await sequelize.transaction(async (t) => {
        const locked = await Appointment.findByPk(apt.id, { transaction: t, lock: t.LOCK.UPDATE });
        if (!locked || locked.status !== 'IN_PROGRESS') throw new WalkInError('Lịch khám này đã được hoàn tất', 409);
        apt.status = 'WAITING_FOR_SALE';
        if (apt.transfer_from_id) transfer = await transferDeposit(apt, req.user, t);
        await apt.save({ transaction: t });
      });
    } catch (err) {
      if (err instanceof WalkInError) return res.status(err.status).json({ message: err.message });
      throw err;
    }
    if (transfer?.done) {
      sendEmail('APPOINTMENT_TRANSFERRED', apt.customer_id, `APT_TRANSFERRED:${transfer.from.appointment_id}`,
        { ...transfer.from, new_appointment_id: apt.id, new_date: apt.appointment_date, deposit: transfer.deposit });
    }
    if (safetyWarnings.length) {
      await SafetyOverride.create({ appointment_id: apt.id, patient_profile_id: apt.patient_profile_id, doctor_id: req.user.id, warnings: safetyWarnings, reason: safetyReason });
    }
    res.status(200).json({ message: 'Khám xong, đã lưu Hồ sơ Y tế và chuyển Thu Ngân', data: apt, transfer });
    // Lượt soi da AI chưa xác nhận => giao cho bác sĩ này xác nhận sau (trang "Xác nhận soi da", hạn 48 giờ).
    // Không chờ kết quả; service AI lỗi thì bác sĩ vẫn thấy lượt soi chờ xác nhận trong tab Soi da AI của khách.
    if (apt.patient_profile_id && req.user.role === 'DOCTOR') {
      axios.post(`${process.env.GATEWAY_URL || 'http://localhost:4000'}/api/ai/analyses/profile/${apt.patient_profile_id}/assign`, { appointment_id: apt.id }, { headers: { Authorization: req.headers.authorization }, timeout: 8000 })
        .catch((e) => console.warn('Không giao được lượt soi da AI cho bác sĩ:', e.message));
    }
  } catch (error) { res.status(500).json({ message: 'Lỗi server', error: error.message }); }
};

const getAllAppointments = async (req, res) => {
  try {
    const appointments = await Appointment.findAll({ order: [['appointment_date', 'DESC'], ['appointment_time', 'ASC']], raw: true });
    res.status(200).json({ data: appointments });
  } catch (error) { res.status(500).json({ message: 'Lỗi server', error: error.message }); }
};

const updateAppointment = async (req, res) => {
  try {
    const { id } = req.params;
    const { doctor_id, type, appointment_date, appointment_time, symptoms, pre_notes } = req.body;
    // Trạng thái chỉ đổi qua các nút nghiệp vụ (hủy, không đến, bắt đầu khám, chốt bill...) để giữ đúng tiền cọc và thứ tự khám
    if (req.body.status) return res.status(400).json({ message: 'Không đổi trạng thái lịch hẹn ở đây, vui lòng dùng đúng chức năng' });
    const apt = await Appointment.findByPk(id);
    if (!apt) return res.status(404).json({ message: 'Không tìm thấy lịch hẹn' });
    if (CLOSED_STATUSES.includes(apt.status)) return res.status(409).json({ message: CLOSED_MESSAGE });
    await sequelize.transaction(async (t) => {
      await lockForReservation(apt, t);
      await lockSlot(doctor_id !== undefined ? doctor_id : apt.doctor_id, appointment_date || apt.appointment_date, t);
      const isWalkIn = apt.source === WALK_IN;
      if (isWalkIn) await assertWalkInChange(apt, { doctor_id, appointment_date, appointment_time }, t);
      else throwSlotError(await validateSlotChange(apt, { doctor_id, appointment_date, appointment_time }, t));
      apt.doctor_id = doctor_id !== undefined ? doctor_id : apt.doctor_id;
      apt.type = type || apt.type;
      if (!isWalkIn) {
        apt.appointment_date = appointment_date || apt.appointment_date;
        apt.appointment_time = appointment_time || apt.appointment_time;
      }
      apt.symptoms = symptoms || apt.symptoms;
      apt.pre_notes = pre_notes || apt.pre_notes;
      await apt.save({ transaction: t });
    });
    res.status(200).json({ message: 'Cập nhật thành công', data: apt });
  } catch (error) { walkInFail(res, error); }
};

// ===== HỦY LỊCH & TIỀN CỌC =====
// Khách tự hủy (hoặc nhờ CSKH hủy hộ):
//   - trước giờ khám từ 24 giờ trở lên => cọc đổi thành Điểm GlowSkin (không mất), dùng trả cọc lần sau
//   - trong vòng 24 giờ => MẤT cọc
// Lịch phòng khám đã chuyển sang "cần đổi lịch" (bác sĩ nghỉ) mà khách hủy => luôn đổi cọc thành điểm (lỗi không phải của khách).
// Phòng khám chủ động hủy => chờ hoàn cọc: CSKH chọn chuyển khoản (nhập mã giao dịch) hoặc hoàn bằng điểm (cộng thêm %).
// Mọi lần hủy đều lưu vào AppointmentCancellations làm bằng chứng.
const NO_SHOW_GRACE_MINUTES = TIMING.noShowGraceMinutes;   // quá giờ hẹn bao lâu mới được ghi khách không đến (mặc định 15 phút)
const RESCHEDULE_MIN_MINUTES = TIMING.rescheduleMinMinutes; // khách tự đổi lịch trước giờ khám ít nhất (mặc định 24 giờ)
const CUSTOMER_CANCELLABLE = ['PENDING_PAYMENT', 'PENDING', 'CONFIRMED', 'NEEDS_RESCHEDULE'];
const STAFF_CANCELLABLE = [...CUSTOMER_CANCELLABLE, 'CHECK_IN', 'WAITING'];

class CancelError extends Error {
  constructor(message, status = 400, extra = {}) { super(message); this.status = status; this.extra = extra; }
}

// [STAFF] PUT /appointments/:id/no-show — khách không đến: mất cọc như khách tự hủy, trả lại cọc tư vấn đã gắn
const markNoShow = async (req, res) => {
  const t = await sequelize.transaction();
  try {
    const apt = await Appointment.findByPk(req.params.id, { transaction: t, lock: t.LOCK.UPDATE });
    if (!apt) throw new CancelError('Không tìm thấy lịch hẹn', 404);
    if (apt.source === WALK_IN) throw new CancelError('Khách đã đến quầy. Nếu khách bỏ về, hãy ghi "Khách đã rời đi"');
    if (!['PENDING', 'CONFIRMED', 'WAITING'].includes(apt.status)) throw new CancelError('Chỉ ghi khách không đến cho lịch đang chờ khách');
    const start = dayjs(`${apt.appointment_date} ${String(apt.appointment_time).slice(0, 5)}`);
    if (dayjs().isBefore(start.add(NO_SHOW_GRACE_MINUTES, 'minute'))) throw new CancelError(`Chỉ ghi khách không đến sau giờ hẹn ${durationLabel(NO_SHOW_GRACE_MINUTES)}`);
    const invoice = await Invoice.findOne({ where: { appointment_id: apt.id }, transaction: t, lock: t.LOCK.UPDATE });
    const depositPaid = getDepositPaid(invoice);
    await AppointmentCancellation.create({
      appointment_id: apt.id, cancelled_by: req.user.id, cancelled_by_role: req.user.role, initiator: 'CUSTOMER',
      reason: 'Khách không đến', previous_status: apt.status, deposit_paid: depositPaid,
      deposit_outcome: depositPaid > 0 ? 'FORFEITED' : 'NONE', forfeit_acknowledged: false,
    }, { transaction: t });
    apt.status = 'NO_SHOW';
    await apt.save({ transaction: t });
    await releaseCredit([apt.id], t);
    await t.commit();
    res.status(200).json({ message: depositPaid > 0 ? `Đã ghi khách không đến. Phòng khám giữ cọc ${depositPaid.toLocaleString('vi-VN')}đ` : 'Đã ghi khách không đến' });
  } catch (error) {
    await t.rollback();
    if (error instanceof CancelError) return res.status(error.status).json({ message: error.message });
    res.status(500).json({ message: 'Lỗi server', error: error.message });
  }
};

// [CUSTOMER] PUT /appointments/:id/customer-reschedule { appointment_date, appointment_time } — đổi lịch 1 lần, trước giờ khám >= 24 giờ
const customerRescheduleAppointment = async (req, res) => {
  try {
    const { appointment_date, appointment_time } = req.body;
    const apt = await Appointment.findByPk(req.params.id);
    if (!apt || apt.customer_id !== req.user.id) return res.status(404).json({ message: 'Không tìm thấy lịch hẹn' });
    if (!['PENDING', 'CONFIRMED', 'WAITING'].includes(apt.status)) return res.status(400).json({ message: 'Chỉ đổi được lịch đã đặt và chưa diễn ra' });
    if (apt.customer_reschedule_count) return res.status(400).json({ message: 'Mỗi lịch khám chỉ được đổi 1 lần' });
    const start = dayjs(`${apt.appointment_date} ${String(apt.appointment_time).slice(0, 5)}`);
    if (dayjs().isAfter(start.subtract(RESCHEDULE_MIN_MINUTES, 'minute'))) return res.status(400).json({ message: `Chỉ đổi được lịch trước giờ khám ít nhất ${durationLabel(RESCHEDULE_MIN_MINUTES)}` });
    if (!appointment_date || !appointment_time) return res.status(400).json({ message: 'Chọn ngày và giờ mới' });
    if (appointment_date === apt.appointment_date && String(appointment_time).slice(0, 5) === String(apt.appointment_time).slice(0, 5)) {
      return res.status(400).json({ message: 'Giờ mới trùng với giờ đang đặt' });
    }
    await sequelize.transaction(async (t) => {
      await lockForReservation(apt, t, true);
      await lockSlot(apt.doctor_id, appointment_date, t);
      throwSlotError(await validateAppointmentSlot({ doctor_id: apt.doctor_id, appointment_date, appointment_time, isCustomer: true, excludeId: apt.id, transaction: t }));
      await apt.update({ appointment_date, appointment_time, customer_reschedule_count: 1 }, { transaction: t });
    });
    const after = aptMail(apt);
    sendEmail('APPOINTMENT_RESCHEDULED', apt.customer_id, `APT_RESCHEDULED:${apt.id}:${after.date}T${after.time}:${after.doctor_id}`,
      { ...after, old_date: start.format('YYYY-MM-DD'), old_time: start.format('HH:mm'), by: 'CUSTOMER' });
    res.status(200).json({ message: 'Đã đổi lịch khám' });
  } catch (error) { walkInFail(res, error); }
};

// [CUSTOMER] GET /appointments/:id/reschedule-slots?date= — giờ trống của bác sĩ đang phụ trách lịch này
const getRescheduleSlots = async (req, res) => {
  try {
    const apt = await Appointment.findByPk(req.params.id);
    if (!apt || apt.customer_id !== req.user.id) return res.status(404).json({ message: 'Không tìm thấy lịch hẹn' });
    const date = String(req.query.date || '');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return res.status(400).json({ message: 'Ngày không hợp lệ' });
    await releaseExpiredHolds();
    const [shifts, taken] = await Promise.all([
      WorkShift.findAll({ where: { employee_id: apt.doctor_id, date, status: { [Op.in]: WORKING_SHIFT_STATUSES } }, raw: true }),
      Appointment.findAll({ where: { doctor_id: apt.doctor_id, appointment_date: date, ...occupiesSlot, id: { [Op.ne]: apt.id } }, attributes: ['appointment_time'], raw: true }),
    ]);
    const takenTimes = new Set(taken.map((a) => String(a.appointment_time).slice(0, 5)));
    const data = shifts.flatMap((s) => EXAM_SLOTS[s.shift_type] || []).sort()
      .map((time) => ({ time, available: !takenTimes.has(time) && dayjs(`${date} ${time}`).isAfter(dayjs()) }));
    res.status(200).json({ data });
  } catch (error) { res.status(500).json({ message: 'Lỗi server', error: error.message }); }
};

// [CUSTOMER] GET /appointments/my-reminders — lịch khám / tư vấn trong 24 giờ tới (nhắc trên website)
const getMyReminders = async (req, res) => {
  try {
    const today = dayjs().format('YYYY-MM-DD');
    const tomorrow = dayjs().add(1, 'day').format('YYYY-MM-DD');
    const [apts, consults] = await Promise.all([
      Appointment.findAll({ where: { customer_id: req.user.id, appointment_date: { [Op.between]: [today, tomorrow] }, status: { [Op.in]: ['PENDING', 'CONFIRMED', 'WAITING'] } }, attributes: ['id', 'appointment_date', 'appointment_time'], raw: true }),
      Consultation.findAll({ where: { customer_id: req.user.id, appointment_date: { [Op.between]: [today, tomorrow] }, status: 'CONFIRMED' }, attributes: ['id', 'appointment_date', 'appointment_time', 'expert_name'], raw: true }),
    ]);
    const now = dayjs();
    const within = (r) => {
      const at = dayjs(`${r.appointment_date} ${String(r.appointment_time).slice(0, 5)}`);
      return at.isAfter(now) && at.diff(now, 'hour') < 24;
    };
    const data = [
      ...apts.filter(within).map((a) => ({ id: a.id, type: 'EXAM', date: a.appointment_date, time: String(a.appointment_time).slice(0, 5) })),
      ...consults.filter(within).map((c) => ({ id: c.id, type: 'CONSULT', date: c.appointment_date, time: String(c.appointment_time).slice(0, 5), expert_name: c.expert_name })),
    ].sort((a, b) => `${a.date}${a.time}`.localeCompare(`${b.date}${b.time}`));
    res.status(200).json({ data });
  } catch (error) { res.status(500).json({ message: 'Lỗi server', error: error.message }); }
};

const cancelAppointment = async (req, res) => {
  const isCustomer = req.user.role === 'CUSTOMER';
  const reason = String(req.body.reason || '').trim().slice(0, 500);
  // Khách luôn là bên yêu cầu; nhân viên phải chọn rõ bên yêu cầu hủy
  const initiator = isCustomer ? 'CUSTOMER' : req.body.initiator;
  if (!isCustomer) {
    if (!['CUSTOMER', 'CLINIC'].includes(initiator)) return res.status(400).json({ message: 'Chọn bên yêu cầu hủy: khách hàng hay phòng khám' });
    if (reason.length < 10) return res.status(400).json({ message: 'Nhập lý do hủy (ít nhất 10 ký tự) để lưu hồ sơ' });
  }

  const t = await sequelize.transaction();
  try {
    // Khóa lịch để 2 thao tác hủy / thanh toán cùng lúc không chồng nhau
    const apt = await Appointment.findByPk(req.params.id, { transaction: t, lock: t.LOCK.UPDATE });
    if (!apt) throw new CancelError('Không tìm thấy lịch hẹn', 404);
    if (isCustomer && apt.customer_id !== req.user.id) throw new CancelError('Bạn không có quyền hủy lịch của người khác', 403);
    if (await reservingWalkIn(apt.id, t)) throw new CancelError(await reservedMessage(apt.id, isCustomer, t), 409, { code: 'RESERVED_FOR_WALK_IN' });

    // Lịch online đã trả tiền nằm ở hàng chờ bác sĩ (WAITING): khách tự hủy được nếu chưa tới giờ khám
    const start = dayjs(`${apt.appointment_date} ${String(apt.appointment_time).slice(0, 5)}`);
    const customerCanCancel = CUSTOMER_CANCELLABLE.includes(apt.status)
      || (apt.status === 'WAITING' && isOnlineAppointment(apt) && dayjs().isBefore(start));
    if (isCustomer ? !customerCanCancel : !STAFF_CANCELLABLE.includes(apt.status)) {
      throw new CancelError('Lịch hẹn đã khám, đang khám hoặc đã hủy, không thể hủy nữa');
    }

    const invoice = await Invoice.findOne({ where: { appointment_id: apt.id }, transaction: t, lock: t.LOCK.UPDATE });
    const depositPaid = getDepositPaid(invoice);
    const inTime = !dayjs().isAfter(start.subtract(RESCHEDULE_MIN_MINUTES, 'minute')) || apt.status === 'NEEDS_RESCHEDULE';
    // Cọc đã trả bằng điểm mà phòng khám hủy => hoàn lại bằng điểm ngay (+%), KHÔNG vào hàng chờ chuyển khoản (điểm không đổi ra tiền mặt)
    const paidByPoints = invoice?.payment_method === 'POINTS';
    const deposit_outcome = depositPaid === 0 ? 'NONE' : initiator === 'CLINIC' ? (paidByPoints ? 'POINTS' : 'REFUND_PENDING') : inTime ? 'POINTS' : 'FORFEITED';
    const pointKind = initiator === 'CLINIC' ? 'CLINIC_REFUND' : 'CANCEL_REFUND';
    // Khách tự hủy trong vòng 24 giờ phải xác nhận đã biết sẽ mất cọc (giao diện hỏi lại trước khi gửi)
    if (isCustomer && deposit_outcome === 'FORFEITED' && req.body.accept_forfeit !== true) {
      throw new CancelError(`Hủy lịch trong vòng ${durationLabel(RESCHEDULE_MIN_MINUTES)} trước giờ khám, bạn sẽ mất ${depositPaid.toLocaleString('vi-VN')}đ tiền cọc. Vui lòng xác nhận để tiếp tục.`, 409, { code: 'CONFIRM_FORFEIT', deposit_paid: depositPaid });
    }
    const pointsAdded = deposit_outcome !== 'POINTS' ? 0 : pointKind === 'CLINIC_REFUND' ? points.clinicRefundPoints(depositPaid) : points.toPoints(depositPaid);
    await AppointmentCancellation.create({
      appointment_id: apt.id,
      cancelled_by: req.user.id,
      cancelled_by_role: req.user.role,
      initiator,
      reason: reason || null,
      previous_status: apt.status,
      deposit_paid: depositPaid,
      deposit_outcome,
      forfeit_acknowledged: isCustomer && deposit_outcome === 'FORFEITED',
      ...(pointsAdded ? { refunded_by: req.user.id, refunded_at: new Date(), refund_note: `Đổi thành ${pointsAdded.toLocaleString('vi-VN')} điểm` } : {}),
    }, { transaction: t });
    if (pointsAdded) {
      await points.credit({
        customerId: apt.customer_id, points: pointsAdded, type: pointKind, referenceType: 'APPOINTMENT', referenceId: apt.id, createdBy: isCustomer ? null : req.user.id,
        note: pointKind === 'CLINIC_REFUND' ? `Phòng khám hủy lịch ${apt.id.slice(0, 6).toUpperCase()} (cọc đã trả bằng điểm), hoàn bằng điểm (+${points.CLINIC_REFUND_BONUS_PERCENT}%)` : `Hủy lịch khám ${apt.id.slice(0, 6).toUpperCase()} trước hạn`,
      }, t);
    }

    // Hóa đơn cọc giữ nguyên "đã thu": mất cọc thì phòng khám giữ tiền; hoàn cọc thì chỉ chuyển REFUNDED khi CSKH đã chuyển khoản
    apt.status = 'CANCELLED';
    await apt.save({ transaction: t });
    await releaseCredit([apt.id], t); // cọc tư vấn chưa dùng => trả lại cho lần đặt khám sau
    await t.commit();

    const amount = `${depositPaid.toLocaleString('vi-VN')}đ`;
    const messages = {
      NONE: 'Hủy lịch thành công',
      FORFEITED: `Đã hủy lịch. Tiền cọc ${amount} không được hoàn vì hủy trong vòng ${durationLabel(RESCHEDULE_MIN_MINUTES)} trước giờ khám.`,
      REFUND_PENDING: `Đã hủy lịch. Khách được hoàn ${amount} tiền cọc, vui lòng liên hệ khách để hoàn tiền.`,
      POINTS: pointKind === 'CLINIC_REFUND'
        ? `Đã hủy lịch. Cọc ${amount} khách trả bằng điểm được hoàn ${pointsAdded.toLocaleString('vi-VN')} Điểm GlowSkin (đã cộng ${points.CLINIC_REFUND_BONUS_PERCENT}%).`
        : `Đã hủy lịch. Tiền cọc ${amount} đã đổi thành ${pointsAdded.toLocaleString('vi-VN')} Điểm GlowSkin, dùng để trả cọc lần đặt sau.`,
    };
    points.notifyCredit({ customerId: apt.customer_id, points: pointsAdded, kind: pointKind, source: 'APPOINTMENT', sourceId: apt.id, amountVnd: depositPaid }).catch(() => {});
    res.status(200).json({ message: messages[deposit_outcome], deposit_outcome, deposit_paid: depositPaid, points_added: pointsAdded });
  } catch (error) {
    await t.rollback();
    if (error instanceof CancelError) return res.status(error.status).json({ message: error.message, ...error.extra });
    if (error.name === 'SequelizeUniqueConstraintError') return res.status(409).json({ message: 'Lịch hẹn này đã được hủy' });
    res.status(500).json({ message: 'Lỗi server', error: error.message });
  }
};

// [STAFF] Lịch do phòng khám hủy đang chờ hoàn cọc
const getPendingDepositRefunds = async (req, res) => {
  try {
    const list = await AppointmentCancellation.findAll({
      where: { deposit_outcome: 'REFUND_PENDING' },
      include: [{ model: Appointment, attributes: ['id', 'customer_id', 'patient_profile_id', 'appointment_date', 'appointment_time', 'pre_notes'] }],
      order: [['createdAt', 'ASC']]
    });
    res.status(200).json({ data: list });
  } catch (error) { res.status(500).json({ message: 'Lỗi server', error: error.message }); }
};

// [STAFF] PUT /appointments/:id/refund-deposit { method: 'POINTS' } — khách chọn nhận Điểm GlowSkin thay vì tiền
// (cộng thêm CLINIC_REFUND_BONUS_PERCENT vì lỗi của phòng khám). Không có tiền ra nên không ghi giao dịch hoàn / đối chiếu ngân hàng.
const refundDepositAsPoints = async (req, res) => {
  const t = await sequelize.transaction();
  try {
    const cancellation = await AppointmentCancellation.findOne({ where: { appointment_id: req.params.id }, transaction: t, lock: t.LOCK.UPDATE });
    if (!cancellation || cancellation.deposit_outcome !== 'REFUND_PENDING') throw new CancelError('Lịch này không có khoản cọc chờ hoàn');
    const apt = await Appointment.findByPk(req.params.id, { attributes: ['id', 'customer_id'], transaction: t });
    const added = points.clinicRefundPoints(cancellation.deposit_paid);
    await points.credit({ customerId: apt.customer_id, points: added, type: 'CLINIC_REFUND', referenceType: 'APPOINTMENT', referenceId: apt.id, note: `Phòng khám hủy lịch ${apt.id.slice(0, 6).toUpperCase()}, hoàn cọc bằng điểm (+${points.CLINIC_REFUND_BONUS_PERCENT}%)`, createdBy: req.user.id }, t);
    await cancellation.update({ deposit_outcome: 'POINTS', refund_note: `Hoàn bằng ${added.toLocaleString('vi-VN')} điểm. ${String(req.body.note || '').trim().slice(0, 400)}`.trim(), refunded_by: req.user.id, refunded_at: new Date() }, { transaction: t });
    await t.commit();
    points.notifyCredit({ customerId: apt.customer_id, points: added, kind: 'CLINIC_REFUND', source: 'APPOINTMENT', sourceId: apt.id, amountVnd: cancellation.deposit_paid }).catch(() => {});
    res.status(200).json({ message: `Đã hoàn cọc bằng ${added.toLocaleString('vi-VN')} Điểm GlowSkin cho khách`, points_added: added });
  } catch (error) {
    await t.rollback();
    if (error instanceof CancelError) return res.status(error.status).json({ message: error.message });
    res.status(500).json({ message: 'Lỗi server', error: error.message });
  }
};

// [STAFF] Ghi nhận đã chuyển khoản hoàn cọc: lưu mã giao dịch, hóa đơn chuyển REFUNDED và ghi giao dịch hoàn tiền
const confirmDepositRefund = async (req, res) => {
  if (req.body.method === 'POINTS') return refundDepositAsPoints(req, res);
  const refund_ref = String(req.body.refund_ref || '').trim();
  const invalid = validateClaimInput({ bank_ref: refund_ref, account: req.body.account });
  if (invalid) return res.status(400).json({ message: invalid });
  const t = await sequelize.transaction();
  let claim = null;
  try {
    const cancellation = await AppointmentCancellation.findOne({ where: { appointment_id: req.params.id }, transaction: t, lock: t.LOCK.UPDATE });
    if (!cancellation || cancellation.deposit_outcome !== 'REFUND_PENDING') throw new CancelError('Lịch này không có khoản cọc chờ hoàn');

    const invoice = await Invoice.findOne({ where: { appointment_id: req.params.id }, transaction: t, lock: t.LOCK.UPDATE });
    if (invoice?.payment_method === 'POINTS') throw new CancelError('Cọc lịch này khách trả bằng Điểm GlowSkin: chỉ hoàn bằng điểm, không chuyển khoản tiền mặt', 409);
    if (invoice) {
      invoice.payment_status = 'REFUNDED';
      await invoice.save({ transaction: t });
      await Transaction.create({
        invoice_id: invoice.id,
        amount: -Number(cancellation.deposit_paid),
        transaction_type: 'REFUND',
        note: `Phòng khám hủy lịch - Hoàn cọc ${req.params.id.slice(0, 6).toUpperCase()} - GD ${refund_ref}`
      }, { transaction: t });
    }
    Object.assign(cancellation, {
      deposit_outcome: 'REFUNDED', refund_ref, refund_note: String(req.body.note || '').trim().slice(0, 500) || null,
      refunded_by: req.user.id, refunded_at: new Date()
    });
    await cancellation.save({ transaction: t });
    const apt = await Appointment.findByPk(req.params.id, { attributes: ['customer_id', 'appointment_date'], transaction: t });
    claim = { source: 'APPOINTMENT', source_id: req.params.id, customer_id: apt?.customer_id, amount: Number(cancellation.deposit_paid), bank_ref: refund_ref, account: req.body.account, claimed_by: req.user.id };
    await t.commit();
    await recordClaim(claim).catch((e) => console.error('❌ Không ghi được khoản hoàn để đối chiếu:', e.message));
    sendEmail('DEPOSIT_REFUNDED', apt?.customer_id, `REFUNDED:APPOINTMENT:${req.params.id}`, { kind: 'APPOINTMENT', source_id: req.params.id, amount: claim.amount, ref: refund_ref, date: apt?.appointment_date });
    res.status(200).json({ message: 'Đã ghi nhận hoàn cọc. Khoản hoàn sẽ được đối chiếu với giao dịch tiền ra của ngân hàng.' });
  } catch (error) {
    await t.rollback();
    if (error instanceof CancelError) return res.status(error.status).json({ message: error.message });
    res.status(500).json({ message: 'Lỗi server', error: error.message });
  }
};

const getAvailableDoctors = async (req, res) => {
  try {
    const { date } = req.query;
    const shifts = await WorkShift.findAll({ where: { date, status: { [Op.in]: WORKING_SHIFT_STATUSES } }, raw: true });
    const employeeIds = [...new Set(shifts.map(s => s.employee_id))];
    if (employeeIds.length === 0) return res.status(200).json({ data: [] });
    const resDoc = await axios.get(`${GATEWAY_URL}/api/identity/users/doctors`, { headers: { 'Authorization': req.headers.authorization } });
    const availableDoctors = resDoc.data.data.filter(doc => employeeIds.includes(doc.id));
    res.status(200).json({ data: availableDoctors });
  } catch (error) { res.status(500).json({ message: 'Lỗi server', error: error.message }); }
};

const getAvailableSlots = async (req, res) => {
  try {
    await releaseExpiredHolds();
    const { date, doctorId } = req.query;
    if (!date || !doctorId) return res.status(400).json({ message: 'Thiếu ngày khám hoặc bác sĩ' });
    const shifts = await WorkShift.findAll({ where: { date, employee_id: doctorId, status: { [Op.in]: WORKING_SHIFT_STATUSES } }, raw: true });
    const allSlots = shifts.flatMap((shift) => EXAM_SLOTS[shift.shift_type] || []);
    const takenAppointments = await Appointment.findAll({
      where: { appointment_date: date, doctor_id: doctorId, ...occupiesSlot }, raw: true
    });
    const takenTimes = takenAppointments.map(a => String(a.appointment_time).slice(0, 5));
    // Giờ đã qua (hôm nay) ẩn đi giống giờ đã có người đặt
    const now = dayjs();
    const availableSlots = allSlots.filter(slot => !takenTimes.includes(slot) && dayjs(`${date} ${slot}`).isAfter(now));
    res.status(200).json({ data: availableSlots });
  } catch (error) { res.status(500).json({ message: 'Lỗi server', error: error.message }); }
};

// ===== KHÁCH ĐẾN THẲNG PHÒNG KHÁM =====
// Không đặt trước, không cọc, không chọn giờ: khách vào danh sách chờ (CHECK_IN), CSKH xem tình trạng bác sĩ rồi mời vào phòng.
// Phí khám thu sau khi khám ở bước chốt bill: hóa đơn ghi sẵn phí khám chưa thu, khách cũ hóa đơn 0đ = miễn phí.
const SHIFT_ENDING_WARNING_MINUTES = 30;

const fetchDoctors = async (req) => {
  const r = await axios.get(`${GATEWAY_URL}/api/identity/users/doctors`, { headers: { Authorization: req.headers.authorization } }).catch(() => null);
  if (!r) throw new WalkInError('Không lấy được danh sách bác sĩ, vui lòng thử lại', 503);
  return r.data?.data || [];
};

// Tình trạng các bác sĩ còn ca hôm nay. warnings: những điều CSKH cần biết trước khi mời khách vào phòng
const doctorBoard = async (req, today, transaction) => {
  const doctors = await fetchDoctors(req);
  const ids = doctors.map((d) => d.id);
  const [shifts, apts, customers] = await Promise.all([
    WorkShift.findAll({ where: { employee_id: { [Op.in]: ids }, date: today, status: { [Op.in]: WORKING_SHIFT_STATUSES } }, raw: true, transaction }),
    Appointment.findAll({ where: { doctor_id: { [Op.in]: ids }, appointment_date: today, status: { [Op.in]: ['PENDING', 'CONFIRMED', 'WAITING', 'IN_PROGRESS'] } }, raw: true, transaction }),
    axios.get(`${GATEWAY_URL}/api/identity/users/customers`, { headers: { Authorization: req.headers.authorization } }).then((r) => r.data?.data || []).catch(() => []),
  ]);
  const nameOf = (a) => {
    const customer = customers.find((u) => u.id === a.customer_id);
    return customer?.PatientProfiles?.find((p) => p.id === a.patient_profile_id)?.full_name || customer?.Profile?.full_name || 'Khách hàng';
  };
  const now = dayjs();
  return doctors.map((d) => {
    const hours = shifts.filter((s) => s.employee_id === d.id).map((s) => EXAM_SHIFT_HOURS[s.shift_type]).filter(Boolean)
      .map(([from, to]) => ({ from: dayjs(`${today} ${from}`), to: dayjs(`${today} ${to}`) }))
      .filter((h) => h.to.isAfter(now)).sort((a, b) => a.from - b.from);
    if (!hours.length) return null; // đã hết ca hoặc hôm nay không làm

    const mine = apts.filter((a) => a.doctor_id === d.id);
    const current = mine.find((a) => a.status === 'IN_PROGRESS');
    const waiting = mine.filter((a) => a.status === 'WAITING').sort(byQueue);
    const next = mine.filter((a) => ['PENDING', 'CONFIRMED'].includes(a.status) && !scheduledAt(a).isBefore(now)).sort((a, b) => scheduledAt(a) - scheduledAt(b))[0];
    const onShift = !hours[0].from.isAfter(now);

    const warnings = [];
    if (current) warnings.push(`Bác sĩ đang khám ${nameOf(current)}`);
    if (waiting.length) warnings.push(`Đã có ${waiting.length} khách đang chờ bác sĩ này`);
    if (next && scheduledAt(next).diff(now, 'minute') < NEXT_BOOKED_WARNING_MINUTES) warnings.push(`Khách hẹn ${String(next.appointment_time).slice(0, 5)} (${nameOf(next)}) sắp tới giờ`);
    if (!onShift) warnings.push(`Bác sĩ chưa vào ca, ca bắt đầu lúc ${hours[0].from.format('HH:mm')}`);
    else if (hours[0].to.diff(now, 'minute') < SHIFT_ENDING_WARNING_MINUTES) warnings.push(`Ca của bác sĩ kết thúc lúc ${hours[0].to.format('HH:mm')}`);

    return {
      doctor_id: d.id, doctor_name: d.Profile?.full_name || d.full_name || 'Bác sĩ',
      state: current ? 'BUSY' : waiting.length ? 'QUEUED' : onShift ? 'FREE' : 'OFF_SHIFT',
      current: current ? { name: nameOf(current), started_at: current.exam_started_at } : null,
      waiting: waiting.map(nameOf),
      next_booked: next ? { time: String(next.appointment_time).slice(0, 5), name: nameOf(next) } : null,
      warnings,
    };
  }).filter(Boolean);
};

// Khách đến thẳng còn ngồi chờ từ các ngày trước (CSKH quên ghi rời đi) => hủy, trả lại cọc tư vấn đã gắn
const releaseStaleWalkIns = async (today) => {
  const stale = await Appointment.findAll({ where: { source: WALK_IN, status: 'CHECK_IN', appointment_date: { [Op.lt]: today } }, attributes: ['id'], raw: true });
  if (!stale.length) return;
  const ids = stale.map((a) => a.id);
  await sequelize.transaction(async (t) => {
    await Appointment.update({ status: 'CANCELLED' }, { where: { id: { [Op.in]: ids } }, transaction: t });
    await releaseCredit(ids, t);
  });
};

// ===== KHÁM NGAY TẠI QUẦY THAY CHO LỊCH HẸN NGÀY SAU =====
// Khách có lịch hẹn ngày sau nhưng đến quầy muốn khám ngay: walk-in ghi transfer_from_id = lịch đó.
// Lịch cũ chỉ bị hủy (cọc chuyển sang lần khám này, deposit_outcome = TRANSFERRED) khi bác sĩ bấm Hoàn tất khám;
// khách bỏ về trước đó thì lịch cũ còn nguyên. Trong lúc lượt khám tại quầy còn mở, lịch cũ bị "giữ": khách / CSKH
// không hủy / đổi được (chặn khách tự hủy lấy điểm rồi vẫn được trừ cọc ở lần khám này).
const TRANSFERABLE_STATUSES = ['PENDING', 'CONFIRMED', 'WAITING', 'NEEDS_RESCHEDULE'];
const OPEN_WALK_IN_STATUSES = ['CHECK_IN', 'WAITING', 'IN_PROGRESS'];
// Câu báo khi lịch đang được giữ: khách đọc trên website khác với CSKH đọc trên trang nội bộ
const RESERVED_STAFF_MESSAGE = 'Lịch này đang được giữ cho lượt khám tại quầy hôm nay của khách nên chưa hủy hoặc đổi được. Nếu khách không khám nữa, hãy ghi "Khách đã rời đi" ở lượt khám tại quầy trước.';
const reservedCustomerMessage = (deposit) => `Bạn đang khám tại phòng khám hôm nay thay cho lịch này nên tạm thời không hủy hoặc đổi lịch được.${deposit > 0 ? ` Tiền cọc ${deposit.toLocaleString('vi-VN')}đ sẽ được trừ vào hóa đơn hôm nay.` : ''} Nếu hôm nay bạn không khám nữa, vui lòng báo nhân viên tại quầy.`;
const reservedMessage = async (aptId, isCustomer, transaction) => (isCustomer
  ? reservedCustomerMessage(getDepositPaid(await Invoice.findOne({ where: { appointment_id: aptId }, raw: true, transaction })))
  : RESERVED_STAFF_MESSAGE);
// Đổi lịch / sửa lịch: khóa dòng lịch rồi mới kiểm tra "đang được giữ cho lượt khám tại quầy".
// Không khóa thì CSKH vừa tạo lượt tại quầy (đang giữ khóa dòng, chưa commit) vẫn lọt qua kiểm tra, đổi lịch xong sau khi lượt kia commit.
// Đọc lại lịch sau khi có khóa: trong lúc chờ, bác sĩ có thể vừa hoàn tất khám (lịch này đã hủy, cọc đã chuyển) => không ghi đè thành "đã xác nhận".
const lockForReservation = async (apt, transaction, isCustomer = false) => {
  await apt.reload({ transaction, lock: transaction.LOCK.UPDATE });
  if (CLOSED_STATUSES.includes(apt.status)) throw new WalkInError(CLOSED_MESSAGE, 409);
  if (await reservingWalkIn(apt.id, transaction)) throw new WalkInError(await reservedMessage(apt.id, isCustomer, transaction), 409, { code: 'RESERVED_FOR_WALK_IN' });
};
const transferableWhere = ({ customer_id, patient_profile_id, today }) => ({
  customer_id, patient_profile_id, appointment_date: { [Op.gt]: today }, status: { [Op.in]: TRANSFERABLE_STATUSES },
  [Op.or]: [{ source: null }, { source: { [Op.ne]: WALK_IN } }],
});
// Lượt khám tại quầy HÔM NAY đang mở dùng lịch này để chuyển cọc (null nếu không có).
// Chỉ tính lượt của hôm nay: lượt bỏ quên từ hôm trước (vd. còn ở hàng chờ bác sĩ) không giữ lịch mãi.
const openWalkInWhere = (extra) => ({ ...extra, source: WALK_IN, status: { [Op.in]: OPEN_WALK_IN_STATUSES }, appointment_date: dayjs().format('YYYY-MM-DD') });
const reservingWalkIn = (aptId, transaction) => Appointment.findOne({
  where: openWalkInWhere({ transfer_from_id: aptId }), attributes: ['id'], raw: true, transaction,
});
const shortCode = (id) => String(id || '').replace(/-/g, '').slice(0, 6).toUpperCase();

// [CSKH] GET /appointments/walk-in/transferable?customer_id=&patient_profile_id= — lịch ngày sau của hồ sơ này, chuyển được sang khám ngay hôm nay
const getTransferable = async (req, res) => {
  try {
    const { customer_id, patient_profile_id } = req.query;
    if (!customer_id || !patient_profile_id) return res.status(400).json({ message: 'Thiếu khách hàng hoặc hồ sơ người khám' });
    const today = dayjs().format('YYYY-MM-DD');
    const rows = await Appointment.findAll({ where: transferableWhere({ customer_id, patient_profile_id, today }), order: [['appointment_date', 'ASC'], ['appointment_time', 'ASC']], raw: true });
    if (!rows.length) return res.status(200).json({ data: [] });
    const ids = rows.map((a) => a.id);
    const [invoices, credits, reserved, doctors] = await Promise.all([
      Invoice.findAll({ where: { appointment_id: ids }, raw: true }),
      Consultation.findAll({ where: { credit_appointment_id: ids }, attributes: ['credit_appointment_id', 'deposit_amount'], raw: true }),
      Appointment.findAll({ where: openWalkInWhere({ transfer_from_id: ids }), attributes: ['transfer_from_id'], raw: true }),
      fetchDoctors(req).catch(() => []),
    ]);
    const data = rows.filter((a) => !reserved.some((r) => r.transfer_from_id === a.id)).map((a) => {
      const doctor = doctors.find((d) => d.id === a.doctor_id);
      return {
        id: a.id, appointment_date: a.appointment_date, appointment_time: String(a.appointment_time).slice(0, 5), status: a.status, online: isOnlineAppointment(a),
        doctor_id: a.doctor_id, doctor_name: doctor ? (doctor.Profile?.full_name || 'Bác sĩ') : null,
        deposit_paid: getDepositPaid(invoices.find((i) => i.appointment_id === a.id)),
        consult_credit: credits.filter((c) => c.credit_appointment_id === a.id).reduce((s, c) => s + Number(c.deposit_amount), 0),
      };
    });
    res.status(200).json({ data });
  } catch (error) { walkInFail(res, error); }
};

// Bác sĩ hoàn tất khám lượt tại quầy có transfer_from_id: hủy lịch cũ, chuyển cọc (và cọc tư vấn đang gắn) sang lượt này.
// Gọi trong transaction của Hoàn tất khám; khóa lịch cũ + hóa đơn cũ theo đúng thứ tự như khi hủy lịch.
// Lịch cũ không còn hợp lệ (đã hủy / đổi / khám...) => không chuyển, khách trả đủ phí khám.
const transferDeposit = async (walkIn, user, transaction) => {
  const from = await Appointment.findByPk(walkIn.transfer_from_id, { transaction, lock: transaction.LOCK.UPDATE });
  const valid = from && from.source !== WALK_IN && from.customer_id === walkIn.customer_id && from.patient_profile_id === walkIn.patient_profile_id
    && TRANSFERABLE_STATUSES.includes(from.status) && String(from.appointment_date) > String(walkIn.appointment_date)
    && String(from.appointment_date) > dayjs().format('YYYY-MM-DD');
  if (!valid) return { done: false, reason: from ? `Lịch ${String(from.appointment_time).slice(0, 5)} ${dayjs(from.appointment_date).format('DD/MM/YYYY')} không còn chuyển được (trạng thái ${from.status})` : 'Không tìm thấy lịch hẹn cũ' };
  const invoice = await Invoice.findOne({ where: { appointment_id: from.id }, transaction, lock: transaction.LOCK.UPDATE });
  const deposit = getDepositPaid(invoice);
  await AppointmentCancellation.create({
    appointment_id: from.id, cancelled_by: user.id, cancelled_by_role: user.role, initiator: 'CUSTOMER',
    reason: `Khách đến khám sớm tại quầy ngày ${dayjs(walkIn.appointment_date).format('DD/MM/YYYY')} thay cho lịch này (mã ${shortCode(walkIn.id)})${deposit > 0 ? ', cọc chuyển sang lần khám đó' : ''}`,
    previous_status: from.status, deposit_paid: deposit, deposit_outcome: 'TRANSFERRED',
  }, { transaction });
  const before = aptMail(from);
  from.status = 'CANCELLED';
  await from.save({ transaction });
  await Consultation.update({ credit_appointment_id: walkIn.id }, { where: { credit_appointment_id: from.id }, transaction });
  walkIn.transferred_deposit = deposit;
  return { done: true, deposit, from: before };
};

// [CSKH] GET /appointments/walk-in/doctor-board — tình trạng bác sĩ để chọn phòng mời khách
const getDoctorBoard = async (req, res) => {
  try {
    res.status(200).json({ data: await doctorBoard(req, dayjs().format('YYYY-MM-DD')) });
  } catch (error) { walkInFail(res, error); }
};

// [CSKH] POST /appointments/walk-in { customer_id, patient_profile_id, reason } — đưa khách vào danh sách chờ
const createWalkIn = async (req, res) => {
  try {
    const { customer_id, patient_profile_id } = req.body;
    const reason = String(req.body.reason || '').trim().slice(0, 500);
    const transferFromId = req.body.transfer_from_id || null; // khám thay cho lịch hẹn ngày sau (không bắt buộc)
    if (!customer_id || !patient_profile_id) throw new WalkInError('Chọn hồ sơ người khám');
    let profile;
    try { profile = await findPatientProfile(req, customer_id, patient_profile_id); }
    catch (err) { throw new WalkInError('Không kiểm tra được hồ sơ người khám, vui lòng thử lại', 503); }
    if (!profile) throw new WalkInError('Hồ sơ người khám không hợp lệ');

    const today = dayjs().format('YYYY-MM-DD');
    const assertNotOpen = async (transaction) => {
      const open = await Appointment.findOne({
        where: { patient_profile_id, appointment_date: today, status: { [Op.in]: ['PENDING', 'CONFIRMED', 'CHECK_IN', 'WAITING', 'IN_PROGRESS'] } }, raw: true, transaction,
      });
      if (open) {
        throw new WalkInError(open.status === 'CHECK_IN' ? 'Khách đã có trong danh sách chờ' : `Khách đã có lịch hôm nay lúc ${String(open.appointment_time).slice(0, 5)}, vui lòng tiếp nhận ở mục Khách đặt hôm nay`, 409);
      }
    };
    await assertNotOpen();
    const board = await doctorBoard(req, today);
    if (!board.length) throw new WalkInError('Hôm nay đã hết giờ khám, vui lòng hẹn khách ngày khác');

    const returning = await isOldPatient(customer_id, profile);
    const examFee = returning ? 0 : EXAM_FEE;
    const { appointment, consultCredit, transfer } = await sequelize.transaction(async (t) => {
      // Khóa theo hồ sơ người khám rồi kiểm tra lại: 2 CSKH cùng thêm 1 khách thì người sau thấy "Khách đã có trong danh sách chờ"
      await sequelize.query('SELECT pg_advisory_xact_lock(hashtext(:key))', { replacements: { key: `walkin:${patient_profile_id}:${today}` }, transaction: t });
      await assertNotOpen(t);
      // Lịch hẹn ngày sau muốn khám thay: khóa dòng lịch đó (cùng lúc khách tự hủy trên web thì 1 trong 2 phải chờ bên kia xong)
      let from = null;
      if (transferFromId) {
        from = await Appointment.findOne({ where: { id: transferFromId, ...transferableWhere({ customer_id, patient_profile_id, today }) }, transaction: t, lock: t.LOCK.UPDATE });
        if (!from) throw new WalkInError('Lịch hẹn muốn khám thay không hợp lệ: phải là lịch ngày sau của đúng hồ sơ này, đang chờ khám / đã xác nhận / cần dời lịch');
        if (await reservingWalkIn(from.id, t)) throw new WalkInError('Lịch hẹn này đang được dùng cho một lượt khám tại quầy khác', 409);
      }
      // Bác sĩ có sẵn thông tin: lý do khám và ảnh da khách đã tải khi đặt lịch cũ (lịch cũ không bị sửa)
      const fromNote = from ? String(from.pre_notes || '').replace('[ONLINE]', '').trim() : '';
      const appointment = await Appointment.create({
        customer_id, patient_profile_id, consultant_id: req.user.id, type: 'NEW_EXAM', appointment_date: today,
        appointment_time: dayjs().format('HH:mm:ss'), symptoms: reason || from?.symptoms || fromNote, status: 'CHECK_IN', source: WALK_IN, arrived_at: new Date(),
        transfer_from_id: from?.id || null,
        ...(from && (from.pre_exam_images || []).length ? { pre_exam_images: from.pre_exam_images, pre_exam_image_meta: from.pre_exam_image_meta || {} } : {}),
      }, { transaction: t });
      let credit = 0;
      if (!returning) {
        const consult = await findAvailableCredit(customer_id, t);
        if (consult) {
          await consult.update({ credit_appointment_id: appointment.id }, { transaction: t });
          credit = Number(consult.deposit_amount);
        }
      }
      await Invoice.create({ customer_id, appointment_id: appointment.id, total_amount: examFee, payment_status: 'PENDING' }, { transaction: t });
      let transfer = null;
      if (from) {
        const fromInvoice = await Invoice.findOne({ where: { appointment_id: from.id }, transaction: t, raw: true });
        transfer = { id: from.id, appointment_date: from.appointment_date, appointment_time: String(from.appointment_time).slice(0, 5), deposit_paid: getDepositPaid(fromInvoice) };
      }
      return { appointment, consultCredit: credit, transfer };
    });
    res.status(201).json({
      message: 'Đã đưa khách vào danh sách chờ', data: appointment, exam_fee: examFee, consult_credit: consultCredit,
      is_returning_customer: returning, has_free_doctor: board.some((d) => d.state === 'FREE'),
      transfer, // lịch cũ + cọc dự kiến trừ khi bác sĩ hoàn tất khám
    });
  } catch (error) { walkInFail(res, error); }
};

// [CSKH] PUT /appointments/:id/invite { doctor_id, confirm_warnings, ...thông tin hỏi trước khám } — mời khách vào phòng bác sĩ.
// Có cảnh báo thì trả 409 để CSKH xác nhận; đã xác nhận thì vẫn cho mời vì CSKH thấy thực tế tại quầy
const inviteWalkIn = async (req, res) => {
  try {
    const { doctor_id } = req.body;
    if (!doctor_id) throw new WalkInError('Chọn bác sĩ');
    const today = dayjs().format('YYYY-MM-DD');
    await sequelize.transaction(async (t) => {
      const apt = await Appointment.findByPk(req.params.id, { transaction: t, lock: t.LOCK.UPDATE });
      if (!apt || apt.source !== WALK_IN) throw new WalkInError('Không tìm thấy khách trong danh sách chờ', 404);
      if (apt.status !== 'CHECK_IN') throw new WalkInError('Khách này đã được mời hoặc đã rời đi', 409);
      const { isScreenedForVisit, SCREENING_REQUIRED } = require('./safety.controller');
      if (!(await isScreenedForVisit(apt.patient_profile_id, t))) throw new WalkInError(SCREENING_REQUIRED, 409, { code: 'NOT_SCREENED' });
      // Khóa theo bác sĩ: 2 CSKH mời cùng lúc thì người sau thấy cảnh báo đã có khách chờ
      await lockDoctor(doctor_id, today, t);
      const doctor = (await doctorBoard(req, today, t)).find((d) => d.doctor_id === doctor_id);
      if (!doctor) throw new WalkInError('Bác sĩ này không còn ca hôm nay');
      if (doctor.warnings.length && req.body.confirm_warnings !== true) {
        throw new WalkInError('Cần xác nhận trước khi mời', 409, { code: 'NEEDS_CONFIRM', warnings: doctor.warnings });
      }
      applyPreCheck(apt, { ...req.body, reason: req.body.reason || apt.symptoms }, req.user.id);
      apt.doctor_id = doctor_id;
      apt.appointment_time = dayjs().format('HH:mm:ss');
      await apt.save({ transaction: t });
      t.afterCommit(async () => {
        // Không chụp ảnh mới tại quầy => đính ảnh lượt khách tự soi hôm nay
        try { if (await clinicScan.attachSelfScanIfNoPhotos(apt)) await apt.save(); } catch (e) { console.warn('Đính ảnh lượt soi da:', e.message); }
        clinicScan.scanInBackground(apt); // có đồng ý + ảnh tại quầy => AI quét sẵn cho bác sĩ
      });
    });
    res.status(200).json({ message: 'Đã mời khách vào phòng khám' });
  } catch (error) { walkInFail(res, error); }
};

// ===== CHỐT HÓA ĐƠN SAU KHÁM =====
// Tiền mặt: chốt ngay. Chuyển khoản: lưu bill chờ, CSKH đưa khách mã VietQR nội dung "HD xxxxxx"; SePay báo tiền về đúng mã,
// đủ tiền thì hệ thống tự chốt (tạo buổi dịch vụ, đơn mỹ phẩm, ghi thu). Khách chuyển sai nội dung: CSKH gắn giao dịch ngân hàng
// đã có (tiền thật đã về) để chốt. Ngân hàng chưa báo: CSKH xác nhận tay kèm mã giao dịch => chốt, khoản thu chờ quản lý đối chiếu.
const jwt = require('jsonwebtoken');
const { BankTransaction } = require('../models');
const checkoutCode = (aptId) => String(aptId).replace(/-/g, '').slice(0, 6).toUpperCase();
// Chốt bill khi tiền về (webhook, không có người đăng nhập): gọi các dịch vụ khác bằng quyền của CSKH đã lập bill
const asCashier = (p) => `Bearer ${jwt.sign({ id: p.cashier_id, role: p.cashier_role || 'CONSULTANT' }, process.env.JWT_SECRET, { expiresIn: '5m' })}`;
const medicineIds = (list) => normalizeMedicines(list).map((m) => m.product_id);

// paid: { method: BANK | MANUAL, status: VERIFIED | WAITING, amount, tx_ids, external_id, bank_ref, by } — tiền chuyển khoản đã nhận / đã xác nhận
const runCheckout = async ({ id, body, user, authorization, paid = null }) => {
  // Khóa lịch hẹn từ đầu đến khi chốt xong: lần bấm thứ 2 (bấm đúp / gửi lại) phải chờ lần đầu xong rồi nhận "đã chốt bill",
  // không kịp tạo thêm đơn mỹ phẩm tại quầy (trừ kho 2 lần) hay ghi thêm lượt dùng mã giảm giá.
  const t = await sequelize.transaction();
  let finished = false;
  const fail = async (status, payload) => { finished = true; await t.rollback(); return { status, body: payload }; };
  try {
    // Tổng tiền và số tiền giảm KHÔNG lấy từ client — server tự tính lại từ giá trong DB
    const { selected_services = [], selected_packages = [], voucher_code } = body;
    const payment_method = paid || body.payment_method === 'VIETQR' ? 'VIETQR' : 'CASH';
    const selected_medicines = normalizeMedicines(body.selected_medicines);

    const apt = await Appointment.findByPk(id, { transaction: t, lock: t.LOCK.UPDATE });
    if (!apt) return fail(404, { message: 'Không tìm thấy lịch hẹn' });
    if (apt.status !== 'WAITING_FOR_SALE') {
      return fail(409, { message: 'Lịch hẹn chưa khám xong hoặc đã được thanh toán' });
    }
    const invoice = await Invoice.findOne({ where: { appointment_id: id }, transaction: t, lock: t.LOCK.UPDATE });

    // Mục CSKH thêm ngoài đơn của bác sĩ
    const doctorMeds = medicineIds(apt.doctor_prescription?.medicines || apt.prescribed_medicines);
    const notPrescribed = (list, prescribed) => list.filter((x) => !(prescribed || []).includes(x));
    const addedMeds = selected_medicines.map((m) => m.product_id).filter((pid) => !doctorMeds.includes(pid));
    // Thuốc kê đơn chỉ bán khi bác sĩ kê trong lần khám này
    if (addedMeds.length) {
      const info = await axios.get(`${GATEWAY_URL}/api/commerce/products/safety-info`, { params: { ids: addedMeds.join(',') }, headers: { Authorization: authorization } })
        .then((r) => r.data.data || []).catch(() => null);
      if (!info) return fail(503, { message: 'Không kiểm tra được thông tin sản phẩm, vui lòng thử lại' });
      const rx = info.find((p) => p.is_prescription);
      if (rx) return fail(400, { message: `${rx.name} là thuốc kê đơn, chỉ bán khi bác sĩ kê trong lần khám này` });
    }
    // Mục thêm ngoài đơn chưa qua bác sĩ xem => kiểm tra theo sàng lọc an toàn của khách
    const { checkPrescription } = require('./safety.controller');
    const addedWarnings = await checkPrescription({
      patient_profile_id: apt.patient_profile_id,
      services: notPrescribed(selected_services, apt.doctor_prescription?.services || apt.prescribed_services),
      packages: notPrescribed(selected_packages, apt.doctor_prescription?.packages || apt.prescribed_packages),
      medicines: addedMeds,
      authorization,
    });
    const blocking = addedWarnings.filter((w) => w.severity === 'CONTRAINDICATED');
    if (blocking.length) {
      return fail(409, { code: 'SAFETY_WARNINGS', message: `${blocking[0].item}: ${blocking[0].message} Cần bác sĩ chỉ định.`, warnings: blocking });
    }
    if (addedWarnings.some((w) => w.code === 'NOT_SCREENED')) {
      return fail(409, { code: 'NOT_SCREENED', message: 'Khách chưa được xác nhận sàng lọc an toàn hôm nay: hỏi khách và bấm "Xác nhận đã hỏi khách" trước khi thêm mục ngoài đơn bác sĩ' });
    }
    const cautions = addedWarnings.filter((w) => w.severity === 'CAUTION');
    if (cautions.length && body.safety_ack !== true) {
      return fail(409, { code: 'SAFETY_ACK', message: 'Mục thêm ngoài đơn bác sĩ có lưu ý thận trọng: tư vấn khách rồi tick "Đã tư vấn khách các lưu ý"', warnings: cautions });
    }

    let bill;
    try {
      bill = await calculateCheckoutBill({ invoice, selected_services, selected_packages, selected_medicines, transferred: apt.transferred_deposit });
    } catch (err) {
      if (err instanceof CheckoutError) return fail(400, { message: err.message });
      throw err;
    }

    // Bill chờ chuyển khoản: chỉ kiểm tra mã giảm giá (chưa ghi lượt dùng); chốt (tiền mặt / tiền đã về) mới ghi lượt dùng
    const waitTransfer = payment_method === 'VIETQR' && !paid;
    if (voucher_code && !body.voucher_proof_url) return fail(400, { message: 'Áp mã cho khách phải tải ảnh xác thực' });
    let discountAmount = 0;
    if (voucher_code) {
      try {
        const redeemRes = await axios.post(`${GATEWAY_URL}/api/commerce/promotions/${waitTransfer ? 'apply' : 'redeem'}`, {
          code: voucher_code,
          customer_id: apt.customer_id,
          order_value: bill.gross,
          scope_values: bill.scope_values,
          // Ảnh xác thực CSKH tải lên khi áp mã (VD lịch sử tư vấn chuyên gia của khách)
          proof_url: body.voucher_proof_url,
          channel: 'CLINIC',
          reference_id: apt.id
        }, { headers: { 'Authorization': authorization } });
        discountAmount = Number(redeemRes.data.data.discount_amount) || 0;
      } catch (err) {
        return fail(400, { message: err.response?.data?.message || 'Không áp dụng được mã giảm giá' });
      }
    }

    const totalBill = Math.max(0, bill.gross - discountAmount);
    // Tiền cọc đã thu chính là phí khám → chỉ trừ 1 lần; cọc tư vấn chuyên gia cũng là tiền đã trả trước
    const amountDueNow = Math.max(0, totalBill - bill.deposit_paid - bill.consult_credit);
    const billOut = { ...bill, discount_amount: discountAmount, total_bill: totalBill, amount_due_now: amountDueNow };

    if (waitTransfer && amountDueNow > 0) {
      if (!invoice) return fail(400, { message: 'Lịch này chưa có hóa đơn để chờ chuyển khoản, vui lòng thu tiền mặt' });
      const code = checkoutCode(apt.id);
      invoice.pending_checkout = {
        selected_services, selected_packages, selected_medicines, voucher_code: voucher_code || null, voucher_proof_url: body.voucher_proof_url || null,
        safety_ack: body.safety_ack === true, amount: amountDueNow, total: totalBill, code, cashier_id: user.id, cashier_role: user.role, created_at: new Date(),
      };
      invoice.changed('pending_checkout', true);
      await invoice.save({ transaction: t });
      await t.commit();
      finished = true;
      return { status: 202, body: { pending: true, message: `Chờ khách chuyển khoản ${amountDueNow.toLocaleString('vi-VN')}đ, nội dung HD ${code}`, transfer: { amount: amountDueNow, content: `HD ${code}`, code }, bill: billOut } };
    }
    // Tiền đã nhận ít hơn số phải thu (giá / mã giảm giá đổi sau khi lập bill) => không chốt, CSKH thu thêm hoặc lập lại bill
    if (paid && amountDueNow > Number(paid.amount || 0)) {
      return fail(409, { message: `Số tiền đã nhận ${Number(paid.amount || 0).toLocaleString('vi-VN')}đ ít hơn số cần thu ${amountDueNow.toLocaleString('vi-VN')}đ` });
    }

    // Mỹ phẩm mua tại quầy: ghi thành đơn hàng của khách bên commerce (trừ kho trong cùng giao dịch),
    // để khách xem lại trong "Đơn hàng Mỹ phẩm" và đánh giá được sản phẩm
    if (selected_medicines.length > 0) {
      const headers = { Authorization: authorization };
      const customersRes = await axios.get(`${GATEWAY_URL}/api/identity/users/customers`, { headers }).catch(() => null);
      const customer = (customersRes?.data?.data || []).find(u => u.id === apt.customer_id);
      // Đơn ghi theo hồ sơ người được khám (có thể là người thân), không theo chủ tài khoản
      const patientProfile = customer?.PatientProfiles?.find(p => p.id === apt.patient_profile_id);
      try {
        await axios.post(`${GATEWAY_URL}/api/commerce/orders/counter`, {
          customer_id: apt.customer_id,
          appointment_id: apt.id,
          items: selected_medicines,
          allowed_rx: doctorMeds,
          recipient_name: patientProfile?.full_name || customer?.Profile?.full_name,
          shipping_phone: patientProfile?.phone || customer?.Profile?.phone,
          payment_method
        }, { headers });
      } catch (err) {
        return fail(400, { message: err.response?.data?.message || 'Không ghi được đơn mỹ phẩm, vui lòng thử lại' });
      }
    }

    // Chọn KTV ít việc nhất hôm nay (chỉ đọc dữ liệu, làm trước khi mở transaction)
    const today = dayjs().format('YYYY-MM-DD');
    const shifts = await WorkShift.findAll({ where: { date: today, status: { [Op.in]: ['SCHEDULED', 'ATTENDED'] } }, raw: true });
    const scheduledEmployeeIds = [...new Set(shifts.map(s => s.employee_id))];

    let chosenTechnicianId = null;
    if (scheduledEmployeeIds.length > 0) {
        try {
            const resUsers = await axios.get(`${GATEWAY_URL}/api/identity/users`, { headers: { 'Authorization': authorization } });
            const availableKTVs = resUsers.data.data.filter(u => u.role === 'TECHNICIAN' && scheduledEmployeeIds.includes(u.id));

            let minLoad = Infinity;
            for (const ktv of availableKTVs) {
                const tCount = await TreatmentSession.count({ where: { session_date: today, technician_id: ktv.id } });
                const sCount = await ServiceSession.count({ where: { session_date: today, technician_id: ktv.id } });
                const totalLoad = tCount + sCount;
                if (totalLoad < minLoad) {
                    minLoad = totalLoad;
                    chosenTechnicianId = ktv.id;
                }
            }
        } catch (err) { console.warn('Lỗi auto-routing KTV:', err.message); }
    }

    // Toàn bộ thao tác ghi DB của booking nằm trong transaction đang giữ khóa lịch: lỗi giữa chừng => không còn dữ liệu nửa vời
    {
        const locked = apt;

        locked.prescribed_services = selected_services;
        locked.prescribed_packages = selected_packages;
        locked.prescribed_medicines = selected_medicines;
        locked.status = 'COMPLETED';
        await locked.save({ transaction: t });

        if (invoice) {
            invoice.total_amount = totalBill;
            invoice.payment_status = 'PAID';
            invoice.payment_method = payment_method;
            invoice.breakdown = {
              exam_fee: bill.exam_fee, services: bill.scope_values.SPA_SERVICE, packages: bill.scope_values.TREATMENT_PACKAGE,
              products: bill.scope_values.PRODUCT, discount: discountAmount, consult_credit: bill.consult_credit, total: totalBill,
              service_items: bill.service_items, package_items: bill.package_items, product_items: bill.product_items, checked_out_at: new Date(),
              // In phiếu thanh toán: ai chốt bill, mã khuyến mãi, tiền cọc đã trừ, số thu thêm
              cashier_id: user.id, voucher_code: discountAmount > 0 ? String(voucher_code).trim().toUpperCase() : null,
              deposit_paid: bill.deposit_paid, amount_due_now: amountDueNow, payment_method,
              ...(bill.transferred_deposit > 0 ? { transferred_deposit: bill.transferred_deposit, transfer_from_id: apt.transfer_from_id } : {}),
            };
            // Chuyển khoản: ghi cách xác nhận tiền về để quản lý đối soát; bill chờ (nếu có) đã xong
            invoice.payment_check = paid && amountDueNow > 0 ? { ...paid, code: checkoutCode(apt.id), at: new Date() } : null;
            invoice.pending_checkout = null;
            await invoice.save({ transaction: t });

            if (amountDueNow > 0) {
               await Transaction.create({
                  invoice_id: invoice.id,
                  amount: amountDueNow,
                  transaction_type: 'INCOME',
                  note: `Thu phần còn lại${payment_method === 'VIETQR' ? ` (chuyển khoản HD ${checkoutCode(apt.id)})` : ' (tiền mặt)'}. Phí khám: ${bill.exam_fee}, Dịch vụ/SP: ${bill.items_total}, Giảm giá: ${discountAmount}, Đã cọc: ${bill.deposit_paid}, Cọc tư vấn: ${bill.consult_credit}`
               }, { transaction: t });
            }
        }

        for (const pkgId of selected_packages) {
           const pkgInfo = await TreatmentPackage.findByPk(pkgId, { transaction: t });
           if (pkgInfo) {
              const newPkg = await CustomerPackage.create({
                 customer_id: locked.customer_id, package_id: pkgId,
                 total_sessions: pkgInfo.total_sessions, remaining_sessions: pkgInfo.total_sessions,
                 status: 'ACTIVE'
              }, { transaction: t });
              await TreatmentSession.create({
                 customer_package_id: newPkg.id, technician_id: chosenTechnicianId,
                 patient_profile_id: locked.patient_profile_id,
                 session_number: 1, session_date: today, status: 'WAITING'
              }, { transaction: t });
           }
        }

        for (const srvId of selected_services) {
           await ServiceSession.create({
              customer_id: locked.customer_id, spa_service_id: srvId,
              patient_profile_id: locked.patient_profile_id,
              technician_id: chosenTechnicianId, session_date: today, status: 'WAITING'
           }, { transaction: t });
        }
    }
    await t.commit();
    finished = true;
    await apt.reload();
    return { status: 200, body: { message: 'Chốt Sale và Thanh toán thành công!', data: apt, bill: billOut } };
  } catch (error) {
    if (!finished) { finished = true; await t.rollback().catch(() => {}); }
    return { status: 500, body: { message: 'Lỗi khi lưu thanh toán', error: error.message } };
  }
};

// [CSKH] PUT /appointments/:id/checkout — tiền mặt: chốt ngay; chuyển khoản: lưu bill chờ, trả nội dung chuyển khoản
const checkoutAppointment = async (req, res) => {
  const r = await runCheckout({ id: req.params.id, body: req.body, user: req.user, authorization: req.headers.authorization });
  res.status(r.status).json(r.body);
};

// Khoản chuyển thiếu của bill thu tiền sau khám (mã HD) chưa được hoàn hay gắn vào bill
const partialCheckoutTxs = (aptIds) => (aptIds.length
  ? BankTransaction.findAll({ where: { code_type: 'CHECKOUT', status: 'PARTIAL', matched_id: { [Op.in]: aptIds } }, order: [['received_at', 'ASC']] })
  : Promise.resolve([]));

const pendingInvoiceOf = async (aptId) => {
  const invoice = await Invoice.findOne({ where: { appointment_id: aptId } });
  return invoice?.pending_checkout ? invoice : null;
};
// Chốt bill đang chờ chuyển khoản bằng đúng các mục CSKH đã chọn lúc lập bill
const finalizePending = async (invoice, paid) => {
  const p = invoice.pending_checkout;
  return runCheckout({ id: invoice.appointment_id, body: { ...p, payment_method: 'VIETQR' }, user: { id: p.cashier_id, role: p.cashier_role }, authorization: asCashier(p), paid });
};

// [CSKH] PUT /appointments/:id/checkout/cancel-transfer — khách đổi ý trả tiền mặt / sửa bill: bỏ bill chờ chuyển khoản
const cancelPendingTransfer = async (req, res) => {
  try {
    const invoice = await pendingInvoiceOf(req.params.id);
    if (!invoice) return res.status(400).json({ message: 'Không có bill chờ chuyển khoản' });
    await invoice.update({ pending_checkout: null });
    res.status(200).json({ message: 'Đã bỏ bill chờ chuyển khoản. Nếu khách đã chuyển tiền, khoản đó nằm ở Đối soát (tiền vào chưa xử lý) để hoàn hoặc gắn vào bill' });
  } catch (error) { res.status(500).json({ message: 'Lỗi server', error: error.message }); }
};

// [CSKH] PUT /appointments/:id/checkout/confirm-transfer { tx_ids } | { bank_ref }
// tx_ids: khoản tiền vào ngân hàng đã báo nhưng không tự khớp (khách ghi sai nội dung / chuyển 2 lần) => gắn vào bill, đã có tiền thật
// bank_ref: ngân hàng chưa báo (SePay lỗi, chuyển từ ví) => chốt theo xác nhận của CSKH, khoản thu chờ quản lý đối chiếu sao kê
const confirmPendingTransfer = async (req, res) => {
  try {
    const invoice = await pendingInvoiceOf(req.params.id);
    if (!invoice) return res.status(400).json({ message: 'Không có bill chờ chuyển khoản' });
    const p = invoice.pending_checkout;
    const txIds = Array.isArray(req.body.tx_ids) ? [...new Set(req.body.tx_ids)].slice(0, 3) : [];
    let paid; let txs = [];
    if (txIds.length) {
      txs = await BankTransaction.findAll({ where: { id: txIds, status: { [Op.in]: ['UNMATCHED', 'PARTIAL'] }, code_type: { [Op.ne]: 'REFUND_OUT' } } });
      if (txs.length !== txIds.length) return res.status(400).json({ message: 'Giao dịch không còn chờ xử lý hoặc không phải tiền vào' });
      const sum = txs.reduce((s, x) => s + Number(x.amount), 0);
      if (sum < Number(p.amount)) return res.status(400).json({ message: `Tổng giao dịch ${sum.toLocaleString('vi-VN')}đ ít hơn số cần thu ${Number(p.amount).toLocaleString('vi-VN')}đ` });
      // Chọn dư giao dịch (bỏ 1 khoản vẫn đủ tiền): khoản thừa phải để lại Đối soát hoàn nguyên khoản, không gộp vào bill
      const smallest = Math.min(...txs.map((x) => Number(x.amount)));
      if (txs.length > 1 && sum - smallest >= Number(p.amount)) {
        return res.status(400).json({ message: 'Chọn dư giao dịch: bỏ bớt một khoản thì vẫn đủ tiền. Chỉ chọn các khoản cần để đủ số cần thu' });
      }
      // Khoản lớn nhất đặt cuối: phần thừa ghi vào khoản này nên luôn nhỏ hơn số tiền của nó
      txs.sort((a, b) => Number(a.amount) - Number(b.amount));
      paid = { method: 'BANK', status: 'VERIFIED', amount: sum, tx_ids: txs.map((x) => x.id), by: req.user.id };
    } else {
      const ref = String(req.body.bank_ref || '').trim();
      if (ref.length < 4 || ref.length > 50) return res.status(400).json({ message: 'Chọn giao dịch ngân hàng của khách, hoặc nhập mã giao dịch (4 - 50 ký tự) nếu ngân hàng chưa báo' });
      paid = { method: 'MANUAL', status: 'WAITING', amount: Number(p.amount), bank_ref: ref, by: req.user.id };
    }
    const r = await finalizePending(invoice, paid);
    if (r.status === 200 && txs.length) {
      const due = Number(r.body.bill.amount_due_now);
      const excess = paid.amount - due;
      for (const [i, tx] of txs.entries()) {
        const last = i === txs.length - 1;
        await tx.update({
          code_type: 'CHECKOUT', code: p.code.toLowerCase(), matched_id: invoice.appointment_id,
          status: last && excess > 0 ? 'OVERPAID' : 'MATCHED', reason: last && excess > 0 ? `Chuyển thừa ${excess.toLocaleString('vi-VN')}đ, cần hoàn phần dư` : `CSKH gắn vào bill khám HD ${p.code}`,
          resolved_by: req.user.id, resolved_at: new Date(),
        });
      }
    }
    const excess = r.status === 200 && txs.length ? Math.max(0, paid.amount - Number(r.body.bill.amount_due_now)) : 0;
    res.status(r.status).json(r.status === 200 ? { ...r.body, excess, message: paid.method === 'MANUAL' ? 'Đã chốt bill. Khoản thu chờ quản lý đối chiếu sao kê' : 'Đã chốt bill theo giao dịch ngân hàng' } : r.body);
  } catch (error) { res.status(500).json({ message: 'Lỗi server', error: error.message }); }
};

// [WEBHOOK] Tiền về có nội dung "HD xxxxxx": tự chốt bill đang chờ; bill đã chốt theo xác nhận tay thì đánh dấu đã khớp sao kê
const handleCheckoutTransfer = async (content, amount, externalId) => {
  const m = String(content || '').match(/(?<![a-z0-9])HD\s?([a-z0-9]{6})/i);
  if (!m) return null;
  const code = m[1].toUpperCase();
  const base = { code_type: 'CHECKOUT', code: code.toLowerCase() };
  const pending = (await Invoice.findAll({ where: { pending_checkout: { [Op.ne]: null } } })).filter((i) => i.pending_checkout?.code === code);
  if (!pending.length) {
    // CSKH đã chốt theo xác nhận tay, giờ ngân hàng mới báo: khớp đúng số tiền => quản lý khỏi phải đối chiếu
    const manual = (await Invoice.findAll({ where: sequelize.where(sequelize.literal(`payment_check->>'status'`), 'WAITING') }))
      .filter((i) => i.payment_check?.code === code && Number(i.payment_check.amount) === amount);
    if (manual.length === 1) {
      await manual[0].update({ payment_check: { ...manual[0].payment_check, status: 'VERIFIED', verified_by_bank: true, external_id: externalId || null, reviewed_at: new Date() } });
      return { ...base, status: 'MATCHED', matched_id: manual[0].appointment_id, reason: 'Khớp khoản CSKH đã xác nhận tay' };
    }
    return { ...base, status: 'UNMATCHED', reason: 'Không có bill khám nào chờ chuyển khoản với mã này' };
  }
  if (pending.length > 1) return { ...base, status: 'UNMATCHED', reason: 'Mã trùng nhiều bill, cần CSKH gắn tay' };
  const invoice = pending[0];
  const p = invoice.pending_checkout;
  // Khách chuyển thiếu rồi chuyển thêm phần còn lại (cùng nội dung HD): cộng dồn các khoản thiếu chưa xử lý của bill này
  const earlier = await partialCheckoutTxs([invoice.appointment_id]);
  const total = amount + earlier.reduce((s, x) => s + Number(x.amount), 0);
  const vndText = (n) => `${Number(n).toLocaleString('vi-VN')}đ`;
  if (total < Number(p.amount)) {
    return {
      ...base, status: 'PARTIAL', matched_id: invoice.appointment_id,
      reason: `Chuyển thiếu: bill cần ${vndText(p.amount)}${earlier.length ? `, đã nhận tổng ${vndText(total)}` : ''}, còn thiếu ${vndText(Number(p.amount) - total)}`,
    };
  }
  const paid = { method: 'BANK', status: 'VERIFIED', amount: total, external_id: externalId || null, ...(earlier.length ? { tx_ids: earlier.map((x) => x.id) } : {}) };
  const r = await finalizePending(invoice, paid);
  if (r.status !== 200) {
    // Tiền đã về nhưng chưa chốt được (VD hết hàng, giá đổi): bill vẫn chờ, CSKH sửa bill rồi gắn giao dịch này
    return { ...base, status: 'UNMATCHED', matched_id: invoice.appointment_id, reason: `Tiền đã về cho bill HD ${code} nhưng chưa chốt được: ${r.body.message}. CSKH sửa bill rồi gắn giao dịch này` };
  }
  if (earlier.length) {
    await BankTransaction.update(
      { status: 'MATCHED', reason: `Gộp với khoản chuyển thêm sau đó, đã chốt bill HD ${code}`, resolved_at: new Date() },
      { where: { id: earlier.map((x) => x.id), status: 'PARTIAL' } },
    );
  }
  const excess = total - Number(r.body.bill.amount_due_now);
  return excess > 0
    ? { ...base, status: 'OVERPAID', matched_id: invoice.appointment_id, reason: `Chuyển thừa ${excess.toLocaleString('vi-VN')}đ, cần hoàn phần dư` }
    : { ...base, status: 'MATCHED', matched_id: invoice.appointment_id };
};

const getAppointmentsByPatient = async (req, res) => {
  try {
    const { patientProfileId } = req.params;
    const apts = await Appointment.findAll({
      where: { patient_profile_id: patientProfileId },
      raw: true
    });
    res.status(200).json({ data: apts });
  } catch (error) { 
    res.status(500).json({ message: 'Lỗi server', error: error.message }); 
  }
};

module.exports = {
  imagesInUse,
  startExam,
  returnToQueue,
  getDoctorBoard,
  createWalkIn,
  getTransferable,
  inviteWalkIn,
  markNoShow,
  getRescheduleSlots,
  customerRescheduleAppointment,
  getMyReminders, 
  getMyTodayAppointments, getMyHistory, getTakenSlots, getDepositQuote, createAppointment, checkPaymentStatus, confirmPayment, sepayWebhook,
  getConsultantQueues, rescheduleAppointment, preCheckAppointment, finishExam, scanCounterImages, getCustomerUpcoming, attachChatImages, getAllAppointments, updateAppointment, cancelAppointment,
  getAvailableDoctors, getAvailableSlots, checkoutAppointment, cancelPendingTransfer, confirmPendingTransfer, getAppointmentsByPatient,
  abandonUnpaidAppointment, releaseExpiredHolds, getPendingDepositRefunds, confirmDepositRefund
};