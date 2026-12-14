import { AI_MODELS, AI_MODEL_DEFAULT, FREE_NEURONS_PER_DAY, estimateNeurons } from './rewrite';
import { FREE_MINUTES_PER_DAY } from './transcribe';

/** What used the neurons: speech to text (Whisper), text writing (Tidy up, Summarize, Bullet points), or anything else on the account. */
export type AiFeature = 'speech' | 'text' | 'other';
export const AI_FEATURES: readonly AiFeature[] = ['speech', 'text', 'other'];

/** What one model used on one day. */
export interface AiModelUse {
  id: string;
  feature: AiFeature;
  neurons: number;
}

export interface AiUsageDay {
  /** UTC date, YYYY-MM-DD. */
  date: string;
  neurons: number;
  /** The day's split by feature, and by model (biggest first). Missing in a snapshot saved by an older version. */
  byFeature?: Record<AiFeature, number>;
  models?: AiModelUse[];
}

export interface AiUsage {
  /** Today's UTC date (the allowance resets at 00:00 UTC). */
  day: string;
  /** When Cloudflare was asked (ms since 1970). */
  fetchedAt: number;
  /** True while a very recent AI call may not be counted by Cloudflare yet (its figures lag by about a minute). */
  settling: boolean;
  today: { neurons: number; byFeature: Record<AiFeature, number> };
  /** The last 7 UTC days, oldest first, ending with today. */
  days: AiUsageDay[];
}

/** What GET /api/ai/usage returns. `usage` can be an older snapshot when `error` is set. */
export interface AiUsageResponse {
  configured: boolean;
  usage?: AiUsage;
  error?: string;
}

export const USAGE_DAYS = 7;
/** Cloudflare's usage figures lag a little behind the calls themselves. */
export const SETTLE_MS = 90_000;
/** Above this share of the free allowance the card turns amber. */
export const WARN_AT = 0.8;

const DAY_MS = 86_400_000;

export const utcDay = (ms: number): string => new Date(ms).toISOString().slice(0, 10);
export const addDays = (day: string, n: number): string => utcDay(Date.parse(`${day}T00:00:00Z`) + n * DAY_MS);
/** Milliseconds until the next 00:00 UTC. */
export const msToReset = (now: number): number => DAY_MS - (now % DAY_MS);

export function featureOf(modelId: string): AiFeature {
  if (/whisper/i.test(modelId)) return 'speech';
  return AI_MODELS.some((m) => m.id === modelId) ? 'text' : 'other';
}

/** The GraphQL question: neurons per day and model over the last 7 UTC days. Account and dates travel as variables. */
export const USAGE_QUERY = `query CloudNotesAiUsage($account: string!, $start: Date!, $end: Date!) {
  viewer {
    accounts(filter: { accountTag: $account }) {
      aiInferenceAdaptiveGroups(limit: 1000, filter: { date_geq: $start, date_leq: $end }) {
        dimensions { date modelId }
        sum { totalNeurons }
      }
    }
  }
}`;

export const usageVariables = (account: string, today: string) => ({ account, start: addDays(today, -(USAGE_DAYS - 1)), end: today });

/** Turns Cloudflare's answer into an AiUsage. Throws an Error with a readable message when the answer says something went wrong. */
export function parseUsage(body: unknown, now: number, lastAiCall: number): AiUsage {
  const b = (body ?? {}) as { errors?: { message?: unknown }[] | null; data?: { viewer?: { accounts?: { aiInferenceAdaptiveGroups?: unknown }[] } } | null };
  if (Array.isArray(b.errors) && b.errors.length) {
    const m = typeof b.errors[0]?.message === 'string' ? b.errors[0].message : 'unknown error';
    throw new Error(`Cloudflare said: ${m.slice(0, 200)}`);
  }
  const groups = b.data?.viewer?.accounts?.[0]?.aiInferenceAdaptiveGroups;
  if (!Array.isArray(groups)) throw new Error('Cloudflare sent an answer this app does not understand (is the account ID right?).');
  const today = utcDay(now);
  const first = addDays(today, -(USAGE_DAYS - 1));
  const perDay = new Map<string, number>();
  const perModel = new Map<string, Map<string, number>>();
  const byFeature: Record<AiFeature, number> = { speech: 0, text: 0, other: 0 };
  for (const g of groups as { dimensions?: { date?: unknown; modelId?: unknown }; sum?: { totalNeurons?: unknown } }[]) {
    const n = Number(g?.sum?.totalNeurons);
    const date = g?.dimensions?.date;
    if (!Number.isFinite(n) || n < 0 || typeof date !== 'string' || date < first || date > today) continue;
    const modelId = typeof g.dimensions?.modelId === 'string' ? g.dimensions.modelId : '';
    perDay.set(date, (perDay.get(date) ?? 0) + n);
    const models = perModel.get(date) ?? new Map<string, number>();
    models.set(modelId, (models.get(modelId) ?? 0) + n);
    perModel.set(date, models);
    if (date === today) byFeature[featureOf(modelId)] += n;
  }
  const days: AiUsageDay[] = [];
  for (let i = 0; i < USAGE_DAYS; i++) {
    const date = addDays(first, i);
    const split: Record<AiFeature, number> = { speech: 0, text: 0, other: 0 };
    const models: AiModelUse[] = [];
    for (const [id, v] of perModel.get(date) ?? []) {
      const feature = featureOf(id);
      split[feature] += v;
      models.push({ id, feature, neurons: Math.round(v * 100) / 100 });
    }
    models.sort((a, b) => b.neurons - a.neurons);
    days.push({
      date,
      neurons: Math.round((perDay.get(date) ?? 0) * 100) / 100,
      byFeature: { speech: Math.round(split.speech * 100) / 100, text: Math.round(split.text * 100) / 100, other: Math.round(split.other * 100) / 100 },
      models,
    });
  }
  const used = days[days.length - 1].neurons;
  const rounded = (v: number) => Math.round(v * 100) / 100;
  return {
    day: today,
    fetchedAt: now,
    settling: lastAiCall > 0 && now - lastAiCall < SETTLE_MS,
    today: { neurons: used, byFeature: { speech: rounded(byFeature.speech), text: rounded(byFeature.text), other: rounded(byFeature.other) } },
    days,
  };
}

export type UsageLevel = 'ok' | 'warn' | 'over';
export function levelOf(used: number): UsageLevel {
  return used > FREE_NEURONS_PER_DAY ? 'over' : used >= FREE_NEURONS_PER_DAY * WARN_AT ? 'warn' : 'ok';
}
/** The share of the free allowance used, 0..100 (a day over the allowance counts as 100). */
export const percentUsed = (used: number): number => Math.min(100, Math.round((used / FREE_NEURONS_PER_DAY) * 100));
export const neuronsLeft = (used: number): number => Math.max(0, Math.round(FREE_NEURONS_PER_DAY - used));

/** Rounds a "how much is left" figure so it does not pretend to be exact. */
export function niceCount(n: number): number {
  if (n >= 10_000) return Math.round(n / 1000) * 1000;
  if (n >= 1000) return Math.round(n / 100) * 100;
  if (n >= 100) return Math.round(n / 10) * 10;
  return Math.round(n);
}

/** About how many more words Tidy up (the dearest of the three) could handle with this many neurons, for the chosen model. */
export function wordsLeft(neurons: number, model: string = AI_MODEL_DEFAULT): number {
  const perWord = estimateNeurons(3000, 'tidy', model) / 3000;
  return niceCount(neurons / perWord);
}
/** About how many more minutes of speech to text. */
export const minutesLeft = (neurons: number): number => niceCount((neurons * FREE_MINUTES_PER_DAY) / FREE_NEURONS_PER_DAY);

/** "6 h 12 min", "42 min", "under a minute". */
export function countdown(ms: number): string {
  const min = Math.max(0, Math.floor(ms / 60_000));
  if (min < 1) return 'under a minute';
  const h = Math.floor(min / 60);
  return h ? `${h} h ${String(min % 60).padStart(2, '0')} min` : `${min} min`;
}

/** A model's name for people: the app's own name for it, Whisper for speech, otherwise the id without its prefix. */
export function modelLabel(id: string): string {
  const known = AI_MODELS.find((m) => m.id === id);
  if (known) return known.name;
  if (/whisper/i.test(id)) return 'Whisper';
  return id.replace(/^@cf\/(?:[^/]+\/)?/, '') || 'Unknown model';
}
