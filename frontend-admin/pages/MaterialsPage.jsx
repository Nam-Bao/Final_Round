import React, { useEffect, useMemo, useState } from 'react';
import { Tabs, Table, Tag, Button, Modal, Form, Input, InputNumber, Select, Alert, DatePicker, Space, Tooltip, message, Statistic, Card, Row, Col } from 'antd';
import { EditOutlined, ShoppingCartOutlined, ReloadOutlined, LinkOutlined, PlusOutlined, DeleteOutlined } from '@ant-design/icons';
import axios from 'axios';
import dayjs from 'dayjs';
import { useSearchParams } from 'react-router-dom';
import { useLiveRefresh } from '../components/Notifications';
import { API_BASE } from '../config';
import RequestsTab from '../components/purchasing/RequestsTab';
import StockCountTab from '../components/purchasing/StockCountTab';
import { role as currentRole, isManagerRole } from '../components/purchasing/common';

const API = `${API_BASE}/api`;
const authConfig = () => ({ headers: { Authorization: `Bearer ${sessionStorage.getItem('admin_token')}` } });
const vnd = (n) => `${Number(n || 0).toLocaleString('vi-VN')}đ`;

const PURCHASE_TAG = { PENDING: 'Đề xuất chờ duyệt', TO_ORDER: 'Đã duyệt, chưa đặt hàng', INCOMING: 'Đã đặt, chờ hàng về' };
const STATUS = {
  OUT: { color: 'red', label: 'Hết hàng' },
  LOW: { color: 'volcano', label: 'Dưới tồn tối thiểu' },
  SHORT: { color: 'orange', label: 'Không đủ cho lịch 14 ngày' },
  OK: { color: 'green', label: 'Đủ dùng' },
};

// ---------------- Tab 1: Tồn kho vật tư + cảnh báo sớm ----------------
function StockTab({ materials, demandAvailable, reload }) {
  const [editing, setEditing] = useState(null);
  const [viewingLots, setViewingLots] = useState(null);
  const [form] = Form.useForm();
  const alerts = materials.filter((m) => m.status !== 'OK');
  const expiring = materials.filter((m) => m.expired_qty > 0 || m.near_expiry_qty > 0);

  const openEdit = (m) => { setEditing(m); form.setFieldsValue(m); };
  const saveSpec = async () => {
    const values = await form.validateFields();
    try {
      await axios.put(`${API}/commerce/materials/${editing.id}/spec`, values, authConfig());
      message.success('Đã lưu thông tin vật tư');
      setEditing(null);
      reload();
    } catch (e) { message.error(e.response?.data?.message || 'Không lưu được'); }
  };
  const requestPurchase = async (m) => {
    try {
      await axios.post(`${API}/commerce/materials/purchase-requests`, {
        reason: `${STATUS[m.status].label}: ${m.name}`, items: [{ product_id: m.id, packs: Math.max(1, m.suggested_packs) }],
      }, authConfig());
      message.success('Đã tạo đề xuất nhập hàng');
      reload();
    } catch (e) { message.error(e.response?.data?.message || 'Không tạo được đề xuất'); }
  };

  return (
    <>
      {!demandAvailable && <Alert className="mb-3" type="warning" showIcon message="Không lấy được lịch hẹn sắp tới nên chưa dự báo được nhu cầu 14 ngày." />}
      {alerts.length > 0 ? (
        <Alert className="mb-3" type="error" showIcon
          message={`${alerts.length} vật tư cần nhập hàng`}
          description={alerts.map((m) => `${m.name}: còn ${m.stock} ${m.unit} (${STATUS[m.status].label}${m.purchase_status ? `, ${PURCHASE_TAG[m.purchase_status].toLowerCase()}` : ''})`).join(' • ')} />
      ) : <Alert className="mb-3" type="success" showIcon message="Tất cả vật tư đủ dùng cho lịch hẹn 14 ngày tới và trên mức tồn tối thiểu." />}
      {expiring.length > 0 && (
        <Alert className="mb-3" type="warning" showIcon message="Vật tư cần chú ý hạn dùng"
          description={expiring.map((m) => `${m.name}: ${m.expired_qty ? `${m.expired_qty} ${m.unit} đã hết hạn (không xuất được)` : ''}${m.expired_qty && m.near_expiry_qty ? ', ' : ''}${m.near_expiry_qty ? `${m.near_expiry_qty} ${m.unit} sắp hết hạn` : ''}`).join(' • ')} />
      )}
      <Table rowKey="id" dataSource={materials} pagination={false} size="middle" scroll={{ x: 1300 }}
        columns={[
          { title: 'Vật tư', dataIndex: 'name', width: 260, render: (v, m) => <div><b>{v}</b><div className="text-xs text-gray-500">Quy cách: {m.pack_label || '-'} • Giá: {vnd(m.price)}</div></div> },
          { title: 'Tồn kho', width: 130, render: (_, m) => <div><b>{m.stock}</b> {m.unit}<div className="text-xs text-gray-500">≈ {(m.stock / (m.pack_size || 1)).toFixed(1)} quy cách</div>{m.expired_qty > 0 && <div className="text-xs text-red-600">Dùng được {m.usable_stock} {m.unit}</div>}</div> },
          { title: 'Hạn gần nhất', dataIndex: 'next_expiry', width: 110, render: (v) => (v ? dayjs(v).format('DD/MM/YYYY') : '-') },
          { title: 'Tồn tối thiểu', dataIndex: 'min_stock', width: 110, render: (v, m) => `${v} ${m.unit}` },
          { title: 'Cần cho lịch 14 ngày', dataIndex: 'demand_14d', width: 120, render: (v, m) => `${v} ${m.unit}` },
          { title: 'Dùng TB / ngày', dataIndex: 'avg_daily', width: 110, render: (v, m) => (v ? `${v} ${m.unit}` : '-') },
          { title: 'Đủ dùng', dataIndex: 'days_left', width: 90, render: (v) => (v === null ? '-' : `~${v} ngày`) },
          { title: 'Trạng thái', width: 170, render: (_, m) => <Space orientation="vertical" size={2}><Tag color={STATUS[m.status].color}>{STATUS[m.status].label}</Tag>{m.purchase_status && <Tag color="blue">{PURCHASE_TAG[m.purchase_status]}</Tag>}</Space> },
          {
            title: 'Nguồn gốc', width: 280,
            render: (_, m) => (
              <div className="text-xs">
                <div>Xuất xứ: {m.origin || '-'}</div>
                <div>Sản xuất / nhập khẩu: {m.manufacturer || '-'}</div>
                <div>Mua tại: {m.supplier || '-'}</div>
                {m.registration_no && <div>Số công bố / lưu hành: {m.registration_no}</div>}
                {m.source_url && <a href={m.source_url} target="_blank" rel="noopener noreferrer"><LinkOutlined /> Trang sản phẩm</a>}
              </div>
            ),
          },
          {
            title: '', fixed: 'right', width: 150,
            render: (_, m) => (
              <Space orientation="vertical" size={4}>
                <Button size="small" icon={<EditOutlined />} onClick={() => openEdit(m)}>Thông tin</Button>
                <Button size="small" onClick={() => setViewingLots(m)}>Xem lô</Button>
                {m.status !== 'OK' && !m.purchase_pending && (
                  <Button size="small" type="primary" danger icon={<ShoppingCartOutlined />} onClick={() => requestPurchase(m)}>
                    Đề xuất nhập {m.suggested_packs > 0 ? `${m.suggested_packs}` : ''}
                  </Button>
                )}
              </Space>
            ),
          },
        ]} />

      <Modal title={editing ? `Thông tin vật tư: ${editing.name}` : ''} open={!!editing} onCancel={() => setEditing(null)} onOk={saveSpec} okText="Lưu" destroyOnHidden>
        <Form form={form} layout="vertical">
          <Row gutter={12}>
            <Col span={8}><Form.Item name="unit" label="Đơn vị tính" rules={[{ required: true }]}><Input maxLength={20} placeholder="ml, g, chiếc" /></Form.Item></Col>
            <Col span={8}><Form.Item name="pack_size" label="Số đơn vị / quy cách" rules={[{ required: true }]}><InputNumber min={1} precision={0} className="!w-full" /></Form.Item></Col>
            <Col span={8}><Form.Item name="min_stock" label="Tồn tối thiểu" extra="Xuống mức này sẽ tự đề xuất nhập" rules={[{ required: true }]}><InputNumber min={0} precision={0} className="!w-full" /></Form.Item></Col>
          </Row>
          <Form.Item name="pack_label" label="Quy cách nhập"><Input maxLength={60} placeholder="Hộp 100 chiếc" /></Form.Item>
          <Form.Item name="origin" label="Xuất xứ"><Input maxLength={100} /></Form.Item>
          <Form.Item name="manufacturer" label="Nhà sản xuất / nhập khẩu"><Input maxLength={200} /></Form.Item>
          <Form.Item name="supplier" label="Công ty cung cấp (nơi mua)"><Input maxLength={200} /></Form.Item>
          <Form.Item name="registration_no" label="Số công bố / số lưu hành"><Input maxLength={100} /></Form.Item>
          <Form.Item name="source_url" label="Link trang sản phẩm (nguồn thông tin)"><Input maxLength={500} placeholder="https://..." /></Form.Item>
        </Form>
      </Modal>
      <LotsModal material={viewingLots} onClose={() => setViewingLots(null)} />
    </>
  );
}

// Các lô đang còn của 1 vật tư (chỉ xem): nhập từ nhà cung cấp nào, đơn đặt hàng / biên bản nhận nào, giá nhập, hạn dùng.
// Điều chỉnh tồn vật tư làm qua tab Kiểm vật tư tháng (KTV đếm, lệch thì quản lý chốt).
function LotsModal({ material, onClose }) {
  const [lots, setLots] = useState([]);
  const [history, setHistory] = useState([]);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!material) return;
    setLoading(true);
    axios.get(`${API}/commerce/materials/${material.id}/lots`, authConfig()).then((r) => {
      setLots(r.data.data || []);
      setHistory(r.data.adjustments || []);
    }).catch((e) => message.error(e.response?.data?.message || 'Không tải được lô')).finally(() => setLoading(false));
  }, [material]);

  const unit = material?.unit || '';
  return (
    <Modal title={material ? `Các lô đang còn: ${material.name}` : ''} open={!!material} onCancel={onClose} footer={<Button onClick={onClose}>Đóng</Button>} width={900} destroyOnHidden>
      <Table rowKey="id" size="small" loading={loading} pagination={false} dataSource={lots} scroll={{ x: 820 }} locale={{ emptyText: 'Chưa có lô nào còn hàng' }}
        columns={[
          { title: 'Số lô', dataIndex: 'lot_no', width: 120, render: (v) => (v === 'TON-DAU-KY' ? 'Tồn đầu kỳ' : v) },
          {
            title: 'Nhà cung cấp', key: 'supplier', width: 220,
            render: (_, l) => (l.lot_no === 'TON-DAU-KY' && !l.supplier_name
              ? <span className="text-gray-500">Tồn trước khi dùng hệ thống (chưa rõ NCC)</span>
              : (
                <div>
                  <div className="font-medium">{l.supplier_name || '-'}</div>
                  {(l.purchase_order_code || l.receipt_code) && <div className="text-xs text-gray-500">{[l.purchase_order_code && `Đơn ${l.purchase_order_code}`, l.receipt_code && `Biên bản ${l.receipt_code}`].filter(Boolean).join(' · ')}</div>}
                </div>
              )),
          },
          { title: 'Ngày nhập', dataIndex: 'received_at', width: 100, render: (v, l) => (l.lot_no === 'TON-DAU-KY' ? '-' : dayjs(v).format('DD/MM/YYYY')) },
          { title: 'NSX', dataIndex: 'manufacture_date', width: 95, render: (v) => (v ? dayjs(v).format('DD/MM/YYYY') : '-') },
          { title: 'Hạn dùng', dataIndex: 'expiry_date', width: 120, render: (v, l) => <span className={l.expired ? 'text-red-600 font-semibold' : ''}>{dayjs(v).format('DD/MM/YYYY')}{l.expired ? ' (hết hạn)' : ''}</span> },
          { title: 'Giá nhập', dataIndex: 'unit_cost', width: 95, align: 'right', render: (v) => (v == null ? '-' : vnd(v)) },
          { title: 'Còn / đã nhập', key: 'qty', width: 120, align: 'right', render: (_, l) => <span><b>{l.quantity_left}</b> / {l.quantity_received} {unit}</span> },
        ]} />
      <Alert className="mt-3" type="info" showIcon message="Muốn điều chỉnh số tồn (hao hụt, hủy lô hết hạn), tạo phiếu ở tab Kiểm vật tư tháng: KTV đếm, nếu lệch thì quản lý kiểm tra và chốt." />
      {history.length > 0 && (
        <div className="mt-3 text-xs text-gray-500">
          <div className="font-semibold mb-1">Lịch sử điều chỉnh</div>
          {history.slice(0, 8).map((h) => <div key={h.id}>{dayjs(h.createdAt).format('HH:mm DD/MM/YYYY')} • Lô {h.lot_no === 'TON-DAU-KY' ? 'tồn đầu kỳ' : h.lot_no}: {h.quantity_before} → {h.quantity_after} • {h.reason}</div>)}
        </div>
      )}
    </Modal>
  );
}

// ---------------- Tab 2: Định mức theo dịch vụ / gói ----------------
function NormsTab({ materials }) {
  const [targets, setTargets] = useState([]);
  const [norms, setNorms] = useState({});
  const [editing, setEditing] = useState(null); // { target, items }

  const load = async () => {
    try {
      const [svc, pkg, all] = await Promise.all([
        axios.get(`${API}/booking/spa-services`),
        axios.get(`${API}/booking/packages`),
        axios.get(`${API}/commerce/materials/norms/all`, authConfig()),
      ]);
      setTargets([
        ...(svc.data.data || []).map((s) => ({ key: `SERVICE:${s.id}`, target_type: 'SERVICE', target_id: s.id, name: s.name, group: 'Dịch vụ lẻ' })),
        ...(pkg.data.data || []).map((g) => ({ key: `PACKAGE:${g.id}`, target_type: 'PACKAGE', target_id: g.id, name: g.name, group: 'Gói liệu trình (mỗi buổi)' })),
      ]);
      setNorms(Object.fromEntries((all.data.data || []).map((n) => [`${n.target_type}:${n.target_id}`, n.items])));
    } catch (e) { message.error('Không tải được định mức'); }
  };
  useEffect(() => { load(); }, []);

  const save = async () => {
    const items = editing.items.filter((i) => i.product_id && i.quantity > 0);
    try {
      await axios.put(`${API}/commerce/materials/norms`, {
        target_type: editing.target.target_type, target_id: editing.target.target_id, target_name: editing.target.name,
        items: items.map((i) => ({ product_id: i.product_id, quantity: i.quantity })),
      }, authConfig());
      message.success('Đã lưu định mức');
      setEditing(null);
      load();
    } catch (e) { message.error(e.response?.data?.message || 'Không lưu được'); }
  };
  const unitOf = (id) => materials.find((m) => m.id === id)?.unit || '';

  return (
    <>
      <Table rowKey="key" dataSource={targets} pagination={false} size="middle"
        columns={[
          { title: 'Dịch vụ / Gói', dataIndex: 'name', render: (v, t) => <div><b>{v}</b><div className="text-xs text-gray-500">{t.group}</div></div> },
          {
            title: 'Định mức vật tư cho 1 buổi',
            render: (_, t) => (norms[t.key]?.length
              ? <div className="flex flex-wrap gap-1">{norms[t.key].map((i) => <Tag key={i.product_id}>{i.name}: <b>{i.quantity} {i.unit}</b></Tag>)}</div>
              : <span className="text-gray-400">Chưa có định mức</span>),
          },
          { title: '', width: 110, render: (_, t) => <Button size="small" icon={<EditOutlined />} onClick={() => setEditing({ target: t, items: (norms[t.key] || []).map((i) => ({ ...i })) })}>Sửa</Button> },
        ]} />
      <Modal title={editing ? `Định mức 1 buổi: ${editing.target.name}` : ''} open={!!editing} onCancel={() => setEditing(null)} onOk={save} okText="Lưu" width={640} destroyOnHidden>
        {editing && (
          <>
            {editing.items.map((it, idx) => (
              <div key={idx} className="flex gap-2 mb-2">
                <Select className="flex-1" showSearch optionFilterProp="label" value={it.product_id} placeholder="Chọn vật tư"
                  options={materials.map((m) => ({ value: m.id, label: m.name, disabled: editing.items.some((x, j) => j !== idx && x.product_id === m.id) }))}
                  onChange={(v) => setEditing((e) => ({ ...e, items: e.items.map((x, j) => (j === idx ? { ...x, product_id: v } : x)) }))} />
                <InputNumber min={1} max={10000} precision={0} value={it.quantity} suffix={unitOf(it.product_id)} className="!w-36"
                  onChange={(v) => setEditing((e) => ({ ...e, items: e.items.map((x, j) => (j === idx ? { ...x, quantity: v } : x)) }))} />
                <Button danger type="text" icon={<DeleteOutlined />} onClick={() => setEditing((e) => ({ ...e, items: e.items.filter((_, j) => j !== idx) }))} />
              </div>
            ))}
            <Button type="dashed" block icon={<PlusOutlined />} onClick={() => setEditing((e) => ({ ...e, items: [...e.items, { product_id: undefined, quantity: 1 }] }))}>Thêm vật tư</Button>
          </>
        )}
      </Modal>
    </>
  );
}

// ---------------- Tab 3: Lịch sử xuất + thống kê thực dùng so với định mức ----------------
function UsageTab() {
  const [range, setRange] = useState([dayjs().subtract(30, 'day'), dayjs()]);
  const [data, setData] = useState({ data: [], summary: [] });
  const [loading, setLoading] = useState(false);
  const load = async () => {
    setLoading(true);
    try {
      const res = await axios.get(`${API}/commerce/materials/usage`, { ...authConfig(), params: { from: range[0].format('YYYY-MM-DD'), to: range[1].format('YYYY-MM-DD') } });
      setData(res.data);
    } catch (e) { message.error(e.response?.data?.message || 'Không tải được lịch sử'); } finally { setLoading(false); }
  };
  useEffect(() => { load(); }, [range]);
  const over = data.data.filter((r) => r.over_norm).length;
  const under = data.data.filter((r) => r.under_norm).length;

  return (
    <>
      <Space className="mb-3"><DatePicker.RangePicker value={range} onChange={(v) => v && setRange(v)} format="DD/MM/YYYY" allowClear={false} /><Button icon={<ReloadOutlined />} onClick={load} /></Space>
      <Row gutter={12} className="mb-3">
        <Col xs={12} md={6}><Card size="small"><Statistic title="Số buổi có phiếu vật tư" value={data.data.length} /></Card></Col>
        <Col xs={12} md={6}><Card size="small"><Statistic title="Buổi dùng vượt định mức" value={over} styles={{ content: { color: over ? "#d4380d" : undefined } }} /></Card></Col>
        <Col xs={12} md={6}><Card size="small"><Statistic title="Buổi ghi thấp hơn định mức" value={under} styles={{ content: { color: under ? "#d48806" : undefined } }} /></Card></Col>
        <Col xs={12} md={6}><Card size="small"><Statistic title="Buổi thiếu vật tư trong kho" value={data.data.filter((r) => r.shortage).length} /></Card></Col>
      </Row>
      <h4 className="font-semibold mb-2">Thống kê theo vật tư</h4>
      <Table rowKey="product_id" dataSource={data.summary} pagination={false} size="small" loading={loading} className="mb-6"
        columns={[
          { title: 'Vật tư', dataIndex: 'name' },
          { title: 'Thực dùng', render: (_, s) => <b>{s.used} {s.unit}</b> },
          { title: 'Theo định mức', render: (_, s) => `${s.norm_total} ${s.unit}` },
          { title: 'Chênh lệch', render: (_, s) => { const d = s.used - s.norm_total; return <span className={d > 0 ? 'text-red-600 font-semibold' : 'text-green-700'}>{d > 0 ? '+' : ''}{d} {s.unit}</span>; } },
          { title: 'Số buổi', dataIndex: 'sessions' },
          { title: 'Buổi vượt ĐM', dataIndex: 'over_sessions', render: (v) => (v ? <Tag color="orange">{v}</Tag> : 0) },
          { title: 'Buổi dưới ĐM', dataIndex: 'under_sessions', render: (v) => (v ? <Tag color="gold">{v}</Tag> : 0) },
          { title: 'Thiếu kho', render: (_, s) => (s.shortage ? <Tag color="red">{s.shortage} {s.unit}</Tag> : '-') },
        ]} />
      <h4 className="font-semibold mb-2">Phiếu xuất theo buổi</h4>
      <Table rowKey="id" dataSource={data.data} size="small" loading={loading} pagination={{ pageSize: 10 }}
        columns={[
          { title: 'Thời gian', dataIndex: 'createdAt', width: 140, render: (v) => dayjs(v).format('HH:mm DD/MM/YYYY') },
          { title: 'Kỹ thuật viên', dataIndex: 'requester_name', width: 160, render: (v) => v || '-' },
          { title: 'Buổi', dataIndex: 'reason', width: 220 },
          {
            title: 'Vật tư đã dùng',
            render: (_, r) => (
              <div className="flex flex-wrap gap-1">
                {(r.items || []).map((i) => (
                  <Tooltip key={i.product_id} title={i.norm !== null ? `Định mức ${i.norm} ${i.unit}` : 'Ngoài định mức'}>
                    <Tag color={i.shortage ? 'red' : i.over_norm ? 'orange' : i.under_norm ? 'gold' : undefined}>{i.name}: {i.quantity} {i.unit}{i.shortage ? ` (thiếu ${i.shortage})` : ''}</Tag>
                  </Tooltip>
                ))}
                {r.decision_note && <div className="w-full text-xs text-gray-500">Lý do: {r.decision_note}</div>}
              </div>
            ),
          },
        ]} />
    </>
  );
}

export default function MaterialsPage() {
  // KTV chỉ vào để kiểm vật tư hàng tháng
  const manager = isManagerRole(currentRole());
  const [materials, setMaterials] = useState([]);
  const [demandAvailable, setDemandAvailable] = useState(true);
  const [reloadKey, setReloadKey] = useState(0);
  const load = async () => {
    try {
      const res = await axios.get(`${API}/commerce/materials`, authConfig());
      setMaterials(res.data.data || []);
      setDemandAvailable(res.data.demand_available);
      setReloadKey((k) => k + 1);
    } catch (e) { message.error(e.response?.data?.message || 'Không tải được vật tư'); }
  };
  useEffect(() => { if (manager) load(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const alertCount = useMemo(() => materials.filter((m) => m.status !== 'OK').length, [materials]);
  // Mở thẳng tab qua URL (vd từ trang Tổng quan: /materials?tab=purchase)
  const [searchParams, setSearchParams] = useSearchParams();
  const activeTab = manager ? (searchParams.get('tab') || 'stock') : 'count';
  if (!manager) {
    return (
      <div className="bg-white p-6 rounded-lg shadow-sm">
        <h2 className="text-xl font-bold mb-4">Kiểm vật tư hàng tháng</h2>
        <StockCountTab kind="MATERIAL" />
      </div>
    );
  }

  return (
    <div className="bg-white p-6 rounded-lg shadow-sm">
      <div className="flex items-center justify-between mb-4">
        <h2 className="text-xl font-bold m-0">Vật tư tiêu hao & Định mức</h2>
        <Button icon={<ReloadOutlined />} onClick={load}>Tải lại</Button>
      </div>
      <Tabs activeKey={activeTab} onChange={(k) => setSearchParams({ tab: k }, { replace: true })} items={[
        { key: 'stock', label: <span>Tồn kho vật tư {alertCount > 0 && <Tag color="red" className="ml-1">{alertCount}</Tag>}</span>, children: <StockTab materials={materials} demandAvailable={demandAvailable} reload={load} /> },
        { key: 'norms', label: 'Định mức theo dịch vụ', children: <NormsTab materials={materials} /> },
        { key: 'usage', label: 'Lịch sử xuất & Thống kê', children: <UsageTab /> },
        { key: 'purchase', label: 'Đề xuất nhập hàng', children: <RequestsTab productType="MATERIAL" /> },
        { key: 'count', label: 'Kiểm vật tư tháng', children: <StockCountTab kind="MATERIAL" /> },
      ]} />
    </div>
  );
}
