/* A lost connection reads as plain words (not the browser's own "Failed to fetch" / "Load failed"); a cancelled request stays a cancel. */
import './dom-setup';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { api, OFFLINE_MESSAGE } from '../src/client/api';

const realFetch = globalThis.fetch;
const withFetch = async (f: typeof fetch, run: () => Promise<void>) => {
  globalThis.fetch = f;
  try {
    await run();
  } finally {
    globalThis.fetch = realFetch;
  }
};

test('Chrome, Firefox and Safari network failures all say the same plain thing', async () => {
  for (const raw of ['Failed to fetch', 'NetworkError when attempting to fetch resource.', 'Load failed']) {
    await withFetch(async () => { throw new TypeError(raw); }, async () => {
      await assert.rejects(api.session(), (e: Error) => e.message === OFFLINE_MESSAGE && !/fetch|Load failed/i.test(e.message));
    });
  }
});

test('a cancelled request is not reported as offline', async () => {
  const ac = new AbortController();
  ac.abort();
  await withFetch(async () => { throw Object.assign(new Error('aborted'), { name: 'AbortError' }); }, async () => {
    await assert.rejects(api.rewrite('tidy', 'x', 'm', ac.signal), (e: Error) => e.name === 'AbortError');
  });
});

test('a server answer (even an error) is still read as before', async () => {
  await withFetch(async () => new Response(JSON.stringify({ error: 'Nope' }), { status: 409 }), async () => {
    await assert.rejects(api.session(), (e: Error) => e.message === 'Nope');
  });
});
