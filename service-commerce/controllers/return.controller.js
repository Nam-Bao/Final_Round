const { sequelize, Product, ProductDetail, Order, OrderDetail, OrderReturn, MaterialLot, Supplier } = require('../models');
const { Op } = require('sequelize');
const axios = require('axios');
const { SALE_FIELDS, onlinePrice, activeSalePercent } = require('../utils/pricing');
const pointsLib = require('../utils/points');
const { ghnUrl, shopWarehouse, ghnHeaders } = require('../utils/ghn');
const { sendRefundClaim } = require('../utils/refundClaim');
const { takeStock, putBack } = require('../utils/stockLots');

// Hàng trả còn bán được => nhập lại kho, về đúng lô đã xuất cho đơn bị trả
const restockReturn = async (ret, transaction) => {
  const details = await OrderDetail.findAll({ where: { order_id: ret.order_id }, attributes: ['product_id', 'lot_allocations'], transaction });
  const lotsOf = Object.fromEntries(details.map((d) => [d.product_id, d.lot_allocations]));
  for (const item of ret.items) await putBack(item.product_id, item.quantity, lotsOf[item.product_id], transaction);
};

// ==========================================
// QUY ĐỊNH HOÀN / TRẢ HÀNG (đồng bộ với nội dung hiển thị cho khách ở frontend-client)
// ==========================================
const RETURN_WINDOW_DAYS = 7;          // tính từ lúc đơn chuyển sang "Đã nhận"
const RETURN_REASONS = {
  DAMAGED: 'Hàng bị móp, vỡ, rò rỉ khi vận chuyển',
  WRONG_ITEM: 'Giao sai sản phẩm / sai phân loại',
  DEFECTIVE: 'Sản phẩm lỗi (biến chất, đổi màu, mùi lạ, vòi bơm hỏng)',
  EXPIRED: 'Sản phẩm hết hạn hoặc không có hạn sử dụng',
};
const MAX_IMAGES = 5;
const PACKAGING_WEIGHT = 300; // gram, khớp với đơn giao đi
const PICKUP_KEEP_DAYS = 30;  // hàng không đạt khách chọn đến lấy: giữ tối đa 30 ngày
const RESOLUTIONS = { EXCHANGE: 'Đổi sản phẩm', REFUND: 'Hoàn tiền' };
const SALE_RULE = 'Hàng khuyến mãi không hoàn tiền, nếu lỗi chỉ đổi đúng sản phẩm đó';
// Hàng khuyến mãi lỗi nhưng hết hàng để đổi đúng sản phẩm: đổi sản phẩm tương đương (không vượt giá khách đã trả),
// khách không đồng ý thì hoàn tiền (không có hàng để đổi thì không thể giữ nguyên quy định "chỉ đổi")
const SALE_OUT_OF_STOCK_RULE = 'Hàng khuyến mãi lỗi mà hết hàng để đổi: đổi sản phẩm tương đương (không vượt giá đã trả) hoặc hoàn tiền nếu khách không đồng ý';
// Lý do phải chuyển quản lý kiểm tra thực tế sau khi NVBH kiểm hàng
const REVIEW_REASONS = { NOT_PASS: 'NVBH đánh giá không đạt (nghi lỗi do khách)', NOT_RESTOCK: 'Hàng lỗi không nhập lại kho', REPEAT: 'Hoàn lần 2 trở đi (đơn giao hàng đổi)' };

const isSaleDetail = (detail) => !!detail.is_sale || (detail.Product && Number(detail.price) < Number(detail.Product.price));
const hasSaleItem = (ret) => (ret.items || []).some((i) => i.is_sale);
const bankInfo = (body) => ({
  bank_name: String(body.bank_name || '').trim().slice(0, 100),
  bank_account: String(body.bank_account || '').replace(/\s/g, '').slice(0, 30),
  bank_holder: String(body.bank_holder || '').trim().toUpperCase().slice(0, 100),
});
const bankError = (b) => (!b.bank_name || !b.bank_holder || !/^\d{6,20}$/.test(b.bank_account) ? 'Thông tin nhận hoàn tiền chưa hợp lệ (số tài khoản 6 - 20 chữ số)' : null);
// Ảnh bằng chứng phải là ảnh đã tải lên Cloudinary của hệ thống
const isEvidenceUrl = (url) => typeof url === 'string' && /^https:\/\/res\.cloudinary\.com\/[^\s]+$/.test(url);

const ACTIVE_STATUSES = ['PENDING', 'APPROVED', 'PICKING', 'RECEIVED', 'REVIEW', 'REFUND_PENDING'];
// Đã có 1 yêu cầu ở các trạng thái này thì đơn không được yêu cầu hoàn trả lần nữa
// EXCHANGED (đã đổi hàng): khách đã nhận hàng thay thế, không được gửi thêm yêu cầu cho đơn gốc (hàng đổi lỗi thì trả đơn giao hàng đổi)
const BLOCKING_STATUSES = [...ACTIVE_STATUSES, 'REFUNDED', 'REJECTED', 'EXCHANGED'];

class ReturnError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

// Hàng khuyến mãi trong yêu cầu đang hết hàng (tồn kho < số lượng khách trả) => [tên sản phẩm]. Rỗng: còn đủ hàng để đổi đúng sản phẩm.
const saleShortage = async (ret, transaction) => {
  const sale = (ret.items || []).filter((i) => i.is_sale);
  if (!sale.length) return [];
  const stock = Object.fromEntries((await Product.findAll({ where: { id: sale.map((i) => i.product_id) }, attributes: ['id', 'stock_quantity'], transaction, raw: true }))
    .map((p) => [p.id, Number(p.stock_quantity || 0)]));
  return sale.filter((i) => (stock[i.product_id] || 0) < i.quantity).map((i) => i.name);
};

// Đơn COMPLETED không còn bị sửa gì sau đó, nên updatedAt chính là thời điểm khách nhận hàng
const returnDeadline = (order) => new Date(new Date(order.updatedAt).getTime() + RETURN_WINDOW_DAYS * 24 * 60 * 60 * 1000);

// Kiểm tra đơn có đủ điều kiện hoàn trả không (dùng cho cả API tạo yêu cầu)
const assertOrderReturnable = (order) => {
  if (order.status !== 'COMPLETED') throw new ReturnError('Chỉ đơn đã nhận hàng mới được yêu cầu hoàn trả');
  // Đơn tại quầy (không có vận đơn GHN) đổi trả trực tiếp tại phòng khám
  if (!order.tracking_code) throw new ReturnError('Đơn mua tại quầy vui lòng mang sản phẩm đến phòng khám để được hỗ trợ');
  if (new Date() > returnDeadline(order)) throw new ReturnError(`Đã quá ${RETURN_WINDOW_DAYS} ngày kể từ khi nhận hàng, đơn không còn được hoàn trả`);
};

// ==========================================
// TIỀN HOÀN QUA NHIỀU LẦN ĐỔI / TRẢ
// Đơn giao hàng đổi ghi tiền hàng = giảm giá (khách không trả thêm). Khi khách trả tiếp đơn đổi, tiền hoàn phải truy về
// số tiền khách thực trả ở đơn gốc, không phải 0đ. Phí ship ban đầu chỉ hoàn khi toàn bộ hàng của đơn gốc bị trả.
// ==========================================
const MAX_CHAIN = 10;
const sumItems = (items) => (items || []).reduce((s, i) => s + Number(i.price) * i.quantity, 0);
const parentReturnOf = async (order, transaction) => (order.exchange_return_id
  ? OrderReturn.findByPk(order.exchange_return_id, { transaction })
  : OrderReturn.findOne({ where: { exchange_order_id: order.id }, transaction }));
const orderOf = (id, transaction) => Order.findByPk(id, { transaction });

// Số tiền khách thực trả cho toàn bộ hàng của đơn
const paidGoodsOf = async (order, transaction, depth = 0) => {
  const parent = depth < MAX_CHAIN ? await parentReturnOf(order, transaction) : null;
  if (!parent) return Math.max(0, Number(order.total_amount || 0) - Number(order.discount_amount || 0));
  // Đơn đổi: bằng tiền khách đã trả cho hàng ở yêu cầu trước; đổi sang hàng rẻ hơn thì phần chênh đã cộng điểm, chỉ tính theo tỷ lệ
  const paidForReturned = await goodsRefundOf(await orderOf(parent.order_id, transaction), parent.items, transaction, depth + 1);
  const returnedValue = sumItems(parent.items);
  const ratio = returnedValue > 0 ? Math.min(1, Number(order.total_amount || 0) / returnedValue) : 0;
  return Math.round(paidForReturned * ratio);
};
// Tiền hàng hoàn cho các sản phẩm trả (chia theo tỷ lệ giá trị trong đơn, đã trừ voucher)
const goodsRefundOf = async (order, items, transaction, depth = 0) => {
  const total = Number(order.total_amount || 0);
  if (total <= 0) return 0;
  return Math.round((await paidGoodsOf(order, transaction, depth)) * Math.min(1, sumItems(items) / total));
};
const isFullReturnOf = async (order, items, transaction) => {
  const details = await OrderDetail.findAll({ where: { order_id: order.id }, attributes: ['id', 'quantity'], transaction, raw: true });
  const qty = {};
  for (const i of items || []) qty[i.order_detail_id] = (qty[i.order_detail_id] || 0) + i.quantity;
  return details.length > 0 && details.every((d) => qty[d.id] === d.quantity);
};
// Phí ship ban đầu: hoàn khi trả hết hàng của đơn; đơn đổi thì truy về đơn trước (đơn đổi không thu ship)
const shippingRefundOf = async (order, items, transaction, depth = 0) => {
  if (!(await isFullReturnOf(order, items, transaction))) return 0;
  const parent = depth < MAX_CHAIN ? await parentReturnOf(order, transaction) : null;
  if (!parent) return Number(order.shipping_fee || 0);
  return shippingRefundOf(await orderOf(parent.order_id, transaction), parent.items, transaction, depth + 1);
};
const rootOrderOf = async (order, transaction) => {
  let cur = order;
  for (let i = 0; i < MAX_CHAIN; i += 1) {
    const parent = await parentReturnOf(cur, transaction);
    if (!parent) break;
    cur = await orderOf(parent.order_id, transaction);
  }
  return cur;
};
// Đơn khách trả bằng Điểm GlowSkin (tính theo đơn gốc của chuỗi đổi hàng): hoàn tiền = hoàn điểm
const paidByPoints = (order) => order?.payment_method === 'POINTS';
const calcRefund = async (order, items, transaction) => {
  const parent = await parentReturnOf(order, transaction);
  const goods = await goodsRefundOf(order, items, transaction);
  const shipping = await shippingRefundOf(order, items, transaction);
  return { goods, shipping, total: goods + shipping, parent_return_id: parent?.id || null, round: parent ? (parent.round || 1) + 1 : 1 };
};
// Bản đồng bộ cho báo cáo cũ (đơn thường, không qua đổi hàng)
const refundGoodsValue = (order, items) => {
  const itemsValue = sumItems(items);
  const subtotal = Number(order.total_amount || 0);
  const discountShare = subtotal > 0 ? Math.round(Number(order.discount_amount || 0) * itemsValue / subtotal) : 0;
  return Math.max(0, itemsValue - discountShare);
};
exports.refundGoodsValue = refundGoodsValue;

// Khởi động: gắn đơn đổi với yêu cầu tạo ra nó; tính lại tiền hoàn của yêu cầu đang mở; bổ sung tách tiền hàng / ship cho yêu cầu cũ
exports.recalcOpenReturns = async () => {
  await sequelize.query('UPDATE "Orders" o SET exchange_return_id = r.id FROM "OrderReturns" r WHERE r.exchange_order_id = o.id AND o.exchange_return_id IS NULL');
  const rows = await OrderReturn.findAll({ where: { [Op.or]: [{ status: ACTIVE_STATUSES }, { refund_goods: null }] } });
  let changed = 0;
  for (const r of rows) {
    const order = await Order.findByPk(r.order_id);
    if (!order) continue;
    const c = await calcRefund(order, r.items);
    if (ACTIVE_STATUSES.includes(r.status)) {
      const diff = Number(r.refund_amount) !== c.total || r.parent_return_id !== c.parent_return_id;
      await r.update({ refund_amount: c.total, refund_goods: c.goods, refund_shipping: c.shipping, parent_return_id: c.parent_return_id, round: c.round });
      if (diff) changed += 1;
    } else {
      // Yêu cầu đã đóng: giữ nguyên số tiền đã hoàn, chỉ tách phần ship để báo cáo
      const shipping = Math.min(c.shipping, Number(r.refund_amount || 0));
      await r.update({ refund_goods: Number(r.refund_amount || 0) - shipping, refund_shipping: shipping, parent_return_id: c.parent_return_id, round: c.round });
    }
  }
  return changed;
};

const sendError = (res, error, fallback) => {
  if (error instanceof ReturnError) return res.status(error.status).json({ success: false, message: error.message });
  if (error instanceof pointsLib.PointsError) return res.status(error.status).json({ success: false, message: error.message });
  console.error(fallback, error.response?.data || error.message);
  return res.status(500).json({ success: false, message: fallback });
};

// [PUBLIC] Quy định hoàn trả để frontend hiển thị
exports.getReturnPolicy = (req, res) => {
  res.status(200).json({ data: { window_days: RETURN_WINDOW_DAYS, reasons: RETURN_REASONS, max_images: MAX_IMAGES, resolutions: RESOLUTIONS, sale_rule: SALE_RULE, sale_out_of_stock_rule: SALE_OUT_OF_STOCK_RULE, pickup_keep_days: PICKUP_KEEP_DAYS } });
};

// ==========================================
// KHÁCH HÀNG
// ==========================================

// [CUSTOMER] Gửi yêu cầu hoàn trả cho đơn của chính mình
exports.createReturn = async (req, res) => {
  const customer_id = req.user.id;
  const { order_id, reason, agree } = req.body;
  const description = String(req.body.description || '').trim();
  const resolution = req.body.resolution === 'REFUND' ? 'REFUND' : 'EXCHANGE';
  const bank = resolution === 'REFUND' ? bankInfo(req.body) : { bank_name: null, bank_account: null, bank_holder: null };
  const images = Array.isArray(req.body.images) ? [...new Set(req.body.images)] : [];

  // 1. Kiểm tra hồ sơ (không cần DB)
  if (!order_id) return res.status(400).json({ success: false, message: 'Thiếu mã đơn hàng' });
  if (!RETURN_REASONS[reason]) return res.status(400).json({ success: false, message: 'Lý do hoàn trả không hợp lệ' });
  if (description.length < 20 || description.length > 1000) return res.status(400).json({ success: false, message: 'Mô tả tình trạng sản phẩm cần từ 20 đến 1000 ký tự' });
  if (images.length < 1 || images.length > MAX_IMAGES || !images.every(isEvidenceUrl)) {
    return res.status(400).json({ success: false, message: `Cần 1 - ${MAX_IMAGES} ảnh bằng chứng tải lên từ hệ thống` });
  }
  if (agree !== true) return res.status(400).json({ success: false, message: 'Bạn cần xác nhận đồng ý với quy định hoàn trả' });

  const t = await sequelize.transaction();
  try {
    // 2. Khóa dòng đơn hàng để 2 yêu cầu gửi cùng lúc không cùng lọt qua bước kiểm tra
    const order = await Order.findOne({ where: { id: order_id, customer_id }, transaction: t, lock: t.LOCK.UPDATE });
    if (!order) throw new ReturnError('Không tìm thấy đơn hàng');
    assertOrderReturnable(order);
    const byPoints = paidByPoints(await rootOrderOf(order, t));
    if (resolution === 'REFUND' && !byPoints && bankError(bank)) throw new ReturnError(bankError(bank));
    if (byPoints) Object.assign(bank, { bank_name: null, bank_account: null, bank_holder: null });

    const existed = await OrderReturn.findOne({ where: { order_id, status: BLOCKING_STATUSES }, transaction: t });
    if (existed) throw new ReturnError('Đơn này đã có yêu cầu hoàn trả, mỗi đơn chỉ được yêu cầu một lần');

    // 3. Sản phẩm trả: phải thuộc đơn, số lượng không vượt số đã mua
    const details = await OrderDetail.findAll({ where: { order_id }, include: [{ model: Product, attributes: ['name', 'price'] }], transaction: t });
    const qtyByDetail = {};
    (Array.isArray(req.body.items) ? req.body.items : []).forEach((item) => {
      const quantity = parseInt(item?.quantity, 10) || 0;
      if (item?.order_detail_id && quantity > 0) qtyByDetail[item.order_detail_id] = (qtyByDetail[item.order_detail_id] || 0) + quantity;
    });
    if (Object.keys(qtyByDetail).length === 0) throw new ReturnError('Chọn ít nhất một sản phẩm cần hoàn trả');

    const items = Object.entries(qtyByDetail).map(([detailId, quantity]) => {
      const detail = details.find((d) => d.id === detailId);
      if (!detail) throw new ReturnError('Sản phẩm không thuộc đơn hàng này');
      if (quantity > detail.quantity) throw new ReturnError(`Số lượng trả của ${detail.Product?.name || 'sản phẩm'} vượt số đã mua (${detail.quantity})`);
      return { order_detail_id: detail.id, product_id: detail.product_id, name: detail.Product?.name || 'Sản phẩm', quantity, price: Number(detail.price), weight: detail.weight, is_sale: isSaleDetail(detail) };
    });
    if (resolution === 'REFUND' && items.some((i) => i.is_sale)) {
      throw new ReturnError(`${items.find((i) => i.is_sale).name}: ${SALE_RULE}. Vui lòng chọn "Đổi sản phẩm".`);
    }
    const money = await calcRefund(order, items, t);

    const created = await OrderReturn.create({
      order_id, customer_id, items, reason, description, images, resolution, ...bank,
      refund_amount: money.total, refund_goods: money.goods, refund_shipping: money.shipping, parent_return_id: money.parent_return_id, round: money.round,
    }, { transaction: t });

    await t.commit();
    return res.status(201).json({ success: true, data: created, message: `Đã gửi yêu cầu ${resolution === 'EXCHANGE' ? 'đổi sản phẩm' : 'hoàn tiền'}, nhân viên sẽ phản hồi trong 24 giờ làm việc` });
  } catch (error) {
    await t.rollback();
    return sendError(res, error, 'Không gửi được yêu cầu hoàn trả');
  }
};

// [CUSTOMER] Hủy yêu cầu khi nhân viên chưa duyệt
exports.cancelReturn = async (req, res) => {
  try {
    const [updated] = await OrderReturn.update(
      { status: 'CANCELLED' },
      { where: { id: req.params.id, customer_id: req.user.id, status: 'PENDING' } }
    );
    if (!updated) return res.status(400).json({ success: false, message: 'Chỉ hủy được yêu cầu đang chờ duyệt' });
    return res.status(200).json({ success: true, message: 'Đã hủy yêu cầu hoàn trả' });
  } catch (error) {
    return sendError(res, error, 'Không hủy được yêu cầu');
  }
};

// ==========================================
// NHÂN VIÊN BÁN HÀNG / QUẢN LÝ / CSKH
// ==========================================
const ORDER_ATTRS = ['id', 'recipient_name', 'shipping_phone', 'shipping_address', 'tracking_code', 'payment_method', 'total_amount', 'discount_amount', 'shipping_fee', 'exchange_return_id', 'updatedAt'];
// Đã kiểm tra hàng đạt (và quản lý đã duyệt nếu cần) => được đổi hàng / chốt hoàn tiền
const inspectionOk = (ret) => ret.inspect_result === 'PASS' && (!(ret.review_reasons || []).length || !!ret.reviewed_at);
const decorate = async (rows) => {
  const plain = rows.map((r) => r.get({ plain: true }));
  // Đơn gốc của chuỗi đổi hàng quyết định cách hoàn (tiền / điểm)
  for (const r of plain) {
    const root = r.Order?.exchange_return_id ? await rootOrderOf(await Order.findByPk(r.order_id)) : r.Order;
    r.paid_by_points = paidByPoints(root);
    r.inspection_ok = inspectionOk(r);
  }
  return plain;
};

exports.getReturnsForAdmin = async (req, res) => {
  try {
    const returns = await OrderReturn.findAll({ include: [{ model: Order, attributes: ORDER_ATTRS }], order: [['createdAt', 'DESC']] });
    return res.status(200).json({ success: true, data: await decorate(returns), review_reasons: REVIEW_REASONS });
  } catch (error) {
    return sendError(res, error, 'Lỗi tải danh sách hoàn trả');
  }
};

// [CSKH / quản lý] Danh sách chờ chuyển khoản hoàn tiền hàng trả
exports.getRefundQueue = async (req, res) => {
  try {
    const where = req.query.status === 'DONE' ? { status: 'REFUNDED', refunded_by: { [Op.ne]: null } } : { status: 'REFUND_PENDING' };
    const rows = await OrderReturn.findAll({ where, include: [{ model: Order, attributes: ORDER_ATTRS }], order: [['updatedAt', 'DESC']], limit: 200 });
    return res.status(200).json({ success: true, data: await decorate(rows) });
  } catch (error) {
    return sendError(res, error, 'Lỗi tải danh sách hoàn tiền');
  }
};

// Khóa yêu cầu, kiểm tra trạng thái hiện tại rồi chạy thao tác trong cùng transaction
const withReturn = async (req, res, allowedFrom, action, successMessage) => {
  const t = await sequelize.transaction();
  try {
    const ret = await OrderReturn.findByPk(req.params.id, { transaction: t, lock: t.LOCK.UPDATE });
    if (!ret) throw new ReturnError('Không tìm thấy yêu cầu hoàn trả');
    if (!allowedFrom.includes(ret.status)) throw new ReturnError(`Không thể thao tác khi yêu cầu đang ở trạng thái ${ret.status}`);
    const msg = await action(ret, t);
    await ret.save({ transaction: t });
    await t.commit();
    return res.status(200).json({ success: true, data: ret, message: typeof msg === 'string' ? msg : successMessage });
  } catch (error) {
    await t.rollback();
    return sendError(res, error, error.message || 'Thao tác thất bại');
  }
};

// [SALES] Duyệt yêu cầu (sau khi xem ảnh/mô tả hợp lệ)
const { returnUpdate } = require('../utils/orderMail');
exports.approveReturn = (req, res) => withReturn(req, res, ['PENDING'], async (ret, t) => {
  Object.assign(ret, { status: 'APPROVED', handled_by: req.user.id, approved_at: new Date() });
  t.afterCommit(() => returnUpdate(ret, { status: 'APPROVED' }));
}, 'Đã duyệt yêu cầu, hãy tạo đơn GHN lấy hàng');

// [SALES] Từ chối khi duyệt hồ sơ (hàng còn ở chỗ khách). Hàng đã về kho thì dùng "Kiểm tra hàng" => Không đạt (quản lý kiểm tra lại)
exports.rejectReturn = (req, res) => {
  const reason = String(req.body.reason || '').trim();
  if (reason.length < 10) return res.status(400).json({ success: false, message: 'Nhập lý do từ chối (ít nhất 10 ký tự) để thông báo cho khách' });
  return withReturn(req, res, ['PENDING', 'APPROVED'], async (ret, t) => {
    Object.assign(ret, { status: 'REJECTED', reject_reason: reason, handled_by: req.user.id });
    t.afterCommit(() => returnUpdate(ret, { status: 'REJECTED', reason }));
  }, 'Đã từ chối yêu cầu hoàn trả');
};

// Tách "số nhà, phường, quận, tỉnh" (định dạng địa chỉ lúc khách đặt hàng) thành các phần cho GHN
const splitAddress = (address) => {
  const parts = String(address || '').split(',').map((p) => p.trim()).filter(Boolean);
  if (parts.length < 4) return null;
  const [province, district, ward] = parts.slice(-3).reverse();
  return { street: parts.slice(0, -3).join(', '), ward, district, province };
};
const ghnCreate = async (payload, what) => {
  let ghnRes;
  try {
    ghnRes = await axios.post(ghnUrl('/v2/shipping-order/create'), payload, { headers: ghnHeaders() });
  } catch (error) {
    console.error(`Lỗi tạo đơn GHN ${what}:`, error.response?.data || error.message);
    throw new ReturnError('Lỗi từ GHN: ' + (error.response?.data?.message || 'không kết nối được'));
  }
  if (ghnRes.data?.code !== 200 || !ghnRes.data?.data?.order_code) throw new ReturnError('Lỗi từ GHN: ' + (ghnRes.data?.message || 'không tạo được vận đơn'));
  const fee = Math.round(Number(ghnRes.data.data.total_fee));
  return { code: ghnRes.data.data.order_code, fee: Number.isFinite(fee) ? fee : null };
};
const parcelOf = (ret) => {
  const items = ret.items.map((i) => ({ name: i.name, quantity: i.quantity, price: Math.round(i.price), weight: i.weight || 200 }));
  return { items, value: items.reduce((s, i) => s + i.price * i.quantity, 0), weight: items.reduce((s, i) => s + i.weight * i.quantity, PACKAGING_WEIGHT) };
};

// [SALES] Tạo đơn GHN chiều ngược: lấy hàng tại địa chỉ khách, giao về kho, shop trả phí (lưu phí để báo cáo chi phí)
exports.createReturnPickup = (req, res) => withReturn(req, res, ['APPROVED'], async (ret, t) => {
  const order = await Order.findByPk(ret.order_id, { transaction: t });
  const addr = splitAddress(order.shipping_address);
  if (!addr) throw new ReturnError('Địa chỉ đơn hàng không đủ Phường / Quận / Tỉnh, vui lòng liên hệ khách');
  const warehouse = shopWarehouse(); // kho nhận hàng hoàn (cấu hình trong .env)
  const parcel = parcelOf(ret);
  const ghn = await ghnCreate({
    payment_type_id: 1,               // shop trả phí vận chuyển chiều về (lỗi phía shop / vận chuyển)
    required_note: 'KHONGCHOXEMHANG',
    client_order_code: `RT${ret.id.replace(/-/g, '').slice(0, 18)}`, // gửi lại cùng mã => GHN trả đơn cũ, không tạo trùng
    note: `Lấy hàng hoàn trả đơn #${order.id.slice(0, 8).toUpperCase()}`,
    from_name: order.recipient_name, from_phone: order.shipping_phone, from_address: order.shipping_address,
    from_ward_name: addr.ward, from_district_name: addr.district, from_province_name: addr.province,
    from_ward_code: order.shipping_ward_code, from_district_id: Number(order.shipping_district_id) || undefined,
    to_name: warehouse.name, to_phone: warehouse.phone, to_address: warehouse.address, to_ward_code: warehouse.ward_code, to_district_id: warehouse.district_id,
    cod_amount: 0, insurance_value: Math.min(parcel.value, 5000000), weight: parcel.weight, length: 15, width: 15, height: 10, service_type_id: 2, items: parcel.items,
  }, 'hoàn trả');
  Object.assign(ret, { status: 'PICKING', tracking_code: ghn.code, pickup_fee: ghn.fee, ghn_status: 'ready_to_pick', handled_by: req.user.id });
}, 'Đã tạo đơn GHN lấy hàng hoàn trả');

// [SALES] Hủy đơn GHN lấy hàng (vd. khách hẹn lại) => quay về "Đã duyệt" để tạo lại
exports.cancelReturnPickup = (req, res) => withReturn(req, res, ['PICKING'], async (ret) => {
  try {
    const ghnRes = await axios.post(ghnUrl('/v2/switch-status/cancel'), { order_codes: [ret.tracking_code] }, { headers: ghnHeaders() });
    if (ghnRes.data?.code !== 200) throw new Error(ghnRes.data?.message);
  } catch (error) {
    throw new ReturnError('GHN không cho hủy (có thể shipper đã lấy hàng): ' + (error.response?.data?.message || error.message || ''));
  }
  Object.assign(ret, { status: 'APPROVED', tracking_code: null, pickup_fee: null, ghn_status: 'cancel', handled_by: req.user.id });
}, 'Đã hủy đơn GHN lấy hàng');

// [SALES] Xác nhận kho đã nhận hàng hoàn (dự phòng khi chưa nhận được webhook GHN)
exports.receiveReturn = (req, res) => withReturn(req, res, ['PICKING'], async (ret) => {
  Object.assign(ret, { status: 'RECEIVED', received_at: new Date(), handled_by: req.user.id });
}, 'Đã xác nhận nhận hàng hoàn, hãy kiểm tra sản phẩm');

// [SALES] PUT /admin/:id/inspect { result: PASS|FAIL, note, images, restock, reject_reason }
// NVBH kiểm hàng nhận về (bắt buộc ảnh + nhận xét). Không đạt / hàng lỗi không nhập lại kho / hoàn lần 2 => chờ quản lý kiểm tra thực tế.
exports.inspectReturn = (req, res) => {
  const result = req.body.result === 'FAIL' ? 'FAIL' : req.body.result === 'PASS' ? 'PASS' : null;
  const note = String(req.body.note || '').trim();
  const images = Array.isArray(req.body.images) ? [...new Set(req.body.images)] : [];
  const restock = result === 'PASS' && req.body.restock === true;
  const rejectReason = String(req.body.reject_reason || '').trim();
  if (!result) return res.status(400).json({ success: false, message: 'Chọn kết quả kiểm tra: Đạt hoặc Không đạt' });
  if (note.length < 10) return res.status(400).json({ success: false, message: 'Ghi nhận xét tình trạng hàng nhận về (ít nhất 10 ký tự)' });
  if (images.length < 1 || images.length > MAX_IMAGES || !images.every(isEvidenceUrl)) return res.status(400).json({ success: false, message: `Chụp 1 - ${MAX_IMAGES} ảnh hàng nhận về` });
  if (result === 'FAIL' && rejectReason.length < 10) return res.status(400).json({ success: false, message: 'Không đạt: ghi lý do sẽ báo cho khách (ít nhất 10 ký tự)' });
  return withReturn(req, res, ['RECEIVED'], async (ret) => {
    if (ret.inspect_result) throw new ReturnError('Yêu cầu này đã được kiểm tra hàng');
    const reasons = [];
    if (result === 'FAIL') reasons.push('NOT_PASS');
    if (result === 'PASS' && !restock) reasons.push('NOT_RESTOCK');
    if ((ret.round || 1) >= 2) reasons.push('REPEAT');
    Object.assign(ret, {
      inspect_result: result, inspect_note: note, inspect_images: images, inspect_restock: restock, inspected_by: req.user.id, inspected_at: new Date(),
      review_reasons: reasons, reject_reason: result === 'FAIL' ? rejectReason : null, handled_by: req.user.id, status: reasons.length ? 'REVIEW' : 'RECEIVED',
    });
    return reasons.length ? `Đã ghi kết quả kiểm tra, chờ quản lý kiểm tra thực tế (${reasons.map((r) => REVIEW_REASONS[r]).join('; ')})`
      : 'Hàng đạt, hãy đổi hàng hoặc chốt hoàn tiền cho khách';
  });
};

// [Quản lý] PUT /admin/:id/review { checked, note, result: PASS|FAIL, restock, reject_reason } — kiểm tra thực tế hàng khách trả
exports.reviewReturn = (req, res) => {
  const note = String(req.body.note || '').trim();
  const result = req.body.result === 'FAIL' ? 'FAIL' : req.body.result === 'PASS' ? 'PASS' : null;
  const rejectReason = String(req.body.reject_reason || '').trim();
  if (req.body.checked !== true) return res.status(400).json({ success: false, message: 'Xác nhận đã kiểm tra thực tế hàng khách trả' });
  if (note.length < 10) return res.status(400).json({ success: false, message: 'Ghi nhận xét sau khi kiểm tra (ít nhất 10 ký tự)' });
  if (!result) return res.status(400).json({ success: false, message: 'Chọn kết quả: Đạt hoặc Không đạt' });
  if (result === 'FAIL' && rejectReason.length < 10) return res.status(400).json({ success: false, message: 'Không đạt: ghi lý do báo cho khách (ít nhất 10 ký tự)' });
  return withReturn(req, res, ['REVIEW'], async (ret, t) => {
    if (ret.inspected_by === req.user.id) throw new ReturnError('Người kiểm hàng không tự duyệt kết quả của mình', 403);
    const restock = result === 'PASS' && (typeof req.body.restock === 'boolean' ? req.body.restock : !!ret.inspect_restock);
    Object.assign(ret, { reviewed_by: req.user.id, reviewed_at: new Date(), review_note: note, inspect_result: result, inspect_restock: restock });
    if (result === 'PASS') {
      Object.assign(ret, { status: 'RECEIVED', reject_reason: null });
      return 'Đã xác nhận hàng đạt, NVBH tiếp tục đổi hàng / chốt hoàn tiền';
    }
    Object.assign(ret, { status: 'REJECTED', reject_reason: rejectReason });
    t.afterCommit(() => returnUpdate(ret, { status: 'REJECTED', reason: rejectReason, after_receive: true, keep_days: PICKUP_KEEP_DAYS }));
    return 'Đã từ chối. NVBH liên hệ khách để gửi trả hàng (khách trả phí ship) hoặc hẹn khách đến lấy';
  });
};

const notReady = (ret) => {
  if (!ret.inspect_result) return 'Hãy "Kiểm tra hàng" (ảnh + nhận xét) trước khi đổi hàng / hoàn tiền';
  if (!inspectionOk(ret)) return 'Kết quả kiểm tra hàng đang chờ quản lý duyệt';
  return null;
};

// [SALES] PUT /admin/:id/request-refund — hàng đạt: đơn trả bằng điểm thì hoàn điểm ngay; còn lại chuyển CSKH chuyển khoản
exports.requestRefund = (req, res) => withReturn(req, res, ['RECEIVED'], async (ret, t) => {
  if (ret.resolution !== 'REFUND' && hasSaleItem(ret)) throw new ReturnError(`${SALE_RULE}. Hãy chọn "Đổi hàng"`);
  if (ret.resolution !== 'REFUND') throw new ReturnError('Khách chọn đổi sản phẩm. Hãy chọn "Đổi hàng", hoặc chuyển sang hoàn tiền nếu không còn hàng để đổi');
  const why = notReady(ret);
  if (why) throw new ReturnError(why);
  const order = await Order.findByPk(ret.order_id, { transaction: t });
  if (!(Number(ret.refund_amount) > 0)) throw new ReturnError('Số tiền hoàn bằng 0đ, kiểm tra lại đơn hàng');
  if (ret.inspect_restock) await restockReturn(ret, t);
  Object.assign(ret, { restocked: !!ret.inspect_restock, refund_requested_by: req.user.id, refund_requested_at: new Date(), handled_by: req.user.id });
  if (paidByPoints(await rootOrderOf(order, t))) {
    // Đơn trả bằng điểm: hoàn điểm theo giá trị hàng trả (1:1), không chuyển khoản
    const { value_vnd: valueVnd } = await pointsLib.balance(ret.customer_id);
    const pts = pointsLib.toPointsFloor(ret.refund_amount, valueVnd);
    await pointsLib.credit({ customerId: ret.customer_id, points: pts, type: 'RETURN_REFUND', referenceType: 'RETURN', referenceId: ret.id, note: `Hoàn điểm hàng trả lại đơn #${String(order.id).slice(0, 8).toUpperCase()}`, amountVnd: Number(ret.refund_amount), orderId: order.id });
    Object.assign(ret, { status: 'REFUNDED', refund_ref: `POINTS:${pts}`, refunded_at: new Date(), refunded_by: req.user.id });
    t.afterCommit(() => returnUpdate(ret, { status: 'REFUNDED', points: pts }));
    return `Đã hoàn ${pts} điểm cho khách`;
  }
  if (bankError({ bank_name: ret.bank_name, bank_account: ret.bank_account, bank_holder: ret.bank_holder })) throw new ReturnError('Chưa có tài khoản nhận hoàn hợp lệ của khách');
  ret.status = 'REFUND_PENDING';
  t.afterCommit(() => returnUpdate(ret, { status: 'REFUND_PENDING', amount: Number(ret.refund_amount) }));
  return 'Đã chuyển CSKH chuyển khoản hoàn tiền cho khách';
});

// [CSKH / quản lý] PUT /admin/:id/refund { refund_ref } — đã chuyển khoản hoàn => ghi khoản hoàn để quản lý đối chiếu tiền ra
exports.refundReturn = (req, res) => {
  const refund_ref = String(req.body.refund_ref || '').trim();
  return withReturn(req, res, ['REFUND_PENDING'], async (ret, t) => {
    if (refund_ref.length < 4 || refund_ref.length > 50) throw new ReturnError('Nhập mã giao dịch chuyển khoản hoàn tiền (4 - 50 ký tự)');
    if (ret.refund_requested_by === req.user.id) throw new ReturnError('Người chốt hoàn tiền không tự chuyển khoản; CSKH thực hiện', 403);
    t.afterCommit(() => sendRefundClaim({
      source: 'RETURN', source_id: ret.id, customer_id: ret.customer_id, amount: Number(ret.refund_amount), bank_ref: refund_ref,
      account: `${ret.bank_name} - ${ret.bank_account} - ${ret.bank_holder}`, claimed_by: req.user.id,
    }));
    Object.assign(ret, { status: 'REFUNDED', refund_ref, refunded_at: new Date(), refunded_by: req.user.id, handled_by: req.user.id });
    t.afterCommit(() => returnUpdate(ret, { status: 'REFUNDED', amount: Number(ret.refund_amount), ref: refund_ref }));
  }, 'Đã ghi nhận hoàn tiền, khoản hoàn chờ đối chiếu với giao dịch ngân hàng');
};

// [SALES] PUT /returns/admin/:id/exchange { items?: [{ product_id, quantity }] } — kiểm tra hàng trả đạt => tạo đơn giao hàng đổi 0đ.
// Mặc định đổi đúng sản phẩm, số lượng đã trả. Đổi sang sản phẩm khác (hết hàng) thì tổng giá trị không vượt giá trị hàng trả,
// phần chênh nếu rẻ hơn cộng điểm. Hàng khuyến mãi chỉ đổi đúng sản phẩm đó. Nhập lại kho theo kết quả kiểm tra hàng.
exports.exchangeReturn = (req, res) => withReturn(req, res, ['RECEIVED'], async (ret, t) => {
  if (ret.resolution === 'REFUND') throw new ReturnError('Khách chọn hoàn tiền. Hãy chọn "Chốt hoàn tiền"');
  const why = notReady(ret);
  if (why) throw new ReturnError(why);
  const restock = !!ret.inspect_restock;
  const order = await Order.findByPk(ret.order_id, { transaction: t });
  const returnedValue = sumItems(ret.items);
  const asked = (Array.isArray(req.body.items) && req.body.items.length ? req.body.items : ret.items)
    .map((i) => ({ product_id: i.product_id, quantity: parseInt(i.quantity, 10) || 0 })).filter((i) => i.product_id && i.quantity > 0);
  const want = {};
  for (const i of asked) want[i.product_id] = (want[i.product_id] || 0) + i.quantity;
  if (!Object.keys(want).length) throw new ReturnError('Chọn sản phẩm đổi cho khách');

  // Hàng khuyến mãi: đúng sản phẩm, đúng số lượng đã trả
  const returnedQty = {};
  for (const i of ret.items) returnedQty[i.product_id] = (returnedQty[i.product_id] || 0) + i.quantity;
  if (hasSaleItem(ret)) {
    const same = Object.keys(want).length === Object.keys(returnedQty).length && Object.entries(returnedQty).every(([p, q]) => want[p] === q);
    // Hết hàng khuyến mãi để đổi => cho đổi sản phẩm tương đương, tổng giá trị không vượt giá khách thực trả (kiểm tra ở dưới)
    if (!same && !(await saleShortage(ret, t)).length) throw new ReturnError(`${SALE_RULE}: chỉ đổi đúng sản phẩm và số lượng khách đã trả (sản phẩm còn hàng)`);
  }

  const products = await Product.findAll({ where: { id: Object.keys(want), type: 'PRODUCT' }, include: [{ model: ProductDetail, attributes: SALE_FIELDS }], transaction: t });
  if (products.length !== Object.keys(want).length) throw new ReturnError('Sản phẩm đổi không hợp lệ');
  // Giá trị đổi: cùng sản phẩm tính theo giá khách đã mua, sản phẩm khác tính theo giá bán hiện tại
  const paidPrice = Object.fromEntries(ret.items.map((i) => [i.product_id, Number(i.price)]));
  const lines = products.map((p) => ({ product: p, quantity: want[p.id], price: paidPrice[p.id] ?? onlinePrice(p), is_sale: paidPrice[p.id] != null ? ret.items.find((i) => i.product_id === p.id).is_sale : activeSalePercent(p) !== null }));
  const value = lines.reduce((s, l) => s + l.price * l.quantity, 0);
  if (value > returnedValue) throw new ReturnError(`Giá trị hàng đổi (${value.toLocaleString('vi-VN')}đ) vượt giá trị hàng khách trả (${returnedValue.toLocaleString('vi-VN')}đ)`);

  // Hàng trả còn bán được thì nhập lại kho trước (đổi đúng sản phẩm vẫn dùng được hàng vừa nhập)
  if (restock) await restockReturn(ret, t);
  for (const l of lines) {
    // Xuất lô hết hạn trước bán trước, ghi lại lô đã xuất cho đơn đổi
    l.lots = await takeStock(l.product, l.quantity, t).catch((e) => {
      if (!e.status) throw e;
      throw new ReturnError(`${l.product.name} không đủ hàng còn hạn để đổi. Chọn sản phẩm khác${hasSaleItem(ret) ? '' : ' hoặc chuyển sang hoàn tiền'}`);
    });
  }
  const exchangeOrder = await Order.create({
    customer_id: ret.customer_id, recipient_name: order.recipient_name, shipping_phone: order.shipping_phone, shipping_address: order.shipping_address,
    shipping_district_id: order.shipping_district_id, shipping_ward_code: order.shipping_ward_code, latitude: order.latitude, longitude: order.longitude,
    shipping_fee: 0, total_amount: value, discount_amount: value, // khách không trả thêm, giao hàng không thu hộ
    note: `Đơn đổi hàng cho yêu cầu hoàn trả #${ret.id.slice(0, 8).toUpperCase()} (đơn gốc #${order.id.slice(0, 8).toUpperCase()})`,
    status: 'CONFIRMED', payment_method: 'COD', exchange_return_id: ret.id,
  }, { transaction: t });
  await OrderDetail.bulkCreate(lines.map((l) => ({ order_id: exchangeOrder.id, product_id: l.product.id, quantity: l.quantity, price: l.price, weight: l.product.weight || 200, is_sale: l.is_sale, lot_allocations: l.lots })), { transaction: t });
  // Đổi sang sản phẩm rẻ hơn (kể cả đã thêm sản phẩm bù): phần chênh còn lại cộng thành Điểm GlowSkin, khách không bị thiệt
  let diffPoints = 0;
  if (returnedValue - value > 0) {
    const { value_vnd: valueVnd } = await pointsLib.balance(ret.customer_id);
    diffPoints = pointsLib.toPointsFloor(returnedValue - value, valueVnd);
    await pointsLib.credit({ customerId: ret.customer_id, points: diffPoints, type: 'EXCHANGE_DIFF', referenceType: 'RETURN', referenceId: ret.id, note: `Chênh lệch đổi hàng đơn #${String(order.id).slice(0, 8).toUpperCase()}`, amountVnd: returnedValue - value, orderId: order.id });
  }
  Object.assign(ret, { status: 'EXCHANGED', exchange_order_id: exchangeOrder.id, restocked: restock, handled_by: req.user.id });
  t.afterCommit(() => returnUpdate(ret, { status: 'EXCHANGED', exchange_order_id: exchangeOrder.id, diff_points: diffPoints }));
}, 'Đã tạo đơn giao hàng đổi, hãy đóng gói và tạo vận đơn GHN như đơn thường');

// [SALES] PUT /returns/admin/:id/to-refund { bank_name, bank_account, bank_holder } — không còn hàng để đổi, khách đồng ý nhận tiền
exports.switchToRefund = (req, res) => {
  const bank = bankInfo(req.body);
  return withReturn(req, res, ['PENDING', 'APPROVED', 'PICKING', 'RECEIVED', 'REVIEW'], async (ret, t) => {
    const order = await Order.findByPk(ret.order_id, { transaction: t });
    if (paidByPoints(await rootOrderOf(order, t))) Object.assign(bank, { bank_name: null, bank_account: null, bank_holder: null });
    else if (bankError(bank)) throw new ReturnError(bankError(bank));
    // Hàng khuyến mãi: chỉ chuyển sang hoàn tiền khi hết hàng để đổi (khách không nhận sản phẩm tương đương)
    if (hasSaleItem(ret) && !(await saleShortage(ret, t)).length) throw new ReturnError(`${SALE_RULE}. Sản phẩm còn hàng, hãy đổi đúng sản phẩm`);
    if (ret.resolution === 'REFUND') throw new ReturnError('Yêu cầu này đã là hoàn tiền');
    Object.assign(ret, { resolution: 'REFUND', ...bank, handled_by: req.user.id });
  }, 'Đã chuyển yêu cầu sang hoàn tiền');
};

// [SALES] PUT /admin/:id/send-back { method: SHIP|PICKUP } — hàng không đạt đang ở kho: gửi trả khách (khách trả phí ship khi nhận)
// hoặc hẹn khách đến lấy (giữ tối đa 30 ngày)
exports.sendBack = (req, res) => {
  const method = ['SHIP', 'PICKUP'].includes(req.body.method) ? req.body.method : null;
  if (!method) return res.status(400).json({ success: false, message: 'Chọn cách trả hàng: gửi GHN hoặc khách đến lấy' });
  return withReturn(req, res, ['REJECTED'], async (ret, t) => {
    if (!ret.received_at) throw new ReturnError('Hàng chưa về kho, không cần gửi trả');
    if (ret.back_method && ret.back_status !== 'WAIT_PICKUP') throw new ReturnError('Đã xử lý trả hàng cho khách');
    const order = await Order.findByPk(ret.order_id, { transaction: t });
    if (method === 'PICKUP') {
      Object.assign(ret, { back_method: 'PICKUP', back_status: 'WAIT_PICKUP', back_deadline: new Date(Date.now() + PICKUP_KEEP_DAYS * 86400000), handled_by: req.user.id });
      t.afterCommit(() => returnUpdate(ret, { status: 'SEND_BACK', method: 'PICKUP', keep_days: PICKUP_KEEP_DAYS }));
      return `Đã hẹn khách đến lấy hàng (giữ tối đa ${PICKUP_KEEP_DAYS} ngày)`;
    }
    const warehouse = shopWarehouse();
    const parcel = parcelOf(ret);
    const ghn = await ghnCreate({
      payment_type_id: 2,               // người nhận (khách) trả phí ship: hàng không đạt do lỗi phía khách
      required_note: 'CHOXEMHANGKHONGTHU',
      client_order_code: `RB${ret.id.replace(/-/g, '').slice(0, 18)}`,
      note: `Gửi trả hàng không đạt hoàn trả đơn #${order.id.slice(0, 8).toUpperCase()}`,
      from_name: warehouse.name, from_phone: warehouse.phone, from_address: warehouse.address, from_ward_code: warehouse.ward_code, from_district_id: warehouse.district_id,
      to_name: order.recipient_name, to_phone: order.shipping_phone, to_address: order.shipping_address,
      to_ward_code: order.shipping_ward_code, to_district_id: Number(order.shipping_district_id) || undefined,
      cod_amount: 0, weight: parcel.weight, length: 15, width: 15, height: 10, service_type_id: 2, items: parcel.items,
    }, 'gửi trả khách');
    Object.assign(ret, { back_method: 'SHIP', back_status: 'SHIPPING', back_tracking_code: ghn.code, back_fee: ghn.fee, back_deadline: null, handled_by: req.user.id });
    t.afterCommit(() => returnUpdate(ret, { status: 'SEND_BACK', method: 'SHIP', tracking: ghn.code, fee: ghn.fee }));
    return `Đã tạo vận đơn GHN ${ghn.code} gửi trả khách (khách trả phí ship khi nhận)`;
  });
};

// [SALES] PUT /admin/:id/back-done — khách đã nhận lại hàng (đến lấy, hoặc GHN giao xong khi chưa có webhook)
exports.backDone = (req, res) => withReturn(req, res, ['REJECTED'], async (ret) => {
  if (!['WAIT_PICKUP', 'SHIPPING'].includes(ret.back_status)) throw new ReturnError('Không có hàng đang chờ trả khách');
  Object.assign(ret, { back_status: 'DONE', back_done_at: new Date(), handled_by: req.user.id });
}, 'Đã ghi nhận khách nhận lại hàng');

// [Quản lý] PUT /admin/:id/defect { action: DISPOSED|RETURN_SUPPLIER, note } — xử lý hàng lỗi không nhập lại kho
// (hoặc hàng không đạt khách không đến lấy quá hạn: chỉ được hủy)
exports.handleDefect = (req, res) => {
  const action = ['DISPOSED', 'RETURN_SUPPLIER'].includes(req.body.action) ? req.body.action : null;
  const note = String(req.body.note || '').trim();
  if (!action) return res.status(400).json({ success: false, message: 'Chọn cách xử lý: hủy hàng hoặc trả nhà cung cấp' });
  if (note.length < 10) return res.status(400).json({ success: false, message: 'Ghi rõ cách xử lý (ít nhất 10 ký tự)' });
  return withReturn(req, res, ['REFUND_PENDING', 'REFUNDED', 'EXCHANGED', 'REJECTED'], async (ret) => {
    if (ret.defect_action) throw new ReturnError('Hàng này đã được xử lý');
    if (ret.status === 'REJECTED') {
      if (ret.back_status !== 'WAIT_PICKUP' || !ret.back_deadline || new Date(ret.back_deadline) > new Date()) throw new ReturnError('Chỉ xử lý hàng của khách khi đã quá hạn đến lấy');
      if (action !== 'DISPOSED') throw new ReturnError('Hàng của khách quá hạn chỉ được hủy');
      Object.assign(ret, { back_status: 'DISPOSED' });
    } else if (ret.inspect_restock !== false || ret.inspect_result !== 'PASS') {
      throw new ReturnError('Yêu cầu này không có hàng lỗi chờ xử lý');
    }
    Object.assign(ret, { defect_action: action, defect_note: note, defect_by: req.user.id, defect_at: new Date() });
  }, 'Đã ghi nhận xử lý hàng lỗi');
};

// Lô / nhà cung cấp / giá nhập của hàng trong yêu cầu (truy từ lô đã xuất cho dòng đơn)
const traceLots = async (rets) => {
  const detailIds = [...new Set(rets.flatMap((r) => (r.items || []).map((i) => i.order_detail_id)).filter(Boolean))];
  const details = detailIds.length ? await OrderDetail.findAll({ where: { id: detailIds }, attributes: ['id', 'lot_allocations'], raw: true }) : [];
  const lotIds = [...new Set(details.flatMap((d) => (d.lot_allocations || []).map((a) => a.lot_id)).filter(Boolean))];
  const lots = lotIds.length ? await MaterialLot.findAll({ where: { id: lotIds }, attributes: ['id', 'lot_no', 'expiry_date', 'unit_cost', 'supplier_id'], raw: true }) : [];
  const supIds = [...new Set(lots.map((l) => l.supplier_id).filter(Boolean))];
  const sups = supIds.length ? await Supplier.findAll({ where: { id: supIds }, attributes: ['id', 'name'], raw: true }) : [];
  const lotById = Object.fromEntries(lots.map((l) => [l.id, { ...l, supplier: sups.find((s) => s.id === l.supplier_id)?.name || null }]));
  const byDetail = Object.fromEntries(details.map((d) => [d.id, (d.lot_allocations || []).map((a) => ({ ...lotById[a.lot_id], quantity: a.quantity })).filter((l) => l.id)]));
  // Giá vốn 1 đơn vị: bình quân theo các lô đã xuất (lô tồn đầu kỳ không có giá nhập => null)
  const unitCost = (detailId) => {
    const ls = byDetail[detailId] || [];
    const q = ls.reduce((s, l) => s + (l.unit_cost != null ? Number(l.quantity || 0) : 0), 0);
    return q > 0 ? Math.round(ls.reduce((s, l) => s + (l.unit_cost != null ? Number(l.unit_cost) * Number(l.quantity || 0) : 0), 0) / q) : null;
  };
  return { byDetail, unitCost };
};
exports.traceLots = traceLots;

// [Quản lý] GET /admin/defects — hàng lỗi không nhập lại kho chờ xử lý + hàng không đạt quá hạn khách đến lấy
exports.getDefects = async (req, res) => {
  try {
    const rows = await OrderReturn.findAll({
      where: { defect_action: null, [Op.or]: [
        { status: ['REFUND_PENDING', 'REFUNDED', 'EXCHANGED'], inspect_result: 'PASS', inspect_restock: false },
        { status: 'REJECTED', back_status: 'WAIT_PICKUP' },
      ] },
      include: [{ model: Order, attributes: ORDER_ATTRS }], order: [['updatedAt', 'DESC']],
    });
    const plain = rows.map((r) => r.get({ plain: true }));
    const { byDetail, unitCost } = await traceLots(plain);
    const data = plain.map((r) => ({
      ...r,
      overdue: r.status === 'REJECTED' && r.back_deadline && new Date(r.back_deadline) <= new Date(),
      trace: (r.items || []).map((i) => ({ name: i.name, quantity: i.quantity, lots: byDetail[i.order_detail_id] || [], unit_cost: unitCost(i.order_detail_id) })),
    }));
    return res.status(200).json({ success: true, data });
  } catch (error) {
    return sendError(res, error, 'Lỗi tải danh sách hàng lỗi');
  }
};

// [WEBHOOK GHN] Trả true nếu mã vận đơn là đơn lấy hàng hoàn trả / gửi trả khách (đã xử lý), false nếu không phải
exports.handleReturnWebhook = async (orderCode, status) => {
  const back = await OrderReturn.findOne({ where: { back_tracking_code: orderCode } });
  if (back) {
    if (back.back_status !== 'SHIPPING') return true;
    if (status === 'delivered') await back.update({ back_status: 'DONE', back_done_at: new Date() });
    // Khách không nhận => hàng về lại kho, chờ khách đến lấy
    else if (['returned', 'cancel'].includes(status)) await back.update({ back_status: 'WAIT_PICKUP', back_deadline: new Date(Date.now() + PICKUP_KEEP_DAYS * 86400000) });
    console.log(`✅ [GHN WEBHOOK] Gửi trả hàng ${back.id}: ${status}`);
    return true;
  }
  const ret = await OrderReturn.findOne({ where: { tracking_code: orderCode } });
  if (!ret) return false;
  if (ret.status !== 'PICKING') return true; // đã xử lý xong / sự kiện cũ gửi lại

  const update = { ghn_status: status };
  if (status === 'delivered') Object.assign(update, { status: 'RECEIVED', received_at: new Date() });
  // GHN hủy hoặc không lấy được hàng (trả lại khách) => quay về "Đã duyệt" để NVBH liên hệ khách và tạo lại
  else if (['cancel', 'returned'].includes(status)) Object.assign(update, { status: 'APPROVED', tracking_code: null });

  await OrderReturn.update(update, { where: { id: ret.id, status: 'PICKING' } });
  console.log(`✅ [GHN WEBHOOK] Yêu cầu hoàn trả ${ret.id}: ${status}`);
  return true;
};
