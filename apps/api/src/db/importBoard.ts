import { sql, type SQL } from 'drizzle-orm';
import type { BoardImportResult, BoardImportV1 } from '@tact/shared';
import type { Db } from './client';
import {
  boardMembers,
  boards,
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
import { chunk } from '../lib/chunk';

type BatchOp = Parameters<Db['batch']>[0][number];
type UserIdExpr = string | SQL<string>;
type BoardMemberRow = Omit<typeof boardMembers.$inferInsert, 'userId'> & {
  userId: UserIdExpr;
};
type CardRow = Omit<typeof cards.$inferInsert, 'assigneeId'> & {
  assigneeId: UserIdExpr | null;
};
type CardMemberRow = Omit<typeof cardMembers.$inferInsert, 'userId'> & {
  userId: UserIdExpr;
};
type CommentRow = Omit<typeof comments.$inferInsert, 'userId'> & {
  userId: UserIdExpr;
};

/**
 * Atomically import a validated v1 board export into a fresh board with new IDs.
 * Every DB write runs in a single D1 batch transaction so any failure mid-import
 * rolls back cleanly and leaves no partial board, lists, cards, or users behind.
 */
export async function importBoard(
  db: Db,
  caller: { id: string; email: string },
  data: BoardImportV1,
): Promise<BoardImportResult> {
  const now = new Date().toISOString();
  const callerEmail = caller.email.toLowerCase();
  const newBoardId = crypto.randomUUID();

  const memberEmailByOldId = new Map<string, string>();
  const extraUserEmails = new Set<string>();
  const rememberEmail = (email: string) => {
    if (email !== callerEmail) extraUserEmails.add(email);
  };

  for (const member of data.members) {
    memberEmailByOldId.set(member.id, member.email);
    rememberEmail(member.email);
  }

  const userIdByEmail = (email: string): UserIdExpr =>
    email === callerEmail
      ? caller.id
      : sql<string>`(SELECT id FROM users WHERE email = ${email})`;

  let callerInMembers = false;
  const memberRows: BoardMemberRow[] = data.members.map(
    (member) => {
      const isCaller = member.email === callerEmail;
      if (isCaller) callerInMembers = true;
      return {
        boardId: newBoardId,
        userId: userIdByEmail(member.email),
        // Ensure the importing user always owns the board they created.
        role: isCaller ? 'owner' : member.role,
        starred: isCaller ? data.starred : false,
        createdAt: member.createdAt,
      };
    },
  );
  if (!callerInMembers) {
    memberRows.push({
      boardId: newBoardId,
      userId: caller.id,
      role: 'owner',
      starred: data.starred,
      createdAt: now,
    });
  }

  const labelIdMap = new Map<string, string>();
  const labelRows: Array<typeof labels.$inferInsert> = data.availableLabels.map(
    (label) => {
      const nextId = crypto.randomUUID();
      labelIdMap.set(label.id, nextId);
      return {
        id: nextId,
        boardId: newBoardId,
        name: label.name,
        color: label.color,
      };
    },
  );

  const listRows: Array<typeof lists.$inferInsert> = [];
  const cardRows: CardRow[] = [];
  const cardLabelRows: Array<typeof cardLabels.$inferInsert> = [];
  const cardMemberRows: CardMemberRow[] = [];
  const groupRows: Array<typeof checklists.$inferInsert> = [];
  const itemRows: Array<typeof checklistItems.$inferInsert> = [];
  const commentRows: CommentRow[] = [];
  let omittedAttachments = 0;

  for (const list of data.lists) {
    const newListId = crypto.randomUUID();
    listRows.push({
      id: newListId,
      boardId: newBoardId,
      title: list.title,
      position: list.position,
      createdAt: list.createdAt,
      updatedAt: list.updatedAt,
      archivedAt: list.archivedAt,
    });

    for (const card of list.cards) {
      const newCardId = crypto.randomUUID();
      const assigneeEmail =
        card.assigneeId === null
          ? null
          : (memberEmailByOldId.get(card.assigneeId) ?? null);
      cardRows.push({
        id: newCardId,
        listId: newListId,
        title: card.title,
        description: card.description,
        startDate: card.startDate,
        dueDate: card.dueDate,
        completed: card.completed,
        assigneeId: assigneeEmail === null ? null : userIdByEmail(assigneeEmail),
        coverColor: card.coverColor,
        // Attachment bytes are omitted from JSON exports; never store a dangling cover ID.
        coverAttachmentId: null,
        position: card.position,
        createdAt: card.createdAt,
        updatedAt: card.updatedAt,
        archivedAt: card.archivedAt,
      });

      for (const label of card.badges.labels) {
        const nextLabelId = labelIdMap.get(label.id);
        if (nextLabelId) {
          cardLabelRows.push({ cardId: newCardId, labelId: nextLabelId });
        }
      }

      for (const oldUserId of card.cardMemberIds) {
        const email = memberEmailByOldId.get(oldUserId);
        if (email) {
          cardMemberRows.push({
            cardId: newCardId,
            userId: userIdByEmail(email),
          });
        }
      }

      const groupIdMap = new Map<string, string>();
      for (const group of card.checklists) {
        const newGroupId = crypto.randomUUID();
        groupIdMap.set(group.id, newGroupId);
        groupRows.push({
          id: newGroupId,
          cardId: newCardId,
          title: group.title,
          position: group.position,
        });
      }

      for (const item of card.checklist) {
        itemRows.push({
          id: crypto.randomUUID(),
          cardId: newCardId,
          checklistId:
            item.checklistId === null
              ? null
              : (groupIdMap.get(item.checklistId) ?? null),
          title: item.title,
          completed: item.completed,
          position: item.position,
        });
      }

      for (const comment of card.comments) {
        rememberEmail(comment.email);
        commentRows.push({
          id: crypto.randomUUID(),
          cardId: newCardId,
          userId: userIdByEmail(comment.email),
          body: comment.body,
          createdAt: comment.createdAt,
          updatedAt: comment.updatedAt,
        });
      }

      omittedAttachments += card.attachments.length;
    }
  }

  // Keep every multi-row INSERT well below D1's 100 bound-parameter limit.
  const writes: BatchOp[] = [];
  for (const batch of chunk([...extraUserEmails], 30)) {
    writes.push(
      db
        .insert(users)
        .values(
          batch.map((email) => ({
            id: crypto.randomUUID(),
            email,
            createdAt: now,
          })),
        )
        .onConflictDoNothing({ target: users.email }),
    );
  }

  writes.push(
    db.insert(boards).values({
      id: newBoardId,
      title: data.title,
      description: data.description,
      createdAt: data.createdAt,
      updatedAt: data.updatedAt,
      archivedAt: data.archivedAt,
    }),
  );

  for (const batch of chunk(memberRows, 18)) {
    writes.push(db.insert(boardMembers).values(batch));
  }
  for (const batch of chunk(labelRows, 22)) {
    writes.push(db.insert(labels).values(batch));
  }
  for (const batch of chunk(listRows, 12)) {
    writes.push(db.insert(lists).values(batch));
  }
  for (const batch of chunk(cardRows, 6)) {
    writes.push(db.insert(cards).values(batch));
  }
  for (const batch of chunk(cardLabelRows, 45)) {
    writes.push(db.insert(cardLabels).values(batch));
  }
  for (const batch of chunk(cardMemberRows, 45)) {
    writes.push(db.insert(cardMembers).values(batch));
  }
  for (const batch of chunk(groupRows, 22)) {
    writes.push(db.insert(checklists).values(batch));
  }
  for (const batch of chunk(itemRows, 15)) {
    writes.push(db.insert(checklistItems).values(batch));
  }
  for (const batch of chunk(commentRows, 15)) {
    writes.push(db.insert(comments).values(batch));
  }

  await db.batch(writes as [BatchOp, ...BatchOp[]]);

  return {
    id: newBoardId,
    title: data.title,
    role: 'owner',
    ...(data.description ? { description: data.description } : {}),
    starred: data.starred,
    archived: data.archived,
    counts: {
      members: memberRows.length,
      labels: labelRows.length,
      lists: listRows.length,
      cards: cardRows.length,
      checklists: groupRows.length,
      checklistItems: itemRows.length,
      comments: commentRows.length,
      omittedAttachments,
    },
  };
}
