// @vitest-environment jsdom
import { act, createElement as h } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { BoardDetail } from '@tact/shared';
import { expect, it, vi } from 'vitest';
import BoardCanvas from '../apps/web/src/board/BoardCanvas';

it('plain N on a list handle opens the composer in that list', () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  const client = new QueryClient();
  const board: BoardDetail = {
    id: 'b', title: 'Board', role: 'owner',
    lists: ['One', 'Two'].map((title, position) => ({
      id: title, boardId: 'b', title, position, cards: [],
    })),
  };
  function press(key: string, options: KeyboardEventInit = {}) {
    act(() => {
      document.activeElement!.dispatchEvent(
        new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...options }),
      );
    });
  }
  try {
    act(() => root.render(h(QueryClientProvider, { client }, h(BoardCanvas, {
      board, onOpenCard: vi.fn(), onError: vi.fn(), onEdit: vi.fn(),
    }))));
    const lane = host.querySelector('[data-lane="Two"]')!;
    lane.querySelector<HTMLButtonElement>('[aria-label="Move Two"]')!.focus();
    for (const flag of ['ctrlKey', 'metaKey', 'shiftKey', 'altKey', 'repeat', 'isComposing']) {
      press('n', { [flag]: true });
      expect(host.querySelector('input')).toBeNull();
    }
    press('n');
    const title = lane.querySelector('input[aria-label="Card title"]');
    expect(document.activeElement).toBe(title);
    press('Escape');
    expect(host.querySelector('input')).toBeNull();
    expect(document.activeElement).toBe(lane.querySelector('[aria-label="Add card to Two"]'));
  } finally {
    act(() => root.unmount());
    client.clear();
    host.remove();
    vi.unstubAllGlobals();
  }
});
