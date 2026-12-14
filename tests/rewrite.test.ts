/* Tidy up / Summarize / Bullet points: the Worker route (sign-in, not set up, bad input, too long, the pieces, the allowance) and the
   shared helpers (word count, cutting, cost). The model itself is replaced by a stand-in. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { timingSafeEqual } from 'node:crypto';
import worker from '../src/index';
import { saveStore } from '../src/server/webdav';
import { answerOf } from '../src/server/rewrite';
import { AI_WORDS_MAX, countWords, estimateNeurons, splitForRewrite } from '../src/shared/rewrite';
import { PROFILE } from './dav-fake';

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
const env: Record<string, unknown> = { CLOUDNOTES_KV: new MemoryKV(), SESSION_SECRET: 'test-secret-test-secret-test-secret', MASTER_PASSWORD: PW };
const ctx = { waitUntil: () => undefined, passThroughOnException: () => undefined } as never;

async function post(body: unknown, cookie = '') {
  const res = await worker.fetch(
    new Request(ORIGIN + '/api/ai/rewrite', { method: 'POST', headers: { Origin: ORIGIN, 'CF-Connecting-IP': '1.2.3.4', 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) }, body: JSON.stringify(body) }),
    env as never,
    ctx,
  );
  return { status: res.status, body: (await res.json()) as Record<string, any> };
}

const words = (n: number, w = 'word') => Array.from({ length: n }, () => w).join(' ');

test('shared helpers: words, cutting, cost', () => {
  assert.equal(countWords(''), 0);
  assert.equal(countWords('  one  two\nthree '), 3);
  assert.equal(countWords('नमस्ते दोस्त'), 2);
  assert.deepEqual(splitForRewrite('a b\n\nc d', 10), ['a b\n\nc d'], 'a short text stays whole');
  const t = [words(500), words(500), words(500)].join('\n\n');
  const p = splitForRewrite(t, 1200);
  assert.equal(p.length, 2, 'cut only between paragraphs');
  assert.equal(countWords(p[0]), 1000);
  assert.equal(countWords(p.join(' ')), 1500, 'nothing lost');
  const one = splitForRewrite(Array.from({ length: 300 }, () => 'This is a sentence of eight words here.').join(' '), 1200);
  assert.ok(one.length > 1 && one.every((x) => countWords(x) <= 1200 && /\.$/.test(x)), 'a huge paragraph is cut at sentence ends');
  // the real measurement: 287 words in all three kinds cost about 90 neurons
  const GEMMA = '@cf/google/gemma-4-26b-a4b-it';
  const sum3 = (model: string) => estimateNeurons(287, 'tidy', model) + estimateNeurons(287, 'summarize', model) + estimateNeurons(287, 'bullets', model);
  assert.ok(sum3(GEMMA) >= 35 && sum3(GEMMA) <= 44, String(sum3(GEMMA)));
  assert.ok(sum3('@cf/meta/llama-3.1-8b-instruct-fp8-fast') >= 36 && sum3('@cf/meta/llama-3.1-8b-instruct-fp8-fast') <= 45);
  assert.ok(sum3('@cf/mistralai/mistral-small-3.1-24b-instruct') >= 90 && sum3('@cf/mistralai/mistral-small-3.1-24b-instruct') <= 104);
  assert.ok(sum3('@cf/ibm-granite/granite-4.0-h-micro') >= 9 && sum3('@cf/ibm-granite/granite-4.0-h-micro') <= 13);
  assert.ok(estimateNeurons(3000, 'tidy', GEMMA) > 170 && estimateNeurons(3000, 'tidy', GEMMA) < 210);
  assert.ok(estimateNeurons(20000, 'tidy', GEMMA) < 1400 && estimateNeurons(20000, 'tidy', GEMMA) > 1100);
  assert.ok(estimateNeurons(30, 'summarize', GEMMA) <= 8);
  assert.ok(estimateNeurons(0, 'tidy') >= 1);
  assert.equal(answerOf({ response: ' a \r\n\r\n\r\nb ' }), 'a\n\nb');
  assert.equal(answerOf(null), '');
  assert.equal(answerOf({ choices: [{ message: { content: ' hi \n' } }] }), 'hi', 'the other answer shape');
  assert.equal(answerOf({ response: '<think>hmm\nlet me see</think>\nThe answer.' }), 'The answer.', 'thinking is dropped');
  assert.equal(answerOf({ response: 'thought so far</think>Done.' }), 'Done.');
});

test('route: sign-in, not set up, bad input, too long, the pieces, the allowance', async () => {
  await saveStore(env as never, { activeId: PROFILE.id, profiles: [PROFILE] });
  const login = await worker.fetch(
    new Request(ORIGIN + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: ORIGIN, 'CF-Connecting-IP': '1.2.3.4' }, body: JSON.stringify({ password: PW }) }),
    env as never,
    ctx,
  );
  const cookie = login.headers.get('Set-Cookie')!.split(';')[0];

  assert.equal((await post({ mode: 'tidy', text: 'hello' })).status, 401, 'not signed in');
  const notSet = await post({ mode: 'tidy', text: 'hello' }, cookie);
  assert.equal(notSet.status, 503);
  assert.match(String(notSet.body.error), /Workers AI binding/);

  const calls: { model: string; input: any }[] = [];
  env.AI = {
    run: async (model: string, input: any) => {
      calls.push({ model, input });
      const sys = String(input.messages[0].content);
      const user = String(input.messages[1].content);
      return { response: /merge/i.test(sys) ? 'MERGED' : `OUT(${user.split(/\s+/).length})` };
    },
  };

  assert.equal((await post({ mode: 'translate', text: 'hello' }, cookie)).status, 400, 'unknown action');
  assert.equal((await post({ mode: 'tidy', text: '   ' }, cookie)).status, 400, 'no text');
  assert.equal((await post({ mode: 'tidy' }, cookie)).status, 400);
  assert.equal(calls.length, 0, 'nothing reached the model');
  const tooLong = await post({ mode: 'tidy', text: words(AI_WORDS_MAX + 1) }, cookie);
  assert.equal(tooLong.status, 413);
  assert.equal(calls.length, 0);

  const ok = await post({ mode: 'tidy', text: 'um hello   there' }, cookie);
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal(ok.body.text, 'OUT(3)');
  assert.equal(ok.body.model, '@cf/google/gemma-4-26b-a4b-it', 'the answer says which model wrote it');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].model, '@cf/google/gemma-4-26b-a4b-it', 'Gemma 4 is the default');
  // a thinking model: room for thinking, thinking switched off
  assert.equal(calls[0].input.chat_template_kwargs.enable_thinking, false);
  assert.ok(calls[0].input.max_completion_tokens >= 2800 && calls[0].input.max_tokens === undefined);
  // the model picked in Settings goes with the request; only the models of the list are accepted; a Meta model gets the plain settings
  await post({ mode: 'tidy', text: 'one', model: '@cf/meta/llama-3.1-8b-instruct-fp8-fast' }, cookie);
  assert.equal(calls.at(-1)!.model, '@cf/meta/llama-3.1-8b-instruct-fp8-fast');
  assert.ok(calls.at(-1)!.input.max_tokens >= 300 && calls.at(-1)!.input.chat_template_kwargs === undefined, 'a Meta model gets the plain settings');
  const named = await post({ mode: 'tidy', text: 'one', model: '@cf/ibm-granite/granite-4.0-h-micro' }, cookie);
  assert.equal(named.body.model, '@cf/ibm-granite/granite-4.0-h-micro', 'the answer says which model wrote it');
  await post({ mode: 'tidy', text: 'one', model: '@cf/evil/other-model' }, cookie);
  assert.equal(calls.at(-1)!.model, '@cf/google/gemma-4-26b-a4b-it', 'a model that is not in the list is ignored');
  await post({ mode: 'tidy', text: 'one', model: '@cf/zai-org/glm-4.7-flash' }, cookie);
  assert.equal(calls.at(-1)!.model, '@cf/google/gemma-4-26b-a4b-it', 'a model that is no longer offered is ignored');
  // without a pick, the REWRITE_MODEL variable still works; a bad value is ignored
  env.REWRITE_MODEL = '@cf/meta/llama-3.3-70b-instruct-fp8-fast';
  await post({ mode: 'tidy', text: 'one' }, cookie);
  assert.equal(calls.at(-1)!.model, '@cf/meta/llama-3.3-70b-instruct-fp8-fast');
  env.REWRITE_MODEL = 'not a model; drop table';
  await post({ mode: 'tidy', text: 'one' }, cookie);
  assert.equal(calls.at(-1)!.model, '@cf/google/gemma-4-26b-a4b-it', 'a bad value is ignored');
  delete env.REWRITE_MODEL;
  // if the model refuses the thinking switch, once more without it
  const real = (env.AI as { run: (m: string, i: any) => Promise<unknown> }).run;
  let refused = 0;
  env.AI = { run: async (m: string, i: any) => { if (i.chat_template_kwargs) { refused++; throw new Error('unknown field chat_template_kwargs'); } return real(m, i); } };
  const retried = await post({ mode: 'tidy', text: 'one two', model: '@cf/google/gemma-4-26b-a4b-it' }, cookie);
  assert.equal(retried.status, 200, JSON.stringify(retried.body));
  assert.equal(refused, 1, 'tried once with the switch, then without');
  // only thinking came back: a 502 that says why
  env.AI = { run: async () => ({ choices: [{ finish_reason: 'length', message: { content: null, reasoning: 'hmm' } }] }) };
  const mute = console.error;
  console.error = () => undefined;
  const think = await post({ mode: 'tidy', text: 'one two', model: '@cf/google/gemma-4-26b-a4b-it' }, cookie);
  console.error = mute;
  assert.equal(think.status, 502);
  assert.match(String(think.body.error), /empty answer \(finish: length, only thinking came back\)/);
  env.AI = { run: real };
  calls.length = 1;
  assert.match(calls[0].input.messages[0].content, /filler/i);
  assert.match(calls[0].input.messages[0].content, /marker/i, 'tidy is told to keep lists');
  assert.equal(calls[0].input.messages[1].content, 'um hello   there', 'the text goes as the user message, not mixed into the instructions');

  // Tidy up on a long text: pieces, same order, joined by a blank line, no merge step
  calls.length = 0;
  const long = [words(1000, 'a'), words(1000, 'b'), words(1000, 'c')].join('\n\n');
  const tidy = await post({ mode: 'tidy', text: long }, cookie);
  assert.equal(tidy.body.text, 'OUT(1000)\n\nOUT(1000)\n\nOUT(1000)');
  assert.equal(calls.length, 3);

  // Summarize on a long text: a summary of each piece, then one merge
  calls.length = 0;
  const sum = await post({ mode: 'summarize', text: long }, cookie);
  assert.equal(sum.body.text, 'MERGED');
  assert.equal(calls.length, 4);
  assert.match(calls[3].input.messages[0].content, /merge/i);

  calls.length = 0;
  assert.equal((await post({ mode: 'bullets', text: 'one two' }, cookie)).body.text, 'OUT(2)');
  assert.match(calls[0].input.messages[0].content, /"- "/);
  const sumSys = (await import('../src/server/rewrite')).buildMessages('summarize', 'x')[0].content;
  assert.match(sumSys, /open questions/i, 'summaries keep open questions open');
  assert.match(calls[0].input.messages[0].content, /never copy/i, 'bullets are told to condense');

  // the allowance and other failures: clear messages, and the text is never logged
  const logged: unknown[][] = [];
  const orig = console.error;
  console.error = (...a: unknown[]) => void logged.push(a);
  try {
    env.AI = { run: async () => { throw new Error('daily neurons limit reached'); } };
    assert.equal((await post({ mode: 'summarize', text: 'secret words here' }, cookie)).status, 429);
    env.AI = { run: async () => ({ response: '' }) };
    assert.equal((await post({ mode: 'summarize', text: 'secret words here' }, cookie)).status, 502);
  } finally {
    console.error = orig;
  }
  assert.ok(!JSON.stringify(logged).includes('secret'), 'the text is not logged');
});
