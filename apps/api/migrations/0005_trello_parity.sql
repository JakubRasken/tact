-- Trello feature parity: starred boards, board descriptions, card start dates & covers,
-- multi-member assignments, named checklists, and comment edit timestamps.

ALTER TABLE boards ADD COLUMN description TEXT NOT NULL DEFAULT '';
ALTER TABLE board_members ADD COLUMN starred INTEGER NOT NULL DEFAULT 0;

ALTER TABLE cards ADD COLUMN start_date TEXT;
ALTER TABLE cards ADD COLUMN cover_color TEXT;
ALTER TABLE cards ADD COLUMN cover_attachment_id TEXT REFERENCES attachments(id) ON DELETE SET NULL;

ALTER TABLE comments ADD COLUMN updated_at TEXT;

CREATE TABLE card_members (
  card_id TEXT NOT NULL REFERENCES cards(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  PRIMARY KEY (card_id, user_id)
);
CREATE INDEX card_members_user_idx ON card_members(user_id);

INSERT OR IGNORE INTO card_members (card_id, user_id)
SELECT id, assignee_id FROM cards WHERE assignee_id IS NOT NULL;

CREATE TRIGGER clear_card_members AFTER DELETE ON board_members
BEGIN
  DELETE FROM card_members
  WHERE user_id = OLD.user_id
    AND card_id IN (
      SELECT c.id FROM cards c
      JOIN lists l ON l.id = c.list_id
      WHERE l.board_id = OLD.board_id
    );
END;

CREATE TABLE checklists (
  id TEXT PRIMARY KEY NOT NULL,
  card_id TEXT NOT NULL REFERENCES cards(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  position INTEGER NOT NULL
);
CREATE INDEX checklists_card_idx ON checklists(card_id, position);

ALTER TABLE checklist_items ADD COLUMN checklist_id TEXT REFERENCES checklists(id) ON DELETE CASCADE;
CREATE INDEX checklist_items_group_idx ON checklist_items(checklist_id, position);
