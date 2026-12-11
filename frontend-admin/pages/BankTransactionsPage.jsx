import React, { useCallback, useEffect, useState } from 'react';
import { Card, Table, Tag, Button, Modal, Input, InputNumber, Radio, Segmented, Alert, message, Typography } from 'antd';
import axios from 'axios';
import dayjs from 'dayjs';
import RefundTransferNote from '../components/RefundTransferNote';
import { useLiveRefresh } from '../components/Notifications';
import { API_BASE } from '../config';

const { Text } = Typography;
const API = `${API_BASE}/api/booking/bank-transactions`;
const RETURNS_API = `${API_BASE}/api/commerce/returns`;
const headers = () => ({ Authorization: `Bearer ${sessionStorage.getItem('admin_token')}` });
const money = (n) => `${Number(n || 0).toLocaleString('vi-VN')} đ`;
const currentUser = () => { try { return JSON.parse(sessionStorage.getItem('admin_user') || '{}') || {}; } catch { return {}; } };

const STATUS = {
  PARTIAL: { color: 'orange', text: 'Chuyển thiếu' },
  UNMATCHED: { color: 'red', text: 'Chưa khớp' },
  OVERPAID: { color: 'purple', text: 'Chuyển thừa' },
  MATCHED: { color: 'green', text: 'Đã khớp' },
  RESOLVED: { color: 'blue', text: 'Đã xử lý' },
};
const CODE_TYPE = { APPOINTMENT: 'Cọc khám', CONSULTATION: 'Cọc tư vấn', ORDER: 'Đơn mỹ phẩm', CHECKOUT: 'Thu sau khám', NONE: 'Không có mã' };
const RECEIPT_STATUS = { WAITING: { color: 'orange', text: 'Chờ đối chiếu sao kê' }, DISPUTED: { color: 'red', text: 'Sai lệch, chưa thấy tiền về' }, VERIFIED: { color: 'green', text: 'Đã đối chiếu' } };
const ACTION = { REFUNDED: 'Đã hoàn tiền cho khách', MANUAL: 'Đã xử lý tay cho khách', IGNORED: 'Không phải tiền của khách' };
const REFUND_SOURCE = { BANK_TX: 'Đối soát tiền vào', APPOINTMENT: 'Hoàn cọc khám', CONSULTATION: 'Hoàn cọc tư vấn', ORDER: 'Đơn mỹ phẩm hủy', RETURN: 'Hoàn trả hàng' };
const REFUND_STATUS = {
  WAITING: { color: 'orange', text: 'Chờ ngân hàng báo tiền ra' },
  DISPUTED: { color: 'red', text: 'Sai lệch, chưa thấy tiền ra' },
  VERIFIED: { color: 'green', text: 'Đã xác minh' },
};
// Khoản hoàn đã ghi quá 24 giờ mà ngân hàng chưa báo tiền ra: cần quản lý kiểm tra
const isLate = (r) => r.status !== 'VERIFIED' && dayjs().diff(dayjs(r.claimed_at), 'hour') >= 24;

// Thông tin khách để CSKH liên hệ hoàn tiền / xác nhận
function CustomerCell({ customer }) {
  if (customer) {
    return (
      <div className="text-sm leading-5">
        <b>{customer.name}</b>
        {customer.phone && <div><Text copyable>{customer.phone}</Text></div>}
        {customer.email && <div className="text-xs text-gray-500">{customer.email}</div>}
      </div>
    );
  }
  return <Text type="secondary" className="text-xs">Không xác định từ mã. Xem tên người chuyển trong nội dung hoặc tra sao kê ngân hàng theo mã tham chiếu.</Text>;
}

// Đối soát tiền vào: mọi giao dịch SePay báo về đều được lưu, khoản không tự khớp được lịch / đơn nằm ở "Chưa xử lý".
// Kiểm soát hoàn tiền: mọi lần nhân viên báo "đã hoàn" được đối chiếu với tiền ra trên ngân hàng.
export default function BankTransactionsPage() {
  const isManager = ['ADMIN', 'GEN_MANAGER'].includes(currentUser().role);
  const [tab, setTab] = useState('OPEN');
  const [rows, setRows] = useState([]);
  const [open, setOpen] = useState(0);
  const [stale, setStale] = useState({ count: 0, days: 7 }); // tiền vào chưa xử lý quá N ngày
  const [refundOpen, setRefundOpen] = useState(0);
  const [loading, setLoading] = useState(false);
  const [resolving, setResolving] = useState(null);
  const [form, setForm] = useState({ action: 'REFUNDED', ref: '', note: '', amount: 0, account: '' });
  const [reviewing, setReviewing] = useState(null);
  const [review, setReview] = useState({ result: 'VERIFIED', note: '' });
  const refundTab = tab.startsWith('REFUND_');
  // Hoàn tiền hàng trả: NVBH đã chốt hàng đạt, CSKH chuyển khoản rồi ghi mã giao dịch
  const returnTab = tab === 'RETURN_REFUND';
  // Thu chuyển khoản sau khám CSKH xác nhận tay (ngân hàng chưa báo): quản lý đối chiếu sao kê
  const receiptTab = tab.startsWith('RECEIPT_');
  const [receipts, setReceipts] = useState([]);
  const [receiptOpen, setReceiptOpen] = useState(0);
  const [checking, setChecking] = useState(null);
  const [check, setCheck] = useState({ result: 'VERIFIED', note: '' });
  const loadReceipts = useCallback(() => axios.get(`${API}/manual-receipts`, { headers: headers(), params: { status: tab === 'RECEIPT_DONE' ? 'DONE' : 'WAITING' } })
    .then((r) => { setReceipts(r.data.data || []); setReceiptOpen(r.data.open || 0); }).catch(() => {}), [tab]);
  useEffect(() => { loadReceipts(); }, [loadReceipts]);
  useLiveRefresh(['appointments', 'bank'], loadReceipts);
  const submitCheck = async () => {
    try {
      const res = await axios.put(`${API}/manual-receipts/${checking.id}/review`, check, { headers: headers() });
      message.success(res.data.message);
      setChecking(null);
      loadReceipts();
    } catch (err) { message.error(err.response?.data?.message || 'Không lưu được'); }
  };
  const receiptColumns = [
    { title: 'Xác nhận lúc', dataIndex: 'at', width: 140, render: (v, r) => <><div>{dayjs(v).format('HH:mm DD/MM/YYYY')}</div><div className="text-xs text-gray-500">{r.by_name || 'CSKH'}</div></> },
    { title: 'Số tiền', dataIndex: 'amount', width: 110, align: 'right', render: (v) => <b>{money(v)}</b> },
    { title: 'Khách hàng', key: 'c', width: 190, render: (_, r) => <CustomerCell customer={r.customer} /> },
    { title: 'Nội dung / mã GD', key: 'ref', width: 200, render: (_, r) => <div className="text-xs">Nội dung đúng: <b>{r.content}</b><div>Mã GD CSKH nhập: {r.bank_ref}</div></div> },
    {
      title: 'Đối chiếu', key: 's', width: 230,
      render: (_, r) => <><Tag color={RECEIPT_STATUS[r.status]?.color}>{RECEIPT_STATUS[r.status]?.text}</Tag>{r.verified_by_bank && <div className="text-xs text-gray-500">Ngân hàng đã báo khớp</div>}{r.review_note && <div className="text-xs text-gray-500 mt-1">{r.reviewed_by_name || 'Quản lý'}: {r.review_note}</div>}</>,
    },
    ...(isManager ? [{
      title: '', key: 'a', width: 90, fixed: 'right',
      render: (_, r) => r.status !== 'VERIFIED' && <Button size="small" onClick={() => { setChecking(r); setCheck({ result: 'VERIFIED', note: '' }); }}>Đối chiếu</Button>,
    }] : []),
  ];
  const [returnQueue, setReturnQueue] = useState([]);
  const [paying, setPaying] = useState(null);
  const [payRef, setPayRef] = useState('');
  const loadReturns = useCallback(() => axios.get(`${RETURNS_API}/refund-queue`, { headers: headers() })
    .then((r) => setReturnQueue(r.data.data || [])).catch(() => {}), []);
  useEffect(() => { loadReturns(); }, [loadReturns]);
  useLiveRefresh(['returns'], loadReturns);
  const submitPay = async () => {
    try {
      const res = await axios.put(`${RETURNS_API}/admin/${paying.id}/refund`, { refund_ref: payRef }, { headers: headers() });
      message.success(res.data.message);
      setPaying(null);
      loadReturns();
    } catch (err) { message.error(err.response?.data?.message || 'Không lưu được'); }
  };
  const me = currentUser();
  const returnColumns = [
    { title: 'Chốt lúc', dataIndex: 'refund_requested_at', width: 130, render: (v) => (v ? dayjs(v).format('HH:mm DD/MM/YYYY') : '') },
    { title: 'Đơn', key: 'o', width: 120, render: (_, r) => <b>#{String(r.order_id).slice(0, 8).toUpperCase()}{r.round >= 2 ? ` (lần ${r.round})` : ''}</b> },
    { title: 'Khách', key: 'c', width: 170, render: (_, r) => <div className="text-sm"><b>{r.Order?.recipient_name}</b><div><Text copyable>{r.Order?.shipping_phone}</Text></div></div> },
    { title: 'Hàng trả', key: 'i', width: 220, render: (_, r) => (r.items || []).map((i) => <div key={i.order_detail_id} className="text-xs">{i.name} x{i.quantity}</div>) },
    {
      title: 'Số tiền hoàn', key: 'm', width: 150, align: 'right',
      render: (_, r) => <><b>{money(r.refund_amount)}</b>{Number(r.refund_shipping) > 0 && <div className="text-xs text-gray-500">gồm ship {money(r.refund_shipping)}</div>}</>,
    },
    { title: 'Tài khoản khách', key: 'a', width: 220, render: (_, r) => <div className="text-xs">{r.bank_name} · <Text copyable>{r.bank_account}</Text> · {r.bank_holder}</div> },
    {
      title: '', key: 'x', width: 150, fixed: 'right',
      render: (_, r) => (r.refund_requested_by === me.id
        ? <span className="text-xs text-gray-500">Bạn đã chốt, người khác chuyển</span>
        : <Button size="small" type="primary" onClick={() => { setPaying(r); setPayRef(''); }}>Đã chuyển khoản</Button>),
    },
  ];

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [res, refunds] = await Promise.all([
        refundTab
          ? axios.get(`${API}/refunds`, { headers: headers(), params: { status: tab === 'REFUND_VERIFIED' ? 'VERIFIED' : 'OPEN' } })
          : axios.get(API, { headers: headers(), params: { status: returnTab || receiptTab ? 'OPEN' : tab } }),
        refundTab ? null : axios.get(`${API}/refunds`, { headers: headers(), params: { status: 'OPEN' } }).catch(() => null),
      ]);
      setRows(res.data.data || []);
      if (refundTab) setRefundOpen(res.data.open || 0);
      else {
        setOpen(res.data.open || 0);
        if (res.data.stale_days) setStale({ count: res.data.stale || 0, days: res.data.stale_days });
        if (refunds) setRefundOpen(refunds.data.open || 0);
      }
    } catch (err) { message.error(err.response?.data?.message || 'Không tải được giao dịch'); }
    finally { setLoading(false); }
  }, [tab, refundTab, returnTab, receiptTab]);

  useEffect(() => { load(); }, [load]);
  useLiveRefresh(['bank'], load);

  // Chuyển thừa: phần dư ghi trong lý do ("Chuyển thừa 10.000đ"); phần còn lại của khoản đã dùng để thanh toán
  const excessOf = (r) => (r?.status === 'OVERPAID' ? Number((String(r.reason || '').match(/thừa ([\d.]+)/) || [])[1]?.replace(/\./g, '') || 0) : 0);
  // Số hoàn mặc định và tối đa: chuyển thừa thì chỉ phần dư, còn lại toàn bộ khoản
  const refundDefault = (r) => excessOf(r) || Number(r?.amount || 0);

  const submit = async () => {
    try {
      const res = await axios.put(`${API}/${resolving.id}/resolve`, form, { headers: headers() });
      message.success(res.data.message);
      setResolving(null);
      load();
    } catch (err) { message.error(err.response?.data?.message || 'Không lưu được'); }
  };

  const submitReview = async () => {
    try {
      const res = await axios.put(`${API}/refunds/${reviewing.id}/review`, review, { headers: headers() });
      message.success(res.data.message);
      setReviewing(null);
      load();
    } catch (err) { message.error(err.response?.data?.message || 'Không lưu được'); }
  };

  const txColumns = [
    { title: 'Thời gian', dataIndex: 'received_at', width: 130, render: (v) => dayjs(v).format('HH:mm DD/MM/YYYY') },
    {
      title: 'Số tiền', dataIndex: 'amount', width: 120, align: 'right',
      render: (v, r) => (excessOf(r) > 0 && ['OVERPAID'].includes(r.status)
        ? <><b className="text-purple-700">{money(excessOf(r))}</b><div className="text-xs text-purple-700">cần hoàn</div><div className="text-xs text-gray-500">khoản chuyển {money(v)}</div></>
        : <b>{money(v)}</b>),
    },
    {
      title: 'Nội dung chuyển khoản', dataIndex: 'content', width: 220,
      render: (v, r) => <><div>{v}</div>{r.reference_code && <div className="text-xs text-gray-500">Mã tham chiếu: {r.reference_code}</div>}</>,
    },
    { title: 'Loại', dataIndex: 'code_type', width: 110, render: (v) => CODE_TYPE[v] || v },
    { title: 'Khách hàng', key: 'c', width: 200, render: (_, r) => <CustomerCell customer={r.customer} /> },
    {
      title: 'Tình trạng', key: 's', width: 260,
      render: (_, r) => (
        <>
          <Tag color={STATUS[r.status]?.color}>{STATUS[r.status]?.text}</Tag>
          {['PARTIAL', 'UNMATCHED', 'OVERPAID'].includes(r.status) && dayjs().diff(dayjs(r.received_at), 'day') >= stale.days && (
            <Tag color="red">Quá {stale.days} ngày chưa xử lý</Tag>
          )}
          {r.refund_status && <Tag color={REFUND_STATUS[r.refund_status].color}>{REFUND_STATUS[r.refund_status].text}</Tag>}
          {r.reason && <div className="text-xs text-gray-500 mt-1">{r.reason}</div>}
          {r.resolved_action && (
            <div className="text-xs text-gray-500 mt-1">
              {ACTION[r.resolved_action]}{r.resolved_ref ? ` (${r.resolved_ref})` : ''}: {r.resolved_note}
              {r.resolved_by_name && <div>Người xử lý: {r.resolved_by_name}, {dayjs(r.resolved_at).format('HH:mm DD/MM')}</div>}
            </div>
          )}
        </>
      ),
    },
    {
      title: '', key: 'a', width: 80, fixed: 'right',
      render: (_, r) => ['PARTIAL', 'UNMATCHED', 'OVERPAID'].includes(r.status) && (
        <Button size="small" type="primary" onClick={() => { setResolving(r); setForm({ action: 'REFUNDED', ref: '', note: '', amount: refundDefault(r), account: '' }); }}>Xử lý</Button>
      ),
    },
  ];

  const refundColumns = [
    {
      title: 'Ghi nhận', dataIndex: 'claimed_at', width: 150,
      render: (v, r) => (
        <>
          <div>{dayjs(v).format('HH:mm DD/MM/YYYY')}</div>
          <div className="text-xs text-gray-500">{r.claimed_by_name || 'Nhân viên'}</div>
          {isLate(r) && <Tag color="red" className="mt-1">Quá 24 giờ</Tag>}
        </>
      ),
    },
    { title: 'Nguồn', dataIndex: 'source', width: 130, render: (v) => REFUND_SOURCE[v] || v },
    { title: 'Số tiền', dataIndex: 'amount', width: 110, align: 'right', render: (v) => <b>{money(v)}</b> },
    { title: 'Khách hàng', key: 'c', width: 190, render: (_, r) => <CustomerCell customer={r.customer} /> },
    {
      title: 'Chuyển tới / bằng chứng', key: 'acc', width: 240,
      render: (_, r) => (
        <div className="text-xs leading-5">
          <div>{r.account}</div>
          <div>Nội dung phải có: <b>{r.content}</b></div>
          <div className="text-gray-500">Mã GD nhân viên nhập: {r.bank_ref}</div>
        </div>
      ),
    },
    {
      title: 'Đối chiếu', key: 's', width: 250,
      render: (_, r) => (
        <>
          <Tag color={REFUND_STATUS[r.status]?.color}>{REFUND_STATUS[r.status]?.text}</Tag>
          {r.verified_method === 'BANK' && r.bank_tx && (
            <div className="text-xs text-gray-500 mt-1">Ngân hàng báo tiền ra {dayjs(r.bank_tx.received_at).format('HH:mm DD/MM')}: {r.bank_tx.content}{r.bank_tx.reference_code ? ` (${r.bank_tx.reference_code})` : ''}</div>
          )}
          {r.manager_note && <div className="text-xs text-gray-500 mt-1">{r.verified_by_name || 'Quản lý'}: {r.manager_note}</div>}
        </>
      ),
    },
    ...(isManager ? [{
      title: '', key: 'a', width: 90, fixed: 'right',
      render: (_, r) => r.status !== 'VERIFIED' && <Button size="small" onClick={() => { setReviewing(r); setReview({ result: 'VERIFIED', note: '' }); }}>Đối chiếu</Button>,
    }] : []),
  ];

  return (
    <Card title="Đối soát tiền">
      {!refundTab && stale.count > 0 && (
        <Alert className="mb-3" type="error" showIcon message={`${stale.count} khoản tiền vào đã quá ${stale.days} ngày chưa xử lý`}
          description="Không ai liên hệ nhận tiền: quản lý tra sao kê hoặc app ngân hàng theo mã tham chiếu để biết tên, số tài khoản người chuyển, rồi chuyển trả với nội dung HOAN + mã và ghi lại bằng nút Xử lý. Chỉ chọn Không phải tiền của khách khi đã xác minh rõ." />
      )}
      {!refundTab && open > 0 && <Alert className="mb-3" type="warning" showIcon message={`Có ${open} khoản tiền chưa xử lý`} description="Liên hệ khách theo thông tin ở cột Khách hàng. Khách chuyển thiếu hoặc chuyển sau khi hết giữ chỗ: hoàn tiền, hoặc xác nhận cọc thủ công rồi ghi lại tại đây. Khách chuyển thừa: lịch hoặc đơn đã được xác nhận, chỉ cần hoàn phần dư." />}
      {refundTab && (
        <Alert className="mb-3" type="info" showIcon message="Khoản hoàn chỉ được xác minh khi ngân hàng báo tiền ra đúng nội dung HOAN và đúng số tiền"
          description={isManager
            ? 'Khoản quá 24 giờ chưa thấy tiền ra: kiểm tra sao kê ngân hàng. Thấy tiền ra (VD chuyển sai nội dung): xác nhận khớp. Không thấy: đánh dấu sai lệch và yêu cầu nhân viên chuyển lại, khoản sẽ tự xác minh khi ngân hàng báo tiền ra đúng mã.'
            : 'Nếu đã chuyển mà khoản vẫn chờ, kiểm tra lại nội dung chuyển khoản và báo quản lý.'} />
      )}
      <Segmented
        className="mb-3" value={tab} onChange={setTab}
        options={[
          { value: 'OPEN', label: `Tiền vào chưa xử lý (${open})` }, { value: 'RESOLVED', label: 'Đã xử lý' }, { value: 'MATCHED', label: 'Đã khớp tự động' },
          { value: 'RETURN_REFUND', label: `Hoàn tiền hàng trả (${returnQueue.length})` },
          { value: 'RECEIPT_WAITING', label: `Thu chuyển khoản xác nhận tay (${receiptOpen})` },
          { value: 'REFUND_OPEN', label: `Hoàn tiền chờ xác minh (${refundOpen})` }, { value: 'REFUND_VERIFIED', label: 'Hoàn tiền đã xác minh' },
        ]}
      />
      {receiptTab ? (
        <>
          <Alert className="mb-3" type="info" showIcon message="CSKH đã chốt bill sau khám theo xác nhận tay (ngân hàng chưa báo tiền về)"
            description={isManager ? 'Mở sao kê tài khoản phòng khám: thấy khoản tiền vào đúng số tiền thì xác nhận khớp; không thấy thì đánh dấu sai lệch và yêu cầu CSKH kiểm tra với khách. Ngân hàng báo sau đúng nội dung và số tiền thì tự khớp.' : 'Khoản này chờ quản lý đối chiếu sao kê.'} />
          <Segmented className="mb-3" size="small" value={tab} onChange={setTab} options={[{ value: 'RECEIPT_WAITING', label: 'Chờ đối chiếu / sai lệch' }, { value: 'RECEIPT_DONE', label: 'Đã đối chiếu' }]} />
          <Table rowKey="id" dataSource={receipts} pagination={{ pageSize: 15 }} scroll={{ x: 1000 }} columns={receiptColumns} locale={{ emptyText: 'Không có khoản thu xác nhận tay' }} />
        </>
      ) : returnTab ? (
        <>
          <Alert className="mb-3" type="info" showIcon message="Hàng khách trả đã được kiểm tra đạt, NVBH đã chốt hoàn tiền" description="Chuyển khoản đúng số tiền với nội dung HOAN + mã hiện trong hộp thoại, rồi ghi mã giao dịch. Khoản hoàn chuyển sang mục Hoàn tiền chờ xác minh để đối chiếu với tiền ra của ngân hàng." />
          <Table rowKey="id" dataSource={returnQueue} pagination={{ pageSize: 15 }} scroll={{ x: 1100 }} columns={returnColumns} locale={{ emptyText: 'Không có khoản hoàn tiền hàng trả chờ chuyển' }} />
        </>
      ) : (
        <Table rowKey="id" loading={loading} dataSource={rows} pagination={{ pageSize: 15 }} scroll={{ x: 1100 }} columns={refundTab ? refundColumns : txColumns} />
      )}

      <Modal title="Đối chiếu khoản thu chuyển khoản" open={!!checking} onCancel={() => setChecking(null)} onOk={submitCheck} okText="Lưu" cancelText="Đóng" destroyOnHidden>
        <p className="mb-2"><b>{money(checking?.amount)}</b>, nội dung đúng <b>{checking?.content}</b>, mã GD CSKH nhập {checking?.bank_ref}.</p>
        <Radio.Group className="flex flex-col gap-1 mb-3" value={check.result} onChange={(e) => setCheck({ ...check, result: e.target.value })}>
          <Radio value="VERIFIED">Sao kê có khoản tiền vào này (xác nhận khớp)</Radio>
          <Radio value="DISPUTED">Không thấy tiền vào (đánh dấu sai lệch)</Radio>
        </Radio.Group>
        <Input.TextArea rows={3} maxLength={500} placeholder="Ghi rõ đã đối chiếu thế nào (ít nhất 10 ký tự)" value={check.note} onChange={(e) => setCheck({ ...check, note: e.target.value })} />
      </Modal>

      <Modal title="Ghi nhận đã chuyển khoản hoàn tiền hàng trả" open={!!paying} onCancel={() => setPaying(null)} onOk={submitPay} okText="Xác nhận đã hoàn tiền" cancelText="Đóng" destroyOnHidden>
        {paying && (
          <>
            <RefundTransferNote sourceId={paying.id} amount={paying.refund_amount} />
            <p className="text-sm mb-2">Tài khoản khách: <b>{paying.bank_name} · {paying.bank_account} · {paying.bank_holder}</b></p>
            <Input maxLength={50} placeholder="Mã giao dịch chuyển khoản (bắt buộc)" value={payRef} onChange={(e) => setPayRef(e.target.value)} />
          </>
        )}
      </Modal>

      <Modal title="Xử lý khoản tiền" open={!!resolving} onCancel={() => setResolving(null)} onOk={submit} okText="Lưu" cancelText="Đóng" destroyOnHidden>
        <p className="mb-1"><b>{money(resolving?.amount)}</b> <Text type="secondary">{resolving?.content}</Text></p>
        {excessOf(resolving) > 0 && (
          <Alert className="mb-2" type="warning" showIcon message={`Khách chuyển thừa ${money(excessOf(resolving))}: chỉ hoàn phần này`}
            description={`${money(Number(resolving.amount) - excessOf(resolving))} của khoản chuyển đã dùng để thanh toán.`} />
        )}
        {resolving?.customer && <p className="mb-2 text-sm">Khách: <b>{resolving.customer.name}</b> {resolving.customer.phone}</p>}
        <Radio.Group className="flex flex-col gap-1 mb-3" value={form.action} onChange={(e) => setForm({ ...form, action: e.target.value })}>
          {Object.entries(ACTION).map(([value, label]) => <Radio key={value} value={value}>{label}</Radio>)}
        </Radio.Group>
        {form.action === 'REFUNDED' && (
          <>
            <RefundTransferNote sourceId={resolving?.id} amount={form.amount} />
            <div className="mb-2 flex items-center gap-2">
              <span className="text-sm">Số tiền hoàn</span>
              <InputNumber min={1} max={refundDefault(resolving)} value={form.amount} onChange={(v) => setForm({ ...form, amount: v || 0 })}
                formatter={(v) => `${v}`.replace(/\B(?=(\d{3})+(?!\d))/g, '.')} parser={(v) => v.replace(/\./g, '')} style={{ width: 160 }} addonAfter="đ" />
            </div>
            <Input className="mb-2" maxLength={200} placeholder="Tài khoản nhận hoàn: ngân hàng - số tài khoản - chủ tài khoản" value={form.account} onChange={(e) => setForm({ ...form, account: e.target.value })} />
          </>
        )}
        <Input className="mb-2" maxLength={50} placeholder={form.action === 'REFUNDED' ? 'Mã giao dịch hoàn tiền (bắt buộc)' : 'Mã giao dịch / số phiếu (nếu có)'} value={form.ref} onChange={(e) => setForm({ ...form, ref: e.target.value })} />
        <Input.TextArea rows={3} maxLength={500} placeholder="Nội dung xử lý (ít nhất 10 ký tự)" value={form.note} onChange={(e) => setForm({ ...form, note: e.target.value })} />
      </Modal>

      <Modal title="Đối chiếu sao kê" open={!!reviewing} onCancel={() => setReviewing(null)} onOk={submitReview} okText="Lưu" cancelText="Đóng" destroyOnHidden>
        <p className="mb-2"><b>{money(reviewing?.amount)}</b> tới {reviewing?.account}. Nội dung phải có <b>{reviewing?.content}</b>, mã GD nhân viên nhập {reviewing?.bank_ref}.</p>
        <Radio.Group className="flex flex-col gap-1 mb-3" value={review.result} onChange={(e) => setReview({ ...review, result: e.target.value })}>
          <Radio value="VERIFIED">Sao kê có khoản tiền ra này (xác nhận khớp)</Radio>
          <Radio value="DISPUTED">Không thấy tiền ra (đánh dấu sai lệch)</Radio>
        </Radio.Group>
        <Input.TextArea rows={3} maxLength={500} placeholder="Ghi rõ đã đối chiếu thế nào (ít nhất 10 ký tự). VD: Sao kê ngày 10/11 có GD FT2611... 50.000đ" value={review.note} onChange={(e) => setReview({ ...review, note: e.target.value })} />
      </Modal>
    </Card>
  );
}
