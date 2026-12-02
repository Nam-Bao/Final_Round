// Dữ liệu demo bổ sung cho các chức năng làm sau đợt seed đầu (gọi từ plan.js, trước bước kiểm tra kế hoạch):
//  - Nhập hàng: nhà cung cấp, đề xuất chờ duyệt, đơn đặt hàng chờ nhận, biên bản nhận hàng lệch chờ quản lý, đơn đã nhận xong
//  - Kiểm kho: lô cho mỹ phẩm demo, lô hết hạn chờ hủy, phiếu tuần trước lệch chờ chốt, nháp tuần này 2 NVBH đang đếm,
//    phiếu kiểm vật tư tháng này lệch (bảng hao hụt so với định mức)
//  - Trả hàng: chờ kiểm hàng, chờ quản lý kiểm tra, chờ CSKH chuyển tiền, hàng lỗi chờ xử lý; đơn vừa nhận để khách demo tạo yêu cầu
//  - Thu tiền sau khám: 1 khoản CSKH xác nhận tay chờ quản lý đối chiếu sao kê
//  - Bác sĩ: thêm khách đã tiếp nhận, đang chờ khám hôm nay
//  - Quy tắc an toàn: 1 đề xuất của bác sĩ chờ quản lý duyệt, 1 quy tắc quản lý soạn đang chờ bác sĩ xem xét
// Mã chứng từ dùng đuôi 9xx để không trùng mã hệ thống tự sinh (hệ thống lấy số lớn nhất trong ngày rồi cộng 1).
const fs = require('fs');
const path = require('path');

module.exports = (ctx) => {
  const { L, D, P, q, add, stamp, iso, past, TODAY, S, PROD, MAT, customers, exam, onlineOrder, refundPaid, accountOf } = ctx;
  const notes = [];
  const yymmdd = (date) => date.slice(2).replace(/-/g, '');
  const isoWeek = (date) => {
    const x = new Date(`${date}T00:00:00Z`);
    const day = x.getUTCDay() || 7;
    x.setUTCDate(x.getUTCDate() + 4 - day);
    const yearStart = new Date(Date.UTC(x.getUTCFullYear(), 0, 1));
    return `${x.getUTCFullYear()}-W${String(Math.ceil(((x - yearStart) / 86400000 + 1) / 7)).padStart(2, '0')}`;
  };
  const productRow = (id) => P.commerce.Products.find((p) => p.id === id);
  const short6 = (id) => String(id).replace(/-/g, '').slice(0, 6).toUpperCase();
  const ref = () => `FT${L.int(26300, 26399)}${L.int(1000000, 9999999)}`;
  const C1 = S.C1; const MG = S.MG; const S1 = S.S1; const S2 = S.S2;

  // ===================== Lô cho mỹ phẩm demo (có tồn nhưng chưa có lô) =====================
  const demoProducts = P.commerce.Products.filter((p) => p.type === 'PRODUCT');
  for (const p of demoProducts) {
    if (!(p.stock_quantity > 0)) continue;
    const mfd = L.addDays(TODAY, -L.int(90, 200));
    add('commerce', 'MaterialLots', stamp({ id: L.uuid(), product_id: p.id, lot_no: `L${mfd.slice(2, 4)}${mfd.slice(5, 7)}-${short6(p.id).slice(0, 3)}`, manufacture_date: mfd, expiry_date: L.addDays(mfd, 3 * 365), quantity_received: p.stock_quantity, quantity_left: p.stock_quantity }, new Date(p.createdAt)));
  }
  // Lô hết hạn đã tách khỏi hàng bán, chờ quản lý hủy (không tính vào tồn bán)
  const expProd = demoProducts.find((p) => !Object.values(PROD).find((x) => x.id === p.id)?.prescription) || demoProducts[0];
  if (expProd) {
    const exp = L.addDays(TODAY, -3);
    add('commerce', 'MaterialLots', stamp({ id: L.uuid(), product_id: expProd.id, lot_no: `L${exp.slice(2, 4)}01-HH`, manufacture_date: L.addDays(exp, -730), expiry_date: exp, quantity_received: 12, quantity_left: 4, hold_reason: 'EXPIRED', hold_at: iso(L.at(L.addDays(exp, 1), '00:05')) }, L.at(L.addDays(exp, -700), '10:00')));
  }

  // ===================== Nhà cung cấp =====================
  const SUP = [
    { key: 'MP', name: 'Công ty TNHH Dược Mỹ phẩm Hoàng Gia', tax_code: '0315678912', contact_name: 'Nguyễn Thu Hằng', phone: '02838123456', address: '125 Nguyễn Thị Minh Khai, Quận 3, TP. Hồ Chí Minh', note: 'Phân phối dược mỹ phẩm La Roche-Posay, Vichy, Cetaphil' },
    { key: 'YT', name: 'Công ty CP Thiết bị Y tế Minh An', tax_code: '0312456789', contact_name: 'Trần Văn Lộc', phone: '02839876543', address: '48 Lý Thường Kiệt, Quận 10, TP. Hồ Chí Minh', note: 'Vật tư tiêu hao: găng tay, bông, kim, khăn' },
    { key: 'SP', name: 'Công ty TNHH Spa Supply Việt Nam', tax_code: '0318765432', contact_name: 'Lê Thị Ngọc', phone: '02837654321', address: '210 Cộng Hòa, Tân Bình, TP. Hồ Chí Minh', note: 'Mặt nạ, dung dịch peel, kem ủ tê' },
  ].map((s, i) => add('commerce', 'Suppliers', stamp({ id: L.uuid(), name: s.name, tax_code: s.tax_code, contact_name: s.contact_name, email: `ncc${i + 1}@${D.EMAIL_DOMAIN}`, phone: s.phone, address: s.address, note: s.note, is_active: true, created_by: MG.id }, L.at(L.addDays(TODAY, -60), '09:00'))));
  const [supMP, supYT, supSP] = SUP;

  const request = ({ items, reason, status, requester, at, ordered, supplier, expected }) => add('commerce', 'InventoryRequests', stamp({
    id: L.uuid(), requester_id: requester.id, type: 'PURCHASE_ORDER', items, reason, status,
    approver_id: status === 'PENDING' ? null : MG.id, decided_at: status === 'PENDING' ? null : iso(L.addMin(at, 90)), decision_note: status === 'PENDING' ? null : 'Đồng ý nhập theo đề xuất',
    ordered_at: ordered ? iso(L.addMin(at, 150)) : null, ordered_by: ordered ? MG.id : null, supplier: ordered ? supplier.name : null, expected_date: ordered ? expected : null,
    received_at: null, received_by: null, receive_note: null,
  }, at, ordered ? L.addMin(at, 150) : at));
  const prodItem = (key, quantity) => ({ product_id: PROD[key].id, name: PROD[key].name, unit: 'sản phẩm', stock: productRow(PROD[key].id)?.stock_quantity ?? null, min_stock: 0, pack_label: null, pack_size: 1, packs: quantity, quantity });
  const matItem = (key, packs) => { const m = MAT[key]; return { product_id: m.id, name: m.name, unit: m.unit, stock: 0, min_stock: m.min_stock, pack_label: m.pack_label, pack_size: m.pack_size, packs, quantity: packs * m.pack_size }; };
  const poItem = (it, type, cost) => ({ product_id: it.product_id, name: it.name, type, unit: it.unit, quantity: it.quantity, unit_cost: cost, received_qty: 0, closed: false });
  const sellKeys = Object.keys(PROD).filter((k) => !PROD[k].prescription);

  // 1. Đề xuất mỹ phẩm của NVBH chờ quản lý duyệt
  if (sellKeys.length >= 2) {
    request({ items: [prodItem(sellKeys[0], 24), prodItem(sellKeys[1], 12)], reason: 'Bán chạy, tồn còn dưới 2 tuần bán. Đề xuất nhập thêm trước đợt khuyến mãi cuối năm', status: 'PENDING', requester: S1, at: L.at(L.addDays(TODAY, -1), '16:20') });
  }
  // 2. Đơn đặt hàng mỹ phẩm đã gửi nhà cung cấp, chờ hàng về (NVBH nhận hàng khi demo)
  if (sellKeys.length >= 3) {
    const at = L.at(L.addDays(TODAY, -3), '10:00');
    const expected = L.addDays(TODAY, 1);
    const items = [prodItem(sellKeys[2], 20), prodItem(sellKeys[0], 12)];
    const r = request({ items, reason: 'Bổ sung hàng bán theo cảnh báo tồn kho', status: 'APPROVED', requester: S1, at, ordered: true, supplier: supMP, expected });
    add('commerce', 'PurchaseOrders', stamp({ id: L.uuid(), code: `PO-${yymmdd(L.addDays(TODAY, -3))}-901`, request_id: r.id, supplier_id: supMP.id, status: 'SENT', items: items.map((it) => poItem(it, 'PRODUCT', Math.round(productRow(it.product_id)?.price * 0.62 / 1000) * 1000 || null)), expected_date: expected, note: 'Giao giờ hành chính, gọi trước 30 phút', created_by: MG.id, email_status: 'SENT' }, L.addMin(at, 150)));
  }
  // 3. Vật tư: đã nhận 1 phần, biên bản lệch chờ quản lý kiểm tra (găng tay khớp => đã nhập kho; bông thiếu + rách bao)
  const stockLot = (m, qty, po, receipt, at, lotNo) => {
    const lot = { id: L.uuid(), lot_no: lotNo, expiry_date: L.addDays(TODAY, L.int(500, 800)), left: qty, at };
    m.lots.push(lot);
    add('commerce', 'MaterialLots', stamp({ id: lot.id, product_id: m.id, lot_no: lot.lot_no, expiry_date: lot.expiry_date, quantity_received: qty, quantity_left: qty, unit_cost: m.price, purchase_request_id: po.request_id, purchase_order_id: po.id, receipt_id: receipt.id, supplier_id: po.supplier_id }, at));
    const prow = productRow(m.id); if (prow) prow.stock_quantity += qty;
  };
  if (MAT.NITRILE && MAT.COTTON) {
    const at = L.at(L.addDays(TODAY, -4), '09:15');
    const items = [matItem('NITRILE', 4), matItem('COTTON', 5)];
    const r = request({ items, reason: 'Vật tư tiêu hao xuống gần mức tối thiểu', status: 'APPROVED', requester: S.K1, at, ordered: true, supplier: supYT, expected: L.addDays(TODAY, -1) });
    const po = add('commerce', 'PurchaseOrders', stamp({ id: L.uuid(), code: `PO-${yymmdd(L.addDays(TODAY, -4))}-901`, request_id: r.id, supplier_id: supYT.id, status: 'PARTIAL', items: items.map((it) => poItem(it, 'MATERIAL', MAT[it.product_id === MAT.NITRILE.id ? 'NITRILE' : 'COTTON'].price)), expected_date: L.addDays(TODAY, -1), note: null, created_by: MG.id, email_status: 'SENT' }, L.addMin(at, 150)));
    const recAt = L.at(TODAY, '09:20');
    const nit = items[0]; const cot = items[1];
    const lines = [
      { product_id: nit.product_id, name: nit.name, type: 'MATERIAL', unit: nit.unit, expected_qty: nit.quantity, delivered_qty: nit.quantity, counted_qty: nit.quantity, defect_qty: 0, condition: 'OK', lot_no: `L${TODAY.slice(2, 4)}${TODAY.slice(5, 7)}-NIT`, manufacture_date: null, expiry_date: L.addDays(TODAY, 700), label_ok: true, registration_ok: true, images: [], note: '', issues: [], problem: '', stocked_qty: nit.quantity },
      { product_id: cot.product_id, name: cot.name, type: 'MATERIAL', unit: cot.unit, expected_qty: cot.quantity, delivered_qty: cot.quantity, counted_qty: cot.quantity - 200, defect_qty: 100, condition: 'DENTED', lot_no: `L${TODAY.slice(2, 4)}${TODAY.slice(5, 7)}-COT`, manufacture_date: null, expiry_date: L.addDays(TODAY, 900), label_ok: true, registration_ok: true, images: [], note: 'Phiếu giao ghi đủ nhưng thiếu 2 gói; 1 gói rách bao bì, bông bị ướt', issues: ['SHORT', 'SLIP_MISMATCH', 'DEFECT'], stocked_qty: 0 },
    ];
    lines[1].problem = `Giao thiếu 200; Phiếu giao ghi ${cot.quantity}, đếm được ${cot.quantity - 200}; 100 lỗi: Móp / vỡ`;
    const receipt = add('commerce', 'GoodsReceipts', stamp({ id: L.uuid(), code: `NH-${yymmdd(TODAY)}-901`, purchase_order_id: po.id, status: 'PENDING_REVIEW', lines, delivery_images: [], note: 'Nhà xe giao lúc 9h, tài xế ký xác nhận thiếu', received_by: S1.id }, recAt));
    stockLot(MAT.NITRILE, nit.quantity, po, receipt, recAt, lines[0].lot_no);
    po.items[0].received_qty = nit.quantity;
  }
  // 4. Đơn đã nhận đủ (lịch sử): mặt nạ
  if (MAT.MASK) {
    const at = L.at(L.addDays(TODAY, -15), '14:00');
    const items = [matItem('MASK', 10)];
    const r = request({ items, reason: 'Nhập mặt nạ cho tháng cao điểm', status: 'APPROVED', requester: MG, at, ordered: true, supplier: supSP, expected: L.addDays(TODAY, -11) });
    const recAt = L.at(L.addDays(TODAY, -11), '10:30');
    const po = add('commerce', 'PurchaseOrders', stamp({ id: L.uuid(), code: `PO-${yymmdd(L.addDays(TODAY, -15))}-901`, request_id: r.id, supplier_id: supSP.id, status: 'RECEIVED', items: items.map((it) => ({ ...poItem(it, 'MATERIAL', MAT.MASK.price), received_qty: it.quantity })), expected_date: L.addDays(TODAY, -11), note: null, created_by: MG.id, email_status: 'SENT', completed_at: iso(recAt) }, L.addMin(at, 150), recAt));
    const lotNo = `L${recAt.toISOString().slice(2, 4)}${recAt.toISOString().slice(5, 7)}-MAS`;
    const receipt = add('commerce', 'GoodsReceipts', stamp({ id: L.uuid(), code: `NH-${yymmdd(L.addDays(TODAY, -11))}-901`, purchase_order_id: po.id, status: 'MATCHED', lines: [{ product_id: MAT.MASK.id, name: MAT.MASK.name, type: 'MATERIAL', unit: MAT.MASK.unit, expected_qty: items[0].quantity, delivered_qty: items[0].quantity, counted_qty: items[0].quantity, defect_qty: 0, condition: 'OK', lot_no: lotNo, manufacture_date: null, expiry_date: L.addDays(TODAY, 600), label_ok: true, registration_ok: true, images: [], note: '', issues: [], problem: '', stocked_qty: items[0].quantity }], delivery_images: [], note: null, received_by: S1.id }, recAt));
    stockLot(MAT.MASK, items[0].quantity, po, receipt, recAt, lotNo);
    P.commerce.InventoryRequests.find((x) => x.id === r.id).received_at = iso(recAt);
  }

  // ===================== Kiểm kho =====================
  // Lô mỹ phẩm còn hàng: lô đang có trong DB + lô mỹ phẩm demo vừa tạo
  const dbLots = q('commerce', `select l.id, l.product_id, l.lot_no, l.expiry_date, l.quantity_left, l.hold_reason, p.name, p.type, s.unit from "MaterialLots" l join "Products" p on p.id = l.product_id left join "MaterialSpecs" s on s.product_id = p.id where l.quantity_left > 0`);
  const nameOf = (id) => productRow(id)?.name;
  const planLots = P.commerce.MaterialLots.filter((l) => l.quantity_left > 0).map((l) => {
    const prod = productRow(l.product_id);
    const m = Object.values(MAT).find((x) => x.id === l.product_id);
    return { id: l.id, product_id: l.product_id, lot_no: l.lot_no, expiry_date: l.expiry_date, quantity_left: l.quantity_left, hold_reason: l.hold_reason || null, name: prod?.name || nameOf(l.product_id), type: prod?.type, unit: m?.unit || null };
  });
  const allLots = [...dbLots, ...planLots].sort((a, b) => String(a.name).localeCompare(String(b.name), 'vi') || String(a.expiry_date).localeCompare(String(b.expiry_date)));
  const line = (l, counted, extra = {}) => ({ product_id: l.product_id, name: l.name, unit: l.unit || null, lot_id: l.id, lot_no: l.lot_no, expiry_date: l.expiry_date, on_hold: Boolean(l.hold_reason), system_qty: l.quantity_left, counted_qty: counted, defect_qty: 0, condition: 'OK', note: '', images: [], extra: false, ...extra });
  const prodLots = allLots.filter((l) => l.type === 'PRODUCT');
  const matLots = allLots.filter((l) => l.type === 'MATERIAL');

  // Phiếu mỹ phẩm tuần trước: 2 NVBH đếm chung, có lệch + 1 hàng móp => chờ quản lý đếm lại & chốt
  if (prodLots.length >= 3 && S2) {
    const day = L.addDays(TODAY, -6);
    const at = L.at(day, '17:10');
    const lines = prodLots.map((l, i) => {
      const by = i % 2 ? S2.id : S1.id;
      if (i === 0) return line(l, Math.max(l.quantity_left - 2, 0), { counted_by: by, note: 'Kệ trưng bày thiếu 2 hộp' });
      if (i === 2) return line(l, l.quantity_left + 1, { counted_by: by, note: 'Thấy thêm 1 hộp trong kho phụ' });
      if (i === 3) return line(l, l.quantity_left, { counted_by: by, defect_qty: 1, condition: 'DENTED', note: '1 hộp móp góc' });
      return line(l, l.quantity_left, { counted_by: by });
    });
    add('commerce', 'StockCounts', stamp({ id: L.uuid(), code: `KK-${yymmdd(day)}-901`, kind: 'PRODUCT', week: isoWeek(day), status: 'PENDING_REVIEW', lines, usage: null, note: 'Đếm chung ca chiều', counted_by: S1.id, counters: [S1.id, S2.id] }, at));
  }
  // Nháp tuần này: 2 NVBH đang đếm dở khoảng nửa số lô (bỏ qua nếu đã có nháp thật trong tuần)
  const week = isoWeek(TODAY);
  let hasDraft = false;
  try { hasDraft = q('commerce', `select id from "StockCountDrafts" where kind = 'PRODUCT' and week = '${week}'`).length > 0; } catch { throw new Error('Chưa có bảng StockCountDrafts: khởi động lại service-commerce bản mới rồi chạy lại'); }
  if (!hasDraft && prodLots.length && S2) {
    const lines = {};
    prodLots.slice(0, Math.ceil(prodLots.length / 2)).forEach((l, i) => {
      lines[l.id] = { counted_qty: l.quantity_left, defect_qty: 0, condition: 'OK', images: [], note: '', counted_by: i % 2 ? S2.id : S1.id, counted_at: iso(L.at(TODAY, i % 2 ? '08:40' : '08:25')) };
    });
    add('commerce', 'StockCountDrafts', stamp({ id: L.uuid(), kind: 'PRODUCT', week, lines, extras: [] }, L.at(TODAY, '08:25'), L.at(TODAY, '08:40')));
  } else if (hasDraft) notes.push('Đã có nháp kiểm kho thật trong tuần này: không tạo nháp demo');

  // Kiểm vật tư tháng này: 2 KTV đếm, bông và găng tay hụt => quản lý xem hao hụt so với định mức
  if (matLots.length && S.K2) {
    const day = L.addDays(TODAY, -1);
    const since = new Date(Date.now() - 30 * 86400000);
    const used = {};
    for (const r of P.commerce.InventoryRequests.filter((x) => x.type === 'MATERIAL_USAGE' && new Date(x.createdAt) >= since)) {
      for (const i of r.items || []) used[i.product_id] = (used[i.product_id] || 0) + Number(i.deducted ?? i.quantity ?? 0);
    }
    let shortN = 0;
    const lines = matLots.map((l, i) => {
      const by = i % 2 ? S.K2.id : S.K1.id;
      const loss = (l.product_id === MAT.COTTON?.id || l.product_id === MAT.NITRILE?.id) && shortN < 2 && l.quantity_left > 20;
      if (loss) { shortN += 1; return line(l, l.quantity_left - (l.product_id === MAT.COTTON?.id ? 18 : 4), { counted_by: by }); }
      return line(l, l.quantity_left, { counted_by: by });
    });
    const ids = [...new Set(matLots.map((l) => l.product_id))];
    const usage = ids.map((id) => { const l = matLots.find((x) => x.product_id === id); return { product_id: id, name: l.name, unit: l.unit, used: used[id] || 0, since: iso(since) }; });
    add('commerce', 'StockCounts', stamp({ id: L.uuid(), code: `KV-${yymmdd(day)}-901`, kind: 'MATERIAL', week: TODAY.slice(0, 7), status: 'PENDING_REVIEW', lines, usage, note: null, counted_by: S.K1.id, counters: [S.K1.id, S.K2.id] }, L.at(day, '17:30')));
  }

  // ===================== Trả hàng =====================
  const takeCustomers = customers.slice(70, 80);
  const completedOrder = (c, daysAgo, deliveredDaysAgo) => {
    const o = onlineOrder(c, L.addDays(TODAY, -daysAgo), { status: 'COMPLETED', vietqr: true, items: [{ key: sellKeys[L.int(0, sellKeys.length - 1)], quantity: 2 }] });
    const row = P.commerce.Orders.find((x) => x.id === o.row.id);
    row.updatedAt = iso(past(L.at(L.addDays(TODAY, -deliveredDaysAgo), '15:30')));
    return { o, row };
  };
  const newReturn = (c, { status, inspect, restock, review, refundRequested, refunded, daysAgo = 4 }) => {
    const { o, row } = completedOrder(c, daysAgo + 3, daysAgo);
    const detail = o.details[0];
    const it = o.items[0];
    const price = PROD[it.key].price;
    const goods = price * it.quantity;
    const share = row.total_amount ? Math.round(row.discount_amount * goods / row.total_amount) : 0;
    const shipping = o.items.length === 1 ? row.shipping_fee : 0;
    const reqAt = L.at(L.addDays(TODAY, -daysAgo + 1), '19:10');
    const approved = L.addMin(reqAt, 150);
    const received = L.at(TODAY, '08:30');
    const r = {
      id: L.uuid(), order_id: row.id, customer_id: c.id, items: [{ name: PROD[it.key].name, price, weight: PROD[it.key].weight, quantity: it.quantity, product_id: PROD[it.key].id, order_detail_id: detail.id }],
      reason: 'DAMAGED', description: 'Hộp bị móp, nắp chai nứt, sản phẩm chảy ra ngoài khi nhận hàng.', images: [], resolution: 'REFUND',
      bank_name: 'Vietcombank', bank_account: `10${L.int(10000000, 99999999)}`, bank_holder: c.name.toUpperCase(),
      refund_amount: goods - share + shipping, refund_goods: goods - share, refund_shipping: shipping, round: 1,
      status, handled_by: S1.id, tracking_code: `G${L.int(1000000, 9999999)}`, ghn_status: 'delivered', approved_at: iso(approved), received_at: iso(received), pickup_fee: 22000,
    };
    let updated = received;
    if (inspect) Object.assign(r, { inspect_result: 'PASS', inspect_note: restock ? 'Hàng còn nguyên, nhập lại kho' : 'Hộp móp, sản phẩm rò rỉ, không bán lại được', inspect_images: [], inspect_restock: restock, inspected_by: S1.id, inspected_at: iso(L.at(TODAY, '09:05')) });
    if (review) Object.assign(r, { review_reasons: ['NOT_RESTOCK'] });
    if (refundRequested) { Object.assign(r, { refund_requested_by: S1.id, refund_requested_at: iso(L.at(TODAY, '09:10')) }); updated = L.at(TODAY, '09:10'); }
    if (refunded) {
      const at = L.at(L.addDays(TODAY, -1), '15:00');
      Object.assign(r, { received_at: iso(L.at(L.addDays(TODAY, -2), '10:00')), inspected_at: iso(L.at(L.addDays(TODAY, -2), '10:30')), reviewed_by: MG.id, reviewed_at: iso(L.at(L.addDays(TODAY, -2), '14:00')), review_note: 'Đã kiểm tra thực tế: hộp móp, rò rỉ, đồng ý hoàn tiền', review_reasons: ['NOT_RESTOCK'], refund_requested_by: S1.id, refund_requested_at: iso(L.at(L.addDays(TODAY, -2), '14:10')), refunded_by: C1.id, refunded_at: iso(at) });
      r.refund_ref = refundPaid({ source: 'RETURN', sourceId: r.id, customerId: c.id, amount: r.refund_amount, at, staffId: C1.id, account: `${r.bank_name} - ${r.bank_account} - ${r.bank_holder}` });
      updated = at;
    }
    add('commerce', 'OrderReturns', stamp(r, reqAt, updated));
  };
  if (sellKeys.length && takeCustomers.length >= 4) {
    newReturn(takeCustomers[0], { status: 'RECEIVED' });                                                          // NVBH kiểm hàng
    newReturn(takeCustomers[1], { status: 'REVIEW', inspect: true, restock: false, review: true });               // quản lý kiểm tra
    newReturn(takeCustomers[2], { status: 'REFUND_PENDING', inspect: true, restock: true, refundRequested: true }); // CSKH chuyển tiền
    newReturn(takeCustomers[3], { status: 'REFUNDED', inspect: true, restock: false, refunded: true, daysAgo: 6 }); // hàng lỗi chờ quản lý xử lý
  }
  // Khách demo: đơn vừa nhận hôm qua => tự tạo yêu cầu trả hàng khi demo
  const demoCustomer = customers[0];
  if (sellKeys.length) completedOrder(demoCustomer, 4, 1);

  // ===================== Thu tiền sau khám: khoản xác nhận tay chờ quản lý đối chiếu =====================
  {
    const cand = P.booking.Invoices.filter((i) => i.breakdown?.total > 0 && i.appointment_id && P.booking.Transactions.some((t) => t.invoice_id === i.id && t.transaction_type === 'INCOME'))
      .sort((a, b) => String(b.breakdown.checked_out_at).localeCompare(String(a.breakdown.checked_out_at)));
    const inv = cand[0];
    if (inv) {
      const tx = P.booking.Transactions.filter((t) => t.invoice_id === inv.id && t.transaction_type === 'INCOME').slice(-1)[0];
      inv.payment_method = 'VIETQR';
      inv.payment_check = { method: 'MANUAL', status: 'WAITING', amount: Number(tx.amount), bank_ref: ref(), code: short6(inv.appointment_id), by: C1.id, at: inv.breakdown.checked_out_at };
    }
  }

  // ===================== Bác sĩ: thêm khách đã tiếp nhận, đang chờ khám =====================
  for (const [i, doc] of [[60, 'D1'], [61, 'D2'], [62, 'D3']]) {
    const c = customers[i];
    if (c) exam(c, c.self, TODAY, L.pick(['ACNE', 'MELASMA', 'BARRIER']), { outcome: 'TODAY_WAITING', preferDoctor: doc });
  }

  // ===================== KTV: luôn có ít nhất 2 buổi liệu trình hôm nay =====================
  {
    const sched = (P.booking.TreatmentSessions || []).filter((s) => s.status === 'SCHEDULED' && s.session_date >= TODAY).sort((a, b) => a.session_date.localeCompare(b.session_date));
    const need = Math.max(0, 2 - sched.filter((s) => s.session_date === TODAY).length);
    for (const s of sched.filter((x) => x.session_date > TODAY).slice(0, need)) s.session_date = TODAY;
  }

  // ===================== Quy tắc an toàn chờ xử lý =====================
  const targets = Object.fromEntries(q('booking', `select id, code, kind, label, keywords, excludes, all_of from "SafetyTargets"`).map((t) => [t.code, t]));
  const sources = Object.fromEntries(q('booking', `select id, label, url from "SafetySources"`).map((s) => [s.id, s]));
  const FLAG_TEXT = { ISOTRETINOIN: 'Đang dùng hoặc vừa ngưng isotretinoin uống', ANTICOAGULANT: 'Đang dùng thuốc chống đông / có rối loạn đông máu' };
  const snapshot = (flag, t, severity, message, srcIds) => ({ flag, target: { code: t.code, kind: t.kind, label: t.label, all_of: t.all_of, excludes: t.excludes, keywords: t.keywords }, message, sources: srcIds.map((id) => sources[id]).filter(Boolean).map((s) => ({ url: s.url, label: s.label })), severity, condition: FLAG_TEXT[flag] });
  const srcFor = (code) => q('booking', `select r.source_ids from "SafetyRules" r join "SafetyTargets" t on t.id = r.target_id where t.code = '${code}' and r.status = 'ACTIVE' limit 1`)[0]?.source_ids || [];
  if (targets.MICRONEEDLING && S.D1) {
    const at = L.at(L.addDays(TODAY, -1), '18:40');
    const msg = 'Đề xuất: khách đang dùng hoặc mới ngưng isotretinoin uống dưới 6 tháng thì hoãn vi kim; bác sĩ đánh giá từng ca.';
    const src = srcFor('MICRONEEDLING').slice(0, 1);
    const rule = add('booking', 'SafetyRules', stamp({ id: L.uuid(), flag: 'ISOTRETINOIN', target_id: targets.MICRONEEDLING.id, severity: 'CAUTION', message: msg, source_ids: src, status: 'PROPOSED', change_type: 'NEW', version: 1, origin: 'DOCTOR', created_by: S.D1.id, review_round: 0, submitted_at: iso(at) }, L.addMin(at, -20), at));
    add('booking', 'SafetyRuleEvents', stamp({ id: L.uuid(), rule_id: rule.id, actor_id: S.D1.id, actor_role: 'DOCTOR', action: 'CREATED', note: null, snapshot: snapshot('ISOTRETINOIN', targets.MICRONEEDLING, 'CAUTION', msg, src) }, L.addMin(at, -20)));
    add('booking', 'SafetyRuleEvents', stamp({ id: L.uuid(), rule_id: rule.id, actor_id: S.D1.id, actor_role: 'DOCTOR', action: 'SUBMITTED', note: 'Bác sĩ gửi đề xuất cho quản lý', snapshot: null }, at));
  }
  if (targets.LASER && S.D2) {
    const at = L.at(L.addDays(TODAY, -2), '10:15');
    const msg = 'Thuốc chống đông có thể làm bầm tím, chảy máu kéo dài sau laser; hỏi bác sĩ kê thuốc trước khi làm, không tự ý ngưng thuốc.';
    const src = srcFor('LASER').slice(0, 1);
    const rule = add('booking', 'SafetyRules', stamp({ id: L.uuid(), flag: 'ANTICOAGULANT', target_id: targets.LASER.id, severity: 'CAUTION', message: msg, source_ids: src, status: 'IN_REVIEW', change_type: 'NEW', version: 1, origin: 'MANAGER', created_by: MG.id, review_round: 1, submitted_at: iso(L.addMin(at, 10)) }, at, L.addMin(at, 10)));
    add('booking', 'SafetyRuleReviews', stamp({ id: L.uuid(), rule_id: rule.id, round: 1, reviewer_id: S.D2.id, verdict: 'PENDING', comment: null, responded_at: null, replaced: false }, L.addMin(at, 10)));
    add('booking', 'SafetyRuleEvents', stamp({ id: L.uuid(), rule_id: rule.id, actor_id: MG.id, actor_role: 'GEN_MANAGER', action: 'CREATED', note: null, snapshot: snapshot('ANTICOAGULANT', targets.LASER, 'CAUTION', msg, src) }, at));
    add('booking', 'SafetyRuleEvents', stamp({ id: L.uuid(), rule_id: rule.id, actor_id: MG.id, actor_role: 'GEN_MANAGER', action: 'SUBMITTED', note: `Vòng 1: gửi ${S.D2.name}`, snapshot: null }, L.addMin(at, 10)));
  }

  // ===================== Tài khoản để demo =====================
  const acc = (label, email) => `${label.padEnd(34)} ${email}`;
  const lines = [
    `Mật khẩu tài khoản demo: ${D.PASSWORD} (tài khoản nhân viên cũ giữ mật khẩu cũ)`, '',
    acc('Khách demo (đơn vừa nhận, tạo trả hàng)', demoCustomer.email),
    acc('NVBH 2 (đếm chung kiểm kho)', `banhang2@${D.EMAIL_DOMAIN}`),
    acc('Bác sĩ 3', `bacsi3@${D.EMAIL_DOMAIN}`), acc('Kỹ thuật viên 2', `ktv2@${D.EMAIL_DOMAIN}`), acc('Chuyên gia 2', `chuyengia2@${D.EMAIL_DOMAIN}`), '',
    'Nhân viên cũ: quanly@gmail.com (quản lý), bacsi1@gmail.com, bacsi2@gmail.com, tuvan1@gmail.com (CSKH), ktv1@gmail.com, banhang1@gmail.com (NVBH), chuyengia1@gmail.com',
    ...notes.map((n) => `Ghi chú: ${n}`),
  ];
  fs.writeFileSync(path.join(__dirname, 'output', `tai-khoan-demo-${ctx.TARGET}.txt`), lines.join('\n'));
};
