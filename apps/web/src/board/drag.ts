import type { BoardDetail, Card } from '@tact/shared';
import type { CollisionDetection, DragMoveEvent } from '@dnd-kit/core';
import { arrayMove } from '@dnd-kit/sortable';

export type Column = BoardDetail['lists'][number];
export type DragItem =
  { kind: 'list'; item: Column } | { kind: 'card'; item: Card };
export interface Target {
  listId: string;
  index: number;
}

// Measure the gap against the original layout. Inserting a placeholder into
// the DOM here would move the next target under a stationary pointer.
export function detectColumn(
  {
    pointerCoordinates: point,
    droppableContainers,
    active,
  }: Parameters<CollisionDetection>[0],
  edgeLane?: string,
) {
  if (!point) return [];
  for (const container of droppableContainers) {
    if (edgeLane && container.id !== edgeLane) continue;
    const node = container.node.current;
    if (!node) continue;
    const r = node.getBoundingClientRect();
    if (
      (!edgeLane && (point.x < r.left - 7 || point.x > r.right + 7)) ||
      point.y < r.top ||
      point.y > r.bottom
    )
      continue;
    let index = 0;
    if (active.data.current?.kind === 'card') {
      for (const el of node.querySelectorAll<HTMLElement>('[data-card]')) {
        if (el.dataset.card === active.id) continue;
        const box = el.getBoundingClientRect();
        if (point.y < box.top + box.height / 2) break;
        index++;
      }
    }
    return [{ id: container.id, data: { index } }];
  }
  return [];
}
export function targetFor({ collisions }: DragMoveEvent): Target | undefined {
  const hit = collisions?.[0];
  if (hit && typeof hit.data?.index === 'number')
    return { listId: String(hit.id), index: hit.data.index };
}

export function nextDragTarget(
  previous: Target | undefined,
  next: Target | undefined,
): Target | undefined {
  if (previous?.listId === next?.listId && previous?.index === next?.index) {
    return previous;
  }
  return next;
}

export function projectMove(
  board: BoardDetail,
  drag: DragItem,
  target: Target,
  visibleBoard: BoardDetail = board,
) {
  const { lists } = board;
  const dest = lists.findIndex((l) => l.id === target.listId);
  if (dest < 0) return;
  const id = drag.item.id;
  if (drag.kind === 'list') {
    const source = lists.findIndex((l) => l.id === id);
    if (source === dest || source < 0) return;
    const next = arrayMove(lists, source, dest);
    return {
      path: '/lists/' + id + '/move',
      body: {
        previousListId: next[dest - 1]?.id ?? null,
        nextListId: next[dest + 1]?.id ?? null,
      },
      next: { ...board, lists: next },
    };
  }
  const visibleDest = visibleBoard.lists.find((l) => l.id === target.listId);
  const visibleCards = visibleDest?.cards ?? lists[dest].cards;
  const visibleSource = visibleCards.findIndex((c) => c.id === id);
  const visibleRemaining = visibleCards.filter((c) => c.id !== id);
  const visibleIndex = Math.max(
    0,
    Math.min(target.index, visibleRemaining.length),
  );
  if (visibleSource === visibleIndex) return;

  const fullRemaining = lists[dest].cards.filter((c) => c.id !== id);
  let index: number;
  if (visibleIndex < visibleRemaining.length) {
    const anchorId = visibleRemaining[visibleIndex].id;
    const anchorPos = fullRemaining.findIndex((c) => c.id === anchorId);
    index = anchorPos >= 0 ? anchorPos : fullRemaining.length;
  } else if (visibleRemaining.length > 0) {
    const lastVisibleId = visibleRemaining[visibleRemaining.length - 1].id;
    const lastPos = fullRemaining.findIndex((c) => c.id === lastVisibleId);
    index = lastPos >= 0 ? lastPos + 1 : fullRemaining.length;
  } else {
    index = fullRemaining.length;
  }

  const listId = target.listId;
  const body = {
    listId,
    previousCardId: fullRemaining[index - 1]?.id ?? null,
    nextCardId: fullRemaining[index]?.id ?? null,
  };
  fullRemaining.splice(index, 0, { ...drag.item, listId });
  const next = lists.map((l) =>
    l.id === listId
      ? { ...l, cards: fullRemaining }
      : l.id === drag.item.listId
        ? { ...l, cards: l.cards.filter((c) => c.id !== id) }
        : l,
  );
  return {
    path: '/cards/' + id + '/move',
    body,
    next: { ...board, lists: next },
  };
}
