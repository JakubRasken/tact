import type { DatabaseSync } from 'node:sqlite';

export const owner = 'scale@example.test';
export const cardIds = Array.from({ length: 1000 }, (_, i) => 'c' + i.toString().padStart(3, '0'));
export const discussion = Array.from({ length: 120 }, (_, i) => 'extra' + (220 - i)).concat('commentc000');

// Fixed keys, timestamps and placement. Reverse insertion makes accidental row order visible.
export function seedLargeBoard(db: DatabaseSync) {
  const time = '2026-01-01T00:00:00.000Z';
  db.exec(`
    BEGIN;
    INSERT INTO users VALUES ('u','${owner}','${time}');
    INSERT INTO boards(id,title,created_at,updated_at) VALUES ('b','Scale','${time}','${time}');
    INSERT INTO board_members(board_id,user_id,role,created_at) VALUES ('b','u','owner','${time}');
    INSERT INTO labels VALUES ('red','b','Urgent','red'), ('blue','b','Review','blue');
  `);
  const list = db.prepare('INSERT INTO lists(id,board_id,title,position,created_at,updated_at,archived_at) VALUES (?,\'b\',?,?,?,?,?)');
  for (let i = 19; i >= 0; i--)
    list.run('l' + i, 'List ' + i, i, time, time, i === 19 ? time : null);

  const card = db.prepare(`INSERT INTO cards(id,list_id,title,description,position,created_at,updated_at,archived_at)
    VALUES (?,?,?,'Synthetic description',?,?,?,?)`);
  for (let i = 999; i >= 0; i--) {
    card.run(cardIds[i], 'l' + Math.floor(i / 50), (i % 7 ? 'Task ' : 'Needle ') + i,
      i % 50, time, time, i % 50 === 49 ? time : null);
  }
  db.exec(`
    INSERT INTO card_labels SELECT id, CASE WHEN position % 2 THEN 'red' ELSE 'blue' END FROM cards;
    INSERT INTO checklists SELECT 'group'||id,id,'Steps',1 FROM cards;
    INSERT INTO checklist_items(id,card_id,title,completed,position,checklist_id)
      SELECT 'item'||id,id,'Verify',1,1,'group'||id FROM cards;
    INSERT INTO comments(id,card_id,user_id,body,created_at)
      SELECT 'comment'||id,id,'u','Ready',created_at FROM cards;
    INSERT INTO attachments(id,card_id,user_id,object_key,filename,content_type,size,created_at)
      SELECT 'file'||id,id,'u','key/'||id,id||'.txt','text/plain',42,created_at FROM cards;
  `);
  const comment = db.prepare(`INSERT INTO comments(id,card_id,user_id,body,created_at)
    VALUES (?,'c000','u','Update',?)`);
  for (let i = 101; i <= 220; i++) comment.run('extra' + i, time);
  db.exec('COMMIT');
}
