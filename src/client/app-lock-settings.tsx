import { useEffect, useState } from 'react';
import {
  COOLDOWN_CHOICES, DEFAULT_APPLOCK, HIDDEN_CHOICES, IDLE_CHOICES, MAX_ATTEMPTS_MAX, MAX_ATTEMPTS_MIN, PIN_MAX, PIN_MIN, validPin,
  type AppLockConfig,
} from '../shared/applock';
import { ApiError, api } from './api';
import { appLock, useAppLock } from './app-lock';
import { waitText } from './lock-screen';

const digits = (v: string) => v.replace(/\D/g, '').slice(0, PIN_MAX);
const cooldownLabel = (s: number) => (s < 60 ? `${s} seconds` : s === 60 ? '1 minute' : `${s / 60} minutes`);
const minutesLabel = (m: number, off: string) => (m === 0 ? off : m === 1 ? '1 minute' : `${m} minutes`);

/** Settings → Security → App Lock: the PIN screen and its limits. Every change to the limits or the PIN needs the current PIN. */
export function AppLockSection({ onUnauthorized }: { onUnauthorized: () => void }) {
  const lock = useAppLock();
  const [notice, setNotice] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const [pw, setPw] = useState('');
  const [pin, setPin] = useState('');
  const [pin2, setPin2] = useState('');

  const [cfg, setCfg] = useState<AppLockConfig>(lock.config);
  const [cfgPin, setCfgPin] = useState('');

  const [curPin, setCurPin] = useState('');
  const [newPin, setNewPin] = useState('');
  const [newPin2, setNewPin2] = useState('');

  const [offPin, setOffPin] = useState('');

  const [rPw, setRPw] = useState('');
  const [rCode, setRCode] = useState('');
  const [rPin, setRPin] = useState('');
  const [rPin2, setRPin2] = useState('');

  useEffect(() => {
    void appLock.refresh();
  }, []);
  useEffect(() => setCfg(lock.config), [lock.config]);

  async function run(fn: () => Promise<string>, after?: () => void) {
    setNotice(null);
    setBusy(true);
    try {
      const text = await fn();
      after?.();
      appLock.changed(await api.applockStatus());
      setNotice({ kind: 'ok', text });
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) return onUnauthorized();
      if (e instanceof ApiError && e.status === 429) {
        setNotice({ kind: 'err', text: `Too many wrong PINs. Try again in ${waitText(Number(e.extra.retryAfter) || 60)}.` });
      } else if (e instanceof ApiError && typeof e.extra.attemptsLeft === 'number') {
        setNotice({ kind: 'err', text: `${e.message} ${e.extra.attemptsLeft} attempt${e.extra.attemptsLeft === 1 ? '' : 's'} left before a cooldown.` });
      } else setNotice({ kind: 'err', text: e instanceof Error ? e.message : 'That did not work.' });
    } finally {
      setBusy(false);
    }
  }
  const pinProblem = (a: string, b: string): string | null =>
    !validPin(a) ? `The PIN must be ${PIN_MIN} to ${PIN_MAX} digits (numbers only).` : a !== b ? 'The two PINs are not the same.' : null;
  const refuse = (text: string) => setNotice({ kind: 'err', text });

  function turnOn(e: React.FormEvent) {
    e.preventDefault();
    const p = pinProblem(pin, pin2);
    if (p) return refuse(p);
    void run(
      async () => {
        await api.applockEnable(pw, pin, DEFAULT_APPLOCK);
        return 'App Lock is on. Use the App Lock button in the top bar, or the shortcut, to lock now.';
      },
      () => {
        setPw('');
        setPin('');
        setPin2('');
      },
    );
  }
  function saveLimits(e: React.FormEvent) {
    e.preventDefault();
    void run(
      async () => {
        await api.applockConfig(cfgPin, cfg);
        return 'App Lock settings saved.';
      },
      () => setCfgPin(''),
    );
  }
  function changePin(e: React.FormEvent) {
    e.preventDefault();
    const p = pinProblem(newPin, newPin2);
    if (p) return refuse(p);
    void run(
      async () => {
        await api.applockChangePin(curPin, newPin);
        return 'PIN changed.';
      },
      () => {
        setCurPin('');
        setNewPin('');
        setNewPin2('');
      },
    );
  }
  function turnOff(e: React.FormEvent) {
    e.preventDefault();
    void run(
      async () => {
        await api.applockDisable(offPin);
        return 'App Lock is off.';
      },
      () => setOffPin(''),
    );
  }
  function resetPin(e: React.FormEvent) {
    e.preventDefault();
    const p = pinProblem(rPin, rPin2);
    if (p) return refuse(p);
    void run(
      async () => {
        await api.applockReset(rPw, rCode, rPin);
        return 'New PIN saved.';
      },
      () => {
        setRPw('');
        setRCode('');
        setRPin('');
        setRPin2('');
      },
    );
  }

  const pinInput = (id: string, value: string, set: (v: string) => void, label: string) => (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <input id={id} type="password" inputMode="numeric" autoComplete="off" maxLength={PIN_MAX} required value={value} onChange={(e) => set(digits(e.target.value))} />
    </div>
  );

  return (
    <div data-testid="applock-section">
      {notice && <div className={`banner ${notice.kind}`}>{notice.text}</div>}
      {!lock.enabled ? (
        <form className="section-box" onSubmit={turnOn}>
          <h4>App Lock (PIN screen)</h4>
          <p className="hint" style={{ marginTop: 0 }}>
            A screen lock for when you walk away: a PIN screen covers the app. Saving, uploads and syncing keep running behind it, and
            you stay signed in. It is not a second password: signing in does not ask for the PIN. The PIN and the wrong-attempt counter are kept on the
            server, not in your browser. (This is different from Display mode, which only makes a note read-only.)
          </p>
          <div className="field">
            <label htmlFor="al-pw">Current app password</label>
            <input id="al-pw" type="password" autoComplete="current-password" required value={pw} onChange={(e) => setPw(e.target.value)} />
          </div>
          {pinInput('al-pin', pin, setPin, `New PIN (${PIN_MIN}–${PIN_MAX} digits)`)}
          {pinInput('al-pin2', pin2, setPin2, 'New PIN again')}
          <button type="submit" className="primary" disabled={busy}>
            Turn on App Lock
          </button>
        </form>
      ) : (
        <>
          <div className="section-box">
            <h4>App Lock (PIN screen)</h4>
            <p className="hint" style={{ marginTop: 0 }}>
              App Lock is <strong>on</strong>. Lock now with the App Lock button in the top bar or the shortcut (Settings → Shortcuts). Saving and uploads continue while locked.
            </p>
            <button type="button" onClick={() => void appLock.lockNow()}>
              Lock now
            </button>
          </div>

          <form className="section-box" onSubmit={saveLimits} data-testid="applock-limits">
            <h4>Limits and automatic lock</h4>
            <div className="field">
              <label htmlFor="al-max">Wrong PINs allowed before a cooldown</label>
              <select id="al-max" value={cfg.maxAttempts} onChange={(e) => setCfg({ ...cfg, maxAttempts: Number(e.target.value) })}>
                {Array.from({ length: MAX_ATTEMPTS_MAX - MAX_ATTEMPTS_MIN + 1 }, (_, i) => MAX_ATTEMPTS_MIN + i).map((n) => (
                  <option key={n} value={n}>
                    {n}
                    {n === DEFAULT_APPLOCK.maxAttempts ? ' (default)' : ''}
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label htmlFor="al-cool">Cooldown</label>
              <select id="al-cool" value={cfg.cooldownSec} onChange={(e) => setCfg({ ...cfg, cooldownSec: Number(e.target.value) })}>
                {COOLDOWN_CHOICES.map((s) => (
                  <option key={s} value={s}>
                    {cooldownLabel(s)}
                    {s === DEFAULT_APPLOCK.cooldownSec ? ' (default)' : ''}
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label htmlFor="al-grow">After repeated cooldowns</label>
              <select id="al-grow" value={cfg.growing ? 'growing' : 'fixed'} onChange={(e) => setCfg({ ...cfg, growing: e.target.value === 'growing' })}>
                <option value="fixed">Always the same cooldown</option>
                <option value="growing">Doubles each time (up to 24 hours)</option>
              </select>
            </div>
            <div className="field">
              <label htmlFor="al-idle">Lock after no activity for</label>
              <select id="al-idle" value={cfg.idleMin} onChange={(e) => setCfg({ ...cfg, idleMin: Number(e.target.value) })}>
                {IDLE_CHOICES.map((m) => (
                  <option key={m} value={m}>
                    {minutesLabel(m, 'Never (off)')}
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label htmlFor="al-hidden">Lock when this tab has been hidden for</label>
              <select id="al-hidden" value={cfg.hiddenMin} onChange={(e) => setCfg({ ...cfg, hiddenMin: Number(e.target.value) })}>
                {HIDDEN_CHOICES.map((m) => (
                  <option key={m} value={m}>
                    {minutesLabel(m, 'Never (off)')}
                  </option>
                ))}
              </select>
            </div>
            <p className="hint">
              Switching to another window (a file picker, the print dialog) never locks by itself. The timers wait only while a recording, printing or media playback is running. Uploads and saves never hold the lock back: they carry on behind the lock screen.
            </p>
            {pinInput('al-cfgpin', cfgPin, setCfgPin, 'Current PIN (needed to change these)')}
            <button type="submit" className="primary" disabled={busy}>
              Save App Lock settings
            </button>
          </form>

          <form className="section-box" onSubmit={changePin}>
            <h4>Change PIN</h4>
            {pinInput('al-cur', curPin, setCurPin, 'Current PIN')}
            {pinInput('al-new', newPin, setNewPin, `New PIN (${PIN_MIN}–${PIN_MAX} digits)`)}
            {pinInput('al-new2', newPin2, setNewPin2, 'New PIN again')}
            <button type="submit" className="primary" disabled={busy}>
              Change PIN
            </button>
          </form>

          <form className="section-box" onSubmit={resetPin} data-testid="applock-reset">
            <h4>Forgot the PIN?</h4>
            <p className="hint" style={{ marginTop: 0 }}>
              Choose a new PIN with your app password{lock.totpEnabled ? ' and a 2FA code' : ''}. You stay signed in. (The same option is on the lock screen.)
            </p>
            <div className="field">
              <label htmlFor="al-rpw">App password</label>
              <input id="al-rpw" type="password" autoComplete="current-password" required value={rPw} onChange={(e) => setRPw(e.target.value)} />
            </div>
            {lock.totpEnabled && (
              <div className="field">
                <label htmlFor="al-rcode">2FA or recovery code</label>
                <input id="al-rcode" type="text" autoComplete="one-time-code" required value={rCode} onChange={(e) => setRCode(e.target.value)} />
              </div>
            )}
            {pinInput('al-rpin', rPin, setRPin, `New PIN (${PIN_MIN}–${PIN_MAX} digits)`)}
            {pinInput('al-rpin2', rPin2, setRPin2, 'New PIN again')}
            <button type="submit" disabled={busy}>
              Set a new PIN
            </button>
          </form>

          <form className="section-box" onSubmit={turnOff}>
            <h4>Turn off App Lock</h4>
            {pinInput('al-off', offPin, setOffPin, 'Current PIN')}
            <button type="submit" disabled={busy}>
              Turn off App Lock
            </button>
          </form>
        </>
      )}
    </div>
  );
}
