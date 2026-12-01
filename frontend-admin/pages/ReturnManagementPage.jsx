import React, { useState, useEffect } from 'react';
import { Table, Tag, Drawer, Descriptions, Image, Button, Space, Modal, Input, Checkbox, Segmented, Steps, Popconfirm, Radio, Alert, Select, message } from 'antd';
import { Undo2 } from 'lucide-react';
import axios from 'axios';
import RefundTransferNote from '../components/RefundTransferNote';
import { PhotoInput } from '../components/purchasing/ReceiveTab';
import { useLiveRefresh } from '../components/Notifications';
import { API_BASE } from '../config';

const API = `${API_BASE}/api/commerce/returns`;
const authConfig = () => ({ headers: { Authorization: `Bearer ${sessionStorage.getItem('admin_token')}` } });
const me = () => { try { return JSON.parse(sessionStorage.getItem('admin_user') || '{}') || {}; } catch { return {}; } };
const vnd = (n) => `${Number(n || 0).toLocaleString('vi-VN')} ₫`;
const fmtDate = (d) => (d ? new Date(d).toLocaleString('vi-VN') : '');
const code = (id) => String(id || '').substring(0, 8).toUpperCase();

const STATUS = {
  PENDING: { label: 'Chờ duyệt', color: 'gold' },
  APPROVED: { label: 'Đã duyệt - chờ tạo GHN', color: 'cyan' },
  PICKING: { label: 'GHN đang lấy hàng', color: 'geekblue' },
  RECEIVED: { label: 'Kho đã nhận - chờ kiểm tra', color: 'blue' },
  REVIEW: { label: 'Chờ quản lý kiểm tra', color: 'volcano' },
  REFUND_PENDING: { label: 'Chờ CSKH chuyển khoản', color: 'purple' },
  REFUNDED: { label: 'Đã hoàn tiền', color: 'green' },
  EXCHANGED: { label: 'Đã đổi hàng', color: 'green' },
  REJECTED: { label: 'Từ chối', color: 'red' },
  CANCELLED: { label: 'Khách đã hủy', color: 'default' },
};
const REASONS = {
  DAMAGED: 'Móp, vỡ, rò rỉ khi vận chuyển',
  WRONG_ITEM: 'Giao sai sản phẩm / phân loại',
  DEFECTIVE: 'Sản phẩm lỗi',
  EXPIRED: 'Hết hạn / không có hạn sử dụng',
};
// Nhãn ngắn cho thanh bước trong ngăn chi tiết
const STEP_LABEL = { PENDING: 'Chờ duyệt', APPROVED: 'Đã duyệt', PICKING: 'Lấy hàng', RECEIVED: 'Kiểm hàng', REVIEW: 'Quản lý xem', REFUND_PENDING: 'CSKH hoàn', REFUNDED: 'Đã hoàn', EXCHANGED: 'Đã đổi' };
const REVIEW_REASONS = { NOT_PASS: 'NVBH đánh giá không đạt', NOT_RESTOCK: 'Hàng lỗi không nhập lại kho', REPEAT: 'Hoàn lần 2 trở đi' };
const BACK = { SHIPPING: 'GHN đang gửi trả khách', WAIT_PICKUP: 'Chờ khách đến lấy', DONE: 'Khách đã nhận lại', DISPOSED: 'Quá hạn, đã hủy' };
const DEFECT_ACTIONS = { DISPOSED: 'Hủy hàng', RETURN_SUPPLIER: 'Trả nhà cung cấp' };

// Bước theo cách xử lý: có bước quản lý kiểm tra khi cần; hoàn tiền chuyển khoản có thêm bước CSKH chuyển
const stepsOf = (r) => {
  const tail = r?.resolution === 'REFUND' ? (r.paid_by_points ? ['REFUNDED'] : ['REFUND_PENDING', 'REFUNDED']) : ['EXCHANGED'];
  return ['PENDING', 'APPROVED', 'PICKING', 'RECEIVED', ...((r?.review_reasons || []).length ? ['REVIEW'] : []), ...tail];
};
const stepIndexOf = (r) => {
  const steps = stepsOf(r);
  if (r.status === 'RECEIVED' && r.reviewed_at) return steps.indexOf('REVIEW') + 1;
  if (r.status === 'RECEIVED' && r.inspect_result) return steps.indexOf('RECEIVED') + 1;
  return steps.indexOf(r.status);
};
const hasSale = (r) => (r?.items || []).some((i) => i.is_sale);
const isManager = (role) => ['ADMIN', 'GEN_MANAGER'].includes(role);
const TODO_STATUSES = ['PENDING', 'APPROVED', 'PICKING', 'RECEIVED', 'REVIEW', 'REFUND_PENDING'];
const needsSendBack = (r) => r.status === 'REJECTED' && r.received_at && (!r.back_method || ['WAIT_PICKUP', 'SHIPPING'].includes(r.back_status));
const isTodo = (r) => TODO_STATUSES.includes(r.status) || needsSendBack(r);

// NVBH xử lý hoàn/trả: duyệt hồ sơ -> GHN lấy hàng -> kiểm tra hàng (ảnh + nhận xét) -> [quản lý kiểm tra] -> đổi hàng / chốt hoàn tiền (CSKH chuyển khoản)
export default function ReturnManagementPage() {
  const user = me();
  const manager = isManager(user.role);
  const [returns, setReturns] = useState([]);
  const [defects, setDefects] = useState([]);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState('TODO');
  const [selectedId, setSelectedId] = useState(null);
  const [acting, setActing] = useState(false);
  const [rejectOpen, setRejectOpen] = useState(false);
  const [rejectReason, setRejectReason] = useState('');
  const [refundOpen, setRefundOpen] = useState(false);
  const [refundRef, setRefundRef] = useState('');
  const [exchangeOpen, setExchangeOpen] = useState(false);
  const [exchangeLines, setExchangeLines] = useState([]); // [{ product_id, quantity }]
  const [products, setProducts] = useState([]);
  const [toRefundOpen, setToRefundOpen] = useState(false);
  const [bank, setBank] = useState({ bank_name: '', bank_account: '', bank_holder: '' });
  const [inspect, setInspect] = useState(null);   // { result, restock, note, images, reject_reason }
  const [review, setReview] = useState(null);     // { checked, result, restock, note, reject_reason }
  const [defect, setDefect] = useState(null);     // { id, action, note }

  const openExchange = async () => {
    setExchangeLines(selected.items.map((i) => ({ product_id: i.product_id, quantity: i.quantity })));
    setExchangeOpen(true);
    if (!products.length) {
      axios.get(`${API_BASE}/api/commerce/products/shop`).then((r) => setProducts(r.data.data || [])).catch(() => {});
    }
  };
  const fetchReturns = async () => {
    try {
      const [res, def] = await Promise.all([
        axios.get(`${API}/admin`, authConfig()),
        manager ? axios.get(`${API}/admin/defects`, authConfig()) : Promise.resolve({ data: { data: [] } }),
      ]);
      setReturns(res.data.data || []);
      setDefects(def.data.data || []);
    } catch (error) {
      message.error(error.response?.data?.message || 'Lỗi tải danh sách hoàn trả');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { fetchReturns(); }, []);
  useLiveRefresh(['returns', 'orders'], fetchReturns);

  const selected = returns.find((r) => r.id === selectedId);
  // Giá trị đổi: cùng sản phẩm tính theo giá khách đã mua, sản phẩm khác theo giá niêm yết (server tính lại theo giá bán hiện tại)
  const returnedValue = selected ? selected.items.reduce((s, i) => s + Number(i.price) * i.quantity, 0) : 0;
  const priceOf = (pid) => Number(selected?.items.find((i) => i.product_id === pid)?.price ?? products.find((p) => p.id === pid)?.price ?? 0);
  const exchangeValue = exchangeLines.reduce((s, l) => s + priceOf(l.product_id) * (l.quantity || 0), 0);
  const shown = returns.filter((r) => filter === 'ALL' || (filter === 'TODO' ? isTodo(r) : !isTodo(r)));
  const FILTERS = [
    { value: 'TODO', label: `Cần xử lý (${returns.filter(isTodo).length})` },
    { value: 'ALL', label: `Tất cả (${returns.length})` },
    { value: 'DONE', label: `Đã đóng (${returns.filter((r) => !isTodo(r)).length})` },
    ...(manager ? [{ value: 'DEFECTS', label: `Hàng lỗi chờ xử lý (${defects.length})` }] : []),
  ];

  const act = async (path, body = {}, id = selected?.id) => {
    setActing(true);
    try {
      const res = await axios.put(`${API}/admin/${id}/${path}`, body, authConfig());
      message.success(res.data.message);
      await fetchReturns();
      return true;
    } catch (error) {
      message.error(error.response?.data?.message || 'Thao tác thất bại');
      return false;
    } finally {
      setActing(false);
    }
  };

  const columns = [
    { title: 'Mã đơn', render: (_, r) => <span><b>#{code(r.order_id)}</b>{r.round >= 2 && <Tag color="magenta" className="ml-1">Lần {r.round}</Tag>}</span> },
    { title: 'Khách', render: (_, r) => <div>{r.Order?.recipient_name}<div className="text-xs text-slate-500">{r.Order?.shipping_phone}</div></div> },
    { title: 'Lý do', dataIndex: 'reason', render: (v) => REASONS[v] || v },
    { title: 'Cách xử lý', render: (_, r) => (r.resolution === 'REFUND'
      ? <span><Tag color="blue">Hoàn tiền</Tag><b className="text-blue-600">{vnd(r.refund_amount)}</b></span>
      : <span><Tag color="purple">Đổi hàng</Tag>{hasSale(r) && <Tag color="orange">Khuyến mãi</Tag>}</span>) },
    { title: 'Gửi lúc', dataIndex: 'createdAt', render: fmtDate },
    { title: 'Trạng thái', dataIndex: 'status', render: (v, r) => (
      <span><Tag color={STATUS[v]?.color}>{STATUS[v]?.label || v}</Tag>{r.back_status && <Tag>{BACK[r.back_status]}</Tag>}</span>) },
  ];
  const defectColumns = [
    { title: 'Mã đơn', render: (_, r) => <b>#{code(r.order_id)}</b> },
    { title: 'Hàng', render: (_, r) => r.trace.map((t) => (
      <div key={t.name} className="text-sm">{t.name} x{t.quantity}
        <div className="text-xs text-slate-500">{t.lots.map((l) => `Lô ${l.lot_no}${l.supplier ? ` · ${l.supplier}` : ''}`).join('; ') || 'Không rõ lô'} · giá nhập {t.unit_cost != null ? vnd(t.unit_cost) : 'chưa có'}</div>
      </div>)) },
    { title: 'Tình trạng', render: (_, r) => (r.status === 'REJECTED'
      ? <Tag color={r.overdue ? 'red' : 'gold'}>{r.overdue ? 'Khách quá hạn đến lấy' : `Chờ khách lấy đến ${new Date(r.back_deadline).toLocaleDateString('vi-VN')}`}</Tag>
      : <Tag color="volcano">Hàng lỗi không nhập lại kho ({STATUS[r.status]?.label})</Tag>) },
    { title: 'Nhận xét kiểm hàng', render: (_, r) => <span className="text-xs">{r.review_note || r.inspect_note}</span> },
    { title: '', render: (_, r) => (r.status !== 'REJECTED' || r.overdue
      ? <Button size="small" onClick={() => setDefect({ id: r.id, action: r.status === 'REJECTED' ? 'DISPOSED' : 'RETURN_SUPPLIER', note: '', onlyDispose: r.status === 'REJECTED' })}>Xử lý</Button>
      : null) },
  ];

  return (
    <div className="p-6 bg-slate-50 min-h-screen">
      <div className="flex items-center justify-between mb-4 flex-wrap gap-2">
        <h1 className="text-2xl font-bold text-slate-800 flex items-center gap-2"><Undo2 className="w-6 h-6" /> Quản lý hoàn / trả hàng</h1>
        <Segmented options={FILTERS} value={filter} onChange={setFilter} />
      </div>

      {filter === 'DEFECTS' ? (
        <>
          <Alert className="mb-3" type="info" showIcon message="Hàng khách trả bị lỗi, không nhập lại kho: kiểm tra thực tế rồi hủy hàng hoặc trả nhà cung cấp (theo lô, nhà cung cấp ghi bên dưới). Hàng không đạt khách không đến lấy quá hạn thì hủy." />
          <Table rowKey="id" loading={loading} columns={defectColumns} dataSource={defects} size="middle" locale={{ emptyText: 'Không có hàng lỗi chờ xử lý' }} />
        </>
      ) : (
        <Table rowKey="id" loading={loading} columns={columns} dataSource={shown} size="middle"
          onRow={(r) => ({ onClick: () => setSelectedId(r.id), className: 'cursor-pointer' })}
          locale={{ emptyText: 'Không có yêu cầu hoàn trả' }} />
      )}

      <Drawer title={selected ? `Hoàn trả đơn #${code(selected.order_id)}${selected.round >= 2 ? ` (lần ${selected.round})` : ''}` : ''} width={640}
        open={!!selected} onClose={() => setSelectedId(null)} destroyOnHidden>
        {selected && (
          <div className="space-y-4">
            {['REJECTED', 'CANCELLED'].includes(selected.status) ? (
              <Space><Tag color={STATUS[selected.status].color} className="text-sm">{STATUS[selected.status].label}</Tag>{selected.back_status && <Tag>{BACK[selected.back_status]}</Tag>}</Space>
            ) : (
              <Steps size="small" labelPlacement="vertical" current={stepIndexOf(selected)} items={stepsOf(selected).map((s) => ({ title: STEP_LABEL[s] }))} />
            )}
            {selected.round >= 2 && <Alert type="warning" showIcon message={`Khách trả lại đơn giao hàng đổi (lần ${selected.round}). Tiền hoàn tính theo số tiền khách thực trả ở đơn gốc; quản lý kiểm tra hàng trước khi chốt.`} />}

            <Descriptions column={1} size="small" bordered>
              <Descriptions.Item label="Khách / SĐT">{selected.Order?.recipient_name} · {selected.Order?.shipping_phone}</Descriptions.Item>
              <Descriptions.Item label="Địa chỉ lấy hàng">{selected.Order?.shipping_address}</Descriptions.Item>
              <Descriptions.Item label="Sản phẩm trả">
                {selected.items.map((i) => <div key={i.order_detail_id}>{i.name} x{i.quantity} ({vnd(i.price)}) {i.is_sale && <Tag color="orange">Khuyến mãi: chỉ đổi</Tag>}</div>)}
              </Descriptions.Item>
              <Descriptions.Item label="Khách chọn">{selected.resolution === 'REFUND' ? <Tag color="blue">Hoàn tiền</Tag> : <Tag color="purple">Đổi sản phẩm</Tag>}</Descriptions.Item>
              {selected.exchange_order_id && <Descriptions.Item label="Đơn giao hàng đổi"><b>#{code(selected.exchange_order_id)}</b> (xử lý ở Quản lý đơn hàng) {selected.restocked && <Tag color="green">Đã nhập lại kho</Tag>}</Descriptions.Item>}
              <Descriptions.Item label="Lý do">{REASONS[selected.reason] || selected.reason}</Descriptions.Item>
              <Descriptions.Item label="Mô tả của khách">{selected.description}</Descriptions.Item>
              {selected.resolution === 'REFUND' && (
                <Descriptions.Item label="Số tiền hoàn">
                  <b className="text-blue-600">{selected.paid_by_points ? 'Hoàn điểm tương ứng ' : ''}{vnd(selected.refund_amount)}</b>
                  <div className="text-xs text-slate-500">Tiền hàng {vnd(selected.refund_goods ?? selected.refund_amount)}{Number(selected.refund_shipping) > 0 ? ` + phí ship ban đầu ${vnd(selected.refund_shipping)} (trả hết hàng của đơn)` : ''}</div>
                </Descriptions.Item>
              )}
              {selected.resolution === 'REFUND' && !selected.paid_by_points && <Descriptions.Item label="Nhận hoàn tiền">{selected.bank_name} · {selected.bank_account} · {selected.bank_holder}</Descriptions.Item>}
              {selected.tracking_code && <Descriptions.Item label="Vận đơn GHN lấy hàng">{selected.tracking_code} {selected.ghn_status && <Tag>{selected.ghn_status}</Tag>}{selected.pickup_fee != null && <span className="text-xs text-slate-500"> · phí shop trả {vnd(selected.pickup_fee)}</span>}</Descriptions.Item>}
              {selected.inspect_result && (
                <Descriptions.Item label="Kiểm tra hàng (NVBH)">
                  <Tag color={selected.inspect_result === 'PASS' ? 'green' : 'red'}>{selected.inspect_result === 'PASS' ? 'Đạt' : 'Không đạt'}</Tag>
                  {selected.inspect_result === 'PASS' && <Tag color={selected.inspect_restock ? 'green' : 'volcano'}>{selected.inspect_restock ? 'Nhập lại kho' : 'Hàng lỗi, không nhập kho'}</Tag>}
                  <div className="text-sm mt-1">{selected.inspect_note}</div>
                  <Image.PreviewGroup><Space wrap className="mt-1">{(selected.inspect_images || []).map((u) => <Image key={u} src={u} width={64} height={64} className="object-cover rounded" />)}</Space></Image.PreviewGroup>
                  {(selected.review_reasons || []).length > 0 && <div className="text-xs text-amber-700 mt-1">Cần quản lý kiểm tra: {selected.review_reasons.map((k) => REVIEW_REASONS[k] || k).join('; ')}</div>}
                </Descriptions.Item>
              )}
              {selected.reviewed_at && <Descriptions.Item label="Quản lý kiểm tra">{fmtDate(selected.reviewed_at)} · {selected.review_note}</Descriptions.Item>}
              {selected.refund_ref && <Descriptions.Item label="Mã GD hoàn tiền">{selected.refund_ref} {selected.restocked && <Tag color="green">Đã nhập lại kho</Tag>}</Descriptions.Item>}
              {selected.reject_reason && <Descriptions.Item label={selected.status === 'REVIEW' ? 'Lý do từ chối (NVBH đề xuất)' : 'Lý do từ chối'}>{selected.reject_reason}</Descriptions.Item>}
              {selected.back_method && (
                <Descriptions.Item label="Trả hàng cho khách">
                  {selected.back_method === 'SHIP' ? `Gửi GHN ${selected.back_tracking_code || ''}${selected.back_fee != null ? ` (khách trả ship ${vnd(selected.back_fee)})` : ''}` : `Khách đến lấy, hạn ${selected.back_deadline ? new Date(selected.back_deadline).toLocaleDateString('vi-VN') : ''}`} · {BACK[selected.back_status]}
                </Descriptions.Item>
              )}
            </Descriptions>

            <div>
              <div className="font-semibold text-slate-700 mb-2">Ảnh bằng chứng của khách</div>
              <Image.PreviewGroup>
                <Space wrap>{selected.images.map((url) => <Image key={url} src={url} width={90} height={90} className="object-cover rounded" />)}</Space>
              </Image.PreviewGroup>
            </div>

            {/* Thao tác theo từng bước */}
            <div className="bg-slate-50 border rounded-lg p-3 space-y-2">
              {selected.status === 'PENDING' && (
                <>
                  <p className="text-xs text-slate-500">Đối chiếu ảnh và mô tả với quy định (lỗi / hư hỏng / giao sai / hết hạn, trong 7 ngày kể từ khi nhận hàng). Không đạt thì từ chối và ghi rõ lý do.</p>
                  <Space>
                    <Button type="primary" loading={acting} onClick={() => act('approve')}>Duyệt yêu cầu</Button>
                    <Button danger onClick={() => { setRejectReason(''); setRejectOpen(true); }}>Từ chối</Button>
                  </Space>
                </>
              )}
              {selected.status === 'APPROVED' && (
                <>
                  <p className="text-xs text-slate-500">Tạo đơn GHN lấy hàng tại địa chỉ khách, giao về kho. Phí vận chuyển do shop trả, không thu hộ.</p>
                  <Space>
                    <Popconfirm title="Tạo đơn GHN lấy hàng hoàn trả?" onConfirm={() => act('pickup')}>
                      <Button type="primary" loading={acting}>Tạo đơn GHN lấy hàng</Button>
                    </Popconfirm>
                    <Button danger onClick={() => { setRejectReason(''); setRejectOpen(true); }}>Từ chối</Button>
                  </Space>
                </>
              )}
              {selected.status === 'PICKING' && (
                <>
                  <p className="text-xs text-slate-500">Hệ thống tự chuyển sang "Kho đã nhận" khi GHN báo giao thành công. Nếu chưa có webhook, xác nhận thủ công khi hàng về.</p>
                  <Space>
                    <Popconfirm title="Xác nhận kho đã nhận được hàng hoàn?" onConfirm={() => act('receive')}>
                      <Button type="primary" loading={acting}>Kho đã nhận hàng</Button>
                    </Popconfirm>
                    <Popconfirm title="Hủy đơn GHN lấy hàng? (chỉ được khi shipper chưa lấy)" onConfirm={() => act('cancel-pickup')}>
                      <Button loading={acting}>Hủy đơn GHN</Button>
                    </Popconfirm>
                  </Space>
                </>
              )}
              {selected.status === 'RECEIVED' && !selected.inspect_result && (
                <>
                  <p className="text-xs text-slate-500">Mở hàng, đối chiếu với mô tả của khách, chụp ảnh và ghi nhận xét. Hàng không đạt, hàng lỗi không bán lại được, hoặc hoàn lần 2 sẽ chuyển quản lý kiểm tra thực tế.</p>
                  <Space wrap>
                    <Button type="primary" onClick={() => setInspect({ result: 'PASS', restock: selected.reason === 'WRONG_ITEM', note: '', images: [], reject_reason: '' })}>Kiểm tra hàng</Button>
                    {selected.resolution !== 'REFUND' && <Button onClick={() => { setBank({ bank_name: '', bank_account: '', bank_holder: '' }); setToRefundOpen(true); }}>Không còn hàng - Chuyển sang hoàn tiền</Button>}
                  </Space>
                </>
              )}
              {selected.status === 'RECEIVED' && selected.inspection_ok && (
                <>
                  <p className="text-xs text-slate-500">
                    {selected.resolution === 'REFUND'
                      ? (selected.paid_by_points ? `Hàng đạt. Đơn trả bằng điểm: hệ thống cộng lại điểm tương ứng ${vnd(selected.refund_amount)}.` : `Hàng đạt. Chốt hoàn tiền: CSKH sẽ chuyển khoản ${vnd(selected.refund_amount)} cho khách và ghi mã giao dịch.`)
                      : `Hàng đạt. Tạo đơn giao hàng đổi (0đ), rồi đóng gói và tạo vận đơn ở Quản lý đơn hàng như đơn thường. ${hasSale(selected) ? 'Hàng khuyến mãi: còn hàng thì chỉ đổi đúng sản phẩm.' : 'Hết hàng: đổi sản phẩm khác không vượt giá trị hàng trả, hoặc chuyển sang hoàn tiền nếu khách đồng ý.'}`}
                  </p>
                  <Space wrap>
                    {selected.resolution === 'REFUND'
                      ? <Popconfirm title={selected.paid_by_points ? 'Hoàn điểm cho khách?' : 'Chuyển CSKH chuyển khoản hoàn tiền?'} onConfirm={() => act('request-refund')}><Button type="primary" loading={acting}>{selected.paid_by_points ? 'Hoàn điểm cho khách' : 'Chốt hoàn tiền'}</Button></Popconfirm>
                      : <Button type="primary" onClick={openExchange}>Đổi hàng</Button>}
                    {selected.resolution !== 'REFUND' && (
                      <Button onClick={() => { setBank({ bank_name: '', bank_account: '', bank_holder: '' }); setToRefundOpen(true); }}>Không còn hàng - Chuyển sang hoàn tiền</Button>
                    )}
                  </Space>
                </>
              )}
              {selected.status === 'REVIEW' && (manager && selected.inspected_by !== user.id ? (
                <>
                  <p className="text-xs text-slate-500">Kiểm tra thực tế hàng khách trả: xem ảnh, nhận xét của NVBH và hàng trong kho rồi quyết định.</p>
                  <Button type="primary" onClick={() => setReview({ checked: false, result: selected.inspect_result, restock: !!selected.inspect_restock, note: '', reject_reason: selected.reject_reason || '' })}>Kiểm tra thực tế</Button>
                </>
              ) : <p className="text-xs text-slate-500">Đang chờ quản lý (không phải người kiểm hàng) kiểm tra thực tế.</p>)}
              {selected.status === 'REFUND_PENDING' && (manager && selected.refund_requested_by !== user.id ? (
                <Button type="primary" onClick={() => { setRefundRef(''); setRefundOpen(true); }}>Ghi nhận đã chuyển khoản</Button>
              ) : <p className="text-xs text-slate-500">CSKH chuyển khoản {vnd(selected.refund_amount)} cho khách tại trang Đối soát &amp; hoàn tiền (tab Hoàn tiền hàng trả).</p>)}
              {needsSendBack(selected) && (
                <>
                  <p className="text-xs text-slate-500">Hàng không đạt đang ở kho. Liên hệ khách: gửi trả qua GHN (khách trả phí ship khi nhận) hoặc hẹn khách đến phòng khám lấy (giữ 30 ngày).</p>
                  <Space wrap>
                    {selected.back_status !== 'SHIPPING' && <Popconfirm title="Tạo vận đơn GHN gửi trả, khách trả phí ship khi nhận?" onConfirm={() => act('send-back', { method: 'SHIP' })}><Button type="primary" loading={acting}>Gửi trả qua GHN</Button></Popconfirm>}
                    {!selected.back_method && <Button loading={acting} onClick={() => act('send-back', { method: 'PICKUP' })}>Khách đến lấy</Button>}
                    {['WAIT_PICKUP', 'SHIPPING'].includes(selected.back_status) && <Popconfirm title="Khách đã nhận lại hàng?" onConfirm={() => act('back-done')}><Button loading={acting}>Khách đã nhận lại hàng</Button></Popconfirm>}
                  </Space>
                </>
              )}
              {['REFUNDED', 'EXCHANGED', 'CANCELLED'].includes(selected.status) || (selected.status === 'REJECTED' && !needsSendBack(selected)) ? (
                <p className="text-xs text-slate-500">Yêu cầu đã đóng. Cập nhật lần cuối: {fmtDate(selected.updatedAt)}</p>
              ) : null}
            </div>
          </div>
        )}
      </Drawer>

      <Modal title="Từ chối yêu cầu hoàn trả" open={rejectOpen} onCancel={() => setRejectOpen(false)} cancelText="Đóng" okText="Từ chối" okButtonProps={{ danger: true, loading: acting }}
        onOk={async () => { if (await act('reject', { reason: rejectReason })) setRejectOpen(false); }}>
        <p className="text-sm text-slate-500 mb-2">Lý do sẽ hiển thị cho khách (ít nhất 10 ký tự).</p>
        <Input.TextArea rows={3} maxLength={500} value={rejectReason} onChange={(e) => setRejectReason(e.target.value)} />
      </Modal>

      <Modal title="Kiểm tra hàng khách trả" open={!!inspect} onCancel={() => setInspect(null)} cancelText="Đóng" okText="Lưu kết quả kiểm tra" okButtonProps={{ loading: acting }} width={560}
        onOk={async () => { if (await act('inspect', inspect)) setInspect(null); }}>
        {inspect && (
          <div className="space-y-3">
            <Radio.Group value={inspect.result} onChange={(e) => setInspect({ ...inspect, result: e.target.value })}>
              <Radio value="PASS">Đạt (đúng lỗi khách báo)</Radio>
              <Radio value="FAIL">Không đạt (nghi lỗi do khách, sai mô tả, thiếu hàng)</Radio>
            </Radio.Group>
            {inspect.result === 'PASS' && (
              <Checkbox checked={inspect.restock} onChange={(e) => setInspect({ ...inspect, restock: e.target.checked })}>
                Nhập lại kho (chỉ chọn khi còn nguyên vẹn, bán lại được). Không chọn: hàng lỗi, quản lý kiểm tra rồi hủy / trả nhà cung cấp.
              </Checkbox>
            )}
            <div><div className="text-sm mb-1">Ảnh hàng nhận về (1 - 5 ảnh)</div><PhotoInput value={inspect.images} max={5} onChange={(images) => setInspect({ ...inspect, images })} /></div>
            <Input.TextArea rows={3} maxLength={1000} placeholder="Nhận xét tình trạng hàng (ít nhất 10 ký tự)" value={inspect.note} onChange={(e) => setInspect({ ...inspect, note: e.target.value })} />
            {inspect.result === 'FAIL' && <Input.TextArea rows={2} maxLength={500} placeholder="Lý do báo cho khách (ít nhất 10 ký tự)" value={inspect.reject_reason} onChange={(e) => setInspect({ ...inspect, reject_reason: e.target.value })} />}
            {(inspect.result === 'FAIL' || !inspect.restock || selected?.round >= 2) && <Alert type="warning" showIcon message="Kết quả này sẽ chuyển quản lý kiểm tra thực tế trước khi đổi hàng / hoàn tiền / từ chối." />}
          </div>
        )}
      </Modal>

      <Modal title="Quản lý kiểm tra hàng khách trả" open={!!review} onCancel={() => setReview(null)} cancelText="Đóng" okText="Chốt kết quả" okButtonProps={{ loading: acting, disabled: !review?.checked }} width={560}
        onOk={async () => { if (await act('review', review)) setReview(null); }}>
        {review && (
          <div className="space-y-3">
            <Checkbox checked={review.checked} onChange={(e) => setReview({ ...review, checked: e.target.checked })}>Tôi đã kiểm tra thực tế hàng khách trả</Checkbox>
            <Radio.Group value={review.result} onChange={(e) => setReview({ ...review, result: e.target.value })}>
              <Radio value="PASS">Đạt: đổi hàng / hoàn tiền cho khách</Radio>
              <Radio value="FAIL">Không đạt: từ chối, trả hàng cho khách</Radio>
            </Radio.Group>
            {review.result === 'PASS' && <Checkbox checked={review.restock} onChange={(e) => setReview({ ...review, restock: e.target.checked })}>Nhập lại kho (hàng bán lại được)</Checkbox>}
            <Input.TextArea rows={3} maxLength={1000} placeholder="Nhận xét sau khi kiểm tra (ít nhất 10 ký tự)" value={review.note} onChange={(e) => setReview({ ...review, note: e.target.value })} />
            {review.result === 'FAIL' && <Input.TextArea rows={2} maxLength={500} placeholder="Lý do báo cho khách (ít nhất 10 ký tự)" value={review.reject_reason} onChange={(e) => setReview({ ...review, reject_reason: e.target.value })} />}
          </div>
        )}
      </Modal>

      <Modal title="Ghi nhận đã chuyển khoản hoàn tiền" open={refundOpen} onCancel={() => setRefundOpen(false)} cancelText="Đóng" okText="Xác nhận đã hoàn tiền" okButtonProps={{ loading: acting }}
        onOk={async () => { if (await act('refund', { refund_ref: refundRef })) setRefundOpen(false); }}>
        {selected && (
          <div className="space-y-3">
            <RefundTransferNote sourceId={selected.id} amount={selected.refund_amount} />
            <p className="text-sm">Tài khoản khách: <b>{selected.bank_name} · {selected.bank_account} · {selected.bank_holder}</b></p>
            <Input placeholder="Mã giao dịch chuyển khoản" maxLength={50} value={refundRef} onChange={(e) => setRefundRef(e.target.value)} />
          </div>
        )}
      </Modal>

      <Modal title="Đổi hàng cho khách" open={exchangeOpen} onCancel={() => setExchangeOpen(false)} cancelText="Đóng" okText="Tạo đơn giao hàng đổi" okButtonProps={{ loading: acting, disabled: exchangeValue > returnedValue }}
        onOk={async () => { if (await act('exchange', { items: exchangeLines })) setExchangeOpen(false); }}>
        {selected && (
          <div className="space-y-3">
            <p className="text-sm text-slate-500">
              {hasSale(selected)
                ? 'Hàng khuyến mãi: còn hàng thì đổi đúng sản phẩm, đúng số lượng. Chỉ khi hết hàng mới được chọn sản phẩm tương đương (hệ thống kiểm tra tồn kho).'
                : 'Mặc định đổi đúng sản phẩm. Hết hàng thì chọn sản phẩm khác, tổng giá trị không vượt giá trị hàng trả. Chọn sản phẩm rẻ hơn thì thêm sản phẩm bù để khách không bị thiệt.'}
            </p>
            {exchangeLines.map((l, idx) => (
              <Space key={idx} className="w-full" align="center">
                <select className="border rounded px-2 py-1 text-sm" style={{ width: 330 }} value={l.product_id}
                  onChange={(e) => setExchangeLines(exchangeLines.map((x, i) => (i === idx ? { ...x, product_id: e.target.value } : x)))}>
                  {[...selected.items.map((i) => ({ id: i.product_id, name: i.name })), ...products.filter((p) => !selected.items.some((i) => i.product_id === p.id))]
                    .map((p) => <option key={p.id} value={p.id}>{p.name}{p.stock_quantity != null ? ` (còn ${p.stock_quantity})` : ''}</option>)}
                </select>
                <Input type="number" min={1} style={{ width: 70 }} value={l.quantity}
                  onChange={(e) => setExchangeLines(exchangeLines.map((x, i) => (i === idx ? { ...x, quantity: Number(e.target.value) } : x)))} />
                {exchangeLines.length > 1 && <Button size="small" danger type="text" onClick={() => setExchangeLines(exchangeLines.filter((_, i) => i !== idx))}>Bỏ</Button>}
              </Space>
            ))}
            {/* Đổi sang sản phẩm rẻ hơn: thêm sản phẩm bù cho đủ giá trị, khách không bị thiệt phần chênh */}
            <Button size="small" type="dashed" onClick={() => setExchangeLines([...exchangeLines, { product_id: products[0]?.id || selected.items[0].product_id, quantity: 1 }])}>+ Thêm sản phẩm bù</Button>
            <p className={`text-sm ${exchangeValue > returnedValue ? 'text-red-600' : 'text-slate-600'}`}>
              Giá trị hàng đổi: <b>{vnd(exchangeValue)}</b> / hàng khách trả: <b>{vnd(returnedValue)}</b>{exchangeValue > returnedValue ? ' (vượt, hãy chọn lại)' : ''}
            </p>
            {exchangeValue < returnedValue && (
              <p className="text-sm text-amber-700 -mt-2">Còn <b>{vnd(returnedValue - exchangeValue)}</b>: chọn thêm sản phẩm bù, hoặc phần chênh còn lại sẽ được <b>cộng thành Điểm GlowSkin</b> cho khách.</p>
            )}
            <p className="text-xs text-slate-500">Hàng khách trả: {selected.inspect_restock ? 'nhập lại kho' : 'hàng lỗi, không nhập kho'} (theo kết quả kiểm tra).</p>
          </div>
        )}
      </Modal>

      <Modal title="Chuyển sang hoàn tiền" open={toRefundOpen} onCancel={() => setToRefundOpen(false)} cancelText="Đóng" okText="Chuyển sang hoàn tiền" okButtonProps={{ loading: acting }}
        onOk={async () => { if (await act('to-refund', bank)) setToRefundOpen(false); }}>
        <p className="text-sm text-slate-500 mb-2">{selected?.paid_by_points ? 'Chỉ dùng khi không còn hàng để đổi. Đơn trả bằng điểm: khách được hoàn lại điểm, không cần tài khoản.' : 'Chỉ dùng khi không còn hàng để đổi và khách đồng ý nhận tiền. Nhập tài khoản khách cung cấp.'}</p>
        <div className={`space-y-2 ${selected?.paid_by_points ? 'hidden' : ''}`}>
          <Input placeholder="Ngân hàng" value={bank.bank_name} onChange={(e) => setBank({ ...bank, bank_name: e.target.value })} />
          <Input placeholder="Số tài khoản" value={bank.bank_account} onChange={(e) => setBank({ ...bank, bank_account: e.target.value })} />
          <Input placeholder="Tên chủ tài khoản" value={bank.bank_holder} onChange={(e) => setBank({ ...bank, bank_holder: e.target.value })} />
        </div>
      </Modal>

      <Modal title="Xử lý hàng lỗi khách trả" open={!!defect} onCancel={() => setDefect(null)} cancelText="Đóng" okText="Ghi nhận" okButtonProps={{ loading: acting }}
        onOk={async () => { if (await act('defect', { action: defect.action, note: defect.note }, defect.id)) setDefect(null); }}>
        {defect && (
          <div className="space-y-3">
            <Select className="w-full" value={defect.action} onChange={(action) => setDefect({ ...defect, action })}
              options={Object.entries(DEFECT_ACTIONS).filter(([k]) => !defect.onlyDispose || k === 'DISPOSED').map(([value, label]) => ({ value, label }))} />
            <Input.TextArea rows={3} maxLength={1000} placeholder="Ghi rõ cách xử lý (biên bản hủy, phiếu trả nhà cung cấp...), ít nhất 10 ký tự" value={defect.note} onChange={(e) => setDefect({ ...defect, note: e.target.value })} />
          </div>
        )}
      </Modal>
    </div>
  );
}
