import { expect, it } from 'vitest';
import { runExportVerifier as run } from './run-export-verifier';

const time = '2026-01-01T00:00:00.000Z';
const member = { id: 'm', email: 'owner@example.invalid' };
const board = {
  id: 'b', title: 'Board', description: '', archived: false, archivedAt: null,
  role: 'owner', starred: false, members: [{ ...member, role: 'owner' }], availableLabels: [],
};
const author = { userId: 'm', cardId: 'c', createdAt: time };
const card = {
  id: 'c', listId: 'l', title: 'Task', description: '', position: 1, updatedAt: time,
  completed: false, archived: false, startDate: null, dueDate: null,
  coverColor: null, coverAttachmentId: 'a', assigneeId: 'm', assigneeIds: ['m'],
  badges: { total: 1, done: 0, comments: 1, attachments: 1, labels: [],
    assigneeEmail: member.email, assignees: [member] },
  checklists: [{ id: 'g', cardId: 'c', title: 'Steps', position: 1 }],
  checklist: [{ id: 'i', checklistId: 'g', cardId: 'c', title: 'Step', position: 1, completed: false }],
  comments: [{ ...author, id: 'x', body: 'Hello', email: member.email, updatedAt: null }],
  attachments: [{ ...author, id: 'a', filename: 'test.txt', contentType: 'text/plain',
    size: 12, url: '/api/attachments/a/download' }],
};
const list = { id: 'l', boardId: 'b', title: 'List', position: 1,
  archived: true, archivedAt: time, createdAt: time, updatedAt: time };

function file(overrides = {}) {
  return JSON.stringify({ ...board, lists: [{ ...list, cards: [{ ...card, ...overrides }] }] });
}

function v1File(boardOverrides: Record<string, unknown> = {}, cardOverrides: Record<string, unknown> = {}) {
  return JSON.stringify({
    formatVersion: 1,
    omissions: {
      attachmentBytes: 'Metadata only.',
      otherMemberStars: 'Caller star only.',
      userAccounts: 'Excluded.',
    },
    createdAt: time,
    updatedAt: time,
    ...board,
    members: [{ ...member, role: 'owner', createdAt: time }],
    ...boardOverrides,
    lists: [{
      ...list,
      cards: [{
        ...card,
        createdAt: time,
        archivedAt: null,
        cardMemberIds: ['m'],
        attachments: [{ ...card.attachments[0], objectKey: 'cards/c/a' }],
        ...cardOverrides,
      }],
    }],
  });
}

it('accepts a minimal board', () => {
  const result = run(JSON.stringify({ ...board, lists: [] }));
  expect(result.status).toBe(0);
  expect(result.stdout).toContain('lists=0 cards=0');
});

it('counts active cards inside archived lists', () => {
  const result = run(file());
  expect(result.status).toBe(0);
  expect(result.stdout).toContain('lists=1 cards=1 checklists=1 checklistItems=1 comments=1 attachments=1');
});

it('accepts a complete v1 export with all v1 metadata fields', () => {
  const result = run(v1File());
  expect(result.status, result.stderr).toBe(0);
  expect(result.stdout).toContain('lists=1 cards=1 checklists=1 checklistItems=1 comments=1 attachments=1');
});

it.each([
  ['dangling list', file({ listId: 'missing' }), 'listId'],
  ['wrong comment parent', file({ comments: [{ ...card.comments[0], cardId: 'other' }] }), 'comments[0].cardId'],
  ['missing group', file({ checklists: [] }), 'checklistId'],
  ['duplicate id', file({ comments: [...card.comments, ...card.comments] }), 'duplicate id'],
  ['missing body', file({ comments: [{ ...card.comments[0], body: undefined }] }), 'comments.0.body'],
  ['invalid size', file({ attachments: [{ ...card.attachments[0], size: -1 }] }), 'attachments.0.size'],
  ['archive mismatch', JSON.stringify({ ...board, archived: true, lists: [] }), 'inconsistent archivedAt'],
  ['missing comments', file({ comments: [] }), 'count mismatch'],
  ['malformed JSON', '{bad}', 'Malformed JSON'],
  ['truncated file', file().slice(0, -5), 'truncated'],
  ['extra board field', JSON.stringify({ ...board, lists: [], unexpected: true }), 'Unrecognized key'],
  ['extra card field', file({ unexpected: 1 }), 'Unrecognized key'],
  ['unsupported formatVersion', v1File({ formatVersion: 2 }), 'formatVersion'],
  ['v1 missing omissions', v1File({ omissions: undefined }), 'omissions: required in v1 export'],
  ['card archivedAt mismatch', v1File({}, { archived: true, archivedAt: null }), 'inconsistent archivedAt'],
  ['duplicate member email', v1File({ members: [{ id: 'm', email: 'owner@example.invalid', role: 'owner', createdAt: time }, { id: 'm2', email: 'OWNER@example.invalid', role: 'member', createdAt: time }] }), 'duplicate email'],
  ['board with zero owners', v1File({ members: [{ id: 'm', email: 'owner@example.invalid', role: 'member', createdAt: time }] }), 'missing owner'],
  ['invalid cardMemberIds', v1File({}, { cardMemberIds: ['missing'] }), 'cardMemberIds'],
  ['comment email mismatch with member', v1File({}, { comments: [{ ...card.comments[0], email: 'other@example.invalid' }] }), 'comments[0].email'],
  ['deeply nested JSON', '['.repeat(20) + ']'.repeat(20), 'maximum depth'],
])('rejects %s', (_, source, finding) => {
  const result = run(source);
  expect(result.status).toBe(1);
  expect(result.stderr).toContain(finding);
});
