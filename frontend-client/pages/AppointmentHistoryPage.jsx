import React, { useState, useEffect } from 'react';
import { ClipboardList, Calendar, Video, MapPin, CheckCircle, XCircle, Clock, FileText, X, HeartPulse, ShoppingBag, Star, Sparkles, Download } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import axios from 'axios';
import dayjs from 'dayjs';
import { timing } from '../utils/timing';
import VideoCallModal from '../components/VideoCallModal';
import ReviewModal from '../components/ReviewModal';
import MyConsultations from '../components/MyConsultations';
import RescheduleModal from '../components/RescheduleModal';
import { useAuthStore } from '../store/authStore';
import { HOTLINE, HOTLINE_DISPLAY, WORKING_HOURS } from '../utils/contact';

// Các trạng thái lịch online mà khách có thể vào phòng khám video
const VIDEO_JOINABLE_STATUSES = ['CONFIRMED', 'WAITING', 'IN_PROGRESS'];
// Khớp điều kiện khách tự hủy ở service-booking: lịch chưa khám, lịch online đã trả tiền thì phải trước giờ khám
const CUSTOMER_CANCELLABLE = ['PENDING_PAYMENT', 'PENDING', 'CONFIRMED', 'NEEDS_RESCHEDULE'];
const canCustomerCancel = (apt, isOnline) => CUSTOMER_CANCELLABLE.includes(apt.status)
  || (apt.status === 'WAITING' && isOnline && dayjs().isBefore(dayjs(`${apt.appointment_date} ${String(apt.appointment_time).slice(0, 5)}`)));
const formatVnd = (n) => `${Number(n || 0).toLocaleString('vi-VN')}đ`;
// Khớp điều kiện khách tự đổi lịch ở service-booking: 1 lần, trước giờ khám ít nhất 24 giờ (mốc lấy từ server)
const canCustomerReschedule = (apt) => ['PENDING', 'CONFIRMED', 'WAITING'].includes(apt.status) && apt.doctor_id && !apt.customer_reschedule_count
  && !dayjs().isAfter(dayjs(`${apt.appointment_date} ${String(apt.appointment_time).slice(0, 5)}`).subtract(timing().rescheduleMinMinutes, 'minute'));

// Thông báo tiền cọc của lịch đã hủy (dữ liệu từ bảng AppointmentCancellations)
function CancellationNotice({ cancellation }) {
  if (!cancellation || cancellation.deposit_outcome === 'NONE') return null;
  const amount = formatVnd(cancellation.deposit_paid);
  if (cancellation.deposit_outcome === 'FORFEITED') {
    return (
      <div className="bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-xs text-slate-600 max-w-md">
        {cancellation.reason === 'Khách không đến' ? 'Bạn đã không đến theo lịch hẹn.' : 'Lịch được hủy theo yêu cầu của bạn.'} Tiền cọc <b>{amount}</b> không được hoàn theo <a href="/chinh-sach#huy-lich" className="underline">chính sách mục 2.2</a>.
      </div>
    );
  }
  if (cancellation.deposit_outcome === 'TRANSFERRED') {
    return (
      <div className="bg-sky-50 border border-sky-200 rounded-xl px-3 py-2 text-xs text-sky-800 max-w-md">
        Bạn đã đến khám sớm tại phòng khám ngày {dayjs(cancellation.createdAt).format('DD/MM/YYYY')} nên lịch này được hủy.
        {Number(cancellation.deposit_paid) > 0 && <> Tiền cọc <b>{amount}</b> đã được trừ vào hóa đơn lần khám đó.</>}
      </div>
    );
  }
  if (cancellation.deposit_outcome === 'POINTS') {
    return (
      <div className="bg-amber-50 border border-amber-200 rounded-xl px-3 py-2 text-xs text-amber-800 max-w-md">
        Tiền cọc <b>{amount}</b> đã đổi thành Điểm GlowSkin{cancellation.refund_note ? ` (${cancellation.refund_note})` : ''}. Dùng điểm để trả cọc ở lần đặt lịch sau.
      </div>
    );
  }
  if (cancellation.deposit_outcome === 'REFUND_PENDING') {
    return (
      <div className="bg-amber-50 border border-amber-200 rounded-xl px-3 py-2 text-xs text-amber-800 max-w-md space-y-1">
        <p className="font-semibold">Phòng khám đã hủy lịch này{cancellation.reason ? `: ${cancellation.reason}` : ''}.</p>
        <p>Bạn được hoàn lại <b>{amount}</b> tiền cọc. Vui lòng liên hệ CSKH qua hotline <a href={`tel:${HOTLINE}`} className="font-bold underline">{HOTLINE_DISPLAY}</a> ({WORKING_HOURS}) để cung cấp tài khoản nhận tiền.</p>
      </div>
    );
  }
  return (
    <div className="bg-green-50 border border-green-200 rounded-xl px-3 py-2 text-xs text-green-700 max-w-md">
      Phòng khám đã hoàn <b>{amount}</b> tiền cọc{cancellation.refunded_at ? ` ngày ${dayjs(cancellation.refunded_at).format('DD/MM/YYYY')}` : ''}. Mã giao dịch: <b>{cancellation.refund_ref}</b>.
    </div>
  );
}

export default function AppointmentHistoryPage() {
  const navigate = useNavigate();
  const [apts, setApts] = useState([]);
  const [doctors, setDoctors] = useState([]);
  const [records, setRecords] = useState([]);
  const [myProfiles, setMyProfiles] = useState([]);
  const [mySessions, setMySessions] = useState([]);
  const [catalogs, setCatalogs] = useState({ services: [], packages: [], products: [] });
  const [loading, setLoading] = useState(true);
  const [selectedApt, setSelectedApt] = useState(null);
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [previewImage, setPreviewImage] = useState(null);
  
  // Lịch hẹn đang mở phòng khám video (server tự kiểm tra quyền và khung giờ)
  const [videoAppointmentId, setVideoAppointmentId] = useState(null);
  const [reschedulingApt, setReschedulingApt] = useState(null);
  const [videoNotice, setVideoNotice] = useState(null); // { title, message } khi chưa đến / đã quá giờ khám
  const user = useAuthStore((state) => state.user);

  // Khách chỉ vào phòng video từ đúng giờ hẹn đến 2 tiếng sau (server cũng kiểm tra lại)
  const handleJoinVideo = (apt) => {
    const start = dayjs(`${apt.appointment_date} ${String(apt.appointment_time).slice(0, 5)}`);
    const now = dayjs();
    if (now.isBefore(start)) {
      const minutes = start.diff(now, 'minute') + 1;
      const remaining = minutes >= 1440
        ? `${Math.floor(minutes / 1440)} ngày ${Math.floor((minutes % 1440) / 60)} giờ`
        : minutes >= 60 ? `${Math.floor(minutes / 60)} giờ ${minutes % 60} phút` : `${minutes} phút`;
      return setVideoNotice({
        title: 'Chưa đến giờ hẹn',
        message: `Buổi khám online của bạn bắt đầu lúc ${start.format('HH:mm')} ngày ${start.format('DD/MM/YYYY')} (còn khoảng ${remaining}). Vui lòng quay lại đúng giờ để gặp bác sĩ.`
      });
    }
    if (now.isAfter(start.add(2, 'hour'))) {
      return setVideoNotice({ title: 'Đã quá giờ khám', message: 'Phòng khám video của lịch hẹn này đã đóng. Vui lòng liên hệ CSKH nếu bạn cần đặt lại lịch.' });
    }
    setVideoAppointmentId(apt.id);
  };

  // Đánh giá bác sĩ: { [appointment_id]: review } và lịch hẹn đang mở hộp thoại đánh giá
  const [myReviews, setMyReviews] = useState({});
  const [reviewApt, setReviewApt] = useState(null);

  const handleSubmitReview = async ({ rating, comment }) => {
    const token = sessionStorage.getItem('token');
    await axios.post('/api/booking/reviews', { appointment_id: reviewApt.id, rating, comment }, {
      headers: { 'Authorization': `Bearer ${token}` }
    });
    setMyReviews(prev => ({ ...prev, [reviewApt.id]: { appointment_id: reviewApt.id, rating } }));
    setReviewApt(null);
  };

  // Đánh giá buổi dịch vụ / liệu trình: { [session_id]: review } và buổi đang mở hộp thoại đánh giá
  const [myServiceReviews, setMyServiceReviews] = useState({});
  const [reviewSession, setReviewSession] = useState(null);

  const handleSubmitServiceReview = async ({ rating, comment }) => {
    const token = sessionStorage.getItem('token');
    await axios.post('/api/booking/reviews/services', {
      session_id: reviewSession.id, session_type: reviewSession.session_type, rating, comment
    }, { headers: { 'Authorization': `Bearer ${token}` } });
    setMyServiceReviews(prev => ({ ...prev, [reviewSession.id]: { session_id: reviewSession.id, rating } }));
    setReviewSession(null);
  };

  // Tên dịch vụ lẻ hoặc gói liệu trình của một buổi đã hoàn thành
  const getSessionName = (s) => s.session_type === 'PACKAGE'
    ? catalogs.packages.find(p => p.id === s.CustomerPackage?.package_id)?.name || 'Gói liệu trình'
    : catalogs.services.find(sv => sv.id === s.spa_service_id)?.name || 'Dịch vụ';

  const fetchData = async () => {
    try {
      const token = sessionStorage.getItem('token'); 
      if (!token) return navigate('/client-login');
      const headers = { 'Authorization': `Bearer ${token}` };
      const [aptRes, docRes, recRes, profRes, sessionRes, srvRes, pkgRes, prodRes, reviewRes, serviceReviewRes] = await Promise.all([
        axios.get('/api/booking/appointments/my-history', { headers }),
        axios.get('/api/identity/users/doctors', { headers }),
        axios.get('/api/identity/medical-records/my-records', { headers }).catch(() => ({ data: { data: [] } })),
        axios.get('/api/identity/users/profile', { headers }).catch(() => ({ data: { data: {} } })),
        axios.get('/api/booking/sessions/my-sessions', { headers }).catch(() => ({ data: { data: [] } })),
        axios.get('/api/booking/spa-services'),
        axios.get('/api/booking/packages'),
        axios.get('/api/commerce/products'),
        axios.get('/api/booking/reviews/mine', { headers }).catch(() => ({ data: { data: [] } })),
        axios.get('/api/booking/reviews/services/mine', { headers }).catch(() => ({ data: { data: [] } }))
      ]);
      setApts(aptRes.data?.data || []);
      setMyReviews(Object.fromEntries((reviewRes.data?.data || []).map(r => [r.appointment_id, r])));
      setMyServiceReviews(Object.fromEntries((serviceReviewRes.data?.data || []).map(r => [r.session_id, r])));
      setDoctors(docRes.data?.data || []);
      setRecords(recRes.data?.data || []);
      setMyProfiles(profRes.data?.data?.PatientProfiles || []);
      setMySessions(sessionRes.data?.data || []);
      setCatalogs({
        services: srvRes.data?.data || [],
        packages: pkgRes.data?.data || [],
        products: prodRes.data?.data || []
      });
    } catch (error) { 
      console.error("Lỗi lấy dữ liệu:", error); 
    } finally { 
      setLoading(false); 
    }
  };

  useEffect(() => { fetchData(); }, []);

  // Chính sách mục 2.2: hủy trước giờ khám từ 24 giờ => cọc đổi thành Điểm GlowSkin; trong vòng 24 giờ => mất cọc.
  // Hỏi lại rõ kết quả trước khi gửi (server tự tính lại theo giờ thật, không tin giao diện)
  const handleCancel = async (apt) => {
    const deposit = Number(apt.deposit_paid || 0);
    const start = dayjs(`${apt.appointment_date} ${String(apt.appointment_time).slice(0, 5)}`);
    const inTime = !dayjs().isAfter(start.subtract(timing().rescheduleMinMinutes, 'minute')) || apt.status === 'NEEDS_RESCHEDULE';
    const confirmText = deposit === 0
      ? 'Bạn có chắc chắn muốn hủy lịch khám này? Giờ khám sẽ được nhường cho người khác.'
      : inTime
        ? `Lịch còn hơn ${timing().rescheduleMinMinutes / 60} giờ nữa mới tới giờ khám: tiền cọc ${formatVnd(deposit)} sẽ được đổi thành Điểm GlowSkin để trả cọc lần sau (không hoàn tiền mặt).\n\nBạn muốn hủy lịch?`
        : `Hủy trong vòng ${timing().rescheduleMinMinutes / 60} giờ trước giờ khám, bạn sẽ MẤT ${formatVnd(deposit)} tiền cọc (chính sách mục 2.2).\n\nBạn vẫn muốn hủy lịch?`;
    if (!window.confirm(confirmText)) return;
    try {
      const token = sessionStorage.getItem('token');
      const res = await axios.put(`/api/booking/appointments/${apt.id}/cancel`, { accept_forfeit: deposit > 0 && !inTime }, { headers: { 'Authorization': `Bearer ${token}` } });
      alert(res.data.message || 'Hủy lịch thành công!');
      fetchData();
    } catch (error) {
      alert(error.response?.data?.message || 'Không thể hủy lịch, vui lòng liên hệ CSKH.');
      fetchData();
    }
  };

  const authHeaders = { Authorization: `Bearer ${sessionStorage.getItem('token')}` };
  const fetchRescheduleSlots = (date) => axios.get(`/api/booking/appointments/${reschedulingApt.id}/reschedule-slots`, { headers: authHeaders, params: { date } }).then((res) => res.data.data || []);
  const handleReschedule = async (appointment_date, appointment_time) => {
    await axios.put(`/api/booking/appointments/${reschedulingApt.id}/customer-reschedule`, { appointment_date, appointment_time }, { headers: authHeaders });
    setApts((list) => list.map((a) => (a.id === reschedulingApt.id ? { ...a, appointment_date, appointment_time, customer_reschedule_count: 1 } : a)));
    setReschedulingApt(null);
  };

  // Tải phiếu thanh toán (PDF) của lịch đã chốt bill: server sinh file, trình duyệt lưu về máy
  const [downloadingId, setDownloadingId] = useState(null);
  const downloadReceipt = async (apt) => {
    setDownloadingId(apt.id);
    try {
      const res = await axios.get(`/api/booking/appointments/${apt.id}/receipt.pdf`, { headers: authHeaders, responseType: 'blob' });
      const name = (res.headers['content-disposition'] || '').match(/filename="([^"]+)"/)?.[1] || `phieu-thanh-toan-${apt.id.slice(0, 6)}.pdf`;
      const url = URL.createObjectURL(res.data);
      const a = document.createElement('a');
      a.href = url; a.download = name;
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (err) {
      // Lỗi trả về dạng blob => đọc lại thành chữ để hiện thông báo của server
      const text = await err.response?.data?.text?.().catch(() => '');
      let message = 'Không tải được phiếu thanh toán, vui lòng thử lại sau';
      try { message = JSON.parse(text).message || message; } catch { /* giữ thông báo mặc định */ }
      alert(message);
    } finally {
      setDownloadingId(null);
    }
  };

  const handleViewRecord = (apt) => {
    setSelectedApt(apt);
    setIsModalOpen(true);
  };

  const handleImageClick = (imgUrl) => {
    setPreviewImage(imgUrl);
  };

  const getStatusUI = (status) => {
    switch(status) {
      case 'PENDING': return <span className="badge badge-warning gap-1"><Clock className="w-3 h-3"/> Chờ xác nhận</span>;
      case 'CONFIRMED': return <span className="badge badge-info gap-1 text-white"><CheckCircle className="w-3 h-3"/> Đã chốt giờ</span>;
      case 'CHECK_IN': return <span className="badge badge-warning gap-1"><Clock className="w-3 h-3"/> Đang chờ tại quầy</span>;
      case 'WAITING':
      case 'IN_PROGRESS': return <span className="badge badge-primary gap-1"><Clock className="w-3 h-3"/> Đang tiến hành</span>;
      case 'WAITING_FOR_SALE':
      case 'COMPLETED': return <span className="badge badge-success gap-1 text-white"><CheckCircle className="w-3 h-3"/> Đã hoàn thành</span>;
      case 'CANCELLED': return <span className="badge badge-error gap-1 text-white"><XCircle className="w-3 h-3"/> Đã hủy</span>;
      case 'NO_SHOW': return <span className="badge badge-warning gap-1"><XCircle className="w-3 h-3"/> Không đến</span>;
      default: return <span className="badge badge-ghost">{status}</span>;
    }
  };

  if (loading) return <div className="text-center py-20"><span className="loading loading-spinner loading-lg text-primary"></span></div>;

  const recordInModal = selectedApt ? records.find(r => r.appointment_id === selectedApt.id) : null;
  const sessionsInModal = selectedApt ? mySessions.filter(s => s.session_date === selectedApt.appointment_date && s.patient_profile_id === selectedApt.patient_profile_id) : [];

  return (
    <div className="max-w-4xl mx-auto space-y-6 relative pb-10">
      <h1 className="text-2xl font-bold flex items-center gap-2 text-slate-800">
        <ClipboardList className="text-primary" /> Sổ Lịch Khám & Y Bạ
      </h1>

      <MyConsultations />
      {reschedulingApt && <RescheduleModal title="Đổi lịch khám" liveTopic="appointments" onClose={() => setReschedulingApt(null)} fetchSlots={fetchRescheduleSlots} onSubmit={handleReschedule} />}

      {apts.length === 0 ? (
        <div className="text-center py-12 bg-white rounded-2xl border border-slate-200 shadow-sm">
          <div className="bg-slate-50 w-16 h-16 rounded-full flex items-center justify-center mx-auto mb-4">
            <ClipboardList className="w-8 h-8 text-slate-400" />
          </div>
          <p className="text-slate-500 mb-4">Bạn chưa có lịch hẹn khám nào với Bác sĩ.</p>
          <button onClick={() => navigate('/booking')} className="btn btn-primary">Đặt lịch khám ngay</button>
        </div>
      ) : (
        <div className="space-y-4">
          {apts.map((apt) => {
             const doc = doctors.find(d => d.id === apt.doctor_id);
             const docName = doc ? doc.Profile?.full_name : 'Bác sĩ Da liễu';
             const profileName = myProfiles.find(p => p.id === apt.patient_profile_id)?.full_name || 'Khách hàng';
             const timeStr = apt.appointment_time ? String(apt.appointment_time).slice(0,5) : '--:--';
             const hasData = records.some(r => r.appointment_id === apt.id) || mySessions.some(s => s.session_date === apt.appointment_date);
             const isOnline = apt.pre_notes?.includes('[ONLINE]') || apt.type === 'ONLINE';

             return (
                <div key={apt.id} className="card bg-white shadow-sm border border-slate-200 p-5 flex flex-col md:flex-row justify-between md:items-center gap-4 hover:border-primary/40 transition-colors">
                  <div className="space-y-2">
                    <div className="flex items-center gap-2">
                      <span className="font-bold text-lg text-slate-800">{apt.type === 'FOLLOW_UP' ? 'TÁI KHÁM' : 'KHÁM MỚI'}</span>
                      {getStatusUI(apt.status)}
                    </div>
                    <p className="font-bold text-blue-800 text-lg">{docName}</p>
                    <p className="text-sm font-medium text-slate-600">Hồ sơ người khám: <span className="text-slate-800">{profileName}</span></p>
                    {['CANCELLED', 'NO_SHOW'].includes(apt.status) && <CancellationNotice cancellation={apt.AppointmentCancellation} />}
                    {apt.held_message && (
                      <div className="bg-sky-50 border border-sky-200 rounded-xl px-3 py-2 text-xs text-sky-800 max-w-md">{apt.held_message}</div>
                    )}
                  </div>
                  
                  <div className="flex flex-col md:items-end gap-3">
                    <div className="bg-slate-50 p-4 rounded-xl border border-slate-200 min-w-[240px] space-y-3">
                      <p className="flex items-center justify-between text-sm">
                        <span className="text-slate-500">Thời gian:</span>
                        <span className="font-bold text-slate-800 flex items-center gap-1">
                          <Calendar className="w-4 h-4 text-primary"/> {timeStr} - {dayjs(apt.appointment_date).format('DD/MM/YYYY')}
                        </span>
                      </p>
                      <p className="flex items-center justify-between text-sm">
                        <span className="text-slate-500">Hình thức:</span>
                        <span className={`font-bold flex items-center gap-1 ${!isOnline ? 'text-orange-600' : 'text-info'}`}>
                          {isOnline ? <Video className="w-4 h-4"/> : <MapPin className="w-4 h-4"/>} 
                          {isOnline ? 'Khám online' : 'Khám trực tiếp'}
                        </span>
                      </p>
                    </div>

                    <div className="flex flex-wrap gap-2 w-full justify-end">
                      {/* NÚT GẶP BÁC SĨ (CHỈ HIỂN THỊ DÀNH CHO KHÁM ONLINE VÀ CHƯA HỦY) */}
                      {isOnline && VIDEO_JOINABLE_STATUSES.includes(apt.status) && (
                        <button
                          onClick={() => handleJoinVideo(apt)}
                          className="btn btn-sm btn-emerald-600 bg-emerald-600 hover:bg-emerald-700 text-white gap-1 flex-1 md:flex-none shadow-sm"
                        >
                          🎥 Gặp bác sĩ
                        </button>
                      )}

                      {!apt.held_message && canCustomerReschedule(apt) && (
                        <button onClick={() => setReschedulingApt(apt)} className="btn btn-sm btn-outline flex-1 md:flex-none">Đổi lịch</button>
                      )}
                      {!apt.held_message && canCustomerCancel(apt, isOnline) && apt.status !== 'PENDING_PAYMENT' && (
                        <button onClick={() => handleCancel(apt)} className="btn btn-sm btn-error btn-outline flex-1 md:flex-none">Hủy lịch</button>
                      )}
                      
                      {(hasData || apt.status === 'COMPLETED' || apt.status === 'WAITING_FOR_SALE') && (
                        <button onClick={() => handleViewRecord(apt)} className="btn btn-sm btn-primary flex-1 md:flex-none gap-1"><FileText className="w-4 h-4"/> Xem hồ sơ</button>
                      )}

                      {/* PHIẾU THANH TOÁN PDF: lịch đã chốt bill */}
                      {apt.status === 'COMPLETED' && (
                        <button onClick={() => downloadReceipt(apt)} disabled={downloadingId === apt.id} className="btn btn-sm btn-outline btn-primary flex-1 md:flex-none gap-1">
                          {downloadingId === apt.id ? <span className="loading loading-spinner loading-xs" /> : <Download className="w-4 h-4"/>} Phiếu thanh toán (PDF)
                        </button>
                      )}

                      {/* ĐÁNH GIÁ BÁC SĨ: chỉ khi buổi khám đã hoàn tất */}
                      {apt.status === 'COMPLETED' && apt.doctor_id && (
                        myReviews[apt.id] ? (
                          <span className="btn btn-sm btn-ghost text-amber-500 no-animation cursor-default gap-1">
                            <Star className="w-4 h-4 fill-current"/> Đã đánh giá {myReviews[apt.id].rating}/5
                          </span>
                        ) : (
                          <button onClick={() => setReviewApt({ id: apt.id, doctorName: doc?.Profile?.full_name })} className="btn btn-sm btn-outline btn-warning flex-1 md:flex-none gap-1">
                            <Star className="w-4 h-4"/> Đánh giá bác sĩ
                          </button>
                        )
                      )}
                    </div>
                  </div>
                </div>
             );
          })}
        </div>
      )}

      {/* BUỔI DỊCH VỤ / LIỆU TRÌNH ĐÃ HOÀN THÀNH (my-sessions chỉ trả buổi COMPLETED) */}
      {mySessions.length > 0 && (
        <div className="space-y-3">
          <h2 className="text-lg font-bold flex items-center gap-2 text-slate-800">
            <Sparkles className="w-5 h-5 text-primary" /> Buổi dịch vụ đã hoàn thành
          </h2>
          {[...mySessions]
            .sort((a, b) => String(b.session_date).localeCompare(String(a.session_date)))
            .map((s) => (
              <div key={s.id} className="card bg-white shadow-sm border border-slate-200 p-4 flex flex-col sm:flex-row justify-between sm:items-center gap-3">
                <div>
                  <p className="font-bold text-slate-800">
                    {getSessionName(s)}
                    {s.session_type === 'PACKAGE' && <span className="text-sm font-normal text-slate-500"> · Buổi {s.session_number}</span>}
                  </p>
                  <p className="text-sm text-slate-500 flex items-center gap-1">
                    <Calendar className="w-3.5 h-3.5" /> {dayjs(s.session_date).format('DD/MM/YYYY')}
                  </p>
                </div>
                {myServiceReviews[s.id] ? (
                  <span className="btn btn-sm btn-ghost text-amber-500 no-animation cursor-default gap-1">
                    <Star className="w-4 h-4 fill-current"/> Đã đánh giá {myServiceReviews[s.id].rating}/5
                  </span>
                ) : (
                  <button onClick={() => setReviewSession({ ...s, name: getSessionName(s) })} className="btn btn-sm btn-outline btn-warning gap-1">
                    <Star className="w-4 h-4"/> Đánh giá dịch vụ
                  </button>
                )}
              </div>
            ))}
        </div>
      )}

      {/* MODAL XEM CHI TIẾT HỒ SƠ KHÁM */}
      {isModalOpen && selectedApt && (
        <div className="modal modal-open">
          <div className="modal-box max-w-3xl bg-slate-50 p-0 overflow-hidden">
            <div className="bg-white p-5 flex justify-between items-center border-b sticky top-0 z-10">
               <h3 className="font-bold text-xl text-primary flex items-center gap-2"><FileText/> Chi tiết Lịch Khám & Dịch Vụ</h3>
               <button onClick={() => setIsModalOpen(false)} className="btn btn-sm btn-circle btn-ghost"><X/></button>
            </div>
            <div className="p-5 space-y-6 overflow-y-auto max-h-[70vh]">
               {recordInModal && (
                 <div className="bg-white p-4 rounded-xl border border-slate-200 shadow-sm space-y-4">
                    <h4 className="font-bold text-blue-800 text-lg flex items-center gap-2 border-b pb-2"><HeartPulse className="w-5 h-5"/> Kết luận của Bác sĩ</h4>
                    <div>
                      <p className="text-xs text-slate-500 uppercase font-bold mb-1">Triệu chứng lâm sàng</p>
                      <p className="text-sm p-3 bg-slate-50 border rounded-lg whitespace-pre-wrap">{recordInModal.symptoms}</p>
                    </div>
                    <div>
                      <p className="text-xs text-slate-500 uppercase font-bold mb-1 text-red-600">Chẩn đoán / Kết luận</p>
                      <p className="text-sm p-3 bg-red-50 text-red-800 border border-red-100 rounded-lg whitespace-pre-wrap font-medium">{recordInModal.diagnosis}</p>
                    </div>
                    <div>
                      <p className="text-xs text-slate-500 uppercase font-bold mb-1 text-green-600">Dặn dò của bác sĩ</p>
                      <p className="text-sm p-3 bg-green-50 text-green-800 border border-green-100 rounded-lg whitespace-pre-wrap">{recordInModal.doctor_notes}</p>
                    </div>
                 </div>
               )}
               
               {(selectedApt.prescribed_services?.length > 0 || selectedApt.prescribed_packages?.length > 0 || selectedApt.prescribed_medicines?.length > 0) && (
                 <div className="bg-white p-4 rounded-xl border border-slate-200 shadow-sm">
                    <h4 className="font-bold text-purple-800 text-lg flex items-center gap-2 border-b pb-2 mb-3"><ShoppingBag className="w-5 h-5"/> Sản phẩm & Dịch vụ được chỉ định</h4>
                    {selectedApt.prescribed_services?.length > 0 && (
                      <div className="mb-2">
                        <p className="text-sm font-bold text-slate-700 mb-1">Dịch vụ Spa (Làm ngay):</p>
                        <ul className="list-disc list-inside text-sm text-slate-600">
                           {selectedApt.prescribed_services.map(id => <li key={id}>{catalogs.services.find(s => s.id === id)?.name || 'Dịch vụ'}</li>)}
                        </ul>
                      </div>
                    )}
                    {selectedApt.prescribed_packages?.length > 0 && (
                      <div className="mb-2">
                        <p className="text-sm font-bold text-slate-700 mb-1">Gói Liệu Trình (VIP):</p>
                        <ul className="list-disc list-inside text-sm text-slate-600">
                           {selectedApt.prescribed_packages.map(id => <li key={id}>{catalogs.packages.find(p => p.id === id)?.name || 'Gói liệu trình'}</li>)}
                        </ul>
                      </div>
                    )}
                    {selectedApt.prescribed_medicines?.length > 0 && (
                      <div className="mb-2">
                        <p className="text-sm font-bold text-slate-700 mb-1">Dược Mỹ Phẩm (Mua về):</p>
                        <ul className="list-disc list-inside text-sm text-slate-600">
                           {selectedApt.prescribed_medicines.map(m => {
                             const id = typeof m === 'string' ? m : m?.product_id; // dữ liệu cũ là mã sản phẩm
                             const qty = typeof m === 'string' ? 1 : m?.quantity || 1;
                             return <li key={id}>{catalogs.products.find(p => p.id === id)?.name || 'Sản phẩm'} × {qty}</li>;
                           })}
                        </ul>
                      </div>
                    )}
                 </div>
               )}

               <div className="bg-white p-4 rounded-xl border border-slate-200 shadow-sm grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div>
                    <h4 className="font-bold text-slate-700 mb-2 border-b pb-1">📷 Da trước khám (Before)</h4>
                    {selectedApt.pre_exam_images?.length > 0 ? (
                      <div className="flex flex-wrap gap-2">
                        {selectedApt.pre_exam_images.map((img, i) => (
                          <div 
                            key={i} 
                            onClick={() => handleImageClick(img)}
                            className="cursor-pointer overflow-hidden rounded-lg border shadow-sm hover:opacity-80 transition-opacity"
                          >
                            <img 
                              src={img} 
                              alt="Before" 
                              className="w-20 h-20 object-cover" 
                            />
                          </div>
                        ))}
                      </div>
                    ) : <p className="text-sm text-slate-400 italic">Không có ảnh chụp</p>}
                  </div>
                  <div>
                    <h4 className="font-bold text-green-700 mb-2 border-b pb-1">✨ Da sau dịch vụ (After)</h4>
                    {sessionsInModal.length > 0 && sessionsInModal.some(s => s.post_treatment_images?.length > 0) ? (
                      <div className="flex flex-wrap gap-2">
                        {sessionsInModal.flatMap(s => s.post_treatment_images || []).map((img, i) => (
                          <div 
                            key={i} 
                            onClick={() => handleImageClick(img)}
                            className="cursor-pointer overflow-hidden rounded-lg border border-green-300 shadow-sm hover:opacity-80 transition-opacity"
                          >
                            <img 
                               src={img} 
                               alt="After" 
                               className="w-20 h-20 object-cover" 
                            />
                          </div>
                        ))}
                      </div>
                    ) : <p className="text-sm text-slate-400 italic">Chưa hoàn thành dịch vụ hoặc không có ảnh</p>}
                  </div>
               </div>
            </div>
          </div>
          <div className="modal-backdrop" onClick={() => setIsModalOpen(false)}></div>
        </div>
      )}

      {/* MODAL XEM ẢNH PHÓNG TO */}
      {previewImage && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4" onClick={() => setPreviewImage(null)}>
          <button 
            className="absolute top-4 right-4 text-white hover:text-slate-300 p-2"
            onClick={(e) => {
              e.stopPropagation();
              setPreviewImage(null);
            }}
          >
            <X className="w-8 h-8" />
          </button>
          <img 
            src={previewImage} 
            alt="Preview" 
            className="max-w-full max-h-full object-contain rounded"
            onClick={(e) => e.stopPropagation()} 
          />
        </div>
      )}

      {/* MODAL POPUP VIDEO CALL ZEGOCLOUD KHI BẤM NÚT GẶP BÁC SĨ */}
      <ReviewModal
        isOpen={!!reviewApt}
        title="Đánh giá bác sĩ"
        subtitle={reviewApt?.doctorName}
        onClose={() => setReviewApt(null)}
        onSubmit={handleSubmitReview}
      />

      <ReviewModal
        isOpen={!!reviewSession}
        title="Đánh giá dịch vụ"
        subtitle={reviewSession?.name}
        onClose={() => setReviewSession(null)}
        onSubmit={handleSubmitServiceReview}
      />

      {videoNotice && (
        <div className="modal modal-open">
          <div className="modal-box max-w-sm text-center">
            <Clock className="w-12 h-12 text-amber-500 mx-auto mb-3" />
            <h3 className="font-bold text-lg text-slate-800">{videoNotice.title}</h3>
            <p className="text-sm text-slate-600 mt-2">{videoNotice.message}</p>
            <div className="modal-action justify-center">
              <button onClick={() => setVideoNotice(null)} className="btn btn-primary btn-sm">Đã hiểu</button>
            </div>
          </div>
          <div className="modal-backdrop" onClick={() => setVideoNotice(null)}></div>
        </div>
      )}

      <VideoCallModal
        isOpen={!!videoAppointmentId}
        onClose={() => setVideoAppointmentId(null)}
        appointmentId={videoAppointmentId}
        userName={user?.Profile?.full_name || 'Khách hàng GlowSkin'}
      />
    </div>
  );
}