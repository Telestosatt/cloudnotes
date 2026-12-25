import { DEFAULT_HL } from '../shared/highlight';
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { Backlinks, EditorToolbar, TocPopover } from './editor-ui';
import { DEFAULT_FORMAT, type LinkNote, type NoteRef } from './editing';
import { applyUpdate, installApp, onUpdateReady, useCanInstall } from './pwa';
import { RichEditor, type DocHeading, type RichEditorHandle, type RichState } from './rich-editor';
import { canonicalMarkdown, type BookmarkEntry } from './richtext';
import { AppLockIcon, ChevronLeftIcon, EmptyClockIcon, EmptyNotesIcon, EmptySearchIcon, EmptyStarIcon, EyeIcon, FolderIcon, PencilIcon, PowerIcon, RefreshIcon, TextSizeIcon } from './icons';
import { TrashDetail, TrashList, useTrash } from './trash-view';
import { textStats, type ParaAlign } from './markdown';
import { getMediaLimits, loadMediaLimits, mediaStore } from './media';
import { SpeedMeter, progressPercent, sendingText, type UploadView } from './upload-progress';
import { mediaEntriesIn, planMediaNames, renameMediaInBody, effectivePartMb, effectiveSingleMb, maxMediaBytes, formatBytes, mediaKind, mediaFilesIn, newVoiceName, uniqueMediaName } from '../shared/media';
import { useVoiceRecorder } from './recorder';
import { RecorderPanel, RecoveryBanner } from './recorder-ui';
import { appLock, lockInfo, useAppLock, useAutoLock } from './app-lock';
import { AppLockScreen } from './lock-screen';
import { comboFromEvent, formatShortcut, getSettings, loadServerSettings, SHORTCUT_IDS, updateSettings, useSettings, type Settings, type ShortcutId } from './settings';
import { extractLinkIds, type InternalTarget } from '../shared/links';
import { folderStats } from '../shared/folder-size';
import { setFolderCardSource } from './folder-card';
import { setNoteCardSource } from './note-card';
import { NoteInfoButton, picturesText, picturesUpdated, type CloudResult } from './note-info-panel';
import { setStorageSource } from './storage-source';
import { CommandPalette, type PaletteAction } from './command-palette';
import { SyncChip } from './sync-status';
import { Tour, markTourSeen, tourCanRun, tourSeen } from './tour';
import { NO_FILTERS, applyFilters, differs, type SearchFilters } from '../shared/search-filters';
import { clearRecentSearches, readRecentSearches, rememberSearch } from './recent-searches';
import { templateTitle, type NoteTemplate } from '../shared/note-templates';
import { ReadingProgress } from './reading-progress';
import { findTerms, NO_SEARCH_OPTS, searchNotes, type MatchOpts, type SearchHit, type SearchOpts } from '../shared/search';
import { optsText, SearchToggles } from './search-toggles';
import { ListFilterRow, SortMenu } from './list-search-bar';
import { clearSearchOpts, useSearchOpts } from './search-opts';
import { useSearchIndex } from './use-search-index';
import { indexControl } from './index-control';
import { profileKey, wipeIndex } from './note-index';
import type { Place } from './reading-place';
import { pruneMemory, readMemory, setMemoryScope, wipeMemory, writeMemory } from './note-memory';
import { noteCache, wipeNoteCache } from './note-cache';
import { parseMediaUrl, pictureCache } from './picture-cache';
import { printNote } from './print-note';
import { transcribeJobs, type Job } from './transcribe-jobs';
import { TranscribeDialog } from './transcribe-ui';
import { useVoiceTyping } from './voice-typing';
import { VoiceTypingBar } from './voice-typing-ui';
import { RewriteBar } from './rewrite-ui';
import { useRewrite } from './rewrite';
import { REWRITE_LABELS, type RewriteMode } from '../shared/rewrite';
import type { AudioTranscribeHooks } from './rt-extensions';
import { api, ApiError, UploadCancelledError, bundleGuess, type IndexNote, type NoteFull, type NoteSummary, type WebDavStatus } from './api';
import { SettingsModal, type SettingsTabId } from './settings-tabs/modal';
import { ShortcutsSheet } from './settings-tabs/shortcuts-tab';
import { ago } from './settings-tabs/storage-tabs';
import { PasswordInput, SORT_ORDER_LABELS, lastOf } from './ui-common';
import { THEMES, ThemeId, applyTheme, initialTheme } from './theme';
import { fmtDateTime, fmtDay, mergeIndex, parentOf, remap, snippetOf, type ListView } from './list-utils';
import { FolderRows, FoldersFlyout, RootRow, StarIcon, useFolderTree } from './folder-nav';
import { GlobalSearch, HitLines } from './global-search';
import { loggedFetch } from './app-log';
import { MoveDialog, NameDialog, PdfChoice, PdfExportDialog, pdfDefaults } from './dialogs';
import { readFmtDesk, writeFmtDesk, useCompactScreen, type FmtDesk } from './fmt-toolbar-state';

type AuthState = 'checking' | 'signed_out' | 'signed_in' | 'unreachable';

// ---------------------------------------------------------------------------
// Workspace: folder tree | note list | note editor
// ---------------------------------------------------------------------------
/** What the "Check for changes" command says in a notice (the Note info row has its own wording). "kept" shows the "changed somewhere else" notice instead. */
const CLOUD_NOTICE: Record<Exclude<CloudResult, `pictures:${number}`>, Notice | null> = {
  updated: { kind: 'ok', text: 'Updated from the cloud.' },
  same: { kind: 'ok', text: 'Already up to date.' },
  kept: null,
  busy: null, // the reason differs (see BUSY_NOTICE)
  offline: { kind: 'err', text: 'You are offline. Try again when the connection is back.' },
  error: { kind: 'err', text: 'The cloud could not be reached. Try again in a moment.' },
};

/** Why Check for changes did nothing: a Save is running, or the note is in Edit mode. */
const BUSY_NOTICE: Record<'saving' | 'editing', Notice> = {
  saving: { kind: 'err', text: 'A save is running. Check for changes when it is done.' },
  editing: { kind: 'err', text: 'Switch to Display mode to check for changes.' },
};

interface Notice {
  kind: 'ok' | 'err';
  text: string;
  action?: { label: string; run: () => void };
  /** Milliseconds before a notice that has a button goes away by itself (an Undo toast). Without it the notice stays. */
  ttl?: number;
  /** Shows a ✕ even for an ok notice (it stays until used or closed). */
  dismissible?: boolean;
}
type TitleAlign = 'left' | 'center' | 'right';
interface EditorState {
  note: NoteFull;
  title: string;
  body: string;
  starred: boolean;
  /** Where the title sits (saved with the note). */
  titleAlign: TitleAlign;
  /** Saved notes open read-only. Unlocking is for this session only and never written to the cloud. */
  readLock?: boolean;
  /** A brand-new note that exists only in this browser until its first Save (no ID, nothing on WebDAV). */
  draft?: boolean;
  draftKey?: string;
}
type SaveState = 'idle' | 'saving' | 'error';
type Dialog =
  | { kind: 'newFolder'; parent: string }
  | { kind: 'newFolderName' }
  | { kind: 'newFolderWhere'; name: string }
  | { kind: 'renameFolder'; path: string }
  | { kind: 'moveFolder'; path: string }
  | { kind: 'moveNote' }
  | { kind: 'newNote' }
  | { kind: 'shortcuts' };
/** Which list (Folders, Favorites, Recently saved, Recently opened, All notes) and which folder were open: kept on this device so a reload comes back to the same place. */
const LAST_PLACE_KEY = 'cn-last-place';
const REMEMBERED_VIEWS: ListView[] = ['folder', 'favorites', 'saved', 'opened', 'all'];
function lastPlace(scope: string): { view: ListView; folder: string } {
  try {
    // kept per cloud storage: a folder of one storage may not exist in another
    const all = JSON.parse(localStorage.getItem(LAST_PLACE_KEY) ?? 'null') as Record<string, { view?: unknown; folder?: unknown }> | null;
    const v = all && typeof all === 'object' && scope ? all[scope] : undefined;
    const view = REMEMBERED_VIEWS.find((x) => x === v?.view) ?? 'folder';
    const folder = typeof v?.folder === 'string' && !v.folder.split('/').includes('..') ? v.folder : '';
    return { view, folder };
  } catch {
    return { view: 'folder', folder: '' };
  }
}
const VIEW_TITLES: Record<Exclude<ListView, 'folder'>, string> = {
  favorites: 'Favorites',
  saved: 'Recently saved',
  opened: 'Recently opened',
  all: 'All notes',
  trash: 'Trash',
};
const RECENT_LIMIT = 30;
/** The newest notes that stay in "Recently opened / saved" whatever the day limit says. */
const RECENT_KEEP = 10;
const fromNote = (note: NoteFull): EditorState => ({
  note,
  title: note.title,
  body: note.body,
  starred: note.starred,
  titleAlign: note.titleAlign ?? 'left',
  readLock: getSettings().openMode === 'display',
});
const newDraft = (folder: string): EditorState => ({
  note: { id: '', title: '', folder, created: '', updated: '', starred: false, body: '' },
  title: '',
  body: '',
  starred: false,
  titleAlign: 'left',
  draft: true,
  draftKey: Math.random().toString(36).slice(2),
});

interface WorkspaceProps {
  status: WebDavStatus;
  drawerOpen: boolean;
  onCloseDrawer: () => void;
  onRecheck: () => void;
  onUnauthorized: () => void;
  /** Lets the app shell guard logout, storage changes and similar exits while the open note has unsaved edits. `label` names the note. */
  onDirtyChange: (dirty: boolean, label: string) => void;
  /** Opens the app-level Settings popup (owned by the App shell, not this component), on a given tab if one is named. */
  onOpenSettings: (tab?: SettingsTabId) => void;
}

function Workspace({ status, drawerOpen, onCloseDrawer, onRecheck, onUnauthorized, onDirtyChange, onOpenSettings }: WorkspaceProps) {
  const rootLabel = status.rootLabel?.trim() || lastOf(status.baseFolder ?? '') || 'Notes';

  const [notice, setNotice] = useState<Notice | null>(null);
  const [folder, setFolder] = useState(() => lastPlace(profileKey(status)).folder);
  const [view, setView] = useState<ListView>(() => lastPlace(profileKey(status)).view);
  const [starBusy, setStarBusy] = useState(false);
  const [globalOpen, setGlobalOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  useEffect(() => {
    const on = () => setPaletteOpen(true); // the top bar's Commands button
    window.addEventListener('cn-open-palette', on);
    return () => window.removeEventListener('cn-open-palette', on);
  }, []);
  // The folders pane's own hamburger popup — purely a UI toggle, not app state, so it stays local.
  const [flyoutOpen, setFlyoutOpen] = useState(false);
  const flyoutWrapRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!flyoutOpen) return;
    const onDown = (e: MouseEvent) => {
      if (flyoutWrapRef.current && !flyoutWrapRef.current.contains(e.target as Node)) setFlyoutOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setFlyoutOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [flyoutOpen]);
  const [pdfOpen, setPdfOpen] = useState(false);
  // Find in the open note: the words to highlight and where we are among the matches.
  const [find, setFind] = useState({ open: false, text: '', count: 0, current: 0, focus: 0 });
  const [findOpts, setFindOpts, resetFindOpts] = useSearchOpts(useSettings().searchOptions === 'remember');
  const closeFind = () => {
    setFind((f) => ({ ...f, open: false }));
    resetFindOpts();
  };
  const findInputRef = useRef<HTMLInputElement>(null);
  /** `text` comes from a list search, which finds notes with all the words: each word is marked on its own. */
  const openFind = (text?: string, searchOpts?: SearchOpts) => {
    setFind((f) => ({ ...f, open: true, ...(text === undefined ? {} : { text }), focus: f.focus + 1 }));
    if (text !== undefined) setFindOpts(searchOpts ?? { ...NO_SEARCH_OPTS, eachWord: true });
  };
  const [recentEntries, setRecentEntries] = useState<{ id: string; at: number }[]>([]);
  setMemoryScope(profileKey(status)); // what is remembered about a note belongs to the cloud storage it is in (IDs repeat between storages)
  const sidx = useSearchIndex(status, onUnauthorized);
  // Every note of the workspace as the list shows it (Favorites, Recently saved, All notes), taken from the saved index.
  const allNotes = useMemo(() => {
    const out: Record<string, NoteSummary> = {};
    for (const r of sidx.records) out[r.id] = { id: r.id, title: r.title, folder: r.folder, created: r.created, updated: r.updated, starred: r.starred, snippet: r.text.slice(0, 140) };
    return out;
  }, [sidx.records]);
  const recById = useMemo(() => new Map(sidx.records.map((r) => [r.id, r])), [sidx.records]);
  const allState: 'loading' | 'ready' = sidx.status.hydrated && (sidx.records.length > 0 || sidx.status.phase !== 'syncing') ? 'ready' : 'loading';
  const [notes, setNotes] = useState<NoteSummary[]>([]);
  const [truncated, setTruncated] = useState(false);
  const [notesLoading, setNotesLoading] = useState(false);
  const [filter, setFilter] = useState('');
  const [editor, setEditor] = useState<EditorState | null>(null);
  const [saveState, setSaveState] = useState<SaveState>('idle');
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [mobileView, setMobileView] = useState<'list' | 'editor'>('list');
  /** Small screens: the formatting toolbar is folded away until asked for (the Aa button); it starts folded on every screen size in Display mode. */
  const [fmtOpen, setFmtOpen] = useState(false);
  /** Big screens: the Aa button folds and opens the toolbar, and each mode (Display / Edit) remembers the last choice on this device. */
  const [fmtDesk, setFmtDesk] = useState<FmtDesk>(readFmtDesk);
  const compact = useCompactScreen();
  const [busy, setBusy] = useState(false);
  const [focusTitle, setFocusTitle] = useState(0);
  const [opening, setOpening] = useState<string | null>(null); // id of the note being loaded
  const [titleError, setTitleError] = useState<string | null>(null);
  const titleRef = useRef<HTMLInputElement>(null);
  const listReq = useRef(0);
  const openReq = useRef(0);

  // ---- editor tools (formatting, links, lock, TOC, focus) ----
  const rt = useRef<RichEditorHandle>(null);
  const [tocOpen, setTocOpen] = useState(false);
  const [focusMode, setFocusMode] = useState(false);
  const [backlinksOpen, setBacklinksOpen] = useState(() => getSettings().backlinksOpen);
  const [rtState, setRtState] = useState<RichState>({ format: DEFAULT_FORMAT, canUndo: false, canRedo: false, inTable: false, callout: null, checklist: null, sectionDepth: 0, section: -1, selection: null, painter: false, highlighter: 'off', hlColor: DEFAULT_HL });
  const [headings, setHeadings] = useState<DocHeading[]>([]);
  const [bookmarks, setBookmarks] = useState<BookmarkEntry[]>([]);
  const [historyEpoch, setHistoryEpoch] = useState(0);
  /** The new note whose template choice was settled (a template picked, or Blank): the choice is not offered again for it. */
  const [templateDone, setTemplateDone] = useState('');
  /** Where >>> links and the backlinks panel took you from: popped by the Back control. Not persisted; cleared on reload. */
  const navBack = useRef<{ id: string; pos: number }[]>([]);
  const [canGoBack, setCanGoBack] = useState(false);
  const [noteIndex, setNoteIndex] = useState<Record<string, IndexNote>>({});
  const [linkGraph, setLinkGraph] = useState<Record<string, string[]>>({});
  const [graphLoaded, setGraphLoaded] = useState(false);
  const [crawling, setCrawling] = useState(false);
  const [crawlDone, setCrawlDone] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [scanLeft, setScanLeft] = useState(0);
  const [scanFailed, setScanFailed] = useState(false);
  const tocWrapRef = useRef<HTMLDivElement>(null);
  const crawlToken = useRef(0);
  const crawlOk = useRef(false);
  const scanBusy = useRef(false);
  const autoScanned = useRef(false);

  const fail = useCallback(
    (e: unknown, fallback: string) => {
      if (e instanceof ApiError && e.status === 401) {
        onUnauthorized();
        return;
      }
      setNotice({ kind: 'err', text: e instanceof Error ? e.message : fallback });
    },
    [onUnauthorized],
  );
  // Voice recorder: the recording stays in the browser (media store) and is uploaded by the next Save.
  const { recordQuality: recQuality, recordBackup } = useSettings();
  const voice = useVoiceRecorder(
    (blob, ext, name) => {
      const file = newVoiceName(ext);
      mediaStore.add(file, blob);
      rt.current?.insertMedia([file], undefined, { [file]: name }); // the name becomes the caption (and, on Save, the file name)
    },
    (text) => setNotice({ kind: 'err', text }),
    recQuality,
    () => editorRef.current?.title || editorRef.current?.note.title || '',
    recordBackup,
  );
  /** Files picked, dropped or pasted: they are kept in this browser and uploaded by the next Save, like recordings. */
  const attachRef = useRef<(files: File[], at?: number) => void>(() => undefined);
  const ft = useFolderTree(useCallback((e: unknown) => fail(e, 'Could not load folders.'), [fail]));
  const trash = useTrash({ fail, notify: (kind, text) => setNotice({ kind, text }), onChanged: () => void refreshAll() });

  const settings = useSettings();
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const sc = settings.shortcuts;
  useEffect(() => setBacklinksOpen(settings.backlinksOpen), [settings.backlinksOpen]);
  const isDraft = !!editor?.draft;
  // Real edits (for a draft: anything typed). Discarding these would lose work, so they trigger prompts.
  // Recordings that are in the note but not uploaded yet count as an edit too (Save uploads them).
  useSyncExternalStore(mediaStore.subscribe, mediaStore.getVersion);
  const mediaPending = editor ? mediaStore.pendingFor(editor.body).length : 0;
  attachRef.current = (files, at) => {
    if (!editor || !canFormatRef.current) return;
    const taken = new Set(mediaFilesIn(editor.body));
    const cfg = settingsRef.current;
    const lim = getMediaLimits();
    const singleMb = effectiveSingleMb(cfg.singleFileMb, lim);
    const single = singleMb * 1024 * 1024;
    const added: string[] = [];
    const skipped: string[] = [];
    for (const f of files) {
      if (f.size === 0) skipped.push(`${f.name || 'a file'} (empty)`);
      else if (f.size > maxMediaBytes(cfg.partSizeMb, cfg.singleFileMb, lim))
        skipped.push(`${f.name || 'a file'} (${formatBytes(f.size)}; the limit is ${formatBytes(maxMediaBytes(cfg.partSizeMb, cfg.singleFileMb, lim))} with ${effectivePartMb(cfg.partSizeMb, cfg.singleFileMb, lim)} MB parts, see Settings)`);
      else if (f.size > single && cfg.bigFiles === 'skip')
        skipped.push(`${f.name || 'a file'} (${formatBytes(f.size)}; files over ${singleMb} MB are switched off in Settings)`);
      else if (
        f.size > single &&
        cfg.bigFiles === 'ask' &&
        !window.confirm(
          `"${f.name || 'This file'}" is ${formatBytes(f.size)}.\n\nFiles over ${singleMb} MB are not stored as one piece. Split it into numbered parts? Your note will still show one file, and it is joined again when you play or download it.\n\nOK = split into parts\nCancel = do not add it`,
        )
      )
        skipped.push(`${f.name || 'a file'} (${formatBytes(f.size)}; not split)`);
      else {
        const name = uniqueMediaName(f.name, taken, f.type);
        taken.add(name);
        mediaStore.add(name, f);
        added.push(name);
      }
    }
    if (added.length) rt.current?.insertMedia(added, at);
    if (skipped.length) setNotice({ kind: 'err', text: `Not added: ${skipped.join(', ')}.` });
  };
  // Files uploaded over a same-name file of the saved note whose note save is still due. Kept as state too, so Save stays available
  // when that save failed (the text alone would then look unchanged).
  const [replacedState, setReplacedState] = useState<{ id: string; files: string[] } | null>(null);
  const replacedMedia = useRef<{ id: string; files: string[] } | null>(null);
  const setReplaced = (v: { id: string; files: string[] } | null) => {
    replacedMedia.current = v;
    setReplacedState(v);
  };
  const edited =
    !!editor &&
    (editor.title !== editor.note.title || editor.body !== editor.note.body || editor.starred !== editor.note.starred || editor.titleAlign !== (editor.note.titleAlign ?? 'left') || mediaPending > 0 || (replacedState?.id === editor.note.id && replacedState.files.length > 0));
  // Anything that still needs a Save. While true, Move and Trash are disabled.
  const unsaved = isDraft || edited;
  const locked = !!editor && !editor.draft && !!editor.readLock;
  const fmtShown = compact ? fmtOpen : locked ? fmtDesk.display : fmtDesk.edit;
  const toggleFmt = () => {
    if (compact) setFmtOpen((o) => !o);
    else setFmtDesk((d) => writeFmtDesk(locked ? { ...d, display: !d.display } : { ...d, edit: !d.edit }));
  };
  // Check for changes needs a calm note: not while a Save is running, and not in Edit mode (text may be half typed; Display mode is where it is safe).
  const checkBlock: 'saving' | 'editing' | null = saveState === 'saving' ? 'saving' : editor && !editor.draft && !locked ? 'editing' : null;
  const readOnly = locked || !!opening;
  const canFormat = !readOnly;
  const canFormatRef = useRef(canFormat);
  canFormatRef.current = canFormat;
  const editorKey = editor ? (editor.draftKey ?? editor.note.id) : '';
  const hasEditor = !!editor;
  // ---- "You were here …": offered when a saved note opens again after you were away from it for a while ----
  const [resume, setResume] = useState<{ place: Place; left: number } | null>(null);
  // a note opens at its top (the scroll area is shared by all notes, so it would otherwise keep the last note's offset)
  useLayoutEffect(() => {
    const sc = document.querySelector('.editor-scroll');
    if (sc) sc.scrollTop = 0;
  }, [editorKey]);
  const resumeFor = useRef('');
  useEffect(() => {
    if (!editorKey || !editor || editor.draft || opening) {
      if (!editorKey) resumeFor.current = '';
      return;
    }
    if (resumeFor.current === editorKey) return; // once per opening of a note (not again after Save or a restored version)
    resumeFor.current = editorKey;
    setResume(null);
    const st = settingsRef.current;
    const mem = readMemory(editorKey);
    if (st.resumeMode === 'off' || mem?.pos === undefined || !mem.left) return;
    if (Date.now() - mem.left < st.resumeAwayMinutes * 60_000) return;
    const place: Place = { pos: mem.pos, head: mem.head };
    if (st.resumeMode === 'always') {
      const go = (tries: number) => {
        if (rt.current) rt.current.goToPlace(place);
        else if (tries > 0) setTimeout(() => go(tries - 1), 150);
      };
      setTimeout(() => go(3), 0);
    } else setResume({ place, left: mem.left });
  }, [editorKey, editor, opening]);
  useEffect(() => {
    if (!resume) return;
    const hide = setTimeout(() => setResume(null), 12_000);
    const sc = document.querySelector('.editor-scroll');
    let armed = false;
    const arm = setTimeout(() => (armed = true), 1000);
    const onScroll = () => armed && setResume(null);
    sc?.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      clearTimeout(hide);
      clearTimeout(arm);
      sc?.removeEventListener('scroll', onScroll);
    };
  }, [resume]);
  const findWords = find.open ? find.text : '';
  // Highlights the words in the open note (also after another note opens or the editor reloads) and jumps to the first match.
  useEffect(() => {
    if (!hasEditor) return;
    const t = window.setTimeout(() => {
      const r = rt.current?.find(findTerms(findWords, findOpts.eachWord, findOpts.matchCase), { matchCase: findOpts.matchCase, wholeWords: findOpts.wholeWords });
      setFind((f) => (r && (f.count !== r.count || f.current !== r.current) ? { ...f, count: r.count, current: r.current } : f));
    }, 60);
    return () => window.clearTimeout(t);
  }, [findWords, findOpts.matchCase, findOpts.wholeWords, findOpts.eachWord, editorKey, historyEpoch, hasEditor]);
  useEffect(() => {
    if (find.focus > 0) {
      findInputRef.current?.focus();
      findInputRef.current?.select();
    }
  }, [find.focus]);
  /** The PDF button: asks what to include (unless Settings say to skip the window), then exports. */
  function startPdf() {
    if (!editorRef.current) return;
    rt.current?.flush();
    if (settingsRef.current.pdfAsk) setPdfOpen(true);
    else exportPdf(pdfDefaults(settingsRef.current));
  }
  /** Lays the open note out as a clean A4 page and opens the print dialog ("Save as PDF"). */
  function exportPdf(choice: PdfChoice) {
    const cur = editorRef.current;
    if (!cur) return;
    setPdfOpen(false);
    void printNote({
      ...choice,
      html: rt.current?.getHtml() ?? '',
      title: cur.title,
      titleAlign: cur.titleAlign,
      id: cur.draft ? '' : cur.note.id,
      path: [rootLabel, ...cur.note.folder.split('/').filter(Boolean)].join(' / '),
      created: cur.note.created,
      updated: cur.note.updated,
      captionAlign: settingsRef.current.captionAlign,
      mediaSrc: (file) => mediaStore.urlFor(file) ?? (cur.draft ? '' : (pictureCache.urlFor(cur.note.id, file) ?? api.mediaUrl(cur.note.folder, cur.note.id, file, false, cur.note.bundle, cur.note.updated))),
    }).catch(() => setNotice({ kind: 'err', text: 'Could not prepare the PDF.' }));
  }
  const stepFind = (dir: 1 | -1) => {
    const r = rt.current?.findStep(dir);
    if (r) setFind((f) => ({ ...f, count: r.count, current: r.current }));
  };

  // ---- notes list ----
  const loadNotes = useCallback(
    async (path: string, quiet = false): Promise<boolean> => {
      const req = ++listReq.current;
      setNotesLoading(true);
      try {
        const res = await api.listNotes(path, { light: true });
        if (req !== listReq.current) return true;
        setNotes(res.notes);
        setTruncated(res.truncated);
        setNoteIndex((prev) => {
          const next = { ...prev };
          for (const n of res.notes) next[n.id] = { id: n.id, title: n.title, folder: n.folder };
          return next;
        });
        return true;
      } catch (e) {
        if (req !== listReq.current) return true;
        setNotes([]);
        if (!quiet) fail(e, 'Could not load notes.');
        return false;
      } finally {
        if (req === listReq.current) setNotesLoading(false);
      }
    },
    [fail],
  );

  useEffect(() => {
    void ft.load('');
    // back to the folder that was open before the reload; one that is gone falls back to the top folder
    const back = folder;
    void loadNotes(back, back !== '').then((ok) => {
      if (ok) {
        if (back) void ft.reveal(back);
        return;
      }
      setFolder('');
      void loadNotes('');
    });
    void loadServerSettings();
    // old Trash items go for good (the server applies the Trash setting)
    void api.purgeTrash().catch(() => undefined);
    void loadMediaLimits();
    api
      .getRecent()
      .then((r) => setRecentEntries(r.entries ?? r.ids.map((id) => ({ id, at: 0 }))))
      .catch(() => undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    try {
      const scope = profileKey(status);
      const raw = JSON.parse(localStorage.getItem(LAST_PLACE_KEY) ?? 'null') as Record<string, unknown> | null;
      const all = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
      localStorage.setItem(LAST_PLACE_KEY, JSON.stringify({ ...all, [scope]: { view, folder } }));
    } catch {
      /* storage unavailable: the app just starts in the top folder next time */
    }
  }, [view, folder]);

  useEffect(() => {
    if (!notice || (notice.action && !notice.ttl)) return; // a notice with a button stays until it is used or dismissed (unless it has a ttl)
    const t = window.setTimeout(() => setNotice(null), notice.ttl ?? (notice.kind === 'ok' ? 2500 : 9000));
    return () => window.clearTimeout(t);
  }, [notice]);

  useEffect(() => {
    if (focusTitle > 0) {
      titleRef.current?.focus();
      titleRef.current?.select();
    }
  }, [focusTitle]);

  useEffect(() => {
    if (view === 'trash' && trash.selected) setMobileView('editor');
  }, [view, trash.selected]);

  /** Asks before unsaved work in the editor is thrown away. `action` says what the user is about to do. */
  const confirmDiscard = (action = 'Continue') =>
    (!edited && !voice.hasAudio && !rt.current?.hasPending()) ||
    window.confirm(
      !edited && voice.hasAudio
        ? `A voice recording is not in the note yet (still recording, or waiting for review).\n\n${action} and discard it?`
        : isDraft
          ? `This new note has not been saved yet.\n\n${action} and discard it?`
          : `You have unsaved changes in "${editor?.note.title || 'this note'}".\n\n${action} and discard them?`,
    );

  function selectView(v: Exclude<ListView, 'folder'>) {
    // The Trash view replaces the editor on screen: write out any typing the editor is still holding back first.
    if (v === 'trash') rt.current?.flush();
    setView(v);
    setFilter('');
    setMobileView('list');
    onCloseDrawer();
    if (v === 'trash') {
      setMobileView('list');
      void trash.reload();
    }
  }

  function selectFolder(path: string) {
    setView('folder');
    setFolder(path);
    setFilter('');
    setMobileView('list');
    onCloseDrawer();
    void loadNotes(path);
  }

  async function refreshAll() {
    ft.reset();
    await ft.load('');
    await ft.reveal(folder);
    void loadNotes(folder);
    void loadAll();
  }

  // ---- note open / create / save ----
  /** Puts a note at the top of "Recently opened" right away and tells the server in the background. */
  function rememberOpened(id: string) {
    setRecentEntries((e) => [{ id, at: Date.now() }, ...e.filter((x) => x.id !== id)].slice(0, 30));
    api.markOpened(id).catch(() => undefined);
  }

  /** When this device last compared a note with the cloud copy (the "Cloud copy" row in Note info). Kept for this session only. */
  const [checkedAt, setCheckedAt] = useState<Record<string, number>>({});
  const markChecked = (id: string) => setCheckedAt((c) => ({ ...c, [id]: Date.now() }));

  /**
   * The cloud copy of a note was read. A note that is on screen is swapped for it only if it changed and nothing was typed meanwhile;
   * with typed text the note stays and the "changed somewhere else" notice appears instead.
   */
  function applyCloudCopy(shown: NoteFull, fresh: NoteFull): 'same' | 'updated' | 'kept' {
    if (fresh.updated === shown.updated && fresh.title === shown.title && fresh.body === shown.body) return 'same';
    const cur = editorRef.current;
    if (!cur || cur.note.id !== shown.id) return 'same';
    const untouched = cur.title === shown.title && cur.body === shown.body && cur.starred === shown.starred && cur.titleAlign === (shown.titleAlign ?? 'left') && mediaStore.pendingFor(cur.body).length === 0;
    if (untouched) {
      mediaStore.dropUploaded(); // the cloud's files win over the copies this tab kept after its own uploads
      setEditor((prev) => (prev && prev.note.id === shown.id ? { ...fromNote(fresh), readLock: prev.readLock } : prev));
      setHistoryEpoch((n) => n + 1);
      return 'updated';
    }
    setNotice({ kind: 'err', text: 'This note was changed somewhere else while you were editing. Reload it before saving.', action: { label: 'Reload note', run: () => void reloadActive() } });
    return 'kept';
  }

  /**
   * The cloud copy of a note is newer than the one shown: the saved pictures of that note are compared with the cloud's files (size and
   * time), and only those that changed are downloaded again, so a file replaced under its old name shows its new picture.
   */
  async function refreshReplacedPictures(shown: NoteFull, fresh: NoteFull, always = false): Promise<number> {
    if (!always && fresh.updated === shown.updated) return 0;
    return pictureCache.refreshChanged(fresh.id, fresh.folder, fresh.bundle, fresh.updated);
  }

  /** After a note was shown from the saved copy: read the real one and swap it in only if it changed and nothing was typed meanwhile. */
  async function refreshFromCloud(s: NoteSummary, shown: NoteFull) {
    try {
      const r = await api.getNote(s.folder, s.id, shown.bundle ?? bundleGuess(s.id, s.title));
      void noteCache.put(r.note, { opened: true });
      sidx.upsert(r.note);
      markChecked(s.id);
      await refreshReplacedPictures(shown, r.note);
      applyCloudCopy(shown, r.note);
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) return onUnauthorized();
      if (e instanceof ApiError && e.status === 404) {
        void noteCache.remove(s.id);
        setEditor((cur) => (cur && cur.note.id === s.id && !cur.draft ? null : cur));
        fail(e, 'Could not open the note.');
        void loadNotes(folder);
        return;
      }
      setNotice({ kind: 'err', text: 'Showing the copy saved in this browser: the cloud storage could not be reached.' });
    }
  }

  /** "Check for changes" (Note info and the command palette): read the cloud copy of the open note now. */
  async function checkNow(): Promise<CloudResult> {
    const cur = editorRef.current;
    if (!cur || cur.draft) return 'error';
    if (checkBlock) return 'busy';
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return 'offline';
    const shown = cur.note;
    try {
      const r = await api.getNote(shown.folder, shown.id, shown.bundle ?? bundleGuess(shown.id, shown.title));
      void noteCache.put(r.note, { opened: true });
      sidx.upsert(r.note);
      markChecked(shown.id);
      // a manual Check always compares the saved pictures with the cloud's files, also when the note itself did not change (a file may have
      // been replaced outside the app); the copy this tab kept after its own upload must not hide a newer cloud file either
      const pics = await refreshReplacedPictures(shown, r.note, true);
      if (pics > 0) {
        mediaStore.dropUploaded();
        mediaStore.refreshViews();
      }
      const res = applyCloudCopy(shown, r.note);
      // the note itself is the same but saved pictures were replaced outside the app: say so (a newer note reads "Updated")
      return res === 'same' && pics > 0 ? `pictures:${pics}` : res;
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) {
        onUnauthorized();
        return 'error';
      }
      return 'error';
    }
  }

  const cachePolicy = () => ({
    openedDays: settingsRef.current.cacheOpenedDays,
    savedDays: settingsRef.current.cacheSavedDays,
    maxBytes: settingsRef.current.cacheMaxMb * 1024 * 1024,
  });
  const cacheKey = profileKey(status);
  const cacheUse = useRef<Promise<void>>(Promise.resolve());
  useEffect(() => {
    cacheUse.current = noteCache.use(cacheKey).then(() => void noteCache.prune(cachePolicy()));
    pruneMemory(settingsRef.current.cacheOpenedDays); // remembered folds age out with the saved copies
  }, [cacheKey, settings.cacheOpenedDays, settings.cacheSavedDays, settings.cacheMaxMb]);

  // A picture that was shown from the cloud is saved in this browser (only pictures that were really shown, never in advance).
  useEffect(() => {
    let pruneTimer = 0;
    const onLoad = (e: Event) => {
      const img = e.target as HTMLImageElement | null;
      if (!img || img.tagName !== 'IMG') return;
      const m = parseMediaUrl(img.currentSrc || img.src);
      if (!m) return;
      const policy = cachePolicy();
      void cacheUse.current.then(() => pictureCache.keep(m.id, m.file, img.currentSrc || img.src, policy.maxBytes, settingsRef.current.cachePictureMb * 1024 * 1024)).then(() => {
        window.clearTimeout(pruneTimer);
        pruneTimer = window.setTimeout(() => void noteCache.prune(cachePolicy()), 4000); // keeps the size limit
      });
    };
    document.addEventListener('load', onLoad, true); // load events do not bubble, so listen while they travel down
    return () => {
      document.removeEventListener('load', onLoad, true);
      window.clearTimeout(pruneTimer);
    };
  }, []);

  async function openNote(s: NoteSummary) {
    if (editor && editor.note.id === s.id) {
      setMobileView('editor');
      if (q) openFind(filter.trim(), listOpts);
      return;
    }
    if (!confirmDiscard(`Open "${s.title}"`)) return;
    const req = ++openReq.current;
    // A copy saved in this browser opens at once; the cloud storage is asked in the background and the copy is updated if it changed.
    await cacheUse.current;
    const cached = await noteCache.get(s.id, cachePolicy());
    if (req !== openReq.current) return;
    if (cached && cached.note.folder === s.folder) {
      await pictureCache.preload(s.id);
      if (req !== openReq.current) return;
      setEditor(fromNote(cached.note));
      rememberOpened(cached.note.id);
      setFind((f) => (q ? { ...f, open: true, text: filter.trim() } : { ...f, open: false }));
      if (q) setFindOpts(listOpts);
      else resetFindOpts();
      setSaveState('idle');
      setTitleError(null);
      setMobileView('editor');
      void noteCache.markOpened(s.id);
      void refreshFromCloud(s, cached.note);
      return;
    }
    setOpening(s.id);
    try {
      const r = await api.getNote(s.folder, s.id, bundleGuess(s.id, s.title));
      void noteCache.put(r.note, { opened: true });
      markChecked(r.note.id);
      await pictureCache.preload(s.id);
      if (req !== openReq.current) return; // a newer click (or New Note) won the race
      setEditor(fromNote(r.note));
      rememberOpened(r.note.id);
      sidx.upsert(r.note);
      setFind((f) => (q ? { ...f, open: true, text: filter.trim() } : { ...f, open: false }));
      if (q) setFindOpts(listOpts);
      else resetFindOpts();
      setSaveState('idle');
      setTitleError(null);
      setMobileView('editor');
    } catch (e) {
      if (req !== openReq.current) return;
      fail(e, 'Could not open the note.');
      void loadNotes(folder);
    } finally {
      if (req === openReq.current) setOpening(null);
    }
  }

  /** + New Note: opens an empty draft in the editor. Nothing is written to WebDAV and no ID is used until Save. */
  function startDraft(dest: string = folder) {
    if (editor?.draft && !edited && editor.note.folder === dest) {
      setMobileView('editor');
      setFocusTitle((n) => n + 1);
      return;
    }
    if (!confirmDiscard('Start a new note')) return;
    openReq.current++;
    setOpening(null);
    setEditor(newDraft(dest));
    setSaveState('idle');
    setTitleError(null);
    setMobileView('editor');
    setFocusTitle((n) => n + 1);
  }

  /** Throws away unsaved work: a new note is closed, a saved note goes back to its last saved version (staying in Edit mode). */
  function discardChanges() {
    if (!editor || !unsaved) return;
    if (isDraft) {
      discardDraft();
      return;
    }
    if (!window.confirm('Discard your unsaved changes?\n\nThe note goes back to its last saved version.')) return;
    voice.cancel();
    mediaStore.dropPending();
    setEditor({ ...fromNote(editor.note), readLock: false });
    setHistoryEpoch((n) => n + 1);
    setSaveState('idle');
    setTitleError(null);
    setNotice(null);
  }

  async function copyLink(id: string) {
    try {
      await navigator.clipboard.writeText(`>>>${id}`);
      setNotice({ kind: 'ok', text: `Link copied. Paste it into another note to get a link to this one.` });
    } catch {
      setNotice({ kind: 'err', text: `Could not copy. The link text is >>>${id}` });
    }
  }

  function discardDraft() {
    if (edited && !window.confirm('Discard this new note? It has not been saved.')) return;
    mediaStore.clear();
    setEditor(null);
    setSaveState('idle');
    setTitleError(null);
    setMobileView('list');
  }

  /** Records a saved note in the title index and the link graph (the server does the same in its own index). */
  const registerNote = useCallback((note: NoteFull) => {
    setNoteIndex((prev) => ({ ...prev, [note.id]: { id: note.id, title: note.title, folder: note.folder } }));
    sidx.upsert(note);
    setLinkGraph((g) => ({ ...g, [note.id]: extractLinkIds(note.body, note.id) }));
    void noteCache.put(note); // a saved note counts for the "recently saved" timeline of the browser cache
  }, [sidx.upsert]);

  const reloadActive = useCallback(async () => {
    const cur = editorRef.current;
    if (!cur) return;
    try {
      const r = await api.getNote(cur.note.folder, cur.note.id, cur.note.bundle);
      mediaStore.dropPending();
      mediaStore.dropUploaded();
      setReplaced(null);
      markChecked(cur.note.id);
      setEditor(fromNote(r.note));
      setHistoryEpoch((n) => n + 1);
      setSaveState('idle');
      setNotice(null);
    } catch (e) {
      fail(e, 'Could not reload the note.');
    }
  }, [fail]);

  /** Uploads the new recordings of `body` into the note's media/ folder. Files already there are not touched. */
  const [upload, setUpload] = useState<UploadView | null>(null);
  /** Stops the upload that is running (Cancel on the upload card). */
  const uploadAbort = useRef<AbortController | null>(null);
  /** The card is asking "Stop this upload?" */
  const [cancelAsk, setCancelAsk] = useState(false);
  /** Stop was pressed: the parts already sent are being removed from the storage. */
  const [stopping, setStopping] = useState(false);
  const uploadNewMedia = useCallback(async (noteFolder: string, id: string, body: string): Promise<number> => {
    const pend = mediaStore.pendingFor(body);
    if (pend.length === 0) return 0;
    const total = pend.reduce((n, p) => n + p.blob.size, 0);
    const meter = new SpeedMeter();
    let done = 0;
    let lastShown = 0;
    const abort = new AbortController();
    uploadAbort.current = abort;
    let current = '';
    try {
      for (let i = 0; i < pend.length; i++) {
        const { file, blob } = pend[i];
        current = file;
        const show = (sentOfFile: number, force: boolean) => {
          const now = Date.now();
          if (!force && now - lastShown < 150) return; // do not redraw the whole screen on every progress event
          lastShown = now;
          const sent = done + sentOfFile;
          setUpload({
            name: file,
            index: i + 1,
            count: pend.length,
            sent,
            total,
            speed: meter.speed(),
            eta: meter.eta(total - sent),
            stage: sentOfFile >= blob.size ? 'syncing' : 'sending',
          });
        };
        show(0, true);
        await api.uploadMedia(noteFolder, id, file, blob, {
          partMb: settingsRef.current.partSizeMb,
          singleMb: settingsRef.current.singleFileMb,
          limits: getMediaLimits(),
          signal: abort.signal,
          onProgress: (sentOfFile) => {
            meter.add(done + sentOfFile);
            show(sentOfFile, sentOfFile >= blob.size);
          },
        });
        done += blob.size;
        mediaStore.markUploaded(file);
      }
    } catch (e) {
      // Stopped by the person: the parts of the unfinished file that already reached the storage are removed again.
      if (e instanceof UploadCancelledError && current) await api.deleteMedia(noteFolder, id, current).catch(() => undefined);
      throw e;
    } finally {
      uploadAbort.current = null;
      setCancelAsk(false);
      setStopping(false);
      setUpload(null);
    }
    return pend.length;
  }, []);

  /** Counts the note's files again (after uploads that no save follows) and shows the new size. Best effort: the note itself is safe. */
  const recount = useCallback(async (noteFolder: string, id: string, bundle?: string) => {
    try {
      const { note } = await api.measureNote(noteFolder, id, bundle);
      setEditor((cur) => (cur && cur.note.id === id ? { ...cur, note: { ...cur.note, size: note.size, mediaBytes: note.mediaBytes } } : cur));
      if (typeof note.size === 'number' && typeof note.mediaBytes === 'number') sidx.patch(id, { textBytes: note.size - note.mediaBytes, mediaBytes: note.mediaBytes });
    } catch {
      /* the size shows "Show size" until it is counted */
    }
  }, [sidx.patch]);
  const [sizeBusy, setSizeBusy] = useState(false);

  /** "“a.mp4” is still attached" / "3 files are still attached", for the notice after an upload was stopped. */
  const stillAttached = (body: string) => {
    const files = mediaStore.pendingFor(body).map((p) => p.file);
    return files.length === 1 ? { says: `“${files[0]}” is still attached`, it: 'it' } : { says: `${files.length} files are still attached`, it: 'them' };
  };

  const save = useCallback(async () => {
    if (!editor || !unsaved || saveState === 'saving') return;
    let sent = editor;
    // New attachments get their final file name now, from their captions (this is the last moment it can still change:
    // once a file is uploaded its name never changes again, whatever happens to the caption).
    const renames = planMediaNames(mediaEntriesIn(sent.body, (f) => mediaStore.isRenamable(f)));
    const changed = new Map([...renames].filter(([from, to]) => from !== to));
    if (changed.size) {
      mediaStore.renameAll(changed);
      sent = { ...sent, body: renameMediaInBody(sent.body, changed) };
      rt.current?.renameMedia(changed);
      const newBody = sent.body;
      setEditor((cur) => (cur ? { ...cur, body: newBody } : cur));
    }
    mediaStore.lock(mediaStore.pendingFor(sent.body).map((p) => p.file));
    mediaStore.hold(mediaStore.pendingFor(sent.body).map((p) => p.file)); // these cannot be removed from the note until this Save ends
    setSaveState('saving');
    setNotice(null);
    setTitleError(null);
    try {
      if (sent.draft) {
        // First Save of a new note: this is the moment the .note folder is created and an ID is assigned.
        const { note } = await api.createNote(sent.note.folder, { title: sent.title, body: sent.body, starred: sent.starred, titleAlign: sent.titleAlign });
        setEditor((cur) =>
          cur && cur.draftKey === sent.draftKey
            ? { note, title: cur.title === sent.title ? note.title : cur.title, body: cur.body, starred: cur.starred, titleAlign: cur.titleAlign, draftKey: cur.draftKey }
            : cur,
        );
        registerNote(note);
        // The .note folder now exists, so the recordings can go into its media/ folder.
        try {
          if ((await uploadNewMedia(note.folder, note.id, sent.body)) > 0) await recount(note.folder, note.id, note.bundle);
        } catch (e) {
          if (e instanceof UploadCancelledError) {
            const left = stillAttached(sent.body);
            setSaveState('idle');
            setNotice({ kind: 'ok', text: `The note was saved as ${note.id}. Upload stopped; ${left.says}. Press Save to upload again, or remove ${left.it} from the note.` });
            return;
          }
          setSaveState('error');
          if (e instanceof ApiError && e.status === 401) onUnauthorized();
          else setNotice({ kind: 'err', text: `The note was saved as ${note.id}, but a recording could not be uploaded: ${e instanceof Error ? e.message : 'unknown error'} Press Save to try again.` });
          return;
        }
        setSaveState('idle');
        setNotice({ kind: 'ok', text: `Saved as ${note.id}.` });
        if (note.folder === folder) {
          // Show the new card right away, then reconcile with the server's list.
          setNotes((list) => [
            { id: note.id, title: note.title, folder: note.folder, created: note.created, updated: note.updated, starred: note.starred, snippet: snippetOf(note.body) },
            ...list.filter((n) => n.id !== note.id),
          ]);
          void loadNotes(folder);
        }
        return;
      }
      // New recordings go up first, so note.md never points at a file that is not there.
      // A file that goes up under the name of a file already in the saved note replaces it: that is a change of the note, even when
      // the text stays the same. It is remembered until a note save went through, so a failed save followed by a retry still counts.
      const savedNames = new Set(mediaFilesIn(sent.note.body).map((f) => f.toLowerCase()));
      const replacing = mediaStore.pendingFor(sent.body).map((p) => p.file).filter((f) => savedNames.has(f.toLowerCase()));
      if (replacing.length) setReplaced({ id: sent.note.id, files: [...new Set([...(replacedMedia.current?.id === sent.note.id ? replacedMedia.current.files : []), ...replacing])] });
      const uploaded = await uploadNewMedia(sent.note.folder, sent.note.id, sent.body);
      const replacedNow = replacedMedia.current?.id === sent.note.id ? replacedMedia.current.files : [];
      if (
        replacedNow.length === 0 &&
        sent.title === sent.note.title &&
        sent.body === sent.note.body &&
        sent.starred === sent.note.starred &&
        sent.titleAlign === (sent.note.titleAlign ?? 'left')
      ) {
        // Only a retried upload was left: note.md is already saved.
        if (uploaded > 0) await recount(sent.note.folder, sent.note.id, sent.note.bundle);
        setSaveState('idle');
        return;
      }
      // Recordings that were removed from the text are deleted from media/ right after the save (they are left out of the size now).
      const keptNow = new Set(mediaFilesIn(sent.body));
      const goneNow = mediaFilesIn(sent.note.body).filter((f) => !keptNow.has(f));
      const { note } = await api.saveNote(sent.note.folder, sent.note.id, {
        title: sent.title,
        body: sent.body,
        starred: sent.starred,
        titleAlign: sent.titleAlign,
        baseUpdated: sent.note.updated,
        bundle: sent.note.bundle,
        mediaChanged: uploaded > 0 || goneNow.length > 0,
        removedMedia: goneNow,
      });
      markChecked(note.id); // the save was accepted against the cloud copy, so it is current right now
      setReplaced(null);
      // A replaced picture: the saved copy from before is dropped and the cloud's new one is asked for once.
      for (const f of replacedNow) if (mediaKind(f) === 'image') void pictureCache.refresh(note.id, f, api.mediaUrl(note.folder, note.id, f, false, note.bundle, note.updated));
      // Recordings that were removed from the text are deleted from media/ now, so they do not use up storage.
      const gone = goneNow;
      for (const f of gone) {
        try {
          await api.deleteMedia(note.folder, note.id, f);
          void pictureCache.remove(note.id, f);
        } catch {
          setNotice({ kind: 'err', text: `The note was saved, but the removed recording ${f} could not be deleted from your cloud storage.` });
        }
      }
      // Keep anything typed while the request was in flight; only adopt the server's cleaned-up title if unchanged.
      setEditor((cur) =>
        cur && cur.note.id === note.id
          ? { note, title: cur.title === sent.title ? note.title : cur.title, body: cur.body, starred: cur.starred, titleAlign: cur.titleAlign, draftKey: cur.draftKey }
          : cur,
      );
      setSaveState('idle');
      registerNote(note);
      if (note.title !== sent.note.title) {
        setNotice({ kind: 'ok', text: `Renamed. The note ID ${note.id} was kept.` });
      }
      if (note.folder === folder) {
        setNotes((list) =>
          list
            .map((n) =>
              n.id === note.id ? { ...n, title: note.title, updated: note.updated, starred: note.starred, snippet: snippetOf(note.body) } : n,
            )
            .sort((a, b) => b.updated.localeCompare(a.updated)),
        );
      }
    } catch (e) {
      if (e instanceof UploadCancelledError) {
        const left = stillAttached(sent.body);
        setSaveState('idle');
        setNotice({ kind: 'ok', text: `Upload stopped. Your changes are not saved yet; ${left.says}. Press Save to upload again, or remove ${left.it} from the note.` });
        return;
      }
      setSaveState('error');
      if (e instanceof ApiError && e.status === 409 && /already exists/.test(e.message)) {
        setTitleError(e.message); // shown right under the title field
      } else if (e instanceof ApiError && e.extra.code === 'stale') {
        setNotice({ kind: 'err', text: e.message, action: { label: 'Reload note', run: () => void reloadActive() } });
      } else {
        fail(e, 'Could not save the note.');
      }
    } finally {
      mediaStore.release();
    }
  }, [editor, unsaved, saveState, folder, fail, reloadActive, registerNote, uploadNewMedia, recount, onUnauthorized]);

  const editorRef = useRef(editor);
  editorRef.current = editor;
  const saveRef = useRef(save);
  saveRef.current = save;


  // ---- Transcribe: voice note -> text (jobs run in the background of the app, see transcribe-jobs.ts) ----
  useSyncExternalStore(transcribeJobs.subscribe, transcribeJobs.getVersion);
  const [trDialog, setTrDialog] = useState<{ file: string; seconds: number; replaces: boolean } | null>(null);
  const unsavedNowRef = useRef(unsaved);
  unsavedNowRef.current = unsaved;
  /** The key a job of the open note is stored under: its ID (a draft: its draft key). */
  const noteKeyOf = (e: EditorState) => (e.draft ? (e.draftKey ?? '') : e.note.id);
  const jobFor = (file: string): Job | undefined => {
    const cur = editorRef.current;
    if (!cur) return undefined;
    return transcribeJobs.get(noteKeyOf(cur), file) ?? (cur.draftKey ? transcribeJobs.get(cur.draftKey, file) : undefined);
  };
  const jobIsHere = (j: Job) => {
    const cur = editorRef.current;
    return !!cur && (j.noteKey === noteKeyOf(cur) || j.noteKey === cur.draftKey);
  };

  function startTranscribe(file: string, lang: string) {
    const cur = editorRef.current;
    if (!cur) return;
    const url = mediaStore.urlFor(file) ? null : api.mediaUrl(cur.note.folder, cur.note.id, file, false, cur.note.bundle);
    transcribeJobs.start({
      noteKey: noteKeyOf(cur),
      noteId: cur.draft ? '' : cur.note.id,
      file,
      lang,
      load: async () => {
        const local = mediaStore.blobFor(file);
        if (local) return local.arrayBuffer();
        const res = await loggedFetch(url ?? '', { credentials: 'same-origin' });
        if (!res.ok) throw new Error('The recording could not be read from your storage.');
        return res.arrayBuffer();
      },
      send: api.transcribePiece,
    });
  }

  /** Puts a finished transcript into the note: opens the note first when you are somewhere else, and switches to Edit mode. */
  async function addTranscriptToNote(key: string) {
    const j = transcribeJobs.byKey(key);
    if (!j || j.status !== 'ready') return;
    const wait = async (ok: () => boolean, ms: number) => {
      for (let t = 0; t < ms && !ok(); t += 50) await new Promise((r) => window.setTimeout(r, 50));
      return ok();
    };
    if (!jobIsHere(j)) {
      if (!j.noteId) {
        transcribeJobs.remove(key);
        setNotice({ kind: 'err', text: 'That transcript belonged to a new note that was closed without saving.' });
        return;
      }
      if (unsavedNowRef.current) {
        setNotice({ kind: 'ok', text: 'Saving this note first…', ttl: 4000 });
        requestSave();
        await wait(() => !unsavedNowRef.current, 20000);
        if (unsavedNowRef.current) {
          setNotice({ kind: 'err', text: 'This note could not be saved, so it was not closed. The transcript is waiting; try again after saving.' });
          return;
        }
      }
      await goToNoteRef.current(j.noteId); // the newest one: after the save above, "unsaved changes" is no longer true
      if (!(await wait(() => editorRef.current?.note.id === j.noteId && !editorRef.current?.draft, 8000))) return;
    }
    if (!canFormatRef.current) {
      setEditor((cur) => (cur ? { ...cur, readLock: false } : cur));
      await wait(() => canFormatRef.current, 2000);
    }
    if (!(await wait(() => !!rt.current?.transcriptInfo(j.file).present, 4000))) {
      transcribeJobs.remove(key);
      setNotice({ kind: 'err', text: 'The voice note is not in the note any more, so the transcript was not added.' });
      return;
    }
    if (rt.current?.insertTranscript(j.file, j.paragraphs)) {
      transcribeJobs.remove(key);
      setNotice({ kind: 'ok', text: 'Transcript added below the voice note.', ttl: 2500 });
    }
  }

  const goToNoteRef = useRef(goToNote);
  goToNoteRef.current = goToNote;
  // Callbacks that live longer than one render (the editor's buttons, a toast's button) always call the newest version.
  const addTranscriptRef = useRef(addTranscriptToNote);
  addTranscriptRef.current = addTranscriptToNote;
  const trHooks = useMemo<AudioTranscribeHooks>(
    () => ({
      view: (file) => {
        if (!editorRef.current) return null;
        const j = jobFor(file);
        if (!j) return { status: 'idle', text: '', percent: 0 };
        if (j.status === 'running') {
          const text =
            j.phase === 'loading' ? 'Reading the recording…' : j.phase === 'decoding' ? 'Preparing the audio…' : j.total > 1 ? `Transcribing… part ${Math.min(j.done + 1, j.total)} of ${j.total}` : 'Transcribing…';
          return { status: 'running', text, percent: j.total ? Math.round((j.done / j.total) * 100) : 3 };
        }
        if (j.status === 'ready') return { status: 'ready', text: 'Transcript ready', percent: 100 };
        return { status: 'error', text: `Could not transcribe: ${j.error}`, percent: 0 };
      },
      open: (file, _caption, seconds) => setTrDialog({ file, seconds, replaces: !!rt.current?.transcriptInfo(file).hasTranscript }),
      cancel: (file) => {
        const j = jobFor(file);
        if (j) transcribeJobs.cancel(j.noteKey, file);
      },
      addReady: (file) => {
        const j = jobFor(file);
        if (j) void addTranscriptRef.current(j.key);
      },
      dismiss: (file) => {
        const j = jobFor(file);
        if (j) transcribeJobs.remove(j.key);
      },
      running: () => {
        const cur = editorRef.current;
        return cur ? [...transcribeJobs.running(noteKeyOf(cur)), ...(cur.draftKey ? transcribeJobs.running(cur.draftKey) : [])].map((j) => j.file) : [];
      },
      subscribe: transcribeJobs.subscribe,
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  // A job finished (or failed): put the text in when you are in this note in Edit mode, else say so and offer "Add to note".
  const trVersion = transcribeJobs.getVersion();
  useEffect(() => {
    for (const j of transcribeJobs.all()) {
      if (j.announced || j.status === 'running') continue;
      transcribeJobs.markAnnounced(j.key);
      if (j.status === 'error') {
        if (!jobIsHere(j)) setNotice({ kind: 'err', text: `Transcription of “${j.file}” failed: ${j.error}` });
        continue;
      }
      if (jobIsHere(j) && canFormatRef.current && rt.current) {
        const ok = rt.current.insertTranscript(j.file, j.paragraphs);
        transcribeJobs.remove(j.key);
        setNotice(ok ? { kind: 'ok', text: 'Transcript added below the voice note.', ttl: 2500 } : { kind: 'err', text: 'The voice note is not in the note any more, so the transcript was not added.' });
      } else {
        const there = j.noteId ? (editor && !editor.draft && editor.note.id === j.noteId ? editor.title : allNotes[j.noteId]?.title) : editor?.title;
        const where = j.noteId ? ` in “${there || 'Untitled'}” (${j.noteId})` : there ? ` in “${there}” (new note)` : '';
        setNotice({ kind: 'ok', text: `Transcript ready for “${j.file}”${where}.`, dismissible: true, action: { label: 'Add to note', run: () => void addTranscriptRef.current(j.key) } });
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [trVersion]);

  // A new note that was closed without saving takes its running transcriptions with it.
  useEffect(() => {
    for (const j of transcribeJobs.all()) {
      if (j.noteId || j.noteKey === editor?.draftKey) continue;
      transcribeJobs.remove(j.key);
      if (j.status === 'running') setNotice({ kind: 'err', text: `Transcription of “${j.file}” stopped because the new note was closed without saving.` });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editorKey]);

  // Closing the window while a transcription runs would lose it.
  const trRunning = transcribeJobs.running().length > 0;
  useEffect(() => {
    if (!trRunning) return;
    const h = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', h);
    return () => window.removeEventListener('beforeunload', h);
  }, [trRunning]);

  // ---- Voice typing: speak, and the words are typed where the cursor was (see voice-typing.ts and voice-mark.ts) ----
  const vtNote = useRef('');
  const vt = useVoiceTyping({
    maxSeconds: settings.voiceTypeMinutes * 60,
    begin: () => {
      const cur = editorRef.current;
      if (!cur || !canFormatRef.current || !rt.current?.beginVoiceTyping()) return false;
      vtNote.current = noteKeyOf(cur);
      return true;
    },
    deliver: (text) => {
      const cur = editorRef.current;
      const here = !!cur && (vtNote.current === noteKeyOf(cur) || vtNote.current === cur.draftKey);
      if (here && canFormatRef.current && rt.current?.putVoiceText(text)) return;
      rt.current?.endVoiceTyping();
      // you left the note (or switched to Display mode) while it was working: nothing is put anywhere by surprise
      setNotice({
        kind: 'ok',
        text: 'Voice typing finished, but you are no longer in the spot it was for, so nothing was added.',
        dismissible: true,
        action: {
          label: 'Copy text',
          run: () => {
            void navigator.clipboard?.writeText(text).then(
              () => setNotice({ kind: 'ok', text: 'Copied.', ttl: 1800 }),
              () => setNotice({ kind: 'err', text }),
            );
          },
        },
      });
    },
    empty: () => setNotice({ kind: 'ok', text: 'Voice typing: nothing was heard.', ttl: 3000 }),
    abandon: () => rt.current?.endVoiceTyping(),
    onError: (text) => setNotice({ kind: 'err', text }),
  });
  const voiceTypePress = () => {
    if (voice.phase !== 'idle') setNotice({ kind: 'err', text: 'Finish the voice recorder first, then use voice typing.' });
    else vt.toggle();
  };

  // ---- Tidy up / Summarize / Bullet points: a preview first, the note only changes when you choose (see rewrite.ts, rewrite-mark.ts) ----
  const rw = useRewrite({
    maxWords: settings.aiMaxWords,
    aiModel: settings.aiModel,
    begin: (scope) => (canFormatRef.current ? (rt.current?.beginRewrite(scope) ?? null) : null),
    put: (t, how) => !!rt.current?.putRewrite(t, how),
    end: () => rt.current?.endRewrite(),
    spot: () => rt.current?.rewriteSpot() ?? null,
    say: (text) => setNotice({ kind: 'ok', text, ttl: 3500 }),
  });
  useEffect(() => {
    // on a phone the open formatting tools and the card together leave no room for the note (or cut the card's buttons off): fold the tools away
    if (rw.active && window.matchMedia?.('(max-width: 680px)').matches) setFmtOpen(false);
  }, [rw.active]);
  const rwNote = editor ? noteKeyOf(editor) : '';
  useEffect(() => {
    // another note was opened, or Display mode was turned on: the preview is for text that is not here any more
    if (rw.active) rw.discard();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rwNote, canFormat]);

  // Closing the window while voice typing has audio that is not text yet would lose it.
  useEffect(() => {
    if (!vt.active) return;
    const h = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', h);
    return () => window.removeEventListener('beforeunload', h);
  }, [vt.active]);

  /** Saves now. A large note may still be waiting for its typing pause, so write that out first. */
  const requestSave = useCallback(() => {
    if (rt.current?.hasPending()) {
      rt.current.flush();
      window.setTimeout(() => void saveRef.current(), 0);
    } else {
      void saveRef.current();
    }
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (appLock.get().locked) return; // App Lock: nothing but the PIN works
      // "?" opens the shortcuts sheet, but never while typing or while another window is open.
      if (e.key === '?' && !e.ctrlKey && !e.metaKey && !e.altKey) {
        const t = e.target as HTMLElement | null;
        const typing = !!t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName));
        if (!typing && !dialogRef.current && !document.querySelector('.modal-backdrop')) {
          e.preventDefault();
          setDialog({ kind: 'shortcuts' });
        }
        return;
      }
      const combo = comboFromEvent(e);
      if (!combo) return;
      // A shortcut with only Shift (no Ctrl/Cmd/Alt) would clash with typing capitals and symbols, so it never runs in a text field.
      if (combo.startsWith('Shift+')) {
        const t = e.target as HTMLElement | null;
        if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
      }
      const sc = settingsRef.current.shortcuts;
      const hit = SHORTCUT_IDS.find((id) => sc[id] && sc[id] === combo);
      if (!hit) return;
      // Shortcuts are not run while a dialog (Settings, rename, ...) is open, except Save (and Lock now: it is always allowed).
      if (hit !== 'save' && hit !== 'lockApp' && dialogRef.current) return;
      if (hit !== 'palette' && hit !== 'lockApp' && document.querySelector('.cp-box')) return; // the palette is open: only Ctrl+K (to close it) and Lock work
      e.preventDefault();
      if (hit === 'save') requestSave();
      else actionsRef.current[hit]();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  useEffect(() => {
    if (!edited && !voice.hasAudio && !upload && saveState !== 'saving') return;
    // Closing or reloading the tab: the browser asks before leaving (the text of the question is the browser's own).
    // Also while a save or an upload is still on its way, and also while the App Lock screen is up (the browser's question sits above it).
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [edited, voice.hasAudio, !!upload, saveState]);

  // Optional autosave: an already saved note that was edited is saved after a pause in typing.
  // A new note (draft) never autosaves: it exists only in this browser until its first manual Save.
  useEffect(() => {
    const secs = settings.autosaveSeconds;
    if (!secs || !edited || isDraft || locked || saveState === 'saving' || saveState === 'error' || titleError) return;
    const t = window.setTimeout(() => requestSave(), secs * 1000);
    return () => window.clearTimeout(t);
  }, [settings.autosaveSeconds, edited, isDraft, locked, saveState, titleError, editor?.title, editor?.body, editor?.starred, requestSave]);

  // Show unsaved state in the tab title and tell the app shell (used to warn on logout).
  const lockedNow = useAppLock().locked;
  useEffect(() => {
    if (lockedNow) return; // the lock screen sets a neutral title: a note title must not show in the tab
    document.title = editor ? `${unsaved ? '\u2022 ' : ''}${editor.title || 'Untitled'} \u2014 CloudNotes` : 'CloudNotes';
    return () => {
      document.title = 'CloudNotes';
    };
  }, [unsaved, editor?.title, !!editor, lockedNow]);
  useEffect(() => {
    onDirtyChange(edited || voice.hasAudio, isDraft ? 'new note' : `"${editor?.note.title ?? ''}"`);
    return () => onDirtyChange(false, '');
  }, [edited, voice.hasAudio, isDraft, editor?.note.title, onDirtyChange]);

  // What the App Lock screen may show: counts only, never a title or text. The same flags keep the auto-lock timers still while work runs.
  const lockSyncing = sidx.status.phase === 'syncing' || crawling;
  useEffect(() => {
    lockInfo.set({ unsaved: unsaved ? 1 : 0, uploads: upload ? upload.count : 0, recording: voice.hasAudio, saving: saveState === 'saving', syncing: lockSyncing, failed: saveState === 'error' ? (mediaPending > 0 ? 'upload' : 'save') : '' });
  }, [unsaved, upload?.count, voice.hasAudio, saveState, lockSyncing, mediaPending]);
  useEffect(() => () => lockInfo.set({ unsaved: 0, uploads: 0, recording: false, saving: false, syncing: false, failed: '' }), []);

  // A file dropped anywhere but the editor must not make the browser open it (and leave the app).
  useEffect(() => {
    const stop = (e: DragEvent) => {
      if (!e.dataTransfer?.types?.includes('Files')) return;
      if ((e.target as HTMLElement | null)?.closest?.('.ProseMirror')) return;
      e.preventDefault();
    };
    window.addEventListener('dragover', stop);
    window.addEventListener('drop', stop);
    return () => {
      window.removeEventListener('dragover', stop);
      window.removeEventListener('drop', stop);
    };
  }, []);

  // A recording belongs to the note it was started in: it is thrown away when another note is opened (after asking).
  // Switching to Display mode keeps it (it can be added once the note is in Edit mode again).
  useEffect(() => {
    voice.cancel();
  }, [editorKey, voice.cancel]);
  useEffect(() => {
    mediaStore.clear();
  }, [editorKey]);

  // =========================================================================
  // Editor tools: formatting, lock, TOC, focus, note index
  // =========================================================================
  const noteIndexRef = useRef(noteIndex);
  noteIndexRef.current = noteIndex;
  const linkGraphRef = useRef(linkGraph);
  linkGraphRef.current = linkGraph;
  const focusRef = useRef(focusMode);
  focusRef.current = focusMode;
  const dialogRef = useRef(dialog);
  dialogRef.current = dialog;

  const indexList = useMemo<NoteRef[]>(() => Object.values(noteIndex), [noteIndex]);
  // The link picker's Notes tab: every note but the one being edited, with its place, star and last-saved time.
  const selfLinkId = editor && !editor.draft ? editor.note.id : '';
  const linkNotes = useMemo<LinkNote[]>(
    () =>
      indexList
        .filter((n) => n.id !== selfLinkId)
        .map((n) => {
          const r = recById.get(n.id);
          return { ...n, place: [rootLabel, ...n.folder.split('/').filter(Boolean)].join(' / '), starred: r?.starred, updated: r?.updated, bookmarks: r?.bookmarks };
        }),
    [indexList, recById, rootLabel, selfLinkId],
  );
  // While the search index is still being read, the Other notes tab may miss bookmarks: it says so.
  const linkIndexing = !sidx.status.hydrated || sidx.status.phase === 'syncing';
  const resolveTitle = useCallback((id: string) => noteIndexRef.current[id]?.title ?? null, []);

  // Opening a note shows its text in the editor's own (canonical) Markdown spelling. If that is all that differs
  // from the saved text, the note is NOT modified: the saved text is kept until a real edit happens.
  const canonSaved = useMemo(() => canonicalMarkdown(editor?.note.body ?? ''), [editor?.note.body]);
  const canonSavedRef = useRef(canonSaved);
  canonSavedRef.current = canonSaved;

  /** Every edit in the visual editor arrives here as the note.md text for the current content. */
  const onDoc = useCallback((markdown: string, heads: DocHeading[], marks: BookmarkEntry[]) => {
    setHeadings(heads);
    setBookmarks(marks);
    setEditor((cur) => {
      if (!cur || cur.readLock) return cur;
      const next = markdown === canonSavedRef.current ? cur.note.body : markdown;
      return next === cur.body ? cur : { ...cur, body: next };
    });
  }, []);

  const tbHeading = (level: number) => rt.current?.heading(level);
  const tbFamily = (family: Parameters<RichEditorHandle['family']>[0]) => rt.current?.family(family);
  const tbSize = (size: number) => rt.current?.size(size);
  const tbAlign = (a: ParaAlign) => rt.current?.align(a);
  const tbSpacing = (lh: number) => rt.current?.lineSpacing(lh);
  const tbTitleAlign = (a: TitleAlign) => setEditor((cur) => (cur ? { ...cur, titleAlign: a } : cur));

  function jumpToHeading(h: DocHeading) {
    setTocOpen(false);
    rt.current?.jumpTo(h.line);
  }

  // ---- Display / Edit mode: saved notes open in Display mode; switching is per session and writes nothing ----
  function toggleLock() {
    if (!editor || isDraft) return;
    if (unsaved) {
      setNotice({ kind: 'err', text: 'Save the note first, then switch to Display mode.' });
      return;
    }
    const unlocking = !!editor.readLock;
    setEditor((cur) => (cur ? { ...cur, readLock: !cur.readLock } : cur));
    if (unlocking) window.setTimeout(() => rt.current?.focus('end'), 60);
  }

  /** Starring is allowed while reading: it saves just the star (the text is unchanged). */
  async function toggleStarLocked() {
    if (!editor || isDraft || !locked || starBusy) return;
    const { note } = editor;
    setStarBusy(true);
    try {
      const r = await api.saveNote(note.folder, note.id, { title: note.title, body: note.body, starred: !editor.starred, baseUpdated: note.updated });
      setEditor((cur) => (cur && cur.note.id === note.id ? { ...cur, note: r.note, starred: r.note.starred } : cur));
      registerNote(r.note);
      setNotes((list) => list.map((n) => (n.id === note.id ? { ...n, starred: r.note.starred, updated: r.note.updated } : n)));
    } catch (e) {
      fail(e, 'Could not change the star.');
    } finally {
      setStarBusy(false);
    }
  }

  // ---- focus mode (Ctrl/Cmd + \) ----
  useEffect(() => {
    document.documentElement.classList.toggle('focus-mode', focusMode && !!editor);
    return () => document.documentElement.classList.remove('focus-mode');
  }, [focusMode, !!editor]);
  useEffect(() => {
    if (!editor) setFocusMode(false);
  }, [!!editor]);
  // What the configurable shortcuts (Settings > Layout & Shortcuts) do. Save is handled directly.
  const actionsRef = useRef<Record<Exclude<ShortcutId, 'save'>, () => void>>({ focus: () => undefined, toggleMode: () => undefined, newNote: () => undefined, toc: () => undefined, globalSearch: () => undefined, noteSearch: () => undefined, lockApp: () => undefined, record: () => undefined, voiceType: () => undefined, settings: () => undefined, palette: () => undefined, nextTheme: () => undefined });
  actionsRef.current = {
    focus: () => {
      if (editorRef.current || focusRef.current) setFocusMode((f) => !f);
    },
    toggleMode: () => toggleLock(),
    newNote: () => {
      if (!busy) (view === 'folder' ? startDraft() : setDialog({ kind: 'newNote' }));
    },
    toc: () => {
      if (editorRef.current) setTocOpen((o) => !o);
    },
    globalSearch: () => setGlobalOpen((o) => !o),
    palette: () => setPaletteOpen((o) => !o),
    noteSearch: () => {
      if (editorRef.current) openFind();
    },
    lockApp: () => void appLock.lockNow(),
    record: () => {
      if (editorRef.current && canFormat && !vt.active) voice.toggle();
    },
    voiceType: () => {
      if (editorRef.current && (canFormat || vt.phase === 'listening' || vt.phase === 'paused')) voiceTypePress();
    },
    settings: () => onOpenSettings(),
    nextTheme: () => window.dispatchEvent(new CustomEvent('cn-next-theme')),
  };
  /** What the command palette (Ctrl+K) lists besides "New note" and "New folder". Only what works right now is offered. */
  const scText = (id: Exclude<ShortcutId, 'save'>) => (sc[id] ? formatShortcut(sc[id]) : undefined);
  const currentFolderNow = view === 'folder' ? folder : editor && !isDraft ? editor.note.folder : folder;
  const canInstallApp = useCanInstall();
  const paletteActions: PaletteAction[] = [
    { id: 'new-note', label: 'New note…', keywords: 'create add write', run: () => setDialog({ kind: 'newNote' }) },
    { id: 'new-folder', label: 'New folder…', keywords: 'create add directory', run: () => setDialog({ kind: 'newFolderName' }) },
    ...(canInstallApp ? [{ id: 'install-app', label: 'Install CloudNotes as an app', keywords: 'pwa home screen desktop', run: () => void installApp() }] : []),
    ...(editor && !isDraft ? [{ id: 'check-cloud', label: 'Check for changes', keywords: 'refresh reload cloud update newer sync latest', run: () => void checkNow().then((r) => { const pn = picturesUpdated(r); const n: Notice | null = pn > 0 ? { kind: 'ok', text: `${picturesText(pn)} from the cloud.` } : r === 'busy' ? BUSY_NOTICE[checkBlock ?? 'editing'] : CLOUD_NOTICE[r as keyof typeof CLOUD_NOTICE]; if (n) setNotice(n); }) }] : []),
    { id: 'search-all', label: 'Search all notes', keywords: 'find global', shortcut: scText('globalSearch'), run: () => setGlobalOpen(true) },
    ...(editor ? [{ id: 'find-note', label: 'Find in this note', keywords: 'search', shortcut: scText('noteSearch'), run: () => actionsRef.current.noteSearch() }] : []),
    ...(editor && !isDraft ? [{ id: 'toggle-mode', label: locked ? 'Switch to Edit mode' : 'Switch to Display mode', keywords: 'read lock unlock', shortcut: scText('toggleMode'), run: () => actionsRef.current.toggleMode() }] : []),
    ...(editor && canFormat
      ? (['tidy', 'summarize', 'bullets'] as RewriteMode[]).map((m) => ({ id: `ai-${m}`, label: REWRITE_LABELS[m], keywords: 'ai rewrite clean fix shorten summary points bullets', run: () => rw.open(m) }))
      : []),
    ...(editor && canFormat ? [{ id: 'voice-typing', label: vt.phase === 'listening' || vt.phase === 'paused' ? 'Voice typing: stop and send' : 'Voice typing', keywords: 'dictate dictation speak talk microphone voice', shortcut: scText('voiceType'), run: () => actionsRef.current.voiceType() }] : []),
    ...(editor && canFormat ? [{ id: 'section-new', label: 'Insert collapsible section', keywords: 'section fold collapse group details images', run: () => rt.current?.section() }] : []),
    ...(editor ? [{ id: 'sections-close', label: 'Close all sections', keywords: 'collapse fold sections', run: () => rt.current?.foldSections(true) }, { id: 'sections-open', label: 'Open all sections', keywords: 'expand unfold sections', run: () => rt.current?.foldSections(false) }] : []),
    ...(editor ? [{ id: 'toc', label: 'Table of contents', keywords: 'headings outline', shortcut: scText('toc'), run: () => actionsRef.current.toc() }] : []),
    ...(editor ? [{ id: 'focus', label: focusMode ? 'Leave Focus mode' : 'Focus mode', keywords: 'distraction zen', shortcut: scText('focus'), run: () => actionsRef.current.focus() }] : []),
    { id: 'favorites', label: 'Show Favorites', keywords: 'starred', run: () => selectView('favorites') },
    { id: 'saved', label: 'Show Recently saved', run: () => selectView('saved') },
    { id: 'opened', label: 'Show Recently opened', run: () => selectView('opened') },
    { id: 'all', label: 'Show All notes', run: () => selectView('all') },
    { id: 'trash', label: 'Show Trash', keywords: 'deleted bin', run: () => selectView('trash') },
    { id: 'theme-next', label: 'Theme: Next', keywords: 'appearance colors dark light switch', shortcut: scText('nextTheme'), run: () => actionsRef.current.nextTheme() },
    ...THEMES.map((t) => ({ id: `theme-${t.id}`, label: `Theme: ${t.label}`, keywords: 'appearance colors dark light', run: () => window.dispatchEvent(new CustomEvent('cn-set-theme', { detail: t.id })) })),
    ...(appLock.get().enabled ? [{ id: 'lock', label: 'Lock now (App Lock)', shortcut: scText('lockApp'), run: () => actionsRef.current.lockApp() }] : []),
    { id: 'settings', label: 'Open Settings', shortcut: scText('settings'), run: () => onOpenSettings() },
    { id: 'shortcuts', label: 'Keyboard shortcuts', keywords: 'keys help', shortcut: '?', run: () => setDialog({ kind: 'shortcuts' }) },
    { id: 'reload', label: 'Reload the app', keywords: 'refresh restart update new version f5', run: () => confirmDiscard('Reload') && applyUpdate() },
    { id: 'tour', label: 'Take the tour', keywords: 'welcome intro help guide', run: () => window.dispatchEvent(new CustomEvent('cn-start-tour')) },
  ];

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && focusRef.current && !dialogRef.current) {
        setFocusMode(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // ---- table of contents popover: close on outside click / Escape ----
  useEffect(() => {
    if (!tocOpen) return;
    const onDown = (e: MouseEvent) => {
      if (tocWrapRef.current && !tocWrapRef.current.contains(e.target as Node)) setTocOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setTocOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [tocOpen]);

  // ---- workspace-wide note index (for >>> suggestions and navigation) ----
  const refreshIndex = useCallback(async (): Promise<Record<string, IndexNote>> => {
    const token = ++crawlToken.current;
    crawlOk.current = false;
    setCrawling(true);
    const found: Record<string, IndexNote> = {};
    const queue: string[] = [''];
    try {
      while (queue.length > 0) {
        const res = await api.indexFolders(queue.splice(0, 20));
        if (token !== crawlToken.current) return found;
        for (const n of res.notes) found[n.id] = n;
        queue.push(...res.next);
        setNoteIndex((prev) => mergeIndex(prev, found));
      }
      crawlOk.current = true;
      setCrawlDone(true);
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) onUnauthorized();
      // otherwise stay quiet: the picker simply knows fewer notes until the next refresh
    } finally {
      if (token === crawlToken.current) setCrawling(false);
    }
    return found;
  }, [onUnauthorized]);

  /** Lists every note on the storage. Throws unless the whole listing finished, so a broken crawl can never look like "everything was deleted". */
  const crawlFull = useCallback(async () => {
    const found = await refreshIndex();
    if (!crawlOk.current) throw new Error('The note listing did not finish.');
    return found;
  }, [refreshIndex]);
  /** Brings the saved search index up to date with the storage (only changed notes are read). */
  const loadAll = useCallback(() => sidx.sync(crawlFull), [sidx.sync, crawlFull]);
  const rebuildIndex = useCallback(() => sidx.sync(crawlFull, { rebuild: true }), [sidx.sync, crawlFull]);

  /** Reads notes that have no link information yet (or all notes when `force`) in small batches. */
  const scanLinks = useCallback(
    async (force: boolean) => {
      if (scanBusy.current) return;
      scanBusy.current = true;
      setScanning(true);
      setScanFailed(false);
      try {
        const all = Object.values(noteIndexRef.current);
        const todo = force ? all : all.filter((n) => !(n.id in linkGraphRef.current));
        setScanLeft(todo.length);
        while (todo.length > 0) {
          const chunk = todo.splice(0, 12);
          const res = await api.indexLinks(chunk.map((n) => ({ id: n.id, folder: n.folder })));
          setLinkGraph((g) => ({ ...g, ...res.links }));
          setScanLeft(todo.length);
        }
      } catch (e) {
        if (e instanceof ApiError && e.status === 401) onUnauthorized();
        else setScanFailed(true);
      } finally {
        scanBusy.current = false;
        setScanning(false);
        setScanLeft(0);
      }
    },
    [onUnauthorized],
  );

  const hydrated = sidx.status.hydrated;
  useEffect(() => {
    if (hydrated) void loadAll(); // automatic update when the app opens (the saved copy is already usable)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hydrated]);

  useEffect(() => {
    api
      .getLinks()
      .then((r) => {
        setLinkGraph(r.links);
        setGraphLoaded(true);
      })
      .catch((e) => {
        if (e instanceof ApiError && e.status === 401) onUnauthorized();
        setGraphLoaded(true);
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (crawlDone && graphLoaded && !autoScanned.current) {
      autoScanned.current = true;
      void scanLinks(false);
    }
  }, [crawlDone, graphLoaded, scanLinks]);

  /** Opens a note by ID (from a >>> link or the backlinks list), respecting the unsaved-changes guard. */
  async function goToNote(id: string, term?: string, opts?: { skipHistory?: boolean; bookmark?: string; searchOpts?: SearchOpts }) {
    if (editor && !editor.draft && editor.note.id === id) {
      if (opts?.bookmark) jumpToBookmark(opts.bookmark, opts.skipHistory);
      else setNotice({ kind: 'ok', text: 'That link points to the note you are already editing.' });
      return;
    }
    let entry = noteIndexRef.current[id];
    if (!entry) entry = (await refreshIndex())[id];
    if (!entry) {
      setNotice({ kind: 'err', text: `Note ${id} was not found (deleted or in the Trash).` });
      return;
    }
    if (!confirmDiscard(`Open "${entry.title}"`)) return;
    // Remember where this jump started, so the Back control can return to the exact spot (not just the note).
    if (!opts?.skipHistory && editor && !editor.draft) {
      navBack.current.push({ id: editor.note.id, pos: rt.current?.getCursorPos() ?? 0 });
      setCanGoBack(true);
    }
    const req = ++openReq.current;
    setOpening(id);
    try {
      const r = await api.getNote(entry.folder, id, bundleGuess(id, entry.title));
      if (req !== openReq.current) return;
      setEditor(fromNote(r.note));
      rememberOpened(r.note.id);
      sidx.upsert(r.note);
      setFind((f) => (term ? { ...f, open: true, text: term } : { ...f, open: false }));
      if (term) setFindOpts(opts?.searchOpts ?? { ...NO_SEARCH_OPTS, eachWord: true });
      else resetFindOpts();
      setSaveState('idle');
      setTitleError(null);
      setMobileView('editor');
      if (opts?.bookmark) window.setTimeout(() => rt.current?.goToBookmark(opts.bookmark!), 120);
      if (entry.folder !== folder) {
        setFolder(entry.folder);
        setFilter('');
        void loadNotes(entry.folder);
        void ft.reveal(entry.folder);
      }
    } catch (e) {
      if (req !== openReq.current) return;
      fail(e, 'Could not open the linked note.');
      void refreshIndex();
    } finally {
      if (req === openReq.current) setOpening(null);
    }
  }

  /** Scrolls to a bookmark of the open note, remembering the spot so Back returns to it. */
  function jumpToBookmark(bookmark: string, skipHistory?: boolean) {
    if (!skipHistory && editor && !editor.draft) {
      navBack.current.push({ id: editor.note.id, pos: rt.current?.getCursorPos() ?? 0 });
      setCanGoBack(true);
    }
    rt.current?.goToBookmark(bookmark);
  }

  /** A hyperlink made with the Link tool that points inside the workspace was followed. */
  function openInternalLink(t: InternalTarget) {
    if (!t.note) {
      if (t.bookmark) jumpToBookmark(t.bookmark);
      return;
    }
    void goToNote(t.note, undefined, { bookmark: t.bookmark ?? undefined });
  }

  /** Returns to the note and the exact spot a >>> link or the backlinks panel took you from. */
  async function goBack() {
    const prev = navBack.current.pop();
    if (!prev) return;
    setCanGoBack(navBack.current.length > 0);
    if (editor && !editor.draft && editor.note.id === prev.id) {
      rt.current?.scrollToPos(prev.pos);
      return;
    }
    await goToNote(prev.id, undefined, { skipHistory: true });
    window.setTimeout(() => rt.current?.scrollToPos(prev.pos), 80);
  }

  /** Reserves the next bookmark ID from the server, then stamps it into the note at the caret with this name. */
  async function addBookmark(label: string) {
    try {
      const { id } = await api.allocateBookmarkId();
      rt.current?.insertBookmark(id, label);
    } catch (e) {
      fail(e, 'Could not create the bookmark.');
    }
  }

  // ---- note move / trash ----
  async function submitMoveNote(destination: string): Promise<string | null> {
    if (!editor) return null;
    if (unsaved) return 'Save the note first, then move it.';
    const backTo = editor.note.folder;
    try {
      const r = await api.moveNote(editor.note.folder, editor.note.id, destination);
      setEditor((cur) => (cur ? { note: r.note, title: cur.title, body: cur.body, starred: cur.starred, titleAlign: cur.titleAlign, draftKey: cur.draftKey, readLock: cur.readLock } : cur));
      setNoteIndex((prev) => ({ ...prev, [r.note.id]: { id: r.note.id, title: prev[r.note.id]?.title ?? r.note.title, folder: r.note.folder } }));
      setDialog(null);
      sidx.patch(r.note.id, { folder: r.note.folder });
      void loadNotes(folder);
      const movedId = r.note.id;
      const nowIn = r.note.folder;
      setNotice({
        kind: 'ok',
        text: `Moved "${r.note.title}" to ${destination ? destination : rootLabel}.`,
        ttl: 10000,
        action: { label: 'Undo', run: () => void undoMove(movedId, nowIn, backTo) },
      });
      return null;
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) {
        onUnauthorized();
        return null;
      }
      return e instanceof Error ? e.message : 'Could not move the note.';
    }
  }

  /** "Undo" on the move toast: puts the note back where it was. */
  async function undoMove(id: string, nowIn: string, backTo: string) {
    try {
      const r = await api.moveNote(nowIn, id, backTo);
      setEditor((cur) => (cur && cur.note.id === id ? { ...cur, note: r.note } : cur));
      setNoteIndex((prev) => ({ ...prev, [id]: { id, title: prev[id]?.title ?? r.note.title, folder: r.note.folder } }));
      sidx.patch(id, { folder: r.note.folder });
      void loadNotes(folder);
      setNotice({ kind: 'ok', text: `Moved "${r.note.title}" back to ${backTo ? backTo : rootLabel}.` });
    } catch (e) {
      fail(e, 'Could not undo the move.');
    }
  }

  /** "Undo" on the trash toast: restores the note from _Trash to the folder it came from. */
  async function undoTrash(fromFolder: string, id: string) {
    try {
      const r = await api.restoreTrashedNote(fromFolder, id);
      setNotice({ kind: 'ok', text: `Restored "${r.note.title}".` });
      await refreshAll();
    } catch (e) {
      fail(e, 'Could not undo. The note is still in _Trash: restore it from there.');
    }
  }

  async function trashNote() {
    if (!editor || unsaved) return;
    if (settings.confirmTrash && !window.confirm(`Move "${editor.note.title}" (${editor.note.id}) to _Trash?\n\nIts media files go with it.`)) return;
    try {
      const trashedId = editor.note.id;
      const trashedFrom = editor.note.folder;
      await api.trashNote(trashedFrom, trashedId);
      setNoteIndex((prev) => {
        const next = { ...prev };
        delete next[trashedId];
        return next;
      });
      sidx.remove(trashedId);
      void noteCache.remove(trashedId);
      setNotice({
        kind: 'ok',
        text: `"${editor.note.title}" was moved to _Trash.`,
        ttl: 10000,
        action: { label: 'Undo', run: () => void undoTrash(trashedFrom, trashedId) },
      });
      setEditor(null);
      setSaveState('idle');
      setMobileView('list');
      await loadNotes(folder);
    } catch (e) {
      fail(e, 'Could not trash the note.');
    }
  }

  // ---- folder operations ----
  const editorInside = (path: string) =>
    !!editor && (editor.note.folder === path || editor.note.folder.startsWith(path + '/'));
  function blockedByDraft(path: string): boolean {
    if (edited && editorInside(path)) {
      setNotice({ kind: 'err', text: 'Save or discard the changes in the open note before changing its folder.' });
      return true;
    }
    return false;
  }

  /** Updates the selected folder, open note and cached tree after a folder was renamed/moved/deleted. */
  function applyFolderChange(oldPath: string, newPath: string | null) {
    ft.invalidate(oldPath);
    sidx.remapFolder((f) => remap(f, oldPath, newPath));
    const nextFolder = remap(folder, oldPath, newPath);
    if (nextFolder === null) {
      const p = parentOf(oldPath);
      setFolder(p);
      void loadNotes(p);
    } else if (nextFolder !== folder) {
      setFolder(nextFolder);
      void loadNotes(nextFolder);
    }
    setNoteIndex((prev) => {
      const next: Record<string, IndexNote> = {};
      for (const [id, n] of Object.entries(prev)) {
        const f = remap(n.folder, oldPath, newPath);
        if (f !== null) next[id] = f === n.folder ? n : { ...n, folder: f };
      }
      return next;
    });
    setEditor((cur) => {
      if (!cur) return cur;
      const f = remap(cur.note.folder, oldPath, newPath);
      if (f === null) return null;
      return f === cur.note.folder ? cur : { ...cur, note: { ...cur.note, folder: f } };
    });
  }

  const asMessage = (e: unknown, fallback: string): string | null => {
    if (e instanceof ApiError && e.status === 401) {
      onUnauthorized();
      return null;
    }
    return e instanceof Error ? e.message : fallback;
  };

  async function submitNewFolder(parent: string, name: string): Promise<string | null> {
    try {
      const r = await api.createFolder(parent, name);
      await ft.load(parent);
      await ft.reveal(r.folder.path);
      setDialog(null);
      selectFolder(r.folder.path);
      setNotice({ kind: 'ok', text: `Created folder "${r.folder.name}".` });
      return null;
    } catch (e) {
      return asMessage(e, 'Could not create the folder.');
    }
  }

  async function submitRenameFolder(path: string, name: string): Promise<string | null> {
    if (blockedByDraft(path)) return 'Save or discard the changes in the open note first.';
    try {
      const r = await api.renameFolder(path, name);
      applyFolderChange(path, r.folder.path);
      await ft.load(parentOf(path));
      await ft.reveal(remap(folder, path, r.folder.path) ?? r.folder.path);
      setDialog(null);
      setNotice({ kind: 'ok', text: `Renamed to "${r.folder.name}".` });
      void loadAll();
      return null;
    } catch (e) {
      return asMessage(e, 'Could not rename the folder.');
    }
  }

  async function submitMoveFolder(path: string, destination: string): Promise<string | null> {
    if (blockedByDraft(path)) return 'Save or discard the changes in the open note first.';
    try {
      const r = await api.moveFolder(path, destination);
      applyFolderChange(path, r.folder.path);
      await ft.load(parentOf(path));
      await ft.load(destination);
      await ft.reveal(remap(folder, path, r.folder.path) ?? r.folder.path);
      setDialog(null);
      setNotice({ kind: 'ok', text: `Moved "${r.folder.name}" to ${destination ? destination : rootLabel}.` });
      void loadAll();
      return null;
    } catch (e) {
      return asMessage(e, 'Could not move the folder.');
    }
  }

  async function deleteFolder() {
    if (!folder || blockedByDraft(folder)) return;
    const name = lastOf(folder);
    if (
      !window.confirm(
        `Delete folder "${name}"?\n\nAn empty folder is deleted. A folder that contains notes or subfolders is moved to _Trash instead, so nothing is lost.`,
      )
    ) {
      return;
    }
    setBusy(true);
    try {
      const r = await api.deleteFolder(folder);
      const parent = parentOf(folder);
      applyFolderChange(folder, null);
      await ft.load(parent);
      setNotice({ kind: 'ok', text: r.trashed ? `"${name}" was moved to _Trash.` : `Deleted "${name}".` });
      void loadAll();
    } catch (e) {
      fail(e, 'Could not delete the folder.');
    } finally {
      setBusy(false);
    }
  }

  // ---- derived view data ----
  const q = filter.trim().toLowerCase();
  // the list search takes the toggles too (Case, Whole, Each); they start off again when the box is emptied
  const qRaw = filter.trim();
  const [listOpts, setListOpts, resetListOpts] = useSearchOpts(settings.searchOptions === 'remember');
  const listMo = useMemo<MatchOpts>(() => ({ matchCase: listOpts.matchCase, wholeWords: listOpts.wholeWords }), [listOpts.matchCase, listOpts.wholeWords]);
  useEffect(() => {
    if (!q) resetListOpts();
  }, [q]); // eslint-disable-line react-hooks/exhaustive-deps
  // The quick sort next to the search box (All notes, a folder, Favorites) lasts until the page is reloaded and never changes Settings.
  // Recently saved / opened are ordered by time on purpose and have no sort button.
  const [quickSort, setQuickSort] = useState<{ by: Settings['noteSort']; reverse: boolean } | null>(null);
  const sortNow = quickSort ?? { by: settings.noteSort, reverse: settings.noteSortReverse };
  const noteOrder = useMemo(() => {
    // usual direction: A–Z, newest first, largest first; "reverse" is the opposite. Ties always fall back to A–Z.
    const flip = sortNow.reverse ? -1 : 1;
    const sizeOf = (n: NoteSummary) => {
      const r = recById.get(n.id);
      return (r?.textBytes ?? 0) + (r?.mediaBytes ?? 0);
    };
    const byTitle = (a: NoteSummary, b: NoteSummary) => a.title.localeCompare(b.title);
    const by: Record<Settings['noteSort'], (a: NoteSummary, b: NoteSummary) => number> = {
      title: (a, b) => flip * byTitle(a, b),
      updated: (a, b) => flip * b.updated.localeCompare(a.updated) || byTitle(a, b),
      created: (a, b) => flip * b.created.localeCompare(a.created) || byTitle(a, b),
      size: (a, b) => flip * (sizeOf(b) - sizeOf(a)) || byTitle(a, b),
    };
    return by[sortNow.by];
  }, [sortNow.by, sortNow.reverse, recById]);
  const recentCut = Date.now() - settings.recentDays * 86_400_000;
  const sourceNotes = useMemo(() => {
    if (view === 'folder') return [...notes].sort(noteOrder).map((n) => (n.snippet ? n : { ...n, snippet: recById.get(n.id)?.text.slice(0, 140) ?? '' }));
    const all = Object.values(allNotes);
    const byUpdated = (a: NoteSummary, b: NoteSummary) => b.updated.localeCompare(a.updated);
    if (view === 'favorites') return all.filter((n) => n.starred).sort(noteOrder);
    // Recently saved / opened: the notes of the last N days (Settings), but always at least the 10 newest.
    if (view === 'saved') return all.sort(byUpdated).filter((n, i) => i < RECENT_KEEP || Date.parse(n.updated) >= recentCut).slice(0, RECENT_LIMIT);
    if (view === 'opened')
      return recentEntries
        .filter((e, i) => i < RECENT_KEEP || e.at >= recentCut)
        .map((e) => allNotes[e.id])
        .filter((n): n is NoteSummary => !!n)
        .slice(0, RECENT_LIMIT);
    return all.sort(noteOrder);
  }, [view, notes, allNotes, recentEntries, noteOrder, recById, recentCut]);
  const favoriteCount = useMemo(() => Object.values(allNotes).filter((n) => n.starred).length, [allNotes]);
  // Search: words must all be found in the title, ID, bookmark names, attachment captions or text. In a folder it covers the subfolders too.
  const words = useMemo(() => findTerms(qRaw, listOpts.eachWord, listOpts.matchCase), [qRaw, listOpts.eachWord, listOpts.matchCase]);
  // The filter chips under the search box. They only exist while there are words, and start over when the box is emptied.
  const [listFilters, setListFilters] = useState<SearchFilters>(NO_FILTERS);
  useEffect(() => {
    if (!q) setListFilters(NO_FILTERS);
  }, [q]);
  const listSearch = useMemo(
    () => (q && sidx.records.length ? applyFilters(searchNotes(sidx.records, qRaw, view === 'folder' && listFilters.where === 'here' ? folder : '', listOpts), listFilters, Date.now()) : null),
    [q, qRaw, sidx.records, view, folder, listFilters, listOpts],
  );
  const hits = useMemo(() => {
    const map = new Map<string, SearchHit>();
    if (!listSearch) return map;
    const inList = view === 'folder' ? null : new Set(sourceNotes.map((n) => n.id));
    for (const { rec, hit } of listSearch.results) if (!inList || inList.has(rec.id)) map.set(rec.id, hit);
    return map;
  }, [listSearch, view, sourceNotes]);
  const visibleNotes = useMemo(() => {
    if (!q) return sourceNotes;
    if (sidx.records.length === 0) return sourceNotes.filter((n) => n.title.toLowerCase().includes(q) || n.id.toLowerCase().includes(q) || n.snippet.toLowerCase().includes(q));
    if (view === 'folder') {
      // best match first; notes of the folder that the index does not know yet are matched on what the list has
      const found = (listSearch?.results ?? []).map(({ rec }) => allNotes[rec.id]).filter((n): n is NoteSummary => !!n);
      const seen = new Set(found.map((n) => n.id));
      // notes of the folder that the index does not know yet are matched on what the list has (only when no filter is narrowing the search)
      const extra = differs(listFilters) ? [] : sourceNotes.filter((n) => !seen.has(n.id) && !recById.has(n.id) && (n.title + ' ' + n.id + ' ' + n.snippet).toLowerCase().includes(q));
      return [...found, ...extra];
    }
    return sourceNotes.filter((n) => hits.has(n.id));
  }, [sourceNotes, q, sidx.records, view, allNotes, recById, hits, listSearch, listFilters]);
  // an exact phrase found nothing here: how many notes of this list have all of its words somewhere
  const listAllWords = useMemo(() => {
    if (!q || listOpts.eachWord || visibleNotes.length > 0 || sidx.records.length === 0 || findTerms(qRaw, true).length < 2) return 0;
    const alt = applyFilters(searchNotes(sidx.records, qRaw, view === 'folder' && listFilters.where === 'here' ? folder : '', { ...listOpts, eachWord: true }), listFilters, Date.now()).results;
    const inList = view === 'folder' ? null : new Set(sourceNotes.map((n) => n.id));
    return alt.filter(({ rec }) => (inList ? inList.has(rec.id) : !!allNotes[rec.id])).length;
  }, [q, qRaw, listOpts, visibleNotes, sidx.records, view, folder, listFilters, sourceNotes, allNotes]);
  const stats = useMemo(() => textStats(editor?.body ?? ''), [editor?.body]);
  const backlinkItems = useMemo<NoteRef[]>(() => {
    if (!editor || editor.draft) return [];
    const id = editor.note.id;
    return Object.entries(linkGraph)
      .filter(([src, targets]) => src !== id && targets.includes(id) && noteIndex[src])
      .map(([src]) => noteIndex[src])
      .sort((a, b) => a.title.localeCompare(b.title));
  }, [editor?.note.id, editor?.draft, linkGraph, noteIndex]);
  useEffect(() => {
    indexControl.set({ status: sidx.status, update: () => void loadAll(), rebuild: () => void rebuildIndex() });
  }, [sidx.status, loadAll, rebuildIndex]);
  useEffect(() => () => indexControl.set(null), []);
  const indexReady = !crawling && allState === 'ready';

  // Folder sizes: the hover card reads the search index (never the storage), and the list header shows the selected folder's total.
  useEffect(() => {
    setFolderCardSource({ records: sidx.records, rootLabel, children: (p) => (ft.tree[p] ?? []).map((f) => f.name) });
    return () => setFolderCardSource(null);
  }, [sidx.records, rootLabel, ft.tree]);
  useEffect(() => {
    setNoteCardSource({ records: sidx.records, rootLabel });
    return () => setNoteCardSource(null);
  }, [sidx.records, rootLabel]);
  const [counting, setCounting] = useState<{ done: number; total: number } | null>(null);
  const folderTotals = useMemo(() => {
    if (view !== 'folder' || !sidx.status.hydrated || sidx.records.length === 0) return null;
    const st = folderStats(sidx.records, folder, folder ? folder.split('/').pop()! : rootLabel);
    return st.notesTotal > 0 ? st : null;
  }, [view, folder, sidx.records, sidx.status.hydrated, rootLabel]);
  /** Counts the notes of this folder (and below) whose files were never counted: one after another, two at a time. */
  const countIn = useCallback(async (path: string) => {
    const inside = (f: string) => path === '' || f === path || f.startsWith(path + '/');
    const todo = sidx.records.filter((r) => inside(r.folder) && (r.mediaBytes === undefined || r.textBytes === undefined));
    if (todo.length === 0 || counting) return;
    if (todo.length > 20 && !window.confirm(`Count ${todo.length} notes?\n\nEach note is read once (a few storage calls each). The number is kept in the note, so this is only needed once.`)) return;
    setCounting({ done: 0, total: todo.length });
    let done = 0;
    let failed = 0;
    const queue = [...todo];
    const worker = async () => {
      for (;;) {
        const r = queue.shift();
        if (!r) return;
        try {
          const { note } = await api.measureNote(r.folder, r.id);
          if (typeof note.size === 'number' && typeof note.mediaBytes === 'number') sidx.patch(r.id, { textBytes: note.size - note.mediaBytes, mediaBytes: note.mediaBytes });
          setEditor((cur) => (cur && cur.note.id === r.id ? { ...cur, note: { ...cur.note, size: note.size, mediaBytes: note.mediaBytes } } : cur));
        } catch (e) {
          failed++;
          if (e instanceof ApiError && e.status === 401) onUnauthorized();
        }
        done++;
        setCounting({ done, total: todo.length });
      }
    };
    await Promise.all([worker(), worker()]);
    setCounting(null);
    setNotice(failed ? { kind: 'err', text: `${failed} of ${todo.length} notes could not be counted. Try again later.` } : { kind: 'ok', text: `Counted ${todo.length} ${todo.length === 1 ? 'note' : 'notes'}.` });
  }, [sidx.records, sidx.patch, counting, onUnauthorized]);
  const countFolder = useCallback(() => countIn(folder), [countIn, folder]);
  // Settings > Storage reads the records and starts the count of the whole app through this.
  useEffect(() => {
    setStorageSource({ records: sidx.records, rootLabel, counting, countAll: () => void countIn('') });
    return () => setStorageSource(null);
  }, [sidx.records, rootLabel, counting, countIn]);
  const outgoingItems = useMemo(
    () => (editor ? extractLinkIds(editor.body, editor.draft ? undefined : editor.note.id).map((id) => ({ id, title: noteIndex[id]?.title ?? null })) : []),
    [editor?.body, editor?.note.id, editor?.draft, noteIndex],
  );
  const draftHere =
    !!editor?.draft &&
    (view === 'folder' ? editor.note.folder === folder : view === 'all' ? true : view === 'favorites' ? editor.starred : false);
  const pill =
    saveState === 'saving'
      ? ['saving', 'Saving…']
      : saveState === 'error'
        ? ['error', 'Save failed']
        : isDraft
          ? ['dirty', 'Not saved yet']
          : edited
            ? ['dirty', 'Draft modified']
            : ['saved', '✓ Saved'];
  const folderLabel = folder ? lastOf(folder) : rootLabel;
  const inFolderView = view === 'folder';
  const listLabel = inFolderView ? folderLabel : VIEW_TITLES[view];
  const listLoading = inFolderView ? notesLoading : allState !== 'ready' && sourceNotes.length === 0;

  return (
    <>
      {!status.ok && (
        <div className="banner err conn-banner" role="alert">
          <strong>{status.name}</strong> could not be reached: {status.message}
          <button type="button" className="banner-action" onClick={onRecheck}>
            Re-check
          </button>
        </div>
      )}

      {trDialog && (
        <TranscribeDialog
          file={trDialog.file}
          seconds={trDialog.seconds}
          replaces={trDialog.replaces}
          onClose={() => setTrDialog(null)}
          onStart={(lang) => {
            const file = trDialog.file;
            setTrDialog(null);
            startTranscribe(file, lang);
          }}
        />
      )}
      {pdfOpen && <PdfExportDialog defaults={pdfDefaults(settings)} isDraft={isDraft} onCancel={() => setPdfOpen(false)} onExport={exportPdf} />}
      {paletteOpen && (
        <CommandPalette
          records={sidx.records}
          rootLabel={rootLabel}
          actions={paletteActions}
          onOpenNote={(id) => void goToNote(id)}
          onClose={() => setPaletteOpen(false)}
        />
      )}
      {globalOpen && (
        <GlobalSearch
          records={sidx.records}
          status={sidx.status}
          rootLabel={rootLabel}
          currentFolder={view === 'folder' ? folder : editor && !isDraft ? editor.note.folder : folder}
          onClose={() => setGlobalOpen(false)}
          onOpen={(id, term, bookmark, searchOpts) => {
            setGlobalOpen(false);
            void goToNote(id, bookmark ? undefined : term, { bookmark, searchOpts });
          }}
        />
      )}

      <div className={`ws mv-${(view === 'trash' ? trash.selected : editor) ? mobileView : 'list'}`}>
        {notice && (
          <div className={`banner ${notice.kind} ws-notice`} role="alert">
            {notice.text}
            {notice.action && (
              <button type="button" className="banner-action" onClick={notice.action.run}>
                {notice.action.label}
              </button>
            )}
            {(notice.kind !== 'ok' || notice.dismissible) && (
              <button type="button" className="banner-action banner-x" aria-label="Dismiss" onClick={() => setNotice(null)}>
                ✕
              </button>
            )}
          </div>
        )}

        {/* ---- Pane 1: folders ---- */}
        {/* Only "Folders" has real content here. Every other selection (Favorites, Recently Saved/Opened, All
            Notes, Trash) has nothing to show in this pane — their notes live in pane 2 — so the pane auto-collapses
            itself to the thin strip rather than sitting there empty, reclaiming the full width. That auto-collapse
            is a local, visual thing only: it never writes to the persisted "foldersCollapsed" setting, which still
            means exactly what it always did (whether the user wants the pane hidden while actually on Folders). */}
        <aside className={`sidebar ${drawerOpen ? 'open' : ''} ${settings.foldersCollapsed || !inFolderView ? 'collapsed' : ''}`} aria-label="Folders">
          <div className="flyout-anchor" ref={flyoutWrapRef}>
            {flyoutOpen && (
              <FoldersFlyout
                view={view}
                favoriteCount={favoriteCount}
                globalSearchShortcut={sc.globalSearch}
                onShowFolders={() => selectFolder(folder)}
                onSelectView={selectView}
                onSearchAll={() => setGlobalOpen(true)}
                onOpenSettings={onOpenSettings}
                onClose={() => setFlyoutOpen(false)}
              />
            )}
          </div>
          <button
            type="button"
            className="sidebar-expand-btn"
            title={inFolderView ? 'Show the folders' : 'Open the folders menu'}
            aria-label={inFolderView ? 'Show the folders' : 'Open the folders menu'}
            onClick={() => (inFolderView ? updateSettings({ foldersCollapsed: false }) : setFlyoutOpen(true))}
          >
            <span aria-hidden="true">›</span>
            <span className="list-expand-label">{listLabel}</span>
          </button>
          <div className="sidebar-head">
            <button type="button" className="fly-btn" title="Folders menu" aria-label="Open the folders menu" aria-haspopup="menu" aria-expanded={flyoutOpen} onClick={() => setFlyoutOpen((o) => !o)}>
              ☰
            </button>
            <span className="sidebar-title" title={listLabel}>
              {listLabel}
            </span>
            <div className="sidebar-head-icons">
              <button type="button" className="bar-btn" title="Refresh (folders, the current list and all notes)" aria-label="Refresh" onClick={() => void refreshAll()}>
                <RefreshIcon />
              </button>
              <button type="button" className="sidebar-collapse-btn" title="Hide the folders (more room to write)" aria-label="Hide the folders" onClick={() => updateSettings({ foldersCollapsed: true })}>
                <ChevronLeftIcon />
              </button>
            </div>
          </div>
          {inFolderView && (
            <>
              <div className="sidebar-scroll" role="tree">
                <RootRow label={rootLabel} selected={folder === ''} onSelect={() => selectFolder('')} />
                <div className="tree-children">
                  <FolderRows
                    parent=""
                    tree={ft.tree}
                    expanded={ft.expanded}
                    selected={folder}
                    onToggle={(p) => void ft.toggle(p)}
                    onSelect={selectFolder}
                  />
                </div>
                {ft.tree[''] && ft.tree[''].length === 0 && <div className="tree-empty">No folders yet. Create one below.</div>}
              </div>
              <div className="sidebar-foot">
                <button type="button" onClick={() => setDialog({ kind: 'newFolder', parent: folder })} disabled={busy}>
                  + New Folder{folder ? ` in ${folderLabel}` : ''}
                </button>
                <div className="foot-actions">
                  <button type="button" disabled={!folder || busy} onClick={() => setDialog({ kind: 'renameFolder', path: folder })}>
                    Rename
                  </button>
                  <button type="button" disabled={!folder || busy} onClick={() => setDialog({ kind: 'moveFolder', path: folder })}>
                    Move
                  </button>
                  <button type="button" className="danger" disabled={!folder || busy} onClick={() => void deleteFolder()}>
                    Delete
                  </button>
                </div>
              </div>
            </>
          )}
        </aside>
        <div className={`drawer-backdrop ${drawerOpen ? 'open' : ''}`} onClick={onCloseDrawer} />

        {/* ---- Pane 2: notes in the selected folder ---- */}
        {view === 'trash' ? (
          <section className="listpane" aria-label="Trash">
            <div className="list-top">
              <div className="list-heading">
                <span>Trash</span>
              </div>
              <button type="button" className="btn-danger" onClick={() => void trash.empty()} disabled={trash.busy || trash.isEmpty || !trash.loaded}>
                Empty trash
              </button>
            </div>
            <TrashList t={trash} />
          </section>
        ) : (
        <section className="listpane list-collapsible" aria-label="Notes">
          <button type="button" className="list-expand-btn" title="Show the note list" aria-label="Show the note list" onClick={() => updateSettings({ listCollapsed: false })}>
            <span aria-hidden="true">›</span>
            <span className="list-expand-label">Notes</span>
          </button>
          <div className="list-top">
            <div className="list-heading">
              <span title={inFolderView ? folder || rootLabel : listLabel}>
                {inFolderView && <FolderIcon />}
                {listLabel}
              </span>
              <span className="list-heading-right">
                <span className="mono">
                  {visibleNotes.length} {visibleNotes.length === 1 ? 'note' : 'notes'}
                </span>
                {folderTotals &&
                  (folderTotals.uncounted > 0 ? (
                    <button
                      type="button"
                      className="list-size countable mono"
                      data-cn-card={`f:${folder}`}
                      data-testid="folder-size"
                      aria-label={`Count the ${folderTotals.uncounted} notes that are not counted yet`}
                      disabled={!!counting}
                      onClick={() => void countFolder()}
                    >
                      {counting ? `· Counting ${counting.done} of ${counting.total}…` : `· ≥ ${formatBytes(folderTotals.bytes)}`}
                    </button>
                  ) : (
                    <span className="list-size mono" data-cn-card={`f:${folder}`} data-testid="folder-size">
                      · {formatBytes(folderTotals.bytes)}
                    </span>
                  ))}
                <button type="button" className="list-collapse-btn" title="Hide the note list (more room to write)" aria-label="Hide the note list" onClick={() => updateSettings({ listCollapsed: true })}>
                  <ChevronLeftIcon />
                </button>
              </span>
            </div>
            <button
              type="button"
              className="btn-accent"
              onClick={() => (inFolderView ? startDraft() : setDialog({ kind: 'newNote' }))}
              disabled={busy}
            >
              + New Note
            </button>
            <div className="list-search-row">
              <input
                className="filter-input"
                type="search"
                placeholder={inFolderView ? 'Search this folder…' : 'Search this list…'}
                title={inFolderView ? 'Searches this folder and its subfolders' : undefined}
                aria-label={inFolderView ? 'Search notes in this folder and its subfolders' : 'Search notes in this list'}
                value={filter}
                list="cn-recent-searches"
                onChange={(e) => setFilter(e.target.value)}
                onBlur={() => rememberSearch(filter)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') rememberSearch(filter);
                  if (e.key === 'Escape') setFilter('');
                  if (e.key === 'ArrowDown') {
                    e.preventDefault();
                    document.querySelector<HTMLButtonElement>('.cards button.card-note')?.focus();
                  }
                }}
              />
              {(view === 'all' || view === 'folder' || view === 'favorites') && (
                <SortMenu
                  by={sortNow.by}
                  reverse={sortNow.reverse}
                  orderLabels={SORT_ORDER_LABELS}
                  changed={!!quickSort && (quickSort.by !== settings.noteSort || quickSort.reverse !== settings.noteSortReverse)}
                  note={inFolderView && q && sidx.records.length > 0 ? 'Search results: best match first' : undefined}
                  onBy={(by) => setQuickSort({ by, reverse: sortNow.reverse })}
                  onReverse={(reverse) => setQuickSort({ by: sortNow.by, reverse })}
                  onReset={() => setQuickSort(null)}
                />
              )}
            </div>
            <datalist id="cn-recent-searches">
              {readRecentSearches().map((r) => (
                <option key={r} value={r} />
              ))}
            </datalist>
            {q && (
              <ListFilterRow
                filters={listFilters}
                onFilters={setListFilters}
                showWhere={view === 'folder'}
                hereLabel={folder ? `In “${lastOf(folder)}” and below` : 'Top folder and below'}
                uncounted={listSearch?.uncounted ?? 0}
                opts={listOpts}
                onOpts={setListOpts}
              />
            )}
          </div>
          <div
            className="cards"
            onKeyDown={(e) => {
              if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
              const items = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>('button.card-note'));
              const i = items.indexOf(document.activeElement as HTMLButtonElement);
              if (i < 0) return;
              e.preventDefault();
              items[Math.max(0, Math.min(items.length - 1, i + (e.key === 'ArrowDown' ? 1 : -1)))]?.focus();
            }}
          >
            {listLoading && sourceNotes.length === 0 && (
              <div className="list-skeleton" role="status" aria-label="Loading notes" data-testid="list-skeleton">
                {[0, 1, 2, 3, 4].map((i) => (
                  <div className="sk-card" key={i} aria-hidden="true">
                    <div className="sk-line sk-title" style={{ width: `${55 + ((i * 13) % 30)}%` }} />
                    <div className="sk-line sk-meta" />
                    <div className="sk-line sk-text" style={{ width: `${70 + ((i * 7) % 25)}%` }} />
                  </div>
                ))}
              </div>
            )}
            {draftHere && editor && (
              <button type="button" className="card-note active draft" aria-current="true" onClick={() => titleRef.current?.focus()}>
                <div className="card-title">
                  {editor.starred && <StarIcon filled />}
                  <span>{editor.title || 'Untitled'}</span>
                  <span className="unsaved-dot" title="Not saved yet" role="img" aria-label="Not saved yet" />
                </div>
                <div className="card-meta">
                  <span className="mono id-chip new">Not saved yet</span>
                </div>
                {editor.body && <div className="card-snippet">{snippetOf(editor.body)}</div>}
              </button>
            )}
            {!listLoading && visibleNotes.length === 0 && !draftHere && (
              <div className="empty-list rich" data-testid="list-empty">
                {q ? <EmptySearchIcon className="el-ico" /> : view === 'favorites' ? <EmptyStarIcon className="el-ico" /> : view === 'opened' ? <EmptyClockIcon className="el-ico" /> : <EmptyNotesIcon className="el-ico" />}
                <div className="el-text">
                  {q
                    ? listAllWords > 0
                      ? (
                        <>
                          No notes with this exact phrase{optsText(listOpts) ? ` (${optsText(listOpts)} on)` : ''}.
                          <br />
                          {listAllWords} {listAllWords === 1 ? 'note contains' : 'notes contain'} all the words.{' '}
                          <button type="button" className="gs-show-all" data-testid="list-show-all" onClick={() => setListOpts({ ...listOpts, eachWord: true })}>
                            Show {listAllWords === 1 ? 'it' : 'them'}
                          </button>
                        </>
                      )
                      : 'No notes match this filter.'
                    : view === 'favorites'
                      ? 'No favorites yet. Open a note and click Star.'
                      : view === 'opened'
                        ? 'Notes you open will show up here.'
                        : inFolderView
                          ? 'No notes in this folder yet. Create one with New Note.'
                          : 'No notes yet. Create one with New Note.'}
                </div>
              </div>
            )}
            {visibleNotes.map((n) => {
              const active = editor?.note.id === n.id;
              return (
                <button
                  key={n.id}
                  type="button"
                  className={`card-note ${active ? 'active' : ''} ${opening === n.id ? 'opening' : ''}`}
                  aria-current={active ? 'true' : undefined}
                  data-cn-card={`n:${n.id}`}
                  onClick={() => void openNote(n)}
                >
                  <div className="card-title">
                    {(active && editor ? editor.starred : n.starred) && <StarIcon filled />}
                    {active && editor && !isDraft && (locked ? <EyeIcon className="card-mode display" /> : <PencilIcon className="card-mode edit" />)}
                    <span className="card-title-text">{active && editor ? editor.title || 'Untitled' : n.title}</span>
                    {active && unsaved && <span className="unsaved-dot" title="Unsaved changes" role="img" aria-label="Unsaved changes" />}
                  </div>
                  <div className="card-meta">
                    <span className="mono id-chip">{n.id}</span>
                    <span>{fmtDay(n.updated)}</span>
                    {!inFolderView && !q && <span className="card-folder">{n.folder ? lastOf(n.folder) : rootLabel}</span>}
                  </div>
                  {q && (inFolderView ? n.folder !== folder : true) && (
                    <div className="card-path">
                      {[rootLabel, ...n.folder.split('/').filter(Boolean)].join(' / ')}
                    </div>
                  )}
                  {q && hits.get(n.id) ? <HitLines hit={hits.get(n.id)!} words={words} snippet={n.snippet} mo={listMo} /> : n.snippet && <div className="card-snippet">{n.snippet}</div>}
                </button>
              );
            })}
            {inFolderView && truncated && <div className="empty-list">Large folder: previews are shown for the 40 most recent notes.</div>}
          </div>
        </section>
        )}

        {/* ---- Pane 3: editor ---- */}
        <main className="editor">
          {view === 'trash' ? (
            <TrashDetail t={trash} resolveTitle={resolveTitle} onBack={() => setMobileView('list')} />
          ) : !editor ? (
            <div className="empty-state">
              <EmptyNotesIcon className="es-ico" />
              <h2>Select a note</h2>
              <p>{inFolderView ? `Pick a note from the list, or create a new one in “${folderLabel}”.` : 'Pick a note from the list, or create a new one with New Note.'}</p>
            </div>
          ) : (
            <>
              <div className="editor-bar">
                <div className="group">
                  <button type="button" className="bar-btn back-btn" onClick={() => setMobileView('list')}>
                    ← Notes
                  </button>
                  <button
                    type="button"
                    className="bar-btn jump-back"
                    aria-label="Go back to where you jumped from"
                    title="Go back to where you jumped from"
                    disabled={!canGoBack}
                    onClick={() => void goBack()}
                  >
                    ← Back
                  </button>
                  <span
                    className="tip"
                    title={
                      isDraft
                        ? 'New notes are always in Edit mode'
                        : unsaved
                          ? 'Save your changes first, then switch to Display mode'
                          : locked
                            ? 'Display mode: click to switch to Edit mode'
                            : 'Edit mode: click to switch to Display mode'
                    }
                  >
                    <button
                      type="button"
                      className="bar-btn mode-btn"
                      data-mode={locked ? 'display' : 'edit'}
                      aria-pressed={!locked}
                      disabled={isDraft || unsaved}
                      onClick={toggleLock}
                    >
                      {locked ? <EyeIcon /> : <PencilIcon />}
                      {locked ? 'Display' : 'Edit'}
                    </button>
                  </span>
                  <button
                    type="button"
                    className="bar-btn"
                    aria-label="Export as PDF"
                    title="Export as a clean A4 PDF: the print window opens, choose “Save as PDF”"
                    disabled={!!opening}
                    onClick={startPdf}
                  >
                    PDF
                  </button>
                  <button
                    type="button"
                    className={`bar-btn ${find.open ? 'on' : ''}`}
                    aria-label="Find in this note"
                    aria-pressed={find.open}
                    title={`Find in this note${sc.noteSearch ? ` (${formatShortcut(sc.noteSearch)})` : ''}`}
                    onClick={() => (find.open ? closeFind() : openFind())}
                  >
                    ⌕
                  </button>
                  <button type="button" className={`bar-btn fmt-toggle ${fmtShown ? 'on' : ''}`} data-testid="fmt-toggle" aria-expanded={fmtShown} aria-label="Formatting tools" title="Show or hide the formatting tools" onClick={toggleFmt}>
                    <TextSizeIcon />
                    <span className="fmt-toggle-label">Format</span>
                  </button>
                  <div className="toc-wrap" ref={tocWrapRef}>
                    <button type="button" className={`bar-btn ${tocOpen ? 'on' : ''}`} aria-expanded={tocOpen} onClick={() => setTocOpen((o) => !o)}>
                      ≡ TOC{headings.length > 0 ? ` (${headings.length})` : ''}
                    </button>
                    {tocOpen && <TocPopover headings={headings} current={rtState.section} onJump={jumpToHeading} onFoldAll={(on) => rt.current?.foldAll(on)} onClose={() => setTocOpen(false)} />}
                  </div>
                  <button
                    type="button"
                    className={`bar-btn ${focusMode ? 'on' : ''}`}
                    aria-pressed={focusMode}
                    title={`Focus mode: hide everything but the note (${formatShortcut(sc.focus)})`}
                    onClick={() => setFocusMode((f) => !f)}
                  >
                    {focusMode ? 'Exit focus' : 'Focus'}
                  </button>
                  <span className="tip" title={unsaved ? 'Save the note first' : undefined}>
                    <button type="button" className="bar-btn" disabled={unsaved} onClick={() => setDialog({ kind: 'moveNote' })}>
                      Move
                    </button>
                  </span>
                  <span
                    className="tip"
                    title={isDraft ? 'A new note has nothing to trash yet. Discard it instead.' : locked ? 'Switch to Edit mode first' : unsaved ? 'Save or discard your changes first' : undefined}
                  >
                    <button type="button" className="bar-btn danger" disabled={isDraft || unsaved || locked} onClick={() => void trashNote()}>
                      Trash
                    </button>
                  </span>
                </div>
                <div className="group">
                  <span className="tip" title={isDraft ? 'Throw this new note away' : unsaved ? 'Go back to the last saved version' : 'Nothing to discard'}>
                    <button type="button" className="bar-btn danger discard-btn" disabled={!unsaved || saveState === 'saving'} onClick={discardChanges}>
                      Discard
                    </button>
                  </span>
                  <span className={`save-pill ${pill[0]}`} role="status">
                    <span className="dot" />
                    {pill[1]}
                  </span>
                  <button type="button" className="primary save-btn" onClick={requestSave} disabled={!unsaved || saveState === 'saving'}>
                    {`Save (${formatShortcut(sc.save)})`}
                  </button>
                </div>
              </div>

              {upload && (
                <div className="upload-progress" role="status" aria-live="polite" data-testid="upload-progress">
                  <div className="upload-top">
                  <div className="upload-title">
                    {stopping ? (
                      <>Stopping {upload.name}…</>
                    ) : upload.stage === 'syncing' && upload.sent >= upload.total ? (
                      <>Syncing to {status.name}…</>
                    ) : (
                      <>
                        Uploading {upload.name}
                        {upload.count > 1 ? ` (file ${upload.index} of ${upload.count})` : ''}
                      </>
                    )}
                  </div>
                  {upload.stage === 'sending' && !cancelAsk && !stopping && (
                    <button type="button" className="upload-cancel" data-testid="upload-cancel" onClick={() => setCancelAsk(true)}>
                      Cancel
                    </button>
                  )}
                  </div>
                  <div className="upload-bar" aria-hidden="true">
                    <div className="upload-bar-fill" style={{ width: `${progressPercent(upload)}%` }} />
                  </div>
                  <div className="upload-detail">
                    {stopping ? 'Removing the parts already sent from your storage' : upload.stage === 'syncing' ? `Sent to the server · waiting for ${status.name} to confirm` : sendingText(upload)}
                  </div>
                  {stopping ? null : cancelAsk && upload.stage === 'sending' ? (
                    <div className="upload-ask" role="alertdialog" aria-label="Stop this upload?" data-testid="upload-ask">
                      <span>Stop this upload?</span>
                      <span className="upload-ask-btns">
                        <button type="button" data-testid="upload-keep-going" onClick={() => setCancelAsk(false)}>
                          Keep uploading
                        </button>
                        <button type="button" className="primary" data-testid="upload-stop" onClick={() => {
                          setStopping(true);
                          uploadAbort.current?.abort();
                        }}>
                          Stop upload
                        </button>
                      </span>
                    </div>
                  ) : (
                    <div className="upload-keep">Keep this tab open until it says “Saved”.</div>
                  )}
                </div>
              )}

              <div className={`tb-wrap ${fmtShown ? 'fmt-open' : ''} ${locked ? 'is-locked' : ''}`} data-testid="tb-wrap">
              <EditorToolbar
                disabled={!canFormat}
                disabledReason={locked ? 'switch to Edit mode' : 'loading'}
                canUndo={rtState.canUndo}
                canRedo={rtState.canRedo}
                inTable={rtState.inTable}
                onTableOp={(op) => rt.current?.tableOp(op)}
                callout={rtState.callout}
                checklist={rtState.checklist}
                block={{
                  calloutKind: (k) => rt.current?.calloutKind(k),
                  calloutTitle: (t) => rt.current?.calloutTitle(t),
                  calloutRemove: () => rt.current?.calloutRemove(),
                  checklistAll: (d) => rt.current?.checklistAll(d),
                  checklistClearDone: () => rt.current?.checklistClearDone(),
                }}
                format={rtState.format}
                onUndo={() => rt.current?.undo()}
                onRedo={() => rt.current?.redo()}
                onHeading={tbHeading}
                onFamily={tbFamily}
                onSize={tbSize}
                onAlign={tbAlign}
                onLineSpacing={tbSpacing}
                titleAlign={editor?.titleAlign ?? 'left'}
                onTitleAlign={tbTitleAlign}
                onBold={() => rt.current?.bold()}
                onItalic={() => rt.current?.italic()}
                onUnderline={() => rt.current?.underline()}
                onStrike={() => rt.current?.strike()}
                onCode={() => rt.current?.code()}
                onCodeBlock={() => rt.current?.codeBlock()}
                onQuote={() => rt.current?.quote()}
                onHighlight={(sticky) => rt.current?.highlight(sticky)}
                onHighlightColor={(c) => rt.current?.highlightColor(c)}
                hlColor={rtState.hlColor}
                highlighter={rtState.highlighter}
                onClearFormat={() => rt.current?.clearFormat()}
                onFormatPainter={(sticky) => rt.current?.formatPainter(sticky)}
                painterOn={rtState.painter}
                onBulletList={() => rt.current?.bulletList()}
                onOrderedList={() => rt.current?.orderedList()}
                onChecklist={() => rt.current?.checklist()}
                onTable={() => rt.current?.table()}
                onCallout={() => rt.current?.callout()}
                onSection={() => rt.current?.section()}
                sectionFull={rtState.sectionDepth >= settings.sectionMaxDepth}
                sectionMax={settings.sectionMaxDepth}
                onLinkNote={() => rt.current?.trigger('>>>')}
                onSlash={() => rt.current?.trigger('/')}
                onBookmark={(label) => void addBookmark(label)}
                bookmarks={bookmarks}
                linkNotes={linkNotes}
                linkIndexing={linkIndexing}
                onRenameBookmark={(id, label) => rt.current?.renameBookmark(id, label)}
                onDeleteBookmark={(id) => rt.current?.deleteBookmark(id)}
                onGoToBookmark={(id) => rt.current?.goToBookmark(id)}
                getLinkContext={() => rt.current?.linkContext() ?? { text: '', href: null }}
                onApplyLink={(text, href) => rt.current?.applyLink(text, href)}
                onRemoveLink={() => rt.current?.removeLink()}
                onLinkPopClosed={() => rt.current?.focus()}
                recordPhase={voice.phase}
                recordSeconds={voice.seconds}
                voiceTypePhase={vt.phase}
                onVoiceType={voiceTypePress}
                onRewrite={(m) => rw.open(m)}
                onRewritePrepare={() => rt.current?.rememberHighlight()}
                onRecord={() => {
                  if (voice.phase === 'idle') voice.open();
                  else if (voice.phase === 'ready') voice.close();
                  else document.querySelector('[data-testid="recbar"], [data-testid="rec-review"]')?.scrollIntoView({ block: 'nearest' });
                }}
                onAttach={(files) => attachRef.current(files)}
                onEmbed={(src, height, caption, width) => rt.current?.insertEmbed(src, height, caption, width)}
              />
              </div>
              {recordBackup && <RecoveryBanner voice={voice} />}
              <RecorderPanel voice={voice} editable={canFormat} />
              <VoiceTypingBar vt={vt} />
              <RewriteBar rw={rw} onOpenSettings={() => onOpenSettings('ai')} />

              {resume && (
                <div className="resume-bar" role="status" data-testid="resume-bar">
                  <span className="resume-text">
                    You were here <strong>{ago(resume.left)}</strong>
                    {resume.place.head?.t ? (
                      <>
                        , under <strong>{resume.place.head.t}</strong>
                      </>
                    ) : null}
                  </span>
                  <button
                    type="button"
                    className="bar-btn resume-go"
                    data-testid="resume-go"
                    onClick={() => {
                      rt.current?.goToPlace(resume.place);
                      setResume(null);
                    }}
                  >
                    Go there
                  </button>
                  <button
                    type="button"
                    className="bar-btn"
                    data-testid="resume-dismiss"
                    title="Forget where I was in this note"
                    onClick={() => {
                      if (editor && !editor.draft) writeMemory(editor.note.id, { pos: undefined });
                      setResume(null);
                    }}
                  >
                    Dismiss
                  </button>
                  <button type="button" className="bar-btn resume-x" aria-label="Hide this" onClick={() => setResume(null)}>
                    ✕
                  </button>
                </div>
              )}
              {locked && (settings.readingProgress || settings.readingTimeLeft) && <ReadingProgress words={stats.words} resetKey={editorKey} line={settings.readingProgress} label={settings.readingTimeLeft} />}
              <div className="editor-scroll">
                {find.open && (
                    <div className="note-find-anchor">
                    <div className="note-find" role="search">
                      <input
                        type="text"
                        ref={findInputRef}
                        placeholder="Find in this note…"
                        aria-label="Find in this note"
                        value={find.text}
                        onChange={(e) => setFind((f) => ({ ...f, text: e.target.value.replace(/\n/g, ' ') }))}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            stepFind(e.shiftKey ? -1 : 1);
                          } else if (e.key === 'Escape') {
                            e.preventDefault();
                            e.stopPropagation();
                            closeFind();
                            rt.current?.focus();
                          }
                        }}
                      />
                      <SearchToggles
                        value={findOpts}
                        onChange={(o: SearchOpts) => setFindOpts(o)}
                        labels
                        testId="find-toggles"
                      />
                      <span className="nf-count" aria-live="polite">
                        {find.text.trim() ? (find.count ? `${find.current} of ${find.count}` : 'No matches') : ''}
                      </span>
                      <button type="button" className="bar-btn" aria-label="Previous match" disabled={!find.count} onClick={() => stepFind(-1)}>↑</button>
                      <button type="button" className="bar-btn" aria-label="Next match" disabled={!find.count} onClick={() => stepFind(1)}>↓</button>
                      <button type="button" className="bar-btn" aria-label="Close find" onClick={closeFind}>✕</button>
                    </div>
                    </div>
                  )}
                <div className="editor-inner" data-reading={locked ? 'on' : 'off'}>
                  <div className="crumbs">
                    <span>{[rootLabel, ...editor.note.folder.split('/').filter(Boolean)].join(' / ')}</span>
                    <span>•</span>
                    <span className={`mono id-chip ${isDraft ? 'new' : ''}`}>{isDraft ? 'Not saved yet' : editor.note.id}</span>
                    {!isDraft && (
                      <button type="button" className="copy-link" title="Copy a link to this note (paste it into another note)" onClick={() => void copyLink(editor.note.id)}>
                        Copy link
                      </button>
                    )}
                    {!isDraft && (
                      <>
                        <span>•</span>
                        {typeof editor.note.size === 'number' ? (
                          <span
                            className="note-size"
                            data-testid="note-size"
                            title={`Note text ${formatBytes(editor.note.size - (editor.note.mediaBytes ?? 0))} + files ${formatBytes(editor.note.mediaBytes ?? 0)}, as of the last save`}
                          >
                            Size {formatBytes(editor.note.size)}
                          </span>
                        ) : (
                          <button
                            type="button"
                            className="copy-link"
                            data-testid="note-size-show"
                            disabled={sizeBusy}
                            title="Count this note's text and files (once; it is kept and updated at every save)"
                            onClick={() => {
                              const n = editor.note;
                              setSizeBusy(true);
                              void recount(n.folder, n.id, n.bundle).finally(() => setSizeBusy(false));
                            }}
                          >
                            {sizeBusy ? 'Counting…' : 'Show size'}
                          </button>
                        )}
                        <NoteInfoButton
                          cloud={{ checkedAt: checkedAt[editor.note.id], check: checkNow, blocked: checkBlock ?? undefined }}
                          info={() => ({
                            id: editor.note.id,
                            title: editor.title,
                            path: [rootLabel, ...editor.note.folder.split('/').filter(Boolean)].join(' / '),
                            created: editor.note.created,
                            updated: editor.note.updated,
                            size: editor.note.size,
                            mediaBytes: editor.note.mediaBytes,
                            words: stats.words,
                            linksOut: outgoingItems.length,
                            linksIn: backlinkItems.length,
                            folds: rt.current?.getFolds().length ?? 0,
                          })}
                        />
                      </>
                    )}
                    <span>•</span>
                    <button
                      type="button"
                      className={`star-btn ${editor.starred ? 'on' : ''}`}
                      aria-pressed={editor.starred}
                      disabled={starBusy}
                      onClick={() => (locked ? void toggleStarLocked() : setEditor((cur) => (cur ? { ...cur, starred: !cur.starred } : cur)))}
                    >
                      <StarIcon filled={editor.starred} />
                      {editor.starred ? 'Starred' : 'Star'}
                    </button>
                  </div>
                  <input
                    ref={titleRef}
                    className="note-title"
                    data-align={editor.titleAlign}
                    aria-label="Note title"
                    placeholder="Untitled"
                    value={editor.title}
                    maxLength={200}
                    readOnly={readOnly}
                    aria-invalid={titleError ? true : undefined}
                    aria-describedby={titleError ? 'title-error' : undefined}
                    onChange={(e) => {
                      const value = e.target.value; // read now, not inside the updater
                      setTitleError(null);
                      setEditor((cur) => (cur ? { ...cur, title: value } : cur));
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        rt.current?.focus('start');
                      }
                    }}
                  />
                  {titleError && (
                    <div id="title-error" className="field-error" role="alert">
                      {titleError}
                    </div>
                  )}
                  {editor.draft && settings.templatesOn && settings.templates.length > 0 && !editor.body && !editor.title && templateDone !== editor.draftKey && (
                    <div className="tpl-strip" data-testid="templates" role="group" aria-label="Start from a template">
                      <span className="tpl-label">Start with</span>
                      {[{ id: 'blank', label: 'Blank', title: '', body: '' } as NoteTemplate, ...settings.templates].map((t) => (
                        <button
                          key={t.id}
                          type="button"
                          className="sf-chip tpl-chip"
                          data-testid={`tpl-${t.id}`}
                          onClick={() => {
                            setTemplateDone(editor.draftKey ?? '');
                            if (t.id === 'blank') return rt.current?.focus('start');
                            const body = t.body;
                            const title = templateTitle(t);
                            setEditor((cur) => (cur && cur.draft ? { ...cur, title, body } : cur));
                            setHistoryEpoch((n) => n + 1); // the editor starts again from the template text
                            window.setTimeout(() => rt.current?.focus('start'), 60);
                          }}
                        >
                          {t.label}
                        </button>
                      ))}
                    </div>
                  )}
                  <RichEditor
                    key={`${editorKey}:${historyEpoch}`}
                    spellcheck={settings.spellcheck}
                    imageView={settings.imageView}
                    captionAlign={settings.captionAlign}
                    sectionMaxDepth={settings.sectionMaxDepth}
                    onNotice={(text) => setNotice({ kind: 'err', text })}
                    initialSections={!editor.draft && settings.rememberFolds ? readMemory(editor.note.id)?.sections : undefined}
                    initialCodes={!editor.draft && settings.rememberFolds ? readMemory(editor.note.id)?.codes : undefined}
                    onCodesChange={(c) => {
                      if (!editor.draft && settingsRef.current.rememberFolds) writeMemory(editor.note.id, { codes: c });
                    }}
                    onSectionsChange={(c) => {
                      if (!editor.draft && settingsRef.current.rememberFolds) writeMemory(editor.note.id, { sections: c });
                    }}
                    initialFolds={!editor.draft && settings.rememberFolds ? readMemory(editor.note.id)?.folds : undefined}
                    onFoldsChange={(f) => {
                      if (!editor.draft && settingsRef.current.rememberFolds) writeMemory(editor.note.id, { folds: f });
                    }}
                    onPlace={(p) => {
                      if (editor.draft || settingsRef.current.resumeMode === 'off') return;
                      writeMemory(editor.note.id, { pos: p.pos > 1 ? p.pos : undefined, head: p.head, left: Date.now() });
                    }}
                    ref={rt}
                    initialMarkdown={editor.body}
                    editable={canFormat}
                    placeholder="Start writing… Type / for blocks, or >>> to link another note."
                    notes={indexList}
                    linkNotes={linkNotes}
                    linkIndexing={linkIndexing}
                    selfId={editor.draft ? undefined : editor.note.id}
                    resolveTitle={resolveTitle}
                    transcribe={trHooks}
                    onRewriteSection={(scope, m) => {
                      if (canFormatRef.current) rw.open(m, scope);
                    }}
                    onRemoveBlocked={() => setNotice({ kind: 'err', text: 'This file is being uploaded. Press Cancel on the upload card to remove it.' })}
                    confirmRemoveMedia={(file, caption) =>
                      mediaStore.isPending(file) ||
                      trHooks.running().includes(file) || // the guard asks instead, saying the transcription would stop
                      window.confirm(
                        `Remove this ${{ audio: 'recording', video: 'video', image: 'picture', file: 'file' }[mediaKind(file)]}${caption ? ` ("${caption}")` : ''} from the note?\n\nWhen you save, the file is also deleted from your cloud storage. Until then you can still discard the change.`,
                      )
                    }
                    onFiles={(files, at) => attachRef.current(files, at)}
                    mediaDownloadSrc={(file) => mediaStore.urlFor(file) ?? (editor.draft ? '' : api.mediaUrl(editor.note.folder, editor.note.id, file, true, editor.note.bundle, editor.note.updated))}
                    mediaSrc={(file) => mediaStore.urlFor(file) ?? (editor.draft ? '' : (pictureCache.urlFor(editor.note.id, file) ?? api.mediaUrl(editor.note.folder, editor.note.id, file, false, editor.note.bundle, editor.note.updated)))}
                    indexReady={indexReady}
                    onOpenNote={(id) => void goToNote(id)}
                    onOpenLink={openInternalLink}
                    onBookmarkHere={(label) => void addBookmark(label)}
                    onDoc={onDoc}
                    onState={setRtState}
                  />
                  <Backlinks
                    items={backlinkItems}
                    outgoing={outgoingItems}
                    open={backlinksOpen}
                    pending={scanLeft}
                    indexing={crawling || scanning}
                    failed={scanFailed}
                    isDraft={isDraft}
                    onToggle={() => setBacklinksOpen((o) => !o)}
                    onOpenNote={(id) => void goToNote(id)}
                    onRescan={() => void scanLinks(true)}
                  />
                </div>
              </div>

              <footer className={`statusbar${rtState.selection ? ' has-sel' : ''}`}>
                <span className="mono">
                  {stats.words} words • {stats.chars.toLocaleString()} chars • {stats.minutes === 0 ? '0 min read' : `~${stats.minutes} min read`}
                </span>
                <span className="mono status-mid">
                  {rtState.selection ? `${rtState.selection.words} ${rtState.selection.words === 1 ? 'word' : 'words'}, ${rtState.selection.chars.toLocaleString()} chars selected` : ''}
                </span>
                <span className="mono">
                  {isDraft
                    ? 'New note • ID assigned on first Save'
                    : `Created ${fmtDateTime(editor.note.created)} • Updated ${fmtDateTime(editor.note.updated)}`}
                </span>
              </footer>

            </>
          )}
        </main>
      </div>

      {dialog?.kind === 'newFolder' && (
        <NameDialog
          title="New folder"
          label="Folder name"
          initial=""
          submitLabel="Create folder"
          hint={dialog.parent ? `It will be created inside “${lastOf(dialog.parent)}”.` : `It will be created in “${rootLabel}”.`}
          onSubmit={(v) => submitNewFolder(dialog.parent, v)}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog?.kind === 'newFolderName' && (
        <NameDialog
          title="New folder"
          label="Folder name"
          initial=""
          submitLabel="Next: choose where"
          hint="In the next step you choose the folder it is created in."
          onSubmit={async (v) => {
            const name = v.trim();
            if (!name) return 'Type a name for the new folder.';
            if (/[\\/]/.test(name)) return 'A folder name cannot contain / or \\.';
            setDialog({ kind: 'newFolderWhere', name });
            return null;
          }}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog?.kind === 'newFolderWhere' && (
        <MoveDialog
          title="New folder"
          subject={dialog.name}
          intro={`Choose where “${dialog.name}” is created.`}
          targetPrefix="Create in"
          submitLabel="Create folder"
          rootLabel={rootLabel}
          excludePath={null}
          currentParent={null}
          initial={currentFolderNow}
          onSubmit={(dest) => submitNewFolder(dest, dialog.name)}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog?.kind === 'renameFolder' && (
        <NameDialog
          title="Rename folder"
          label="Folder name"
          initial={lastOf(dialog.path)}
          submitLabel="Rename"
          hint="Names must be unique within the same parent folder (not case-sensitive)."
          onSubmit={(v) => submitRenameFolder(dialog.path, v)}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog?.kind === 'moveFolder' && (
        <MoveDialog
          title="Move folder"
          subject={lastOf(dialog.path)}
          rootLabel={rootLabel}
          excludePath={dialog.path}
          currentParent={parentOf(dialog.path)}
          onSubmit={(dest) => submitMoveFolder(dialog.path, dest)}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog?.kind === 'shortcuts' && <ShortcutsSheet shortcuts={settings.shortcuts} onClose={() => setDialog(null)} />}
      {dialog?.kind === 'newNote' && (
        <MoveDialog
          title="New note"
          subject="the new note"
          intro="Choose the folder for your new note. Nothing is created until you save it."
          targetPrefix="Create in"
          submitLabel="Start note"
          rootLabel={rootLabel}
          excludePath={null}
          currentParent={null}
          initial={currentFolderNow}
          onSubmit={async (dest) => {
            setDialog(null);
            if (view !== 'folder') selectFolder(dest);
            startDraft(dest);
            return null;
          }}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog?.kind === 'moveNote' && editor && (
        <MoveDialog
          title="Move note"
          subject={`${editor.note.id} ${editor.note.title}`}
          rootLabel={rootLabel}
          excludePath={null}
          currentParent={editor.note.folder}
          onSubmit={submitMoveNote}
          onClose={() => setDialog(null)}
        />
      )}
    </>
  );
}

// ---------------------------------------------------------------------------
// App shell: auth gate, top bar, theme, settings
// ---------------------------------------------------------------------------
/** A new version of the app is ready: a small card at the bottom of any screen (also the sign-in screen) offers Reload. */
function UpdateBar({ unsavedRef }: { unsavedRef: React.MutableRefObject<boolean> }) {
  const [ready, setReady] = useState(false);
  const [hint, setHint] = useState('');
  useEffect(() => onUpdateReady(() => setReady(true)), []);
  if (!ready) return null;
  return (
    <div className="update-bar" role="status" data-testid="update-bar">
      <span>{hint || 'A new version of CloudNotes is ready.'}</span>
      <button type="button" className="bar-btn" onClick={() => (unsavedRef.current ? setHint('Save or discard your changes first, then reload to get the new version.') : applyUpdate())}>
        Reload
      </button>
      <button type="button" className="bar-btn" onClick={() => setReady(false)}>
        Later
      </button>
    </div>
  );
}

export function App() {
  const unsavedRef = useRef(false);
  return (
    <>
      <AppMain unsavedRef={unsavedRef} />
      <UpdateBar unsavedRef={unsavedRef} />
    </>
  );
}

function AppMain({ unsavedRef }: { unsavedRef: React.MutableRefObject<boolean> }) {
  const [auth, setAuth] = useState<AuthState>('checking');
  const [davStatus, setDavStatus] = useState<WebDavStatus | null>(null);
  const [statusError, setStatusError] = useState<string | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  /** Which Settings tab to open on; empty means the usual first tab. */
  const [settingsTab, setSettingsTab] = useState<SettingsTabId | undefined>(undefined);
  const openSettings = useCallback((tab?: SettingsTabId) => {
    setSettingsTab(tab);
    setSettingsOpen(true);
  }, []);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [theme, setTheme] = useState<ThemeId>(initialTheme);
  const [tourOpen, setTourOpen] = useState(false);
  const closeTour = useCallback(() => {
    markTourSeen();
    setTourOpen(false);
  }, []);
  // The first-run tour: once per browser, when the real layout is on screen. "Take the tour" in the command palette replays it.
  useEffect(() => {
    if (!davStatus?.configured || tourSeen()) return;
    const t = window.setTimeout(() => {
      if (!appLock.get().locked && !tourSeen() && tourCanRun()) setTourOpen(true);
    }, 1200);
    return () => window.clearTimeout(t);
  }, [davStatus?.configured]);
  useEffect(() => {
    const on = () => {
      if (tourCanRun()) setTourOpen(true);
    };
    window.addEventListener('cn-start-tour', on);
    return () => window.removeEventListener('cn-start-tour', on);
  }, []);
  const unsavedLabelRef = useRef('');
  const [hasUnsaved, setHasUnsaved] = useState(false);
  const handleDirtyChange = useCallback((dirty: boolean, label: string) => {
    unsavedRef.current = dirty;
    unsavedLabelRef.current = label;
    setHasUnsaved(dirty);
  }, []);
  /** Asks before an action that would throw away the open note's unsaved edits (logout, changing the cloud storage). */
  const confirmLeave = useCallback((action: string): boolean => {
    if (!unsavedRef.current) return true;
    return window.confirm(
      `The open ${unsavedLabelRef.current || 'note'} has unsaved changes.\n\n${action} and discard them?\n\nChoose Cancel to keep editing, then save the note first.`,
    );
  }, []);

  useEffect(() => {
    applyTheme(theme);
  }, [theme]);
  // The command palette switches the theme through this event, so the theme buttons stay in step.
  useEffect(() => {
    const on = (e: Event) => {
      const id = (e as CustomEvent<string>).detail;
      if (THEMES.some((t) => t.id === id)) setTheme(id as ThemeId);
    };
    const next = () => setTheme((cur) => THEMES[(THEMES.findIndex((t) => t.id === cur) + 1) % THEMES.length].id);
    window.addEventListener('cn-set-theme', on);
    window.addEventListener('cn-next-theme', next);
    return () => {
      window.removeEventListener('cn-set-theme', on);
      window.removeEventListener('cn-next-theme', next);
    };
  }, []);

  const refreshStatus = useCallback(async () => {
    setStatusError(null);
    try {
      setDavStatus(await api.webdavStatus());
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) {
        setAuth('signed_out');
      } else {
        setStatusError(e instanceof Error ? e.message : 'Could not check the cloud connection.');
      }
    }
  }, []);

  const checkSession = useCallback(() => {
    setAuth('checking');
    api
      .session()
      .then((res) => {
        if (res.authenticated) {
          // A reload while the screen was locked comes back locked (F5 is not a way around the PIN).
          appLock.boot(!!res.locked);
          void appLock.refresh();
          setAuth('signed_in');
          refreshStatus();
        } else {
          setAuth('signed_out');
        }
      })
      .catch(() => setAuth('unreachable')); // no connection (or the server is down): not the same as being signed out
  }, [refreshStatus]);
  useEffect(() => checkSession(), [checkSession]);

  const lock = useAppLock();
  const appSettings = useSettings();
  useAutoLock(auth === 'signed_in' && lock.enabled && !lock.locked, lock.config);

  const handleUnauthorized = useCallback(() => {
    appLock.reset();
    setDavStatus(null);
    setSettingsOpen(false);
    setAuth('signed_out');
  }, []);

  async function handleLogout() {
    if (!confirmLeave('Log out')) return;
    try {
      await api.logout();
    } finally {
      appLock.reset();
      await wipeIndex(); // the saved search index is private to this sign-in
      wipeMemory();
      clearRecentSearches();
      clearSearchOpts();
      await wipeNoteCache(); // so are the saved copies of your notes and pictures
      pictureCache.forgetMemory();
      setDavStatus(null);
      setSettingsOpen(false);
      setDrawerOpen(false);
      setAuth('signed_out');
    }
  }

  if (auth === 'unreachable') {
    return (
      <div className="auth-wrap">
        <div className="auth-card" data-testid="unreachable">
          <h1 className="auth-title">Can’t reach CloudNotes</h1>
          <p style={{ color: 'var(--muted)' }}>You seem to be offline, or the server is not answering. Your notes are safe. Check the connection and try again.</p>
          <button type="button" className="primary" style={{ width: '100%' }} onClick={checkSession}>
            Try again
          </button>
        </div>
      </div>
    );
  }

  if (auth === 'checking') {
    return (
      <div className="auth-wrap">
        <div className="auth-card">
          <p style={{ margin: 0, color: 'var(--muted)' }}>Checking session…</p>
        </div>
      </div>
    );
  }

  if (auth === 'signed_out') {
    return (
      <LoginScreen
        onSuccess={() => {
          setAuth('signed_in');
          refreshStatus();
        }}
      />
    );
  }

  const pillClass = !davStatus?.configured ? 'pill warn' : davStatus.ok ? 'pill ok' : 'pill warn';
  const pillText = !davStatus
    ? '☁ Checking…'
    : !davStatus.configured
      ? '☁ Not Connected'
      : davStatus.ok
        ? `☁ ${davStatus.name} ✓`
        : `☁ ${davStatus.name} !`;

  return (
    <div className="shell">
      <header className="topbar">
        <div className="topbar-left">
          <button type="button" className="menu-btn" aria-label="Show folders" onClick={() => setDrawerOpen((o) => !o)}>
            ☰
          </button>
          <div className="brand">
            <img className="logo" src="/logo.png" alt="" height={28} />
            <span>CloudNotes</span>
          </div>
          {davStatus?.configured ? (
            <SyncChip
              className={pillClass}
              text={pillText}
              title={davStatus.message ?? 'Sync status'}
              connected={!!davStatus.ok}
              storageName={davStatus.name ?? 'Cloud storage'}
              storageMessage={davStatus.message}
              unsavedLabel={hasUnsaved ? unsavedLabelRef.current || 'note' : ''}
              onRecheck={refreshStatus}
              onOpenSettings={() => openSettings('cloud')}
            />
          ) : (
            <button type="button" className={pillClass} onClick={() => openSettings('cloud')} title={davStatus?.message ?? 'Configure WebDAV storage'}>
              {pillText}
            </button>
          )}
        </div>
        <div className="topbar-right">
          <div className="theme-switch" role="group" aria-label="Theme">
            {THEMES.map((t) => (
              <button
                key={t.id}
                type="button"
                className={`swatch ${t.id} ${theme === t.id ? 'active' : ''}`}
                title={t.label}
                aria-label={`${t.label} theme`}
                aria-pressed={theme === t.id}
                onClick={() => setTheme(t.id)}
              />
            ))}
          </div>
          {lock.enabled && (
            <button
              type="button"
              className="top-btn"
              data-testid="applock-btn"
              title={`Lock now (App Lock)${appSettings.shortcuts.lockApp ? ` (${formatShortcut(appSettings.shortcuts.lockApp)})` : ''}`}
              aria-label="Lock now (App Lock)"
              onClick={() => void appLock.lockNow()}
            >
              <AppLockIcon /> <span className="label">App Lock</span>
            </button>
          )}
          <button type="button" className="top-btn logout" onClick={handleLogout}>
            <PowerIcon /> <span className="label">Logout</span>
          </button>
        </div>
      </header>

      {statusError ? (
        <main className="ws">
          <div className="empty-state">
            <h2>Could not check your cloud storage</h2>
            <p>{statusError}</p>
            <button type="button" className="primary" onClick={refreshStatus}>
              Try again
            </button>
          </div>
        </main>
      ) : !davStatus ? (
        <main className="ws">
          <div className="empty-state">
            <p>Checking cloud connection…</p>
          </div>
        </main>
      ) : !davStatus.configured ? (
        <main className="ws">
          <div className="empty-state">
            <h2>Connect your cloud storage</h2>
            <p>CloudNotes keeps your notes in your own WebDAV storage (Koofr, Nextcloud and others). Add a profile to start.</p>
            <button type="button" className="primary" onClick={() => openSettings('cloud')}>
              Open Cloud Storage settings
            </button>
          </div>
        </main>
      ) : (
        <Workspace
          key={`${davStatus.name}|${davStatus.baseFolder}`}
          status={davStatus}
          drawerOpen={drawerOpen}
          onCloseDrawer={() => setDrawerOpen(false)}
          onRecheck={refreshStatus}
          onUnauthorized={handleUnauthorized}
          onDirtyChange={handleDirtyChange}
          onOpenSettings={(tab) => openSettings(tab)}
        />
      )}

      {tourOpen && <Tour onClose={closeTour} />}
      {settingsOpen && (
        <SettingsModal
          initialTab={settingsTab}
          onClose={() => {
            setSettingsOpen(false);
            refreshStatus();
          }}
          onUnauthorized={handleUnauthorized}
          hasUnsaved={hasUnsaved}
          confirmLeave={confirmLeave}
        />
      )}
      {lock.locked && <AppLockScreen onUnauthorized={handleUnauthorized} />}
    </div>
  );
}

function LoginScreen({ onSuccess }: { onSuccess: () => void }) {
  const [password, setPassword] = useState('');
  const [challenge, setChallenge] = useState<string | null>(null);
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      if (!challenge) {
        const res = await api.login({ password });
        if (res.needsTotp && res.challenge) {
          setChallenge(res.challenge);
          setCode('');
        } else if (res.ok) {
          onSuccess();
        }
      } else {
        const res = await api.login({ challenge, code });
        if (res.ok) onSuccess();
      }
    } catch (err) {
      if (err instanceof ApiError) {
        if (err.extra.restart) {
          setChallenge(null);
          setCode('');
        }
        const left =
          typeof err.extra.attemptsLeft === 'number'
            ? ` (${err.extra.attemptsLeft} attempt${err.extra.attemptsLeft === 1 ? '' : 's'} left)`
            : '';
        setError(`${err.message}${left}`);
      } else {
        setError('Unable to reach server.');
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="auth-wrap">
      <form className="auth-card" onSubmit={handleSubmit}>
        <h1 className="auth-title">
          <img className="auth-logo" src="/logo.png" alt="" height={36} />
          <span>CloudNotes</span>
        </h1>
        <p className="auth-sub">
          {challenge
            ? 'Enter your 6-digit authenticator code or a 10-character recovery code.'
            : 'Private single-user vault. Enter your password to unlock.'}
        </p>

        {error && <div className="banner err">{error}</div>}

        {!challenge ? (
          <div className="field">
            <label htmlFor="pw">Password</label>
            <PasswordInput
              id="pw"
              autoComplete="current-password"
              autoFocus
              required
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
          </div>
        ) : (
          <div className="field">
            <label htmlFor="totp">2FA or Recovery Code</label>
            <input
              id="totp"
              type="text"
              autoComplete="one-time-code"
              autoFocus
              required
              placeholder="123456 or aaaaa-bbbbb"
              value={code}
              onChange={(e) => setCode(e.target.value)}
            />
          </div>
        )}

        <div className="row">
          <button type="submit" className="primary" disabled={busy} style={{ width: '100%' }}>
            {busy ? 'Verifying…' : challenge ? 'Verify Code' : 'Unlock Vault'}
          </button>
          {challenge && (
            <button
              type="button"
              style={{ width: '100%' }}
              onClick={() => {
                setChallenge(null);
                setCode('');
                setError(null);
              }}
            >
              Back to Password
            </button>
          )}
        </div>
      </form>
    </div>
  );
}
