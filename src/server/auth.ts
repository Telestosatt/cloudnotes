import { Env } from './env';
import { hmac, randomToken, verifyHmac } from './crypto';

export const COOKIE = '__Host-cn_session';
const DAY_MS = 24 * 3600 * 1000;
export const DEFAULT_SESSION_DAYS = 7; // sliding window, unless changed in Settings > Security
export const MAX_SESSION_DAYS = 90; // hard cap from login, whatever the setting
const SLIDING_MS = DEFAULT_SESSION_DAYS * DAY_MS;
const MAX_MS = MAX_SESSION_DAYS * DAY_MS;
const SESSION_DAYS_KEY = 'session_days';
const REFRESH_AFTER_MS = 3600 * 1000; // throttle KV writes to <= 1/hour per session
const MAX_FAILS = 5;
const LOCK_MS = 15 * 60 * 1000;

interface SessionRec {
  created: number;
  exp: number;
  /** Sliding window of this session in ms (sessions made before the setting existed use the default). */
  slide?: number;
  /** App Lock: this browser session is showing the lock screen (survives a reload). */
  locked?: boolean;
}

const clampDays = (n: unknown) => {
  const v = Math.round(Number(n));
  return Number.isFinite(v) ? Math.min(MAX_SESSION_DAYS, Math.max(1, v)) : DEFAULT_SESSION_DAYS;
};

/** The configured session length in days (1 to 90, default 7). */
export async function getSessionDays(env: Env): Promise<number> {
  const raw = await env.CLOUDNOTES_KV.get(SESSION_DAYS_KEY);
  return raw === null ? DEFAULT_SESSION_DAYS : clampDays(raw);
}
export interface Session {
  sid: string;
  rec: SessionRec;
  setCookie?: string;
}

export const cookieHeader = (value: string, maxAgeSec: number) =>
  `${COOKIE}=${value}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAgeSec}`;
export const clearCookie = () => cookieHeader('', 0);

function readCookie(req: Request, name: string): string | null {
  const raw = req.headers.get('Cookie');
  if (!raw) return null;
  for (const part of raw.split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return null;
}

async function parseCookie(req: Request, env: Env): Promise<{ raw: string; sid: string } | null> {
  const raw = readCookie(req, COOKIE);
  if (!raw) return null;
  const dot = raw.indexOf('.');
  if (dot < 1) return null;
  const sid = raw.slice(0, dot);
  if (!(await verifyHmac(env.SESSION_SECRET, `sess:${sid}`, raw.slice(dot + 1)))) return null;
  return { raw, sid };
}

export async function createSession(env: Env): Promise<string> {
  const now = Date.now();
  const sid = randomToken(32);
  const slide = (await getSessionDays(env)) * DAY_MS;
  const rec: SessionRec = { created: now, exp: now + slide, slide };
  const ttl = Math.floor(slide / 1000);
  await env.CLOUDNOTES_KV.put(`session:${sid}`, JSON.stringify(rec), { expirationTtl: ttl });
  return cookieHeader(`${sid}.${await hmac(env.SESSION_SECRET, `sess:${sid}`)}`, ttl);
}

/**
 * Saves the session length. It applies to every future sign-in and to the current session right away
 * (the 90-day cap counted from sign-in still wins). Other signed-in devices keep the length they signed in with.
 * Returns the Set-Cookie header that carries the current session's new lifetime.
 */
export async function setSessionDays(req: Request, env: Env, days: number): Promise<{ days: number; setCookie?: string }> {
  const d = clampDays(days);
  await env.CLOUDNOTES_KV.put(SESSION_DAYS_KEY, String(d));
  const c = await parseCookie(req, env);
  if (!c) return { days: d };
  const key = `session:${c.sid}`;
  const rec = await env.CLOUDNOTES_KV.get<SessionRec>(key, 'json');
  if (!rec) return { days: d };
  const now = Date.now();
  const slide = d * DAY_MS;
  const exp = Math.min(now + slide, rec.created + MAX_MS);
  const ttl = Math.max(60, Math.ceil((exp - now) / 1000));
  await env.CLOUDNOTES_KV.put(key, JSON.stringify({ created: rec.created, exp, slide, ...(rec.locked ? { locked: true } : {}) }), { expirationTtl: ttl });
  return { days: d, setCookie: cookieHeader(c.raw, ttl) };
}

export async function getSession(req: Request, env: Env): Promise<Session | null> {
  const c = await parseCookie(req, env);
  if (!c) return null;
  const key = `session:${c.sid}`;
  const rec = await env.CLOUDNOTES_KV.get<SessionRec>(key, 'json');
  const now = Date.now();
  if (!rec) return null;
  if (rec.exp <= now || rec.created + MAX_MS <= now) {
    await env.CLOUDNOTES_KV.delete(key);
    return null;
  }
  const slide = rec.slide ?? SLIDING_MS;
  const newExp = Math.min(now + slide, rec.created + MAX_MS);
  if (newExp - rec.exp >= REFRESH_AFTER_MS) {
    const ttl = Math.max(60, Math.ceil((newExp - now) / 1000));
    const next: SessionRec = { created: rec.created, exp: newExp, slide, ...(rec.locked ? { locked: true } : {}) };
    await env.CLOUDNOTES_KV.put(key, JSON.stringify(next), { expirationTtl: ttl });
    return { sid: c.sid, rec: next, setCookie: cookieHeader(c.raw, ttl) };
  }
  return { sid: c.sid, rec };
}

/** Sets or clears the App Lock flag on one session, keeping its lifetime. */
export async function setSessionLocked(env: Env, sid: string, locked: boolean): Promise<void> {
  const key = `session:${sid}`;
  const rec = await env.CLOUDNOTES_KV.get<SessionRec>(key, 'json');
  if (!rec || !!rec.locked === locked) return;
  const { locked: _old, ...rest } = rec;
  const next: SessionRec = locked ? { ...rest, locked: true } : rest;
  const ttl = Math.max(60, Math.ceil((rec.exp - Date.now()) / 1000));
  await env.CLOUDNOTES_KV.put(key, JSON.stringify(next), { expirationTtl: ttl });
}

/** Clears the App Lock flag on every session (used when App Lock is turned off). */
export async function unlockAllSessions(env: Env): Promise<void> {
  let cursor: string | undefined;
  do {
    const l = await env.CLOUDNOTES_KV.list({ prefix: 'session:', cursor });
    await Promise.all(l.keys.map((k) => setSessionLocked(env, k.name.slice(8), false)));
    cursor = l.list_complete ? undefined : l.cursor;
  } while (cursor);
}

export async function destroySession(req: Request, env: Env): Promise<void> {
  const c = await parseCookie(req, env);
  if (c) await env.CLOUDNOTES_KV.delete(`session:${c.sid}`);
}

export async function revokeOtherSessions(env: Env, keepSid: string): Promise<void> {
  let cursor: string | undefined;
  do {
    const l = await env.CLOUDNOTES_KV.list({ prefix: 'session:', cursor });
    await Promise.all(
      l.keys.filter((k) => k.name !== `session:${keepSid}`).map((k) => env.CLOUDNOTES_KV.delete(k.name)),
    );
    cursor = l.list_complete ? undefined : l.cursor;
  } while (cursor);
}

// ---- Brute-force lockout per client IP ----
interface FailRec {
  count: number;
  lockedUntil?: number;
}
const failKey = (ip: string) => `fail:${ip}`;

export async function lockRemaining(env: Env, ip: string): Promise<number> {
  const rec = await env.CLOUDNOTES_KV.get<FailRec>(failKey(ip), 'json');
  if (rec?.lockedUntil && rec.lockedUntil > Date.now()) return Math.ceil((rec.lockedUntil - Date.now()) / 1000);
  return 0;
}

export async function recordFailure(env: Env, ip: string): Promise<{ locked: boolean; attemptsLeft: number }> {
  const now = Date.now();
  let rec = (await env.CLOUDNOTES_KV.get<FailRec>(failKey(ip), 'json')) ?? { count: 0 };
  if (rec.lockedUntil && rec.lockedUntil <= now) rec = { count: 0 };
  rec.count += 1;
  if (rec.count >= MAX_FAILS) rec.lockedUntil = now + LOCK_MS;
  await env.CLOUDNOTES_KV.put(failKey(ip), JSON.stringify(rec), {
    expirationTtl: rec.lockedUntil ? LOCK_MS / 1000 + 60 : 3600,
  });
  return { locked: !!rec.lockedUntil, attemptsLeft: Math.max(0, MAX_FAILS - rec.count) };
}

export const clearFailures = (env: Env, ip: string) => env.CLOUDNOTES_KV.delete(failKey(ip));
