import { useSyncExternalStore } from 'react';
import { api } from './api';
import { DEFAULT_SETTINGS, normalizeShortcut, sanitizeSettings, type EditorFont, type Settings } from '../shared/settings';

export * from '../shared/settings';

/**
 * Preferences of the app (the theme keeps its own per-browser key).
 *
 * The master copy lives on the server (Worker KV), so every device shows the same settings. A copy is cached in
 * localStorage so the page looks right from the first paint, before the server has answered. A change is applied at
 * once, cached, and sent to the server a moment later. Nothing here is ever written into a note: `note.md` and the
 * `.note` bundle layout are not affected.
 */
const KEY = 'cn-settings';
const VERSION = 1;

export type SyncState = 'local' | 'loading' | 'saved' | 'saving' | 'error';

function readCache(): Settings {
  try {
    const text = localStorage.getItem(KEY);
    if (!text) return { ...DEFAULT_SETTINGS };
    const v = JSON.parse(text) as { settings?: unknown };
    return sanitizeSettings(v?.settings);
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

/** Writing column widths. `narrow` is the original look (740px); `standard` is the new, roomier default. */
const WIDTHS = { narrow: '740px', standard: '900px', wide: '1150px', full: '100%' } as const;
/** Display mode reading column (when it is not "same as Page width"). */
const READING = { narrow: '680px', standard: '820px', wide: '1100px' } as const;
const LEADING: Record<Exclude<Settings['editorLeading'], 'custom'>, string> = { single: '1.0', compact: '1.25', normal: '1.5', relaxed: '1.8' } as const;
const SIDEBAR = { narrow: '208px', standard: '248px', wide: '300px' } as const;
const LIST = { narrow: '256px', standard: '296px', wide: '352px' } as const;

let baseFont: EditorFont = 'carlito';
/** The note font chosen in Settings (what text without its own font looks like). */
export const getBaseFont = (): EditorFont => baseFont;

/** Puts the settings on the page: CSS variables and data attributes the stylesheet reads. */
export function applySettings(s: Settings, root: HTMLElement = document.documentElement) {
  baseFont = s.editorFont;
  root.style.setProperty('--editor-font', s.editorFont === 'system' ? 'inherit' : `var(--ff-${s.editorFont})`);
  root.style.setProperty('--editor-size', `${s.editorSize}px`);
  root.style.setProperty('--editor-leading', s.editorLeading === 'custom' ? String(s.editorLeadingCustom) : LEADING[s.editorLeading]);
  root.style.setProperty('--editor-width', WIDTHS[s.editorWidth]);
  root.style.setProperty('--focus-width', WIDTHS[s.focusWidth]);
  if (s.readingWidth === 'same') root.style.removeProperty('--reading-width');
  else root.style.setProperty('--reading-width', READING[s.readingWidth]);
  root.style.setProperty('--sidebar-width', SIDEBAR[s.sidebarWidth]);
  root.style.setProperty('--list-width', LIST[s.listWidth]);
  root.dataset.density = s.listDensity;
  root.dataset.snippets = s.showSnippets ? 'on' : 'off';
  root.dataset.noteIds = s.showNoteIds ? 'on' : 'off';
  root.dataset.toolbar = s.toolbarLayout;
  root.dataset.softText = s.softText ? 'on' : 'off';
  root.dataset.statusBar = s.showStatusBar ? 'on' : 'off';
  root.dataset.list = s.listCollapsed ? 'collapsed' : 'open';
}

let current: Settings = readCache();
let sync: SyncState = 'local';
let touched = false; // changed in this page before the server's copy arrived
let timer: number | undefined;
const listeners = new Set<() => void>();
const notify = () => listeners.forEach((l) => l());
applySettings(current); // before the first paint

function cache() {
  try {
    localStorage.setItem(KEY, JSON.stringify({ version: VERSION, settings: current }));
  } catch {
    /* private mode or full storage: the settings still apply until the page is closed */
  }
}

async function push() {
  timer = undefined;
  sync = 'saving';
  notify();
  try {
    await api.saveSettings(current);
    sync = 'saved';
  } catch {
    sync = 'error';
  }
  notify();
}

function schedulePush() {
  if (timer !== undefined) window.clearTimeout(timer);
  sync = 'saving';
  timer = window.setTimeout(() => void push(), 500);
}

export const getSettings = (): Settings => current;
export const getSyncState = (): SyncState => sync;

function adopt(next: Settings) {
  current = next;
  applySettings(current);
  cache();
}

export function updateSettings(patch: Partial<Settings>) {
  touched = true;
  adopt(sanitizeSettings({ ...current, ...patch }));
  schedulePush();
  notify();
}

export function resetSettings() {
  // (the allowed embed sites are a security choice: a reset of the look and feel keeps them)
  updateSettings({ ...DEFAULT_SETTINGS, shortcuts: { ...DEFAULT_SETTINGS.shortcuts }, embedSites: [...current.embedSites] });
}

/**
 * Reads the server's copy (call once after sign-in). If the server has none yet, this browser's cached settings are
 * uploaded, so settings made before they were stored on the server are not lost.
 */
export async function loadServerSettings(): Promise<void> {
  sync = 'loading';
  notify();
  try {
    const { settings } = await api.getSettings();
    if (touched) {
      await push(); // the user already changed something here: that is the newest value
      return;
    }
    if (settings) {
      adopt(settings);
      sync = 'saved';
    } else {
      const isDefault = JSON.stringify(current) === JSON.stringify(DEFAULT_SETTINGS);
      if (isDefault) sync = 'saved';
      else await push();
    }
  } catch {
    sync = 'error';
  }
  notify();
}

export const subscribeSettings = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

export function useSettings(): Settings {
  return useSyncExternalStore(subscribeSettings, getSettings, getSettings);
}
export function useSyncState(): SyncState {
  return useSyncExternalStore(subscribeSettings, getSyncState, getSyncState);
}

/** For tests only: back to the defaults, without touching the server, and forget pending work. */
export function resetSettingsLocally() {
  if (timer !== undefined) window.clearTimeout(timer);
  timer = undefined;
  touched = false;
  sync = 'local';
  adopt({ ...DEFAULT_SETTINGS, shortcuts: { ...DEFAULT_SETTINGS.shortcuts } });
  try {
    localStorage.removeItem(KEY);
  } catch {
    /* ignore */
  }
  notify();
}

/** For tests only: re-read the cache, as a page reload would. */
export function reloadSettingsFromStorage() {
  adopt(readCache());
  notify();
}

// ---------------------------------------------------------------------------
// Keyboard shortcuts in the browser
// ---------------------------------------------------------------------------
export const isMac = () => typeof navigator !== 'undefined' && /mac|iphone|ipad/i.test(navigator.platform || navigator.userAgent || '');

const SHIFT_BASE_KEYS: Record<string, string> = { Slash: '/', Backslash: '\\', BracketLeft: '[', BracketRight: ']', Comma: ',', Period: '.', Semicolon: ';', Quote: "'", Minus: '-', Equal: '=' };

/** The combo for a key press ("Mod+Shift+L"), or null when the key alone is not a usable shortcut. */
export function comboFromEvent(e: Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey'> & { code?: string }): string | null {
  if (['Control', 'Meta', 'Alt', 'Shift'].includes(e.key)) return null;
  let key = e.key.length === 1 ? e.key.toUpperCase() : e.key;
  // With Alt held, a Mac types a special character (Option+K = ˚); the physical key is what was meant.
  const phys = e.altKey ? /^(?:Key([A-Z])|Digit(\d))$/.exec(e.code ?? '') : null;
  if (phys) key = phys[1] ?? phys[2]!;
  // With only Shift held, the typed character is the shifted one (Shift+/ = ?): the physical key is what was meant.
  if (e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey) {
    const base = SHIFT_BASE_KEYS[e.code ?? ''];
    const letter = /^(?:Key([A-Z])|Digit(\d))$/.exec(e.code ?? '');
    if (base) key = base;
    else if (letter) key = letter[1] ?? letter[2]!;
  }
  const parts = [e.ctrlKey || e.metaKey ? 'Mod' : '', e.altKey ? 'Alt' : '', e.shiftKey ? 'Shift' : '', key].filter(Boolean);
  return normalizeShortcut(parts.join('+'));
}

/** How a combo is shown to the user: "Ctrl+Shift+L" (or "⌘⇧L" on a Mac). */
export function formatShortcut(combo: string, mac = isMac()): string {
  if (!combo) return 'Not set';
  return combo
    .split('+')
    .map((p) => (p === 'Mod' ? (mac ? '⌘' : 'Ctrl') : p === 'Alt' ? (mac ? '⌥' : 'Alt') : p === 'Shift' ? (mac ? '⇧' : 'Shift') : p))
    .join(mac ? '' : '+');
}
