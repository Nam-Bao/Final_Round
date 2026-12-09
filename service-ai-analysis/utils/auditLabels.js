// Tên thao tác hiển thị trong nhật ký (xem utils/audit.js). Service này dùng MongoDB nên chỉ ghi các thao tác có trong danh sách.
module.exports = {
  labels: {
    'PUT /analyses/:id/review': 'Bác sĩ xác nhận / hiệu chỉnh kết quả soi da',
    'POST /analyses/profile/:id/assign': 'Bác sĩ nhận lượt soi da để xác nhận',
    'PUT /analyses/:id/assign-to': 'Giao lượt soi da cho bác sĩ khác',
    'PUT /analyses/:id/training-consent': 'Ghi đồng ý dùng ảnh cải thiện AI',
    'PUT /analyses/consent/withdraw': 'Khách rút đồng ý dùng ảnh',
    'DELETE /analyses/:id': 'Khách xóa lượt soi da',
    'POST /analyses/clinic': 'Soi da AI tại phòng khám',
    'POST /faces/enroll': 'Đăng ký khuôn mặt chấm công',
    'DELETE /faces/me': 'Nhân viên rút dữ liệu khuôn mặt',
    'POST /faces/:id/review': 'Duyệt khuôn mặt chấm công',
    'DELETE /faces/:id': 'Xóa dữ liệu khuôn mặt nhân viên',
    'POST /chat/consent': 'Khách đồng ý chatbot xem dữ liệu riêng',
    'DELETE /chat/consent': 'Khách rút đồng ý chatbot xem dữ liệu riêng',
    'POST /knowledge/reindex': 'Cập nhật kho kiến thức chatbot',
    'POST /patient-summary/:id': 'Tóm tắt hồ sơ bệnh nhân bằng AI',
  },
  skip: [],
};
