// Trạng thái làm việc lưu tạm trong sessionStorage để F5 / chuyển trang không mất (bản nháp khám, ô Hỏi quy trình...).
// Khóa gắn với mã nhân viên đang đăng nhập; đóng tab là mất, đăng xuất / hết phiên thì xóa hết (clearWorkState).
const PREFIX = 'ws:';

const userId = () => {
  try { return JSON.parse(sessionStorage.getItem('admin_user') || '{}').id || 'anon'; } catch { return 'anon'; }
};
const fullKey = (key) => `${PREFIX}${userId()}:${key}`;

export const loadState = (key, fallback = null) => {
  try {
    const raw = sessionStorage.getItem(fullKey(key));
    return raw ? JSON.parse(raw) : fallback;
  } catch { return fallback; }
};

export const saveState = (key, value) => {
  try {
    if (value === null || value === undefined) sessionStorage.removeItem(fullKey(key));
    else sessionStorage.setItem(fullKey(key), JSON.stringify(value));
  } catch { /* hết dung lượng: bỏ qua, chỉ mất tính năng giữ tạm */ }
};

export const clearWorkState = () => {
  Object.keys(sessionStorage).filter((k) => k.startsWith(PREFIX)).forEach((k) => sessionStorage.removeItem(k));
};
