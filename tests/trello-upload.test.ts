// @vitest-environment jsdom
import { act, createElement as h } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { expect, it, vi } from 'vitest';
import { TrelloImport } from '../apps/web/src/components/TrelloImport';
import { api } from '../apps/web/src/lib/api';

vi.mock('../apps/web/src/lib/api', () => ({ api: vi.fn() }));

it('lets the user retry malformed JSON and find an already imported archived board', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const root = createRoot(document.body.appendChild(document.createElement('div')));
  const archive = vi.fn();
  const client = new QueryClient();
  const refresh = vi.spyOn(client, 'invalidateQueries');
  HTMLDialogElement.prototype.showModal = vi.fn();
  HTMLDialogElement.prototype.close = vi.fn();
  try {
    act(() => root.render(h(QueryClientProvider, { client },
      h(MemoryRouter, {}, h(TrelloImport, { close: vi.fn(), archive })))));
    const input = document.querySelector<HTMLInputElement>('input[type=file]')!;
    async function select(text: string) {
      Object.defineProperty(input, 'files', { configurable: true, value: [{ size: text.length, text: async () => text }] });
      await act(async () => { input.dispatchEvent(new Event('change', { bubbles: true })); });
    }
    await select('{');
    expect(document.querySelector('[role=alert]')?.textContent).toContain('valid Trello');
    expect(api).not.toHaveBeenCalled();
    const board = { id: 'source', name: 'Plans', lists: [], cards: [] };
    vi.mocked(api).mockResolvedValueOnce({ id: 'target', archived: true, created: false });
    await select(JSON.stringify(board));
    expect(api).toHaveBeenCalledWith('/imports/trello', 'POST', board);
    expect(refresh).toHaveBeenCalledWith({ queryKey: ['boards'] });
    expect(document.querySelector('[role=status]')?.textContent).toContain('Already imported');
    act(() => document.querySelector<HTMLButtonElement>('button.primary')!.click());
    expect(archive).toHaveBeenCalledOnce();
  } finally {
    act(() => root.unmount());
    document.body.replaceChildren();
    vi.unstubAllGlobals();
  }
});
