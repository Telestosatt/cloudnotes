import { Env, HttpError, json } from './server/env';
import {
  clearCookie, clearFailures, createSession, destroySession, getSession,
  getSessionDays, lockRemaining, MAX_SESSION_DAYS, recordFailure, revokeOtherSessions, setSessionDays, type Session,
} from './server/auth';
import { appLockRoute } from './server/applock';
import { DEFAULT_SETTINGS, NOTE_MB_DEFAULT, NOTE_MB_MAX, NOTE_MB_MIN, sanitizeSettings } from './shared/settings';
import {
  decryptJson, encryptJson, hashPassword, hmac, randomToken, safeEqual, verifyHmac, verifyPassword,
  type PasswordRecord,
} from './server/crypto';
import {
  generateRecoveryCodes, generateTotpSecret, normalizeRecovery, otpauthUri, verifyTotp,
} from './server/totp';
import {
  loadStore, publicProfile, resolveProfileInput, saveStore, testConnection, type DavProfile,
} from './server/webdav';
import * as Notes from './server/notes';
import { davStorage } from './server/storage/dav-storage';
import type { Storage } from './server/storage/types';
import { cleanLang, transcribePiece } from './server/transcribe';
import { aiUsage } from './server/ai-usage';
import { Timing, timedKv, withTiming } from './server/timing';
import { rewriteText } from './server/rewrite';
import { DEFAULT_LIMITS, type MediaLimits } from './shared/media';
import { OTHER_SECURITY_HEADERS, pageCsp, withEmbedMeta } from './shared/page-security';

type Body = Record<string, unknown>;
const str = (v: unknown) => (typeof v === 'string' ? v : '');

/** Upload limits: Cloudflare-safe defaults, raised by MEDIA_MAX_REQUEST_MB / MEDIA_MAX_PARTS on a server of your own. */
function mediaLimits(env: Env): MediaLimits {
  const num = (v: string | undefined, max: number) => {
    const n = Number(v);
    return Number.isInteger(n) && n >= 1 && n <= max ? n : null;
  };
  const mb = num(env.MEDIA_MAX_REQUEST_MB, 100_000);
  const parts = num(env.MEDIA_MAX_PARTS, 100_000);
  return { maxRequestBytes: mb ? mb * 1024 * 1024 : DEFAULT_LIMITS.maxRequestBytes, maxParts: parts ?? DEFAULT_LIMITS.maxParts };
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === '/' || url.pathname === '/index.html') return appPage(request, env);
    if (!url.pathname.startsWith('/api/')) return env.ASSETS.fetch(request);
    try {
      return await handleApi(request, env, url);
    } catch (e) {
      if (e instanceof HttpError) {
        const headers: Record<string, string> = {};
        if (typeof e.extra.retryAfter === 'number') headers['Retry-After'] = String(e.extra.retryAfter);
        return json({ error: e.message, ...e.extra }, e.status, headers);
      }
      console.error(e);
      return json({ error: 'Internal error.' }, 500);
    }
  },
} satisfies ExportedHandler<Env>;

/**
 * The app's page, sent with its security rules: the fixed ones (as in public/_headers) plus the sites allowed for
 * embeds (Settings → Embedded), for a signed-in browser only. Anything going wrong falls back to the fixed rules,
 * which only means embeds stay blocked.
 */
async function appPage(request: Request, env: Env): Promise<Response> {
  if (request.method !== 'GET' && request.method !== 'HEAD') return env.ASSETS.fetch(request);
  try {
    return await appPageWithRules(request, env);
  } catch (e) {
    console.error(e);
    return env.ASSETS.fetch(request); // the fixed rules of public/_headers
  }
}
async function appPageWithRules(request: Request, env: Env): Promise<Response> {
  // asked without If-None-Match etc., so the answer is always the whole page with fresh rules (never "304 unchanged")
  const asset = await env.ASSETS.fetch(new Request(new URL('/', request.url), { method: 'GET' }));
  if (!asset.ok || !(asset.headers.get('Content-Type') ?? '').includes('text/html')) return asset;
  let sites: string[] = [];
  try {
    if (await getSession(request, env)) {
      const v = await env.CLOUDNOTES_KV.get<{ settings?: unknown }>('settings', 'json');
      sites = v?.settings ? sanitizeSettings(v.settings).embedSites : [];
    }
  } catch {
    sites = [];
  }
  const headers = new Headers(asset.headers);
  for (const [k, v] of Object.entries(OTHER_SECURITY_HEADERS)) headers.set(k, v);
  headers.set('Content-Security-Policy', pageCsp(sites));
  headers.set('Cache-Control', 'no-cache');
  headers.delete('ETag');
  headers.delete('Last-Modified');
  headers.delete('Content-Length');
  const html = withEmbedMeta(await asset.text(), sites);
  return new Response(request.method === 'HEAD' ? null : html, { status: 200, headers });
}

const noteTooLarge = (mb: number) => `This note is too large to save (limit ${mb} MB of text).`;
/** Body size (characters) the Worker reads at most for a note: the highest limit the setting allows, plus the rest of the request. */
const NOTE_READ_MAX = NOTE_MB_MAX * 1_000_000 + 100_000;
/** Notes up to this size are always allowed (the lowest the limit can be), so a normal save never reads the setting. */
const NOTE_FREE_CHARS = NOTE_MB_MIN * 1_000_000;

/** Refuses a note text over the limit chosen in Settings. Only a big text pays for the settings read. */
async function checkNoteSize(env: Env, body: unknown): Promise<void> {
  if (typeof body !== 'string' || body.length <= NOTE_FREE_CHARS) return;
  let mb: number = NOTE_MB_DEFAULT;
  try {
    const v = await env.CLOUDNOTES_KV.get<{ settings?: unknown }>('settings', 'json');
    mb = v?.settings ? sanitizeSettings(v.settings).noteMaxMb : NOTE_MB_DEFAULT;
  } catch {
    /* settings unreadable: the default limit applies */
  }
  if (body.length > mb * 1_000_000) throw new HttpError(413, noteTooLarge(mb));
}

/**
 * Reads a request body as text but stops as soon as it is bigger than maxBytes, so an oversized body is never
 * held in memory whole (it is refused from the announced Content-Length, or while it streams in).
 */
async function readCapped(req: Request, maxBytes: number, tooLarge: string): Promise<string> {
  const announced = Number(req.headers.get('Content-Length') ?? NaN);
  if (Number.isFinite(announced) && announced > maxBytes) throw new HttpError(413, tooLarge);
  if (!req.body) return '';
  const reader = req.body.getReader();
  const decoder = new TextDecoder();
  const parts: string[] = [];
  let bytes = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > maxBytes) {
        await reader.cancel().catch(() => undefined);
        throw new HttpError(413, tooLarge);
      }
      parts.push(decoder.decode(value, { stream: true }));
    }
    parts.push(decoder.decode());
  } catch (e) {
    if (e instanceof HttpError) throw e;
    throw new HttpError(400, 'Invalid JSON body.');
  }
  return parts.join('');
}

async function readJson(req: Request, maxChars = 20_000, tooLarge = 'This request is too large.'): Promise<Body> {
  // A JavaScript character is at most 3 bytes in UTF-8, so this byte cap never refuses a text that is within maxChars.
  const text = await readCapped(req, maxChars * 3, tooLarge);
  // Too big is said as such (413), not as a broken body
  if (text.length > maxChars) throw new HttpError(413, tooLarge);
  try {
    const v = JSON.parse(text || '{}');
    if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error('not an object');
    return v as Body;
  } catch {
    throw new HttpError(400, 'Invalid JSON body.');
  }
}

/** CSRF defence on top of SameSite=Lax: state-changing requests must be same-origin. */
function checkOrigin(req: Request, url: URL) {
  const origin = req.headers.get('Origin');
  if (origin) {
    if (origin !== url.origin) throw new HttpError(403, 'Cross-origin request blocked.');
    return;
  }
  const site = req.headers.get('Sec-Fetch-Site');
  if (site && site !== 'same-origin' && site !== 'none') throw new HttpError(403, 'Cross-origin request blocked.');
}

async function handleApi(request: Request, rawEnv: Env, url: URL): Promise<Response> {
  // The page asks for the list of cloud requests (X-Cn-Trace: 1) only while its Logs tab is on Debug.
  const timing = new Timing(request.headers.get('X-Cn-Trace') === '1');
  const env: Env = { ...rawEnv, CLOUDNOTES_KV: timedKv(rawEnv.CLOUDNOTES_KV, timing), TIMING: timing };
  if (!env.SESSION_SECRET || env.SESSION_SECRET.length < 32) {
    throw new HttpError(500, 'Server is not configured: set SESSION_SECRET (at least 32 characters).');
  }
  if (request.method !== 'GET' && request.method !== 'HEAD') checkOrigin(request, url);

  const route = `${request.method} ${url.pathname.replace(/\/+$/, '')}`;
  const ip = request.headers.get('CF-Connecting-IP') ?? 'unknown';

  if (route === 'POST /api/auth/login') return login(request, env, ip);
  if (route === 'POST /api/auth/logout') {
    await destroySession(request, env);
    return json({ ok: true }, 200, { 'Set-Cookie': clearCookie() });
  }

  const session = await getSession(request, env);
  if (route === 'GET /api/auth/session') {
    const locked = !!session?.rec.locked && !!(await env.CLOUDNOTES_KV.get('applock_pin'));
    const res = withCookie(json({ authenticated: !!session, locked }), session);
    return session ? withTiming(res, timing) : res;
  }
  if (!session) throw new HttpError(401, 'Not signed in.');

  try {
    return withTiming(withCookie(await protectedRoute(route, request, env, ip, session), session), timing);
  } catch (e) {
    // a failed request still tells which cloud requests it made (the interesting part of a failure)
    if (e instanceof HttpError && timing.traceCalls().length) e.extra = { ...e.extra, trace: timing.traceCalls(), serverMs: timing.elapsed() };
    throw e;
  }
}

function withCookie(res: Response, session: Session | null): Response {
  if (session?.setCookie) res.headers.append('Set-Cookie', session.setCookie);
  return res;
}

// ================= Authentication =================
async function verifyAppPassword(env: Env, password: string): Promise<boolean> {
  if (!password || password.length > 1024) return false;
  const rec = await env.CLOUDNOTES_KV.get<PasswordRecord>('auth_password', 'json');
  if (rec) return verifyPassword(password, rec);
  // First run / spare-key recovery: no hash in KV, fall back to the MASTER_PASSWORD secret.
  if (!env.MASTER_PASSWORD) return false;
  return safeEqual(password, env.MASTER_PASSWORD);
}

async function failure(env: Env, ip: string, message: string): Promise<HttpError> {
  const f = await recordFailure(env, ip);
  if (f.locked) return tooMany(15 * 60);
  return new HttpError(401, message, { attemptsLeft: f.attemptsLeft });
}
const tooMany = (seconds: number) =>
  new HttpError(429, `Too many failed attempts. Try again in ${Math.ceil(seconds / 60)} minute(s).`, { retryAfter: seconds });

/** Password check for sensitive actions; failures count toward the same lockout. Returns 403 (not 401) so the UI stays signed in. */
async function reauth(env: Env, ip: string, password: string) {
  const wait = await lockRemaining(env, ip);
  if (wait > 0) throw tooMany(wait);
  if (!(await verifyAppPassword(env, password))) {
    const f = await recordFailure(env, ip);
    if (f.locked) throw tooMany(15 * 60);
    throw new HttpError(403, 'Current password is incorrect.');
  }
  await clearFailures(env, ip);
}

interface TotpRec {
  secret: string;
  lastStep: number;
}
async function getTotp(env: Env): Promise<TotpRec | null> {
  const raw = await env.CLOUDNOTES_KV.get('totp');
  if (!raw) return null;
  try {
    return await decryptJson<TotpRec>(env.SESSION_SECRET, raw);
  } catch {
    throw new HttpError(500, 'Stored 2FA data could not be decrypted (was SESSION_SECRET changed?). Delete the "totp" and "recovery_codes" KV keys to reset 2FA.');
  }
}

/** Accepts a 6-digit authenticator code (single use per time step) or a one-time recovery code. */
async function consumeSecondFactor(env: Env, rec: TotpRec, input: string): Promise<boolean> {
  const code = normalizeRecovery(input);
  if (/^\d{6}$/.test(code)) {
    const step = await verifyTotp(rec.secret, code);
    if (step === null || step <= rec.lastStep) return false;
    await env.CLOUDNOTES_KV.put('totp', await encryptJson(env.SESSION_SECRET, { ...rec, lastStep: step }));
    return true;
  }
  if (!/^[a-z2-7]{10}$/.test(code)) return false;
  const hashes = (await env.CLOUDNOTES_KV.get<string[]>('recovery_codes', 'json')) ?? [];
  const h = await hmac(env.SESSION_SECRET, `rc:${code}`);
  const idx = hashes.indexOf(h);
  if (idx < 0) return false;
  hashes.splice(idx, 1);
  await env.CLOUDNOTES_KV.put('recovery_codes', JSON.stringify(hashes));
  return true;
}

const CHALLENGE_TTL_MS = 5 * 60 * 1000;
async function makeChallenge(env: Env, ip: string) {
  const payload = `${Date.now() + CHALLENGE_TTL_MS}.${randomToken(12)}`;
  return `${payload}.${await hmac(env.SESSION_SECRET, `chal:${payload}:${ip}`)}`;
}
async function checkChallenge(env: Env, ip: string, token: string) {
  const parts = token.split('.');
  if (parts.length !== 3) return false;
  const exp = Number(parts[0]);
  if (!Number.isFinite(exp) || exp < Date.now()) return false;
  return verifyHmac(env.SESSION_SECRET, `chal:${parts[0]}.${parts[1]}:${ip}`, parts[2]);
}

async function login(request: Request, env: Env, ip: string): Promise<Response> {
  const body = await readJson(request);
  const wait = await lockRemaining(env, ip);
  if (wait > 0) throw tooMany(wait);

  const totp = await getTotp(env);
  const challenge = str(body.challenge);

  if (!challenge) {
    if (!(await verifyAppPassword(env, str(body.password)))) throw await failure(env, ip, 'Incorrect password.');
    if (totp) return json({ needsTotp: true, challenge: await makeChallenge(env, ip) });
  } else {
    if (!(await checkChallenge(env, ip, challenge)) || !totp) {
      throw new HttpError(401, 'Sign-in expired. Enter your password again.', { restart: true });
    }
    if (!(await consumeSecondFactor(env, totp, str(body.code)))) throw await failure(env, ip, 'That code was not accepted.');
  }

  await clearFailures(env, ip);
  return json({ ok: true }, 200, { 'Set-Cookie': await createSession(env) });
}

// ================= Protected routes =================
async function protectedRoute(route: string, request: Request, env: Env, ip: string, session: Session): Promise<Response> {
  const lockRes = await appLockRoute(route, env, session, {
    reauth: (password) => reauth(env, ip, password),
    checkSecondFactor: async (code) => {
      const totp = await getTotp(env);
      return totp ? consumeSecondFactor(env, totp, code) : null;
    },
    readJson: () => readJson(request),
  });
  if (lockRes) return lockRes;

  switch (route) {
    case 'GET /api/security/status': {
      const [totp, codes, pw] = await Promise.all([
        env.CLOUDNOTES_KV.get('totp'),
        env.CLOUDNOTES_KV.get<string[]>('recovery_codes', 'json'),
        env.CLOUDNOTES_KV.get('auth_password'),
      ]);
      return json({
        totpEnabled: !!totp,
        recoveryCodesRemaining: codes?.length ?? 0,
        passwordSource: pw ? 'kv' : 'master',
        sessionDays: await getSessionDays(env),
        maxSessionDays: MAX_SESSION_DAYS,
      });
    }

    case 'POST /api/security/session': {
      const b = await readJson(request);
      const days = Number(b.days);
      if (!Number.isInteger(days) || days < 1 || days > MAX_SESSION_DAYS) {
        throw new HttpError(400, `Choose a whole number of days from 1 to ${MAX_SESSION_DAYS}.`);
      }
      await reauth(env, ip, str(b.currentPassword));
      const r = await setSessionDays(request, env, days);
      if (r.setCookie) session.setCookie = r.setCookie;
      return json({ ok: true, sessionDays: r.days });
    }

    case 'POST /api/security/password': {
      const b = await readJson(request);
      const next = str(b.newPassword);
      if (next.length < 12 || next.length > 256) throw new HttpError(400, 'New password must be 12 to 256 characters.');
      await reauth(env, ip, str(b.currentPassword));
      await env.CLOUDNOTES_KV.put('auth_password', JSON.stringify(await hashPassword(next)));
      await revokeOtherSessions(env, session.sid);
      return json({ ok: true });
    }

    case 'POST /api/security/totp/setup': {
      if (await getTotp(env)) throw new HttpError(409, 'Two-factor authentication is already on.');
      const secret = generateTotpSecret();
      await env.CLOUDNOTES_KV.put('totp_pending', await encryptJson(env.SESSION_SECRET, { secret }), { expirationTtl: 600 });
      return json({ secret, uri: otpauthUri(secret) });
    }

    case 'POST /api/security/totp/enable': {
      const b = await readJson(request);
      const raw = await env.CLOUDNOTES_KV.get('totp_pending');
      if (!raw) throw new HttpError(400, 'Setup expired. Start again.');
      const { secret } = await decryptJson<{ secret: string }>(env.SESSION_SECRET, raw);
      const step = await verifyTotp(secret, normalizeRecovery(str(b.code)));
      if (step === null) throw new HttpError(400, 'That code was not accepted. Check your authenticator and try again.');
      const codes = generateRecoveryCodes(8);
      const hashes = await Promise.all(codes.map((c) => hmac(env.SESSION_SECRET, `rc:${normalizeRecovery(c)}`)));
      await env.CLOUDNOTES_KV.put('totp', await encryptJson(env.SESSION_SECRET, { secret, lastStep: step }));
      await env.CLOUDNOTES_KV.put('recovery_codes', JSON.stringify(hashes));
      await env.CLOUDNOTES_KV.delete('totp_pending');
      return json({ ok: true, recoveryCodes: codes });
    }

    case 'POST /api/security/totp/disable': {
      const b = await readJson(request);
      const totp = await getTotp(env);
      if (!totp) throw new HttpError(400, 'Two-factor authentication is not on.');
      await reauth(env, ip, str(b.password));
      if (!(await consumeSecondFactor(env, totp, str(b.code)))) throw new HttpError(403, 'That code was not accepted.');
      await Promise.all([env.CLOUDNOTES_KV.delete('totp'), env.CLOUDNOTES_KV.delete('recovery_codes')]);
      return json({ ok: true });
    }

    // ---------- Milestone 2.1: folders and .note bundles ----------
    case 'GET /api/notes/config': {
      const c = await Notes.loadConfig(await activeStorage(env));
      return json({ idPrefix: c.idPrefix, nextNumber: c.nextNumber });
    }

    case 'PUT /api/notes/config': {
      const b = await readJson(request);
      const c = await Notes.setIdPrefix(await activeStorage(env), str(b.idPrefix));
      return json({ idPrefix: c.idPrefix, nextNumber: c.nextNumber });
    }

    // Settings-backed prefix/counter for bookmark IDs (BM- by default). Not wired to real bookmark
    // creation yet — that lands in a later milestone — but the prefix must be configurable, not hardcoded,
    // before go-live, same as notes' NT-.
    case 'GET /api/bookmarks/config': {
      const c = await Notes.loadBookmarksConfig(await activeStorage(env));
      return json({ idPrefix: c.idPrefix, nextNumber: c.nextNumber });
    }

    case 'PUT /api/bookmarks/config': {
      const b = await readJson(request);
      const c = await Notes.setBookmarkIdPrefix(await activeStorage(env), str(b.idPrefix));
      return json({ idPrefix: c.idPrefix, nextNumber: c.nextNumber });
    }

    case 'POST /api/bookmarks/allocate': {
      const id = await Notes.allocateBookmarkId(await activeStorage(env));
      return json({ id }, 201);
    }

    case 'GET /api/folders': {
      const parent = Notes.folderSegs(new URL(request.url).searchParams.get('path'));
      return json({ path: parent.join('/'), folders: await Notes.listFolders(await activeStorage(env), parent) });
    }

    case 'POST /api/folders': {
      const b = await readJson(request);
      const folder = await Notes.createFolder(await activeStorage(env), Notes.folderSegs(b.parent), str(b.name));
      return json({ folder }, 201);
    }

    case 'POST /api/folders/rename': {
      const b = await readJson(request);
      const folder = await Notes.renameFolder(await activeStorage(env), Notes.folderSegs(b.path), str(b.newName));
      return json({ folder });
    }

    case 'POST /api/folders/move': {
      const b = await readJson(request);
      const folder = await Notes.moveFolder(await activeStorage(env), Notes.folderSegs(b.path), Notes.folderSegs(b.destination));
      return json({ folder });
    }

    case 'POST /api/folders/delete': {
      const b = await readJson(request);
      const r = await Notes.deleteFolder(await activeStorage(env), Notes.folderSegs(b.path));
      return json({ ok: true, trashed: r.trashed });
    }

    case 'GET /api/notes': {
      const q = new URL(request.url).searchParams;
      return json(await Notes.listNotes(await activeStorage(env), Notes.folderSegs(q.get('folder')), q.get('light') === '1'));
    }

    case 'POST /api/notes': {
      const b = await readJson(request, NOTE_READ_MAX, noteTooLarge(NOTE_MB_MAX));
      await checkNoteSize(env, b.body);
      const note = await Notes.createNote(
        await activeStorage(env),
        Notes.folderSegs(b.folder),
        typeof b.title === 'string' ? b.title : undefined,
        typeof b.body === 'string' ? b.body : '',
        b.starred === true,
        b.titleAlign === 'center' || b.titleAlign === 'right' ? b.titleAlign : undefined,
      );
      return json({ note }, 201);
    }

    // ---------- Transcribe: one short piece of audio (WAV) in, its text out ----------
    case 'POST /api/transcribe':
      return json(await transcribePiece(env, request, cleanLang(new URL(request.url).searchParams.get('lang'))));

    // ---------- how much of today's free Workers AI allowance is used (needs CF_ANALYTICS_TOKEN + CF_ACCOUNT_ID) ----------
    case 'GET /api/ai/usage':
      return json(await aiUsage(env, new URL(request.url).searchParams.get('refresh') === '1'));

    // ---------- Tidy up / Summarize / Bullet points: some text in, the result out ----------
    case 'POST /api/ai/rewrite': {
      const text = await readCapped(request, 1_000_000, 'This text is too long.');
      let input: unknown = null;
      try {
        input = JSON.parse(text);
      } catch {
        /* not JSON: rewriteText answers with its own message */
      }
      return json(await rewriteText(env, input));
    }

    // ---------- media files of a note (voice recordings) ----------
    case 'GET /api/media/limits':
      return json(mediaLimits(env));

    case 'PUT /api/notes/media': {
      const sp = new URL(request.url).searchParams;
      // The file goes straight through to the storage as a stream (nothing is held in memory), so its size must be announced.
      const size = Number(request.headers.get('Content-Length') ?? NaN);
      if (!Number.isFinite(size) || size <= 0 || !request.body) throw new HttpError(400, 'The file is empty or its size is unknown.');
      const partIndex = sp.get('part');
      const part = partIndex ? { index: Number(partIndex), parts: Number(sp.get('parts')), total: Number(sp.get('total')), partSize: Number(sp.get('partSize')) } : undefined;
      const limits = mediaLimits(env);
      if (size > limits.maxRequestBytes)
        throw new HttpError(413, `This is too big for one request (this server accepts ${Math.floor(limits.maxRequestBytes / 1048576)} MB); a bigger file has to be sent in parts.`);
      const r = await Notes.putMedia(await activeStorage(env), Notes.folderSegs(sp.get('folder')), noteId(sp.get('id')), sp.get('name'), request.body, { size, part, limits });
      return json({ ok: true, ...r });
    }

    case 'DELETE /api/notes/media': {
      const sp = new URL(request.url).searchParams;
      await Notes.deleteMedia(await activeStorage(env), Notes.folderSegs(sp.get('folder')), noteId(sp.get('id')), sp.get('name'));
      return json({ ok: true });
    }

    case 'GET /api/notes/media': {
      const sp = new URL(request.url).searchParams;
      return Notes.getMedia(
        await activeStorage(env),
        Notes.folderSegs(sp.get('folder')),
        noteId(sp.get('id')),
        sp.get('name'),
        request.headers.get('Range'),
        sp.get('download') === '1',
        sp.get('bundle'),
      );
    }

    case 'GET /api/notes/media-list': {
      const sp = new URL(request.url).searchParams;
      return json(await Notes.listMedia(await activeStorage(env), Notes.folderSegs(sp.get('folder')), noteId(sp.get('id')), sp.get('bundle')));
    }

    case 'POST /api/notes/size': {
      const b = await readJson(request);
      const note = await Notes.measureNote(await activeStorage(env), Notes.folderSegs(b.folder), noteId(b.id), str(b.bundle) || undefined);
      return json({ note });
    }

    case 'POST /api/notes/rename': {
      const b = await readJson(request);
      const note = await Notes.updateNote(await activeStorage(env), Notes.folderSegs(b.folder), noteId(b.id), { title: str(b.title) });
      return json({ note });
    }

    case 'POST /api/notes/move': {
      const b = await readJson(request);
      const note = await Notes.moveNote(
        await activeStorage(env),
        Notes.folderSegs(b.folder),
        noteId(b.id),
        Notes.folderSegs(b.destination),
      );
      return json({ note });
    }

    // ---------- note index and backlinks ----------
    // ---------- trash ----------
    case 'GET /api/trash': {
      const rel = Notes.trashSegs(new URL(request.url).searchParams.get('path')).slice(1);
      return json(await Notes.listTrash(await activeStorage(env), rel));
    }

    case 'GET /api/trash/note': {
      const sp = new URL(request.url).searchParams;
      const note = await Notes.getNote(await activeStorage(env), Notes.trashSegs(sp.get('path')), noteId(sp.get('id')));
      return json({ note });
    }

    case 'POST /api/trash/restore': {
      const b = await readJson(request);
      const storage = await activeStorage(env);
      if (b.kind === 'note') {
        const note = await Notes.restoreTrashedNote(storage, Notes.trashSegs(b.path).slice(1), noteId(b.id));
        return json({ ok: true, note });
      }
      if (b.kind === 'folder') {
        return json({ ok: true, ...(await Notes.restoreTrashedFolder(storage, Notes.trashSegs(b.path).slice(1))) });
      }
      throw new HttpError(400, 'Say whether to restore a note or a folder.');
    }

    case 'POST /api/trash/delete': {
      const b = await readJson(request);
      const rel = Notes.trashSegs(b.path).slice(1);
      if (b.kind === 'note') await Notes.deleteTrashed(await activeStorage(env), rel, noteId(b.id));
      else if (b.kind === 'folder') await Notes.deleteTrashed(await activeStorage(env), rel);
      else throw new HttpError(400, 'Say whether to delete a note or a folder.');
      return json({ ok: true });
    }

    case 'POST /api/trash/empty': {
      await Notes.emptyTrash(await activeStorage(env));
      return json({ ok: true });
    }

    case 'POST /api/trash/purge': {
      // the number of days comes from the saved settings, never from the request
      const v = await env.CLOUDNOTES_KV.get<{ settings?: unknown }>('settings', 'json');
      const days = (v?.settings ? sanitizeSettings(v.settings) : DEFAULT_SETTINGS).trashDays;
      return json({ ok: true, removed: await Notes.purgeTrash(await activeStorage(env), days) });
    }

    // ---------- settings (kept in KV, so they follow you across devices) ----------
    case 'GET /api/settings': {
      const v = await env.CLOUDNOTES_KV.get<{ settings?: unknown }>('settings', 'json');
      return json({ settings: v?.settings ? sanitizeSettings(v.settings) : null });
    }

    case 'PUT /api/settings': {
      const b = await readJson(request);
      const settings = sanitizeSettings(b.settings);
      await env.CLOUDNOTES_KV.put('settings', JSON.stringify({ version: 1, settings }));
      return json({ settings });
    }

    // ---------- recently opened notes (kept in KV, so it follows you across devices) ----------
    case 'GET /api/recent': {
      return json(recentReply(await readRecent(env)));
    }

    case 'POST /api/recent': {
      const b = await readJson(request);
      const id = noteId(b.id);
      const prev = await readRecent(env);
      const entries = [{ id, at: Date.now() }, ...prev.filter((x) => x.id !== id)].slice(0, 30);
      await env.CLOUDNOTES_KV.put('recent_opened', JSON.stringify(entries));
      return json(recentReply(entries));
    }

    case 'POST /api/index/folders': {
      const b = await readJson(request);
      const list = Array.isArray(b.folders) ? b.folders : [];
      if (list.length === 0 || list.length > 20) throw new HttpError(400, 'Send between 1 and 20 folders.');
      const folders = list.map((f) => Notes.folderSegs(f));
      return json(await Notes.indexFolders(await activeStorage(env), folders));
    }

    case 'GET /api/links': {
      return json({ links: await Notes.readLinks(await activeStorage(env)) });
    }

    case 'POST /api/index/notes': {
      const b = await readJson(request);
      const list = Array.isArray(b.notes) ? (b.notes as Record<string, unknown>[]) : [];
      if (list.length === 0 || list.length > 12) throw new HttpError(400, 'Send between 1 and 12 notes.');
      const items = list.map((n) => ({ id: noteId(n?.id), folder: Notes.folderSegs(n?.folder) }));
      return json({ notes: await Notes.readNotesForIndex(await activeStorage(env), items) });
    }

    case 'POST /api/links/index': {
      const b = await readJson(request);
      const list = Array.isArray(b.notes) ? (b.notes as Record<string, unknown>[]) : [];
      if (list.length === 0 || list.length > 12) throw new HttpError(400, 'Send between 1 and 12 notes.');
      const items = list.map((n) => ({ id: noteId(n?.id), folder: Notes.folderSegs(n?.folder) }));
      return json({ links: await Notes.indexNoteLinks(await activeStorage(env), items) });
    }

    case 'POST /api/notes/trash': {
      const b = await readJson(request);
      await Notes.trashNote(await activeStorage(env), Notes.folderSegs(b.folder), noteId(b.id));
      return json({ ok: true });
    }

    case 'GET /api/webdav/profiles': {
      const s = await loadStore(env);
      return json({ activeId: s.activeId, profiles: s.profiles.map(publicProfile) });
    }

    case 'POST /api/webdav/profiles': {
      const s = await loadStore(env);
      const profile: DavProfile = { id: randomToken(9), ...resolveProfileInput(await readJson(request)) };
      s.profiles.push(profile);
      if (!s.activeId) s.activeId = profile.id;
      await saveStore(env, s);
      return json({ profile: publicProfile(profile), activeId: s.activeId }, 201);
    }

    case 'PUT /api/webdav/active': {
      const b = await readJson(request);
      const s = await loadStore(env);
      if (!s.profiles.some((p) => p.id === str(b.id))) throw new HttpError(404, 'Profile not found.');
      s.activeId = str(b.id);
      await saveStore(env, s);
      return json({ ok: true });
    }

    case 'POST /api/webdav/test': {
      const b = await readJson(request);
      const s = await loadStore(env);
      const existing = s.profiles.find((p) => p.id === str(b.id));
      if (str(b.id) && !existing) throw new HttpError(404, 'Profile not found.');
      const candidate: DavProfile = { id: existing?.id ?? 'draft', ...resolveProfileInput(b, existing) };
      return json(await testConnection(withTimer(candidate, env)));
    }

    case 'GET /api/webdav/status': {
      const s = await loadStore(env);
      const active = s.profiles.find((p) => p.id === s.activeId);
      if (!active) return json({ configured: false });
      const r = await testConnection(withTimer(active, env));
      return json({ configured: true, id: active.id, name: active.name, baseFolder: active.baseFolder, rootLabel: active.rootLabel ?? '', ok: r.ok, message: r.message });
    }
  }

  const nm = route.match(/^(GET|PUT) \/api\/notes\/([A-Za-z0-9-]{1,40})$/);
  if (nm) {
    const id = noteId(nm[2]);
    if (nm[1] === 'GET') {
      const sp = new URL(request.url).searchParams;
      const folder = Notes.folderSegs(sp.get('folder'));
      return json({ note: await Notes.getNote(await activeStorage(env), folder, id, sp.get('bundle')) });
    }
    const b = await readJson(request, NOTE_READ_MAX, noteTooLarge(NOTE_MB_MAX));
    await checkNoteSize(env, b.body);
    const note = await Notes.updateNote(
      await activeStorage(env),
      Notes.folderSegs(b.folder),
      id,
      {
        title: typeof b.title === 'string' ? b.title : undefined,
        body: typeof b.body === 'string' ? b.body : undefined,
        starred: typeof b.starred === 'boolean' ? b.starred : undefined,
        titleAlign: b.titleAlign === 'left' || b.titleAlign === 'center' || b.titleAlign === 'right' ? b.titleAlign : undefined,
        mediaChanged: b.mediaChanged === true,
        removedMedia: Array.isArray(b.removedMedia) ? b.removedMedia.filter((x): x is string => typeof x === 'string').slice(0, 500) : undefined,
      },
      str(b.baseUpdated) || undefined,
      str(b.bundle) || undefined,
    );
    return json({ note });
  }

  const m = route.match(/^(PUT|DELETE) \/api\/webdav\/profiles\/([A-Za-z0-9_-]{1,64})$/);
  if (m) {
    const s = await loadStore(env);
    const i = s.profiles.findIndex((p) => p.id === m[2]);
    if (i < 0) throw new HttpError(404, 'Profile not found.');
    if (m[1] === 'PUT') {
      const updated: DavProfile = { id: s.profiles[i].id, ...resolveProfileInput(await readJson(request), s.profiles[i]) };
      // Where a connection points never changes after it is made (saved copies, ID counters and every device belong to that place).
      // Only the name, the password and the display name of the top folder can be edited; for another address, user or folder add a new connection.
      const cur = s.profiles[i];
      if (updated.url !== cur.url || updated.username !== cur.username || updated.baseFolder !== cur.baseFolder)
        throw new HttpError(400, 'The address, user name and folder of a cloud storage cannot be changed. Add a new cloud storage instead.');
      s.profiles[i] = updated;
      await saveStore(env, s);
      return json({ profile: publicProfile(updated) });
    }
    s.profiles.splice(i, 1);
    if (s.activeId === m[2]) s.activeId = s.profiles[0]?.id ?? null;
    await saveStore(env, s);
    return json({ ok: true, activeId: s.activeId });
  }

  throw new HttpError(404, 'Not found.');
}

// ================= Milestone 2.1 helpers =================
interface RecentEntry {
  id: string;
  /** When the note was opened (ms). 0 for entries saved before times were kept. */
  at: number;
}

/** The recently opened notes. Older installs stored only the IDs, so both shapes are read. */
async function readRecent(env: Env): Promise<RecentEntry[]> {
  const raw = (await env.CLOUDNOTES_KV.get<unknown[]>('recent_opened', 'json')) ?? [];
  const out: RecentEntry[] = [];
  for (const x of raw) {
    if (typeof x === 'string') out.push({ id: x, at: 0 });
    else if (x && typeof x === 'object' && typeof (x as RecentEntry).id === 'string') {
      const at = Number((x as RecentEntry).at);
      out.push({ id: (x as RecentEntry).id, at: Number.isFinite(at) ? at : 0 });
    }
  }
  return out;
}
const recentReply = (entries: RecentEntry[]) => ({ ids: entries.map((e) => e.id), entries });

/** The profile with a timer that adds each call's wait to this request's Server-Timing (the stored profile is not changed). */
function withTimer(p: DavProfile, env: Env): DavProfile {
  const t = env.TIMING;
  return t ? { ...p, timer: (ms, info) => t.addStorage(ms, info) } : p;
}

async function activeStorage(env: Env): Promise<Storage> {
  const store = await loadStore(env);
  const profile = store.profiles.find((p) => p.id === store.activeId);
  if (!profile) throw new HttpError(409, 'Connect a cloud storage profile in Settings first.', { code: 'no_profile' });
  const storage = davStorage(withTimer(profile, env));
  await storage.ensureReady();
  return storage;
}

function noteId(v: unknown): string {
  const id = str(v);
  if (!Notes.ID_RE.test(id)) throw new HttpError(400, 'Invalid note id.');
  return id;
}
