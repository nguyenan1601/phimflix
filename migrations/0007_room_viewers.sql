CREATE TABLE room_viewers (
  room_id TEXT NOT NULL REFERENCES watch_rooms(id) ON DELETE CASCADE,
  sender TEXT NOT NULL,
  last_seen INTEGER NOT NULL,
  PRIMARY KEY (room_id, sender)
);

CREATE INDEX room_viewers_active ON room_viewers(room_id, last_seen);

CREATE TRIGGER clear_room_viewers AFTER DELETE ON watch_rooms
BEGIN
  DELETE FROM room_viewers WHERE room_id = OLD.id;
END;
