/**
 * App Lock (screen lock): a walk-away screen in front of the app. The PIN, its failed-attempt counter and the cooldown live on the server;
 * this module only keeps what the browser needs: is it enabled, is this tab locked, the limits, and the safe counts shown on the lock screen.
 * Locking never stops autosave, uploads or syncing — it only covers and freezes the screen.
 */
import { useEffect, useSyncExternalStore } from 'react';
import { DEFAULT_APPLOCK, type AppLockConfig, type AppLockStatus } from '../shared/applock';
import { api } from './api';

export interface LockState {
  /** The first answer from the server has arrived. */
  known: boolean;
  enabled: boolean;
  locked: boolean;
  config: AppLockConfig;
  totpEnabled: boolean;
}

/** Counts only — never a title or any text of a note. */
export interface LockInfo {
  unsaved: number;
  uploads: number;
  recording: boolean;
  saving: boolean;
  syncing: boolean;
  /** The last save or upload failed (shown on the lock screen so it is not missed). */
  failed: '' | 'upload' | 'save';
}

let state: LockState = { known: false, enabled: false, locked: false, config: DEFAULT_APPLOCK, totpEnabled: false };
let info: LockInfo = { unsaved: 0, uploads: 0, recording: false, saving: false, syncing: false, failed: '' };
const subs = new Set<() => void>();
const infoSubs = new Set<() => void>();
const emit = () => subs.forEach((f) => f());

const CHANNEL = 'cloudnotes-applock';
let channel: BroadcastChannel | null = null;
function chan() {
  if (channel || typeof BroadcastChannel === 'undefined') return channel;
  channel = new BroadcastChannel(CHANNEL);
  channel.onmessage = (e: MessageEvent) => {
    if (e.data === 'lock' && state.enabled) setState({ locked: true });
    else if (e.data === 'unlock') setState({ locked: false });
    else if (e.data === 'changed') void appLock.refresh();
  };
  return channel;
}
const tell = (m: string) => {
  try {
    chan()?.postMessage(m);
  } catch {
    /* other tabs just find out on their next request */
  }
};

/** Counts every lock/unlock, so an answer from the server that was asked for before a change cannot undo it. */
let epoch = 0;

function setState(patch: Partial<LockState>) {
  const was = state.locked;
  state = { ...state, ...patch };
  if (state.locked !== was) epoch++;
  if (state.locked && !was) coverApp();
  if (!state.locked && was) uncoverApp();
  emit();
}

let hiddenEls: { el: Element; inert: boolean; aria: string | null }[] = [];
let observer: MutationObserver | null = null;
const HOST_ID = 'applock-root';

function coverOne(el: Element) {
  if (el.id === HOST_ID || el.tagName === 'SCRIPT' || el.tagName === 'LINK' || el.tagName === 'STYLE') return;
  hiddenEls.push({ el, inert: el.hasAttribute('inert'), aria: el.getAttribute('aria-hidden') });
  el.setAttribute('inert', '');
  el.setAttribute('aria-hidden', 'true');
}

/** What happens the moment the screen locks: leave full screen, stop playback, freeze everything behind the lock screen. */
function coverApp() {
  if (typeof document === 'undefined') return;
  try {
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => undefined);
  } catch {
    /* not in full screen */
  }
  document.querySelectorAll('audio,video').forEach((m) => {
    try {
      (m as HTMLMediaElement).pause();
    } catch {
      /* ignore */
    }
  });
  document.body.classList.add('applocked');
  document.title = 'CloudNotes — Locked';
  hiddenEls = [];
  Array.from(document.body.children).forEach(coverOne);
  // Anything the app adds meanwhile (a dialog, a viewer) is frozen too.
  observer = new MutationObserver((list) => list.forEach((m) => m.addedNodes.forEach((n) => n.nodeType === 1 && coverOne(n as Element))));
  observer.observe(document.body, { childList: true });
}
function uncoverApp() {
  observer?.disconnect();
  observer = null;
  for (const h of hiddenEls) {
    if (!h.inert) h.el.removeAttribute('inert');
    if (h.aria === null) h.el.removeAttribute('aria-hidden');
    else h.el.setAttribute('aria-hidden', h.aria);
  }
  hiddenEls = [];
  document.body.classList.remove('applocked');
}

export const APPLOCK_HOST_ID = HOST_ID;

export const appLock = {
  get: () => state,
  subscribe(f: () => void) {
    chan();
    subs.add(f);
    return () => void subs.delete(f);
  },
  /** First answer of /api/auth/session at start-up: a reload while locked comes back locked. */
  boot(locked: boolean) {
    setState({ locked, enabled: locked ? true : state.enabled });
  },
  /** `fromEpoch`: the epoch when the status was asked for. If the lock changed meanwhile, the server's "locked" answer is stale and is ignored. */
  apply(s: AppLockStatus, fromEpoch = epoch) {
    // A screen that is locked here stays locked until the PIN is accepted: the server may simply not have stored the lock yet.
    const locked = s.enabled && (fromEpoch === epoch ? s.locked || state.locked : state.locked);
    setState({ known: true, enabled: s.enabled, locked, config: s.config, totpEnabled: s.totpEnabled });
  },
  async refresh(): Promise<AppLockStatus | null> {
    const from = epoch;
    try {
      const s = await api.applockStatus();
      this.apply(s, from);
      return s;
    } catch {
      return null;
    }
  },
  /** Shows the lock screen now. The server remembers it, so a reload (F5) stays locked. */
  async lockNow() {
    if (!state.enabled || state.locked) return;
    setState({ locked: true }); // cover at once; the server call follows
    tell('lock');
    try {
      await api.applockLock();
    } catch {
      /* the screen is covered either way */
    }
  },
  /** Called after the server accepted the PIN (or the app password in "Forgot PIN"). */
  unlocked() {
    setState({ locked: false });
    tell('unlock');
  },
  /** Settings changed (enabled, limits…): other tabs re-read. */
  changed(s?: AppLockStatus) {
    if (s) this.apply(s);
    tell('changed');
  },
  reset() {
    setState({ known: false, enabled: false, locked: false, config: DEFAULT_APPLOCK, totpEnabled: false });
  },
};

export function useAppLock(): LockState {
  return useSyncExternalStore(appLock.subscribe, appLock.get, appLock.get);
}

export const lockInfo = {
  get: () => info,
  set(patch: Partial<LockInfo>) {
    const next = { ...info, ...patch };
    if ((Object.keys(next) as (keyof LockInfo)[]).every((k) => next[k] === info[k])) return;
    info = next;
    infoSubs.forEach((f) => f());
  },
  subscribe(f: () => void) {
    infoSubs.add(f);
    return () => void infoSubs.delete(f);
  },
};
export function useLockInfo(): LockInfo {
  return useSyncExternalStore(lockInfo.subscribe, lockInfo.get, lockInfo.get);
}

/** True while something is going on that must not be cut short by an automatic lock. */
function busyNow(): boolean {
  // Uploads and saves do NOT hold the lock back: a slow upload still locks on time and carries on behind the lock screen.
  if (info.recording) return true;
  if (document.body.classList.contains('printing')) return true;
  return Array.from(document.querySelectorAll('audio,video')).some((m) => {
    const el = m as HTMLMediaElement;
    return !el.paused && !el.ended;
  });
}

/**
 * Locks after the chosen idle time, or after the tab has been hidden for the chosen time. Switching to another window
 * (file picker, print dialog…) never locks by itself. While a recording, print or media playback runs, the timers stand still.
 */
export function useAutoLock(active: boolean, config: AppLockConfig) {
  const { idleMin, hiddenMin } = config;
  useEffect(() => {
    if (!active || (!idleMin && !hiddenMin)) return;
    let last = Date.now();
    let hiddenSince = document.hidden ? Date.now() : 0;
    const touch = () => {
      last = Date.now();
    };
    const evs = ['pointerdown', 'pointermove', 'keydown', 'wheel', 'touchstart', 'scroll'] as const;
    evs.forEach((n) => window.addEventListener(n, touch, { capture: true, passive: true }));
    const onVis = () => {
      if (document.hidden) hiddenSince = Date.now();
      else {
        check();
        hiddenSince = 0;
        last = Date.now();
      }
    };
    const check = () => {
      if (appLock.get().locked) return;
      const now = Date.now();
      if (busyNow()) {
        last = now;
        if (hiddenSince) hiddenSince = now;
        return;
      }
      if (idleMin && !document.hidden && now - last >= idleMin * 60_000) void appLock.lockNow();
      else if (hiddenMin && hiddenSince && now - hiddenSince >= hiddenMin * 60_000) void appLock.lockNow();
      else if (idleMin && document.hidden && now - last >= idleMin * 60_000) void appLock.lockNow();
    };
    document.addEventListener('visibilitychange', onVis);
    const timer = window.setInterval(check, 5000);
    return () => {
      evs.forEach((n) => window.removeEventListener(n, touch, { capture: true }));
      document.removeEventListener('visibilitychange', onVis);
      window.clearInterval(timer);
    };
  }, [active, idleMin, hiddenMin]);
}
