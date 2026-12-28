export async function saveCommentDraft(
  saving: { current: boolean },
  body: string,
  save: () => Promise<boolean>,
  setBody: (update: (current: string) => string) => void,
) {
  if (saving.current || !body.trim()) return false;
  saving.current = true;
  try {
    if (!(await save())) return false;
    setBody((current) => (current === body ? '' : current));
    return true;
  } finally {
    saving.current = false;
  }
}
