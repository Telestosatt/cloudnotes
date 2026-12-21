/**
 * The folder details card shown when the mouse rests on a folder (path, total size, text and files, notes here, and
 * each sub-folder with its notes and size). Built from the search index, so it never asks the storage for anything.
 */
import { formatBytes } from '../shared/media';
import { folderStats, type SizeRecord } from '../shared/folder-size';

export interface CardSource {
  records: readonly SizeRecord[];
  rootLabel: string;
  /** Names of the sub-folders the folder tree knows for a path (so empty sub-folders are listed too). */
  children: (path: string) => string[];
}

let source: CardSource | null = null;
export const setFolderCardSource = (s: CardSource | null) => {
  source = s;
};

const SHOWN_SUBS = 6;
const plural = (n: number, one: string, many = one + 's') => `${n} ${n === 1 ? one : many}`;

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}
export function folderIcon(): SVGSVGElement {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('class', 'fc-icon');
  svg.setAttribute('aria-hidden', 'true');
  const p = document.createElementNS(ns, 'path');
  p.setAttribute('d', 'M5 4h4l3 3h7a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2');
  svg.append(p);
  return svg;
}
const row = (label: string, value: string, cls = '') => {
  const r = el('div', `fc-row ${cls}`.trim());
  r.append(el('span', 'fc-k', label), el('span', 'fc-v', value));
  return r;
};

/** `key` is "f:" + the folder path ('' = the top folder). Returns null when the index has nothing yet. */
export function buildFolderCard(key: string): HTMLElement | null {
  if (!source || !key.startsWith('f:') || source.records.length === 0) return null;
  const path = key.slice(2);
  const name = path ? path.split('/').pop()! : source.rootLabel;
  const st = folderStats(source.records, path, name, source.children(path));
  const root = el('div', 'fc');
  // the folder's own name first (it wraps, so a long name is never cut), then its full path under it (both beside the icon), then the numbers
  const head = el('div', 'fc-name');
  const col = el('div', 'fc-name-col');
  col.append(el('div', 'fc-name-text', name));
  const parts = [source.rootLabel, ...path.split('/').filter(Boolean)];
  if (parts.length > 1) {
    const full = el('div', 'fc-path');
    parts.forEach((part, i) => {
      if (i > 0) full.append(' / ', document.createElement('wbr')); // a long path breaks at the slashes
      full.append(part);
    });
    col.append(full);
  }
  head.append(folderIcon(), col);
  root.append(head);
  const atLeast = st.uncounted > 0 ? '≥ ' : '';
  root.append(el('div', 'fc-total', atLeast + formatBytes(st.bytes)));
  root.append(el('div', 'fc-sub', st.subs.length ? 'in total, with sub-folders' : 'in total'));
  const bar = el('div', 'fc-bar');
  const t = el('i', 'fc-bar-text');
  t.style.width = `${st.bytes ? Math.max(2, Math.round((st.textBytes / st.bytes) * 100)) : 0}%`;
  const f = el('i', 'fc-bar-files');
  f.style.width = `${st.bytes ? 100 - Math.max(2, Math.round((st.textBytes / st.bytes) * 100)) : 0}%`;
  bar.append(t, f);
  root.append(bar);
  root.append(row('Text', formatBytes(st.textBytes)), row('Files', (st.uncounted ? '≥ ' : '') + formatBytes(st.mediaBytes)));
  root.append(el('hr', 'fc-hr'));
  root.append(row('Notes in this folder', String(st.notesHere), 'fc-strong'));
  if (st.subs.length) {
    root.append(row('Sub-folders', String(st.subs.length), 'fc-strong'));
    for (const s of st.subs.slice(0, SHOWN_SUBS)) {
      root.append(row(`› ${s.name} (${plural(s.notes, 'note')})`, (s.uncounted ? '≥ ' : '') + formatBytes(s.bytes), 'fc-subrow'));
    }
    if (st.subs.length > SHOWN_SUBS) root.append(el('div', 'fc-more', `+ ${st.subs.length - SHOWN_SUBS} more`));
    root.append(row('Notes in all', String(st.notesTotal)));
  }
  if (st.uncounted > 0) {
    root.append(el('hr', 'fc-hr'));
    root.append(el('div', 'fc-foot', `${st.uncounted} of ${plural(st.notesTotal, 'note')} not counted yet. Click the size above the list to count them.`));
  }
  return root;
}
