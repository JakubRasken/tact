import { and, asc, desc, eq, isNull, sql } from 'drizzle-orm';
import type { Card, CardDetail, Label, Attachment } from '@tact/shared';
import type { Db } from './client';
import {
  attachments,
  boardMembers,
  cards,
  cardLabels,
  checklistItems,
  comments,
  labels,
  lists,
  users,
} from './schema';

export function publicAttachment({
  id,
  cardId,
  userId,
  filename,
  contentType,
  size,
  createdAt,
}: typeof attachments.$inferSelect): Attachment {
  return { id, cardId, userId, filename, contentType, size, createdAt };
}

export function toCard({
  id,
  listId,
  title,
  description,
  completed,
  position,
  dueDate,
  assigneeId,
}: typeof cards.$inferSelect): Card {
  return {
    id,
    listId,
    title,
    description,
    completed,
    position,
    dueDate,
    assigneeId,
  };
}

export async function cardDetail(
  db: Db,
  row: typeof cards.$inferSelect,
  boardId: string,
): Promise<CardDetail> {
  const [members, availableLabels, selected, checklist, discussion, files] =
    await db.batch([
      db
        .select({ id: users.id, email: users.email })
        .from(boardMembers)
        .innerJoin(users, eq(users.id, boardMembers.userId))
        .where(eq(boardMembers.boardId, boardId))
        .orderBy(asc(users.email)),
      db
        .select()
        .from(labels)
        .where(eq(labels.boardId, boardId))
        .orderBy(asc(labels.name)),
      db
        .select({ id: cardLabels.labelId })
        .from(cardLabels)
        .where(eq(cardLabels.cardId, row.id)),
      db
        .select()
        .from(checklistItems)
        .where(eq(checklistItems.cardId, row.id))
        .orderBy(asc(checklistItems.position)),
      db
        .select({ comment: comments, email: users.email })
        .from(comments)
        .innerJoin(users, eq(users.id, comments.userId))
        .where(eq(comments.cardId, row.id))
        .orderBy(desc(comments.createdAt)),
      db
        .select()
        .from(attachments)
        .where(eq(attachments.cardId, row.id))
        .orderBy(desc(attachments.createdAt)),
    ]);
  const selectedIds = new Set(selected.map((l) => l.id));
  return {
    ...toCard(row),
    members,
    availableLabels,
    labels: availableLabels.filter((l) => selectedIds.has(l.id)),
    checklist,
    comments: discussion.map(({ comment, email }) => ({ ...comment, email })),
    attachments: files.map(publicAttachment),
  };
}

// Indexed counts keep comment text and attachment data out of board loads.
export async function boardCards(db: Db, boardId: string): Promise<Card[]> {
  const active = and(
    eq(lists.boardId, boardId),
    isNull(lists.archivedAt),
    isNull(cards.archivedAt),
  );
  const [rows, links] = await db.batch([
    db
      .select({
        card: cards,
        assigneeEmail: users.email,
        total: sql<number>`(select count(*) from checklist_items ci where ci.card_id = ${cards.id})`,
        done: sql<number>`(select count(*) from checklist_items ci where ci.card_id = ${cards.id} and ci.completed = 1)`,
        attachments: sql<number>`(select count(*) from attachments a where a.card_id = ${cards.id})`,
        comments: sql<number>`(select count(*) from comments co where co.card_id = ${cards.id})`,
      })
      .from(cards)
      .innerJoin(lists, eq(lists.id, cards.listId))
      .leftJoin(users, eq(users.id, cards.assigneeId))
      .where(active)
      .orderBy(asc(cards.position), asc(cards.id)),
    db
      .select({ cardId: cardLabels.cardId, label: labels })
      .from(cardLabels)
      .innerJoin(labels, eq(labels.id, cardLabels.labelId))
      .innerJoin(cards, eq(cards.id, cardLabels.cardId))
      .innerJoin(lists, eq(lists.id, cards.listId))
      .where(and(active, eq(labels.boardId, boardId)))
      .orderBy(asc(labels.name)),
  ]);
  const grouped = new Map<string, Label[]>();
  for (const { cardId, label } of links) {
    const bucket = grouped.get(cardId) ?? [];
    bucket.push(label);
    grouped.set(cardId, bucket);
  }
  return rows.map(({ card, ...counts }) => ({
    ...toCard(card),
    badges: { ...counts, labels: grouped.get(card.id) ?? [] },
  }));
}
