import type { Node as PMNode } from '@tiptap/pm/model';

/** The text of a transcript section: its paragraphs, separated by a blank line (for Copy). */
export function transcriptText(node: PMNode): string {
  const out: string[] = [];
  node.forEach((c) => {
    const t = c.textContent.trim();
    if (t) out.push(t);
  });
  return out.join('\n\n');
}
