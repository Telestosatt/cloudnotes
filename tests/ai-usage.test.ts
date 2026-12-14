/* The AI usage card: reading Cloudflare's answer, when Cloudflare is asked, and the numbers shown. */
import assert from 'node:assert/strict';
import { aiUsage, markAiCall } from '../src/server/ai-usage';
import { countdown, featureOf, levelOf, minutesLeft, modelLabel, msToReset, neuronsLeft, niceCount, parseUsage, percentUsed, wordsLeft } from '../src/shared/ai-usage';

class MemoryKV {
  data = new Map<string, string>();
  async get(key: string, type?: 'json') {
    const v = this.data.get(key);
    if (v === undefined) return null;
    return type === 'json' ? JSON.parse(v) : v;
  }
  async put(key: string, value: string) {
    this.data.set(key, value);
  }
}

const ACCOUNT = 'a'.repeat(32);
const T0 = Date.parse('2026-12-10T10:00:00Z');
const group = (date: string, modelId: string, totalNeurons: number) => ({ dimensions: { date, modelId }, sum: { totalNeurons } });
const answer = (groups: unknown[]) => ({ data: { viewer: { accounts: [{ aiInferenceAdaptiveGroups: groups }] } }, errors: null });
const GEMMA = '@cf/google/gemma-4-26b-a4b-it';
const WHISPER = '@cf/openai/whisper-large-v3-turbo';

let passed = 0;
const test = async (name: string, fn: () => void | Promise<void>) => {
  try {
    await fn();
    passed++;
  } catch (e) {
    console.error('FAIL', name);
    throw e;
  }
};

function setup(extra: Record<string, unknown> = {}) {
  const kv = new MemoryKV();
  const calls: { url: string; init: RequestInit }[] = [];
  let reply: () => Response = () => new Response(JSON.stringify(answer([group('2026-12-10', GEMMA, 1000), group('2026-12-10', WHISPER, 2000), group('2026-12-09', GEMMA, 500)])));
  const fetcher = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return reply();
  }) as unknown as typeof fetch;
  const env = { CLOUDNOTES_KV: kv, CF_ANALYTICS_TOKEN: 'secret-token-value', CF_ACCOUNT_ID: ACCOUNT, ...extra } as never;
  return { kv, calls, fetcher, env, setReply: (f: () => Response) => (reply = f) };
}

async function main() {
await test('features are told apart by model', () => {
  assert.equal(featureOf(WHISPER), 'speech');
  assert.equal(featureOf(GEMMA), 'text');
  assert.equal(featureOf('@cf/something/else'), 'other');
  assert.equal(featureOf(''), 'other');
});

await test('parseUsage sums per day and per feature, and fills seven days', () => {
  const u = parseUsage(answer([group('2026-12-10', GEMMA, 1000), group('2026-12-10', WHISPER, 2000.5), group('2026-12-10', '@cf/x/y', 10), group('2026-12-09', GEMMA, 500), group('2026-11-01', GEMMA, 9999)]), T0, 0);
  assert.equal(u.day, '2026-12-10');
  assert.equal(u.days.length, 7);
  assert.equal(u.days[0].date, '2026-12-04');
  assert.equal(u.days[6].date, '2026-12-10');
  assert.equal(u.days[6].neurons, 3010.5);
  assert.equal(u.days[5].neurons, 500);
  assert.deepEqual(u.today.byFeature, { speech: 2000.5, text: 1000, other: 10 });
  assert.equal(u.settling, false);
});

await test('parseUsage keeps each day\'s split by feature and by model, biggest first', () => {
  const u = parseUsage(answer([group('2026-12-09', GEMMA, 300), group('2026-12-09', '@cf/meta/llama-3.1-8b-instruct-fp8-fast', 900), group('2026-12-09', WHISPER, 50), group('2026-12-09', GEMMA, 100)]), T0, 0);
  const d = u.days[5];
  assert.deepEqual(d.byFeature, { speech: 50, text: 1300, other: 0 });
  assert.deepEqual(d.models, [
    { id: '@cf/meta/llama-3.1-8b-instruct-fp8-fast', feature: 'text', neurons: 900 },
    { id: GEMMA, feature: 'text', neurons: 400 },
    { id: WHISPER, feature: 'speech', neurons: 50 },
  ]);
  assert.deepEqual(u.days[0].models, [], 'a quiet day has no models');
  assert.equal(modelLabel(GEMMA), 'Gemma 4');
  assert.equal(modelLabel(WHISPER), 'Whisper');
  assert.equal(modelLabel('@cf/vendor/some-model'), 'some-model');
});

await test('parseUsage ignores odd rows and reports Cloudflare errors', () => {
  const u = parseUsage(answer([{ dimensions: {}, sum: {} }, null, group('2026-12-10', GEMMA, -5), group('2026-12-10', GEMMA, 7)]), T0, T0 - 10_000);
  assert.equal(u.today.neurons, 7);
  assert.equal(u.settling, true);
  assert.throws(() => parseUsage({ errors: [{ message: 'unknown field "x"' }], data: null }, T0, 0), /unknown field/);
  assert.throws(() => parseUsage({ data: null }, T0, 0), /does not understand/);
  assert.throws(() => parseUsage(null, T0, 0), /does not understand/);
});

await test('without a token or account ID nothing is asked and the card says it is not set up', async () => {
  const s = setup({ CF_ANALYTICS_TOKEN: undefined });
  assert.deepEqual(await aiUsage(s.env, true, { fetcher: s.fetcher, now: T0 }), { configured: false });
  assert.equal(s.calls.length, 0);
  const s2 = setup({ CF_ACCOUNT_ID: ' ' });
  assert.deepEqual(await aiUsage(s2.env, false, { fetcher: s2.fetcher, now: T0 }), { configured: false });
});

await test('the first look asks Cloudflare once, with the token only in the header', async () => {
  const s = setup();
  const r = await aiUsage(s.env, false, { fetcher: s.fetcher, now: T0 });
  assert.equal(s.calls.length, 1);
  assert.equal(s.calls[0].url, 'https://api.cloudflare.com/client/v4/graphql');
  assert.equal((s.calls[0].init.headers as Record<string, string>).Authorization, 'Bearer secret-token-value');
  assert.ok(!String(s.calls[0].init.body).includes('secret-token-value'));
  const sent = JSON.parse(String(s.calls[0].init.body));
  assert.equal(sent.variables.account, ACCOUNT);
  assert.equal(sent.variables.end, '2026-12-10');
  assert.equal(sent.variables.start, '2026-12-04');
  assert.ok(!JSON.stringify(r).includes('secret-token-value'));
  assert.equal(r.usage?.today.neurons, 3000);
});

await test('later looks use the stored answer until an AI call, a new day, or Refresh', async () => {
  const s = setup();
  await aiUsage(s.env, false, { fetcher: s.fetcher, now: T0 });
  await aiUsage(s.env, false, { fetcher: s.fetcher, now: T0 + 60_000 });
  await aiUsage(s.env, false, { fetcher: s.fetcher, now: T0 + 3_600_000 });
  assert.equal(s.calls.length, 1, 'no AI call, so Cloudflare is not asked again');
  await markAiCall(s.env as never, T0 + 3_700_000);
  await aiUsage(s.env, false, { fetcher: s.fetcher, now: T0 + 3_710_000 });
  assert.equal(s.calls.length, 2, 'an AI call since the last answer');
  await aiUsage(s.env, false, { fetcher: s.fetcher, now: T0 + 7_200_000 });
  assert.equal(s.calls.length, 3, 'the answer taken just after the call is checked once more');
  await aiUsage(s.env, false, { fetcher: s.fetcher, now: T0 + 7_201_000 });
  assert.equal(s.calls.length, 3);
  await aiUsage(s.env, true, { fetcher: s.fetcher, now: T0 + 7_260_000 });
  assert.equal(s.calls.length, 4, 'Refresh always asks');
  await aiUsage(s.env, true, { fetcher: s.fetcher, now: T0 + 7_261_000 });
  assert.equal(s.calls.length, 4, 'a second Refresh within seconds reuses the answer');
  await aiUsage(s.env, false, { fetcher: s.fetcher, now: Date.parse('2026-12-11T00:00:05Z') });
  assert.equal(s.calls.length, 5, 'a new UTC day');
});

await test('an answer taken right after an AI call is asked again once the figures have caught up', async () => {
  const s = setup();
  await markAiCall(s.env as never, T0 - 20_000);
  const first = await aiUsage(s.env, false, { fetcher: s.fetcher, now: T0 });
  assert.equal(first.usage?.settling, true);
  await aiUsage(s.env, false, { fetcher: s.fetcher, now: T0 + 30_000 });
  assert.equal(s.calls.length, 1);
  const later = await aiUsage(s.env, false, { fetcher: s.fetcher, now: T0 + 70_000 });
  assert.equal(s.calls.length, 2);
  assert.equal(later.usage?.settling, false);
});

await test('a snapshot saved before the day details existed is replaced once, not kept', async () => {
  const s = setup();
  const old = { day: '2026-12-10', fetchedAt: T0 - 60_000, settling: false, today: { neurons: 1, byFeature: { speech: 0, text: 1, other: 0 } }, days: [{ date: '2026-12-10', neurons: 1 }] };
  await s.kv.put('ai_usage', JSON.stringify(old));
  const r = await aiUsage(s.env, false, { fetcher: s.fetcher, now: T0 });
  assert.equal(s.calls.length, 1, 'asked Cloudflare once');
  assert.ok(r.usage?.days.every((d) => d.byFeature && d.models), 'the new snapshot has the details');
  await aiUsage(s.env, false, { fetcher: s.fetcher, now: T0 + 1000 });
  assert.equal(s.calls.length, 1, 'and not again');
});

await test('errors are readable, never show the token, and keep an older answer from today', async () => {
  const s = setup();
  await aiUsage(s.env, false, { fetcher: s.fetcher, now: T0 });
  s.setReply(() => new Response('{}', { status: 403 }));
  const r = await aiUsage(s.env, true, { fetcher: s.fetcher, now: T0 + 60_000 });
  assert.match(r.error ?? '', /Account Analytics: Read/);
  assert.equal(r.usage?.today.neurons, 3000, 'the older answer is still shown');
  assert.ok(!JSON.stringify(r).includes('secret-token-value'));
  s.setReply(() => new Response(JSON.stringify({ errors: [{ message: 'bad field' }], data: null })));
  assert.match((await aiUsage(s.env, true, { fetcher: s.fetcher, now: T0 + 120_000 })).error ?? '', /bad field/);
  s.setReply(() => new Response('oops', { status: 500 }));
  assert.match((await aiUsage(s.env, true, { fetcher: s.fetcher, now: T0 + 180_000 })).error ?? '', /500/);
  const s2 = setup();
  s2.setReply(() => new Response('{}', { status: 401 }));
  const r2 = await aiUsage(s2.env, false, { fetcher: s2.fetcher, now: T0 });
  assert.equal(r2.usage, undefined);
  assert.match(r2.error ?? '', /token/);
});

await test('a network failure is reported, and an odd account ID is not sent', async () => {
  const s = setup();
  const boom = (async () => {
    throw new TypeError('network down: secret-token-value');
  }) as unknown as typeof fetch;
  const r = await aiUsage(s.env, false, { fetcher: boom, now: T0 });
  assert.ok(r.error);
  const s2 = setup({ CF_ACCOUNT_ID: 'not-an-id' });
  const r2 = await aiUsage(s2.env, false, { fetcher: s2.fetcher, now: T0 });
  assert.match(r2.error ?? '', /account ID/);
  assert.equal(s2.calls.length, 0);
});

await test('the numbers on the card', () => {
  assert.equal(levelOf(0), 'ok');
  assert.equal(levelOf(7999), 'ok');
  assert.equal(levelOf(8000), 'warn');
  assert.equal(levelOf(10_000), 'warn');
  assert.equal(levelOf(10_001), 'over');
  assert.equal(percentUsed(3420), 34);
  assert.equal(percentUsed(99_999), 100);
  assert.equal(neuronsLeft(3420), 6580);
  assert.equal(neuronsLeft(12_340), 0);
  assert.equal(niceCount(98_432), 98_000);
  assert.equal(niceCount(6580), 6600);
  assert.equal(niceCount(163), 160);
  assert.equal(niceCount(42), 42);
  const m = minutesLeft(6580);
  assert.ok(m >= 130 && m <= 150, `minutes ${m}`);
  const w = wordsLeft(6580);
  assert.ok(w >= 60_000 && w <= 140_000, `words ${w}`);
  assert.ok(wordsLeft(6580, '@cf/mistralai/mistral-small-3.1-24b-instruct') < w, 'a dearer model leaves fewer words');
  assert.equal(countdown(6 * 3_600_000 + 12 * 60_000), '6 h 12 min');
  assert.equal(countdown(3_600_000 + 5 * 60_000), '1 h 05 min');
  assert.equal(countdown(42 * 60_000), '42 min');
  assert.equal(countdown(10_000), 'under a minute');
  assert.equal(msToReset(Date.parse('2026-12-10T18:00:00Z')), 6 * 3_600_000);
});

  console.log(`${passed} ai-usage tests passed`);
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
