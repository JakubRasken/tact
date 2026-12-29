DROP INDEX lists_board_id_idx;
CREATE INDEX lists_board_id_idx ON lists(board_id, archived_at, position, id);
DROP INDEX cards_list_id_idx;
CREATE INDEX cards_list_id_idx ON cards(list_id, archived_at, position, id);
DROP INDEX comments_card_idx;
CREATE INDEX comments_card_idx ON comments(card_id, created_at, id);
