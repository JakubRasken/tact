import type { BoardDetail, Card } from '@tact/shared';

export function findBoardCard(board: BoardDetail, id: string) {
  for (const list of board.lists) {
    const card = list.cards.find((candidate) => candidate.id === id);
    if (card) return card;
  }
}

export function tableRows(board: BoardDetail) {
  return board.lists.flatMap((list) =>
    list.cards.map((card) => ({ card, listTitle: list.title })),
  );
}

export function calendarCards(board: BoardDetail) {
  const byDate = new Map<string, Card[]>();
  let unscheduled = 0;
  for (const list of board.lists) {
    for (const card of list.cards) {
      if (!card.dueDate) {
        unscheduled++;
        continue;
      }
      const bucket = byDate.get(card.dueDate) ?? [];
      bucket.push(card);
      byDate.set(card.dueDate, bucket);
    }
  }
  return { byDate, unscheduled };
}

export function opensComments(target: Pick<Element, 'closest'>, stacked: boolean) {
  return stacked && !!target.closest('[data-comments-shortcut]');
}
