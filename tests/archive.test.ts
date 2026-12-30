// @vitest-environment jsdom
import { act, createElement as h } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ArchiveDrawer, ArchivedBoardsModal } from '../apps/web/src/components/ArchiveDrawer';
import { api } from '../apps/web/src/lib/api';

vi.mock('../apps/web/src/lib/api', () => ({ api: vi.fn() }));

let root: ReturnType<typeof createRoot>;
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  HTMLDialogElement.prototype.showModal = vi.fn();
  HTMLDialogElement.prototype.close = vi.fn();
  root = createRoot(document.body.appendChild(document.createElement('div')));
});

afterEach(() => {
  act(() => root.unmount());
  document.body.replaceChildren();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

const item = { id: '1', title: 'Archived project' };

describe.each([
  {
    name: 'items',
    view: h(ArchiveDrawer, { boardId: '1', close: vi.fn() }),
    data: { cards: [item], lists: [] },
    empty: { cards: [], lists: [] },
  },
  {
    name: 'boards',
    view: h(ArchivedBoardsModal, { close: vi.fn(), exportBoard: vi.fn() }),
    data: [item],
    empty: [],
  },
])('Archived $name', ({ view, data, empty, name }) => {
  function render() {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    act(() => root.render(h(QueryClientProvider, { client }, view)));
    expect(document.querySelector('[role=status]')?.getAttribute('aria-label'))
      .toBe('Loading archived ' + name);
  }

  async function waitForText(text: string) {
    await vi.waitFor(async () => {
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
      expect(document.body.textContent).toContain(text);
    });
  }

  it('shows results after loading', async () => {
    vi.mocked(api).mockResolvedValueOnce(data);
    render();
    await waitForText(item.title);
    expect(document.querySelector('[role=status]')).toBeNull();
  });

  it('shows an empty state after a successful empty response', async () => {
    vi.mocked(api).mockResolvedValueOnce(empty);
    render();
    await waitForText(name === 'items' ? 'No archived cards' : 'No archived boards');
    if (name === 'items') {
      act(() => document.querySelectorAll<HTMLButtonElement>('[role=tab]')[1].click());
      expect(document.body.textContent).toContain('No archived lists');
    }
  });

  it('retries a failed load without claiming the archive is empty', async () => {
    vi.mocked(api).mockRejectedValueOnce(new Error('internal details')).mockResolvedValueOnce(data);
    render();
    await waitForText('Couldn’t load the archive.');
    expect(document.body.textContent).not.toMatch(/No archived|internal details/);
    const retry = Array.from(document.querySelectorAll('button')).find(b => b.textContent === 'Retry')!;
    act(() => retry.click());
    await waitForText(item.title);
    expect(api).toHaveBeenCalledTimes(2);
    expect(document.querySelector('[role=alert]')).toBeNull();
  });
});
