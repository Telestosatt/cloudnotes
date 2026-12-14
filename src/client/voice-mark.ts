/**
 * Voice typing, the editor side: remembers the place where the spoken text will go (the caret, or the selected text that will be
 * replaced), keeps that place right while the note is edited meanwhile, shows a small marker there, and finally puts the text in.
 * Nothing here goes into the saved note except the final text.
 */
import { Extension, type Editor } from '@tiptap/core';
import { Plugin, PluginKey, TextSelection } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';

interface Spot {
  from: number;
  to: number;
}

export const voiceMarkKey = new PluginKey<Spot | null>('voiceMark');

/** Characters that need no space in front of them (the text starts with punctuation), or after which none is wanted. */
const NO_SPACE_BEFORE = /^[\s.,;:!?)\]}”’"'…%]/;
const NO_SPACE_AFTER = /[\s([{“‘"'\-–—/]$/;

/**
 * The text with the spaces it needs: one in front when the character before is a word, one after when the character after is a
 * word. `before` / `after` are the single characters next to the place ('' at the start / end of a line).
 */
export function spaceAround(before: string, after: string, text: string): string {
  let out = text;
  if (before && !NO_SPACE_AFTER.test(before) && !NO_SPACE_BEFORE.test(out)) out = ` ${out}`;
  if (after && !NO_SPACE_BEFORE.test(after) && !NO_SPACE_AFTER.test(out)) out = `${out} `;
  return out;
}

export const VoiceMark = Extension.create({
  name: 'voiceMark',
  addProseMirrorPlugins() {
    return [
      new Plugin<Spot | null>({
        key: voiceMarkKey,
        state: {
          init: () => null,
          apply(tr, value) {
            const meta = tr.getMeta(voiceMarkKey) as { set: Spot | null } | undefined;
            if (meta) return meta.set;
            if (value && tr.docChanged) return { from: tr.mapping.map(value.from, -1), to: tr.mapping.map(value.to, 1) };
            return value;
          },
        },
        props: {
          decorations(state) {
            const s = voiceMarkKey.getState(state);
            if (!s) return null;
            if (s.from === s.to) {
              const dot = () => {
                const el = document.createElement('span');
                el.className = 'vt-mark';
                el.setAttribute('aria-hidden', 'true');
                return el;
              };
              return DecorationSet.create(state.doc, [Decoration.widget(s.from, dot, { side: -1, key: 'vt' })]);
            }
            return DecorationSet.create(state.doc, [Decoration.inline(s.from, s.to, { class: 'vt-range' })]);
          },
        },
      }),
    ];
  },
});

/** Marks the place for the spoken text: the caret, or the selected text (which the spoken text will replace). False when there is no such place. */
export function beginVoiceMark(editor: Editor): boolean {
  const { state, view } = editor;
  if (!editor.isEditable || !(state.selection instanceof TextSelection)) return false;
  view.dispatch(state.tr.setMeta(voiceMarkKey, { set: { from: state.selection.from, to: state.selection.to } }).setMeta('addToHistory', false));
  return true;
}

/** Forgets the place (nothing was said, or it was cancelled). */
export function clearVoiceMark(editor: Editor) {
  if (editor.isDestroyed || !voiceMarkKey.getState(editor.state)) return;
  editor.view.dispatch(editor.state.tr.setMeta(voiceMarkKey, { set: null }).setMeta('addToHistory', false));
}

/** Puts the text in the marked place, replacing what was selected there. One undo step. False when there is no marked place any more. */
export function putVoiceText(editor: Editor, text: string): boolean {
  if (editor.isDestroyed) return false;
  const { state, view } = editor;
  const spot = voiceMarkKey.getState(state);
  if (!spot || !editor.isEditable) return false;
  const doc = state.doc;
  const max = doc.content.size;
  const from = Math.min(spot.from, max);
  const to = Math.min(Math.max(spot.to, from), max);
  const $from = doc.resolve(from);
  const $to = doc.resolve(to);
  const before = $from.parentOffset > 0 ? $from.parent.textBetween($from.parentOffset - 1, $from.parentOffset) : '';
  const after = $to.parentOffset < $to.parent.content.size ? $to.parent.textBetween($to.parentOffset, $to.parentOffset + 1) : '';
  const final = spaceAround(before, after, text);
  const tr = state.tr.insertText(final, from, to).setMeta(voiceMarkKey, { set: null });
  // the caret ends after the new text when it was at (or inside) the place; if it was moved elsewhere it stays there
  const sel = state.selection;
  if (sel.from >= from && sel.to <= to) tr.setSelection(TextSelection.create(tr.doc, from + final.length));
  view.dispatch(tr);
  return true;
}

/** Where the spoken text will go now (for tests and the app). */
export const voiceSpot = (editor: Editor): Spot | null => voiceMarkKey.getState(editor.state) ?? null;
