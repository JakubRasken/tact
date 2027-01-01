import { createId } from '../lib/createId';
import { Hono } from 'hono';
import { and, eq, exists, sql } from 'drizzle-orm';
import {
  ChecklistGroupInputSchema,
  ChecklistInputSchema,
  ChecklistUpdateSchema,
  CommentInputSchema,
  CreateCommentInputSchema,
  LabelInputSchema,
} from '@tact/shared';
import { visibleBoard, visibleBoardQuery, visibleCard, visibleCardQuery } from '../db/access';
import {
  cardLabels,
  checklistItems,
  checklists,
  comments,
  labels,
} from '../db/schema';
import { apiError } from '../errors';
import type { AppEnv } from '../env';
import { account, input, missing } from '../lib/http';

export const detailRoutes = new Hono<AppEnv>();

detailRoutes.post('/boards/:boardId/labels', async (c) => {
  const { db, user } = await account(c);
  const boardId = c.req.param('boardId');
  if (!(await visibleBoard(db, boardId, user.id))) return missing(c);
  const data = await input(c, LabelInputSchema);
  if (!data.ok) return data.response;
  const [label] = await db
    .insert(labels)
    .select(sql`
      SELECT ${crypto.randomUUID()}, ${boardId}, ${data.value.name}, ${data.value.color}
      WHERE EXISTS ${visibleBoardQuery(db, boardId, user.id)}
    `)
    .returning();
  if (!label) return missing(c);
  return c.json(label, 201);
});

detailRoutes.on(['PATCH', 'DELETE'], '/labels/:id', async (c) => {
  const { db, user } = await account(c);
  const where = eq(labels.id, c.req.param('id'));
  const [label] = await db.select().from(labels).where(where);
  if (!label || !(await visibleBoard(db, label.boardId, user.id)))
    return missing(c);
  const target = and(
    where,
    eq(labels.boardId, label.boardId),
    exists(visibleBoardQuery(db, label.boardId, user.id)),
  );
  if (c.req.method === 'DELETE') {
    const [, [deleted]] = await db.batch([
      db.delete(cardLabels).where(
        and(
          eq(cardLabels.labelId, label.id),
          exists(db.select({ id: labels.id }).from(labels).where(target)),
        ),
      ),
      db.delete(labels).where(target).returning({ id: labels.id }),
    ]);
    if (!deleted) return missing(c);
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
    .where(target)
    .returning();
  if (!updated) return missing(c);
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
      const [, visible] = await db.batch([
        db
          .delete(cardLabels)
          .where(
            and(
              eq(cardLabels.cardId, cardId),
              eq(cardLabels.labelId, labelId),
              exists(visibleCardQuery(db, cardId, user.id)),
            ),
          ),
        visibleCardQuery(db, cardId, user.id),
      ]);
      if (!visible.length) return missing(c);
    }
    return c.body(null, 204);
  },
);

detailRoutes.post('/cards/:id/checklists', async (c) => {
  const { db, user } = await account(c);
  const cardId = c.req.param('id');
  if (!(await visibleCard(db, cardId, user.id))) return missing(c);
  const data = await input(c, ChecklistGroupInputSchema);
  if (!data.ok) return data.response;
  const [group] = await db
    .insert(checklists)
    .values({
      id: crypto.randomUUID(),
      cardId,
      title: data.value.title,
      position: sql`(SELECT coalesce(max(position),0)+1 FROM checklists WHERE card_id=${cardId})`,
    })
    .returning();
  return c.json(group, 201);
});

detailRoutes.on(['PATCH', 'DELETE'], '/checklists/:id', async (c) => {
  const { db, user } = await account(c);
  const where = eq(checklists.id, c.req.param('id'));
  const [group] = await db.select().from(checklists).where(where);
  if (!group || !(await visibleCard(db, group.cardId, user.id)))
    return missing(c);
  const target = and(
    where,
    eq(checklists.cardId, group.cardId),
    exists(visibleCardQuery(db, group.cardId, user.id)),
  );
  if (c.req.method === 'DELETE') {
    const [, [deleted]] = await db.batch([
      db.delete(checklistItems).where(
        and(
          eq(checklistItems.checklistId, group.id),
          exists(db.select({ id: checklists.id }).from(checklists).where(target)),
        ),
      ),
      db.delete(checklists).where(target).returning({ id: checklists.id }),
    ]);
    if (!deleted) return missing(c);
    return c.body(null, 204);
  }
  const data = await input(c, ChecklistGroupInputSchema);
  if (!data.ok) return data.response;
  const [updated] = await db
    .update(checklists)
    .set({ title: data.value.title })
    .where(target)
    .returning();
  if (!updated) return missing(c);
  return c.json(updated);
});

detailRoutes.post('/cards/:id/checklist', async (c) => {
  const { db, user } = await account(c);
  const cardId = c.req.param('id');
  if (!(await visibleCard(db, cardId, user.id))) return missing(c);
  const data = await input(c, ChecklistInputSchema);
  if (!data.ok) return data.response;
  const checklistId = data.value.checklistId ?? null;
  if (checklistId) {
    const [group] = await db
      .select({ id: checklists.id })
      .from(checklists)
      .where(and(eq(checklists.id, checklistId), eq(checklists.cardId, cardId)));
    if (!group) return missing(c);
  }
  const [item] = await db
    .insert(checklistItems)
    .values({
      id: crypto.randomUUID(),
      cardId,
      checklistId,
      title: data.value.title,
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
  const target = and(
    where,
    eq(checklistItems.cardId, item.cardId),
    exists(visibleCardQuery(db, item.cardId, user.id)),
  );
  if (c.req.method === 'DELETE') {
    const [deleted] = await db
      .delete(checklistItems)
      .where(target)
      .returning({ id: checklistItems.id });
    if (!deleted) return missing(c);
    return c.body(null, 204);
  }
  const data = await input(c, ChecklistUpdateSchema);
  if (!data.ok) return data.response;
  const [updated] = await db
    .update(checklistItems)
    .set(data.value)
    .where(target)
    .returning();
  if (!updated) return missing(c);
  return c.json(updated);
});

detailRoutes.post('/cards/:id/comments', async (c) => {
  const { db, user } = await account(c);
  const cardId = c.req.param('id');
  if (!(await visibleCard(db, cardId, user.id))) return missing(c);
  const data = await input(c, CreateCommentInputSchema);
  if (!data.ok) return data.response;
  const id = await createId('comments', user.id, cardId, data.value);
  let [comment] = await db
    .insert(comments)
    .select(sql`
      SELECT ${id}, ${cardId}, ${user.id}, ${data.value.body},
             ${new Date().toISOString()}, NULL
      WHERE EXISTS ${visibleCardQuery(db, cardId, user.id)}
    `)
    .onConflictDoNothing({ target: comments.id })
    .returning();
  if (!comment && data.value.requestId) {
    [comment] = await db
      .select()
      .from(comments)
      .where(and(
        eq(comments.id, id),
        eq(comments.cardId, cardId),
        exists(visibleCardQuery(db, cardId, user.id)),
      ));
  }
  if (!comment) return missing(c);
  return c.json({ ...comment, email: user.email }, 201);
});

detailRoutes.on(['PATCH', 'DELETE'], '/comments/:id', async (c) => {
  const { db, user } = await account(c);
  const where = eq(comments.id, c.req.param('id'));
  const [comment] = await db.select().from(comments).where(where);
  if (!comment || !(await visibleCard(db, comment.cardId, user.id)))
    return missing(c);
  if (comment.userId !== user.id)
    return c.json(
      apiError(
        'FORBIDDEN',
        c.req.method === 'DELETE'
          ? 'Only the author can delete this comment.'
          : 'Only the author can edit this comment.',
      ),
      403,
    );
  const writable = and(
    where,
    eq(comments.userId, user.id),
    eq(comments.cardId, comment.cardId),
    exists(visibleCardQuery(db, comment.cardId, user.id)),
  );
  if (c.req.method === 'DELETE') {
    const [deleted] = await db.delete(comments).where(writable).returning({ id: comments.id });
    if (!deleted) return missing(c);
    return c.body(null, 204);
  }
  const data = await input(c, CommentInputSchema);
  if (!data.ok) return data.response;
  const [updated] = await db
    .update(comments)
    .set({ body: data.value.body, updatedAt: new Date().toISOString() })
    .where(writable)
    .returning();
  if (!updated) return missing(c);
  return c.json({ ...updated, email: user.email }, 200);
});
