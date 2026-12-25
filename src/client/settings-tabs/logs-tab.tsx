import { useLayoutEffect, useRef, useState } from 'react';
import { clearLog, LOG_LEVEL_LABEL, LOG_LEVELS, logAsText, logTime, setLogLevel, setLogOn, useAppLog, visibleLines, type LogLevel } from '../app-log';
import { SettingRow } from './common';

/** What each level of the Show list lists (the hint under the list changes with the choice). */
export const LEVEL_HINT: Record<LogLevel, string> = {
  error: 'Only failures: a save that did not work, a request that got no answer, a cloud request that failed, an error in the page itself.',
  warn: 'Failures, plus warnings: a slow answer (over 3 seconds), a request the server refused, the network going away.',
  info: 'Failures and warnings, plus what you did: notes opened, saved, created, moved or trashed, folders, uploads, cloud storage changes, settings saved.',
  debug:
    'Everything: also every request to the server and how long the server spent on it, pictures and files the page loads, copies saved in this browser, the page being hidden, and the requests the server made to your cloud storage. Those cloud requests are only recorded while Debug is selected.',
};

/** Settings > Logs: what the app did in this browser since logging was turned on (until logout). Kept in the browser only. */
export function LogsTab() {
  const { on, level, lines } = useAppLog();
  const [copied, setCopied] = useState(false);
  const shown = visibleLines(lines, level);
  // the newest line is at the bottom; the list follows it while you are at the bottom, and stays put when you have scrolled up
  const listRef = useRef<HTMLOListElement>(null);
  const atBottom = useRef(true);
  const last = shown[shown.length - 1];
  useLayoutEffect(() => {
    const el = listRef.current;
    if (el && atBottom.current) el.scrollTop = el.scrollHeight;
  }, [shown.length, last?.t, last?.msg, on]);

  async function copyAll() {
    try {
      await navigator.clipboard.writeText(logAsText(shown));
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      /* blocked: the lines can still be selected by hand */
    }
  }

  return (
    <div className="settings-tab" data-testid="logs-tab">
      <p className="hint" style={{ marginTop: 0 }}>
        A list of what the app did in this browser, with the time of each step. It is kept here only (nothing is sent anywhere), and it is off until you turn it on.
        It stays on, with its lines, until you log out. Turn it on only when you need it.
      </p>

      <div className="section-box">
        <h4>Logging</h4>
        <SettingRow
          id="set-log-on"
          label="Record a log"
          hint="Notes opened and saved, folders, uploads, cloud storage changes and every failure, each with its time."
        >
          <input id="set-log-on" type="checkbox" checked={on} onChange={(e) => setLogOn(e.target.checked)} />
        </SettingRow>
        <SettingRow
          id="set-log-level"
          label="Show"
          hint={LEVEL_HINT[level]}
        >
          <select id="set-log-level" value={level} onChange={(e) => setLogLevel(e.target.value as LogLevel)}>
            {LOG_LEVELS.slice()
              .reverse()
              .map((l) => (
                <option key={l} value={l}>
                  {LOG_LEVEL_LABEL[l]}
                  {l === 'info' ? ' (default)' : ''}
                </option>
              ))}
          </select>
        </SettingRow>
      </div>

      <div className="section-box">
        <h4>Log</h4>
        <div className="log-bar">
          <span className="hint" data-testid="log-count">
            {on ? `${shown.length} line${shown.length === 1 ? '' : 's'} shown · oldest first, newest at the bottom` : 'Logging is off.'}
          </span>
          <span className="log-actions">
            <button type="button" className="bar-btn" disabled={shown.length === 0} onClick={() => void copyAll()}>
              {copied ? 'Copied' : 'Copy all'}
            </button>
            <button type="button" className="bar-btn" disabled={lines.length === 0} onClick={clearLog}>
              Clear
            </button>
          </span>
        </div>
        {shown.length === 0 ? (
          <div className="log-empty" data-testid="log-empty">
            {on ? 'Nothing recorded at this level yet.' : 'Turn on "Record a log" above. Lines show up here as you use the app.'}
          </div>
        ) : (
          <ol
            className="log-list"
            aria-label="Log lines"
            ref={listRef}
            onScroll={(ev) => {
              const el = ev.currentTarget;
              atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
            }}
          >
            {shown.map((e, i) => (
              <li key={`${e.t}-${i}`} className={`log-line log-${e.level}`}>
                <span className="log-time">{logTime(e.t)}</span>
                <span className="log-level">{LOG_LEVEL_LABEL[e.level]}</span>
                <span className="log-src">{e.src}</span>
                <span className="log-msg">
                  {e.msg}
                  {e.ctx && <span className="log-ctx">{e.ctx}</span>}
                </span>
              </li>
            ))}
          </ol>
        )}
      </div>
    </div>
  );
}
