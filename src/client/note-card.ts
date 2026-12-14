/**
 * The details card shown when the mouse rests on a note in the list (path, size, dates, words). Built from the search
 * index, so it never asks the storage for anything. `key` is "n:" + the note's ID.
 */
import { formatBytes } from '../shared/media';
import { wordsLine } from '../shared/note-info';
import { textStats } from './markdown';
import type { SearchRecord } from '../shared/search';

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

export function buildNoteCard(key: string): HTMLElement | null {
  if (!source || !key.startsWith('n:')) return null;
  const rec = source.records.find((r) => r.id === key.slice(2));
  if (!rec) return null;
  const root = el('div', 'fc nc');
  root.append(el('div', 'fc-path', [source.rootLabel, ...rec.folder.split('/').filter(Boolean)].join(' / ')));
  root.append(el('div', 'nc-title', `${rec.starred ? '★ ' : ''}${rec.title || 'Untitled'}`));
  const counted = rec.textBytes !== undefined && rec.mediaBytes !== undefined;
  if (counted) {
    root.append(row('Size', formatBytes(rec.textBytes! + rec.mediaBytes!), 'fc-strong'));
    root.append(row('Text', formatBytes(rec.textBytes!)), row('Files', formatBytes(rec.mediaBytes!)));
  } else root.append(row('Size', 'not counted yet'));
  root.append(el('hr', 'fc-hr'));
  root.append(row('Created', fmtWhen(rec.created)), row('Last saved', fmtWhen(rec.updated)));
  root.append(row('Length', wordsLine(textStats(rec.text).words)));
  root.append(el('div', 'fc-foot', `${rec.id} · click to open`));
  return root;
}
