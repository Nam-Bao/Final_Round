import React, { useEffect, useState } from 'react';
import { Modal, Input, Button, Radio, Form, DatePicker, Select, Alert, Result, Typography, message } from 'antd';
import axios from 'axios';
import { API_BASE } from '../config';

const { Text } = Typography;
const API = `${API_BASE}/api`;
const headers = () => ({ Authorization: `Bearer ${sessionStorage.getItem('admin_token')}` });
const money = (n) => `${Number(n || 0).toLocaleString('vi-VN')}đ`;
const fmtDate = (d) => String(d || '').split('-').reverse().join('/');

// Tiếp nhận khách đến thẳng phòng khám: tìm theo mã hồ sơ / SĐT / email / tên, chưa có thì tạo hồ sơ nhanh, rồi đưa vào danh sách chờ
export default function WalkInModal({ open, onClose, onDone }) {
  const [form] = Form.useForm();
  const [phone, setPhone] = useState('');         // ô tìm kiếm: mã hồ sơ, SĐT, email hoặc tên
  const [kind, setKind] = useState(null);         // kiểu từ khóa server nhận ra: code | phone | email | name
  const [accounts, setAccounts] = useState(null); // null: chưa tìm
  const [picked, setPicked] = useState(null);     // `${customer_id}|${patient_profile_id}`
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(null);
  // Lịch hẹn ngày sau của hồ sơ đang chọn: khách muốn khám hôm nay thay cho lịch đó (cọc trừ vào lần khám này khi bác sĩ hoàn tất khám)
  const [future, setFuture] = useState(null);     // null: chưa tải / không áp dụng
  const [transferId, setTransferId] = useState(null); // id lịch muốn khám thay | 'KEEP' | null (chưa chọn)

  useEffect(() => {
    setFuture(null); setTransferId(null);
    if (!picked) return undefined;
    const [customer_id, patient_profile_id] = picked.split('|');
    let alive = true;
    axios.get(`${API}/booking/appointments/walk-in/transferable`, { headers: headers(), params: { customer_id, patient_profile_id } })
      .then((res) => { if (alive) setFuture(res.data.data || []); })
      .catch(() => { if (alive) setFuture([]); });
    return () => { alive = false; };
  }, [picked]);

  const reset = () => { setPhone(''); setKind(null); setAccounts(null); setPicked(null); setReason(''); setDone(null); setFuture(null); setTransferId(null); form.resetFields(); };
  const close = () => { reset(); onClose(); };

  const search = async () => {
    setBusy(true);
    try {
      const res = await axios.get(`${API}/identity/users/walk-in/lookup`, { headers: headers(), params: { q: phone.trim() } });
      setKind(res.data.kind || null);
      setAccounts(res.data.data || []);
      setPicked(null);
    } catch (err) { message.error(err.response?.data?.message || 'Không tìm được khách'); }
    finally { setBusy(false); }
  };

  const renewCode = async (id) => {
    try {
      const res = await axios.post(`${API}/identity/users/walk-in/${id}/claim-code`, {}, { headers: headers() });
      setAccounts((list) => list.map((a) => (a.id === id ? { ...a, claim_code: res.data.data.claim_code } : a)));
      message.success('Đã cấp mã mới');
    } catch (err) { message.error(err.response?.data?.message || 'Không cấp được mã'); }
  };

  const submit = async () => {
    let customer_id;
    let patient_profile_id;
    let claim_code = null;
    let record_code = null;
    setBusy(true);
    try {
      if (accounts.length) {
        if (!picked) { message.warning('Chọn hồ sơ người khám'); return; }
        if (future?.length && !transferId) { message.warning('Khách đang có lịch hẹn ngày sau: chọn khám thay cho lịch đó hoặc giữ lịch'); return; }
        [customer_id, patient_profile_id] = picked.split('|');
        const acc = accounts.find((a) => a.id === customer_id);
        claim_code = acc?.claim_code || null;
        record_code = acc?.profiles.find((p) => p.id === patient_profile_id)?.record_code || null;
      } else {
        const values = await form.validateFields();
        const res = await axios.post(`${API}/identity/users/walk-in`, {
          ...values, phone: kind === 'phone' ? phone.trim() : String(values.phone || '').trim(), dob: values.dob ? values.dob.format('YYYY-MM-DD') : null,
        }, { headers: headers() });
        customer_id = res.data.data.userId;
        patient_profile_id = res.data.data.patientProfileId;
        claim_code = res.data.data.claim_code;
        record_code = res.data.data.record_code || null;
      }
      const transfer_from_id = accounts.length && transferId && transferId !== 'KEEP' ? transferId : undefined;
      const res = await axios.post(`${API}/booking/appointments/walk-in`, { customer_id, patient_profile_id, reason, transfer_from_id }, { headers: headers() });
      setDone({ ...res.data, claim_code, record_code });
      onDone();
    } catch (err) {
      if (err.errorFields) return;
      message.error(err.response?.data?.message || 'Không tiếp nhận được khách');
    } finally { setBusy(false); }
  };

  if (done) {
    return (
      <Modal open={open} onCancel={close} footer={<Button type="primary" onClick={close}>Xong</Button>} title="Đã tiếp nhận khách">
        <Result status="success" title="Khách đã vào danh sách chờ" subTitle={done.is_returning_customer ? 'Khách cũ, được miễn phí khám' : `Phí khám ${money(done.exam_fee)}, thu sau khi khám xong`} className="!py-2" />
        {done.transfer && (
          <Alert className="mb-2" type="info" showIcon message={`Khám thay cho lịch ${done.transfer.appointment_time} ${fmtDate(done.transfer.appointment_date)}`}
            description={`Khi bác sĩ hoàn tất khám: lịch ${done.transfer.appointment_time} ${fmtDate(done.transfer.appointment_date)} tự hủy${done.transfer.deposit_paid > 0 ? `, trừ ${money(done.transfer.deposit_paid)} cọc vào hóa đơn hôm nay` : ''}. Khách bỏ về trước khi khám xong thì lịch hẹn giữ nguyên. Trong lúc chờ khám, lịch hẹn này không hủy / đổi được.`} />
        )}
        {done.consult_credit > 0 && <Alert className="mb-2" type="success" showIcon message={`Được trừ ${money(done.consult_credit)} cọc tư vấn còn hạn`} />}
        {!done.has_free_doctor && <Alert className="mb-2" type="warning" showIcon message="Hiện chưa có bác sĩ rảnh. Mời khách ngồi chờ, CSKH sẽ mời vào phòng khi bác sĩ khám xong." />}
        {done.record_code && (
          <Alert className="mb-2" type="success" showIcon message={<span>Mã hồ sơ: <b className="text-lg">{done.record_code}</b></span>}
            description="Mã này in trên phiếu thanh toán, đơn thuốc, phiếu kết quả khám; lần sau tra cứu khách bằng mã này." />
        )}
        {done.claim_code && (
          <Alert type="info" showIcon message={<span>Mã liên kết tài khoản: <b className="text-lg">{done.claim_code}</b></span>}
            description="Đưa mã này cho khách. Sau này khách đăng ký trên website bằng đúng SĐT và mã liên kết thì hồ sơ khám được gắn vào tài khoản." />
        )}
      </Modal>
    );
  }

  return (
    <Modal open={open} onCancel={close} title="Tiếp nhận khách tại quầy" okText="Đưa vào danh sách chờ" cancelText="Đóng" onOk={submit} confirmLoading={busy} okButtonProps={{ disabled: accounts === null }} destroyOnHidden>
      <Input.Search placeholder="Mã hồ sơ (BN000123), SĐT, email hoặc tên khách" enterButton="Tìm" maxLength={100} value={phone} loading={busy}
        onChange={(e) => { setPhone(e.target.value); setAccounts(null); }} onSearch={search} />

      {accounts?.length > 0 && (
        <Radio.Group className="w-full mt-3" value={picked} onChange={(e) => setPicked(e.target.value)}>
          {accounts.map((a) => (
            <div key={a.id} className="mb-2">
              {a.profiles.map((p) => (
                <Radio key={p.id} value={`${a.id}|${p.id}`} className="!flex">
                  {p.record_code && <Text code>{p.record_code}</Text>} {p.full_name} <Text type="secondary">({p.relationship}{p.dob ? `, ${p.dob.split('-').reverse().join('/')}` : ''}{p.phone || a.phone ? `, ${p.phone || a.phone}` : ''})</Text>
                </Radio>
              ))}
              {a.claim_code && (
                <div className="text-xs text-gray-500 ml-6">Chưa có tài khoản online, mã liên kết: <b>{a.claim_code}</b> <Button size="small" type="link" onClick={() => renewCode(a.id)}>Cấp mã mới</Button></div>
              )}
            </div>
          ))}
        </Radio.Group>
      )}

      {future?.length > 0 && (
        <Alert className="mt-3" type="warning" showIcon message="Khách đang có lịch hẹn ngày sau. Khám hôm nay thay cho lịch đó?"
          description={(
            <Radio.Group className="w-full mt-1" value={transferId} onChange={(e) => setTransferId(e.target.value)}>
              {future.map((a) => (
                <Radio key={a.id} value={a.id} className="!flex mb-1">
                  Khám thay cho lịch <b>{a.appointment_time} {fmtDate(a.appointment_date)}</b>
                  <Text type="secondary">
                    {a.doctor_name ? ` · ${a.doctor_name}` : ''}{a.online ? ' · online' : ''}{a.status === 'NEEDS_RESCHEDULE' ? ' · đang cần dời lịch' : ''}
                    {` · ${a.deposit_paid > 0 ? `đã cọc ${money(a.deposit_paid)}` : 'chưa có cọc'}`}{a.consult_credit > 0 ? ` + cọc tư vấn ${money(a.consult_credit)}` : ''}
                  </Text>
                </Radio>
              ))}
              <Radio value="KEEP" className="!flex">Giữ lịch hẹn, hôm nay khám như lượt mới (không trừ cọc của lịch hẹn)</Radio>
            </Radio.Group>
          )} />
      )}

      {accounts?.length === 0 && (
        <Form form={form} layout="vertical" className="mt-3">
          <Alert className="mb-3" type="info" showIcon message={kind === 'phone' ? 'Chưa có hồ sơ với SĐT này, nhập thông tin để tạo mới. Không cần email.' : 'Không tìm thấy khách. Nếu là khách mới, nhập thông tin để tạo hồ sơ. Không cần email.'} />
          {kind !== 'phone' && (
            <Form.Item name="phone" label="Số điện thoại" rules={[{ required: true, pattern: /^0\d{9}$/, message: 'SĐT gồm 10 số, bắt đầu bằng 0' }]}><Input maxLength={10} /></Form.Item>
          )}
          <Form.Item name="full_name" label="Họ tên" rules={[{ required: true, whitespace: true, message: 'Nhập họ tên' }]}><Input maxLength={100} /></Form.Item>
          <div className="flex gap-3">
            <Form.Item name="dob" label="Ngày sinh" className="flex-1"><DatePicker format="DD/MM/YYYY" className="w-full" /></Form.Item>
            <Form.Item name="gender" label="Giới tính" className="flex-1">
              <Select options={[{ value: 'FEMALE', label: 'Nữ' }, { value: 'MALE', label: 'Nam' }, { value: 'OTHER', label: 'Khác' }]} />
            </Form.Item>
          </div>
        </Form>
      )}

      {accounts !== null && (
        <Input.TextArea className="mt-3" rows={2} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Lý do đến khám" />
      )}
    </Modal>
  );
}
