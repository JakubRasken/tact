ALTER TABLE cards ADD COLUMN due_date TEXT;
ALTER TABLE cards ADD COLUMN completed INTEGER NOT NULL DEFAULT 0;
ALTER TABLE cards ADD COLUMN assignee_id TEXT REFERENCES users(id) ON DELETE SET NULL;

CREATE TABLE labels (
  id TEXT PRIMARY KEY NOT NULL,
  board_id TEXT NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  color TEXT NOT NULL
);
CREATE INDEX labels_board_idx ON labels(board_id);

CREATE TABLE card_labels (
  card_id TEXT NOT NULL REFERENCES cards(id) ON DELETE CASCADE,
  label_id TEXT NOT NULL REFERENCES labels(id) ON DELETE CASCADE,
  PRIMARY KEY (card_id,label_id)
);
CREATE INDEX card_labels_label_idx ON card_labels(label_id);

CREATE TABLE checklist_items (
  id TEXT PRIMARY KEY NOT NULL,
  card_id TEXT NOT NULL REFERENCES cards(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  completed INTEGER NOT NULL DEFAULT 0,
  position INTEGER NOT NULL
);
CREATE INDEX checklist_order_idx ON checklist_items(card_id,position);

CREATE TABLE comments (
  id TEXT PRIMARY KEY NOT NULL,
  card_id TEXT NOT NULL REFERENCES cards(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id),
  body TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX comments_card_idx ON comments(card_id,created_at);

CREATE TABLE attachments (
  id TEXT PRIMARY KEY NOT NULL,
  card_id TEXT NOT NULL REFERENCES cards(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id),
  object_key TEXT NOT NULL UNIQUE,
  filename TEXT NOT NULL,
  content_type TEXT NOT NULL,
  size INTEGER NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX attachments_card_idx ON attachments(card_id,created_at);

-- Preserve the exact R2 keys even if a delete cascades from cards.
CREATE TABLE pending_file_deletes (object_key TEXT PRIMARY KEY NOT NULL);
CREATE TRIGGER queue_attachment_cleanup AFTER DELETE ON attachments
BEGIN
  INSERT OR IGNORE INTO pending_file_deletes(object_key) VALUES (OLD.object_key);
END;

-- Membership changes also apply to archived cards. Keep authorship intact.
CREATE TRIGGER clear_assignments AFTER DELETE ON board_members
BEGIN
  UPDATE cards SET assignee_id = NULL WHERE assignee_id = OLD.user_id
    AND list_id IN (SELECT id FROM lists WHERE board_id = OLD.board_id);
END;
