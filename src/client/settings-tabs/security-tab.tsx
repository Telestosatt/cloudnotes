import React, { useCallback, useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { AppLockSection } from '../app-lock-settings';
import { api, ApiError, type SecurityStatus } from '../api';
import { PasswordInput } from '../ui-common';
import { SettingRow } from './common';

export function SecurityTab({ onUnauthorized }: { onUnauthorized: () => void }) {
  const [status, setStatus] = useState<SecurityStatus | null>(null);
  const [notice, setNotice] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  // Session length
  const [daysText, setDaysText] = useState('');
  const [daysPassword, setDaysPassword] = useState('');

  // Password form
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');

  // TOTP setup
  const [setupSecret, setSetupSecret] = useState<string | null>(null);
  const [qrDataUrl, setQrDataUrl] = useState<string | null>(null);
  const [setupCode, setSetupCode] = useState('');
  const [recoveryCodes, setRecoveryCodes] = useState<string[] | null>(null);

  // TOTP disable
  const [disablePw, setDisablePw] = useState('');
  const [disableCode, setDisableCode] = useState('');

  const load = useCallback(async () => {
    try {
      setStatus(await api.securityStatus());
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) onUnauthorized();
    }
  }, [onUnauthorized]);

  useEffect(() => {
    load();
  }, [load]);

  useEffect(() => {
    if (status) setDaysText(String(status.sessionDays));
  }, [status?.sessionDays]);

  async function handleSessionDays(e: React.FormEvent) {
    e.preventDefault();
    setNotice(null);
    const days = Number(daysText);
    const max = status?.maxSessionDays ?? 90;
    if (!Number.isInteger(days) || days < 1 || days > max) {
      setNotice({ kind: 'err', text: `Enter a whole number of days from 1 to ${max}.` });
      return;
    }
    setBusy(true);
    try {
      const r = await api.setSessionDays(days, daysPassword);
      setDaysPassword('');
      setNotice({ kind: 'ok', text: `Sign-in now lasts ${r.sessionDays} day${r.sessionDays === 1 ? '' : 's'} without activity.` });
      await load();
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) return onUnauthorized();
      setNotice({ kind: 'err', text: err instanceof Error ? err.message : 'Update failed.' });
    } finally {
      setBusy(false);
    }
  }

  async function handleChangePassword(e: React.FormEvent) {
    e.preventDefault();
    setNotice(null);
    setBusy(true);
    try {
      await api.changePassword(currentPassword, newPassword);
      setCurrentPassword('');
      setNewPassword('');
      setNotice({
        kind: 'ok',
        text: 'App password updated in KV. Other active sessions were signed out.',
      });
      await load();
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) return onUnauthorized();
      setNotice({ kind: 'err', text: err instanceof Error ? err.message : 'Update failed.' });
    } finally {
      setBusy(false);
    }
  }

  async function handleStartTotp() {
    setNotice(null);
    setBusy(true);
    try {
      const res = await api.totpSetup();
      setSetupSecret(res.secret);
      setQrDataUrl(await QRCode.toDataURL(res.uri, { width: 180, margin: 1 }));
      setSetupCode('');
      setRecoveryCodes(null);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) return onUnauthorized();
      setNotice({ kind: 'err', text: err instanceof Error ? err.message : 'Could not start 2FA.' });
    } finally {
      setBusy(false);
    }
  }

  async function handleEnableTotp(e: React.FormEvent) {
    e.preventDefault();
    setNotice(null);
    setBusy(true);
    try {
      const res = await api.totpEnable(setupCode);
      setSetupSecret(null);
      setQrDataUrl(null);
      setSetupCode('');
      setRecoveryCodes(res.recoveryCodes);
      setNotice({ kind: 'ok', text: 'Two-factor authentication enabled.' });
      await load();
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) return onUnauthorized();
      setNotice({ kind: 'err', text: err instanceof Error ? err.message : 'Verification failed.' });
    } finally {
      setBusy(false);
    }
  }

  async function handleDisableTotp(e: React.FormEvent) {
    e.preventDefault();
    setNotice(null);
    setBusy(true);
    try {
      await api.totpDisable(disablePw, disableCode);
      setDisablePw('');
      setDisableCode('');
      setRecoveryCodes(null);
      setNotice({ kind: 'ok', text: 'Two-factor authentication disabled.' });
      await load();
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) return onUnauthorized();
      setNotice({ kind: 'err', text: err instanceof Error ? err.message : 'Could not disable 2FA.' });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div>
      {notice && <div className={`banner ${notice.kind}`}>{notice.text}</div>}

      <form className="section-box" onSubmit={handleChangePassword}>
        <h4>Change App Password</h4>
        <p className="hint" style={{ marginTop: 0 }}>
          Current source:{' '}
          <strong>
            {status?.passwordSource === 'kv'
              ? 'Custom KV password (MASTER_PASSWORD remains your spare key if auth_password is deleted in KV)'
              : 'MASTER_PASSWORD secret (initial default)'}
          </strong>
        </p>

        <div className="field">
          <label htmlFor="cur-pw">Current Password</label>
          <PasswordInput
            id="cur-pw"
            required
            value={currentPassword}
            onChange={(e) => setCurrentPassword(e.target.value)}
          />
        </div>

        <div className="field">
          <label htmlFor="new-pw">New Password (12–256 characters)</label>
          <PasswordInput
            id="new-pw"
            minLength={12}
            maxLength={256}
            required
            value={newPassword}
            onChange={(e) => setNewPassword(e.target.value)}
          />
        </div>

        <button type="submit" className="primary" disabled={busy}>
          Update Password
        </button>
      </form>

      <div className="section-box">
        <h4>Two-Factor Authentication (TOTP)</h4>

        {recoveryCodes && (
          <div className="banner warn">
            <strong>Save these 8 one-time recovery codes now</strong> (they will not be shown
            again):
            <div className="codes-grid">
              {recoveryCodes.map((c) => (
                <div key={c} className="code-chip">
                  {c}
                </div>
              ))}
            </div>
          </div>
        )}

        {!status?.totpEnabled ? (
          !setupSecret ? (
            <>
              <p className="hint" style={{ marginTop: 0 }}>
                Protect your vault with a 6-digit authenticator app code on every login.
              </p>
              <button type="button" className="primary" onClick={handleStartTotp} disabled={busy}>
                Enable 2FA
              </button>
            </>
          ) : (
            <form onSubmit={handleEnableTotp}>
              <div className="qr-box">
                {qrDataUrl && <img src={qrDataUrl} alt="TOTP QR Code" />}
                <div style={{ flex: 1, minWidth: '200px' }}>
                  <div className="hint" style={{ marginTop: 0 }}>
                    Scan this QR code in Google Authenticator, 1Password, or Bitwarden, or enter
                    this secret manually:
                  </div>
                  <code style={{ wordBreak: 'break-all', fontSize: '0.85rem' }}>
                    {setupSecret}
                  </code>
                </div>
              </div>

              <div className="field">
                <label htmlFor="setup-code">6-Digit Verification Code</label>
                <input
                  id="setup-code"
                  required
                  placeholder="123456"
                  value={setupCode}
                  onChange={(e) => setSetupCode(e.target.value)}
                />
              </div>

              <div className="row">
                <button type="submit" className="primary" disabled={busy}>
                  Verify &amp; Enable 2FA
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setSetupSecret(null);
                    setQrDataUrl(null);
                  }}
                  disabled={busy}
                >
                  Cancel
                </button>
              </div>
            </form>
          )
        ) : (
          <form onSubmit={handleDisableTotp}>
            <p className="hint" style={{ marginTop: 0 }}>
              2FA is currently <strong>enabled</strong> ({status.recoveryCodesRemaining} recovery
              codes remaining).
            </p>
            <div className="field">
              <label htmlFor="dis-pw">Current Password</label>
              <PasswordInput
                id="dis-pw"
                required
                value={disablePw}
                onChange={(e) => setDisablePw(e.target.value)}
              />
            </div>
            <div className="field">
              <label htmlFor="dis-code">6-Digit Authenticator or Recovery Code</label>
              <input
                id="dis-code"
                required
                value={disableCode}
                onChange={(e) => setDisableCode(e.target.value)}
              />
            </div>
            <button type="submit" className="danger" disabled={busy}>
              Disable 2FA
            </button>
          </form>
        )}
      </div>

      <form className="section-box" onSubmit={handleSessionDays} data-testid="session-form">
        <h4>Session length</h4>
        <p className="hint" style={{ marginTop: 0 }}>
          How long you stay signed in without using the app. Every visit extends it again (a sliding window), but a sign-in never lasts
          longer than {status?.maxSessionDays ?? 90} days in total. The default is 7 days. It applies to your next sign-ins and to this
          session now; devices that are already signed in keep the length they signed in with.
        </p>
        <SettingRow id="session-days" label={`Days (1 to ${status?.maxSessionDays ?? 90})`} inline>
          <input
            id="session-days"
            type="number"
            min={1}
            max={status?.maxSessionDays ?? 90}
            step={1}
            inputMode="numeric"
            required
            value={daysText}
            onChange={(e) => setDaysText(e.target.value)}
          />
        </SettingRow>
        <div className="field">
          <label htmlFor="session-pw">Current app password</label>
          <PasswordInput id="session-pw" autoComplete="current-password" required value={daysPassword} onChange={(e) => setDaysPassword(e.target.value)} />
        </div>
        <button type="submit" className="primary" disabled={busy || !status}>
          Save session length
        </button>
      </form>

      <AppLockSection onUnauthorized={onUnauthorized} />

    </div>
  );
}
