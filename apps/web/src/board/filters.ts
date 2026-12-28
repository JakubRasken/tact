import type { BoardDetail, Card } from '@tact/shared';
import { localDay } from '../card/model';

export type DueFilter = 'overdue' | 'dueSoon' | 'noDate' | 'completed';

export interface BoardFilter {
  keyword: string;
  labelIds: string[];
  noLabels: boolean;
  memberIds: string[];
  unassigned: boolean;
  due: DueFilter | null;
}

export const emptyFilter: BoardFilter = {
  keyword: '',
  labelIds: [],
  noLabels: false,
  memberIds: [],
  unassigned: false,
  due: null,
};

export function activeFilterCount(f: BoardFilter): number {
  let n = 0;
  if (f.keyword.trim()) n++;
  n += f.labelIds.length + (f.noLabels ? 1 : 0);
  n += f.memberIds.length + (f.unassigned ? 1 : 0);
  if (f.due) n++;
  return n;
}

export function matchesFilter(card: Card, filter: BoardFilter, today = localDay()): boolean {
  const kw = filter.keyword.trim().toLowerCase();
  if (kw) {
    const inTitle = card.title.toLowerCase().includes(kw);
    const inDesc = card.description.toLowerCase().includes(kw);
    if (!inTitle && !inDesc) return false;
  }

  if (filter.labelIds.length > 0 || filter.noLabels) {
    const cardLabelIds = card.badges?.labels.map((l) => l.id) ?? [];
    const matchNo = filter.noLabels && cardLabelIds.length === 0;
    const matchAny = filter.labelIds.some((id) => cardLabelIds.includes(id));
    if (!matchNo && !matchAny) return false;
  }

  if (filter.memberIds.length > 0 || filter.unassigned) {
    const assigned = card.assigneeIds ?? (card.assigneeId ? [card.assigneeId] : []);
    const matchUnassigned = filter.unassigned && assigned.length === 0;
    const matchMember = filter.memberIds.some((id) => assigned.includes(id));
    if (!matchUnassigned && !matchMember) return false;
  }

  if (filter.due) {
    if (filter.due === 'completed') {
      if (!card.completed) return false;
    } else if (filter.due === 'noDate') {
      if (card.dueDate) return false;
    } else if (filter.due === 'overdue') {
      if (!card.dueDate || card.completed || card.dueDate >= today) return false;
    } else if (filter.due === 'dueSoon') {
      if (!card.dueDate || card.completed) return false;
      const limit = new Date(today + 'T12:00:00');
      limit.setDate(limit.getDate() + 7);
      const weekOut = localDay(limit);
      if (card.dueDate < today || card.dueDate > weekOut) return false;
    }
  }

  return true;
}

export function filterBoard(board: BoardDetail, filter: BoardFilter, today = localDay()): BoardDetail {
  if (activeFilterCount(filter) === 0) return board;
  return {
    ...board,
    lists: board.lists.map((list) => ({
      ...list,
      cards: list.cards.filter((card) => matchesFilter(card, filter, today)),
    })),
  };
}
