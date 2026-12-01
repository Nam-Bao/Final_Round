// Kiểm kho: mỹ phẩm (NVBH, hàng tuần) | vật tư (KTV, hàng tháng). Người đếm đếm từng lô mà KHÔNG thấy số trên hệ thống
// (kiểm kho "mù"), ghi hàng lỗi + ảnh, khai thêm hàng ngoài danh sách. Lệch dù 1 đơn vị => quản lý đếm lại và chốt số.
// Vật tư: quản lý thấy thêm hao hụt so với lượng đã xuất theo định mức từ lần kiểm trước.
import React, { useEffect, useState } from 'react';
import { Table, Tag, Button, Modal, Input, InputNumber, Checkbox, Alert, Image, message } from 'antd';
import { CheckSquareOutlined } from '@ant-design/icons';
import axios from 'axios';
import dayjs from 'dayjs';
import { useLiveRefresh } from '../Notifications';
import { API, auth, errMsg, role, isManagerRole, COUNT_STATUS, CONDITIONS } from './common';
import StockCountForm, { useStockCountDraft, draftSummary } from './StockCountForm';

const TEXT = {
  PRODUCT: { period: 'Tuần', what: 'mỹ phẩm', item: 'Sản phẩm', counter: 'NVBH', title: 'Kiểm kho tuần', usable: 'còn bán được' },
  MATERIAL: { period: 'Tháng', what: 'vật tư', item: 'Vật tư', counter: 'KTV', title: 'Kiểm vật tư tháng', usable: 'còn dùng được' },
};
const qty = (v, l) => (v === null || v === undefined ? '-' : `${v}${l?.unit ? ` ${l.unit}` : ''}`);
const LOSS_ALERT = 0.05; // hao hụt quá 5% lượng đã xuất theo định mức thì tô đỏ

// Vật tư: hao hụt so với lượng đã xuất theo định mức từ lần kiểm trước (thiếu = số hệ thống - số chốt / số đếm)
function UsageTable({ r }) {
  const short = {};
  for (const l of r.lines) short[l.product_id] = (short[l.product_id] || 0) + Number(l.system_qty || 0) - Number(l.final_qty ?? (l.counted_qty - (l.defect_qty || 0)));
  const data = (r.usage || []).map((u) => ({ ...u, short: short[u.product_id] || 0 }));
  if (!data.length) return null;
  return (
    <div className="mb-3">
      <div className="font-medium mb-1">Hao hụt so với định mức (từ {dayjs(data[0].since).format('DD/MM/YYYY')}){r.status === 'PENDING_REVIEW' && <span className="text-xs text-gray-500 font-normal"> • tạm tính theo số KTV đếm, chốt xong tính theo số chốt</span>}</div>
      <Table rowKey="product_id" size="small" pagination={false} dataSource={data}
        rowClassName={(u) => (u.short > 0 && (!u.used || u.short / u.used > LOSS_ALERT) ? 'stockcount-diff' : '')}
        columns={[
          { title: 'Vật tư', dataIndex: 'name' },
          { title: 'Đã xuất theo buổi', dataIndex: 'used', width: 150, render: (v, u) => qty(v, u) },
          { title: 'Thiếu so với hệ thống', dataIndex: 'short', width: 170, render: (v, u) => (v > 0 ? <b className="text-red-600">{qty(v, u)}</b> : v < 0 ? `dư ${qty(-v, u)}` : '-') },
          { title: 'Tỷ lệ hao hụt', width: 130, render: (_, u) => (u.short > 0 ? (u.used ? <b className={u.short / u.used > LOSS_ALERT ? 'text-red-600' : ''}>{((u.short / u.used) * 100).toFixed(1)}%</b> : <b className="text-red-600">thiếu, không có xuất</b>) : '-') },
        ]} />
    </div>
  );
}
// Dòng lệch số / có hàng lỗi / hàng ngoài danh sách (quản lý cần xem lại)
const needs = (l) => l.extra || l.counted_qty !== l.system_qty || l.defect_qty > 0;
const DIFF_CSS = '.stockcount-diff > td { background: #fef2f2 !important; } .stockcount-diff:hover > td { background: #fee2e2 !important; }';

export default function StockCountTab({ kind = 'PRODUCT' }) {
  const manager = isManagerRole(role());
  const T = TEXT[kind];
  const [rows, setRows] = useState([]);
  const [tpl, setTpl] = useState(null);
  const [counting, setCounting] = useState(false);
  const [draft, reloadDraft] = useStockCountDraft(kind);
  const [review, setReview] = useState(null);
  const [busy, setBusy] = useState(false);
  const load = () => {
    axios.get(`${API}/purchasing/stock-counts`, { ...auth(), params: { kind } }).then((r) => setRows(r.data.data || [])).catch(() => message.error('Không tải được phiếu kiểm kho'));
    axios.get(`${API}/purchasing/stock-counts/template`, { ...auth(), params: { kind } }).then((r) => setTpl(r.data)).catch(() => {});
  };
  useEffect(() => { load(); }, []);
  useLiveRefresh(['stock-counts'], load);

  const openReview = (r) => setReview({ r, checked: false, note: '', finals: Object.fromEntries(r.lines.map((l, i) => [i, needs(l) ? null : l.system_qty])) });
  const submitReview = async () => {
    setBusy(true);
    try {
      const r = await axios.put(`${API}/purchasing/stock-counts/${review.r.id}/review`, {
        checked: review.checked, note: review.note, finals: Object.entries(review.finals).filter(([, v]) => v !== null && v !== undefined).map(([index, final_qty]) => ({ index: Number(index), final_qty })),
      }, auth());
      message.success(r.data.message); setReview(null); load();
    } catch (e) { message.error(errMsg(e, 'Không chốt được phiếu')); } finally { setBusy(false); }
  };

  return (
    <>
      <style>{DIFF_CSS}</style>
      <Alert className="mb-3" type={tpl?.this_week ? 'success' : 'warning'} showIcon
        message={tpl?.this_week ? `${T.period} ${tpl.week} đã kiểm ${T.what} (${tpl.this_week.code}, ${COUNT_STATUS[tpl.this_week.status]?.label.toLowerCase()})` : `${T.period} ${tpl?.week || ''} chưa kiểm ${T.what}`}
        description={kind === 'MATERIAL'
          ? 'KTV đếm thực tế từng lô vật tư theo đơn vị tính (chiếc, ml, g; chai đã mở thì ước theo vạch). Không có số trên hệ thống để đối chiếu. Vật tư hỏng ghi số lượng + ảnh. Gặp lô không có trong danh sách thì thêm ở mục Hàng ngoài danh sách. Lệch dù 1 đơn vị, quản lý sẽ đếm lại và xem hao hụt so với định mức.'
          : 'Đếm thực tế từng lô (số lô, HSD in trên bao bì); không có số trên hệ thống để đối chiếu. Hàng lỗi ghi số lượng + ảnh. Gặp hàng không có trong danh sách thì thêm ở mục Hàng ngoài danh sách. Lệch dù 1 sản phẩm, quản lý sẽ đếm lại.'} />
      <div className="flex justify-end mb-3"><Button type="primary" icon={<CheckSquareOutlined />} disabled={!tpl} onClick={() => setCounting(true)}>{draftSummary(draft, tpl?.data?.length || 0) ? `Tiếp tục kiểm ${kind === 'MATERIAL' ? 'vật tư' : 'kho'} (${draftSummary(draft, tpl?.data?.length || 0)})` : `Bắt đầu kiểm ${kind === 'MATERIAL' ? 'vật tư' : 'kho'}`}</Button></div>
      <Table rowKey="id" dataSource={rows} size="middle" pagination={{ pageSize: 10 }}
        expandable={{
          expandedRowRender: (r) => (<>
            {manager && kind === 'MATERIAL' && <UsageTable r={r} />}
            <Table rowKey={(l, i) => `${l.lot_id || 'x'}-${i}`} size="small" pagination={false} dataSource={r.lines}
              rowClassName={(l) => (manager && needs(l) ? 'stockcount-diff' : '')}
              columns={[
                { title: T.item, dataIndex: 'name', render: (v, l) => <div>{v}{l.extra && <Tag color="purple" className="ml-1">ngoài danh sách</Tag>}{l.on_hold && <Tag className="ml-1">hết hạn, chờ hủy</Tag>}</div> },
                { title: 'Lô / HSD', render: (_, l) => `${l.lot_no === 'TON-DAU-KY' ? 'Tồn đầu kỳ' : l.lot_no} • ${dayjs(l.expiry_date).format('DD/MM/YYYY')}` },
                ...(manager ? [{ title: 'Hệ thống', dataIndex: 'system_qty', width: 100, render: (v, l) => qty(v, l) }] : []),
                { title: 'Đếm', dataIndex: 'counted_qty', width: 100, render: (v, l) => (manager && v !== l.system_qty ? <b className="text-red-600">{qty(v, l)}</b> : qty(v, l)) },
                ...(manager ? [{ title: 'Lệch', width: 70, render: (_, l) => { const d = Number(l.counted_qty || 0) - Number(l.system_qty || 0); return d ? <b className="text-red-600">{d > 0 ? `+${d}` : d}</b> : '-'; } }] : []),
                { title: 'Lỗi', width: 140, render: (_, l) => (l.defect_qty ? <span className={manager ? 'text-red-600 font-semibold' : ''}>{l.defect_qty} ({CONDITIONS[l.condition]})</span> : '-') },
                ...(manager ? [{ title: 'Chốt', dataIndex: 'final_qty', width: 70, render: (v) => v ?? '-' }] : []),
                { title: 'Người đếm', dataIndex: 'counted_by_name', width: 140, render: (v) => v || '-' },
                { title: 'Ghi chú / ảnh', render: (_, l) => <div>{l.note}{l.images?.length > 0 && <Image.PreviewGroup>{l.images.map((u) => <Image key={u} src={u} width={40} height={40} className="object-cover ml-1 rounded" />)}</Image.PreviewGroup>}</div> },
              ]} />
          </>),
        }}
        columns={[
          { title: 'Phiếu', dataIndex: 'code', width: 150, render: (v, r) => <div><b>{v}</b><div className="text-xs text-gray-500">{T.period} {r.week} • {dayjs(r.createdAt).format('HH:mm DD/MM')}</div></div> },
          { title: 'Người đếm', width: 200, render: (_, r) => (r.counter_names?.length ? r.counter_names.join(', ') : r.counted_by_name) },
          { title: 'Số dòng', render: (_, r) => <span>{r.lines.length} lô{r.diff_count ? <span className="text-red-600"> • {r.diff_count} dòng lệch / lỗi</span> : ''}</span> },
          { title: 'Trạng thái', width: 200, render: (_, r) => <div><Tag color={COUNT_STATUS[r.status]?.color}>{COUNT_STATUS[r.status]?.label}</Tag>{r.review_note && <div className="text-xs text-gray-500">{r.reviewed_by_name}: {r.review_note}</div>}</div> },
          ...(manager ? [{ title: '', width: 110, render: (_, r) => r.status === 'PENDING_REVIEW' && <Button size="small" type="primary" onClick={() => openReview(r)}>Đếm lại & chốt</Button> }] : []),
        ]} />

      <StockCountForm kind={kind} T={T} tpl={tpl} draft={draft} reloadDraft={reloadDraft} manager={manager}
        open={counting} onClose={() => setCounting(false)} onSubmitted={() => { setCounting(false); load(); reloadDraft(); }} />

      <Modal open={!!review} title={`Đếm lại và chốt phiếu ${review?.r.code}`} onCancel={() => setReview(null)} onOk={submitReview} confirmLoading={busy} cancelText="Đóng" okText="Chốt phiếu" width={900} destroyOnHidden>
        <Alert className="mb-3" type="warning" showIcon message={`Đếm lại thực tế các dòng lệch / lỗi, nhập số ${T.usable} (hàng lỗi bị loại không tính). Hệ thống điều chỉnh lô theo chênh lệch so với số hệ thống lúc đếm (đã tính ${kind === 'MATERIAL' ? 'vật tư xuất cho buổi dịch vụ' : 'hàng bán ra'} trong lúc chờ).`} />
        {kind === 'MATERIAL' && review && <UsageTable r={review.r} />}
        <Table rowKey={(l, i) => i} size="small" pagination={false} dataSource={(review?.r.lines || []).map((l, i) => ({ ...l, idx: i })).filter(needs)}
          rowClassName={() => 'stockcount-diff'}
          columns={[
            { title: T.item, dataIndex: 'name', render: (v, l) => <div>{v}{l.extra && <Tag color="purple" className="ml-1">ngoài danh sách</Tag>}<div className="text-xs text-gray-500">Lô {l.lot_no === 'TON-DAU-KY' ? 'Tồn đầu kỳ' : l.lot_no} • HSD {dayjs(l.expiry_date).format('DD/MM/YYYY')}</div></div> },
            { title: 'Hệ thống', dataIndex: 'system_qty', width: 90, render: (v, l) => qty(v, l) },
            { title: `${T.counter} đếm`, dataIndex: 'counted_qty', width: 90, render: (v, l) => (v !== l.system_qty ? <b className="text-red-600">{qty(v, l)}</b> : qty(v, l)) },
            { title: 'Lệch', width: 70, render: (_, l) => { const d = Number(l.counted_qty || 0) - Number(l.system_qty || 0); return d ? <b className="text-red-600">{d > 0 ? `+${d}` : d}</b> : '-'; } },
            { title: 'Lỗi', width: 140, render: (_, l) => (l.defect_qty ? `${l.defect_qty} (${CONDITIONS[l.condition]})` : '-') },
            { title: 'Số chốt', width: 110, render: (_, l) => <InputNumber size="small" min={0} precision={0} value={review.finals[l.idx]} onChange={(v) => setReview((x) => ({ ...x, finals: { ...x.finals, [l.idx]: v } }))} /> },
          ]} />
        <Input.TextArea className="mt-3" rows={2} maxLength={1000} placeholder="Kết quả đếm lại / nguyên nhân chênh lệch (bắt buộc)" value={review?.note} onChange={(e) => setReview((x) => ({ ...x, note: e.target.value }))} />
        <Checkbox className="mt-2" checked={review?.checked} onChange={(e) => setReview((x) => ({ ...x, checked: e.target.checked }))}>Tôi đã đếm lại thực tế các dòng chênh lệch</Checkbox>
      </Modal>
    </>
  );
}
