import type { Env } from './env';
import { USAGE_QUERY, parseUsage, usageVariables, utcDay, type AiUsage, type AiUsageResponse } from '../shared/ai-usage';

const SNAPSHOT_KEY = 'ai_usage';
const LAST_CALL_KEY = 'ai_last_call';
/** "Refresh" pressed again within this time reuses the answer (it protects Cloudflare's API and gives the figures time to settle). */
const MIN_REFRESH_MS = 5_000;
/** A snapshot taken right after an AI call is asked again after this long, once the figures have caught up. */
const SETTLE_RETRY_MS = 60_000;
const ENDPOINT = 'https://api.cloudflare.com/client/v4/graphql';

/** Remembers that the app just used Workers AI, so the usage card knows when its figures may be out of date. Never fails the AI call. */
export async function markAiCall(env: Env, now = Date.now()): Promise<void> {
  try {
    await env.CLOUDNOTES_KV.put(LAST_CALL_KEY, String(now));
  } catch {
    /* only a hint */
  }
}

async function readSnapshot(env: Env): Promise<AiUsage | null> {
  try {
    const s = await env.CLOUDNOTES_KV.get<AiUsage>(SNAPSHOT_KEY, 'json');
    return s && typeof s.day === 'string' && Array.isArray(s.days) && s.today ? s : null;
  } catch {
    return null;
  }
}

export interface UsageDeps {
  fetcher?: typeof fetch;
  now?: number;
}

/**
 * Today's Workers AI usage. Cloudflare is asked only when needed: nothing is stored yet, the UTC day changed, the app made an AI call
 * since the last answer, the last answer was taken too soon after a call to be complete, or the person pressed Refresh.
 */
export async function aiUsage(env: Env, refresh: boolean, deps: UsageDeps = {}): Promise<AiUsageResponse> {
  const token = env.CF_ANALYTICS_TOKEN?.trim();
  const account = env.CF_ACCOUNT_ID?.trim();
  if (!token || !account) return { configured: false };

  const now = deps.now ?? Date.now();
  const snap = await readSnapshot(env);
  const lastCall = Number((await env.CLOUDNOTES_KV.get(LAST_CALL_KEY).catch(() => null)) ?? 0) || 0;

  const fresh = snap && snap.day === utcDay(now);
  const callSince = lastCall > (snap?.fetchedAt ?? 0);
  const retry = !!snap?.settling && now - snap.fetchedAt > SETTLE_RETRY_MS;
  const tooSoon = !!snap && now - snap.fetchedAt < MIN_REFRESH_MS;
  const oldShape = !!snap && !snap.days.every((d) => d.byFeature && d.models); // saved before the day details existed: ask once more
  const needed = !fresh || callSince || retry || (refresh && !tooSoon) || (oldShape && !tooSoon);
  if (!needed && snap) return { configured: true, usage: snap };

  if (!/^[0-9a-f]{32}$/i.test(account)) {
    return { configured: true, usage: fresh ? snap! : undefined, error: 'CF_ACCOUNT_ID does not look like a Cloudflare account ID (32 letters and digits).' };
  }
  try {
    const res = await (deps.fetcher ?? fetch)(ENDPOINT, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ query: USAGE_QUERY, variables: usageVariables(account, utcDay(now)) }),
      signal: AbortSignal.timeout(10_000),
    });
    if (res.status === 401 || res.status === 403) throw new Error('Cloudflare did not accept the token. It needs the permission Account Analytics: Read.');
    if (!res.ok) throw new Error(`Cloudflare answered with an error (${res.status}).`);
    const usage = parseUsage(await res.json().catch(() => null), now, lastCall);
    try {
      await env.CLOUDNOTES_KV.put(SNAPSHOT_KEY, JSON.stringify(usage));
    } catch {
      /* the answer is still good */
    }
    return { configured: true, usage };
  } catch (e) {
    const message = e instanceof Error && e.name !== 'TimeoutError' && e.name !== 'AbortError' ? e.message : 'Cloudflare did not answer in time.';
    // an older answer from today is better than nothing
    return { configured: true, usage: fresh ? snap! : undefined, error: message };
  }
}
