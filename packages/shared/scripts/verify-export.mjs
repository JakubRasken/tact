import { readFileSync } from 'node:fs';
import { z } from 'zod';

const text = z.string().regex(/\S/);
const timestamp = z.iso.datetime({ offset: true });
const role = z.enum(['owner', 'member']);
const color = z.string().regex(/^#[\da-f]{6}$/i);
const count = z.int().nonnegative();
const member = z.object({ id: text, email: text });
const label = z.object({ id: text, boardId: text, name: text, color });
const archive = { archived: z.boolean(), archivedAt: timestamp.nullable() };
const group = z.object({ id: text, cardId: text, title: text, position: z.int() });
const author = { id: text, cardId: text, userId: text, createdAt: timestamp };

const card = z.object({
  id: text, listId: text, title: text, description: z.string(), position: z.number(),
  updatedAt: timestamp, archived: z.boolean(), completed: z.boolean(),
  startDate: z.iso.date().nullable(), dueDate: z.iso.date().nullable(),
  coverColor: color.nullable(), coverAttachmentId: text.nullable(),
  assigneeId: text.nullable(), assigneeIds: z.array(text),
  badges: z.object({
    total: count, done: count, comments: count, attachments: count,
    assigneeEmail: text.nullable(), assignees: z.array(member), labels: z.array(label),
  }),
  checklists: z.array(group),
  checklist: z.array(group.extend({ checklistId: text.nullable(), completed: z.boolean() })),
  comments: z.array(z.object({
    ...author, email: text, body: text, updatedAt: timestamp.nullable(),
  })),
  attachments: z.array(z.object({
    ...author, filename: text, size: count, url: text,
    contentType: z.string().regex(/^[^\s/]+\/[^\s/]+$/),
  })),
});

const boardSchema = z.object({
  id: text, title: text, description: z.string(), role, starred: z.boolean(), ...archive,
  members: z.array(member.extend({ role })).min(1),
  availableLabels: z.array(label),
  lists: z.array(z.object({
    id: text, boardId: text, title: text, position: z.number(), ...archive,
    createdAt: timestamp, updatedAt: timestamp, cards: z.array(card),
  })),
});

function verify(board) {
  const seen = new Map();
  const counts = { boards: 1, members: 0, availableLabels: 0, lists: 0, cards: 0,
    checklists: 0, checklist: 0, comments: 0, attachments: 0 };
  function check(ok, path, reason = 'invalid reference') {
    if (!ok) throw new Error(path + ': ' + reason);
  }
  function visit(parent, key, path, inspect) {
    if (!seen.has(key)) seen.set(key, new Set());
    const ids = seen.get(key);
    parent[key].forEach((row, i) => {
      const here = path + key + '[' + i + ']';
      check(!ids.has(row.id), here + '.id', 'duplicate id');
      ids.add(row.id);
      counts[key]++;
      inspect(row, here);
    });
  }
  function checkArchive(row, path) {
    check(row.archived === (row.archivedAt !== null), path + 'archived', 'inconsistent archivedAt');
  }

  checkArchive(board, '');
  const members = new Map();
  const labels = new Map();
  visit(board, 'members', '', m => members.set(m.id, m.email));
  visit(board, 'availableLabels', '', (label, path) => {
    check(label.boardId === board.id, path + '.boardId');
    labels.set(label.id, label);
  });
  visit(board, 'lists', '', (list, path) => {
    check(list.boardId === board.id, path + '.boardId');
    checkArchive(list, path + '.');
    visit(list, 'cards', path + '.', (c, here) => {
      check(c.listId === list.id, here + '.listId');
      const groups = new Set(c.checklists.map(g => g.id));
      for (const key of ['checklists', 'checklist', 'comments', 'attachments']) {
        visit(c, key, here + '.', (row, at) => {
          check(row.cardId === c.id, at + '.cardId');
          if (key === 'checklist' && row.checklistId !== null)
            check(groups.has(row.checklistId), at + '.checklistId');
          if (key === 'attachments')
            check(row.url === '/api/attachments/' + row.id + '/download', at + '.url');
        });
      }
      check(c.coverAttachmentId === null || c.attachments.some(a => a.id === c.coverAttachmentId),
        here + '.coverAttachmentId');
      const b = c.badges;
      const expected = { total: c.checklist.length, done: c.checklist.filter(i => i.completed).length,
        comments: c.comments.length, attachments: c.attachments.length };
      for (const [key, value] of Object.entries(expected))
        check(b[key] === value, here + '.badges.' + key, 'count mismatch');

      const assigned = new Set(c.assigneeIds);
      check(assigned.size === c.assigneeIds.length, here + '.assigneeIds', 'duplicate id');
      check(c.assigneeId === null || assigned.has(c.assigneeId), here + '.assigneeId');
      check(b.assigneeEmail === (c.assigneeId === null ? null : members.get(c.assigneeId)),
        here + '.badges.assigneeEmail');
      for (const m of b.assignees)
        check(assigned.delete(m.id) && members.get(m.id) === m.email, here + '.badges.assignees');
      check(!assigned.size, here + '.assigneeIds');
      const linked = new Set();
      for (const l of b.labels) {
        const original = labels.get(l.id);
        check(!linked.has(l.id), here + '.badges.labels', 'duplicate id');
        linked.add(l.id);
        check(original?.name === l.name && original.color === l.color && l.boardId === board.id,
          here + '.badges.labels');
      }
    });
  });
  console.log(Object.entries(counts).map(([k, n]) => (k === 'checklist' ? 'checklistItems' : k) + '=' + n).join(' '));
}

function main() {
  if (process.argv.length !== 3) throw new Error('Usage: npm run verify:export -- <board.json>');
  const source = readFileSync(process.argv[2], 'utf8');
  let data;
  try {
    data = JSON.parse(source);
  } catch {
    throw new Error('Malformed JSON (possibly truncated file)');
  }
  const result = boardSchema.safeParse(data);
  if (!result.success) {
    const issue = result.error.issues[0];
    throw new Error((issue.path.join('.') || 'board') + ': ' + issue.message);
  }
  verify(result.data);
}

try {
  main();
} catch (error) {
  console.error(error.code ? 'Cannot read export: ' + error.code : error.message);
  process.exitCode = 1;
}
