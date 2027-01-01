import { z } from 'zod';

export const UserSchema = z.object({
  id: z.string().uuid(),
  email: z.string().email(),
  createdAt: z.string().datetime(),
});

export type User = z.infer<typeof UserSchema>;

export const ApiErrorSchema = z.object({
  error: z.object({
    code: z.string(),
    message: z.string(),
    fields: z.record(z.string(), z.array(z.string())).optional(),
  }),
});

export type ApiError = z.infer<typeof ApiErrorSchema>;

const TitleSchema = z
  .string()
  .trim()
  .min(1, 'Title is required.')
  .max(200, 'Title must be 200 characters or fewer.');

const DescriptionSchema = z
  .string()
  .max(20000, 'Description must be 20000 characters or fewer.');

const HexColorSchema = z.string().regex(/^#[0-9a-f]{6}$/i);

export const RoleSchema = z.enum(['owner', 'member']);
export type Role = z.infer<typeof RoleSchema>;

export const BoardSchema = z.object({
  id: z.string(),
  title: z.string(),
  role: RoleSchema,
  description: z.string().optional(),
  starred: z.boolean().optional(),
});

export type Board = z.infer<typeof BoardSchema>;

export const StarBoardSchema = z.object({ starred: z.boolean() }).strict();
export const ChangeRoleSchema = z.object({ role: RoleSchema }).strict();
export const AddMemberSchema = z
  .object({
    email: z.string().trim().toLowerCase().max(254).email(),
    role: RoleSchema.default('member'),
  })
  .strict();
export type BoardMember = Member & { role: Role };

export const SearchQuerySchema = z.object({
  q: TitleSchema,
  offset: z.coerce.number().int().nonnegative().default(0),
});
export type SearchResult = {
  id: string;
  title: string;
  boardId: string;
  boardTitle: string;
  listTitle: string;
};
export type SearchPage = { results: SearchResult[]; nextOffset: number | null };

export const ListSchema = z.object({
  id: z.string(),
  boardId: z.string(),
  title: z.string(),
  position: z.number(),
});

export type List = z.infer<typeof ListSchema>;

export { MAX_ATTACHMENT_BYTES } from './constants';

export const LabelInputSchema = z
  .object({
    name: z.string().trim().min(1).max(64),
    color: HexColorSchema,
  })
  .strict();
export const LabelSchema = LabelInputSchema.extend({
  id: z.string(),
  boardId: z.string(),
});
export type Label = z.infer<typeof LabelSchema>;

export const MemberSchema = UserSchema.pick({ id: true, email: true });
export type Member = z.infer<typeof MemberSchema>;

export const ChecklistGroupInputSchema = z
  .object({ title: TitleSchema })
  .strict();
export type ChecklistGroup = {
  id: string;
  cardId: string;
  title: string;
  position: number;
};

export const ChecklistInputSchema = z
  .object({
    title: TitleSchema,
    checklistId: z.string().min(1).nullable().optional(),
  })
  .strict();
export const ChecklistUpdateSchema = z
  .object({
    title: TitleSchema.optional(),
    completed: z.boolean().optional(),
  })
  .strict()
  .refine((value) => Object.keys(value).length > 0);

export const CommentInputSchema = z
  .object({ body: z.string().trim().min(1).max(5000) })
  .strict();

export const CreateCommentInputSchema = CommentInputSchema.extend({
  requestId: z.uuid().optional(),
});

export type ChecklistItem = {
  id: string;
  cardId: string;
  checklistId?: string | null;
  title: string;
  completed: boolean;
  position: number;
};

export type Comment = {
  id: string;
  cardId: string;
  userId: string;
  email: string;
  body: string;
  createdAt: string;
  updatedAt?: string | null;
};

export type Attachment = {
  id: string;
  cardId: string;
  userId: string;
  filename: string;
  size: number;
  createdAt: string;
  contentType: string;
};

export const CardSchema = z.object({
  updatedAt: z.string().optional(),
  id: z.string(),
  listId: z.string(),
  title: z.string(),
  description: z.string(),
  completed: z.boolean(),
  startDate: z.iso.date().nullable().optional(),
  dueDate: z.iso.date().nullable(),
  assigneeId: z.uuid().nullable(),
  assigneeIds: z.array(z.uuid()).optional(),
  coverColor: HexColorSchema.nullable().optional(),
  coverAttachmentId: z.string().nullable().optional(),
  badges: z
    .object({
      labels: z.array(LabelSchema),
      assigneeEmail: z.string().nullable(),
      assignees: z.array(MemberSchema).optional(),
      total: z.number(),
      done: z.number(),
      comments: z.number(),
      attachments: z.number(),
    })
    .optional(),
  position: z.number(),
});

export type Card = z.infer<typeof CardSchema>;

export type CardDetail = Card & {
  labels: Label[];
  availableLabels: Label[];
  members: Member[];
  assigneeIds: string[];
  checklists: ChecklistGroup[];
  checklist: ChecklistItem[];
  comments: Comment[];
  attachments: Attachment[];
};

export const BoardDetailSchema = BoardSchema.extend({
  lists: z.array(ListSchema.extend({ cards: z.array(CardSchema) })),
});

export type BoardDetail = z.infer<typeof BoardDetailSchema>;

export type ArchivedItems = {
  lists: List[];
  cards: Array<Card & { listTitle: string }>;
};

export const CreateBoardInputSchema = z.object({
  title: TitleSchema,
  description: DescriptionSchema.optional(),
});

export const UpdateBoardInputSchema = z
  .object({
    title: TitleSchema.optional(),
    description: DescriptionSchema.optional(),
    archived: z.literal(true).optional(),
  })
  .refine(
    (value) =>
      value.title !== undefined ||
      value.description !== undefined ||
      value.archived !== undefined,
    {
      message: 'Provide a title, description, or set archived to true.',
    },
  );

export const CreateListInputSchema = z.object({
  requestId: z.uuid().optional(),
  title: TitleSchema,
});

export const UpdateListInputSchema = z
  .object({
    title: TitleSchema.optional(),
    archived: z.literal(true).optional(),
  })
  .refine(
    (value) => value.title !== undefined || value.archived !== undefined,
    {
      message: 'Provide a title or set archived to true.',
    },
  );

export const MoveListInputSchema = z.object({
  previousListId: z.string().min(1).nullable(),
  nextListId: z.string().min(1).nullable(),
});

export const CopyListInputSchema = z
  .object({
    title: TitleSchema.optional(),
  })
  .strict();

export const SortListInputSchema = z
  .object({
    by: z.enum(['dueDate', 'title', 'newest', 'oldest']),
  })
  .strict();

export const MoveListCardsInputSchema = z
  .object({
    targetListId: z.string().min(1),
  })
  .strict();

export const CreateCardInputSchema = z
  .object({
    requestId: z.uuid().optional(),
    title: TitleSchema,
    description: DescriptionSchema.optional(),
  })
  .strict();

export const UpdateCardInputSchema = z
  .object({
    expectedUpdatedAt: z.iso.datetime().optional(),
    title: TitleSchema.optional(),
    description: DescriptionSchema.optional(),
    completed: z.boolean().optional(),
    assigneeId: z.uuid().nullable().optional(),
    startDate: z.iso.date().nullable().optional(),
    dueDate: z.iso.date().nullable().optional(),
    coverColor: HexColorSchema.nullable().optional(),
    coverAttachmentId: z.string().min(1).nullable().optional(),
    archived: z.literal(true).optional(),
  })
  .strict()
  .refine((value) => Object.keys(value).some((key) => key !== 'expectedUpdatedAt'), {
    message: 'No changes supplied.',
  });

export const MoveCardInputSchema = z.object({
  listId: z.string().min(1),
  previousCardId: z.string().min(1).nullable(),
  nextCardId: z.string().min(1).nullable(),
});

export const CopyCardInputSchema = z
  .object({
    title: TitleSchema.optional(),
    listId: z.string().min(1).optional(),
  })
  .strict();

export * from './positioning';
export * from './dueDates';
export { OverviewSchema, type Overview } from './agents';

export type TrelloImportSummary = {
  imported: {
    lists: number;
    archivedLists: number;
    cards: number;
    archivedCards: number;
    labels: number;
    checklists: number;
    checklistItems: number;
    comments: number;
    urlAttachments: number;
  };
  omitted: {
    members: number;
    cardAssignments: number;
    uploadedAttachments: number;
    urlAttachments: number;
    coverImages: number;
    customFields: number;
    customFieldValues: number;
    checklistItemDueDates: number;
    checklistItemAssignees: number;
    orphanedComments: number;
    truncatedComments: number;
    activityActions: number;
  };
};

export type TrelloImportResult = {
  id: string;
  archived: boolean;
  created: boolean;
  summary?: TrelloImportSummary;
  warnings?: string[];
};
