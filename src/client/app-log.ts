import { useSyncExternalStore } from 'react';

/**
 * The Logs tab's record of what the app did: a list kept in this browser only (nothing is sent anywhere).
 * It is off until the person turns it on in Settings → Logs, and then stays on, with its lines, until they log out.
 * While it is off nothing is recorded and the server is not asked for the list of its cloud requests, so it costs nothing.
 */

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';
export const LOG_LEVELS: readonly LogLevel[] = ['error', 'warn', 'info', 'debug'];
export const LOG_LEVEL_LABEL: Record<LogLevel, string> = { error: 'Error', warn: 'Warning', info: 'Info', debug: 'Debug' };
/** The dropdown's choice shows that level and every more serious one. */
const RANK: Record<LogLevel, number> = { debug: 0, info: 1, warn: 2, error: 3 };

export interface LogEntry {
  /** Time (ms since 1970). */
  t: number;
  level: LogLevel;
  /** Where it came from: app, server or cloud. */
  src: 'app' | 'server' | 'cloud';
  msg: string;
  /** The details, for example `PUT /api/notes/NT-1001 → 200 · 340 ms`. */
  ctx?: string;
}

/** One cloud request as the server reports it (see `TraceCall` in src/server/timing.ts). */
export interface CloudCall {
  m: string;
  p: string;
  s: number;
  ms: number;
  /** When the request began, in ms after the server started on the call. */
  t?: number;
  e?: string;
}

export const LOG_CAP = 2000;
const K_ON = 'cn-log-on';
const K_LEVEL = 'cn-log-level';
const K_LINES = 'cn-log-lines';

const read = (store: Storage | undefined, key: string): string | null => {
  try {
    return store?.getItem(key) ?? null;
  } catch {
    return null;
  }
};
const write = (store: Storage | undefined, key: string, value: string | null) => {
  try {
    if (value === null) store?.removeItem(key);
    else store?.setItem(key, value);
  } catch {
    /* storage full or blocked: the log then only lives in this page */
  }
};
const local = (): Storage | undefined => (typeof localStorage === 'undefined' ? undefined : localStorage);
const session = (): Storage | undefined => (typeof sessionStorage === 'undefined' ? undefined : sessionStorage);

function loadLines(): LogEntry[] {
  try {
    const v = JSON.parse(read(session(), K_LINES) ?? '[]') as unknown;
    return Array.isArray(v) ? (v as LogEntry[]).filter((e) => e && typeof e.t === 'number' && typeof e.msg === 'string').slice(-LOG_CAP) : [];
  } catch {
    return [];
  }
}

let on = read(local(), K_ON) === '1';
let level: LogLevel = ((): LogLevel => {
  const v = read(local(), K_LEVEL);
  return v === 'debug' || v === 'info' || v === 'warn' || v === 'error' ? v : 'info';
})();
let lines: LogEntry[] = loadLines();
const listeners = new Set<() => void>();
let saveTimer: ReturnType<typeof setTimeout> | undefined;

/** The snapshot React reads: replaced (never changed in place) whenever anything changes. */
let snap = { on, level, lines };
function changed() {
  snap = { on, level, lines };
  listeners.forEach((l) => l());
}
function saveSoon() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = undefined;
    write(session(), K_LINES, JSON.stringify(lines));
  }, 300);
}

export const logIsOn = (): boolean => on;
/** The lines recorded so far, oldest first. */
export const getLogLines = (): readonly LogEntry[] => lines;
/** True when the server should send the list of its cloud requests with each answer. */
export const logWantsCloudTrace = (): boolean => on && level === 'debug';

export function setLogOn(next: boolean): void {
  if (on === next) return;
  on = next;
  write(local(), K_ON, next ? '1' : null);
  if (next) log('info', 'app', 'Logging turned on.');
  else changed();
}

export function setLogLevel(next: LogLevel): void {
  level = next;
  write(local(), K_LEVEL, next);
  changed();
}

export function clearLog(): void {
  lines = [];
  write(session(), K_LINES, null);
  changed();
}

/** At logout: logging goes back to off and the lines are gone. */
export function resetLog(): void {
  on = false;
  lines = [];
  write(local(), K_ON, null);
  write(session(), K_LINES, null);
  changed();
}

/** `at`: when it happened, if not now (a cloud request that the server reports afterwards). The list stays in time order. */
export function log(lv: LogLevel, src: LogEntry['src'], msg: string, ctx?: string, at?: number): void {
  if (!on) return;
  const entry: LogEntry = { t: at ?? Date.now(), level: lv, src, msg, ...(ctx ? { ctx } : {}) };
  const next = [...lines, entry];
  if (next.length > 1 && next[next.length - 2].t > entry.t) next.sort((a, b) => a.t - b.t); // stable: lines of the same millisecond keep their order
  lines = next.slice(-LOG_CAP);
  saveSoon();
  changed();
}

export const visibleLines = (all: readonly LogEntry[], min: LogLevel): LogEntry[] => all.filter((e) => RANK[e.level] >= RANK[min]);

/** `14:03:09.482`: the time of a line. */
export function logTime(t: number): string {
  const d = new Date(t);
  const p = (n: number, w = 2) => String(n).padStart(w, '0');
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}.${p(d.getMilliseconds(), 3)}`;
}

/** The whole visible log as plain text (for "Copy all"): one line per entry. */
export function logAsText(entries: readonly LogEntry[]): string {
  return entries.map((e) => `${logTime(e.t)}  ${e.level.toUpperCase().padEnd(5)}  ${e.src.padEnd(6)}  ${e.msg}${e.ctx ? `  (${e.ctx})` : ''}`).join('\n');
}

export function useAppLog() {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => snap,
    () => snap,
  );
}

// ---------- what the app's own calls mean in plain words ----------

/** What a call to the server did, as an Info line (calls not listed here show at Debug only). */
const INFO_CALLS: Array<[RegExp, string]> = [
  [/^POST \/api\/auth\/login$/, 'Signed in'],
  [/^POST \/api\/notes$/, 'Note created'],
  [/^GET \/api\/notes\/[A-Za-z0-9-]+$/, 'Note opened'],
  [/^PUT \/api\/notes\/[A-Za-z0-9-]+$/, 'Note saved'],
  [/^POST \/api\/notes\/trash$/, 'Note moved to the trash'],
  [/^POST \/api\/notes\/move$/, 'Note moved'],
  [/^POST \/api\/notes\/rename$/, 'Note renamed'],
  [/^POST \/api\/folders$/, 'Folder created'],
  [/^POST \/api\/folders\/rename$/, 'Folder renamed'],
  [/^POST \/api\/folders\/move$/, 'Folder moved'],
  [/^POST \/api\/folders\/delete$/, 'Folder moved to the trash'],
  [/^POST \/api\/trash\/restore$/, 'Restored from the trash'],
  [/^POST \/api\/trash\/(delete|purge)$/, 'Deleted from the trash'],
  [/^POST \/api\/trash\/empty$/, 'Trash emptied'],
  [/^PUT \/api\/settings$/, 'Settings saved'],
  [/^POST \/api\/ai\/rewrite$/, 'AI tool run'],
  [/^POST \/api\/transcribe$/, 'Audio transcribed'],
  [/^POST \/api\/webdav\/profiles$/, 'Cloud storage connection added'],
  [/^PUT \/api\/webdav\/profiles\/[A-Za-z0-9_-]+$/, 'Cloud storage connection changed'],
  [/^DELETE \/api\/webdav\/profiles\/[A-Za-z0-9_-]+$/, 'Cloud storage connection removed'],
  [/^PUT \/api\/webdav\/active$/, 'Default cloud storage changed'],
  [/^POST \/api\/webdav\/test$/, 'Cloud storage connection tested'],
];
const SLOW_MS = 3000;

/** What the page knows about one call besides its answer. */
export interface ApiMeta {
  /** When the call began (ms since 1970). */
  started: number;
  /** The answer's `Server-Timing` header. */
  timing?: string | null;
  /** How long the server worked on the call (from a failed answer's body, which has no header). */
  serverMs?: number;
}

interface ServerTime {
  total?: number;
  kv?: { ms: number; calls: number };
  storage?: { ms: number; calls: number };
}

/** The numbers of a `Server-Timing` header (see src/server/timing.ts). */
export function parseServerTiming(h: string | null | undefined): ServerTime {
  const out: ServerTime = {};
  if (!h) return out;
  const total = /total;dur=(\d+)/.exec(h);
  if (total) out.total = Number(total[1]);
  for (const name of ['kv', 'storage'] as const) {
    const m = new RegExp(`${name};dur=(\\d+);desc="(\\d+) calls?"`).exec(h);
    if (m) out[name] = { ms: Number(m[1]), calls: Number(m[2]) };
  }
  return out;
}

const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;
/** `server 90 ms: cloud 80 ms in 3 calls, kv 5 ms in 2 calls`: where the server spent a call's time. */
function serverPart(t: ServerTime): string {
  if (t.total === undefined) return '';
  const parts: string[] = [];
  if (t.storage) parts.push(`cloud ${t.storage.ms} ms in ${plural(t.storage.calls, 'call')}`);
  if (t.kv) parts.push(`kv ${t.kv.ms} ms in ${plural(t.kv.calls, 'call')}`);
  return ` · server ${t.total} ms${parts.length ? `: ${parts.join(', ')}` : ''}`;
}

/** Slow for what it is: over 3 seconds, and for an upload one more second for each MB. */
const isSlow = (ms: number, megabytes = 0) => ms >= SLOW_MS + megabytes * 1000;

/** Records one call to the server: what it was, how it ended, and (when the server sent them) its cloud requests. */
export function logApiCall(method: string, path: string, status: number, ms: number, error?: string, cloud?: CloudCall[], meta?: ApiMeta): void {
  if (!on) return;
  const route = path.split('?')[0];
  const ctx = `${method} ${route} → ${status || 'no answer'} · ${Math.round(ms)} ms`;
  const timing = parseServerTiming(meta?.timing);
  if (timing.total === undefined && meta?.serverMs !== undefined) timing.total = meta.serverMs;
  // The cloud requests came first, so they are recorded before the answer they belong to, at their own times. The page
  // and the server are a short way apart: half of the time the server did not spend is the way there.
  const way = timing.total === undefined ? 0 : Math.max(0, (ms - timing.total) / 2);
  for (const c of cloud ?? []) {
    const done = c.s ? String(c.s) : `no answer${c.e ? ` (${c.e})` : ''}`;
    log(c.s ? 'debug' : 'error', 'cloud', `${c.m} ${c.p}`, `→ ${done} · ${c.ms} ms`, meta && c.t !== undefined ? Math.round(meta.started + way + c.t) : undefined);
  }
  const failed = status === 0 || status >= 400;
  const what = INFO_CALLS.find(([re]) => re.test(`${method} ${route}`))?.[1];
  if (failed) {
    log(status === 0 || status >= 500 ? 'error' : 'warn', status === 0 ? 'app' : 'server', error ?? `The server answered ${status}`, ctx);
  } else if (what) {
    log('info', 'server', what, ctx);
    if (isSlow(ms)) log('warn', 'server', `${what} took ${(ms / 1000).toFixed(1)} s`, ctx);
  } else {
    log('debug', 'server', `${method} ${route}`, `→ ${status} · ${Math.round(ms)} ms${serverPart(timing)}`);
  }
}

/** One upload of a file (or a part of it): an Info line, a Warning when slow for its size, an Error or Warning when it failed. */
export function logUpload(name: string, status: number, ms: number, bytes: number, error: string | undefined, cloud: CloudCall[], meta: ApiMeta): void {
  if (!on) return;
  const kb = Math.max(1, Math.round(bytes / 1024));
  const ctx = `PUT /api/notes/media → ${status} · ${Math.round(ms)} ms · ${kb} KB`;
  const timing = parseServerTiming(meta.timing);
  if (timing.total === undefined && meta.serverMs !== undefined) timing.total = meta.serverMs;
  const way = timing.total === undefined ? 0 : Math.max(0, (ms - timing.total) / 2);
  for (const c of cloud) {
    const done = c.s ? String(c.s) : `no answer${c.e ? ` (${c.e})` : ''}`;
    log(c.s ? 'debug' : 'error', 'cloud', `${c.m} ${c.p}`, `→ ${done} · ${c.ms} ms`, c.t !== undefined ? Math.round(meta.started + way + c.t) : undefined);
  }
  const ok = status >= 200 && status < 300;
  if (!ok) return void log(status >= 500 ? 'error' : 'warn', 'server', `Upload of ${name} failed: ${error ?? status}`, ctx);
  log('info', 'server', `Uploaded ${name}`, `${ctx}${serverPart(timing)}`);
  if (isSlow(ms, bytes / 1024 / 1024)) log('warn', 'server', `Uploading ${name} took ${(ms / 1000).toFixed(1)} s`, ctx);
}

/** A picture, recording or file the page asked for directly (not through the app's own calls). */
export function logResourceCall(method: string, url: string, status: number | null, ms: number, opts: { bytes?: number; note?: string; at?: number } = {}): void {
  if (!on) return;
  let route = url;
  let what = '';
  try {
    const u = new URL(url, 'https://x.invalid');
    route = u.pathname;
    const id = u.searchParams.get('id');
    const name = u.searchParams.get('name');
    what = [id, name].filter(Boolean).join(' · ');
  } catch {
    /* not an address: shown as it is */
  }
  const size = opts.bytes ? ` · ${opts.bytes >= 1024 * 1024 ? `${(opts.bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(opts.bytes / 1024))} KB`}` : '';
  const answer = status === null ? 'loaded' : status === 0 ? 'no answer' : String(status);
  const ctx = `${what ? `${what} ` : ''}→ ${answer} · ${Math.round(ms)} ms${size}${opts.note ? ` · ${opts.note}` : ''}`;
  const lv: LogLevel = status === 0 || (status !== null && status >= 500) ? 'error' : status !== null && status >= 400 ? 'warn' : 'debug';
  log(lv, status === 0 ? 'app' : 'server', `${method} ${route}`, ctx, opts.at);
}

/** `fetch` for the page's direct requests (pictures, files, recordings): same answer, and a line in the log. */
export async function loggedFetch(input: string, init: RequestInit = {}): Promise<Response> {
  if (!on) return fetch(input, init);
  const started = Date.now();
  const t0 = typeof performance !== 'undefined' ? performance.now() : started;
  const headers = new Headers(init.headers);
  if (logWantsCloudTrace() && input.startsWith('/api/')) headers.set('X-Cn-Trace', '1');
  try {
    const res = await fetch(input, { ...init, headers });
    const ms = (typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0;
    if (input.startsWith('/api/')) {
      const cloud = cloudCallsFromHeader(res.headers.get('X-Cn-Trace'));
      logResourceCall(init.method ?? 'GET', input, res.status, ms, { bytes: Number(res.headers.get('Content-Length')) || undefined });
      const way = Math.max(0, (ms - (parseServerTiming(res.headers.get('Server-Timing')).total ?? ms)) / 2);
      for (const c of cloud) log(c.s ? 'debug' : 'error', 'cloud', `${c.m} ${c.p}`, `→ ${c.s || 'no answer'} · ${c.ms} ms`, Math.round(started + way + (c.t ?? 0)));
    }
    return res;
  } catch (e) {
    if (input.startsWith('/api/') && !(e instanceof DOMException && e.name === 'AbortError')) logResourceCall(init.method ?? 'GET', input, 0, Date.now() - started, { note: e instanceof Error ? e.message : undefined });
    throw e;
  }
}

/** The server's list of cloud requests, from a successful answer's header (empty when missing or unreadable). */
export function cloudCallsFromHeader(value: string | null): CloudCall[] {
  if (!value) return [];
  try {
    return cloudCallsFrom(JSON.parse(decodeURIComponent(value)));
  } catch {
    return [];
  }
}

/** The same list from a failed answer's body. */
export function cloudCallsFrom(v: unknown): CloudCall[] {
  if (!Array.isArray(v)) return [];
  return v
    .filter((c): c is CloudCall => !!c && typeof c === 'object' && typeof (c as CloudCall).m === 'string' && typeof (c as CloudCall).p === 'string')
    .map((c) => ({ m: c.m, p: c.p, s: Number(c.s) || 0, ms: Number(c.ms) || 0, ...(Number.isFinite(c.t) ? { t: Number(c.t) } : {}), ...(typeof c.e === 'string' ? { e: c.e } : {}) }));
}

// ---------- what happens around the app's own calls ----------

const shortFile = (f: string) => f.replace(/^https?:\/\/[^/]+/, '').split('?')[0];

/** Script errors, promise errors, going offline, the page being hidden, and pictures and files loaded by the page itself. */
function installGlobalLogging(): void {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  const w = window as unknown as { __cnLog?: boolean };
  if (w.__cnLog) return;
  w.__cnLog = true;
  window.addEventListener('error', (e) => log('error', 'app', e.message || 'Script error', e.filename ? `${shortFile(e.filename)}:${e.lineno}:${e.colno}` : undefined));
  window.addEventListener('unhandledrejection', (e) => {
    const r = e.reason as unknown;
    log('error', 'app', `Unhandled error in a promise: ${r instanceof Error ? r.message : String(r).slice(0, 200)}`);
  });
  window.addEventListener('online', () => log('info', 'app', 'The network is back.'));
  window.addEventListener('offline', () => log('warn', 'app', 'The network is gone (offline).'));
  document.addEventListener('visibilitychange', () => log('debug', 'app', document.visibilityState === 'hidden' ? 'Page hidden (switched away)' : 'Page visible again'));
  log('info', 'app', 'Page opened.');
  try {
    // pictures, recordings and files that the page shows through its own tags (the app's calls are logged where they are made)
    new PerformanceObserver((list) => {
      if (!on) return;
      for (const e of list.getEntries() as PerformanceResourceTiming[]) {
        if (e.initiatorType === 'fetch' || e.initiatorType === 'xmlhttprequest' || e.initiatorType === 'beacon') continue;
        let u: URL;
        try {
          u = new URL(e.name);
        } catch {
          continue;
        }
        if (u.origin !== location.origin || !u.pathname.startsWith('/api/')) continue;
        const status = (e as PerformanceResourceTiming & { responseStatus?: number }).responseStatus;
        logResourceCall('GET', e.name, status || null, e.duration, {
          bytes: e.encodedBodySize || e.decodedBodySize || undefined,
          note: e.transferSize === 0 && e.decodedBodySize > 0 ? 'from the browser\'s own cache' : undefined,
          at: Math.round(performance.timeOrigin + e.startTime),
        });
      }
    }).observe({ type: 'resource', buffered: false });
  } catch {
    /* an old browser: the other lines still work */
  }
}
installGlobalLogging();
