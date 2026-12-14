import { Env, HttpError, json } from './env';
import { decryptJson, encryptJson, hashPassword, verifyPassword, type PasswordRecord } from './crypto';
import { setSessionLocked, unlockAllSessions, type Session } from './auth';
import {
  DEFAULT_APPLOCK, MAX_COOLDOWN_SEC, sanitizeAppLock, validPin, PIN_MAX, PIN_MIN,
  type AppLockConfig, type AppLockStatus,
} from '../shared/applock';

// KV keys: the PIN hash, its limits and its failure counter live here only — never in the synced settings, never on WebDAV.
const PIN_KEY = 'applock_pin';
const CFG_KEY = 'applock_cfg';
const STATE_KEY = 'applock_state';

interface State {
  fails: number;
  lockedUntil: number;
  /** How many cooldowns have started since the last correct PIN (for the growing cooldown). */
  rounds: number;
}
const EMPTY: State = { fails: 0, lockedUntil: 0, rounds: 0 };

export interface AppLockDeps {
  /** Password check (failures count toward the sign-in lockout); throws on a wrong password. */
  reauth: (password: string) => Promise<void>;
  /** Null when 2FA is off. Otherwise checks the code and returns whether it was accepted. */
  checkSecondFactor: (code: string) => Promise<boolean | null>;
  readJson: () => Promise<Record<string, unknown>>;
}

const str = (v: unknown) => (typeof v === 'string' ? v : '');

async function getPin(env: Env): Promise<PasswordRecord | null> {
  const raw = await env.CLOUDNOTES_KV.get(PIN_KEY);
  if (!raw) return null;
  try {
    return await decryptJson<PasswordRecord>(env.SESSION_SECRET, raw);
  } catch {
    return null;
  }
}
async function getConfig(env: Env): Promise<AppLockConfig> {
  return sanitizeAppLock((await env.CLOUDNOTES_KV.get<unknown>(CFG_KEY, 'json')) ?? DEFAULT_APPLOCK);
}
async function getState(env: Env): Promise<State> {
  const s = await env.CLOUDNOTES_KV.get<State>(STATE_KEY, 'json');
  return s ? { fails: s.fails | 0, lockedUntil: Number(s.lockedUntil) || 0, rounds: s.rounds | 0 } : { ...EMPTY };
}
const putState = (env: Env, s: State) =>
  env.CLOUDNOTES_KV.put(STATE_KEY, JSON.stringify(s), { expirationTtl: 2 * 24 * 3600 + 60 });

export const pinCooldown = (cfg: AppLockConfig, rounds: number) =>
  Math.min(MAX_COOLDOWN_SEC, cfg.growing ? cfg.cooldownSec * 2 ** Math.min(rounds, 12) : cfg.cooldownSec);

const tooMany = (seconds: number) =>
  new HttpError(429, `Too many wrong PINs. Try again in ${seconds} second${seconds === 1 ? '' : 's'}.`, { retryAfter: seconds });

/** Checks a PIN against the saved one, counting failures. Throws 403 (wrong, with attemptsLeft) or 429 (cooldown). */
async function checkPin(env: Env, pin: string): Promise<void> {
  const rec = await getPin(env);
  if (!rec) throw new HttpError(409, 'App Lock is not turned on.');
  const [cfg, st0] = await Promise.all([getConfig(env), getState(env)]);
  const now = Date.now();
  let st = st0;
  if (st.lockedUntil > now) throw tooMany(Math.ceil((st.lockedUntil - now) / 1000));
  if (st.lockedUntil) st = { ...st, fails: 0, lockedUntil: 0 };
  const ok = pin.length >= PIN_MIN && pin.length <= PIN_MAX && (await verifyPassword(pin, rec));
  if (ok) {
    if (st0.fails || st0.lockedUntil || st0.rounds) await env.CLOUDNOTES_KV.delete(STATE_KEY);
    return;
  }
  st = { ...st, fails: st.fails + 1 };
  if (st.fails >= cfg.maxAttempts) {
    const sec = pinCooldown(cfg, st.rounds);
    await putState(env, { fails: 0, lockedUntil: now + sec * 1000, rounds: st.rounds + 1 });
    throw tooMany(sec);
  }
  await putState(env, st);
  throw new HttpError(403, 'That PIN is not correct.', { attemptsLeft: cfg.maxAttempts - st.fails });
}

async function status(env: Env, session: Session, totpOn: boolean): Promise<AppLockStatus> {
  const [pin, config, st] = await Promise.all([getPin(env), getConfig(env), getState(env)]);
  const now = Date.now();
  const cooling = st.lockedUntil > now;
  return {
    enabled: !!pin,
    config,
    locked: !!pin && !!session.rec.locked,
    attemptsLeft: Math.max(0, config.maxAttempts - (cooling || !st.lockedUntil ? st.fails : 0)),
    retryAfter: cooling ? Math.ceil((st.lockedUntil - now) / 1000) : 0,
    totpEnabled: totpOn,
  };
}

const newPinOf = (b: Record<string, unknown>, key = 'newPin') => {
  const v = b[key];
  if (!validPin(v)) throw new HttpError(400, `The PIN must be ${PIN_MIN} to ${PIN_MAX} digits (numbers only).`);
  return v;
};
async function savePin(env: Env, pin: string) {
  await env.CLOUDNOTES_KV.put(PIN_KEY, await encryptJson(env.SESSION_SECRET, await hashPassword(pin)));
  await env.CLOUDNOTES_KV.delete(STATE_KEY);
}

/** Returns null when the route is not an App Lock route. */
export async function appLockRoute(route: string, env: Env, session: Session, deps: AppLockDeps): Promise<Response | null> {
  if (!route.includes(' /api/applock/')) return null;
  const totpOn = async () => (await deps.checkSecondFactor('')) !== null;
  switch (route) {
    case 'GET /api/applock/status':
      return json(await status(env, session, await totpOn()));

    case 'POST /api/applock/lock': {
      if (!(await getPin(env))) throw new HttpError(409, 'Turn on App Lock in Settings first.');
      await setSessionLocked(env, session.sid, true);
      session.rec.locked = true;
      return json({ ok: true });
    }

    case 'POST /api/applock/unlock': {
      const b = await deps.readJson();
      await checkPin(env, str(b.pin));
      await setSessionLocked(env, session.sid, false);
      session.rec.locked = false;
      return json({ ok: true });
    }

    case 'POST /api/applock/enable': {
      const b = await deps.readJson();
      if (await getPin(env)) throw new HttpError(409, 'App Lock is already on.');
      const pin = newPinOf(b, 'pin');
      await deps.reauth(str(b.currentPassword));
      await env.CLOUDNOTES_KV.put(CFG_KEY, JSON.stringify(sanitizeAppLock(b.config ?? DEFAULT_APPLOCK)));
      await savePin(env, pin);
      return json({ ok: true });
    }

    case 'POST /api/applock/pin': {
      const b = await deps.readJson();
      const next = newPinOf(b);
      await checkPin(env, str(b.currentPin));
      await savePin(env, next);
      return json({ ok: true });
    }

    case 'POST /api/applock/config': {
      const b = await deps.readJson();
      await checkPin(env, str(b.currentPin));
      const cfg = sanitizeAppLock(b);
      await env.CLOUDNOTES_KV.put(CFG_KEY, JSON.stringify(cfg));
      return json({ ok: true, config: cfg });
    }

    case 'POST /api/applock/disable': {
      const b = await deps.readJson();
      await checkPin(env, str(b.currentPin));
      await Promise.all([env.CLOUDNOTES_KV.delete(PIN_KEY), env.CLOUDNOTES_KV.delete(STATE_KEY)]);
      await unlockAllSessions(env);
      session.rec.locked = false;
      return json({ ok: true });
    }

    // "Forgot PIN": prove it is the owner with the app password (+ 2FA code) — stays signed in, unlocks in place, sets a new PIN.
    case 'POST /api/applock/reset': {
      const b = await deps.readJson();
      if (!(await getPin(env))) throw new HttpError(409, 'App Lock is not turned on.');
      const next = newPinOf(b);
      await deps.reauth(str(b.password));
      const second = await deps.checkSecondFactor(str(b.code));
      if (second === false) throw new HttpError(403, 'That code was not accepted.');
      await savePin(env, next);
      await setSessionLocked(env, session.sid, false);
      session.rec.locked = false;
      return json({ ok: true });
    }
  }
  throw new HttpError(404, 'Not found.');
}
