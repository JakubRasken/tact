import type { Page } from '../lib/page';
import { and, asc, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import type {
  Attachment,
  Card,
  CardDetail,
  Label,
  Member,
} from '@tact/shared';
import type { Db } from './client';
import {
  attachments,
  boards,
  boardMembers,
  cardLabels,
  cardMembers,
  cards,
  checklistItems,
  checklists,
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

export const cardColumns = {
  id: cards.id,
  listId: cards.listId,
  title: cards.title,
  description: cards.description,
  startDate: cards.startDate,
  dueDate: cards.dueDate,
  completed: cards.completed,
  assigneeId: cards.assigneeId,
  coverColor: cards.coverColor,
  coverAttachmentId: cards.coverAttachmentId,
  position: cards.position,
  updatedAt: cards.updatedAt,
};

type CardColumnsRow = Pick<typeof cards.$inferSelect, keyof typeof cardColumns>;

export function toCard({
  updatedAt,
  id,
  listId,
  title,
  description,
  completed,
  position,
  startDate,
  dueDate,
  assigneeId,
  coverColor,
  coverAttachmentId,
}: CardColumnsRow): Card {
  return {
    updatedAt,
    id,
    listId,
    title,
    description,
    completed,
    position,
    startDate: startDate ?? null,
    dueDate,
    assigneeId,
    coverColor: coverColor ?? null,
    coverAttachmentId: coverAttachmentId ?? null,
  };
}

export async function cardDetail(
  db: Db,
  row: typeof cards.$inferSelect,
  boardId: string,
  page: Page,
): Promise<CardDetail> {
  // Include legacy-only assignments before paging, deduplicating dual writes.
  const assignments = db.select({ userId: cardMembers.userId }).from(cardMembers)
    .where(eq(cardMembers.cardId, row.id));
  const assigned = row.assigneeId
    ? assignments.union(db.select({ userId: users.id }).from(users)
        .where(eq(users.id, row.assigneeId))).orderBy(sql`1`)
    : assignments.orderBy(asc(cardMembers.userId));
  const [
    members,
    labelRows,
    assignedRows,
    checklistGroups,
    checklist,
    discussion,
    files,
  ] = await db.batch([
    db
      .select({ id: users.id, email: users.email })
      .from(boardMembers)
      .innerJoin(users, eq(users.id, boardMembers.userId))
      .where(eq(boardMembers.boardId, boardId))
      .orderBy(asc(users.email))
      .limit(page.limit).offset(page.offset),
    db
      .select({ label: labels, selected: cardLabels.cardId })
      .from(labels)
      .leftJoin(cardLabels, and(eq(cardLabels.labelId, labels.id), eq(cardLabels.cardId, row.id)))
      .where(eq(labels.boardId, boardId))
      .orderBy(asc(labels.name), asc(labels.id))
      .limit(page.limit).offset(page.offset),
    assigned.limit(page.limit).offset(page.offset),
    db
      .select()
      .from(checklists)
      .where(eq(checklists.cardId, row.id))
      .orderBy(asc(checklists.position), asc(checklists.id))
      .limit(page.limit).offset(page.offset),
    db
      .select()
      .from(checklistItems)
      .where(eq(checklistItems.cardId, row.id))
      .orderBy(asc(checklistItems.position), asc(checklistItems.id))
      .limit(page.limit).offset(page.offset),
    db
      .select({ comment: comments, email: users.email })
      .from(comments)
      .innerJoin(users, eq(users.id, comments.userId))
      .where(eq(comments.cardId, row.id))
      .orderBy(desc(comments.createdAt), desc(comments.id))
      .limit(page.limit).offset(page.offset),
    db
      .select()
      .from(attachments)
      .where(eq(attachments.cardId, row.id))
      .orderBy(desc(attachments.createdAt), desc(attachments.id))
      .limit(page.limit).offset(page.offset),
  ]);

  const visibleLabels = page.take(labelRows);
  return {
    ...toCard(row),
    members: page.take(members),
    assigneeIds: page.take(assignedRows).map((r) => r.userId),
    availableLabels: visibleLabels.map(({ label }) => label),
    labels: visibleLabels.filter(({ selected }) => selected !== null).map(({ label }) => label),
    checklists: page.take(checklistGroups),
    checklist: page.take(checklist),
    comments: page.take(discussion).map(({ comment, email }) => ({ ...comment, email })),
    attachments: page.take(files).map(publicAttachment),
  };
}

type BoardCardBadges = NonNullable<Card['badges']>;
type ExportCardRow = Card & {
  createdAt: string;
  archivedAt: string | null;
  archived: boolean;
  cardMemberIds: string[];
  badges: BoardCardBadges;
};

function groupCardLinks(
  links: Array<{ cardId: string; label: Label }>,
  memberLinks: Array<{ cardId: string; id: string; email: string }>,
) {
  const groupedLabels = new Map<string, Label[]>();
  for (const { cardId, label } of links) {
    const bucket = groupedLabels.get(cardId) ?? [];
    bucket.push(label);
    groupedLabels.set(cardId, bucket);
  }

  const groupedMembers = new Map<string, Member[]>();
  for (const { cardId, id, email } of memberLinks) {
    const bucket = groupedMembers.get(cardId) ?? [];
    bucket.push({ id, email });
    groupedMembers.set(cardId, bucket);
  }

  return { groupedLabels, groupedMembers };
}

function mergeLegacyAssignee(
  card: Pick<CardColumnsRow, 'assigneeId'>,
  assigneeEmail: string | null,
  assignees: Member[],
) {
  if (
    card.assigneeId &&
    assigneeEmail &&
    !assignees.some((m) => m.id === card.assigneeId)
  ) {
    assignees.unshift({ id: card.assigneeId, email: assigneeEmail });
  }
}

// Indexed counts keep comment text and attachment data out of board loads.
export async function boardCards(
  db: Db,
  boardId: string,
  ids: string[],
): Promise<Card[]>;
export async function boardCards(
  db: Db,
  boardId: string,
  ids: 'all',
): Promise<ExportCardRow[]>;
export async function boardCards(
  db: Db,
  boardId: string,
  ids: string[] | 'all',
): Promise<Card[] | ExportCardRow[]> {
  if (!ids.length) return [];
  // Only exports request all cards, including archived lists and cards.
  const scope = ids === 'all' ? eq(lists.boardId, boardId) : and(
    // Bind large pages as one JSON array to stay under D1's 100-parameter limit.
    ids.length > 90
      ? sql`${cards.id} IN (SELECT value FROM json_each(${JSON.stringify(ids)}))`
      : inArray(cards.id, ids),
    eq(lists.boardId, boardId),
    isNull(lists.archivedAt),
    isNull(cards.archivedAt),
  );
  const labelsQuery = db
    .select({ cardId: cardLabels.cardId, label: labels })
    .from(cardLabels)
    .innerJoin(labels, eq(labels.id, cardLabels.labelId))
    .innerJoin(cards, eq(cards.id, cardLabels.cardId))
    .innerJoin(lists, eq(lists.id, cards.listId))
    .where(and(scope, eq(labels.boardId, boardId)))
    .orderBy(asc(labels.name), asc(labels.id));
  const membersQuery = db
    .select({ cardId: cardMembers.cardId, id: users.id, email: users.email })
    .from(cardMembers)
    .innerJoin(users, eq(users.id, cardMembers.userId))
    .innerJoin(cards, eq(cards.id, cardMembers.cardId))
    .innerJoin(lists, eq(lists.id, cards.listId))
    .where(scope)
    .orderBy(asc(users.email));

  if (ids === 'all') {
    // Exports already load detail collections; avoid four extra scans per card.
    const [rows, links, memberLinks] = await db.batch([
      db
        .select({ card: cards, assigneeEmail: users.email })
        .from(cards)
        .innerJoin(lists, eq(lists.id, cards.listId))
        .leftJoin(users, eq(users.id, cards.assigneeId))
        .where(scope)
        .orderBy(asc(cards.position), asc(cards.id)),
      labelsQuery,
      membersQuery,
    ]);
    const { groupedLabels, groupedMembers } = groupCardLinks(links, memberLinks);
    return rows.map(({ card, assigneeEmail }) => {
      const assignees = groupedMembers.get(card.id) ?? [];
      // Preserve the actual join rows before merging legacy-only assignments.
      const cardMemberIds = assignees.map((m) => m.id);
      mergeLegacyAssignee(card, assigneeEmail, assignees);
      return {
        ...toCard(card),
        createdAt: card.createdAt,
        archivedAt: card.archivedAt,
        archived: card.archivedAt !== null,
        cardMemberIds,
        assigneeIds: assignees.map((m) => m.id),
        badges: {
          total: 0,
          done: 0,
          comments: 0,
          attachments: 0,
          assigneeEmail,
          labels: groupedLabels.get(card.id) ?? [],
          assignees,
        },
      };
    });
  }

  const [rows, links, memberLinks] = await db.batch([
    db
      .select({
        card: cardColumns,
        assigneeEmail: users.email,
        total: sql<number>`(select count(*) from checklist_items ci where ci.card_id = ${cards.id})`,
        done: sql<number>`(select count(*) from checklist_items ci where ci.card_id = ${cards.id} and ci.completed = 1)`,
        attachments: sql<number>`(select count(*) from attachments a where a.card_id = ${cards.id})`,
        comments: sql<number>`(select count(*) from comments co where co.card_id = ${cards.id})`,
      })
      .from(cards)
      .innerJoin(lists, eq(lists.id, cards.listId))
      .leftJoin(users, eq(users.id, cards.assigneeId))
      .where(scope)
      .orderBy(asc(cards.position), asc(cards.id)),
    labelsQuery,
    membersQuery,
  ]);

  const { groupedLabels, groupedMembers } = groupCardLinks(links, memberLinks);
  return rows.map(({ card, ...counts }) => {
    const assignees = groupedMembers.get(card.id) ?? [];
    mergeLegacyAssignee(card, counts.assigneeEmail, assignees);
    return {
      ...toCard(card),
      assigneeIds: assignees.map((m) => m.id),
      badges: {
        ...counts,
        labels: groupedLabels.get(card.id) ?? [],
        assignees,
      },
    };
  });
}

function byCard<T extends { cardId: string }>(rows: T[]) {
  const groups = new Map<string, T[]>();
  for (const row of rows) {
    const group = groups.get(row.cardId) ?? [];
    group.push(row);
    groups.set(row.cardId, group);
  }
  return groups;
}

export async function boardExport(db: Db, boardId: string, userId: string) {
  const [board] = await db.select({
    id: boards.id,
    title: boards.title,
    description: boards.description,
    role: boardMembers.role,
    starred: boardMembers.starred,
    createdAt: boards.createdAt,
    updatedAt: boards.updatedAt,
    archivedAt: boards.archivedAt,
  }).from(boards)
    .innerJoin(boardMembers, eq(boardMembers.boardId, boards.id))
    .where(and(eq(boards.id, boardId), eq(boardMembers.userId, userId)));
  if (!board) return;

  const rows = await boardCards(db, boardId, 'all');
  // Reuse the authorized cards across all four detail queries. Bound the JSON
  // parameter (1,000 UUIDs ≈ 39 KB) without truncating larger exports.
  const cardIds = rows.length <= 1000
    ? sql`(select value from json_each(${JSON.stringify(rows.map(card => card.id))}))`
    : db.select({ id: cards.id }).from(cards)
        .innerJoin(lists, eq(lists.id, cards.listId))
        .where(eq(lists.boardId, boardId));
  const [columns, groups, items, discussion, files, availableLabels, members] = await db.batch([
    db.select().from(lists).where(eq(lists.boardId, boardId))
      .orderBy(asc(lists.position), asc(lists.id)),
    db.select().from(checklists).where(inArray(checklists.cardId, cardIds))
      .orderBy(asc(checklists.position), asc(checklists.id)),
    db.select().from(checklistItems).where(inArray(checklistItems.cardId, cardIds))
      .orderBy(asc(checklistItems.position), asc(checklistItems.id)),
    db.select({ comment: comments, email: users.email }).from(comments)
      .innerJoin(users, eq(users.id, comments.userId))
      .where(inArray(comments.cardId, cardIds))
      .orderBy(desc(comments.createdAt), desc(comments.id)),
    db.select().from(attachments).where(inArray(attachments.cardId, cardIds))
      .orderBy(desc(attachments.createdAt), desc(attachments.id)),
    db.select().from(labels).where(eq(labels.boardId, boardId))
      .orderBy(asc(labels.name), asc(labels.id)),
    db.select({ id: users.id, email: users.email, role: boardMembers.role, createdAt: boardMembers.createdAt })
      .from(boardMembers).innerJoin(users, eq(users.id, boardMembers.userId))
      .where(eq(boardMembers.boardId, boardId)).orderBy(asc(users.email)),
  ]);
  const checklistsByCard = byCard(groups);
  const itemsByCard = byCard(items);
  const commentsByCard = byCard(discussion.map(({ comment, email }) => ({ ...comment, email })));
  const filesByCard = byCard(files.map(file => ({
    ...publicAttachment(file),
    objectKey: file.objectKey,
    url: `/api/attachments/${file.id}/download`,
  })));
  const byList = new Map<string, typeof rows>();
  for (const row of rows) {
    const bucket = byList.get(row.listId) ?? [];
    bucket.push(row);
    byList.set(row.listId, bucket);
  }
  return {
    ...board,
    formatVersion: 1,
    omissions: {
      attachmentBytes: 'Metadata only. Download files separately.',
      otherMemberStars: 'Only the requesting member’s star is included.',
      userAccounts: 'Private account metadata is excluded. Uploaders are referenced by user ID.',
    },
    archived: board.archivedAt !== null,
    availableLabels,
    members,
    lists: columns.map(list => ({
      ...list,
      archived: list.archivedAt !== null,
      cards: (byList.get(list.id) ?? []).map(card => {
        const checklist = itemsByCard.get(card.id) ?? [];
        const discussion = commentsByCard.get(card.id) ?? [];
        const files = filesByCard.get(card.id) ?? [];
        return {
          ...card,
          badges: {
            ...card.badges,
            total: checklist.length,
            done: checklist.filter(item => item.completed).length,
            comments: discussion.length,
            attachments: files.length,
          },
          checklists: checklistsByCard.get(card.id) ?? [],
          checklist,
          comments: discussion,
          attachments: files,
        };
      }),
    })),
  };
}
