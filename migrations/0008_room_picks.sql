-- Ephemeral, scoped to the existing room identity. Room deletion clears these too.
ALTER TABLE room_viewers ADD COLUMN picks TEXT;
ALTER TABLE room_viewers ADD COLUMN vote TEXT;
