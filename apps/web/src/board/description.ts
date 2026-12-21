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
