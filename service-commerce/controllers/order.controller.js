const { validateClaimInput, sendRefundClaim } = require('../utils/refundClaim');
const { sequelize, Cart, CartItem, Product, ProductDetail, Order, OrderDetail, UserAddress, Promotion, SavedPromotion, PromotionUsage, OrderReturn } = require('../models');
// Ghi chú nội bộ của yêu cầu hoàn trả không gửi cho khách
const INTERNAL_RETURN_FIELDS = ['inspect_note', 'inspect_images', 'review_reasons', 'review_note', 'reviewed_by', 'inspected_by', 'refund_requested_by', 'refunded_by', 'handled_by', 'pickup_fee', 'defect_action', 'defect_note', 'defect_by', 'defect_at'];
const { handleReturnWebhook } = require('./return.controller');
const { Op } = require('sequelize');
const { evaluatePromotion, redeemPromotion, requireProof } = require('../utils/promotionRules');
const { ghnUrl, shopWarehouse, ghnHeaders } = require('../utils/ghn');
const { SALE_FIELDS, onlinePrice, activeSalePercent } = require('../utils/pricing');
const axios = require('axios');
require('dotenv').config();
const orderMail = require('../utils/orderMail');
const pointsLib = require('../utils/points');
const { takeStock, restoreOrderStock } = require('../utils/stockLots');
// Sau khi bán: mỹ phẩm xuống dưới tồn tối thiểu => tự tạo đề xuất nhập (không chờ, lỗi không ảnh hưởng đơn)
const autoPurchase = (productIds, trigger) => require('./material.controller').autoPurchaseRequests(productIds, trigger).catch((e) => console.warn('[Đề xuất nhập] lỗi:', e.message));
const GATEWAY_URL = process.env.GATEWAY_URL || 'http://localhost:4000';
const code6 = (id) => String(id).replace(/-/g, '').slice(0, 6).toUpperCase();
// Lỗi trả về cho khách / NVBH: lỗi điểm giữ đúng mã lỗi (409 không đủ điểm, 503 không gọi được booking)
const pointsFail = (res, error, fallbackStatus, fallback) => (error instanceof pointsLib.PointsError
  ? res.status(error.status).json({ success: false, message: error.message, ...error.extra })
  : res.status(fallbackStatus).json({ success: false, message: error.message || fallback }));


const DEFAULT_ITEM_WEIGHT = 200; // gram, dùng khi sản phẩm cũ chưa có cân nặng
const PACKAGING_WEIGHT = 300;    // gram, vỏ hộp/thùng carton (khớp với cách tính ở frontend)

// Gọi API tính phí của GHN. Dùng chung cho API báo giá và cho checkout (server tự tính, không tin phí client gửi lên)
const requestGHNFee = async ({ to_district_id, to_ward_code, weight, insurance_value }) => {
  const warehouse = shopWarehouse(); // kho lấy hàng (cấu hình trong .env)
  const payload = {
    from_district_id: warehouse.district_id,
    from_ward_code: warehouse.ward_code,
    service_type_id: 2,
    to_district_id: Number(to_district_id),
    to_ward_code: String(to_ward_code),
    weight: Number(weight) || DEFAULT_ITEM_WEIGHT,
    insurance_value: Number(insurance_value) || 0
  };

  const response = await axios.post(ghnUrl('/v2/shipping-order/fee'), payload, { headers: ghnHeaders() });
  return response.data;
};

exports.getGHNProvince = async (req, res) => {
  try {
    const response = await axios.get(ghnUrl('/master-data/province'), {
      headers: { 'Token': process.env.GHN_TOKEN }
    });
    return res.status(200).json(response.data);
  } catch (error) {
    return res.status(500).json({ success: false, message: 'Lỗi lấy Tỉnh/Thành GHN', details: error.response?.data });
  }
};

exports.getGHNDistrict = async (req, res) => {
  try {
    const { province_id } = req.query;
    const response = await axios.get(ghnUrl('/master-data/district'), {
      headers: { 'Token': process.env.GHN_TOKEN },
      params: { province_id }
    });
    return res.status(200).json(response.data);
  } catch (error) {
    return res.status(500).json({ success: false, message: 'Lỗi lấy Quận/Huyện GHN' });
  }
};

exports.getGHNWard = async (req, res) => {
  try {
    const { district_id } = req.query;
    const response = await axios.get(ghnUrl('/master-data/ward'), {
      headers: { 'Token': process.env.GHN_TOKEN },
      params: { district_id }
    });
    return res.status(200).json(response.data);
  } catch (error) {
    return res.status(500).json({ success: false, message: 'Lỗi lấy Phường/Xã GHN' });
  }
};

exports.calculateGHNFee = async (req, res) => {
  try {
    const { to_district_id, to_ward_code, weight, insurance_value } = req.body;

    // Validate
    if (!to_district_id || !to_ward_code) {
       return res.status(400).json({ success: false, message: 'Thiếu thông tin địa chỉ nhận hàng (to_district_id, to_ward_code)' });
    }

    const data = await requestGHNFee({ to_district_id, to_ward_code, weight, insurance_value });
    return res.status(200).json(data);
  } catch (error) {
    console.error("Lỗi tính phí GHN:", error.response?.data || error.message);
    return res.status(500).json({ success: false, message: 'Lỗi tính phí vận chuyển GHN' });
  }
};

// API 1: Checkout Đơn hàng
exports.checkout = async (req, res) => {
  const customer_id = req.user.id; // Luôn là khách đang đăng nhập, không nhận customer_id từ body
  const {
    recipient_name, shipping_phone, shipping_address,
    // Các trường mới phục vụ GHN (Thêm vào đây)
    // shipping_fee KHÔNG lấy từ client: server tự hỏi GHN ở bên dưới
    shipping_district_id, shipping_ward_code,
    latitude, longitude, note, save_address_to_book, promotion_code, payment_method
  } = req.body;

  if (!customer_id || !recipient_name || !shipping_phone || !shipping_address) {
    return res.status(400).json({ success: false, message: 'Thiếu thông tin giao hàng bắt buộc' });
  }
  if (!shipping_district_id || !shipping_ward_code) {
    return res.status(400).json({ success: false, message: 'Thiếu mã Quận/Huyện hoặc Phường/Xã GHN, vui lòng cập nhật địa chỉ' });
  }

  // Trả bằng Điểm GlowSkin: toàn bộ đơn (giá niêm yết, không áp giá khuyến mãi + phí ship), không dùng kèm voucher
  const usePoints = payment_method === 'POINTS' || req.body.use_points === true;
  const validPaymentMethod = usePoints ? 'POINTS' : ['COD', 'VIETQR_SEPAY'].includes(payment_method) ? payment_method : 'COD';
  if (usePoints && promotion_code) return res.status(400).json({ success: false, message: 'Trả bằng Điểm GlowSkin không dùng kèm mã giảm giá' });

  // Đọc giỏ hàng và tính phí GHN TRƯỚC khi mở transaction, để không giữ khóa DB trong lúc chờ API bên ngoài
  let cart, cartItems, shipping_fee;
  try {
    cart = await Cart.findOne({ where: { customer_id } });
    if (!cart) return res.status(400).json({ success: false, message: 'Không tìm thấy giỏ hàng' });

    cartItems = await CartItem.findAll({
      where: { cart_id: cart.id }, include: [{ model: Product, attributes: ['id', 'price', 'stock_quantity', 'name', 'weight', 'type'], include: [{ model: ProductDetail, attributes: ['is_published', 'is_prescription', ...SALE_FIELDS] }] }]
    });
    if (cartItems.length === 0) return res.status(400).json({ success: false, message: 'Giỏ hàng trống' });
    // Giỏ cũ có thể còn vật tư nội bộ (thêm vào trước khi chặn) => không cho đặt
    // hoặc sản phẩm đã ngừng bán trên web sau khi khách bỏ vào giỏ, hoặc thuốc kê đơn (không bán online)
    const notForSale = cartItems.find(item => !item.Product || item.Product.type !== 'PRODUCT'
      || !item.Product.ProductDetail?.is_published || item.Product.ProductDetail?.is_prescription);
    if (notForSale) return res.status(400).json({ success: false, message: `Sản phẩm ${notForSale.Product?.name || ''} không còn bán, vui lòng xóa khỏi giỏ hàng` });

    const totalWeight = cartItems.reduce(
      (sum, item) => sum + item.quantity * (item.Product.weight || DEFAULT_ITEM_WEIGHT), PACKAGING_WEIGHT
    );
    const feeData = await requestGHNFee({ to_district_id: shipping_district_id, to_ward_code: shipping_ward_code, weight: totalWeight });
    shipping_fee = Number(feeData?.data?.total);
    if (!Number.isFinite(shipping_fee) || shipping_fee < 0) throw new Error('GHN trả về phí không hợp lệ');
  } catch (error) {
    console.error("Lỗi tính phí GHN khi checkout:", error.response?.data || error.message);
    return res.status(502).json({ success: false, message: 'Không tính được phí vận chuyển GHN, vui lòng thử lại sau' });
  }

  // Kiểm tra đủ điểm trước khi giữ hàng (booking trừ điểm lần nữa có khóa, chống tiêu trùng)
  let pointsNeeded = 0;
  if (usePoints) {
    try {
      const { balance, value_vnd: valueVnd } = await pointsLib.balance(customer_id);
      const goods = cartItems.reduce((s, item) => s + Number(item.Product.price) * item.quantity, 0);
      pointsNeeded = pointsLib.toPointsCeil(goods + shipping_fee, valueVnd);
      if (balance < pointsNeeded) return res.status(409).json({ success: false, code: 'NOT_ENOUGH_POINTS', balance, needed: pointsNeeded, message: `Không đủ điểm: cần ${pointsNeeded.toLocaleString('vi-VN')} điểm, bạn đang có ${balance.toLocaleString('vi-VN')} điểm` });
    } catch (error) { return pointsFail(res, error, 503, 'Không kiểm tra được Điểm GlowSkin'); }
  }

  const t = await sequelize.transaction();

  // Lỗi do dữ liệu khách (hết hàng, mã không hợp lệ...) => 400, không phải lỗi máy chủ
  const reject = (msg) => Object.assign(new Error(msg), { status: 400 });
  try {
    let total_amount = 0;
    let voucher_base = 0; // voucher không cộng dồn với khuyến mãi online: chỉ tính trên sản phẩm đang bán giá thường
    const orderDetailsData = [];

    for (const item of cartItems) {
      if (item.Product.stock_quantity < item.quantity) {
        throw reject(`Sản phẩm ${item.Product.name} không đủ số lượng`);
      }
      // Giá online (đã tính khuyến mãi đang chạy) do server tự tính, không tin giá phía trình duyệt.
      // Trả bằng điểm: tính theo giá niêm yết, không áp khuyến mãi => không phải hàng khuyến mãi
      const onSale = !usePoints && activeSalePercent(item.Product) !== null;
      const unitPrice = usePoints ? Number(item.Product.price) : onlinePrice(item.Product);
      total_amount += unitPrice * item.quantity;
      if (!onSale) voucher_base += unitPrice * item.quantity;
      orderDetailsData.push({
        product_id: item.Product.id, quantity: item.quantity, price: unitPrice,
        weight: item.Product.weight || DEFAULT_ITEM_WEIGHT, // để cân nặng gửi GHN lúc tạo vận đơn khớp với lúc báo giá
        is_sale: onSale, // hàng khuyến mãi: không hoàn tiền, lỗi chỉ đổi đúng sản phẩm
        // Trừ tồn kho CÓ ĐIỀU KIỆN (2 khách đặt cùng lúc thì người sau không trừ được, tồn kho không âm),
        // xuất lô hết hạn trước bán trước và ghi lại lô đã xuất
        lot_allocations: await takeStock(item.Product, item.quantity, t).catch((e) => {
          throw e.status ? reject(`${e.message}, vui lòng cập nhật giỏ`) : e;
        }),
      });
    }

    // TÍNH VOUCHER & TĂNG LƯỢT DÙNG
    let discount_amount = 0;
    let promotion_id = null;
    if (promotion_code) {
      // Kiểm tra mã đầy đủ như API /promotions/apply (trước đây checkout bỏ qua hạn dùng, giới hạn lượt, phạm vi áp dụng)
      const promo = await Promotion.findOne({ where: { code: String(promotion_code).toUpperCase(), status: 'ACTIVE' }, transaction: t, lock: t.LOCK.UPDATE });
      const now = new Date();
      if (!promo || promo.visibility === 'INTERNAL') throw reject('Mã giảm giá không tồn tại hoặc đã bị khóa'); // mã nội bộ chỉ nhân viên áp
      if (promo.start_date && now < new Date(promo.start_date)) throw reject('Mã này chưa đến thời gian áp dụng');
      if (promo.end_date && now > new Date(promo.end_date)) throw reject('Mã này đã hết hạn');
      if (promo.usage_limit != null && Number(promo.used_count || 0) >= Number(promo.usage_limit)) throw reject('Mã này đã hết lượt sử dụng');
      if (!['ALL', 'PRODUCT'].includes(promo.applicable_scope)) throw reject('Mã này không áp dụng cho đơn mỹ phẩm');
      if (voucher_base <= 0) throw reject('Mã giảm giá không áp dụng cho sản phẩm đang khuyến mãi');
      if (voucher_base < Number(promo.min_order_value || 0)) throw reject('Giá trị sản phẩm không khuyến mãi chưa đạt mức tối thiểu để dùng mã');

      const isUsed = await PromotionUsage.findOne({ where: { customer_id, promotion_id: promo.id }, transaction: t });
      if (isUsed) throw reject('Bạn đã dùng mã này');

      discount_amount = promo.discount_type === 'PERCENTAGE'
        ? Math.min((voucher_base * Number(promo.discount_value)) / 100, Number(promo.max_discount) || Infinity)
        : Number(promo.discount_value);
      discount_amount = Math.min(discount_amount, voucher_base); // không giảm quá tiền hàng được áp mã

      await Promotion.increment('used_count', { by: 1, where: { id: promo.id }, transaction: t });
      await SavedPromotion.destroy({ where: { customer_id, promotion_id: promo.id }, transaction: t });
      await PromotionUsage.create({ customer_id, promotion_id: promo.id, channel: 'ONLINE', discount_amount }, { transaction: t });
      promotion_id = promo.id;
    }

    // LƯU ĐỊA CHỈ: Bao gồm cả tọa độ thật
    if (save_address_to_book) {
      await UserAddress.create({
        customer_id, recipient_name, phone: shipping_phone, address: shipping_address, latitude, longitude,
        shipping_district_id, shipping_ward_code // lưu kèm mã GHN để lần sau tính phí được
      }, { transaction: t });
    }

    // TẠO ORDER: Kèm phương thức thanh toán, mã vùng và phí vận chuyển (NEW)
    const newOrder = await Order.create({
      customer_id, recipient_name, shipping_phone, shipping_address,
      shipping_district_id, shipping_ward_code, shipping_fee, // TRƯỜNG DỮ LIỆU GHN MỚI
      latitude, longitude, note, total_amount, discount_amount, promotion_id,
      // Trả bằng điểm = đã thanh toán, chờ NVBH duyệt như đơn chuyển khoản đã nhận tiền
      status: usePoints ? 'PAID' : 'UNPAID', payment_method: validPaymentMethod, points_used: usePoints ? pointsNeeded : null,
    }, { transaction: t });

    const detailsWithOrderId = orderDetailsData.map(d => ({ ...d, order_id: newOrder.id }));
    await OrderDetail.bulkCreate(detailsWithOrderId, { transaction: t });
    await CartItem.destroy({ where: { cart_id: cart.id }, transaction: t });

    // Trừ điểm ngay trước khi chốt đơn: không đủ / lỗi => hủy cả đơn (giữ hàng, giỏ hàng như cũ)
    if (usePoints) await pointsLib.spend({ customerId: customer_id, points: pointsNeeded, orderId: newOrder.id, note: `Mua mỹ phẩm đơn #${code6(newOrder.id)}` });
    try {
      await t.commit();
    } catch (error) {
      // Đã trừ điểm mà không lưu được đơn => hoàn lại điểm
      if (usePoints) pointsLib.credit({ customerId: customer_id, points: pointsNeeded, type: 'ORDER_REFUND', referenceId: newOrder.id, note: 'Đặt hàng lỗi, hoàn điểm' }).catch(() => {});
      throw error;
    }
    if (validPaymentMethod !== 'VIETQR_SEPAY') orderMail.orderPlaced(newOrder.id).catch(() => {});
    autoPurchase(orderDetailsData.map((d) => d.product_id), `đơn #${code6(newOrder.id)}`);
    return res.status(201).json({ success: true, data: newOrder });

  } catch (error) {
    if (!t.finished) await t.rollback();
    return pointsFail(res, error, error.status || 500, 'Lỗi thanh toán');
  }
};

// THÊM MỚI: API Lấy sổ địa chỉ (Nhớ gắn vào routes/order.route.js: router.get('/addresses', orderController.getUserAddresses))
// Các trường khách được phép tự ghi vào sổ địa chỉ (không cho ghi đè customer_id, id...)
const ADDRESS_FIELDS = ['recipient_name', 'phone', 'address', 'shipping_district_id', 'shipping_ward_code', 'latitude', 'longitude', 'is_default'];
const pickAddressFields = (body) =>
  Object.fromEntries(ADDRESS_FIELDS.filter((k) => body[k] !== undefined).map((k) => [k, body[k]]));

exports.getUserAddresses = async (req, res) => {
  const customer_id = req.user.id; // chỉ xem sổ địa chỉ của chính mình
  try {
    const addresses = await UserAddress.findAll({
      where: { customer_id }, order: [['is_default', 'DESC'], ['createdAt', 'DESC']]
    });
    return res.status(200).json({ success: true, data: addresses });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

exports.addUserAddress = async (req, res) => {
  try {
    const newAddress = await UserAddress.create({ ...pickAddressFields(req.body), customer_id: req.user.id });
    return res.status(201).json({ success: true, data: newAddress });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

exports.updateUserAddress = async (req, res) => {
  try {
    const address = await UserAddress.findOne({ where: { id: req.params.id, customer_id: req.user.id } });
    if (!address) return res.status(404).json({ success: false, message: 'Không tìm thấy địa chỉ' });

    await address.update(pickAddressFields(req.body));
    return res.status(200).json({ success: true, data: address });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

// [SALE/ADMIN] Lấy toàn bộ danh sách đơn hàng
exports.getAllOrdersForAdmin = async (req, res) => {
  try {
    const orders = await Order.findAll({
      include: [
        {
          model: OrderDetail,
          include: [{ model: Product, attributes: ['id', 'name', 'price', 'image_url'] }]
        },
        { model: OrderReturn, attributes: ['id', 'status'] }
      ],
      order: [['createdAt', 'ASC']]
    });
    return res.status(200).json({ success: true, data: orders });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

// Luồng trạng thái hợp lệ khi NVBH bấm cập nhật (CANCELLED không nằm ở đây: dùng API /cancel)
// Chờ duyệt (COD) / Đã thanh toán (chuyển khoản) -> Đã duyệt -> Đang đóng gói -> Đang giao (tạo vận đơn GHN) -> Hoàn thành
const ORDER_TRANSITIONS = {
  UNPAID: ['CONFIRMED'],    // COD: NVBH kiểm tra & duyệt (đơn chuyển khoản chưa trả tiền bị chặn thêm ở dưới)
  PAID: ['CONFIRMED'],      // Chuyển khoản đã nhận tiền (SePay) -> NVBH duyệt
  CONFIRMED: ['PROCESSING'], // Bắt đầu đóng gói
  PROCESSING: ['SHIPPING'], // Đóng gói xong -> tạo vận đơn GHN để shipper đến lấy
  SHIPPING: ['COMPLETED'],
};
// Thứ tự để webhook GHN chỉ được đẩy đơn TIẾN lên, không kéo lùi (vd. "ready_to_pick" đến sau khi đã SHIPPING)
const ORDER_PROGRESS = ['UNPAID', 'PAID', 'CONFIRMED', 'PROCESSING', 'SHIPPING', 'COMPLETED'];

// [SALE/ADMIN] Cập nhật trạng thái đơn (Duyệt, Đang giao, Hoàn thành)
exports.updateOrderStatus = async (req, res) => {
  try {
    const { status } = req.body;
    const order = await Order.findByPk(req.params.id, {
      include: [{ model: OrderDetail, include: [{ model: Product }] }]
    });

    if (!order) return res.status(404).json({ success: false, message: 'Không tìm thấy đơn hàng' });

    // Chỉ cho chuyển trạng thái theo đúng luồng. Hủy đơn phải đi qua API /cancel (để hoàn kho, hủy vận đơn GHN).
    const allowedNext = ORDER_TRANSITIONS[order.status] || [];
    if (!allowedNext.includes(status)) {
      return res.status(400).json({ success: false, message: `Không thể chuyển đơn từ ${order.status} sang ${status}` });
    }
    // Đơn chuyển khoản chưa nhận được tiền thì chưa được giao
    if (status === 'CONFIRMED' && order.payment_method === 'VIETQR_SEPAY' && order.status !== 'PAID') {
      return res.status(400).json({ success: false, message: 'Đơn chuyển khoản chưa nhận được thanh toán, chưa thể duyệt' });
    }

    // Đóng gói xong => lúc này mới tạo vận đơn trên GHN để shipper đến lấy
    if (status === 'SHIPPING' && !order.tracking_code) {

      const warehouse = shopWarehouse(); // kho gửi hàng (cấu hình trong .env)

      const items = order.OrderDetails.map(detail => ({
        name: detail.Product?.name || 'Sản phẩm GlowSkin',
        quantity: detail.quantity,
        price: Number(detail.price),
        weight: detail.weight || 200 // Sử dụng trọng lượng có trong OrderDetail
      }));

      // Bổ sung các thông số để truyền vào Payload GHN
      // Cùng cách tính với lúc báo phí cho khách (có cả bao bì) để phí GHN thu shop khớp phí khách đã trả
      const totalWeight = items.reduce((sum, item) => sum + (item.weight * item.quantity), PACKAGING_WEIGHT);
      let codAmount = 0;
      // Chỉ thu hộ nếu phương thức thanh toán là COD (Tiền mặt)
      if (order.payment_method === 'COD') {
        codAmount = Number(order.total_amount) - Number(order.discount_amount) + Number(order.shipping_fee || 0);
      }
      const ghnPayload = {
        from_name: warehouse.name,
        from_phone: warehouse.phone,
        from_address: warehouse.address,
        from_ward_code: warehouse.ward_code,
        from_district_id: warehouse.district_id,
        // 1 = shop trả phí GHN. Khách đã trả phí ship cho phòng khám (chuyển khoản, hoặc gộp trong tiền thu hộ COD),
        // để 2 (người nhận trả) thì shipper thu phí ship của khách lần nữa
        payment_type_id: 1,
        note: order.note || "Giao hàng trong giờ hành chính",
        required_note: "CHOXEMHANGKHONGTHU",
        to_name: order.recipient_name,
        to_phone: order.shipping_phone,
        to_address: order.shipping_address, // Nội dung text
        to_ward_code: order.shipping_ward_code, // Giá trị lưu từ database (chuẩn hóa GHN)
        to_district_id: Number(order.shipping_district_id), // Giá trị lưu từ database
        weight: totalWeight,
        length: 15, width: 15, height: 10,
        service_type_id: 2,
        cod_amount: codAmount,
        items: items
      };

      try {
        const ghnRes = await axios.post(ghnUrl('/v2/shipping-order/create'), ghnPayload, { headers: ghnHeaders() });

        if (ghnRes.data && ghnRes.data.code === 200) {
          const trackingCode = ghnRes.data.data.order_code;
          // Phí GHN thu shop (để báo cáo chi phí giao hàng, nhất là đơn giao hàng đổi)
          const ghnFee = Math.round(Number(ghnRes.data.data.total_fee));
          await order.update({ status, tracking_code: trackingCode, ghn_fee: Number.isFinite(ghnFee) ? ghnFee : null });
          orderMail.orderShipping(order);

          return res.status(200).json({
            success: true, data: order,
            message: `Tạo đơn GHN thành công! Mã vận đơn: ${trackingCode}`
          });
        }
        // GHN trả về nhưng không thành công => KHÔNG đổi trạng thái (đơn chưa có mã vận đơn thì không được "Đang giao")
        return res.status(400).json({ success: false, message: 'Lỗi từ GHN: ' + (ghnRes.data?.message || 'Không tạo được vận đơn') });
      } catch (ghnError) {
        console.error("Lỗi đẩy đơn GHN:", ghnError.response?.data || ghnError.message);
        return res.status(400).json({
          success: false,
          message: 'Lỗi từ GHN: ' + (ghnError.response?.data?.message || 'Sai thông tin địa chỉ/cấu hình')
        });
      }
    }

    await order.update({ status });
    return res.status(200).json({ success: true, data: order, message: 'Cập nhật trạng thái thành công' });

  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

// Số tiền khách phải trả cho đơn
const orderPayable = (order) => Number(order.total_amount) - Number(order.discount_amount) + Number(order.shipping_fee || 0);
// Đơn chuyển khoản đã nhận tiền mà bị hủy => vào danh sách chờ hoàn tiền. Đơn trả bằng điểm => hoàn điểm ngay (refund_status POINTS)
const refundFields = (order) => (order.payment_method === 'POINTS'
  ? { refund_status: 'POINTS', refund_amount: orderPayable(order), refunded_at: new Date() }
  : order.payment_method === 'VIETQR_SEPAY' && order.status !== 'UNPAID'
    ? { refund_status: 'PENDING', refund_amount: orderPayable(order) } : {});
// Hoàn lại điểm của đơn trả bằng điểm bị hủy (gọi trước khi chốt hủy: booking lỗi => không hủy, thử lại sau)
const refundOrderPoints = (order, reason) => (order.payment_method === 'POINTS' && order.points_used > 0
  ? pointsLib.credit({ customerId: order.customer_id, points: order.points_used, type: 'ORDER_REFUND', referenceType: 'ORDER', referenceId: order.id, note: `Hủy đơn #${code6(order.id)}: ${reason || ''}`.slice(0, 500), amountVnd: orderPayable(order), orderId: order.id })
  : Promise.resolve(null));
// Khách tự hủy được khi đơn giao hàng chưa tạo vận đơn GHN
const CUSTOMER_CANCELLABLE = ['UNPAID', 'PAID', 'CONFIRMED', 'PROCESSING'];

const CANCELLABLE_ORDER_STATUSES = ['UNPAID', 'PAID', 'CONFIRMED', 'PROCESSING', 'SHIPPING'];

// Cộng lại tồn kho cho các dòng của đơn bị hủy/hoàn: trả về đúng lô đã xuất
const restoreStock = (orderDetails, transaction) => restoreOrderStock(orderDetails, transaction);

// [SALE/ADMIN] Hủy đơn hàng và Hoàn lại tồn kho
// Bên yêu cầu hủy quyết định voucher: lỗi không phải của khách thì khách được trả lại lượt
exports.cancelOrder = async (req, res) => {
  const initiator = req.body.initiator;
  const reason = String(req.body.reason || '').trim().slice(0, 500);
  if (!['CUSTOMER', 'CLINIC'].includes(initiator)) return res.status(400).json({ success: false, message: 'Chọn bên yêu cầu hủy: khách hàng hay phòng khám' });
  if (reason.length < 10) return res.status(400).json({ success: false, message: 'Nhập lý do hủy (ít nhất 10 ký tự)' });
  const t = await sequelize.transaction();
  try {
    const order = await Order.findByPk(req.params.id, {
      include: [{ model: OrderDetail }]
    });

    if (!order) throw new Error('Không tìm thấy đơn hàng');
    // Đơn đã giao xong/đang đổi trả thì không hủy (trước đây hủy được cả đơn COMPLETED => kho bị cộng sai)
    if (!CANCELLABLE_ORDER_STATUSES.includes(order.status)) throw new Error(`Không thể hủy đơn ở trạng thái ${order.status}`);
    // Đơn chuyển khoản đã nhận tiền => sau khi hủy phải hoàn tiền tay cho khách
    const needsRefund = order.payment_method === 'VIETQR_SEPAY' && order.status !== 'UNPAID'; // trả bằng điểm: hoàn điểm tự động, không chờ chuyển khoản

    // NẾU ĐƠN HÀNG ĐÃ BẮN SANG GHN (CÓ MÃ VẬN ĐƠN), HỦY BÊN GHN TRƯỚC
    if (order.tracking_code) {
      const ghnCancelPayload = {
         order_codes: [order.tracking_code]
      };

      try {
         const ghnCancelRes = await axios.post(ghnUrl('/v2/switch-status/cancel'), ghnCancelPayload, { headers: ghnHeaders() });

         if (ghnCancelRes.data && ghnCancelRes.data.code === 200) {
            console.log(`Đã hủy thành công mã vận đơn ${order.tracking_code} trên GHN`);
         } else {
            throw new Error(ghnCancelRes.data?.message || 'Hệ thống GHN từ chối hủy đơn này (Có thể do đơn đang giao).');
         }
      } catch (ghnError) {
         console.error("Lỗi khi hủy đơn trên GHN:", ghnError.response?.data || ghnError.message);
         throw new Error(`Không thể hủy trên GHN: ${ghnError.response?.data?.message || 'Lỗi kết nối ĐVVC GHN'}`);
      }
    }

    // Nếu thao tác hủy qua GHN êm xuôi -> Hủy trạng thái ở CSDL GlowSkin
    await order.update({
      status: 'CANCELLED', cancel_initiator: initiator, cancel_reason: reason, cancelled_by: req.user.id, cancelled_at: new Date(), ...refundFields(order),
    }, { transaction: t });
    await restoreStock(order.OrderDetails, t);
    if (initiator === 'CLINIC') await releaseVoucher(order, t);
    await refundOrderPoints(order, reason);

    await t.commit();
    orderMail.orderCancelled(order, { initiator, reason, refundPending: needsRefund, voucherReturned: initiator === 'CLINIC', pointsRefunded: order.payment_method === 'POINTS' ? order.points_used : 0 });
    return res.status(200).json({
      success: true,
      needs_refund: needsRefund,
      message: 'Đã hủy đơn hàng (và đồng bộ GHN nếu có) thành công!' + (needsRefund ? ' Đơn đã thanh toán chuyển khoản: cần hoàn tiền cho khách.' : '')
    });
  } catch (error) {
    await t.rollback();
    return res.status(500).json({ success: false, message: error.message });
  }
};

// ==========================================
// [WEBHOOK] ĐÓN DỮ LIỆU TỰ ĐỘNG TỪ GHN
// ==========================================
exports.ghnWebhook = async (req, res) => {
  try {
    const payload = req.body;
    console.log('📦 [GHN WEBHOOK] Nhận dữ liệu:', payload);

    const { OrderCode, Status } = payload;
    if (!OrderCode || !Status) {
      return res.status(400).json({ message: 'Thiếu thông tin vận đơn' });
    }

    // Vận đơn lấy hàng hoàn trả (khách -> kho) có luồng riêng
    if (await handleReturnWebhook(OrderCode, Status)) {
      return res.status(200).json({ success: true, message: 'Đã cập nhật yêu cầu hoàn trả' });
    }

    const order = await Order.findOne({ where: { tracking_code: OrderCode }, include: [{ model: OrderDetail }] });
    if (!order) {
      console.log(`⚠️ [GHN WEBHOOK] Không tìm thấy đơn hàng cho mã vận đơn: ${OrderCode}`);
      return res.status(200).json({ message: 'Bỏ qua, không phải đơn của hệ thống này' });
    }
    // Đơn đã kết thúc thì bỏ qua (GHN có thể gửi lại sự kiện cũ, không được kéo đơn lùi trạng thái)
    if (['CANCELLED', 'COMPLETED'].includes(order.status)) {
      return res.status(200).json({ success: true, message: 'Đơn đã kết thúc, bỏ qua' });
    }

    let newStatus = order.status;

    // Vận đơn GHN chỉ được tạo khi đơn đã "Đang giao" => ready_to_pick/picking không đổi gì
    // (trước đây map về PROCESSING nên vừa tạo vận đơn xong đơn bị kéo lùi về "Đang chuẩn bị")
    if (['picked', 'storing', 'transporting', 'sorting', 'delivering'].includes(Status)) newStatus = 'SHIPPING';
    else if (['delivered'].includes(Status)) newStatus = 'COMPLETED';
    else if (['cancel', 'returned'].includes(Status)) newStatus = 'CANCELLED';

    // Chỉ cho đi tiến (CANCELLED là ngoại lệ, xử lý riêng ở dưới)
    if (newStatus !== 'CANCELLED' && ORDER_PROGRESS.indexOf(newStatus) < ORDER_PROGRESS.indexOf(order.status)) {
      newStatus = order.status;
    }

    if (newStatus !== order.status) {
      if (newStatus === 'CANCELLED') {
        // Hàng bị hủy/hoàn về kho => cộng lại tồn kho (trước đây chỉ đổi trạng thái, kho bị thiếu)
        // GHN hủy trước khi lấy hàng: không phải lỗi của khách => trả lượt voucher.
        // GHN hoàn hàng: chưa biết khách không nhận hay lỗi vận chuyển => đơn có voucher chờ nhân viên xác định
        const carrierCancelled = Status === 'cancel';
        await sequelize.transaction(async (t) => {
          await order.update({
            status: newStatus, cancelled_at: new Date(), ...refundFields(order),
            cancel_initiator: carrierCancelled ? 'CARRIER' : null,
            cancel_reason: carrierCancelled ? 'Đơn vị vận chuyển hủy vận đơn' : 'Đơn vị vận chuyển hoàn hàng về kho',
            cancel_review: !carrierCancelled && order.promotion_id ? 'PENDING' : null,
          }, { transaction: t });
          await restoreStock(order.OrderDetails, t);
          if (carrierCancelled) await releaseVoucher(order, t);
          await refundOrderPoints(order, order.cancel_reason);
        });
        orderMail.orderCancelled(order, { initiator: carrierCancelled ? 'CARRIER' : null, reason: order.cancel_reason, refundPending: order.refund_status === 'PENDING', voucherReturned: carrierCancelled, pointsRefunded: order.payment_method === 'POINTS' ? order.points_used : 0 });
      } else {
        await order.update({ status: newStatus });
      }
      console.log(`✅ [GHN WEBHOOK] Đã cập nhật đơn ${order.id} sang trạng thái ${newStatus}`);
    }

    return res.status(200).json({ success: true, message: 'Webhook processed successfully' });

  } catch (error) {
    console.error('❌ [GHN WEBHOOK] Lỗi xử lý:', error.message);
    return res.status(500).json({ success: false, message: error.message });
  }
};

// ==========================================
// [WEBHOOK] SEPAY DÀNH CHO ĐƠN HÀNG THƯƠNG MẠI
// ==========================================
// Trả lại lượt voucher: lượt của khách, số lượt đã dùng của mã, và mã trong ví của khách
const releaseVoucher = async (order, transaction) => {
  if (!order.promotion_id) return;
  const removed = await PromotionUsage.destroy({ where: { customer_id: order.customer_id, promotion_id: order.promotion_id }, transaction });
  if (!removed) return;
  await Promotion.decrement('used_count', { by: 1, where: { id: order.promotion_id, used_count: { [Op.gt]: 0 } }, transaction });
  await SavedPromotion.findOrCreate({ where: { customer_id: order.customer_id, promotion_id: order.promotion_id }, transaction });
};

// Giữ đơn VietQR chưa trả tiền trong thời hạn này, quá hạn thì tự hủy và nhả tồn kho.
// Tiền về sau khi đơn đã hủy nằm ở Đối soát tiền vào để CSKH hoàn cho khách.
const ORDER_PAYMENT_HOLD_MINUTES = Number(process.env.ORDER_PAYMENT_HOLD_MINUTES || 15);
exports.releaseExpiredOrders = async () => {
  const before = new Date(Date.now() - ORDER_PAYMENT_HOLD_MINUTES * 60 * 1000);
  const orders = await Order.findAll({ where: { status: 'UNPAID', payment_method: 'VIETQR_SEPAY', createdAt: { [Op.lt]: before } }, include: [{ model: OrderDetail }] });
  for (const order of orders) {
    await sequelize.transaction(async (t) => {
      // Điều kiện status: tiền vừa về đúng lúc này thì không hủy
      const [count] = await Order.update(
        { status: 'CANCELLED', cancel_initiator: 'SYSTEM', cancel_reason: `Quá ${ORDER_PAYMENT_HOLD_MINUTES} phút chưa thanh toán`, cancelled_at: new Date() },
        { where: { id: order.id, status: 'UNPAID' }, transaction: t }
      );
      if (!count) return;
      await restoreStock(order.OrderDetails, t);
      // Khách có thể chưa chuyển được do lỗi ngân hàng, ví điện tử nên không mất lượt voucher
      await releaseVoucher(order, t);
      t.afterCommit(() => orderMail.orderCancelled(order, { initiator: 'SYSTEM', reason: `Quá ${ORDER_PAYMENT_HOLD_MINUTES} phút chưa nhận được chuyển khoản`, voucherReturned: true }));
    });
  }
  if (orders.length) console.log(`🧹 [ĐƠN HÀNG] Đã tự hủy ${orders.length} đơn VietQR quá ${ORDER_PAYMENT_HOLD_MINUTES} phút chưa thanh toán`);
};

// [SALE/ADMIN] PUT /orders/admin/:id/return-cause { cause } — đơn GHN hoàn về: CUSTOMER khách không nhận | CARRIER lỗi vận chuyển (trả lượt voucher)
exports.setReturnCause = async (req, res) => {
  const t = await sequelize.transaction();
  try {
    const { cause } = req.body;
    if (!['CUSTOMER', 'CARRIER'].includes(cause)) throw Object.assign(new Error('Chọn nguyên nhân hoàn hàng'), { status: 400 });
    const order = await Order.findByPk(req.params.id, { transaction: t, lock: t.LOCK.UPDATE });
    if (!order || order.cancel_review !== 'PENDING') throw Object.assign(new Error('Đơn này không chờ xác định nguyên nhân'), { status: 409 });
    await order.update({
      cancel_review: null, cancel_initiator: cause, cancelled_by: req.user.id,
      cancel_reason: cause === 'CARRIER' ? 'Lỗi vận chuyển' : 'Khách không nhận hàng',
    }, { transaction: t });
    if (cause === 'CARRIER') await releaseVoucher(order, t);
    await t.commit();
    return res.status(200).json({ success: true, message: cause === 'CARRIER' ? 'Đã ghi nhận lỗi vận chuyển và trả lượt voucher' : 'Đã ghi nhận khách không nhận hàng' });
  } catch (error) {
    await t.rollback();
    return res.status(error.status || 500).json({ success: false, message: error.message });
  }
};

// [SALE/ADMIN] PUT /orders/admin/:id/refund { refund_ref } — ghi nhận đã hoàn tiền đơn bị hủy
exports.confirmOrderRefund = async (req, res) => {
  try {
    const order = await Order.findByPk(req.params.id);
    if (order?.payment_method === 'POINTS') return res.status(409).json({ success: false, message: 'Đơn trả bằng Điểm GlowSkin: đã hoàn bằng điểm, không chuyển khoản tiền mặt' });
    const refund_ref = String(req.body.refund_ref || '').trim();
    const invalid = validateClaimInput({ bank_ref: refund_ref, account: req.body.account });
    if (invalid) return res.status(400).json({ success: false, message: invalid });
    const [count] = await Order.update(
      { refund_status: 'REFUNDED', refund_ref, refunded_at: new Date(), refunded_by: req.user.id },
      { where: { id: req.params.id, refund_status: 'PENDING' } }
    );
    if (!count || !order) return res.status(409).json({ success: false, message: 'Đơn này không có khoản chờ hoàn tiền' });
    await sendRefundClaim({ source: 'ORDER', source_id: order.id, customer_id: order.customer_id, amount: Number(order.refund_amount), bank_ref: refund_ref, account: req.body.account, claimed_by: req.user.id });
    orderMail.orderRefunded(order, refund_ref);
    return res.status(200).json({ success: true, message: 'Đã ghi nhận hoàn tiền. Khoản hoàn sẽ được đối chiếu với giao dịch tiền ra của ngân hàng.' });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

// Ghi kết quả đối soát vào sổ giao dịch chung bên service-booking; lỗi ghi sổ không được làm hỏng việc nhận tiền
const logBankTransaction = (body, entry) => axios.post(`${GATEWAY_URL}/api/booking/bank-transactions/order-log`, {
  externalId: body.id, amount: Number(body.transferAmount), content: body.content, receivedAt: body.transactionDate, referenceCode: body.referenceCode, ...entry,
}, { headers: { 'X-Internal-Key': process.env.INTERNAL_API_KEY } })
  .catch((e) => console.error('❌ [SEPAY WEBHOOK] Không ghi được sổ giao dịch:', body.id, e.message));

exports.sepayOrderWebhook = async (req, res) => {
  try {
    const { transferAmount, content, transferType } = req.body;
    if ((!transferType || transferType === 'in') && transferAmount > 0 && content) {
      // Tìm cấu trúc "SP MãĐơnHàng". SePay gửi MỌI giao dịch tới cả webhook này lẫn webhook đặt lịch,
      // nên "SP" phải đứng riêng (tránh khớp nhầm trong chữ như "SPA", "GSP...")
      const match = content.match(/(?<![a-z0-9])SP\s?([a-z0-9]{6})/i);
      if (match) {
        const shortId = match[1].toLowerCase();
        const pendingOrders = await Order.findAll({ where: { status: 'UNPAID', payment_method: 'VIETQR_SEPAY' } });
        const candidates = pendingOrders.filter(o => o.id.toLowerCase().startsWith(shortId));
        // Mã 6 ký tự có thể trùng giữa 2 đơn => không tự đoán, để nhân viên đối soát tay
        if (candidates.length > 1) console.warn(`⚠️ [SEPAY WEBHOOK] Mã SP ${shortId} khớp ${candidates.length} đơn, cần đối soát tay`);
        const order = candidates.length === 1 ? candidates[0] : null;
        if (!order) {
          // Đơn đã hết hạn / đã hủy: vẫn tìm khách theo mã để CSKH liên hệ hoàn tiền (trùng mã giữa 2 khách thì không đoán)
          const owners = [...new Set((await Order.findAll({ where: { payment_method: 'VIETQR_SEPAY' }, attributes: ['id', 'customer_id'], raw: true }))
            .filter((o) => o.id.toLowerCase().startsWith(shortId)).map((o) => o.customer_id))];
          await logBankTransaction(req.body, {
            code: shortId, status: 'UNMATCHED', customer_id: owners.length === 1 ? owners[0] : null,
            reason: candidates.length ? 'Mã trùng nhiều đơn hàng' : 'Không còn đơn chờ thanh toán (đã hủy hoặc đã trả)',
          });
        }

        if (order) {
           const amountToPay = Number(order.total_amount) - Number(order.discount_amount) + Number(order.shipping_fee || 0);

           if (Number(transferAmount) >= amountToPay) {
               // Đặt PAID (không phải PROCESSING): NVBH bấm "Duyệt" thì mới tạo vận đơn GHN.
               // Trước đây đặt thẳng PROCESSING nên đơn đã trả tiền không bao giờ được tạo vận đơn.
               order.status = 'PAID';
               await order.save();
               orderMail.orderPlaced(order.id).catch(() => {});
               console.log(`✅ [SEPAY WEBHOOK] Đã nhận thanh toán ${transferAmount} cho đơn hàng mua Mỹ phẩm ${order.id}`);
               const excess = Number(transferAmount) - amountToPay;
               await logBankTransaction(req.body, excess > 0
                 ? { code: shortId, status: 'OVERPAID', matched_id: order.id, customer_id: order.customer_id, reason: `Chuyển thừa ${excess.toLocaleString('vi-VN')}đ, cần hoàn phần dư` }
                 : { code: shortId, status: 'MATCHED', matched_id: order.id, customer_id: order.customer_id });
           } else {
               await logBankTransaction(req.body, { code: shortId, status: 'PARTIAL', matched_id: order.id, customer_id: order.customer_id, reason: `Chuyển thiếu: cần ${amountToPay.toLocaleString('vi-VN')}đ` });
           }
        }
      }
    }
    return res.status(200).json({ success: true });
  } catch (error) {
    console.error('❌ [SEPAY WEBHOOK] Lỗi xử lý:', error.message);
    return res.status(200).json({ success: false, message: error.message });
  }
};

// API CHECK TRẠNG THÁI THANH TOÁN (Dành cho Polling ở Frontend)
exports.checkOrderPaymentStatus = async (req, res) => {
  try {
    const { id } = req.params;
    const order = await Order.findByPk(id);
    if (!order) return res.status(404).json({ message: 'Không tìm thấy đơn hàng' });
    if (req.user.role === 'CUSTOMER' && order.customer_id !== req.user.id) {
      return res.status(403).json({ message: 'Bạn không có quyền xem đơn hàng này' });
    }

    // Đơn hủy (quá hạn thanh toán) không phải đã trả tiền
    const isPaid = !['UNPAID', 'CANCELLED'].includes(order.status);
    return res.status(200).json({ isPaid, status: order.status });
  } catch (error) {
    return res.status(500).json({ message: 'Lỗi server', error: error.message });
  }
};

// 1b. [CSKH/ADMIN] Ghi đơn mỹ phẩm khách mua tại quầy theo đơn bác sĩ kê (gọi từ service-booking khi chốt sale).
// Tiền đã thu trong hóa đơn phòng khám nên đơn tạo ở trạng thái COMPLETED (khách nhận hàng ngay tại quầy).
// Mỗi lịch khám chỉ tạo 1 đơn: gọi lại trả về đơn cũ, không trừ kho lần nữa.
exports.createCounterOrder = async(req, res) => {
    const { customer_id, appointment_id, recipient_name, shipping_phone, payment_method } = req.body;
    // Gộp các dòng trùng sản phẩm, số lượng 1 - 20
    const qtyByProduct = {};
    (Array.isArray(req.body.items) ? req.body.items : []).forEach((item) => {
        const quantity = Math.min(Math.max(parseInt(item?.quantity, 10) || 0, 0), 20);
        if (item?.product_id && quantity > 0) qtyByProduct[item.product_id] = Math.min((qtyByProduct[item.product_id] || 0) + quantity, 20);
    });
    const productIds = Object.keys(qtyByProduct);

    if (!customer_id || !appointment_id || productIds.length === 0) {
        return res.status(400).json({ success: false, message: 'Thiếu khách hàng, lịch khám hoặc sản phẩm' });
    }

    const t = await sequelize.transaction();
    try {
        // Khóa theo lịch khám rồi mới kiểm tra: 2 lần gọi đồng thời không tạo 2 đơn / trừ kho 2 lần
        await sequelize.query('SELECT pg_advisory_xact_lock(hashtext(:key))', { replacements: { key: `counter-order:${appointment_id}` }, transaction: t });
        const existing = await Order.findOne({ where: { appointment_id }, transaction: t });
        if (existing) {
            await t.commit();
            return res.status(200).json({ success: true, data: existing, duplicated: true });
        }

        const products = await Product.findAll({ where: { id: productIds }, include: [{ model: ProductDetail, attributes: ['is_prescription'] }], transaction: t });
        if (products.length !== productIds.length) throw new Error('Có sản phẩm không tồn tại');
        // Thuốc kê đơn chỉ bán khi bác sĩ kê trong lần khám này (booking gửi danh sách bác sĩ kê); CSKH không tự thêm
        if (Array.isArray(req.body.allowed_rx)) {
            const rx = products.find((p) => p.ProductDetail?.is_prescription && !req.body.allowed_rx.includes(p.id));
            if (rx) { await t.rollback(); return res.status(400).json({ success: false, message: `${rx.name} là thuốc kê đơn, chỉ bán khi bác sĩ kê trong lần khám này` }); }
        }

        let total_amount = 0;
        const allocations = {};
        for (const product of products) {
            const quantity = qtyByProduct[product.id];
            // Trừ kho có điều kiện (không âm khi nhiều quầy bán cùng lúc), xuất lô hết hạn trước bán trước
            allocations[product.id] = await takeStock(product, quantity, t);
            total_amount += Number(product.price) * quantity;
        }

        const order = await Order.create({
            customer_id,
            appointment_id,
            consultant_id: req.user.id,
            recipient_name: recipient_name || 'Khách hàng',
            shipping_phone: shipping_phone || 'Không có',
            shipping_address: 'Nhận tại quầy phòng khám GlowSkin',
            note: 'Mua tại quầy theo đơn bác sĩ kê sau buổi khám',
            total_amount,
            discount_amount: 0,
            status: 'COMPLETED',
            payment_method: payment_method === 'VIETQR' ? 'VIETQR_SEPAY' : 'COD'
        }, { transaction: t });

        await OrderDetail.bulkCreate(products.map((product) => ({
            order_id: order.id,
            product_id: product.id,
            quantity: qtyByProduct[product.id],
            price: product.price,
            lot_allocations: allocations[product.id],
        })), { transaction: t });

        await t.commit();
        autoPurchase(productIds, `đơn tại quầy #${code6(order.id)}`);
        return res.status(201).json({ success: true, data: order });
    } catch (error) {
        await t.rollback();
        return res.status(400).json({ success: false, message: error.message || 'Không tạo được đơn tại quầy' });
    }
};

// [SALE/ADMIN] NVBH tạo đơn hộ khách: nhận tại quầy (hoàn thành ngay) hoặc giao GHN (vào luồng duyệt như đơn online)
const PICKUP_ADDRESS = 'Nhận tại quầy phòng khám GlowSkin';
exports.createStaffOrder = async (req, res) => {
    const { customer_id, recipient_name, shipping_phone, note, delivery_method,
        shipping_address, shipping_district_id, shipping_ward_code, promotion_code } = req.body;
    const isDelivery = delivery_method === 'DELIVERY';
    // Khách trả bằng Điểm GlowSkin (giá niêm yết + phí ship nếu giao hàng), không dùng kèm voucher
    const usePoints = req.body.payment_method === 'POINTS';
    const payment_method = usePoints ? 'POINTS' : req.body.payment_method === 'VIETQR_SEPAY' ? 'VIETQR_SEPAY' : 'COD';
    if (usePoints && promotion_code) return res.status(400).json({ success: false, message: 'Trả bằng Điểm GlowSkin không dùng kèm mã giảm giá' });

    // Gộp các dòng trùng sản phẩm, số lượng 1 - 50
    const qtyByProduct = {};
    (Array.isArray(req.body.items) ? req.body.items : []).forEach((item) => {
        const quantity = Math.min(Math.max(parseInt(item?.quantity, 10) || 0, 0), 50);
        if (item?.product_id && quantity > 0) qtyByProduct[item.product_id] = Math.min((qtyByProduct[item.product_id] || 0) + quantity, 50);
    });
    const productIds = Object.keys(qtyByProduct);

    if (!customer_id || !recipient_name || !shipping_phone || productIds.length === 0) {
        return res.status(400).json({ success: false, message: 'Thiếu khách hàng, người nhận, SĐT hoặc sản phẩm' });
    }
    if (isDelivery && (!shipping_address || !shipping_district_id || !shipping_ward_code)) {
        return res.status(400).json({ success: false, message: 'Đơn giao hàng cần đủ địa chỉ và Tỉnh / Quận / Phường GHN' });
    }

    let products;
    let shipping_fee = 0;
    let safetyScreening = null;
    try {
        products = await Product.findAll({ where: { id: productIds, type: 'PRODUCT' }, include: [{ model: ProductDetail, attributes: ['is_prescription'] }] });
        if (products.length !== productIds.length) return res.status(400).json({ success: false, message: 'Có sản phẩm không tồn tại hoặc không bán' });
        // Thuốc kê đơn chỉ bán theo đơn bác sĩ trong lịch khám (đơn tại quầy), NVBH không tự bán
        const rx = products.find((p) => p.ProductDetail?.is_prescription);
        if (rx) return res.status(400).json({ success: false, message: `${rx.name} là thuốc kê đơn, chỉ bán theo đơn của bác sĩ` });

        // Sàng lọc an toàn tại quầy: booking quyết định đơn có cần hỏi không và tính cảnh báo theo câu trả lời.
        // Không kiểm tra được thì không bán (an toàn trước), NVBH thử lại.
        const answers = req.body.safety_screening;
        try {
            const check = (await axios.post(`${GATEWAY_URL}/api/booking/safety/counter-check`,
                { customer_id, product_ids: productIds, ...(answers ? { answers } : {}) },
                { headers: { Authorization: req.headers.authorization }, timeout: 15000 })).data.data;
            if (check.needs_screening) {
                if (!answers) return res.status(400).json({ success: false, code: 'SCREENING_REQUIRED', message: 'Đơn có sản phẩm cần hỏi khách trước khi bán (mang thai, cho con bú, dị ứng)' });
                if (check.has_contraindication && answers.acknowledged !== true) {
                    return res.status(400).json({ success: false, code: 'SAFETY_ACK_REQUIRED', message: 'Có cảnh báo chống chỉ định: tư vấn cho khách rồi xác nhận "Đã tư vấn, khách vẫn muốn mua", hoặc bỏ sản phẩm khỏi đơn' });
                }
                safetyScreening = {
                    flags: check.answers.flags, allergies: check.answers.allergies,
                    warnings: check.warnings.map((w) => ({ severity: w.severity, severity_label: w.severity_label, item: w.item, condition: w.condition, message: w.message, sources: (w.sources || []).map((s) => s.label) })),
                    acknowledged: check.has_contraindication ? true : null,
                    patient_profile_id: check.profile_id, screened_by: req.user.id, screened_at: new Date().toISOString(),
                };
            }
        } catch (error) {
            console.error('Lỗi sàng lọc tại quầy:', error.response?.data || error.message);
            return res.status(503).json({ success: false, message: 'Không kiểm tra được an toàn sản phẩm, vui lòng thử lại' });
        }

        // Phí ship do server tự hỏi GHN (ngoài transaction, không giữ khóa DB khi chờ API bên ngoài)
        if (isDelivery) {
            const totalWeight = products.reduce((sum, p) => sum + qtyByProduct[p.id] * (p.weight || DEFAULT_ITEM_WEIGHT), PACKAGING_WEIGHT);
            const feeData = await requestGHNFee({ to_district_id: shipping_district_id, to_ward_code: shipping_ward_code, weight: totalWeight });
            shipping_fee = Number(feeData?.data?.total);
            if (!Number.isFinite(shipping_fee) || shipping_fee < 0) throw new Error('GHN trả về phí không hợp lệ');
        }
    } catch (error) {
        console.error('Lỗi chuẩn bị đơn NVBH:', error.response?.data || error.message);
        return res.status(502).json({ success: false, message: isDelivery ? 'Không tính được phí vận chuyển GHN, vui lòng thử lại' : 'Lỗi đọc sản phẩm' });
    }

    let pointsNeeded = 0;
    if (usePoints) {
        try {
            const { balance, value_vnd: valueVnd } = await pointsLib.balance(customer_id);
            pointsNeeded = pointsLib.toPointsCeil(products.reduce((s, p) => s + Number(p.price) * qtyByProduct[p.id], 0) + shipping_fee, valueVnd);
            if (balance < pointsNeeded) return res.status(409).json({ success: false, code: 'NOT_ENOUGH_POINTS', balance, needed: pointsNeeded, message: `Khách không đủ điểm: cần ${pointsNeeded.toLocaleString('vi-VN')} điểm, đang có ${balance.toLocaleString('vi-VN')} điểm` });
        } catch (error) { return pointsFail(res, error, 503, 'Không kiểm tra được Điểm GlowSkin'); }
    }

    const t = await sequelize.transaction();
    try {
        let total_amount = 0;
        const allocations = {};
        for (const product of products) {
            const quantity = qtyByProduct[product.id];
            // Trừ kho có điều kiện để không bị âm khi nhiều nơi bán cùng lúc, xuất lô hết hạn trước bán trước
            allocations[product.id] = await takeStock(product, quantity, t);
            total_amount += Number(product.price) * quantity;
        }

        // Voucher: kiểm tra lại trên server (hạn, lượt, phạm vi sản phẩm, khách đã dùng chưa) rồi ghi nhận lượt dùng
        let discount_amount = 0;
        let promotion_id = null;
        if (promotion_code) {
            // Nhân viên áp mã hộ khách phải kèm ảnh xác thực; được dùng cả mã nội bộ
            const proof_url = requireProof(req.body.voucher_proof_url);
            const { promo, discount } = await evaluatePromotion({
                code: promotion_code, order_value: total_amount, scope_values: { PRODUCT: total_amount }, customer_id, transaction: t, staff: true
            });
            await redeemPromotion({ promo, customer_id, transaction: t, usage: { proof_url, applied_by: req.user.id, applied_role: req.user.role, channel: 'COUNTER', discount_amount: discount } });
            promotion_id = promo.id;
            discount_amount = discount;
        }

        const order = await Order.create({
            customer_id,
            consultant_id: req.user.id,
            recipient_name,
            shipping_phone,
            shipping_address: isDelivery ? shipping_address : PICKUP_ADDRESS,
            shipping_district_id: isDelivery ? shipping_district_id : null,
            shipping_ward_code: isDelivery ? shipping_ward_code : null,
            shipping_fee,
            note: note || (isDelivery ? 'Đơn NVBH đặt hộ khách' : 'Mua tại quầy'),
            total_amount,
            promotion_id, discount_amount,
            // Tại quầy: khách trả tiền và nhận hàng ngay. Giao hàng: chờ duyệt / chờ chuyển khoản như đơn online (trả bằng điểm = đã thanh toán)
            status: isDelivery ? (usePoints ? 'PAID' : 'UNPAID') : 'COMPLETED',
            payment_method, points_used: usePoints ? pointsNeeded : null,
            safety_screening: safetyScreening,
        }, { transaction: t });

        await OrderDetail.bulkCreate(products.map((product) => ({
            order_id: order.id,
            product_id: product.id,
            quantity: qtyByProduct[product.id],
            price: product.price,
            weight: product.weight || DEFAULT_ITEM_WEIGHT,
            lot_allocations: allocations[product.id],
        })), { transaction: t });

        if (usePoints) await pointsLib.spend({ customerId: customer_id, points: pointsNeeded, orderId: order.id, note: `Mua mỹ phẩm ${isDelivery ? 'giao hàng' : 'tại quầy'} đơn #${code6(order.id)}` });
        try {
            await t.commit();
        } catch (error) {
            if (usePoints) pointsLib.credit({ customerId: customer_id, points: pointsNeeded, type: 'ORDER_REFUND', referenceId: order.id, note: 'Tạo đơn lỗi, hoàn điểm' }).catch(() => {});
            throw error;
        }
        if (isDelivery && ['COD', 'POINTS'].includes(payment_method)) orderMail.orderPlaced(order.id).catch(() => {});
        autoPurchase(products.map((p) => p.id), `đơn #${code6(order.id)}`);
        // Ghi câu trả lời vào hồ sơ "Bản thân" của khách: lần mua sau điền sẵn, CSKH thấy khi khách đến khám
        if (safetyScreening?.patient_profile_id) {
            axios.post(`${GATEWAY_URL}/api/booking/safety/counter-report`, {
                patient_profile_id: safetyScreening.patient_profile_id, flags: safetyScreening.flags, allergies: safetyScreening.allergies,
                order_id: order.id, reported_by: req.user.id,
            }, { headers: { 'X-Internal-Key': process.env.INTERNAL_API_KEY } })
                .catch((e) => console.error('❌ Không ghi được câu trả lời sàng lọc vào hồ sơ khách:', order.id, e.message));
        }
        return res.status(201).json({ success: true, data: order });
    } catch (error) {
        if (!t.finished) await t.rollback();
        return pointsFail(res, error, 400, 'Không tạo được đơn hàng');
    }
};

// 2. BỔ SUNG: API Lấy danh sách đơn hàng cho Khách hàng (Hiển thị Lịch Sử Đơn Hàng)
exports.getCustomerOrders = async(req, res) => {
    try {
        const customer_id = req.user.id;
        const orders = await Order.findAll({
            where: { customer_id },
            include: [{
                model: OrderDetail,
                include: [{ model: Product, attributes: ['id', 'name', 'price', 'image_url'] }]
            }, { model: OrderReturn, attributes: { exclude: INTERNAL_RETURN_FIELDS } }],
            order: [
                ['createdAt', 'DESC']
            ]
        });

        return res.status(200).json({ success: true, data: orders });
    } catch (error) {
        console.error('[Lỗi getCustomerOrders]:', error);
        return res.status(500).json({ success: false, message: error.message });
    }
};



// [CUSTOMER] PUT /orders/:id/cancel { reason?, refund_method: 'MONEY' | 'POINTS', bank_name?, bank_account?, bank_holder? }
// Khách tự hủy đơn giao hàng chưa tạo vận đơn GHN.
// - COD / chuyển khoản chưa trả tiền: hủy, không có gì để hoàn.
// - Đã chuyển khoản: khách chọn hoàn tiền (nhập tài khoản, CSKH chuyển khoản như cũ) hoặc hoàn Điểm GlowSkin tương đương 1:1 (không cộng thêm).
// - Trả bằng điểm: luôn hoàn lại điểm.
// Voucher đã dùng không được trả lại (khách tự hủy), hàng được cộng lại kho.
exports.customerCancelOrder = async (req, res) => {
  const reason = String(req.body?.reason || '').trim().slice(0, 500) || 'Khách tự hủy trên website';
  const t = await sequelize.transaction();
  try {
    // Khóa riêng dòng đơn (Postgres không khóa được bảng nối ngoài), rồi đọc các dòng sản phẩm để hoàn kho
    const order = await Order.findByPk(req.params.id, { transaction: t, lock: t.LOCK.UPDATE });
    if (!order || order.customer_id !== req.user.id) throw Object.assign(new Error('Không tìm thấy đơn hàng'), { status: 404 });
    order.OrderDetails = await OrderDetail.findAll({ where: { order_id: order.id }, transaction: t });
    if (order.appointment_id || order.shipping_address === 'Nhận tại quầy phòng khám GlowSkin') throw Object.assign(new Error('Đơn mua tại quầy không hủy trên website'), { status: 400 });
    if (!CUSTOMER_CANCELLABLE.includes(order.status) || order.tracking_code) throw Object.assign(new Error('Đơn đã giao cho đơn vị vận chuyển hoặc đã kết thúc, không tự hủy được. Vui lòng liên hệ CSKH'), { status: 400 });

    const paidMoney = order.payment_method === 'VIETQR_SEPAY' && order.status !== 'UNPAID';
    const amount = orderPayable(order);
    let refund = {};
    let pointsAdded = 0;
    if (order.payment_method === 'POINTS') {
      refund = refundFields(order);
    } else if (paidMoney) {
      const method = req.body?.refund_method === 'POINTS' ? 'POINTS' : req.body?.refund_method === 'MONEY' ? 'MONEY' : null;
      if (!method) throw Object.assign(new Error('Chọn cách nhận lại tiền: hoàn tiền về tài khoản hoặc hoàn Điểm GlowSkin'), { status: 400, code: 'CHOOSE_REFUND' });
      if (method === 'MONEY') {
        const bank = { name: String(req.body.bank_name || '').trim(), account: String(req.body.bank_account || '').replace(/\s/g, ''), holder: String(req.body.bank_holder || '').trim().toUpperCase() };
        if (!bank.name || !bank.holder || !/^\d{6,20}$/.test(bank.account)) throw Object.assign(new Error('Thông tin nhận hoàn tiền chưa hợp lệ (số tài khoản 6 - 20 chữ số)'), { status: 400 });
        refund = { refund_status: 'PENDING', refund_amount: amount, refund_account: `${bank.name} - ${bank.account} - ${bank.holder}` };
      } else {
        const { value_vnd: valueVnd } = await pointsLib.balance(order.customer_id);
        pointsAdded = pointsLib.toPointsFloor(amount, valueVnd);
        refund = { refund_status: 'POINTS', refund_amount: amount, refunded_at: new Date() };
      }
    }
    await order.update({ status: 'CANCELLED', cancel_initiator: 'CUSTOMER', cancel_reason: reason, cancelled_by: req.user.id, cancelled_at: new Date(), ...refund }, { transaction: t });
    await restoreStock(order.OrderDetails, t);
    // Cộng / hoàn điểm trước khi chốt: booking lỗi => đơn chưa bị hủy, khách thử lại
    if (pointsAdded) await pointsLib.credit({ customerId: order.customer_id, points: pointsAdded, type: 'ORDER_CANCEL', referenceId: order.id, note: `Khách hủy đơn #${code6(order.id)}, chọn hoàn điểm`, amountVnd: amount, orderId: order.id });
    await refundOrderPoints(order, reason);
    await t.commit();
    const refunded = pointsAdded || (order.payment_method === 'POINTS' ? order.points_used : 0);
    orderMail.orderCancelled(order, { initiator: 'CUSTOMER', reason, refundPending: refund.refund_status === 'PENDING', pointsRefunded: refunded });
    const message = refund.refund_status === 'PENDING' ? `Đã hủy đơn. GlowSkin sẽ chuyển khoản hoàn ${amount.toLocaleString('vi-VN')}đ vào tài khoản bạn cung cấp.`
      : refunded ? `Đã hủy đơn và hoàn ${refunded.toLocaleString('vi-VN')} Điểm GlowSkin vào tài khoản của bạn.` : 'Đã hủy đơn hàng.';
    return res.status(200).json({ success: true, message, refund_status: refund.refund_status || null, points_refunded: refunded });
  } catch (error) {
    if (!t.finished) await t.rollback();
    if (error instanceof pointsLib.PointsError) return pointsFail(res, error, 503, '');
    return res.status(error.status || 500).json({ success: false, message: error.message, ...(error.code ? { code: error.code } : {}) });
  }
};

// [HỆ THỐNG] GET /orders/internal/customer/:id — đơn mỹ phẩm (kèm yêu cầu trả hàng) của 1 khách, booking gom vào sổ y bạ cho bác sĩ
// (biết khách đã dùng sản phẩm gì, có trả hàng vì lỗi / kích ứng không). Chỉ token hệ thống gọi được.
const RETURN_REASON = { DAMAGED: 'Móp, vỡ, rò rỉ', WRONG_ITEM: 'Giao sai', DEFECTIVE: 'Sản phẩm lỗi', EXPIRED: 'Hết hạn' };
exports.internalCustomerOrders = async (req, res) => {
  try {
    const payload = require('jsonwebtoken').verify(String(req.header('Authorization') || '').replace('Bearer ', ''), process.env.JWT_SECRET);
    if (payload.sys !== true) return res.status(403).json({ message: 'Forbidden' });
  } catch { return res.status(401).json({ message: 'Unauthorized' }); }
  try {
    const orders = await Order.findAll({
      where: { customer_id: req.params.id }, order: [['createdAt', 'DESC']], limit: 30,
      include: [{ model: OrderDetail, include: [{ model: Product, attributes: ['name'] }] }],
    });
    const returns = await OrderReturn.findAll({ where: { order_id: orders.map((o) => o.id) }, raw: true });
    res.status(200).json({
      data: orders.map((o) => ({
        id: o.id, created_at: o.createdAt, status: o.status,
        channel: o.shipping_address === 'Nhận tại quầy phòng khám GlowSkin' ? 'COUNTER' : 'ONLINE',
        items: (o.OrderDetails || []).map((d) => `${d.Product?.name || 'Sản phẩm'} x${d.quantity}`),
        returns: returns.filter((r) => r.order_id === o.id).map((r) => ({ reason: RETURN_REASON[r.reason] || r.reason, description: r.description, status: r.status })),
      })),
    });
  } catch (error) { res.status(500).json({ message: 'Lỗi server', error: error.message }); }
};
