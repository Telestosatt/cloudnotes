import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from './api';
import { RefreshIcon } from './icons';
import { AI_FEATURES, USAGE_DAYS, countdown, levelOf, minutesLeft, modelLabel, msToReset, neuronsLeft, percentUsed, wordsLeft, type AiFeature, type AiUsage, type AiUsageDay, type AiUsageResponse } from '../shared/ai-usage';
import { AI_MODELS, FREE_NEURONS_PER_DAY } from '../shared/rewrite';

export interface AiUsageState {
  res: AiUsageResponse | null;
  /** The last request failed before an answer came (the server could not be reached). */
  offline: boolean;
  busy: boolean;
  now: number;
  refresh: () => void;
}

const POLL_MS = 30_000;
const SETTLE_RECHECK_MS = 65_000;

/**
 * The AI usage figures for Settings. They are asked for when Settings opens; while the AI Tools tab is on screen they are asked again
 * every half minute (the server only goes to Cloudflare when something changed) and once more shortly after a very recent AI call.
 * The Refresh button always asks Cloudflare.
 */
export function useAiUsage(active: boolean): AiUsageState {
  const [res, setRes] = useState<AiUsageResponse | null>(null);
  const [offline, setOffline] = useState(false);
  const [busy, setBusy] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const alive = useRef(true);
  const seq = useRef(0);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const load = useCallback(async (force: boolean) => {
    const mine = ++seq.current;
    setBusy(true);
    try {
      const r = await api.aiUsage(force);
      if (!alive.current || mine !== seq.current) return;
      setRes(r);
      setOffline(false);
    } catch {
      if (alive.current && mine === seq.current) setOffline(true);
    } finally {
      if (alive.current && mine === seq.current) {
        setBusy(false);
        setNow(Date.now());
      }
    }
  }, []);

  useEffect(() => {
    void load(false);
  }, [load]);

  const configured = res?.configured === true;
  useEffect(() => {
    if (!active || !configured) return;
    const t = window.setInterval(() => void load(false), POLL_MS);
    const tick = window.setInterval(() => setNow(Date.now()), 10_000);
    return () => {
      window.clearInterval(t);
      window.clearInterval(tick);
    };
  }, [active, configured, load]);

  const settling = res?.usage?.settling === true;
  const fetchedAt = res?.usage?.fetchedAt;
  useEffect(() => {
    if (!active || !settling || !fetchedAt) return;
    const t = window.setTimeout(() => void load(false), SETTLE_RECHECK_MS);
    return () => window.clearTimeout(t);
  }, [active, settling, fetchedAt, load]);

  const refresh = useCallback(() => void load(true), [load]);
  return { res, offline, busy, now, refresh };
}

/** "AI 34%" next to the AI Tools tab name. Nothing until the usage is known. */
export function AiUsageChip({ state }: { state: AiUsageState }) {
  const u = state.res?.usage;
  if (!state.res?.configured || !u) return null;
  const level = levelOf(u.today.neurons);
  const pct = percentUsed(u.today.neurons);
  return (
    <span className={`aiu-chip ${level}`} data-testid="ai-usage-chip" title="Share of today’s free AI allowance used">
      AI {level === 'over' ? '100%+' : `${pct}%`}
    </span>
  );
}

const FEATURE_LABEL: Record<AiFeature, string> = { speech: 'Speech to text', text: 'Tidy up, Summarize, Bullet points', other: 'Other AI use' };
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const fmt = (n: number) => Math.round(n).toLocaleString('en-US');

function Ring({ pct, level, big, small }: { pct: number; level: 'ok' | 'warn' | 'over'; big: string; small: string }) {
  const C = 251.3;
  return (
    <svg className={`aiu-ring ${level}`} width="124" height="124" viewBox="0 0 100 100" role="img" aria-label={`${big} ${small}`}>
      <circle cx="50" cy="50" r="40" className="aiu-track" />
      <circle cx="50" cy="50" r="40" className="aiu-arc" strokeDasharray={`${(Math.min(100, pct) / 100) * C} ${C}`} transform="rotate(-90 50 50)" />
      <text x="50" y="49" textAnchor="middle" className="aiu-ring-big" fontSize={big.length > 6 ? 14 : 17}>
        {big}
      </text>
      <text x="50" y="63" textAnchor="middle" className="aiu-ring-small">
        {small}
      </text>
    </svg>
  );
}

function SetupSteps() {
  return (
    <div className="aiu-setup" data-testid="ai-usage-setup">
      <p className="aiu-setup-title">Show how much of today’s free AI allowance is used</p>
      <p className="hint" style={{ margin: '0 0 0.4rem' }}>
        This needs a read-only Cloudflare token. It takes about two minutes, and the token can only read usage figures.
      </p>
      <ol className="aiu-steps">
        <li>In the Cloudflare dashboard open <strong>My Profile → API Tokens → Create Token → Create Custom Token</strong>.</li>
        <li>Give it one permission: <strong>Account → Account Analytics → Read</strong>, for your account. Create it and copy the token.</li>
        <li>Copy your <strong>Account ID</strong> (on the Workers &amp; Pages overview page).</li>
        <li>
          Add the token as a secret named <code>CF_ANALYTICS_TOKEN</code> and the ID as <code>CF_ACCOUNT_ID</code> (Workers → your Worker → Settings → Variables and Secrets, or <code>npx wrangler secret put</code>). Deploy again if needed.
        </li>
      </ol>
    </div>
  );
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const dayName = (date: string) => {
  const d = new Date(`${date}T00:00:00Z`);
  return `${WEEKDAYS[d.getUTCDay()]} ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`;
};

/** What one day used: the total, the split by feature, and (when more than one model did the work) by model. */
function DayDetail({ day, today }: { day: AiUsageDay; today: boolean }) {
  const used = day.neurons;
  const split = day.byFeature;
  const total = split ? AI_FEATURES.reduce((n, f) => n + split[f], 0) : 0;
  const level = levelOf(used);
  return (
    <div className="aiu-daycard-in" data-testid="ai-usage-daycard">
      <div className="aiu-dc-head">
        <span>{today ? `Today, ${dayName(day.date)}` : dayName(day.date)}</span>
        <span>{percentUsed(used)}%{level === 'over' ? ' (over the free 10,000)' : ''}</span>
      </div>
      {used <= 0 ? (
        <div className="aiu-dc-none">No AI use.</div>
      ) : (
        <>
          <div className="aiu-dc-big">
            {fmt(used)} <span>{level === 'over' ? 'neurons used' : `of ${fmt(FREE_NEURONS_PER_DAY)} used`}</span>
          </div>
          {split && total > 0 && (
            <>
              <div className="aiu-split" aria-hidden="true">
                {AI_FEATURES.filter((f) => split[f] > 0).map((f) => (
                  <span key={f} className={`aiu-seg ${f}`} style={{ width: `${(split[f] / total) * 100}%` }} />
                ))}
              </div>
              <div className="aiu-dc-lines">
                {AI_FEATURES.filter((f) => split[f] > 0).map((f) => {
                  const models = (day.models ?? []).filter((m) => m.feature === f && m.neurons > 0);
                  const several = models.length > 1; // one model: its name sits on the group line; several: one indented line each
                  return (
                    <div key={f}>
                      <div className="aiu-dc-line">
                        <span>
                          <i className={`aiu-sw ${f}`} />
                          {FEATURE_LABEL[f]}
                          {models.length === 1 && <span className="aiu-dc-m" data-testid="ai-usage-model-one">{modelLabel(models[0]!.id)}</span>}
                        </span>
                        <b>{fmt(split[f])}</b>
                      </div>
                      {several &&
                        models.map((m) => (
                          <div key={m.id} className="aiu-dc-line sub" data-testid="ai-usage-model">
                            <span>{modelLabel(m.id)}</span>
                            <span>{fmt(m.neurons)}</span>
                          </div>
                        ))}
                    </div>
                  );
                })}
              </div>
            </>
          )}
        </>
      )}
    </div>
  );
}

/** The seven bars. A mouse hovering a bar shows that day's card above it; a click or a tap keeps it open (on a phone it opens under the bars). */
function DayBars({ u, maxDay }: { u: AiUsage; maxDay: number }) {
  const [hover, setHover] = useState<string | null>(null);
  const [pin, setPin] = useState<string | null>(null);
  const wrap = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!pin) return;
    const away = (e: Event) => {
      if (wrap.current && !wrap.current.contains(e.target as Node)) setPin(null);
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setPin(null);
    };
    document.addEventListener('pointerdown', away, true);
    document.addEventListener('keydown', key);
    return () => {
      document.removeEventListener('pointerdown', away, true);
      document.removeEventListener('keydown', key);
    };
  }, [pin]);
  const shown = hover ?? pin;
  const idx = shown ? u.days.findIndex((d) => d.date === shown) : -1;
  const day = idx >= 0 ? u.days[idx] : null;
  const edge = idx >= 0 && idx <= 1 ? 'left' : idx >= u.days.length - 2 ? 'right' : 'mid';
  const move = (e: React.KeyboardEvent, i: number) => {
    const to = e.key === 'ArrowRight' ? i + 1 : e.key === 'ArrowLeft' ? i - 1 : -1;
    if (to < 0 || to >= u.days.length) return;
    e.preventDefault();
    (wrap.current?.querySelectorAll<HTMLElement>('.aiu-col')[to])?.focus();
  };
  return (
    <div className="aiu-daywrap" ref={wrap}>
      <div className="aiu-days" role="group" aria-label="Neurons used on each of the last seven days. Select a day for its details.">
        <span className="aiu-cap" style={{ bottom: `${(FREE_NEURONS_PER_DAY / maxDay) * 100}%` }} />
        {u.days.map((d, i) => (
          <button
            key={d.date}
            type="button"
            className={`aiu-col${d.date === shown ? ' sel' : ''}`}
            aria-label={`${dayName(d.date)}: ${fmt(d.neurons)} neurons`}
            aria-pressed={d.date === pin}
            data-testid="ai-usage-day"
            data-date={d.date}
            onPointerEnter={(e) => e.pointerType === 'mouse' && setHover(d.date)}
            onPointerLeave={(e) => e.pointerType === 'mouse' && setHover(null)}
            onFocus={(e) => e.currentTarget.matches(':focus-visible') && setHover(d.date)}
            onBlur={() => setHover(null)}
            onClick={() => setPin(pin === d.date ? null : d.date)}
            onKeyDown={(e) => move(e, i)}
          >
            <i className={i === u.days.length - 1 ? 'today' : ''} style={{ height: `${Math.max(2, (d.neurons / maxDay) * 100)}%` }} />
          </button>
        ))}
      </div>
      <div className="aiu-daylabels" aria-hidden="true">
        {u.days.map((d, i) => (
          <span key={d.date}>{i === u.days.length - 1 ? 'Today' : WEEKDAYS[new Date(`${d.date}T00:00:00Z`).getUTCDay()]}</span>
        ))}
      </div>
      {day && (
        <div className={`aiu-daycard ${edge}`} style={edge === 'mid' ? { left: `${((idx + 0.5) / u.days.length) * 100}%` } : undefined} role="status">
          <DayDetail day={day} today={idx === u.days.length - 1} />
        </div>
      )}
    </div>
  );
}

/** Today's Workers AI usage, as a ring, a split by feature, and the last seven days. */
export function AiUsageCard({ state, model }: { state: AiUsageState; model: string }) {
  const { res, offline, busy, now } = state;
  if (!res) {
    return (
      <div className="section-box aiu" data-testid="ai-usage">
        <h4>AI usage today</h4>
        <p className="hint" style={{ margin: 0 }}>{offline ? 'Could not reach the server.' : 'Loading…'}</p>
      </div>
    );
  }
  if (!res.configured) {
    return (
      <div className="section-box aiu" data-testid="ai-usage">
        <SetupSteps />
      </div>
    );
  }
  const u = res.usage;
  const used = u?.today.neurons ?? 0;
  const level = levelOf(used);
  const pct = percentUsed(used);
  const left = neuronsLeft(used);
  const total = u ? AI_FEATURES.reduce((n, f) => n + u.today.byFeature[f], 0) : 0;
  const modelName = AI_MODELS.find((m) => m.id === model)?.name ?? 'the chosen model';
  const ago = u ? Math.max(0, Math.round((now - u.fetchedAt) / 1000)) : 0;
  const agoText = ago < 60 ? `${ago} s ago` : ago < 3600 ? `${Math.round(ago / 60)} min ago` : `${Math.round(ago / 3600)} h ago`;
  const maxDay = u ? Math.max(FREE_NEURONS_PER_DAY, ...u.days.map((d) => d.neurons)) : FREE_NEURONS_PER_DAY;
  const error = res.error ?? (offline ? 'Could not reach the server.' : undefined);

  return (
    <div className="section-box aiu" data-testid="ai-usage">
      <h4>
        <span>AI usage today</span>
        <span className="aiu-meta">
          {u && (
            <span className="aiu-ago" data-testid="ai-usage-ago">
              {u.settling ? 'Updating… ' : ''}Updated {agoText}
            </span>
          )}
          <button type="button" className={`bar-btn aiu-refresh${busy ? ' busy' : ''}`} data-testid="ai-usage-refresh" aria-label="Refresh AI usage" title="Ask Cloudflare now" disabled={busy} onClick={state.refresh}>
            <RefreshIcon />
          </button>
        </span>
      </h4>
      {error && (
        <p className="aiu-error" role="alert" data-testid="ai-usage-error">
          {error}
        </p>
      )}
      {u && (
        <>
          <div className="aiu-top">
            <Ring pct={level === 'over' ? 100 : pct} level={level} big={level === 'over' ? fmt(used) : fmt(left)} small={level === 'over' ? 'used today' : 'neurons left'} />
            <div className="aiu-main">
              <div className="aiu-count" data-testid="ai-usage-count">
                {fmt(used)} <span>{level === 'over' ? 'used (over the free 10,000)' : `of ${fmt(FREE_NEURONS_PER_DAY)} used`}</span>
              </div>
              <div className="aiu-reset">Resets in {countdown(msToReset(now))} (00:00 UTC)</div>
              {total > 0 ? (
                <>
                  <div className="aiu-split" aria-hidden="true">
                    {AI_FEATURES.filter((f) => u.today.byFeature[f] > 0).map((f) => (
                      <span key={f} className={`aiu-seg ${f}`} style={{ width: `${(u.today.byFeature[f] / total) * 100}%` }} />
                    ))}
                  </div>
                  <div className="aiu-legend">
                    {AI_FEATURES.filter((f) => u.today.byFeature[f] > 0).map((f) => (
                      <span key={f}>
                        <i className={`aiu-sw ${f}`} />
                        {FEATURE_LABEL[f]} {Math.round((u.today.byFeature[f] / total) * 100)}%
                      </span>
                    ))}
                  </div>
                </>
              ) : (
                <div className="aiu-reset">No AI used yet today.</div>
              )}
            </div>
          </div>
          <DayBars u={u} maxDay={maxDay} />
          <p className="hint aiu-note">Last {USAGE_DAYS} days. The dashed line is the free {fmt(FREE_NEURONS_PER_DAY)} a day. Point at a day, or tap it, for its details.</p>
          {level === 'over' ? (
            <p className="aiu-over" data-testid="ai-usage-over">
              Today’s use is past the free allowance, so no remaining count is shown.
            </p>
          ) : (
            <div className="aiu-lines" data-testid="ai-usage-lines">
              <span>
                Tidy up, Summarize, Bullet points: <b>about {fmt(wordsLeft(left, model))} more words</b> ({modelName})
              </span>
              <span>
                Speech to text: <b>about {fmt(minutesLeft(left))} more minutes</b>
              </span>
              {level === 'warn' && <span className="aiu-warn">Nearly used up. The allowance starts again at 00:00 UTC.</span>}
            </div>
          )}
        </>
      )}
    </div>
  );
}
