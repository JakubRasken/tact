import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';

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

function run(source: string) {
  const dir = mkdtempSync(join(tmpdir(), 'tact-verify-'));
  const path = join(dir, 'synthetic board.json');
  try {
    writeFileSync(path, source);
    const result = spawnSync(process.execPath, ['packages/shared/scripts/verify-export.mjs', path],
      { encoding: 'utf8' });
    expect(readFileSync(path, 'utf8')).toBe(source);
    return result;
  } finally {
    rmSync(dir, { recursive: true });
  }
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
])('rejects %s', (_, source, finding) => {
  const result = run(source);
  expect(result.status).toBe(1);
  expect(result.stderr).toContain(finding);
});
