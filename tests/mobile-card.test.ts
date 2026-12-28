import { readFileSync } from 'node:fs';
import { expect, it, vi } from 'vitest';
import { opensComments } from '../apps/web/src/board/selectors';
import { edgeDirection, slideDuration } from '../apps/web/src/board/useEdgeScroll';

const cardSource = (file: string) =>
  readFileSync(new URL('../apps/web/src/card/' + file, import.meta.url), 'utf8');

it('opens discussion only for badge taps in the stacked layout', () => {
  const closest = vi.fn().mockReturnValue({});
  expect(opensComments({ closest }, true)).toBe(true);
  expect(closest).toHaveBeenCalledWith('[data-comments-shortcut]');
  expect(cardSource('Badges.tsx')).toContain('data-comments-shortcut');
  expect(opensComments({ closest }, false)).toBe(false);
  closest.mockReturnValue(null);
  expect(opensComments({ closest }, true)).toBe(false);
});

it('keeps the phone dialog full-height and long attachment names readable', () => {
  const css = cardSource('Card.module.css').split('@media (max-width: 560px)')[1];
  expect(css).toMatch(/\.dialog[^{}]*\{[^}]*height: 100dvh/);
  expect(css).toMatch(
    /\.file a :global\(\.truncate\)\s*\{[^}]*white-space: normal;[^}]*overflow-wrap: anywhere/,
  );
  expect(cardSource('Sections.tsx')).toContain('className="truncate">{file.filename}');
});

it('accepts a first touch at either edge and ignores jitter until rearmed', () => {
  expect(edgeDirection(386, 390, 0)).toBe(1);
  expect(edgeDirection(4, 390, 0)).toBe(-1);
  expect(edgeDirection(340, 390, 1)).toBe(1);
  expect(edgeDirection(330, 390, 1)).toBe(0);
  expect(edgeDirection(50, 390, 0)).toBe(0);
  expect(edgeDirection(49, 700, 0)).toBe(0);
});

it('limits peak slide speed in either direction and eases short moves', () => {
  expect(slideDuration(6)).toBe(180);
  expect(slideDuration(300)).toBe(500);
  expect(slideDuration(-300)).toBe(500);
});

it('gives the stacked touch shortcut a larger visible tap target', () => {
  const touch = cardSource('Badges.module.css').split(
    '@media (max-width: 850px) and (pointer: coarse)',
  )[1];
  expect(touch).toMatch(/\[data-comments-shortcut\]\s*\{[^}]*min-height: 32px/);
});

it('keeps the card editor mounted and dismisses refresh warnings without closing it', () => {
  const app = cardSource('../App.tsx');
  expect(app).toContain('current.error instanceof AccessError ? current.data : board');
  expect(app).toContain('card && dialogBoard && me.data');
  expect(app).toContain('board={dialogBoard}');
  const dialog = cardSource('CardDialog.tsx');
  expect(dialog).toContain('detail.error ?? accessError');
  expect(dialog).toContain('else if (warning) setDismissed(');
  expect(dialog).toContain('if (await patch({ title: draft })) setDraft(undefined)');
  expect(cardSource('Sections.tsx')).toMatch(/await saveCommentDraft\([^;]*comments[^;]*setBody,/);
});
