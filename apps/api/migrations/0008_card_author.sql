-- Existing cards have no recorded author and require an owner to delete.
ALTER TABLE cards ADD COLUMN author_id TEXT REFERENCES users(id) ON DELETE SET NULL;
