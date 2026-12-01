const express = require('express');
const { getClinicRevenue, getTodayOverview, getCashierReport } = require('../controllers/report.controller');
const { verifyToken, authorizeRoles } = require('../middlewares/auth.middleware.js');

const router = express.Router();
const managers = [verifyToken, authorizeRoles('ADMIN', 'GEN_MANAGER')];

// Báo cáo doanh thu phòng khám theo ngày, theo nguồn (gateway: /api/booking/reports/...)
router.get('/revenue', ...managers, getClinicRevenue);
router.get('/today', ...managers, getTodayOverview);
router.get('/cashier', ...managers, getCashierReport); // tiền thu sau khám theo nhân viên: tiền mặt / chuyển khoản đã khớp / chờ đối chiếu

module.exports = router;
