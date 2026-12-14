import { TitleAlign } from './common';

/** The note.md file: reading and writing its small header (title, dates, star, alignment) and body. */

export type Scalar = string | number | boolean | null;
export type Meta = Record<string, Scalar>;
export const KNOWN = ['id', 'title', 'created', 'updated', 'starred', 'folder', 'titleAlign'];
export const alignOf = (m: Meta): { titleAlign?: TitleAlign } => (m.titleAlign === 'center' || m.titleAlign === 'right' ? { titleAlign: m.titleAlign } : {});

export function parseScalar(raw: string): Scalar {
  if (raw.startsWith('"')) {
    try {
      return JSON.parse(raw) as string;
    } catch {
      return raw.slice(1, -1);
    }
  }
  if (raw === 'true') return true;
  if (raw === 'false') return false;
  if (raw === '' || raw === 'null' || raw === '~') return null;
  if (/^-?\d+(\.\d+)?$/.test(raw)) return Number(raw);
  return raw.replace(/^'(.*)'$/, '$1');
}
export function writeScalar(v: Scalar): string {
  if (typeof v === 'string') return /^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/.test(v) ? v : JSON.stringify(v);
  return String(v);
}

export function parseNote(text: string): { meta: Meta; body: string } {
  const t = text.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
  const m = t.match(/^---\n([\s\S]*?)\n---(?:\n|$)/);
  if (!m) return { meta: {}, body: t };
  const meta: Meta = {};
  for (const line of m[1].split('\n')) {
    const i = line.indexOf(':');
    if (i < 1) continue;
    meta[line.slice(0, i).trim()] = parseScalar(line.slice(i + 1).trim());
  }
  let body = t.slice(m[0].length);
  if (body.startsWith('\n')) body = body.slice(1);
  return { meta, body };
}

export function serializeNote(meta: Meta, body: string): string {
  const keys = [...KNOWN.filter((k) => k in meta), ...Object.keys(meta).filter((k) => !KNOWN.includes(k))];
  return `---\n${keys.map((k) => `${k}: ${writeScalar(meta[k])}`).join('\n')}\n---\n\n${body}`;
}


export function toNoteFields(meta: Meta, id: string, nameTitle: string, folder: string[], fallbackTime: string) {
  return {
    id,
    title: typeof meta.title === 'string' && meta.title ? meta.title : nameTitle,
    folder: folder.join('/'),
    created: typeof meta.created === 'string' ? meta.created : fallbackTime,
    updated: typeof meta.updated === 'string' ? meta.updated : fallbackTime,
    starred: meta.starred === true,
    ...alignOf(meta),
  };
}
