-- Lớp chặn cuối trong CSDL: không cho 2 lịch khám còn hiệu lực cùng bác sĩ + ngày + giờ (booking_db, bảng "Appointments").
-- Điều kiện "còn hiệu lực" khớp đúng occupiesSlot trong service-booking/controllers/appointment.controller.js:
--   có bác sĩ, trạng thái khác CANCELLED / NO_SHOW, không phải khách đến thẳng (source = 'WALK_IN' có hàng chờ riêng, không chiếm giờ).
-- Bình thường khóa bác sĩ + ngày (pg_advisory_xact_lock) đã chặn đặt trùng; index này chặn nốt mọi đường ghi quên khóa
-- (script, công cụ quản trị, API viết sau này). Code bắt lỗi trùng index này và trả 409 cho khách.
-- Dừng, không đổi gì nếu dữ liệu hiện có đã trùng. Chạy lại nhiều lần vẫn an toàn.
-- Lệnh dùng được cả PowerShell lẫn bash:
--   docker exec o2o_db_booking pg_dump -U postgres -f /tmp/booking_truoc_index.sql booking_db
--   docker cp o2o_db_booking:/tmp/booking_truoc_index.sql D:/SaoLuu/booking_truoc_index.sql
--   docker cp devops/sql/lich-kham-khong-trung-gio.sql o2o_db_booking:/tmp/lich.sql
--   docker exec o2o_db_booking psql -U postgres -d booking_db -v ON_ERROR_STOP=1 -f /tmp/lich.sql
-- Gỡ (nếu cần): DROP INDEX IF EXISTS appointments_slot_uq;
BEGIN;

DO $$
DECLARE dup text;
BEGIN
  SELECT string_agg(k, E'\n') INTO dup FROM (
    SELECT doctor_id || ' ' || appointment_date || ' ' || appointment_time || ' (' || count(*) || ' lịch)' AS k
    FROM "Appointments"
    WHERE doctor_id IS NOT NULL AND status NOT IN ('CANCELLED', 'NO_SHOW') AND (source IS NULL OR source <> 'WALK_IN')
    GROUP BY doctor_id, appointment_date, appointment_time HAVING count(*) > 1
  ) d;
  IF dup IS NOT NULL THEN
    RAISE EXCEPTION E'Đang có lịch trùng giờ, cần xử lý tay (hủy / dời) trước khi tạo index:\n%', dup;
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS appointments_slot_uq ON "Appointments" (doctor_id, appointment_date, appointment_time)
  WHERE doctor_id IS NOT NULL AND status NOT IN ('CANCELLED', 'NO_SHOW') AND (source IS NULL OR source <> 'WALK_IN');

COMMIT;

-- Kiểm tra
SELECT indexname, indexdef FROM pg_indexes WHERE tablename = 'Appointments' AND indexname = 'appointments_slot_uq';
