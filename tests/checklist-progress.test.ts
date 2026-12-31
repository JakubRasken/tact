import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { CardBadges } from '../apps/web/src/card/Badges';
import { Checklists } from '../apps/web/src/card/Sections';
const useCard = vi.hoisted(() => vi.fn());

vi.mock('../apps/web/src/card/model', async importOriginal => ({
  ...await importOriginal<typeof import('../apps/web/src/card/model')>(),
  useCard,
}));

it.each([
  { done: 0, total: 0, percent: 0 },
  { done: 0, total: 2, percent: 0 },
  { done: 1, total: 2, percent: 50 },
  { done: 2, total: 2, percent: 100 },
])('renders checklist progress for $done/$total', ({ done, total, percent }) => {
  const card = {
    id: 'card', listId: 'list', title: 'Probe', description: '', position: 1,
    completed: false, dueDate: null, assigneeId: null,
    badges: { done, total, labels: [], assigneeEmail: null, comments: 0, attachments: 0 },
    checklists: [{ id: 'group', title: 'Tasks' }],
    checklist: Array.from({ length: total }, (_, i) => ({
      id: String(i), checklistId: 'group', title: 'Task', completed: i < done,
    })),
  };
  useCard.mockReturnValue({ card });
  const detail = renderToStaticMarkup(createElement(Checklists));
  expect(detail).toContain(`<span>${percent}%</span>`);
  expect(detail).toContain(`value="${done}" max="${total || 1}"`);
  expect(detail).toContain(`data-done="${total > 0 && done === total}"`);
  const badge = renderToStaticMarkup(createElement(CardBadges, { card }));
  if (total) expect(badge).toContain(`${done}/${total}`);
  else expect(badge).toBe('');
});
