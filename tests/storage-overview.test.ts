import { test } from 'node:test';
import assert from 'node:assert/strict';
import { storageOverview, type StorageRecord } from '../src/shared/storage-overview';

const r = (id: string, folder: string, text?: number, media?: number, title = id): StorageRecord => ({ id, title, folder, textBytes: text, mediaBytes: media });

test('storage overview: totals split into text and files, biggest folders and notes first', () => {
  const o = storageOverview([r('1', 'A', 100, 1000), r('2', 'A', 10, 0), r('3', 'B', 5, 5000), r('4', '', 1, 1)], 2);
  assert.equal(o.notes, 4);
  assert.equal(o.textBytes, 116);
  assert.equal(o.mediaBytes, 6001);
  assert.equal(o.bytes, 6117);
  assert.equal(o.uncounted, 0);
  assert.deepEqual(o.folders.map((f) => [f.key, f.bytes, f.notes]), [['B', 5005, 1], ['A', 1110, 2]]);
  assert.deepEqual(o.biggestNotes.map((n) => n.key), ['3', '1']);
});

test('storage overview: notes not counted yet are flagged and their known text still counts', () => {
  const o = storageOverview([r('1', 'A', 100, 1000), r('2', 'A', 40, undefined), r('3', 'B', undefined, undefined)]);
  assert.equal(o.uncounted, 2);
  assert.equal(o.textBytes, 140);
  assert.equal(o.folders.find((f) => f.key === 'A')!.atLeast, true);
  assert.equal(o.folders.find((f) => f.key === 'B')!.atLeast, true);
  assert.equal(o.biggestNotes[0]!.atLeast, false);
});

test('storage overview: an empty index and an untitled note', () => {
  assert.equal(storageOverview([]).bytes, 0);
  assert.equal(storageOverview([r('1', '', 1, 1, '')]).biggestNotes[0]!.label, 'Untitled');
});
