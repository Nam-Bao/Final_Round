const express = require('express');
const router = express.Router();
const c = require('../controllers/return.controller');
const { verifyToken, authorizeRoles } = require('../middlewares/auth.middleware.js');

const customerOnly = [verifyToken, authorizeRoles('CUSTOMER')];
// NVBH quản lý hoàn trả; Quản lý/Admin được thao tác thay khi cần
const salesStaff = [verifyToken, authorizeRoles('SALES', 'ADMIN', 'GEN_MANAGER')];
const managers = [verifyToken, authorizeRoles('ADMIN', 'GEN_MANAGER')];
// CSKH chuyển khoản hoàn tiền hàng trả (NVBH chỉ chốt "chờ hoàn tiền")
const cashier = [verifyToken, authorizeRoles('CONSULTANT', 'ADMIN', 'GEN_MANAGER')];

router.get('/policy', c.getReturnPolicy);

// Khách: gửi / hủy yêu cầu (trạng thái xem kèm trong danh sách đơn GET /orders)
router.post('/', customerOnly, c.createReturn);
router.put('/:id/cancel', customerOnly, c.cancelReturn);

// NVBH: Chờ duyệt -> Đã duyệt -> GHN lấy hàng -> Kho đã nhận -> Kiểm tra hàng (ảnh + nhận xét)
//   -> [quản lý kiểm tra nếu không đạt / hàng lỗi không nhập kho / hoàn lần 2] -> Đổi hàng | Chốt hoàn tiền -> CSKH chuyển khoản
router.get('/admin', salesStaff, c.getReturnsForAdmin);
router.get('/admin/defects', managers, c.getDefects);
router.get('/refund-queue', cashier, c.getRefundQueue);
router.put('/admin/:id/approve', salesStaff, c.approveReturn);
router.put('/admin/:id/reject', salesStaff, c.rejectReturn);
router.put('/admin/:id/pickup', salesStaff, c.createReturnPickup);
router.put('/admin/:id/cancel-pickup', salesStaff, c.cancelReturnPickup);
router.put('/admin/:id/receive', salesStaff, c.receiveReturn);
router.put('/admin/:id/inspect', salesStaff, c.inspectReturn);
router.put('/admin/:id/review', managers, c.reviewReturn);
router.put('/admin/:id/exchange', salesStaff, c.exchangeReturn);       // hàng đạt => tạo đơn giao hàng đổi
router.put('/admin/:id/to-refund', salesStaff, c.switchToRefund);      // không còn hàng để đổi => chuyển sang hoàn tiền
router.put('/admin/:id/request-refund', salesStaff, c.requestRefund);  // hàng đạt => chờ CSKH chuyển khoản (đơn trả bằng điểm: hoàn điểm ngay)
router.put('/admin/:id/refund', cashier, c.refundReturn);              // CSKH đã chuyển khoản, ghi mã giao dịch
router.put('/admin/:id/send-back', salesStaff, c.sendBack);            // hàng không đạt: gửi trả khách / hẹn khách đến lấy
router.put('/admin/:id/back-done', salesStaff, c.backDone);
router.put('/admin/:id/defect', managers, c.handleDefect);             // hàng lỗi không nhập lại kho: hủy / trả nhà cung cấp

module.exports = router;
