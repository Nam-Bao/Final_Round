# Dữ liệu demo GlowSkin

Tạo dữ liệu 3 tháng gần nhất theo đúng quy trình nghiệp vụ, phục vụ demo và kiểm thử. Dữ liệu cũ được giữ nguyên, chỉ thêm mới.

## Nội dung

| Nhóm | Dữ liệu |
|---|---|
| Khách hàng | 80 tài khoản, 6 hồ sơ người thân, sàng lọc an toàn |
| Khám bệnh | Khám mới, tái khám, khám online, khách đến thẳng, hủy lịch, không đến, chờ hoàn cọc, chờ đổi lịch do bác sĩ nghỉ |
| Hóa đơn | Cọc VietQR, chốt hóa đơn, trừ cọc tư vấn chuyên gia, giao dịch ngân hàng đã khớp và 2 khoản chưa khớp |
| Liệu trình | Gói trị mụn, mờ nám, phục hồi da; buổi đã làm, buổi sắp tới; ghi vật tư theo định mức |
| Tư vấn chuyên gia | Hoàn thành có kết quả, khách vắng, chuyên gia vắng (đã hoàn cọc), lịch sắp tới; thù lao đã chi trả |
| Mỹ phẩm | Đơn online đủ trạng thái, đơn tại quầy, hủy đơn, hoàn trả (đã hoàn tiền, từ chối, đang chờ), đánh giá |
| Kho | Vật tư mới, lô hàng, định mức, đề xuất nhập đã nhận và đề xuất chờ duyệt |
| Nhân sự | Ca làm 3 tháng, chấm công (đúng giờ, trễ, giải trình, về sớm, vắng), đơn xin nghỉ, bảng lương tháng 8, 9 đã chi trả, tháng 10 chờ chi trả |
| CSKH | Lịch cần gọi nhắc, tái khám, thăm hỏi sau khám, nhật ký cuộc gọi |
| Website | 4 bài viết, 1 bài bác sĩ chờ duyệt |
| Nhập hàng (bo-sung.js) | 3 nhà cung cấp; đề xuất mỹ phẩm của NVBH chờ duyệt; đơn đặt hàng đã gửi chờ hàng về (NVBH nhận hàng khi demo); đơn nhận một phần có biên bản lệch chờ quản lý kiểm tra; đơn đã nhận đủ |
| Kiểm kho (bo-sung.js) | Lô cho mỹ phẩm demo, 1 lô hết hạn chờ hủy; phiếu tuần trước 2 NVBH đếm, lệch chờ chốt; nháp tuần này 2 NVBH đang đếm dở; phiếu kiểm vật tư tháng này lệch, có bảng hao hụt so với định mức |
| Trả hàng (bo-sung.js) | Đủ các bước chờ: kiểm hàng (NVBH), kiểm tra thực tế (quản lý), chuyển tiền (CSKH), hàng lỗi chờ xử lý; khách demo có đơn vừa nhận để tự tạo yêu cầu |
| Khác (bo-sung.js) | 1 khoản thu sau khám CSKH xác nhận tay chờ quản lý đối chiếu; mỗi bác sĩ có khách chờ khám hôm nay; KTV có buổi liệu trình hôm nay; 1 quy tắc an toàn bác sĩ đề xuất chờ duyệt, 1 quy tắc chờ bác sĩ xem xét |

## Tài khoản

Tài khoản mới đều có mật khẩu `Demo@123`, email đuôi `@glowskin.demo`. Tài khoản nhân viên cũ giữ nguyên mật khẩu.

- Nhân viên mới: `bacsi3@glowskin.demo` (bác sĩ), `ktv2@glowskin.demo` (kỹ thuật viên), `chuyengia2@glowskin.demo` (chuyên gia mỹ phẩm), `banhang2@glowskin.demo` (NVBH thứ hai, demo đếm chung kiểm kho)
- Danh sách tài khoản nên dùng khi demo (gồm khách demo có đơn vừa nhận): `output/tai-khoan-demo-real.txt`, tạo lại mỗi lần làm mới
- Khách hàng khác: xem trong `output/plan-real.json` (`plan.identity.Users`)

## Làm mới trước buổi demo

Dữ liệu tính mốc theo ngày tạo. Trước buổi demo (backend đang chạy), ở thư mục gốc dự án:

```bash
node devops/seed-demo/lam-moi.js
```

Lệnh tự sao lưu 4 database vào `output/backup/`, xóa dữ liệu demo cũ (kể cả dữ liệu phát sinh từ nó trong lúc demo: đơn, lịch, giao dịch của khách demo, chấm công của ca demo), tạo lại dữ liệu tính tới hôm nay và lập bảng lương. Dữ liệu không thuộc demo giữ nguyên.

Rút ngắn thời gian chờ khi demo: xem mục 0.5 trong `docs/KICH-BAN-TEST-THEO-BPMN.md`.

Nháp kiểm kho tuần: nếu tuần đó đã có nháp thật (đã có người bấm đếm), bộ làm mới không tạo nháp demo (mỗi tuần chỉ 1 nháp) và ghi chú trong `output/tai-khoan-demo-real.txt`.

## Giả lập tiền về (SePay) khi demo

Không cần chuyển khoản thật: script gửi đúng dữ liệu SePay tới 2 webhook (kèm API key trong `.env` của service), hệ thống xử lý như tiền thật. Backend đang chạy, ở thư mục gốc dự án:

```bash
node devops/seed-demo/gia-lap-sepay.js                     # liệt kê khoản đang chờ tiền: cọc lịch (O2O), cọc tư vấn (TV), bill sau khám (HD), đơn mỹ phẩm (SP)
node devops/seed-demo/gia-lap-sepay.js HD1A2B3C             # tiền về đúng số còn chờ của mã đó
node devops/seed-demo/gia-lap-sepay.js "SP 1A2B3C" 100000   # tự nhập số tiền (thử chuyển thiếu / thừa)
```

Giao dịch giả lập có nội dung "KHACH DEMO CHUYEN TIEN ..." và ngân hàng "GiaLapDemo", hiện ở Đối soát & hoàn tiền như giao dịch thật.

## Chạy từng bước

Cần Docker đang chạy. Các bước 1 - 3 chạy được với service đang tắt; bước 4 cần backend đang chạy.

```bash
# 1. Lập kế hoạch (chỉ đọc database)
cd devops/seed-demo && node plan.js real

# 2. Ghi vào từng service (mỗi service 1 transaction, lỗi thì hoàn tác)
cd service-identity && node -r dotenv/config ../devops/seed-demo/write.js identity real
cd service-booking  && node -r dotenv/config ../devops/seed-demo/write.js booking real
cd service-commerce && node -r dotenv/config ../devops/seed-demo/write.js commerce real
cd service-media    && node -r dotenv/config ../devops/seed-demo/write.js media real

# 3. Tạo bảng lương các tháng đã qua qua API của hệ thống
cd service-booking && node -r dotenv/config ../devops/seed-demo/payroll.js real http://localhost:4000

# 4. Kiểm tra các màn hình chính
cd service-booking && node -r dotenv/config ../devops/seed-demo/verify.js real http://localhost:4000
```

`plan.js` dừng nếu database đã có dữ liệu demo, nên không tạo trùng.

## Xóa dữ liệu demo

```bash
cd service-media    && node -r dotenv/config ../devops/seed-demo/remove.js media real
cd service-commerce && node -r dotenv/config ../devops/seed-demo/remove.js commerce real
cd service-booking  && node -r dotenv/config ../devops/seed-demo/remove.js booking real
cd service-identity && node -r dotenv/config ../devops/seed-demo/remove.js identity real
```

Chỉ xóa đúng các dòng có trong `output/created-real.json`. Bản sao lưu trước khi tạo dữ liệu nằm trong `output/backup/`.

Thư mục `output/` không đưa lên git vì chứa thông tin tài khoản và bản sao lưu database.
