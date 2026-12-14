/* Transcribe: the Worker route (sign-in required, not set up, language, size) and the audio helpers (cutting at quiet
   moments, WAV, paragraphs, progress, cancel). The model itself is replaced by a stand-in. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { timingSafeEqual } from 'node:crypto';
import worker from '../src/index';
import { saveStore } from '../src/server/webdav';
import { cleanLang, textOf, toBase64 } from '../src/server/transcribe';
import { TRANSCRIBE_MAX_BYTES } from '../src/shared/transcribe';
import { PROFILE } from './dav-fake';
import { RATE, TranscribeCancelled, encodeWav, isSilent, planPieces, toParagraphs, transcribeAudio } from '../src/client/transcribe-audio';

(crypto.subtle as unknown as { timingSafeEqual: (a: Uint8Array, b: Uint8Array) => boolean }).timingSafeEqual ??= (a, b) =>
  a.length === b.length && timingSafeEqual(a, b);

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
  async delete(key: string) {
    this.data.delete(key);
  }
  async list() {
    return { keys: [...this.data.keys()].map((name) => ({ name })), list_complete: true, cursor: undefined };
  }
}

const ORIGIN = 'https://x.test';
const PW = 'correct horse battery';
const calls: { model: string; input: Record<string, unknown> }[] = [];
const env: Record<string, unknown> = { CLOUDNOTES_KV: new MemoryKV(), SESSION_SECRET: 'test-secret-test-secret-test-secret', MASTER_PASSWORD: PW };
const ctx = { waitUntil: () => undefined, passThroughOnException: () => undefined } as never;

async function post(path: string, body: Uint8Array | undefined, cookie = '') {
  const res = await worker.fetch(
    new Request(ORIGIN + path, { method: 'POST', headers: { Origin: ORIGIN, 'CF-Connecting-IP': '1.2.3.4', 'Content-Type': 'audio/wav', ...(cookie ? { Cookie: cookie } : {}) }, body }),
    env as never,
    ctx,
  );
  return { status: res.status, body: (await res.json()) as Record<string, any> };
}

test('route: needs a sign-in, says clearly when not set up, passes the language and returns the text', async () => {
  await saveStore(env as never, { activeId: PROFILE.id, profiles: [PROFILE] });
  const login = await worker.fetch(
    new Request(ORIGIN + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: ORIGIN, 'CF-Connecting-IP': '1.2.3.4' }, body: JSON.stringify({ password: PW }) }),
    env as never,
    ctx,
  );
  const cookie = login.headers.get('Set-Cookie')!.split(';')[0];
  const wav = encodeWav(new Float32Array(1600));

  assert.equal((await post('/api/transcribe', wav)).status, 401, 'not signed in');
  const notSet = await post('/api/transcribe', wav, cookie);
  assert.equal(notSet.status, 503);
  assert.match(String(notSet.body.error), /Workers AI binding/);

  env.AI = {
    run: async (model: string, input: Record<string, unknown>) => {
      calls.push({ model, input });
      return { text: '  Hello   there.  ' };
    },
  };
  const ok = await post('/api/transcribe?lang=hi', wav, cookie);
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal(ok.body.text, 'Hello there.');
  assert.equal(calls[0].model, '@cf/openai/whisper-large-v3-turbo');
  assert.equal(calls[0].input.language, 'hi');
  assert.equal(calls[0].input.audio, toBase64(wav));
  await post('/api/transcribe?lang=zz<script>', wav, cookie);
  assert.equal('language' in calls[1].input, false, 'an unknown language is not passed on');
  assert.equal((await post('/api/transcribe', new Uint8Array(0), cookie)).status, 400);
  assert.equal((await post('/api/transcribe', new Uint8Array(TRANSCRIBE_MAX_BYTES + 1), cookie)).status, 413);

  env.AI = { run: async () => { throw new Error('daily neurons limit reached'); } };
  const limited = await post('/api/transcribe', wav, cookie);
  assert.equal(limited.status, 429);
});

test('server helpers', () => {
  assert.equal(cleanLang('HI'), 'hi');
  assert.equal(cleanLang(''), undefined);
  assert.equal(cleanLang(null), undefined);
  assert.equal(cleanLang('klingon'), undefined);
  assert.equal(textOf({ text: ' a  b ' }), 'a b');
  assert.equal(textOf(null), '');
  assert.equal(toBase64(new Uint8Array([72, 105])), 'SGk=');
  assert.equal(toBase64(new Uint8Array(100000)).length, Math.ceil(100000 / 3) * 4);
});

/** `sec` seconds of a tone, with a quiet gap of 0.3 s starting at each of `gaps` (in seconds). */
function tone(sec: number, gaps: number[] = []): Float32Array {
  const a = new Float32Array(Math.round(sec * RATE));
  for (let i = 0; i < a.length; i++) a[i] = 0.3 * Math.sin(i / 20);
  for (const g of gaps) a.fill(0, Math.round(g * RATE), Math.round((g + 0.3) * RATE));
  return a;
}

test('cutting: short audio is one piece; long audio is cut inside the quiet gaps, never in speech, and covers everything', () => {
  assert.deepEqual(planPieces(new Float32Array(0)), []);
  assert.equal(planPieces(tone(40)).length, 1);
  const s = tone(140, [48.2, 97.5]);
  const pieces = planPieces(s);
  assert.equal(pieces.length, 3);
  assert.equal(pieces[0].start, 0);
  assert.equal(pieces[pieces.length - 1].end, s.length);
  for (let i = 1; i < pieces.length; i++) assert.equal(pieces[i].start, pieces[i - 1].end, 'no gap, no overlap');
  assert.ok(pieces[0].end / RATE > 48.2 && pieces[0].end / RATE < 48.5, `first cut in the gap: ${pieces[0].end / RATE}`);
  assert.ok(pieces[1].end / RATE > 97.5 && pieces[1].end / RATE < 97.8, `second cut in the gap: ${pieces[1].end / RATE}`);
});

test('silence is detected, WAV has the right header and size', () => {
  assert.equal(isSilent(new Float32Array(RATE), { start: 0, end: RATE }), true);
  assert.equal(isSilent(tone(1), { start: 0, end: RATE }), false);
  const w = encodeWav(tone(1));
  assert.equal(String.fromCharCode(...w.subarray(0, 4)), 'RIFF');
  assert.equal(String.fromCharCode(...w.subarray(8, 12)), 'WAVE');
  assert.equal(w.length, 44 + RATE * 2);
  assert.equal(new DataView(w.buffer).getUint32(24, true), RATE);
});

test('paragraphs: one per piece, long ones split at sentence ends, empty ones dropped', () => {
  assert.deepEqual(toParagraphs(['  One two.  ', '', 'Three.']), ['One two.', 'Three.']);
  const long = Array.from({ length: 30 }, (_, i) => `This is sentence number ${i}.`).join(' ');
  const out = toParagraphs([long]);
  assert.ok(out.length > 1);
  assert.equal(out.join(' '), long);
  assert.ok(out.every((p) => p.length <= 600));
  assert.deepEqual(toParagraphs(['नमस्ते। यह एक परीक्षा है।']), ['नमस्ते। यह एक परीक्षा है।']);
});

test('transcribeAudio: sends only the non-silent pieces, reports progress, can be cancelled, and refuses very long audio', async () => {
  const speech = tone(130, [48.2, 97.5]);
  speech.fill(0, Math.round(48.1 * RATE), Math.round(97.6 * RATE)); // the middle piece is silent
  const sent: number[] = [];
  const progress: string[] = [];
  const paras = await transcribeAudio(new ArrayBuffer(0), {
    lang: 'en',
    decode: async () => speech,
    onProgress: (d, t) => progress.push(`${d}/${t}`),
    send: async (wav, lang) => {
      sent.push(wav.length);
      assert.equal(lang, 'en');
      return `Part ${sent.length}.`;
    },
  });
  assert.equal(sent.length, 2, 'the silent piece is not sent');
  assert.deepEqual(paras, ['Part 1.', 'Part 2.']);
  assert.deepEqual(progress, ['0/3', '1/3', '2/3', '3/3']);

  const stop = new AbortController();
  await assert.rejects(
    transcribeAudio(new ArrayBuffer(0), {
      lang: '',
      signal: stop.signal,
      decode: async () => tone(130, [48.2, 97.5]),
      send: async () => {
        stop.abort();
        return 'x';
      },
    }),
    TranscribeCancelled,
  );

  await assert.rejects(
    transcribeAudio(new ArrayBuffer(0), { lang: '', decode: async () => new Float32Array(61 * 60 * RATE), send: async () => '' }),
    /longer than 60 minutes/,
  );
});
