export function stripMarkdown(input: string): string {
  let text = input;
  text = text.replace(/```[\s\S]*?```/g, ' ');
  text = text.replace(/`([^`]*)`/g, '$1');
  text = text.replace(/!\[[^\]]*\]\([^)]*\)/g, ' ');
  text = text.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1');
  text = text.replace(/<[^>]+>/g, ' ');
  text = text.replace(/^#{1,6}\s+/gm, '');
  text = text.replace(/^>\s?/gm, '');
  text = text.replace(/^\s*(?:[-*+]|\d+\.)\s+/gm, '');
  text = text.replace(/[*_~]/g, '');
  text = text.replace(/\s+/g, ' ').trim();
  return text;
}

export function cardPreview(description: string) {
  const source = description.trim().slice(0, 500);
  return stripMarkdown(source) || source;
}

export function cardTitle(card: { title: string; description: string }) {
  return card.title.trim() || cardPreview(card.description).slice(0, 90) || 'Untitled card';
}
