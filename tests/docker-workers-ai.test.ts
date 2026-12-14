/* Workers AI through Cloudflare's web API: address, key, unwrapping of the answer and errors. */
import assert from 'node:assert/strict';
import { createWorkersAi } from '../docker/workers-ai';

let passed = 0;
async function test(name: string, fn: () => Promise<void>) {
  try {
    await fn();
    passed++;
  } catch (e) {
    console.error('FAIL:', name, '\n', e);
    process.exitCode = 1;
  }
}
const ACCOUNT = 'a'.repeat(32);
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'Content-Type': 'application/json' } });

async function main() {
  await test('calls the right address with the key and the input as body, and unwraps result', async () => {
    let seen: { url: string; init: RequestInit } | null = null;
    const ai = createWorkersAi(ACCOUNT, 'tok', (async (url: string, init: RequestInit) => {
      seen = { url, init };
      return json({ success: true, result: { text: 'hello  there' }, errors: [] });
    }) as unknown as typeof fetch);
    const out = await ai.run('@cf/openai/whisper-large-v3-turbo', { audio: 'AAA', task: 'transcribe', vad_filter: true });
    assert.deepEqual(out, { text: 'hello  there' });
    assert.equal(seen!.url, `https://api.cloudflare.com/client/v4/accounts/${ACCOUNT}/ai/run/@cf/openai/whisper-large-v3-turbo`);
    assert.equal((seen!.init.headers as Record<string, string>).Authorization, 'Bearer tok');
    assert.deepEqual(JSON.parse(seen!.init.body as string), { audio: 'AAA', task: 'transcribe', vad_filter: true });
    assert.equal(seen!.init.method, 'POST');
  });

  await test('errors carry the API message; a daily-allowance error keeps its words', async () => {
    const quota = createWorkersAi(ACCOUNT, 't', (async () => json({ success: false, errors: [{ code: 4006, message: 'you have used up your daily free allocation of 10,000 neurons' }] }, 429)) as unknown as typeof fetch);
    await assert.rejects(quota.run('m', {}), (e: Error) => /neurons/.test(e.message) && /limit|quota|capacity|neurons/i.test(e.message));
    const rate = createWorkersAi(ACCOUNT, 't', (async () => json({ success: false, errors: [] }, 429)) as unknown as typeof fetch);
    await assert.rejects(rate.run('m', {}), /limit/i);
    const bad = createWorkersAi(ACCOUNT, 't', (async () => json({ success: false, errors: [{ message: 'Authentication error' }] }, 403)) as unknown as typeof fetch);
    await assert.rejects(bad.run('m', {}), /Authentication error/);
    const html = createWorkersAi(ACCOUNT, 't', (async () => new Response('<html>', { status: 502 })) as unknown as typeof fetch);
    await assert.rejects(html.run('m', {}), /HTTP 502/);
  });

  await test('a network failure is a clear error, and a bad account ID is refused early', async () => {
    const down = createWorkersAi(ACCOUNT, 't', (async () => {
      throw new Error('connect ECONNREFUSED');
    }) as unknown as typeof fetch);
    await assert.rejects(down.run('m', {}), /could not be reached.*ECONNREFUSED/);
    assert.throws(() => createWorkersAi('not-an-id', 't'), /32-character/);
  });

  console.log(`${passed}/3 docker-workers-ai tests passed`);
  if (passed !== 3) process.exitCode = 1;
}
main();
