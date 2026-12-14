import { test } from 'node:test';
import assert from 'node:assert/strict';
import { folderStats, type SizeRecord } from '../src/shared/folder-size';

const r = (id: string, folder: string, text?: number, media?: number): SizeRecord => ({ id, folder, textBytes: text, mediaBytes: media });
const RECS = [r('1', 'SAP', 100, 1000), r('2', 'SAP/Test', 10, 0), r('3', 'SAP/Test/Deep', 5, 500), r('4', 'SAP/FI', 20, 2000), r('5', 'Other', 7, 7), r('6', '', 1, 1)];

test('folder stats: a folder includes everything below it, with notes here and per sub-folder', () => {
  const s = folderStats(RECS, 'SAP', 'SAP');
  assert.equal(s.notesHere, 1);
  assert.equal(s.notesTotal, 4);
  assert.equal(s.textBytes, 135);
  assert.equal(s.mediaBytes, 3500);
  assert.equal(s.bytes, 3635);
  assert.equal(s.uncounted, 0);
  assert.deepEqual(s.subs.map((x) => [x.name, x.notes, x.bytes]), [['FI', 1, 2020], ['Test', 2, 515]], 'largest first, each with its notes in and below it');
});

test('folder stats: the top folder is everything; a folder without notes still lists its known sub-folders', () => {
  assert.equal(folderStats(RECS, '', 'Notes').notesTotal, 6);
  assert.equal(folderStats(RECS, '', 'Notes').notesHere, 1);
  const e = folderStats([], 'Empty', 'Empty', ['A', 'B']);
  assert.deepEqual(e.subs.map((x) => x.name), ['A', 'B']);
  assert.equal(e.bytes, 0);
  assert.equal(folderStats(RECS, 'SA', 'SA').notesTotal, 0, 'a folder name that only starts the same is not inside');
});

test('folder stats: notes not counted yet are flagged, their text still counts', () => {
  const s = folderStats([r('1', 'X', 50, 500), r('2', 'X', 40, undefined), r('3', 'X', undefined, undefined)], 'X', 'X');
  assert.equal(s.uncounted, 2);
  assert.equal(s.textBytes, 90);
  assert.equal(s.mediaBytes, 500);
});
