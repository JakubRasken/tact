import { and, eq, isNull } from 'drizzle-orm';
import type { Db } from './client';
import { boardMembers, boards, cards, lists } from './schema';

// A missing row covers both inaccessible and archived resources, including
// children whose parent list or board has been archived.
function membership(userId: string) {
  return and(
    eq(boardMembers.boardId, boards.id),
    eq(boardMembers.userId, userId),
    isNull(boards.archivedAt),
  );
}

export async function visibleBoard(db: Db, boardId: string, userId: string) {
  const [board] = await visibleBoardQuery(db, boardId, userId);
  return board;
}

export function visibleBoardQuery(db: Db, boardId: string, userId: string) {
  return db
    .select({
      id: boards.id,
      title: boards.title,
      description: boards.description,
      role: boardMembers.role,
      starred: boardMembers.starred,
    })
    .from(boards)
    .innerJoin(boardMembers, membership(userId))
    .where(eq(boards.id, boardId));
}

export async function visibleList(db: Db, listId: string, userId: string) {
  const [list] = await visibleListQuery(db, listId, userId);
  return list;
}

export function visibleListQuery(db: Db, listId: string, userId: string) {
  return db
    .select({
      id: lists.id,
      boardId: lists.boardId,
      title: lists.title,
      position: lists.position,
    })
    .from(lists)
    .innerJoin(boards, eq(boards.id, lists.boardId))
    .innerJoin(boardMembers, membership(userId))
    .where(and(eq(lists.id, listId), isNull(lists.archivedAt)));
}

export async function visibleCard(db: Db, cardId: string, userId: string) {
  const [result] = await visibleCardQuery(db, cardId, userId);
  return result;
}

export function visibleCardQuery(db: Db, cardId: string, userId: string) {
  return db
    .select({ card: cards, boardId: lists.boardId })
    .from(cards)
    .innerJoin(lists, eq(lists.id, cards.listId))
    .innerJoin(boards, eq(boards.id, lists.boardId))
    .innerJoin(boardMembers, membership(userId))
    .where(
      and(
        eq(cards.id, cardId),
        isNull(cards.archivedAt),
        isNull(lists.archivedAt),
      ),
    );
}
