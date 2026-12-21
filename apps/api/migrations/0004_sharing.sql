DROP INDEX board_members_single_owner_idx;
CREATE INDEX board_members_role_idx ON board_members(board_id, role);

-- Guard the write itself, even if owners leave or demote each other concurrently.
-- The API translates an ignored write (no RETURNING row) into a conflict.
CREATE TRIGGER keep_owner_on_leave BEFORE DELETE ON board_members
WHEN OLD.role = 'owner'
 AND EXISTS (SELECT 1 FROM boards WHERE id = OLD.board_id)
 AND NOT EXISTS (
   SELECT 1 FROM board_members
   WHERE board_id = OLD.board_id AND role = 'owner' AND user_id <> OLD.user_id
 )
BEGIN
  SELECT RAISE(IGNORE);
END;

CREATE TRIGGER keep_owner_on_role_change BEFORE UPDATE OF role ON board_members
WHEN OLD.role = 'owner' AND NEW.role <> 'owner'
 AND NOT EXISTS (
   SELECT 1 FROM board_members
   WHERE board_id = OLD.board_id AND role = 'owner' AND user_id <> OLD.user_id
 )
BEGIN
  SELECT RAISE(IGNORE);
END;
