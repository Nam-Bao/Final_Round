const { Op } = require('sequelize');
const { Product, ProductDetail, Order, OrderDetail, OrderReturn, InventoryRequest } = require('../models');
const { refundGoodsValue } = require('./return.controller');

// ==========================================
// BÁO CÁO BÁN MỸ PHẨM + CẢNH BÁO HẾT HÀNG cho quản lý
// Doanh thu = đơn đã giao xong (COMPLETED), giá trị hàng sau giảm giá (không tính phí ship – trả cho GHN),
// trừ tiền hoàn của yêu cầu trả hàng đã hoàn tiền. Đơn tại quầy sau khám (có appointment_id) đã nằm trong hoá đơn khám
// bên service-booking nên KHÔNG tính lại ở đây.
// ==========================================
// Ngày theo giờ địa phương của server (VN, UTC+7) — toISOString() là giờ UTC sẽ lệch ngày với đơn buổi tối
const day = (d) => { const x = new Date(d); return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`; };
const LEAD_DAYS = 7;          // thời gian đặt hàng về kho (ngày) => cảnh báo khi tồn < lượng bán trong 7 ngày
const MIN_RETAIL_STOCK = 5;   // tối thiểu với hàng bán chậm
const SALES_WINDOW = 30;

const parseRange = (q) => {
  const to = q.to ? new Date(`${q.to}T23:59:59.999`) : new Date();
  const from = q.from ? new Date(`${q.from}T00:00:00`) : new Date(to.getTime() - 29 * 86400000);
  if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime()) || from > to) throw Object.assign(new Error('Khoảng ngày không hợp lệ'), { status: 400 });
  if (to - from > 400 * 86400000) throw Object.assign(new Error('Tối đa 400 ngày mỗi lần xem'), { status: 400 });
  from.setHours(0, 0, 0, 0);
  return { from, to };
};

// [ADMIN/GEN_MANAGER] GET /reports/sales?from&to
exports.getSalesReport = async (req, res) => {
  try {
    const { from, to } = parseRange(req.query);
    const orders = await Order.findAll({
      // Không tính đơn giao hàng đổi (0đ, khách đã trả ở đơn gốc) để số đơn và sản phẩm bán chạy không bị đếm 2 lần
      where: { status: 'COMPLETED', appointment_id: null, exchange_return_id: null, createdAt: { [Op.between]: [from, to] } },
      include: [{ model: OrderDetail, include: [{ model: Product, attributes: ['id', 'name'] }] }],
    });
    const refunds = await OrderReturn.findAll({
      where: { status: 'REFUNDED', refunded_at: { [Op.between]: [from, to] } },
      include: [{ model: Order, attributes: ['total_amount', 'discount_amount'] }],
    });

    const days = {};
    const bump = (d, key, v) => { const k = day(d); days[k] = days[k] || { online_products: 0, store_products: 0, refunds: 0 }; days[k][key] += v; };
    const top = {};
    let paidByPoints = 0; // phần doanh thu khách trả bằng Điểm GlowSkin (tiền đã thu từ trước, nay mới ghi nhận)
    orders.forEach((o) => {
      const value = Math.max(0, Number(o.total_amount) - Number(o.discount_amount || 0));
      if (o.payment_method === 'POINTS') paidByPoints += value;
      // consultant_id = NVBH tạo đơn hộ (bán tại quầy / đặt hộ); không có = khách tự đặt online
      bump(o.createdAt, o.consultant_id ? 'store_products' : 'online_products', value);
      o.OrderDetails.forEach((d) => {
        const t = top[d.product_id] || (top[d.product_id] = { id: d.product_id, name: d.Product?.name || 'Sản phẩm', quantity: 0, revenue: 0 });
        t.quantity += d.quantity;
        t.revenue += Number(d.price) * d.quantity;
      });
    });
    // Doanh thu mỹ phẩm không gồm phí ship nên chỉ trừ phần tiền hàng, phí ship hoàn cho khách không phải doanh thu bị giảm
    // Tiền hàng đã hoàn (đã tách phần ship); yêu cầu cũ chưa tách thì tính lại theo đơn
    refunds.forEach((r) => bump(r.refunded_at, 'refunds', -(r.refund_goods != null ? Number(r.refund_goods) : refundGoodsValue(r.Order, r.items || []))));
    const series = Object.entries(days).sort(([a], [b]) => a.localeCompare(b)).map(([date, v]) => ({ date, ...v }));
    const totals = ['online_products', 'store_products', 'refunds'].reduce((acc, k) => ({ ...acc, [k]: series.reduce((s, d) => s + d[k], 0) }), {});
    res.status(200).json({
      series, totals: { ...totals, paid_by_points: paidByPoints },
      counts: { orders: orders.length, refunds: refunds.length },
      top_products: Object.values(top).sort((a, b) => b.revenue - a.revenue).slice(0, 10),
    });
  } catch (error) {
    res.status(error.status || 500).json({ message: error.status ? error.message : 'Lỗi server', error: error.message });
  }
};

// [ADMIN/GEN_MANAGER] GET /reports/overview: đơn cần xử lý, mỹ phẩm sắp hết, đề xuất nhập chờ duyệt
exports.getOverview = async (req, res) => {
  try {
    const since = new Date(Date.now() - SALES_WINDOW * 86400000);
    const [pendingOrders, products, sold, pendingPurchase, approvedNotReceived] = await Promise.all([
      Order.count({ where: { status: { [Op.in]: ['UNPAID', 'PAID', 'CONFIRMED', 'PROCESSING'] }, appointment_id: null } }),
      Product.findAll({ where: { type: 'PRODUCT' }, include: [{ model: ProductDetail, attributes: ['is_published'] }], attributes: ['id', 'name', 'stock_quantity'] }),
      OrderDetail.findAll({
        attributes: ['product_id', 'quantity'],
        include: [{ model: Order, attributes: [], where: { status: { [Op.notIn]: ['CANCELLED', 'UNPAID'] }, createdAt: { [Op.gte]: since } } }],
        raw: true,
      }),
      InventoryRequest.count({ where: { type: 'PURCHASE_ORDER', status: 'PENDING' } }),
      InventoryRequest.count({ where: { type: 'PURCHASE_ORDER', status: 'APPROVED', received_at: null } }),
    ]);
    const soldBy = {};
    sold.forEach((s) => { soldBy[s.product_id] = (soldBy[s.product_id] || 0) + Number(s.quantity); });
    const pendingSet = new Set((await InventoryRequest.findAll({ where: { type: 'PURCHASE_ORDER', status: { [Op.in]: ['PENDING', 'APPROVED'] }, received_at: null }, attributes: ['items'], raw: true }))
      .flatMap((r) => (r.items || []).map((i) => i.product_id)));
    // Cảnh báo mỹ phẩm: tồn kho thấp hơn lượng bán dự kiến trong thời gian chờ hàng về (tối thiểu MIN_RETAIL_STOCK)
    const productAlerts = products.map((p) => {
      const avgDaily = (soldBy[p.id] || 0) / SALES_WINDOW;
      const threshold = Math.max(MIN_RETAIL_STOCK, Math.ceil(avgDaily * LEAD_DAYS));
      return {
        id: p.id, name: p.name, stock: p.stock_quantity, sold_30d: soldBy[p.id] || 0, threshold,
        days_left: avgDaily > 0 ? Math.floor(p.stock_quantity / avgDaily) : null,
        on_web: Boolean(p.ProductDetail?.is_published), purchase_pending: pendingSet.has(p.id),
        status: p.stock_quantity <= 0 ? 'OUT' : p.stock_quantity <= threshold ? 'LOW' : 'OK',
        suggested_qty: Math.max(0, threshold * 2 - p.stock_quantity),
      };
    }).filter((p) => p.status !== 'OK').sort((a, b) => a.stock - b.stock);
    res.status(200).json({ data: { pending_orders: pendingOrders, product_alerts: productAlerts, pending_purchase: pendingPurchase, approved_not_received: approvedNotReceived } });
  } catch (error) {
    res.status(500).json({ message: 'Lỗi server', error: error.message });
  }
};


// [ADMIN/GEN_MANAGER] GET /reports/points-orders?from&to — đơn mỹ phẩm khách trả bằng Điểm GlowSkin
exports.getPointsOrders = async (req, res) => {
  try {
    const { from, to } = parseRange(req.query);
    const orders = await Order.findAll({
      where: { payment_method: 'POINTS', createdAt: { [Op.between]: [from, to] } },
      include: [{ model: OrderDetail, include: [{ model: Product, attributes: ['name'] }] }],
      order: [['createdAt', 'DESC']],
    });
    const PICKUP = 'Nhận tại quầy phòng khám GlowSkin';
    res.status(200).json({
      data: orders.map((o) => ({
        id: o.id, created_at: o.createdAt, customer_id: o.customer_id, recipient_name: o.recipient_name, status: o.status,
        channel: o.shipping_address === PICKUP ? 'COUNTER' : o.consultant_id ? 'STAFF_DELIVERY' : 'ONLINE',
        points_used: o.points_used || 0, goods_vnd: Number(o.total_amount), shipping_fee: Number(o.shipping_fee || 0), refund_status: o.refund_status,
        items: o.OrderDetails.map((d) => ({ name: d.Product?.name || 'Sản phẩm', quantity: d.quantity, price: Number(d.price) })),
      })),
    });
  } catch (error) {
    res.status(error.status || 500).json({ message: error.status ? error.message : 'Lỗi server', error: error.message });
  }
};

// ==========================================
// [ADMIN/GEN_MANAGER] GET /reports/returns?from&to — hoàn / trả hàng: lý do, sản phẩm lỗi, hàng thay thế, tiền hoàn và chi phí
// Chi phí phát sinh = ship GHN lấy hàng hoàn + ship GHN giao hàng đổi + phí ship ban đầu đã hoàn cho khách
//                    + giá vốn hàng lỗi không nhập lại kho. Phí GHN gửi trả hàng không đạt do khách trả, không tính.
// Tiền hàng hoàn cho khách là doanh thu giảm (đã trừ ở báo cáo doanh thu), báo riêng.
// ==========================================
const RETURN_REASON_LABEL = { DAMAGED: 'Móp, vỡ, rò rỉ khi vận chuyển', WRONG_ITEM: 'Giao sai sản phẩm / phân loại', DEFECTIVE: 'Sản phẩm lỗi', EXPIRED: 'Hết hạn / không có hạn dùng' };
const UNKNOWN_SUPPLIER = 'Chưa rõ (lô tồn đầu kỳ)';
exports.getReturnsReport = async (req, res) => {
  try {
    const { traceLots } = require('./return.controller');
    const { from, to } = parseRange(req.query);
    const rets = (await OrderReturn.findAll({
      where: { status: { [Op.ne]: 'CANCELLED' }, createdAt: { [Op.between]: [from, to] } },
      include: [{ model: Order, attributes: ['id', 'recipient_name', 'shipping_phone', 'payment_method', 'shipping_fee', 'ghn_fee', 'exchange_return_id'] }],
      order: [['createdAt', 'DESC']],
    })).map((r) => r.get({ plain: true }));
    const exIds = rets.map((r) => r.exchange_order_id).filter(Boolean);
    const exOrders = exIds.length ? await Order.findAll({
      where: { id: exIds }, attributes: ['id', 'status', 'ghn_fee', 'tracking_code'],
      include: [{ model: OrderDetail, attributes: ['product_id', 'quantity', 'price'], include: [{ model: Product, attributes: ['name'] }] }],
    }) : [];
    const exById = Object.fromEntries(exOrders.map((o) => [o.id, o]));
    const { byDetail, unitCost } = await traceLots(rets);

    const num = (v) => (v == null ? null : Number(v));
    const rows = rets.map((r) => {
      const ex = r.exchange_order_id ? exById[r.exchange_order_id] : null;
      const done = ['REFUNDED', 'EXCHANGED', 'REFUND_PENDING'].includes(r.status);
      // Hàng lỗi bỏ đi: đã đổi / hoàn mà không nhập lại kho (yêu cầu bị từ chối thì hàng trả lại khách)
      const goodsLost = done && !(r.restocked || r.inspect_restock === true);
      let defectCost = 0;
      let defectUnknown = false;
      if (goodsLost) {
        for (const i of r.items || []) {
          const c = unitCost(i.order_detail_id);
          if (c == null) defectUnknown = true; else defectCost += c * i.quantity;
        }
      }
      const refunded = r.status === 'REFUNDED';
      const refundShipping = refunded ? Number(r.refund_shipping || 0) : 0;
      const pickupFee = num(r.pickup_fee);
      const exchangeFee = ex ? num(ex.ghn_fee) : 0;
      const unknown = [];
      if (r.tracking_code && pickupFee == null) unknown.push('ship lấy hàng');
      if (ex?.tracking_code && exchangeFee == null) unknown.push('ship giao đổi');
      if (defectUnknown) unknown.push('giá nhập hàng lỗi');
      const cost = (pickupFee || 0) + (exchangeFee || 0) + refundShipping + defectCost;
      return {
        id: r.id, created_at: r.createdAt, order_id: r.order_id, round: r.round || 1, customer: r.Order?.recipient_name, phone: r.Order?.shipping_phone,
        reason: r.reason, reason_label: RETURN_REASON_LABEL[r.reason] || r.reason, resolution: r.resolution, status: r.status,
        items: (r.items || []).map((i) => ({ name: i.name, quantity: i.quantity, price: Number(i.price), lots: (byDetail[i.order_detail_id] || []).map((l) => ({ lot_no: l.lot_no, supplier: l.supplier })) })),
        replacement: ex ? (ex.OrderDetails || []).map((d) => ({ name: d.Product?.name || 'Sản phẩm', quantity: d.quantity })) : [],
        exchange_order_id: r.exchange_order_id, inspect_result: r.inspect_result, restocked: !!(r.restocked || r.inspect_restock), goods_lost: goodsLost,
        refund_goods: refunded ? Number(r.refund_goods ?? r.refund_amount) : 0, refund_shipping: refundShipping,
        refund_pending: r.status === 'REFUND_PENDING' ? Number(r.refund_amount) : 0, refund_by_points: String(r.refund_ref || '').startsWith('POINTS:'),
        pickup_fee: pickupFee, exchange_fee: exchangeFee, defect_cost: defectCost, cost, unknown,
        back_method: r.back_method, back_fee: num(r.back_fee), defect_action: r.defect_action,
      };
    });

    const sum = (k) => rows.reduce((s, r) => s + (Number(r[k]) || 0), 0);
    const totals = {
      returns: rows.length, refund_goods: sum('refund_goods'), refund_shipping: sum('refund_shipping'), refund_pending: sum('refund_pending'),
      pickup_fee: sum('pickup_fee'), exchange_fee: sum('exchange_fee'), defect_cost: sum('defect_cost'), cost: sum('cost'), unknown_rows: rows.filter((r) => r.unknown.length).length,
    };
    const count = (pred) => rows.filter(pred).length;
    const byStatus = {
      refunded: count((r) => r.status === 'REFUNDED'), exchanged: count((r) => r.status === 'EXCHANGED'), rejected: count((r) => r.status === 'REJECTED'),
      open: count((r) => !['REFUNDED', 'EXCHANGED', 'REJECTED'].includes(r.status)), repeat: count((r) => r.round >= 2),
    };
    const byReason = Object.entries(RETURN_REASON_LABEL)
      .map(([k, label]) => ({ reason: k, label, count: count((r) => r.reason === k), cost: rows.filter((r) => r.reason === k).reduce((s, r) => s + r.cost, 0) }))
      .filter((x) => x.count);

    // Theo sản phẩm: số lượng trả / số lượng bán trong kỳ (đơn đã giao xong, không tính đơn giao hàng đổi)
    const sold = await OrderDetail.findAll({
      attributes: ['product_id', 'quantity'],
      include: [{ model: Order, attributes: [], where: { status: 'COMPLETED', exchange_return_id: null, createdAt: { [Op.between]: [from, to] } } }], raw: true,
    });
    const soldQty = {};
    for (const d of sold) soldQty[d.product_id] = (soldQty[d.product_id] || 0) + d.quantity;
    const prod = {};
    for (const r of rets) {
      for (const i of r.items || []) {
        const p = prod[i.product_id] || (prod[i.product_id] = { product_id: i.product_id, name: i.name, returned: 0, defective: 0 });
        p.returned += i.quantity;
        if (r.status !== 'REJECTED') p.defective += i.quantity;
      }
    }
    const byProduct = Object.values(prod)
      .map((p) => ({ ...p, sold: soldQty[p.product_id] || 0, rate: soldQty[p.product_id] ? Math.round((p.defective / soldQty[p.product_id]) * 1000) / 10 : null }))
      .sort((a, b) => b.defective - a.defective);

    // Theo nhà cung cấp / lô: hàng lỗi không bị từ chối, chia theo lô đã xuất
    const sup = {};
    const addSup = (k, qty, lotNo) => {
      sup[k] = sup[k] || { supplier: k, quantity: 0, lots: new Set() };
      sup[k].quantity += qty;
      if (lotNo) sup[k].lots.add(lotNo);
    };
    for (const r of rets) {
      if (r.status === 'REJECTED') continue;
      for (const i of r.items || []) {
        const lots = byDetail[i.order_detail_id] || [];
        const total = lots.reduce((s, l) => s + Number(l.quantity || 0), 0);
        if (!lots.length || !total) { addSup(UNKNOWN_SUPPLIER, i.quantity); continue; }
        for (const l of lots) addSup(l.supplier || UNKNOWN_SUPPLIER, Math.round(((i.quantity * Number(l.quantity || 0)) / total) * 10) / 10, l.lot_no);
      }
    }
    const bySupplier = Object.values(sup).map((s) => ({ ...s, lots: [...s.lots] })).sort((a, b) => b.quantity - a.quantity);
    res.status(200).json({ rows, totals, by_status: byStatus, by_reason: byReason, by_product: byProduct, by_supplier: bySupplier });
  } catch (error) {
    res.status(error.status || 500).json({ message: error.status ? error.message : 'Lỗi server', error: error.message });
  }
};
