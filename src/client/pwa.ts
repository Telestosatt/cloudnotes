/**
 * Installing CloudNotes as an app (a PWA): the browser's install prompt, whether the page already runs as an app, and
 * keeping the browser's own colour (address bar / title bar) the same as the theme.
 */
import { useSyncExternalStore } from 'react';

// The one browser event this needs is not in the standard type lists.
interface InstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

let deferred: InstallPromptEvent | null = null;
let installed = false;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

/** True when the page is open as an installed app (its own window, no browser bars). */
export function isStandalone(): boolean {
  try {
    return window.matchMedia?.('(display-mode: standalone)').matches === true || (navigator as unknown as { standalone?: boolean }).standalone === true;
  } catch {
    return false;
  }
}

/** The browser offered an install prompt and it has not been used yet. */
export const canInstall = () => deferred !== null && !installed && !isStandalone();

/** Shows the browser's install prompt. Resolves to what the person chose. */
export async function installApp(): Promise<'accepted' | 'dismissed' | 'unavailable'> {
  const ev = deferred;
  if (!ev) return 'unavailable';
  deferred = null;
  emit();
  try {
    await ev.prompt();
    const r = await ev.userChoice;
    if (r.outcome === 'accepted') installed = true;
    emit();
    return r.outcome;
  } catch {
    return 'unavailable';
  }
}

/** React: true while "Install app" can be offered. */
export function useCanInstall(): boolean {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    canInstall,
    () => false,
  );
}

/** The browser's colour for the page follows the theme (set from the page's own background). */
export function syncThemeColor() {
  try {
    const bg = getComputedStyle(document.documentElement).getPropertyValue('--bg-header').trim() || getComputedStyle(document.body).backgroundColor;
    if (!bg) return;
    let meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
    if (!meta) {
      meta = document.createElement('meta');
      meta.name = 'theme-color';
      document.head.appendChild(meta);
    }
    meta.content = bg;
  } catch {
    /* no colour to set */
  }
}

// ---- the service worker (opens the app without a connection) and new versions ----
const updateListeners = new Set<() => void>();
let waiting: ServiceWorker | null = null;

/** Called when a new version of the app has been downloaded and is waiting for a Reload. Returns a function that stops listening. */
export function onUpdateReady(cb: () => void): () => void {
  updateListeners.add(cb);
  if (waiting) cb();
  return () => updateListeners.delete(cb);
}

/** Switches to the waiting version and reloads the page (the person pressed Reload). */
export function applyUpdate() {
  if (!waiting) return window.location.reload();
  navigator.serviceWorker.addEventListener('controllerchange', () => window.location.reload(), { once: true });
  waiting.postMessage({ type: 'SKIP_WAITING' });
}

function updateReady(w: ServiceWorker | null) {
  if (!w || !navigator.serviceWorker.controller) return; // the very first install is not an update
  waiting = w;
  updateListeners.forEach((l) => l());
}

function registerServiceWorker() {
  if (!('serviceWorker' in navigator)) return;
  try {
    if (localStorage.getItem('cn-no-sw')) return; // a switch for developers and tests
  } catch {
    /* storage unavailable */
  }
  if (location.protocol !== 'https:' && location.hostname !== 'localhost' && location.hostname !== '127.0.0.1') return;
  const go = () =>
    void navigator.serviceWorker
      .register('/sw.js')
      .then((reg) => {
        const watch = (w: ServiceWorker | null) => {
          if (!w) return;
          if (w.state === 'installed') updateReady(w);
          else w.addEventListener('statechange', () => w.state === 'installed' && updateReady(w));
        };
        watch(reg.waiting);
        watch(reg.installing); // one that started installing before this code got here
        reg.addEventListener('updatefound', () => watch(reg.installing));
        // look for a new version now and then, and when the app comes back to the front
        const check = () => void reg.update().catch(() => undefined);
        document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && check());
        window.setInterval(check, 60 * 60 * 1000);
        (window as unknown as { __cnCheckUpdate?: () => void }).__cnCheckUpdate = check;
      })
      .catch(() => undefined);
  if (document.readyState === 'complete') go();
  else window.addEventListener('load', go, { once: true });
}

/** Starts listening: call once when the page loads. */
export function startPwa() {
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault(); // the app offers it itself (Settings and the command palette)
    deferred = e as InstallPromptEvent;
    emit();
  });
  window.addEventListener('appinstalled', () => {
    installed = true;
    deferred = null;
    emit();
  });
  registerServiceWorker();
  syncThemeColor();
  new MutationObserver(syncThemeColor).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
}
