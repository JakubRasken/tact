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

export function projectMove(
  board: BoardDetail,
  drag: DragItem,
  target: Target,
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
  const cards = lists[dest].cards;
  const source = cards.findIndex((c) => c.id === id);
  if (source === target.index) return;
  const remaining = cards.filter((c) => c.id !== id);
  const index = Math.max(0, Math.min(target.index, remaining.length));
  const listId = target.listId;
  const body = {
    listId,
    previousCardId: remaining[index - 1]?.id ?? null,
    nextCardId: remaining[index]?.id ?? null,
  };
  remaining.splice(index, 0, { ...drag.item, listId });
  const next = lists.map((l) =>
    l.id === listId
      ? { ...l, cards: remaining }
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
