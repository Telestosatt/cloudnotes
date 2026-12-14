import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bodyTextOf, captionsOf, excerptAround, findTerms, highlightParts, indexTexts, queryWords, searchNotes, termRanges, type SearchRecord } from '../src/shared/search';

const rec = (over: Partial<SearchRecord>): SearchRecord => ({ id: 'NT-1', title: 'Note', folder: '', created: '2026-01-01', updated: '2026-01-01', starred: false, text: '', captions: [], ...over });

// search index text
  const body = '# Heading\n\nSome **bold** words.\n\n![Invoice screenshot](media/a.png)\n![](media/b.png)\n![Call recording](media/c.weba)';
test('collects captions of attachments', () => {
    assert.deepEqual(captionsOf(body), ['Invoice screenshot', 'Call recording']);
});
test('keeps attachment lines out of the body text', () => {
    const t = bodyTextOf(body);
    assert.ok(t.includes('Some bold words.'));
    assert.ok(!t.includes('Invoice'));
    assert.ok(!t.includes('media/'));
});
test('a picture with a chosen width is still found by its caption and leaves no markup in the text', () => {
    const b = 'Row ![Wide one](media/a.png "width=40%") ![Two](media/b.png) end';
    assert.deepEqual(captionsOf(b), ['Wide one', 'Two']);
    assert.equal(bodyTextOf(b), 'Row end');
});
test('does not cut long text', () => {
    assert.ok(indexTexts('word '.repeat(500)).text.length > 1500);
});


// searching
  const list = [
    rec({ id: 'NT-1', title: 'GL posting', folder: 'SAP/GL', text: 'Journal entries for ledger', updated: '2026-01-02' }),
    rec({ id: 'NT-2', title: 'Shopping', folder: 'Home', text: 'milk and eggs', captions: ['GL account screenshot'], updated: '2026-01-03' }),
    rec({ id: 'NT-3', title: 'Other', folder: 'SAP', text: 'about the gl balance', updated: '2026-01-04' }),
    rec({ id: 'NT-4', title: 'Unrelated', folder: 'SAPX', text: 'gl', updated: '2026-01-05' }),
  ];
test('ranks title above caption above body and reports where it matched', () => {
    const r = searchNotes(list, 'gl');
    assert.deepEqual(r.map((x) => x.rec.id), ['NT-1', 'NT-2', 'NT-4', 'NT-3']);
    assert.ok(r[0]!.hit.kinds.includes('title'));
    assert.deepEqual(r[1]!.hit.kinds, ['caption']);
    assert.equal(r[1]!.hit.captionExcerpt, 'GL account screenshot');
});
test('needs every word, in any place', () => {
    assert.deepEqual(searchNotes(list, 'gl milk').map((x) => x.rec.id), ['NT-2']);
    assert.deepEqual(searchNotes(list, 'gl nothinghere'), []);
});
test('limits to a folder and its subfolders, not look-alike names', () => {
    assert.deepEqual(searchNotes(list, 'gl', 'SAP').map((x) => x.rec.id).sort(), ['NT-1', 'NT-3']);
});
test('finds a note by its ID', () => {
    assert.ok(searchNotes(list, 'nt-3')[0]!.hit.kinds.includes('id'));
});
test('is case-insensitive and ignores an empty query', () => {
    assert.equal(searchNotes(list, 'JOURNAL').length, 1);
    assert.deepEqual(searchNotes(list, '   '), []);
});


// excerpts
test('cuts around the first match with ellipses', () => {
    const text = `${'a '.repeat(100)}needle${' b'.repeat(100)}`;
    const e = excerptAround(text, ['needle'], 60);
    assert.ok(e.includes('needle'));
    assert.ok(e.startsWith('…'));
    assert.ok(e.endsWith('…'));
    assert.ok(e.length < 70);
});
test('marks every match for bold display', () => {
    const parts = highlightParts('Foo bar foo', queryWords('foo'));
    assert.deepEqual(parts.filter((p) => p.hit).map((p) => p.text), ['Foo', 'foo']);
    assert.equal(parts.map((p) => p.text).join(''), 'Foo bar foo');
});


// bookmarks
test('the index keeps each note\'s bookmarks (name and ID), not as body text', () => {
  const t = indexTexts('Intro text <a id="BM-1000" data-bm-label="Budget plan"></a>\n\n```\n<a id="BM-9" data-bm-label="In code"></a>\n```');
  assert.deepEqual(t.bookmarks, [{ id: 'BM-1000', label: 'Budget plan' }]);
  assert.ok(!t.text.includes('Budget plan'));
});
test('bookmark names rank between ID and caption; the order of the other kinds is unchanged', () => {
  const recs = [
    rec({ id: 'NT-10', title: 'Budget review', updated: '2026-01-01' }),
    rec({ id: 'NT-11', title: 'Plain', text: 'budget in the text', updated: '2026-01-09' }),
    rec({ id: 'NT-12', title: 'Trip', bookmarks: [{ id: 'BM-1', label: 'Budget' }], updated: '2026-01-02' }),
    rec({ id: 'NT-13', title: 'Shots', captions: ['budget chart'], text: 'budget again', updated: '2026-01-08' }),
    rec({ id: 'NT-14', title: 'Old record', updated: '2026-01-10' }), // saved before bookmarks were indexed: no `bookmarks`
  ];
  assert.deepEqual(searchNotes(recs, 'budget').map((x) => x.rec.id), ['NT-10', 'NT-12', 'NT-13', 'NT-11']);
  const trip = searchNotes(recs, 'budget').find((x) => x.rec.id === 'NT-12')!;
  assert.deepEqual(trip.hit.kinds, ['bookmark']);
  assert.deepEqual(trip.hit.bookmarks, [{ id: 'BM-1', label: 'Budget' }]);
  // a title match still beats ID + body, as before
  const before = [rec({ id: 'NT-20', title: 'zeta', updated: '2026-01-01' }), rec({ id: 'NT-21', title: 'x', text: 'zeta', updated: '2026-01-05' })];
  assert.deepEqual(searchNotes(before, 'zeta').map((x) => x.rec.id), ['NT-20', 'NT-21']);
});
test('bookmarks are found by ID too, every word must be somewhere, and full matches are listed first', () => {
  const r = rec({ id: 'NT-30', title: 'Travel', bookmarks: [{ id: 'BM-1012', label: 'Day 1' }, { id: 'BM-1018', label: 'Budget day' }, { id: 'BM-1020', label: 'Budget' }] });
  assert.deepEqual(searchNotes([r], 'bm-1012')[0]!.hit.bookmarks.map((b) => b.id), ['BM-1012']);
  assert.deepEqual(searchNotes([r], 'budget day')[0]!.hit.bookmarks.map((b) => b.id), ['BM-1018', 'BM-1012', 'BM-1020']);
  assert.ok(searchNotes([r], 'travel budget')[0]!.hit.kinds.includes('bookmark'), 'one word in the title, one in a bookmark');
  assert.deepEqual(searchNotes([r], 'budget nowhere'), []);
  assert.deepEqual(searchNotes([rec({ id: 'NT-31' })], 'budget'), [], 'a record without bookmarks is fine');
});
test('previews and search text leave bookmark markers out', () => {
  const body = '<a id="BM-1000" data-bm-label="Intro"></a>Welcome to the plan.\n\nBudget | <a id="BM-1001" data-bm-label="Cell \\| one"></a> table';
  for (const t of [indexTexts(body).text, bodyTextOf(body)]) {
    assert.ok(!/BM-100|data-bm|<a /.test(t), t);
    assert.ok(t.includes('Welcome to the plan.'));
  }
});

// search filters
import { NO_FILTERS, ageParts, applyFilters, daysFrom, differs, mbFrom, narrows, sizeParts, uncountedText } from '../src/shared/search-filters';
import { searchNotes as sn } from '../src/shared/search';
{
  const DAY = 86_400_000;
  const now = Date.parse('2026-06-30T12:00:00Z');
  const iso = (daysAgo: number) => new Date(now - daysAgo * DAY).toISOString();
  const MBv = 1024 * 1024;
  const recs: SearchRecord[] = [
    rec({ id: 'NT-1', title: 'Alpha plan', folder: 'A', text: 'budget', updated: iso(1), starred: true, textBytes: 1000, mediaBytes: 0 }),
    rec({ id: 'NT-2', title: 'Beta', folder: 'A/Sub', text: 'budget alpha', updated: iso(20), textBytes: 1000, mediaBytes: 5 * MBv }),
    rec({ id: 'NT-3', title: 'Gamma', folder: 'B', text: 'budget', updated: iso(400), textBytes: 1000 }),
    rec({ id: 'NT-4', title: 'Delta budget', folder: 'B', text: 'x', updated: iso(2), textBytes: 1000, mediaBytes: 200 * MBv, captions: ['budget scan'] }),
  ];
  const run = (over: Partial<typeof NO_FILTERS>) => {
    const r = applyFilters(sn(recs, 'budget'), { ...NO_FILTERS, ...over }, now);
    return { ids: r.results.map((x) => x.rec.id).sort(), uncounted: r.uncounted };
  };
  test('filters: nothing set keeps every result', () => {
    assert.deepEqual(run({}).ids, ['NT-1', 'NT-2', 'NT-3', 'NT-4']);
  });
  test('filters: starred, changed in the last N days, found in', () => {
    assert.deepEqual(run({ starred: true }).ids, ['NT-1']);
    assert.deepEqual(run({ changedDays: 7 }).ids, ['NT-1', 'NT-4']);
    assert.deepEqual(run({ changedDays: 365 }).ids, ['NT-1', 'NT-2', 'NT-4']);
    assert.deepEqual(run({ foundIn: 'title' }).ids, ['NT-4']);
    assert.deepEqual(run({ foundIn: 'caption' }).ids, ['NT-4']);
    assert.deepEqual(run({ foundIn: 'body' }).ids, ['NT-1', 'NT-2', 'NT-3']);
  });
  test('filters: files and size use counted notes; notes not counted yet are reported, not guessed', () => {
    assert.deepEqual(run({ hasFiles: true }), { ids: ['NT-2', 'NT-4'], uncounted: 1 });
    assert.deepEqual(run({ biggerMb: 10 }), { ids: ['NT-4'], uncounted: 1 });
    assert.deepEqual(run({ biggerMb: 1, hasFiles: true, starred: false }).ids, ['NT-2', 'NT-4']);
    assert.match(uncountedText(2), /2 notes are not counted yet/);
    assert.equal(uncountedText(0), '');
  });
  test('filters: a custom size is a number and KB or MB', () => {
    assert.equal(mbFrom(512, 'KB'), 0.5);
    assert.equal(mbFrom(2.5, 'MB'), 2.5);
    assert.equal(mbFrom(0, 'MB'), 0);
    assert.equal(mbFrom(-3, 'KB'), 0);
    assert.equal(mbFrom(NaN, 'MB'), 0);
    assert.deepEqual(sizeParts(0.1), { n: '102.4', unit: 'KB' });
    assert.deepEqual(sizeParts(10), { n: '10', unit: 'MB' });
    assert.deepEqual(sizeParts(0), { n: '', unit: 'MB' });
    assert.deepEqual(sizeParts(mbFrom(300, 'KB')), { n: '300', unit: 'KB' });
  });
  test('filters: a custom time is a number and days, weeks, months or years', () => {
    assert.equal(daysFrom(3, 'days'), 3);
    assert.equal(daysFrom(2, 'weeks'), 14);
    assert.equal(daysFrom(2, 'months'), 60);
    assert.equal(daysFrom(1, 'years'), 365);
    assert.equal(daysFrom(0, 'days'), 0);
    assert.equal(daysFrom(-1, 'weeks'), 0);
    assert.equal(daysFrom(NaN, 'days'), 0);
    assert.deepEqual(ageParts(0), { n: '', unit: 'days' });
    assert.deepEqual(ageParts(730), { n: '2', unit: 'years' });
    assert.deepEqual(ageParts(60), { n: '2', unit: 'months' });
    assert.deepEqual(ageParts(14), { n: '2', unit: 'weeks' });
    assert.deepEqual(ageParts(10), { n: '10', unit: 'days' });
  });
  test('filters: narrows / differs ignore Where only for narrows', () => {
    assert.equal(narrows(NO_FILTERS), false);
    assert.equal(narrows({ ...NO_FILTERS, where: 'all' }), false);
    assert.equal(differs({ ...NO_FILTERS, where: 'all' }), true);
    assert.equal(narrows({ ...NO_FILTERS, starred: true }), true);
  });
}

// note templates
import { DEFAULT_TEMPLATES, dayText, templateTitle, sanitizeTemplates, MAX_TEMPLATES } from '../src/shared/note-templates';
import { sanitizeSettings } from '../src/shared/settings';
test('templates: defaults, dated titles, no slashes', () => {
  assert.equal(dayText(new Date(2026, 11, 5)), '2026-12-05');
  assert.deepEqual(DEFAULT_TEMPLATES.map((t) => t.id), ['meeting', 'daily', 'checklist']);
  assert.equal(templateTitle(DEFAULT_TEMPLATES[0]!, '2026-12-05'), 'Meeting 2026-12-05');
  assert.equal(templateTitle({ title: 'a/b {DATE}\\c' }, 'D'), 'a-b D-c');
  assert.match(DEFAULT_TEMPLATES[1]!.body, /## Plan for today/);
  assert.match(DEFAULT_TEMPLATES[2]!.body, /^- \[ \] /);
});
test('templates: sanitizing keeps good ones, drops bad ones, caps the list', () => {
  assert.deepEqual(sanitizeTemplates(undefined).map((t) => t.id), ['meeting', 'daily', 'checklist']);
  assert.deepEqual(sanitizeTemplates([]), [], 'an empty list stays empty');
  const out = sanitizeTemplates([{ id: 'a', label: ' One ', title: 't', body: 'b' }, { id: 'a', label: 'Dup' }, { id: 'b', label: '' }, 5, { id: 'c', label: 'Three', title: 3, body: null }]);
  assert.deepEqual(out, [{ id: 'a', label: 'One', title: 't', body: 'b' }, { id: 'c', label: 'Three', title: '', body: '' }]);
  const many = Array.from({ length: 50 }, (_, i) => ({ id: `i${i}`, label: `L${i}` }));
  assert.equal(sanitizeTemplates(many).length, MAX_TEMPLATES);
  const st = sanitizeSettings({ templatesOn: false, templates: [{ id: 'x', label: 'X' }] });
  assert.equal(st.templatesOn, false);
  assert.equal(st.templates[0]!.label, 'X');
  assert.equal(sanitizeSettings({}).templatesOn, true);
});

import { sanitizeSettings as sanitizeForReading } from '../src/shared/settings';
test('reading: the line and the time-left label are separate; an old single switch covers both', () => {
  assert.deepEqual([sanitizeForReading({}).readingProgress, sanitizeForReading({}).readingTimeLeft], [true, true]);
  const old = sanitizeForReading({ readingProgress: false });
  assert.deepEqual([old.readingProgress, old.readingTimeLeft], [false, false]);
  const split = sanitizeForReading({ readingProgress: false, readingTimeLeft: true });
  assert.deepEqual([split.readingProgress, split.readingTimeLeft], [false, true]);
});

test('findTerms: one phrase by default, every word with Each word', () => {
  assert.deepEqual(findTerms('  account   assignment ', false), ['account assignment']);
  assert.deepEqual(findTerms('account assignment', true), ['account', 'assignment']);
  assert.deepEqual(findTerms('Art art ART', true), ['Art'], 'the same word in other capitals is one word');
  assert.deepEqual(findTerms('Art art ART', true, true), ['Art', 'art', 'ART'], 'with Match case they differ');
  assert.deepEqual(findTerms('   ', false), []);
  assert.deepEqual(findTerms('', true), []);
});

test('termRanges: a phrase matches across any run of spaces; Match case and Whole words narrow it', () => {
  const text = 'Account assignment, accounting assignment, the account   assignments, ACCOUNT ASSIGNMENT';
  const off = { matchCase: false, wholeWords: false };
  const hits = (terms: string[], o = off) => termRanges(text, terms, o).map(([a, b]) => text.slice(a, b));
  assert.deepEqual(hits(['account assignment']), ['Account assignment', 'account   assignment', 'ACCOUNT ASSIGNMENT'], 'spaces are flexible; "accounting assignment" is not the phrase');
  assert.deepEqual(hits(['account assignment'], { matchCase: false, wholeWords: true }), ['Account assignment', 'ACCOUNT ASSIGNMENT'], 'not inside "assignments"');
  assert.deepEqual(hits(['account assignment'], { matchCase: true, wholeWords: false }), ['account   assignment']);
  assert.deepEqual(hits(['account assignment'], { matchCase: true, wholeWords: true }), []);
  assert.deepEqual(hits(['art']), []);
  assert.deepEqual(termRanges('art, particle (art) Party-art', ['art'], { matchCase: false, wholeWords: true }).length, 3, 'punctuation and hyphens end a word');
  assert.deepEqual(termRanges('particle party', ['art'], off).length, 2, 'without Whole words it matches inside words');
  assert.deepEqual(termRanges('a.b (a+b)', ['a.b', '(a+b)'], off).map(([a, b]) => [a, b]), [[0, 3], [4, 9]], 'regex characters are plain text');
  assert.deepEqual(termRanges('Straße', ['straße'], off).length, 1);
  assert.deepEqual(termRanges('naïve café', ['café'], { matchCase: false, wholeWords: true }).length, 1, 'letters with accents count as letters');
});

test('searchNotes with the toggles: a phrase must sit in one place; Each word, Match case and Whole words change it', () => {
  const notes = [
    rec({ id: 'NT-1', title: 'Posting rules', text: 'Check the account assignment first' }),
    rec({ id: 'NT-2', title: 'Other', text: 'The assignment of every account is final' }),
    rec({ id: 'NT-3', title: 'Accounts', text: 'assignment sheet', captions: ['account'] }),
    rec({ id: 'NT-4', title: 'Large', text: 'Account Assignments and the Particle' }),
  ];
  const off = { matchCase: false, wholeWords: false, eachWord: false };
  const ids = (q: string, o = off) => searchNotes(notes, q, '', o).map((x) => x.rec.id).sort();
  assert.deepEqual(ids('account assignment'), ['NT-1', 'NT-4'], 'the phrase: not two words in different places');
  assert.deepEqual(ids('account assignment', { ...off, eachWord: true }), ['NT-1', 'NT-2', 'NT-3', 'NT-4'], 'Each word: all the words, anywhere in the note');
  assert.deepEqual(ids('account assignment', { ...off, wholeWords: true }), ['NT-1'], 'Whole words: "Assignments" is a longer word');
  assert.deepEqual(ids('Account Assignment', { ...off, matchCase: true }), ['NT-4']);
  assert.deepEqual(ids('art'), ['NT-4'], 'it is inside "Particle"');
  assert.deepEqual(ids('art', { ...off, wholeWords: true }), []);
  const hit = searchNotes(notes, 'account assignment', '', off).find((x) => x.rec.id === 'NT-1')!.hit;
  assert.ok(hit.kinds.includes('body') && hit.bodyExcerpt.includes('account assignment'));
  // old callers (no toggles) keep the word-by-word search
  assert.deepEqual(searchNotes(notes, 'account assignment').map((x) => x.rec.id).sort(), ['NT-1', 'NT-2', 'NT-3', 'NT-4']);
  // bold parts follow the same rules
  const parts = highlightParts('Account assignment, accounting assignment', ['account assignment'], { matchCase: false, wholeWords: false });
  assert.deepEqual(parts.filter((p) => p.hit).map((p) => p.text), ['Account assignment']);
});
