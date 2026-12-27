CREATE TABLE room_messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  room_id TEXT NOT NULL REFERENCES watch_rooms(id) ON DELETE CASCADE,
  sender TEXT NOT NULL,
  name TEXT NOT NULL,
  host INTEGER NOT NULL,
  message TEXT NOT NULL,
  sent INTEGER NOT NULL
);

CREATE INDEX room_messages_history ON room_messages(room_id, id);

CREATE TRIGGER trim_room_messages AFTER INSERT ON room_messages
BEGIN
  DELETE FROM room_messages WHERE room_id = NEW.room_id AND id <= (
    SELECT id FROM room_messages WHERE room_id = NEW.room_id ORDER BY id DESC LIMIT 1 OFFSET 50
  );
END;

CREATE TRIGGER clear_room_messages AFTER DELETE ON watch_rooms
BEGIN
  DELETE FROM room_messages WHERE room_id = OLD.id;
END;
