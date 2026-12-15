/**
 * Clean A4 export: the open note is laid out as a plain white page (title, details, text, pictures in full) and the
 * browser's print dialog opens, where "Save as PDF" makes the file. Nothing is sent anywhere and no library is needed.
 * While printing, the rest of the app is hidden by the print rules in styles/15-print-and-pdf.css (body.printing).
 */
import { ensureLineHeight } from './line-height';
import { parseCapStyle } from './markdown';
import { isInline, mediaKind } from '../shared/media';
import { pageOfPlayer } from '../shared/embed';

export interface PrintInput {
  /** The note as HTML (from the editor). */
  html: string;
  title: string;
  /** Title position; left when missing. */
  titleAlign?: 'left' | 'center' | 'right';
  id: string;
  /** "Notes / SAP / GL" */
  path: string;
  created: string;
  updated: string;
  mediaSrc: (file: string) => string;
  /** What to show under the title. Nothing is shown unless asked for. */
  show: PdfDetails;
  /** The suggested file name starts with the note ID. */
  fileId: boolean;
  pageNumbers: boolean;
  /** Printing from Android: page margin 0 and the paper margins made inside the page (no page numbers). */
  androidPrint?: boolean;
  /** Where a picture's caption sits under the picture (default: center). */
  captionAlign?: 'left' | 'center' | 'right';
}

export interface PdfDetails {
  id: boolean;
  path: boolean;
  created: boolean;
  updated: boolean;
  exported: boolean;
}

const PRINT_ID = 'print-root';
const fmt = (iso: string) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleString(undefined, { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
};
const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
};

const hostOfSrc = (src: string) => {
  try {
    return new URL(src).hostname.replace(/^www\./, '') || src;
  } catch {
    return src;
  }
};

/** Builds the printable page inside `root`. Pictures become real <img>; other files are named, never embedded. */
export function buildPrintPage(root: HTMLElement, input: PrintInput): HTMLImageElement[] {
  root.textContent = '';
  const head = el('header', 'pr-head');
  const h1 = el('h1', 'pr-title', input.title || 'Untitled');
  h1.setAttribute('data-align', input.titleAlign ?? 'left');
  head.append(h1);
  const d = input.show;
  const meta = [
    d.id && input.id,
    d.path && input.path,
    d.created && input.created && `Created ${fmt(input.created)}`,
    d.updated && input.updated && `Updated ${fmt(input.updated)}`,
    d.exported && `Exported ${fmt(new Date().toISOString())}`,
  ]
    .filter(Boolean)
    .join('  ·  ');
  // The line under the title is always there; the details (if any were chosen) sit on it.
  head.append(el('div', meta ? 'pr-meta' : 'pr-meta pr-meta-empty', meta));
  root.classList.toggle('pr-numbered', input.pageNumbers);
  root.classList.toggle('pr-mobile', !!input.androidPrint);
  const body = el('main', 'pr-body rt-content ProseMirror');

  const parsed = new DOMParser().parseFromString(input.html, 'text/html');
  parsed.querySelectorAll('script,style,iframe,object,embed,link,meta').forEach((n) => n.remove());
  parsed.body.querySelectorAll('*').forEach((n) => {
    for (const a of Array.from(n.attributes)) if (/^on/i.test(a.name) || a.name === 'style' || a.name === 'contenteditable') n.removeAttribute(a.name);
  });
  parsed.body.querySelectorAll('[data-lh]').forEach((n) => {
    ensureLineHeight(n.getAttribute('data-lh') ?? '');
  });
  const images: HTMLImageElement[] = [];
  parsed.body.querySelectorAll<HTMLElement>('figure[data-media-file],figure[data-audio-clip]').forEach((fig) => {
    const file = fig.getAttribute('data-file') ?? '';
    const caption = fig.getAttribute('data-caption') ?? '';
    const audio = fig.hasAttribute('data-audio-clip');
    const kind = audio ? 'audio' : mediaKind(file);
    if (kind === 'image' && !audio) {
      const out = el('figure', 'pr-img');
      const img = document.createElement('img');
      img.alt = caption || file;
      img.src = input.mediaSrc(file);
      images.push(img);
      out.append(img);
      if (caption) out.append(el('figcaption', undefined, caption));
      fig.replaceWith(out);
    } else {
      const icon = audio || kind === 'audio' ? '🎤' : kind === 'video' ? '🎬' : '📎';
      const what = audio || kind === 'audio' ? 'recording' : kind === 'video' ? 'video' : isInline(file) ? 'document' : 'file';
      fig.replaceWith(el('p', 'pr-file', `${icon} ${caption || file} (${what}: ${file})`));
    }
  });
  // A video embed is a link on paper: a plain line (no figure indent) that opens the normal video page, not the bare player.
  parsed.body.querySelectorAll<HTMLElement>('figure[data-embed]').forEach((fig) => {
    const src = fig.getAttribute('data-src') ?? '';
    if (!/^https:\/\//i.test(src)) return fig.remove();
    const p = el('p', 'pr-embed');
    const a = document.createElement('a');
    a.href = pageOfPlayer(src);
    a.textContent = `▶ ${fig.getAttribute('data-caption') || hostOfSrc(src)}`;
    p.append(a);
    fig.replaceWith(p);
  });
  // Pictures in a line of text: they stay in their line (side by side when they fit), each with its caption underneath.
  parsed.body.querySelectorAll<HTMLElement>('span[data-picture-file]').forEach((sp) => {
    const file = sp.getAttribute('data-file') ?? '';
    const caption = sp.getAttribute('data-caption') ?? '';
    const out = el('span', 'pr-pic');
    const w = Number(sp.getAttribute('data-width'));
    if (Number.isInteger(w) && w >= 10 && w <= 100) {
      out.classList.add('pr-sized');
      out.style.width = `calc(${w}% - 8pt)`;
    }
    const stretch = Number(sp.getAttribute('data-stretch'));
    const img = document.createElement('img');
    if (out.classList.contains('pr-sized') && Number.isInteger(stretch) && stretch >= 25 && stretch <= 400 && stretch !== 100) {
      // a stretched picture: its own proportion times the stretch (known once the picture has loaded)
      img.style.objectFit = 'fill';
      img.addEventListener('load', () => {
        if (img.naturalWidth > 0) img.style.aspectRatio = `${img.naturalWidth} / ${(img.naturalHeight * stretch) / 100}`;
      });
    }
    img.alt = caption || file;
    img.src = input.mediaSrc(file);
    images.push(img);
    out.append(img);
    if (caption) {
      const cap = el('span', 'pr-pic-cap', caption);
      const cs = parseCapStyle(sp.getAttribute('data-cap'));
      cap.style.textAlign = cs?.align ?? input.captionAlign ?? 'center';
      if (cs?.bold) cap.style.fontWeight = '700';
      if (cs?.italic) cap.style.fontStyle = 'italic';
      const deco = [cs?.underline && 'underline', cs?.strike && 'line-through'].filter(Boolean).join(' ');
      if (deco) cap.style.textDecoration = deco;
      out.append(cap);
    }
    sp.replaceWith(out);
  });
  parsed.body.querySelectorAll('a[href]').forEach((a) => {
    const href = a.getAttribute('href') ?? '';
    if (!/^(https?:|mailto:)/i.test(href)) a.removeAttribute('href');
  });
  for (const n of Array.from(parsed.body.childNodes)) body.append(document.importNode(n, true));
  // Printing from Android: the page margin is 0 (so the browser has no margin to print its date and address in). The
  // paper margins are made by a table instead: its header and footer rows are empty spacers that repeat on every page.
  // Otherwise the page is laid out as it always was (the browser's page margin, with our own page numbers in it).
  if (!input.androidPrint) {
    root.append(head, body);
    return images;
  }
  const sheet = el('table', 'pr-sheet');
  const spacer = (section: 'thead' | 'tfoot', cls: string) => {
    const s = el(section);
    const td = el('td');
    td.append(el('div', cls));
    s.append(el('tr'));
    s.firstElementChild!.append(td);
    return s;
  };
  const tbody = el('tbody');
  const row = el('tr');
  const cell = el('td', 'pr-cell');
  cell.append(head, body);
  row.append(cell);
  tbody.append(row);
  sheet.append(spacer('thead', 'pr-gap-top'), tbody, spacer('tfoot', 'pr-gap-bottom'));
  root.append(sheet);
  return images;
}

const settled = (img: HTMLImageElement) =>
  img.complete ? Promise.resolve() : new Promise<void>((r) => {
    img.addEventListener('load', () => r(), { once: true });
    img.addEventListener('error', () => r(), { once: true });
  });

/** Lays the note out and opens the print dialog (choose "Save as PDF", paper A4). Resolves when the dialog was shown. */
export async function printNote(input: PrintInput): Promise<void> {
  document.getElementById(PRINT_ID)?.remove();
  const root = el('div');
  root.id = PRINT_ID;
  document.body.append(root);
  const images = buildPrintPage(root, input);
  // Wait for the pictures (at most a few seconds each) so none is missing from the PDF.
  await Promise.race([Promise.all(images.map(settled)), new Promise((r) => setTimeout(r, 20_000))]);
  const previousTitle = document.title;
  // The browser proposes the PDF file name from the page title.
  document.title = [input.fileId && input.id, input.title || 'Untitled'].filter(Boolean).join('_').replace(/[\\/:*?"<>|]+/g, ' ').trim();
  document.body.classList.add('printing');
  const done = () => {
    window.removeEventListener('afterprint', done);
    document.body.classList.remove('printing');
    document.title = previousTitle;
    root.remove();
  };
  window.addEventListener('afterprint', done);
  window.print();
  // Some browsers do not report afterprint reliably: clean up anyway once the dialog has returned.
  window.setTimeout(() => {
    if (document.getElementById(PRINT_ID)) done();
  }, 1000);
}
