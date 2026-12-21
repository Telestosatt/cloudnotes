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

/**
 * Settings this device may keep for itself (the look, layout, editing, media, AI, search, cache, PDF and shortcut choices
 * of the Settings tabs that carry the "This device only" switch). They are saved in this browser only and never sent to the
 * server. Not in the list on purpose: cloud storage, security, trash, templates and the allowed embed sites stay shared.
 */
export const DEVICE_KEYS: readonly (keyof Settings)[] = [
  'editorFont', 'editorSize', 'editorLeading', 'editorLeadingCustom', 'editorWidth', 'focusWidth', 'spellcheck', 'sectionMaxDepth', 'toolbarLayout', 'autosaveSeconds', 'captionAlign',
  'readingWidth', 'rememberFolds', 'resumeMode', 'resumeAwayMinutes', 'openMode',
  'sidebarWidth', 'listWidth', 'listCollapsed', 'foldersCollapsed', 'noteSort', 'noteSortReverse', 'listDensity', 'showSnippets', 'showNoteIds',
  'showStatusBar', 'backlinksOpen', 'readingProgress', 'readingTimeLeft', 'softText',
  'singleFileMb', 'imageView', 'bigFiles', 'partSizeMb', 'recordQuality', 'recordBackup', 'noteMaxMb',
  'voiceTypeMinutes', 'aiModel', 'aiMaxWords',
  'searchOptions', 'recentDays', 'cacheOpenedDays', 'cacheSavedDays', 'cacheMaxMb', 'cachePictureMb',
  'pdfAsk', 'pdfId', 'pdfPath', 'pdfCreated', 'pdfUpdated', 'pdfExported', 'pdfFileId', 'pdfPageNumbers', 'pdfAndroid',
  'shortcuts',
];
const isDeviceKey = (k: string): k is keyof Settings => (DEVICE_KEYS as readonly string[]).includes(k);
const DKEY = 'cn-device-settings';

/** The values this device keeps for itself, read back from the browser (a damaged value is dropped, never trusted). */
function readOverrides(base: Settings): Partial<Settings> {
  try {
    const raw = JSON.parse(localStorage.getItem(DKEY) ?? '{}') as Record<string, unknown>;
    if (!raw || typeof raw !== 'object') return {};
    const clean = sanitizeSettings({ ...base, ...raw });
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(raw)) if (isDeviceKey(k)) out[k] = clean[k];
    return out as Partial<Settings>;
  } catch {
    return {};
  }
}

let shared: Settings = readCache();
let overrides: Partial<Settings> = readOverrides(shared);
const withOverrides = (): Settings => sanitizeSettings({ ...shared, ...overrides });
let current: Settings = withOverrides();
let sync: SyncState = 'local';
let touched = false; // changed in this page before the server's copy arrived
let timer: number | undefined;
const listeners = new Set<() => void>();
const notify = () => listeners.forEach((l) => l());
applySettings(current); // before the first paint

function cache() {
  try {
    localStorage.setItem(KEY, JSON.stringify({ version: VERSION, settings: shared }));
    localStorage.setItem(DKEY, JSON.stringify(overrides));
  } catch {
    /* private mode or full storage: the settings still apply until the page is closed */
  }
}

async function push() {
  timer = undefined;
  sync = 'saving';
  notify();
  try {
    await api.saveSettings(shared);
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
  shared = next;
  current = withOverrides();
  applySettings(current);
  cache();
}
function adoptOverrides(next: Partial<Settings>) {
  overrides = next;
  current = withOverrides();
  applySettings(current);
  cache();
}

/** A change from anywhere in the app: a setting this device keeps for itself changes there, the others change for all devices. */
export function updateSettings(patch: Partial<Settings>) {
  const mine: Partial<Settings> = {};
  const rest: Partial<Settings> = {};
  for (const [k, v] of Object.entries(patch)) (k in overrides ? mine : rest)[k as keyof Settings] = v as never;
  if (Object.keys(mine).length) adoptOverrides({ ...overrides, ...pick(sanitizeSettings({ ...current, ...mine }), Object.keys(mine) as (keyof Settings)[]) });
  if (Object.keys(rest).length) updateShared(rest);
  notify();
}
const pick = (s: Settings, keys: (keyof Settings)[]): Partial<Settings> => Object.fromEntries(keys.map((k) => [k, s[k]])) as Partial<Settings>;
function updateShared(patch: Partial<Settings>) {
  touched = true;
  adopt(sanitizeSettings({ ...shared, ...patch }));
  schedulePush();
}

// ---- The Settings window: "All devices" or "This device only" ----
export type EditScope = 'all' | 'device';
let editScope: EditScope = 'all';
export const getEditScope = (): EditScope => editScope;
export function setEditScope(next: EditScope) {
  editScope = next;
  notify();
}
export const getOverrides = (): Partial<Settings> => overrides;
/** What the Settings window shows: the shared values for "All devices", this device's own for "This device only". */
export const getEditedSettings = (): Settings => (editScope === 'all' ? shared : current);

/** A change made in the Settings window, saved where the switch says: for all devices, or in this browser only. */
export function updateEditedSettings(patch: Partial<Settings>) {
  if (editScope === 'all') {
    updateShared(patch);
  } else {
    const mine = Object.fromEntries(Object.entries(patch).filter(([k]) => isDeviceKey(k)));
    adoptOverrides({ ...overrides, ...pick(sanitizeSettings({ ...current, ...mine }), Object.keys(mine) as (keyof Settings)[]) });
  }
  notify();
}
/** Back to the shared value on this device, for these settings. */
export function clearDeviceKeys(keys: readonly (keyof Settings)[]) {
  adoptOverrides(Object.fromEntries(Object.entries(overrides).filter(([k]) => !(keys as readonly string[]).includes(k))) as Partial<Settings>);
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
      const isDefault = JSON.stringify(shared) === JSON.stringify(DEFAULT_SETTINGS);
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
export function useEditSettings(): Settings {
  return useSyncExternalStore(subscribeSettings, getEditedSettings, getEditedSettings);
}
export function useEditScope(): EditScope {
  return useSyncExternalStore(subscribeSettings, getEditScope, getEditScope);
}
export function useOverrides(): Partial<Settings> {
  return useSyncExternalStore(subscribeSettings, getOverrides, getOverrides);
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
  overrides = {};
  editScope = 'all';
  adopt({ ...DEFAULT_SETTINGS, shortcuts: { ...DEFAULT_SETTINGS.shortcuts } });
  try {
    localStorage.removeItem(KEY);
    localStorage.removeItem(DKEY);
  } catch {
    /* ignore */
  }
  notify();
}

/** For tests only: re-read the cache, as a page reload would. */
export function reloadSettingsFromStorage() {
  const base = readCache();
  overrides = readOverrides(base);
  adopt(base);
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
