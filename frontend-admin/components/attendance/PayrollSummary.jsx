// Tổng hợp chi lương (phía trên bảng lương) + hộp chi trả kèm bảng kê chuyển khoản (xuất file chuyển lương, in bảng kê có chữ ký)
import React, { useEffect, useState } from 'react';
import { Table, Tag, Button, Modal, Input, DatePicker, Alert, Checkbox, Space, Tooltip, message } from 'antd';
import { DownloadOutlined, PrinterOutlined, ArrowUpOutlined, ArrowDownOutlined, WarningOutlined } from '@ant-design/icons';
import { useNavigate } from 'react-router-dom';
import axios from 'axios';
import dayjs from 'dayjs';
import { PAYROLL_API, authConfig, errorText, money, ROLE_LABEL } from './attendanceApi';

const ROLE_COLOR = { DOCTOR: '#0f766e', CONSULTANT: '#2563eb', TECHNICIAN: '#9333ea', SALES: '#ea580c' };
const pct = (a, b) => (b ? Math.round((a / b) * 1000) / 10 : 0);
const sum = (items, k) => items.reduce((s, i) => s + Number(i[k] || 0), 0);
const unaccent = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'D');

const summarize = (items) => {
  const roles = {};
  for (const i of items) {
    const r = (roles[i.role] ||= { role: i.role, employees: 0, total: 0 });
    r.employees += 1; r.total += Number(i.total || 0);
  }
  return {
    employees: items.length, total: sum(items, 'total'), shift_pay: sum(items, 'shift_pay'), attendance_bonus: sum(items, 'attendance_bonus'),
    adjustments_plus: sum(items, 'adjustments_plus'), adjustments_minus: sum(items, 'adjustments_minus'),
    worked_shifts: sum(items, 'worked_shifts'), scheduled_shifts: sum(items, 'scheduled_shifts'), absent_shifts: sum(items, 'absent_shifts'),
    normal_violations: sum(items, 'normal_violations'), serious_violations: sum(items, 'serious_violations'),
    by_role: Object.values(roles).sort((a, b) => b.total - a.total),
  };
};

// Giải thích chênh lệch so với tháng trước theo từng khoản
const reasons = (cur, prev) => {
  const out = [];
  const d = (k) => cur[k] - prev[k];
  if (cur.employees !== prev.employees) out.push(`${cur.employees > prev.employees ? 'thêm' : 'bớt'} ${Math.abs(cur.employees - prev.employees)} nhân viên`);
  if (d('worked_shifts')) out.push(`${d('worked_shifts') > 0 ? '+' : ''}${d('worked_shifts')} ca có công (${d('shift_pay') > 0 ? '+' : ''}${money(d('shift_pay'))} lương ca)`);
  if (d('attendance_bonus')) out.push(`thưởng chuyên cần ${d('attendance_bonus') > 0 ? '+' : ''}${money(d('attendance_bonus'))}`);
  const adj = d('adjustments_plus') - d('adjustments_minus');
  if (adj) out.push(`khoản cộng / trừ ${adj > 0 ? '+' : ''}${money(adj)}`);
  return out;
};

function Stat({ label, value, sub, tone = 'text-slate-800' }) {
  return (
    <div className="border rounded-xl px-4 py-3 bg-white">
      <div className="text-xs text-gray-500">{label}</div>
      <div className={`text-xl font-bold ${tone}`}>{value}</div>
      {sub && <div className="text-xs text-gray-500 mt-0.5">{sub}</div>}
    </div>
  );
}

export function PayrollSummary({ items, previous, month, isPreview }) {
  if (!items.length) return null;
  const s = summarize(items);
  const diff = previous ? s.total - previous.total : null;
  const why = previous ? reasons(s, previous) : [];
  return (
    <div className="bg-white border rounded-xl p-4 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="font-semibold text-slate-800">Tổng hợp chi lương tháng {month.format('MM/YYYY')} {isPreview && <Tag>tạm tính</Tag>}</div>
        {previous && (
          <div className="text-sm">
            So với tháng {dayjs(`${previous.month}-01`).format('MM/YYYY')} ({money(previous.total)}):{' '}
            <b className={diff > 0 ? 'text-red-600' : diff < 0 ? 'text-green-600' : ''}>
              {diff > 0 ? <ArrowUpOutlined /> : diff < 0 ? <ArrowDownOutlined /> : null} {diff ? `${diff > 0 ? '+' : '−'}${money(Math.abs(diff))} (${diff > 0 ? '+' : ''}${pct(diff, previous.total)}%)` : 'không đổi'}
            </b>
          </div>
        )}
      </div>
      <div className="grid gap-3 grid-cols-2 lg:grid-cols-4">
        <Stat label="Tổng phải trả" value={money(s.total)} tone="text-teal-700" sub={`${s.employees} nhân viên`} />
        <Stat label="Ca có công / được xếp" value={`${s.worked_shifts}/${s.scheduled_shifts}`} sub={s.absent_shifts ? `vắng ${s.absent_shifts} ca` : 'không có ca vắng'} />
        <Stat label="Bình quân / nhân viên" value={money(s.employees ? Math.round(s.total / s.employees / 1000) * 1000 : 0)} />
        <Stat label="Vi phạm chấm công" value={`${s.normal_violations} / ${s.serious_violations}`} tone={s.serious_violations ? 'text-red-600' : 'text-slate-800'} sub="thường / nghiêm trọng" />
      </div>
      <div className="grid gap-4 lg:grid-cols-2">
        <div>
          <div className="text-sm font-medium mb-2">Cơ cấu</div>
          <table className="w-full text-sm">
            <tbody>
              <tr><td className="py-1">Lương ca có đi làm</td><td className="text-right">{money(s.shift_pay)}</td></tr>
              <tr><td className="py-1">+ Thưởng chuyên cần</td><td className="text-right text-teal-600">{money(s.attendance_bonus)}</td></tr>
              <tr><td className="py-1">+ Khoản cộng (thưởng, phụ cấp)</td><td className="text-right text-green-600">{money(s.adjustments_plus)}</td></tr>
              <tr><td className="py-1">− Khoản trừ (tạm ứng, bồi thường)</td><td className="text-right text-red-600">{money(s.adjustments_minus)}</td></tr>
              <tr className="border-t font-semibold"><td className="py-1">= Tổng phải trả <span className="font-normal text-xs text-gray-500">(làm tròn từng người 1.000đ)</span></td><td className="text-right">{money(s.total)}</td></tr>
            </tbody>
          </table>
          {why.length > 0 && <div className="text-xs text-gray-500 mt-2">Chênh lệch so với tháng trước do: {why.join('; ')}.</div>}
        </div>
        <div>
          <div className="text-sm font-medium mb-2">Theo vai trò</div>
          <div className="flex h-3 rounded overflow-hidden mb-2">
            {s.by_role.map((r) => <Tooltip key={r.role} title={`${ROLE_LABEL[r.role]}: ${pct(r.total, s.total)}%`}><div style={{ width: `${pct(r.total, s.total)}%`, background: ROLE_COLOR[r.role] || '#64748b' }} /></Tooltip>)}
          </div>
          <table className="w-full text-sm">
            <tbody>
              {s.by_role.map((r) => {
                const p = previous?.by_role?.find((x) => x.role === r.role);
                return (
                  <tr key={r.role}>
                    <td className="py-1"><span className="inline-block w-2 h-2 rounded-full mr-2" style={{ background: ROLE_COLOR[r.role] || '#64748b' }} />{ROLE_LABEL[r.role]} <span className="text-gray-500">({r.employees} người)</span></td>
                    <td className="text-right">{money(r.total)}</td>
                    <td className="text-right text-gray-500 w-16">{pct(r.total, s.total)}%</td>
                    <td className="text-right text-xs w-28">{p ? <span className={r.total > p.total ? 'text-red-600' : r.total < p.total ? 'text-green-600' : 'text-gray-400'}>{r.total === p.total ? '=' : `${r.total > p.total ? '+' : '−'}${money(Math.abs(r.total - p.total))}`}</span> : <span className="text-gray-400">mới</span>}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

// ---------- Bảng kê chi trả: file chuyển lương + in có chữ ký
const exportBankFile = (data, monthLabel) => {
  const rows = data.lines.filter((l) => l.method === 'BANK' && l.amount > 0);
  const esc = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const csv = [['STT', 'Số tài khoản', 'Tên người thụ hưởng', 'Ngân hàng', 'Số tiền', 'Nội dung'],
    ...rows.map((l, i) => [i + 1, l.bank_account_no, unaccent(l.bank_account_name || l.name).toUpperCase(), l.bank_name, l.amount, `Luong thang ${monthLabel} ${unaccent(l.name)}`])]
    .map((r) => r.map(esc).join(',')).join('\r\n');
  const url = URL.createObjectURL(new Blob(['﻿' + csv], { type: 'text/csv;charset=utf-8' }));
  Object.assign(document.createElement('a'), { href: url, download: `chuyen-luong-${monthLabel.replace('/', '-')}.csv` }).click();
  URL.revokeObjectURL(url);
};

const printPayout = (data, monthLabel) => {
  const w = window.open('', '_blank');
  if (!w) { message.warning('Trình duyệt chặn cửa sổ in, hãy cho phép mở cửa sổ mới'); return; }
  const esc = (v) => String(v ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const rows = data.lines.map((l, i) => `<tr><td>${i + 1}</td><td>${esc(l.employee_code || '')}</td><td>${esc(l.name)}</td><td>${esc(ROLE_LABEL[l.role] || l.role)}</td>
    <td>${l.method === 'BANK' ? `${esc(l.bank_name)}<br>${esc(l.bank_account_no)}` : l.method === 'CASH' || l.method === 'MISSING' ? 'Tiền mặt' : '—'}</td><td class="r">${money(l.amount)}</td><td></td></tr>`).join('');
  const paid = data.paid_at ? `Đã chi ngày ${dayjs(data.paid_date || data.paid_at).format('DD/MM/YYYY')}, mã giao dịch ${esc(data.paid_ref)}` : 'Chưa chi trả';
  w.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>Bảng kê chi trả lương ${monthLabel}</title>
    <style>body{font-family:'Times New Roman',serif;margin:24px;color:#111}h2{text-align:center;margin:4px 0}p{margin:4px 0}table{width:100%;border-collapse:collapse;margin-top:12px;font-size:13px}
    th,td{border:1px solid #444;padding:5px 6px;vertical-align:top}th{background:#f1f5f9}.r{text-align:right;white-space:nowrap}.sign{display:flex;justify-content:space-around;margin-top:28px;text-align:center}
    .sign div{width:30%}.muted{color:#555;font-size:12px}@media print{button{display:none}}</style></head><body>
    <p><b>PHÒNG KHÁM DA LIỄU GLOWSKIN</b></p>
    <h2>BẢNG KÊ CHI TRẢ LƯƠNG THÁNG ${monthLabel}</h2>
    <p style="text-align:center" class="muted">${paid}</p>
    <table><thead><tr><th>STT</th><th>Mã NV</th><th>Họ tên</th><th>Vai trò</th><th>Tài khoản nhận</th><th>Số tiền</th><th>Ký nhận</th></tr></thead>
    <tbody>${rows}<tr><td colspan="5"><b>Tổng cộng (${data.lines.filter((l) => l.amount > 0).length} người)</b></td><td class="r"><b>${money(data.total)}</b></td><td></td></tr></tbody></table>
    <p class="muted">Chuyển khoản: ${money(data.bank_total)} • Tiền mặt: ${money(data.total - data.bank_total)}</p>
    <div class="sign"><div><b>Người lập</b><br><i>(ký, ghi rõ họ tên)</i></div><div><b>Kế toán</b><br><i>(ký, ghi rõ họ tên)</i></div><div><b>Quản lý duyệt</b><br><i>(ký, ghi rõ họ tên)</i></div></div>
    <p style="margin-top:16px"><button onclick="window.print()">In bảng kê</button></p></body></html>`);
  w.document.close();
};

// Hộp chi trả: trước khi chi => bảng kê + nhập mã giao dịch / ngày chi; đã chi => xem lại bảng kê đã chụp lại
export function PayoutModal({ open, payroll, month, onClose, onPaid }) {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(false);
  const [ref, setRef] = useState('');
  const [date, setDate] = useState(dayjs());
  const [cashAck, setCashAck] = useState(false);
  const [busy, setBusy] = useState(false);
  const navigate = useNavigate();
  const monthLabel = month.format('MM/YYYY');
  const paid = Boolean(payroll?.paid_at);

  useEffect(() => {
    if (!open || !payroll) return;
    setRef(''); setCashAck(false);
    // Mặc định: hôm nay, nhưng không trước cuối tháng lương
    const end = month.endOf('month');
    setDate(dayjs().isBefore(end, 'day') ? end : dayjs());
    setLoading(true);
    axios.get(`${PAYROLL_API}/${payroll.id}/payout`, authConfig()).then((r) => setData(r.data.data))
      .catch((e) => message.error(errorText(e, 'Không tải được bảng kê')))
      .finally(() => setLoading(false));
  }, [open, payroll?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const submit = async () => {
    setBusy(true);
    try {
      const r = await axios.post(`${PAYROLL_API}/${payroll.id}/paid`, { paid_ref: ref, paid_date: date.format('YYYY-MM-DD'), cash_ack: cashAck }, authConfig());
      message.success(r.data.message);
      onPaid();
    } catch (e) { message.error(errorText(e, 'Không ghi nhận được')); } finally { setBusy(false); }
  };

  const missing = data?.lines.filter((l) => l.method === 'MISSING') || [];
  const METHOD = { BANK: null, CASH: <Tag color="gold">Tiền mặt</Tag>, MISSING: <Tag color="red" icon={<WarningOutlined />}>Thiếu tài khoản</Tag>, NONE: <Tag>Không có lương</Tag> };

  return (
    <Modal open={open} width={900} onCancel={onClose} destroyOnHidden
      title={paid ? `Bảng kê chi trả lương tháng ${monthLabel}` : `Chi trả lương tháng ${monthLabel}`}
      footer={paid ? [
        <Button key="file" icon={<DownloadOutlined />} disabled={!data} onClick={() => exportBankFile(data, monthLabel)}>File chuyển lương</Button>,
        <Button key="print" icon={<PrinterOutlined />} disabled={!data} onClick={() => printPayout(data, monthLabel)}>In bảng kê</Button>,
        <Button key="close" type="primary" onClick={onClose}>Đóng</Button>,
      ] : [
        <Button key="file" icon={<DownloadOutlined />} disabled={!data} onClick={() => exportBankFile(data, monthLabel)}>File chuyển lương</Button>,
        <Button key="print" icon={<PrinterOutlined />} disabled={!data} onClick={() => printPayout(data, monthLabel)}>In bảng kê</Button>,
        <Button key="cancel" onClick={onClose}>Đóng</Button>,
        <Button key="ok" type="primary" loading={busy} disabled={!data || ref.trim().length < 4 || (missing.length > 0 && !cashAck)} onClick={submit}>Xác nhận đã chi trả</Button>,
      ]}>
      {data && (
        <>
          <div className="grid grid-cols-3 gap-3 mb-3">
            <div className="border rounded-lg p-3"><div className="text-xs text-gray-500">{paid ? 'Tổng đã chi' : 'Tổng phải chuyển'}</div><div className="text-xl font-bold text-teal-700">{money(data.total)}</div></div>
            <div className="border rounded-lg p-3"><div className="text-xs text-gray-500">Chuyển khoản</div><div className="text-lg font-semibold">{money(data.bank_total)}</div><div className="text-xs text-gray-500">{data.lines.filter((l) => l.method === 'BANK' && l.amount > 0).length} người</div></div>
            <div className="border rounded-lg p-3"><div className="text-xs text-gray-500">{paid ? 'Tiền mặt' : 'Chưa có tài khoản'}</div><div className={`text-lg font-semibold ${!paid && missing.length ? 'text-red-600' : ''}`}>{money(data.total - data.bank_total)}</div><div className="text-xs text-gray-500">{data.lines.filter((l) => ['CASH', 'MISSING'].includes(l.method)).length} người</div></div>
          </div>
          {paid && <Alert className="mb-3" type="success" showIcon message={`Đã chi ngày ${dayjs(data.paid_date || data.paid_at).format('DD/MM/YYYY')}, mã giao dịch ${data.paid_ref}. Bảng kê lưu theo số tiền và tài khoản lúc chi.`} />}
          {!paid && missing.length > 0 && (
            <Alert className="mb-3" type="error" showIcon message={`${missing.length} nhân viên chưa có tài khoản ngân hàng trong Hồ sơ nhân sự`}
              description={<div>Bổ sung tài khoản rồi mở lại hộp này, hoặc trả tiền mặt và tick xác nhận bên dưới. <Button size="small" type="link" onClick={() => navigate('/staff-records')}>Mở Hồ sơ nhân sự</Button></div>} />
          )}
        </>
      )}
      <Table rowKey="employee_id" size="small" loading={loading} pagination={false} dataSource={data?.lines || []} scroll={{ y: 320 }}
        rowClassName={(l) => (l.method === 'MISSING' ? 'bg-red-50' : '')}
        columns={[
          { title: 'Nhân viên', render: (_, l) => <div><b>{l.name}</b><div className="text-xs text-gray-500">{l.employee_code || '—'} • {ROLE_LABEL[l.role]}</div></div> },
          { title: 'Tài khoản nhận', render: (_, l) => (l.method === 'BANK' ? <div>{l.bank_name}<div className="text-xs text-gray-500">{l.bank_account_no} • {l.bank_account_name}</div></div> : METHOD[l.method]) },
          { title: 'Số tiền', dataIndex: 'amount', align: 'right', width: 150, render: (v) => <b>{money(v)}</b> },
        ]} />
      {!paid && data && (
        <div className="mt-3 space-y-2">
          <div className="text-sm text-gray-600">Bước 1: tải File chuyển lương, dùng chức năng chi lương / chuyển tiền theo lô trên Internet Banking của phòng khám (hoặc chuyển từng người theo bảng kê). Bước 2: sau khi ngân hàng chuyển xong, nhập mã giao dịch ngân hàng trả về (in trên biên lai hoặc sao kê) và ngày chuyển. Sau bước này không mở khóa bảng lương được nữa.</div>
          <Space wrap>
            <Input className="!w-64" maxLength={50} placeholder="Mã giao dịch ngân hàng (VD: FT26336...)" value={ref} onChange={(e) => setRef(e.target.value)} />
            <DatePicker value={date} onChange={(v) => v && setDate(v)} format="DD/MM/YYYY" allowClear={false}
              disabledDate={(d) => d.isAfter(dayjs(), 'day') || d.isBefore(month.endOf('month'), 'day')} />
          </Space>
          {missing.length > 0 && <div><Checkbox checked={cashAck} onChange={(e) => setCashAck(e.target.checked)}>Đã trả tiền mặt cho {missing.map((l) => l.name).join(', ')} (có ký nhận trên bảng kê in)</Checkbox></div>}
        </div>
      )}
    </Modal>
  );
}
