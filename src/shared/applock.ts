/** App Lock (screen lock) limits shared by the Worker and the browser. */
export interface AppLockConfig {
  /** Wrong PINs allowed before a cooldown (3–10). */
  maxAttempts: number;
  /** Base cooldown in seconds. */
  cooldownSec: number;
  /** Each further lock-out doubles the cooldown (up to 24 h). */
  growing: boolean;
  /** Lock after this many idle minutes; 0 = off. */
  idleMin: number;
  /** Lock when the tab has been hidden for this many minutes; 0 = off. */
  hiddenMin: number;
}

export const COOLDOWN_CHOICES = [30, 60, 300, 900, 1800] as const;
export const IDLE_CHOICES = [0, 1, 2, 5, 10, 15] as const;
export const HIDDEN_CHOICES = [0, 1, 2, 5, 10, 15, 30] as const;
export const MAX_ATTEMPTS_MIN = 3;
export const MAX_ATTEMPTS_MAX = 10;
export const PIN_MIN = 4;
export const PIN_MAX = 8;
export const MAX_COOLDOWN_SEC = 24 * 3600;

export const DEFAULT_APPLOCK: AppLockConfig = { maxAttempts: 5, cooldownSec: 60, growing: false, idleMin: 0, hiddenMin: 0 };

export const validPin = (v: unknown): v is string => typeof v === 'string' && new RegExp(`^\\d{${PIN_MIN},${PIN_MAX}}$`).test(v);

const pick = <T extends number>(v: unknown, list: readonly T[], dflt: T): T => (list.includes(Number(v) as T) ? (Number(v) as T) : dflt);

export function sanitizeAppLock(raw: unknown): AppLockConfig {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const m = Math.round(Number(r.maxAttempts));
  return {
    maxAttempts: Number.isFinite(m) ? Math.min(MAX_ATTEMPTS_MAX, Math.max(MAX_ATTEMPTS_MIN, m)) : DEFAULT_APPLOCK.maxAttempts,
    cooldownSec: pick(r.cooldownSec, COOLDOWN_CHOICES, DEFAULT_APPLOCK.cooldownSec),
    growing: r.growing === true,
    idleMin: pick(r.idleMin, IDLE_CHOICES, 0),
    hiddenMin: pick(r.hiddenMin, HIDDEN_CHOICES, 0),
  };
}

/** What the browser learns about App Lock (never the PIN or its hash). */
export interface AppLockStatus {
  enabled: boolean;
  config: AppLockConfig;
  /** This browser session is locked right now. */
  locked: boolean;
  /** Wrong PINs left before a cooldown starts. */
  attemptsLeft: number;
  /** Seconds of cooldown left (0 = none). */
  retryAfter: number;
  totpEnabled: boolean;
}
