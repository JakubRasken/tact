// @vitest-environment jsdom
import { act, createElement as h, StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { Recovery, useRecoveryDraft } from '../apps/web/src/Recovery';

let root: ReturnType<typeof createRoot>;
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  root = createRoot(document.body.appendChild(document.createElement('div')), {
    onCaughtError: vi.fn(),
  });
});
afterEach(() => {
  act(() => root.unmount());
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

function Editor({ crash }: { crash: boolean }) {
  useRecoveryDraft('Title', 'Draft title');
  useRecoveryDraft('Description', 'Draft description');
  useRecoveryDraft('Comment', 'Draft comment');
  if (crash) throw new Error('private-token');
  return h('dialog', { open: true }, h('input'));
}

function render(crash = false) {
  act(() => root.render(h(StrictMode, null, h(Recovery, { children: h(Editor, { crash }) }))));
}

it('offers reload and copyable drafts after a render failure without exposing the exception', () => {
  render();
  render(true);
  const alert = document.querySelector('[role=alert]')!;
  expect(alert.textContent).not.toContain('private-token');
  expect(alert.querySelector('button')?.textContent).toBe('Reload');
  expect(Array.from(alert.querySelectorAll('textarea[readonly]'), el =>
    (el as HTMLTextAreaElement).value)).toEqual(['Draft title', 'Draft description', 'Draft comment']);
});

it('shows a dismissible rejection inside the modal without remounting its input', () => {
  render();
  const input = document.querySelector('input')!;
  input.value = 'typing';
  const event = Object.assign(new Event('unhandledrejection'), { reason: 'private-token' });
  act(() => { window.dispatchEvent(event); });
  const alert = document.querySelector('dialog [role=alert]')!;
  expect(alert.textContent).not.toContain('private-token');
  act(() => alert.querySelector('button')!.click());
  expect(document.querySelector('[role=alert]')).toBeNull();
  expect(document.querySelector('input')).toBe(input);
  expect(input.value).toBe('typing');
});

vi.mock('../apps/web/src/board/BoardCanvas', () => ({ default: () => null }));
vi.mock('../apps/web/src/card/CardDialog', () => ({
  default: ({ workspaceError }: { workspaceError?: Error }) =>
    h('dialog', { open: true }, h('textarea'), workspaceError?.message),
}));

it('keeps the same open editor through a failed board refetch and recovery', async () => {
  const { default: App } = await import('../apps/web/src/App');
  const { client } = await import('../apps/web/src/lib/api');
  const board = {
    id: 'b', title: 'Board', labels: [],
    lists: [{ id: 'l', cards: [{ id: 'c', title: 'Card' }] }],
  };
  const queryKey = ['board', 'b'];
  history.replaceState(null, '', '/boards/b/cards/c');
  vi.stubGlobal('fetch', async (path: string) => Response.json(
    path === '/api/me' ? { id: 'u' } : path === '/api/boards/b' ? board : [],
  ));
  try {
    await act(async () => root.render(h(App)));
    await vi.waitFor(async () => {
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 5)); });
      expect(document.querySelector('dialog textarea')).toBeTruthy();
    });
    const input = document.querySelector('textarea')!;
    input.value = 'unsaved';
    for (const failed of [true, false]) {
      vi.stubGlobal('fetch', async () => failed
        ? new Response(null, { status: 503 }) : Response.json(board));
      await act(async () => {
        await client.refetchQueries({ queryKey });
        await new Promise(resolve => setTimeout(resolve, 5));
      });
      expect(document.querySelector('dialog')?.textContent).toBe(failed ? 'Unable to reach Tact.' : '');
      expect(document.querySelector('textarea')).toBe(input);
      expect(input.value).toBe('unsaved');
    }
  } finally {
    act(() => root.render(null));
    client.clear();
    history.replaceState(null, '', '/');
  }
});

it('does not recover text from a previously closed editor', () => {
  render();
  act(() => root.render(h(StrictMode, null, h(Recovery, { children: null }))));
  render(true);
  expect(document.querySelector('[role=alert]')).toBeTruthy();
  expect(document.querySelector('textarea')).toBeNull();
});
