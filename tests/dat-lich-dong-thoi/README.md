# Bộ test đặt lịch đồng thời

Kiểm tra quy tắc **một bác sĩ, một ngày, một giờ chỉ có một lịch** khi nhiều khách bấm đặt cùng lúc. Các bài test cũng đo xem hệ thống chịu được bao nhiêu yêu cầu, khóa giữ trong bao lâu, và hệ thống xử lý thế nào khi khóa bị giữ bất thường.

Cơ chế được kiểm tra nằm trong `service-booking/controllers/appointment.controller.js`:

| Lớp | Ở đâu | Việc |
|---|---|---|
| 1. Khóa | `lockDoctor` (dòng ~230) | `SELECT pg_advisory_xact_lock(hashtext('<bác sĩ>:<ngày>'))`: xin khóa theo **bác sĩ + ngày**. Chờ khóa tối đa **5 giây** (`SET LOCAL lock_timeout`); quá thời gian thì trả **503** `SLOT_BUSY` "đang được cập nhật, vui lòng thử lại". |
| 2. Kiểm tra | `validateAppointmentSlot` (dòng ~374) | Trong lúc giữ khóa: đếm lịch cùng bác sĩ + ngày + **giờ**, nếu đã có thì trả **409** |
| 3. Ghi | `createAppointment` (dòng ~423, khóa ở ~474) | `sequelize.transaction(...)`: xin khóa, kiểm tra lại, tạo lịch, commit (commit xong thì khóa tự nhả) |
| 4. Lớp chặn cuối trong CSDL | `devops/sql/lich-kham-khong-trung-gio.sql` | Unique index `appointments_slot_uq` trên (bác sĩ, ngày, giờ), chỉ tính lịch còn hiệu lực: khác CANCELLED / NO_SHOW, không phải walk-in. Đường ghi nào quên khóa thì CSDL vẫn từ chối; code (`walkInFail`) đổi lỗi này thành 409. |

## Điều kiện để chạy

1. Docker Desktop đang chạy và có các container `o2o_db_identity`, `o2o_db_booking`, `o2o_db_commerce`.
2. Đã chạy `npm install` trong `service-identity`, `service-booking`, `service-commerce`, `api-gateway`.
3. Cổng **5000–5003** đang trống. Hệ thống thật ở cổng 3000/3001/4000–4005 **vẫn chạy bình thường**, bộ test không đụng tới.

## Cách chạy (PowerShell, tại thư mục gốc dự án)

```powershell
node tests/dat-lich-dong-thoi/chay.js              # chạy cả 6 test (khoảng 3 phút)
node tests/dat-lich-dong-thoi/chay.js dong-thoi    # chỉ test 1
node tests/dat-lich-dong-thoi/chay.js doi-chung    # chỉ test 2
node tests/dat-lich-dong-thoi/chay.js tai          # chỉ test 3
node tests/dat-lich-dong-thoi/chay.js do-khoa      # chỉ test 4
node tests/dat-lich-dong-thoi/chay.js khoa-tay     # chỉ test 5
node tests/dat-lich-dong-thoi/chay.js kham-thay    # chỉ test 6 (chạy trước 17:00, xem ghi chú bên dưới)
node tests/dat-lich-dong-thoi/chay.js dong-thoi --giu   # giữ lại CSDL *_e2e để mở pgAdmin xem
```

Nếu dùng `--giu` thì nhớ xóa các CSDL bản sao sau khi xem xong:

```powershell
docker exec o2o_db_identity psql -U postgres -c "DROP DATABASE IF EXISTS identity_e2e"
docker exec o2o_db_booking  psql -U postgres -c "DROP DATABASE IF EXISTS booking_e2e"
docker exec o2o_db_commerce psql -U postgres -c "DROP DATABASE IF EXISTS commerce_e2e"
```

Lệnh trả mã thoát `0` nếu mọi kiểm tra đạt và `1` nếu có kiểm tra lỗi. Bấm Ctrl+C giữa chừng thì test vẫn tắt service và xóa CSDL bản sao.

## Trình tự `chay.js`

1. **Kiểm tra môi trường:** container CSDL có chạy không, cổng 500x có trống không, đã có `node_modules` chưa.
2. **Sao chép CSDL:** `identity_db`, `booking_db`, `commerce_db` được sao sang `*_e2e` bằng `pg_dump | psql` chạy trong container. CSDL thật **chỉ bị đọc**. Sau đó áp `devops/sql/lich-kham-khong-trung-gio.sql` lên `booking_e2e`, để bản sao luôn có unique index kể cả khi CSDL thật chưa chạy script.
3. **Bật service test:**
   - identity 5001, booking 5002, commerce 5003, gateway 5000. Các service dùng `DB_NAME=*_e2e` và nạp kèm `lib/preload-e2e.js`.
   - `preload-e2e.js` dời mọi cổng 4000–4005 sang 5000–5005 và **chặn mọi kết nối ra Internet** (Gemini, Cloudinary, email, SePay…).
   - Email chạy ở chế độ `MAIL_MODE=log`, chỉ ghi ra log, không gửi.
4. **Chạy test:**
   - Khách test là khách thật trong bản sao. Mật khẩu của họ được đặt thành `E2eTest123!` **trên bản sao**.
   - Ngày test được chọn từ 30 ngày tới trở đi, là ngày bác sĩ chưa có lịch. Test tự thêm ca sáng và chiều cho bác sĩ vào ngày đó.
5. **Dọn dẹp:** tắt service, xóa `*_e2e`.

## Các bài test

| File | Làm gì | Kỳ vọng |
|---|---|---|
| `1-dong-thoi.js` | **A.** 10 vòng, mỗi vòng 20 khách khác nhau gửi **cùng lúc** yêu cầu đặt cùng bác sĩ, ngày, giờ, qua API thật (gateway, booking, identity). **B.** 10 người đặt 09:00 và 10 người đặt 10:00 cùng lúc. | A: mỗi vòng có 1 yêu cầu 201, 19 yêu cầu 409 "Giờ này vừa có người đặt", CSDL có đúng 1 lịch. B: 2 lịch (khóa theo ngày không chặn nhầm người đặt giờ khác). |
| `2-doi-chung-khong-khoa.js` | Chạy cùng logic "kiểm tra giờ trống rồi tạo lịch" trong transaction, ghi thẳng vào `booking_e2e`. 20 yêu cầu mỗi vòng, 5 vòng cho mỗi cách: **(1) không khóa, không index** (tạm bỏ index trên bản sao), **(2) không khóa, có index**, **(3) có khóa và index** như code thật. | (1) **Trùng lịch** (5 lịch/giờ, đúng bằng số kết nối của pool), tức là tái hiện lỗi gốc. (2) Vẫn 1 lịch: CSDL chặn bằng lỗi trùng index. (3) 1 lịch, 19 yêu cầu bị code từ chối êm (409) trước khi chạm tới index. |
| `3-tai.js` | **Tệ nhất:** 20/50/100/200 yêu cầu cùng một giờ (tất cả xếp hàng chờ một khóa). **Rải:** 50/100/200 yêu cầu trên 16 khung giờ ở nhiều ngày. Có thể đổi mức tải bằng biến `TAI_MUC`, ví dụ `$env:TAI_MUC="20,500"`. | Không treo, không lỗi lạ, không có khung giờ nào bị trùng. |
| `5-khoa-tay.js` | Một phiên psql riêng giữ `pg_advisory_lock` (khóa theo phiên, không tự nhả) trên khóa bác sĩ + ngày, giống người khóa tay trong pgAdmin rồi quên nhả. **1.** Đặt vào ngày bị khóa, cùng lúc đặt ngày khác. **2.** 6 người đặt ngày bị khóa (nhiều hơn 5 kết nối của pool), thêm 1 người đặt ngày khác. **3.** Đếm kết nối còn chờ khóa. **4.** Nhả khóa rồi đặt lại. | 1. Ngày bị khóa: 503 `SLOT_BUSY` sau khoảng 5 giây; ngày khác: 201 ngay. 2. Cả 6 người nhận 503; người đặt ngày khác vẫn được 201, chỉ chờ vài giây chứ không treo 60 giây. 3. Không còn kết nối nào chờ. 4. Đặt được ngay, CSDL có 1 lịch. |
| `6-kham-thay-lich.js` | Khám hôm nay tại quầy **thay cho lịch đã hẹn ngày sau** (cọc chuyển sang khi bác sĩ bấm Hoàn tất khám). Khách là khách chưa từng khám (phí khám 100.000đ); cọc đặt lịch được giả lập bằng SQL trên bản sao. **A.** Cọc 50k: CSKH thấy lịch, tạo lượt tại quầy; trong lúc lượt còn mở thì khách tự hủy, tự đổi giờ, CSKH dời / sửa / hủy lịch cũ; bác sĩ bắt đầu rồi trả về hàng chờ; CSKH dời ngày / giờ hoặc ghi không đến cho chính lượt tại quầy (chỉ được đổi bác sĩ); bấm Hoàn tất 2 lần cùng lúc rồi thêm lần nữa; khách khác đặt lại giờ cũ; chốt bill; email. **B.** Lịch online đã trả 100k. **C.** Khách bỏ về (cả khi bác sĩ đã bắt đầu rồi trả về hàng chờ). **D.** Lịch đã hủy trước, lịch của hồ sơ khác. **E1/E2.** Khách hủy / đổi giờ đúng lúc CSKH tạo lượt (lệch nhau 0–400 ms, 5 vòng mỗi loại). **E3.** CSKH bấm dời lịch cũ liên tục đúng lúc bác sĩ hoàn tất khám. **F.** Báo cáo doanh thu hôm nay. | A: mọi thao tác lên lịch cũ bị 409 `RESERVED_FOR_WALK_IN`; trả về hàng chờ chưa chuyển cọc; Hoàn tất đúng 1 lần, lịch cũ hủy với 1 bản ghi `TRANSFERRED`; giờ cũ đặt lại được; còn phải thu 50.000đ; có email `APPOINTMENT_TRANSFERRED`. B: còn phải thu 0đ. C: lịch cũ còn nguyên, sau đó khách tự hủy được bình thường. D: 400. E: không bao giờ cả 2 bên cùng thành công (đổi giờ chỉ được nếu xong **trước** khi lịch bị giữ); lịch đã chuyển cọc không bị dời thành còn hiệu lực. F: phí khám tăng đúng 2 × 100.000đ, "mất cọc" không tăng. |
| `4-do-thoi-gian-khoa.js` | Đo từng mốc của khóa bằng `lib/preload-dong-ho-khoa.js` gắn vào booking: **xin** khóa, **được** khóa, **gửi nhả** (gửi COMMIT/ROLLBACK), **nhả** xong. Kịch bản 1: X đặt 9h và Y đặt 10h cùng lúc (3 lần). Kịch bản 2: 20 người cùng giờ. | 1 khóa chung. Người sau chỉ được khóa **sau khi** người trước gửi COMMIT/ROLLBACK, nên không có hai người giữ khóa cùng lúc. |

Ghi chú test 6: CSKH chỉ tiếp nhận khách tại quầy khi hôm nay còn ca khám chưa kết thúc (ca chiều hết lúc 17:00), nên chạy test 6 sau 17:00 sẽ báo "Hôm nay đã hết giờ khám". Bản sao cần ít nhất 8 khách chưa từng khám.

Kết quả chi tiết được ghi ra `ket-qua/*.json`. Log của các service nằm ở `ket-qua/logs/*.log`. Các lời gọi nội bộ giữa service bị lỗi được ghi ở `ket-qua/logs/goi-noi-bo-loi.jsonl`; lỗi `media 504` trong file này là bình thường vì bộ test không bật service media. Thư mục `ket-qua/` không được commit.

## Kết quả đo mẫu (máy phát triển, 18/12/2026)

**Đồng thời:** 10/10 vòng mỗi vòng 1 lịch, 19 yêu cầu bị 409, mỗi vòng xong trong 0,25–0,5 giây. Kịch bản B tạo được 2 lịch.

**Đối chứng:** không khóa, không index thì 5/5 vòng bị trùng 5 lịch. Không khóa nhưng có index thì 5/5 vòng đúng 1 lịch (4 yêu cầu bị CSDL chặn, 15 bị code từ chối). Có khóa và index thì 5/5 vòng đúng 1 lịch (19 bị code từ chối).

**Khóa tay:**
- Đặt vào ngày bị khóa nhận 503 sau 5,1 giây; ngày khác được 201 sau 0,1 giây.
- 6 người đặt ngày bị khóa: 5 người nhận 503 sau 5,1 giây, người thứ 6 sau 10,1 giây (phải chờ có kết nối trống rồi mới chờ khóa thêm 5 giây). Người đặt ngày khác được 201 sau 4,8 giây.
- Nhả khóa xong thì đặt được ngay (0,1 giây).

**Tải:**

| Kịch bản | Số yêu cầu | Thành công | Lỗi khác | Khung trùng | Chậm nhất |
|---|---|---|---|---|---|
| Cùng 1 giờ | 20 / 50 / 100 / 200 | 1 (còn lại 409) | 0 | 0 | 0,4 / 0,4 / 0,6 / 1,1–1,3 s |
| Rải nhiều giờ | 50 / 100 / 200 | 50 / 100 / 200 | 0 | 0 | 1,1 / 2,0 / 3,7 s |

**Khóa:**
- X đặt 9h và Y đặt 10h gửi cùng lúc: hai bên xin khóa cách nhau dưới 1 ms. Y chờ 7–9 ms, đúng bằng khoảng thời gian X giữ khóa (7–9 ms). Cả hai đều đặt được.
- 20 người cùng giờ: mỗi người giữ khóa 4–10 ms, người chờ lâu nhất khoảng 35–45 ms.
- Người sau được khóa 1–2 ms sau khi người trước gửi COMMIT.

Số đo phụ thuộc máy. Thời gian chậm nhất tăng gần tuyến tính theo số yêu cầu vì service booking chỉ có 5 kết nối CSDL (pool mặc định của Sequelize).

## Lỗi thật mà bộ test đã phát hiện và các phần gia cố (đã sửa)

1. **Kẹt pool khi nhiều người đặt cùng lúc**
   - Nguyên nhân: trong `validateAppointmentSlot`, câu `WorkShift.findAll` thiếu `transaction`. Khi đang giữ khóa, câu này phải xin kết nối mới, trong khi cả 5 kết nối đều đang chờ khóa, nên mọi yêu cầu treo tới 60 giây.
   - Đã sửa: truyền `transaction` vào câu truy vấn.
2. **Khách nhận lỗi "Hồ sơ người khám không hợp lệ" khi tải cao**
   - Nguyên nhân: gateway giữ kết nối rảnh tới identity để dùng lại (keep-alive mặc định của Node 19+), còn identity đóng kết nối rảnh sau 5 giây. Một loạt yêu cầu đến đúng lúc đó gặp ECONNRESET, gateway trả 504, rồi booking hiểu nhầm thành hồ sơ sai.
   - Đã sửa:
     - Gateway không giữ kết nối tới service phía sau (`api-gateway/index.js`, `agentFor`).
     - Booking báo "thử lại sau" (503) khi identity lỗi 5xx, thay vì báo "hồ sơ không hợp lệ".
3. **Khóa bị giữ bất thường làm trang đặt lịch quay mãi** (gia cố, kiểm chứng bằng test 5)
   - Nguyên nhân: trước đây yêu cầu chờ khóa vô hạn. Mỗi yêu cầu đang chờ còn chiếm 1 trong 5 kết nối, nên chỉ cần 5 người kẹt là toàn bộ booking treo.
   - Đã sửa: `lock_timeout` 5 giây cho câu xin khóa. Quá thời gian thì trả 503 và trả kết nối về pool.
4. **Chưa có lớp chặn trùng trong CSDL** (gia cố, kiểm chứng bằng test 2)
   - Nguyên nhân: việc chống trùng hoàn toàn dựa vào chuyện mọi đường ghi đều nhớ xin khóa.
   - Đã sửa: thêm unique index có điều kiện `appointments_slot_uq` (script `devops/sql/lich-kham-khong-trung-gio.sql`, người quản trị tự chạy trên CSDL thật). Code đổi lỗi trùng index thành 409.

## Tự xem khóa trong pgAdmin (không ghi dữ liệu)

Advisory lock không phải là bảng hay dòng dữ liệu nào. Nó chỉ xuất hiện trong `pg_locks` **khi đang có người giữ**. Mở 3 Query Tool trên cùng một CSDL (ví dụ `booking_db`), thay `<id bác sĩ>` bằng id thật:

```sql
-- Tab 1: giữ khóa (chưa COMMIT)
BEGIN;
SELECT pg_advisory_xact_lock(hashtext('<id bác sĩ>:2027-01-20'));

-- Tab 2: xem khóa đang có
SELECT locktype, objid, mode, granted, pid FROM pg_locks WHERE locktype = 'advisory';
SELECT hashtext('<id bác sĩ>:2027-01-20')::bigint & 4294967295 AS objid_cua_khoa;  -- khớp cột objid ở trên

-- Tab 3: người thứ hai xin cùng khóa => câu lệnh đứng chờ; ở Tab 2 thấy thêm dòng granted = false
BEGIN;
SELECT pg_advisory_xact_lock(hashtext('<id bác sĩ>:2027-01-20'));

-- Tab 1: COMMIT;  => Tab 3 chạy xong ngay (được khóa). Tab 3: COMMIT;  => pg_locks không còn dòng advisory
```

Lưu ý:
- Nếu dùng `pg_advisory_lock` (khóa theo phiên) thay cho `pg_advisory_xact_lock`, khóa **không tự nhả khi COMMIT**. Phải gọi `SELECT pg_advisory_unlock_all();` hoặc đóng tab.
- Trong lúc khóa đang bị giữ, khách đặt lịch cho bác sĩ đó ngày đó sẽ nhận thông báo "đang được cập nhật, vui lòng thử lại" sau 5 giây (test 5).
- Đừng thử trên CSDL thật khi có người đang dùng hệ thống.
