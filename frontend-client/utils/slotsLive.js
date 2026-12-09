import { useEffect, useRef } from 'react';
import { io } from 'socket.io-client';

// Giờ trống cập nhật tức thì: service-identity phát 'slots_changed' ở namespace công khai /slots mỗi khi lịch khám
// (topic 'appointments') hoặc lịch tư vấn ('consultations') thay đổi. Trang đặt lịch nhận được thì tải lại giờ trống,
// nên giờ vừa có người giữ chỗ chuyển xám ngay. Dùng chung 1 kết nối cho cả ứng dụng, không cần đăng nhập.
// Cùng cách chọn địa chỉ như chat CSKH (App.jsx): gateway chuyển tiếp /socket.io sang identity.
let socket = null;
let users = 0;
const connect = () => {
  if (!socket) {
    const base = import.meta.env.VITE_SOCKET_URL || import.meta.env.VITE_API_URL;
    socket = io(base ? `${String(base).replace(/\/+$/, '')}/slots` : '/slots', { transports: ['websocket', 'polling'] });
  }
  users += 1;
  return socket;
};
const release = () => {
  users -= 1;
  if (users <= 0 && socket) { socket.disconnect(); socket = null; users = 0; }
};

// topic: 'appointments' | 'consultations'. callback chạy khi có thay đổi (gộp các lần báo trong 400ms) và khi kết nối lại.
export function useSlotsLive(topic, callback, enabled = true) {
  const cb = useRef(callback);
  cb.current = callback;
  useEffect(() => {
    if (!enabled) return undefined;
    const s = connect();
    let timer = null;
    const fire = () => { clearTimeout(timer); timer = setTimeout(() => cb.current?.(), 400); };
    const onChanged = ({ topics = [] } = {}) => { if (topics.includes(topic)) fire(); };
    let first = true;
    const onConnect = () => { if (!first) fire(); first = false; }; // mất kết nối rồi nối lại: có thể đã lỡ thông báo
    s.on('slots_changed', onChanged);
    s.on('connect', onConnect);
    if (s.connected) first = false;
    return () => { clearTimeout(timer); s.off('slots_changed', onChanged); s.off('connect', onConnect); release(); };
  }, [topic, enabled]);
}
