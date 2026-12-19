-- Email không phân biệt hoa thường cho bảng "Users" (identity_db).
-- 1. Chuyển email hiện có về chữ thường, bỏ khoảng trắng (dừng nếu việc này gây trùng).
-- 2. Ràng buộc duy nhất trên lower(email): Nam@gmail.com và nam@gmail.com không thể là 2 tài khoản.
-- 3. Xóa các ràng buộc "Users_email_key1".."Users_email_keyN" thừa do sequelize.sync({ alter: true }) sinh ra
--    (giữ lại "Users_email_key" khớp với unique: true trong model).
-- Chạy lại nhiều lần vẫn an toàn. Lệnh dùng được cả PowerShell lẫn bash (không dùng < hay > của shell:
-- PowerShell không có <, còn > của PowerShell 5.1 ghi file UTF-16 làm hỏng bản sao lưu):
--   docker exec o2o_db_identity pg_dump -U postgres -f /tmp/identity_truoc_email.sql identity_db
--   docker cp o2o_db_identity:/tmp/identity_truoc_email.sql D:/SaoLuu/identity_truoc_email.sql
--   docker cp devops/sql/email-khong-phan-biet-hoa-thuong.sql o2o_db_identity:/tmp/email.sql
--   docker exec o2o_db_identity psql -U postgres -d identity_db -v ON_ERROR_STOP=1 -f /tmp/email.sql
BEGIN;

DO $$
DECLARE dup text;
BEGIN
  SELECT string_agg(e, ', ') INTO dup FROM (
    SELECT lower(trim(email)) AS e FROM "Users" GROUP BY 1 HAVING count(*) > 1
  ) d;
  IF dup IS NOT NULL THEN
    RAISE EXCEPTION 'Có email trùng khi bỏ qua hoa thường, cần gộp tay trước: %', dup;
  END IF;
END $$;

UPDATE "Users" SET email = lower(trim(email)) WHERE email <> lower(trim(email));

CREATE UNIQUE INDEX IF NOT EXISTS "users_email_lower_uq" ON "Users" (lower(email));

DO $$
DECLARE c record;
BEGIN
  FOR c IN SELECT conname FROM pg_constraint
           WHERE conrelid = '"Users"'::regclass AND contype = 'u' AND conname ~ '^Users_email_key[0-9]+$'
  LOOP
    EXECUTE format('ALTER TABLE "Users" DROP CONSTRAINT %I', c.conname);
  END LOOP;
END $$;

COMMIT;

-- Kiểm tra: còn 1 ràng buộc Users_email_key và 1 chỉ mục users_email_lower_uq
SELECT conname FROM pg_constraint WHERE conrelid = '"Users"'::regclass AND contype = 'u' ORDER BY conname;
SELECT indexname FROM pg_indexes WHERE tablename = 'Users' AND indexname = 'users_email_lower_uq';
