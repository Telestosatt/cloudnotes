/**
 * The Transcript section: a collapsible section made only by the Transcribe button (kind "transcript"; it is not in the "/" menu).
 * These helpers find the voice note a transcript belongs to and put the text into the note.
 */
import type { Editor } from '@tiptap/core';
import type { Node as PMNode } from '@tiptap/pm/model';
import { TextSelection } from '@tiptap/pm/state';
import { sectionKey, toggleSection } from './section';
export { transcriptText } from './transcript-text';

export const TRANSCRIPT_PREFIX = 'Transcript – ';
export const transcriptTitle = (file: string) => `${TRANSCRIPT_PREFIX}${file}`.slice(0, 80);
export const isTranscript = (n: PMNode | null | undefined): n is PMNode => !!n && n.type.name === 'section' && n.attrs.kind === 'transcript';

export interface AudioAt {
  file: string;
  pos: number;
  size: number;
}

/** Every voice note of the document, in order. */
export function audioClips(doc: PMNode): AudioAt[] {
  const out: AudioAt[] = [];
  doc.descendants((n, pos) => {
    if (n.type.name === 'audioClip') out.push({ file: String(n.attrs.file), pos, size: n.nodeSize });
  });
  return out;
}

/** The voice note a transcript section belongs to: the one its title names, else the nearest one above it. */
export function audioOfTranscript(doc: PMNode, sectionPos: number, title: string): AudioAt | null {
  const clips = audioClips(doc);
  const named = clips.find((c) => transcriptTitle(c.file) === title);
  if (named) return named;
  const above = clips.filter((c) => c.pos < sectionPos);
  return above[above.length - 1] ?? null;
}

/** The transcript section of a voice note: the one titled for it, wherever it is now (the person may have added lines in between). */
export function transcriptAfter(doc: PMNode, clip: AudioAt): { pos: number; node: PMNode } | null {
  const title = transcriptTitle(clip.file);
  let found: { pos: number; node: PMNode } | null = null;
  doc.descendants((n, pos) => {
    if (found) return false;
    if (isTranscript(n) && n.attrs.title === title) {
      found = { pos, node: n };
      return false;
    }
    return true;
  });
  return found;
}

/**
 * Puts a transcript below the voice note `file`. When that voice note already has one it is replaced. Returns the position of the new section, or null when the note has no such voice note any more.
 * The caret is not moved; the text is one paragraph per piece.
 */
export function insertTranscript(editor: Editor, file: string, paragraphs: string[]): number | null {
  const { state, view } = editor;
  const clip = audioClips(state.doc).find((c) => c.file === file);
  if (!clip) return null;
  const type = state.schema.nodes.section;
  const para = state.schema.nodes.paragraph;
  const body = (paragraphs.length ? paragraphs : ['(Nothing was said that could be recognised.)']).map((t) => para.create(null, state.schema.text(t)));
  const node = type.create({ title: transcriptTitle(file), kind: 'transcript' }, [...body, para.create()]);
  const existing = transcriptAfter(state.doc, clip);
  const at = existing ? existing.pos : clip.pos + clip.size;
  const tr = state.tr;
  if (existing) tr.replaceWith(existing.pos, existing.pos + existing.node.nodeSize, node);
  else tr.insert(at, node);
  // keep the caret where it was (mapped through the change); never take the focus
  const sel = state.selection;
  tr.setSelection(TextSelection.create(tr.doc, tr.mapping.map(sel.anchor), tr.mapping.map(sel.head)));
  view.dispatch(tr);
  if (sectionKey.getState(view.state)?.closed.includes(at)) toggleSection(editor, at); // the result is shown, not hidden
  highlightAndShow(editor, at);
  return at;
}

/** Scrolls to the section and lights it up for a moment (view only). */
export function highlightAndShow(editor: Editor, pos: number) {
  requestAnimationFrame(() => {
    if (editor.isDestroyed) return; // another note was opened in the meantime
    let dom: HTMLElement | null = null;
    try {
      dom = editor.view.nodeDOM(pos) as HTMLElement | null;
    } catch {
      return;
    }
    if (!dom || !('scrollIntoView' in dom)) return;
    dom.scrollIntoView({ block: 'center', behavior: 'smooth' });
    dom.classList.add('is-new-transcript');
    window.setTimeout(() => dom.classList.remove('is-new-transcript'), 2200);
  });
}
