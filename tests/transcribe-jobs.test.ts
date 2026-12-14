/* The background jobs of Transcribe: progress, ready/error states, cancel, replacing, and keeping a finished text for a saved note. */
import './dom-setup';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { transcribeJobs } from '../src/client/transcribe-jobs';
import { RATE } from '../src/client/transcribe-audio';

const tone = (sec: number) => {
  const a = new Float32Array(Math.round(sec * RATE));
  for (let i = 0; i < a.length; i++) a[i] = 0.3 * Math.sin(i / 20);
  return a;
};
const tick = () => new Promise((r) => setTimeout(r, 5));
async function settle(key: string, status: string) {
  for (let i = 0; i < 200 && transcribeJobs.byKey(key)?.status !== status; i++) await tick();
}

test('a job reports progress, becomes ready with its paragraphs, and is forgotten when taken', async () => {
  const seen: string[] = [];
  const un = transcribeJobs.subscribe(() => {
    const j = transcribeJobs.get('NT-1', 'a.weba');
    if (j) seen.push(`${j.status}:${j.phase}:${j.done}/${j.total}`);
  });
  const job = transcribeJobs.start({
    noteKey: 'NT-1',
    noteId: 'NT-1',
    file: 'a.weba',
    lang: 'hi',
    load: async () => new ArrayBuffer(8),
    decode: async () => tone(110),
    send: async (_w, lang) => `Text in ${lang}.`,
  });
  assert.equal(job.status, 'running');
  assert.equal(transcribeJobs.running('NT-1').length, 1);
  assert.equal(transcribeJobs.running('NT-2').length, 0);
  await settle(job.key, 'ready');
  un();
  const done = transcribeJobs.byKey(job.key)!;
  assert.equal(done.status, 'ready');
  assert.ok(done.paragraphs.length >= 2 && done.paragraphs.every((p) => p === 'Text in hi.'), done.paragraphs.join('|'));
  assert.ok(seen.some((s) => s.startsWith('running:decoding')));
  assert.ok(seen.includes(`running:sending:1/${done.total}`), seen.join(' '));
  assert.ok(JSON.parse(localStorage.getItem('cn-transcripts-ready') ?? '[]').length === 1, 'kept on this device for a saved note');
  transcribeJobs.remove(job.key);
  assert.equal(transcribeJobs.byKey(job.key), undefined);
  assert.equal(localStorage.getItem('cn-transcripts-ready'), null);
});

test('cancel stops the job and nothing comes back; a failure is kept with its message; a draft is not kept on the device', async () => {
  let sent = 0;
  const job = transcribeJobs.start({
    noteKey: 'NT-2',
    noteId: 'NT-2',
    file: 'b.weba',
    lang: '',
    load: async () => new ArrayBuffer(8),
    decode: async () => tone(110),
    send: async () => {
      sent++;
      await tick();
      return 'x';
    },
  });
  await tick();
  await tick();
  transcribeJobs.cancel('NT-2', 'b.weba');
  const after = sent;
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(transcribeJobs.byKey(job.key), undefined, 'cancelled jobs are forgotten');
  assert.equal(sent, after, 'no more pieces are sent after Cancel');

  const bad = transcribeJobs.start({
    noteKey: 'draft-1',
    noteId: '',
    file: 'c.weba',
    lang: '',
    load: async () => new ArrayBuffer(8),
    decode: async () => tone(10),
    send: async () => {
      throw new Error('Today’s free transcription allowance is used up.');
    },
  });
  await settle(bad.key, 'error');
  assert.equal(transcribeJobs.byKey(bad.key)?.error, 'Today’s free transcription allowance is used up.');
  const good = transcribeJobs.start({ noteKey: 'draft-1', noteId: '', file: 'd.weba', lang: '', load: async () => new ArrayBuffer(1), decode: async () => tone(10), send: async () => 'ok' });
  await settle(good.key, 'ready');
  assert.equal(localStorage.getItem('cn-transcripts-ready'), null, 'a note that is not saved has no copy on the device');
  transcribeJobs.cancelNote('draft-1');
  transcribeJobs.remove(bad.key);
  transcribeJobs.remove(good.key);
});

test('starting again for the same voice note replaces the earlier job, and a read failure shows its message', async () => {
  const first = transcribeJobs.start({ noteKey: 'NT-3', noteId: 'NT-3', file: 'e.weba', lang: '', load: () => new Promise(() => undefined), send: async () => '' });
  const second = transcribeJobs.start({ noteKey: 'NT-3', noteId: 'NT-3', file: 'e.weba', lang: '', load: async () => { throw new Error('The recording could not be read from your storage.'); }, send: async () => '' });
  assert.equal(first.key, second.key);
  await settle(second.key, 'error');
  assert.match(transcribeJobs.byKey(second.key)!.error, /could not be read/);
  transcribeJobs.remove(second.key);
});
