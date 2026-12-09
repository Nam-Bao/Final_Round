import React, { useState, useEffect, useRef } from 'react';
import { Calendar, Clock, User, Video, MapPin, CheckCircle, ScanLine, MessageSquare, AlertCircle, Star, Camera, Loader2, Trash2, ImagePlus } from 'lucide-react';
import { useNavigate, Link } from 'react-router-dom';
import dayjs from 'dayjs';
import { useAuthStore } from '../store/authStore';
import DoctorProfileModal, { doctorDisplayName } from '../components/DoctorProfileModal';
import { useSlotsLive } from '../utils/slotsLive';

// Ảnh da khách tự tải khi đặt lịch (lưu vào hồ sơ khám để bác sĩ xem trước), tối đa 5 ảnh, khớp service-booking/utils/clinicScan.js
const PHOTO_SLOTS = [['front', 'Chính diện'], ['left', 'Má trái'], ['right', 'Má phải']];
const MAX_PHOTOS = 5;

// Mỗi lượt khám 30 phút, khớp EXAM_SLOTS ở service-booking
const SHIFT_SLOTS = {
  MORNING: ['08:00', '08:30', '09:00', '09:30', '10:00', '10:30', '11:00', '11:30'],
  AFTERNOON: ['13:00', '13:30', '14:00', '14:30', '15:00', '15:30', '16:00', '16:30'],
};

export default function DoctorBookingPage() {
  const storeToken = useAuthStore((state) => state.token);
  const getToken = () => storeToken || sessionStorage.getItem('token') || '';
  const [uploadingSlot, setUploadingSlot] = useState(null);
  // Tải 1 ảnh lên (Cloudinary qua service-media); angle = góc chụp hoặc null (ảnh khác)
  const uploadPhoto = async (file, angle) => {
    if (!file) return;
    if (!angle && uploadedImages.length >= MAX_PHOTOS) return alert(`Tối đa ${MAX_PHOTOS} ảnh`);
    setUploadingSlot(angle || 'other');
    try {
      const formData = new FormData();
      formData.append('image', file);
      const res = await fetch('/api/media/upload/skin', { method: 'POST', headers: { Authorization: `Bearer ${getToken()}` }, body: formData });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.message || 'Tải ảnh thất bại');
      setUploadedImages((prev) => [...(angle ? prev.filter((x) => x.angle !== angle) : prev), { url: data.url, angle }].slice(0, MAX_PHOTOS));
    } catch (e) { alert(e.message); } finally { setUploadingSlot(null); }
  };

  const [doctors, setDoctors] = useState([]);
  const [doctorStats, setDoctorStats] = useState({}); // Điểm đánh giá thật { [doctor_id]: { avg_rating, review_count } }
  const [patientProfiles, setPatientProfiles] = useState([]); 
  const [selectedProfileId, setSelectedProfileId] = useState(''); 

  const [selectedDoc, setSelectedDoc] = useState(null);
  const [profileId, setProfileId] = useState(null); // bác sĩ đang xem hồ sơ (popup)
  // Ngày theo giờ máy khách (VN). Không dùng toISOString(): đó là ngày UTC, trước 7h sáng sẽ ra ngày hôm qua
  const today = dayjs().format('YYYY-MM-DD');
  const [date, setDate] = useState(today);
  const [availableSlots, setAvailableSlots] = useState([]);
  const [slot, setSlot] = useState('');
  
  // State lưu trữ các giờ đã bị đặt và giờ đã trôi qua
  const [disabledSlots, setDisabledSlots] = useState([]);
  const [appointmentType, setAppointmentType] = useState('OFFLINE'); 
  const [skinCondition, setSkinCondition] = useState('');
  const [currentProducts, setCurrentProducts] = useState('');
  const [allergies, setAllergies] = useState('');
  
  const [uploadedImages, setUploadedImages] = useState([]);
  // Khám online: lượt khách tự soi da đúng ngày khám của hồ sơ đang chọn => hỏi dùng ảnh lượt soi thay vì tải ảnh
  const [dayScans, setDayScans] = useState([]);
  const [scanAsk, setScanAsk] = useState(null);   // lượt soi đang hỏi khách
  const [useScan, setUseScan] = useState(null);   // lượt soi khách đồng ý dùng

  // Lịch sử khám & Phí
  const [isOldCustomer, setIsOldCustomer] = useState(false);
  const [fee, setFee] = useState(100000);
  const [consultCredit, setConsultCredit] = useState(0); // cọc buổi tư vấn chuyên gia được trừ vào phí khám
  const [pointsInfo, setPointsInfo] = useState(null);    // Điểm GlowSkin: { balance, online, offline } (số điểm cần cho từng hình thức)
  const [usePoints, setUsePoints] = useState(false);
  const [status, setStatus] = useState('IDLE');
  
  const navigate = useNavigate();

  // 1. LẤY DANH SÁCH BÁC SĨ, HỒ SƠ KHÁCH HÀNG & LỊCH SỬ KHÁCH HÀNG
  useEffect(() => {
    const fetchInitialData = async () => {
      try {
        const token = getToken(); 
        const headers = { 'Authorization': `Bearer ${token}` };

        // Lấy danh sách Hồ sơ người khám thật (server tự tạo hồ sơ "Bản thân" từ thông tin tài khoản nếu chưa có)
        let profiles = [];
        try {
          const profileRes = await fetch('/api/identity/profile/patients', { headers });
          if (profileRes.ok) {
            const profileData = await profileRes.json();
            profiles = profileData.data || [];
          }
        } catch (e) {
          console.warn('Không thể tải hồ sơ người khám', e);
        }

        setPatientProfiles(profiles);
        setSelectedProfileId(profiles[0]?.id || '');

        // Lấy danh sách Bác sĩ
        const docRes = await fetch('/api/identity/users/doctors', { headers }).catch(() => null);
        if (docRes && docRes.ok) {
          const docData = await docRes.json();
          setDoctors(docData.data || []); 
        }
        const statsRes = await fetch('/api/booking/reviews/doctor-stats').catch(() => null);
        if (statsRes && statsRes.ok) setDoctorStats((await statsRes.json()).data || {});
        // Khách cũ / khách mới xét theo từng hồ sơ người khám: xem effect deposit-quote bên dưới
      } catch (error) {
        console.error('Lỗi lấy dữ liệu ban đầu:', error); 
      }
    };

    fetchInitialData();
  }, []);

  // Hỏi server hồ sơ đang chọn có phải khách cũ (miễn cọc + phí khám) không - xét theo TỪNG hồ sơ,
  // người thân lần đầu khám vẫn phải cọc. Cùng công thức server dùng khi tạo hóa đơn.
  useEffect(() => {
    if (!selectedProfileId) return;
    const fetchQuote = async () => {
      try {
        const token = getToken();
        const quoteRes = await fetch(`/api/booking/appointments/deposit-quote?patient_profile_id=${selectedProfileId}`, { headers: { 'Authorization': `Bearer ${token}` } });
        const quoteData = await quoteRes.json();
        const old = quoteRes.ok && !!quoteData.data?.isOldCustomer;
        setIsOldCustomer(old);
        setFee(old ? 0 : (quoteData.data?.examFee || 100000));
        setConsultCredit(old ? 0 : Number(quoteData.data?.consultCredit || 0));
        setPointsInfo(quoteRes.ok ? quoteData.data?.points || null : null);
        setUsePoints(false);
      } catch (error) { console.error('Lỗi lấy báo giá cọc', error); }
    };
    fetchQuote();
  }, [selectedProfileId]);

  // Lượt tự soi da của hồ sơ đang chọn trong đúng ngày khám (đổi hồ sơ / ngày / hình thức thì hỏi lại)
  useEffect(() => {
    setUseScan(null); setScanAsk(null); setDayScans([]);
    if (appointmentType !== 'ONLINE' || !selectedProfileId || !date) return undefined;
    let alive = true;
    fetch(`/api/ai/analyses/mine?profile_id=${selectedProfileId}`, { headers: { Authorization: `Bearer ${getToken()}` } })
      .then((r) => (r.ok ? r.json() : { data: [] }))
      .then((d) => {
        if (!alive) return;
        const list = (d.data || []).filter((x) => x.source !== 'clinic' && (x.images || []).length && dayjs(x.created_at).format('YYYY-MM-DD') === date);
        setDayScans(list);
        if (list.length) setScanAsk(list[0]);
      })
      .catch(() => {});
    return () => { alive = false; };
  }, [appointmentType, selectedProfileId, date]);

  // 2. LẤY GIỜ TRỐNG THEO BÁC SĨ VÀ NGÀY
  // Có người khác vừa đặt / hủy / hết hạn giữ chỗ (socket /slots) => tải lại giờ trống, giữ giờ đang chọn nếu vẫn trống
  const [slotsTick, setSlotsTick] = useState(0);
  const liveReload = useRef(false);
  const [slotNotice, setSlotNotice] = useState('');
  const reloadSlots = () => { liveReload.current = true; setSlotsTick((n) => n + 1); };
  useSlotsLive('appointments', reloadSlots, !!selectedDoc && !!date);

  useEffect(() => {
    if (!selectedDoc || !date) return;
    const isLive = liveReload.current;
    liveReload.current = false;

    const fetchAvailability = async () => {
      try {
        if (!isLive) { setSlot(''); setSlotNotice(''); }
        const token = getToken();
        const headers = { 
          'Authorization': `Bearer ${token}`,
          'Content-Type': 'application/json'
        };

        const shiftRes = await fetch(`/api/booking/shifts/doctor-shifts?doctorId=${selectedDoc.id}&startDate=${date}&endDate=${date}`, { headers }).catch(() => null);
        
        let doctorShifts = [];
        if (shiftRes && shiftRes.ok) {
          const shiftData = await shiftRes.json();
          doctorShifts = shiftData.data || [];
        } else {
          // Ca làm việc mặc định nếu chưa cấu hình ca trong Database
          doctorShifts = [
            { shift_type: 'MORNING' },
            { shift_type: 'AFTERNOON' },
          ];
        }
        
        const takenRes = await fetch(`/api/booking/appointments/taken-slots?doctorId=${selectedDoc.id}&date=${date}`, { headers }).catch(() => null);
        let takenTimes = [];
        if (takenRes && takenRes.ok) {
          const takenData = await takenRes.json();
          takenTimes = takenData.data || [];
        }

        let slots = [];
        doctorShifts.forEach(shift => {
          if (SHIFT_SLOTS[shift.shift_type]) {
            slots = [...slots, ...SHIFT_SLOTS[shift.shift_type]];
          }
        });

        const now = dayjs();
        const selectedDate = dayjs(date);
        const isToday = selectedDate.isSame(now, 'day');
        const isPastDay = selectedDate.isBefore(now, 'day'); // gõ tay ngày cũ vẫn bị khóa hết

        let freeSlotsArr = [];
        let disabledSlotsArr = [];

        slots.forEach(time => {
           let isDisabled = false;

           // Khóa nếu đã có người đặt
           if (takenTimes.includes(`${time}:00`)) {
               isDisabled = true;
           }
           
           // Khóa giờ đã qua trong ngày và mọi giờ của ngày đã qua
           if (isPastDay) isDisabled = true;
           if (isToday) {
               const slotTime = dayjs(`${date} ${time}`, 'YYYY-MM-DD HH:mm');
               if (slotTime.isBefore(now)) {
                   isDisabled = true;
               }
           }

           if (isDisabled) {
               disabledSlotsArr.push(time);
           } else {
               freeSlotsArr.push(time);
           }
        });

        setAvailableSlots(freeSlotsArr);
        setDisabledSlots(disabledSlotsArr);
        if (isLive) {
          setSlot((prev) => {
            if (prev && disabledSlotsArr.includes(prev)) { setSlotNotice(`Giờ ${prev} vừa có người đặt, vui lòng chọn giờ khác.`); return ''; }
            return prev;
          });
        }

      } catch (error) { 
        console.error('Lỗi lấy giờ trống:', error); 
      }
    };

    fetchAvailability();
  }, [selectedDoc, date, slotsTick]);

  // 3. XỬ LÝ LƯU LỊCH HẸN
  const handleSaveAppointment = async () => {
    if (!selectedProfileId) return alert('Vui lòng chọn Hồ sơ người khám!');
    if (!selectedDoc) return alert('Vui lòng chọn Bác sĩ!');
    if (!slot) return alert('Vui lòng chọn Giờ khám!');
    if (!dayjs(`${date} ${slot}`).isAfter(dayjs())) return alert('Giờ khám đã qua, vui lòng chọn ngày giờ khác!');
    if (appointmentType === 'ONLINE' && !skinCondition.trim()) return alert('Vui lòng điền tình trạng da hiện tại!');
    if (appointmentType === 'ONLINE' && !useScan && !uploadedImages.length) return alert('Khám online cần ít nhất 1 ảnh tình trạng da để bác sĩ xem trước!');
    if (uploadingSlot) return alert('Ảnh đang được tải lên, vui lòng đợi');

    let finalSymptoms = '';
    if (appointmentType === 'ONLINE') {
      finalSymptoms = `[TÌNH TRẠNG DA]: ${skinCondition}\n[SẢN PHẨM ĐANG DÙNG]: ${currentProducts || 'Không rõ'}\n[DỊ ỨNG/THUỐC]: ${allergies || 'Không rõ'}`;
    }

    setStatus('PAYMENT_PROCESSING');
    try {
      const token = getToken();
      const payload = {
        patient_profile_id: selectedProfileId,
        doctor_id: selectedDoc.id,
        appointment_date: date,
        appointment_time: `${slot}:00`,
        symptoms: finalSymptoms, 
        pre_exam_images: appointmentType === 'ONLINE' && !useScan ? uploadedImages : [], // khám trực tiếp: CSKH chụp tại quầy
        ...(appointmentType === 'ONLINE' && useScan ? { scan_id: useScan.id } : {}), // dùng ảnh lượt tự soi da đúng ngày khám (server tự lấy ảnh)
        pre_notes: `[ONLINE] ${isOldCustomer ? 'Khách cũ' : 'Khách mới'}`,
        use_points: canPayWithPoints && usePoints,
      };

      if (appointmentType === 'OFFLINE') {
        payload.pre_notes = `[OFFLINE] ${isOldCustomer ? 'Khách cũ' : 'Khách mới'}`;
      }

      const res = await fetch('/api/booking/appointments', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` },
        body: JSON.stringify(payload)
      });

      if (!res.ok) {
        const errorData = await res.json().catch(() => ({}));
        if (res.status === 409) reloadSlots(); // giờ vừa bị người khác giữ: tải lại để giờ đó chuyển xám
        throw new Error(errorData.message || 'Không thể tạo lịch hẹn');
      }

      const resData = await res.json(); 
      navigate(`/payment/${resData.data.id}`);
    } catch (error) {
      console.error(error);
      alert(error.message || 'Đã có lỗi xảy ra khi đặt lịch!');
      setStatus('IDLE');
    }
  };

  const triggerGlobalChat = () => {
     const event = new CustomEvent('open_cskh_chat');
     window.dispatchEvent(event);
  };

  const renderSlotButton = (s, isDisabled = false) => {
    let btnClass = 'btn btn-sm ';
    
    if (isDisabled) {
        btnClass += 'bg-gray-200 text-gray-400 border-gray-200 cursor-not-allowed opacity-70';
    } else if (slot === s) {
        btnClass += 'btn-success text-white border-success';
    } else {
        btnClass += 'btn-outline border-gray-300 text-gray-700 hover:bg-gray-100';
    }

    return (
        <button 
            key={s} 
            onClick={() => { if (!isDisabled) { setSlot(s); setSlotNotice(''); } }} 
            disabled={isDisabled}
            className={btnClass}
            title={isDisabled ? "Giờ này đã được đặt hoặc đã trôi qua" : "Bấm để chọn giờ này"}
        >
          <Clock className="w-3 h-3"/> {s}
        </button>
    );
  };

  const allDisplaySlots = [...availableSlots, ...disabledSlots].sort((a, b) => a.localeCompare(b));
  // Điểm GlowSkin cần để trả cọc hình thức đang chọn (0 = không phải cọc); chỉ trả bằng điểm khi đủ cho toàn bộ cọc
  const pointsNeeded = pointsInfo ? (appointmentType === 'ONLINE' ? pointsInfo.online : pointsInfo.offline) : 0;
  const canPayWithPoints = !isOldCustomer && pointsNeeded > 0 && (pointsInfo?.balance || 0) >= pointsNeeded;

  return (
    <div className="max-w-5xl mx-auto space-y-6 relative pb-10">
      <h1 className="text-2xl font-bold text-slate-800">Đặt Lịch Khám Bác Sĩ</h1>
      <p className="text-sm text-base-content/60 -mt-4">
        Chỉ cần hỏi đáp, định hướng chăm sóc? <Link to="/tu-van" className="link link-primary">Đặt lịch tư vấn chuyên gia</Link> (da liễu, dinh dưỡng, mỹ phẩm).
      </p>
      
      {status === 'APPOINTMENT_CONFIRMED' ? (
        <div className="card bg-base-100 shadow-xl border border-success p-8 text-center space-y-6">
          <h2 className="text-2xl font-bold text-success flex justify-center items-center gap-2">
            <CheckCircle className="w-8 h-8"/> Đặt Lịch Thành Công!
          </h2>
          <p>Lịch <b>{appointmentType === 'OFFLINE' ? 'Khám trực tiếp' : 'Khám online'}</b> với Bác sĩ lúc <b>{slot}</b> ngày <b>{dayjs(date).format('DD/MM/YYYY')}</b> đã được lưu vào hệ thống.</p>
          
          {appointmentType === 'OFFLINE' ? (
             <div className="bg-base-200 p-6 rounded-xl inline-block mx-auto border-2 border-dashed border-base-300">
               <p className="text-sm font-bold mb-3 uppercase">Mã QR Check-in tại phòng khám</p>
               <ScanLine className="w-24 h-24 mx-auto text-primary"/>
               <p className="text-xs mt-3 opacity-60">Vui lòng đưa mã này cho Lễ tân khi đến phòng khám.</p>
             </div>
          ) : (
            <div className="bg-info/10 p-6 rounded-xl border border-info mx-auto max-w-sm">
               <Video className="w-10 h-10 text-info mx-auto mb-2"/>
               <p className="font-bold text-info">Vào mục "Sổ Lịch Khám & Y Bạ" bấm nút "Gặp bác sĩ" khi đến giờ hẹn.</p>
            </div>
          )}

          <button onClick={() => navigate('/appointments')} className="btn btn-primary mt-4">Xem sổ khám bệnh</button>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
          <div className="md:col-span-2 space-y-6">
            
            {/* 1. CHỌN HỒ SƠ KHÁM BỆNH */}
            <div className="card bg-base-100 p-6 shadow-xl border border-base-200">
               <h2 className="font-bold text-lg mb-4 flex items-center gap-2"><User className="w-5 h-5"/> Đặt lịch cho ai?</h2>
               {patientProfiles.length === 0 ? (
                 <div className="alert alert-warning text-sm">
                   <span>
                     Bạn chưa có hồ sơ người khám. Vui lòng cập nhật họ tên trong{' '}
                     <button type="button" className="link link-primary font-semibold" onClick={() => navigate('/profile')}>Hồ sơ cá nhân</button>
                     {' '}hoặc thêm hồ sơ người thân trước khi đặt lịch.
                   </span>
                 </div>
               ) : (
                 <select className="select select-bordered w-full" value={selectedProfileId} onChange={(e) => setSelectedProfileId(e.target.value)}>
                   {patientProfiles.map(p => (<option key={p.id} value={p.id}>{p.full_name} ({p.relationship})</option>))}
                 </select>
               )}
            </div>

            {/* 2. HÌNH THỨC KHÁM */}
            <div className="card bg-base-100 p-6 shadow-xl border border-base-200">
               <h2 className="font-bold text-lg mb-4">Hình thức khám</h2>
               <div className="flex gap-4">
                 <button onClick={() => setAppointmentType('OFFLINE')} className={`btn flex-1 gap-2 ${appointmentType === 'OFFLINE' ? 'btn-primary' : 'btn-outline'}`}>
                   <MapPin className="w-4 h-4"/> Khám trực tiếp
                 </button>
                 <button onClick={() => setAppointmentType('ONLINE')} className={`btn flex-1 gap-2 ${appointmentType === 'ONLINE' ? 'btn-primary' : 'btn-outline'}`}>
                   <Video className="w-4 h-4"/> Khám online
                 </button>
               </div>
            </div>

            {/* ẢNH TÌNH TRẠNG DA: bắt buộc khi khám online (khám trực tiếp thì CSKH chụp tại quầy) */}
            {appointmentType === 'ONLINE' && (
            <div className="card bg-base-100 p-6 shadow-xl border border-base-200">
              <h2 className="font-bold text-lg mb-1 flex items-center gap-2"><Camera className="w-5 h-5" /> Ảnh tình trạng da <span className="text-sm font-normal text-error">* bắt buộc khi khám online</span></h2>
              <p className="text-sm opacity-70 mb-3">
                Bác sĩ không gặp trực tiếp nên cần ảnh để xem trước buổi khám online. Tải ít nhất 1 ảnh, nên đủ 3 góc Chính diện / Má trái / Má phải.
                Chụp nơi đủ sáng, không trang điểm. Tối đa {MAX_PHOTOS} ảnh.
              </p>
              {useScan ? (
                <div className="space-y-2">
                  <div className="alert alert-success text-sm py-2">
                    <span>Đang dùng ảnh lượt soi da AI lúc <b>{dayjs(useScan.created_at).format('HH:mm DD/MM/YYYY')}</b> để đính vào hồ sơ khám. Bạn chỉ cần điền thông tin bên dưới.</span>
                  </div>
                  <div className="flex flex-wrap gap-3">
                    {useScan.images.map((im) => <img key={im.url} src={im.url} alt="Ảnh soi da" className="w-24 h-24 rounded-lg object-cover border border-primary" />)}
                  </div>
                  <button type="button" className="btn btn-xs btn-ghost text-error" onClick={() => setUseScan(null)}>Không dùng, tôi tự tải ảnh</button>
                </div>
              ) : (
              <>
              {dayScans.length > 0 && (
                <button type="button" className="btn btn-xs btn-outline btn-primary mb-3 self-start w-fit" onClick={() => setScanAsk(dayScans[0])}>Dùng ảnh lượt soi da hôm {dayjs(date).format('DD/MM')}</button>
              )}
              <div className="flex flex-wrap gap-3">
                {PHOTO_SLOTS.map(([angle, label]) => {
                  const img = uploadedImages.find((x) => x.angle === angle);
                  return (
                    <div key={angle} className="w-24 text-center">
                      <label className={`relative w-24 h-24 rounded-lg border-2 ${img ? 'border-primary' : 'border-dashed border-base-300'} flex items-center justify-center cursor-pointer overflow-hidden bg-base-200/40`}>
                        {uploadingSlot === angle ? <Loader2 className="w-5 h-5 animate-spin" />
                          : img ? <img src={img.url} alt={label} className="w-full h-full object-cover" />
                          : <Camera className="w-6 h-6 opacity-40" />}
                        <input type="file" accept="image/*" className="hidden" onChange={(e) => { uploadPhoto(e.target.files?.[0], angle); e.target.value = ''; }} />
                      </label>
                      <div className="text-xs mt-1">{label}{img && <button type="button" className="ml-1 text-error" onClick={() => setUploadedImages((p) => p.filter((x) => x !== img))} aria-label={`Xóa ảnh ${label}`}><Trash2 className="w-3 h-3 inline" /></button>}</div>
                    </div>
                  );
                })}
                {uploadedImages.filter((x) => !x.angle).map((x) => (
                  <div key={x.url} className="w-24 text-center">
                    <img src={x.url} alt="Ảnh da" className="w-24 h-24 rounded-lg object-cover border border-base-300" />
                    <button type="button" className="text-xs text-error mt-1" onClick={() => setUploadedImages((p) => p.filter((y) => y !== x))}>Xóa</button>
                  </div>
                ))}
                {uploadedImages.length < MAX_PHOTOS && (
                  <div className="w-24 text-center">
                    <label className="w-24 h-24 rounded-lg border-2 border-dashed border-base-300 flex flex-col items-center justify-center cursor-pointer bg-base-200/40 text-xs opacity-70">
                      {uploadingSlot === 'other' ? <Loader2 className="w-5 h-5 animate-spin" /> : <><ImagePlus className="w-6 h-6 mb-1" />Ảnh khác</>}
                      <input type="file" accept="image/*" className="hidden" onChange={(e) => { uploadPhoto(e.target.files?.[0], null); e.target.value = ''; }} />
                    </label>
                  </div>
                )}
              </div>
              </>
              )}
              <p className="text-xs opacity-60 mt-3">
                Ảnh chỉ nhân sự phụ trách (bác sĩ, tư vấn viên) xem được và được lưu theo hồ sơ khám. Muốn AI sàng lọc da, hãy dùng <Link to="/sang-loc-da" className="link link-primary">Sàng lọc AI</Link>.
              </p>
            </div>
            )}

            {/* FORM KHAI THÁC THÔNG TIN (ONLINE) */}
            {appointmentType === 'ONLINE' && (
              <div className="card bg-info/5 p-6 shadow-xl border border-info space-y-4">
                <div className="flex items-center justify-between border-b border-info/20 pb-3">
                  <h3 className="font-bold text-info flex items-center gap-2">
                    <AlertCircle className="w-5 h-5"/> Khai thác thông tin sơ bộ
                  </h3>
                </div>

                <p className="text-sm opacity-80">Dữ liệu này sẽ được chuyển thẳng cho Bác sĩ. Bạn cũng có thể nhờ CSKH hỗ trợ trực tiếp nếu cần.</p>
                
                <div className="space-y-4">
                  <div>
                     <label className="label text-sm font-medium pb-1 text-secondary">Tình trạng da hiện tại của bạn? *</label>
                     <textarea 
                        className="textarea textarea-bordered w-full h-16" 
                        placeholder="Ví dụ: Da đỏ, có mụn viêm sưng, nhiều dầu nhờn..." 
                        value={skinCondition} 
                        onChange={(e) => setSkinCondition(e.target.value)}
                     ></textarea>
                  </div>
                  <div>
                     <label className="label text-sm font-medium pb-1 text-secondary">Các sản phẩm bạn đang dùng (nếu có)?</label>
                     <input 
                        type="text" 
                        className="input input-bordered w-full" 
                        placeholder="Ví dụ: Sữa rửa mặt Cerave, Nước tẩy trang Bioderma..."
                        value={currentProducts}
                        onChange={(e) => setCurrentProducts(e.target.value)}
                     />
                  </div>
                  <div>
                     <label className="label text-sm font-medium pb-1 text-secondary">Bạn có đang bị dị ứng hay dùng thuốc gì không?</label>
                     <input 
                        type="text" 
                        className="input input-bordered w-full" 
                        placeholder="Không có / Có dùng thuốc..."
                        value={allergies}
                        onChange={(e) => setAllergies(e.target.value)}
                     />
                  </div>
                </div>

                <div className="mt-6 pt-4 border-t border-info/20 flex flex-col md:flex-row justify-between items-center gap-3">
                  <span className="text-sm font-medium text-blue-800">
                    Cần nhân viên hỗ trợ phân tích và ghi nhận hồ sơ?
                  </span>
                  <button onClick={triggerGlobalChat} className="btn btn-sm btn-info text-white gap-2">
                    <MessageSquare className="w-4 h-4"/> Nhờ CSKH Ghi Nhận
                  </button>
                </div>
              </div>
            )}

            {/* 3. CHỌN BÁC SĨ */}
            <div className="card bg-base-100 p-6 shadow-xl border border-base-200">
              <h2 className="font-bold text-lg flex items-center gap-2 mb-4">
                <User/> Chọn Bác sĩ
              </h2>
              <div className="space-y-3 max-h-64 overflow-y-auto pr-2">
                {doctors.map(doc => (
                  <div key={doc.id} onClick={() => setSelectedDoc(doc)} className={`p-4 rounded-xl border cursor-pointer flex items-center gap-4 ${selectedDoc?.id === doc.id ? 'border-primary bg-primary/10' : 'hover:border-base-300'}`}>
                    {doc.Profile?.avatar ? (
                      <img src={doc.Profile.avatar} alt={doc.Profile.full_name} className="w-12 h-12 rounded-full object-cover shrink-0" />
                    ) : (
                      <div className="avatar placeholder">
                        <div className="bg-neutral text-neutral-content rounded-full w-12">
                          <span className="text-xl">{doc.Profile?.full_name?.charAt(0) || 'BS'}</span>
                        </div>
                      </div>
                    )}
                    <div className="flex-1 min-w-0">
                      <p className="font-bold">
                        {doc.Profile?.full_name
                          ? doctorDisplayName({ full_name: doc.Profile.full_name, title: doc.DoctorProfile?.title })
                          : 'Bác sĩ Da Liễu'}
                      </p>
                      <p className="text-xs text-base-content/60 truncate">
                        {doc.DoctorProfile?.specialty || 'Bác sĩ Da liễu'}
                        {doc.DoctorProfile?.experience_years != null && ` · ${doc.DoctorProfile.experience_years} năm kinh nghiệm`}
                      </p>
                      <p className="text-sm opacity-70 flex items-center gap-1">
                        {doctorStats[doc.id] ? (
                          <><Star className="w-3.5 h-3.5 text-amber-400 fill-amber-400" /> {doctorStats[doc.id].avg_rating} · {doctorStats[doc.id].review_count} đánh giá</>
                        ) : 'Chưa có đánh giá'}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={(e) => { e.stopPropagation(); setProfileId(doc.id); }}
                      className="btn btn-ghost btn-xs text-primary shrink-0"
                    >
                      Hồ sơ
                    </button>
                  </div>
                ))}
                {doctors.length === 0 && <p className="text-gray-400 italic">Đang tải danh sách bác sĩ...</p>}
              </div>
            </div>
            
            {/* 4. CHỌN NGÀY & GIỜ */}
            <div className="card bg-base-100 p-6 shadow-xl border border-base-200">
              <h2 className="font-bold text-lg flex items-center gap-2 mb-4">
                <Calendar/> Chọn Ngày & Giờ
              </h2>
              <input 
                type="date" 
                value={date} 
                min={today} 
                onChange={e => setDate(e.target.value)} 
                className="input input-bordered w-full mb-4" 
              />
              
              {!selectedDoc ? (
                <p className="text-sm text-warning italic">Vui lòng chọn Bác sĩ để xem lịch làm việc.</p>
              ) : allDisplaySlots.length === 0 ? (
                <p className="text-sm text-error italic">Bác sĩ không có lịch làm việc vào ngày này.</p>
              ) : (
                <>
                  <div className="flex gap-4 mb-4 text-xs font-medium text-gray-500">
                    <span className="flex items-center gap-1">
                      <div className="w-3 h-3 bg-white border border-gray-300 rounded-sm"></div> Trống
                    </span>
                    <span className="flex items-center gap-1">
                      <div className="w-3 h-3 bg-success rounded-sm"></div> Đang chọn
                    </span>
                    <span className="flex items-center gap-1">
                      <div className="w-3 h-3 bg-gray-200 rounded-sm"></div> Đã đặt / Đã qua
                    </span>
                  </div>
                  <div className="grid grid-cols-4 gap-2">
                    {allDisplaySlots.map(s => renderSlotButton(s, disabledSlots.includes(s)))}
                  </div>
                  {slotNotice && <div role="alert" className="alert alert-warning text-sm mt-3 py-2"><AlertCircle size={16} /> {slotNotice}</div>}
                </>
              )}
            </div>
          </div>
          
          {/* TÓM TẮT LỊCH HẸN */}
          <div className="card bg-base-100 p-6 shadow-xl border border-primary/20 h-fit space-y-4 md:sticky md:top-24">
            <h2 className="font-bold border-b pb-2">Tóm tắt lịch hẹn</h2>
            <div className="text-sm space-y-2 opacity-80">
              <p>Loại: <b>{appointmentType === 'OFFLINE' ? 'Trực tiếp' : 'Online'}</b></p>
              <p>Hồ sơ: <b>{patientProfiles.find(p => p.id === selectedProfileId)?.full_name || ''}</b></p>
              <p>Bác sĩ: <b>{selectedDoc?.Profile?.full_name || 'Chưa chọn'}</b></p>
              <p>Ngày: <b>{dayjs(date).format('DD/MM/YYYY')}</b></p>
              <p>Giờ: <b>{slot || 'Chưa chọn'}</b></p>
            </div>
            
            <div className="bg-base-200 p-3 rounded-lg space-y-1">
              <div className="flex justify-between text-sm"><span>Phí thăm khám:</span><span className={isOldCustomer ? 'line-through opacity-50' : ''}>100.000 đ</span></div>
              {isOldCustomer && <div className="flex justify-between text-sm text-success font-medium"><span>Ưu đãi khách cũ:</span><span>-100.000 đ</span></div>}
              {consultCredit > 0 && <div className="flex justify-between text-sm text-success font-medium"><span>Cọc buổi tư vấn chuyên gia:</span><span>-{consultCredit.toLocaleString()} đ</span></div>}
            </div>
            <div className="flex justify-between font-bold text-xl text-primary pt-2 border-t"><span>Tổng:</span><span>{Math.max(fee - consultCredit, 0).toLocaleString()} đ</span></div>

            {!isOldCustomer && pointsNeeded > 0 && (
              <div className="bg-amber-50 border border-amber-200 rounded-lg p-3 text-sm space-y-1">
                <p>Điểm GlowSkin của bạn: <b>{(pointsInfo?.balance || 0).toLocaleString('vi-VN')} điểm</b></p>
                {canPayWithPoints ? (
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input type="checkbox" className="checkbox checkbox-sm checkbox-warning" checked={usePoints} onChange={(e) => setUsePoints(e.target.checked)} />
                    <span>Trả cọc bằng <b>{pointsNeeded.toLocaleString('vi-VN')} điểm</b> (xác nhận lịch ngay, không cần chuyển khoản)</span>
                  </label>
                ) : (
                  <p className="text-xs opacity-70">Cần {pointsNeeded.toLocaleString('vi-VN')} điểm để trả cọc bằng điểm.</p>
                )}
              </div>
            )}

            <button 
              onClick={handleSaveAppointment} 
              disabled={!selectedDoc || !slot || status === 'PAYMENT_PROCESSING'} 
              className="btn btn-primary w-full mt-2"
            >
              {status === 'PAYMENT_PROCESSING' ? <span className="loading loading-spinner"></span> : 'Xác nhận Đặt lịch'}
            </button>
          </div>
        </div>
      )}

      {scanAsk && (
        <div className="modal modal-open" role="dialog">
          <div className="modal-box max-w-md">
            <h3 className="font-bold text-lg flex items-center gap-2"><ScanLine className="w-5 h-5 text-primary" /> Dùng ảnh soi da của bạn?</h3>
            <p className="py-3 text-sm">
              Hồ sơ này đã soi da bằng AI lúc <b>{dayjs(scanAsk.created_at).format('HH:mm')}</b> ngày <b>{dayjs(scanAsk.created_at).format('DD/MM/YYYY')}</b>.
              Bạn có muốn đính ảnh lượt soi này vào hồ sơ khám để bác sĩ xem trước không? Khi đó bạn không cần tải ảnh nữa, chỉ cần điền thêm thông tin.
            </p>
            <div className="flex flex-wrap gap-2 mb-2">
              {(scanAsk.images || []).map((im) => <img key={im.url} src={im.url} alt="Ảnh soi da" className="w-20 h-20 rounded-lg object-cover border" />)}
            </div>
            <div className="modal-action">
              <button type="button" className="btn btn-ghost" onClick={() => setScanAsk(null)}>Không, tôi tự tải ảnh</button>
              <button type="button" className="btn btn-primary" onClick={() => { setUseScan(scanAsk); setScanAsk(null); }}>Dùng ảnh soi da</button>
            </div>
          </div>
          <div className="modal-backdrop" onClick={() => setScanAsk(null)} />
        </div>
      )}

      {profileId && (
        <DoctorProfileModal
          doctorId={profileId}
          onClose={() => setProfileId(null)}
          onBook={(doc) => {
            setSelectedDoc(doctors.find((d) => d.id === doc.id) || null);
            setProfileId(null);
          }}
        />
      )}
    </div>
  );
}