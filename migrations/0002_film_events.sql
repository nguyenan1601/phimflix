-- Đếm request tới phim / nguồn, gộp theo ngày (UTC) để bảng không phình theo lượt xem.
CREATE TABLE IF NOT EXISTS film_events (
  day TEXT NOT NULL,
  kind TEXT NOT NULL,
  target TEXT NOT NULL,
  ok INTEGER NOT NULL DEFAULT 1,
  hits INTEGER NOT NULL DEFAULT 1,
  last_at INTEGER NOT NULL,
  PRIMARY KEY (day, kind, target, ok)
);
CREATE INDEX IF NOT EXISTS idx_film_events_day ON film_events(day);
