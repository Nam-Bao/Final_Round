// Báo cáo hoàn / trả hàng cho quản lý: từng yêu cầu (lý do, hàng trả, hàng thay thế, tiền hoàn, chi phí ship, giá vốn hàng lỗi),
// tổng hợp theo lý do, theo sản phẩm (tỷ lệ lỗi trên số bán), theo nhà cung cấp / lô. Xuất CSV mở bằng Excel.
import React, { useEffect, useState } from 'react';
import { Card, Row, Col, DatePicker, Segmented, Table, Button, Tag, Statistic, Alert, Tabs, message } from 'antd';
import { DownloadOutlined } from '@ant-design/icons';
import axios from 'axios';
import dayjs from 'dayjs';
import { API_BASE } from '../config';

const auth = () => ({ headers: { Authorization: `Bearer ${sessionStorage.getItem('admin_token')}` } });
const vnd = (n) => (n == null ? '?' : `${Math.round(Number(n)).toLocaleString('vi-VN')}đ`);
const code = (id) => String(id || '').slice(0, 8).toUpperCase();
const STATUS = {
  PENDING: 'Chờ duyệt', APPROVED: 'Đã duyệt', PICKING: 'GHN đang lấy', RECEIVED: 'Kho đã nhận', REVIEW: 'Chờ quản lý kiểm tra',
  REFUND_PENDING: 'Chờ CSKH chuyển khoản', REFUNDED: 'Đã hoàn tiền', EXCHANGED: 'Đã đổi hàng', REJECTED: 'Từ chối',
};
const PRESETS = [
  { label: '30 ngày', value: '30d', range: () => [dayjs().subtract(29, 'day'), dayjs()] },
  { label: 'Tháng này', value: 'month', range: () => [dayjs().startOf('month'), dayjs()] },
  { label: 'Năm nay', value: 'year', range: () => [dayjs().startOf('year'), dayjs()] },
];
const downloadCsv = (filename, header, rows) => {
  const esc = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const csv = [header, ...rows].map((r) => r.map(esc).join(',')).join('\r\n');
  const url = URL.createObjectURL(new Blob(['﻿' + csv], { type: 'text/csv;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url; a.download = filename; a.click();
  URL.revokeObjectURL(url);
};

export default function ReturnsReportPage() {
  const [preset, setPreset] = useState('30d');
  const [range, setRange] = useState(PRESETS[0].range());
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    setLoading(true);
    axios.get(`${API_BASE}/api/commerce/reports/returns`, { ...auth(), params: { from: range[0].format('YYYY-MM-DD'), to: range[1].format('YYYY-MM-DD') } })
      .then((r) => setData(r.data))
      .catch((e) => message.error(e.response?.data?.message || 'Không tải được báo cáo hoàn trả'))
      .finally(() => setLoading(false));
  }, [range]);

  const t = data?.totals || {};
  const tag = `${range[0].format('YYYYMMDD')}-${range[1].format('YYYYMMDD')}`;
  const exportRows = () => downloadCsv(`hoan-tra-hang_${tag}.csv`,
    ['Ngày', 'Đơn', 'Lần', 'Khách', 'SĐT', 'Lý do', 'Cách xử lý', 'Trạng thái', 'Hàng trả', 'Lô / nhà cung cấp', 'Hàng thay thế', 'Nhập lại kho',
      'Tiền hàng hoàn', 'Ship ban đầu hoàn', 'Chờ hoàn', 'Ship lấy hàng', 'Ship giao đổi', 'Giá vốn hàng lỗi', 'Chi phí phát sinh', 'Thiếu số liệu'],
    (data?.rows || []).map((r) => [dayjs(r.created_at).format('DD/MM/YYYY'), code(r.order_id), r.round, r.customer, r.phone, r.reason_label,
      r.resolution === 'REFUND' ? (r.refund_by_points ? 'Hoàn điểm' : 'Hoàn tiền') : 'Đổi hàng', STATUS[r.status] || r.status,
      r.items.map((i) => `${i.name} x${i.quantity}`).join('; '), r.items.flatMap((i) => i.lots.map((l) => `${l.lot_no}${l.supplier ? ` (${l.supplier})` : ''}`)).join('; '),
      r.replacement.map((i) => `${i.name} x${i.quantity}`).join('; '), r.restocked ? 'Có' : 'Không',
      r.refund_goods, r.refund_shipping, r.refund_pending, r.pickup_fee ?? '', r.exchange_fee ?? '', r.defect_cost, r.cost, r.unknown.join(', ')]));

  const columns = [
    { title: 'Ngày', dataIndex: 'created_at', width: 95, render: (v) => dayjs(v).format('DD/MM/YYYY') },
    { title: 'Đơn / khách', key: 'o', width: 170, render: (_, r) => <div><b>#{code(r.order_id)}</b>{r.round >= 2 && <Tag color="magenta" className="ml-1">Lần {r.round}</Tag>}<div className="text-xs text-gray-500">{r.customer} · {r.phone}</div></div> },
    { title: 'Lý do', dataIndex: 'reason_label', width: 150 },
    {
      title: 'Hàng trả (lô, nhà cung cấp)', key: 'i', width: 240,
      render: (_, r) => r.items.map((i) => (
        <div key={i.name} className="text-xs">{i.name} x{i.quantity}<div className="text-gray-500">{i.lots.map((l) => `${l.lot_no}${l.supplier ? ` · ${l.supplier}` : ''}`).join('; ')}</div></div>)),
    },
    { title: 'Xử lý', key: 'x', width: 150, render: (_, r) => <div><Tag>{STATUS[r.status] || r.status}</Tag>{r.replacement.length > 0 && <div className="text-xs mt-1">Thay: {r.replacement.map((i) => `${i.name} x${i.quantity}`).join('; ')}</div>}<div className="text-xs text-gray-500">{r.restocked ? 'Nhập lại kho' : r.goods_lost ? 'Hàng lỗi bỏ đi' : ''}</div></div> },
    { title: 'Tiền hoàn khách', key: 'r', width: 140, align: 'right', render: (_, r) => <div>{r.refund_goods + r.refund_shipping > 0 ? <b>{vnd(r.refund_goods + r.refund_shipping)}</b> : '-'}{r.refund_shipping > 0 && <div className="text-xs text-gray-500">gồm ship {vnd(r.refund_shipping)}</div>}{r.refund_pending > 0 && <div className="text-xs text-purple-600">chờ hoàn {vnd(r.refund_pending)}</div>}{r.refund_by_points && <div className="text-xs text-gray-500">bằng điểm</div>}</div> },
    { title: 'Ship lấy / giao đổi', key: 's', width: 130, align: 'right', render: (_, r) => <div className="text-xs">{r.pickup_fee != null ? vnd(r.pickup_fee) : (r.unknown.includes('ship lấy hàng') ? '?' : '-')} / {r.exchange_fee != null ? (r.exchange_fee ? vnd(r.exchange_fee) : '-') : '?'}</div> },
    { title: 'Giá vốn hàng lỗi', dataIndex: 'defect_cost', width: 120, align: 'right', render: (v, r) => (r.goods_lost ? vnd(v) + (r.unknown.includes('giá nhập hàng lỗi') ? ' (thiếu giá nhập)' : '') : '-') },
    { title: 'Chi phí phát sinh', dataIndex: 'cost', width: 130, align: 'right', fixed: 'right', render: (v, r) => <b className={v > 0 ? 'text-red-600' : ''}>{vnd(v)}{r.unknown.length ? ' *' : ''}</b> },
  ];

  return (
    <div className="space-y-4">
      <Card size="small">
        <div className="flex flex-wrap gap-2 items-center">
          <Segmented options={PRESETS.map((p) => ({ label: p.label, value: p.value }))} value={preset} onChange={(v) => { setPreset(v); setRange(PRESETS.find((p) => p.value === v).range()); }} />
          <DatePicker.RangePicker value={range} format="DD/MM/YYYY" allowClear={false} onChange={(v) => { if (v) { setPreset(null); setRange(v); } }} />
          <Button icon={<DownloadOutlined />} onClick={exportRows} disabled={!data?.rows?.length}>Xuất Excel (CSV)</Button>
        </div>
      </Card>
      <Row gutter={[12, 12]}>
        <Col xs={12} md={6}><Card size="small" loading={loading}><Statistic title="Yêu cầu hoàn trả" value={t.returns || 0} suffix={data ? <span className="text-xs text-gray-500"> ({data.by_status.refunded} hoàn tiền, {data.by_status.exchanged} đổi, {data.by_status.rejected} từ chối, {data.by_status.repeat} lần 2+)</span> : null} /></Card></Col>
        <Col xs={12} md={6}><Card size="small" loading={loading}><Statistic title="Tiền hàng đã hoàn (doanh thu giảm)" value={vnd(t.refund_goods)} />{t.refund_pending > 0 && <div className="text-xs text-purple-600">Chờ CSKH hoàn: {vnd(t.refund_pending)}</div>}</Card></Col>
        <Col xs={12} md={6}><Card size="small" loading={loading}><Statistic title="Chi phí phát sinh" value={vnd(t.cost)} valueStyle={{ color: '#dc2626' }} /><div className="text-xs text-gray-500">Ship lấy {vnd(t.pickup_fee)} · giao đổi {vnd(t.exchange_fee)} · ship ban đầu hoàn {vnd(t.refund_shipping)} · hàng lỗi {vnd(t.defect_cost)}</div></Card></Col>
        <Col xs={12} md={6}><Card size="small" loading={loading}><Statistic title="Tổng ảnh hưởng" value={vnd((t.refund_goods || 0) + (t.cost || 0))} /><div className="text-xs text-gray-500">Tiền hàng hoàn + chi phí phát sinh</div></Card></Col>
      </Row>
      {t.unknown_rows > 0 && <Alert type="warning" showIcon message={`${t.unknown_rows} yêu cầu thiếu số liệu (đánh dấu *)`} description="Phí GHN chỉ được lưu cho vận đơn tạo sau khi cập nhật; lô tồn đầu kỳ không có giá nhập. Chi phí của các yêu cầu này đang tính thiếu." />}
      <Card size="small">
        <Tabs items={[
          { key: 'rows', label: 'Từng yêu cầu', children: <Table rowKey="id" size="small" loading={loading} columns={columns} dataSource={data?.rows || []} scroll={{ x: 1300 }} pagination={{ pageSize: 20 }} /> },
          { key: 'reason', label: 'Theo lý do', children: <Table rowKey="reason" size="small" pagination={false} dataSource={data?.by_reason || []} columns={[{ title: 'Lý do', dataIndex: 'label' }, { title: 'Số yêu cầu', dataIndex: 'count', align: 'right' }, { title: 'Chi phí phát sinh', dataIndex: 'cost', align: 'right', render: vnd }]} /> },
          { key: 'product', label: 'Theo sản phẩm', children: <Table rowKey="product_id" size="small" pagination={false} dataSource={data?.by_product || []} columns={[{ title: 'Sản phẩm', dataIndex: 'name' }, { title: 'Khách trả', dataIndex: 'returned', align: 'right' }, { title: 'Lỗi được xác nhận', dataIndex: 'defective', align: 'right' }, { title: 'Đã bán trong kỳ', dataIndex: 'sold', align: 'right' }, { title: 'Tỷ lệ lỗi', dataIndex: 'rate', align: 'right', render: (v) => (v == null ? '-' : <Tag color={v >= 5 ? 'red' : v >= 2 ? 'orange' : 'green'}>{v}%</Tag>) }]} /> },
          { key: 'supplier', label: 'Theo nhà cung cấp / lô', children: <Table rowKey="supplier" size="small" pagination={false} dataSource={data?.by_supplier || []} columns={[{ title: 'Nhà cung cấp', dataIndex: 'supplier' }, { title: 'Số lượng lỗi', dataIndex: 'quantity', align: 'right' }, { title: 'Các lô', dataIndex: 'lots', render: (v) => v.join(', ') || '-' }]} /> },
        ]} />
      </Card>
    </div>
  );
}
