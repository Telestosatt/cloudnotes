import './dom-setup';
import assert from 'node:assert/strict';
import {
  LOG_CAP,
  clearLog,
  cloudCallsFrom,
  cloudCallsFromHeader,
  log,
  logApiCall,
  logUpload,
  logResourceCall,
  loggedFetch,
  parseServerTiming,
  logAsText,
  logIsOn,
  logTime,
  logWantsCloudTrace,
  resetLog,
  setLogLevel,
  setLogOn,
  getLogLines,
  visibleLines,
  type LogEntry,
} from '../src/client/app-log';

const queue: Array<[string, () => Promise<void> | void]> = [];
const test = (name: string, fn: () => Promise<void> | void) => queue.push([name, fn]);
test('off by default: nothing is recorded and the server is not asked for cloud requests', () => {
  resetLog();
  assert.equal(logIsOn(), false);
  log('error', 'app', 'ignored');
  logApiCall('PUT', '/api/notes/NT-1001', 200, 20);
  assert.equal(getLogLines().length, 0);
  assert.equal(logWantsCloudTrace(), false);
  setLogLevel('debug');
  assert.equal(logWantsCloudTrace(), false, 'Debug alone is not enough while logging is off');
  setLogLevel('info');
});

test('turned on: lines are recorded, with time, level and place; the cloud trace is asked for only on Debug', () => {
  resetLog();
  setLogOn(true);
  assert.equal(getLogLines().length, 1);
  assert.equal(getLogLines()[0].msg, 'Logging turned on.');
  assert.equal(logWantsCloudTrace(), false, 'Info does not ask the server for cloud requests');
  setLogLevel('debug');
  assert.equal(logWantsCloudTrace(), true);
  setLogLevel('info');
  resetLog();
});

test('the level shows itself and everything more serious', () => {
  const all: LogEntry[] = (['debug', 'info', 'warn', 'error'] as const).map((level, i) => ({ t: i, level, src: 'app', msg: level }));
  assert.deepEqual(visibleLines(all, 'debug').map((e) => e.level), ['debug', 'info', 'warn', 'error']);
  assert.deepEqual(visibleLines(all, 'info').map((e) => e.level), ['info', 'warn', 'error']);
  assert.deepEqual(visibleLines(all, 'warn').map((e) => e.level), ['warn', 'error']);
  assert.deepEqual(visibleLines(all, 'error').map((e) => e.level), ['error']);
});

test('calls to the server become plain Info lines, failures Error or Warning, slow ones a Warning, the rest Debug', () => {
  resetLog();
  setLogOn(true);
  clearLog();
  logApiCall('PUT', '/api/notes/NT-1001', 200, 340);
  logApiCall('GET', '/api/notes/NT-1001', 200, 90);
  logApiCall('GET', '/api/folders', 200, 50);
  logApiCall('PUT', '/api/notes/NT-1001', 504, 20000, 'Cloud storage did not respond in time (PUT .cloudnotes.json).');
  logApiCall('PUT', '/api/notes/NT-1001', 409, 30, 'Conflict');
  logApiCall('POST', '/api/notes', 0, 15, 'Failed to fetch');
  logApiCall('PUT', '/api/settings', 200, 3500);
  logApiCall('POST', '/api/transcribe', 200, 900);
  logApiCall('POST', '/api/ai/rewrite', 200, 1200);
  logApiCall('GET', '/api/ai/usage', 200, 80);
  const l = getLogLines();
  assert.equal(l.find((e) => e.msg === 'Audio transcribed')?.level, 'info');
  assert.equal(l.find((e) => e.msg === 'AI tool run')?.level, 'info');
  assert.equal(l.find((e) => e.msg === 'GET /api/ai/usage')?.level, 'debug');
  const find = (re: RegExp) => l.find((e) => re.test(e.msg));
  assert.equal(find(/^Note saved$/)?.level, 'info');
  assert.equal(find(/^Note saved$/)?.ctx, 'PUT /api/notes/NT-1001 → 200 · 340 ms');
  assert.equal(find(/^Note opened$/)?.level, 'info');
  assert.equal(find(/^GET \/api\/folders$/)?.level, 'debug');
  assert.equal(find(/^GET \/api\/folders$/)?.ctx, '→ 200 · 50 ms');
  assert.ok(l.some((e) => e.level === 'error' && /^Cloud storage did not respond in time \(PUT \.cloudnotes\.json\)\.$/.test(e.msg) && e.ctx === 'PUT /api/notes/NT-1001 → 504 · 20000 ms'), '5xx is an Error and keeps the named step');
  assert.ok(l.some((e) => e.level === 'warn' && e.msg === 'Conflict' && /→ 409/.test(e.ctx ?? '')), '4xx is a Warning');
  assert.ok(l.some((e) => e.level === 'error' && e.msg === 'Failed to fetch' && /POST \/api\/notes → no answer/.test(e.ctx ?? '')), 'no answer at all is an Error');
  assert.ok(l.some((e) => e.level === 'warn' && /Settings saved took 3\.5 s/.test(e.msg)), 'slow answers are a Warning');
  resetLog();
});

test('the server\'s cloud requests are listed under the call, and a request with no answer is an Error', () => {
  resetLog();
  setLogOn(true);
  clearLog();
  logApiCall('PUT', '/api/notes/NT-1001', 504, 20100, 'x', [
    { m: 'GET', p: 'CN/.cloudnotes.json', s: 404, ms: 80 },
    { m: 'PUT', p: 'CN/.cloudnotes.json', s: 0, ms: 20000, e: 'timeout' },
  ]);
  const cloud = getLogLines().filter((e) => e.src === 'cloud');
  assert.equal(cloud.length, 2);
  assert.equal(getLogLines()[getLogLines().length - 1].src, 'server', 'the answer is recorded after the cloud requests it made');
  assert.deepEqual([cloud[0].level, cloud[0].msg, cloud[0].ctx], ['debug', 'GET CN/.cloudnotes.json', '→ 404 · 80 ms']);
  assert.deepEqual([cloud[1].level, cloud[1].msg, cloud[1].ctx], ['error', 'PUT CN/.cloudnotes.json', '→ no answer (timeout) · 20000 ms']);
  resetLog();
});

test('the list from the server is read from the header and from an error body, and bad input gives an empty list', () => {
  const calls = [{ m: 'PUT', p: 'My Stuff/CN/ünï.txt', s: 201, ms: 12 }];
  assert.deepEqual(cloudCallsFromHeader(encodeURIComponent(JSON.stringify(calls))), calls);
  assert.deepEqual(cloudCallsFrom(calls), calls);
  assert.deepEqual(cloudCallsFromHeader(null), []);
  assert.deepEqual(cloudCallsFromHeader('%E0%A4%A'), []);
  assert.deepEqual(cloudCallsFromHeader(encodeURIComponent('{"a":1}')), []);
  assert.deepEqual(cloudCallsFrom([{ x: 1 }, null, 'a']), []);
});

test('the list is capped, the newest lines stay, and logout empties it', () => {
  resetLog();
  setLogOn(true);
  for (let i = 0; i < LOG_CAP + 25; i++) log('info', 'app', `line ${i}`);
  const l = getLogLines();
  assert.equal(l.length, LOG_CAP);
  assert.equal(l[l.length - 1].msg, `line ${LOG_CAP + 24}`);
  assert.equal(l[0].msg, `line 25`);
  resetLog();
  assert.equal(getLogLines().length, 0);
  assert.equal(logIsOn(), false);
});

test('the text for "Copy all": one line each, oldest first, with level, place and details', () => {
  const t = new Date(2026, 11, 24, 14, 3, 9, 482).getTime();
  assert.equal(logTime(t), '14:03:09.482');
  const text = logAsText([
    { t, level: 'info', src: 'server', msg: 'Note saved', ctx: 'PUT /api/notes/NT-1001 → 200 · 340 ms' },
    { t, level: 'error', src: 'cloud', msg: 'PUT CN/.cloudnotes.json' },
  ]);
  assert.equal(text, '14:03:09.482  INFO   server  Note saved  (PUT /api/notes/NT-1001 → 200 · 340 ms)\n14:03:09.482  ERROR  cloud   PUT CN/.cloudnotes.json');
});

test('Server-Timing is read, and a debug line says where the server spent its time', () => {
  assert.deepEqual(parseServerTiming('kv;dur=12;desc="2 calls", storage;dur=840;desc="1 call", total;dur=910'), { total: 910, kv: { ms: 12, calls: 2 }, storage: { ms: 840, calls: 1 } });
  assert.deepEqual(parseServerTiming('total;dur=5'), { total: 5 });
  assert.deepEqual(parseServerTiming(null), {});
  resetLog();
  setLogOn(true);
  clearLog();
  logApiCall('GET', '/api/webdav/status', 200, 504, undefined, [], { started: 1000, timing: 'storage;dur=101;desc="1 call", total;dur=120' });
  const l = getLogLines()[getLogLines().length - 1];
  assert.equal(l.msg, 'GET /api/webdav/status');
  assert.equal(l.ctx, '→ 200 · 504 ms · server 120 ms: cloud 101 ms in 1 call');
  resetLog();
});

test('cloud lines are recorded at the time the request began, and the list stays in time order', () => {
  resetLog();
  setLogOn(true);
  clearLog();
  log('info', 'app', 'later line'); // now
  const started = Date.now() - 2000;
  // the call took 1600 ms in all, the server 1000 ms of it: 300 ms each way
  logApiCall('POST', '/api/notes', 201, 1600, undefined, [{ m: 'PUT', p: 'a.md', s: 201, ms: 100, t: 400 }], { started, timing: 'total;dur=1000' });
  const l = getLogLines();
  assert.deepEqual(l.map((e) => e.msg), ['PUT a.md', 'later line', 'Note created'], 'the cloud request, put in at its own time, comes before the lines that came after it');
  assert.equal(l[0].t, started + 300 + 400);
  assert.ok(l.every((e, i) => i === 0 || l[i - 1].t <= e.t), 'in time order');
  resetLog();
});

test('uploads: the cloud steps come first, a slow upload for its size is a Warning, a big slow one is not', () => {
  resetLog();
  setLogOn(true);
  clearLog();
  logUpload('rcm.pdf', 200, 3800, 123 * 1024, undefined, [{ m: 'PUT', p: 'N/media/rcm.pdf', s: 201, ms: 3000, t: 100 }], { started: Date.now() - 3800, timing: 'storage;dur=3000;desc="1 call", total;dur=3500' });
  let l = getLogLines();
  assert.deepEqual(l.map((e) => [e.src, e.level]), [['cloud', 'debug'], ['server', 'info'], ['server', 'warn']]);
  assert.match(l[1].ctx ?? '', /^PUT \/api\/notes\/media → 200 · 3800 ms · 123 KB · server 3500 ms: cloud 3000 ms in 1 call$/);
  assert.match(l[2].msg, /^Uploading rcm\.pdf took 3\.8 s$/);
  clearLog();
  logUpload('film.mp4', 200, 20000, 50 * 1024 * 1024, undefined, [], { started: Date.now() - 20000 });
  l = getLogLines();
  assert.deepEqual(l.map((e) => e.level), ['info'], '20 s for 50 MB is not slow');
  clearLog();
  logUpload('x.pdf', 504, 20000, 1024, 'Cloud storage did not respond in time (PUT N/media/x.pdf).', [{ m: 'PUT', p: 'N/media/x.pdf', s: 0, ms: 20000, e: 'timeout', t: 5 }], { started: Date.now() - 20000 });
  l = getLogLines();
  assert.deepEqual(l.map((e) => e.level), ['error', 'error']);
  assert.match(l[1].msg, /^Upload of x\.pdf failed: Cloud storage did not respond in time/);
  resetLog();
});

test('pictures and files the page loads: name, answer, time, size and where it came from', () => {
  resetLog();
  setLogOn(true);
  clearLog();
  logResourceCall('GET', '/api/notes/media?folder=A&id=NT-1002&name=pic%201.png', 200, 120.4, { bytes: 45 * 1024, note: 'from the browser\'s own cache' });
  logResourceCall('GET', '/api/notes/media?id=NT-1002&name=gone.png', 404, 30);
  logResourceCall('GET', '/api/notes/media?id=NT-1002&name=lost.png', 0, 30);
  logResourceCall('GET', '/api/notes/media?id=NT-1002&name=tag.png', null, 10);
  const l = getLogLines();
  assert.deepEqual([l[0].level, l[0].msg, l[0].ctx], ['debug', 'GET /api/notes/media', "NT-1002 · pic 1.png → 200 · 120 ms · 45 KB · from the browser's own cache"]);
  assert.deepEqual(l.slice(1).map((e) => e.level), ['warn', 'error', 'debug']);
  assert.match(l[3].ctx ?? '', /→ loaded · 10 ms$/);
  resetLog();
});

test('loggedFetch gives back the real answer, and logs only while logging is on', async () => {
  const real = globalThis.fetch;
  const seen: Array<{ url: string; trace: string | null }> = [];
  globalThis.fetch = (async (u: string, init?: RequestInit) => {
    seen.push({ url: String(u), trace: new Headers(init?.headers).get('X-Cn-Trace') });
    const asked = new Headers(init?.headers).get('X-Cn-Trace') === '1'; // the server sends its list only when asked
    const headers: Record<string, string> = { 'Content-Length': '3', 'Server-Timing': 'total;dur=60' };
    if (asked) headers['X-Cn-Trace'] = encodeURIComponent(JSON.stringify([{ m: 'GET', p: 'N/pic.png', s: 200, ms: 40, t: 2 }]));
    return new Response('pic', { status: 200, headers });
  }) as typeof fetch;
  try {
    resetLog();
    const off = await loggedFetch('/api/notes/media?id=NT-1&name=p.png');
    assert.equal(await off.text(), 'pic');
    assert.equal(getLogLines().length, 0, 'off: nothing logged');
    assert.equal(seen[0].trace, null);
    setLogOn(true);
    clearLog();
    const on = await loggedFetch('/api/notes/media?id=NT-1&name=p.png');
    assert.equal(await on.text(), 'pic');
    assert.deepEqual(getLogLines().map((e) => e.msg), ['GET /api/notes/media'], 'Info: the picture, no cloud lines (they were not asked for)');
    assert.equal(seen[1].trace, null);
    setLogLevel('debug');
    clearLog();
    await loggedFetch('/api/notes/media?id=NT-1&name=p.png');
    assert.equal(seen[2].trace, '1', 'Debug asks the server for its cloud requests');
    assert.deepEqual(getLogLines().map((e) => e.msg).sort(), ['GET /api/notes/media', 'GET N/pic.png'].sort());
    clearLog();
    await loggedFetch('blob:https://x.test/abc'); // not an app address: no line
    assert.equal(getLogLines().length, 0);
  } finally {
    globalThis.fetch = real;
    setLogLevel('info');
    resetLog();
  }
});

test('errors in the page are logged: script errors and promise errors, at any level', () => {
  const w = (globalThis as unknown as { window?: EventTarget & { ErrorEvent?: typeof ErrorEvent } }).window;
  if (!w || typeof w.addEventListener !== 'function') return; // no page here
  resetLog();
  setLogOn(true);
  clearLog();
  const ev = new Event('error') as Event & { message?: string; filename?: string; lineno?: number; colno?: number };
  Object.assign(ev, { message: 'x is not defined', filename: 'https://notes.test/assets/app-1.js?v=2', lineno: 10, colno: 5 });
  w.dispatchEvent(ev);
  const rej = new Event('unhandledrejection') as Event & { reason?: unknown };
  rej.reason = new Error('boom');
  w.dispatchEvent(rej);
  const l = getLogLines();
  assert.deepEqual(l.map((e) => [e.level, e.src, e.msg, e.ctx]), [
    ['error', 'app', 'x is not defined', '/assets/app-1.js:10:5'],
    ['error', 'app', 'Unhandled error in a promise: boom', undefined],
  ]);
  resetLog();
});

(async () => {
  let failed = 0;
  for (const [name, fn] of queue) {
    try {
      await fn();
    } catch (e) {
      failed++;
      console.log(`FAIL: ${name}\n`, e);
    }
  }
  console.log(`${queue.length - failed}/${queue.length} app-log tests passed`);
  process.exit(failed ? 1 : 0);
})();
