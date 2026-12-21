import { Hono } from 'hono';
import { and, eq, sql } from 'drizzle-orm';
import {
  ChecklistInputSchema,
  ChecklistUpdateSchema,
  CommentInputSchema,
  LabelInputSchema,
} from '@tact/shared';
import { visibleBoard, visibleCard } from '../db/access';
import { labels, cardLabels, checklistItems, comments } from '../db/schema';
import { apiError } from '../errors';
import type { AppEnv } from '../env';
import { input, account, missing } from '../lib/http';

export const detailRoutes = new Hono<AppEnv>();

detailRoutes.post('/boards/:boardId/labels', async (c) => {
  const { db, user } = await account(c);
  const boardId = c.req.param('boardId');
  if (!(await visibleBoard(db, boardId, user.id))) return missing(c);
  const data = await input(c, LabelInputSchema);
  if (!data.ok) return data.response;
  const [label] = await db
    .insert(labels)
    .values({ id: crypto.randomUUID(), boardId, ...data.value })
    .returning();
  return c.json(label, 201);
});

detailRoutes.on(['PATCH', 'DELETE'], '/labels/:id', async (c) => {
  const { db, user } = await account(c);
  const where = eq(labels.id, c.req.param('id'));
  const [label] = await db.select().from(labels).where(where);
  if (!label || !(await visibleBoard(db, label.boardId, user.id)))
    return missing(c);
  if (c.req.method === 'DELETE') {
    await db.delete(labels).where(where);
    return c.body(null, 204);
  }
  const data = await input(
    c,
    LabelInputSchema.partial().refine((value) => Object.keys(value).length > 0),
  );
  if (!data.ok) return data.response;
  const [updated] = await db
    .update(labels)
    .set(data.value)
    .where(where)
    .returning();
  return c.json(updated);
});

detailRoutes.on(
  ['PUT', 'DELETE'],
  '/cards/:cardId/labels/:labelId',
  async (c) => {
    const { db, user } = await account(c);
    const { cardId, labelId } = c.req.param();
    const found = await visibleCard(db, cardId, user.id);
    if (!found) return missing(c);
    const [label] = await db
      .select()
      .from(labels)
      .where(and(eq(labels.id, labelId), eq(labels.boardId, found.boardId)));
    if (!label) return missing(c);
    if (c.req.method === 'PUT') {
      await db
        .insert(cardLabels)
        .values({ cardId, labelId })
        .onConflictDoNothing();
    } else {
      await db
        .delete(cardLabels)
        .where(
          and(eq(cardLabels.cardId, cardId), eq(cardLabels.labelId, labelId)),
        );
    }
    return c.body(null, 204);
  },
);

detailRoutes.post('/cards/:id/checklist', async (c) => {
  const { db, user } = await account(c);
  const cardId = c.req.param('id');
  if (!(await visibleCard(db, cardId, user.id))) return missing(c);
  const data = await input(c, ChecklistInputSchema);
  if (!data.ok) return data.response;
  const [item] = await db
    .insert(checklistItems)
    .values({
      id: crypto.randomUUID(),
      cardId,
      ...data.value,
      position: sql`(SELECT coalesce(max(position),0)+1 FROM checklist_items WHERE card_id=${cardId})`,
    })
    .returning();
  return c.json(item, 201);
});

detailRoutes.on(['PATCH', 'DELETE'], '/checklist/:id', async (c) => {
  const { db, user } = await account(c);
  const where = eq(checklistItems.id, c.req.param('id'));
  const [item] = await db.select().from(checklistItems).where(where);
  if (!item || !(await visibleCard(db, item.cardId, user.id)))
    return missing(c);
  if (c.req.method === 'DELETE') {
    await db.delete(checklistItems).where(where);
    return c.body(null, 204);
  }
  const data = await input(c, ChecklistUpdateSchema);
  if (!data.ok) return data.response;
  const [updated] = await db
    .update(checklistItems)
    .set(data.value)
    .where(where)
    .returning();
  return c.json(updated);
});

detailRoutes.post('/cards/:id/comments', async (c) => {
  const { db, user } = await account(c);
  const cardId = c.req.param('id');
  if (!(await visibleCard(db, cardId, user.id))) return missing(c);
  const data = await input(c, CommentInputSchema);
  if (!data.ok) return data.response;
  const [comment] = await db
    .insert(comments)
    .values({
      id: crypto.randomUUID(),
      cardId,
      userId: user.id,
      ...data.value,
      createdAt: new Date().toISOString(),
    })
    .returning();
  return c.json({ ...comment, email: user.email }, 201);
});

detailRoutes.delete('/comments/:id', async (c) => {
  const { db, user } = await account(c);
  const where = eq(comments.id, c.req.param('id'));
  const [comment] = await db.select().from(comments).where(where);
  if (!comment || !(await visibleCard(db, comment.cardId, user.id)))
    return missing(c);
  if (comment.userId !== user.id)
    return c.json(
      apiError('FORBIDDEN', 'Only the author can delete this comment.'),
      403,
    );
  await db.delete(comments).where(where);
  return c.body(null, 204);
});
