import {
  index,
  integer,
  primaryKey,
  real,
  sqliteTable,
  text,
} from 'drizzle-orm/sqlite-core';

export const users = sqliteTable('users', {
  id: text('id').primaryKey(),
  email: text('email').notNull().unique(),
  createdAt: text('created_at').notNull(),
});

export const boards = sqliteTable(
  'boards',
  {
    id: text('id').primaryKey(),
    title: text('title').notNull(),
    description: text('description').notNull().default(''),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
    archivedAt: text('archived_at'),
  },
  (table) => [index('boards_archived_at_idx').on(table.archivedAt)],
);

export const boardMembers = sqliteTable(
  'board_members',
  {
    boardId: text('board_id')
      .notNull()
      .references(() => boards.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    role: text('role', { enum: ['owner', 'member'] }).notNull(),
    starred: integer('starred', { mode: 'boolean' }).notNull().default(false),
    createdAt: text('created_at').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.boardId, table.userId] }),
    index('board_members_user_id_idx').on(table.userId),
    index('board_members_role_idx').on(table.boardId, table.role),
  ],
);

export const lists = sqliteTable(
  'lists',
  {
    id: text('id').primaryKey(),
    boardId: text('board_id')
      .notNull()
      .references(() => boards.id, { onDelete: 'cascade' }),
    title: text('title').notNull(),
    position: real('position').notNull(),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
    archivedAt: text('archived_at'),
  },
  (table) => [
    index('lists_board_id_idx').on(
      table.boardId,
      table.archivedAt,
      table.position,
      table.id,
    ),
  ],
);

export const cards = sqliteTable(
  'cards',
  {
    id: text('id').primaryKey(),
    listId: text('list_id')
      .notNull()
      .references(() => lists.id, { onDelete: 'cascade' }),
    title: text('title').notNull(),
    description: text('description').notNull(),
    startDate: text('start_date'),
    dueDate: text('due_date'),
    completed: integer('completed', { mode: 'boolean' })
      .notNull()
      .default(false),
    assigneeId: text('assignee_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    coverColor: text('cover_color'),
    coverAttachmentId: text('cover_attachment_id'),
    position: real('position').notNull(),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
    archivedAt: text('archived_at'),
  },
  (table) => [
    index('cards_list_id_idx').on(
      table.listId,
      table.archivedAt,
      table.position,
      table.id,
    ),
  ],
);

export const cardMembers = sqliteTable(
  'card_members',
  {
    cardId: text('card_id')
      .notNull()
      .references(() => cards.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
  },
  (table) => [
    primaryKey({ columns: [table.cardId, table.userId] }),
    index('card_members_user_idx').on(table.userId),
  ],
);

export const labels = sqliteTable(
  'labels',
  {
    id: text('id').primaryKey(),
    boardId: text('board_id')
      .notNull()
      .references(() => boards.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    color: text('color').notNull(),
  },
  (t) => [index('labels_board_idx').on(t.boardId)],
);

const cardRef = () =>
  text('card_id')
    .notNull()
    .references(() => cards.id, { onDelete: 'cascade' });

export const cardLabels = sqliteTable(
  'card_labels',
  {
    cardId: cardRef(),
    labelId: text('label_id')
      .notNull()
      .references(() => labels.id, { onDelete: 'cascade' }),
  },
  (t) => [
    primaryKey({ columns: [t.cardId, t.labelId] }),
    index('card_labels_label_idx').on(t.labelId),
  ],
);

export const checklists = sqliteTable(
  'checklists',
  {
    id: text('id').primaryKey(),
    cardId: cardRef(),
    title: text('title').notNull(),
    position: integer('position').notNull(),
  },
  (t) => [index('checklists_card_idx').on(t.cardId, t.position)],
);

export const checklistItems = sqliteTable(
  'checklist_items',
  {
    id: text('id').primaryKey(),
    cardId: cardRef(),
    checklistId: text('checklist_id').references(() => checklists.id, {
      onDelete: 'cascade',
    }),
    title: text('title').notNull(),
    completed: integer('completed', { mode: 'boolean' })
      .notNull()
      .default(false),
    position: integer('position').notNull(),
  },
  (t) => [
    index('checklist_order_idx').on(t.cardId, t.position),
    index('checklist_completed_idx').on(t.cardId, t.completed),
    index('checklist_items_group_idx').on(t.checklistId, t.position),
  ],
);

export const comments = sqliteTable(
  'comments',
  {
    id: text('id').primaryKey(),
    cardId: cardRef(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id),
    body: text('body').notNull(),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at'),
  },
  (t) => [index('comments_card_idx').on(t.cardId, t.createdAt, t.id)],
);

export const attachments = sqliteTable(
  'attachments',
  {
    id: text('id').primaryKey(),
    cardId: cardRef(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id),
    objectKey: text('object_key').notNull().unique(),
    filename: text('filename').notNull(),
    contentType: text('content_type').notNull(),
    size: integer('size').notNull(),
    createdAt: text('created_at').notNull(),
  },
  (t) => [index('attachments_card_idx').on(t.cardId, t.createdAt)],
);

export const pendingFileDeletes = sqliteTable('pending_file_deletes', {
  objectKey: text('object_key').primaryKey(),
});

export const ownerSessions = sqliteTable('owner_sessions', {
  digest: text('digest').primaryKey(),
  expires: integer('expires').notNull(),
});

export const loginLimits = sqliteTable('login_limits', {
  bucket: text('bucket').primaryKey(),
  attempts: integer('attempts').notNull(),
  expires: integer('expires').notNull(),
});
