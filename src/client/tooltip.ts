/**
 * Hover hints in the app's own look, in place of the browser's plain ones.
 *
 * Nothing in the app has to change for it: when the mouse rests on an element that has a `title`, the title is taken
 * off for as long as the pointer is there (so the browser shows nothing of its own), the hint is drawn by this file, and
 * the title is put back afterwards. Icon-only buttons keep their accessible name (an aria-label is added while the title is off).
 *
 * A touch screen has no hover, so there a finger held still for a moment (about half a second) shows the same hint or card.
 * An element can opt out with `data-native-title`; frames are left alone.
 */

const SHOW_MS = 400;
const HOLD_MS = 550; // a touch screen: how long a finger rests before the hint shows
const NEXT_MS = 120;
const GAP = 8;
const MARGIN = 8;

let tip: HTMLDivElement | null = null;
let timer = 0;
let current: HTMLElement | null = null; // the element whose title is off right now
let lastShown = 0;
let currentCard: HTMLElement | null = null; // the element a detail card is open for
type CardProvider = (key: string) => HTMLElement | null;
let provider: CardProvider | null = null;

/** Elements with `data-cn-card="key"` show a card built by this function (a folder's details, say) instead of a text hint. */
export function setCardProvider(fn: CardProvider | null) {
  provider = fn;
}

/** "Bold (Ctrl+B)" -> text "Bold" and keys "Ctrl+B". Only a trailing bracket that looks like keys is split off. */
export function splitHint(raw: string): { text: string; keys: string } {
  const m = /^([\s\S]*?)\s*\(((?:Ctrl|Cmd|Alt|Shift|Esc|Enter|Tab|←|→|↑|↓|\/)[^()]*)\)$/.exec(raw);
  return m && m[1] ? { text: m[1], keys: m[2] } : { text: raw, keys: '' };
}

function ensureTip(): HTMLDivElement {
  if (tip && tip.isConnected) return tip;
  tip = document.createElement('div');
  tip.className = 'cn-tip';
  tip.setAttribute('role', 'tooltip');
  tip.hidden = true;
  document.body.appendChild(tip);
  return tip;
}

function place(t: HTMLElement, near: DOMRect, side: 'below' | 'right' = 'below') {
  t.style.left = '0px';
  t.style.top = '0px';
  const w = t.offsetWidth;
  const h = t.offsetHeight;
  const vw = document.documentElement.clientWidth;
  const vh = document.documentElement.clientHeight;
  if (side === 'right' && near.right + GAP + w <= vw - MARGIN) {
    const top = Math.max(MARGIN, Math.min(near.top - 6, vh - h - MARGIN));
    t.style.left = `${Math.round(near.right + GAP)}px`;
    t.style.top = `${Math.round(top)}px`;
    return;
  }
  let top = near.bottom + GAP;
  if (top + h > vh - MARGIN && near.top - GAP - h >= MARGIN) top = near.top - GAP - h; // no room below: above
  top = Math.max(MARGIN, Math.min(top, vh - h - MARGIN));
  const left = Math.max(MARGIN, Math.min(near.left + near.width / 2 - w / 2, vw - w - MARGIN));
  t.style.left = `${Math.round(left)}px`;
  t.style.top = `${Math.round(top)}px`;
}

/** Shows `raw` next to `el` now (a touch screen uses this from a long press). */
export function showTip(el: Element, raw: string) {
  const text = raw.trim();
  if (!text) return;
  const t = ensureTip();
  t.className = 'cn-tip';
  const { text: main, keys } = splitHint(text);
  t.textContent = '';
  const p = document.createElement('span');
  p.className = 'cn-tip-text';
  p.textContent = main;
  t.appendChild(p);
  if (keys) {
    const k = document.createElement('kbd');
    k.className = 'cn-tip-keys';
    k.textContent = keys;
    t.appendChild(k);
  }
  t.hidden = false;
  place(t, el.getBoundingClientRect());
  lastShown = Date.now();
}

/** Shows the card for `key` next to `el` now (a touch screen uses this from a long press). */
export function showCard(el: Element, key: string) {
  const node = provider?.(key);
  if (!node) return;
  const t = ensureTip();
  t.className = 'cn-tip cn-card';
  t.textContent = '';
  t.appendChild(node);
  t.hidden = false;
  place(t, el.getBoundingClientRect(), 'right');
  lastShown = Date.now();
}

export function hideTip() {
  window.clearTimeout(timer);
  timer = 0;
  currentCard = null;
  if (tip) tip.hidden = true;
  if (current) {
    const el = current;
    current = null;
    const saved = el.getAttribute('data-cn-title');
    el.removeAttribute('data-cn-title');
    if (el.hasAttribute('data-cn-label')) {
      el.removeAttribute('data-cn-label');
      el.removeAttribute('aria-label');
    }
    // React may have set a newer title meanwhile: it wins
    if (saved !== null && !el.hasAttribute('title')) el.setAttribute('title', saved);
  }
}

const eligible = (el: Element | null): HTMLElement | null => {
  const e = el?.closest<HTMLElement>('[title]') ?? null;
  if (!e || e.hasAttribute('data-native-title') || e.tagName === 'IFRAME' || e.closest('[data-native-title]')) return null;
  return (e.getAttribute('title') ?? '').trim() ? e : null;
};

function arm(el: HTMLElement) {
  if (current === el) return;
  hideTip();
  const raw = el.getAttribute('title') ?? '';
  current = el;
  el.setAttribute('data-cn-title', raw);
  el.removeAttribute('title');
  if (!el.hasAttribute('aria-label') && !el.hasAttribute('aria-labelledby') && !(el.textContent ?? '').trim()) {
    el.setAttribute('aria-label', raw);
    el.setAttribute('data-cn-label', '');
  }
  const wait = Date.now() - lastShown < 600 ? NEXT_MS : SHOW_MS;
  timer = window.setTimeout(() => {
    if (current === el && el.isConnected) showTip(el, raw);
  }, wait);
}

function armCard(el: HTMLElement) {
  if (currentCard === el) return;
  hideTip();
  currentCard = el;
  const key = el.getAttribute('data-cn-card') ?? '';
  timer = window.setTimeout(() => {
    if (currentCard === el && el.isConnected) showCard(el, key);
  }, Date.now() - lastShown < 600 ? NEXT_MS : SHOW_MS);
}

/** Starts the hints for the whole page; returns a function that stops them. */
export function installTooltips(): () => void {
  const over = (e: Event) => {
    const pe = e as PointerEvent;
    if (pe.pointerType && pe.pointerType !== 'mouse' && pe.pointerType !== 'pen') return; // touch has no hover
    const card = (e.target as Element | null)?.closest<HTMLElement>('[data-cn-card]') ?? null;
    if (card && provider) return armCard(card);
    const el = eligible(e.target as Element | null);
    if (!el) return hideTip();
    arm(el);
  };
  const out = (e: Event) => {
    const to = (e as MouseEvent).relatedTarget as Node | null;
    if (((current && current.contains(to)) || (currentCard && currentCard.contains(to))) && to) return;
    hideTip();
  };
  const focus = (e: Event) => {
    const card = (e.target as Element | null)?.closest<HTMLElement>('[data-cn-card]') ?? null;
    if (card && provider && card.matches(':focus-visible, :has(:focus-visible)')) return armCard(card);
    const el = eligible(e.target as Element | null);
    if (el && el.matches(':focus-visible')) arm(el);
  };
  const stop = () => hideTip();
  // A touch screen has no hover: holding a finger on something shows the same hint or card (and the tap that ends the hold does nothing).
  let press = 0;
  let pressAt = { x: 0, y: 0 };
  let swallowUntil = 0;
  let autoHide = 0;
  const cancelPress = () => {
    window.clearTimeout(press);
    press = 0;
  };
  const pressDown = (e: Event) => {
    const pe = e as PointerEvent;
    if (pe.pointerType !== 'touch') return;
    cancelPress();
    const target = e.target as Element | null;
    const card = target?.closest<HTMLElement>('[data-cn-card]') ?? null;
    const el = card && provider ? null : eligible(target);
    if (!(card && provider) && !el) return;
    pressAt = { x: pe.clientX, y: pe.clientY };
    press = window.setTimeout(() => {
      press = 0;
      swallowUntil = Date.now() + 800;
      if (card && provider) showCard(card, card.getAttribute('data-cn-card') ?? '');
      else if (el) showTip(el, el.getAttribute('title') ?? '');
      window.clearTimeout(autoHide);
      autoHide = window.setTimeout(hideTip, 4500);
    }, HOLD_MS);
  };
  const pressMove = (e: Event) => {
    const pe = e as PointerEvent;
    if (press && Math.hypot(pe.clientX - pressAt.x, pe.clientY - pressAt.y) > 10) cancelPress();
  };
  const swallow = (e: Event) => {
    if (Date.now() < swallowUntil) {
      e.preventDefault();
      e.stopPropagation();
    }
  };
  document.addEventListener('pointerdown', pressDown, true);
  document.addEventListener('pointermove', pressMove, true);
  document.addEventListener('pointerup', cancelPress, true);
  document.addEventListener('pointercancel', cancelPress, true);
  document.addEventListener('click', swallow, true);
  document.addEventListener('contextmenu', swallow, true);
  document.addEventListener('pointerover', over, true);
  document.addEventListener('pointerout', out, true);
  document.addEventListener('focusin', focus, true);
  document.addEventListener('focusout', stop, true);
  document.addEventListener('pointerdown', stop, true);
  document.addEventListener('keydown', stop, true);
  document.addEventListener('wheel', stop, { capture: true, passive: true });
  document.addEventListener('scroll', stop, true);
  window.addEventListener('blur', stop);
  return () => {
    hideTip();
    cancelPress();
    window.clearTimeout(autoHide);
    document.removeEventListener('pointerdown', pressDown, true);
    document.removeEventListener('pointermove', pressMove, true);
    document.removeEventListener('pointerup', cancelPress, true);
    document.removeEventListener('pointercancel', cancelPress, true);
    document.removeEventListener('click', swallow, true);
    document.removeEventListener('contextmenu', swallow, true);
    document.removeEventListener('pointerover', over, true);
    document.removeEventListener('pointerout', out, true);
    document.removeEventListener('focusin', focus, true);
    document.removeEventListener('focusout', stop, true);
    document.removeEventListener('pointerdown', stop, true);
    document.removeEventListener('keydown', stop, true);
    document.removeEventListener('wheel', stop, true);
    document.removeEventListener('scroll', stop, true);
    window.removeEventListener('blur', stop);
    tip?.remove();
    tip = null;
  };
}
