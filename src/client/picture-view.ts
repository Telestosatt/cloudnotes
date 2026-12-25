/**
 * Every attachment in a note is one slim row with a ⋯ button. This file holds the parts that open from it: the small menu
 * (details · Open · Copy · Download), the full-screen picture viewer with Previous / Next, copying a picture to the clipboard,
 * and the little preview that appears while the mouse rests on a picture.
 */

import { fixUnknownDuration } from './media-speed';
import { upgradePlayer } from './plyr-player';
import { loggedFetch } from './app-log';

export interface PictureRef {
  file: string;
  caption: string;
  /** Where to show it from. */
  src: string;
  /** Address that downloads it under its own name. */
  download: string;
}

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
};

/** Opens an address in a new tab (the same as clicking a link with target=_blank). */
export function openInTab(href: string) {
  const a = el('a');
  a.href = href;
  a.target = '_blank';
  a.rel = 'noopener noreferrer';
  document.body.append(a);
  a.click();
  a.remove();
}

const SVG_NS = 'http://www.w3.org/2000/svg';
function icon(d: string, size = 20): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', String(size));
  svg.setAttribute('height', String(size));
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '2');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS(SVG_NS, 'path');
  path.setAttribute('d', d);
  svg.append(path);
  return svg;
}
const ICON_CLOSE = 'M6 6l12 12M18 6L6 18';
const ICON_PREV = 'M15 5l-7 7 7 7';
const ICON_NEXT = 'M9 5l7 7-7 7';
const ICON_DOWNLOAD = 'M12 4v11m0 0l-4-4m4 4l4-4M5 20h14';

/**
 * The frame shared by the picture viewer and the player overlay: a ✕ in the top-right corner, the content in the middle, and
 * a slim bar at the bottom (name on the left, optional pager in the centre, Download on the right).
 */
function overlayFrame(label: string, withPager: boolean) {
  const root = el('div', 'rt-lightbox');
  root.setAttribute('role', 'dialog');
  root.setAttribute('aria-modal', 'true');
  root.setAttribute('aria-label', label);
  root.tabIndex = -1;
  const close = el('button', 'rt-lightbox-close');
  close.type = 'button';
  close.setAttribute('aria-label', 'Close');
  close.title = 'Close (Esc)';
  close.append(icon(ICON_CLOSE, 22));
  const stage = el('div', 'rt-lightbox-stage');
  const foot = el('div', 'rt-lightbox-foot');
  const title = el('div', 'rt-lightbox-title');
  const pager = el('div', 'rt-lightbox-pager');
  const prev = el('button', 'rt-lightbox-nav prev');
  prev.type = 'button';
  prev.setAttribute('aria-label', 'Previous picture');
  prev.title = 'Previous (←)';
  prev.append(icon(ICON_PREV));
  const count = el('div', 'rt-lightbox-count');
  const next = el('button', 'rt-lightbox-nav next');
  next.type = 'button';
  next.setAttribute('aria-label', 'Next picture');
  next.title = 'Next (→)';
  next.append(icon(ICON_NEXT));
  pager.append(prev, count, next);
  pager.hidden = !withPager;
  const dl = el('button', 'rt-lightbox-dl');
  dl.type = 'button';
  dl.append(icon(ICON_DOWNLOAD, 18), el('span', undefined, 'Download'));
  foot.append(title, pager, dl);
  root.append(close, stage, foot);
  return { root, close, stage, title, pager, prev, count, next, dl };
}

/** Starts a download of a file under its own name (the same as clicking a Download link). */
export function downloadFile(href: string, name: string) {
  const a = el('a');
  a.href = href;
  a.setAttribute('download', name);
  a.rel = 'noopener noreferrer';
  document.body.append(a);
  a.click();
  a.remove();
}

/** Why the last copy failed (the browser's own error name), shown on the button so a problem on one device can be told apart. */
let lastCopyError = '';
export const copyFailReason = () => lastCopyError;

/** The picture as a PNG through a canvas (for a picture that is not a PNG; the clipboard takes PNG only). */
async function viaCanvas(src: string): Promise<Blob> {
  const img = new Image();
  await new Promise<void>((ok, fail) => {
    img.onload = () => ok();
    img.onerror = () => fail(new Error('LoadError'));
    img.src = src;
  });
  const canvas = document.createElement('canvas');
  canvas.width = img.naturalWidth || 1;
  canvas.height = img.naturalHeight || 1;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('NoCanvas');
  ctx.drawImage(img, 0, 0);
  const blob = await new Promise<Blob | null>((ok) => canvas.toBlob(ok, 'image/png'));
  if (!blob) throw new Error('TooBig');
  return blob;
}

/** The older way: the picture is put on the page, selected, and the browser's own "copy" command is run (some phone browsers allow this when they refuse the clipboard API). */
async function legacyCopy(blob: Blob): Promise<boolean> {
  const url = URL.createObjectURL(blob);
  const box = document.createElement('div');
  box.contentEditable = 'true';
  box.setAttribute('aria-hidden', 'true');
  box.style.cssText = 'position:fixed;left:0;top:0;width:1px;height:1px;overflow:hidden;opacity:0.01;pointer-events:none;';
  const img = document.createElement('img');
  img.alt = '';
  box.append(img);
  document.body.append(box);
  const keep = document.activeElement as HTMLElement | null;
  try {
    img.src = url;
    await img.decode();
    const range = document.createRange();
    range.selectNode(img);
    const sel = window.getSelection();
    sel?.removeAllRanges();
    sel?.addRange(range);
    return document.execCommand('copy');
  } catch {
    return false;
  } finally {
    window.getSelection()?.removeAllRanges();
    box.remove();
    URL.revokeObjectURL(url);
    keep?.focus?.();
  }
}

/**
 * Copies a picture to the clipboard as an image. Three ways, the first that works wins: a plain PNG written to the clipboard (the
 * picture is read first and the write follows at once), the same handed over as a promise (what some browsers need), and last
 * the older select-and-copy command. A PNG goes as it is, other kinds through a canvas. A failure keeps the first reason given.
 */
export async function copyPicture(src: string): Promise<boolean> {
  lastCopyError = '';
  const fail = (e: unknown) => {
    if (!lastCopyError) lastCopyError = e instanceof Error && e.name && e.name !== 'Error' ? e.name : e instanceof Error ? e.message : 'error';
  };
  let blob: Blob;
  try {
    // (a picture not saved yet is a blob: address, which the page's security rules do not let fetch read: it goes through the canvas)
    const got = await loggedFetch(src, { credentials: 'same-origin' })
      .then((res) => (res.ok ? res.blob() : null))
      .catch(() => null);
    blob = got && got.type === 'image/png' ? got : await viaCanvas(src);
  } catch (e) {
    fail(e);
    return false;
  }
  if (navigator.clipboard?.write && typeof ClipboardItem !== 'undefined') {
    try {
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
      return true;
    } catch (e) {
      fail(e);
    }
    try {
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': Promise.resolve(blob) })]);
      return true;
    } catch (e) {
      fail(e);
    }
  } else {
    lastCopyError = 'not supported here';
  }
  return legacyCopy(blob);
}

/** Runs `fn` once the element is on screen (at once where the browser cannot tell). Used to ask for sizes only for what is seen. */
export function whenVisible(target: Element, fn: () => void): () => void {
  if (typeof IntersectionObserver === 'undefined') {
    fn();
    return () => undefined;
  }
  const io = new IntersectionObserver((entries) => {
    if (entries.some((e) => e.isIntersecting)) {
      io.disconnect();
      fn();
    }
  });
  io.observe(target);
  return () => io.disconnect();
}

// ---------------------------------------------------------------------------------------------------------------------
// The small menu
// ---------------------------------------------------------------------------------------------------------------------
let closeMenu: (() => void) | null = null;

export interface MenuActions {
  /** Details shown at the top, e.g. "PDF · 150 KB" and the file name. */
  info?: { name: string; detail: string };
  /** Missing for files a browser cannot show (a Word or Excel file). */
  open?: () => void;
  /** Only for pictures. */
  copy?: () => Promise<boolean>;
  download: () => void;
}

/** Opens the details / Open / Copy / Download menu under `anchor`. Closes on a click elsewhere, Esc, scrolling or resizing. */
export function openAttachMenu(anchor: HTMLElement, actions: MenuActions) {
  closeMenu?.();
  const menu = el('div', 'rt-attach-menu');
  menu.setAttribute('role', 'menu');
  if (actions.info) {
    const head = el('div', 'rt-attach-menu-info');
    head.append(el('div', 'rt-attach-menu-name', actions.info.name), el('div', 'rt-attach-menu-detail', actions.info.detail));
    menu.append(head);
  }
  const mk = (label: string, run: () => void | Promise<void>, keepOpen = false) => {
    const b = el('button', 'rt-attach-menu-item', label);
    b.type = 'button';
    b.setAttribute('role', 'menuitem');
    b.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      void Promise.resolve(run()).then(() => {
        if (!keepOpen) closeMenu?.();
      });
    });
    return b;
  };
  if (actions.open) menu.append(mk('Open', actions.open));
  if (actions.copy) {
    const copy = actions.copy;
    const copyBtn = mk(
      'Copy picture',
      async () => {
        const ok = await copy();
        copyBtn.textContent = ok ? 'Copied ✓' : 'Could not copy (use Download)';
        window.setTimeout(() => closeMenu?.(), ok ? 700 : 1800);
      },
      true,
    );
    menu.append(copyBtn);
  }
  menu.append(mk('Download', actions.download));
  document.body.append(menu);

  const r = anchor.getBoundingClientRect();
  const h = menu.offsetHeight || 110;
  const w = menu.offsetWidth || 170;
  const below = r.bottom + 4 + h <= window.innerHeight || r.top < h + 8;
  menu.style.left = `${Math.max(8, Math.min(r.left, window.innerWidth - w - 8))}px`;
  menu.style.top = `${below ? r.bottom + 4 : r.top - h - 4}px`;
  menu.querySelector<HTMLElement>('button')?.focus();

  const onDown = (e: Event) => {
    if (!menu.contains(e.target as Node)) closeMenu?.();
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      closeMenu?.();
      anchor.focus();
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const items = [...menu.querySelectorAll<HTMLElement>('button')];
      const i = items.indexOf(document.activeElement as HTMLElement);
      items[(i + (e.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length]?.focus();
    }
  };
  const onAway = () => closeMenu?.();
  document.addEventListener('mousedown', onDown, true);
  document.addEventListener('keydown', onKey, true);
  window.addEventListener('resize', onAway);
  window.addEventListener('scroll', onAway, true);
  closeMenu = () => {
    document.removeEventListener('mousedown', onDown, true);
    document.removeEventListener('keydown', onKey, true);
    window.removeEventListener('resize', onAway);
    window.removeEventListener('scroll', onAway, true);
    menu.remove();
    closeMenu = null;
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// The full-screen viewer
// ---------------------------------------------------------------------------------------------------------------------
let closeViewer: (() => void) | null = null;

/** Shows the pictures of a note one by one: ← → (or the buttons) move between them, Esc or a click outside closes. */
export function openLightbox(pictures: PictureRef[], start: number) {
  if (pictures.length === 0) return;
  closeViewer?.();
  let index = Math.max(0, Math.min(start, pictures.length - 1));
  const previouslyFocused = document.activeElement as HTMLElement | null;

  const { root, close, stage, title, pager, prev, count, next, dl } = overlayFrame('Picture viewer', true);
  const img = el('img', 'rt-lightbox-img');
  stage.classList.add('pics');
  stage.append(img);
  document.body.append(root);

  // A picture opens at its own size (pixel for pixel). One bigger than the screen scrolls; clicking it switches between
  // its own size and fitting the screen.
  const tooBig = () => {
    const cs = getComputedStyle(stage);
    const w = stage.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
    const h = stage.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom);
    return img.naturalWidth > w + 0.5 || img.naturalHeight > h + 0.5;
  };
  const markFit = () => {
    const big = img.naturalWidth > 0 && tooBig();
    img.classList.toggle('can-fit', big);
    img.title = big ? (img.classList.contains('fit') ? (touch() ? 'Tap for its real size' : 'Click for its real size') : touch() ? 'Tap to fit the screen' : 'Click to fit the screen') : '';
  };
  // On a touch screen a big picture opens fitted to the screen (its own size is not useful on a phone) and a tap zooms to its real size.
  const touch = () => typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches;
  img.addEventListener('load', () => {
    if (touch() && img.naturalWidth > 0 && tooBig()) img.classList.add('fit');
    markFit();
  });
  img.addEventListener('click', () => {
    if (!img.classList.contains('can-fit')) return;
    img.classList.toggle('fit');
    markFit();
  });
  const onResize = () => markFit();
  window.addEventListener('resize', onResize);

  // The neighbour picture is fetched ahead, so the next arrow click is instant. Going backwards preloads the previous one.
  const warm = new Map<string, HTMLImageElement>();
  let dir = 1;
  const preload = (i: number) => {
    const p = pictures[i];
    if (!p || warm.has(p.src)) return;
    const im = document.createElement('img');
    im.decoding = 'async';
    im.src = p.src;
    warm.set(p.src, im);
  };
  const show = () => {
    const p = pictures[index]!;
    img.classList.remove('fit', 'can-fit');
    img.title = '';
    img.setAttribute('src', p.src);
    stage.scrollTop = 0;
    stage.scrollLeft = 0;
    preload(index + (dir < 0 ? -1 : 1));
    img.alt = p.caption || p.file;
    title.textContent = p.caption || p.file;
    count.textContent = `${index + 1} of ${pictures.length}`;
    pager.hidden = pictures.length < 2;
    prev.disabled = index === 0;
    next.disabled = index === pictures.length - 1;
  };
  const go = (d: number) => {
    const n = index + d;
    if (n < 0 || n >= pictures.length) return;
    index = n;
    dir = d;
    show();
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      closeViewer?.();
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault();
      go(-1);
    } else if (e.key === 'ArrowRight') {
      e.preventDefault();
      go(1);
    }
  };
  prev.addEventListener('click', () => go(-1));
  next.addEventListener('click', () => go(1));
  close.addEventListener('click', () => closeViewer?.());
  dl.addEventListener('click', () => {
    const p = pictures[index]!;
    downloadFile(p.download, p.file);
  });
  stage.addEventListener('click', (e) => {
    // (a click on the stage's own scroll bars is not a click outside the picture)
    if (e.target === stage && e.offsetX <= stage.clientWidth && e.offsetY <= stage.clientHeight) closeViewer?.();
  });
  document.addEventListener('keydown', onKey, true);
  show();
  root.focus();

  closeViewer = () => {
    document.removeEventListener('keydown', onKey, true);
    window.removeEventListener('resize', onResize);
    warm.clear();
    root.remove();
    closeViewer = null;
    previouslyFocused?.focus?.();
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// The same overlay for a video or a recording
// ---------------------------------------------------------------------------------------------------------------------
/** Plays a video or a recording in a large overlay (same look and keys as the picture viewer: Esc or ✕ closes). */
export function openMediaPlayer(ref: PictureRef, kind: 'video' | 'audio') {
  closeViewer?.();
  const previouslyFocused = document.activeElement as HTMLElement | null;
  const { root, close, stage, title, dl } = overlayFrame(kind === 'video' ? 'Video player' : 'Audio player', false);
  root.classList.add('rt-lightbox-player');
  title.textContent = ref.caption || ref.file;
  const media = document.createElement(kind);
  media.controls = true;
  media.preload = 'metadata';
  const problem = el('div', 'rt-lightbox-problem');
  problem.hidden = true;
  media.addEventListener('error', () => {
    problem.hidden = false;
    problem.textContent = 'This file could not be played in the browser. Use Download.';
  });
  fixUnknownDuration(media);
  stage.append(media, problem);
  document.body.append(root);
  media.setAttribute('src', ref.src);
  const downgrade = upgradePlayer(media, kind); // after it is in the page: the player wraps the element
  try {
    // the click that opened this counts as permission to start; if the browser refuses, the play button is there
    void Promise.resolve(media.play()).catch(() => undefined);
  } catch {
    /* ignore */
  }

  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      closeViewer?.();
    }
  };
  close.addEventListener('click', () => closeViewer?.());
  dl.addEventListener('click', () => downloadFile(ref.download, ref.file));
  stage.addEventListener('click', (e) => {
    if (e.target === stage) closeViewer?.();
  });
  document.addEventListener('keydown', onKey, true);
  root.focus();

  closeViewer = () => {
    document.removeEventListener('keydown', onKey, true);
    if (!media.paused) media.pause();
    downgrade();
    media.removeAttribute('src');
    root.remove();
    closeViewer = null;
    previouslyFocused?.focus?.();
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// The preview while the mouse rests on a chip
// ---------------------------------------------------------------------------------------------------------------------
/** Shows a small preview of the picture after the mouse has rested on `target` for a moment (mouse only, not touch). */
export function attachHoverPreview(target: HTMLElement, get: () => PictureRef | null): () => void {
  let timer = 0;
  let box: HTMLElement | null = null;
  const hide = () => {
    window.clearTimeout(timer);
    box?.remove();
    box = null;
  };
  const onEnter = (e: PointerEvent) => {
    if (e.pointerType && e.pointerType !== 'mouse') return;
    window.clearTimeout(timer);
    timer = window.setTimeout(() => {
      const p = get();
      if (!p || closeMenu || closeViewer) return;
      box = el('div', 'rt-hover-preview');
      const im = el('img');
      im.alt = '';
      im.setAttribute('src', p.src);
      box.append(im);
      document.body.append(box);
      const r = target.getBoundingClientRect();
      const bw = Math.min(360, window.innerWidth - 16);
      const below = r.bottom + 250 < window.innerHeight || r.top < 250;
      box.style.left = `${Math.max(8, Math.min(r.left, window.innerWidth - bw - 8))}px`;
      box.style.top = `${below ? r.bottom + 6 : Math.max(8, r.top - 246)}px`;
    }, 350);
  };
  target.addEventListener('pointerenter', onEnter);
  target.addEventListener('pointerleave', hide);
  target.addEventListener('pointerdown', hide);
  return () => {
    hide();
    target.removeEventListener('pointerenter', onEnter);
    target.removeEventListener('pointerleave', hide);
    target.removeEventListener('pointerdown', hide);
  };
}
