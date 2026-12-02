// Gọi các API báo cáo / màn hình chính để kiểm tra dữ liệu demo hiển thị hợp lý.
// Chạy trong service-booking: node -r dotenv/config ../devops/seed-demo/verify.js <e2e|real> <gateway>
const fs = require('fs');
const path = require('path');
const jwt = require('jsonwebtoken');

const [target, gateway] = process.argv.slice(2);
const { plan, today } = JSON.parse(fs.readFileSync(path.join(__dirname, 'output', `plan-${target}.json`), 'utf8'));
const users = plan.identity.Users;
const idOf = (email) => users.find((u) => u.email.startsWith(email))?.id;
const staff = { manager: plan.booking.SalaryRates[0].created_by };
const tok = (id, role) => `Bearer ${jwt.sign({ id, role }, process.env.JWT_SECRET, { expiresIn: '10m' })}`;
const get = async (url, auth) => {
  const r = await fetch(`${gateway}/api${url}`, { headers: { Authorization: auth } });
  return { status: r.status, body: await r.json().catch(() => ({})) };
};
const vnd = (n) => `${Math.round(Number(n || 0)).toLocaleString('vi-VN')}đ`;
let fails = 0;
const show = (label, ok, detail) => { if (!ok) fails += 1; console.log(`${ok ? 'OK ' : 'LỖI'} ${label}${detail ? ' | ' + detail : ''}`); };

(async () => {
  const MG = tok(staff.manager, 'GEN_MANAGER');
  const consultantId = plan.booking.FollowUpLogs[0]?.consultant_id || staff.manager;
  const CS = tok(consultantId, 'CONSULTANT');
  const from = plan.booking.SalaryRates[0].effective_from;

  const rev = await get(`/booking/reports/revenue?from=${from}&to=${today}`, MG);
  const totals = rev.body?.data?.totals || rev.body?.totals || {};
  show('Báo cáo doanh thu dịch vụ', rev.status === 200, JSON.stringify(totals).slice(0, 260));
  const sales = await get(`/commerce/reports/sales?from=${from}&to=${today}`, MG);
  show('Báo cáo doanh thu mỹ phẩm', sales.status === 200, JSON.stringify(sales.body?.totals || sales.body?.data?.totals || {}).slice(0, 200));
  const todayRep = await get('/booking/reports/today', MG);
  show('Số liệu hôm nay (tổng quan)', todayRep.status === 200, JSON.stringify(todayRep.body?.data || {}).slice(0, 200));
  const overview = await get('/commerce/reports/overview', MG);
  show('Tổng quan kho / đơn chờ', overview.status === 200, `đơn chờ xử lý ${overview.body?.data?.pending_orders}, đề xuất nhập chờ duyệt ${overview.body?.data?.pending_purchase}`);

  const payroll = await get(`/booking/payroll?month=${from.slice(0, 7)}`, MG);
  const items = payroll.body?.data?.items || [];
  show('Bảng lương tháng đầu', payroll.status === 200 && items.length > 0, items.map((i) => `${i.employee_name}: ${i.worked_shifts} ca, ${vnd(i.total)}`).join('; ').slice(0, 400));

  const queues = await get('/booking/appointments/consultant-queues', CS);
  const qd = queues.body?.data || {};
  show('Không gian tư vấn', queues.status === 200, `đặt hôm nay ${qd.checkIn?.length}, chờ tại quầy ${qd.walkIn?.length}, chờ chốt bill ${qd.hotLeads?.length}, cần dời lịch ${qd.reschedule?.length}`);
  const calls = await get('/booking/follow-ups/calls', CS);
  const cd = calls.body?.data || {};
  show('Gọi chăm sóc khách', calls.status === 200, `nhắc lịch ${cd.reminders?.length}, tái khám ${cd.revisits?.length}, thăm hỏi ${cd.aftercare?.length}`);
  const refunds = await get('/booking/appointments/pending-refunds', CS);
  show('Chờ hoàn cọc', refunds.status === 200 && (refunds.body?.data || []).length > 0, `${(refunds.body?.data || []).length} lịch`);
  const bank = await get('/booking/bank-transactions', MG);
  const bt = bank.body?.data || [];
  show('Đối soát tiền vào', bank.status === 200, `${bt.length} giao dịch, chưa khớp ${bt.filter((b) => b.status === 'UNMATCHED').length}`);

  const ktv = plan.booking.TreatmentSessions.find((s) => s.technician_id)?.technician_id;
  const tq = await get('/booking/sessions/technician-queues', tok(ktv, 'TECHNICIAN'));
  show('Không gian kỹ thuật viên', tq.status === 200, JSON.stringify(Object.fromEntries(Object.entries(tq.body?.data || {}).map(([k, v]) => [k, v.length]))));

  const expert = plan.booking.Consultations[0]?.expert_id;
  const ex = await get('/booking/consultations/expert/mine', tok(expert, 'EXPERT'));
  show('Không gian chuyên gia', ex.status === 200, `${(ex.body?.data || []).length} buổi`);

  const doctor = plan.booking.Appointments.find((a) => a.appointment_date === today && a.doctor_id)?.doctor_id;
  const dq = await get('/booking/appointments/my-today', tok(doctor, 'DOCTOR'));
  show('Hàng chờ bác sĩ hôm nay', dq.status === 200, `${(dq.body?.data || []).length} khách`);

  const customer = plan.booking.CustomerPackages[0]?.customer_id;
  const CU = tok(customer, 'CUSTOMER');
  const hist = await get('/booking/appointments/my-history', CU);
  show('Khách: sổ lịch khám', hist.status === 200 && (hist.body?.data || []).length > 0, `${(hist.body?.data || []).length} lịch`);
  const pk = await get('/booking/packages/mine', CU);
  show('Khách: gói liệu trình', pk.status === 200 && (pk.body?.data || []).length > 0, `${(pk.body?.data || []).length} gói`);
  const ord = await get('/commerce/orders', CU);
  show('Khách: đơn hàng', ord.status === 200, `HTTP ${ord.status}, ${(ord.body?.data || []).length} đơn`);

  // ----- Dữ liệu bổ sung (bo-sung.js)
  const counts = plan.commerce.StockCounts || [];
  const salesId = counts.find((c) => c.kind === 'PRODUCT')?.counted_by;
  const SA = salesId && tok(salesId, 'SALES');
  const po = await get('/commerce/purchasing/orders', MG);
  const pos = po.body?.data || [];
  show('Nhập hàng: đơn đặt hàng', po.status === 200 && pos.some((p) => p.status === 'SENT') && pos.some((p) => p.status === 'PARTIAL'), `chờ hàng ${pos.filter((p) => p.status === 'SENT').length}, chờ giao bù ${pos.filter((p) => p.status === 'PARTIAL').length}, nhà cung cấp ${new Set(pos.map((p) => p.supplier?.name)).size}`);
  const rc = await get('/commerce/purchasing/receipts', MG);
  show('Nhập hàng: biên bản lệch chờ quản lý', rc.status === 200 && (rc.body?.data || []).some((r) => r.status === 'PENDING_REVIEW'), `${(rc.body?.data || []).filter((r) => r.status === 'PENDING_REVIEW').length} biên bản`);
  const sc = await get('/commerce/purchasing/stock-counts?kind=PRODUCT', MG);
  const pendingCount = (sc.body?.data || []).find((r) => r.status === 'PENDING_REVIEW');
  show('Kiểm kho: phiếu tuần lệch chờ chốt', !!pendingCount, pendingCount ? `${pendingCount.code}, ${pendingCount.diff_count} dòng lệch, người đếm ${(pendingCount.counter_names || []).join(', ')}` : 'không có');
  if (SA) {
    const dr = await get('/commerce/purchasing/stock-counts/draft?kind=PRODUCT', SA);
    const d = dr.body?.data || {};
    show('Kiểm kho: nháp tuần này đang đếm dở', dr.status === 200 && Object.keys(d.lines || {}).length > 0, `${Object.keys(d.lines || {}).length} lô đã đếm, ${(d.counters || []).map((c) => `${c.name} (${c.lots})`).join(', ')}`);
  }
  const mc = await get('/commerce/purchasing/stock-counts?kind=MATERIAL', MG);
  const mrow = (mc.body?.data || []).find((r) => r.status === 'PENDING_REVIEW');
  show('Kiểm vật tư: phiếu lệch có hao hụt', !!mrow && (mrow.usage || []).length > 0, mrow ? `${mrow.code}, ${mrow.diff_count} dòng lệch, ${(mrow.usage || []).filter((u) => u.used).length} vật tư có xuất theo buổi` : 'không có');
  const ret = await get('/commerce/returns/admin', SA || MG);
  const rs = ret.body?.data || [];
  const byStatus = (s) => rs.filter((r) => r.status === s).length;
  show('Trả hàng: đủ các bước chờ', ret.status === 200 && byStatus('RECEIVED') && byStatus('REVIEW') && byStatus('REFUND_PENDING'), `chờ kiểm hàng ${byStatus('RECEIVED')}, chờ quản lý ${byStatus('REVIEW')}, chờ CSKH chuyển tiền ${byStatus('REFUND_PENDING')}`);
  const df = await get('/commerce/returns/admin/defects', MG);
  show('Trả hàng: hàng lỗi chờ xử lý', df.status === 200 && (df.body?.data || []).length > 0, `${(df.body?.data || []).length} yêu cầu`);
  const mr = await get('/booking/bank-transactions/manual-receipts', MG);
  show('Thu chuyển khoản xác nhận tay chờ đối chiếu', mr.status === 200 && (mr.body?.data || []).length > 0, `${(mr.body?.data || []).length} khoản`);
  const rules = await get('/booking/safety-rules?status=PROPOSED,IN_REVIEW', MG);
  const rl = rules.body?.data || [];
  show('Quy tắc an toàn chờ xử lý', rules.status === 200 && rl.some((r) => r.status === 'PROPOSED') && rl.some((r) => r.status === 'IN_REVIEW'), `đề xuất của bác sĩ ${rl.filter((r) => r.status === 'PROPOSED').length}, chờ bác sĩ xem xét ${rl.filter((r) => r.status === 'IN_REVIEW').length}`);
  const tasks = await get('/commerce/tasks/mine', MG);
  show('Chuông quản lý (kho, trả hàng)', tasks.status === 200, (tasks.body?.data || []).filter((t) => t.count).map((t) => `${t.label}: ${t.count}`).join('; ').slice(0, 300));
  const waiting = plan.booking.Appointments.filter((a) => a.appointment_date === today && a.status === 'WAITING' && a.doctor_id);
  for (const docId of [...new Set(waiting.map((a) => a.doctor_id))].slice(0, 3)) {
    const q2 = await get('/booking/appointments/my-today', tok(docId, 'DOCTOR'));
    show('Bác sĩ có khách chờ khám hôm nay', q2.status === 200, `${(q2.body?.data || []).length} khách trong ngày`);
  }

  const reviews = await get('/booking/reviews', '');
  show('Đánh giá bác sĩ công khai', reviews.status === 200 && (reviews.body?.data || []).length > 0, `${(reviews.body?.data || []).length} đánh giá`);
  const news = await get('/media/news?limit=20', '');
  show('Tin tức công khai', news.status === 200, `${(news.body?.data || []).length} bài`);
  console.log(`\n${fails ? fails + ' mục cần xem lại' : 'Tất cả đạt'}`);
})().catch((e) => { console.error('LỖI:', e.message); process.exit(1); });
