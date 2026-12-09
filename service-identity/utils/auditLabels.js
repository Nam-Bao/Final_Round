// Tên thao tác hiển thị trong nhật ký (xem utils/audit.js). Khóa: "METHOD /đường/dẫn" (mã => :id), dấu * ở cuối = khớp tiền tố.
module.exports = {
  labels: {
    'POST /auth/register': 'Đăng ký tài khoản',
    'POST /auth/forgot-password': 'Yêu cầu mã đặt lại mật khẩu',
    'POST /auth/reset-password': 'Đặt lại mật khẩu',
    'PUT /profile/me': 'Sửa thông tin cá nhân',
    'POST /profile/patients': 'Thêm hồ sơ người khám',
    'PUT /profile/patients/:id': 'Sửa hồ sơ người khám',
    'DELETE /profile/patients/:id': 'Xóa hồ sơ người khám',
    'PUT /users/me/email-preferences': 'Đổi cài đặt nhận email',
    'POST /users/quick-customer': 'Tạo nhanh tài khoản khách',
    'POST /users/walk-in': 'Tạo hồ sơ khách tại quầy',
    'POST /users/walk-in/:id/claim-code': 'Cấp lại mã liên kết hồ sơ',
    'POST /users': 'Thêm người dùng',
    'PUT /users/:id': 'Sửa người dùng / phân quyền',
    'DELETE /users/:id': 'Xóa người dùng',
    'POST /hr/records': 'Thêm hồ sơ nhân sự',
    'PUT /hr/records/:id': 'Sửa hồ sơ nhân sự',
    'DELETE /hr/records/:id': 'Xóa hồ sơ nhân sự',
    'POST /medical-records': 'Lưu bệnh án',
    'POST /emails/:id/resend': 'Gửi lại email',
  },
  // Gửi email nội bộ, thông báo real-time, tin nhắn chat: không phải thao tác nghiệp vụ
  skip: [/^\/internal\b/, /^\/notify\b/, /^\/users\/print-info$/],
};
