const { Sequelize, DataTypes } = require('sequelize');
// Đọc từ .env; giá trị mặc định khớp docker-compose cho môi trường dev
const sequelize = new Sequelize(
  process.env.DB_NAME || 'commerce_db',
  process.env.DB_USER || 'postgres',
  process.env.DB_PASSWORD || 'password',
  { host: process.env.DB_HOST || 'localhost', port: Number(process.env.DB_PORT || 5434), dialect: 'postgres', dialectOptions: process.env.DB_SSL === 'true' ? { ssl: { require: true, rejectUnauthorized: false } } : {} }
);

const Category = sequelize.define('Category', {
  id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true },
  name: { type: DataTypes.STRING, allowNull: false },
  description: { type: DataTypes.TEXT },
  status: { type: DataTypes.ENUM('ACTIVE', 'INACTIVE'), defaultValue: 'ACTIVE' }
});

const Product = sequelize.define('Product', {
  id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true },
  name: { type: DataTypes.STRING, allowNull: false },
  type: { type: DataTypes.ENUM('PRODUCT', 'MATERIAL'), allowNull: false },
  price: { type: DataTypes.DECIMAL(10, 2), allowNull: false },
  weight: { type: DataTypes.INTEGER, defaultValue: 200, comment: 'Cân nặng sản phẩm tính bằng gram' },
  stock_quantity: { type: DataTypes.INTEGER, defaultValue: 0 },
  category_id: { type: DataTypes.UUID, allowNull: true },
  // NSX / HSD cũ theo sản phẩm: nay ghi theo từng lô (MaterialLot). Chỉ còn dùng để tạo lô tồn đầu kỳ cho dữ liệu cũ
  start_date: { type: DataTypes.DATE, allowNull: true },
  end_date: { type: DataTypes.DATE, allowNull: true },
  image_url: { type: DataTypes.JSONB }, 
});

// Thông tin hiển thị trên web cho mỹ phẩm (1 sản phẩm - 1 dòng). Bảng riêng vì sync thường không thêm cột vào Products.
// Sản phẩm mới nhập kho chưa có dòng này => chưa bán trên web cho tới khi quản lý điền thông tin và bật is_published.
const ProductDetail = sequelize.define('ProductDetail', {
  id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true },
  product_id: { type: DataTypes.UUID, allowNull: false, unique: true },
  slug: { type: DataTypes.STRING, allowNull: false, unique: true },      // đường dẫn /shops/<slug>
  is_published: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
  // Thuốc kê đơn (Rx): không hiển thị trên web, không bán online; chỉ bác sĩ kê và bán tại quầy theo đơn
  is_prescription: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
  published_at: { type: DataTypes.DATE },
  // Khuyến mãi khi mua online: giảm sale_percent % giá niêm yết, chỉ trong khoảng sale_start - sale_end (utils/pricing.js)
  sale_percent: { type: DataTypes.INTEGER },
  sale_start: { type: DataTypes.DATE },
  sale_end: { type: DataTypes.DATE },
  brand: { type: DataTypes.STRING },
  origin: { type: DataTypes.STRING },                                     // xuất xứ
  capacity: { type: DataTypes.STRING },                                   // dung tích / khối lượng tịnh, vd "40ml"
  skin_types: { type: DataTypes.JSONB, defaultValue: [] },                // loại da phù hợp
  concerns: { type: DataTypes.JSONB, defaultValue: [] },                  // vấn đề da xử lý được (utils/concerns.js) - dùng để gợi ý sản phẩm
  short_description: { type: DataTypes.STRING(300) },
  description: { type: DataTypes.TEXT },
  benefits: { type: DataTypes.TEXT },                                     // công dụng
  ingredients: { type: DataTypes.TEXT },                                  // thành phần
  usage: { type: DataTypes.TEXT },                                        // hướng dẫn sử dụng
  storage: { type: DataTypes.TEXT },                                      // bảo quản
  warnings: { type: DataTypes.TEXT },                                     // lưu ý / chống chỉ định
  updated_by: { type: DataTypes.UUID },
});

const Cart = sequelize.define('Cart', {
  id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true },
  customer_id: { type: DataTypes.UUID, allowNull: false, unique: true } 
});

const CartItem = sequelize.define('CartItem', {
  id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true },
  quantity: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 1 }
});

// Đánh giá sản phẩm từ đơn hàng đã nhận (mỗi sản phẩm trong 1 đơn được đánh giá 1 lần).
// customer_name là ảnh chụp tên thật từ service-identity lúc đánh giá.
const Review = sequelize.define('Review', {
  id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true },
  customer_id: { type: DataTypes.UUID, allowNull: false },
  order_id: { type: DataTypes.UUID },
  customer_name: { type: DataTypes.STRING },
  rating: { type: DataTypes.INTEGER, allowNull: false, validate: { min: 1, max: 5 } },
  comment: { type: DataTypes.TEXT },
  images: { type: DataTypes.JSONB },
  status: { type: DataTypes.ENUM('VISIBLE', 'HIDDEN'), defaultValue: 'VISIBLE' }
}, {
  indexes: [{ unique: true, fields: ['order_id', 'product_id'] }]
});

const Order = sequelize.define('Order', {
  id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true },
  customer_id: { type: DataTypes.UUID, allowNull: false }, 
  appointment_id: { type: DataTypes.UUID, allowNull: true }, 
  consultant_id: { type: DataTypes.UUID }, 
  // Đơn NVBH bán tại quầy có hoạt chất cần lưu ý: câu trả lời sàng lọc của khách + cảnh báo + xác nhận đã tư vấn
  safety_screening: { type: DataTypes.JSONB },
  recipient_name: { type: DataTypes.STRING, allowNull: false }, 
  shipping_phone: { type: DataTypes.STRING(20), allowNull: false }, 
  shipping_address: { type: DataTypes.TEXT, allowNull: false }, 
  shipping_district_id: { type: DataTypes.INTEGER, allowNull: true }, // Mã Quận/Huyện của GHN
  shipping_ward_code: { type: DataTypes.STRING, allowNull: true },    // Mã Phường/Xã của GHN
  shipping_fee: { type: DataTypes.DECIMAL(10, 2), defaultValue: 0 },  // Phí vận chuyển
  latitude: { type: DataTypes.DECIMAL(10, 8), allowNull: true }, 
  longitude: { type: DataTypes.DECIMAL(11, 8), allowNull: true }, 
  note: { type: DataTypes.TEXT }, 
  total_amount: { type: DataTypes.DECIMAL(10, 2), allowNull: false, defaultValue: 0 },
  discount_amount: { type: DataTypes.DECIMAL(10, 2), defaultValue: 0 },
  promotion_id: { type: DataTypes.UUID }, // mã đã dùng cho đơn, để trả lại lượt khi hủy không do khách
  // Bên gây ra việc hủy: CUSTOMER khách | CLINIC phòng khám | CARRIER đơn vị vận chuyển | SYSTEM tự hủy quá hạn
  cancel_initiator: { type: DataTypes.STRING(20) },
  cancel_reason: { type: DataTypes.STRING(500) },
  cancelled_by: { type: DataTypes.UUID },
  cancelled_at: { type: DataTypes.DATE },
  cancel_review: { type: DataTypes.STRING(20) }, // PENDING: GHN hoàn hàng, nhân viên phải xác định nguyên nhân để xử lý voucher
  tracking_code: { type: DataTypes.STRING, allowNull: true },
  status: { 
    type: DataTypes.ENUM(
      'UNPAID', 'PARTIAL_PAID', 'PAID', 'CONFIRMED', 'PROCESSING', 'SHIPPING', 'COMPLETED', 'CANCELLED', // CONFIRMED: NVBH đã duyệt đơn
      'RETURN_REQUESTED', 'RETURN_COMPLETED', 'RETURN_REJECTED', 'REFUND_PENDING' // <-- THÊM MỚI
    ), 
    defaultValue: 'UNPAID' 
  },
  // POINTS: trả toàn bộ đơn (giá niêm yết + phí ship) bằng Điểm GlowSkin, không thu hộ, không dùng voucher
  payment_method: { type: DataTypes.ENUM('COD', 'VIETQR_SEPAY', 'POINTS'), defaultValue: 'COD', allowNull: false },
  points_used: { type: DataTypes.INTEGER },          // số điểm đã trừ khi trả bằng điểm
  refund_account: { type: DataTypes.STRING(200) },
  ghn_fee: { type: DataTypes.INTEGER },              // phí GHN báo khi tạo vận đơn (shop trả), dùng cho báo cáo chi phí
  exchange_return_id: { type: DataTypes.UUID },      // đơn giao hàng đổi: thuộc yêu cầu hoàn trả nào   // khách tự hủy đơn đã chuyển khoản, chọn hoàn tiền: tài khoản nhận hoàn
  // Đơn chuyển khoản đã nhận tiền mà bị hủy: PENDING chờ hoàn -> REFUNDED đã hoàn
  refund_status: { type: DataTypes.STRING(20) },
  refund_amount: { type: DataTypes.DECIMAL(12, 2) },
  refund_ref: { type: DataTypes.STRING(50) },
  refunded_at: { type: DataTypes.DATE },
  refunded_by: { type: DataTypes.UUID },
});

const OrderDetail = sequelize.define('OrderDetail', {
  id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true },
  quantity: { type: DataTypes.INTEGER, allowNull: false },
  price: { type: DataTypes.DECIMAL(10, 2), allowNull: false },
  weight: { type: DataTypes.INTEGER, defaultValue: 200 }, // Mặc định mỗi sp 200g, NVBH có thể sửa sau 
  is_sale: { type: DataTypes.BOOLEAN, defaultValue: false }, // mua lúc đang khuyến mãi => không hoàn tiền, lỗi chỉ đổi đúng sản phẩm
  // Mỹ phẩm xuất theo lô nào: [{ lot_id, lot_no, expiry_date, quantity }] => hủy đơn / trả hàng cộng lại đúng lô
  lot_allocations: { type: DataTypes.JSONB },
});

const InventoryRequest = sequelize.define('InventoryRequest', {
  id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true },
  requester_id: { type: DataTypes.UUID, allowNull: false }, 
  type: { type: DataTypes.ENUM('MATERIAL_USAGE', 'PURCHASE_ORDER') },
  items: { type: DataTypes.JSONB }, 
  reason: { type: DataTypes.STRING },
  status: { type: DataTypes.ENUM('PENDING', 'APPROVED', 'REJECTED'), defaultValue: 'PENDING' },
  approver_id: { type: DataTypes.UUID },
  // Phiếu xuất vật tư gắn với buổi trị liệu (TREATMENT_SESSION | SERVICE_SESSION) => mỗi buổi chỉ trừ kho 1 lần
  reference_type: { type: DataTypes.STRING(30) },
  reference_id: { type: DataTypes.UUID },
  // Duyệt đề xuất nhập hàng: ai duyệt / từ chối, lý do, lúc nào; xác nhận hàng về kho (cộng tồn kho)
  decision_note: { type: DataTypes.TEXT },
  decided_at: { type: DataTypes.DATE },
  received_at: { type: DataTypes.DATE },
  received_by: { type: DataTypes.UUID },
  // Đặt hàng nhà cung cấp sau khi duyệt: chưa đặt thì chưa nhận hàng được
  ordered_at: { type: DataTypes.DATE },
  ordered_by: { type: DataTypes.UUID },
  supplier: { type: DataTypes.STRING(200) },
  expected_date: { type: DataTypes.DATEONLY },
  receive_note: { type: DataTypes.TEXT }, // ghi chú khi nhận hàng (vd nhà cung cấp giao thiếu)
  self_approved: { type: DataTypes.BOOLEAN, defaultValue: false }, // quản lý tự duyệt đề xuất do chính mình tạo (bắt buộc ghi lý do)
});

// Lô vật tư: xuất theo nguyên tắc hết hạn trước dùng trước; lô đã hết hạn không được xuất cho buổi trị liệu
// Lô hàng (vật tư và mỹ phẩm): NSX / HSD ghi theo lô, xuất lô hết hạn trước bán trước
const MaterialLot = sequelize.define('MaterialLot', {
  id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true },
  product_id: { type: DataTypes.UUID, allowNull: false },
  lot_no: { type: DataTypes.STRING(50), allowNull: false },
  manufacture_date: { type: DataTypes.DATEONLY },      // NSX (lô tồn đầu kỳ của vật tư có thể không có)
  expiry_date: { type: DataTypes.DATEONLY, allowNull: false },
  quantity_received: { type: DataTypes.INTEGER, allowNull: false },
  quantity_left: { type: DataTypes.INTEGER, allowNull: false },
  unit_cost: { type: DataTypes.INTEGER },              // giá nhập / đơn vị; lô tồn đầu kỳ không có
  purchase_request_id: { type: DataTypes.UUID },
  purchase_order_id: { type: DataTypes.UUID },
  receipt_id: { type: DataTypes.UUID },                // biên bản nhận hàng đã nhập lô này
  supplier_id: { type: DataTypes.UUID },
  // Mỹ phẩm hết hạn: tách khỏi hàng bán (không còn tính vào tồn kho bán), chờ quản lý hủy
  hold_reason: { type: DataTypes.STRING(20) },         // EXPIRED | null (đang bán được)
  hold_at: { type: DataTypes.DATE },
}, { indexes: [{ fields: ['product_id', 'expiry_date'] }] });

// Phiếu kiểm kê: chênh lệch giữa số trên hệ thống và số đếm thực tế của từng lô
const StockAdjustment = sequelize.define('StockAdjustment', {
  id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true },
  product_id: { type: DataTypes.UUID, allowNull: false },
  lot_id: { type: DataTypes.UUID, allowNull: false },
  lot_no: { type: DataTypes.STRING(50) },
  quantity_before: { type: DataTypes.INTEGER, allowNull: false },
  quantity_after: { type: DataTypes.INTEGER, allowNull: false },
  reason: { type: DataTypes.STRING(500), allowNull: false },
  adjusted_by: { type: DataTypes.UUID, allowNull: false },
});

// ===== Mua hàng: nhà cung cấp, đơn đặt hàng, biên bản nhận hàng, kiểm kho tuần =====
const Supplier = sequelize.define('Supplier', {
  id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true },
  name: { type: DataTypes.STRING(200), allowNull: false },
  tax_code: { type: DataTypes.STRING(20) },
  contact_name: { type: DataTypes.STRING(100) },
  email: { type: DataTypes.STRING(200), allowNull: false },   // nhận email đơn đặt hàng
  phone: { type: DataTypes.STRING(20) },
  address: { type: DataTypes.STRING(300) },
  note: { type: DataTypes.STRING(500) },
  is_active: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
  created_by: { type: DataTypes.UUID },
});

// Đơn đặt hàng gửi nhà cung cấp (tạo từ đề xuất nhập đã duyệt)
// SENT đã gửi | PARTIAL đã nhận một phần, chờ giao bù | RECEIVED đã nhận xong | CANCELLED đã hủy
const PurchaseOrder = sequelize.define('PurchaseOrder', {
  id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true },
  code: { type: DataTypes.STRING(20), allowNull: false, unique: true },
  request_id: { type: DataTypes.UUID },
  supplier_id: { type: DataTypes.UUID, allowNull: false },
  status: { type: DataTypes.STRING(12), allowNull: false, defaultValue: 'SENT' },
  // [{ product_id, name, type, unit, quantity, unit_cost, received_qty, closed }]
  items: { type: DataTypes.JSONB, allowNull: false },
  expected_date: { type: DataTypes.DATEONLY },
  note: { type: DataTypes.STRING(1000) },
  created_by: { type: DataTypes.UUID, allowNull: false },
  email_status: { type: DataTypes.STRING(12) },   // SENT | FAILED | SKIPPED (lần gửi gần nhất)
  cancelled_by: { type: DataTypes.UUID },
  cancelled_at: { type: DataTypes.DATE },
  cancel_reason: { type: DataTypes.STRING(500) },
  completed_at: { type: DataTypes.DATE },
});

// Biên bản nhận hàng: NVBH kiểm từng dòng; có chênh lệch / lỗi thì quản lý kiểm tra thực tế và quyết định
// MATCHED khớp, đã nhập kho | PENDING_REVIEW chờ quản lý | REVIEWED quản lý đã xử lý
const GoodsReceipt = sequelize.define('GoodsReceipt', {
  id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true },
  code: { type: DataTypes.STRING(20), allowNull: false, unique: true },
  purchase_order_id: { type: DataTypes.UUID, allowNull: false },
  status: { type: DataTypes.STRING(16), allowNull: false },
  // [{ product_id, name, type, expected_qty, delivered_qty, counted_qty, defect_qty, lot_no, manufacture_date, expiry_date,
  //    condition, label_ok, registration_ok, images, note, issues: [mã], stocked_qty, decision }]
  lines: { type: DataTypes.JSONB, allowNull: false },
  delivery_images: { type: DataTypes.JSONB },     // ảnh phiếu giao hàng / hóa đơn nhà cung cấp
  note: { type: DataTypes.STRING(1000) },
  received_by: { type: DataTypes.UUID, allowNull: false },
  reviewed_by: { type: DataTypes.UUID },
  reviewed_at: { type: DataTypes.DATE },
  review_note: { type: DataTypes.STRING(1000) },
});

// Phiếu kiểm kho: mỹ phẩm (NVBH đếm hàng tuần) | vật tư (KTV đếm hàng tháng). Người đếm không thấy số trên hệ thống;
// lệch dù 1 đơn vị => quản lý kiểm tra lại. MATCHED khớp | PENDING_REVIEW chờ quản lý | REVIEWED đã chốt
const StockCount = sequelize.define('StockCount', {
  id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true },
  code: { type: DataTypes.STRING(20), allowNull: false, unique: true },
  kind: { type: DataTypes.STRING(10), allowNull: false, defaultValue: 'PRODUCT' }, // PRODUCT | MATERIAL
  week: { type: DataTypes.STRING(8), allowNull: false },   // kỳ kiểm: tuần (2026-W48) với mỹ phẩm, tháng (2026-12) với vật tư
  // Vật tư: lượng đã xuất theo buổi dịch vụ từ lần kiểm trước => so hao hụt với định mức [{ product_id, name, unit, used, since }]
  usage: { type: DataTypes.JSONB },
  status: { type: DataTypes.STRING(16), allowNull: false },
  // [{ product_id, name, lot_id, lot_no, expiry_date, on_hold, system_qty, counted_qty, defect_qty, condition, note, images, extra, final_qty }]
  lines: { type: DataTypes.JSONB, allowNull: false },
  note: { type: DataTypes.STRING(1000) },
  counted_by: { type: DataTypes.UUID, allowNull: false },   // người gửi phiếu
  counters: { type: DataTypes.JSONB },                      // tất cả người đã đếm (nhiều người cùng đếm 1 phiếu nháp)
  reviewed_by: { type: DataTypes.UUID },
  reviewed_at: { type: DataTypes.DATE },
  review_note: { type: DataTypes.STRING(1000) },
});

// Phiếu kiểm kho nháp dùng chung (lưu trên server): mỗi loại + kỳ 1 nháp, nhiều người cùng đếm.
// Lô do ai đếm thì khóa cho người đó (người khác chỉ thấy "đã đếm bởi ...", không thấy số); gửi phiếu xong thì xóa nháp.
const StockCountDraft = sequelize.define('StockCountDraft', {
  id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true },
  kind: { type: DataTypes.STRING(10), allowNull: false },
  week: { type: DataTypes.STRING(8), allowNull: false },
  // { [lot_id]: { counted_qty, defect_qty, condition, images, note, counted_by, counted_at } }
  lines: { type: DataTypes.JSONB, allowNull: false, defaultValue: {} },
  // [{ id, product_id, lot_no, manufacture_date, expiry_date, counted_qty, note, images, counted_by, counted_at }]
  extras: { type: DataTypes.JSONB, allowNull: false, defaultValue: [] },
}, { indexes: [{ unique: true, fields: ['kind', 'week'] }] });
// Thông tin vật tư nội bộ (Product type MATERIAL): đơn vị tính, quy cách, nguồn gốc, mức tồn tối thiểu.
// stock_quantity của vật tư tính theo `unit` (vd 1000 chiếc găng tay, 2000 ml cồn).
const MaterialSpec = sequelize.define('MaterialSpec', {
  id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true },
  product_id: { type: DataTypes.UUID, allowNull: false, unique: true },
  unit: { type: DataTypes.STRING(20), allowNull: false },            // ml | g | chiếc | miếng | cái
  pack_size: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 1 }, // số đơn vị trong 1 quy cách nhập (1 hộp = 100 chiếc)
  pack_label: { type: DataTypes.STRING(60) },                        // "Hộp 100 chiếc", "Chai 500ml"
  origin: { type: DataTypes.STRING(100) },                           // xuất xứ
  manufacturer: { type: DataTypes.STRING(200) },                     // nhà sản xuất
  supplier: { type: DataTypes.STRING(200) },                         // công ty nhập khẩu / phân phối / nơi mua
  registration_no: { type: DataTypes.STRING(100) },                  // số công bố / số lưu hành / số đăng ký
  source_url: { type: DataTypes.STRING(500) },                       // trang thông tin sản phẩm (nguồn dữ liệu)
  min_stock: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 }, // tồn tối thiểu: xuống tới mức này phải đề xuất nhập
});

// Định mức vật tư cho 1 buổi của dịch vụ lẻ (SERVICE = SpaService) hoặc gói liệu trình (PACKAGE = TreatmentPackage, tính theo buổi)
const MaterialNorm = sequelize.define('MaterialNorm', {
  id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true },
  target_type: { type: DataTypes.ENUM('SERVICE', 'PACKAGE'), allowNull: false },
  target_id: { type: DataTypes.UUID, allowNull: false },
  target_name: { type: DataTypes.STRING },                           // tên dịch vụ / gói lúc lưu (để hiển thị)
  product_id: { type: DataTypes.UUID, allowNull: false },
  quantity: { type: DataTypes.INTEGER, allowNull: false },
}, {
  indexes: [{ unique: true, fields: ['target_type', 'target_id', 'product_id'] }]
});

const Promotion = sequelize.define('Promotion', {
  id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true },
  code: { type: DataTypes.STRING, allowNull: false, unique: true }, 
  discount_type: { type: DataTypes.ENUM('PERCENTAGE', 'FIXED_AMOUNT'), allowNull: false },
  discount_value: { type: DataTypes.DECIMAL(10, 2), allowNull: false }, 
  max_discount: { type: DataTypes.DECIMAL(10, 2) }, 
  min_order_value: { type: DataTypes.DECIMAL(10, 2), defaultValue: 0 }, 
  usage_limit: { type: DataTypes.INTEGER }, 
  used_count: { type: DataTypes.INTEGER, defaultValue: 0 }, 
  start_date: { type: DataTypes.DATE, allowNull: false },
  end_date: { type: DataTypes.DATE, allowNull: false },
  image_url: { type: DataTypes.STRING }, 
  applicable_scope: { type: DataTypes.ENUM('ALL', 'SPA_SERVICE', 'PRODUCT', 'TREATMENT_PACKAGE'), defaultValue: 'ALL', allowNull: false },
  status: { type: DataTypes.ENUM('ACTIVE', 'HIDDEN'), defaultValue: 'ACTIVE' },
  // PUBLIC: hiện trên website, khách tự lưu / tự áp. INTERNAL: lưu hành nội bộ, chỉ nhân viên áp hộ khách (kèm ảnh xác thực)
  visibility: { type: DataTypes.STRING(20), allowNull: false, defaultValue: 'PUBLIC' }
});

const UserAddress = sequelize.define('UserAddress', {
  id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true },
  customer_id: { type: DataTypes.UUID, allowNull: false }, 
  recipient_name: { type: DataTypes.STRING, allowNull: false },
  phone: { type: DataTypes.STRING(20), allowNull: false },
  address: { type: DataTypes.TEXT, allowNull: false },
  shipping_district_id: { type: DataTypes.INTEGER, allowNull: true },
  shipping_ward_code: { type: DataTypes.STRING, allowNull: true },
  latitude: { type: DataTypes.DECIMAL(10, 8), allowNull: true }, // Tọa độ thật
  longitude: { type: DataTypes.DECIMAL(11, 8), allowNull: true }, // Tọa độ thật
  is_default: { type: DataTypes.BOOLEAN, defaultValue: false } 
});

const SavedPromotion = sequelize.define('SavedPromotion', {
  id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true },
  customer_id: { type: DataTypes.UUID, allowNull: false } // UUID của khách hàng
});

const PromotionUsage = sequelize.define('PromotionUsage', {
  id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true },
  customer_id: { type: DataTypes.UUID, allowNull: false },
  promotion_id: { type: DataTypes.UUID, allowNull: false },
  // Nhân viên áp mã hộ khách: ảnh xác thực (VD lịch sử tư vấn trên điện thoại khách), ai áp, ở đâu, giảm bao nhiêu
  proof_url: { type: DataTypes.TEXT },
  applied_by: { type: DataTypes.UUID },
  applied_role: { type: DataTypes.STRING(20) },
  channel: { type: DataTypes.STRING(20) },        // ONLINE | CLINIC (hoá đơn sau khám) | COUNTER (NVBH bán tại quầy / đặt hộ)
  reference_id: { type: DataTypes.UUID },          // lịch khám hoặc đơn hàng
  discount_amount: { type: DataTypes.DECIMAL(12, 2) }
});

// Yêu cầu hoàn/trả hàng của khách sau khi đã nhận đơn giao GHN (NVBH xử lý).
// Bảng mới "OrderReturns" (bảng ReturnRequests cũ chưa từng dùng, sync thường không thêm cột nên không tái sử dụng)
const OrderReturn = sequelize.define('OrderReturn', {
  id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true },
  order_id: { type: DataTypes.UUID, allowNull: false },
  customer_id: { type: DataTypes.UUID, allowNull: false },
  items: { type: DataTypes.JSONB, allowNull: false }, // [{ order_detail_id, product_id, name, quantity, price }]
  reason: { type: DataTypes.ENUM('DAMAGED', 'WRONG_ITEM', 'DEFECTIVE', 'EXPIRED'), allowNull: false },
  description: { type: DataTypes.TEXT, allowNull: false },
  images: { type: DataTypes.JSONB, allowNull: false }, // URL ảnh bằng chứng (Cloudinary)
  // Cách xử lý khách chọn: EXCHANGE đổi hàng (mặc định) | REFUND hoàn tiền. Hàng khuyến mãi chỉ được đổi
  resolution: { type: DataTypes.STRING(10), allowNull: false, defaultValue: 'EXCHANGE' },
  exchange_order_id: { type: DataTypes.UUID }, // đơn giao hàng đổi (0đ) tạo khi kiểm tra hàng đạt
  // Tài khoản nhận hoàn tiền: chỉ bắt buộc khi hoàn tiền
  bank_name: { type: DataTypes.STRING },
  bank_account: { type: DataTypes.STRING(30) },
  bank_holder: { type: DataTypes.STRING },
  refund_amount: { type: DataTypes.DECIMAL(12, 2), allowNull: false }, // server tự tính khi khách gửi yêu cầu
  status: {
    // PENDING: chờ NVBH duyệt -> APPROVED: đã duyệt -> PICKING: GHN đang lấy hàng về kho
    // -> RECEIVED: kho đã nhận, chờ kiểm tra -> REFUNDED: đã hoàn tiền | EXCHANGED: đã tạo đơn giao hàng đổi
    // REJECTED: từ chối (khi duyệt hoặc khi kiểm tra hàng) | CANCELLED: khách tự hủy lúc còn chờ duyệt
    // REVIEW: chờ quản lý kiểm tra hàng; REFUND_PENDING: đạt, chờ CSKH chuyển khoản hoàn
    type: DataTypes.ENUM('PENDING', 'APPROVED', 'PICKING', 'RECEIVED', 'REVIEW', 'REFUND_PENDING', 'REFUNDED', 'EXCHANGED', 'REJECTED', 'CANCELLED'),
    defaultValue: 'PENDING'
  },
  reject_reason: { type: DataTypes.TEXT },
  tracking_code: { type: DataTypes.STRING }, // mã vận đơn GHN chiều khách -> kho
  ghn_status: { type: DataTypes.STRING },    // trạng thái thô GHN gửi qua webhook
  refund_ref: { type: DataTypes.STRING },    // mã giao dịch chuyển khoản hoàn tiền
  restocked: { type: DataTypes.BOOLEAN, defaultValue: false },
  handled_by: { type: DataTypes.UUID },      // NVBH thao tác gần nhất
  approved_at: { type: DataTypes.DATE },
  received_at: { type: DataTypes.DATE },
  refunded_at: { type: DataTypes.DATE },
  // Tiền hoàn tách 2 phần: tiền hàng (theo giá khách thực trả ở đơn gốc) và phí ship ban đầu (chỉ khi trả hết hàng của đơn gốc)
  refund_goods: { type: DataTypes.DECIMAL(12, 2) },
  refund_shipping: { type: DataTypes.DECIMAL(12, 2) },
  // Hoàn lần 2 trở đi: đơn bị trả là đơn giao hàng đổi của yêu cầu trước
  parent_return_id: { type: DataTypes.UUID },
  round: { type: DataTypes.INTEGER, defaultValue: 1 },
  // NVBH kiểm tra hàng nhận về: PASS đạt | FAIL không đạt (nghi lỗi do khách); restock: hàng còn bán lại được
  inspect_result: { type: DataTypes.STRING(10) },
  inspect_note: { type: DataTypes.TEXT },
  inspect_images: { type: DataTypes.JSONB },
  inspect_restock: { type: DataTypes.BOOLEAN },
  inspected_by: { type: DataTypes.UUID },
  inspected_at: { type: DataTypes.DATE },
  // Quản lý kiểm tra thực tế khi: hàng không đạt, hàng không nhập lại kho, hoặc hoàn lần 2 trở đi
  review_reasons: { type: DataTypes.JSONB },
  reviewed_by: { type: DataTypes.UUID },
  reviewed_at: { type: DataTypes.DATE },
  review_note: { type: DataTypes.TEXT },
  // NVBH chốt hoàn tiền => CSKH chuyển khoản và ghi mã giao dịch
  refund_requested_by: { type: DataTypes.UUID },
  refund_requested_at: { type: DataTypes.DATE },
  refunded_by: { type: DataTypes.UUID },
  pickup_fee: { type: DataTypes.INTEGER },   // phí GHN đơn lấy hàng hoàn (shop trả)
  // Hàng bị từ chối sau khi kiểm tra: gửi trả khách (khách trả ship) hoặc khách đến lấy
  back_method: { type: DataTypes.STRING(10) },        // SHIP | PICKUP
  back_status: { type: DataTypes.STRING(12) },        // SHIPPING | WAIT_PICKUP | DONE | DISPOSED
  back_tracking_code: { type: DataTypes.STRING },
  back_fee: { type: DataTypes.INTEGER },              // phí GHN gửi trả (người nhận trả)
  back_deadline: { type: DataTypes.DATE },            // hạn khách đến lấy
  back_done_at: { type: DataTypes.DATE },
  // Hàng lỗi không nhập lại kho: quản lý xử lý (hủy / trả nhà cung cấp)
  defect_action: { type: DataTypes.STRING(16) },      // DISPOSED | RETURN_SUPPLIER
  defect_note: { type: DataTypes.TEXT },
  defect_by: { type: DataTypes.UUID },
  defect_at: { type: DataTypes.DATE },
});

// THIẾT LẬP QUAN HỆ
Category.hasMany(Product, { foreignKey: 'category_id', onDelete: 'SET NULL' });
Product.belongsTo(Category, { foreignKey: 'category_id' });

Cart.hasMany(CartItem, { foreignKey: 'cart_id', onDelete: 'CASCADE' });
CartItem.belongsTo(Cart, { foreignKey: 'cart_id' });
Product.hasOne(ProductDetail, { foreignKey: 'product_id', onDelete: 'CASCADE' });
ProductDetail.belongsTo(Product, { foreignKey: 'product_id' });
Product.hasMany(CartItem, { foreignKey: 'product_id', onDelete: 'CASCADE' });
CartItem.belongsTo(Product, { foreignKey: 'product_id' });

Product.hasMany(Review, { foreignKey: 'product_id', onDelete: 'CASCADE' });
Review.belongsTo(Product, { foreignKey: 'product_id' });

Order.hasMany(OrderDetail, { foreignKey: 'order_id', onDelete: 'CASCADE' });
OrderDetail.belongsTo(Order, { foreignKey: 'order_id' });
Product.hasMany(OrderDetail, { foreignKey: 'product_id' });
OrderDetail.belongsTo(Product, { foreignKey: 'product_id' });

Order.hasMany(OrderReturn, { foreignKey: 'order_id', onDelete: 'CASCADE' });
OrderReturn.belongsTo(Order, { foreignKey: 'order_id' });

Promotion.hasMany(SavedPromotion, { foreignKey: 'promotion_id', onDelete: 'CASCADE' });
SavedPromotion.belongsTo(Promotion, { foreignKey: 'promotion_id' });

Promotion.hasMany(PromotionUsage, { foreignKey: 'promotion_id', onDelete: 'CASCADE' });
PromotionUsage.belongsTo(Promotion, { foreignKey: 'promotion_id' });

Product.hasOne(MaterialSpec, { foreignKey: 'product_id', onDelete: 'CASCADE' });
MaterialSpec.belongsTo(Product, { foreignKey: 'product_id' });
Product.hasMany(MaterialLot, { foreignKey: 'product_id', onDelete: 'CASCADE' });
MaterialLot.belongsTo(Product, { foreignKey: 'product_id' });
Product.hasMany(MaterialNorm, { foreignKey: 'product_id', onDelete: 'CASCADE' });
MaterialNorm.belongsTo(Product, { foreignKey: 'product_id' });

// Thông báo real-time cho trang quản trị
const { watch } = require('../utils/notify');
watch(Order, 'orders');
watch(OrderReturn, 'returns');
watch(InventoryRequest, 'purchase-requests');
watch(PurchaseOrder, 'purchase-orders');
watch(GoodsReceipt, 'goods-receipts');
watch(StockCount, 'stock-counts');
watch(StockCountDraft, 'stock-count-draft');

// Nhật ký thao tác: ghi lại dữ liệu bị thêm / sửa / xóa trong mỗi request (utils/audit.js)
const audit = require('../utils/audit');
audit.trackSequelize(sequelize, { exclude: ['Cart', 'CartItem', 'StockCountDraft'] });
const auditStore = audit.sequelizeStore(sequelize, DataTypes);

module.exports = { auditStore, sequelize, Category, Product, ProductDetail, Cart, CartItem, Review, Order, OrderDetail, InventoryRequest, MaterialSpec, MaterialNorm, MaterialLot, StockAdjustment, Supplier, PurchaseOrder, GoodsReceipt, StockCount, StockCountDraft, Promotion, UserAddress, SavedPromotion, PromotionUsage, OrderReturn };