import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_SETTINGS, DEFAULT_SHORTCUTS, normalizeShortcut, sanitizeSettings } from '../src/shared/settings';

test('Shift+/ (the ? key) is reserved for the shortcuts sheet', () => {
  const s = sanitizeSettings({ shortcuts: { toc: 'Shift+/' } });
  assert.equal(s.shortcuts.toc, DEFAULT_SHORTCUTS.toc);
});

test('shortcuts are normalised and bare keys are refused', () => {
  assert.equal(normalizeShortcut('ctrl+shift+l'), 'Mod+Shift+L');
  assert.equal(normalizeShortcut('Cmd+\\'), 'Mod+\\');
  assert.equal(normalizeShortcut('Shift+Alt+ctrl+k'), 'Mod+Alt+Shift+K');
  assert.equal(normalizeShortcut('F5'), 'F5');
  assert.equal(normalizeShortcut('L'), null);
  assert.equal(normalizeShortcut('Shift+L'), 'Shift+L'); // Shift alone is allowed (it never runs while typing in a field)
  assert.equal(normalizeShortcut('Shift+F'), 'Shift+F');
  assert.equal(normalizeShortcut('Mod+Enter'), null);
  assert.equal(normalizeShortcut('Hyper+L'), null);
  assert.equal(normalizeShortcut(42), null);
});

test('stored shortcuts: invalid and reserved values fall back, duplicates are dropped, empty means none', () => {
  const s = sanitizeSettings({ shortcuts: { save: 'Mod+B', focus: 'nonsense', toggleMode: 'Mod+Shift+K', newNote: 'Mod+Shift+K', toc: '' } });
  assert.equal(s.shortcuts.save, DEFAULT_SHORTCUTS.save, 'reserved -> default');
  assert.equal(s.shortcuts.focus, DEFAULT_SHORTCUTS.focus, 'invalid -> default');
  assert.equal(s.shortcuts.toggleMode, 'Mod+Shift+K');
  assert.equal(s.shortcuts.newNote, '', 'second use of the same key is dropped');
  assert.equal(s.shortcuts.toc, '');
  assert.deepEqual(sanitizeSettings(undefined), DEFAULT_SETTINGS);
});

test('layout values are validated', () => {
  const s = sanitizeSettings({ sidebarWidth: 'huge', listDensity: 'compact', showStatusBar: 'no', backlinksOpen: false });
  assert.equal(s.sidebarWidth, 'standard');
  assert.equal(s.listDensity, 'compact');
  assert.equal(s.showStatusBar, true);
  assert.equal(s.backlinksOpen, false);
});

test('file size settings: any whole number of MB is kept, anything else falls back to the default', () => {
  assert.equal(DEFAULT_SETTINGS.singleFileMb, 95);
  assert.equal(DEFAULT_SETTINGS.partSizeMb, 50);
  const s = sanitizeSettings({ singleFileMb: 300, partSizeMb: 7 });
  assert.equal(s.singleFileMb, 300);
  assert.equal(s.partSizeMb, 7);
  for (const bad of [0, -5, 1.5, '50', null, 99999999]) {
    assert.equal(sanitizeSettings({ singleFileMb: bad, partSizeMb: bad }).singleFileMb, 95);
    assert.equal(sanitizeSettings({ singleFileMb: bad, partSizeMb: bad }).partSizeMb, 50);
  }
});

test('page widths: Comfortable is the default, Focus mode defaults to Wide, bad values fall back', () => {
  assert.equal(DEFAULT_SETTINGS.editorWidth, 'standard');
  assert.equal(DEFAULT_SETTINGS.focusWidth, 'wide');
  const s = sanitizeSettings({ editorWidth: 'narrow', focusWidth: 'full' });
  assert.equal(s.editorWidth, 'narrow');
  assert.equal(s.focusWidth, 'full');
  assert.equal(sanitizeSettings({ focusWidth: 'huge' }).focusWidth, 'wide');
});

test('recent days: 7 by default, any whole number of days from 1 to 365, bad values fall back', () => {
  assert.equal(DEFAULT_SETTINGS.recentDays, 14);
  assert.equal(sanitizeSettings({ recentDays: 45 }).recentDays, 45);
  for (const bad of [0, -1, 366, 2.5, '7', null]) assert.equal(sanitizeSettings({ recentDays: bad }).recentDays, 14);
  // browser cache: opened 14 days, saved 7 days, 300 MB (custom up to 999999)
  assert.deepEqual([DEFAULT_SETTINGS.cacheOpenedDays, DEFAULT_SETTINGS.cacheSavedDays, DEFAULT_SETTINGS.cacheMaxMb], [14, 7, 300]);
  assert.equal(sanitizeSettings({ cacheMaxMb: 999999 }).cacheMaxMb, 999999);
  for (const bad of [0, 1_000_000, 2.5, '300', null]) assert.equal(sanitizeSettings({ cacheMaxMb: bad }).cacheMaxMb, 300);
  // the biggest picture the cache keeps: 25 MB by default, any whole number from 1 to 100
  assert.equal(DEFAULT_SETTINGS.cachePictureMb, 25);
  assert.equal(sanitizeSettings({ cachePictureMb: 100 }).cachePictureMb, 100);
  assert.equal(sanitizeSettings({ cachePictureMb: 1 }).cachePictureMb, 1);
  for (const bad of [0, 101, 2.5, '25', null]) assert.equal(sanitizeSettings({ cachePictureMb: bad }).cachePictureMb, 25);
  assert.equal(sanitizeSettings({ cacheOpenedDays: 30, cacheSavedDays: 3 }).cacheOpenedDays, 30);
  assert.equal(sanitizeSettings({ cacheSavedDays: 366 }).cacheSavedDays, 7);
});

test('PDF export defaults: details off, page numbers on, bad values fall back', () => {
  const d = DEFAULT_SETTINGS;
  assert.deepEqual([d.pdfAsk, d.pdfId, d.pdfPath, d.pdfCreated, d.pdfUpdated, d.pdfExported, d.pdfFileId, d.pdfPageNumbers], [true, false, false, false, false, false, false, true]);
  const s = sanitizeSettings({ pdfId: true, pdfPageNumbers: 'yes', pdfAsk: false });
  assert.equal(s.pdfId, true);
  assert.equal(s.pdfAsk, false);
  assert.equal(s.pdfPageNumbers, true);
});

test('custom line spacing is kept only between 0.5 and 5', () => {
  assert.equal(sanitizeSettings({ editorLeading: 'custom', editorLeadingCustom: 1.083 }).editorLeadingCustom, 1.08);
  assert.equal(sanitizeSettings({ editorLeadingCustom: 9 }).editorLeadingCustom, 1.15);
  assert.equal(sanitizeSettings({ editorLeadingCustom: 'x' }).editorLeadingCustom, 1.15);
  assert.equal(sanitizeSettings({ editorLeading: 'custom' }).editorLeading, 'custom');
});

test('embed sites: YouTube by default; typed sites and links become plain host names; nothing unsafe passes', async () => {
  const { normalizeSite, sanitizeSites, siteAllowed, frameSources } = await import('../src/shared/embed');
  assert.deepEqual(DEFAULT_SETTINGS.embedSites, ['youtube.com']);
  assert.deepEqual(sanitizeSettings({}).embedSites, ['youtube.com'], 'missing: the default');
  assert.deepEqual(sanitizeSettings({ embedSites: [] }).embedSites, [], 'an emptied list stays empty');
  assert.equal(normalizeSite('cloudsilo.tarkle.tech'), 'cloudsilo.tarkle.tech');
  assert.equal(normalizeSite('  https://www.YouTube.com/watch?v=abc '), 'www.youtube.com');
  assert.equal(normalizeSite('*.vimeo.com'), 'vimeo.com');
  assert.equal(normalizeSite('example.com.'), 'example.com');
  for (const bad of ['', 'localhost', 'youtube', "evil.com; script-src *", 'a b.com', '*', 'https://', 'javascript:alert(1)', 'ftp://x.com', 'x.com,y.com', "x.com'", 'data:text/html,hi', 42, null]) {
    assert.equal(normalizeSite(bad), null, `refused: ${String(bad)}`);
  }
  assert.deepEqual(sanitizeSites(['YouTube.com', 'youtube.com', 'bad site', 'cloudsilo.tarkle.tech']), ['youtube.com', 'cloudsilo.tarkle.tech']);
  assert.equal(sanitizeSites(Array.from({ length: 80 }, (_, i) => `s${i}.com`)).length, 50);
  assert.ok(siteAllowed('www.youtube.com', ['youtube.com']));
  assert.ok(siteAllowed('youtube.com', ['youtube.com']));
  assert.ok(!siteAllowed('notyoutube.com', ['youtube.com']), 'a look-alike name is not a sub-site');
  assert.ok(!siteAllowed('youtube.com.evil.net', ['youtube.com']));
  assert.equal(frameSources(['youtube.com', 'bad;site']), 'https://youtube.com https://*.youtube.com');
  assert.equal(frameSources([]), '');
});

test('voice recording quality: Voice – standard by default, any of the five choices kept, anything else falls back', async () => {
  const { REC_PRESETS, REC_QUALITIES, mbPerHour, secondsFor, durationText } = await import('../src/shared/recording');
  assert.equal(DEFAULT_SETTINGS.recordQuality, 'voice');
  for (const q of REC_QUALITIES) assert.equal(sanitizeSettings({ recordQuality: q }).recordQuality, q);
  assert.equal(sanitizeSettings({ recordQuality: 'studio' }).recordQuality, 'voice');
  assert.equal(REC_PRESETS.voice.kbps, 48);
  assert.equal(mbPerHour('voice'), 21);
  assert.equal(durationText(secondsFor('voice', 95 * 1024 * 1024)), '4 h 36 min');
  assert.equal(durationText(secondsFor('raw', 95 * 1024 * 1024)), '1 h 9 min');
  assert.equal(DEFAULT_SETTINGS.shortcuts.record, '', 'the recorder has no shortcut until you give it one');
  assert.equal(sanitizeSettings({ shortcuts: { record: 'Alt+R' } }).shortcuts.record, 'Alt+R');
});

test('voice typing: longest take is 5 minutes by default and only whole numbers from 1 to 30 are kept; it has a shortcut slot, empty by default', () => {
  assert.equal(DEFAULT_SETTINGS.voiceTypeMinutes, 5);
  for (const ok of [1, 12, 30]) assert.equal(sanitizeSettings({ voiceTypeMinutes: ok }).voiceTypeMinutes, ok);
  for (const bad of [0, 31, 4.5, -3, '10', null, NaN]) assert.equal(sanitizeSettings({ voiceTypeMinutes: bad }).voiceTypeMinutes, 5, String(bad));
  assert.equal(DEFAULT_SETTINGS.shortcuts.voiceType, '');
  assert.equal(sanitizeSettings({ shortcuts: { voiceType: 'Alt+V' } }).shortcuts.voiceType, 'Alt+V');
});

test('keep a copy while recording is off by default; Open Settings has Ctrl+Shift+S by default', () => {
  assert.equal(DEFAULT_SETTINGS.recordBackup, false);
  assert.equal(sanitizeSettings({ recordBackup: true }).recordBackup, true);
  assert.equal(sanitizeSettings({ recordBackup: 'yes' }).recordBackup, false);
  assert.equal(DEFAULT_SETTINGS.shortcuts.settings, 'Mod+Shift+S');
  assert.equal(sanitizeSettings({ shortcuts: { settings: '' } }).shortcuts.settings, '', 'it can be cleared');
});

test('how deep sections may be nested: 5 by default, 1 to 10 whole numbers, anything else falls back', () => {
  assert.equal(DEFAULT_SETTINGS.sectionMaxDepth, 5);
  assert.equal(sanitizeSettings({ sectionMaxDepth: 1 }).sectionMaxDepth, 1);
  assert.equal(sanitizeSettings({ sectionMaxDepth: 10 }).sectionMaxDepth, 10);
  for (const bad of [0, 11, 2.5, -3, '4', null, NaN]) assert.equal(sanitizeSettings({ sectionMaxDepth: bad }).sectionMaxDepth, 5, String(bad));
});

test('AI tools: longest text is 3,000 words by default and only whole numbers from 500 to 20,000 are kept', () => {
  assert.equal(DEFAULT_SETTINGS.aiMaxWords, 3000);
  assert.equal(DEFAULT_SETTINGS.aiModel, '@cf/google/gemma-4-26b-a4b-it');
  assert.equal(sanitizeSettings({ aiModel: '@cf/google/gemma-4-26b-a4b-it' }).aiModel, '@cf/google/gemma-4-26b-a4b-it');
  assert.equal(sanitizeSettings({ aiModel: '@cf/meta/llama-3.1-8b-instruct-fp8-fast' }).aiModel, '@cf/meta/llama-3.1-8b-instruct-fp8-fast');
  assert.equal(sanitizeSettings({ aiModel: '@cf/zai-org/glm-4.7-flash' }).aiModel, DEFAULT_SETTINGS.aiModel, 'a model that is no longer offered falls back to the default');
  for (const bad of ['@cf/evil/model', '', 5, null]) assert.equal(sanitizeSettings({ aiModel: bad }).aiModel, DEFAULT_SETTINGS.aiModel, String(bad));
  for (const ok of [500, 1000, 7777, 20000]) assert.equal(sanitizeSettings({ aiMaxWords: ok }).aiMaxWords, ok);
  for (const bad of [0, 499, 20001, 600.5, -3, '5000', null, NaN]) assert.equal(sanitizeSettings({ aiMaxWords: bad }).aiMaxWords, 3000, String(bad));
});

test('search options setting: reset unless "remember" is chosen', () => {
  assert.equal(DEFAULT_SETTINGS.searchOptions, 'reset');
  assert.equal(sanitizeSettings({ searchOptions: 'remember' }).searchOptions, 'remember');
  assert.equal(sanitizeSettings({ searchOptions: 'always' }).searchOptions, 'reset');
  assert.equal(sanitizeSettings({}).searchOptions, 'reset');
});
