-- Yêu cầu cấp lại mật khẩu: người dùng gửi, quản trị viên xử lý (không có email để tự xác thực).
CREATE TABLE IF NOT EXISTS reset_requests (
  username TEXT PRIMARY KEY,
  requested_at INTEGER NOT NULL,
  hits INTEGER NOT NULL DEFAULT 1
);
