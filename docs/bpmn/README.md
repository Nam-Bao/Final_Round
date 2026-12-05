# Sơ đồ BPMN nghiệp vụ GlowSkin

Các file `.bpmn` theo chuẩn BPMN 2.0, ảnh xuất sẵn nằm trong thư mục `png/`.
Mở và chỉnh sửa bằng https://demo.bpmn.io (kéo thả file vào trang) hoặc Camunda Modeler.

Định dạng theo mẫu báo cáo: sơ đồ cộng tác làn dọc, mỗi bên tham gia một pool (khách hàng; phòng khám với các lane vai trò; hệ thống GlowSkin; hệ thống ngoài SePay / GHN / ngân hàng / nhà cung cấp dạng pool rút gọn). Trong pool nối bằng luồng tuần tự, giữa các pool nối bằng luồng thông điệp nét đứt; kho dữ liệu vẽ bằng biểu tượng CSDL, ghi tên bảng mà bước đó ghi dữ liệu (ví dụ Appointments, Invoices, BankTransactions).

## Danh sách sơ đồ

| Số | Quy trình |
|---|---|
| 01 | Đặt lịch khám online và thanh toán cọc |
| 02 | Hủy, đổi lịch và khách không đến |
| 03 | Tiếp nhận và khám tại phòng khám; thu tiền mặt hoặc chuyển khoản VietQR (nội dung HD, tiền về thì hóa đơn tự chốt) |
| 04 | Tư vấn chuyên gia online |
| 05 | Mua mỹ phẩm online |
| 06 | Hủy đơn mỹ phẩm |
| 07 | Hoàn / trả hàng: hoàn nhiều lần, NVBH kiểm tra hàng có ảnh, quản lý kiểm tra thực tế (hàng lỗi / hoàn lần 2+), CSKH chuyển khoản hoàn |
| 08 | Chấm công nhân viên: QR động + so khuôn mặt với ảnh gốc, giải trình vi phạm |
| 09 | Tính lương hàng tháng và chi trả: bảng kê, chuyển lương theo lô qua ngân hàng, nhập mã giao dịch |
| 10 | Xuất vật tư và nhập kho |
| 11 | Quản lý quy tắc an toàn (chống chỉ định): quản lý soạn hoặc bác sĩ đề xuất, bác sĩ xem xét, quản lý chung duyệt; sửa / ngưng theo phiên bản |
| 12 | Nhập hàng: đề xuất (tự động / NVBH / KTV / quản lý) → quản lý duyệt → đơn đặt hàng gửi email + PDF cho nhà cung cấp → NVBH nhận hàng, kiểm từng dòng → lệch / lỗi thì quản lý kiểm tra thực tế, giao bù |
| 13 | Kiểm kho mỹ phẩm hàng tuần (NVBH đếm không thấy số hệ thống, lệch dù 1 sản phẩm thì quản lý không tham gia đếm sẽ đếm lại và chốt; nhiều NVBH cùng đếm trên nháp chung) và hủy lô hết hạn |
| 14 | Kiểm vật tư hàng tháng: KTV đếm lô vật tư, hệ thống tính hao hụt so với định mức, lệch thì quản lý đếm lại và chốt |

## Vai trò

| Vai trò | Công việc |
|---|---|
| Khách hàng | Đặt lịch, thanh toán, mua hàng, xem kết quả |
| CSKH | Tiếp nhận khách, quản lý lịch hẹn, thu tiền, đối soát tiền vào, chuyển khoản hoàn tiền hàng khách trả |
| Bác sĩ | Khám, chẩn đoán, kê đơn; xem xét và đề xuất quy tắc an toàn |
| Chuyên gia | Tư vấn online, gợi ý sản phẩm. Không khám, không kê thuốc |
| Kỹ thuật viên | Làm dịch vụ, ghi vật tư đã dùng |
| Nhân viên bán hàng | Duyệt, đóng gói, hủy đơn mỹ phẩm, xử lý hoàn trả; nhận hàng nhập, kiểm kho tuần |
| Quản lý | Mở ca, duyệt đề xuất, duyệt giải trình, tính lương |
| Hệ thống | Các bước tự động của phần mềm |

SePay, Giao Hàng Nhanh và nhà cung cấp là bên ngoài hệ thống nên vẽ thành pool riêng, nối bằng message flow nét đứt.

## Ký hiệu

| Ký hiệu | Ý nghĩa |
|---|---|
| Hình người | Việc do người thực hiện |
| Bánh răng | Việc do hệ thống tự thực hiện |
| Hình thoi có dấu X | Rẽ nhánh theo điều kiện, chỉ đi một nhánh |
| Hình thoi có ngũ giác | Cổng sự kiện: chờ xem sự kiện nào xảy ra trước |
| Vòng tròn có phong bì | Nhận thông báo từ bên ngoài |
| Vòng tròn có đồng hồ | Sự kiện theo thời gian |
| Vòng tròn có trang giấy | Chờ một điều kiện đúng |

## Phạm vi chưa có trong hệ thống

Các nội dung sau chưa được xây dựng nên không có trong sơ đồ, nên ghi ở mục hướng phát triển:

- Đối soát tiền thu hộ COD với GHN.
- Vai trò thủ kho riêng.
- Hóa đơn bổ sung cho dịch vụ phát sinh sau khi đã chốt hóa đơn.
- Khiếu nại lương.
- Cộng dồn khi khách chuyển bù phần tiền còn thiếu.
- Hủy đơn đang giao thì chờ hàng về rồi mới cộng kho.
