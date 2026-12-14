/** "Where was I": the place a note was last read at, as a document position plus the heading above it. */
import type { Editor } from '@tiptap/core';
import type { FoldSig } from './heading-fold';

export interface Place {
  pos: number;
  /** The top-level heading above `pos` (n-th heading and its text), if there is one. */
  head?: FoldSig;
}

function headingAbove(editor: Editor, pos: number): FoldSig | undefined {
  let i = -1;
  let found: FoldSig | undefined;
  editor.state.doc.forEach((node, offset) => {
    if (node.type.name !== 'heading') return;
    i++;
    if (offset <= pos) found = { i, t: node.textContent.slice(0, 120) };
  });
  return found;
}

/** The caret when the editor has the focus, otherwise the first line that shows at the top of the note's scroll area. */
export function currentPlace(editor: Editor): Place | null {
  try {
    const view = editor.view;
    let pos: number;
    if (view.hasFocus()) pos = editor.state.selection.from;
    else {
      const scroller = view.dom.closest('.editor-scroll') as HTMLElement | null;
      const top = (scroller?.getBoundingClientRect().top ?? 0) + 8;
      const r = view.dom.getBoundingClientRect();
      pos = view.posAtCoords({ left: r.left + 24, top: Math.max(top, r.top + 4) })?.pos ?? 0;
    }
    return { pos, head: headingAbove(editor, pos) };
  } catch {
    return null; // not drawn (yet)
  }
}

/**
 * Turns a remembered place into a position in the note as it is now. The position is used when the heading above it is still
 * the same; if the note changed meanwhile, the heading with the same text is used instead, and failing that the position itself.
 */
export function resolvePlace(editor: Editor, place: Place): number {
  const doc = editor.state.doc;
  const heads: { pos: number; text: string }[] = [];
  doc.forEach((node, offset) => {
    if (node.type.name === 'heading') heads.push({ pos: offset, text: node.textContent.slice(0, 120) });
  });
  const clamped = Math.max(0, Math.min(place.pos, doc.content.size));
  if (!place.head || heads[place.head.i]?.text === place.head.t) return clamped;
  const same = heads.find((h) => h.text === place.head!.t);
  return same ? same.pos + 1 : clamped;
}
