/**
 * An embedded player in a note (a YouTube video, a cloud's video page …): a box with the site's player, and a slim
 * bar under it with the site, the size buttons (Edit mode) and "Open in new tab". In note.md it is one link line
 * (see shared/embed.ts), so nothing is lost where the player cannot be shown (PDF, other Markdown apps).
 *
 * The player only shows for a site on the list in Settings → Embedded, and only once the page has been loaded with
 * that list (the browser's own security rules are fixed when the page loads). Otherwise the box says why.
 */
import { Node } from '@tiptap/core';
import {
  DEFAULT_EMBED_HEIGHT, EMBED_MAX, EMBED_MIN, EMBED_SIZES, EMBED_W_MAX, EMBED_W_MIN, cleanEmbedHeight, cleanEmbedWidth, pageOfPlayer, siteAllowed,
  type EmbedHeight, type EmbedWidth,
} from '../shared/embed';
import { EMBED_META } from '../shared/page-security';

export interface EmbedOptions {
  isEditable: () => boolean;
  /** Repaint when something outside the document changes (the allowed sites, Edit/Display mode). */
  subscribe: (fn: () => void) => () => void;
  /** The allowed sites now (Settings → Embedded). */
  sites: () => readonly string[];
}

/** The sites the page was loaded with: only these can show (a site added later needs a reload). */
export function loadedEmbedSites(): string[] {
  const c = document.querySelector(`meta[name="${EMBED_META}"]`)?.getAttribute('content') ?? '';
  return c.split(/\s+/).filter(Boolean);
}

const hostOf = (src: string) => {
  try {
    return new URL(src).hostname.toLowerCase();
  } catch {
    return '';
  }
};
/** A video site whose player keeps the video's shape (so "Auto" makes sense). */
export const isVideoPlayer = (src: string) => /^https:\/\/(www\.)?(youtube(-nocookie)?\.com\/embed\/|player\.vimeo\.com\/video\/|loom\.com\/embed\/)/i.test(src);

const SVG_NS = 'http://www.w3.org/2000/svg';
function playIcon(): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', '15');
  svg.setAttribute('height', '15');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.8');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  const r = document.createElementNS(SVG_NS, 'rect');
  r.setAttribute('x', '3');
  r.setAttribute('y', '5');
  r.setAttribute('width', '18');
  r.setAttribute('height', '14');
  r.setAttribute('rx', '3');
  const p = document.createElementNS(SVG_NS, 'path');
  p.setAttribute('d', 'M10 9.5v5l4.5-2.5z');
  p.setAttribute('fill', 'currentColor');
  svg.append(r, p);
  return svg;
}

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
};

export const Embed = Node.create<EmbedOptions>({
  name: 'embed',
  group: 'block',
  atom: true,
  selectable: true,
  draggable: false,

  addOptions() {
    return { isEditable: () => true, subscribe: () => () => undefined, sites: () => [] };
  },

  addAttributes() {
    return {
      src: { default: '', parseHTML: (e: HTMLElement) => e.getAttribute('data-src') ?? '' },
      height: { default: DEFAULT_EMBED_HEIGHT, parseHTML: (e: HTMLElement) => cleanEmbedHeight(e.getAttribute('data-height') ?? '') ?? DEFAULT_EMBED_HEIGHT },
      width: { default: 'full', parseHTML: (e: HTMLElement) => cleanEmbedWidth(e.getAttribute('data-width') ?? '') ?? 'full' },
      caption: { default: '', parseHTML: (e: HTMLElement) => e.getAttribute('data-caption') ?? '' },
    };
  },

  parseHTML() {
    // only an https address can become an embed (pasted HTML is not trusted)
    return [{ tag: 'figure[data-embed]', getAttrs: (e) => (/^https:\/\//i.test((e as HTMLElement).getAttribute('data-src') ?? '') ? null : false) }];
  },

  renderHTML({ node }) {
    const src = String(node.attrs.src);
    // (as HTML, e.g. for PDF and the clipboard, it is a link: the player itself only exists in the editor)
    return [
      'figure',
      { 'data-embed': '', 'data-src': src, 'data-height': String(node.attrs.height), 'data-width': String(node.attrs.width), 'data-caption': String(node.attrs.caption) },
      ['a', { href: /^https:\/\//i.test(src) ? pageOfPlayer(src) : src }, `▶ ${String(node.attrs.caption) || hostOf(src) || src}`],
    ];
  },

  renderText({ node }) {
    return String(node.attrs.src);
  },

  addNodeView() {
    const opts = this.options;
    return ({ node: initial, editor, getPos }) => {
      let src = String(initial.attrs.src);
      let height: EmbedHeight = cleanEmbedHeight(initial.attrs.height) ?? DEFAULT_EMBED_HEIGHT;
      let width: EmbedWidth = cleanEmbedWidth(initial.attrs.width) ?? 'full';
      let caption = String(initial.attrs.caption);

      const dom = el('figure', 'rt-embed');
      dom.contentEditable = 'false';
      dom.setAttribute('data-embed', '');
      const box = el('div', 'rt-embed-box');
      const bar = el('div', 'rt-embed-bar');
      const icon = el('span', 'rt-embed-icon');
      icon.append(playIcon());
      const name = el('span', 'rt-embed-name');
      // the caption: your own title for the embed (Edit mode); shown on the bar and found by search and Find in note
      const capInput = el('input', 'rt-embed-caption');
      capInput.type = 'text';
      capInput.maxLength = 200;
      capInput.setAttribute('aria-label', 'Caption of the embed');
      const sizes = el('div', 'rt-embed-sizes');
      sizes.setAttribute('role', 'group');
      sizes.setAttribute('aria-label', 'Height of the player');
      const sizeBtn = (label: string, value: EmbedHeight, title: string) => {
        const b = el('button', 'rt-embed-size', label);
        b.type = 'button';
        b.title = title;
        b.dataset.size = String(value);
        b.addEventListener('click', (e) => {
          e.preventDefault();
          setHeight(value);
        });
        return b;
      };
      const auto = sizeBtn('Auto', 'auto', "The video's own shape (its height follows the width)");
      const sBtn = sizeBtn('S', EMBED_SIZES.S, `Small (${EMBED_SIZES.S} px high)`);
      const mBtn = sizeBtn('M', EMBED_SIZES.M, `Medium (${EMBED_SIZES.M} px high)`);
      const lBtn = sizeBtn('L', EMBED_SIZES.L, `Large (${EMBED_SIZES.L} px high)`);
      const custom = el('input', 'rt-embed-custom');
      custom.type = 'number';
      custom.min = String(EMBED_MIN);
      custom.max = String(EMBED_MAX);
      custom.step = '10';
      custom.inputMode = 'numeric';
      custom.placeholder = 'px';
      custom.title = `Your own height in pixels (${EMBED_MIN}–${EMBED_MAX})`;
      custom.setAttribute('aria-label', 'Your own height in pixels');
      const commitCustom = () => {
        const n = cleanEmbedHeight(custom.value);
        if (typeof n === 'number') setHeight(n);
        else resetCustom(); // not a usable height: back to the current one
      };
      const isPreset = () => height === 'auto' || height === 'tall' || (Object.values(EMBED_SIZES) as number[]).includes(height);
      const resetCustom = () => {
        custom.value = isPreset() ? '' : String(height);
      };
      custom.addEventListener('change', commitCustom);
      custom.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          commitCustom();
        } else if (e.key === 'Escape') {
          e.preventDefault();
          resetCustom();
          custom.blur();
        }
      });
      sizes.append(el('span', 'rt-embed-dim', 'Height'), auto, sBtn, mBtn, lBtn, custom);

      // width: the whole note, ¾, ½, or your own number of pixels (never wider than the note)
      const widths = el('div', 'rt-embed-sizes rt-embed-widths');
      widths.setAttribute('role', 'group');
      widths.setAttribute('aria-label', 'Width of the player');
      const widthBtn = (label: string, value: EmbedWidth, title: string) => {
        const b = el('button', 'rt-embed-size', label);
        b.type = 'button';
        b.title = title;
        b.dataset.width = String(value);
        b.addEventListener('click', (e) => {
          e.preventDefault();
          setAttr({ width: value });
        });
        return b;
      };
      const wBtns = [widthBtn('Full', 'full', 'As wide as the note'), widthBtn('¾', '75%', 'Three quarters of the note width'), widthBtn('½', '50%', 'Half the note width')];
      const wCustom = el('input', 'rt-embed-custom');
      wCustom.type = 'number';
      wCustom.min = String(EMBED_W_MIN);
      wCustom.max = String(EMBED_W_MAX);
      wCustom.step = '10';
      wCustom.inputMode = 'numeric';
      wCustom.placeholder = 'px';
      wCustom.title = `Your own width in pixels (${EMBED_W_MIN}–${EMBED_W_MAX}; never wider than the note)`;
      wCustom.setAttribute('aria-label', 'Your own width in pixels');
      const wIsPreset = () => typeof width !== 'number';
      const resetWCustom = () => {
        wCustom.value = wIsPreset() ? '' : String(width);
      };
      const commitWCustom = () => {
        const n = cleanEmbedWidth(wCustom.value);
        if (typeof n === 'number') setAttr({ width: n });
        else resetWCustom();
      };
      wCustom.addEventListener('change', commitWCustom);
      wCustom.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          commitWCustom();
        } else if (e.key === 'Escape') {
          e.preventDefault();
          resetWCustom();
          wCustom.blur();
        }
      });
      widths.append(el('span', 'rt-embed-dim', 'Width'), ...wBtns, wCustom);
      const open = el('a', 'rt-embed-open', 'Open in new tab ↗');
      open.target = '_blank';
      open.rel = 'noopener noreferrer';
      const remove = el('button', 'rt-embed-remove', '✕');
      remove.type = 'button';
      remove.title = 'Remove this embed from the note';
      remove.setAttribute('aria-label', 'Remove embed');
      const end = el('span', 'rt-embed-end'); // Open and ✕ stay together when the bar wraps
      end.append(open, remove);
      const head = el('div', 'rt-embed-head');
      head.append(icon, name, capInput);
      bar.append(head, sizes, widths, end);
      dom.append(box, bar);

      const posOf = () => (typeof getPos === 'function' ? getPos() : undefined);
      const setAttr = (patch: { height?: EmbedHeight; width?: EmbedWidth }) => {
        const pos = posOf();
        if (pos === undefined || !opts.isEditable()) return;
        const cur = editor.state.doc.nodeAt(pos);
        if (!cur) return;
        editor.view.dispatch(editor.state.tr.setNodeMarkup(pos, undefined, { ...cur.attrs, ...patch }));
      };
      const setHeight = (h: EmbedHeight) => setAttr({ height: h });
      capInput.addEventListener('input', () => {
        caption = capInput.value.replace(/[\r\n]+/g, ' ');
        const pos = posOf();
        const cur = pos === undefined ? null : editor.state.doc.nodeAt(pos);
        if (pos !== undefined && cur) editor.view.dispatch(editor.state.tr.setNodeMarkup(pos, undefined, { ...cur.attrs, caption }));
      });
      capInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === 'Escape') {
          // back to the note, on the line after the embed
          e.preventDefault();
          const pos = posOf();
          if (pos === undefined) return;
          const size = editor.state.doc.nodeAt(pos)?.nodeSize ?? 1;
          editor.chain().focus().setTextSelection(Math.min(pos + size, editor.state.doc.content.size - 1)).run();
        }
      });
      remove.addEventListener('click', (e) => {
        e.preventDefault();
        const pos = posOf();
        if (pos === undefined) return;
        const size = editor.state.doc.nodeAt(pos)?.nodeSize ?? 1;
        editor.view.dispatch(editor.state.tr.delete(pos, pos + size));
        editor.view.focus();
      });

      let shown = ''; // what the box shows now, so the player is not reloaded by an unrelated repaint
      const paint = () => {
        const editable = opts.isEditable();
        const host = hostOf(src);
        const video = isVideoPlayer(src);
        const state = !host ? 'bad' : !siteAllowed(host, opts.sites()) ? 'blocked' : !siteAllowed(host, loadedEmbedSites()) ? 'reload' : 'ok';
        dom.dataset.state = state;
        name.textContent = caption || host || src;
        name.title = src;
        name.hidden = editable;
        dom.classList.toggle('editing', editable);
        capInput.hidden = !editable;
        capInput.placeholder = `Caption, e.g. what this video is about (shown as ${host || 'the site'} when empty)`;
        if (document.activeElement !== capInput && capInput.value !== caption) capInput.value = caption;
        open.href = /^https:\/\//i.test(src) ? pageOfPlayer(src) : '#';
        open.hidden = !/^https:\/\//i.test(src);

        // size: the box follows the video's shape, or has a height of its own
        const h = height === 'auto' && !video ? DEFAULT_EMBED_HEIGHT : height;
        dom.classList.toggle('shape-auto', h === 'auto');
        dom.classList.toggle('shape-tall', h === 'tall');
        if (typeof h === 'number' && state === 'ok') box.style.setProperty('height', `${h}px`);
        else box.style.removeProperty('height');

        // width: a share of the note, or pixels (CSS keeps it within the note)
        dom.classList.toggle('w-75', width === '75%');
        dom.classList.toggle('w-50', width === '50%');
        if (typeof width === 'number') dom.style.setProperty('width', `${width}px`);
        else dom.style.removeProperty('width');
        widths.hidden = !editable;
        for (const b of wBtns) {
          const on = b.dataset.width === String(width);
          b.classList.toggle('on', on);
          b.setAttribute('aria-pressed', String(on));
        }
        if (document.activeElement !== wCustom) resetWCustom();
        wCustom.classList.toggle('on', !wIsPreset());

        sizes.hidden = !editable;
        remove.hidden = !editable;
        auto.hidden = !video;
        for (const b of [auto, sBtn, mBtn, lBtn]) {
          const on = b === auto ? height === 'auto' || height === 'tall' : b.dataset.size === String(height);
          b.classList.toggle('on', on);
          b.setAttribute('aria-pressed', String(on));
        }
        if (document.activeElement !== custom) resetCustom();
        custom.classList.toggle('on', !isPreset());

        const key = `${state}|${src}`;
        if (key === shown) return;
        shown = key;
        box.textContent = '';
        if (state === 'ok') {
          const f = document.createElement('iframe');
          f.className = 'rt-embed-frame';
          f.src = src;
          f.title = caption || `Player from ${host}`;
          f.loading = 'lazy';
          f.referrerPolicy = 'strict-origin-when-cross-origin'; // YouTube refuses to play without knowing the page's site
          f.allow = 'fullscreen; picture-in-picture; encrypted-media; clipboard-write';
          f.allowFullscreen = true;
          f.setAttribute('sandbox', 'allow-scripts allow-same-origin allow-presentation allow-popups allow-popups-to-escape-sandbox allow-forms');
          box.append(f);
          return;
        }
        const msg = el('div', 'rt-embed-msg');
        msg.setAttribute('role', 'note');
        if (state === 'blocked') {
          msg.append(el('strong', undefined, `Site ${host} is not whitelisted`));
          msg.append(el('span', undefined, 'Add it in Settings → Embedded → Allowed sites for embeds to show the player here.'));
        } else if (state === 'reload') {
          msg.append(el('strong', undefined, `${host} is allowed now`));
          msg.append(el('span', undefined, 'Reload the app once to show the player (the browser only takes a new list when the app loads).'));
          const r = el('button', 'rt-embed-reload', 'Reload the app');
          r.type = 'button';
          r.addEventListener('click', (e) => {
            e.preventDefault();
            window.location.reload();
          });
          msg.append(r);
        } else {
          msg.append(el('strong', undefined, 'This embed has no usable address'));
        }
        box.append(msg);
      };

      paint();
      const unsubscribe = opts.subscribe(paint);
      return {
        dom,
        update: (n) => {
          if (n.type.name !== 'embed') return false;
          src = String(n.attrs.src);
          height = cleanEmbedHeight(n.attrs.height) ?? DEFAULT_EMBED_HEIGHT;
          width = cleanEmbedWidth(n.attrs.width) ?? 'full';
          caption = String(n.attrs.caption);
          paint();
          return true;
        },
        stopEvent: (e) => {
          const t = e.target as HTMLElement | null;
          return !!t && t.closest('.rt-embed-bar, .rt-embed-box') !== null;
        },
        ignoreMutation: () => true,
        destroy: () => {
          unsubscribe();
          box.textContent = ''; // stops the player
        },
      };
    };
  },
});
