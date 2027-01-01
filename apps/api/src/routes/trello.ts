import { POSITION_STEP, type TrelloImportSummary } from '@tact/shared';
import { z } from 'zod';
import { apiError } from '../errors';
import { account, readJson, type Ctx } from '../lib/http';

const MAX_DESCRIPTION_LENGTH = 20000;
const MAX_COMMENT_LENGTH = 5000;
const TRELLO_ACTION_EXPORT_LIMIT = 1000;

const id = z.string().trim().min(1).max(128);
const optionalBool = z.boolean().nullish().transform((v) => v ?? false);
const optionalPos = z.number().nullish().transform((v) => v ?? 0);
const named = z.object({ id, name: z.string().trim().min(1).max(200) });
const ordered = named.extend({ pos: optionalPos });
const column = ordered.extend({ closed: optionalBool });
const desc = z.string().max(MAX_DESCRIPTION_LENGTH).nullish().transform((v) => v ?? '');
const isoDate = z.union([z.iso.datetime({ offset: true }), z.iso.date()]).nullish();
const isoDatetime = z.iso.datetime({ offset: true });

const label = z.object({
  id,
  name: z.string().trim().max(64).nullish().transform((v) => v ?? ''),
  color: z.string().max(64).nullish(),
});

const member = z.object({
  id,
  fullName: z.string().nullish(),
  username: z.string().nullish(),
});

const attachment = z.object({
  id: z.string().optional(),
  name: z.string().nullish(),
  url: z.string().nullish(),
  isUpload: z.boolean().nullish(),
  mimeType: z.string().nullish(),
  bytes: z.number().nullish(),
  fileName: z.string().nullish(),
  pos: optionalPos,
});

const cover = z.object({
  color: z.string().max(64).nullish(),
  idAttachment: z.string().nullish(),
  idUploadedBackground: z.string().nullish(),
}).nullish();

const checklistItem = ordered.extend({
  state: z.enum(['complete', 'incomplete']).nullish().transform((v) => v ?? 'incomplete'),
  due: z.string().nullish(),
  idMember: z.string().nullish(),
});

const checklist = ordered.extend({
  idCard: id.optional(),
  checkItems: z.array(checklistItem).nullish().transform((v) => v ?? []),
});

const boardSchema = named.extend({
  desc,
  closed: optionalBool,
  starred: optionalBool,
  lists: z.array(column),
  labels: z.array(label).nullish().transform((v) => v ?? []),
  members: z.array(member).nullish().transform((v) => v ?? []),
  cards: z.array(column.extend({
    idList: id,
    desc,
    start: isoDate,
    due: isoDate,
    dueComplete: optionalBool,
    cover,
    labels: z.array(label).nullish().transform((v) => v ?? []),
    idLabels: z.array(id).nullish().transform((v) => v ?? []),
    idMembers: z.array(id).nullish().transform((v) => v ?? []),
    idChecklists: z.array(id).nullish().transform((v) => v ?? []),
    attachments: z.array(attachment).nullish().transform((v) => v ?? []),
    customFieldItems: z.array(z.unknown()).nullish().transform((v) => v ?? []),
  })),
  checklists: z.array(checklist).nullish().transform((v) => v ?? []),
  actions: z.array(z.unknown()).nullish().transform((v) => v ?? []),
  customFields: z.array(z.unknown()).nullish().transform((v) => v ?? []),
});

const colors = new Map(Object.entries({
  green: '#61bd4f', yellow: '#f2d600', orange: '#ff9f1a', red: '#eb5a46',
  purple: '#c377e0', blue: '#0079bf', sky: '#00c2e0', lime: '#51e898',
  pink: '#ff78cb', black: '#344563',
}));

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function mapTrelloColor(raw: string | null | undefined): string | null {
  const trimmed = raw?.trim();
  if (!trimmed) return null;
  const base = trimmed.toLowerCase().split('_')[0] ?? '';
  return colors.get(base) ?? null;
}

function toUtcDate(value: string | null | undefined): string | null {
  if (!value) return null;
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return null;
  return parsed.toISOString().slice(0, 10);
}

function toIsoTimestamp(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  if (!isoDatetime.safeParse(value).success) return null;
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return null;
  return parsed.toISOString();
}

function formatMember(fullName?: string | null, username?: string | null): string {
  const name = fullName?.trim() ?? '';
  const handle = username?.trim() ?? '';
  if (name && handle) return `${name} (@${handle})`;
  if (name) return name;
  if (handle) return `@${handle}`;
  return '';
}

function isUploadedAttachment(att: z.infer<typeof attachment>): boolean {
  if (typeof att.isUpload === 'boolean') return att.isUpload;
  if (att.fileName || (typeof att.bytes === 'number' && att.bytes > 0)) return true;
  if (
    att.url &&
    /^https?:\/\/(?:[^/]+\.)?trello\.com\/1\/cards\/[^/]+\/attachments\/[^/]+\/download\//i.test(att.url)
  ) {
    return true;
  }
  return false;
}

function formatUrlAttachment(att: z.infer<typeof attachment>): string | null {
  const rawUrl = att.url?.trim();
  if (!rawUrl) return null;
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
  const href = parsed.href.replace(/[()]/g, (ch) => (ch === '(' ? '%28' : '%29'));
  const rawName = (att.name ?? '').replace(/[\r\n]+/g, ' ').trim();
  const display = rawName || parsed.href;
  const safeLabel = display.replace(/[[\]\\]/g, '\\$&');
  return `- [${safeLabel}](${href})`;
}

function appendUrlAttachments(
  baseDesc: string,
  urlLines: string[],
): { description: string; kept: number; skipped: number } {
  if (!urlLines.length) return { description: baseDesc, kept: 0, skipped: 0 };
  const heading = baseDesc.length > 0 ? '\n\n### Attached links' : '### Attached links';
  let current = baseDesc;
  let kept = 0;
  let skipped = 0;
  for (const line of urlLines) {
    const addition = kept === 0 ? `${heading}\n${line}` : `\n${line}`;
    if (current.length + addition.length <= MAX_DESCRIPTION_LENGTH) {
      current += addition;
      kept++;
    } else {
      skipped++;
    }
  }
  return { description: current, kept, skipped };
}

function plural(count: number, singular: string, pluralForm = singular + 's'): string {
  return `${count} ${count === 1 ? singular : pluralForm}`;
}

function buildWarnings(
  imported: TrelloImportSummary['imported'],
  omitted: TrelloImportSummary['omitted'],
  actionCount: number,
): string[] {
  const warnings: string[] = [];
  if (omitted.members > 0 || omitted.cardAssignments > 0) {
    const parts: string[] = [];
    if (omitted.members > 0) parts.push(plural(omitted.members, 'Trello member'));
    if (omitted.cardAssignments > 0) parts.push(plural(omitted.cardAssignments, 'card assignment'));
    const verb =
      parts.length === 1 && (omitted.members === 1 || omitted.cardAssignments === 1) ? 'was' : 'were';
    warnings.push(`${parts.join(' and ')} ${verb} not imported (Trello exports do not include email addresses).`);
  }
  if (imported.urlAttachments > 0) {
    const verb = imported.urlAttachments === 1 ? 'was' : 'were';
    warnings.push(`${plural(imported.urlAttachments, 'URL attachment')} ${verb} appended to card descriptions as Markdown links.`);
  }
  if (omitted.uploadedAttachments > 0) {
    warnings.push(`${plural(omitted.uploadedAttachments, 'uploaded file attachment')} could not be imported (Trello JSON exports do not include file contents).`);
  }
  if (omitted.urlAttachments > 0) {
    warnings.push(`${plural(omitted.urlAttachments, 'URL attachment')} could not be imported (unsupported URL scheme or 20,000-character description limit).`);
  }
  if (omitted.coverImages > 0) {
    warnings.push(`${plural(omitted.coverImages, 'card cover image')} could not be imported (attachment files are not included in Trello JSON exports).`);
  }
  if (omitted.customFields > 0 || omitted.customFieldValues > 0) {
    const parts: string[] = [];
    if (omitted.customFields > 0) parts.push(plural(omitted.customFields, 'custom field definition'));
    if (omitted.customFieldValues > 0) parts.push(plural(omitted.customFieldValues, 'card custom field value'));
    const verb =
      parts.length === 1 && (omitted.customFields === 1 || omitted.customFieldValues === 1) ? 'was' : 'were';
    warnings.push(`${parts.join(' and ')} ${verb} not imported (custom fields are not supported by Tact).`);
  }
  if (omitted.checklistItemDueDates > 0 || omitted.checklistItemAssignees > 0) {
    const parts: string[] = [];
    if (omitted.checklistItemDueDates > 0) parts.push(plural(omitted.checklistItemDueDates, 'checklist item due date'));
    if (omitted.checklistItemAssignees > 0) parts.push(plural(omitted.checklistItemAssignees, 'checklist item assignee'));
    const verb =
      parts.length === 1 && (omitted.checklistItemDueDates === 1 || omitted.checklistItemAssignees === 1) ? 'was' : 'were';
    warnings.push(`${parts.join(' and ')} ${verb} not imported (not supported by Tact).`);
  }
  if (imported.comments > 0) {
    const verb = imported.comments === 1 ? 'was' : 'were';
    warnings.push(`${plural(imported.comments, 'imported comment')} ${verb} saved under your account with the Trello author name prefixed.`);
  }
  if (omitted.truncatedComments > 0) {
    const verb = omitted.truncatedComments === 1 ? 'was' : 'were';
    warnings.push(`${plural(omitted.truncatedComments, 'imported comment')} ${verb} truncated to Tact's 5,000-character limit.`);
  }
  if (omitted.orphanedComments > 0) {
    const verb = omitted.orphanedComments === 1 ? 'was' : 'were';
    warnings.push(`${plural(omitted.orphanedComments, 'comment')} on deleted or missing cards ${verb} skipped.`);
  }
  if (omitted.activityActions > 0) {
    const verb = omitted.activityActions === 1 ? 'was' : 'were';
    warnings.push(`${plural(omitted.activityActions, 'non-comment activity entry', 'non-comment activity entries')} ${verb} skipped.`);
  }
  if (actionCount >= TRELLO_ACTION_EXPORT_LIMIT) {
    warnings.push('Trello exports include at most 1,000 recent actions; older comments may be absent from the export file.');
  }
  return warnings;
}

function orderedIds(rows: z.infer<typeof ordered>[]) {
  rows.sort((a, b) => a.pos - b.pos);
  return new Map(rows.map((row) => [row.id, crypto.randomUUID()]));
}

type Row = (string | number | null)[];
function prepareRows(
  board: z.infer<typeof boardSchema>,
  boardId: string,
  userId: string,
  now: string,
) {
  const lists = orderedIds(board.lists);
  const cards = orderedIds(board.cards);
  const groups = orderedIds(board.checklists);
  const labels = new Map(board.labels.map((item) => [item.id, item]));
  if (
    lists.size !== board.lists.length ||
    cards.size !== board.cards.length ||
    groups.size !== board.checklists.length ||
    labels.size !== board.labels.length
  ) {
    return;
  }

  const omitted: TrelloImportSummary['omitted'] = {
    members: 0,
    cardAssignments: 0,
    uploadedAttachments: 0,
    urlAttachments: 0,
    coverImages: 0,
    customFields: board.customFields.length,
    customFieldValues: 0,
    checklistItemDueDates: 0,
    checklistItemAssignees: 0,
    orphanedComments: 0,
    truncatedComments: 0,
    activityActions: 0,
  };

  const unmatchedMemberIds = new Set<string>();
  const memberNames = new Map<string, string>();
  for (const item of board.members) {
    unmatchedMemberIds.add(item.id);
    const display = formatMember(item.fullName, item.username);
    if (display) memberNames.set(item.id, display);
  }

  const owners = new Map<string, string>();
  for (const card of board.cards) {
    if (!lists.has(card.idList)) return;
    for (const item of card.labels) if (!labels.has(item.id)) labels.set(item.id, item);
    for (const key of card.idChecklists) {
      if (!groups.has(key) || owners.has(key)) return;
      owners.set(key, card.id);
    }
  }

  const labelIds = new Map<string, string>();
  const labelRows: Row[] = [];
  for (const item of labels.values()) {
    const key = crypto.randomUUID();
    labelIds.set(item.id, key);
    const rawColor = item.color?.trim() || null;
    labelRows.push([
      key,
      boardId,
      item.name || rawColor || 'Unlabeled',
      mapTrelloColor(rawColor) ?? '#6b778c',
    ]);
  }

  const links: Row[] = [];
  const cardRows: Row[] = [];
  const cardCountByList = new Map<string, number>();
  let keptUrlAttachments = 0;
  let archivedCards = 0;
  for (const card of board.cards) {
    const key = cards.get(card.id)!;
    for (const ref of new Set([...card.idLabels, ...card.labels.map((item) => item.id)])) {
      if (!labelIds.has(ref)) return;
      links.push([key, labelIds.get(ref)!]);
    }
    const assignedMembers = new Set(card.idMembers);
    for (const memberId of assignedMembers) unmatchedMemberIds.add(memberId);
    omitted.cardAssignments += assignedMembers.size;
    omitted.customFieldValues += card.customFieldItems.length;

    const urlLines: string[] = [];
    if (card.attachments.length > 0) {
      const sortedAttachments = [...card.attachments].sort((a, b) => a.pos - b.pos);
      for (const att of sortedAttachments) {
        if (isUploadedAttachment(att)) {
          omitted.uploadedAttachments++;
          continue;
        }
        const formatted = formatUrlAttachment(att);
        if (formatted) {
          urlLines.push(formatted);
        } else {
          omitted.urlAttachments++;
        }
      }
    }
    const attached = appendUrlAttachments(card.desc, urlLines);
    keptUrlAttachments += attached.kept;
    omitted.urlAttachments += attached.skipped;

    const coverColor = mapTrelloColor(card.cover?.color);
    if (card.cover?.idAttachment || card.cover?.idUploadedBackground) {
      omitted.coverImages++;
    }

    if (card.closed) archivedCards++;
    const listOrder = (cardCountByList.get(card.idList) ?? 0) + 1;
    cardCountByList.set(card.idList, listOrder);
    cardRows.push([
      key,
      lists.get(card.idList)!,
      card.name,
      attached.description,
      listOrder * POSITION_STEP,
      now,
      now,
      card.closed ? now : null,
      toUtcDate(card.start),
      toUtcDate(card.due),
      Number(card.dueComplete),
      coverColor,
    ]);
  }

  const groupRows: Row[] = [];
  const items: Row[] = [];
  const seen = new Set<string>();
  const groupCountByCard = new Map<string, number>();
  const itemCountByCard = new Map<string, number>();
  for (const group of board.checklists) {
    const owner = owners.get(group.id);
    if (owner && group.idCard && owner !== group.idCard) return;
    const card = cards.get(group.idCard ?? owner ?? '');
    if (!card) return;
    const key = groups.get(group.id)!;
    const groupPos = (groupCountByCard.get(card) ?? 0) + 1;
    groupCountByCard.set(card, groupPos);
    groupRows.push([key, card, group.name, groupPos]);
    group.checkItems.sort((a, b) => a.pos - b.pos);
    for (const item of group.checkItems) {
      if (seen.has(item.id)) return;
      seen.add(item.id);
      if (item.due && item.due.trim()) omitted.checklistItemDueDates++;
      if (item.idMember && item.idMember.trim()) {
        unmatchedMemberIds.add(item.idMember.trim());
        omitted.checklistItemAssignees++;
      }
      const itemPos = (itemCountByCard.get(card) ?? 0) + 1;
      itemCountByCard.set(card, itemPos);
      items.push([
        crypto.randomUUID(),
        card,
        key,
        item.name,
        Number(item.state === 'complete'),
        itemPos,
      ]);
    }
  }

  const commentRows: Row[] = [];
  const seenActions = new Set<string>();
  for (const entry of board.actions) {
    if (!isRecord(entry) || typeof entry.type !== 'string') continue;
    if (entry.type !== 'commentCard') {
      omitted.activityActions++;
      continue;
    }
    const actionId = typeof entry.id === 'string' ? entry.id.trim() : '';
    if (actionId) {
      if (seenActions.has(actionId)) continue;
      seenActions.add(actionId);
    }
    const data = isRecord(entry.data) ? entry.data : null;
    const cardObj = data && isRecord(data.card) ? data.card : null;
    const sourceCardId = typeof cardObj?.id === 'string' ? cardObj.id.trim() : '';
    const tactCardId = cards.get(sourceCardId);
    if (!tactCardId) {
      omitted.orphanedComments++;
      continue;
    }
    const rawText = typeof data?.text === 'string' ? data.text.trim() : '';
    if (!rawText) continue;
    const creator = isRecord(entry.memberCreator) ? entry.memberCreator : null;
    let author = formatMember(
      typeof creator?.fullName === 'string' ? creator.fullName : null,
      typeof creator?.username === 'string' ? creator.username : null,
    );
    if (!author && typeof entry.idMemberCreator === 'string') {
      author = memberNames.get(entry.idMemberCreator.trim()) ?? '';
    }
    let body = author ? `${author}:\n${rawText}` : rawText;
    if (body.length > MAX_COMMENT_LENGTH) {
      body = body.slice(0, MAX_COMMENT_LENGTH - 1) + '…';
      omitted.truncatedComments++;
    }
    const createdAt = toIsoTimestamp(entry.date) ?? now;
    const updatedAt = toIsoTimestamp(data?.dateLastEdited);
    commentRows.push([crypto.randomUUID(), tactCardId, userId, body, createdAt, updatedAt]);
  }

  omitted.members = unmatchedMemberIds.size;
  const imported: TrelloImportSummary['imported'] = {
    lists: board.lists.length,
    archivedLists: board.lists.filter((list) => list.closed).length,
    cards: board.cards.length,
    archivedCards,
    labels: labelRows.length,
    checklists: groupRows.length,
    checklistItems: items.length,
    comments: commentRows.length,
    urlAttachments: keptUrlAttachments,
  };
  const summary: TrelloImportSummary = { imported, omitted };
  const warnings = buildWarnings(imported, omitted, board.actions.length);

  return {
    lists: board.lists.map((list, i) => [
      lists.get(list.id)!,
      boardId,
      list.name,
      (i + 1) * POSITION_STEP,
      now,
      now,
      list.closed ? now : null,
    ]),
    cards: cardRows,
    labels: labelRows,
    links,
    groups: groupRows,
    items,
    comments: commentRows,
    summary,
    warnings,
  };
}

// A stable, account-scoped primary key makes even racing uploads insert only once.
async function destination(user: string, source: string) {
  const bytes = new TextEncoder().encode(JSON.stringify(['trello', user, source]));
  const hash = await crypto.subtle.digest('SHA-256', bytes);
  return 'trello-' + Array.from(new Uint8Array(hash), (b) => b.toString(16).padStart(2, '0')).join('');
}

export async function importTrello(c: Ctx) {
  const body = await readJson(c, false, 'trello');
  if (!body.ok) return body.response;
  const parsed = boardSchema.safeParse(body.value);
  const invalid = () => c.json(apiError('VALIDATION_ERROR', 'Invalid or incomplete Trello board export.'), 400);
  if (!parsed.success) return invalid();
  const board = parsed.data;
  const { user } = await account(c);
  const db = c.env.DB;
  const key = await destination(user.id, board.id);
  const existing = async () => {
    const row = await db.prepare(
      'SELECT archived_at FROM boards JOIN board_members ON board_id = boards.id WHERE boards.id = ? AND user_id = ?',
    ).bind(key, user.id).first<{ archived_at: string | null }>();
    if (row) return c.json({ id: key, archived: !!row.archived_at, created: false }, 200);
  };
  const previous = await existing();
  if (previous) return previous;
  const now = new Date().toISOString();
  const rows = prepareRows(board, key, user.id, now);
  if (!rows) return invalid();
  const batch = [
    db.prepare('INSERT INTO boards (id,title,description,created_at,updated_at,archived_at) VALUES (?,?,?,?,?,?)')
      .bind(key, board.name, board.desc, now, now, board.closed ? now : null),
    db.prepare("INSERT INTO board_members (board_id,user_id,role,starred,created_at) VALUES (?,?,'owner',?,?)")
      .bind(key, user.id, Number(board.starred), now),
  ];
  // Bind chunks as JSON to avoid D1's parameter limit and keep one atomic batch.
  function insert(table: string, columns: string, data: Row[]) {
    const fields = columns.split(',').map((_, i) => "json_extract(value,'$[" + i + "]')");
    const sql = 'INSERT INTO ' + table + '(' + columns + ') SELECT ' + fields.join(',') + ' FROM json_each(?)';
    let chunk: string[] = [];
    let length = 0;
    function flush() {
      if (chunk.length) batch.push(db.prepare(sql).bind('[' + chunk.join(',') + ']'));
      chunk = [];
      length = 0;
    }
    for (const row of data) {
      const json = JSON.stringify(row);
      if (length + json.length > 200000) flush();
      chunk.push(json);
      length += json.length + 1;
    }
    flush();
  }
  insert('lists', 'id,board_id,title,position,created_at,updated_at,archived_at', rows.lists);
  insert('labels', 'id,board_id,name,color', rows.labels);
  insert(
    'cards',
    'id,list_id,title,description,position,created_at,updated_at,archived_at,start_date,due_date,completed,cover_color',
    rows.cards,
  );
  insert('card_labels', 'card_id,label_id', rows.links);
  insert('checklists', 'id,card_id,title,position', rows.groups);
  insert('checklist_items', 'id,card_id,checklist_id,title,completed,position', rows.items);
  insert('comments', 'id,card_id,user_id,body,created_at,updated_at', rows.comments);
  try {
    await db.batch(batch);
  } catch (error) {
    const winner = await existing();
    if (winner) return winner;
    throw error;
  }
  return c.json(
    {
      id: key,
      archived: board.closed,
      created: true,
      summary: rows.summary,
      warnings: rows.warnings,
    },
    201,
  );
}
