// @vitest-environment jsdom
import { createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { BoardDetail, Card, CardDetail, SearchPage } from '@tact/shared';
import App from '../apps/web/src/App';
import { client } from '../apps/web/src/lib/api';

const user = {
  id: '550e8400-e29b-41d4-a716-446655440000',
  email: 'owner@example.test',
  createdAt: '2026-01-01T00:00:00.000Z',
};
const board = { id: 'b', title: 'Release', role: 'owner' } as const;
function card(id: string, title: string, position: number): Card {
  return { id, title, position, listId: 'todo', description: '', completed: false,
    dueDate: null, assigneeId: null };
}
const first = card('a', 'Příprava', 1024);
const second = card('b2', 'Review', 2048);
const third = card('c', 'Publish', 3072);
const writes: unknown[] = [];
const unexpected: string[] = [];

// Mirror the raw JSON responses in routes/cards.ts and routes/details.ts.
// Refetches see the persisted state, independently of React Query's cache.
function mockApi() {
  let cards = [first, second, third];
  const comments: CardDetail['comments'] = [];
  return async (url: string, init: RequestInit = {}) => {
    const route = (init.method ?? 'GET') + ' ' + url;
    const body = init.body && JSON.parse(String(init.body));
    if (init.method !== 'GET') writes.push([route, body]);
    switch (route) {
      case 'GET /api/me': return Response.json(user);
      case 'GET /api/boards': return Response.json([board]);
      case 'GET /api/boards/b/members': return Response.json([{ ...user, role: board.role }]);
      case 'GET /api/boards/b':
        return Response.json({ ...board, lists: [
          { id: 'todo', boardId: 'b', title: 'To do', position: 1024, cards },
          { id: 'done', boardId: 'b', title: 'Done', position: 2048, cards: [] },
        ] } satisfies BoardDetail);
      case 'POST /api/lists/todo/cards': {
        const created = card('new', body.title, 4096);
        cards.push(created);
        return Response.json(created, { status: 201 });
      }
      case 'PATCH /api/cards/a/move': {
        const moved = { ...first, position: 2560 };
        cards = [second, moved, third];
        return Response.json(moved);
      }
      case 'GET /api/cards/a':
        return Response.json({ ...first, comments, members: [user], labels: [],
          availableLabels: [], assigneeIds: [], checklists: [], checklist: [],
          attachments: [] } satisfies CardDetail);
      case 'POST /api/cards/a/comments': {
        const comment = { id: 'note', cardId: 'a', userId: user.id, email: user.email,
          body: body.body, createdAt: user.createdAt, updatedAt: null };
        comments.push(comment);
        return Response.json(comment, { status: 201 });
      }
      case 'GET /api/search?q=P%C5%99%C3%AD&offset=0':
        return Response.json({ results: [{ id: first.id, title: first.title,
          boardId: board.id, boardTitle: board.title, listTitle: 'To do' }],
          nextOffset: null } satisfies SearchPage);
      default:
        unexpected.push(route);
        throw new Error(route);
    }
  };
}

function get(selector: string) {
  const node = document.querySelector<HTMLElement>(selector);
  if (!node) throw new Error('Missing ' + selector);
  return node;
}

async function type(label: string, value: string) {
  const field = await vi.waitFor(() => get(':is(input,textarea)[aria-label="' + label + '"]'));
  // Use the native setter so React observes an edit from outside its value tracker.
  const proto = field instanceof HTMLTextAreaElement ? HTMLTextAreaElement : HTMLInputElement;
  Object.getOwnPropertyDescriptor(proto.prototype, 'value')!.set!.call(field, value);
  field.dispatchEvent(new Event('input', { bubbles: true }));
  return field;
}

function order() {
  return Array.from(document.querySelectorAll('[data-card]'), el => el.getAttribute('data-card'));
}

let root: ReturnType<typeof createRoot>;
beforeEach(async () => {
  vi.stubGlobal('CSS', { escape: (id: string) => id });
  vi.stubGlobal('fetch', mockApi());
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  HTMLElement.prototype.scrollIntoView = vi.fn();
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  HTMLDialogElement.prototype.close = function () { this.open = false; };
  history.replaceState(null, '', '/boards/b');
  root = createRoot(document.body.appendChild(document.createElement('div')));
  root.render(createElement(App));
  await vi.waitFor(() => get('[data-card="a"]'));
});

afterEach(() => {
  root.unmount();
  document.body.replaceChildren();
  client.clear();
  vi.unstubAllGlobals();
  writes.length = 0;
  expect(unexpected.splice(0)).toEqual([]);
});

it('renders lists and ordered cards from the board response', () => {
  expect(get('[aria-label="To do"]').textContent).toContain(first.title);
  expect(get('[aria-label="Done"]').textContent).toContain('Done');
  expect(order()).toEqual(['a', 'b2', 'c']);
});

it('reuses the card request ID when the first response is lost', async () => {
  const send = fetch;
  let lost = false;
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    const response = await send(url, init);
    if (!lost && url === '/api/lists/todo/cards' && init?.method === 'POST') {
      lost = true;
      throw new TypeError('Connection lost');
    }
    return response;
  });
  get('[aria-label="Add card to To do"]').click();
  const field = await type('Card title', 'Retry');
  field.closest('form')!.requestSubmit();
  await vi.waitFor(() => {
    expect(lost).toBe(true);
    expect(field.hasAttribute('disabled')).toBe(false);
  });
  field.closest('form')!.requestSubmit();
  await vi.waitFor(() => expect(writes).toHaveLength(2));
  expect(writes[1]).toEqual(writes[0]);
});

it('creates a card and shows the persisted card', async () => {
  get('[aria-label="Add card to To do"]').click();
  const field = await type('Card title', 'Ship');
  field.closest('form')!.requestSubmit();
  await vi.waitFor(() => expect(get('[data-card="new"]').textContent).toContain('Ship'));
  expect(writes).toEqual([['POST /api/lists/todo/cards', { title: 'Ship', requestId: expect.any(String) }]]);
});

it('moves down between stable neighboring card IDs with Alt+ArrowDown', async () => {
  get('[data-card="a"]').dispatchEvent(new KeyboardEvent('keydown', {
    key: 'ArrowDown', altKey: true, bubbles: true,
  }));
  await vi.waitFor(() => {
    expect(writes).toEqual([['PATCH /api/cards/a/move', {
      listId: 'todo', previousCardId: 'b2', nextCardId: 'c',
    }]]);
    expect(order()).toEqual(['b2', 'a', 'c']);
  });
});

it('posts a comment and renders the refreshed discussion', async () => {
  get('[data-card="a"]').click();
  const field = await type('Write a comment', 'Ready for review');
  field.closest('form')!.requestSubmit();
  await vi.waitFor(() => expect(Array.from(document.querySelectorAll('dialog p'), p => p.textContent)).toContain('Ready for review'));
  expect(writes).toEqual([['POST /api/cards/a/comments', { body: 'Ready for review', requestId: expect.any(String) }]]);
});

it('filters board cards by case-insensitive Czech text', async () => {
  get('[aria-label="Filter"]').click();
  await type('Filter by keyword', 'PŘÍ');
  await vi.waitFor(() => expect(order()).toEqual(['a']));
});

it('sends trimmed Czech text to global search and renders its result link', async () => {
  get('button[aria-label="Search cards"]').click();
  await type('Search cards', ' Pří ');
  await vi.waitFor(() => expect(get('dialog a[href="/boards/b/cards/a"]').textContent).toContain(first.title));
});
