CREATE TABLE watch_rooms (
  id TEXT PRIMARY KEY,
  host_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  slug TEXT NOT NULL,
  server TEXT NOT NULL,
  episode TEXT NOT NULL,
  position REAL NOT NULL DEFAULT 0,
  playing INTEGER NOT NULL DEFAULT 0,
  updated INTEGER NOT NULL
);

CREATE INDEX idx_watch_rooms_updated ON watch_rooms(updated);
