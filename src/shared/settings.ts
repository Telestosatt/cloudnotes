/**
 * App preferences, shared by the Worker (which stores them in KV so they follow you to every device) and the
 * browser (which shows and applies them). Free of DOM and Worker APIs on purpose.
 *
 * Every value is validated field by field: a missing, old or damaged value falls back to its default, so stored
 * settings can never break the app.
 */

import { MAX_MB, MIN_MB } from './media';
import { DEFAULT_TEMPLATES, sanitizeTemplates, type NoteTemplate } from './note-templates';
import { DEFAULT_EMBED_SITES, sanitizeSites } from './embed';
import { DEFAULT_REC_QUALITY, cleanRecQuality, type RecQuality } from './recording';
import { AI_MODEL_DEFAULT, AI_WORDS_DEFAULT, AI_WORDS_MAX, AI_WORDS_MIN, isAiModel } from './rewrite';
import { VOICE_TYPE_DEFAULT_MINUTES, VOICE_TYPE_MAX_MINUTES, VOICE_TYPE_MIN_MINUTES } from './transcribe';

/** Note text limit: default, lowest and highest value (the highest keeps a save inside the Worker's memory). */
export const NOTE_MB_DEFAULT = 10;
export const NOTE_MB_MIN = 1;
export const NOTE_MB_MAX = 25;
/** Rough size of a note limit in plain words and pages: 6 characters a word (with its space), 500 words a page. */
export function noteMbEstimate(mb: number): { words: number; pages: number } {
  const round = (n: number) => (n >= 100 ? Math.round(n / 100) * 100 : Math.round(n));
  const words = (mb * 1_000_000) / 6;
  return { words: round(words), pages: round(words / 500) };
}

// ---------------------------------------------------------------------------
// Keyboard shortcuts
// ---------------------------------------------------------------------------
export type ShortcutId = 'save' | 'focus' | 'toggleMode' | 'newNote' | 'toc' | 'globalSearch' | 'noteSearch' | 'lockApp' | 'record' | 'voiceType' | 'settings' | 'palette' | 'nextTheme';

export const SHORTCUT_IDS: readonly ShortcutId[] = ['save', 'focus', 'toggleMode', 'newNote', 'toc', 'globalSearch', 'noteSearch', 'lockApp', 'record', 'voiceType', 'settings', 'palette', 'nextTheme'];

/** "Mod" is Ctrl on Windows/Linux and Cmd on a Mac. An empty string means "no shortcut". */
export const DEFAULT_SHORTCUTS: Record<ShortcutId, string> = {
  save: 'Mod+S',
  focus: 'Mod+\\',
  toggleMode: 'Mod+Shift+L',
  newNote: '',
  toc: '',
  globalSearch: 'Alt+K',
  noteSearch: 'Alt+Shift+F',
  lockApp: 'Alt+L',
  record: '',
  voiceType: '',
  settings: 'Mod+Shift+S',
  palette: 'Mod+K',
  nextTheme: 'Shift+T',
};

export const SHORTCUT_LABELS: Record<ShortcutId, { label: string; hint: string }> = {
  save: { label: 'Save note', hint: 'Saves the open note.' },
  focus: { label: 'Focus mode', hint: 'Hides everything but the note. Esc also leaves it.' },
  toggleMode: { label: 'Switch Display / Edit mode', hint: 'Toggles between reading and editing the open note.' },
  newNote: { label: 'New note', hint: 'Starts a new note in the current folder.' },
  toc: { label: 'Table of contents', hint: 'Opens or closes the table of contents.' },
  noteSearch: { label: 'Find in this note', hint: 'Opens the search field for the open note: highlights every match and steps through them.' },
  lockApp: { label: 'Lock now (App Lock)', hint: 'Shows the PIN screen at once. Only works when App Lock is turned on in Settings → Security.' },
  globalSearch: { label: 'Search all notes', hint: 'Opens the search over every note in CloudNotes (all folders).' },
  settings: { label: 'Open Settings', hint: 'Opens this Settings window.' },
  palette: { label: 'Command palette', hint: 'Opens a box where you type to run an action (new note, new folder, switch theme, open Settings…) or jump to a note.' },
  nextTheme: { label: 'Next theme', hint: 'Switches to the next theme: Obsidian, Midnight, Daylight, and round again. With only Shift it does not run while you type in a text field.' },
  record: { label: 'Voice recorder: start / pause / resume', hint: 'In Edit mode: starts recording at once (with your default microphone and quality), then pauses and resumes it. Stop it with the Stop button.' },
  voiceType: { label: 'Voice typing: start / stop', hint: 'In Edit mode: starts listening (the text goes in where your cursor is), and a second press stops and sends it.' },
};

/** Keys the editor or browser already uses; they cannot be given to an app action. */
export const RESERVED_SHORTCUTS: readonly string[] = [
  'Mod+Z', 'Mod+Y', 'Mod+Shift+Z', 'Mod+B', 'Mod+I', 'Mod+U', 'Mod+Shift+H', 'Mod+C', 'Mod+V', 'Mod+X', 'Mod+A',
  'Mod+F', 'Mod+P', 'Mod+R', 'Mod+W', 'Mod+T', 'Mod+N', 'Mod+Q',
  'Shift+/', // the ? key: the shortcuts sheet
];

const KEY_PART = /^(?:[A-Z0-9]|\\|\/|\[|\]|,|\.|;|'|-|=|F(?:[1-9]|1[0-2]))$/;

/** Returns the canonical spelling of a shortcut ("Mod+Alt+Shift+Key"), or null when it is not a usable one. */
export function normalizeShortcut(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const parts = raw.split('+').map((p) => p.trim());
  const key = (parts.pop() ?? '').toUpperCase();
  if (!KEY_PART.test(key)) return null;
  const mods = new Set(parts.map((p) => p.toLowerCase()));
  for (const m of mods) if (!['mod', 'ctrl', 'cmd', 'alt', 'shift'].includes(m)) return null;
  const mod = mods.has('mod') || mods.has('ctrl') || mods.has('cmd');
  const alt = mods.has('alt');
  const shift = mods.has('shift');
  const isFn = /^F\d/.test(key);
  // A bare letter would fire while typing, so a shortcut needs Ctrl/Cmd, Alt or Shift (function keys may stand alone). A shortcut with only Shift
  // is never run while you type in a field (see isTyping in the app), so it cannot get in the way of capitals and ? in your notes.
  if (!mod && !alt && !shift && !isFn) return null;
  return [mod ? 'Mod' : '', alt ? 'Alt' : '', shift ? 'Shift' : '', key].filter(Boolean).join('+');
}

export const isReservedShortcut = (combo: string) => RESERVED_SHORTCUTS.includes(combo);

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------
/** The fonts offered for note text, in the order of the lists. Each one is bundled with the app (except `system`, the device's own font). */
export const EDITOR_FONTS = ['carlito', 'tinos', 'handlee', 'jetbrains', 'kalam', 'patrick', 'system'] as const;
export type EditorFont = (typeof EDITOR_FONTS)[number];
/** Choices saved by earlier versions: still understood, and shown as the font that replaced them. */
export const LEGACY_FONTS: Record<string, EditorFont> = { sans: 'carlito', serif: 'tinos', mono: 'jetbrains', hand: 'handlee' };

export interface Settings {
  // ----- Editor & Files -----
  /** Base font of the note text (text with its own font span keeps it). */
  editorFont: EditorFont;
  /** Base size of the note text in px. */
  editorSize: number; // 12 to 22 are offered in a list; Custom takes any whole number from MIN_EDITOR_SIZE to MAX_EDITOR_SIZE
  editorLeading: 'single' | 'compact' | 'normal' | 'relaxed' | 'custom';
  /** The line spacing used when editorLeading is 'custom' (0.5 to 5). */
  editorLeadingCustom: number;
  /** Width of the writing column: compact (the original look), standard (comfortable), wide, or the whole space. */
  editorWidth: 'narrow' | 'standard' | 'wide' | 'full';
  /** The same choices for Focus mode, which has the whole window to itself. */
  focusWidth: 'narrow' | 'standard' | 'wide' | 'full';
  spellcheck: boolean;
  /** The Match case / Whole words / Each word toggles of the searches: set back to off each time a search starts, or kept (in this browser only). */
  searchOptions: 'reset' | 'remember';
  /** Remember (in this browser only) which headings were folded in each note. */
  /** Display mode only: the width of the reading column ('same' = follow Page width) and the progress line with "min left". */
  readingWidth: 'same' | 'narrow' | 'standard' | 'wide';
  /** The thin progress line along the top of the note, and (separately) the "42% · 3 min left" label in the corner. */
  readingProgress: boolean;
  readingTimeLeft: boolean;
  /** Offer the template chips on a new, empty note, and the list of them (managed in Settings > Templates). */
  templatesOn: boolean;
  templates: NoteTemplate[];
  rememberFolds: boolean;
  /** How many levels collapsible sections may be nested inside one another (1 to 10). */
  sectionMaxDepth: number;
  /** Opening a note you were reading before: offer to go back to where you were, do it straight away, or leave it. */
  resumeMode: 'ask' | 'always' | 'off';
  /** Only when you were away from the note for at least this many minutes. */
  resumeAwayMinutes: number;
  /** How a saved note opens: read-only Display mode, or straight in Edit mode. */
  openMode: 'display' | 'edit';
  /** Save an edited, already saved note by itself after this many seconds without typing (0 = never). New notes always wait for the first Save. */
  autosaveSeconds: 0 | 30 | 60 | 120 | 300;
  /** Ask before moving a note to the Trash. (Trash is recoverable, so this can be switched off.) */
  confirmTrash: boolean;
  /** Notes and folders that have been in the Trash for more than this many days are deleted for good when the app is opened (0 = never). */
  trashDays: number;
  /** A file over 95 MB cannot be stored as one piece. Ask each time whether to split it into parts, always split it, or never accept it. */
  bigFiles: 'ask' | 'split' | 'skip';
  /** Files up to this size (MB) are stored as one normal file; bigger ones are split into parts. */
  singleFileMb: number;
  /** Size of one piece, in MB, when a file over 95 MB is split. */
  partSizeMb: number;
  /** The most text one note may hold, in MB (characters; pictures and files are stored separately). */
  noteMaxMb: number;
  /** The voice recorder's quality to start with (a choice made in the recorder is for that one recording only). */
  recordQuality: RecQuality;
  /** While recording, keep a copy in this browser so a recording survives a closed tab or a crash (offered again next time). */
  recordBackup: boolean;
  /** Voice typing: the longest single take, in minutes (it stops and sends by itself when it gets there). */
  voiceTypeMinutes: number;
  /** Tidy up / Summarize / Bullet points: the most words one run may send (whole number, AI_WORDS_MIN to AI_WORDS_MAX). */
  aiMaxWords: number;
  /** Tidy up / Summarize / Bullet points: which AI model writes the result (one of AI_MODELS). */
  aiModel: string;
  /** How a picture (screenshot, photo) looks in a note: a one-line chip that opens on click, or the full picture. */
  imageView: 'chip' | 'card';
  /** Where the caption text of a picture sits under the picture (a caption can have its own choice). */
  captionAlign: 'left' | 'center' | 'right';
  /** Order of the notes in the note list (Recently saved / Recently opened keep their own order). */
  noteSort: 'title' | 'updated' | 'created' | 'size';
  /** The opposite of the usual direction (usual: A–Z, newest first, largest first). */
  noteSortReverse: boolean;
  /** "Recently opened / saved" show the notes of the last N days (the 10 newest are always kept). */
  recentDays: number;
  /** Browser cache: a note you opened stays saved in this browser (text and the pictures you saw) for N days after you last opened it. */
  cacheOpenedDays: number;
  /** Browser cache: a note saved within the last N days stays in this browser. */
  cacheSavedDays: number;
  /** Browser cache: most space (MB) the saved notes and pictures may use; the oldest go first. */
  cacheMaxMb: number;
  /** Browser cache: the biggest single picture (MB) that is saved; a bigger one loads from the cloud each time. Never more than half of the size limit. */
  cachePictureMb: number;

  // ----- PDF export (defaults for the export window; a single export can differ without changing these) -----
  /** Ask which details to include every time PDF is clicked. When off, the defaults below are used straight away. */
  pdfAsk: boolean;
  pdfId: boolean;
  pdfPath: boolean;
  pdfCreated: boolean;
  pdfUpdated: boolean;
  pdfExported: boolean;
  /** The suggested file name starts with the note ID. */
  pdfFileId: boolean;
  pdfPageNumbers: boolean;
  /** Printing from Android: the page margin is 0 so the print window's date and site address have nowhere to appear (no page numbers). */
  pdfAndroid: boolean;

  // ----- Layout -----
  sidebarWidth: 'narrow' | 'standard' | 'wide';
  listWidth: 'narrow' | 'standard' | 'wide';
  listDensity: 'comfortable' | 'compact';
  showSnippets: boolean;
  showNoteIds: boolean;
  /** The formatting toolbar: wraps onto as many lines as needed, or stays on one line that scrolls sideways. */
  toolbarLayout: 'wrap' | 'scroll';
  /** Dark themes: note text is a little dimmer (easier on the eyes); headings stay bright. */
  softText: boolean;
  showStatusBar: boolean;
  /** Whether the Backlinks panel under a note starts open. */
  backlinksOpen: boolean;
  /** The note list is folded away (a thin strip remains) to leave more room for writing. */
  listCollapsed: boolean;
  /** The folders pane is folded away (a thin strip remains), like the note list. */
  foldersCollapsed: boolean;

  // ----- Keyboard shortcuts -----
  shortcuts: Record<ShortcutId, string>;

  // ----- Security -----
  /** Sites whose players (YouTube, a cloud's video page …) may be embedded in notes. Each also covers its sub-sites. */
  embedSites: string[];
}

export const DEFAULT_SETTINGS: Settings = {
  editorFont: 'carlito',
  editorSize: 16,
  editorLeading: 'normal',
  editorLeadingCustom: 1.15,
  editorWidth: 'standard',
  focusWidth: 'wide',
  spellcheck: true,
  searchOptions: 'reset',
  readingWidth: 'same',
  readingProgress: true,
  readingTimeLeft: true,
  templatesOn: true,
  templates: DEFAULT_TEMPLATES.map((t) => ({ ...t })),
  rememberFolds: true,
  sectionMaxDepth: 5,
  resumeMode: 'ask',
  resumeAwayMinutes: 30,
  openMode: 'display',
  autosaveSeconds: 0,
  confirmTrash: true,
  trashDays: 30,
  bigFiles: 'ask',
  singleFileMb: 95,
  partSizeMb: 50,
  noteMaxMb: NOTE_MB_DEFAULT,
  recordQuality: DEFAULT_REC_QUALITY,
  recordBackup: false,
  voiceTypeMinutes: VOICE_TYPE_DEFAULT_MINUTES,
  aiMaxWords: AI_WORDS_DEFAULT,
  aiModel: AI_MODEL_DEFAULT,
  imageView: 'card',
  captionAlign: 'center',
  noteSort: 'title',
  noteSortReverse: false,
  recentDays: 14,
  cacheOpenedDays: 14,
  cacheSavedDays: 7,
  cacheMaxMb: 300,
  cachePictureMb: 25,
  pdfAsk: true,
  pdfId: false,
  pdfPath: false,
  pdfCreated: false,
  pdfUpdated: false,
  pdfExported: false,
  pdfFileId: false,
  pdfPageNumbers: true,
  pdfAndroid: false,

  sidebarWidth: 'standard',
  listWidth: 'standard',
  listDensity: 'comfortable',
  showSnippets: true,
  showNoteIds: true,
  toolbarLayout: 'wrap',
  softText: false,
  showStatusBar: true,
  backlinksOpen: true,
  listCollapsed: false,
  foldersCollapsed: false,

  shortcuts: { ...DEFAULT_SHORTCUTS },

  embedSites: [...DEFAULT_EMBED_SITES],
};

export const EDITOR_SIZES = [12, 13, 14, 15, 16, 17, 18, 20, 22] as const;
export const MIN_EDITOR_SIZE = 6;
export const MAX_EDITOR_SIZE = 96;
/** Ready-made "away for at least" choices, in minutes (anything else is a custom value). */
export const RESUME_AWAY_CHOICES = [1, 5, 10, 30, 60, 180, 1440] as const;
export const RECENT_DAY_CHOICES = [1, 3, 7, 14, 30] as const;
export const CACHE_MB_MAX = 999_999;
export const CACHE_PICTURE_MB_MAX = 100;
export const AUTOSAVE_CHOICES = [0, 30, 60, 120, 300] as const;

const oneOf = <T extends string | number>(v: unknown, allowed: readonly T[], fallback: T): T =>
  allowed.includes(v as T) ? (v as T) : fallback;
const mbOr = (v: unknown, fallback: number) => (typeof v === 'number' && Number.isInteger(v) && v >= MIN_MB && v <= MAX_MB ? v : fallback);
/** A line spacing from 0.5 to 5, kept to two decimals. */
const leadingOr = (v: unknown, fallback: number) => (typeof v === 'number' && Number.isFinite(v) && v >= 0.5 && v <= 5 ? Math.round(v * 100) / 100 : fallback);
const bool = (v: unknown, fallback: boolean) => (typeof v === 'boolean' ? v : fallback);

function sanitizeShortcuts(raw: unknown): Record<ShortcutId, string> {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const out = { ...DEFAULT_SHORTCUTS };
  const used = new Set<string>();
  for (const id of SHORTCUT_IDS) {
    let v: string = DEFAULT_SHORTCUTS[id];
    if (id in r) {
      if (r[id] === '') v = '';
      else {
        const n = normalizeShortcut(r[id]);
        if (n && !isReservedShortcut(n)) v = n;
      }
    }
    if (v && used.has(v)) v = ''; // two actions can never share a key
    if (v) used.add(v);
    out[id] = v;
  }
  return out;
}

/** Keeps only valid values; anything missing or wrong falls back to the default. */
export function sanitizeSettings(raw: unknown): Settings {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const d = DEFAULT_SETTINGS;
  return {
    editorFont: oneOf(typeof r.editorFont === 'string' ? (LEGACY_FONTS[r.editorFont] ?? r.editorFont) : r.editorFont, EDITOR_FONTS, d.editorFont),
    editorSize: typeof r.editorSize === 'number' && Number.isInteger(r.editorSize) && r.editorSize >= MIN_EDITOR_SIZE && r.editorSize <= MAX_EDITOR_SIZE ? r.editorSize : d.editorSize,
    editorLeading: oneOf(r.editorLeading, ['single', 'compact', 'normal', 'relaxed', 'custom'] as const, d.editorLeading),
    editorLeadingCustom: leadingOr(r.editorLeadingCustom, d.editorLeadingCustom),
    editorWidth: oneOf(r.editorWidth, ['narrow', 'standard', 'wide', 'full'] as const, d.editorWidth),
    partSizeMb: mbOr(r.partSizeMb, d.partSizeMb),
    noteMaxMb: typeof r.noteMaxMb === 'number' && Number.isInteger(r.noteMaxMb) && r.noteMaxMb >= NOTE_MB_MIN && r.noteMaxMb <= NOTE_MB_MAX ? r.noteMaxMb : d.noteMaxMb,
    singleFileMb: mbOr(r.singleFileMb, d.singleFileMb),
    bigFiles: oneOf(r.bigFiles, ['ask', 'split', 'skip'] as const, d.bigFiles),
    focusWidth: oneOf(r.focusWidth, ['narrow', 'standard', 'wide', 'full'] as const, d.focusWidth),
    spellcheck: bool(r.spellcheck, d.spellcheck),
    searchOptions: oneOf(r.searchOptions, ['reset', 'remember'] as const, d.searchOptions),
    readingWidth: oneOf(r.readingWidth, ['same', 'narrow', 'standard', 'wide'] as const, d.readingWidth),
    readingProgress: bool(r.readingProgress, d.readingProgress),
    // before this was its own setting, one switch covered both: keep what it was
    readingTimeLeft: bool(r.readingTimeLeft, 'readingTimeLeft' in r ? d.readingTimeLeft : bool(r.readingProgress, d.readingTimeLeft)),
    templatesOn: bool(r.templatesOn, d.templatesOn),
    templates: sanitizeTemplates(r.templates),
    rememberFolds: bool(r.rememberFolds, d.rememberFolds),
    sectionMaxDepth: typeof r.sectionMaxDepth === 'number' && Number.isInteger(r.sectionMaxDepth) && r.sectionMaxDepth >= 1 && r.sectionMaxDepth <= 10 ? r.sectionMaxDepth : d.sectionMaxDepth,
    resumeMode: oneOf(r.resumeMode, ['ask', 'always', 'off'] as const, d.resumeMode),
    resumeAwayMinutes: typeof r.resumeAwayMinutes === 'number' && Number.isInteger(r.resumeAwayMinutes) && r.resumeAwayMinutes >= 1 && r.resumeAwayMinutes <= 525600 ? r.resumeAwayMinutes : d.resumeAwayMinutes,
    openMode: oneOf(r.openMode, ['display', 'edit'] as const, d.openMode),
    autosaveSeconds: oneOf(r.autosaveSeconds, AUTOSAVE_CHOICES, d.autosaveSeconds),
    confirmTrash: bool(r.confirmTrash, d.confirmTrash),
    trashDays: typeof r.trashDays === 'number' && Number.isInteger(r.trashDays) && r.trashDays >= 0 && r.trashDays <= 3650 ? r.trashDays : d.trashDays,
    imageView: oneOf(r.imageView, ['chip', 'card'] as const, d.imageView),
    captionAlign: oneOf(r.captionAlign, ['left', 'center', 'right'] as const, d.captionAlign),
    recordQuality: cleanRecQuality(r.recordQuality) ?? d.recordQuality,
    recordBackup: bool(r.recordBackup, d.recordBackup),
    voiceTypeMinutes: typeof r.voiceTypeMinutes === 'number' && Number.isInteger(r.voiceTypeMinutes) && r.voiceTypeMinutes >= VOICE_TYPE_MIN_MINUTES && r.voiceTypeMinutes <= VOICE_TYPE_MAX_MINUTES ? r.voiceTypeMinutes : d.voiceTypeMinutes,
    aiModel: isAiModel(r.aiModel) ? r.aiModel : d.aiModel,
    aiMaxWords: typeof r.aiMaxWords === 'number' && Number.isInteger(r.aiMaxWords) && r.aiMaxWords >= AI_WORDS_MIN && r.aiMaxWords <= AI_WORDS_MAX ? r.aiMaxWords : d.aiMaxWords,
    noteSort: oneOf(r.noteSort, ['title', 'updated', 'created', 'size'] as const, d.noteSort),
    noteSortReverse: bool(r.noteSortReverse, d.noteSortReverse),
    pdfAsk: bool(r.pdfAsk, d.pdfAsk),
    pdfId: bool(r.pdfId, d.pdfId),
    pdfPath: bool(r.pdfPath, d.pdfPath),
    pdfCreated: bool(r.pdfCreated, d.pdfCreated),
    pdfUpdated: bool(r.pdfUpdated, d.pdfUpdated),
    pdfExported: bool(r.pdfExported, d.pdfExported),
    pdfFileId: bool(r.pdfFileId, d.pdfFileId),
    pdfPageNumbers: bool(r.pdfPageNumbers, d.pdfPageNumbers),
    pdfAndroid: bool(r.pdfAndroid, d.pdfAndroid),
    recentDays: typeof r.recentDays === 'number' && Number.isInteger(r.recentDays) && r.recentDays >= 1 && r.recentDays <= 365 ? r.recentDays : d.recentDays,
    cacheOpenedDays: typeof r.cacheOpenedDays === 'number' && Number.isInteger(r.cacheOpenedDays) && r.cacheOpenedDays >= 1 && r.cacheOpenedDays <= 365 ? r.cacheOpenedDays : d.cacheOpenedDays,
    cacheSavedDays: typeof r.cacheSavedDays === 'number' && Number.isInteger(r.cacheSavedDays) && r.cacheSavedDays >= 1 && r.cacheSavedDays <= 365 ? r.cacheSavedDays : d.cacheSavedDays,
    cacheMaxMb: typeof r.cacheMaxMb === 'number' && Number.isInteger(r.cacheMaxMb) && r.cacheMaxMb >= 1 && r.cacheMaxMb <= CACHE_MB_MAX ? r.cacheMaxMb : d.cacheMaxMb,
    cachePictureMb: typeof r.cachePictureMb === 'number' && Number.isInteger(r.cachePictureMb) && r.cachePictureMb >= 1 && r.cachePictureMb <= CACHE_PICTURE_MB_MAX ? r.cachePictureMb : d.cachePictureMb,

    sidebarWidth: oneOf(r.sidebarWidth, ['narrow', 'standard', 'wide'] as const, d.sidebarWidth),
    listWidth: oneOf(r.listWidth, ['narrow', 'standard', 'wide'] as const, d.listWidth),
    listDensity: oneOf(r.listDensity, ['comfortable', 'compact'] as const, d.listDensity),
    showSnippets: bool(r.showSnippets, d.showSnippets),
    showNoteIds: bool(r.showNoteIds, d.showNoteIds),
    toolbarLayout: oneOf(r.toolbarLayout, ['wrap', 'scroll'] as const, d.toolbarLayout),
    softText: bool(r.softText, d.softText),
    showStatusBar: bool(r.showStatusBar, d.showStatusBar),
    backlinksOpen: bool(r.backlinksOpen, d.backlinksOpen),
    listCollapsed: bool(r.listCollapsed, d.listCollapsed),
    foldersCollapsed: bool(r.foldersCollapsed, d.foldersCollapsed),

    shortcuts: sanitizeShortcuts(r.shortcuts),

    embedSites: sanitizeSites(r.embedSites),
  };
}
