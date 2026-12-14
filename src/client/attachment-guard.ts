/**
 * Backspace, Delete, Cut or typing over a selection can remove an attachment (voice note, video, file or picture) as easily as a letter.
 * One that is already saved in the cloud is asked about first (the same question as its ✕ button); one that was never saved goes without a question.
 * Two cases are left to other guards so nobody is asked twice: a file that a Save is uploading (the upload guard refuses it) and a voice note
 * that is being transcribed (the transcribe guard asks, saying the transcription would stop).
 */
import { Extension } from '@tiptap/core';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import type { EditorView } from '@tiptap/pm/view';

export interface AttachmentGuardOptions {
  isEditable: () => boolean;
  /** True while the file has not been uploaded yet. */
  isPending: (file: string) => boolean;
  /** True when another guard deals with this file (it is being uploaded, or transcribed). */
  skip: (file: string) => boolean;
  /** True while a Save is uploading the file. An edit that reaches it is refused by the upload guard, so nothing is asked about the other files either. */
  isHeld: (file: string) => boolean;
  /** The question for one saved attachment; false keeps it. */
  confirmRemove: (file: string, caption: string) => boolean;
}

const KINDS = new Set(['audioClip', 'mediaFile', 'pictureFile']);

export const AttachmentGuard = Extension.create<AttachmentGuardOptions>({
  name: 'attachmentGuard',
  addOptions() {
    return { isEditable: () => true, isPending: () => false, skip: () => false, isHeld: () => false, confirmRemove: () => true };
  },
  addProseMirrorPlugins() {
    const opts = this.options;
    const guard = (view: EditorView, from: number, to: number): boolean => {
      if (!opts.isEditable()) return true;
      const saved: { file: string; caption: string }[] = [];
      let refused = false;
      view.state.doc.nodesBetween(from, to, (n) => {
        if (!KINDS.has(n.type.name)) return;
        const file = String(n.attrs.file);
        if (opts.isHeld(file)) refused = true;
        if (opts.skip(file) || opts.isPending(file)) return;
        saved.push({ file, caption: String(n.attrs.caption) });
      });
      if (refused || saved.length === 0) return true; // a file of a running Save is in the way: the upload guard refuses the whole edit, so asking would only mislead
      if (saved.length === 1) return opts.confirmRemove(saved[0].file, saved[0].caption);
      return window.confirm(`Remove ${saved.length} attachments from the note?\n\nWhen you save, the files are also deleted from your cloud storage. Until then you can still discard the change.`);
    };
    return [
      new Plugin({
        key: new PluginKey('attachmentRemoveGuard'),
        props: {
          handleKeyDown(view, event) {
            if (event.key !== 'Backspace' && event.key !== 'Delete') return false;
            const sel = view.state.selection;
            let from = sel.from;
            let to = sel.to;
            if (sel.empty) {
              // an inline attachment (a picture) right next to the caret is deleted by the key, so it asks; a block one is first selected by the key, and the next key press asks
              const next = event.key === 'Backspace' ? sel.$from.nodeBefore : sel.$from.nodeAfter;
              // a block attachment (voice note, video, file) next to a gap cursor is only selected by the key; the next key press deletes it and asks then
              if (!next || !KINDS.has(next.type.name) || !next.isInline) return false;
              if (event.key === 'Backspace') from -= next.nodeSize;
              else to += next.nodeSize;
            }
            if (guard(view, from, to)) return false;
            event.preventDefault();
            return true;
          },
          handleTextInput(view, from, to) {
            return from !== to && !guard(view, from, to);
          },
          handleDOMEvents: {
            cut(view, event) {
              const { from, to } = view.state.selection;
              if (from === to || guard(view, from, to)) return false;
              event.preventDefault();
              return true;
            },
          },
        },
      }),
    ];
  },
});
