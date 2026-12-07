import React, { useEffect, useState } from 'react';
import { Alert, Button, Form, Tag, Typography, message } from 'antd';
import { RobotOutlined, SwapOutlined } from '@ant-design/icons';
import axios from 'axios';
import dayjs from 'dayjs';
import { API_BASE } from '../config';
import { loadState, saveState } from '../utils/workState';

const { Text } = Typography;
const vnd = (n) => `${Number(n || 0).toLocaleString('vi-VN')} ₫`;
const TYPE = { CONTRAINDICATED: 'error', CAUTION: 'warning', INFO: 'info' };

// Rà soát đơn đang kê:
// - Sản phẩm thay thế: hệ thống chọn THEO QUY TẮC (cùng vấn đề da, không vướng cảnh báo với khách), xếp theo lịch sử kê đơn
// - AI: nhắc thêm điểm bảng quy tắc chưa có + câu nên hỏi khách (AI lỗi thì vẫn có sản phẩm thay thế)
// Chỉ để bác sĩ tham khảo; cảnh báo của bảng quy tắc (phía trên) vẫn là cảnh báo bắt buộc khi hoàn tất khám.
const PENDING_MAX_MS = 160000; // lâu hơn thời gian chờ tối đa của yêu cầu rà soát (150 giây)
const pendingKey = (appointmentId) => `review-pending:${appointmentId}`;
const sameSet = (a = [], b = []) => a.length === b.length && [...a].sort().join() === [...b].sort().join();

// Kết quả được lưu theo lịch khám ở máy chủ: rời trang (kể cả lúc AI đang chạy) rồi quay lại vẫn mở lại được lần rà soát gần nhất
export default function AiSafetyReview({ patientProfileId, appointmentId, form, products }) {
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState(null);
  const watched = {
    services: Form.useWatch('spa_services', form),
    pkg: Form.useWatch('treatment_package', form),
    prescriptions: Form.useWatch('prescriptions', form),
  };

  // Mở bệnh nhân: lấy lần rà soát gần nhất; nếu lần bấm trước chưa xong (đã rời trang / F5) thì chờ máy chủ lưu kết quả
  useEffect(() => {
    if (!appointmentId) return undefined;
    let stopped = false;
    let timer = null;
    const fetchLatest = () => axios.get(`${API_BASE}/api/booking/safety/ai-review/latest`, { params: { appointment_id: appointmentId } })
      .then((r) => r.data.data).catch(() => null);
    const poll = async () => {
      const startedAt = loadState(pendingKey(appointmentId));
      const latest = await fetchLatest();
      if (stopped) return;
      const doneOnServer = latest && startedAt && dayjs(latest.checked_at).valueOf() >= startedAt - 10000;
      if (!startedAt || doneOnServer || Date.now() - startedAt > PENDING_MAX_MS) {
        if (startedAt) saveState(pendingKey(appointmentId), null);
        setLoading(false);
        setResult(latest);
        return;
      }
      setLoading(true);
      timer = setTimeout(poll, 4000);
    };
    poll();
    return () => { stopped = true; clearTimeout(timer); };
  }, [appointmentId]);

  const run = async () => {
    const v = form.getFieldsValue(['spa_services', 'treatment_package', 'prescriptions', 'diagnosis', 'symptoms']);
    setLoading(true);
    if (appointmentId) saveState(pendingKey(appointmentId), Date.now());
    try {
      const res = await axios.post(`${API_BASE}/api/booking/safety/ai-review`, {
        patient_profile_id: patientProfileId, appointment_id: appointmentId,
        spa_services: v.spa_services || [], treatment_package: v.treatment_package,
        prescriptions: (v.prescriptions || []).filter((p) => p?.product_id), diagnosis: v.diagnosis, symptoms: v.symptoms,
      }, { headers: { Authorization: `Bearer ${sessionStorage.getItem('admin_token')}` }, timeout: 150000 });
      setResult(res.data.data);
    } catch (error) {
      message.error(error.response?.data?.message || 'Không chạy được AI rà soát');
    } finally {
      if (appointmentId) saveState(pendingKey(appointmentId), null);
      setLoading(false);
    }
  };

  // Kết quả mở lại từ lần trước: đơn đang kê khác lúc rà soát thì nhắc rà soát lại
  const ids = result?.item_ids;
  const changed = !!result?.restored && !!ids && !(
    sameSet(ids.services, (watched.services || []).filter(Boolean))
    && sameSet(ids.packages, watched.pkg ? [watched.pkg] : [])
    && sameSet(ids.medicines, (watched.prescriptions || []).map((p) => p?.product_id).filter(Boolean))
  );

  // Thay sản phẩm có tên trùng "replaces" bằng sản phẩm gợi ý; không tìm thấy thì thêm vào cuối đơn
  const applyAlternative = (alt) => {
    const list = [...(form.getFieldValue('prescriptions') || [])];
    const idx = list.findIndex((p) => products.find((x) => x.id === p?.product_id)?.name?.toLowerCase() === alt.replaces.toLowerCase());
    if (idx >= 0) list[idx] = { ...list[idx], product_id: alt.product_id };
    else list.push({ product_id: alt.product_id, quantity: 1 });
    form.setFieldsValue({ prescriptions: list });
    message.success(`Đã ${idx >= 0 ? 'thay' : 'thêm'} ${alt.name} vào đơn, bảng quy tắc sẽ kiểm tra lại`);
  };

  return (
    <div className="mb-4 p-3 rounded-lg border border-indigo-200 bg-indigo-50">
      <div className="flex items-center justify-between gap-2">
        <Text strong className="text-indigo-800"><RobotOutlined /> AI rà soát đơn (tham khảo)</Text>
        <Button size="small" type="primary" ghost icon={<RobotOutlined />} loading={loading} onClick={run} disabled={!patientProfileId}>
          {result ? 'Rà soát lại' : 'Rà soát bằng AI'}
        </Button>
      </div>
      {!result && !loading && <Text type="secondary" className="block text-xs mt-1">Kê xong dịch vụ / sản phẩm rồi bấm để AI xem thêm theo chẩn đoán, thành phần và lưu ý của nhà sản xuất. Sản phẩm bị cảnh báo sẽ có gợi ý thay thế theo quy tắc và lịch sử kê đơn.</Text>}
      {loading && <Text type="secondary" className="block text-xs mt-1">AI đang phân tích, có thể mất 30 - 60 giây. Có thể chuyển sang việc khác, quay lại sẽ thấy kết quả...</Text>}
      {result && (
        <div className="mt-2">
          {result.restored && <Text type="secondary" className="block text-xs mb-1">Kết quả rà soát lúc {dayjs(result.checked_at).format('HH:mm DD/MM')}{result.item_names?.length ? ` cho: ${result.item_names.join(', ')}` : ''}</Text>}
          {changed && <Alert className="mb-2" type="info" showIcon message="Đơn đang kê đã khác lúc rà soát, nên bấm Rà soát lại." />}
          {result.ai_error && <Alert className="mb-2" type="warning" showIcon message={`AI: ${result.ai_error}`} description="Sản phẩm thay thế bên dưới vẫn do hệ thống chọn theo quy tắc." />}
          {result.summary && <p className="text-sm mb-2">{result.summary}</p>}
          {(result.warnings || []).map((w, i) => (
            <Alert key={i} className="mb-2" type={TYPE[w.severity]} showIcon
              message={<span><Tag color="geekblue">AI</Tag><b>{w.severity_label}</b>: {w.item}</span>}
              description={<div className="text-sm"><div>{w.message}</div>{w.basis && <div className="text-xs text-gray-500">Căn cứ: {w.basis}</div>}
                {/* Quy tắc của phòng khám mà AI dựa vào (tìm trong kho kiến thức), kèm nguồn y khoa để bác sĩ kiểm chứng */}
                {w.citations?.length > 0 ? w.citations.map((c) => (
                  <div key={c.ref} className="text-xs mt-1 p-1.5 bg-white/70 rounded border border-gray-200">
                    <Tag color="purple" className="text-xs">Quy tắc phòng khám</Tag>{c.title}{c.severity_label ? ` (${c.severity_label})` : ''}
                    {c.sources?.map((s, j) => (
                      <div key={j} className="text-gray-500">Nguồn: {s.url ? <a href={s.url} target="_blank" rel="noreferrer" className="underline">{s.label}</a> : s.label}</div>
                    ))}
                  </div>
                )) : <div className="text-xs text-gray-400 mt-0.5">AI nhận định theo thành phần / kiến thức chung, không có quy tắc tham chiếu.</div>}
              </div>} />
          ))}
          {!result.ai_error && !result.warnings?.length && <p className="text-xs text-gray-600 mb-2">AI không thấy thêm điểm cần lưu ý ngoài cảnh báo của hệ thống.</p>}
          {result.alternatives?.length > 0 && (
            <div className="mb-2">
              <Text strong className="block text-sm mb-1">Sản phẩm thay thế (theo quy tắc & lịch sử kê đơn)</Text>
              {result.alternatives?.map((a) => (
                <div key={a.product_id} className="flex items-start justify-between gap-2 p-2 mb-1 bg-white rounded border border-indigo-100">
                  <div className="text-sm">
                    <b>{a.name}</b> · {vnd(a.price)} {a.prescription && <Tag color="orange">Thuốc kê đơn</Tag>}
                    <div className="text-xs text-gray-500">Thay cho: {a.replaces}</div>
                    <div className="mt-0.5">
                      {a.shared_concerns?.map((c) => <Tag key={c} color="cyan" className="text-xs">{c}</Tag>)}
                      {a.history_count > 0 && <Tag color="green" className="text-xs">Đã kê {a.history_count} lần</Tag>}
                    </div>
                    <div className="text-xs">{a.reason}</div>
                  </div>
                  <Button size="small" icon={<SwapOutlined />} onClick={() => applyAlternative(a)}>Dùng</Button>
                </div>
              ))}
            </div>
          )}
          {result.untagged?.length > 0 && (
            <p className="text-xs text-amber-700 mb-2">Chưa tìm được sản phẩm thay thế cho: {result.untagged.join(', ')} (sản phẩm chưa gắn nhãn "Vấn đề da xử lý được" ở Kho & Sản phẩm).</p>
          )}
          {result.questions?.length > 0 && (
            <div className="text-sm mb-1">
              <Text strong className="block">Nên hỏi thêm khách</Text>
              <ul className="list-disc pl-5">{result.questions?.map((q, i) => <li key={i}>{q}</li>)}</ul>
            </div>
          )}
          {result.must_confirm && <Alert className="mb-2" type="warning" showIcon message="Cảnh báo AI mức Thận trọng / Chống chỉ định: khi hoàn tất khám, nếu vẫn giữ mục này trong đơn thì phải xác nhận và ghi lý do (giống cảnh báo của bảng quy tắc)." />}
          <Text type="secondary" className="block text-xs">{result.note}</Text>
        </div>
      )}
    </div>
  );
}
