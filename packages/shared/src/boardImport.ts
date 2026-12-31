import { z } from 'zod';
import { MAX_ATTACHMENT_BYTES } from './constants';

export const MAX_JSON_DEPTH = 20;
export const MAX_BOARD_IMPORT_BYTES = 2 * 1024 * 1024;
export const MAX_BOARD_IMPORT_DEPTH = 16;
export const MAX_BOARD_IMPORT_ARRAY_ITEMS = 1000;

export const MAX_IMPORT_MEMBERS = 200;
export const MAX_IMPORT_LABELS = 200;
export const MAX_IMPORT_LISTS = 200;
export const MAX_IMPORT_CARDS = 1000;
export const MAX_IMPORT_CHECKLISTS_PER_CARD = 100;
export const MAX_IMPORT_CHECKLISTS_TOTAL = 2000;
export const MAX_IMPORT_CHECKLIST_ITEMS_PER_CARD = 500;
export const MAX_IMPORT_CHECKLIST_ITEMS_TOTAL = 5000;
export const MAX_IMPORT_COMMENTS_PER_CARD = 500;
export const MAX_IMPORT_COMMENTS_TOTAL = 5000;
export const MAX_IMPORT_ATTACHMENTS_PER_CARD = 100;
export const MAX_IMPORT_ATTACHMENTS_TOTAL = 2000;

/**
 * Scan raw JSON text in linear time before calling JSON.parse so deeply nested
 * payloads are rejected cleanly without risking call-stack exhaustion.
 */
export function exceedsJsonDepth(text: string, maxDepth: number): boolean {
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i);
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === 92 /* \ */) {
        escaped = true;
      } else if (ch === 34 /* " */) {
        inString = false;
      }
      continue;
    }
    if (ch === 34 /* " */) {
      inString = true;
    } else if (ch === 123 /* { */ || ch === 91 /* [ */) {
      depth++;
      if (depth > maxDepth) return true;
    } else if (ch === 125 /* } */ || ch === 93 /* ] */) {
      if (depth > 0) depth--;
    }
  }
  return false;
}

const NonEmptyIdSchema = z
  .string()
  .trim()
  .min(1, 'ID is required.')
  .max(128, 'ID must be 128 characters or fewer.');

const TitleSchema = z
  .string()
  .trim()
  .min(1, 'Title is required.')
  .max(200, 'Title must be 200 characters or fewer.');

const DescriptionSchema = z
  .string()
  .max(20000, 'Description must be 20000 characters or fewer.');

const HexColorSchema = z.string().regex(/^#[0-9a-f]{6}$/i);
const RoleSchema = z.enum(['owner', 'member']);
const TimestampSchema = z.iso.datetime({ offset: true });
const EmailSchema = z.string().trim().toLowerCase().max(254).email();
const CountSchema = z.int().nonnegative();

const ImportMemberSchema = z
  .object({
    id: NonEmptyIdSchema,
    email: EmailSchema,
    role: RoleSchema,
    createdAt: TimestampSchema,
  })
  .strict();

const ImportBadgeMemberSchema = z
  .object({
    id: NonEmptyIdSchema,
    email: EmailSchema,
  })
  .strict();

const ImportLabelSchema = z
  .object({
    id: NonEmptyIdSchema,
    boardId: NonEmptyIdSchema,
    name: z.string().trim().min(1).max(64),
    color: HexColorSchema,
  })
  .strict();

const ImportChecklistGroupSchema = z
  .object({
    id: NonEmptyIdSchema,
    cardId: NonEmptyIdSchema,
    title: TitleSchema,
    position: z.int(),
  })
  .strict();

const ImportChecklistItemSchema = z
  .object({
    id: NonEmptyIdSchema,
    cardId: NonEmptyIdSchema,
    checklistId: NonEmptyIdSchema.nullable(),
    title: TitleSchema,
    completed: z.boolean(),
    position: z.int(),
  })
  .strict();

const ImportCommentSchema = z
  .object({
    id: NonEmptyIdSchema,
    cardId: NonEmptyIdSchema,
    userId: NonEmptyIdSchema,
    email: EmailSchema,
    body: z.string().trim().min(1).max(5000),
    createdAt: TimestampSchema,
    updatedAt: TimestampSchema.nullable(),
  })
  .strict();

const ImportAttachmentSchema = z
  .object({
    id: NonEmptyIdSchema,
    cardId: NonEmptyIdSchema,
    userId: NonEmptyIdSchema,
    filename: z.string().trim().min(1).max(255),
    contentType: z
      .string()
      .max(128)
      .regex(/^[^\s/]+\/[^\s/]+$/),
    size: z.int().nonnegative().max(MAX_ATTACHMENT_BYTES),
    createdAt: TimestampSchema,
    objectKey: z.string().trim().min(1).max(512),
    url: z.string().trim().min(1).max(512),
  })
  .strict();

const ImportCardBadgesSchema = z
  .object({
    total: CountSchema,
    done: CountSchema,
    comments: CountSchema,
    attachments: CountSchema,
    assigneeEmail: EmailSchema.nullable(),
    assignees: z.array(ImportBadgeMemberSchema).max(MAX_IMPORT_MEMBERS),
    labels: z.array(ImportLabelSchema).max(MAX_IMPORT_LABELS),
  })
  .strict();

const ImportCardSchema = z
  .object({
    id: NonEmptyIdSchema,
    listId: NonEmptyIdSchema,
    title: TitleSchema,
    description: DescriptionSchema,
    position: z.number().finite(),
    createdAt: TimestampSchema,
    updatedAt: TimestampSchema,
    archivedAt: TimestampSchema.nullable(),
    archived: z.boolean(),
    completed: z.boolean(),
    startDate: z.iso.date().nullable(),
    dueDate: z.iso.date().nullable(),
    coverColor: HexColorSchema.nullable(),
    coverAttachmentId: NonEmptyIdSchema.nullable(),
    assigneeId: NonEmptyIdSchema.nullable(),
    assigneeIds: z.array(NonEmptyIdSchema).max(MAX_IMPORT_MEMBERS),
    cardMemberIds: z.array(NonEmptyIdSchema).max(MAX_IMPORT_MEMBERS),
    badges: ImportCardBadgesSchema,
    checklists: z
      .array(ImportChecklistGroupSchema)
      .max(MAX_IMPORT_CHECKLISTS_PER_CARD),
    checklist: z
      .array(ImportChecklistItemSchema)
      .max(MAX_IMPORT_CHECKLIST_ITEMS_PER_CARD),
    comments: z.array(ImportCommentSchema).max(MAX_IMPORT_COMMENTS_PER_CARD),
    attachments: z
      .array(ImportAttachmentSchema)
      .max(MAX_IMPORT_ATTACHMENTS_PER_CARD),
  })
  .strict();

const ImportListSchema = z
  .object({
    id: NonEmptyIdSchema,
    boardId: NonEmptyIdSchema,
    title: TitleSchema,
    position: z.number().finite(),
    createdAt: TimestampSchema,
    updatedAt: TimestampSchema,
    archivedAt: TimestampSchema.nullable(),
    archived: z.boolean(),
    cards: z.array(ImportCardSchema).max(MAX_IMPORT_CARDS),
  })
  .strict();

const ImportOmissionsSchema = z
  .object({
    attachmentBytes: z.string().max(500),
    otherMemberStars: z.string().max(500),
    userAccounts: z.string().max(500),
  })
  .strict();

export const BoardImportV1Schema = z
  .object({
    formatVersion: z.literal(1),
    omissions: ImportOmissionsSchema,
    id: NonEmptyIdSchema,
    title: TitleSchema,
    description: DescriptionSchema,
    role: RoleSchema,
    starred: z.boolean(),
    createdAt: TimestampSchema,
    updatedAt: TimestampSchema,
    archivedAt: TimestampSchema.nullable(),
    archived: z.boolean(),
    members: z.array(ImportMemberSchema).min(1).max(MAX_IMPORT_MEMBERS),
    availableLabels: z.array(ImportLabelSchema).max(MAX_IMPORT_LABELS),
    lists: z.array(ImportListSchema).max(MAX_IMPORT_LISTS),
  })
  .strict()
  .superRefine((board, ctx) => {
    function issue(path: Array<string | number>, message: string) {
      ctx.addIssue({ code: 'custom', path, message });
    }

    if (board.archived !== (board.archivedAt !== null)) {
      issue(['archived'], 'Archived flag must match archivedAt.');
    }

    const memberEmailsById = new Map<string, string>();
    const seenMemberEmails = new Set<string>();
    let hasOwner = false;
    board.members.forEach((member, i) => {
      if (memberEmailsById.has(member.id)) {
        issue(['members', i, 'id'], 'Duplicate id.');
      } else {
        memberEmailsById.set(member.id, member.email);
      }
      if (seenMemberEmails.has(member.email)) {
        issue(['members', i, 'email'], 'Duplicate member email.');
      } else {
        seenMemberEmails.add(member.email);
      }
      if (member.role === 'owner') hasOwner = true;
    });
    if (!hasOwner) {
      issue(['members'], 'Board must have at least one owner.');
    }

    const labelsById = new Map<string, z.infer<typeof ImportLabelSchema>>();
    board.availableLabels.forEach((label, i) => {
      if (labelsById.has(label.id)) {
        issue(['availableLabels', i, 'id'], 'Duplicate id.');
      } else {
        labelsById.set(label.id, label);
      }
      if (label.boardId !== board.id) {
        issue(
          ['availableLabels', i, 'boardId'],
          'Label boardId does not match board id.',
        );
      }
    });

    const seenListIds = new Set<string>();
    const seenCardIds = new Set<string>();
    const seenChecklistIds = new Set<string>();
    const seenChecklistItemIds = new Set<string>();
    const seenCommentIds = new Set<string>();
    const seenAttachmentIds = new Set<string>();
    const seenObjectKeys = new Set<string>();

    let totalCards = 0;
    let totalChecklists = 0;
    let totalChecklistItems = 0;
    let totalComments = 0;
    let totalAttachments = 0;

    board.lists.forEach((list, listIndex) => {
      const listPath: Array<string | number> = ['lists', listIndex];
      if (seenListIds.has(list.id)) {
        issue([...listPath, 'id'], 'Duplicate id.');
      } else {
        seenListIds.add(list.id);
      }
      if (list.boardId !== board.id) {
        issue([...listPath, 'boardId'], 'List boardId does not match board id.');
      }
      if (list.archived !== (list.archivedAt !== null)) {
        issue([...listPath, 'archived'], 'Archived flag must match archivedAt.');
      }

      totalCards += list.cards.length;
      if (totalCards > MAX_IMPORT_CARDS) {
        issue(
          ['lists'],
          `Board may contain at most ${MAX_IMPORT_CARDS} cards.`,
        );
      }

      list.cards.forEach((card, cardIndex) => {
        const cardPath = [...listPath, 'cards', cardIndex];
        if (seenCardIds.has(card.id)) {
          issue([...cardPath, 'id'], 'Duplicate id.');
        } else {
          seenCardIds.add(card.id);
        }
        if (card.listId !== list.id) {
          issue(
            [...cardPath, 'listId'],
            'Card listId does not match parent list id.',
          );
        }
        if (card.archived !== (card.archivedAt !== null)) {
          issue([...cardPath, 'archived'], 'Archived flag must match archivedAt.');
        }

        totalChecklists += card.checklists.length;
        if (totalChecklists > MAX_IMPORT_CHECKLISTS_TOTAL) {
          issue(
            [...cardPath, 'checklists'],
            `Board may contain at most ${MAX_IMPORT_CHECKLISTS_TOTAL} checklists.`,
          );
        }
        const cardGroupIds = new Set<string>();
        card.checklists.forEach((group, groupIndex) => {
          const groupPath = [...cardPath, 'checklists', groupIndex];
          if (seenChecklistIds.has(group.id)) {
            issue([...groupPath, 'id'], 'Duplicate id.');
          } else {
            seenChecklistIds.add(group.id);
          }
          cardGroupIds.add(group.id);
          if (group.cardId !== card.id) {
            issue(
              [...groupPath, 'cardId'],
              'Checklist cardId does not match parent card id.',
            );
          }
        });

        totalChecklistItems += card.checklist.length;
        if (totalChecklistItems > MAX_IMPORT_CHECKLIST_ITEMS_TOTAL) {
          issue(
            [...cardPath, 'checklist'],
            `Board may contain at most ${MAX_IMPORT_CHECKLIST_ITEMS_TOTAL} checklist items.`,
          );
        }
        card.checklist.forEach((item, itemIndex) => {
          const itemPath = [...cardPath, 'checklist', itemIndex];
          if (seenChecklistItemIds.has(item.id)) {
            issue([...itemPath, 'id'], 'Duplicate id.');
          } else {
            seenChecklistItemIds.add(item.id);
          }
          if (item.cardId !== card.id) {
            issue(
              [...itemPath, 'cardId'],
              'Checklist item cardId does not match parent card id.',
            );
          }
          if (item.checklistId !== null && !cardGroupIds.has(item.checklistId)) {
            issue(
              [...itemPath, 'checklistId'],
              'Checklist item references non-existent checklist group.',
            );
          }
        });

        totalComments += card.comments.length;
        if (totalComments > MAX_IMPORT_COMMENTS_TOTAL) {
          issue(
            [...cardPath, 'comments'],
            `Board may contain at most ${MAX_IMPORT_COMMENTS_TOTAL} comments.`,
          );
        }
        card.comments.forEach((comment, commentIndex) => {
          const commentPath = [...cardPath, 'comments', commentIndex];
          if (seenCommentIds.has(comment.id)) {
            issue([...commentPath, 'id'], 'Duplicate id.');
          } else {
            seenCommentIds.add(comment.id);
          }
          if (comment.cardId !== card.id) {
            issue(
              [...commentPath, 'cardId'],
              'Comment cardId does not match parent card id.',
            );
          }
          const memberEmail = memberEmailsById.get(comment.userId);
          if (memberEmail !== undefined && memberEmail !== comment.email) {
            issue(
              [...commentPath, 'email'],
              'Comment email does not match member email.',
            );
          }
        });

        totalAttachments += card.attachments.length;
        if (totalAttachments > MAX_IMPORT_ATTACHMENTS_TOTAL) {
          issue(
            [...cardPath, 'attachments'],
            `Board may contain at most ${MAX_IMPORT_ATTACHMENTS_TOTAL} attachments.`,
          );
        }
        const cardAttachmentIds = new Set<string>();
        card.attachments.forEach((attachment, attIndex) => {
          const attPath = [...cardPath, 'attachments', attIndex];
          if (seenAttachmentIds.has(attachment.id)) {
            issue([...attPath, 'id'], 'Duplicate id.');
          } else {
            seenAttachmentIds.add(attachment.id);
          }
          if (seenObjectKeys.has(attachment.objectKey)) {
            issue([...attPath, 'objectKey'], 'Duplicate objectKey.');
          } else {
            seenObjectKeys.add(attachment.objectKey);
          }
          cardAttachmentIds.add(attachment.id);
          if (attachment.cardId !== card.id) {
            issue(
              [...attPath, 'cardId'],
              'Attachment cardId does not match parent card id.',
            );
          }
          if (attachment.url !== `/api/attachments/${attachment.id}/download`) {
            issue(
              [...attPath, 'url'],
              'Attachment url does not match attachment id.',
            );
          }
        });

        if (
          card.coverAttachmentId !== null &&
          !cardAttachmentIds.has(card.coverAttachmentId)
        ) {
          issue(
            [...cardPath, 'coverAttachmentId'],
            'coverAttachmentId references non-existent attachment.',
          );
        }

        const assigneeIdSet = new Set<string>();
        card.assigneeIds.forEach((uid, i) => {
          if (assigneeIdSet.has(uid)) {
            issue([...cardPath, 'assigneeIds', i], 'Duplicate id.');
          } else {
            assigneeIdSet.add(uid);
          }
          if (!memberEmailsById.has(uid)) {
            issue(
              [...cardPath, 'assigneeIds', i],
              'Assignee references non-existent member.',
            );
          }
        });

        const cardMemberIdSet = new Set<string>();
        card.cardMemberIds.forEach((uid, i) => {
          if (cardMemberIdSet.has(uid)) {
            issue([...cardPath, 'cardMemberIds', i], 'Duplicate id.');
          } else {
            cardMemberIdSet.add(uid);
          }
          if (!memberEmailsById.has(uid)) {
            issue(
              [...cardPath, 'cardMemberIds', i],
              'Card member references non-existent member.',
            );
          } else if (!assigneeIdSet.has(uid)) {
            issue(
              [...cardPath, 'cardMemberIds', i],
              'Card member is missing from assigneeIds.',
            );
          }
        });

        if (card.assigneeId !== null) {
          if (!memberEmailsById.has(card.assigneeId)) {
            issue(
              [...cardPath, 'assigneeId'],
              'assigneeId references non-existent member.',
            );
          } else if (!assigneeIdSet.has(card.assigneeId)) {
            issue(
              [...cardPath, 'assigneeId'],
              'assigneeId is missing from assigneeIds.',
            );
          }
        }

        for (const uid of assigneeIdSet) {
          if (!cardMemberIdSet.has(uid) && uid !== card.assigneeId) {
            issue(
              [...cardPath, 'assigneeIds'],
              'assigneeIds is inconsistent with cardMemberIds and assigneeId.',
            );
            break;
          }
        }

        const doneCount = card.checklist.filter((item) => item.completed).length;
        if (card.badges.total !== card.checklist.length) {
          issue([...cardPath, 'badges', 'total'], 'Badge count mismatch.');
        }
        if (card.badges.done !== doneCount) {
          issue([...cardPath, 'badges', 'done'], 'Badge count mismatch.');
        }
        if (card.badges.comments !== card.comments.length) {
          issue([...cardPath, 'badges', 'comments'], 'Badge count mismatch.');
        }
        if (card.badges.attachments !== card.attachments.length) {
          issue([...cardPath, 'badges', 'attachments'], 'Badge count mismatch.');
        }

        const expectedAssigneeEmail =
          card.assigneeId === null
            ? null
            : (memberEmailsById.get(card.assigneeId) ?? null);
        if (card.badges.assigneeEmail !== expectedAssigneeEmail) {
          issue(
            [...cardPath, 'badges', 'assigneeEmail'],
            'Badge assigneeEmail does not match assigneeId.',
          );
        }

        const remainingAssignees = new Set(assigneeIdSet);
        card.badges.assignees.forEach((assignee, i) => {
          const email = memberEmailsById.get(assignee.id);
          if (!remainingAssignees.delete(assignee.id) || email !== assignee.email) {
            issue(
              [...cardPath, 'badges', 'assignees', i],
              'Badge assignees do not match card assignees.',
            );
          }
        });
        if (remainingAssignees.size > 0) {
          issue(
            [...cardPath, 'badges', 'assignees'],
            'Badge assignees do not match card assignees.',
          );
        }

        const linkedLabels = new Set<string>();
        card.badges.labels.forEach((label, i) => {
          if (linkedLabels.has(label.id)) {
            issue([...cardPath, 'badges', 'labels', i, 'id'], 'Duplicate id.');
            return;
          }
          linkedLabels.add(label.id);
          const defined = labelsById.get(label.id);
          if (
            !defined ||
            defined.boardId !== board.id ||
            label.boardId !== board.id ||
            defined.name !== label.name ||
            defined.color !== label.color
          ) {
            issue(
              [...cardPath, 'badges', 'labels', i],
              'Card label does not match availableLabels.',
            );
          }
        });
      });
    });
  });

export type BoardImportV1 = z.infer<typeof BoardImportV1Schema>;

export type BoardImportResult = {
  id: string;
  title: string;
  role: 'owner';
  description?: string;
  starred: boolean;
  archived: boolean;
  counts: {
    members: number;
    labels: number;
    lists: number;
    cards: number;
    checklists: number;
    checklistItems: number;
    comments: number;
    omittedAttachments: number;
  };
};
