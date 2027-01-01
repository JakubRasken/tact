// @vitest-environment jsdom
import { createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BoardDetail, Card, CardDetail } from '@tact/shared';
import App from '../apps/web/src/App';
import { client } from '../apps/web/src/lib/api';

const user = {
  id: '550e8400-e29b-41d4-a716-446655440000',
  email: 'owner@example.test',
  createdAt: '2026-01-01T00:00:00.000Z',
};

const boardMeta = { id: 'b', title: 'Audit Board', role: 'owner' } as const;

function makeCard(
  id: string,
  listId: string,
  title: string,
  position: number,
  extra: Partial<Card> = {},
): Card {
  return {
    id,
    listId,
    title,
    description: '',
    completed: false,
    dueDate: null,
    assigneeId: null,
    position,
    ...extra,
  };
}

function get(selector: string) {
  const node = document.querySelector<HTMLElement>(selector);
  if (!node) throw new Error('Missing ' + selector);
  return node;
}

function setFieldValue(field: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto =
    field instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement
      : HTMLInputElement;
  Object.getOwnPropertyDescriptor(proto.prototype, 'value')!.set!.call(
    field,
    value,
  );
  field.dispatchEvent(new Event('input', { bubbles: true }));
}

function setSelectValue(select: HTMLSelectElement, value: string) {
  Object.getOwnPropertyDescriptor(
    HTMLSelectElement.prototype,
    'value',
  )!.set!.call(select, value);
  select.dispatchEvent(new Event('change', { bubbles: true }));
}

describe('Board & card detail accessibility behavior', () => {
  let root: ReturnType<typeof createRoot>;
  let lists: BoardDetail['lists'];
  let writes: Array<[string, unknown]>;
  let unexpected: string[];

  function setupMockApi() {
    const c1 = makeCard('c1', 'todo', 'Fix focus order', 1024, {
      description: 'Check loading to loaded focus transition',
      dueDate: '2020-01-01',
      badges: {
        labels: [{ id: 'l1', boardId: 'b', name: 'A11y', color: '#4bce97' }],
        assigneeEmail: 'a@example.test',
        comments: 2,
        attachments: 1,
        total: 3,
        done: 1,
        assignees: [
          { id: 'u1', email: 'a@example.test' },
          { id: 'u2', email: 'b@example.test' },
          { id: 'u3', email: 'c@example.test' },
          { id: 'u4', email: 'd@example.test' },
        ],
      },
    });
    const c2 = makeCard('c2', 'todo', 'Second card', 2048);
    const c3 = makeCard('c3', 'done', 'Shipped card', 1024, { completed: true });

    lists = [
      { id: 'todo', boardId: 'b', title: 'To do', position: 1024, cards: [c1, c2] },
      { id: 'done', boardId: 'b', title: 'Done', position: 2048, cards: [c3] },
    ];
    writes = [];
    unexpected = [];

    return async (url: string, init: RequestInit = {}) => {
      const route = (init.method ?? 'GET') + ' ' + url;
      const body = init.body ? JSON.parse(String(init.body)) : undefined;
      if (init.method && init.method !== 'GET') writes.push([route, body]);

      switch (route) {
        case 'GET /api/me':
          return Response.json(user);
        case 'GET /api/boards':
          return Response.json([boardMeta]);
        case 'GET /api/boards/b/members':
          return Response.json([{ ...user, role: 'owner' }]);
        case 'GET /api/boards/b':
          return Response.json({
            ...boardMeta,
            lists: lists.map((l) => ({ ...l, cards: [...l.cards] })),
          } satisfies BoardDetail);
        case 'POST /api/lists/todo/cards': {
          const created = makeCard('c-new', 'todo', body.title, 3072);
          lists[0].cards.push(created);
          return Response.json(created, { status: 201 });
        }
        case 'PATCH /api/lists/todo/move': {
          lists = [lists[1], lists[0]];
          return Response.json(lists[1]);
        }
        case 'GET /api/cards/c1': {
          const current =
            lists.flatMap((l) => l.cards).find((c) => c.id === 'c1') ?? c1;
          return Response.json({
            ...current,
            comments: [
              {
                id: 'cm1',
                cardId: 'c1',
                userId: user.id,
                email: user.email,
                body: 'Looks good',
                createdAt: user.createdAt,
                updatedAt: null,
              },
            ],
            members: [user],
            labels: current.badges?.labels ?? [],
            availableLabels: current.badges?.labels ?? [],
            assigneeIds: [user.id],
            checklists: [],
            checklist: [],
            attachments: [],
          } satisfies CardDetail);
        }
        case 'PATCH /api/cards/c1/move': {
          const moving = lists.flatMap((l) => l.cards).find((c) => c.id === 'c1')!;
          for (const l of lists) {
            l.cards = l.cards.filter((c) => c.id !== 'c1');
          }
          const dest = lists.find((l) => l.id === body.listId)!;
          const updated = { ...moving, listId: dest.id };
          const insertIdx = body.nextCardId
            ? dest.cards.findIndex((c) => c.id === body.nextCardId)
            : dest.cards.length;
          dest.cards.splice(insertIdx < 0 ? dest.cards.length : insertIdx, 0, updated);
          return Response.json(updated);
        }
        case 'PATCH /api/cards/c1': {
          if (body.archived) {
            for (const l of lists) {
              l.cards = l.cards.filter((c) => c.id !== 'c1');
            }
            return new Response(null, { status: 204 });
          }
          return Response.json(c1);
        }
        default:
          unexpected.push(route);
          throw new Error('Unexpected route: ' + route);
      }
    };
  }

  beforeEach(async () => {
    vi.stubGlobal('CSS', { escape: (id: string) => id });
    vi.stubGlobal('fetch', setupMockApi());
    vi.stubGlobal('matchMedia', () => ({
      matches: false,
      addEventListener() {},
      removeEventListener() {},
    }));
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        disconnect() {}
      },
    );
    HTMLElement.prototype.scrollIntoView = vi.fn();
    HTMLDialogElement.prototype.showModal = function () {
      this.open = true;
    };
    HTMLDialogElement.prototype.close = function () {
      this.open = false;
    };
    history.replaceState(null, '', '/boards/b');
    root = createRoot(document.body.appendChild(document.createElement('div')));
    root.render(createElement(App));
    await vi.waitFor(() => get('[data-card="c1"] [data-card-open]'));
  });

  afterEach(() => {
    root.unmount();
    document.body.replaceChildren();
    client.clear();
    vi.unstubAllGlobals();
    expect(unexpected).toEqual([]);
  });

  it('renders board cards without nested interactive controls and exposes badges + list headings', () => {
    const cardEl = get('[data-card="c1"]');
    expect(cardEl.tagName).toBe('ARTICLE');
    expect(cardEl.getAttribute('role')).toBeNull();

    const openBtn = cardEl.querySelector<HTMLButtonElement>('[data-card-open]')!;
    const checkBtn = cardEl.querySelector<HTMLButtonElement>(
      'button[aria-label="Mark Fix focus order complete"]',
    )!;
    expect(openBtn).toBeTruthy();
    expect(checkBtn).toBeTruthy();
    // Neither button is nested inside the other.
    expect(openBtn.contains(checkBtn)).toBe(false);
    expect(checkBtn.contains(openBtn)).toBe(false);

    // Card open button references metadata via aria-describedby.
    const describedBy = (openBtn.getAttribute('aria-describedby') ?? '')
      .split(/\s+/)
      .filter(Boolean);
    const describedText = describedBy
      .map((id) => document.getElementById(id)?.textContent ?? '')
      .join(' ');
    expect(describedText).toContain('A11y');
    expect(describedText).toContain('Overdue');
    expect(describedText).toContain('2 comments');
    expect(describedText).toContain('1 attachment');
    expect(describedText).toContain('1 of 3 checklist items completed');

    // Overflow assignee count is labeled.
    expect(
      cardEl.querySelector('[aria-label="1 more assigned"]'),
    ).not.toBeNull();

    // Lists expose h2 headings and Workspace navigation landmark exists.
    const listHeadings = Array.from(
      document.querySelectorAll('[data-lane] h2'),
      (h) => h.textContent,
    );
    expect(listHeadings).toEqual(['To do', 'Done']);
    expect(
      document.querySelector('nav[aria-label="Workspace"]'),
    ).not.toBeNull();
  });

  it('supports operable list reordering via ListMenu and announces the move', async () => {
    const actionsBtn = get('button[aria-label="To do actions"]');
    actionsBtn.click();

    const menu = await vi.waitFor(() =>
      get('[role="dialog"][aria-label="To do actions"]'),
    );
    expect(menu.textContent).not.toContain('Move left');
    const moveRight = Array.from(menu.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'Move right',
    )!;
    expect(moveRight).toBeTruthy();

    moveRight.click();

    await vi.waitFor(() => {
      expect(writes).toContainEqual([
        'PATCH /api/lists/todo/move',
        { previousListId: 'done', nextListId: null },
      ]);
      const laneIds = Array.from(
        document.querySelectorAll('[data-lane]'),
        (el) => el.getAttribute('data-lane'),
      );
      expect(laneIds).toEqual(['done', 'todo']);
    });

    await vi.waitFor(() => {
      const status = document.querySelector('[role="status"][aria-live="polite"]');
      expect(status?.textContent).toContain('Moved list To do to position 2 of 2.');
      expect(document.activeElement).toBe(get('button[aria-label="To do actions"]'));
    });
  });

  it('restores focus to list actions button when canceling Rename modal and to Add card after submit', async () => {
    const actionsBtn = get('button[aria-label="To do actions"]');
    actionsBtn.focus();
    actionsBtn.click();

    const menu = await vi.waitFor(() =>
      get('[role="dialog"][aria-label="To do actions"]'),
    );
    const renameBtn = Array.from(menu.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'Rename',
    )!;
    renameBtn.click();

    const modal = await vi.waitFor(() => get('dialog[aria-label="Rename list"]'));
    const titleInput = modal.querySelector<HTMLInputElement>('input[aria-label="Title"]')!;
    // Input is associated with a visible <label>.
    const label = modal.querySelector(`label[for="${titleInput.id}"]`);
    expect(label?.textContent).toBe('Title');

    const cancelBtn = Array.from(modal.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'Cancel',
    )!;
    cancelBtn.click();

    await vi.waitFor(() => {
      expect(document.querySelector('dialog[aria-label="Rename list"]')).toBeNull();
      expect(document.activeElement).toBe(actionsBtn);
    });

    // Submitting Composer for a new card returns focus to Add card button.
    const addCardBtn = get('button[aria-label="Add card to To do"]');
    addCardBtn.click();
    const composerInput = (await vi.waitFor(() =>
      get('input[aria-label="Card title"]'),
    )) as HTMLInputElement;
    setFieldValue(composerInput, 'Keyboard added');
    composerInput.closest('form')!.requestSubmit();
    await vi.waitFor(() => {
      expect(document.querySelector('input[aria-label="Card title"]')).toBeNull();
      expect(document.activeElement).toBe(addCardBtn);
    });
  });

  it('manages focus cleanly when opening, hiding comments, moving, and closing a card dialog', async () => {
    const cardBtn = get('[data-card="c1"] [data-card-open]');
    cardBtn.focus();
    cardBtn.click();

    const titleBtn = (await vi.waitFor(() =>
      get('dialog[aria-label="Card details: Fix focus order"] [data-card-title]'),
    )) as HTMLButtonElement;
    const dialog = get('dialog[aria-label="Card details: Fix focus order"]');
    await vi.waitFor(() => {
      expect(document.activeElement).toBe(titleBtn);
    });

    // Hiding comments returns focus to the header Comments toggle button.
    const hideCommentsBtn = dialog.querySelector<HTMLButtonElement>(
      'button[aria-label="Hide comments"]',
    )!;
    hideCommentsBtn.click();
    await vi.waitFor(() => {
      expect(document.activeElement).toBe(
        dialog.querySelector('button[aria-label="Comments"]'),
      );
    });

    // Closing card restores focus to the board card button.
    const closeBtn = dialog.querySelector<HTMLButtonElement>(
      'button[aria-label="Close card"]',
    )!;
    closeBtn.click();
    await vi.waitFor(() => {
      expect(
        document.querySelector('dialog[aria-label="Card details: Fix focus order"]'),
      ).toBeNull();
      expect(document.activeElement).toBe(get('[data-card="c1"] [data-card-open]'));
    });
  });

  it('operably moves a card to another list/position from Card actions and restores focus to the moved card on close', async () => {
    const cardBtn = get('[data-card="c1"] [data-card-open]');
    cardBtn.focus();
    cardBtn.click();
    await vi.waitFor(() => get('dialog [data-card-title]'));

    get('dialog button[aria-label="Card actions"]').click();

    const moveRow = await vi.waitFor(() => {
      const btn = Array.from(
        document.querySelectorAll<HTMLButtonElement>(
          '[role="dialog"][aria-label="Card actions"] button',
        ),
      ).find((b) => b.textContent?.includes('Move card'));
      if (!btn) throw new Error('Missing Move card row');
      return btn;
    });
    moveRow.click();

    const form = await vi.waitFor(() => {
      const el = document.querySelector<HTMLFormElement>(
        '[role="dialog"][aria-label="Card actions"] form',
      );
      if (!el) throw new Error('Missing move form');
      return el;
    });
    const selects = form.querySelectorAll('select');
    expect(selects).toHaveLength(2);
    const [listSelect, posSelect] = selects;

    // Move c1 to Done at position 1 (before c3).
    setSelectValue(listSelect, 'done');
    await vi.waitFor(() => expect(listSelect.value).toBe('done'));
    setSelectValue(posSelect, '1');
    await vi.waitFor(() => expect(posSelect.value).toBe('1'));
    form.requestSubmit();

    await vi.waitFor(() => {
      expect(writes).toContainEqual([
        'PATCH /api/cards/c1/move',
        { listId: 'done', previousCardId: null, nextCardId: 'c3' },
      ]);
      // Card c1 is now rendered inside the Done lane.
      expect(
        get('[data-lane="done"]').querySelector('[data-card="c1"]'),
      ).not.toBeNull();
    });

    // Closing the dialog restores focus to c1 in its NEW lane (not body).
    get('dialog button[aria-label="Close card"]').click();
    await vi.waitFor(() => {
      expect(document.querySelector('dialog')).toBeNull();
      expect(document.activeElement).toBe(
        get('[data-lane="done"] [data-card="c1"] [data-card-open]'),
      );
    });
  });

  it('moves focus to a remaining card in the lane when archiving an open card', async () => {
    const cardBtn = get('[data-card="c1"] [data-card-open]');
    cardBtn.focus();
    cardBtn.click();
    await vi.waitFor(() => get('dialog [data-card-title]'));

    get('dialog button[aria-label="Card actions"]').click();
    const archiveRow = await vi.waitFor(() => {
      const btn = Array.from(
        document.querySelectorAll<HTMLButtonElement>(
          '[role="dialog"][aria-label="Card actions"] button',
        ),
      ).find((b) => b.textContent?.trim() === 'Archive');
      if (!btn) throw new Error('Missing Archive row');
      return btn;
    });
    archiveRow.click();

    const confirmModal = await vi.waitFor(() =>
      get('dialog[aria-label="Archive this card?"]'),
    );
    const confirmArchive = Array.from(confirmModal.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'Archive',
    )!;
    confirmArchive.click();

    await vi.waitFor(() => {
      expect(document.querySelector('dialog')).toBeNull();
      expect(document.activeElement).toBe(
        get('[data-lane="todo"] [data-card="c2"] [data-card-open]'),
      );
    });
  });
});
