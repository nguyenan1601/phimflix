-- Điểm tích luỹ theo ngày (UTC) cho thành viên đăng nhập; tổng điểm = SUM(points) theo user_id.
CREATE TABLE IF NOT EXISTS user_points (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  day TEXT NOT NULL,
  points INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, day)
);
