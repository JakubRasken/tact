// The primary key arbitrates concurrent submissions across Worker instances.
// Scope a draft to its author, destination and validated content so changing
// the draft after an uncertain failure still creates a distinct resource.
export async function createId(
  kind: string,
  userId: string,
  parentId: string,
  input: { requestId?: string },
) {
  if (!input.requestId) return crypto.randomUUID();
  const bytes = new TextEncoder().encode(JSON.stringify([kind, userId, parentId, input]));
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  // UUIDv8 with the RFC variant, preserving the existing ID format.
  hash[6] = (hash[6] & 15) | 128;
  hash[8] = (hash[8] & 63) | 128;
  const hex = Array.from(hash.slice(0, 16), b => b.toString(16).padStart(2, '0')).join('');
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-');
}
