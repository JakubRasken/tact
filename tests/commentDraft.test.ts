import { expect, it, vi } from 'vitest';
import { saveCommentDraft } from '../apps/web/src/card/commentDraft';

it('keeps a failed comment for retry and clears it after success', async () => {
  const saving = { current: false };
  let body = 'draft';
  const submit = (ok: boolean) =>
    saveCommentDraft(saving, body, async () => ok, (update) => {
      body = update(body);
    });
  expect(await submit(false)).toBe(false);
  expect(body).toBe('draft');
  expect(await submit(true)).toBe(true);
  expect(body).toBe('');
});

it('submits once and preserves text typed before the response arrives', async () => {
  const saving = { current: false };
  let body = 'first';
  const save = vi.fn(async () => true);
  const submit = () =>
    saveCommentDraft(saving, body, save, (update) => {
      body = update(body);
    });
  const first = submit();
  const second = submit();
  body = 'next draft';
  expect(await second).toBe(false);
  expect(await first).toBe(true);
  expect(save).toHaveBeenCalledOnce();
  expect(body).toBe('next draft');
});
