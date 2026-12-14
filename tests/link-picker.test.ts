import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rankLinkBookmarks, rankLinkNotes, type LinkNote } from '../src/client/editing';

const n = (id: string, title: string, place = 'Notes', updated = '2026-01-01', starred = false): LinkNote => ({ id, title, folder: '', place, updated, starred });
const notes = [
  n('NT-1001', 'Meeting notes', 'Notes', '2026-03-01'),
  n('NT-1002', 'Travel plan', 'Notes', '2026-02-01'),
  n('NT-1003', 'Plan for travel budget', 'Notes / SAP', '2026-04-01'),
  n('NT-1004', 'Reference sheet', 'Notes / Projects / Alpha', '2026-01-15', true),
];

test('no query: every note, most recently saved first', () => {
  assert.deepEqual(rankLinkNotes(notes, '').map((x) => x.id), ['NT-1003', 'NT-1001', 'NT-1002', 'NT-1004']);
});
test('title starting with the word first, then title containing all words, then the rest; newest first inside', () => {
  assert.deepEqual(rankLinkNotes(notes, 'travel').map((x) => x.id), ['NT-1002', 'NT-1003']);
  assert.deepEqual(rankLinkNotes(notes, 'plan').map((x) => x.id), ['NT-1003', 'NT-1002']);
});
test('every word must appear in title, ID or folder; case does not matter', () => {
  assert.deepEqual(rankLinkNotes(notes, 'nt-1004').map((x) => x.id), ['NT-1004']);
  assert.deepEqual(rankLinkNotes(notes, 'alpha SHEET').map((x) => x.id), ['NT-1004']);
  assert.deepEqual(rankLinkNotes(notes, 'sap budget').map((x) => x.id), ['NT-1003']);
  assert.deepEqual(rankLinkNotes(notes, 'travel nowhere'), []);
});

// Other notes tab: bookmarks in every other note
const withBm = [
  { ...n('NT-2001', 'Travel plan', 'Notes', '2026-02-01'), bookmarks: [{ id: 'BM-1012', label: 'Day 1' }, { id: 'BM-1018', label: 'Budget' }] },
  { ...n('NT-2002', 'Quarter review', 'Notes / SAP / FI', '2026-03-01'), bookmarks: [{ id: 'BM-1102', label: 'Budget 2027' }] },
  { ...n('NT-2003', 'Budget overview', 'Notes', '2026-01-01'), bookmarks: [{ id: 'BM-1200', label: 'Totals' }, { id: 'BM-1201', label: 'Risks' }] },
  { ...n('NT-2004', 'No bookmarks here', 'Notes', '2026-04-01') }, // also: records saved before bookmarks were indexed
];
const keys = (q: string) => rankLinkBookmarks(withBm, q).map((x) => `${x.note.id}#${x.id}`);

test('bookmark names first, then bookmarks of notes whose title matches; newest note first inside', () => {
  assert.deepEqual(keys('budget'), ['NT-2002#BM-1102', 'NT-2001#BM-1018', 'NT-2003#BM-1200', 'NT-2003#BM-1201']);
});
test('a note title shows just its bookmarks; IDs work; words may be spread over bookmark, note and folder', () => {
  assert.deepEqual(keys('travel'), ['NT-2001#BM-1012', 'NT-2001#BM-1018']);
  assert.deepEqual(keys('bm-1201'), ['NT-2003#BM-1201']);
  assert.deepEqual(keys('nt-2002'), ['NT-2002#BM-1102']);
  assert.deepEqual(keys('day travel'), ['NT-2001#BM-1012']);
  assert.deepEqual(keys('fi budget'), ['NT-2002#BM-1102']);
  assert.deepEqual(keys('budget nowhere'), []);
});
test('no query lists every bookmark, newest note first, each note\'s bookmarks in their order; notes without bookmarks add nothing', () => {
  assert.deepEqual(keys(''), ['NT-2002#BM-1102', 'NT-2001#BM-1012', 'NT-2001#BM-1018', 'NT-2003#BM-1200', 'NT-2003#BM-1201']);
});
