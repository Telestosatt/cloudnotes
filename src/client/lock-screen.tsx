import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { PIN_MAX, PIN_MIN, validPin } from '../shared/applock';
import { ApiError, api } from './api';
import { APPLOCK_HOST_ID, appLock, useAppLock, useLockInfo } from './app-lock';

function host(): HTMLElement {
  let el = document.getElementById(APPLOCK_HOST_ID);
  if (!el) {
    el = document.createElement('div');
    el.id = APPLOCK_HOST_ID;
    document.body.appendChild(el);
  }
  return el;
}

const digits = (v: string) => v.replace(/\D/g, '').slice(0, PIN_MAX);
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** "1 minute 5 seconds" style countdown. */
export function waitText(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  if (m >= 60) return `${plural(Math.floor(m / 60), 'hour', 'hours')} ${plural(m % 60, 'minute', 'minutes')}`;
  return m > 0 ? `${plural(m, 'minute', 'minutes')} ${plural(s, 'second', 'seconds')}` : plural(s, 'second', 'seconds');
}

/**
 * The App Lock screen. It covers everything (also Settings, the PDF window and the picture viewer), shows only safe status
 * (attempts left, cooldown, cloud connection, counts) and never a note title or text.
 */
export function AppLockScreen({ onUnauthorized }: { onUnauthorized: () => void }) {
  const lock = useAppLock();
  const info = useLockInfo();
  const [pin, setPin] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [attemptsLeft, setAttemptsLeft] = useState<number | null>(null);
  const [until, setUntil] = useState(0);
  const [now, setNow] = useState(Date.now());
  const [busy, setBusy] = useState(false);
  const [forgot, setForgot] = useState(false);
  const [pw, setPw] = useState('');
  const [code, setCode] = useState('');
  const [np, setNp] = useState('');
  const [np2, setNp2] = useState('');
  const pinRef = useRef<HTMLInputElement>(null);
  const boxRef = useRef<HTMLDivElement>(null);

  const wait = Math.max(0, Math.ceil((until - now) / 1000));
  const cooling = wait > 0;

  const handleErr = useCallback(
    (e: unknown, fallback: string) => {
      if (e instanceof ApiError && e.status === 401) return onUnauthorized();
      if (e instanceof ApiError && e.status === 429) {
        const sec = Number(e.extra.retryAfter) || 60;
        setUntil(Date.now() + sec * 1000);
        setNow(Date.now());
        setAttemptsLeft(null);
        setError(null);
      } else if (e instanceof ApiError && typeof e.extra.attemptsLeft === 'number') {
        setAttemptsLeft(e.extra.attemptsLeft);
        setError(e.message);
      } else setError(e instanceof Error ? e.message : fallback);
    },
    [onUnauthorized],
  );

  // On show: ask the server how many attempts are left / how long the cooldown still runs (the counters live there).
  useEffect(() => {
    let alive = true;
    api
      .applockStatus()
      .then((s) => {
        if (!alive) return;
        setAttemptsLeft(s.retryAfter > 0 ? null : s.attemptsLeft);
        if (s.retryAfter > 0) setUntil(Date.now() + s.retryAfter * 1000);
      })
      .catch((e) => handleErr(e, 'Could not read the lock status.'));
    return () => {
      alive = false;
    };
  }, [handleErr]);

  useEffect(() => {
    if (!cooling) return;
    const t = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(t);
  }, [cooling]);

  useEffect(() => {
    if (!forgot && !cooling) pinRef.current?.focus();
  }, [forgot, cooling]);

  async function submitPin(e: React.FormEvent) {
    e.preventDefault();
    if (busy || cooling || !pin) return;
    setBusy(true);
    setError(null);
    try {
      await api.applockUnlock(pin);
      setPin('');
      appLock.unlocked();
    } catch (err) {
      setPin('');
      handleErr(err, 'Could not unlock.');
    } finally {
      setBusy(false);
    }
  }

  async function submitReset(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return;
    setError(null);
    if (!validPin(np)) return setError(`The new PIN must be ${PIN_MIN} to ${PIN_MAX} digits (numbers only).`);
    if (np !== np2) return setError('The two new PINs are not the same.');
    setBusy(true);
    try {
      await api.applockReset(pw, code, np);
      setPw('');
      setCode('');
      setNp('');
      setNp2('');
      setForgot(false);
      appLock.unlocked();
    } catch (err) {
      handleErr(err, 'Could not reset the PIN.');
    } finally {
      setBusy(false);
    }
  }

  // Keep the keyboard inside the lock screen (everything behind it is inert as well).
  function onKeyDown(e: React.KeyboardEvent) {
    e.nativeEvent.stopPropagation();
    if (e.key !== 'Tab') return;
    const els = Array.from(boxRef.current?.querySelectorAll<HTMLElement>('button, input, [href]') ?? []).filter((el) => !(el as HTMLButtonElement).disabled);
    if (els.length === 0) return e.preventDefault();
    const first = els[0];
    const last = els[els.length - 1];
    const active = document.activeElement;
    if (e.shiftKey && (active === first || !boxRef.current?.contains(active))) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && (active === last || !boxRef.current?.contains(active))) {
      e.preventDefault();
      first.focus();
    }
  }

  const facts: string[] = [];
  if (info.unsaved > 0) facts.push(plural(info.unsaved, 'unsaved note', 'unsaved notes'));
  if (info.uploads > 0) facts.push('Uploading to cloud…');
  if (info.recording) facts.push('Recording');
  if (!info.uploads && (info.saving || info.syncing)) facts.push('Syncing…');
  if (info.failed) facts.push(info.failed === 'upload' ? 'Upload failed — unlock to retry' : 'Save failed — unlock to retry');

  return createPortal(
    <div className="applock" role="dialog" aria-modal="true" aria-labelledby="applock-title" data-testid="applock" onKeyDown={onKeyDown}>
      <div className="applock-card" ref={boxRef}>
        <h1 id="applock-title" className="applock-title">
          <span aria-hidden="true">🔒</span> CloudNotes is locked
        </h1>
        {!forgot ? (
          <form onSubmit={submitPin}>
            <p className="applock-sub">Enter your PIN to continue. Your work is safe: saving and uploads carry on.</p>
            <label htmlFor="applock-pin" className="applock-label">
              PIN
            </label>
            <input
              id="applock-pin"
              ref={pinRef}
              className="applock-pin"
              type="password"
              inputMode="numeric"
              autoComplete="off"
              maxLength={PIN_MAX}
              value={pin}
              disabled={cooling || busy}
              onChange={(e) => setPin(digits(e.target.value))}
              aria-describedby="applock-status"
            />
            <div id="applock-status" className="applock-status" role="status" aria-live="polite">
              {cooling ? (
                <span data-testid="applock-cooldown">Too many wrong PINs. Try again in {waitText(wait)}.</span>
              ) : error ? (
                <span className="applock-err">{error}</span>
              ) : null}
              {!cooling && attemptsLeft !== null && (
                <span data-testid="applock-attempts">
                  {' '}
                  {plural(attemptsLeft, 'attempt', 'attempts')} left.
                </span>
              )}
            </div>
            <button type="submit" className="primary applock-go" disabled={busy || cooling || pin.length < PIN_MIN}>
              {busy ? 'Checking…' : 'Unlock'}
            </button>
            <button type="button" className="applock-link" onClick={() => { setForgot(true); setError(null); }}>
              Forgot PIN?
            </button>
          </form>
        ) : (
          <form onSubmit={submitReset}>
            <p className="applock-sub">
              Prove it is you with your app password{lock.totpEnabled ? ' and a 2FA code' : ''}, then choose a new PIN. You stay signed in and nothing is lost.
            </p>
            {error && <div className="applock-err" role="alert">{error}</div>}
            <label htmlFor="applock-pw" className="applock-label">App password</label>
            <input id="applock-pw" type="password" autoComplete="current-password" value={pw} onChange={(e) => setPw(e.target.value)} autoFocus />
            {lock.totpEnabled && (
              <>
                <label htmlFor="applock-code" className="applock-label">2FA or recovery code</label>
                <input id="applock-code" type="text" autoComplete="one-time-code" value={code} onChange={(e) => setCode(e.target.value)} />
              </>
            )}
            <label htmlFor="applock-new" className="applock-label">New PIN ({PIN_MIN}–{PIN_MAX} digits)</label>
            <input id="applock-new" type="password" inputMode="numeric" autoComplete="off" maxLength={PIN_MAX} value={np} onChange={(e) => setNp(digits(e.target.value))} />
            <label htmlFor="applock-new2" className="applock-label">New PIN again</label>
            <input id="applock-new2" type="password" inputMode="numeric" autoComplete="off" maxLength={PIN_MAX} value={np2} onChange={(e) => setNp2(digits(e.target.value))} />
            <button type="submit" className="primary applock-go" disabled={busy || !pw || !np}>
              {busy ? 'Checking…' : 'Unlock and set the new PIN'}
            </button>
            <button type="button" className="applock-link" onClick={() => { setForgot(false); setError(null); }}>
              Back to PIN
            </button>
          </form>
        )}
        {facts.length > 0 && (
          <ul className="applock-facts" aria-label="Status" data-testid="applock-facts" aria-live="polite">
            {facts.map((f) => (
              <li key={f} className={f.includes('failed') ? 'applock-err' : undefined}>
                {f}
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>,
    host(),
  );
}
