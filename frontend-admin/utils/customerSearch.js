// Tra cứu khách tại quầy theo nhiều cách: mã hồ sơ (BN000123 hoặc 123), SĐT, email, tên chủ tài khoản / người thân.
// Dùng cho danh sách khách tải sẵn (GET /identity/users/customers trả kèm PatientProfiles có record_code).
const norm = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'D').toLowerCase().trim();

// "bn 123", "BN000123", "123" => "BN000123"; không phải mã => null
export const toRecordCode = (input) => {
  const m = String(input || '').replace(/\s+/g, '').match(/^(?:bn)?(\d{1,6})$/i);
  return m ? `BN${m[1].padStart(6, '0')}` : null;
};

export const matchCustomer = (user, input) => {
  const q = norm(input);
  if (!q) return true;
  const profiles = user.PatientProfiles || [];
  const code = toRecordCode(input);
  if (code && profiles.some((p) => p.record_code === code)) return true;
  const digits = q.replace(/\D/g, '');
  const phones = [user.Profile?.phone, ...profiles.map((p) => p.phone)].filter(Boolean);
  if (digits.length >= 3 && digits.length === q.replace(/[\s.-]/g, '').length && phones.some((p) => p.includes(digits))) return true;
  if (norm(user.email).includes(q)) return true;
  return [user.Profile?.full_name, ...profiles.map((p) => p.full_name)].some((n) => norm(n).includes(q));
};

// Nhãn cho ô chọn khách: tên - SĐT - email - các mã hồ sơ (để gõ mã hồ sơ cũng tìm ra)
// (khách tạo tại quầy có email nội bộ @walkin.glowskin.local: không hiện)
export const realEmail = (email) => (email && !String(email).endsWith('@walkin.glowskin.local') ? email : null);
export const customerLabel = (c) => [c.Profile?.full_name || 'Khách', c.Profile?.phone, realEmail(c.email), ...(c.PatientProfiles || []).map((p) => p.record_code)]
  .filter(Boolean).join(' - ');

// filterOption của antd Select dùng chung: so theo đối tượng khách gốc gắn vào option.customer
export const customerFilterOption = (input, option) => (option?.customer ? matchCustomer(option.customer, input) : norm(option?.label).includes(norm(input)));
