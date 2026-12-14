/* The optional "display name of the top folder" of a WebDAV connection: sanitised, kept when other things are
   edited, never part of a path, and shown to the app by the profile list. */
import assert from 'node:assert/strict';
import { cleanRootLabel, publicProfile, resolveProfileInput, davUrl, type DavProfile } from '../src/server/webdav';

const queue: Array<[string, () => void]> = [];
const test = (name: string, fn: () => void) => queue.push([name, fn]);
const base = { name: 'Drime', url: 'https://dav.example.com/rclone', username: 'u', password: 'p', baseFolder: '/' };

test('no label: the profile has none and the list shows an empty one', () => {
  const r = resolveProfileInput(base);
  assert.equal('rootLabel' in r, false);
  assert.equal(publicProfile({ id: 'x', ...r }).rootLabel, '');
});

test('a label is trimmed, saved and listed', () => {
  const r = resolveProfileInput({ ...base, rootLabel: '  My Vault  ' });
  assert.equal(r.rootLabel, 'My Vault');
  assert.equal(publicProfile({ id: 'x', ...r }).rootLabel, 'My Vault');
});

test('slashes, line breaks and control characters become one space; 40 characters is fine, 41 is refused', () => {
  assert.equal(cleanRootLabel('a/b\\c\nd\te\u0000f'), 'a b c d e f');
  assert.equal(cleanRootLabel('x'.repeat(40)).length, 40);
  assert.throws(() => cleanRootLabel('x'.repeat(41)), /up to 40 characters/);
  assert.equal(cleanRootLabel('  \n / '), '');
});

test('editing keeps the label when the request does not mention it, replaces it when it does, clears it when empty', () => {
  const existing: DavProfile = { id: 'x', ...resolveProfileInput({ ...base, rootLabel: 'Vault' }) };
  assert.equal(resolveProfileInput({ name: 'Renamed' }, existing).rootLabel, 'Vault');
  assert.equal(resolveProfileInput({ rootLabel: 'Other' }, existing).rootLabel, 'Other');
  assert.equal('rootLabel' in resolveProfileInput({ rootLabel: '' }, existing), false);
});

test('the label never reaches the storage address or the folder', () => {
  const a = resolveProfileInput({ ...base, baseFolder: '/CloudNotes' });
  const b = resolveProfileInput({ ...base, baseFolder: '/CloudNotes', rootLabel: 'Anything / else' });
  assert.equal(b.baseFolder, a.baseFolder);
  assert.equal(b.url, a.url);
  assert.equal(davUrl({ ...b, url: b.url }, 'n.md').toString(), davUrl({ ...a, url: a.url }, 'n.md').toString());
});

test('an old stored profile without the field still lists fine', () => {
  const old = { id: 'o', name: 'Koofr', url: 'https://app.koofr.net/dav', username: 'u', password: 'p', baseFolder: '/CloudNotes' } as DavProfile;
  assert.equal(publicProfile(old).rootLabel, '');
});

let failed = 0;
for (const [name, fn] of queue) {
  try {
    fn();
    console.log('ok -', name);
  } catch (e) {
    failed++;
    console.log('FAIL -', name, '\n', e);
  }
}
if (failed) process.exit(1);
