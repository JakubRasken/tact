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

export const BoardSchema = z.object({
  id: z.string(),
  title: z.string(),
});

export type Board = z.infer<typeof BoardSchema>;

export const ListSchema = z.object({
  id: z.string(),
  boardId: z.string(),
  title: z.string(),
  position: z.number(),
});

export type List = z.infer<typeof ListSchema>;

export const CardSchema = z.object({
  id: z.string(),
  listId: z.string(),
  title: z.string(),
  description: z.string(),
  position: z.number(),
});

export type Card = z.infer<typeof CardSchema>;

export const BoardDetailSchema = BoardSchema.extend({
  lists: z.array(ListSchema.extend({ cards: z.array(CardSchema) })),
});

export type BoardDetail = z.infer<typeof BoardDetailSchema>;

export const CreateBoardInputSchema = z.object({
  title: TitleSchema,
});

export type CreateBoardInput = z.infer<typeof CreateBoardInputSchema>;

export const UpdateBoardInputSchema = z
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

export type UpdateBoardInput = z.infer<typeof UpdateBoardInputSchema>;

export const CreateListInputSchema = z.object({
  title: TitleSchema,
});

export type CreateListInput = z.infer<typeof CreateListInputSchema>;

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

export type UpdateListInput = z.infer<typeof UpdateListInputSchema>;

export const MoveListInputSchema = z.object({
  previousListId: z.string().min(1).nullable(),
  nextListId: z.string().min(1).nullable(),
});

export type MoveListInput = z.infer<typeof MoveListInputSchema>;

export const CreateCardInputSchema = z.object({
  title: TitleSchema,
  description: DescriptionSchema.optional(),
});

export type CreateCardInput = z.infer<typeof CreateCardInputSchema>;

export const UpdateCardInputSchema = z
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
    { message: 'Provide a title, description, or set archived to true.' },
  );

export type UpdateCardInput = z.infer<typeof UpdateCardInputSchema>;

export const MoveCardInputSchema = z.object({
  listId: z.string().min(1),
  previousCardId: z.string().min(1).nullable(),
  nextCardId: z.string().min(1).nullable(),
});

export type MoveCardInput = z.infer<typeof MoveCardInputSchema>;

export * from './positioning';
