// Hộp đếm kiểm kho dùng phiếu nháp chung trên server: nhiều người cùng đếm, tự lưu từng lô.
// Lô ai đếm thì khóa cho người đó; người khác chỉ thấy "đã đếm bởi ...", không thấy số (giữ kiểm kho "mù").
// Người đếm nhả lô được (quản lý nhả hộ khi người đó vắng). Màn hình mọi người tự cập nhật qua thông báo real-time.
import React, { useEffect, useRef, useState } from 'react';
import { Table, Tag, Button, Modal, Input, InputNumber, Select, DatePicker, Alert, message } from 'antd';
import { PlusOutlined, LockOutlined, UnlockOutlined } from '@ant-design/icons';
import axios from 'axios';
import dayjs from 'dayjs';
import { useLiveRefresh } from '../Notifications';
import { API, auth, errMsg, CONDITION_OPTIONS } from './common';
import { PhotoInput } from './ReceiveTab';

const SAVE_DELAY = 700;
const lotLabel = (v) => (v === 'TON-DAU-KY' ? 'Tồn đầu kỳ' : v);
const blankLine = { counted_qty: null, defect_qty: 0, condition: 'OK', images: [], note: '' };
const toDay = (v) => (v ? dayjs(v) : null);

// Tóm tắt nháp chung cho nút ngoài trang: đã đếm bao nhiêu lô, mấy người
export const draftSummary = (draft, total) => {
  const counted = Object.keys(draft?.lines || {}).length;
  return counted || draft?.extras?.length ? `đã đếm ${counted}/${total} lô, ${draft.counters.length} người` : null;
};

export function useStockCountDraft(kind) {
  const [draft, setDraft] = useState(null);
  const load = () => axios.get(`${API}/purchasing/stock-counts/draft`, { ...auth(), params: { kind } }).then((r) => setDraft(r.data.data)).catch(() => {});
  useEffect(() => { load(); }, [kind]); // eslint-disable-line react-hooks/exhaustive-deps
  useLiveRefresh(['stock-count-draft', 'stock-counts'], load);
  return [draft, load];
}

export default function StockCountForm({ kind, T, tpl, draft, reloadDraft, open, onClose, onSubmitted, manager }) {
  // Sửa của mình chưa lưu xong (đè lên dữ liệu server khi hiển thị, để thông báo real-time không xóa số đang gõ)
  const [local, setLocal] = useState({});
  const [localExtras, setLocalExtras] = useState({});
  const [saving, setSaving] = useState(0);
  const [savedAt, setSavedAt] = useState(null);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const timers = useRef({});
  const versions = useRef({});
  const pending = useRef({});

  useEffect(() => { if (open) reloadDraft(); }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  const params = { ...auth(), params: { kind } };
  const track = (p) => { setSaving((n) => n + 1); return p.finally(() => setSaving((n) => n - 1)); };

  // ---- Lô trong danh sách
  const saveLine = (lotId, line) => {
    const v = (versions.current[lotId] || 0) + 1;
    versions.current[lotId] = v;
    clearTimeout(timers.current[lotId]);
    if (line.counted_qty === null || line.counted_qty === undefined) return; // chưa có số đếm thì chưa nhận lô
    const run = () => track(axios.put(`${API}/purchasing/stock-counts/draft/lines/${lotId}`, { kind, ...line }, auth()))
      .then(() => { setSavedAt(new Date()); if (versions.current[lotId] === v) setLocal(({ [lotId]: _, ...rest }) => rest); reloadDraft(); })
      .catch((e) => {
        message.warning(errMsg(e, 'Không lưu được lô này'), 5);
        if (e.response?.status === 409) setLocal(({ [lotId]: _, ...rest }) => rest);
        reloadDraft();
      })
      .finally(() => { delete pending.current[lotId]; });
    timers.current[lotId] = setTimeout(() => { pending.current[lotId] = run(); }, SAVE_DELAY);
  };
  const lineOf = (lotId) => {
    const server = draft?.lines?.[lotId];
    return local[lotId] || (server?.mine ? server : null) || blankLine;
  };
  const upd = (lotId, patch) => {
    const next = { ...lineOf(lotId), ...patch };
    setLocal((m) => ({ ...m, [lotId]: next }));
    saveLine(lotId, { counted_qty: next.counted_qty, defect_qty: next.defect_qty, condition: next.condition, images: next.images, note: next.note });
  };
  const release = (lotId) => {
    clearTimeout(timers.current[lotId]);
    versions.current[lotId] = (versions.current[lotId] || 0) + 1;
    track(axios.delete(`${API}/purchasing/stock-counts/draft/lines/${lotId}`, params))
      .then((r) => { message.success(r.data.message); setLocal(({ [lotId]: _, ...rest }) => rest); reloadDraft(); })
      .catch((e) => message.error(errMsg(e, 'Không nhả được lô')));
  };

  // ---- Hàng ngoài danh sách (mỗi dòng của người thêm)
  const extraOf = (x) => ({ ...x, ...(localExtras[x.id] || {}) });
  const saveExtra = (x) => {
    const key = `x:${x.id}`;
    clearTimeout(timers.current[key]);
    const body = { kind, id: x.id, product_id: x.product_id, lot_no: x.lot_no, counted_qty: x.counted_qty, note: x.note, images: x.images,
      manufacture_date: x.manufacture_date ? dayjs(x.manufacture_date).format('YYYY-MM-DD') : null, expiry_date: x.expiry_date ? dayjs(x.expiry_date).format('YYYY-MM-DD') : null };
    timers.current[key] = setTimeout(() => {
      pending.current[key] = track(axios.put(`${API}/purchasing/stock-counts/draft/extras`, body, auth()))
        .then(() => { setSavedAt(new Date()); reloadDraft(); })
        .catch((e) => message.warning(errMsg(e, 'Không lưu được dòng này')))
        .finally(() => { delete pending.current[key]; });
    }, SAVE_DELAY);
  };
  const updExtra = (x, patch) => {
    const next = { ...extraOf(x), ...patch };
    setLocalExtras((m) => ({ ...m, [x.id]: next }));
    saveExtra(next);
  };
  const addExtra = () => track(axios.put(`${API}/purchasing/stock-counts/draft/extras`, { kind }, auth()))
    .then(() => reloadDraft()).catch((e) => message.error(errMsg(e, 'Không thêm được dòng')));
  const removeExtra = (x) => track(axios.delete(`${API}/purchasing/stock-counts/draft/extras/${x.id}`, params))
    .then(() => { setLocalExtras(({ [x.id]: _, ...rest }) => rest); reloadDraft(); })
    .catch((e) => message.error(errMsg(e, 'Không xóa được dòng')));

  // ---- Gửi phiếu: chờ các lần lưu đang chờ xong rồi gửi
  const flush = async () => {
    for (const [k, t] of Object.entries(timers.current)) {
      if (t && !pending.current[k]) { clearTimeout(t); }
    }
    // Lưu ngay các sửa đang hẹn giờ
    Object.entries(local).forEach(([lotId, l]) => {
      if (l.counted_qty !== null && l.counted_qty !== undefined && !pending.current[lotId]) {
        pending.current[lotId] = axios.put(`${API}/purchasing/stock-counts/draft/lines/${lotId}`, { kind, ...l }, auth()).then(() => setLocal(({ [lotId]: _, ...rest }) => rest)).catch(() => {});
      }
    });
    Object.values(localExtras).forEach((x) => {
      pending.current[`x:${x.id}`] = axios.put(`${API}/purchasing/stock-counts/draft/extras`, { kind, ...x,
        manufacture_date: x.manufacture_date ? dayjs(x.manufacture_date).format('YYYY-MM-DD') : null, expiry_date: x.expiry_date ? dayjs(x.expiry_date).format('YYYY-MM-DD') : null }, auth()).catch(() => {});
    });
    await Promise.all(Object.values(pending.current));
  };
  const lots = tpl?.data || [];
  const countedIds = new Set([...Object.keys(draft?.lines || {}), ...Object.entries(local).filter(([, l]) => l.counted_qty != null).map(([k]) => k)]);
  const missing = lots.filter((l) => !countedIds.has(l.lot_id));
  const submit = async () => {
    if (missing.length) { message.warning(`Còn ${missing.length} lô chưa ai đếm (vd ${missing[0].name} - lô ${lotLabel(missing[0].lot_no)})`); return; }
    setBusy(true);
    try {
      await flush();
      const r = await axios.post(`${API}/purchasing/stock-counts`, { kind, note }, auth());
      (r.data.data.status === 'MATCHED' ? message.success : message.warning)(r.data.message, 6);
      setLocal({}); setLocalExtras({}); setNote('');
      onSubmitted();
    } catch (e) { message.error(errMsg(e, 'Không gửi được phiếu kiểm kho')); reloadDraft(); } finally { setBusy(false); }
  };

  const rows = lots.map((l) => {
    const server = draft?.lines?.[l.lot_id];
    const locked = server && !server.mine;
    return { ...l, server, locked, line: locked ? null : lineOf(l.lot_id) };
  });
  const lockTag = (s) => <Tag icon={<LockOutlined />} color="default">Đã đếm bởi {s.counted_by_name || 'người khác'} {dayjs(s.counted_at).format('HH:mm DD/MM')}</Tag>;

  return (
    <Modal open={open} width={1050} destroyOnHidden onCancel={onClose}
      title={<span>{T.title} {tpl?.week}<span className="text-xs font-normal text-gray-500 ml-2">{saving > 0 ? 'Đang lưu…' : savedAt ? `Đã lưu lúc ${dayjs(savedAt).format('HH:mm:ss')}` : 'Tự lưu lên hệ thống, đóng vẫn giữ'}</span></span>}
      footer={[
        <Button key="close" onClick={onClose}>Đóng (đếm tiếp sau)</Button>,
        <Button key="ok" type="primary" loading={busy} onClick={submit}>Gửi phiếu kiểm kho</Button>,
      ]}>
      <Alert className="mb-3" type="info" showIcon
        message={`Đã đếm ${lots.length - missing.length}/${lots.length} lô${draft?.counters?.length ? ` • Người đếm: ${draft.counters.map((c) => `${c.name || '?'} (${c.lots} lô)`).join(', ')}` : ''}`}
        description="Nhiều người đếm chung một phiếu: mỗi người nhập lô mình đếm, hệ thống tự lưu. Lô người khác đã đếm bị khóa và không hiện số. Đếm nhầm lô của mình thì sửa lại hoặc bấm Nhả lô. Đủ lô thì một người bấm Gửi phiếu." />
      <Table rowKey="lot_id" size="small" pagination={false} dataSource={rows} scroll={{ y: 420 }}
        rowClassName={(r) => (r.locked ? 'opacity-60' : '')}
        columns={[
          { title: T.item, dataIndex: 'name', render: (v, l) => <div>{v}{l.on_hold && <Tag className="ml-1">hết hạn, để riêng</Tag>}{l.unit && <div className="text-xs text-gray-500">Đơn vị: {l.unit}</div>}</div> },
          { title: 'Lô / HSD', width: 150, render: (_, l) => <div>{lotLabel(l.lot_no)}<div className="text-xs text-gray-500">HSD {dayjs(l.expiry_date).format('DD/MM/YYYY')}</div></div> },
          {
            title: 'Số đếm', width: 110,
            render: (_, l) => (l.locked ? lockTag(l.server) : <InputNumber size="small" min={0} precision={0} value={l.line.counted_qty} status={l.line.counted_qty == null ? 'warning' : ''} onChange={(v) => upd(l.lot_id, { counted_qty: v })} />),
            onCell: (l) => (l.locked ? { colSpan: 4 } : {}),
          },
          { title: 'Tình trạng', width: 170, onCell: (l) => (l.locked ? { colSpan: 0 } : {}), render: (_, l) => !l.locked && <Select size="small" className="w-full" value={l.line.condition} options={CONDITION_OPTIONS} onChange={(v) => upd(l.lot_id, { condition: v, defect_qty: v === 'OK' ? 0 : Math.max(l.line.defect_qty, 1) })} /> },
          { title: 'Số lỗi', width: 80, onCell: (l) => (l.locked ? { colSpan: 0 } : {}), render: (_, l) => !l.locked && <InputNumber size="small" min={0} precision={0} value={l.line.defect_qty} disabled={l.line.condition === 'OK'} onChange={(v) => upd(l.lot_id, { defect_qty: v ?? 0 })} /> },
          { title: 'Ảnh / ghi chú', width: 220, onCell: (l) => (l.locked ? { colSpan: 0 } : {}), render: (_, l) => !l.locked && <div className="flex flex-col gap-1">{l.line.condition !== 'OK' && <PhotoInput value={l.line.images} onChange={(v) => upd(l.lot_id, { images: v })} max={3} />}<Input size="small" maxLength={300} value={l.line.note} onChange={(e) => upd(l.lot_id, { note: e.target.value })} /></div> },
          {
            title: '', width: 130,
            render: (_, l) => {
              if (l.locked) return manager ? <Button size="small" icon={<UnlockOutlined />} onClick={() => release(l.lot_id)}>Nhả hộ</Button> : null;
              if (l.server?.mine) return <Button size="small" icon={<UnlockOutlined />} onClick={() => release(l.lot_id)}>Nhả lô</Button>;
              return null;
            },
          },
        ]} />
      <div className="mt-3 font-medium">Hàng ngoài danh sách (lô không có trên hệ thống)</div>
      {(draft?.extras || []).map((raw) => {
        if (!raw.mine) {
          const p = (tpl?.products || []).find((x) => x.id === raw.product_id);
          return <div key={raw.id} className="mt-2 text-sm text-gray-500"><LockOutlined /> {p?.name || 'Chưa chọn'}: do {raw.counted_by_name || 'người khác'} thêm{manager && <Button size="small" type="link" danger onClick={() => removeExtra(raw)}>Xóa hộ</Button>}</div>;
        }
        const x = extraOf(raw);
        return (
          <div key={x.id} className="flex flex-wrap gap-2 mt-2">
            <Select showSearch optionFilterProp="label" className="!w-64" placeholder={T.item} value={x.product_id} options={(tpl?.products || []).map((p) => ({ value: p.id, label: p.unit ? `${p.name} (${p.unit})` : p.name }))} onChange={(v) => updExtra(x, { product_id: v })} />
            <Input className="!w-32" placeholder="Số lô" value={x.lot_no} onChange={(e) => updExtra(x, { lot_no: e.target.value })} />
            <DatePicker className="!w-36" placeholder="NSX" format="DD/MM/YYYY" value={toDay(x.manufacture_date)} onChange={(v) => updExtra(x, { manufacture_date: v ? v.format('YYYY-MM-DD') : null })} />
            <DatePicker className="!w-36" placeholder="HSD" format="DD/MM/YYYY" value={toDay(x.expiry_date)} onChange={(v) => updExtra(x, { expiry_date: v ? v.format('YYYY-MM-DD') : null })} />
            <InputNumber className="!w-24" min={1} precision={0} placeholder="Số đếm" value={x.counted_qty} onChange={(v) => updExtra(x, { counted_qty: v })} />
            <Button danger size="small" onClick={() => removeExtra(x)}>Xóa</Button>
          </div>
        );
      })}
      <Button size="small" type="dashed" className="mt-2" icon={<PlusOutlined />} onClick={addExtra}>Thêm hàng ngoài danh sách</Button>
      <Input.TextArea className="mt-3" rows={2} maxLength={1000} placeholder="Ghi chú chung khi gửi phiếu (không bắt buộc)" value={note} onChange={(e) => setNote(e.target.value)} />
    </Modal>
  );
}
