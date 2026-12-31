import {
  QueryClient,
  useQueryClient,
  useMutation,
} from '@tanstack/react-query';
import { boardQueryKey } from '../board/keys';

export const client = new QueryClient({
  defaultOptions: {
    queries: {
      retry: false,
      refetchOnWindowFocus: false,
      networkMode: 'always',
    },
    mutations: { networkMode: 'always' },
  },
});

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

// Even a well-formed error envelope can contain internal diagnostics.
const publicMessages = new Set([
  'Only owners can manage board members.',
  'Only the owner can modify this board.',
  'Only the owner can restore this board.',
  'Agents access is restricted.',
  'Card changed. Review the latest version.',
  'This board changed. Try moving again.',
  'List changed. Try sorting again.',
  'Task is no longer queued.',
  'Approval unconfirmed. Check the queue.',
  'Choose a member of this board.',
  'Choose an attachment on this card.',
  'Cover attachments must be images.',
  'Files must be 10 MB or smaller.',
  'File storage is unavailable.',
]);

function apiErrorMessage(data: unknown): string | undefined {
  if (!isRecord(data) || !isRecord(data.error)) return;
  const { code, message } = data.error;
  if (typeof code !== 'string' || typeof message !== 'string') return;
  if (publicMessages.has(message)) return message;
  if (code === 'VALIDATION_ERROR') return 'Invalid input. Check your entries.';
  if (code === 'CONFLICT') return 'Something changed. Review the latest version.';
  if (code === 'NOT_FOUND') return 'Item not found.';
}

export class AccessError extends Error {}

// Keep existing callers on complete collections, including lists split across pages.
function appendPage(first: unknown, next: unknown) {
  if (Array.isArray(first) && Array.isArray(next)) {
    first.push(...next);
    return;
  }
  if (!isRecord(first) || !isRecord(next)) throw new Error('Invalid page.');
  for (const key of [
    'lists', 'cards', 'comments', 'members', 'labels', 'availableLabels',
    'assigneeIds', 'checklists', 'checklist', 'attachments',
  ]) {
    const rows = first[key];
    const more = next[key];
    if (!Array.isArray(rows) || !Array.isArray(more)) continue;
    const last = rows.at(-1);
    if (key === 'lists' && last && last.id === more[0]?.id && Array.isArray(last.cards)) {
      last.cards.push(...more[0].cards);
      more.shift();
    }
    if (key === 'assigneeIds') first[key] = [...new Set([...rows, ...more])];
    else rows.push(...more);
  }
}

const pendingCreates = new Map<string, Promise<unknown>>();
const keyedCreate = /^\/(?:boards\/[^/]+\/(?:lists|labels)|lists\/[^/]+\/cards|cards\/[^/]+\/(?:comments|checklists?))$/;

export async function api<T>(
  path: string,
  method = 'GET',
  body?: unknown,
): Promise<T> {
  if (method === 'POST' && keyedCreate.test(path)) {
    const operation = JSON.stringify([path, body]);
    const pending = pendingCreates.get(operation);
    if (pending) return pending as Promise<T>;
    const create = requestPage(path, method, body, crypto.randomUUID())
      .then(page => page.data as T)
      .finally(() => pendingCreates.delete(operation));
    pendingCreates.set(operation, create);
    return create;
  }
  const first = await requestPage(path, method, body);
  let offset = first.offset;
  let previous = 0;
  while (method === 'GET' && offset !== null) {
    const value = Number(offset);
    if (!Number.isSafeInteger(value) || value <= previous) throw new Error('Invalid page.');
    previous = value;
    const page = await requestPage(path + (path.includes('?') ? '&' : '?') + 'offset=' + value, method);
    appendPage(first.data, page.data);
    offset = page.offset;
  }
  return first.data as T;
}

async function requestPage(
  path: string,
  method = 'GET',
  body?: unknown,
  key?: string,
) {
  const multipart = body instanceof FormData;
  const send = () => fetch('/api' + path, {
    method,
    headers:
      multipart || body === undefined
        ? {}
        : { 'Content-Type': 'application/json', ...(key && { 'Idempotency-Key': key }) },
    body: multipart ? body : JSON.stringify(body),
  });
  // Retry one transport failure only when the server can replay the create.
  const res = await (key ? send().catch(send) : send()).catch(() => {
    // Move rollback distinguishes network failures from server rejections.
    throw new TypeError('Unable to reach Tact.');
  });
  if (res.status === 204) return { data: undefined, offset: null };
  const data: unknown = await res.json().catch(() => null);
  if (res.status === 401)
    throw new AccessError('Sign in again. Copy any unsaved text before reloading.');
  if (res.status === 403)
    throw new AccessError(
      apiErrorMessage(data) || 'You do not have permission for this action.',
    );
  if (!res.ok || !data) {
    throw new Error(apiErrorMessage(data) ?? 'Unable to reach Tact.');
  }
  return { data, offset: res.headers.get('X-Next-Offset') };
}
type Change = { path: string; body: unknown; method: 'POST' | 'PATCH' };
export function useChange(boardId?: string) {
  const cache = useQueryClient();
  return useMutation({
    mutationFn: ({ path, body, method }: Change) =>
      api<{ id: string } | undefined>(path, method, body),
    onSuccess: async (_, { path }) => {
      const keys: (readonly string[])[] = [];
      if (/^\/boards(\/[^/]+)?$/.test(path)) keys.push(['boards']);
      if (boardId && path !== '/boards') keys.push(boardQueryKey(boardId));
      await Promise.all(
        keys.map((queryKey) => cache.invalidateQueries({ queryKey })),
      );
    },
  });
}
