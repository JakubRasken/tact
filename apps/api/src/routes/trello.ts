import { z } from 'zod';
import { apiError } from '../errors';
import { account, readJson, type Ctx } from '../lib/http';

const id = z.string().trim().min(1).max(128);
const named = z.object({ id, name: z.string().trim().min(1).max(200) });
const ordered = named.extend({ pos: z.number().default(0) });
const column = ordered.extend({ closed: z.boolean().default(false) });
const desc = z.string().max(20000).default('');
const label = z.object({
  id, name: z.string().trim().max(64).default(''), color: z.string().max(64).nullish(),
});
const checklist = ordered.extend({
  idCard: id.optional(),
  checkItems: z.array(ordered.extend({
    state: z.enum(['complete', 'incomplete']).default('incomplete'),
  })),
});
const boardSchema = named.extend({
  desc, closed: z.boolean().default(false),
  lists: z.array(column),
  labels: z.array(label).default([]),
  cards: z.array(column.extend({
    idList: id, desc,
    due: z.union([z.iso.datetime({ offset: true }), z.iso.date()]).nullish(),
    dueComplete: z.boolean().default(false),
    labels: z.array(label).default([]),
    idLabels: z.array(id).default([]),
    idChecklists: z.array(id).default([]),
  })),
  checklists: z.array(checklist).default([]),
});

const colors = new Map(Object.entries({
  green: '#61bd4f', yellow: '#f2d600', orange: '#ff9f1a', red: '#eb5a46',
  purple: '#c377e0', blue: '#0079bf', sky: '#00c2e0', lime: '#51e898',
  pink: '#ff78cb', black: '#344563',
}));

function orderedIds(rows: z.infer<typeof ordered>[]) {
  rows.sort((a, b) => a.pos - b.pos);
  return new Map(rows.map(row => [row.id, crypto.randomUUID()]));
}

type Row = (string | number | null)[];
function prepareRows(board: z.infer<typeof boardSchema>, boardId: string, now: string) {
  const lists = orderedIds(board.lists);
  const cards = orderedIds(board.cards);
  const groups = orderedIds(board.checklists);
  const labels = new Map(board.labels.map(item => [item.id, item]));
  if (lists.size !== board.lists.length || cards.size !== board.cards.length ||
      groups.size !== board.checklists.length || labels.size !== board.labels.length) return;

  const owners = new Map<string, string>();
  for (const card of board.cards) {
    if (!lists.has(card.idList)) return;
    for (const item of card.labels) if (!labels.has(item.id)) labels.set(item.id, item);
    for (const key of card.idChecklists) {
      if (!groups.has(key) || owners.has(key)) return;
      owners.set(key, card.id);
    }
  }

  const labelIds = new Map<string, string>();
  const labelRows: Row[] = [];
  for (const item of labels.values()) {
    const key = crypto.randomUUID();
    labelIds.set(item.id, key);
    const color = item.color?.split('_')[0] ?? '';
    labelRows.push([key, boardId, item.name || item.color || 'Unlabeled', colors.get(color) ?? '#6b778c']);
  }
  const links: Row[] = [];
  const cardRows: Row[] = [];
  for (const [index, card] of board.cards.entries()) {
    const key = cards.get(card.id)!;
    for (const ref of new Set([...card.idLabels, ...card.labels.map(item => item.id)])) {
      if (!labelIds.has(ref)) return;
      links.push([key, labelIds.get(ref)!]);
    }
    cardRows.push([key, lists.get(card.idList)!, card.name, card.desc, index + 1,
      now, now, card.closed ? now : null,
      card.due ? new Date(card.due).toISOString().slice(0, 10) : null, Number(card.dueComplete)]);
  }
  const groupRows: Row[] = [];
  const items: Row[] = [];
  const seen = new Set<string>();
  for (const [index, group] of board.checklists.entries()) {
    const owner = owners.get(group.id);
    if (owner && group.idCard && owner !== group.idCard) return;
    const card = cards.get(group.idCard ?? owner ?? '');
    if (!card) return;
    const key = groups.get(group.id)!;
    groupRows.push([key, card, group.name, index + 1]);
    group.checkItems.sort((a, b) => a.pos - b.pos);
    for (const item of group.checkItems) {
      if (seen.has(item.id)) return;
      seen.add(item.id);
      items.push([crypto.randomUUID(), card, key, item.name, Number(item.state === 'complete'), items.length + 1]);
    }
  }
  return {
    lists: board.lists.map((list, i) => [lists.get(list.id)!, boardId, list.name, i + 1, now, now, list.closed ? now : null]),
    cards: cardRows, labels: labelRows, links, groups: groupRows, items,
  };
}

// A stable, account-scoped primary key makes even racing uploads insert only once.
async function destination(user: string, source: string) {
  const bytes = new TextEncoder().encode(JSON.stringify(['trello', user, source]));
  const hash = await crypto.subtle.digest('SHA-256', bytes);
  return 'trello-' + Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, '0')).join('');
}

export async function importTrello(c: Ctx) {
  const body = await readJson(c, { maxBytes: 8 * 1024 * 1024, maxArrayLength: Infinity });
  if (!body.ok) return body.response;
  const parsed = boardSchema.safeParse(body.value);
  const invalid = () => c.json(apiError('VALIDATION_ERROR', 'Invalid or incomplete Trello board export.'), 400);
  if (!parsed.success) return invalid();
  const board = parsed.data;
  const { user } = await account(c);
  const db = c.env.DB;
  const key = await destination(user.id, board.id);
  const existing = async () => {
    const row = await db.prepare(
      'SELECT archived_at FROM boards JOIN board_members ON board_id = boards.id WHERE boards.id = ? AND user_id = ?',
    ).bind(key, user.id).first<{ archived_at: string | null }>();
    if (row) return c.json({ id: key, archived: !!row.archived_at, created: false }, 200);
  };
  const previous = await existing();
  if (previous) return previous;
  const now = new Date().toISOString();
  const rows = prepareRows(board, key, now);
  if (!rows) return invalid();
  const batch = [
    db.prepare('INSERT INTO boards (id,title,description,created_at,updated_at,archived_at) VALUES (?,?,?,?,?,?)')
      .bind(key, board.name, board.desc, now, now, board.closed ? now : null),
    db.prepare("INSERT INTO board_members (board_id,user_id,role,created_at) VALUES (?,?,'owner',?)")
      .bind(key, user.id, now),
  ];
  // Bind chunks as JSON to avoid D1's parameter limit and keep one atomic batch.
  function insert(table: string, columns: string, data: Row[]) {
    const fields = columns.split(',').map((_, i) => "json_extract(value,'$[" + i + "]')");
    const sql = 'INSERT INTO ' + table + '(' + columns + ') SELECT ' + fields.join(',') + ' FROM json_each(?)';
    let chunk: string[] = [];
    let length = 0;
    function flush() {
      if (chunk.length) batch.push(db.prepare(sql).bind('[' + chunk.join(',') + ']'));
      chunk = [];
      length = 0;
    }
    for (const row of data) {
      const json = JSON.stringify(row);
      if (length + json.length > 200000) flush();
      chunk.push(json);
      length += json.length + 1;
    }
    flush();
  }
  insert('lists', 'id,board_id,title,position,created_at,updated_at,archived_at', rows.lists);
  insert('labels', 'id,board_id,name,color', rows.labels);
  insert('cards', 'id,list_id,title,description,position,created_at,updated_at,archived_at,due_date,completed', rows.cards);
  insert('card_labels', 'card_id,label_id', rows.links);
  insert('checklists', 'id,card_id,title,position', rows.groups);
  insert('checklist_items', 'id,card_id,checklist_id,title,completed,position', rows.items);
  try {
    await db.batch(batch);
  } catch (error) {
    const winner = await existing();
    if (winner) return winner;
    throw error;
  }
  return c.json({ id: key, archived: board.closed, created: true }, 201);
}
