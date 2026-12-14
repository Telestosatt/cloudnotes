/**
 * While a Save is uploading files, any edit that would remove one of those files from the note (the ✕ button, Backspace, Delete, cut, typing or
 * pasting over it, deleting the section it is in) is refused. The Save works from a copy of the note, so the file would be uploaded and saved
 * anyway; refusing is clearer than a removal that only shows up as a second Save. Everything else (typing, captions, other files) goes through.
 */
import { Extension } from '@tiptap/core';
import type { Node as PMNode } from '@tiptap/pm/model';
import { Plugin, PluginKey } from '@tiptap/pm/state';

export interface UploadGuardOptions {
  /** The files (names) the Save in progress is uploading. */
  held: () => string[];
  /** Called when an edit was refused, so the person can be told why. */
  blocked: () => void;
}

export const uploadGuardKey = new PluginKey('uploadGuard');

/** Which of the `files` have an attachment (voice note, video, file or picture) in the document. */
function present(doc: PMNode, files: Set<string>): Set<string> {
  const out = new Set<string>();
  doc.descendants((n) => {
    const t = n.type.name;
    if ((t === 'audioClip' || t === 'mediaFile' || t === 'pictureFile') && files.has(String(n.attrs.file))) out.add(String(n.attrs.file));
    return true;
  });
  return out;
}

export const UploadGuard = Extension.create<UploadGuardOptions>({
  name: 'uploadGuard',
  addOptions() {
    return { held: () => [], blocked: () => undefined };
  },
  addProseMirrorPlugins() {
    const opts = this.options;
    return [
      new Plugin({
        key: uploadGuardKey,
        filterTransaction(tr, state) {
          if (!tr.docChanged) return true;
          const held = opts.held();
          if (held.length === 0) return true;
          const files = new Set(held);
          const before = present(state.doc, files);
          if (before.size === 0) return true;
          const after = present(tr.doc, files);
          for (const f of before) {
            if (!after.has(f)) {
              opts.blocked();
              return false;
            }
          }
          return true;
        },
      }),
    ];
  },
});
