import './dom-setup';
import assert from 'node:assert/strict';
import { pruneMemory, readMemory, setMemoryScope, wipeMemory, writeMemory } from '../src/client/note-memory';

const queue: Array<[string, () => void]> = [];
const test = (name: string, fn: () => void) => queue.push([name, fn]);
const raw = () => JSON.parse(localStorage.getItem('cn-note-memory') ?? '{}') as Record<string, { at: number }>;
const reset = () => {
  wipeMemory();
  setMemoryScope('');
};

test('the same note ID in two cloud storages does not share its place or folds', () => {
  reset();
  setMemoryScope('cloud-A');
  writeMemory('NT-1001', { pos: 120, head: { n: 0, t: '02.02.2026' } as never, left: 1000, folds: [{ n: 0, t: 'Intro' }] as never });
  assert.equal(readMemory('NT-1001')?.pos, 120);
  setMemoryScope('cloud-B'); // another storage: its own NT-1001 is another note
  assert.equal(readMemory('NT-1001'), undefined, 'nothing of A is seen in B');
  writeMemory('NT-1001', { pos: 5, left: 2000 });
  assert.equal(readMemory('NT-1001')?.pos, 5);
  assert.equal(readMemory('NT-1001')?.folds, undefined);
  setMemoryScope('cloud-A');
  assert.equal(readMemory('NT-1001')?.pos, 120, 'A still has its own');
  assert.equal(readMemory('NT-1001')?.folds?.length, 1);
  assert.deepEqual(Object.keys(raw()).sort(), ['cloud-A::NT-1001', 'cloud-B::NT-1001']);
  reset();
});

test('until the storage is known, nothing is read or written', () => {
  reset();
  setMemoryScope('cloud-A');
  writeMemory('NT-1001', { pos: 7, left: 1 });
  setMemoryScope('');
  assert.equal(readMemory('NT-1001'), undefined);
  writeMemory('NT-1001', { pos: 99, left: 2 });
  setMemoryScope('cloud-A');
  assert.equal(readMemory('NT-1001')?.pos, 7, 'the write without a storage changed nothing');
  assert.equal(Object.keys(raw()).length, 1);
  reset();
});

test('entries saved the old way (the bare note ID) are never matched, and age out', () => {
  reset();
  localStorage.setItem('cn-note-memory', JSON.stringify({ 'NT-1001': { at: 1000, pos: 50, left: 1000, head: { n: 0, t: 'Old heading' } } }));
  setMemoryScope('cloud-A');
  assert.equal(readMemory('NT-1001'), undefined, 'a new note with a reused ID does not get the old note\'s place');
  pruneMemory(30, 1000 + 31 * 86_400_000);
  assert.deepEqual(Object.keys(raw()), [], 'the old entry is cleaned up with the rest by age');
  reset();
});

test('clearing a place and pruning work on the per-storage entries', () => {
  reset();
  setMemoryScope('cloud-A');
  writeMemory('NT-1', { pos: 10, left: 5 }, 1000);
  writeMemory('NT-2', { pos: 20, left: 5 }, 1000 + 40 * 86_400_000);
  writeMemory('NT-1', { pos: undefined }, 1000 + 40 * 86_400_000); // Dismiss forgets the place; nothing else was kept, so the entry goes
  assert.equal(readMemory('NT-1'), undefined);
  pruneMemory(30, 1000 + 40 * 86_400_000 + 1);
  assert.equal(readMemory('NT-2')?.pos, 20, 'a recent entry stays');
  reset();
});

let failed = 0;
for (const [name, fn] of queue) {
  try {
    fn();
  } catch (e) {
    failed++;
    console.log(`FAIL: ${name}\n`, e);
  }
}
console.log(`${queue.length - failed}/${queue.length} note-memory tests passed`);
process.exit(failed ? 1 : 0);
