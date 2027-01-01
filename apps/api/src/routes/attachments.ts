import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import {
  and,
  count,
  eq,
  exists,
  inArray,
  isNotNull,
  isNull,
  sql,
} from 'drizzle-orm';
import { MAX_ATTACHMENT_BYTES } from '@tact/shared';
import {
  attachments,
  boardMembers,
  boards,
  cardLabels,
  cardMembers,
  cards,
  checklistItems,
  checklists,
  comments,
  lists,
  pendingFileDeletes,
} from '../db/schema';
import { visibleCard, visibleCardQuery } from '../db/access';
import { publicAttachment } from '../db/details';
import type { Db } from '../db/client';
import type { AppEnv } from '../env';
import { account, missing, type Ctx } from '../lib/http';
import { apiError } from '../errors';

export const attachmentRoutes = new Hono<AppEnv>();
const maxFilesPerCard = 100;
const cardFull = (c: Ctx) =>
  c.json(apiError('VALIDATION_ERROR', 'Cards may have at most 100 attachments.'), 400);
const tooLarge = (c: Ctx) =>
  c.json(apiError('FILE_TOO_LARGE', 'Files must be 10 MB or smaller.'), 413);
const unavailable = (c: Ctx) =>
  c.json(apiError('STORAGE_ERROR', 'File storage is unavailable.'), 503);

export const SAFE_IMAGE_TYPES = new Set([
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
  'image/avif',
]);

// Screen image declarations against container signatures, without decoding files.
function matchesImage(type: string, bytes: Uint8Array) {
  const header = String.fromCharCode(...bytes.subarray(0, 16));
  switch (type) {
    case 'image/png':
      return header.startsWith('\x89PNG\r\n\x1a\n');
    case 'image/jpeg':
      return header.startsWith('\xff\xd8\xff');
    case 'image/gif':
      return header.startsWith('GIF87a') || header.startsWith('GIF89a');
    case 'image/webp':
      return header.startsWith('RIFF') && header.slice(8, 12) === 'WEBP';
    case 'image/avif':
      return ['ftypavif', 'ftypavis'].includes(header.slice(4, 12));
    default:
      return false;
  }
}

async function attachmentType(file: File) {
  const type = file.type.split(';')[0].trim().toLowerCase();
  if (type.length > 128 || !/^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/.test(type))
    return 'application/octet-stream';
  if (SAFE_IMAGE_TYPES.has(type) &&
      !matchesImage(type, new Uint8Array(await file.slice(0, 16).arrayBuffer())))
    return 'application/octet-stream';
  return type;
}

export function safeName(name: string) {
  const leaf = name.normalize('NFKC').split(/[\\/]/).pop() ?? '';
  const clean = leaf
    .replace(/[\p{Cc}\p{Cf}<>:"|?*]/gu, '_')
    .replace(/^[.\s]+|[.\s]+$/g, '');
  return Array.from(clean).slice(0, 160).join('') || 'attachment';
}

function disposition(name: string) {
  const filename = safeName(name);
  const fallback = filename.replace(/[^A-Za-z0-9._ -]/g, '_');
  const utf8 = encodeURIComponent(filename).replace(
    /['()*]/g,
    (char) => '%' + char.charCodeAt(0).toString(16),
  );
  return `attachment; filename="${fallback}"; filename*=UTF-8''${utf8}`;
}

// SQLite records deleted keys in the same transaction as the row removal.
// R2 deletion is idempotent. Leave failed keys queued for the next file write.
async function cleanup(db: Db, bucket: R2Bucket | undefined) {
  if (!bucket) return;
  try {
    for (;;) {
      const rows = await db.select().from(pendingFileDeletes).limit(80);
      if (!rows.length) return;
      const keys = rows.map((row) => row.objectKey);
      await bucket.delete(keys);
      await db
        .delete(pendingFileDeletes)
        .where(inArray(pendingFileDeletes.objectKey, keys));
      if (rows.length < 80) return;
    }
  } catch {
    console.warn('Attachment cleanup pending retry.');
  }
}

attachmentRoutes.post(
  '/cards/:id/attachments',
  bodyLimit({ maxSize: MAX_ATTACHMENT_BYTES + 32768, onError: tooLarge }),
  async (c) => {
    const { db, user } = await account(c);
    const cardId = c.req.param('id');
    if (!(await visibleCard(db, cardId, user.id))) return missing(c);
    if (!c.env.ATTACHMENTS) return unavailable(c);
    const form = await c.req.formData().catch(() => null);
    const file: unknown = form?.get('file');
    let files = 0;
    form?.forEach((value: unknown) => {
      if (value instanceof File) files++;
    });
    if (!(file instanceof File) || files !== 1 || form?.getAll('file').length !== 1)
      return c.json(apiError('VALIDATION_ERROR', 'Choose one file.'), 400);
    if (file.size > MAX_ATTACHMENT_BYTES) return tooLarge(c);
    const used = db.select({ total: count() }).from(attachments)
      .where(eq(attachments.cardId, cardId));
    if ((await used)[0].total >= maxFilesPerCard) return cardFull(c);
    const id = crypto.randomUUID();
    const objectKey = 'cards/' + cardId + '/' + id;
    const row = {
      id,
      cardId,
      userId: user.id,
      objectKey,
      filename: safeName(file.name),
      contentType: await attachmentType(file),
      size: file.size,
      createdAt: new Date().toISOString(),
    };
    try {
      await c.env.ATTACHMENTS.put(objectKey, file.stream(), {
        customMetadata: { verifiedType: row.contentType },
        httpMetadata: { contentType: 'application/octet-stream' },
      });
    } catch {
      return unavailable(c);
    }
    let inserted = false;
    try {
      // Recheck visibility and the per-card cap atomically after R2 writes so
      // concurrent uploads, archival, deletion, or member removal cannot leave
      // unauthorized rows or orphaned R2 objects.
      const rows = await db.all(sql`
        INSERT INTO attachments (id, card_id, user_id, object_key, filename, content_type, size, created_at)
        SELECT ${id}, ${cardId}, ${user.id}, ${objectKey}, ${row.filename},
               ${row.contentType}, ${row.size}, ${row.createdAt}
        WHERE (${used}) < ${maxFilesPerCard}
          AND EXISTS ${visibleCardQuery(db, cardId, user.id)}
        RETURNING id
      `);
      inserted = rows.length > 0;
      if (!inserted) {
        return (await visibleCard(db, cardId, user.id)) ? cardFull(c) : missing(c);
      }
    } finally {
      if (!inserted) {
        try {
          await c.env.ATTACHMENTS.delete(objectKey);
        } catch {
          await db
            .insert(pendingFileDeletes)
            .values({ objectKey })
            .onConflictDoNothing();
        }
      }
    }
    try {
      c.executionCtx.waitUntil(cleanup(db, c.env.ATTACHMENTS));
    } catch {
      await cleanup(db, c.env.ATTACHMENTS);
    }
    return c.json(publicAttachment(row), 201);
  },
);

async function authorizedAttachment(c: Ctx, id: string) {
  const { db, user } = await account(c);
  const [found] = await db
    .select({
      file: attachments,
      boardId: lists.boardId,
      role: boardMembers.role,
    })
    .from(attachments)
    .innerJoin(cards, eq(cards.id, attachments.cardId))
    .innerJoin(lists, eq(lists.id, cards.listId))
    .innerJoin(boards, eq(boards.id, lists.boardId))
    .innerJoin(
      boardMembers,
      and(
        eq(boardMembers.boardId, boards.id),
        eq(boardMembers.userId, user.id),
        isNull(boards.archivedAt),
      ),
    )
    .where(
      and(
        eq(attachments.id, id),
        isNull(cards.archivedAt),
        isNull(lists.archivedAt),
      ),
    );
  if (!found) return;
  return { db, file: found.file, user, boardId: found.boardId, role: found.role };
}

attachmentRoutes.get('/attachments/:id/download', async (c) => {
  const found = await authorizedAttachment(c, c.req.param('id'));
  if (!found) return missing(c);
  if (!c.env.ATTACHMENTS) return unavailable(c);
  let object: R2ObjectBody | null;
  try {
    object = await c.env.ATTACHMENTS.get(found.file.objectKey);
  } catch {
    return unavailable(c);
  }
  if (!object) return missing(c);
  return new Response(object.body, {
    headers: {
      'Content-Type': 'application/octet-stream',
      'Content-Disposition': disposition(found.file.filename),
      'Content-Length': String(object.size),
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; sandbox",
      'Cache-Control': 'private, no-store',
    },
  });
});

attachmentRoutes.get('/attachments/:id/preview', async (c) => {
  const found = await authorizedAttachment(c, c.req.param('id'));
  if (!found || !SAFE_IMAGE_TYPES.has(found.file.contentType))
    return missing(c);
  if (!c.env.ATTACHMENTS) return unavailable(c);
  let object: R2ObjectBody | null;
  try {
    object = await c.env.ATTACHMENTS.get(found.file.objectKey);
  } catch {
    return unavailable(c);
  }
  if (!object) return missing(c);
  // Older objects predate signature checks. Only new uploads can stream directly.
  let body: BodyInit = object.body;
  if (object.customMetadata?.verifiedType !== found.file.contentType) {
    if (object.size > MAX_ATTACHMENT_BYTES) return missing(c);
    try {
      const bytes = await new Response(object.body).arrayBuffer();
      if (!matchesImage(found.file.contentType, new Uint8Array(bytes))) return missing(c);
      body = bytes;
    } catch {
      return unavailable(c);
    }
  }
  return new Response(body, {
    headers: {
      'Content-Type': found.file.contentType,
      'Content-Length': String(object.size),
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'",
      'Cache-Control': 'private, no-store',
    },
  });
});

attachmentRoutes.delete('/attachments/:id', async (c) => {
  const found = await authorizedAttachment(c, c.req.param('id'));
  if (!found) return missing(c);
  if (found.file.userId !== found.user.id && found.role !== 'owner') {
    return c.json(
      apiError('FORBIDDEN', 'Only the uploader or a board owner can delete this attachment.'),
      403,
    );
  }
  const ownerCheck =
    found.file.userId === found.user.id
      ? undefined
      : exists(
          found.db
            .select({ id: boardMembers.userId })
            .from(boardMembers)
            .where(
              and(
                eq(boardMembers.boardId, found.boardId),
                eq(boardMembers.userId, found.user.id),
                eq(boardMembers.role, 'owner'),
              ),
            ),
        );
  const deletable = and(
    eq(attachments.id, found.file.id),
    eq(attachments.cardId, found.file.cardId),
    exists(visibleCardQuery(found.db, found.file.cardId, found.user.id)),
    ownerCheck,
  );
  const [, [deleted]] = await found.db.batch([
    found.db
      .update(cards)
      .set({ coverAttachmentId: null, updatedAt: new Date().toISOString() })
      .where(
        and(
          eq(cards.id, found.file.cardId),
          eq(cards.coverAttachmentId, found.file.id),
          exists(
            found.db
              .select({ id: attachments.id })
              .from(attachments)
              .where(deletable),
          ),
        ),
      ),
    found.db
      .delete(attachments)
      .where(deletable)
      .returning({ id: attachments.id }),
  ]);
  if (!deleted) {
    if (
      found.file.userId !== found.user.id &&
      (await authorizedAttachment(c, found.file.id))
    ) {
      return c.json(
        apiError('FORBIDDEN', 'Only the uploader or a board owner can delete this attachment.'),
        403,
      );
    }
    return missing(c);
  }
  await cleanup(found.db, c.env.ATTACHMENTS);
  return c.body(null, 204);
});

attachmentRoutes.delete('/cards/:id', async (c) => {
  const { db, user } = await account(c);
  const id = c.req.param('id');
  // Allow permanent deletion of both active and archived cards on accessible boards.
  const accessibleCard = db
    .select({ id: cards.id })
    .from(cards)
    .innerJoin(lists, eq(lists.id, cards.listId))
    .innerJoin(boards, eq(boards.id, lists.boardId))
    .innerJoin(
      boardMembers,
      and(
        eq(boardMembers.boardId, boards.id),
        eq(boardMembers.userId, user.id),
        isNull(boards.archivedAt),
      ),
    )
    .where(and(eq(cards.id, id), isNull(lists.archivedAt)));
  const deletable = exists(accessibleCard);
  const target = and(eq(cards.id, id), deletable);
  const [, , , , , , , [deleted]] = await db.batch([
    db.delete(cardMembers).where(and(eq(cardMembers.cardId, id), deletable)),
    db.delete(cardLabels).where(and(eq(cardLabels.cardId, id), deletable)),
    db.delete(checklistItems).where(and(eq(checklistItems.cardId, id), deletable)),
    db.delete(checklists).where(and(eq(checklists.cardId, id), deletable)),
    db.delete(comments).where(and(eq(comments.cardId, id), deletable)),
    db
      .update(cards)
      .set({ coverAttachmentId: null })
      .where(and(target, isNotNull(cards.coverAttachmentId))),
    db.delete(attachments).where(and(eq(attachments.cardId, id), deletable)),
    db.delete(cards).where(target).returning({ id: cards.id }),
  ]);
  if (!deleted) return missing(c);
  await cleanup(db, c.env.ATTACHMENTS);
  return c.body(null, 204);
});
