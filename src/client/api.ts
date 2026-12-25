import type { Settings } from '../shared/settings';
import { cloudCallsFrom, cloudCallsFromHeader, logApiCall, logIsOn, logUpload, logWantsCloudTrace, resetLog } from './app-log';
import type { AiUsageResponse } from '../shared/ai-usage';
import type { AppLockConfig, AppLockStatus } from '../shared/applock';
import { DEFAULT_LIMITS, DEFAULT_PART_MB, DEFAULT_SINGLE_MB, effectivePartMb, effectiveSingleMb, partBytesOf, partCountFor, type MediaLimits } from '../shared/media';
export interface DavPublicProfile {
  id: string;
  name: string;
  url: string;
  username: string;
  baseFolder: string;
  rootLabel: string;
  hasPassword: boolean;
}

export interface WebDavStatus {
  configured: boolean;
  id?: string;
  name?: string;
  baseFolder?: string;
  rootLabel?: string;
  ok?: boolean;
  message?: string;
}

export interface SecurityStatus {
  totpEnabled: boolean;
  recoveryCodesRemaining: number;
  passwordSource: 'kv' | 'master';
  /** How long a sign-in lasts without activity (days), and the longest it can be. */
  sessionDays: number;
  maxSessionDays: number;
}

export interface FolderNode {
  name: string;
  path: string;
}

export interface NoteSummary {
  id: string;
  title: string;
  folder: string;
  created: string;
  updated: string;
  starred: boolean;
  snippet: string;
  /** Only for notes inside the trash: when they were deleted. */
  trashed?: string;
}

/** A deleted folder in the trash. `path` is relative to the trash. */
export interface TrashFolder {
  name: string;
  path: string;
  label: string;
  from: string | null;
  deleted: string;
}
export interface TrashLevel {
  path: string;
  folders: TrashFolder[];
  notes: NoteSummary[];
}

export interface NoteFull {
  id: string;
  title: string;
  folder: string;
  created: string;
  updated: string;
  starred: boolean;
  body: string;
  /** Title position (left when missing); saved in the note file. */
  titleAlign?: 'left' | 'center' | 'right';
  /** Name of the note's .note folder (a hint that makes picture requests faster). */
  bundle?: string;
  /** Text plus media files in bytes, as of the last save (missing: not counted yet). */
  size?: number;
  /** The media files' part of `size`. */
  mediaBytes?: number;
}

/** One entry of the workspace-wide note index (used for `>>>` suggestions, links and backlinks). */
export interface IndexNote {
  id: string;
  title: string;
  folder: string;
  /** When the note's folder last changed on the storage (used to find notes edited elsewhere). */
  modified?: string;
}

/** A note read in full for the search index. */
export interface IndexedNote {
  id: string;
  title: string;
  folder: string;
  created: string;
  updated: string;
  starred: boolean;
  body: string;
  cut?: boolean;
  textBytes?: number;
  mediaBytes?: number;
}

export interface NotesConfig {
  idPrefix: string;
  nextNumber: number;
}

/** Same shape as NotesConfig, for the bookmark ID prefix/counter. Not yet used to create real bookmarks. */
export interface BookmarksConfig {
  idPrefix: string;
  nextNumber: number;
}

export interface SaveNotePayload {
  title: string;
  body: string;
  starred: boolean;
  titleAlign?: 'left' | 'center' | 'right';
  /** `updated` of the version this edit started from; the server rejects the save if the note changed since. */
  baseUpdated: string;
  /** The note's `.note` folder name as last seen: lets the server skip listing the folder to find it. */
  bundle?: string;
  /** Files were uploaded for this save: the server counts the note's media again. */
  mediaChanged?: boolean;
  /** Files removed from the text (deleted right after this save): left out of the count. */
  removedMedia?: string[];
}

/**
 * The `.note` folder name a note most likely has, from its ID and title (the folder is named `<id>_<title>.note`).
 * Only a hint: when it is wrong (the title had characters the folder name drops) the server just finds the note
 * the slower way.
 */
export const bundleGuess = (id: string, title: string): string | undefined =>
  title && !/[\\/:*?"<>|\u0000-\u001f\u007f]/.test(title) ? `${id}_${title}.note` : undefined;

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
    public extra: Record<string, unknown> = {},
  ) {
    super(message);
  }
}

/** The person pressed Cancel on an upload (not a failure: nothing is retried and no error is shown). */
export class UploadCancelledError extends Error {
  constructor() {
    super('The upload was stopped.');
    this.name = 'UploadCancelledError';
  }
}

/** What the person sees when the server cannot be reached at all (offline, server down). */
export const OFFLINE_MESSAGE = "Can't reach the server. Check your connection. Your text stays on this page and saves when it is back.";

async function req<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers: Record<string, string> = {
    ...(init.headers as Record<string, string> | undefined),
  };
  if (init.body !== undefined && !headers['Content-Type']) {
    headers['Content-Type'] = 'application/json';
  }
  // Logs tab on Debug: ask the server to send back the list of its cloud requests too
  if (logWantsCloudTrace()) headers['X-Cn-Trace'] = '1';
  const started = performance.now();
  const startedAt = Date.now();
  const method = (init.method ?? 'GET').toUpperCase();

  let res: Response;
  try {
    res = await fetch(path, {
      ...init,
      credentials: 'same-origin',
      headers,
    });
  } catch (e) {
    // A cancelled request stays as it is; a lost connection is said in plain words, not the browser's own ("Failed to fetch" / "Load failed")
    if (init.signal?.aborted || (e instanceof Error && e.name === 'AbortError')) throw e;
    if (logIsOn()) logApiCall(method, path, 0, performance.now() - started, e instanceof Error ? e.message : undefined);
    throw new TypeError(OFFLINE_MESSAGE);
  }

  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (logIsOn()) {
    const msg = typeof data.error === 'string' ? data.error : undefined;
    const cloud = res.ok ? cloudCallsFromHeader(res.headers.get('X-Cn-Trace')) : cloudCallsFrom(data.trace);
    const serverMs = typeof data.serverMs === 'number' ? data.serverMs : undefined;
    logApiCall(method, path, res.status, performance.now() - started, msg, cloud, { started: startedAt, timing: res.headers.get('Server-Timing'), serverMs });
  }
  if (!res.ok) {
    const msg = typeof data.error === 'string' ? data.error : `Request failed (${res.status})`;
    throw new ApiError(res.status, msg, data);
  }
  return data as T;
}

export const api = {
  session: () => req<{ authenticated: boolean; locked?: boolean }>('/api/auth/session'),

  login: (payload: { password?: string; challenge?: string; code?: string }) =>
    req<{ ok?: boolean; needsTotp?: boolean; challenge?: string }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  logout: () =>
    req<{ ok: boolean }>('/api/auth/logout', { method: 'POST', body: '{}' }).then((r) => {
      resetLog(); // logging goes back to off, and its lines are gone
      return r;
    }),

  // ---------- App Lock (screen lock) ----------
  applockStatus: () => req<AppLockStatus>('/api/applock/status'),
  applockLock: () => req<{ ok: boolean }>('/api/applock/lock', { method: 'POST', body: '{}' }),
  applockUnlock: (pin: string) => req<{ ok: boolean }>('/api/applock/unlock', { method: 'POST', body: JSON.stringify({ pin }) }),
  applockEnable: (currentPassword: string, pin: string, config: AppLockConfig) =>
    req<{ ok: boolean }>('/api/applock/enable', { method: 'POST', body: JSON.stringify({ currentPassword, pin, config }) }),
  applockChangePin: (currentPin: string, newPin: string) =>
    req<{ ok: boolean }>('/api/applock/pin', { method: 'POST', body: JSON.stringify({ currentPin, newPin }) }),
  applockConfig: (currentPin: string, config: AppLockConfig) =>
    req<{ ok: boolean; config: AppLockConfig }>('/api/applock/config', { method: 'POST', body: JSON.stringify({ currentPin, ...config }) }),
  applockDisable: (currentPin: string) => req<{ ok: boolean }>('/api/applock/disable', { method: 'POST', body: JSON.stringify({ currentPin }) }),
  applockReset: (password: string, code: string, newPin: string) =>
    req<{ ok: boolean }>('/api/applock/reset', { method: 'POST', body: JSON.stringify({ password, code, newPin }) }),

  aiUsage: (refresh = false) => req<AiUsageResponse>(`/api/ai/usage${refresh ? '?refresh=1' : ''}`),

  securityStatus: () => req<SecurityStatus>('/api/security/status'),

  setSessionDays: (days: number, currentPassword: string) =>
    req<{ ok: boolean; sessionDays: number }>('/api/security/session', {
      method: 'POST',
      body: JSON.stringify({ days, currentPassword }),
    }),

  // ---------- app settings (kept in KV) ----------
  getSettings: () => req<{ settings: Settings | null }>('/api/settings'),
  saveSettings: (settings: Settings) => req<{ settings: Settings }>('/api/settings', { method: 'PUT', body: JSON.stringify({ settings }) }),

  changePassword: (currentPassword: string, newPassword: string) =>
    req<{ ok: boolean }>('/api/security/password', {
      method: 'POST',
      body: JSON.stringify({ currentPassword, newPassword }),
    }),

  totpSetup: () =>
    req<{ secret: string; uri: string }>('/api/security/totp/setup', {
      method: 'POST',
      body: '{}',
    }),

  totpEnable: (code: string) =>
    req<{ ok: boolean; recoveryCodes: string[] }>('/api/security/totp/enable', {
      method: 'POST',
      body: JSON.stringify({ code }),
    }),

  totpDisable: (password: string, code: string) =>
    req<{ ok: boolean }>('/api/security/totp/disable', {
      method: 'POST',
      body: JSON.stringify({ password, code }),
    }),

  webdavStatus: () => req<WebDavStatus>('/api/webdav/status'),

  webdavProfiles: () =>
    req<{ activeId: string | null; profiles: DavPublicProfile[] }>('/api/webdav/profiles'),

  createProfile: (payload: {
    name: string;
    url: string;
    username: string;
    password: string;
    baseFolder: string;
    rootLabel?: string;
  }) =>
    req<{ profile: DavPublicProfile; activeId: string | null }>('/api/webdav/profiles', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  /** Only these can be edited; the address, user name and folder of a connection never change (the server refuses them). */
  updateProfile: (
    id: string,
    payload: {
      name: string;
      password?: string;
      rootLabel?: string;
    },
  ) =>
    req<{ profile: DavPublicProfile }>(`/api/webdav/profiles/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),

  deleteProfile: (id: string) =>
    req<{ ok: boolean; activeId: string | null }>(
      `/api/webdav/profiles/${encodeURIComponent(id)}`,
      { method: 'DELETE' },
    ),

  setActiveProfile: (id: string) =>
    req<{ ok: boolean }>('/api/webdav/active', {
      method: 'PUT',
      body: JSON.stringify({ id }),
    }),

  testProfile: (payload: {
    id?: string;
    name: string;
    url: string;
    username: string;
    password: string;
    baseFolder: string;
    rootLabel?: string;
  }) =>
    req<{ ok: boolean; message: string; created?: boolean }>('/api/webdav/test', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  // ---------- Milestone 2.1: folders and .note bundles ----------
  notesConfig: () => req<NotesConfig>('/api/notes/config'),

  setNotesConfig: (idPrefix: string) =>
    req<NotesConfig>('/api/notes/config', { method: 'PUT', body: JSON.stringify({ idPrefix }) }),

  // Bookmark ID prefix/counter setting (BM- by default). Not wired to real bookmark creation yet.
  bookmarksConfig: () => req<BookmarksConfig>('/api/bookmarks/config'),

  setBookmarksConfig: (idPrefix: string) =>
    req<BookmarksConfig>('/api/bookmarks/config', { method: 'PUT', body: JSON.stringify({ idPrefix }) }),

  /** Hands out the next bookmark ID (and advances the counter). The bookmark itself is only ever written into
   * the note's own Markdown when the caller saves — this just reserves the ID. */
  allocateBookmarkId: () => req<{ id: string }>('/api/bookmarks/allocate', { method: 'POST' }),

  listFolders: (path: string) =>
    req<{ path: string; folders: FolderNode[] }>(`/api/folders?path=${encodeURIComponent(path)}`),

  createFolder: (parent: string, name: string) =>
    req<{ folder: FolderNode }>('/api/folders', { method: 'POST', body: JSON.stringify({ parent, name }) }),

  renameFolder: (path: string, newName: string) =>
    req<{ folder: FolderNode }>('/api/folders/rename', { method: 'POST', body: JSON.stringify({ path, newName }) }),

  moveFolder: (path: string, destination: string) =>
    req<{ folder: FolderNode }>('/api/folders/move', { method: 'POST', body: JSON.stringify({ path, destination }) }),

  /** Empty folders are deleted; folders with content are moved to _Trash (`trashed: true`). */
  deleteFolder: (path: string) =>
    req<{ ok: boolean; trashed: boolean }>('/api/folders/delete', { method: 'POST', body: JSON.stringify({ path }) }),

  /** `light` skips reading note files for snippets (fast); the search index supplies the text instead. */
  listNotes: (folder: string, opts: { light?: boolean } = {}) =>
    req<{ notes: NoteSummary[]; truncated: boolean }>(`/api/notes?folder=${encodeURIComponent(folder)}${opts.light ? '&light=1' : ''}`),

  /** Creates the note on WebDAV with its first content. A blank title gets an automatic unique "Untitled" name. */
  createNote: (folder: string, payload: { title?: string; body?: string; starred?: boolean; titleAlign?: 'left' | 'center' | 'right' } = {}) =>
    req<{ note: NoteFull }>('/api/notes', { method: 'POST', body: JSON.stringify({ folder, ...payload }) }),

  /** `bundle` (the note's `.note` folder name, if known) lets the server skip listing the folder to find the note. */
  getNote: (folder: string, id: string, bundle?: string) =>
    req<{ note: NoteFull }>(`/api/notes/${encodeURIComponent(id)}?folder=${encodeURIComponent(folder)}${bundle ? `&bundle=${encodeURIComponent(bundle)}` : ''}`),

  saveNote: (folder: string, id: string, payload: SaveNotePayload) =>
    req<{ note: NoteFull }>(`/api/notes/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify({ folder, ...payload }),
    }),

  /** Counts a note's files and keeps the number in the note (the "Show size" button; also after the first upload of a new note). */
  measureNote: (folder: string, id: string, bundle?: string) =>
    req<{ note: NoteFull }>('/api/notes/size', { method: 'POST', body: JSON.stringify({ folder, id, bundle }) }),

  /** Tidy up / Summarize / Bullet points: some text in, the result out. Not repeated automatically (every run costs allowance). */
  rewrite: async (mode: string, text: string, model: string, signal?: AbortSignal): Promise<{ text: string; model: string }> => {
    const r = await req<{ text?: unknown; model?: unknown }>('/api/ai/rewrite', { method: 'POST', body: JSON.stringify({ mode, text, model }), signal });
    return { text: typeof r.text === 'string' ? r.text : '', model: typeof r.model === 'string' ? r.model : '' };
  },

  /** Transcribe: sends one short piece of audio (a WAV) and gets its text. `lang` is a language code, or '' to detect it. */
  transcribePiece: async (wav: Uint8Array, lang: string, signal?: AbortSignal): Promise<string> => {
    let last: unknown;
    for (let attempt = 0; attempt < 2; attempt++) {
      const sentAt = Date.now();
      const t0 = performance.now();
      try {
        const res = await fetch(`/api/transcribe${lang ? `?lang=${encodeURIComponent(lang)}` : ''}`, {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'audio/wav' },
          body: new Blob([wav as unknown as BlobPart], { type: 'audio/wav' }),
          signal,
        });
        const data = (await res.json().catch(() => ({}))) as { text?: unknown; error?: unknown };
        if (logIsOn()) logApiCall('POST', '/api/transcribe', res.status, performance.now() - t0, typeof data.error === 'string' ? data.error : undefined, [], { started: sentAt, timing: res.headers.get('Server-Timing') });
        if (res.ok) return typeof data.text === 'string' ? data.text : '';
        const err = new ApiError(res.status, typeof data.error === 'string' ? data.error : `Request failed (${res.status})`, data as Record<string, unknown>);
        if (res.status < 500 || res.status === 503) throw err; // a wrong request or "not set up" is not worth repeating
        last = err;
      } catch (e) {
        if (signal?.aborted || e instanceof ApiError) throw e;
        if (logIsOn()) logApiCall('POST', '/api/transcribe', 0, performance.now() - t0, e instanceof Error ? e.message : undefined);
        last = e; // a dropped connection: one more try
      }
    }
    throw last instanceof Error ? last : new Error('The connection was lost.');
  },

  /**
   * Where the browser can play a media file of a saved note from (the Worker streams it from the cloud storage). `version` (the note's saved
   * time) is only there to change the address after the note was saved: the browser keeps a file for an hour by its address,
   * so a file replaced under its old name (picture, video, audio, PDF or attachment) would otherwise keep showing the old one.
   */
  mediaUrl: (folder: string, id: string, name: string, download = false, bundle?: string, version?: string) =>
    `/api/notes/media?folder=${encodeURIComponent(folder)}&id=${encodeURIComponent(id)}&name=${encodeURIComponent(name)}${download ? '&download=1' : ''}${bundle ? `&bundle=${encodeURIComponent(bundle)}` : ''}${version ? `&v=${encodeURIComponent(version)}` : ''}`,

  /** The files in a note's media folder with the size and time the storage reports (to tell whether a saved picture is still current). */
  mediaList: (folder: string, id: string, bundle?: string) =>
    req<{ files: { name: string; size: number | null; modified: string | null }[] }>(
      `/api/notes/media-list?folder=${encodeURIComponent(folder)}&id=${encodeURIComponent(id)}${bundle ? `&bundle=${encodeURIComponent(bundle)}` : ''}`,
    ),

  /** Stores a media file in the note's .note/media/ folder. Only the new file is sent; note.md is saved separately. */
  uploadMedia: async (folder: string, id: string, name: string, data: Blob, opts: { partMb?: number; singleMb?: number; limits?: MediaLimits; onProgress?: (sentBytes: number) => void; signal?: AbortSignal } = {}): Promise<{ name: string; size: number }> => {
    const base = `/api/notes/media?folder=${encodeURIComponent(folder)}&id=${encodeURIComponent(id)}&name=${encodeURIComponent(name)}`;
    // `sentBefore` = bytes of this file that earlier parts already delivered; progress is reported for the whole file.
    let sentBefore = 0;
    const report = (n: number) => opts.onProgress?.(Math.min(data.size, sentBefore + n));
    const send = async (query: string, body: Blob, type: string): Promise<{ name: string; size: number }> => {
      let status: number;
      let text: string;
      const uploadStarted = performance.now();
      const uploadStartedAt = Date.now();
      let traceHeader: string | null = null;
      let timingHeader: string | null = null;
      if (opts.onProgress && typeof XMLHttpRequest !== 'undefined') {
        // fetch cannot report how much of an upload has left the browser; XMLHttpRequest can.
        ({ status, text } = await new Promise<{ status: number; text: string }>((resolve, reject) => {
          const x = new XMLHttpRequest();
          const stop = () => x.abort();
          opts.signal?.addEventListener('abort', stop, { once: true });
          x.open('PUT', base + query);
          x.setRequestHeader('Content-Type', type);
          if (logWantsCloudTrace()) x.setRequestHeader('X-Cn-Trace', '1');
          x.upload.onprogress = (e) => report(e.loaded);
          x.onload = () => {
            opts.signal?.removeEventListener('abort', stop);
            traceHeader = x.getResponseHeader('X-Cn-Trace');
            timingHeader = x.getResponseHeader('Server-Timing');
            resolve({ status: x.status, text: x.responseText });
          };
          x.onerror = x.ontimeout = () => {
            opts.signal?.removeEventListener('abort', stop);
            reject(new TypeError('The connection was lost while uploading.'));
          };
          x.onabort = () => {
            opts.signal?.removeEventListener('abort', stop);
            reject(opts.signal?.aborted ? new UploadCancelledError() : new TypeError('The connection was lost while uploading.'));
          };
          if (opts.signal?.aborted) return reject(new UploadCancelledError());
          x.send(body);
        }));
      } else {
        let res: Response;
        try {
          res = await fetch(base + query, { method: 'PUT', credentials: 'same-origin', headers: { 'Content-Type': type, ...(logWantsCloudTrace() ? { 'X-Cn-Trace': '1' } : {}) }, body, signal: opts.signal });
        } catch (e) {
          if (opts.signal?.aborted) throw new UploadCancelledError();
          throw e;
        }
        status = res.status;
        traceHeader = res.headers.get('X-Cn-Trace');
        timingHeader = res.headers.get('Server-Timing');
        text = await res.text();
      }
      let out: Record<string, unknown> = {};
      try {
        out = JSON.parse(text) as Record<string, unknown>;
      } catch {
        /* not JSON */
      }
      if (logIsOn()) {
        const ok = status >= 200 && status < 300;
        const ms = performance.now() - uploadStarted;
        const cloud = ok ? cloudCallsFromHeader(traceHeader) : cloudCallsFrom(out.trace);
        const part = /[?&]part=(\d+)&parts=(\d+)/.exec(query);
        logUpload(part ? `${name} (part ${part[1]} of ${part[2]})` : name, status, ms, body.size, typeof out.error === 'string' ? out.error : undefined, cloud, {
          started: uploadStartedAt,
          timing: timingHeader,
          serverMs: typeof out.serverMs === 'number' ? out.serverMs : undefined,
        });
      }
      if (status < 200 || status >= 300) {
        const msg = typeof out.error === 'string' ? out.error : `Upload failed (${status})`;
        throw new ApiError(status, msg, out);
      }
      return out as { name: string; size: number };
    };
    const limits = opts.limits ?? DEFAULT_LIMITS;
    const singleMb = opts.singleMb ?? DEFAULT_SINGLE_MB;
    if (data.size <= partBytesOf(effectiveSingleMb(singleMb, limits))) {
      const out = await send('', data, data.type || 'application/octet-stream');
      opts.onProgress?.(data.size);
      return out;
    }
    // Too big for one piece: send numbered parts one after another. A part that fails is retried (a weak connection
    // often recovers), and the Worker only makes the file visible after the last part has arrived.
    const partBytes = partBytesOf(effectivePartMb(opts.partMb ?? DEFAULT_PART_MB, singleMb, limits));
    const parts = partCountFor(data.size, partBytes);
    let last = { name, size: data.size };
    for (let i = 1; i <= parts; i++) {
      if (opts.signal?.aborted) throw new UploadCancelledError();
      const piece = data.slice((i - 1) * partBytes, Math.min(i * partBytes, data.size));
      const q = `&part=${i}&parts=${parts}&total=${data.size}&partSize=${partBytes}`;
      for (let attempt = 0; ; attempt++) {
        try {
          last = await send(q, piece, 'application/octet-stream');
          sentBefore += piece.size;
          opts.onProgress?.(sentBefore);
          break;
        } catch (e) {
          const retryable = !(e instanceof UploadCancelledError) && (!(e instanceof ApiError) || e.status >= 500);
          if (!retryable || attempt >= 2) throw e;
          await new Promise((r) => setTimeout(r, 1500 * (attempt + 1)));
          if (opts.signal?.aborted) throw new UploadCancelledError();
        }
      }
    }
    return last;
  },

  /** Deletes a media file from the note's media/ folder. */
  deleteMedia: (folder: string, id: string, name: string) =>
    req<{ ok: boolean }>(
      `/api/notes/media?folder=${encodeURIComponent(folder)}&id=${encodeURIComponent(id)}&name=${encodeURIComponent(name)}`,
      { method: 'DELETE' },
    ),

  renameNote: (folder: string, id: string, title: string) =>
    req<{ note: NoteFull }>('/api/notes/rename', { method: 'POST', body: JSON.stringify({ folder, id, title }) }),

  moveNote: (folder: string, id: string, destination: string) =>
    req<{ note: NoteFull }>('/api/notes/move', { method: 'POST', body: JSON.stringify({ folder, id, destination }) }),

  trashNote: (folder: string, id: string) =>
    req<{ ok: boolean }>('/api/notes/trash', { method: 'POST', body: JSON.stringify({ folder, id }) }),

  // ---------- note index and backlinks ----------
  /** Lists notes in up to 20 folders and returns the sub-folders still to scan (call repeatedly until `next` is empty). */
  indexFolders: (folders: string[]) =>
    req<{ notes: IndexNote[]; next: string[] }>('/api/index/folders', { method: 'POST', body: JSON.stringify({ folders }) }),

  /** Reads up to 12 notes in full (text only) for the browser's search index. */
  indexNotes: (notes: { id: string; folder: string }[]) =>
    req<{ notes: IndexedNote[] }>('/api/index/notes', { method: 'POST', body: JSON.stringify({ notes }) }),

  /** note id -> ids it links to, for every note indexed so far. */
  getLinks: () => req<{ links: Record<string, string[]> }>('/api/links'),

  /** Reads up to 12 notes and records their outgoing `>>>` links (indexes notes that predate backlinks). */
  indexLinks: (notes: { id: string; folder: string }[]) =>
    req<{ links: Record<string, string[]> }>('/api/links/index', { method: 'POST', body: JSON.stringify({ notes }) }),

  // ---------- recently opened ----------
  getRecent: () => req<{ ids: string[]; entries?: { id: string; at: number }[] }>('/api/recent'),
  /** Remembers that a note was opened (newest first, the last 30 are kept). */
  markOpened: (id: string) => req<{ ids: string[]; entries?: { id: string; at: number }[] }>('/api/recent', { method: 'POST', body: JSON.stringify({ id }) }),

  // ---------- trash ----------
  listTrash: (path = '') => req<TrashLevel>(`/api/trash?path=${encodeURIComponent(path)}`),
  getTrashedNote: (path: string, id: string) =>
    req<{ note: NoteFull }>(`/api/trash/note?path=${encodeURIComponent(path)}&id=${encodeURIComponent(id)}`),
  restoreTrashedNote: (path: string, id: string) =>
    req<{ ok: boolean; note: NoteFull }>('/api/trash/restore', { method: 'POST', body: JSON.stringify({ kind: 'note', path, id }) }),
  restoreTrashedFolder: (path: string) =>
    req<{ ok: boolean; path: string; merged: boolean }>('/api/trash/restore', { method: 'POST', body: JSON.stringify({ kind: 'folder', path }) }),
  deleteTrashedNote: (path: string, id: string) =>
    req<{ ok: boolean }>('/api/trash/delete', { method: 'POST', body: JSON.stringify({ kind: 'note', path, id }) }),
  deleteTrashedFolder: (path: string) =>
    req<{ ok: boolean }>('/api/trash/delete', { method: 'POST', body: JSON.stringify({ kind: 'folder', path }) }),
  purgeTrash: () => req<{ ok: boolean; removed: number }>('/api/trash/purge', { method: 'POST', body: '{}' }),
  emptyTrash: () => req<{ ok: boolean }>('/api/trash/empty', { method: 'POST', body: '{}' }),
};
