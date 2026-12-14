/* The "locked out?" helpers of the Docker copy: each one removes only what it says, and the real command works on a real database file. */
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { SqliteKV } from '../docker/kv';
import { runReset, JOBS, usage, menu, palette, NAMES } from '../docker/reset';

let passed = 0;
async function test(name: string, fn: () => Promise<void> | void) {
  try {
    await fn();
    passed++;
  } catch (e) {
    console.error('FAIL:', name, '\n', e);
    process.exitCode = 1;
  }
}
const KEYS = ['settings', 'recent_opened', 'webdav_profiles', 'auth_password', 'totp', 'totp_pending', 'recovery_codes', 'applock_pin', 'applock_cfg', 'applock_state', 'fail:1.2.3.4', 'fail:5.6.7.8', 'session:a', 'session:b', 'session_days'];
function seed(db: DatabaseSync) {
  db.exec('CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT NOT NULL, expires_at INTEGER) WITHOUT ROWID');
  for (const k of KEYS) db.prepare('INSERT OR REPLACE INTO kv (key, value) VALUES (?, ?)').run(k, 'x');
}
const left = (db: DatabaseSync) => (db.prepare('SELECT key FROM kv ORDER BY key').all() as { key: string }[]).map((r) => r.key);
const without = (...gone: string[]) => KEYS.filter((k) => !gone.includes(k)).sort();

async function main() {
  await test('2fa removes exactly the 2FA keys', () => {
    const db = new DatabaseSync(':memory:');
    seed(db);
    assert.match(runReset(db, '2fa'), /2FA removed/);
    assert.deepEqual(left(db), without('totp', 'totp_pending', 'recovery_codes'));
    assert.match(runReset(db, '2fa'), /not on/, 'a second time says nothing changed');
  });
  await test('password removes only auth_password (MASTER_PASSWORD takes over)', () => {
    const db = new DatabaseSync(':memory:');
    seed(db);
    assert.match(runReset(db, 'password'), /MASTER_PASSWORD/);
    assert.deepEqual(left(db), without('auth_password'));
    assert.match(runReset(db, 'password'), /already the one that works/);
  });
  await test('applock removes the PIN and its failure state, keeps the limits', () => {
    const db = new DatabaseSync(':memory:');
    seed(db);
    runReset(db, 'applock');
    assert.deepEqual(left(db), without('applock_pin', 'applock_state'));
  });
  await test('lockout clears every fail:<address> and the PIN cooldown; sessions clears every session:<id> but not session_days', () => {
    const db = new DatabaseSync(':memory:');
    seed(db);
    runReset(db, 'lockout');
    assert.deepEqual(left(db), without('fail:1.2.3.4', 'fail:5.6.7.8', 'applock_state'));
    assert.match(runReset(db, 'sessions'), /Signed out 2 sessions/);
    assert.ok(left(db).includes('session_days'));
    assert.ok(!left(db).some((k) => k.startsWith('session:')));
  });
  await test('the screen lists exactly what went: key names, "was not set" for the rest, and only a count for sessions', () => {
    const db = new DatabaseSync(':memory:');
    seed(db);
    db.prepare("DELETE FROM kv WHERE key = 'totp_pending'").run();
    const out = runReset(db, '2fa');
    assert.match(out, /✓ totp\n/);
    assert.match(out, /✓ recovery_codes\n/);
    assert.match(out, /totp_pending {2}\(was not set\)/);
    const s = runReset(db, 'sessions');
    assert.match(s, /session:\* {2}\(2 entries\)/);
    assert.ok(!/session:a|session:b/.test(s), 'session ids are not printed');
    const l = runReset(db, 'lockout');
    assert.match(l, /✓ fail:1\.2\.3\.4/, 'the blocked address is named');
    assert.ok(!/\x1b\[/.test(out + s + l), 'no colour codes unless asked for');
    assert.ok(/\x1b\[/.test(menu(palette(true))), 'colours when asked for');
    assert.equal(menu().split('\n').filter((x) => /^ {2}\d\)/.test(x)).length, NAMES.length);
  });
  await test('an unknown or missing name explains the choices and deletes nothing', () => {
    const db = new DatabaseSync(':memory:');
    seed(db);
    assert.match(runReset(db, 'oops'), /Unknown: "oops"[\s\S]*reset 2fa/);
    assert.equal(left(db).length, KEYS.length);
    for (const name of Object.keys(JOBS)) assert.match(usage(), new RegExp(`reset ${name}`));
  });
  await test('the real command on a real database file, next to the same file the app uses (SqliteKV)', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'cn-reset-'));
    try {
      execFileSync(process.execPath, ['scripts/build-docker.mjs'], { stdio: 'ignore' }); // the command is the built file, as in the image
      const file = path.join(dir, 'cloudnotes.db');
      const kv = new SqliteKV(file);
      await kv.put('totp', 'secret');
      await kv.put('recovery_codes', '[]');
      await kv.put('settings', '{}');
      execFileSync(process.execPath, ['--no-warnings', 'docker/dist/reset.mjs', '2fa'], { env: { ...process.env, DATA_DIR: dir } });
      assert.equal(await kv.get('totp'), null, 'the running app sees the key gone at once');
      assert.equal(await kv.get('recovery_codes'), null);
      assert.equal(await kv.get('settings'), '{}');
      const bad = spawnSync(process.execPath, ['--no-warnings', 'docker/dist/reset.mjs', 'nope'], { env: { ...process.env, DATA_DIR: dir }, encoding: 'utf8' });
      assert.equal(bad.status, 1);
      const none = spawnSync(process.execPath, ['--no-warnings', 'docker/dist/reset.mjs', '2fa'], { env: { ...process.env, DATA_DIR: path.join(dir, 'missing') }, encoding: 'utf8' });
      assert.equal(none.status, 1);
      assert.match(none.stderr, /No settings database/);
      kv.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
  await test('the numbered menu on a real file: a number then y does it, n / q / a wrong number / ended input change nothing', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'cn-reset-menu-'));
    try {
      execFileSync(process.execPath, ['scripts/build-docker.mjs'], { stdio: 'ignore' });
      const file = path.join(dir, 'cloudnotes.db');
      const kv = new SqliteKV(file);
      for (const k of ['totp', 'recovery_codes', 'session:a']) await kv.put(k, 'x');
      const run = (input: string) => spawnSync(process.execPath, ['--no-warnings', 'docker/dist/reset.mjs', 'menu'], { env: { ...process.env, DATA_DIR: dir }, input, encoding: 'utf8' });
      for (const [input, why] of [['1\nn\n', 'no'], ['q\n', 'quit'], ['9\n', 'wrong number'], ['1\n', 'input ended at the question'], ['', 'no input at all'], ['1\nyes please\n', 'not a yes']] as const) {
        const r = run(input);
        assert.equal(r.status, 0, why);
        assert.equal(await kv.get('totp'), 'x', `${why}: nothing deleted`);
      }
      const ok = run('1\ny\n');
      assert.match(ok.stdout, /this will remove[\s\S]*• totp[\s\S]*• recovery_codes[\s\S]*✓ totp[\s\S]*2FA removed/);
      assert.equal(await kv.get('totp'), null);
      assert.equal(await kv.get('recovery_codes'), null);
      assert.equal(await kv.get('session:a'), 'x', 'only the 2FA rows went');
      kv.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
  console.log(`${passed}/8 docker-reset tests passed`);
  if (passed !== 8) process.exitCode = 1;
}
main();
