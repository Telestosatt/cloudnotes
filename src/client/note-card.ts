/**
 * The details card shown when the mouse rests on a note in the list (path, size, dates, words). Built from the search
 * index, so it never asks the storage for anything. `key` is "n:" + the note's ID.
 */
import { formatBytes } from '../shared/media';
import { wordsLine } from '../shared/note-info';
import { textStats } from './markdown';
import type { SearchRecord } from '../shared/search';
import { folderIcon } from './folder-card';

export interface NoteCardSource {
  records: readonly SearchRecord[];
  rootLabel: string;
}
let source: NoteCardSource | null = null;
export const setNoteCardSource = (s: NoteCardSource | null) => {
  source = s;
};

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}
const row = (label: string, value: string, cls = '') => {
  const r = el('div', `fc-row ${cls}`.trim());
  r.append(el('span', 'fc-k', label), el('span', 'fc-v', value));
  return r;
};
export function fmtWhen(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleString(undefined, { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}

/** The words a link preview shows: the start of the note's text, whitespace flattened. */
export function previewText(text: string, max = 220): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max).trimEnd()}…` : flat;
}

/** The card for a link to a note ("p:" + the note's ID): title, folder, the start of the text, last saved. */
export function buildLinkPreview(key: string): HTMLElement | null {
  if (!source || !key.startsWith('p:')) return null;
  const rec = source.records.find((r) => r.id === key.slice(2));
  if (!rec) return null;
  const root = el('div', 'fc nc np');
  root.append(el('div', 'fc-path', [source.rootLabel, ...rec.folder.split('/').filter(Boolean)].join(' / ')));
  root.append(el('div', 'nc-title', `${rec.starred ? '★ ' : ''}${rec.title || 'Untitled'}`));
  const text = previewText(rec.text);
  root.append(el('div', `np-text${text ? '' : ' empty'}`, text || 'This note has no text yet.'));
  root.append(el('hr', 'fc-hr'));
  root.append(row('Last saved', fmtWhen(rec.updated)), row('Length', wordsLine(textStats(rec.text).words)));
  root.append(el('div', 'fc-foot', `${rec.id} · click to open`));
  return root;
}

const noteIcon = (): SVGSVGElement => {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '4.1 0 16.4 24'); // cropped at the drawing's left edge (a little room on the right for the stroke), so the icon lines up flush with the pills below
  svg.setAttribute('class', 'fc-icon');
  svg.setAttribute('aria-hidden', 'true');
  const p = document.createElementNS(ns, 'path');
  p.setAttribute('d', 'M6 2.5h8l5 5V20a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 5 20V4A1.5 1.5 0 0 1 6 2.5zM14 2.5v5h5M8.5 13h7M8.5 16.5h5');
  svg.append(p);
  return svg;
};

export function buildNoteCard(key: string): HTMLElement | null {
  if (!source || !key.startsWith('n:')) return null;
  const rec = source.records.find((r) => r.id === key.slice(2));
  if (!rec) return null;
  const root = el('div', 'fc nc');
  const counted = rec.textBytes !== undefined && rec.mediaBytes !== undefined;
  const total = counted ? rec.textBytes! + rec.mediaBytes! : 0;
  // header: note icon + title, the folder icon + path (as on the folder card), then the ID and size as pills
  const band = el('div', 'nc-band');
  const head = el('div', 'fc-name');
  head.append(noteIcon(), el('div', 'fc-name-text', `${rec.starred ? '★ ' : ''}${rec.title || 'Untitled'}`));
  const loc = el('div', 'nc-loc');
  const fi = folderIcon();
  fi.setAttribute('viewBox', '2.1 0 20.4 24'); // same crop for the folder icon
  fi.classList.add('nc-loc-icon');
  loc.append(fi, el('span', 'fc-path', [source.rootLabel, ...rec.folder.split('/').filter(Boolean)].join(' / ')));
  const pills = el('div', 'nc-pills');
  pills.append(el('span', 'nc-pill p-id', rec.id));
  if (counted) pills.append(el('span', 'nc-pill p-size', formatBytes(total)));
  band.append(head, loc, pills);
  root.append(band);
  if (counted) {
    const bar = el('div', 'fc-bar');
    const pct = total ? Math.max(2, Math.round((rec.textBytes! / total) * 100)) : 0;
    const t = el('i', 'fc-bar-text');
    t.style.width = `${pct}%`;
    const f = el('i', 'fc-bar-files');
    f.style.width = `${total ? 100 - pct : 0}%`;
    bar.append(t, f);
    root.append(bar, row('Text', formatBytes(rec.textBytes!)), row('Files', formatBytes(rec.mediaBytes!)));
  } else root.append(row('Size', 'not counted yet'));
  root.append(el('hr', 'fc-hr'));
  root.append(row('Created', fmtWhen(rec.created)), row('Last saved', fmtWhen(rec.updated)));
  root.append(row('Length', wordsLine(textStats(rec.text).words)));
  root.append(el('div', 'fc-foot', 'Click to open'));
  return root;
}
