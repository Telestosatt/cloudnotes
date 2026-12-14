/* Gives Node a browser-like environment (jsdom) so the real editor and app can run in tests. Import this first. */
import { JSDOM } from 'jsdom';

const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
  url: 'http://localhost/',
  pretendToBeVisual: true,
});
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const w = dom.window as any;
const g = globalThis as Record<string, unknown>;

const names = [
  'window', 'document', 'Node', 'Element', 'HTMLElement', 'HTMLInputElement', 'HTMLSelectElement', 'HTMLTextAreaElement',
  'HTMLButtonElement', 'HTMLAnchorElement', 'MutationObserver', 'getComputedStyle', 'requestAnimationFrame',
  'cancelAnimationFrame', 'KeyboardEvent', 'MouseEvent', 'FocusEvent', 'Event', 'InputEvent', 'CustomEvent', 'DOMParser',
  'Range', 'Selection', 'DocumentFragment', 'Text', 'localStorage', 'sessionStorage', 'XMLSerializer', 'ClipboardEvent',
];
for (const n of names) {
  if (w[n] !== undefined) Object.defineProperty(g, n, { value: w[n], configurable: true, writable: true });
}
Object.defineProperty(g, 'navigator', { value: w.navigator, configurable: true });

// Layout does not exist in jsdom; ProseMirror asks for rectangles when placing menus and scrolling.
const rect = { top: 0, left: 0, bottom: 0, right: 0, width: 0, height: 0, x: 0, y: 0, toJSON: () => ({}) };
w.Range.prototype.getBoundingClientRect = () => rect;
w.Range.prototype.getClientRects = () => ({ length: 0, item: () => null, [Symbol.iterator]: function* () {} });
w.Element.prototype.getClientRects = () => ({ length: 0, item: () => null, [Symbol.iterator]: function* () {} });
w.Element.prototype.scrollIntoView = () => undefined;
w.document.elementFromPoint = () => null;
w.matchMedia = () => ({ matches: false, addEventListener: () => undefined, removeEventListener: () => undefined, addListener: () => undefined, removeListener: () => undefined });
w.scrollTo = () => undefined;
(g as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

export const win = w;
export const confirmLog: string[] = [];
export const dialogs = { confirmAnswer: true };
w.confirm = (msg: string) => {
  confirmLog.push(msg);
  return dialogs.confirmAnswer;
};
export const opened: string[] = [];
w.open = (url: string) => {
  opened.push(url);
  return null;
};
// jsdom has no media engine: play/pause would print "Not implemented" errors
(w.HTMLMediaElement.prototype as { play: () => Promise<void> }).play = () => Promise.resolve();
(w.HTMLMediaElement.prototype as { pause: () => void }).pause = () => undefined;
(w.HTMLMediaElement.prototype as { load: () => void }).load = () => undefined;
