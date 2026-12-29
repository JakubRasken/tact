import { calendarCards, findBoardCard, tableRows } from '../apps/web/src/board/selectors';
import { MutationObserver, QueryClient } from '@tanstack/react-query';
import { boardMove } from '../apps/web/src/board/move';
import { boardQueryKey } from '../apps/web/src/board/keys';
import { describe, expect, it, vi } from 'vitest';
import type { BoardDetail, Card } from '@tact/shared';
import { computePlacement, planInsertion } from '../apps/api/src/lib/order';
import { detectColumn, projectMove, targetFor } from '../apps/web/src/board/drag';
import { emptyFilter, filterBoard } from '../apps/web/src/board/filters';
import { edgeDirection, slideDuration } from '../apps/web/src/board/useEdgeScroll';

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

type DetectArgs = Parameters<typeof detectColumn>[0];
type DragEventArg = Parameters<typeof targetFor>[0];

function makeDragEvent(
  collisions: DragEventArg['collisions'] | undefined,
): DragEventArg {
  return { collisions } as unknown as DragEventArg;
}

interface Box {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

interface CardBox {
  id: string;
  top: number;
  height: number;
}

function makeRect(box: Box): DOMRect {
  return {
    ...box,
    x: box.left,
    y: box.top,
    width: box.right - box.left,
    height: box.bottom - box.top,
    toJSON: () => ({}),
  };
}

function makeLaneContainer(
  id: string,
  rect: Box | null,
  cards: CardBox[] = [],
): DetectArgs['droppableContainers'][number] {
  const node =
    rect === null
      ? null
      : ({
          getBoundingClientRect: () => makeRect(rect),
          querySelectorAll: (selector: string) => {
            if (selector !== '[data-card]') return [];
            return cards.map((card) => ({
              dataset: { card: card.id },
              getBoundingClientRect: () =>
                makeRect({
                  left: rect.left,
                  right: rect.right,
                  top: card.top,
                  bottom: card.top + card.height,
                }),
            }));
          },
        } as unknown as HTMLElement);

  return {
    id,
    key: id,
    data: { current: undefined },
    disabled: false,
    node: { current: node },
    rect: { current: null },
  };
}

function makeDetectArgs(options: {
  point: { x: number; y: number } | null;
  containers: DetectArgs['droppableContainers'];
  activeId?: string;
  activeKind?: 'card' | 'list';
}): DetectArgs {
  return {
    active: {
      id: options.activeId ?? 'dragged',
      data: {
        current: options.activeKind ? { kind: options.activeKind } : undefined,
      },
      rect: { current: { initial: null, translated: null } },
    },
    collisionRect: { width: 0, height: 0, top: 0, left: 0, bottom: 0, right: 0 },
    droppableRects: new Map(),
    droppableContainers: options.containers,
    pointerCoordinates: options.point,
  };
}

function makeCustomBoard(
  lists: Array<{ id: string; title?: string; position: number; cards: Card[] }>,
): BoardDetail {
  return {
    id: 'board-custom',
    title: 'Custom Board',
    role: 'owner',
    lists: lists.map((list) => ({
      id: list.id,
      boardId: 'board-custom',
      title: list.title ?? list.id,
      position: list.position,
      cards: list.cards,
    })),
  };
}

function expectValidListMove(
  board: BoardDetail,
  listId: string,
  targetListId: string,
) {
  const source = board.lists.find((l) => l.id === listId)!;
  const update = projectMove(
    board,
    { kind: 'list', item: source },
    { listId: targetListId, index: 0 },
  );
  expect(update).toBeDefined();
  const move = update!;
  expect(move.path).toBe(`/lists/${listId}/move`);
  expect('previousListId' in move.body).toBe(true);
  if (!('previousListId' in move.body)) {
    throw new Error('Expected list move body');
  }
  const siblings = board.lists
    .filter((l) => l.id !== listId)
    .map((l) => ({ id: l.id, position: l.position }));
  const plan = planInsertion(
    siblings,
    move.body.previousListId,
    move.body.nextListId,
  );
  expect(plan.ok).toBe(true);
  if (!plan.ok) {
    throw new Error('Expected valid list insertion plan');
  }
  const placement = computePlacement(siblings, plan.insertIndex);
  return { move, body: move.body, plan, placement };
}

function expectValidCardMove(
  board: BoardDetail,
  card: Card,
  target: { listId: string; index: number },
  visibleBoard: BoardDetail = board,
) {
  const update = projectMove(
    board,
    { kind: 'card', item: card },
    target,
    visibleBoard,
  );
  expect(update).toBeDefined();
  const move = update!;
  expect(move.path).toBe(`/cards/${card.id}/move`);
  expect('previousCardId' in move.body).toBe(true);
  if (!('previousCardId' in move.body)) {
    throw new Error('Expected card move body');
  }
  const destList = board.lists.find((l) => l.id === target.listId)!;
  const siblings = destList.cards
    .filter((c) => c.id !== card.id)
    .map((c) => ({ id: c.id, position: c.position }));
  const plan = planInsertion(
    siblings,
    move.body.previousCardId,
    move.body.nextCardId,
  );
  expect(plan.ok).toBe(true);
  if (!plan.ok) {
    throw new Error('Expected valid card insertion plan');
  }
  const placement = computePlacement(siblings, plan.insertIndex);
  return { move, body: move.body, plan, placement };
}

describe('detectColumn', () => {
  it('returns no collisions when pointer coordinates, containers, or DOM nodes are missing', () => {
    const lane = makeLaneContainer('l1', { left: 0, right: 200, top: 0, bottom: 400 });

    expect(
      detectColumn(makeDetectArgs({ point: null, containers: [lane], activeKind: 'card' })),
    ).toEqual([]);
    expect(
      detectColumn(makeDetectArgs({ point: { x: 50, y: 50 }, containers: [], activeKind: 'card' })),
    ).toEqual([]);
    expect(
      detectColumn(
        makeDetectArgs({
          point: { x: 50, y: 50 },
          containers: [makeLaneContainer('unmounted', null)],
          activeKind: 'card',
        }),
      ),
    ).toEqual([]);
    expect(
      detectColumn(
        makeDetectArgs({
          point: { x: 50, y: 50 },
          containers: [makeLaneContainer('unmounted', null), lane],
          activeKind: 'card',
        }),
      ),
    ).toEqual([{ id: 'l1', data: { index: 0 } }]);
  });

  it('enforces the 7px horizontal lane tolerance and strict vertical bounds', () => {
    const lane = makeLaneContainer('l1', { left: 100, right: 300, top: 50, bottom: 450 });
    const probe = (x: number, y: number) =>
      detectColumn(makeDetectArgs({ point: { x, y }, containers: [lane], activeKind: 'card' }));

    expect(probe(93, 200)).toEqual([{ id: 'l1', data: { index: 0 } }]);
    expect(probe(92.99, 200)).toEqual([]);
    expect(probe(307, 200)).toEqual([{ id: 'l1', data: { index: 0 } }]);
    expect(probe(307.01, 200)).toEqual([]);

    expect(probe(200, 50)).toEqual([{ id: 'l1', data: { index: 0 } }]);
    expect(probe(200, 49.99)).toEqual([]);
    expect(probe(200, 450)).toEqual([{ id: 'l1', data: { index: 0 } }]);
    expect(probe(200, 450.01)).toEqual([]);
  });

  it('computes insertion indices for empty, single-card, multi-card, and tied-midpoint lists', () => {
    const box: Box = { left: 0, right: 280, top: 0, bottom: 600 };

    // Empty list
    const emptyLane = makeLaneContainer('empty', box, []);
    expect(
      detectColumn(
        makeDetectArgs({ point: { x: 100, y: 200 }, containers: [emptyLane], activeKind: 'card' }),
      ),
    ).toEqual([{ id: 'empty', data: { index: 0 } }]);

    // Single-card list (midpoint = 140)
    const singleLane = makeLaneContainer('single', box, [{ id: 'c1', top: 100, height: 80 }]);
    const probeSingle = (y: number) =>
      detectColumn(
        makeDetectArgs({ point: { x: 100, y }, containers: [singleLane], activeKind: 'card' }),
      );
    expect(probeSingle(0)).toEqual([{ id: 'single', data: { index: 0 } }]);
    expect(probeSingle(139.5)).toEqual([{ id: 'single', data: { index: 0 } }]);
    expect(probeSingle(140)).toEqual([{ id: 'single', data: { index: 1 } }]);
    expect(probeSingle(500)).toEqual([{ id: 'single', data: { index: 1 } }]);

    // Multi-card list (midpoints: 140, 220, 310)
    const multiLane = makeLaneContainer('multi', box, [
      { id: 'c1', top: 100, height: 80 },
      { id: 'c2', top: 190, height: 60 },
      { id: 'c3', top: 260, height: 100 },
    ]);
    const probeMulti = (y: number) =>
      detectColumn(
        makeDetectArgs({ point: { x: 100, y }, containers: [multiLane], activeKind: 'card' }),
      );
    expect(probeMulti(50)).toEqual([{ id: 'multi', data: { index: 0 } }]);
    expect(probeMulti(139)).toEqual([{ id: 'multi', data: { index: 0 } }]);
    expect(probeMulti(140)).toEqual([{ id: 'multi', data: { index: 1 } }]);
    expect(probeMulti(219)).toEqual([{ id: 'multi', data: { index: 1 } }]);
    expect(probeMulti(220)).toEqual([{ id: 'multi', data: { index: 2 } }]);
    expect(probeMulti(309)).toEqual([{ id: 'multi', data: { index: 2 } }]);
    expect(probeMulti(310)).toEqual([{ id: 'multi', data: { index: 3 } }]);
    expect(probeMulti(550)).toEqual([{ id: 'multi', data: { index: 3 } }]);

    // Tied midpoints (overlapping/stacked cards) and zero-height cards
    const tiedLane = makeLaneContainer('tied', box, [
      { id: 't1', top: 100, height: 40 },
      { id: 't2', top: 100, height: 40 },
      { id: 'z1', top: 200, height: 0 },
    ]);
    const probeTied = (y: number) =>
      detectColumn(
        makeDetectArgs({ point: { x: 100, y }, containers: [tiedLane], activeKind: 'card' }),
      );
    expect(probeTied(119)).toEqual([{ id: 'tied', data: { index: 0 } }]);
    expect(probeTied(120)).toEqual([{ id: 'tied', data: { index: 2 } }]);
    expect(probeTied(199)).toEqual([{ id: 'tied', data: { index: 2 } }]);
    expect(probeTied(200)).toEqual([{ id: 'tied', data: { index: 3 } }]);
  });

  it('skips the active dragged card when computing the target insertion index', () => {
    const box: Box = { left: 0, right: 280, top: 0, bottom: 600 };
    const lane = makeLaneContainer('l1', box, [
      { id: 'c1', top: 100, height: 80 }, // mid 140
      { id: 'c2', top: 190, height: 80 }, // mid 230
      { id: 'c3', top: 280, height: 80 }, // mid 320
    ]);

    const probe = (activeId: string, y: number) =>
      detectColumn(
        makeDetectArgs({
          point: { x: 100, y },
          containers: [lane],
          activeId,
          activeKind: 'card',
        }),
      );

    // Dragging c1: remaining cards are [c2 (230), c3 (320)]
    expect(probe('c1', 150)).toEqual([{ id: 'l1', data: { index: 0 } }]);
    expect(probe('c1', 230)).toEqual([{ id: 'l1', data: { index: 1 } }]);
    expect(probe('c1', 320)).toEqual([{ id: 'l1', data: { index: 2 } }]);

    // Dragging c2: remaining cards are [c1 (140), c3 (320)]
    expect(probe('c2', 139)).toEqual([{ id: 'l1', data: { index: 0 } }]);
    expect(probe('c2', 200)).toEqual([{ id: 'l1', data: { index: 1 } }]);
    expect(probe('c2', 320)).toEqual([{ id: 'l1', data: { index: 2 } }]);

    // Single-card lane containing only the dragged card always resolves to index 0
    const soleLane = makeLaneContainer('sole', box, [{ id: 'only', top: 100, height: 80 }]);
    expect(
      detectColumn(
        makeDetectArgs({
          point: { x: 100, y: 500 },
          containers: [soleLane],
          activeId: 'only',
          activeKind: 'card',
        }),
      ),
    ).toEqual([{ id: 'sole', data: { index: 0 } }]);
  });

  it('always reports index 0 when dragging a list or when active drag metadata is absent', () => {
    const lane = makeLaneContainer(
      'l1',
      { left: 0, right: 280, top: 0, bottom: 600 },
      [
        { id: 'c1', top: 100, height: 80 },
        { id: 'c2', top: 200, height: 80 },
      ],
    );

    expect(
      detectColumn(
        makeDetectArgs({
          point: { x: 100, y: 500 },
          containers: [lane],
          activeId: 'l2',
          activeKind: 'list',
        }),
      ),
    ).toEqual([{ id: 'l1', data: { index: 0 } }]);

    expect(
      detectColumn(
        makeDetectArgs({
          point: { x: 100, y: 500 },
          containers: [lane],
          activeId: 'unknown',
        }),
      ),
    ).toEqual([{ id: 'l1', data: { index: 0 } }]);
  });

  it('breaks overlapping horizontal tolerance ties in container order and honors edgeLane overrides', () => {
    const l1 = makeLaneContainer('l1', { left: 0, right: 200, top: 0, bottom: 500 });
    const l2 = makeLaneContainer(
      'l2',
      { left: 210, right: 410, top: 0, bottom: 500 },
      [{ id: 'b1', top: 100, height: 80 }], // mid 140
    );

    // x=205 lies within both l1 (right+7 = 207) and l2 (left-7 = 203): first container wins.
    expect(
      detectColumn(
        makeDetectArgs({ point: { x: 205, y: 200 }, containers: [l1, l2], activeKind: 'card' }),
      ),
    ).toEqual([{ id: 'l1', data: { index: 0 } }]);
    expect(
      detectColumn(
        makeDetectArgs({ point: { x: 205, y: 200 }, containers: [l2, l1], activeKind: 'card' }),
      ),
    ).toEqual([{ id: 'l2', data: { index: 1 } }]);

    // x=208 is beyond l1's tolerance (207) but inside l2's tolerance (203).
    expect(
      detectColumn(
        makeDetectArgs({ point: { x: 208, y: 120 }, containers: [l1, l2], activeKind: 'card' }),
      ),
    ).toEqual([{ id: 'l2', data: { index: 0 } }]);

    // edgeLane pins collision to the incoming lane regardless of x, while still checking y and card midpoints.
    expect(
      detectColumn(
        makeDetectArgs({ point: { x: -50, y: 250 }, containers: [l1, l2], activeKind: 'card' }),
        'l2',
      ),
    ).toEqual([{ id: 'l2', data: { index: 1 } }]);
    expect(
      detectColumn(
        makeDetectArgs({ point: { x: 1000, y: 120 }, containers: [l1, l2], activeKind: 'card' }),
        'l2',
      ),
    ).toEqual([{ id: 'l2', data: { index: 0 } }]);
    expect(
      detectColumn(
        makeDetectArgs({ point: { x: 250, y: 501 }, containers: [l1, l2], activeKind: 'card' }),
        'l2',
      ),
    ).toEqual([]);
    expect(
      detectColumn(
        makeDetectArgs({ point: { x: 100, y: 200 }, containers: [l1, l2], activeKind: 'card' }),
        'missing',
      ),
    ).toEqual([]);
  });
});

describe('targetFor', () => {
  it('extracts listId and numeric index (including 0) from the first collision', () => {
    expect(
      targetFor(makeDragEvent([{ id: 'list-a', data: { index: 0 } }])),
    ).toEqual({ listId: 'list-a', index: 0 });

    expect(
      targetFor(
        makeDragEvent([
          { id: 'list-b', data: { index: 3 } },
          { id: 'list-c', data: { index: 1 } },
        ]),
      ),
    ).toEqual({ listId: 'list-b', index: 3 });

    expect(
      targetFor(makeDragEvent([{ id: 42, data: { index: 2 } }])),
    ).toEqual({ listId: '42', index: 2 });
  });

  it('returns undefined when collisions are missing, empty, or lack a numeric index', () => {
    expect(targetFor(makeDragEvent(null))).toBeUndefined();
    expect(targetFor(makeDragEvent(undefined))).toBeUndefined();
    expect(targetFor(makeDragEvent([]))).toBeUndefined();
    expect(targetFor(makeDragEvent([{ id: 'list-a' }]))).toBeUndefined();
    expect(targetFor(makeDragEvent([{ id: 'list-a', data: {} }]))).toBeUndefined();
    expect(
      targetFor(makeDragEvent([{ id: 'list-a', data: { index: '0' } }])),
    ).toBeUndefined();
    expect(
      targetFor(makeDragEvent([{ id: 'list-a', data: { index: null } }])),
    ).toBeUndefined();
    expect(
      targetFor(
        makeDragEvent([
          { id: 'list-a', data: {} },
          { id: 'list-b', data: { index: 1 } },
        ]),
      ),
    ).toBeUndefined();
  });
});

describe('projectMove - list ordering', () => {
  it('moves lists to the start, middle, end, and adjacent slots with valid backend neighbors', () => {
    const board = makeCustomBoard([
      { id: 'l1', position: 1024, cards: [] },
      { id: 'l2', position: 2048, cards: [] },
      { id: 'l3', position: 3072, cards: [] },
      { id: 'l4', position: 4096, cards: [] },
    ]);

    const firstToEnd = expectValidListMove(board, 'l1', 'l4');
    expect(firstToEnd.body).toEqual({ previousListId: 'l4', nextListId: null });
    expect(firstToEnd.move.next.lists.map((l) => l.id)).toEqual(['l2', 'l3', 'l4', 'l1']);
    expect(firstToEnd.placement).toEqual({ position: 5120, rebalanced: [] });

    const firstToMiddle = expectValidListMove(board, 'l1', 'l3');
    expect(firstToMiddle.body).toEqual({ previousListId: 'l3', nextListId: 'l4' });
    expect(firstToMiddle.move.next.lists.map((l) => l.id)).toEqual(['l2', 'l3', 'l1', 'l4']);
    expect(firstToMiddle.placement).toEqual({ position: 3584, rebalanced: [] });

    const lastToStart = expectValidListMove(board, 'l4', 'l1');
    expect(lastToStart.body).toEqual({ previousListId: null, nextListId: 'l1' });
    expect(lastToStart.move.next.lists.map((l) => l.id)).toEqual(['l4', 'l1', 'l2', 'l3']);
    expect(lastToStart.placement).toEqual({ position: 512, rebalanced: [] });

    const adjacentLeft = expectValidListMove(board, 'l3', 'l2');
    expect(adjacentLeft.body).toEqual({ previousListId: 'l1', nextListId: 'l2' });
    expect(adjacentLeft.move.next.lists.map((l) => l.id)).toEqual(['l1', 'l3', 'l2', 'l4']);
    expect(adjacentLeft.placement).toEqual({ position: 1536, rebalanced: [] });

    const adjacentRight = expectValidListMove(board, 'l2', 'l3');
    expect(adjacentRight.body).toEqual({ previousListId: 'l3', nextListId: 'l4' });
    expect(adjacentRight.move.next.lists.map((l) => l.id)).toEqual(['l1', 'l3', 'l2', 'l4']);
    expect(adjacentRight.placement).toEqual({ position: 3584, rebalanced: [] });

    // Input board must remain unmutated.
    expect(board.lists.map((l) => l.id)).toEqual(['l1', 'l2', 'l3', 'l4']);
  });

  it('swaps two lists in either direction', () => {
    const board = makeCustomBoard([
      { id: 'l1', position: 1024, cards: [] },
      { id: 'l2', position: 2048, cards: [] },
    ]);

    const forward = expectValidListMove(board, 'l1', 'l2');
    expect(forward.body).toEqual({ previousListId: 'l2', nextListId: null });
    expect(forward.move.next.lists.map((l) => l.id)).toEqual(['l2', 'l1']);

    const backward = expectValidListMove(board, 'l2', 'l1');
    expect(backward.body).toEqual({ previousListId: null, nextListId: 'l1' });
    expect(backward.move.next.lists.map((l) => l.id)).toEqual(['l2', 'l1']);
  });

  it('returns undefined for same-slot, single-list, empty-board, and missing list moves', () => {
    const single = makeCustomBoard([{ id: 'l1', position: 1024, cards: [] }]);
    const empty = makeCustomBoard([]);
    const ghost: BoardDetail['lists'][number] = {
      id: 'ghost',
      boardId: 'board-custom',
      title: 'Ghost',
      position: 9999,
      cards: [],
    };

    expect(
      projectMove(single, { kind: 'list', item: single.lists[0] }, { listId: 'l1', index: 0 }),
    ).toBeUndefined();
    expect(
      projectMove(single, { kind: 'list', item: single.lists[0] }, { listId: 'missing', index: 0 }),
    ).toBeUndefined();
    expect(
      projectMove(single, { kind: 'list', item: ghost }, { listId: 'l1', index: 0 }),
    ).toBeUndefined();
    expect(
      projectMove(empty, { kind: 'list', item: ghost }, { listId: 'l1', index: 0 }),
    ).toBeUndefined();
  });
});

describe('projectMove - unfiltered card ordering and edge cases', () => {
  it('reorders cards within a list to start, middle, and end while rejecting no-ops', () => {
    const board = makeCustomBoard([
      {
        id: 'l1',
        position: 1024,
        cards: [
          makeCard('c1', 'l1', 'One', 1024),
          makeCard('c2', 'l1', 'Two', 2048),
          makeCard('c3', 'l1', 'Three', 3072),
          makeCard('c4', 'l1', 'Four', 4096),
        ],
      },
    ]);
    const [c1, c2, c3, c4] = board.lists[0].cards;

    // Dropping a card onto its own slot is always a no-op.
    expect(projectMove(board, { kind: 'card', item: c1 }, { listId: 'l1', index: 0 })).toBeUndefined();
    expect(projectMove(board, { kind: 'card', item: c2 }, { listId: 'l1', index: 1 })).toBeUndefined();
    expect(projectMove(board, { kind: 'card', item: c4 }, { listId: 'l1', index: 3 })).toBeUndefined();

    const toStart = expectValidCardMove(board, c4, { listId: 'l1', index: 0 });
    expect(toStart.body).toEqual({ listId: 'l1', previousCardId: null, nextCardId: 'c1' });
    expect(toStart.move.next.lists[0].cards.map((c) => c.id)).toEqual(['c4', 'c1', 'c2', 'c3']);
    expect(toStart.placement).toEqual({ position: 512, rebalanced: [] });

    const toEnd = expectValidCardMove(board, c1, { listId: 'l1', index: 3 });
    expect(toEnd.body).toEqual({ listId: 'l1', previousCardId: 'c4', nextCardId: null });
    expect(toEnd.move.next.lists[0].cards.map((c) => c.id)).toEqual(['c2', 'c3', 'c4', 'c1']);
    expect(toEnd.placement).toEqual({ position: 5120, rebalanced: [] });

    const downOne = expectValidCardMove(board, c1, { listId: 'l1', index: 1 });
    expect(downOne.body).toEqual({ listId: 'l1', previousCardId: 'c2', nextCardId: 'c3' });
    expect(downOne.move.next.lists[0].cards.map((c) => c.id)).toEqual(['c2', 'c1', 'c3', 'c4']);
    expect(downOne.placement).toEqual({ position: 2560, rebalanced: [] });

    const upOne = expectValidCardMove(board, c3, { listId: 'l1', index: 1 });
    expect(upOne.body).toEqual({ listId: 'l1', previousCardId: 'c1', nextCardId: 'c2' });
    expect(upOne.move.next.lists[0].cards.map((c) => c.id)).toEqual(['c1', 'c3', 'c2', 'c4']);
    expect(upOne.placement).toEqual({ position: 1536, rebalanced: [] });
  });

  it('handles empty and single-item lists for within-list and cross-list card moves', () => {
    const board = makeCustomBoard([
      { id: 'single', position: 1024, cards: [makeCard('s1', 'single', 'Solo', 1024)] },
      { id: 'empty', position: 2048, cards: [] },
      { id: 'one', position: 3072, cards: [makeCard('o1', 'one', 'Existing', 1024)] },
    ]);
    const s1 = board.lists[0].cards[0];

    // Moving the sole card within its own list is a no-op for any index.
    expect(projectMove(board, { kind: 'card', item: s1 }, { listId: 'single', index: 0 })).toBeUndefined();
    expect(projectMove(board, { kind: 'card', item: s1 }, { listId: 'single', index: -1 })).toBeUndefined();
    expect(projectMove(board, { kind: 'card', item: s1 }, { listId: 'single', index: 5 })).toBeUndefined();

    // Move out of a single-item list into an empty list.
    const toEmpty = expectValidCardMove(board, s1, { listId: 'empty', index: 0 });
    expect(toEmpty.body).toEqual({ listId: 'empty', previousCardId: null, nextCardId: null });
    expect(toEmpty.move.next.lists[0].cards).toEqual([]);
    expect(toEmpty.move.next.lists[1].cards).toEqual([{ ...s1, listId: 'empty' }]);
    expect(toEmpty.placement).toEqual({ position: 1024, rebalanced: [] });

    // Move into a single-item list at start and at end.
    const beforeOne = expectValidCardMove(board, s1, { listId: 'one', index: 0 });
    expect(beforeOne.body).toEqual({ listId: 'one', previousCardId: null, nextCardId: 'o1' });
    expect(beforeOne.move.next.lists[2].cards.map((c) => c.id)).toEqual(['s1', 'o1']);
    expect(beforeOne.placement).toEqual({ position: 512, rebalanced: [] });

    const afterOne = expectValidCardMove(board, s1, { listId: 'one', index: 1 });
    expect(afterOne.body).toEqual({ listId: 'one', previousCardId: 'o1', nextCardId: null });
    expect(afterOne.move.next.lists[2].cards.map((c) => c.id)).toEqual(['o1', 's1']);
    expect(afterOne.placement).toEqual({ position: 2048, rebalanced: [] });
  });

  it('clamps negative and oversized indices, preserves immutability, and rejects missing target lists', () => {
    const board = makeCustomBoard([
      {
        id: 'l1',
        position: 1024,
        cards: [makeCard('c1', 'l1', 'A', 1024), makeCard('c2', 'l1', 'B', 2048)],
      },
      {
        id: 'l2',
        position: 2048,
        cards: [makeCard('d1', 'l2', 'C', 1024), makeCard('d2', 'l2', 'D', 2048)],
      },
      {
        id: 'l3',
        position: 3072,
        cards: [makeCard('e1', 'l3', 'E', 1024)],
      },
    ]);
    const [c1, c2] = board.lists[0].cards;

    // Negative index clamps to 0 across lists without mutating source or unrelated lists.
    const clampedStart = expectValidCardMove(board, c1, { listId: 'l2', index: -5 });
    expect(clampedStart.body).toEqual({ listId: 'l2', previousCardId: null, nextCardId: 'd1' });
    expect(clampedStart.move.next.lists[0].cards.map((c) => c.id)).toEqual(['c2']);
    expect(clampedStart.move.next.lists[1].cards.map((c) => c.id)).toEqual(['c1', 'd1', 'd2']);
    expect(clampedStart.move.next.lists[1].cards[0].listId).toBe('l2');
    expect(clampedStart.move.next.lists[2]).toBe(board.lists[2]);
    expect(c1.listId).toBe('l1');
    expect(board.lists[0].cards.map((c) => c.id)).toEqual(['c1', 'c2']);
    expect(board.lists[1].cards.map((c) => c.id)).toEqual(['d1', 'd2']);

    // Oversized index clamps to the end across lists.
    const clampedEnd = expectValidCardMove(board, c1, { listId: 'l2', index: 99 });
    expect(clampedEnd.body).toEqual({ listId: 'l2', previousCardId: 'd2', nextCardId: null });
    expect(clampedEnd.move.next.lists[1].cards.map((c) => c.id)).toEqual(['d1', 'd2', 'c1']);

    // Clamping onto the card's current slot in the same list resolves to a no-op.
    expect(projectMove(board, { kind: 'card', item: c1 }, { listId: 'l1', index: -1 })).toBeUndefined();
    expect(projectMove(board, { kind: 'card', item: c2 }, { listId: 'l1', index: 99 })).toBeUndefined();

    // Clamping onto the opposite end in the same list performs the move.
    const clampUp = expectValidCardMove(board, c2, { listId: 'l1', index: -3 });
    expect(clampUp.body).toEqual({ listId: 'l1', previousCardId: null, nextCardId: 'c1' });
    const clampDown = expectValidCardMove(board, c1, { listId: 'l1', index: 99 });
    expect(clampDown.body).toEqual({ listId: 'l1', previousCardId: 'c2', nextCardId: null });

    // Unknown destination list returns undefined.
    expect(
      projectMove(board, { kind: 'card', item: c1 }, { listId: 'missing', index: 0 }),
    ).toBeUndefined();
  });

  it('handles upward filtered moves, sole visible cards, and missing or stale visibleBoard data', () => {
    const full = makeBoard();
    const visible = filterBoard(full, { ...emptyFilter, keyword: 'Match' });
    const v0 = full.lists[0].cards[1];
    const v1 = full.lists[0].cards[3];

    // Move v1 upward before v0 inside filtered list-a (lands between h0 and v0).
    const movedUp = expectValidCardMove(full, v1, { listId: 'list-a', index: 0 }, visible);
    expect(movedUp.body).toEqual({ listId: 'list-a', previousCardId: 'h0', nextCardId: 'v0' });
    expect(movedUp.move.next.lists[0].cards.map((c) => c.id)).toEqual([
      'h0',
      'v1',
      'v0',
      'h1',
      'h2',
    ]);

    // Sole visible card in a list surrounded by hidden cards is a no-op at 0 or beyond.
    const soleVisible = filterBoard(full, { ...emptyFilter, keyword: 'Match A1' });
    expect(
      projectMove(full, { kind: 'card', item: v0 }, { listId: 'list-a', index: 0 }, soleVisible),
    ).toBeUndefined();
    expect(
      projectMove(full, { kind: 'card', item: v0 }, { listId: 'list-a', index: 3 }, soleVisible),
    ).toBeUndefined();

    // Missing destination list in visibleBoard falls back to the unfiltered list cards.
    const visibleWithoutB: BoardDetail = {
      ...full,
      lists: [full.lists[0], full.lists[2]],
    };
    const fallbackDest = expectValidCardMove(
      full,
      v0,
      { listId: 'list-b', index: 1 },
      visibleWithoutB,
    );
    expect(fallbackDest.body).toEqual({
      listId: 'list-b',
      previousCardId: 'b-h0',
      nextCardId: 'b-v0',
    });

    // Stale visibleBoard card IDs not found in the full board fall back to appending at the end.
    const staleVisible: BoardDetail = {
      ...full,
      lists: full.lists.map((l) =>
        l.id === 'list-b'
          ? {
              ...l,
              cards: [
                makeCard('ghost-1', 'list-b', 'Ghost 1', 100),
                makeCard('ghost-2', 'list-b', 'Ghost 2', 200),
              ],
            }
          : l,
      ),
    };
    const staleAnchor = expectValidCardMove(full, v0, { listId: 'list-b', index: 0 }, staleVisible);
    expect(staleAnchor.body).toEqual({
      listId: 'list-b',
      previousCardId: 'b-h2',
      nextCardId: null,
    });
    const staleLast = expectValidCardMove(full, v0, { listId: 'list-b', index: 2 }, staleVisible);
    expect(staleLast.body).toEqual({
      listId: 'list-b',
      previousCardId: 'b-h2',
      nextCardId: null,
    });
  });

  it('connects detectColumn, targetFor, projectMove, and backend tie-rebalancing end-to-end', () => {
    const board = makeCustomBoard([
      {
        id: 'l1',
        position: 1024,
        cards: [makeCard('c1', 'l1', 'First', 1024), makeCard('c2', 'l1', 'Second', 2048)],
      },
      {
        id: 'l2',
        position: 2048,
        // Tied positions in destination list force backend rebalancing on insertion between them.
        cards: [makeCard('d1', 'l2', 'Tied A', 1024), makeCard('d2', 'l2', 'Tied B', 1024)],
      },
    ]);
    const dragged = board.lists[0].cards[0];

    const containers = [
      makeLaneContainer('l1', { left: 0, right: 260, top: 0, bottom: 500 }, [
        { id: 'c1', top: 60, height: 80 },
        { id: 'c2', top: 150, height: 80 },
      ]),
      makeLaneContainer('l2', { left: 280, right: 540, top: 0, bottom: 500 }, [
        { id: 'd1', top: 60, height: 80 }, // mid 100
        { id: 'd2', top: 150, height: 80 }, // mid 190
      ]),
    ];

    const collisions = detectColumn(
      makeDetectArgs({
        point: { x: 350, y: 145 },
        containers,
        activeId: dragged.id,
        activeKind: 'card',
      }),
    );
    const target = targetFor(makeDragEvent(collisions));
    expect(target).toEqual({ listId: 'l2', index: 1 });

    const { body, plan, placement, move } = expectValidCardMove(board, dragged, target!);
    expect(body).toEqual({ listId: 'l2', previousCardId: 'd1', nextCardId: 'd2' });
    expect(plan).toEqual({ ok: true, insertIndex: 1 });
    expect(placement).toEqual({
      position: 2048,
      rebalanced: [{ id: 'd2', position: 3072 }],
    });
    expect(move.next.lists[0].cards.map((c) => c.id)).toEqual(['c2']);
    expect(move.next.lists[1].cards.map((c) => c.id)).toEqual(['d1', 'c1', 'd2']);
  });
});

describe('edgeDirection and slideDuration', () => {
  it('enforces the 12% zone, 48px cap, and exact 12px hysteresis rearm boundaries', () => {
    // width=300 => zone = 36, hysteresis bands [36, 48] and [252, 264]
    expect(edgeDirection(35.99, 300, 0)).toBe(-1);
    expect(edgeDirection(36, 300, 0)).toBe(0);
    expect(edgeDirection(36, 300, -1)).toBe(-1);
    expect(edgeDirection(48, 300, -1)).toBe(-1);
    expect(edgeDirection(48.01, 300, -1)).toBe(0);

    expect(edgeDirection(264.01, 300, 0)).toBe(1);
    expect(edgeDirection(264, 300, 0)).toBe(0);
    expect(edgeDirection(264, 300, 1)).toBe(1);
    expect(edgeDirection(252, 300, 1)).toBe(1);
    expect(edgeDirection(251.99, 300, 1)).toBe(0);

    // width=400 => exact cap transition: 400 * 0.12 = 48
    expect(edgeDirection(47.99, 400, 0)).toBe(-1);
    expect(edgeDirection(48, 400, 0)).toBe(0);
    expect(edgeDirection(352.01, 400, 0)).toBe(1);
    expect(edgeDirection(352, 400, 0)).toBe(0);

    // width=800 => capped at 48 (not 96)
    expect(edgeDirection(47, 800, 0)).toBe(-1);
    expect(edgeDirection(48, 800, 0)).toBe(0);
    expect(edgeDirection(60, 800, -1)).toBe(-1);
    expect(edgeDirection(61, 800, -1)).toBe(0);
    expect(edgeDirection(753, 800, 0)).toBe(1);
    expect(edgeDirection(752, 800, 0)).toBe(0);
    expect(edgeDirection(740, 800, 1)).toBe(1);
    expect(edgeDirection(739, 800, 1)).toBe(0);
  });

  it('handles direct opposite-edge flips, out-of-bounds coordinates, and narrow overlapping bands', () => {
    expect(edgeDirection(395, 400, -1)).toBe(1);
    expect(edgeDirection(5, 400, 1)).toBe(-1);
    expect(edgeDirection(-20, 400, 0)).toBe(-1);
    expect(edgeDirection(450, 400, 0)).toBe(1);

    // width=30 => zone=3.6, zone+12=15.6 >= width-zone-12=14.4, so the center preserves previous
    expect(edgeDirection(15, 30, -1)).toBe(-1);
    expect(edgeDirection(15, 30, 1)).toBe(1);
    expect(edgeDirection(15, 30, 0)).toBe(0);
  });

  it('clamps slideDuration at 180ms up to 108px and scales symmetrically beyond the knee', () => {
    expect(slideDuration(0)).toBe(180);
    expect(slideDuration(108)).toBe(180);
    expect(slideDuration(-108)).toBe(180);
    expect(slideDuration(114)).toBe(190);
    expect(slideDuration(-114)).toBe(190);
    expect(slideDuration(120)).toBe(200);
    expect(slideDuration(600)).toBe(1000);
    expect(slideDuration(-600)).toBe(1000);
  });
});

describe('board selectors edge cases', () => {
  it('handles empty boards and empty lists cleanly', () => {
    const emptyBoard = makeCustomBoard([]);
    expect(findBoardCard(emptyBoard, 'any')).toBeUndefined();
    expect(tableRows(emptyBoard)).toEqual([]);
    const emptyCal = calendarCards(emptyBoard);
    expect(emptyCal.byDate.size).toBe(0);
    expect(emptyCal.unscheduled).toBe(0);

    const emptyLists = makeCustomBoard([
      { id: 'l1', title: 'Todo', position: 1024, cards: [] },
      { id: 'l2', title: 'Done', position: 2048, cards: [] },
    ]);
    expect(tableRows(emptyLists)).toEqual([]);
    expect(calendarCards(emptyLists)).toEqual({ byDate: new Map(), unscheduled: 0 });
  });

  it('preserves list and card order for tied due dates and tracks scheduled vs unscheduled counts', () => {
    const a1 = { ...makeCard('a1', 'l1', 'First', 1024), dueDate: '2026-05-01' };
    const a2 = { ...makeCard('a2', 'l1', 'Second', 2048), dueDate: '2026-05-01' };
    const b1 = { ...makeCard('b1', 'l3', 'Third', 1024), dueDate: '2026-05-01' };
    const b2 = { ...makeCard('b2', 'l3', 'Fourth', 2048), dueDate: '2026-05-02' };

    const scheduledBoard = makeCustomBoard([
      { id: 'l1', title: 'Todo', position: 1024, cards: [a1, a2] },
      { id: 'l2', title: 'Empty', position: 2048, cards: [] },
      { id: 'l3', title: 'Done', position: 3072, cards: [b1, b2] },
    ]);

    expect(tableRows(scheduledBoard).map(({ card, listTitle }) => [card.id, listTitle])).toEqual([
      ['a1', 'Todo'],
      ['a2', 'Todo'],
      ['b1', 'Done'],
      ['b2', 'Done'],
    ]);
    const scheduled = calendarCards(scheduledBoard);
    expect(scheduled.unscheduled).toBe(0);
    expect(scheduled.byDate.size).toBe(2);
    expect(scheduled.byDate.get('2026-05-01')).toEqual([a1, a2, b1]);
    expect(scheduled.byDate.get('2026-05-02')).toEqual([b2]);

    const unscheduledOnly = makeCustomBoard([
      { id: 'l1', title: 'Backlog', position: 1024, cards: [makeCard('u1', 'l1', 'Undated', 1024)] },
    ]);
    const unscheduledCal = calendarCards(unscheduledOnly);
    expect(unscheduledCal.byDate.size).toBe(0);
    expect(unscheduledCal.unscheduled).toBe(1);
    expect(findBoardCard(unscheduledOnly, 'u1')).toBe(unscheduledOnly.lists[0].cards[0]);
  });
});
