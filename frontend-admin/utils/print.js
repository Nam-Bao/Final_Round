import { message } from 'antd';

// Mở chứng từ in (A5) ở tab mới: trang tự mở hộp thoại in, chọn máy in hoặc "Lưu dưới dạng PDF".
// type: invoice (phiếu thanh toán sau khám) | prescription (đơn thuốc) | result (phiếu kết quả khám) | order (hóa đơn bán lẻ tại quầy)
//       | record (toàn bộ kết quả khám của 1 hồ sơ, id = hồ sơ người khám, query 'requested=1': khách yêu cầu)
// Không dùng noopener: tab mở bằng window.open mới được sao chép phiên đăng nhập trong sessionStorage.
export const openPrint = (type, id, query = '') => {
  const tab = window.open(`/print/${type}/${id}${query ? `?${query}` : ''}`, `print-${type}-${id}`);
  if (!tab) message.error('Trình duyệt đã chặn tab mới. Hãy cho phép cửa sổ bật lên của trang này rồi bấm lại.');
};
