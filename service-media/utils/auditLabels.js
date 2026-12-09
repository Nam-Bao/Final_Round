// Tên thao tác hiển thị trong nhật ký (xem utils/audit.js). Khóa: "METHOD /đường/dẫn" (mã => :id), dấu * ở cuối = khớp tiền tố.
module.exports = {
  labels: {
    'POST /news': 'Đăng bài viết',
    'PUT /news/:id': 'Sửa bài viết',
    'DELETE /news/:id': 'Xóa bài viết',
    'POST /news/submissions': 'Bác sĩ gửi bài viết',
    'PUT /news/submissions/:id': 'Bác sĩ sửa bài gửi',
    'POST /news/submissions/:id/withdraw': 'Bác sĩ rút bài gửi',
    'DELETE /news/submissions/:id': 'Bác sĩ xóa bài gửi',
    'POST /news/submissions/:id/approve': 'Duyệt đăng bài của bác sĩ',
    'POST /news/submissions/:id/request-changes': 'Yêu cầu bác sĩ sửa bài',
    'POST /pages/banners': 'Thêm banner',
    'PUT /pages/banners/:id': 'Sửa banner',
    'DELETE /pages/banners/:id': 'Xóa banner',
    'POST /pages/popups': 'Thêm popup',
    'PUT /pages/popups/:id': 'Sửa popup',
    'DELETE /pages/popups/:id': 'Xóa popup',
    'PUT /pages/clinic-info': 'Sửa thông tin phòng khám',
  },
  // Đếm lượt bấm banner / popup, tải ảnh lên: không phải thao tác nghiệp vụ
  skip: [/\/click$/, /^\/upload\b/],
};
