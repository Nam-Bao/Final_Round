# Kịch bản test theo sơ đồ BPMN

Mỗi sơ đồ trong `docs/bpmn/` có một phần bên dưới. Mỗi nhánh rẽ (hình thoi) và mỗi sự kiện (thời gian, nhận tin) trong sơ đồ là một ca test. Đi hết các ca của một phần là đã đi hết mọi đường của sơ đồ đó.

Cách đọc bảng: **Ca** là mã ca test, **Nhánh trong sơ đồ** là đường đi tương ứng trên hình, **Kết quả đúng** là điều phải thấy được trên màn hình. Ca nào không đạt thì chụp màn hình và ghi lại mã ca.

---

## 0. Chuẩn bị

### 0.1. Chạy hệ thống

1. Docker Desktop đang chạy, có đủ 6 container `o2o_db_*`.
2. Chạy backend (gateway và các service) và 2 frontend.
3. Trang nhân viên: http://localhost:3000. Trang khách: http://localhost:3001.

### 0.2. Tài khoản

| Vai trò | Tài khoản | Mật khẩu |
|---|---|---|
| Quản lý chung | `quanly@gmail.com` | mật khẩu nhóm đã đặt |
| Bác sĩ | `bacsi1@gmail.com`, `bacsi2@gmail.com`, `bacsi3@glowskin.demo` | nhóm đặt / `Demo@123` |
| CSKH | `tuvan1@gmail.com`, `tuvan2@gmail.com` | mật khẩu nhóm đã đặt |
| Kỹ thuật viên | `ktv1@gmail.com`, `ktv2@glowskin.demo` | nhóm đặt / `Demo@123` |
| Nhân viên bán hàng | `banhang1@gmail.com` | mật khẩu nhóm đã đặt |
| Chuyên gia | `chuyengia1@gmail.com` (dinh dưỡng), `chuyengia2@glowskin.demo` (mỹ phẩm) | nhóm đặt / `Demo@123` |
| Khách cũ (đã khám) | `phuc.lh3@glowskin.demo` | `Demo@123` |
| Khách đang đi liệu trình | `tam.htt8@glowskin.demo` | `Demo@123` |
| Khách có yêu cầu hoàn trả | `khang.lm11@glowskin.demo` | `Demo@123` |
| Khách mới | tự đăng ký ở trang khách | tự đặt |

Tài khoản `@glowskin.demo` là dữ liệu demo (xem `devops/seed-demo/README.md`). Dữ liệu demo tính mốc theo ngày tạo: trước buổi demo chạy lệnh làm mới ở mục 0.6.

### 0.3. Giả lập tiền vào (SePay)

SePay không gọi được về máy cá nhân. Sau khi trang hiện mã QR, giả lập ngân hàng báo có tiền:

```
node devops/gia-lap-chuyen-khoan.js "<nội dung dưới mã QR>" <số tiền>
```

| Thanh toán | Nội dung | Ví dụ |
|---|---|---|
| Cọc lịch khám | `O2O xxxxxx` | `node devops/gia-lap-chuyen-khoan.js "O2O 1a2b3c" 50000` |
| Phí tư vấn | `TV xxxxxx` | `node devops/gia-lap-chuyen-khoan.js "TV 1a2b3c" 300000` |
| Đơn mỹ phẩm | `SP xxxxxx` | `node devops/gia-lap-chuyen-khoan.js "SP 1a2b3c" 472000` |

Muốn test chuyển thừa hoặc thiếu thì nhập số tiền lớn hơn hoặc nhỏ hơn số trên trang.

**Giả lập tiền ra (phòng khám chuyển hoàn cho khách).** Mọi nơi ghi "đã hoàn tiền" đều hiện nội dung chuyển khoản `HOAN xxxxxx`. Thêm chữ `ra` ở cuối lệnh để ngân hàng báo tiền ra:

```
node devops/gia-lap-chuyen-khoan.js "HOAN 1A2B3C" 50000 ra
```

Khoản hoàn chỉ chuyển sang **Đã xác minh** khi tiền ra có đúng mã `HOAN` và đúng số tiền (xem mục 11).

### 0.4. Giả lập GHN báo trạng thái

GHN thật cũng không gọi được về máy cá nhân. Sau khi đơn đã có mã vận đơn:

```
node devops/gia-lap-ghn.js <mã vận đơn> <trạng thái> banhang1@gmail.com <mật khẩu>
```

| Trạng thái | Ý nghĩa |
|---|---|
| `picked` | Shipper đã lấy hàng |
| `delivered` | Giao thành công (đơn giao hàng) hoặc hàng hoàn trả đã về kho |
| `cancel` | GHN hủy vận đơn |
| `returned` | GHN hoàn hàng về kho (đơn giao) hoặc không lấy được hàng (đơn hoàn trả) |

Nếu `service-commerce/.env` có `GHN_WEBHOOK_SECRET` thì bỏ email, mật khẩu ở cuối lệnh.

> **Lưu ý:** bấm "Tạo đơn - Gửi GHN" hoặc "Tạo đơn GHN lấy hàng" là tạo **vận đơn thật** trên GHN. Sau khi test xong, vào trang quản lý GHN hủy các vận đơn đó.

### 0.5. Chế độ demo: rút ngắn thời gian chờ

Các mốc chờ của nghiệp vụ đọc từ `.env`. Để trống là quy định thật; khi demo đặt ngắn lại để không phải chờ. Thêm vào `.env`, **khởi động lại service-booking / service-commerce**, demo xong xóa đi. Giao diện tự lấy cùng giá trị từ server nên nút bấm luôn khớp.

| Biến | Thật | Demo gợi ý | Ca test |
|---|---|---|---|
| `PAYMENT_HOLD_MINUTES` (booking) | 15 phút | `2` | 1.7, 1.8, 4.5 |
| `ORDER_PAYMENT_HOLD_MINUTES` (commerce) | 15 phút | `2` | 5.5 |
| `NO_SHOW_GRACE_MINUTES` (booking) | 15 phút | `1` | 2.4 |
| `RESCHEDULE_MIN_HOURS` (booking) | 24 giờ | `1` | 2.2, 2.3 |
| `CONSULT_ROOM_CLOSE_MINUTES` (booking) | 45 phút | `5` | 4.7 |
| `CONSULT_MIN_SESSION_MINUTES` (booking) | 5 phút | `1` | 4.6 |
| `CONSULT_RESULT_DEADLINE_HOURS` (booking) | 24 giờ | `0.2` (12 phút) | 4.8 |
| `ATTENDANCE_QR_TTL_SECONDS` (booking) | 20 giây | `60` | 8.1, 8.2 |
| `ATTENDANCE_EXPLAIN_HOURS` (booking) | 24 giờ | `0.2` (12 phút) | 8.4, 8.6 |

Kiểm tra giá trị đang áp dụng: mở http://localhost:4000/api/booking/config/timing.

Giờ ca làm việc (08:00 - 12:00, 13:00 - 17:00) không đổi được: các ca cần bác sĩ, nhân viên đang trong ca (khách đến thẳng, mời vào phòng, chấm công) phải demo trong giờ đó.

### 0.6. Làm mới dữ liệu demo theo ngày hôm nay

Trước buổi demo (backend đang chạy), ở thư mục gốc dự án:

```
node devops/seed-demo/lam-moi.js
```

Lệnh sao lưu database, xóa dữ liệu demo cũ cùng những gì phát sinh từ nó trong lúc demo, tạo lại dữ liệu 3 tháng tính tới hôm nay và lập bảng lương. Sau đó các mục "hôm nay", "3 ngày tới" lại có dữ liệu.

---

## 1. Đặt lịch khám online và thanh toán cọc (sơ đồ 01)

Người test: khách (trang 3001, menu **Đặt lịch**), CSKH (trang 3000, **Đối soát & hoàn tiền**).

| Ca | Nhánh trong sơ đồ | Thực hiện | Kết quả đúng |
|---|---|---|---|
| 1.1 | Khung giờ còn trống? → Không | Khách chọn bác sĩ, ngày, rồi chọn giờ đã có người đặt | Giờ đó bị khóa (xám), không bấm được; muốn đặt phải chọn giờ khác |
| 1.2 | Hồ sơ đã từng khám? → Rồi | Đăng nhập `phuc.lh3@glowskin.demo`, đặt lịch cho hồ sơ "Bản thân" | Không có bước thanh toán, phí khám 0đ, lịch hiện ngay ở **Sổ lịch khám** trạng thái đã xác nhận |
| 1.3 | Lần đầu → Chuyển khoản → Số tiền đủ | Khách mới đặt lịch khám trực tiếp, trang hiện QR 50.000đ. Chạy giả lập đúng nội dung, đúng 50.000 | Vài giây sau trang báo đã thanh toán; Sổ lịch khám: đã xác nhận; **Đối soát & hoàn tiền**: giao dịch đã khớp tự động |
| 1.4 | Lần đầu, khám online | Như 1.3 nhưng chọn **Khám online** | Số tiền là 100.000đ (trả trước toàn bộ phí khám) |
| 1.5 | Số tiền → Thừa | Như 1.3 nhưng giả lập 80.000 | Lịch vẫn được xác nhận; Đối soát có dòng **chuyển thừa** chờ CSKH hoàn phần dư. CSKH bấm **Xử lý**, nhập mã giao dịch hoàn tiền → dòng chuyển sang đã xử lý |
| 1.6 | Số tiền → Thiếu | Như 1.3 nhưng giả lập 20.000 | Lịch vẫn chờ thanh toán; Đối soát có dòng **chuyển thiếu** để CSKH liên hệ khách |
| 1.7 | Hết giờ giữ chỗ | Đặt lịch, không thanh toán, đợi hết thời gian giữ chỗ (mục 0.5) | Lịch tự biến mất, giờ đó trống lại cho người khác đặt |
| 1.8 | Tiền về sau khi hết giữ chỗ | Sau ca 1.7, chạy giả lập với mã lịch cũ | Đối soát có dòng **chưa khớp**, lý do không còn lịch chờ thanh toán; CSKH xử lý hoàn tiền |
| 1.9 | (phụ) Khách rời trang thanh toán | Đặt lịch, tới trang QR thì bấm quay lại / đóng trang | Lịch giữ chỗ bị xóa, giờ trống lại |

## 2. Hủy, đổi lịch và khách không đến (sơ đồ 02)

| Ca | Nhánh trong sơ đồ | Thực hiện | Kết quả đúng |
|---|---|---|---|
| 2.1 | Yêu cầu → Hủy lịch | Khách vào **Sổ lịch khám**, lịch đã cọc → **Hủy lịch**: (a) lịch còn từ 24 giờ trở lên; (b) lịch còn dưới 24 giờ | (a) Cọc đổi thành Điểm GlowSkin (1 điểm = 100đ, vd cọc 50.000đ = 500 điểm), không hỏi xác nhận mất cọc, khách nhận email cộng điểm. (b) Hệ thống hỏi xác nhận mất cọc; đồng ý thì lịch "Đã hủy", **Báo cáo doanh thu** mục cọc bị mất tăng đúng số tiền cọc. Lịch "cần xếp lại lịch" (bác sĩ nghỉ) hủy lúc nào cũng đổi thành điểm |
| 2.2 | Đổi lịch → Được | Lịch còn hơn 24 giờ, chưa đổi lần nào → **Đổi lịch** → chọn ngày giờ mới → xác nhận | Lịch sang giờ mới, không mất cọc; nút Đổi lịch không còn (chỉ đổi 1 lần) |
| 2.3 | Đổi lịch → Không được | Thử đổi lịch còn dưới 24 giờ, hoặc lịch vừa đổi ở ca 2.2 | Không đổi được, hệ thống báo liên hệ CSKH |
| 2.4 | Quá giờ hẹn 15 phút → Khách không đến | CSKH vào **Quản lý lịch hẹn**, mở lịch đã quá giờ hẹn 15 phút → **Khách không đến** | Lịch chuyển "Khách không đến", giữ cọc. Chưa đủ 15 phút thì không có nút này |
| 2.5 | Bác sĩ vắng, sự cố → Hủy và hoàn cọc | CSKH mở lịch đã cọc → **Hủy Lịch** → chọn bên yêu cầu **Phòng khám**, lý do ≥ 10 ký tự | Lịch hiện ở khối **Chờ hoàn cọc**. Hỏi khách: nhận tiền → **Đã chuyển khoản hoàn cọc**, nhập mã giao dịch (chờ ngân hàng báo tiền ra để xác minh); nhận điểm → **Hoàn bằng điểm**, cộng thêm 10%. Cọc đã trả bằng điểm thì tự hoàn điểm +10% |
| 2.6 | (phụ) Bác sĩ xin nghỉ đột xuất | Bác sĩ gửi đơn nghỉ ở **Lịch làm việc của tôi**; quản lý duyệt ở **Lịch làm việc** | Khách trong ca đó chuyển sang tab **Xử lý dời lịch** ở Không gian tư vấn để CSKH đổi giờ |

## 3. Tiếp nhận và khám tại phòng khám (sơ đồ 03)

Cần một lịch hẹn **hôm nay**: CSKH tạo ở **Quản lý lịch hẹn → Tạo Lịch Mới**, hoặc khách tự đặt giờ còn trống trong hôm nay.

| Ca | Nhánh trong sơ đồ | Thực hiện | Kết quả đúng |
|---|---|---|---|
| 3.1 | Đã đặt lịch hôm nay → Rồi | CSKH vào **Không gian tư vấn**, tab **Khách đặt hôm nay** → chọn khách → hỏi khách các mục **Sàng lọc an toàn** → bấm **Xác nhận đã hỏi khách** → nhập lý do khám, thói quen chăm sóc da → lưu | Khách rời danh sách, vào hàng chờ của bác sĩ đã đặt |
| 3.1b | Chưa xác nhận sàng lọc | Như 3.1 nhưng không bấm **Xác nhận đã hỏi khách** (hoặc bấm rồi sửa lại một mục) | Nút **Lưu Hồ Sơ & Chuyển Phòng Khám** / **Mời Khách Vào Phòng** bị khóa, có dòng nhắc; gọi thẳng API cũng bị từ chối |
| 3.2 | Chưa đặt → Tìm hoặc tạo hồ sơ | **Tiếp nhận khách tại quầy** → nhập SĐT chưa có trong hệ thống → tạo hồ sơ mới | Khách vào tab **Danh sách chờ**, không thu cọc; hóa đơn ghi sẵn phí khám 100.000đ chưa thu |
| 3.3 | Khách cũ đến thẳng | Như 3.2 nhưng nhập SĐT của khách đã từng khám | Khách vào Danh sách chờ, phí khám 0đ |
| 3.4 | Khách còn chờ? → Không | Ở Danh sách chờ, chọn khách → báo khách đã rời đi | Khách rời danh sách, không phát sinh phí |
| 3.5 | Khách còn chờ? → Có → Chuyển cho bác sĩ | Chọn khách ở Danh sách chờ → xem tình trạng bác sĩ → mời vào phòng. Thử chọn bác sĩ đang khám hoặc sắp hết ca | Có cảnh báo cần xác nhận trước khi chuyển; xác nhận xong khách vào hàng chờ bác sĩ |
| 3.6 | Bác sĩ khám xong khách trước → Bắt đầu khám | Bác sĩ vào **Không gian khám bệnh** → chọn khách đầu hàng chờ → **Bắt đầu khám**. Thử bắt đầu khách thứ hai khi chưa xong khách đầu | Mỗi lúc chỉ khám 1 khách; **Trả về hàng chờ** đưa khách về lại hàng chờ |
| 3.7 | Có cảnh báo chống chỉ định? → Không | Nhập chẩn đoán, ghi chú, hẹn tái khám, kê dịch vụ, gói, sản phẩm → **Hoàn tất khám** | Khách chuyển sang chờ thu tiền; bệnh án hiện trong **Tra cứu Sổ y bạ** |
| 3.8 | Có cảnh báo chống chỉ định? → Có | Khám hồ sơ đã khai **có kế hoạch mang thai** (`thao.vtp20@glowskin.demo`), kê **Gel trị mụn Klenzit C (Adapalene)** | Hiện cảnh báo **chống chỉ định**; muốn giữ phải ghi lý do, hoặc sửa đơn bỏ sản phẩm đó |
| 3.8b | Cảnh báo mức thấp | Khám hồ sơ **đang cho con bú** (`tam.htt8@glowskin.demo`), kê Klenzit C hoặc **Điện di Ion Vitamin C** | Chỉ hiện lưu ý / thận trọng, vẫn hoàn tất khám được mà không cần ghi lý do |
| 3.9 | Chốt hóa đơn | CSKH vào **Thu tiền khách** → chọn khách → kiểm tra dịch vụ, gói, sản phẩm → nhập voucher (ví dụ `GLOWSKIN10` cho mỹ phẩm) → **Áp dụng** → **tải ảnh xác thực** → thu tiền | Hóa đơn trừ đúng tiền cọc; số phải thu = tổng - cọc - giảm giá. Chưa tải ảnh xác thực thì nút thu tiền bị khóa |
| 3.9b | Khám sau buổi tư vấn chuyên gia | Khách đã tư vấn xong (khung **Lịch sử tư vấn chuyên gia** ở trang Thu tiền có dòng tư vấn) → CSKH nhập mã nội bộ `SAUTUVAN` → **Áp dụng** → chụp / tải ảnh lịch sử tư vấn khách cho xem → thu tiền | Giảm 10% (tối đa 200.000đ) trên tổng phí khám + dịch vụ + gói + mỹ phẩm. Quản lý thấy lần áp kèm ảnh ở **Khuyến mãi → Lịch sử áp mã** |
| 3.10 | Tạm tính cho bác sĩ tư vấn | Bác sĩ chọn dịch vụ / gói / sản phẩm ở tab **Lộ trình & Kê đơn** | Khung **Tạm tính chi phí của khách** cập nhật ngay: phí khám, từng mục, tổng, đã cọc, số khách cần trả thêm |
| 3.11 | AI rà soát đơn (tham khảo) | Kê sản phẩm cho hồ sơ có kế hoạch mang thai (như 3.8) → bấm **Rà soát bằng AI** | AI nêu thêm điểm cần lưu ý (nhãn **AI**) và câu nên hỏi khách. **Sản phẩm thay thế do hệ thống chọn theo quy tắc**: cùng "vấn đề da xử lý được", không vướng cảnh báo với khách, xếp theo số lần bác sĩ đã kê cho chẩn đoán tương tự (VD: Klenzit → Kem Azelaic Acid). Bấm **Dùng** để thay vào đơn. AI lỗi vẫn có sản phẩm thay thế. Cảnh báo của bảng quy tắc vẫn bắt buộc như 3.8. AI dùng Gemini qua `GEMINI_API_KEY`, mất khoảng 30 - 60 giây |
| 3.11b | Cảnh báo AI khi hoàn tất khám | Sau 3.11, giữ sản phẩm AI cảnh báo mức **Thận trọng / Chống chỉ định** (kể cả khi bảng quy tắc không cảnh báo) → **Hoàn tất khám** | Hiện hộp xác nhận "gồm cảnh báo của AI rà soát", phải ghi lý do mới lưu được (lưu cùng cảnh báo bảng quy tắc). Bỏ sản phẩm đó khỏi đơn thì không bị hỏi |
| 3.11c | Soi da AI chưa xác nhận không chặn khám | Khách đã soi da (chọn hồ sơ Bản thân) rồi đến khám → bác sĩ bấm **Hoàn tất khám** khi chưa xác nhận lượt soi | Hiện hộp nhắc; chọn **Hoàn tất khám, xác nhận sau** thì lưu bệnh án bình thường (lượt soi vẫn chờ xác nhận); chọn **Xác nhận ngay** thì mở hộp xác nhận lượt soi mới nhất |
| 3.11d | Hiệu chỉnh kết quả AI | Trong hộp xác nhận: vùng 1 **Sai loại** → Mụn sẩn đỏ, vùng 2 **Không phải**, khoanh thêm 1 Mụn bọc, bỏ sót 3 mụn viêm, 4 nhóm Có/Không, ghi chú → **Lưu xác nhận** → **Hoàn tất khám** | Số mụn viêm tính lại = 1 + 1 + 3 = 5 → Nhẹ (Hayashi). Thiếu vùng hoặc nhóm thì không lưu được. API lịch sử của khách trả bản hiệu chỉnh + ghi chú; kết quả gốc AI giữ nguyên trong DB. Hoàn tất khám thành công |
| 3.11e | Xác nhận soi da làm sau | Sau 3.11c chọn **Hoàn tất khám, xác nhận sau** → bác sĩ mở **Xác nhận soi da** | Lượt soi ở tab **Chưa xác nhận**, hạn 48 giờ, chuông có số việc. Tìm được theo tên / SĐT, lọc ngày soi / ngày khám. Bấm **Xác nhận** → lưu → chuyển sang **Đã xác nhận**; khách thấy dải nhắc "Bác sĩ đã xem lại" |
| 3.11f | Quyền sửa + giao lại | Bác sĩ khác mở trang; quản lý bấm **Giao lại** một lượt chưa xác nhận; quản lý sửa một lượt đã xác nhận | Bác sĩ khác không thấy lượt soi; giao lại thì bác sĩ mới thấy, hạn tính lại; sửa đã xác nhận chỉ bác sĩ xác nhận ban đầu hoặc quản lý, mỗi lần sửa lưu bản trước |
| 3.11g | Dữ liệu cải thiện AI | Khách đồng ý dùng ảnh; bác sĩ xác nhận (a) chỉ nhập số bỏ sót, (b) chấm mọi khung + khoanh đủ; chạy `node scripts/export_training.js`; khách rút lại đồng ý rồi xuất lại | (a) không dùng được "Thiếu nhãn"; (b) "đủ nhãn, chờ xuất" → xuất ra COCO (ảnh tên ngẫu nhiên, không EXIF, không thông tin khách) → "đã xuất"; rút lại → "khách rút đồng ý", file nằm trong `removed.json` |
| 3.11h | Khách xóa lượt soi / hết hạn lưu | Khách đã cho phép cải thiện AI, lượt soi đã xuất dữ liệu → khách bấm **Xóa lượt soi này**; lượt soi quá 2 năm | Ảnh bị xóa trên Cloudinary, bác sĩ và khách không còn thấy, lần xuất dữ liệu sau `removed.json` có file của lượt đó; hạn mức trong ngày không được hoàn; lượt soi quá 730 ngày tự xóa (chạy mỗi ngày) |
| 3.11i | Ảnh tại phòng khám + AI | Khách đặt lịch trực tiếp (tải 1 ảnh khi đặt lịch), đã soi web 5 ngày trước → CSKH chụp 3 góc, tick đồng ý phân tích AI → bác sĩ mở tab Soi da AI | Quét nền xong: lượt "Tại phòng khám" giao cho bác sĩ, không trừ lượt soi của khách, không gọi Gemini; lượt web ghi "Đã đánh giá bằng ảnh tại phòng khám" (khách vẫn thấy); ảnh khách tự tải vẫn còn |
| 3.11j | Đồng ý cải thiện AI + quét lại | Bác sĩ chọn "Khách đồng ý" trong hộp xác nhận, xác nhận đủ nhãn; bấm Quét lại | Lượt soi "đủ nhãn, chờ xuất"; quét lại khi đã xác nhận phải xác nhận thêm, kết quả mới chờ xác nhận, bản cũ được lưu |
| 3.11k | Không đồng ý phân tích AI | CSKH không tick đồng ý, vẫn chụp ảnh | Ảnh lưu vào hồ sơ khám, không quét AI; bác sĩ không có nút quét (gọi API quét bị từ chối) |
| 3.11l | Ảnh khi đặt lịch online | Khách đặt **khám online** không tải ảnh; tải 1 ảnh rồi đặt; đặt **khám trực tiếp** | Online thiếu ảnh bị chặn (cả trên giao diện và server); có ảnh thì lịch lưu ảnh "khách tự tải"; khám trực tiếp không có mục tải ảnh, server không lưu ảnh |
| 3.11m | Gửi tệp trong chat CSKH + đính vào hồ sơ | Khách (có lịch khám online sắp tới) chat với CSKH, gửi 1 ảnh da; CSKH bấm **Đính kèm vào hồ sơ khám**, chọn lịch; CSKH gửi lại 1 PDF hướng dẫn | Hai bên thấy ảnh / PDF trong khung chat; ảnh vào hồ sơ khám của lịch đã chọn (bác sĩ thấy "Khách gửi qua chat"); gửi tệp .txt / .docx bị từ chối |
| 3.11n | In đơn thuốc | Bác sĩ kê 1 sản phẩm SL 2, sửa **Cách dùng**, hẹn tái khám → **Hoàn tất khám** → **In đơn**; bác sĩ khác mở link in của lịch này | Đơn A5: họ tên, tuổi, giới tính, chẩn đoán, sản phẩm + cách dùng, chỉ định dịch vụ / gói, lời dặn, ngày tái khám, học hàm + tên + CCHN bác sĩ, số DT-…; bác sĩ khác bị từ chối |
| 3.11o | Đơn thuốc giữ nguyên sau khi chốt bill | CSKH chốt bill khách chỉ mua 1 (ít hơn đơn kê) → in lại đơn thuốc | Đơn vẫn ghi SL 2 + cách dùng như bác sĩ kê |
| 3.11p | Phiếu thanh toán | Sau 3.9 bấm **In phiếu thanh toán**; mở lại ở **Quản lý lịch hẹn**; NVBH thử mở link in | Tổng các dòng = tạm tính; giảm giá ghi mã; đã trả khi đặt lịch + thu tại quầy = tổng đã thu; số tiền bằng chữ; tên thu ngân; số HD-…; NVBH bị từ chối. Lịch chưa chốt bill thì chưa in được |
| 3.12a | Đăng ký + duyệt ảnh gốc khuôn mặt | Nhân viên đăng ký 3 ảnh (đồng ý xử lý dữ liệu); thử 3 ảnh của 2 người khác nhau; quản lý duyệt | Thiếu đồng ý / không đủ 3 ảnh / 3 ảnh không cùng người bị từ chối; ảnh hợp lệ "chờ duyệt"; quản lý duyệt => "Đã có ảnh gốc" |
| 3.12b | Xác thực ảnh chấm công | Quản lý điều chỉnh giờ ca hôm nay sang vài phút tới; A chấm công bằng mặt mình; B chấm bằng mặt người khác; C chưa có ảnh gốc | A: "Khớp ảnh gốc"; B: vẫn ghi nhận, gắn cờ "Không khớp", chuông quản lý; quản lý chọn "Không phải nhân viên này" => vắng + vi phạm nghiêm trọng; C: "Chưa có ảnh gốc" + nhắc đăng ký |
| 3.12c | Xoá dữ liệu khuôn mặt | Nhân viên **Rút lại đồng ý**; quản lý khoá tài khoản một nhân viên | Ảnh gốc riêng tư bị xoá, trạng thái về "chưa có ảnh gốc" |
| 3.10 | Có dịch vụ hoặc gói? → Có | Thu tiền cho khách có gói liệu trình | Kỹ thuật viên thấy khách ở **Không gian kỹ thuật viên** (buổi 1); khách thấy gói ở **Gói liệu trình** |
| 3.11 | Có dịch vụ hoặc gói? → Không | Thu tiền cho khách chỉ khám và mua sản phẩm | Hoàn tất; đơn mỹ phẩm tại quầy hiện ở tab **Đơn tại quầy** của nhân viên bán hàng |

## 4. Tư vấn chuyên gia online (sơ đồ 04)

| Ca | Nhánh trong sơ đồ | Thực hiện | Kết quả đúng |
|---|---|---|---|
| 4.1 | Mở ca tư vấn | Quản lý vào **Tư vấn chuyên gia → Ca tư vấn** → chọn chuyên gia, ngày, ca → **Mở ca** | Khách thấy giờ trống của chuyên gia ở trang **Tư vấn chuyên gia** |
| 4.2 | Hợp lệ? → Không | Khách chọn giờ trùng với lịch khám hoặc lịch tư vấn khác của chính mình | Bị chặn, phải chọn giờ khác |
| 4.3 | Hợp lệ → Đã thanh toán | Khách chọn lĩnh vực, chuyên gia, giờ, nhập câu hỏi → thanh toán phí tư vấn → giả lập `TV xxxxxx` 300.000 | Lịch tư vấn đã xác nhận; chuyên gia thấy ở **Không gian chuyên gia** |
| 4.4 | Đủ cọc? → Thiếu | Như 4.3 nhưng giả lập số tiền nhỏ hơn | Lịch chưa xác nhận; Đối soát có dòng chuyển thiếu |
| 4.5 | Hết giờ giữ chỗ | Đặt nhưng không thanh toán, đợi hết giờ giữ chỗ | Lịch tư vấn bị hủy, giờ trống lại |
| 4.6 | Ai đã vào phòng? → Cả hai | Đến giờ hẹn: khách vào phòng từ Sổ lịch khám, chuyên gia bấm **Vào phòng tư vấn**. Sau ít nhất 5 phút chuyên gia nhập nhận định, lời khuyên, gợi ý sản phẩm → **Gửi cho khách** | Lịch hoàn thành; khách xem kết quả trong Sổ lịch khám. Phí tư vấn không trừ vào phí khám; khách đi khám sau đó được CSKH áp voucher nội bộ (ca 3.9b) |
| 4.7 | Ai đã vào phòng? → Khách vắng | Chỉ chuyên gia vào phòng; đợi phòng đóng (45 phút sau giờ hẹn) | Lịch "Khách vắng", khách mất cọc |
| 4.8 | Chuyên gia vắng / quá 24 giờ chưa gửi kết quả | Khách vào phòng, chuyên gia không vào (hoặc không gửi kết quả trong 24 giờ) | Lịch chuyển chờ hoàn phí; quản lý / CSKH bấm **Đã hoàn cọc** (nhập mã giao dịch) hoặc hoàn bằng điểm +10%. Phí đã trả bằng điểm thì tự hoàn điểm +10%; khách nhận email xin lỗi kèm số tiền / điểm hoàn |

Ca 4.7 và 4.8 phải chờ thời gian thật. Trong dữ liệu demo đã có sẵn lịch "Khách vắng" và "Chuyên gia vắng (đã hoàn cọc)" để xem kết quả ở **Tư vấn chuyên gia → Lịch tư vấn**.

## 5. Mua mỹ phẩm online (sơ đồ 05)

| Ca | Nhánh trong sơ đồ | Thực hiện | Kết quả đúng |
|---|---|---|---|
| 5.1 | Cách thanh toán → COD | Khách vào **Mỹ phẩm** → thêm vào giỏ → nhập địa chỉ → chọn thanh toán khi nhận hàng → đặt | Phí ship GHN được tính; đơn "Chờ duyệt"; tồn kho sản phẩm giảm |
| 5.2 | Voucher | Như 5.1, đơn từ 300.000đ, nhập `GLOWSKIN10` | Giảm 10% (tối đa 50.000đ); lượt dùng mã tăng 1 |
| 5.3 | VietQR → Số tiền đủ | Chọn chuyển khoản → giả lập `SP xxxxxx` đúng số tiền (gồm phí ship) | Đơn "Đã thanh toán - chờ duyệt" ở trang nhân viên bán hàng |
| 5.4 | Số tiền → Thừa / Thiếu | Giả lập lớn hơn / nhỏ hơn | Thừa: đơn đã thanh toán, Đối soát ghi phần dư. Thiếu: đơn vẫn chờ, Đối soát ghi chuyển thiếu |
| 5.5 | Quá 15 phút chưa trả | Chọn chuyển khoản, không trả, đợi hết giờ (mục 0.5) | Đơn tự hủy, tồn kho cộng lại, voucher được trả lượt |
| 5.6 | Duyệt? → Có → Đóng gói → Giao | Nhân viên bán hàng duyệt đơn → đóng gói → **Tạo đơn - Gửi GHN** → giả lập `picked` | Đơn có mã vận đơn, chuyển "Đang giao hàng"; khách thấy "Đang giao" |
| 5.7 | GHN báo → Giao thành công | Giả lập `delivered` (hoặc nút giả lập giao thành công trên trang) | Đơn "Hoàn thành"; khách đánh giá sản phẩm được; báo cáo doanh thu mỹ phẩm tăng |
| 5.8 | Duyệt? → Không | Nhân viên hủy đơn | Sang sơ đồ 06 |
| 5.9 | GHN hủy hoặc hoàn hàng | Giả lập `cancel` / `returned` | Sang sơ đồ 06 (ca 6.3, 6.4) |

## 6. Hủy đơn mỹ phẩm (sơ đồ 06)

| Ca | Nhánh trong sơ đồ | Thực hiện | Kết quả đúng |
|---|---|---|---|
| 6.1 | Bên yêu cầu → Phòng khám | Nhân viên bán hàng mở đơn chưa giao xong → hủy → chọn **Phòng khám**, lý do ≥ 10 ký tự → **Xác nhận hủy** | Đơn "Đã hủy", cộng kho, trả lượt voucher. Đơn đã chuyển khoản → vào tab **Chờ hoàn tiền**, nhập mã giao dịch để hoàn tất |
| 6.2 | Bên yêu cầu → Khách | Như 6.1 nhưng chọn **Khách** | Đơn hủy, cộng kho, **không** trả lượt voucher; đơn đã chuyển khoản vẫn phải hoàn tiền |
| 6.3 | GHN hủy vận đơn | Đơn đã có mã vận đơn → giả lập `cancel` | Đơn hủy, cộng kho, trả lượt voucher, bên hủy là đơn vị vận chuyển |
| 6.4 | GHN hoàn hàng → Lỗi vận chuyển | Đơn có voucher, đang giao → giả lập `returned` → tab **Cần xem xét** → chọn **Lỗi vận chuyển** | Trả lượt voucher; đơn đã chuyển khoản sang Chờ hoàn tiền |
| 6.5 | GHN hoàn hàng → Khách không nhận | Như 6.4 nhưng chọn **Khách không nhận** | Không trả lượt voucher; đơn đã chuyển khoản sang Chờ hoàn tiền |
| 6.6 | Đơn đã chuyển khoản? → Không | Hủy đơn COD | Đơn hủy, không có bước hoàn tiền |

## 7. Hoàn / trả hàng (sơ đồ 07)

Có sẵn: `khang.lm11@glowskin.demo` có một yêu cầu đang chờ duyệt.

| Ca | Nhánh trong sơ đồ | Thực hiện | Kết quả đúng |
|---|---|---|---|
| 7.1 | Gửi yêu cầu | Khách vào **Đơn hàng**, đơn đã nhận trong 7 ngày → yêu cầu hoàn trả → chọn sản phẩm, lý do (móp vỡ, giao sai, lỗi, hết hạn), mô tả, ảnh, cách xử lý **Đổi sản phẩm** (mặc định) hoặc **Hoàn tiền** (nhập tài khoản; đơn trả bằng điểm thì hoàn điểm, không cần tài khoản) | Yêu cầu "Chờ duyệt"; nhân viên thấy ở **Hoàn / trả hàng**. Đơn quá 7 ngày không có nút này; hàng khuyến mãi không chọn được Hoàn tiền |
| 7.2 | Duyệt? → Không | Nhân viên → **Từ chối**, ghi lý do | Khách thấy "Yêu cầu bị từ chối" kèm lý do |
| 7.3 | Duyệt? → Có → Tạo đơn lấy hàng | **Duyệt yêu cầu** → **Tạo đơn GHN lấy hàng** | Trạng thái "GHN đang lấy hàng", có mã vận đơn |
| 7.4 | Lấy hàng thất bại | Giả lập `returned` (hoặc `cancel`) với mã vận đơn lấy hàng | Quay về "Đã duyệt - chờ tạo GHN" để tạo lại đơn lấy hàng |
| 7.5 | Đã lấy về kho | Giả lập `delivered` | "Kho đã nhận - chờ kiểm tra" |
| 7.6 | Hàng hợp lệ? → Không | **Kiểm tra hàng** → Không đạt (ảnh, nhận xét, lý do báo khách) → quản lý **Kiểm tra thực tế** → Không đạt | Yêu cầu bị từ chối; khách nhận email mời chọn nhận lại qua GHN (khách trả ship) hoặc đến lấy trong 30 ngày |
| 7.7 | Hợp lệ → Khách chọn đổi hàng | **Kiểm tra hàng** → Đạt, có / không **Nhập lại kho** (không nhập kho thì quản lý kiểm tra thực tế trước) → **Đổi hàng**, giữ đúng sản phẩm và số lượng | "Đã đổi"; tạo đơn giao hàng đổi 0đ đi tiếp luồng đóng gói |
| 7.8 | Hợp lệ → Khách chọn hoàn tiền | **Kiểm tra hàng** → Đạt → **Chốt hoàn tiền**; CSKH vào Đối soát & hoàn tiền → tab **Hoàn tiền hàng trả** → chuyển khoản → **Đã chuyển khoản** (đơn trả bằng điểm: hoàn điểm ngay khi chốt) | "Chờ CSKH chuyển khoản" rồi "Đã hoàn tiền"; khoản hoàn vào mục chờ xác minh để đối chiếu |

## 8. Chấm công nhân viên (sơ đồ 08)

Chuẩn bị:
1. Quản lý vào **Chấm công nhân viên → Máy chấm công → Mở trang máy chấm công**, kích hoạt thiết bị.
2. Nhân viên phải có ca hôm nay (quản lý xếp ở **Lịch làm việc**).

Mã QR chỉ sống 20 giây. Khi test trên một máy: dùng điện thoại chụp mã QR trên màn hình máy chấm công, rồi trong 20 giây giơ ảnh đó trước webcam ở trang **Chấm công** của nhân viên.

| Ca | Nhánh trong sơ đồ | Thực hiện | Kết quả đúng |
|---|---|---|---|
| 8.1 | Kết quả → Hợp lệ → Không vi phạm | Trong khoảng 20 phút trước đến 10 phút sau giờ vào ca: máy chấm công bấm hiện mã, nhân viên quét → chụp ảnh khuôn mặt | Ca hiện "Đúng giờ" |
| 8.2 | Kết quả → Mã hết hạn | Quét mã đã hiện quá 20 giây | Báo mã hết hạn, phải quét mã mới |
| 8.3 | Kết quả → Ngoài giờ | Quét khi không có ca đang mở | Báo không có ca đang mở |
| 8.4 | Có vi phạm → Giải trình | Vào ca muộn quá thời gian mở mã; nhân viên gửi giải trình (lý do, cam kết) trong 24 giờ | Quản lý thấy ở **Chấm công nhân viên** chờ duyệt |
| 8.5 | Chấp nhận? → Có / Không | Quản lý **Duyệt** hoặc **Từ chối** giải trình | Duyệt: không tính vi phạm. Từ chối: giữ vi phạm, tính vào lương |
| 8.6 | Hết ca không chấm công | Nhân viên không quét suốt ca, không giải trình trong 24 giờ | Hệ thống tự ghi vắng ca đó |
| 8.7 | (phụ) Ra ca, về sớm | Quét mã ra ca trong 30 phút sau giờ kết thúc ca; muốn về sớm thì gửi đơn xin về sớm | Ra ca hợp lệ; về sớm được quản lý duyệt mới không tính vi phạm |

## 9. Tính lương hàng tháng (sơ đồ 09)

Dữ liệu demo đã có: tháng 8, 9 đã chi trả; tháng 10 đã duyệt, chờ chi trả; tháng hiện tại đang tính.

| Ca | Nhánh trong sơ đồ | Thực hiện | Kết quả đúng |
|---|---|---|---|
| 9.1 | Còn vấn đề? → Có | Quản lý vào **Lương → Bảng lương**, chọn tháng hiện tại | Bước "Chốt công" liệt kê việc còn treo theo nhóm: chờ quản lý duyệt, chờ nhân viên giải trình, ca chưa diễn ra; chưa tạo được bảng lương |
| 9.2 | Duyệt giải trình → tổng hợp lại | Duyệt các giải trình đang chờ ở Chấm công nhân viên, quay lại Bảng lương | Số vấn đề giảm |
| 9.3 | Còn vấn đề? → Không → Tạo bảng lương nháp | Chọn tháng đã xử lý hết vấn đề → tạo bảng lương | Có lương ca, thưởng chuyên cần (ít vi phạm), vi phạm thường / nghiêm trọng của từng người |
| 9.4 | Thêm khoản cộng / trừ | Thêm khoản cộng hoặc trừ kèm lý do cho một nhân viên | Tổng nhận của người đó thay đổi đúng số tiền |
| 9.5 | Duyệt và khóa → Mở phiếu lương | **Duyệt & khóa**; nhân viên đó đăng nhập vào **Phiếu lương** | Nhân viên xem được phiếu lương tháng đó |
| 9.6 | Chuyển lương | Tháng 10 (dữ liệu demo) → **Đã chi trả lương**, nhập mã lệnh chuyển | Bảng lương ghi đã chi trả; không mở khóa được nữa |
| 9.7 | (phụ) Mở khóa | Mở khóa một tháng đã khóa nhưng chưa chi trả, ghi lý do | Về lại bảng nháp; tháng sau đang khóa thì phải mở khóa tháng sau trước |

## 10. Xuất vật tư và nhập kho (sơ đồ 10)

Có sẵn: một đề xuất nhập vật tư chờ duyệt (vật tư sắp chạm mức tối thiểu).

| Ca | Nhánh trong sơ đồ | Thực hiện | Kết quả đúng |
|---|---|---|---|
| 10.1 | Vượt định mức? → Không | Kỹ thuật viên hoàn thành buổi dịch vụ, giữ nguyên số vật tư gợi ý theo định mức | Kho trừ theo lô hạn dùng gần nhất trước; buổi hiện trong **Vật tư & Định mức → Lịch sử xuất & Thống kê** |
| 10.2 | Vượt định mức? → Có | Tăng số vật tư cao hơn định mức | Bắt buộc nhập lý do mới lưu được |
| 10.3 | Dưới tồn tối thiểu → Chưa có đề xuất | Dùng vật tư tới khi xuống dưới mức tối thiểu | Hệ thống tự tạo đề xuất nhập hàng chờ quản lý duyệt |
| 10.4 | Dưới tồn tối thiểu → Đã có đề xuất | Dùng tiếp vật tư đó | Không tạo thêm đề xuất trùng |
| 10.5 | Duyệt? → Không | Quản lý vào **Đề xuất nhập hàng** → **Từ chối** | Đề xuất bị từ chối |
| 10.6 | Duyệt? → Có → Đặt hàng → Nhận hàng | **Duyệt** → **Nhập hàng & Kiểm kho** → **Đặt hàng** (chọn nhà cung cấp, đơn giá, ngày giao) → NVBH **Nhận hàng**, nhập số lô, NSX, HSD | Đơn đặt hàng gửi email + PDF cho nhà cung cấp; nhận khớp thì có lô mới trong **Lô & Kiểm kê**, tồn kho tăng; lô đã hết hạn không cho nhập (chi tiết ở mục 20) |

---

## 11. Kiểm soát hoàn tiền

Người test: CSKH (`tuvan1@gmail.com`), nhân viên bán hàng (`banhang1@gmail.com`), quản lý (`quanly@gmail.com`). Trang **Đối soát & hoàn tiền**.

Áp dụng cho 5 nơi hoàn tiền: tiền vào không khớp (1.5, 1.8), hoàn cọc khám (2.5), hoàn cọc tư vấn (4.8), đơn mỹ phẩm hủy (6.1 - 6.5), hoàn trả hàng (7.7, 7.8).

| # | Nhánh | Thao tác | Kết quả mong đợi |
|---|---|---|---|
| 11.1 | Liên hệ khách | Làm ca 1.8 (tiền về sau khi hết giữ chỗ), mở tab **Tiền vào chưa xử lý** | Cột **Khách hàng** hiện tên, SĐT, email của chủ lịch theo mã `O2O`. Giao dịch không có mã: hiện hướng dẫn tra tên người chuyển / mã tham chiếu |
| 11.2 | Thiếu thông tin | Bấm **Xử lý** → **Đã hoàn tiền**, bỏ trống tài khoản nhận hoặc nhập số tiền hoàn lớn hơn số tiền vào | Bị từ chối |
| 11.3 | Nhân viên ghi "đã hoàn" | Nhập tài khoản nhận, mã giao dịch bất kỳ, nội dung → **Lưu** | Giao dịch sang **Đã xử lý** kèm nhãn **Chờ ngân hàng báo tiền ra**; tab **Hoàn tiền chờ xác minh** có khoản này, ghi rõ người ghi nhận |
| 11.4 | Ngân hàng báo tiền ra → khớp | Chạy `node devops/gia-lap-chuyen-khoan.js "HOAN <mã>" <số tiền hoàn> ra` (mã và số tiền như trong hộp hoàn tiền) | Khoản chuyển sang **Hoàn tiền đã xác minh**, hiện giao dịch ngân hàng đã khớp |
| 11.5 | Sai số tiền | Giả lập tiền ra đúng mã nhưng khác số tiền | Khoản vẫn chờ xác minh |
| 11.6 | Nhân viên nhập mã bừa, không chuyển | Làm 11.3 nhưng không chạy giả lập tiền ra | Khoản nằm mãi ở **Hoàn tiền chờ xác minh**; sau 24 giờ có nhãn **Quá 24 giờ** |
| 11.7 | Quản lý đối chiếu → Không thấy tiền | Quản lý bấm **Đối chiếu** → **Không thấy tiền ra**, ghi chú ≥ 10 ký tự | Nhãn **Sai lệch**. Khi nhân viên chuyển thật (chạy 11.4) khoản tự xác minh |
| 11.8 | Quản lý đối chiếu → Có trên sao kê | Khoản chờ (VD chuyển sai nội dung) → **Đối chiếu** → **Sao kê có khoản tiền ra này**, ghi chú | Xác minh bởi quản lý, lưu tên và ghi chú |
| 11.9 | Không tự duyệt | CSKH gọi API đối chiếu, hoặc quản lý đối chiếu khoản do chính mình ghi nhận | Bị từ chối |
| 11.10 | Đơn hàng / hoàn trả | Bán hàng ghi hoàn tiền đơn hủy (phải nhập tài khoản nhận) hoặc hoàn trả hàng (dùng tài khoản khách khai) | Khoản hiện ở trang đối soát của CSKH / quản lý, xác minh như 11.4 |

Dữ liệu demo có sẵn các khoản hoàn cũ đã xác minh và 1 khoản gần nhất **chờ xác minh** để demo 11.7, 11.8.

## 12. Voucher nội bộ

| # | Nhánh | Thao tác | Kết quả mong đợi |
|---|---|---|---|
| 12.1 | Tạo mã nội bộ | Quản lý **Khuyến mãi → Tạo Mã Code**, chọn **Hiển thị: Lưu hành nội bộ** | Bảng có nhãn **Nội bộ**; mã không hiện ở trang Khuyến mãi của khách |
| 12.2 | Khách tự nhập mã nội bộ | Khách nhập mã đó khi mua mỹ phẩm online | Báo mã không tồn tại |
| 12.3 | Nhân viên áp mã | CSKH (Thu tiền khách) hoặc NVBH (Tạo đơn tại quầy) nhập mã → không tải ảnh | Không lưu được, yêu cầu ảnh xác thực |
| 12.4 | Kiểm soát | Quản lý bấm **Lịch sử áp** ở dòng mã | Thấy khách, kênh (hoá đơn sau khám / bán tại quầy / online), người áp, số tiền giảm, ảnh xác thực |

## 13. Bán mỹ phẩm tại quầy: sàng lọc an toàn

| # | Nhánh | Thao tác | Kết quả mong đợi |
|---|---|---|---|
| 13.1 | Thuốc kê đơn | NVBH **Quản lý đơn hàng → Tạo đơn**, mở danh sách sản phẩm | Không có Klenzit C (thuốc kê đơn chỉ bán theo đơn bác sĩ) |
| 13.2 | Không có hoạt chất cần lưu ý | Chọn kem chống nắng Anessa, kem B5 | Không hiện khung sàng lọc, tạo đơn bình thường |
| 13.3 | Có hoạt chất cần lưu ý | Chọn Effaclar Duo+M (salicylic acid) | Hiện khung **Sàng lọc an toàn**: 3 câu (mang thai, kế hoạch mang thai, cho con bú) + dị ứng; chưa tick **Đã hỏi khách** thì không tạo được |
| 13.4 | Thận trọng | Tick **Đang mang thai** | Cảnh báo **Thận trọng** kèm nguồn; tạo đơn được |
| 13.5 | Chống chỉ định | Ghi dị ứng **Niacinamide** | Cảnh báo **Chống chỉ định**; phải tick **Đã tư vấn, khách vẫn muốn mua** (hoặc bỏ sản phẩm) mới tạo được |
| 13.6 | Lưu theo đơn | Mở đơn vừa tạo | Khung **Sàng lọc an toàn tại quầy**: câu trả lời, cảnh báo, người hỏi, giờ hỏi (viền đỏ nếu khách vẫn mua dù chống chỉ định) |
| 13.7 | Điền sẵn lần sau | Tạo đơn khác cho cùng khách, chọn lại Duo+M | Câu trả lời điền sẵn theo "Khai khi mua tại quầy" |
| 13.8 | Kéo lên hồ sơ | Khách đến khám, CSKH mở **Không gian tư vấn** | Khung sàng lọc hiện "Khách khai khi mua tại quầy ngày …" + nút **Điền vào form**; vẫn phải bấm **Xác nhận đã hỏi khách** |
| 13.9 | In hóa đơn bán lẻ | Tạo đơn tại quầy có Duo+M (đã sàng lọc) → **In hóa đơn**; chọn đơn giao hàng; chọn đơn mỹ phẩm mua sau khám | Hóa đơn A5 có sản phẩm, tiền bằng chữ, NVBH, "Tiền mặt", lưu ý an toàn đã tư vấn, số DH-…; đơn giao hàng và đơn sau khám không có nút in |

## 14. Quy tắc an toàn (sơ đồ 11)

Chỉ **quản lý chung** duyệt (admin không tham gia). Cần 1 quản lý chung và 2 - 3 bác sĩ, mở mỗi người ở 1 cửa sổ ẩn danh để thấy thông báo real-time.

| # | Nhánh | Thao tác | Kết quả mong đợi |
|---|---|---|---|
| 14.1 | Bộ quy tắc khởi tạo | Quản lý **Dịch vụ → Quy tắc an toàn**, tab **Đang áp dụng** | 37 quy tắc, mỗi quy tắc có nguồn; bấm 1 dòng xem chi tiết + nhật ký |
| 14.2 | Quản lý soạn | **Soạn quy tắc**: Đang mang thai + **Thêm hoạt chất mới** "Hydroquinone" (từ khóa hydroquinone) + Chống chỉ định + lời nhắc + nguồn | Ô xem trước báo khớp sản phẩm nào; lưu → tab **Nháp**; không có nút Duyệt |
| 14.3 | Thiếu nguồn / trùng | Lưu khi chưa có nguồn; hoặc chọn Mang thai + Retinoid dạng thuốc | Báo phải có nguồn / đã có quy tắc đang áp dụng (dùng "Sửa" ở quy tắc đó) |
| 14.4 | Gửi bác sĩ | **Gửi bác sĩ xem xét**, chọn 2 bác sĩ | Chuông và menu **Quy tắc an toàn** của 2 bác sĩ hiện số 1 ngay; bác sĩ thấy "Gửi bởi **Quản lý chung** <tên>" |
| 14.5 | Bác sĩ trả lời | Bác sĩ 1 **Đồng ý**; bác sĩ 2 **Cần sửa** (phải ghi lý do) | Trang quản lý tự cập nhật; quy tắc sang tab **Chờ quản lý xử lý**; nút Duyệt bị khóa vì có "Cần sửa" |
| 14.6 | Sửa và gửi lại | Quản lý **Sửa** → quy tắc về Nháp → gửi lại | Ý kiến vòng trước vẫn xem được ở "Ý kiến các vòng trước" |
| 14.7 | Đổi bác sĩ | Khi đang chờ, **Đổi bác sĩ xem xét** | Bác sĩ cũ hết thông báo, bác sĩ mới có thông báo |
| 14.8 | Duyệt | Các bác sĩ đều Đồng ý → quản lý chung **Duyệt** | Quy tắc sang **Đang áp dụng**, có hiệu lực ngay ở màn kê đơn, thu tiền, bán tại quầy; nhật ký ghi vai trò từng người |
| 14.9 | Thử quy tắc | Trong chi tiết, khung **Thử quy tắc**: chọn tình trạng + sản phẩm / dịch vụ → **Chạy thử** | Hiện cảnh báo, đánh dấu cảnh báo do quy tắc đang soạn |
| 14.10 | Từ chối | Quản lý **Từ chối** (ghi lý do) một quy tắc đang chờ | Bác sĩ đang chờ trả lời hết thông báo |
| 14.11 | Bác sĩ đề xuất | Bác sĩ **Quy tắc an toàn → Đề xuất quy tắc mới** → **Lưu và gửi quản lý** | Quản lý có thông báo; tab **Chờ quản lý xử lý** có đề xuất, ghi "Đề xuất bởi Bác sĩ <tên>" |
| 14.12 | Yêu cầu sửa | Quản lý **Yêu cầu bác sĩ sửa** (ghi nội dung) | Bác sĩ có thông báo "Đề xuất của bạn cần sửa"; quản lý không có nút Sửa nội dung đề xuất |
| 14.13 | Bác sĩ sửa, gửi lại | Bác sĩ **Sửa đề xuất** → **Gửi quản lý** | Đề xuất quay lại tab Chờ quản lý xử lý |
| 14.14 | Gửi thêm bác sĩ | Quản lý **Gửi thêm bác sĩ xem xét** (không chọn được chính bác sĩ đề xuất) | Đi tiếp như 14.5 - 14.8 |
| 14.15 | Duyệt thẳng đề xuất | Quản lý **Duyệt** đề xuất đang chờ | Áp dụng ngay |
| 14.16 | Sửa quy tắc đang áp dụng | Mở quy tắc đang áp dụng → **Sửa** (ghi lý do) → sửa nội dung bản mới → gửi bác sĩ → duyệt | Bản mới **phiên bản 2**; trong lúc chờ bản cũ vẫn áp dụng; chi tiết bản mới hiện cả nội dung bản cũ để so sánh; duyệt xong bản cũ sang **Lịch sử** ("Đã thay bằng bản mới") |
| 14.17 | Ngưng quy tắc | Bác sĩ mở quy tắc đang áp dụng → **Đề xuất ngưng** (ghi lý do) → **Gửi quản lý** → quản lý duyệt | Quy tắc gốc "Đã ngưng áp dụng", không còn cảnh báo ở kê đơn / bán tại quầy |
| 14.18 | Không tạo 2 bản cùng lúc | Khi quy tắc đang có bản sửa chưa xong, thử tạo thêm bản sửa / đề xuất ngưng | Báo đang có bản chưa xử lý xong |

## 15. Thông báo real-time

| # | Nhánh | Thao tác | Kết quả mong đợi |
|---|---|---|---|
| 15.1 | Chuông | Đăng nhập từng vai trò, bấm chuông góc trên | Danh sách **Việc cần xử lý** theo vai trò (VD NVBH: đơn chờ duyệt, trả hàng; CSKH: khách chờ thu tiền, hoàn cọc; quản lý: hoàn tiền chờ đối chiếu, duyệt ca, bài viết, quy tắc) + số ở menu |
| 15.2 | Cập nhật không tải lại | Khách đặt đơn online / CSKH chuyển khách cho bác sĩ | Trang NVBH / bác sĩ đang mở tự hiện đơn / khách mới, số trên chuông tăng |
| 15.3 | Tải lại không mất | Bấm F5 | Số việc vẫn còn |
| 15.4 | Tự hết khi xử lý xong | Xử lý xong việc (duyệt đơn, thu tiền...) | Số việc giảm / mất, ở mọi máy đang mở |

## 16. Email gửi khách và việc chạy định kỳ

Chế độ `MAIL_MODE=log`: xem email trong `service-identity/mail-outbox/` hoặc **Lịch sử email** (quản lý).

| # | Nhánh | Thao tác | Kết quả mong đợi |
|---|---|---|---|
| 16.1 | Quên mật khẩu | Web khách → **Quên mật khẩu?** → email đã đăng ký → nhập mã trong email + mật khẩu mới | Đặt lại được, đăng nhập bằng mật khẩu mới; nhận thêm email "Mật khẩu đã được thay đổi" |
| 16.2 | Không lộ email | Nhập email chưa đăng ký | Cùng câu "Nếu email đã đăng ký..." như email đúng, không có email nào được gửi |
| 16.3 | Chống dò mã | Nhập sai mã 5 lần; dùng lại mã đã dùng; mã quá 15 phút; bấm gửi lại trong 60 giây; gọi quên mật khẩu quá 5 lần / 15 phút | Lần 1-4 báo số lần còn lại, lần 5 hủy mã; mã cũ / hết hạn bị từ chối; không gửi mã mới trong 60 giây; quá 5 lần bị chặn tạm |
| 16.4 | Xác nhận đặt lịch | Khách trả cọc VietQR hoặc CSKH xác nhận cọc tiền mặt | Email mã lịch, giờ, bác sĩ, hình thức (online: hướng dẫn vào phòng; tại phòng khám: địa chỉ) |
| 16.5 | Đã đổi lịch | CSKH dời lịch (có ghi chú) / khách tự đổi lịch | Email ghi lịch cũ (gạch) + lịch mới + ghi chú. Hủy lịch không gửi email (CSKH liên hệ trực tiếp) |
| 16.6 | Hoàn cọc | CSKH ghi "Đã chuyển khoản hoàn cọc" (lịch khám / tư vấn) | Email số tiền + mã giao dịch |
| 16.7 | Tư vấn chuyên gia | Xác nhận cọc → chuyên gia gửi kết quả; buổi chuyên gia không vào phòng | Email xác nhận lịch; email "đã có kết quả" (không chép nội dung); email xin lỗi + hoàn cọc |
| 16.8 | Đơn giao hàng | Đặt đơn COD / chuyển khoản xong; NVBH tạo vận đơn; hủy đơn; hoàn tiền | Email đặt hàng thành công, đang giao (mã GHN + link tra cứu), bị hủy (lý do, hoàn tiền nếu đã chuyển khoản), đã hoàn tiền. Đơn nhận tại quầy không gửi |
| 16.9 | Hoàn / trả hàng | NVBH duyệt / từ chối (lý do) / hoàn tiền | Email tương ứng |
| 16.10 | Nhắc lịch khám | Lịch đã xác nhận còn 24 giờ / 2 giờ (cron 10 phút) | 1 email mỗi mốc, không gửi trùng; lịch đặt sát giờ không nhắc; lịch online có hướng dẫn vào phòng |
| 16.11 | Nhắc tái khám / gói | Bác sĩ hẹn tái khám (3 ngày trước, 8h); gói còn buổi mà 14 ngày không đến (9h) | Có email; khách đã đặt lịch sắp tới thì không nhắc tái khám; gói nhắc tối đa 2 lần |
| 16.12 | Tắt nhắc lịch | Khách tắt ở **Hồ sơ → Email thông báo** | Email nhắc ghi "Không gửi - Khách tắt email nhắc lịch"; email giao dịch vẫn gửi |
| 16.13 | Lịch quá giờ chưa đến | Lịch tại phòng khám quá giờ hẹn 15 phút (`NO_SHOW_GRACE_MINUTES`), khách chưa được tiếp nhận | CSKH: chuông "Lịch khám quá giờ, khách chưa đến" + khung cam ở **Quản lý lịch hẹn** → **Mở lịch** → **Khách không đến**. Hệ thống **không tự** ghi không đến |
| 16.14 | Dọn mã OTP | Mã OTP hết hạn (cron 3h sáng) | Mã bị xóa khỏi tài khoản |
| 16.15 | Gửi lại email lỗi | Email lỗi trong **Lịch sử email** → **Gửi lại** | Gửi lại được; email mã OTP lỗi không gửi lại được (không lưu mã), khách yêu cầu mã mới |

## 17. Điểm GlowSkin và đổi hàng: các trường hợp đã vá

| # | Nhánh | Thao tác | Kết quả mong đợi |
|---|---|---|---|
| 17.1 | Cọc trả bằng điểm, phòng khám hủy | Khách đặt lịch trả cọc bằng điểm → CSKH hủy, bên yêu cầu **Phòng khám** | Hoàn ngay bằng điểm +10% (VD 500 → 550 điểm), không vào mục **Chờ hoàn cọc**; ghi chuyển khoản tiền mặt cho lịch này bị chặn (điểm không đổi ra tiền) |
| 17.2 | Tư vấn trả bằng điểm | Phòng khám hủy, hoặc chuyên gia không vào phòng | Tự hoàn điểm +10%, email "chuyên gia vắng" ghi số điểm hoàn |
| 17.3 | Email cộng điểm | Khách hủy đúng hạn; CSKH bấm **Hoàn bằng điểm** | Email "Bạn vừa nhận X Điểm GlowSkin" (số điểm, số dư, cách dùng) |
| 17.4 | Không đòi lại 2 lần | Đơn đã **đổi hàng xong** → khách gửi yêu cầu hoàn trả lần 2 | Bị chặn như đơn đã hoàn tiền / bị từ chối |
| 17.5 | Hàng khuyến mãi lỗi, còn hàng | NVBH chọn đổi sản phẩm khác / chuyển sang hoàn tiền | Bị chặn: còn hàng thì chỉ đổi đúng sản phẩm |
| 17.6 | Hàng khuyến mãi lỗi, hết hàng | Tồn kho sản phẩm = 0 → **Đạt - Đổi hàng** chọn sản phẩm tương đương; hoặc **Không còn hàng - Chuyển sang hoàn tiền** | Đổi được nếu tổng giá trị không vượt giá khách đã trả; khách không đồng ý thì chuyển hoàn tiền và ghi nhận hoàn theo giá đã trả |
| 17.7 | Đổi sang hàng rẻ hơn | Trong hộp đổi hàng chọn sản phẩm rẻ hơn | Hiện "Còn X đ có thể chọn thêm", bấm **+ Thêm sản phẩm bù** để bù đủ giá trị |

## 18. Điểm GlowSkin: mua mỹ phẩm, tự hủy đơn, hạn dùng, báo cáo

1 điểm = 100đ (`POINT_VALUE_VND`), mỗi lần cộng điểm có hạn 12 tháng (`POINT_EXPIRE_MONTHS`), trong `service-booking/.env`.

| # | Nhánh | Thao tác | Kết quả mong đợi |
|---|---|---|---|
| 18.1 | Giá theo điểm | Mở trang sản phẩm (cả sản phẩm đang giảm giá) | Dòng "Hoặc trả bằng X Điểm GlowSkin" tính theo **giá niêm yết** (không áp giá khuyến mãi) |
| 18.2 | Thanh toán bằng điểm | Giỏ hàng → Thanh toán → chọn **Điểm GlowSkin: X điểm** | X = (giá niêm yết × SL + phí ship) / 100 làm tròn lên; ô voucher bị khóa; đặt xong đơn "Đã thanh toán, chờ duyệt", trừ điểm, email ghi "Điểm GlowSkin (X điểm)" |
| 18.3 | Không đủ điểm | Số dư nhỏ hơn X | Lựa chọn bị mờ, ghi "Cần thêm ... điểm"; gọi thẳng API báo không đủ điểm, không tạo đơn |
| 18.4 | NVBH bán bằng điểm | Quản lý đơn hàng → Tạo đơn → chọn khách → **Điểm GlowSkin (cần / có)** | Đơn tại quầy hoàn thành ngay, trừ điểm; hóa đơn in ghi "Điểm GlowSkin (x điểm)" |
| 18.5 | Khách tự hủy (COD / chưa trả) | Đơn hàng mỹ phẩm → **Hủy đơn** khi đơn chưa giao GHN | Hủy ngay, hoàn kho, không phát sinh hoàn tiền |
| 18.6 | Khách tự hủy (đã chuyển khoản) | **Hủy đơn** → chọn **Hoàn X Điểm** hoặc **Hoàn tiền về tài khoản** (nhập ngân hàng) | Điểm: cộng ngay 1:1 (không +%), email "Bạn vừa nhận điểm". Tiền: đơn "Chờ hoàn tiền", NVBH thấy tài khoản khách đã nhập |
| 18.7 | Hủy đơn trả bằng điểm | Khách hoặc NVBH hủy | Tự hoàn lại đủ điểm; không có nút / không ghi được chuyển khoản tiền mặt |
| 18.8 | Đơn đã giao GHN | Đơn đang giao | Không có nút Hủy đơn (liên hệ CSKH) |
| 18.9 | Trả hàng đơn mua bằng điểm | Yêu cầu hoàn trả chọn **Hoàn điểm** (không cần tài khoản) → NVBH **Đạt - Hoàn điểm cho khách** | Cộng điểm theo giá trị hàng trả, không cần mã giao dịch |
| 18.10 | Đổi sang hàng rẻ hơn | Đổi hàng chọn sản phẩm rẻ hơn, không thêm sản phẩm bù | Phần chênh cộng thành điểm, email đổi hàng ghi số điểm |
| 18.11 | Hạn dùng | Khách có điểm cộng hơn 12 tháng | Bị trừ (dòng "Điểm hết hạn", cron 0h30 hoặc khi xem / tiêu điểm); điểm sắp hết hạn được dùng trước; Hồ sơ cảnh báo điểm hết hạn trong 30 ngày; email báo trước 30 ngày (cron 8h30) |
| 18.12 | Báo cáo điểm | Quản lý: Báo cáo → **Điểm GlowSkin**, chọn khoảng ngày | Điểm phát ra / đã dùng / hết hạn trong kỳ, **đang lưu hành** (quy ra tiền = khoản nợ khách), theo loại, đơn trả bằng điểm (khách, sản phẩm, điểm, kênh), sổ điểm chi tiết, xuất Excel. NVBH / CSKH không xem được |

## 19. Chatbot RAG và AI rà soát đơn có trích nguồn

Kho kiến thức nạp tự động khi service-ai-analysis khởi động và mỗi 30 phút (log `📚 [RAG] Nạp kho kiến thức`). Quản lý nạp lại ngay: `POST /api/ai/knowledge/reindex`.

| # | Nhánh | Thao tác | Kết quả mong đợi |
|---|---|---|---|
| 19.1 | Hỏi giá / chính sách | Chat AI: "Gói liệu trình trị mụn 6 buổi giá bao nhiêu?", "Hủy lịch trước 24 giờ thì sao?" | Trả đúng số liệu đang có trên web, cuối câu có [1], dưới tin nhắn có mục **Nguồn** bấm mở đúng trang |
| 19.2 | Ngoài phạm vi | Hỏi dịch vụ / sản phẩm / bác sĩ không có (vd "cấy tóc giá bao nhiêu?") | Nói chưa có thông tin, mời gọi hotline / gặp CSKH; không đưa ra giá |
| 19.3 | Dữ liệu đổi | Quản lý sửa giá một dịch vụ → gọi nạp lại (hoặc chờ 30 phút) → hỏi lại | Chatbot trả giá mới |
| 19.4 | Hỏi dữ liệu riêng khi chưa đăng nhập | "Mình còn bao nhiêu điểm?" | Mời đăng nhập, không trả số liệu |
| 19.5 | Xin phép trước khi xem | Đăng nhập → hỏi điểm / lịch hẹn / đơn hàng | Chatbot hỏi "...có đồng ý cho mình xem...?" với nút **Đồng ý cho xem / Không đồng ý**; chưa bấm thì không có số liệu |
| 19.6 | Đồng ý | Bấm **Đồng ý cho xem** | Chatbot trả lời đúng số liệu của chính khách, ghi "Dữ liệu tài khoản đã xem"; dưới khung chat hiện "Chatbot đang được xem: ... Thu hồi" |
| 19.7 | Từ chối / thu hồi | Bấm **Không đồng ý**, hoặc **Thu hồi** sau khi đã đồng ý | Không xem dữ liệu, có link tự xem trang tương ứng; hỏi lại thì chatbot xin phép lại |
| 19.8 | Hết phiên | Tải lại trang / đăng xuất rồi đăng nhập lại | Phiên chat mới, phải đồng ý lại (đồng ý chỉ có hiệu lực trong phiên, tối đa 60 phút) |
| 19.11 | Nút trả lời nhanh | Hỏi chatbot (vd "Kem trị mụn Megaduo giá bao nhiêu?", "Mình bị mụn viêm ở cằm nên làm gì?") | Dưới câu trả lời mới nhất có tối đa 3 nút: câu hỏi tiếp (bấm thì gửi như khách gõ), hoặc mở trang (Đặt lịch khám, Xem sản phẩm..., Gặp bộ phận CSKH). Khách chưa đăng nhập hỏi dữ liệu riêng có nút **Đăng nhập** |
| 19.12 | Không bấm nút mà tự gõ | Gõ câu gần giống nút ("ok cho mình đặt lịch khám") hoặc hỏi chuyện khác | Nút cũ ẩn ngay; chatbot vẫn hiểu theo ngữ cảnh và trả lời, có thể đưa nút mới |
| 19.13 | CSKH: gợi ý trả lời | CSKH đang chat với khách → bấm nút robot cạnh ô nhập | Hiện **Nháp AI** (đúng giá / chính sách, có Nguồn và lưu ý cho nhân viên); câu khách hỏi không có trong dữ liệu thì nháp hẹn kiểm tra lại, không bịa. **Dùng bản nháp** chỉ đưa vào ô nhập, nhân viên sửa rồi tự bấm gửi |
| 19.14 | Soạn quy tắc: kiểm tra tương tự | Quản lý / bác sĩ soạn quy tắc (vd Mang thai + hoạt chất mới Retinal, Chống chỉ định) → **Kiểm tra quy tắc tương tự (AI)** | Liệt kê quy tắc đang áp dụng gần giống, gắn nhãn Trùng / Mâu thuẫn / Liên quan kèm lý do (vd Mâu thuẫn với Mang thai + Retinol mức Thận trọng). AI lỗi thì vẫn hiện danh sách theo độ tương đồng |
| 19.15 | NVBH: gợi ý sản phẩm tại quầy | Quản lý đơn hàng → Tạo đơn mới → **Gợi ý sản phẩm theo nhu cầu (AI)** → nhập nhu cầu (vd "da dầu, mụn ẩn, cần sữa rửa mặt"), ngân sách, tình trạng khách → **Gợi ý** | Tối đa 3 sản phẩm còn hàng, không phải thuốc kê đơn, trong ngân sách, kèm lý do + cách dùng. Sản phẩm vướng **Chống chỉ định** với tình trạng đã chọn bị loại và ghi lý do; mức Thận trọng hiện cảnh báo. **Thêm vào đơn** điền vào dòng sản phẩm, đơn vẫn qua bước Sàng lọc an toàn như cũ |
| 19.16 | Hỏi quy trình (ô chat sổ tay) | Nhân viên bất kỳ, ở trang nào cũng có nút **Hỏi quy trình** góc phải dưới (CSKH: phía trên nút chat với khách) → bấm câu gợi ý theo vai trò hoặc tự gõ (vd "Khách chuyển khoản thừa tiền cọc thì làm gì?") | Trả lời theo từng bước, có **Nguồn** (mục sổ tay / chính sách) mở xem được; dưới câu trả lời có 2-3 nút câu hỏi tiếp theo, bấm thì gửi như tự gõ, tự gõ câu khác thì nút ẩn. Chỉ tra phần sổ tay **đúng vai trò** (NVBH không thấy mục lương của quản lý). Câu không có trong sổ tay thì nói chưa có hướng dẫn, mời hỏi quản lý. Khách gọi API bị từ chối. Nội dung sổ tay: `service-ai-analysis/knowledge/so-tay/*.md` |
| 19.17 | Hỏi quy trình theo chủ đề | Mở ô **Hỏi quy trình** → chọn một chủ đề (vd CSKH: **Đối soát tiền vào**) → bấm một câu hỏi thường gặp → sau câu trả lời bấm **Câu hỏi khác trong chủ đề** / **Chủ đề khác** | Mỗi vai trò có danh sách chủ đề riêng (CSKH 7, bác sĩ 4, KTV 3, NVBH 5, chuyên gia 1, quản lý 5, admin 2); chọn chủ đề hiện 3-5 câu hỏi thường gặp; trả lời có nguồn thuộc chủ đề và 1-3 câu hỏi tiếp theo (không lặp câu vừa hỏi). Không chọn chủ đề vẫn tự gõ hỏi được. Chủ đề, câu hỏi sửa ở `service-ai-analysis/knowledge/so-tay/chu-de.json` |
| 19.18 | Sổ y bạ đầy đủ | Bác sĩ chọn khách trong hàng chờ → **Tra cứu Sổ y bạ** | Có: lần khám sắp tới, sàng lọc an toàn, gói liệu trình (còn bao nhiêu buổi), dòng thời gian gồm lần khám (đơn kê kèm cách dùng, mục khách thực mua, lý do vẫn kê khi có cảnh báo, cảnh báo AI), buổi dịch vụ (ghi chú KTV), soi da, tư vấn chuyên gia, đơn mỹ phẩm + trả hàng (hồ sơ Bản thân). Bác sĩ chưa từng khám hồ sơ đó bị chặn |
| 19.19 | AI tóm tắt hồ sơ | Chưa tick đồng ý → nút bị khóa; CSKH / bác sĩ tick **Khách đồng ý cho AI tóm tắt hồ sơ khám** ở khung Sàng lọc an toàn (tab Lộ trình & Kê đơn) → mở Sổ y bạ → **Tóm tắt hồ sơ** → bấm một nguồn [dd/mm] | Tối đa 8 ý, mỗi ý có nguồn; bấm nguồn cuộn tới và tô sáng bản ghi. Mở lại khi hồ sơ không đổi thì dùng bản lưu tạm. Bỏ tick thì không tóm tắt được nữa. Dữ liệu gửi AI không có tên, SĐT, email, ngày sinh, ảnh |
| 19.9 | AI rà soát đơn có nguồn | Bác sĩ: khách "Đang mang thai", kê sản phẩm có Retinal / dịch vụ lăn kim → **Rà soát bằng AI** | Cảnh báo AI có khung **Quy tắc phòng khám** + nguồn y khoa (link); cảnh báo không dựa trên quy tắc ghi "AI nhận định theo thành phần / kiến thức chung" |
| 19.10 | Đánh giá trước / sau | `cd service-ai-analysis && node scripts/rag_eval.js` rồi `node scripts/safety_rag_eval.js` | Ghi kết quả vào `docs/DANH-GIA-CHATBOT-RAG.md` |

## 20. Nhập hàng theo lô, nhà cung cấp, kiểm kho tuần (sơ đồ 12, 13)

Trang **Nhập hàng & Kiểm kho** (quản lý) / **Kho mỹ phẩm** (NVBH). Email nhà cung cấp: khi demo để `MAIL_MODE=log` (email + PDF ghi vào `service-identity/mail-outbox`).

| # | Nhánh | Thao tác | Kết quả mong đợi |
|---|---|---|---|
| 20.1 | Lô tồn đầu kỳ | Khởi động commerce lần đầu sau khi cập nhật | Mỹ phẩm có tồn kho được gom vào lô `TON-DAU-KY` (NSX / HSD lấy theo dữ liệu cũ); lô đã hết hạn tách khỏi hàng bán, tồn kho bán = tổng lô còn hạn |
| 20.2 | Sản phẩm không sửa tồn kho | Kho & Sản phẩm → Sửa | Không còn ô Tồn kho, NSX, HSD; có Tồn tối thiểu. Gửi API sửa `stock_quantity` không có tác dụng |
| 20.3 | Lô đang bán | Kho & Sản phẩm | Cột **Lô đang bán** (lô hết hạn sớm nhất còn hàng, ghi "Bán web và tại quầy"); mở dòng xem tất cả lô (NSX, HSD, còn lại, giá nhập) |
| 20.4 | Khách không thấy lô | Web khách → chi tiết sản phẩm, API `/products/shop` | Không có số lô / NSX / HSD; chỉ "N tháng kể từ ngày sản xuất" |
| 20.5 | Nhà cung cấp | Tab Nhà cung cấp → thêm (email sai / đúng); NVBH thử thêm | Email sai bị chặn; NVBH không thêm được |
| 20.6 | NVBH đề xuất | NVBH → Đề xuất nhập → chọn mỹ phẩm; thử chọn vật tư (API) | Đề xuất chờ duyệt; vật tư bị từ chối "NVBH chỉ đề xuất nhập mỹ phẩm" |
| 20.7 | Quản lý tự duyệt | Quản lý tạo đề xuất rồi tự bấm Duyệt: không ghi lý do / ghi lý do ≥ 10 ký tự | Không lý do: bị chặn; có lý do: duyệt được, đề xuất gắn nhãn "Quản lý tự đề xuất & duyệt". Đề xuất của NVBH / hệ thống duyệt bình thường |
| 20.8 | Tự đề xuất | Đặt tồn tối thiểu 5 cho 1 mỹ phẩm còn 6 → bán 1 | Có đề xuất "Tự động: ... (sau đơn #...)", người đề xuất "Hệ thống" |
| 20.9 | Đặt hàng | Đề xuất đã duyệt → Đặt hàng → chọn NCC, đơn giá, ngày giao | Đơn `PO-ddmmyy-nnn` "Đã gửi, chờ hàng", email PO_SENT kèm PDF; tải PDF được; không tạo đơn 2 lần cho 1 đề xuất |
| 20.10 | Hủy đơn đặt hàng | Đơn chưa nhận hàng → Hủy (ghi lý do) | Email báo hủy cho NCC; đề xuất quay về "Đã duyệt, chưa đặt hàng" |
| 20.11 | Nhận hàng khớp | NVBH → Nhận hàng → đếm đủ, nhập lô, NSX, HSD | Biên bản "Khớp, đã nhập kho"; lô mới có NSX / HSD / NCC / giá nhập; đơn "Đã nhận xong"; email xác nhận gửi NCC |
| 20.12 | Lô hết hạn | Nhập HSD đã qua | Bị chặn, không nhận hàng |
| 20.13 | Hàng lỗi thiếu ảnh | Chọn tình trạng Móp / vỡ, không chụp ảnh | Bị chặn "chụp ảnh sản phẩm lỗi" |
| 20.14 | Nhận hàng có lệch | 2 sản phẩm: A khớp, B giao thiếu 3 + 1 hộp móp (có ảnh, ghi chú) | A nhập kho ngay; B chưa nhập; biên bản "Chờ quản lý kiểm tra"; chuông + email RECEIPT_REVIEW cho quản lý; đơn không nhận tiếp được tới khi quản lý xử lý |
| 20.15 | Quản lý kiểm tra | Tab Biên bản → Kiểm tra: không tick "đã kiểm tra thực tế" / tick, nhận 6, trả 1, giao bù 4 | Không tick bị chặn; tick: nhập kho 6, email PO_ISSUE cho NCC (trả 1, giao bù 4), đơn "Nhận một phần, chờ giao bù" |
| 20.16 | NVBH không duyệt | NVBH gọi API duyệt biên bản / phiếu kiểm kho | 403 |
| 20.17 | Giao bù | NCC giao 4 → NVBH nhận | Biên bản khớp, đơn hoàn tất |
| 20.18 | Bán theo lô | Bán tại quầy / web 2 sản phẩm có nhiều lô | Xuất lô HSD sớm nhất; dòng đơn ghi lô đã xuất |
| 20.19 | Hủy đơn trả đúng lô | NVBH tạo đơn giao hàng 3 sản phẩm → hủy | Tồn kho và số còn lại của đúng lô đó trở về như trước |
| 20.20 | Kiểm kho mù | NVBH → Kiểm kho tuần → Bắt đầu | Không có cột số hệ thống; phải nhập đủ các lô (nhiều người đếm chung, lưu nháp: mục 25) |
| 20.21 | Kiểm kho lệch 1 | Đếm 1 lô thiếu 1 | Phiếu "Lệch, chờ quản lý"; chuông + email STOCK_COUNT_REVIEW; NVBH xem lại phiếu không thấy số hệ thống |
| 20.21b | Quản lý mở phiếu lệch | Quản lý → Kiểm kho → bấm mở phiếu | Dòng lệch / lỗi / ngoài danh sách nền đỏ, số đếm đỏ đậm, cột Lệch (vd -1), cột Người đếm; hộp Đếm lại & chốt cũng tô đỏ + cột Lệch |
| 20.22 | Quản lý chốt kiểm kho | Đếm lại & chốt: nhập số chốt, ghi nguyên nhân, tick | Lô và tồn kho điều chỉnh theo chênh lệch, có phiếu điều chỉnh "Kiểm kho KK-..." |
| 20.23 | Kiểm kho khớp | Đếm đúng tất cả | Phiếu tự hoàn tất "Khớp hệ thống" |
| 20.24 | Hàng hết hạn | Lô mỹ phẩm qua HSD | Tự ngừng bán (trừ tồn bán); tab Lô đến hạn / hết hạn → Hủy hàng (ghi lý do) => lô về 0, có phiếu điều chỉnh |
| 20.25 | Chuông việc | NVBH / quản lý mở chuông | NVBH: Đơn đặt hàng chờ nhận hàng, Kiểm kho tuần này; quản lý: đề xuất chờ duyệt / chờ đặt hàng, biên bản / kiểm kho cần kiểm tra, lô hết hạn chờ hủy |

## 21. Đăng nhập, đăng ký, quên mật khẩu

| # | Nhánh | Thao tác | Kết quả mong đợi |
|---|---|---|---|
| 21.1 | Đăng ký thiếu họ tên | Trang Đăng ký, bỏ trống họ tên | Báo "Vui lòng nhập đủ email, mật khẩu và họ tên" |
| 21.2 | Đăng ký hợp lệ | Nhập email mới, mật khẩu, họ tên, SĐT | Tạo tài khoản khách hàng đang hoạt động; mật khẩu lưu dạng băm bcrypt |
| 21.3 | Email đã dùng | Đăng ký lại bằng email vừa tạo | Báo "Email này đã được sử dụng" |
| 21.4 | Đăng nhập đúng | Nhập đúng email, mật khẩu | Vào được, nhận token theo vai trò |
| 21.5 | Sai mật khẩu / email không tồn tại | Nhập sai mật khẩu; nhập email chưa đăng ký | Cùng một thông báo "Email hoặc mật khẩu không chính xác" (không lộ email nào có tài khoản) |
| 21.6 | Thiếu mật khẩu | Bỏ trống mật khẩu | Báo nhập đủ email và mật khẩu |
| 21.7 | Tài khoản bị khóa | Quản trị viên khóa tài khoản rồi đăng nhập | Báo "Tài khoản đã bị khóa hoặc ngừng hoạt động" |
| 21.8 | Sai quá nhiều lần | Đăng nhập sai liên tục hơn 10 lần | Bị chặn 15 phút |
| 21.9 | Quên mật khẩu: email sai định dạng | Nhập "abc" | Báo email không hợp lệ |
| 21.10 | Quên mật khẩu: không dò được email | Nhập email có và không có tài khoản | Cùng một câu trả lời; chỉ email có tài khoản nhận mã 6 số (hạn 15 phút); DB chỉ lưu HMAC của mã |
| 21.11 | Gửi lại mã sớm | Bấm gửi lại trong 60 giây | Không sinh mã mới |
| 21.12 | Nhập mã sai | Nhập mã sai; nhập mã không đủ 6 số; mật khẩu mới dưới 6 ký tự | Báo lỗi, ghi số lần còn lại; sai 5 lần thì mã bị hủy |
| 21.13 | Đặt lại mật khẩu | Nhập đúng mã và mật khẩu mới | Đổi được; đăng nhập bằng mật khẩu mới, mật khẩu cũ hết dùng; mã không dùng lại được; email báo mật khẩu vừa đổi |

## 22. Hoàn / trả hàng: hoàn nhiều lần, kiểm tra hàng, CSKH hoàn tiền, hàng lỗi, báo cáo

| # | Nhánh | Thao tác | Kết quả mong đợi |
|---|---|---|---|
| 22.1 | Hoàn nhiều lần | Đơn 350.000đ + ship 44.000đ: hoàn lần 1 chọn đổi hàng (móp vỡ) → giao hàng đổi → khách trả lại đơn đổi, chọn hoàn tiền | Yêu cầu lần 2 ghi "Lần 2", số tiền hoàn 394.000đ (tiền hàng 350.000đ + ship ban đầu 44.000đ), không còn 0đ |
| 22.2 | Chưa kiểm tra hàng | Kho đã nhận → bấm Đổi hàng / Chốt hoàn tiền khi chưa Kiểm tra hàng | Bị chặn "Hãy Kiểm tra hàng" |
| 22.3 | Kiểm tra thiếu ảnh / nhận xét | Kiểm tra hàng không chụp ảnh hoặc nhận xét dưới 10 ký tự | Không lưu được |
| 22.4 | Hàng lỗi không nhập kho | Kiểm tra hàng: Đạt, bỏ chọn Nhập lại kho | "Chờ quản lý kiểm tra"; chuông quản lý "Hàng khách trả cần kiểm tra" |
| 22.5 | Quản lý kiểm tra | NVBH thử duyệt kết quả của mình; quản lý không tick "đã kiểm tra thực tế" / tick rồi chọn Đạt | NVBH bị chặn; không tick bị chặn; Đạt thì yêu cầu về NVBH đổi hàng / chốt hoàn tiền |
| 22.6 | Hoàn lần 2 luôn qua quản lý | Kiểm tra hàng của yêu cầu lần 2 (kể cả chọn nhập lại kho) | "Chờ quản lý kiểm tra" với lý do "Hoàn lần 2 trở đi" |
| 22.7 | CSKH chuyển khoản hoàn | NVBH chốt hoàn tiền → NVBH thử ghi mã giao dịch (API) → CSKH tab Hoàn tiền hàng trả → Đã chuyển khoản (mã < 4 ký tự / hợp lệ) | NVBH bị chặn; mã ngắn bị chặn; hợp lệ thì "Đã hoàn tiền", khoản hoàn đúng số tiền vào Hoàn tiền chờ xác minh; email khách "đang hoàn tiền" và "đã hoàn tiền" |
| 22.8 | Phí ship | Tạo đơn GHN lấy hàng; giao đơn hàng đổi | Lưu phí GHN shop trả (hiện ở chi tiết yêu cầu và báo cáo); khách không trả phí |
| 22.9 | Không đạt → gửi trả khách | Quản lý chốt Không đạt → NVBH Gửi trả qua GHN → Khách đã nhận lại hàng | Vận đơn GHN người nhận trả phí, email khách có mã vận đơn và phí; trạng thái trả hàng "Khách đã nhận lại" |
| 22.10 | Không đạt → khách đến lấy, quá hạn | NVBH chọn Khách đến lấy; quản lý thử hủy khi chưa quá hạn; quá 30 ngày → hủy | Chưa quá hạn bị chặn; quá hạn thì hủy được, ghi "Quá hạn, đã hủy" |
| 22.11 | Hàng lỗi chờ xử lý | Quản lý → Hàng khách trả → tab Hàng lỗi chờ xử lý → Xử lý (Trả nhà cung cấp / Hủy hàng, ghi chú) | Hiện lô, nhà cung cấp, giá nhập của hàng lỗi; xử lý xong thì rời danh sách; NVBH không xem được |
| 22.12 | Báo cáo hoàn / trả hàng | Báo cáo → Hoàn / trả hàng, chọn khoảng ngày, xem các tab, Xuất Excel | Từng yêu cầu: lý do, hàng trả, lô / nhà cung cấp, hàng thay thế, tiền hoàn, ship lấy hàng, ship giao đổi, giá vốn hàng lỗi, chi phí phát sinh; theo lý do / sản phẩm (tỷ lệ lỗi) / nhà cung cấp; NVBH không xem được |
| 22.13 | Yêu cầu mở đã tính sai | Có yêu cầu hoàn đơn đổi đang mở với 0đ → khởi động lại service-commerce | Log "Tính lại tiền hoàn cho N yêu cầu"; số tiền đúng theo đơn gốc |

## 23. Thu tiền sau khám: chuyển khoản, mua thêm sản phẩm, in chứng từ

| # | Nhánh | Thao tác | Kết quả mong đợi |
|---|---|---|---|
| 23.1 | Chuyển khoản: lập bill chờ | Thu tiền khách → chọn Chuyển khoản → Lập bill & hiện mã chuyển khoản | Hiện mã VietQR đúng số tiền, nội dung "HD xxxxxx"; bill chưa chốt (chưa tạo buổi dịch vụ, đơn mỹ phẩm) |
| 23.2 | Tiền về đúng mã, đủ tiền | Giả lập SePay báo tiền vào nội dung HD xxxxxx, đúng số tiền | Bill tự chốt, màn hình CSKH hiện hộp In phiếu thanh toán; Đối soát ghi "Thu sau khám" đã khớp |
| 23.3 | Chuyển thiếu rồi chuyển thêm | Lần 1 nội dung HD, thiếu 1.000đ; lần 2 sai nội dung 1.000đ → CSKH "Khách chuyển sai nội dung: chọn giao dịch", chọn 1 khoản / cả 2 khoản | 1 khoản không đủ: bị chặn; đủ 2 khoản: bill chốt, 2 giao dịch thành đã khớp |
| 23.4 | Ngân hàng chưa báo | CSKH "Ngân hàng chưa báo: xác nhận tay" (mã < 4 ký tự / hợp lệ) | Mã ngắn bị chặn; hợp lệ: bill chốt, khoản thu vào Đối soát → Thu chuyển khoản xác nhận tay "Chờ đối chiếu" |
| 23.5 | Quản lý đối chiếu | CSKH thử đối chiếu (API); quản lý ghi chú ngắn / đầy đủ → Khớp hoặc Sai lệch | CSKH bị chặn; ghi chú ngắn bị chặn; quản lý lưu được kết quả |
| 23.6 | Xác nhận tay rồi ngân hàng mới báo | Sau 23.4, giả lập SePay báo đúng nội dung và số tiền | Khoản tự chuyển "Đã đối chiếu" (ngân hàng đã báo khớp) |
| 23.7 | Bỏ bill chờ | Bỏ bill chờ → thu tiền mặt | Chốt bằng tiền mặt bình thường |
| 23.8 | Thuốc kê đơn | Mở ô chọn mỹ phẩm; thử thêm thuốc kê đơn bác sĩ không kê (API) | Ô chọn không có thuốc kê đơn bác sĩ chưa kê; API báo "chỉ bán khi bác sĩ kê" |
| 23.9 | Sàng lọc mục thêm ngoài đơn | Thêm mỹ phẩm ngoài đơn cho khách chưa sàng lọc hôm nay; sau đó có lưu ý Thận trọng | Hiện khung sàng lọc, nút chốt khóa tới khi Xác nhận đã hỏi khách; Thận trọng phải tick đã tư vấn; Chống chỉ định không chốt được |
| 23.10 | In chứng từ cũ | Hồ sơ khách hàng → chọn hồ sơ → Phiếu thanh toán / Đơn thuốc / Phiếu kết quả khám | In đúng lần khám; phiếu kết quả có chẩn đoán, hướng điều trị, đơn kê, hẹn tái khám, chữ ký bác sĩ |
| 23.11 | In toàn bộ hồ sơ | Bấm In toàn bộ hồ sơ (chưa tick / tick khách yêu cầu); KTV thử gọi API | Chưa tick không in được; tick: in tất cả lần khám; KTV bị chặn; mỗi lần in ghi người in, thời gian |
| 23.12 | Báo cáo thu theo nhân viên | Báo cáo doanh thu → bảng Tiền thu sau khám theo nhân viên | Tách tiền mặt, CK ngân hàng đã khớp, CK xác nhận tay đã đối chiếu / chờ / sai lệch |

## 24. Ảnh soi da đúng ô (Chính diện / Má trái / Má phải)

Ngưỡng đo trên 203 ảnh bộ test: `node scripts/face_pose_calibrate.js --sheet` trong service-ai-analysis (ghép ảnh theo nhóm vào `.cache/pose_*.jpg`).

| # | Nhánh | Thao tác | Kết quả mong đợi |
|---|---|---|---|
| 24.1 | Ảnh đúng ô | Sàng lọc da AI: ô Chính diện ảnh nhìn thẳng, ô Má trái / Má phải ảnh quay sang hai phía | Không có gợi ý dưới ảnh; bấm phân tích chạy bình thường |
| 24.2 | Ô má nhưng nhìn thẳng | Đặt ảnh nhìn thẳng vào ô Má trái | Dưới ảnh hiện "Ảnh Má trái đang nhìn thẳng, giống ảnh Chính diện..." |
| 24.3 | Ô chính diện nhưng quay nghiêng / chụp cận | Đặt ảnh quay nghiêng, rồi ảnh chụp cận một vùng da vào ô Chính diện | Gợi ý "đang quay nghiêng" / "chưa thấy cả khuôn mặt" |
| 24.4 | Ảnh cận ở ô má | Đặt ảnh chụp cận má (không thấy cả mặt) vào ô Má trái | Không cảnh báo (ảnh cận da hợp lệ) |
| 24.5 | Hai ảnh má cùng một bên | Chụp cùng một bên má cho cả ô Má trái và Má phải → Phân tích | Hộp hỏi "cùng một bên mặt", lượt CHƯA bị trừ; Hủy để chụp lại, OK để vẫn phân tích |
| 24.6 | Vẫn phân tích | Ở 24.3 / 24.5 bấm OK | Phân tích chạy, lưu hướng mặt đo được của từng ảnh trong lượt soi |
| 24.7 | Nhân viên chụp tại quầy | CSKH / bác sĩ soi da hộ khách bằng ảnh chụp cận | Không kiểm tra đúng ô, không chặn |

## 25. Kiểm kho nhiều người đếm chung, lưu nháp, kiểm vật tư tháng

Cần 2 tài khoản NVBH (A, B) mở 2 trình duyệt; kiểm vật tư cần tài khoản KTV. Phiếu nháp lưu trên server (bảng `StockCountDrafts`), mỗi loại + kỳ 1 nháp.

| # | Nhánh | Thao tác | Kết quả mong đợi |
|---|---|---|---|
| 25.1 | Tự lưu nháp | A → Kiểm kho tuần → Bắt đầu, nhập số 1 lô | Tiêu đề hộp đếm "Đang lưu…" rồi "Đã lưu lúc HH:mm:ss" |
| 25.2 | Đóng / tải lại / đổi máy | A đóng hộp, tải lại trang (hoặc đăng nhập máy khác) → Tiếp tục kiểm kho | Nút ghi "Tiếp tục kiểm kho (đã đếm 1/y lô, 1 người)"; số A đã nhập còn nguyên, có nút Nhả lô |
| 25.3 | Màn hình người khác tự cập nhật | B đang mở hộp đếm; A nhập số 1 lô | Không cần tải lại, dòng đó ở màn hình B hiện "Đã đếm bởi A HH:mm", không có ô nhập, không thấy số; đầu phiếu "Đã đếm 1/y lô • Người đếm: A (1 lô)" |
| 25.4 | Khóa lô | B gọi API sửa / nhả lô A đã đếm | Sửa: 409 "Lô này A đã đếm. Nhờ người đó sửa hoặc nhả lô"; nhả: 403 |
| 25.5 | Chia nhau đếm | A đếm nửa đầu, B đếm nửa sau cùng lúc | Không mất dòng của nhau; tiến độ ghi đủ, Người đếm: A (n lô), B (m lô) |
| 25.6 | Nhả lô | A bấm Nhả lô | Màn hình B mở khóa dòng đó, B đếm được |
| 25.7 | Quản lý nhả hộ | Quản lý mở hộp đếm, dòng của A → Nhả hộ | Lô trống, người khác đếm được; dòng hàng ngoài danh sách của A: Xóa hộ |
| 25.8 | Hàng ngoài danh sách | A thêm dòng; B xem / sửa | B chỉ thấy "<sản phẩm>: do A thêm"; B sửa qua API bị 409 |
| 25.9 | Gửi khi còn thiếu | Còn lô chưa ai đếm → Gửi phiếu kiểm kho | Báo "Còn x lô chưa ai đếm (vd ...)", không gửi |
| 25.10 | Gửi phiếu chung | Đủ lô → B bấm Gửi | Phiếu ghi Người đếm: A, B; mở phiếu có cột Người đếm từng lô; nháp chung bị xóa (nút về "Bắt đầu kiểm kho") |
| 25.11 | Người đã đếm không chốt | Quản lý Q đếm giúp 1 lô, phiếu lệch → Q bấm Đếm lại & chốt | 403 "Người đã đếm không tự duyệt phiếu kiểm kho này"; chuông của Q không báo phiếu đó; quản lý / admin khác chốt được |
| 25.12 | Phân quyền theo loại | NVBH mở nháp / phiếu vật tư; KTV mở kiểm mỹ phẩm | 403 "Bạn không phụ trách kiểm loại hàng này" |
| 25.13 | KTV kiểm vật tư | KTV → menu Chuyên môn → Kiểm vật tư → Bắt đầu kiểm vật tư | Trang chỉ có phần kiểm (không có tab tồn kho / định mức); kỳ theo tháng (vd 2026-12); mỗi lô có đơn vị tính, lô cũ hiện "Tồn đầu kỳ"; không có số hệ thống |
| 25.14 | Kiểm vật tư lệch | KTV đếm 1 lô thiếu 5 → Gửi | Phiếu KV-... "Lệch, chờ quản lý"; chuông KTV hết "Kiểm vật tư tháng này"; chuông quản lý "Kiểm vật tư lệch cần kiểm tra" |
| 25.15 | Hao hụt so với định mức | Quản lý → Vật tư & Định mức → Kiểm vật tư tháng → mở phiếu | Bảng Hao hụt: đã xuất theo buổi từ lần kiểm trước, thiếu so với hệ thống, tỷ lệ; trên 5% tô đỏ; KTV không thấy bảng này |
| 25.16 | Chốt kiểm vật tư | Đếm lại & chốt (số chốt, nguyên nhân, tick) | Lô và tồn vật tư điều chỉnh, phiếu điều chỉnh "Kiểm kho KV-..."; KTV gọi API chốt bị 403 |

## Ghi lại kết quả

| Sơ đồ | Số ca | Đạt | Không đạt | Ghi chú |
|---|---|---|---|---|
| 01 Đặt lịch khám | 9 | | | |
| 02 Hủy, đổi lịch | 6 | | | |
| 03 Tiếp nhận và khám | 12 | | | |
| 04 Tư vấn chuyên gia | 8 | | | |
| 05 Mua mỹ phẩm | 9 | | | |
| 06 Hủy đơn | 6 | | | |
| 07 Hoàn trả | 8 | | | |
| 08 Chấm công | 7 | | | |
| 09 Tính lương | 7 | | | |
| 10 Vật tư, nhập kho | 6 | | | |
