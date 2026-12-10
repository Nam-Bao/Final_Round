// Nhật ký thao tác (quản lý / quản trị): ai đã làm gì, lúc nào, dữ liệu nào đổi từ giá trị nào sang giá trị nào.
// Mỗi service tự ghi nhật ký vào DB của mình (không sửa / xóa được); trang này gộp lại theo thời gian.
import React, { useEffect, useMemo, useState } from 'react';
import { Card, Table, Tag, Select, Input, Button, Space, Alert, DatePicker, Switch, Typography, Tooltip, message, Empty } from 'antd';
import { HistoryOutlined, ReloadOutlined, ArrowRightOutlined, CloseCircleOutlined } from '@ant-design/icons';
import axios from 'axios';
import dayjs from 'dayjs';
import { API_BASE } from '../config';

const auth = () => ({ headers: { Authorization: `Bearer ${sessionStorage.getItem('admin_token')}` } });
const LIMIT = 200;

const SERVICES = {
  identity: { label: 'Tài khoản & hồ sơ', color: 'blue' },
  booking: { label: 'Lịch hẹn & nhân sự', color: 'purple' },
  commerce: { label: 'Bán hàng & kho', color: 'orange' },
  media: { label: 'Nội dung website', color: 'cyan' },
  ai: { label: 'AI', color: 'magenta' },
};
const ROLE_LABEL = {
  ADMIN: 'Quản trị hệ thống', GEN_MANAGER: 'Quản lý chung', DOCTOR: 'Bác sĩ', CONSULTANT: 'Nhân viên CSKH',
  TECHNICIAN: 'Kỹ thuật viên', SALES: 'Nhân viên bán hàng', EXPERT: 'Chuyên gia', CUSTOMER: 'Khách hàng',
};
const ACTOR_TYPE = { SYSTEM: 'Hệ thống (tự động)', WEBHOOK: 'Thông báo từ đối tác', KIOSK: 'Máy chấm công', ANON: 'Khách chưa đăng nhập' };
const OP = { create: ['green', 'Thêm'], update: ['blue', 'Sửa'], delete: ['red', 'Xóa'], 'bulk-update': ['geekblue', 'Sửa nhiều'], 'bulk-delete': ['volcano', 'Xóa nhiều'] };
const MODEL_LABEL = {
  User: 'Tài khoản', Profile: 'Thông tin cá nhân', DoctorProfile: 'Hồ sơ bác sĩ', EmployeeRecord: 'Hồ sơ nhân sự', PatientProfile: 'Hồ sơ người khám',
  WalkInClaim: 'Mã liên kết hồ sơ', Attendance: 'Chấm công (cũ)', MedicalRecord: 'Bệnh án',
  TreatmentPackage: 'Gói liệu trình', WorkShift: 'Ca làm việc', ShiftRequest: 'Yêu cầu đổi / nghỉ ca', Appointment: 'Lịch hẹn',
  AppointmentCancellation: 'Hủy lịch hẹn', FollowUpLog: 'Gọi chăm sóc khách', AppointmentReview: 'Đánh giá buổi khám', ServiceReview: 'Đánh giá dịch vụ',
  CustomerPackage: 'Gói của khách', TreatmentSession: 'Buổi liệu trình', SpaService: 'Dịch vụ', ServiceSession: 'Buổi dịch vụ lẻ', Invoice: 'Hóa đơn',
  Transaction: 'Giao dịch', ExpertShift: 'Ca tư vấn chuyên gia', Consultation: 'Lịch tư vấn', ExpertPayout: 'Chi trả chuyên gia', PatientSafety: 'Sàng lọc an toàn',
  SafetySource: 'Nguồn quy tắc an toàn', SafetyTarget: 'Đối tượng quy tắc', SafetyRule: 'Quy tắc an toàn', SafetyRuleReview: 'Ý kiến bác sĩ về quy tắc',
  SafetyRuleEvent: 'Lịch sử quy tắc', AiReviewLog: 'AI rà soát đơn', SafetyOverride: 'Bỏ qua cảnh báo an toàn', BankTransaction: 'Giao dịch ngân hàng',
  RefundClaim: 'Yêu cầu hoàn tiền', AttendanceKiosk: 'Máy chấm công', AttendanceRecord: 'Lượt chấm công', ShiftHourOverride: 'Giờ ca làm',
  AttendanceCheckoutRequest: 'Yêu cầu ra ca', SalaryRate: 'Mức lương', Payroll: 'Bảng lương', PayrollItem: 'Dòng bảng lương', PayrollAdjustment: 'Điều chỉnh lương',
  DisciplinaryAction: 'Kỷ luật', AttendanceExplanation: 'Giải trình chấm công', PointTransaction: 'Điểm GlowSkin',
  Category: 'Danh mục', Product: 'Sản phẩm / vật tư', ProductDetail: 'Thông tin bán sản phẩm', Review: 'Đánh giá sản phẩm', Order: 'Đơn hàng', OrderDetail: 'Dòng đơn hàng',
  InventoryRequest: 'Đề xuất nhập hàng', MaterialLot: 'Lô hàng', StockAdjustment: 'Điều chỉnh kho', Supplier: 'Nhà cung cấp', PurchaseOrder: 'Đơn đặt hàng NCC',
  GoodsReceipt: 'Biên bản nhận hàng', StockCount: 'Phiếu kiểm kho', MaterialSpec: 'Quy cách vật tư', MaterialNorm: 'Định mức vật tư', Promotion: 'Khuyến mãi',
  UserAddress: 'Địa chỉ giao hàng', SavedPromotion: 'Mã khuyến mãi đã lưu', PromotionUsage: 'Lượt dùng khuyến mãi', OrderReturn: 'Đổi / trả hàng',
  Article: 'Bài viết', ArticleSubmission: 'Bài bác sĩ gửi', ArticleReview: 'Duyệt bài', Banner: 'Banner', Popup: 'Popup', ClinicInfo: 'Thông tin phòng khám',
};

// Tên trường tiếng Việt (trường không có trong danh sách giữ tên gốc)
const FIELD_LABEL = {
  code: 'Mã', status: 'Trạng thái', note: 'Ghi chú', reason: 'Lý do', description: 'Mô tả', name: 'Tên', title: 'Tiêu đề', type: 'Loại',
  full_name: 'Họ tên', phone: 'Số điện thoại', email: 'Email', gender: 'Giới tính', dob: 'Ngày sinh', relationship: 'Quan hệ', address: 'Địa chỉ',
  role: 'Vai trò', record_code: 'Mã hồ sơ', password_hash: 'Mật khẩu',
  appointment_date: 'Ngày hẹn', appointment_time: 'Giờ hẹn', date: 'Ngày', shift_type: 'Ca', symptoms: 'Triệu chứng', diagnosis: 'Chẩn đoán',
  doctor_notes: 'Ghi chú bác sĩ', follow_up_date: 'Ngày tái khám', session_number: 'Buổi số', cancel_reason: 'Lý do hủy',
  amount: 'Số tiền', price: 'Giá', total_amount: 'Tổng tiền', discount_amount: 'Giảm giá', shipping_fee: 'Phí ship', deposit_amount: 'Tiền cọc',
  payment_method: 'Hình thức thanh toán', paid_at: 'Thanh toán lúc', refund_amount: 'Số tiền hoàn', refund_ref: 'Mã giao dịch hoàn',
  lot_no: 'Số lô', unit_cost: 'Giá nhập', expiry_date: 'Hạn dùng', manufacture_date: 'Ngày sản xuất', quantity: 'Số lượng',
  quantity_left: 'Còn lại', quantity_received: 'Số lượng nhập', quantity_before: 'Trước điều chỉnh', quantity_after: 'Sau điều chỉnh',
  stock_quantity: 'Tồn kho', unit: 'Đơn vị', lines: 'Các dòng', items: 'Các mục', delivery_images: 'Ảnh phiếu giao', images: 'Ảnh',
  expected_date: 'Ngày giao dự kiến', completed_at: 'Hoàn tất lúc', reviewed_at: 'Kiểm tra lúc', review_note: 'Ghi chú kiểm tra',
  decision_note: 'Ghi chú duyệt', decided_at: 'Duyệt lúc', received_at: 'Nhận lúc', ordered_at: 'Đặt hàng lúc', hold_reason: 'Lý do tạm giữ',
  week: 'Kỳ kiểm', kind: 'Loại phiếu', month: 'Tháng', locked_at: 'Khóa lúc', content: 'Nội dung', summary: 'Tóm tắt', slug: 'Đường dẫn',
  // người thực hiện / liên quan (hiện tên)
  created_by: 'Người tạo', received_by: 'Người nhận', reviewed_by: 'Người kiểm tra', approver_id: 'Người duyệt', cancelled_by: 'Người hủy',
  adjusted_by: 'Người điều chỉnh', counted_by: 'Người đếm', ordered_by: 'Người đặt hàng', requester_id: 'Người đề xuất', claimed_by: 'Người ghi nhận',
  verified_by: 'Người xác minh', refunded_by: 'Người hoàn tiền', generated_by: 'Người lập', locked_by: 'Người khóa', paid_by: 'Người chi',
  customer_id: 'Khách hàng', doctor_id: 'Bác sĩ', employee_id: 'Nhân viên', consultant_id: 'Nhân viên CSKH', technician_id: 'Kỹ thuật viên',
  expert_id: 'Chuyên gia', user_id: 'Tài khoản', author_id: 'Tác giả',
  // liên kết tới bản ghi khác (hiện mã ngắn)
  product_id: 'Sản phẩm', supplier_id: 'Nhà cung cấp', purchase_order_id: 'Đơn đặt hàng', receipt_id: 'Biên bản nhận', purchase_request_id: 'Đề xuất nhập',
  appointment_id: 'Lịch hẹn', patient_profile_id: 'Hồ sơ người khám', order_id: 'Đơn hàng', invoice_id: 'Hóa đơn', package_id: 'Gói liệu trình',
  category_id: 'Danh mục', lot_id: 'Lô', request_id: 'Đề xuất', shift_id: 'Ca làm', payroll_id: 'Bảng lương', consultation_id: 'Lịch tư vấn',
};
const PERSON_FIELDS = new Set(['created_by', 'received_by', 'reviewed_by', 'approver_id', 'cancelled_by', 'adjusted_by', 'counted_by', 'ordered_by', 'requester_id',
  'claimed_by', 'verified_by', 'refunded_by', 'generated_by', 'locked_by', 'paid_by', 'customer_id', 'doctor_id', 'employee_id', 'consultant_id',
  'technician_id', 'expert_id', 'user_id', 'author_id']);
// Trạng thái hay gặp (giữ mã gốc mờ bên cạnh để tra cứu)
const VALUE_LABEL = {
  PENDING: 'Chờ xử lý', PENDING_PAYMENT: 'Chờ thanh toán', PENDING_REVIEW: 'Chờ quản lý kiểm tra', CONFIRMED: 'Đã xác nhận', CANCELLED: 'Đã hủy',
  COMPLETED: 'Hoàn thành', APPROVED: 'Đã duyệt', REJECTED: 'Từ chối', MATCHED: 'Khớp', REVIEWED: 'Đã xử lý', SENT: 'Đã gửi', PARTIAL: 'Nhận một phần',
  RECEIVED: 'Đã nhận', REFUNDED: 'Đã hoàn tiền', REFUND_PENDING: 'Chờ hoàn tiền', EXCHANGED: 'Đã đổi hàng', NO_SHOW: 'Khách không đến',
  IN_PROGRESS: 'Đang thực hiện', WAITING: 'Đang chờ', DRAFT: 'Nháp', LOCKED: 'Đã khóa', PAID: 'Đã chi trả', ACTIVE: 'Đang hoạt động',
  INACTIVE: 'Ngừng hoạt động', HIDDEN: 'Ẩn', PUBLISHED: 'Đã đăng', VERIFIED: 'Đã xác minh', DISPUTED: 'Sai lệch', SHIPPING: 'Đang giao',
  PROCESSING: 'Đang xử lý', ARRIVED: 'Đã đến', SCHEDULED: 'Đã xếp lịch', ATTENDED: 'Đã đi làm', ABSENT: 'Vắng',
  CASH: 'Tiền mặt', TRANSFER: 'Chuyển khoản', VIETQR: 'Chuyển khoản VietQR', POINTS: 'Điểm GlowSkin', COD: 'Thanh toán khi nhận hàng',
  MALE: 'Nam', FEMALE: 'Nữ', OTHER: 'Khác', MORNING: 'Sáng', AFTERNOON: 'Chiều', EVENING: 'Tối', MATERIAL: 'Vật tư', PRODUCT: 'Mỹ phẩm',
  ...ROLE_LABEL,
};
const MONEY_FIELDS = /^(amount|price|unit_cost|total_amount|discount_amount|shipping_fee|deposit_amount|refund_amount|refund_goods|refund_shipping|paid_total|budget|base_salary|rate|ghn_fee|pickup_fee|back_fee|promotional_price)$/;
const UUID_ONLY = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isEmpty = (v) => v === null || v === undefined || v === '' || v === '[]' || v === '{}' || (Array.isArray(v) && !v.length);
const fieldOrder = (f) => (PERSON_FIELDS.has(f) ? 1 : /_id$/.test(f) ? 2 : 0); // thông tin chính trước, người liên quan, rồi mã liên kết

function Value({ field, v, actors }) {
  if (isEmpty(v)) return <Typography.Text type="secondary">(trống)</Typography.Text>;
  if (v === '***') return <Typography.Text type="secondary">(ẩn vì bảo mật)</Typography.Text>;
  if (typeof v === 'boolean') return v ? 'Có' : 'Không';
  const s = typeof v === 'object' ? JSON.stringify(v) : String(v);
  if (UUID_ONLY.test(s)) {
    const a = PERSON_FIELDS.has(field) ? actors[s] : null;
    return a
      ? <span>{a.name} <Typography.Text type="secondary" className="text-xs">({a.role_label})</Typography.Text></span>
      : <Typography.Text type="secondary" className="font-mono" copyable={{ text: s }}>#{s.slice(0, 8)}</Typography.Text>;
  }
  if (/^[[{]/.test(s)) {
    // Danh sách / dữ liệu lồng nhau: lưu dạng rút gọn, mở ra để xem
    let n = null;
    try { const parsed = JSON.parse(s); if (Array.isArray(parsed)) n = parsed.length; } catch { /* chuỗi đã cắt bớt */ }
    return (
      <details>
        <summary className="cursor-pointer text-blue-600">{n != null ? `${n} mục` : 'Dữ liệu chi tiết'} (bấm để xem)</summary>
        <div className="font-mono text-gray-600 whitespace-pre-wrap break-all mt-1">{s}</div>
      </details>
    );
  }
  if (MONEY_FIELDS.test(field) && /^-?\d+(\.\d+)?$/.test(s)) return `${Math.round(Number(s)).toLocaleString('vi-VN')}đ`;
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(s)) return dayjs(s).format('HH:mm:ss DD/MM/YYYY');
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return dayjs(s).format('DD/MM/YYYY');
  if (VALUE_LABEL[s]) return <span>{VALUE_LABEL[s]} <Typography.Text type="secondary" className="text-xs">({s})</Typography.Text></span>;
  return s;
}

const FieldName = ({ f }) => (FIELD_LABEL[f] ? <Tooltip title={f}><span>{FIELD_LABEL[f]}</span></Tooltip> : <span className="font-mono">{f}</span>);

// Mã người dùng trong chi tiết thay đổi (để tra tên)
const personIds = (rows) => rows.flatMap((r) => (r.changes || []).flatMap((c) => {
  const vals = c.op === 'update' ? Object.entries(c.diff || {}).flatMap(([f, [a, b]]) => [[f, a], [f, b]]) : Object.entries(c.values || c.set || {});
  return vals.filter(([f, v]) => PERSON_FIELDS.has(f) && UUID_ONLY.test(String(v))).map(([, v]) => String(v));
}));

function ChangeList({ row, actors }) {
  const changes = row.changes || [];
  return (
    <div className="space-y-3">
      {!changes.length && <Typography.Text type="secondary">Không có thay đổi dữ liệu chi tiết (thao tác chỉ ghi theo tên).</Typography.Text>}
      {changes.map((c, i) => {
        const [color, label] = OP[c.op] || ['default', c.op];
        const raw = c.op === 'update' ? Object.entries(c.diff || {}) : c.op === 'create' ? Object.entries(c.values || {}) : c.op === 'bulk-update' ? Object.entries(c.set || {}) : [];
        const fields = raw.filter(([, v]) => c.op === 'update' || !isEmpty(v)).sort(([a], [b]) => fieldOrder(a) - fieldOrder(b));
        return (
          <div key={i} className="border border-gray-200 rounded-lg p-2 bg-white">
            <Space wrap size={4} className="mb-1">
              <Tag color={color}>{label}</Tag>
              <span className="font-medium">{MODEL_LABEL[c.model] || c.model}</span>
              {c.id && <Typography.Text type="secondary" copyable={{ text: c.id }} className="text-xs">#{String(c.id).slice(0, 8)}</Typography.Text>}
              {c.where && <Typography.Text type="secondary" className="text-xs">điều kiện: {String(c.where)}</Typography.Text>}
            </Space>
            {fields.length > 0 && (
              <table className="text-xs w-full">
                <tbody>
                  {fields.map(([f, v]) => (
                    <tr key={f} className="border-t border-gray-100 align-top">
                      <td className="py-1 pr-3 text-gray-500 whitespace-nowrap w-48"><FieldName f={f} /></td>
                      {c.op === 'update'
                        ? <td className="py-1 break-all"><span className="line-through text-red-500"><Value field={f} v={v[0]} actors={actors} /></span> <ArrowRightOutlined className="mx-1 text-gray-400" /> <span className="text-green-700"><Value field={f} v={v[1]} actors={actors} /></span></td>
                        : <td className="py-1 break-all"><Value field={f} v={v} actors={actors} /></td>}
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        );
      })}
      {row.request && (
        <details>
          <summary className="cursor-pointer text-xs text-gray-500">Dữ liệu gửi lên (đã ẩn mật khẩu, mã OTP, mã liên kết)</summary>
          <pre className="text-xs bg-gray-50 p-2 rounded mt-1 whitespace-pre-wrap break-all">{JSON.stringify(row.request, null, 2)}</pre>
        </details>
      )}
      <Typography.Text type="secondary" className="text-xs">{row.method} {row.path} · mã phản hồi {row.status}{row.ip ? ` · IP ${row.ip}` : ''}</Typography.Text>
    </div>
  );
}

export default function AuditLogPage() {
  const [range, setRange] = useState([dayjs().subtract(6, 'day').startOf('day'), dayjs().endOf('day')]);
  const [service, setService] = useState();
  const [q, setQ] = useState('');
  const [resourceId, setResourceId] = useState('');
  const [actorId, setActorId] = useState();
  const [staffOnly, setStaffOnly] = useState(false);
  const [applied, setApplied] = useState({ q: '', resourceId: '' }); // ô tìm kiếm chỉ áp dụng khi bấm tìm
  const [rows, setRows] = useState([]);
  const [cutoff, setCutoff] = useState(null); // còn bản ghi cũ hơn mốc này chưa tải
  const [failed, setFailed] = useState([]);
  const [actors, setActors] = useState({});
  const [loading, setLoading] = useState(false);

  const fetchPage = async (before) => {
    const svcs = service ? [service] : Object.keys(SERVICES);
    const params = {
      from: range[0].toISOString(), to: range[1].toISOString(), before: before || undefined, q: applied.q.trim() || undefined,
      resource_id: applied.resourceId.trim() || undefined, actor_id: actorId || undefined, staff_only: staffOnly ? 1 : undefined, limit: LIMIT,
    };
    const results = await Promise.allSettled(svcs.map((s) => axios.get(`${API_BASE}/api/${s}/audit-logs`, { ...auth(), params })));
    const got = [];
    const bad = [];
    let next = null;
    results.forEach((r, i) => {
      if (r.status !== 'fulfilled') { bad.push(svcs[i]); return; }
      const list = r.value.data?.data || [];
      got.push(...list.map((x) => ({ ...x, key: `${x.service}:${x.id}` })));
      // Service còn bản ghi cũ hơn => chỉ hiện tới bản ghi cũ nhất đã tải của nó, lần sau tải tiếp từ mốc đó
      if (list.length >= LIMIT) { const oldest = list[list.length - 1].at; if (!next || oldest > next) next = oldest; }
    });
    const shown = next ? got.filter((x) => x.at >= next) : got;
    return { rows: shown.sort((a, b) => (a.at < b.at ? 1 : -1)), next, bad };
  };

  const loadActors = async (list) => {
    const ids = [...new Set([...list.map((r) => r.actor_id), ...personIds(list)].filter((id) => id && !actors[id]))];
    if (!ids.length) return;
    for (let i = 0; i < ids.length; i += 300) { // API nhận tối đa 300 mã mỗi lần
      try {
        const res = await axios.get(`${API_BASE}/api/identity/users/audit-actors`, { ...auth(), params: { ids: ids.slice(i, i + 300).join(',') } });
        setActors((m) => ({ ...m, ...Object.fromEntries((res.data?.data || []).map((u) => [u.id, u])) }));
      } catch { /* thiếu tên vẫn hiện mã người dùng */ }
    }
  };

  const load = async () => {
    if (!range?.[0] || !range?.[1]) return;
    setLoading(true);
    try {
      const page = await fetchPage(null);
      setRows(page.rows); setCutoff(page.next); setFailed(page.bad);
      loadActors(page.rows);
    } catch (e) { message.error(e.response?.data?.message || 'Không tải được nhật ký'); } finally { setLoading(false); }
  };
  const loadMore = async () => {
    setLoading(true);
    try {
      const page = await fetchPage(cutoff);
      setRows((old) => { const seen = new Set(old.map((r) => r.key)); return [...old, ...page.rows.filter((r) => !seen.has(r.key))]; });
      setCutoff(page.next); setFailed(page.bad);
      loadActors(page.rows);
    } catch (e) { message.error(e.response?.data?.message || 'Không tải được nhật ký'); } finally { setLoading(false); }
  };
  useEffect(() => { load(); }, [range, service, actorId, staffOnly, applied]);

  const actorOptions = useMemo(() => {
    const ids = [...new Set([...rows.map((r) => r.actor_id).filter(Boolean), ...(actorId ? [actorId] : [])])];
    return ids.map((id) => ({ value: id, label: actors[id] ? `${actors[id].name} (${actors[id].role_label})` : id.slice(0, 8) }));
  }, [rows, actors, actorId]);

  const actorCell = (r) => {
    if (r.actor_type === 'USER') {
      const a = actors[r.actor_id];
      return (
        <div>
          <a className="font-medium" onClick={(e) => { e.stopPropagation(); setActorId(r.actor_id); }}>{a?.name || `#${String(r.actor_id).slice(0, 8)}`}</a>
          <div className="text-xs text-gray-500">{a?.role_label || ROLE_LABEL[r.actor_role] || r.actor_role}</div>
        </div>
      );
    }
    return <div><span>{ACTOR_TYPE[r.actor_type] || r.actor_type}</span>{r.actor_role && <div className="text-xs text-gray-500">{r.actor_role}</div>}</div>;
  };

  const changeSummary = (r) => {
    const c = r.changes || [];
    if (!c.length) return <Typography.Text type="secondary" className="text-xs">—</Typography.Text>;
    const names = [...new Set(c.map((x) => MODEL_LABEL[x.model] || x.model))];
    return <span className="text-xs">{c.length} thay đổi: {names.slice(0, 3).join(', ')}{names.length > 3 ? '…' : ''}</span>;
  };

  return (
    <Card title={<span><HistoryOutlined /> Nhật ký thao tác</span>} extra={<Button icon={<ReloadOutlined />} onClick={load}>Tải lại</Button>}>
      <Alert type="info" showIcon className="mb-4"
        title="Ghi lại mọi thao tác thêm / sửa / xóa dữ liệu và các lần đăng nhập: ai làm, lúc nào, dữ liệu đổi từ giá trị nào sang giá trị nào."
        description="Nhật ký chỉ được thêm, không ai sửa hoặc xóa được (kể cả quản trị). Không lưu mật khẩu, mã OTP, mã liên kết, dữ liệu khuôn mặt. Bấm vào một dòng để xem chi tiết thay đổi." />
      <Space wrap className="mb-3">
        <DatePicker.RangePicker allowClear={false} format="DD/MM/YYYY" value={range}
          onChange={(v) => v && setRange([v[0].startOf('day'), v[1].endOf('day')])}
          presets={[{ label: 'Hôm nay', value: [dayjs().startOf('day'), dayjs().endOf('day')] }, { label: '7 ngày', value: [dayjs().subtract(6, 'day').startOf('day'), dayjs().endOf('day')] }, { label: '30 ngày', value: [dayjs().subtract(29, 'day').startOf('day'), dayjs().endOf('day')] }]} />
        <Select allowClear placeholder="Phân hệ" className="w-48" value={service} onChange={setService}
          options={Object.entries(SERVICES).map(([value, s]) => ({ value, label: s.label }))} />
        <Select allowClear showSearch optionFilterProp="label" placeholder="Người thực hiện" className="w-60" value={actorId} onChange={setActorId} options={actorOptions} />
        <Input.Search allowClear placeholder="Tìm tên thao tác" className="w-56" value={q} onChange={(e) => setQ(e.target.value)} onSearch={(v) => setApplied((a) => ({ ...a, q: v }))} />
        <Input.Search allowClear placeholder="Mã đối tượng (VD mã lịch hẹn)" className="w-64" value={resourceId} onChange={(e) => setResourceId(e.target.value)} onSearch={(v) => setApplied((a) => ({ ...a, resourceId: v }))} />
        <Space size={4}><Switch size="small" checked={staffOnly} onChange={setStaffOnly} /><span className="text-sm">Chỉ nhân viên</span></Space>
      </Space>
      {failed.length > 0 && (
        <Alert type="warning" showIcon icon={<CloseCircleOutlined />} className="mb-3"
          title={`Không tải được nhật ký của: ${failed.map((s) => SERVICES[s]?.label || s).join(', ')} (phân hệ chưa chạy hoặc chưa khởi động lại).`} />
      )}
      <Table rowKey="key" size="middle" loading={loading} dataSource={rows} pagination={{ pageSize: 50, showSizeChanger: false }}
        locale={{ emptyText: <Empty description="Không có thao tác nào trong khoảng thời gian này" /> }}
        expandable={{ expandRowByClick: true, expandedRowRender: (r) => <ChangeList row={r} actors={actors} /> }}
        columns={[
          { title: 'Thời gian', dataIndex: 'at', width: 150, render: (v) => dayjs(v).format('HH:mm:ss DD/MM/YYYY') },
          { title: 'Người thực hiện', key: 'actor', width: 200, render: (_, r) => actorCell(r) },
          { title: 'Thao tác', key: 'action', render: (_, r) => (
            <div>
              <span className={/thất bại/i.test(r.action) ? 'text-red-600 font-medium' : 'font-medium'}>{r.action}</span>
              <div><Tag color={SERVICES[r.service]?.color} className="text-xs mt-1">{SERVICES[r.service]?.label || r.service}</Tag></div>
            </div>
          ) },
          { title: 'Đối tượng', dataIndex: 'resource_id', width: 120, render: (v) => v
            ? <Tooltip title="Lọc theo đối tượng này"><a className="text-xs font-mono" onClick={(e) => { e.stopPropagation(); setResourceId(v); setApplied((a) => ({ ...a, resourceId: v })); }}>#{String(v).slice(0, 8)}</a></Tooltip>
            : '—' },
          { title: 'Thay đổi', key: 'changes', width: 230, render: (_, r) => changeSummary(r) },
        ]} />
      {cutoff && (
        <div className="text-center mt-3">
          <Button loading={loading} onClick={loadMore}>Tải thêm thao tác cũ hơn</Button>
        </div>
      )}
    </Card>
  );
}
