import { readFileSync, statSync } from 'node:fs';
import { z } from 'zod';

const MAX_EXPORT_BYTES = 10 * 1024 * 1024;
const MAX_JSON_DEPTH = 16;

function exceedsJsonDepth(source, maxDepth) {
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = 0; i < source.length; i++) {
    const ch = source.charCodeAt(i);
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === 92) escaped = true;
      else if (ch === 34) inString = false;
      continue;
    }
    if (ch === 34) inString = true;
    else if (ch === 123 || ch === 91) {
      depth++;
      if (depth > maxDepth) return true;
    } else if (ch === 125 || ch === 93) {
      if (depth > 0) depth--;
    }
  }
  return false;
}

const text = z.string().regex(/\S/);
const timestamp = z.iso.datetime({ offset: true });
const role = z.enum(['owner', 'member']);
const color = z.string().regex(/^#[\da-f]{6}$/i);
const count = z.int().nonnegative();
const member = z.object({ id: text, email: text }).strict();
const label = z.object({ id: text, boardId: text, name: text, color }).strict();
const archive = { archived: z.boolean(), archivedAt: timestamp.nullable() };
const group = z.object({ id: text, cardId: text, title: text, position: z.int() }).strict();
const author = { id: text, cardId: text, userId: text, createdAt: timestamp };

const card = z.object({
  id: text, listId: text, title: text, description: z.string(), position: z.number().finite(),
  createdAt: timestamp.optional(), updatedAt: timestamp, archived: z.boolean(),
  archivedAt: timestamp.nullable().optional(), completed: z.boolean(),
  startDate: z.iso.date().nullable(), dueDate: z.iso.date().nullable(),
  coverColor: color.nullable(), coverAttachmentId: text.nullable(),
  assigneeId: text.nullable(), assigneeIds: z.array(text),
  cardMemberIds: z.array(text).optional(),
  badges: z.object({
    total: count, done: count, comments: count, attachments: count,
    assigneeEmail: text.nullable(), assignees: z.array(member), labels: z.array(label),
  }).strict(),
  checklists: z.array(group),
  checklist: z.array(group.extend({ checklistId: text.nullable(), completed: z.boolean() }).strict()),
  comments: z.array(z.object({
    ...author, email: text, body: text, updatedAt: timestamp.nullable(),
  }).strict()),
  attachments: z.array(z.object({
    ...author, filename: text, size: count, url: text,
    objectKey: text.optional(),
    contentType: z.string().regex(/^[^\s/]+\/[^\s/]+$/),
  }).strict()),
}).strict();

const omissions = z.object({
  attachmentBytes: z.string(),
  otherMemberStars: z.string(),
  userAccounts: z.string(),
}).strict();

const boardSchema = z.object({
  formatVersion: z.literal(1).optional(),
  omissions: omissions.optional(),
  createdAt: timestamp.optional(),
  updatedAt: timestamp.optional(),
  id: text, title: text, description: z.string(), role, starred: z.boolean(), ...archive,
  members: z.array(member.extend({ role, createdAt: timestamp.optional() }).strict()).min(1),
  availableLabels: z.array(label),
  lists: z.array(z.object({
    id: text, boardId: text, title: text, position: z.number().finite(), ...archive,
    createdAt: timestamp, updatedAt: timestamp, cards: z.array(card),
  }).strict()),
}).strict();

function verify(board) {
  const seen = new Map();
  const seenEmails = new Set();
  const seenObjectKeys = new Set();
  const isV1 = board.formatVersion === 1;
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

  if (isV1) {
    check(board.omissions !== undefined, 'omissions', 'required in v1 export');
    check(board.createdAt !== undefined, 'createdAt', 'required in v1 export');
    check(board.updatedAt !== undefined, 'updatedAt', 'required in v1 export');
  }
  checkArchive(board, '');
  const members = new Map();
  const labels = new Map();
  let hasOwner = false;
  visit(board, 'members', '', (m, path) => {
    const normalized = m.email.toLowerCase();
    check(!seenEmails.has(normalized), path + '.email', 'duplicate email');
    seenEmails.add(normalized);
    if (isV1) check(m.createdAt !== undefined, path + '.createdAt', 'required in v1 export');
    if (m.role === 'owner') hasOwner = true;
    members.set(m.id, m.email);
  });
  check(hasOwner, 'members', 'missing owner');
  visit(board, 'availableLabels', '', (label, path) => {
    check(label.boardId === board.id, path + '.boardId');
    labels.set(label.id, label);
  });
  visit(board, 'lists', '', (list, path) => {
    check(list.boardId === board.id, path + '.boardId');
    checkArchive(list, path + '.');
    visit(list, 'cards', path + '.', (c, here) => {
      check(c.listId === list.id, here + '.listId');
      if (isV1) {
        check(c.createdAt !== undefined, here + '.createdAt', 'required in v1 export');
        check(c.archivedAt !== undefined, here + '.archivedAt', 'required in v1 export');
        check(c.cardMemberIds !== undefined, here + '.cardMemberIds', 'required in v1 export');
      }
      if (c.archivedAt !== undefined) checkArchive(c, here + '.');
      const groups = new Set(c.checklists.map(g => g.id));
      for (const key of ['checklists', 'checklist', 'comments', 'attachments']) {
        visit(c, key, here + '.', (row, at) => {
          check(row.cardId === c.id, at + '.cardId');
          if (key === 'checklist' && row.checklistId !== null)
            check(groups.has(row.checklistId), at + '.checklistId');
          if (key === 'comments' && members.has(row.userId))
            check(row.email.toLowerCase() === members.get(row.userId).toLowerCase(), at + '.email');
          if (key === 'attachments') {
            check(row.url === '/api/attachments/' + row.id + '/download', at + '.url');
            if (isV1) check(row.objectKey !== undefined, at + '.objectKey', 'required in v1 export');
            if (row.objectKey !== undefined) {
              check(!seenObjectKeys.has(row.objectKey), at + '.objectKey', 'duplicate objectKey');
              seenObjectKeys.add(row.objectKey);
            }
          }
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
      if (c.cardMemberIds !== undefined) {
        const cardMembers = new Set(c.cardMemberIds);
        check(cardMembers.size === c.cardMemberIds.length, here + '.cardMemberIds', 'duplicate id');
        for (const id of cardMembers)
          check(members.has(id) && assigned.has(id), here + '.cardMemberIds');
        for (const id of assigned)
          check(cardMembers.has(id) || id === c.assigneeId, here + '.assigneeIds');
      }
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
  const stats = statSync(process.argv[2]);
  if (stats.size > MAX_EXPORT_BYTES) throw new Error('Export file exceeds 10 MiB limit');
  const source = readFileSync(process.argv[2], 'utf8');
  if (exceedsJsonDepth(source, MAX_JSON_DEPTH)) {
    throw new Error('JSON nesting exceeds maximum depth');
  }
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
