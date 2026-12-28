import { calendarCards, findBoardCard, tableRows } from '../apps/web/src/board/selectors';
import { MutationObserver, QueryClient } from '@tanstack/react-query';
import { boardMove } from '../apps/web/src/board/move';
import { boardQueryKey } from '../apps/web/src/board/keys';
import { describe, expect, it, vi } from 'vitest';
import type { BoardDetail, Card } from '@tact/shared';
import { planInsertion } from '../apps/api/src/lib/order';
import { projectMove } from '../apps/web/src/board/drag';
import { emptyFilter, filterBoard } from '../apps/web/src/board/filters';

function makeCard(id: string, listId: string, title: string, position: number): Card {
  return {
    id,
    listId,
    title,
    description: '',
    completed: false,
    dueDate: null,
    assigneeId: null,
    position,
  };
}

function makeBoard(): BoardDetail {
  return {
    id: 'board-1',
    title: 'Filtered Board',
    role: 'owner',
    lists: [
      {
        id: 'list-a',
        boardId: 'board-1',
        title: 'Todo',
        position: 1024,
        cards: [
          makeCard('h0', 'list-a', 'Hidden A0', 1024),
          makeCard('v0', 'list-a', 'Match A1', 2048),
          makeCard('h1', 'list-a', 'Hidden A2', 3072),
          makeCard('v1', 'list-a', 'Match A3', 4096),
          makeCard('h2', 'list-a', 'Hidden A4', 5120),
        ],
      },
      {
        id: 'list-b',
        boardId: 'board-1',
        title: 'Doing',
        position: 2048,
        cards: [
          makeCard('b-h0', 'list-b', 'Hidden B0', 1024),
          makeCard('b-v0', 'list-b', 'Match B1', 2048),
          makeCard('b-h1', 'list-b', 'Hidden B2', 3072),
          makeCard('b-v1', 'list-b', 'Match B3', 4096),
          makeCard('b-h2', 'list-b', 'Hidden B4', 5120),
        ],
      },
      {
        id: 'list-c',
        boardId: 'board-1',
        title: 'Done',
        position: 3072,
        cards: [
          makeCard('c-h0', 'list-c', 'Hidden C0', 1024),
          makeCard('c-h1', 'list-c', 'Hidden C1', 2048),
        ],
      },
    ],
  };
}

describe('projectMove with active filters', () => {
  it('computes real adjacent neighbors when dropping between visible cards separated by hidden cards', () => {
    const full = makeBoard();
    const visible = filterBoard(full, { ...emptyFilter, keyword: 'Match' });
    const dragged = full.lists[0].cards[1]; // v0

    // Drop v0 into list-b between b-v0 and b-v1 (visible index 1)
    const update = projectMove(
      full,
      { kind: 'card', item: dragged },
      { listId: 'list-b', index: 1 },
      visible,
    );
    expect(update).toBeDefined();
    expect(update!.body).toEqual({
      listId: 'list-b',
      previousCardId: 'b-h1',
      nextCardId: 'b-v1',
    });

    // Backend planInsertion must accept these neighbors against the unfiltered list.
    const siblings = full.lists[1].cards.map((c) => ({ id: c.id, position: c.position }));
    expect('previousCardId' in update!.body).toBe(true);
    if ('previousCardId' in update!.body) {
      expect(
        planInsertion(
          siblings,
          update!.body.previousCardId,
          update!.body.nextCardId,
        ),
      ).toEqual({ ok: true, insertIndex: 3 });
    }

    // Optimistic state must preserve all hidden cards in both lists.
    expect(update!.next.lists[0].cards.map((c) => c.id)).toEqual(['h0', 'h1', 'v1', 'h2']);
    expect(update!.next.lists[1].cards.map((c) => c.id)).toEqual([
      'b-h0',
      'b-v0',
      'b-h1',
      'v0',
      'b-v1',
      'b-h2',
    ]);
  });

  it('computes real neighbors when dropping at the top or bottom of a filtered list', () => {
    const full = makeBoard();
    const visible = filterBoard(full, { ...emptyFilter, keyword: 'Match' });
    const dragged = full.lists[0].cards[1]; // v0

    // Drop at top of list-b (before b-v0, after hidden b-h0)
    const topUpdate = projectMove(
      full,
      { kind: 'card', item: dragged },
      { listId: 'list-b', index: 0 },
      visible,
    );
    expect(topUpdate!.body).toEqual({
      listId: 'list-b',
      previousCardId: 'b-h0',
      nextCardId: 'b-v0',
    });

    // Drop at end of list-b (after b-v1, before hidden b-h2)
    const bottomUpdate = projectMove(
      full,
      { kind: 'card', item: dragged },
      { listId: 'list-b', index: 2 },
      visible,
    );
    expect(bottomUpdate!.body).toEqual({
      listId: 'list-b',
      previousCardId: 'b-v1',
      nextCardId: 'b-h2',
    });
  });

  it('appends after hidden cards when dropping into a list with zero visible cards', () => {
    const full = makeBoard();
    const visible = filterBoard(full, { ...emptyFilter, keyword: 'Match' });
    const dragged = full.lists[0].cards[1]; // v0

    const update = projectMove(
      full,
      { kind: 'card', item: dragged },
      { listId: 'list-c', index: 0 },
      visible,
    );
    expect(update!.body).toEqual({
      listId: 'list-c',
      previousCardId: 'c-h1',
      nextCardId: null,
    });
    expect(update!.next.lists[2].cards.map((c) => c.id)).toEqual(['c-h0', 'c-h1', 'v0']);
  });

  it('reorders cards within the same filtered list and ignores visual no-ops', () => {
    const full = makeBoard();
    const visible = filterBoard(full, { ...emptyFilter, keyword: 'Match' });
    const v0 = full.lists[0].cards[1];

    // Dropping v0 back at its own visible index 0 is a no-op.
    expect(
      projectMove(full, { kind: 'card', item: v0 }, { listId: 'list-a', index: 0 }, visible),
    ).toBeUndefined();

    // Moving v0 down past v1 (visible index 1) places it right after v1.
    const movedDown = projectMove(
      full,
      { kind: 'card', item: v0 },
      { listId: 'list-a', index: 1 },
      visible,
    );
    expect(movedDown!.body).toEqual({
      listId: 'list-a',
      previousCardId: 'v1',
      nextCardId: 'h2',
    });
    expect(movedDown!.next.lists[0].cards.map((c) => c.id)).toEqual([
      'h0',
      'h1',
      'v1',
      'v0',
      'h2',
    ]);
  });
});

it('resolves hidden cards on the full board and preserves view ordering', () => {
  const board = makeBoard();
  const first = board.lists[0].cards[0];
  const last = board.lists[2].cards[1];
  first.dueDate = last.dueDate = '2026-12-28';
  const visible = filterBoard(board, { ...emptyFilter, keyword: 'Match' });
  expect(findBoardCard(visible, last.id)).toBeUndefined();
  expect(findBoardCard(board, last.id)).toBe(last);
  expect(findBoardCard(board, 'missing')).toBeUndefined();
  expect(tableRows(visible).map(({ card, listTitle }) => [card.id, listTitle])).toEqual([
    ['v0', 'Todo'], ['v1', 'Todo'], ['b-v0', 'Doing'], ['b-v1', 'Doing'],
  ]);
  const { byDate, unscheduled } = calendarCards(board);
  expect(byDate.get('2026-12-28')).toEqual([first, last]);
  expect(unscheduled).toBe(10);
});

describe('optimistic board moves', () => {
  function setup() {
    const cache = new QueryClient();
    const board = makeBoard();
    const key = boardQueryKey(board.id);
    cache.setQueryData(key, board);
    const report = vi.fn();
    const moves = boardMove(cache, board, report);
    const update = projectMove(board, { kind: 'card', item: board.lists[0].cards[1] },
      { listId: 'list-b', index: 1 })!;
    let fail!: (error: Error) => void;
    const pending = new Promise<void>((_, reject) => { fail = reject; });
    const mutationFn = vi.fn(() => pending);
    const observer = new MutationObserver(cache, { ...moves.options, mutationFn });
    const submit = () => moves.submit(update, observer.mutate);
    return { cache, board, key, report, update, fail, mutationFn, submit };
  }

  it('restores the original board and surfaces a network failure', async () => {
    const { cache, board, key, report, update, fail, mutationFn, submit } = setup();
    const result = submit();
    await vi.waitFor(() => expect(mutationFn).toHaveBeenCalledOnce());
    expect(cache.getQueryData(key)).toEqual(update.next);
    fail(new TypeError('offline'));
    await expect(result).rejects.toThrow('offline');
    expect(cache.getQueryData(key)).toEqual(board);
    expect(report).toHaveBeenCalledWith('offline');
  });

  it('blocks a second submission before React can render pending state', async () => {
    const { submit, fail, mutationFn } = setup();
    const first = submit();
    expect(submit()).toBeUndefined();
    await vi.waitFor(() => expect(mutationFn).toHaveBeenCalledOnce());
    fail(new TypeError('offline'));
    await expect(first).rejects.toThrow('offline');
    expect(mutationFn).toHaveBeenCalledOnce();
  });

  it('keeps a newer board refresh when an older move fails late', async () => {
    const { cache, board, key, fail, mutationFn, submit } = setup();
    const result = submit();
    await vi.waitFor(() => expect(mutationFn).toHaveBeenCalledOnce());
    const refreshed = makeBoard();
    refreshed.lists[0].cards[0].title = 'Newer edit';
    cache.setQueryData(key, refreshed);
    fail(new TypeError('offline'));
    await expect(result).rejects.toThrow('offline');
    expect(cache.getQueryData(key)).toEqual(refreshed);
    expect(refreshed).not.toEqual(board);
  });
});
