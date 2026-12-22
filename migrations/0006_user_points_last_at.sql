-- Mốc thời gian lần cộng điểm gần nhất để giới hạn 25 phút/lần.
ALTER TABLE user_points ADD COLUMN last_at INTEGER;
