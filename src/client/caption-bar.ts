/**
 * The little floating bar for a picture's caption (mouse only). It shows above the caption while some of the caption's text is
 * selected, and offers alignment, Bold, Italic, Underline and Strikethrough for the WHOLE caption, plus Reset.
 * It looks like the editor's own toolbar groups, and its buttons never take the cursor out of the caption.
 */
import type { CapAlign } from './markdown';

export interface CapBarState {
  align: CapAlign;
  bold: boolean;
  italic: boolean;
  underline: boolean;
  strike: boolean;
  /** The caption has a style of its own (Reset goes back to the Settings default). */
  own: boolean;
}
export type CapBarAction = { align: CapAlign } | { toggle: 'bold' | 'italic' | 'underline' | 'strike' } | { reset: true };

const ICON_WIDTHS = [14, 9, 14, 6];
function alignIcon(kind: CapAlign): string {
  const rects = ICON_WIDTHS.map((w, i) => {
    const x = kind === 'center' ? 2 + (14 - w) / 2 : kind === 'right' ? 2 + (14 - w) : 2;
    return `<rect x="${x}" y="${2 + i * 3.6}" width="${w}" height="1.6" rx="0.8" fill="currentColor"/>`;
  }).join('');
  return `<svg viewBox="0 0 18 16" width="16" height="14" aria-hidden="true" focusable="false">${rects}</svg>`;
}

interface Btn {
  el: HTMLButtonElement;
  action: CapBarAction;
  on: (s: CapBarState) => boolean;
}

let bar: HTMLDivElement | null = null;
let buttons: Btn[] = [];
let resetBtn: HTMLButtonElement | null = null;
let owner: object | null = null;
let anchorEl: HTMLElement | null = null;
let handler: ((a: CapBarAction) => void) | null = null;
let listening = false;

function build(): HTMLDivElement {
  const root = document.createElement('div');
  root.className = 'rt-cap-bar tb-group';
  root.setAttribute('role', 'toolbar');
  root.setAttribute('aria-label', 'Caption style');
  const add = (label: string, title: string, cls: string, html: string, action: CapBarAction, on: (s: CapBarState) => boolean) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = `tb-btn ${cls}`.trim();
    b.setAttribute('aria-label', label);
    b.title = title;
    b.innerHTML = html;
    // pressing a button must not move the cursor out of the caption (that would drop the selection and hide the bar)
    b.addEventListener('mousedown', (e) => e.preventDefault());
    b.addEventListener('click', (e) => {
      e.preventDefault();
      handler?.(action);
    });
    root.append(b);
    buttons.push({ el: b, action, on });
    return b;
  };
  buttons = [];
  add('Bold', 'Bold: the whole caption', 'tb-b', 'B', { toggle: 'bold' }, (s) => s.bold);
  add('Italic', 'Italic: the whole caption', 'tb-i', 'I', { toggle: 'italic' }, (s) => s.italic);
  add('Underline', 'Underline: the whole caption', 'tb-u', 'U', { toggle: 'underline' }, (s) => s.underline);
  add('Strikethrough', 'Strikethrough: the whole caption', 'tb-s', 'S', { toggle: 'strike' }, (s) => s.strike);
  for (const a of ['left', 'center', 'right'] as CapAlign[]) {
    const names = { left: 'Align left', center: 'Center', right: 'Align right' };
    add(names[a], `${names[a]}: the caption under its picture`, 'tb-icon', alignIcon(a), { align: a }, (s) => s.align === a);
  }
  resetBtn = add('Reset caption style', 'Back to the default look of a caption (Settings > Editor)', '', 'Reset', { reset: true }, () => false);
  root.hidden = true;
  document.body.append(root);
  return root;
}

function place() {
  if (!bar || !anchorEl) return;
  const r = anchorEl.getBoundingClientRect();
  const w = bar.offsetWidth;
  const h = bar.offsetHeight;
  let top = r.top - h - 6;
  if (top < 8) top = r.bottom + 6; // no room above: below the caption
  const left = Math.max(8, Math.min(window.innerWidth - w - 8, r.left + r.width / 2 - w / 2));
  bar.style.top = `${Math.round(top)}px`;
  bar.style.left = `${Math.round(left)}px`;
}

function reposition() {
  place();
}

/** Shows the bar above `anchor` (the caption box) for the picture `who`; calling it again refreshes the buttons. */
export function showCaptionBar(who: object, anchor: HTMLElement, state: CapBarState, onAction: (a: CapBarAction) => void): void {
  if (!bar) bar = build();
  owner = who;
  anchorEl = anchor;
  handler = onAction;
  for (const b of buttons) {
    const on = b.on(state);
    b.el.classList.toggle('on', on);
    if (!('reset' in b.action)) b.el.setAttribute('aria-pressed', String(on));
  }
  if (resetBtn) resetBtn.hidden = !state.own;
  bar.hidden = false;
  place();
  if (!listening) {
    listening = true;
    window.addEventListener('scroll', reposition, true);
    window.addEventListener('resize', reposition);
  }
}

/** Hides the bar, but only when it is showing for `who` (another picture may have taken it over). */
export function hideCaptionBar(who: object): void {
  if (!bar || owner !== who) return;
  bar.hidden = true;
  listening = false;
  owner = null;
  anchorEl = null;
  handler = null;
  window.removeEventListener('scroll', reposition, true);
  window.removeEventListener('resize', reposition);
}
