/**
 * While a voice note is being transcribed, an edit that would remove it from the note (Backspace, Delete, cut, paste over it, deleting the
 * section it is in) first asks. "OK" stops the transcription and goes on; "Cancel" leaves the note as it was. Only edits that remove such a
 * voice note are looked at, so typing is never slowed down or held back.
 */
import { Extension } from '@tiptap/core';
import type { Node as PMNode } from '@tiptap/pm/model';
import { Plugin, PluginKey } from '@tiptap/pm/state';

export interface TranscribeGuardOptions {
  /** The voice notes (file names) being transcribed now. */
  running: () => string[];
  /** Stops the transcription of that voice note. */
  stop: (file: string) => void;
}

export const transcribeGuardKey = new PluginKey('transcribeGuard');
const where = new WeakMap<PMNode, Map<string, number>>();

/** Positions of the voice notes of a document (remembered per document). */
function clipsOf(doc: PMNode): Map<string, number> {
  let m = where.get(doc);
  if (!m) {
    m = new Map();
    doc.descendants((n, pos) => {
      if (n.type.name === 'audioClip') m!.set(String(n.attrs.file), pos);
    });
    where.set(doc, m);
  }
  return m;
}

export const TranscribeGuard = Extension.create<TranscribeGuardOptions>({
  name: 'transcribeGuard',
  addOptions() {
    return { running: () => [], stop: () => undefined };
  },
  addProseMirrorPlugins() {
    const opts = this.options;
    return [
      new Plugin({
        key: transcribeGuardKey,
        filterTransaction(tr, state) {
          if (!tr.docChanged) return true;
          const running = opts.running();
          if (running.length === 0) return true;
          const clips = clipsOf(state.doc);
          const removed: string[] = [];
          for (const file of running) {
            const pos = clips.get(file);
            if (pos === undefined) continue;
            const r = tr.mapping.mapResult(pos, 1);
            if (r.deleted || r.deletedAfter) removed.push(file);
          }
          if (removed.length === 0) return true;
          const ok = window.confirm(
            removed.length === 1
              ? 'This voice note is being transcribed.\n\nRemoving it stops the transcription. Remove it anyway?'
              : 'These voice notes are being transcribed.\n\nRemoving them stops the transcriptions. Remove them anyway?',
          );
          if (!ok) return false;
          for (const f of removed) opts.stop(f);
          return true;
        },
      }),
    ];
  },
});
