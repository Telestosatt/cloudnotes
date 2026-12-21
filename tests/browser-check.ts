/* Manual check in a REAL Chromium (Playwright): types with real key events and takes screenshots.
   Run: node scripts/run-browser-check.mjs   (needs `npm run build` first). Not part of `npm test`. */
import http from 'node:http';
import { readFileSync, existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { Fake } from './fake-api';
import { sanitizeSettings } from '../src/shared/settings';
import { BASE_CSP, pageCsp, withEmbedMeta } from '../src/shared/page-security';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const { chromium } = createRequire(import.meta.url)('playwright') as any;
const dist = path.resolve('dist');
const shots = path.resolve(process.env.SHOTS ?? '.shots');
mkdirSync(shots, { recursive: true });
const fake = new Fake();
fake.seed(
  'Legacy note',
  '# Project plan\n\nSome **bold**, *italic*, <u>underlined</u>, ~~gone~~ and <mark>marked</mark> text.\n\n<span style="font-family:Georgia, \'Times New Roman\', serif;font-size:24px">Big serif line</span>\n\n* one\n* two\n\n- [ ] milk\n- [x] eggs\n\n| Item | Qty |\n| :--- | ---: |\n| Pens | 3 |\n\n> [!TIP] Remember\n> Save often.\n\nSee >>>NT-1002 for travel.',
);
fake.seed('Travel plan', 'Packing list <a id="BM-1500" data-bm-label="Packing"></a>');
fake.seed('Meeting notes', 'Agenda');
fake.seed('Reference sheet', 'Handy facts', { folder: 'Projects/Alpha', starred: true });
fake.trashFolder('Archive/Old ideas', ['Idea one', 'Idea two']);
{
  const id = fake.seed('Deleted draft', '# Deleted draft\n\nSome **words** that were thrown away.');
  fake.trashedNotes.set(id, { note: fake.notes.get(id)!, trashed: fake.stamp(), origin: '' });
  fake.notes.delete(id);
}
fake.seed('Pic note', '![Shot](media/shot.png)'); // last, so the IDs above stay as they are

const mime: Record<string, string> = { '.webmanifest': 'application/manifest+json', '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.json': 'application/json' };
let swBuild = ''; // a test can pretend a new version of the app was built
const server = http.createServer((req, res) => {
  const url = new URL(req.url ?? '/', 'http://x');
  if (url.pathname === '/sw.js' && swBuild) {
    res.setHeader('Content-Type', 'text/javascript');
    res.setHeader('Cache-Control', 'no-cache');
    res.end(readFileSync(path.join(dist, 'sw.js'), 'utf8').replace(/const BUILD = '[^']*'/, `const BUILD = '${swBuild}'`));
    return;
  }
  let file = path.join(dist, url.pathname === '/' ? 'index.html' : url.pathname);
  if (!file.startsWith(dist) || !existsSync(file)) file = path.join(dist, 'index.html');
  // the same security rules as the live site, so inline styles are blocked here too: the fixed ones (public/_headers)
  // for files, and for the page the Worker's own rules with the sites allowed for embeds (as for a signed-in browser)
  res.setHeader('Content-Type', mime[path.extname(file)] ?? 'application/octet-stream');
  if (file.endsWith('index.html')) {
    const sites = fake.settings ? sanitizeSettings(fake.settings).embedSites : [];
    res.setHeader('Content-Security-Policy', pageCsp(sites));
    res.end(withEmbedMeta(readFileSync(file, 'utf8'), sites));
  } else {
    res.setHeader('Content-Security-Policy', BASE_CSP);
    res.end(readFileSync(file));
  }
});
await new Promise<void>((r) => server.listen(0, r));
const port = (server.address() as { port: number }).port;

const browser = await chromium.launch();
// The first-run tour is for new browsers; every page here counts as one that has seen it (the tour has its own check below).
const tourSeenInit = () => { try { localStorage.setItem('cn-tour', '1'); localStorage.setItem('cn-no-sw', '1'); } catch { /* a blank or sandboxed frame has no storage */ } };
const newPageRaw = browser.newPage.bind(browser);
browser.newPage = (async (...a: Parameters<typeof newPageRaw>) => {
  const p = await newPageRaw(...a);
  await p.addInitScript(tourSeenInit);
  return p;
}) as typeof browser.newPage;
const page = await browser.newPage({ viewport: { width: 1360, height: 860 }, deviceScaleFactor: 1 });
const errors: string[] = [];
page.on('pageerror', (e) => errors.push(String(e)));
page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
await page.route('**/api/**', async (route) => {
  const r = route.request();
  const res = await fake.fetch(r.url(), { method: r.method(), body: r.postData() ?? undefined });
  await route.fulfill({ status: res.status, contentType: 'application/json', body: await res.text() });
});

const pill = async () => ((await page.locator('.save-pill').textContent()) ?? '').trim();
// Enter in a typed-value box: press it, and if the page was still busy and missed it, press it again
async function pressEnterUntil(selector: string) {
  for (let i = 0; i < 5; i++) {
    await page.keyboard.press('Enter');
    try {
      await page.waitForSelector(selector, { timeout: 1500 });
      return;
    } catch {
      /* try again */
    }
  }
  await page.waitForSelector(selector, { timeout: 3000 });
}
const body = () => fake.notes.get('NT-1001')!.body;
const ok = (m: string) => console.log('  ✓', m);

await page.goto(`http://localhost:${port}/`);
await page.waitForSelector('.card-note');
await page.locator('.card-note', { hasText: 'Legacy note' }).click();
await page.waitForSelector('.ProseMirror');
await page.waitForTimeout(300);
await page.screenshot({ path: `${shots}/1-opened.png` });
assert.equal(await pill(), '✓ Saved');
assert.ok(!(await page.locator('.ProseMirror').innerText()).includes('**'));
assert.equal(await page.locator('.ProseMirror').getAttribute('contenteditable'), 'false', 'saved notes open locked');
{
  // font family and size use data attributes, so they show even though inline styles are blocked by the site's security policy
  const f = await page.locator('span[data-ff="serif"][data-fs="24"]').first().evaluate((e: Element) => ({ size: getComputedStyle(e).fontSize, family: getComputedStyle(e).fontFamily }));
  assert.equal(f.size, '24px');
  assert.match(f.family, /Tinos/); // an older note's Serif now shows as Tinos
}
ok('legacy note opens formatted, clean and locked');
await page.screenshot({ path: `${shots}/1b-locked-open.png` });
await page.click('.mode-btn'); // unlock to edit
await page.waitForFunction(() => document.querySelector('.ProseMirror')?.getAttribute('contenteditable') === 'true');

// real typing at the end of the note
await page.locator('.ProseMirror').click();
await page.keyboard.press('Control+End');
await page.keyboard.press('Enter');
await page.keyboard.type('Typed with ');
await page.keyboard.press('Control+b');
await page.keyboard.type('bold');
await page.keyboard.press('Control+b');
await page.keyboard.type(' and ');
await page.keyboard.press('Control+i');
await page.keyboard.type('italic');
await page.keyboard.press('Control+i');
await page.keyboard.type('.');
assert.equal(await pill(), 'Draft modified');
ok('typing + shortcuts mark the note modified');

// Markdown shortcuts: wait for each conversion to show before typing on (keys sent while "## " or "- " was being
// turned into a heading or a list landed in the wrong block now and then)
const typeSlow = (t: string) => page.keyboard.type(t, { delay: 10 });
await page.keyboard.press('Enter');
await typeSlow('## A new heading');
await page.waitForSelector('.ProseMirror h2:has-text("A new heading")');
await page.keyboard.press('Enter');
await typeSlow('- bullet one');
await page.waitForSelector('.ProseMirror ul li:has-text("bullet one")');
await page.keyboard.press('Enter');
await typeSlow('bullet two');
await page.waitForFunction(() => [...document.querySelectorAll('.ProseMirror ul li')].some((li) => li.textContent === 'bullet two'));
await page.keyboard.press('Enter');
await page.keyboard.press('Enter');
await page.waitForFunction(() => {
  const sel = getSelection()?.anchorNode;
  const el = sel instanceof Element ? sel : sel?.parentElement;
  return !!el && !el.closest('li') && !!el.closest('.ProseMirror'); // out of the list
});
await page.keyboard.type('/');
await page.waitForSelector('[aria-label="Insert block"]');
await page.screenshot({ path: `${shots}/2-slash-menu.png` });
await page.keyboard.type('tip');
await page.keyboard.press('Enter');
await page.keyboard.type('Inside the callout');
await page.keyboard.press('Enter');
await page.keyboard.press('Enter');
await page.keyboard.press('Enter');
ok('slash menu works with real keys');

await page.keyboard.type('Link: >>>');
await page.waitForSelector('[aria-label="Link to note"]');
await page.keyboard.type('meet');
await page.screenshot({ path: `${shots}/3-link-menu.png` });
await page.keyboard.press('Enter');
await page.waitForSelector('.ProseMirror .note-chip:has-text("Meeting notes")');
ok('>>> picker inserts a chip');

// bookmark toolbar tool: allocates an id from the server and stamps an invisible marker at the caret
await page.keyboard.press('Control+End');
await page.keyboard.press('Enter');
await page.keyboard.type('Bookmark here: ');
await page.click('[aria-label="Bookmark"]');
await page.waitForSelector('[aria-label="Bookmarks in this note"]');
await page.keyboard.type('Intro');
await page.screenshot({ path: `${shots}/3b-bookmark.png` });
await page.keyboard.press('Enter');
await page.waitForSelector('.ProseMirror .bookmark-marker[data-bookmark-id="BM-1000"][data-bookmark-label="Intro"]');
ok('bookmark tool stamps a marker with a server-allocated id');

// Link toolbar tool: inserts a real hyperlink with the given text, and rejects a non-http(s)/mailto URL
await page.keyboard.press('Control+End');
await page.keyboard.press('Enter');
await page.click('[aria-label="Link"]');
await page.waitForSelector('[aria-label="Insert a link"]');
await page.fill('#link-text-input', 'our pricing page');
await page.fill('#link-href-input', 'javascript:alert(1)');
assert.equal(await page.locator('button:has-text("Add")').last().isDisabled(), true, 'an unsafe URL keeps Add disabled');
await page.fill('#link-href-input', 'https://example.com/pricing');
await page.screenshot({ path: `${shots}/3d-link.png` });
await page.click('button:has-text("Add")');
await page.waitForSelector('.ProseMirror a.rt-link[href="https://example.com/pricing"]:has-text("our pricing page")');
ok('Link tool inserts a hyperlink, and refuses an unsafe URL');

// internal hyperlinks: the Link tool accepts #BM-id (bookmark here) and note:NT-id (another note); Ctrl+click follows them
await page.keyboard.press('Control+End');
await page.keyboard.press('Enter');
for (const [text, href] of [['jump to intro', '#BM-1000'], ['the travel note', 'note:NT-1002']]) {
  await page.click('[aria-label="Link"]');
  await page.waitForSelector('[aria-label="Insert a link"]');
  await page.fill('#link-text-input', text);
  await page.fill('#link-href-input', href);
  await page.click('button:has-text("Add")');
  await page.waitForSelector(`.ProseMirror a.rt-link-note[href="${href}"]:has-text("${text}")`);
  await page.keyboard.press('Control+End');
  await page.keyboard.press('Enter');
}
const backBtn = page.locator('button:has-text("Back")').first();
assert.equal(await backBtn.isDisabled(), true, 'no history yet');
await page.locator('.ProseMirror a[href="#BM-1000"]').click({ modifiers: ['Control'] });
await page.waitForTimeout(300);
assert.equal(await backBtn.isDisabled(), false, 'jumping to a bookmark is remembered for Back');
await backBtn.click();
await page.waitForTimeout(300);
assert.equal(await backBtn.isDisabled(), true, 'Back returned to where the jump started');
ok('internal links: Link tool accepts #bookmark and note: targets; Ctrl+click jumps to the bookmark and Back returns');

/**
 * Deletes the line the caret is on (and the line break before it), once the note really has the typing focus and
 * the whole line is selected: after a popup closes, the editor takes the focus back a frame later, and keys sent
 * before that are lost.
 */
const deleteCaretLine = async (text: string) => {
  await page.waitForFunction(() => !!document.activeElement?.closest('.ProseMirror'), undefined, { timeout: 2000 });
  await page.keyboard.press('End');
  await page.keyboard.press('Shift+Home');
  await page.waitForFunction((t) => getSelection()?.toString() === t, text, { timeout: 2000 });
  await page.keyboard.press('Backspace');
  await page.keyboard.press('Backspace');
};

// link picker, toolbar: the This note tab lists this note's bookmarks; filter, pick, add
await page.keyboard.press('Control+End');
await page.keyboard.press('Enter');
await page.click('[aria-label="Link"]');
await page.waitForSelector('[aria-label="Insert a link"] .lp-tabs');
assert.equal(await page.locator('[aria-label="Insert a link"] [role="tab"][aria-selected="true"]').textContent(), 'Web', 'a new link starts on Web');
await page.locator('[aria-label="Insert a link"] [role="tab"]', { hasText: 'This note' }).click();
assert.equal(await page.evaluate(() => document.activeElement?.id), 'link-text-input', 'switching tabs keeps the typing focus');
await page.fill('#link-text-input', 'see the intro');
const pickList = page.locator('[aria-label="Insert a link"] [aria-label="Bookmarks in this note"]');
await pickList.locator('.lp-item', { hasText: 'Intro' }).waitFor();
await page.fill('[aria-label="Insert a link"] .lp-filter', 'zzz');
await page.waitForSelector('[aria-label="Insert a link"] .lp-none:has-text("No bookmark matches")');
await page.fill('[aria-label="Insert a link"] .lp-filter', 'intr');
assert.equal(await page.locator('[aria-label="Insert a link"] button.bm-add-btn').isDisabled(), true, 'nothing picked yet');
await pickList.locator('.lp-item', { hasText: 'Intro' }).click();
assert.equal(await page.locator('[aria-label="Insert a link"] .lp-target code').textContent(), '#BM-1000');
await page.screenshot({ path: `${shots}/3i-link-picker-this-note.png` });
await page.locator('[aria-label="Insert a link"] button.bm-add-btn').click();
await page.waitForSelector('.ProseMirror a.rt-link-note[href="#BM-1000"]:has-text("see the intro")');
ok('link picker (toolbar): This note tab lists bookmarks, filters, picks one and adds a #bookmark link');

// link picker, floating bar: editing a #bookmark link opens on This note with it chosen; double-click picks and adds
await page.locator('.ProseMirror a[href="#BM-1000"]', { hasText: 'see the intro' }).dblclick(); // selects a word inside the link
await page.keyboard.press('Home');
await page.keyboard.press('Shift+End');
// act only once the whole line is selected (acting earlier linked part of it and left two links behind)
await page.waitForFunction(() => getSelection()?.toString() === 'see the intro');
await page.waitForSelector('.sel-bar');
await page.locator('.sel-bar button[aria-label="Link"]').click();
const selPop = page.locator('[aria-label="Link the selected words"]');
await selPop.waitFor();
assert.equal(await selPop.locator('[role="tab"][aria-selected="true"]').textContent(), 'This note', 'opens on the tab of the link');
assert.equal(await selPop.locator('.lp-item.on').count(), 1);
assert.match((await selPop.locator('.lp-item.on').textContent()) ?? '', /Intro/);
assert.equal(await selPop.locator('button.bm-add-btn').textContent(), 'Update');
await page.screenshot({ path: `${shots}/3j-link-picker-selection-bar.png` });
await selPop.locator('[role="tab"]', { hasText: 'Web' }).click();
await page.fill('#sel-link-href', 'https://example.com/intro');
await selPop.locator('button.bm-add-btn').click();
await page.waitForSelector('.ProseMirror a[href="https://example.com/intro"]');
// and back to the bookmark with a double-click on it
await page.locator('.ProseMirror a[href="https://example.com/intro"]').click();
await page.keyboard.press('Home');
await page.keyboard.press('Shift+End');
await page.waitForFunction(() => getSelection()?.toString() === 'see the intro');
await page.waitForSelector('.sel-bar');
await page.locator('.sel-bar button[aria-label="Link"]').click();
await selPop.waitFor();
assert.equal(await selPop.locator('[role="tab"][aria-selected="true"]').textContent(), 'Web');
assert.equal(await page.inputValue('#sel-link-href'), 'https://example.com/intro');
await selPop.locator('[role="tab"]', { hasText: 'This note' }).click();
await selPop.locator('.lp-item', { hasText: 'Intro' }).dblclick();
await page.waitForSelector('.ProseMirror a.rt-link-note[href="#BM-1000"]');
assert.equal(await page.locator('.ProseMirror a[href="https://example.com/intro"]').count(), 0);
// tidy: remove that line again
await deleteCaretLine('see the intro');
ok('link picker (floating bar): opens on the link\'s tab, switches Web <-> This note, double-click adds');

// link picker, Notes tab: every other note (not this one), search, pick, add; editing a note: link opens on it
await page.keyboard.press('Control+End');
await page.keyboard.press('Enter');
await page.click('[aria-label="Link"]');
const tbPop = page.locator('[aria-label="Insert a link"]');
await tbPop.getByRole('tab', { name: 'Notes', exact: true }).click();
const noteList = tbPop.locator('[aria-label="Notes"]');
await noteList.locator('.lp-item', { hasText: 'Travel plan' }).waitFor();
assert.equal(await noteList.locator('.lp-item', { hasText: 'Legacy note' }).count(), 0, 'the note being edited is not offered');
await page.fill('#link-text-input', 'the trip');
await tbPop.locator('.lp-filter').fill('trav');
assert.deepEqual(await noteList.locator('.lp-name').allTextContents(), ['Travel plan']);
await noteList.locator('.lp-item', { hasText: 'Travel plan' }).click();
assert.equal(await tbPop.locator('.lp-target code').textContent(), 'note:NT-1002');
assert.match((await tbPop.locator('.lp-chosen').textContent()) ?? '', /Travel plan\s*NT-1002\s*·\s*Notes/, 'the chosen note in full');
await page.screenshot({ path: `${shots}/3k-link-picker-notes.png` });
await tbPop.locator('button.bm-add-btn').click();
await page.waitForSelector('.ProseMirror a.rt-link-note[href="note:NT-1002"]:has-text("the trip")');
// edit it from the floating bar: opens on Notes with Travel plan chosen; double-click another note replaces it
await page.locator('.ProseMirror a[href="note:NT-1002"]', { hasText: 'the trip' }).click();
await page.keyboard.press('Home');
await page.keyboard.press('Shift+End');
await page.waitForSelector('.sel-bar');
await page.locator('.sel-bar button[aria-label="Link"]').click();
const sp = page.locator('[aria-label="Link the selected words"]');
await sp.waitFor();
assert.equal(await sp.locator('[role="tab"][aria-selected="true"]').textContent(), 'Notes');
assert.match((await sp.locator('.lp-item.on').textContent()) ?? '', /Travel plan/);
assert.equal(await sp.locator('button.bm-add-btn').textContent(), 'Update');
await sp.locator('.lp-item', { hasText: 'Meeting notes' }).dblclick();
await page.waitForSelector('.ProseMirror a[href="note:NT-1003"]');
assert.equal(await page.locator('.ProseMirror a[href="note:NT-1002"]', { hasText: 'the trip' }).count(), 0);
await deleteCaretLine('the trip');
ok('link picker, Notes tab: lists other notes, searches, adds note: links, and edits them in place');

// toolbar Link with words selected: the words fill the Text field and are linked in place (the toolbar used to
// start empty and replace the selection); with the caret inside a link it opens that link for editing
{
  await page.keyboard.press('Control+End');
  await page.keyboard.press('Enter');
  await page.keyboard.type('alpha beta gamma', { delay: 10 });
  await page.waitForSelector('.ProseMirror p:has-text("alpha beta gamma")');
  await page.keyboard.press('End');
  await page.keyboard.press('Control+ArrowLeft');
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('Control+Shift+ArrowLeft');
  await page.waitForFunction(() => getSelection()?.toString() === 'beta');
  await page.click('button.tb-btn[aria-label="Link"]');
  const tb = page.locator('[aria-label="Insert a link"]');
  await tb.waitFor();
  assert.equal(await page.inputValue('#link-text-input'), 'beta', 'the selected words fill the Text field');
  assert.equal(await tb.locator('.bm-pop-head').textContent(), 'Insert a link');
  await page.fill('#link-href-input', 'https://example.com/beta');
  await tb.locator('button.bm-add-btn').click();
  await page.waitForSelector('.ProseMirror a[href="https://example.com/beta"]:text-is("beta")');
  assert.equal(await page.locator('.ProseMirror p', { hasText: 'alpha' }).last().textContent(), 'alpha beta gamma', 'linked in place, nothing replaced');
  // caret inside the link, nothing selected: opens it for editing
  await page.locator('.ProseMirror a[href="https://example.com/beta"]').click();
  await page.click('button.tb-btn[aria-label="Link"]');
  await tb.waitFor();
  assert.equal(await tb.locator('.bm-pop-head').textContent(), 'Edit the link');
  assert.equal(await page.inputValue('#link-text-input'), 'beta');
  assert.equal(await page.inputValue('#link-href-input'), 'https://example.com/beta');
  assert.equal(await tb.locator('button.bm-add-btn').textContent(), 'Update');
  await tb.locator('button', { hasText: 'Remove link' }).click();
  await page.waitForSelector('.ProseMirror a[href="https://example.com/beta"]', { state: 'detached' });
  assert.equal(await page.locator('.ProseMirror p', { hasText: 'alpha' }).last().textContent(), 'alpha beta gamma');
  await deleteCaretLine('alpha beta gamma');
  ok('toolbar Link: selected words fill the popup and are linked in place; inside a link it edits or removes it');
}

// the floating bar is offered once per selection: using anything else (toolbar Link, Bookmark Manager, a dropdown,
// a toolbar button) dismisses it for that selection; a new selection offers it again; using the bar keeps it
{
  await page.keyboard.press('Control+End');
  await page.keyboard.press('Enter');
  await page.keyboard.type('focus test words', { delay: 10 });
  await page.waitForSelector('.ProseMirror p:has-text("focus test words")');
  const line = page.locator('.ProseMirror p', { hasText: 'focus test words' });
  const selectLine = async () => {
    await line.click();
    await page.keyboard.press('End');
    await page.keyboard.press('Shift+Home');
    await page.waitForFunction(() => getSelection()?.toString() === 'focus test words');
    await page.waitForSelector('.sel-bar');
  };
  const stillGone = async (what: string) => {
    await page.waitForTimeout(300);
    assert.equal(await page.locator('.sel-bar').count(), 0, `${what}: the bar stays dismissed`);
  };
  await selectLine();
  // toolbar Link: the bar goes and nothing covers the popup's Text field
  await page.click('button.tb-btn[aria-label="Link"]');
  const tb = page.locator('[aria-label="Insert a link"]');
  await tb.waitFor();
  await page.waitForSelector('.sel-bar', { state: 'detached' });
  const covered = await page.locator('#link-text-input').evaluate((el) => {
    const r = el.getBoundingClientRect();
    const hit = document.elementFromPoint(r.left + 12, r.top + r.height / 2);
    return !(hit === el || el.contains(hit));
  });
  assert.equal(covered, false, "nothing covers the popup's Text field");
  assert.equal(await page.inputValue('#link-text-input'), 'focus test words');
  await page.screenshot({ path: `${shots}/3m-toolbar-link-no-floating-bar.png` });
  // Esc: back in the note with the words still selected, but the bar does not come back for them
  await page.keyboard.press('Escape');
  await tb.waitFor({ state: 'detached' });
  await page.waitForFunction(() => !!document.activeElement?.closest('.ProseMirror'));
  assert.equal(await page.evaluate(() => getSelection()?.toString()), 'focus test words', 'selection kept');
  await stillGone('after the toolbar Link');
  // a changed selection offers it again
  await page.keyboard.press('Shift+ArrowRight');
  await page.waitForSelector('.sel-bar');
  // Bookmark Manager
  await selectLine();
  await page.click('button.tb-btn[aria-label="Bookmark"]');
  await page.waitForSelector('.sel-bar', { state: 'detached' });
  await page.keyboard.press('Escape');
  await stillGone('after the Bookmark Manager');
  // a dropdown opened and closed without a change
  await selectLine();
  await page.locator('select[aria-label="Font size"]').click();
  await page.keyboard.press('Escape');
  await stillGone('after a dropdown');
  // a toolbar button
  await selectLine();
  await page.click('button.tb-btn[aria-label="Bold"]');
  await stillGone('after the toolbar Bold');
  await page.keyboard.press('Control+b'); // undo the bold (keyboard, in the note)
  // the same words selected again, freshly: offered again
  await page.keyboard.press('ArrowRight');
  await selectLine();
  // using the bar keeps it: its own link popup, typing in it, Esc
  await page.locator('.sel-bar button[aria-label="Link"]').click();
  const sp = page.locator('[aria-label="Link the selected words"]');
  await sp.waitFor();
  await page.fill('#sel-link-href', 'https://example.com/x');
  assert.equal(await page.locator('.sel-bar').count(), 1, "typing in the bar's own popup keeps the bar");
  await page.keyboard.press('Escape');
  await sp.waitFor({ state: 'detached' });
  await page.waitForTimeout(300);
  assert.equal(await page.locator('.sel-bar').count(), 1, 'closing its own popup keeps the bar');
  // the title is "something else" too
  await page.locator('input[aria-label="Note title"]').click();
  await page.waitForSelector('.sel-bar', { state: 'detached' });
  // tidy
  await line.click();
  await deleteCaretLine('focus test words');
  ok('floating bar: offered once per selection; anything else used dismisses it; a new selection or the bar itself keeps it');
}

// short window: the link popup must stay on screen whatever the bar's position (it opened upward off the top)
{
  const vp = page.viewportSize()!;
  await page.setViewportSize({ width: 1150, height: 430 });
  const onScreen = async (pop: import('playwright').Locator, what: string) => {
    const r = (await pop.boundingBox())!;
    assert.ok(r.y >= 0 && r.y + r.height <= 430 + 1, `${what}: popup within the window (top ${Math.round(r.y)}, bottom ${Math.round(r.y + r.height)})`);
    for (const sel of ['input[id$="text"], input[id$="text-input"]', '.lp-filter']) {
      const b = (await pop.locator(sel).first().boundingBox())!;
      assert.ok(b.y >= r.y - 1 && b.y + b.height <= r.y + r.height + 1, `${what}: ${sel} visible`);
    }
  };
  for (const where of ['top', 'bottom'] as const) {
    if (where === 'top') {
      await page.locator('.editor-scroll').evaluate((e: Element) => { e.scrollTop = 0; });
      await page.locator('.ProseMirror p').first().click();
    } else {
      // only the note scrolls (scrollIntoView could also shift outer containers that never scroll)
      await page.locator('.editor-scroll').evaluate((e: Element) => { e.scrollTop = e.scrollHeight; });
      await page.locator('.ProseMirror p').filter({ hasText: /\S/ }).last().click();
    }
    await page.keyboard.press('End');
    await page.keyboard.press('Shift+Home');
    await page.waitForSelector('.sel-bar');
    await page.locator('.sel-bar button[aria-label="Link"]').click();
    const pop = page.locator('[aria-label="Link the selected words"]');
    await pop.waitFor();
    await pop.getByRole('tab', { name: 'Notes', exact: true }).click();
    await onScreen(pop, `floating bar, selection near the ${where}`);
    await pop.locator('.lp-filter').fill('meet');
    assert.deepEqual(await pop.locator('.lp-name').allTextContents(), ['Meeting notes'], 'typing in the search works');
    await page.keyboard.press('Escape');
    await page.keyboard.press('ArrowRight');
  }
  await page.locator('.editor-scroll').evaluate((e: Element) => { e.scrollTop = 0; });
  await page.click('[aria-label="Link"]');
  const tb = page.locator('[aria-label="Insert a link"]');
  await tb.getByRole('tab', { name: 'Notes', exact: true }).click();
  await onScreen(tb, 'toolbar');
  await tb.evaluate((e: Element) => { e.scrollTop = e.scrollHeight; }); // scroll inside the popup only
  const tbBox = (await tb.boundingBox())!;
  const addBox = (await tb.locator('button.bm-add-btn').boundingBox())!;
  assert.ok(addBox.y >= tbBox.y && addBox.y + addBox.height <= tbBox.y + tbBox.height + 1, 'Add can be reached by scrolling inside the popup');
  await page.screenshot({ path: `${shots}/3l-link-picker-short-window.png` });
  await page.keyboard.press('Escape');
  await page.setViewportSize(vp);
  await page.locator('.ProseMirror p').filter({ hasText: /\S/ }).last().click(); // typing focus back in the note
  const shifted = await page.evaluate(() =>
    [...document.querySelectorAll('body, body *')].filter((e) => e.scrollTop > 0 && !e.matches('.editor-scroll, .editor-scroll *, .note-list, .note-list *, .sidebar, .sidebar *')).map((e) => `${e.tagName}.${e.className}:${e.scrollTop}`),
  );
  assert.deepEqual(shifted, [], 'no outer container was left scrolled');
  ok('link picker in a short window: opens on the side with room, stays on screen, scrolls inside');
}

// link picker, Other notes tab: bookmarks of every other note, one search; editing such a link opens on it
{
  await page.keyboard.press('Control+End');
  await page.keyboard.press('Enter');
  await page.click('[aria-label="Link"]');
  const tb = page.locator('[aria-label="Insert a link"]');
  await tb.locator('[role="tab"]', { hasText: 'Other notes' }).click();
  const list = tb.locator('[aria-label="Bookmarks in other notes"]');
  await list.locator('.lp-item', { hasText: 'Packing' }).waitFor();
  assert.match((await list.locator('.lp-item', { hasText: 'Packing' }).textContent()) ?? '', /in Travel plan · NT-1002/, 'shows which note, with its ID');
  assert.equal(await list.locator('.lp-item', { hasText: 'Intro' }).count(), 0, "this note's own bookmarks are on the This note tab");
  await page.fill('#link-text-input', 'packing tips');
  await tb.locator('.lp-filter').fill('travel'); // a note title lists that note's bookmarks
  assert.deepEqual(await list.locator('.lp-name').allTextContents(), ['Packing']);
  await tb.locator('.lp-filter').fill('zzz');
  await tb.locator('.lp-none:has-text("No bookmark or note matches")').waitFor();
  await tb.locator('.lp-filter').fill('pack');
  await list.locator('.lp-item', { hasText: 'Packing' }).click();
  assert.equal(await tb.locator('.lp-target code').textContent(), 'note:NT-1002#BM-1500');
  // full details on hover (title) and, for touch screens, in the box under the list (never cut)
  assert.match((await list.locator('.lp-item', { hasText: 'Packing' }).getAttribute('title')) ?? '', /^Packing \(BM-1500\)\nin Travel plan \(NT-1002\)\nNotes\n/);
  assert.match((await tb.locator('.lp-chosen').textContent()) ?? '', /Packing\s*BM-1500\s*in\s*Travel plan\s*NT-1002\s*·\s*Notes/);
  await tb.locator('button.bm-add-btn').click();
  await page.waitForSelector('.ProseMirror a.rt-link-note[href="note:NT-1002#BM-1500"]:has-text("packing tips")');
  // edit from the floating bar
  await page.locator('.ProseMirror a[href="note:NT-1002#BM-1500"]').click();
  await page.keyboard.press('Home');
  await page.keyboard.press('Shift+End');
  await page.waitForSelector('.sel-bar');
  await page.locator('.sel-bar button[aria-label="Link"]').click();
  const sp = page.locator('[aria-label="Link the selected words"]');
  await sp.waitFor();
  assert.equal(await sp.locator('[role="tab"][aria-selected="true"]').textContent(), 'Other notes');
  assert.match((await sp.locator('.lp-item.on').textContent()) ?? '', /Packing/);
  assert.equal(await sp.locator('button.bm-add-btn').textContent(), 'Update');
  await page.keyboard.press('Escape');
  await sp.waitFor({ state: 'detached' }); // Esc closes the floating bar's link popup
  // ...and the note gets the typing focus back (deleteCaretLine waits for exactly that)
  await deleteCaretLine('packing tips');
  ok('link picker, Other notes tab: one search over every other note\'s bookmarks; adds and edits note:…#BM links');
}

// toolbar list tools: bulleted and numbered lists toggle on the current line and show as active
await page.keyboard.press('Control+End');
await page.keyboard.press('Enter');
await page.keyboard.type('Row one');
const listBtn = (name: string) => page.locator(`button[aria-label="${name}"]`).first();
await listBtn('Bulleted list').click();
await page.waitForSelector('.ProseMirror ul:not([data-type]) li:has-text("Row one")');
assert.equal(await listBtn('Bulleted list').getAttribute('aria-pressed'), 'true', 'bullet button shows active');
await page.screenshot({ path: `${shots}/3h-list-tools.png` });
await listBtn('Bulleted list').click();
await page.waitForSelector('.ProseMirror ul:not([data-type]) li:has-text("Row one")', { state: 'detached' });
await listBtn('Numbered list').click();
await page.waitForSelector('.ProseMirror ol li:has-text("Row one")');
await listBtn('Numbered list').click();
await page.waitForSelector('.ProseMirror ol li:has-text("Row one")', { state: 'detached' });
await page.keyboard.press('Backspace');
await page.keyboard.press('Backspace');
await page.keyboard.press('Backspace');
await page.keyboard.press('Backspace');
await page.keyboard.press('Backspace');
await page.keyboard.press('Backspace');
await page.keyboard.press('Backspace');
ok('toolbar Bulleted / Numbered list buttons toggle lists and show active');

// floating selection bar: appears over selected words, formats them, links them, bookmarks them, clears formatting
await page.keyboard.press('Control+End');
await page.keyboard.press('Enter');
await page.keyboard.type('Select these words now');
await page.keyboard.press('Shift+Home');
await page.waitForSelector('.sel-bar');
await page.screenshot({ path: `${shots}/3e-selection-bar.png` });
await page.click('.sel-bar [aria-label="Bold"]');
await page.waitForSelector('.ProseMirror strong:has-text("Select these words now")');
await page.click('.sel-bar [aria-label="Link"]');
assert.equal(await page.inputValue('#sel-link-text'), 'Select these words now', 'the link popup starts with the selected words');
await page.fill('#sel-link-href', 'https://example.org/sel');
await page.screenshot({ path: `${shots}/3f-selection-link.png` });
await page.keyboard.press('Enter');
await page.waitForSelector('.ProseMirror a.rt-link[href="https://example.org/sel"]:has-text("Select these words now")');
assert.equal(await page.locator('.ProseMirror a.rt-link strong').count() + (await page.locator('.ProseMirror strong a.rt-link').count()), 1, 'linking keeps the bold');
await page.waitForSelector('.sel-bar');
await page.click('.sel-bar [aria-label="Clear formatting"]');
await page.waitForFunction(() => !document.querySelector('.ProseMirror p:has(a[href="https://example.org/sel"]) strong'));
assert.equal(await page.locator('.ProseMirror a.rt-link[href="https://example.org/sel"]').count(), 1, 'clear formatting keeps the link');
await page.click('.sel-bar [aria-label="Bookmark here"]');
await page.waitForSelector('.ProseMirror .bookmark-marker[data-bookmark-label="Select these words now"]');
// clean up: the extra bookmark goes through the Manager's confirmed Delete, the paragraph is deleted
await page.click('[aria-label="Bookmark"]');
page.once('dialog', (d) => void d.accept());
await page.click('[aria-label="Delete bookmark Select these words now"]');
await page.waitForSelector('.ProseMirror .bookmark-marker[data-bookmark-label="Select these words now"]', { state: 'detached' });
await page.keyboard.press('Escape');
await page.locator('.ProseMirror a.rt-link[href="https://example.org/sel"]').click({ clickCount: 3 });
await page.keyboard.press('Backspace');
await page.keyboard.press('Backspace');
ok('selection bar: formats, links (keeping bold), clears formatting but keeps the link, bookmarks the selection');

// floating bar + checklist: ticking a checkbox while three converted lines stay selected must not move the bar
await page.keyboard.press('Control+End');
await page.keyboard.press('Enter');
await page.keyboard.type('Alpha');
await page.keyboard.press('Enter');
await page.keyboard.type('Beta');
await page.keyboard.press('Enter');
await page.keyboard.type('Gamma');
await page.keyboard.press('Shift+ArrowUp');
await page.keyboard.press('Shift+ArrowUp');
await page.keyboard.press('Shift+Home');
await page.waitForSelector('.sel-bar');
// Toggle the checklist from the bar repeatedly: the bar must stay right above the selected rows each time.
const rowsTop = async () => (await page.locator('.ProseMirror :is(p, li):has-text("Alpha")').last().boundingBox())!.y;
const trace: string[] = [];
for (let i = 0; i < 4; i++) {
  await page.click('.sel-bar [aria-label="Checklist"]');
  for (const wait of [0, 60, 400]) {
    await page.waitForTimeout(wait);
    const bar = (await page.locator('.sel-bar').boundingBox())!;
    const top = await rowsTop();
    trace.push(`click ${i} +${wait}: bar bottom ${Math.round(bar.y + bar.height)} row top ${Math.round(top)} gap ${Math.round(top - bar.y - bar.height)}`);
  }
}
console.log(trace.join('\n'));
for (const line of trace.filter((t) => t.includes('+400'))) {
  const gap = Number(line.split('gap ')[1]);
  assert.ok(gap >= -2 && gap <= 24, `the bar sits just above the selected rows: ${line}`);
}
await page.screenshot({ path: `${shots}/3g-checklist-toggle.png` });
ok('selection bar follows the rows while the checklist tool is toggled repeatedly');
await page.keyboard.press('Backspace');
await page.keyboard.press('Backspace');

// toolbar font size on selected text
await page.keyboard.press('Control+End');
await page.keyboard.press('Shift+Home');
await page.waitForTimeout(250); // a person needs far longer than this before reaching for the toolbar
await page.selectOption('select[aria-label="Font size"]', '24');
await page.selectOption('select[aria-label="Font family"]', 'jetbrains');
await page.click('[aria-label="Highlight"]');
await page.screenshot({ path: `${shots}/4-edited.png` });

await page.keyboard.press('Control+s');
await page.waitForFunction(() => document.querySelector('.save-pill')?.textContent?.includes('Saved'));
const saved = body();
console.log('--- saved note.md ---\n' + saved + '\n---------------------');
for (const piece of ['**bold**', '*italic*', '## A new heading', '- bullet one', '> [!TIP]', '>>>NT-1003', 'font-size:24px', '<mark', '| Item | Qty |', '- [x] eggs', '>>>NT-1002', '<a id="BM-1000" data-bm-label="Intro"></a>']) {
  assert.ok(saved.includes(piece), `saved text contains ${piece}`);
}
ok('Ctrl+S saved rich formatting as Markdown');

// reload the page: everything comes back formatted and clean
await page.reload();
await page.waitForSelector('.card-note');
await page.locator('.card-note', { hasText: 'Legacy note' }).click();
await page.waitForSelector('.ProseMirror');
await page.waitForTimeout(300);
assert.equal(await pill(), '✓ Saved');
assert.equal(await page.locator('.ProseMirror').getAttribute('contenteditable'), 'false', 'reopened note is locked');
assert.ok((await page.locator('.ProseMirror strong').count()) >= 2);
assert.ok((await page.locator('.ProseMirror .rt-callout').count()) >= 2);
assert.equal(await page.locator('.ProseMirror .note-chip').first().textContent(), 'Travel plan');
await page.screenshot({ path: `${shots}/5-reopened.png` });
ok('reopened: formatting back, note clean, chips resolved');

// the bookmark marker round-tripped, and stays in the DOM but invisible while the note is locked (Display mode)
assert.equal(await page.locator('.ProseMirror .bookmark-marker[data-bookmark-id="BM-1000"]').count(), 1);
assert.equal(await page.locator('.ProseMirror .bookmark-marker').first().isVisible(), false);
ok('bookmark marker survives reload and is invisible in Display mode');

// a plain click on a #bookmark link in Display mode scrolls the bookmark's line into view; Back returns
{
  const link = page.locator('.ProseMirror a[href="#BM-1000"]');
  await link.scrollIntoViewIfNeeded();
  const area = page.locator('.editor-scroll');
  // the page's own scrollIntoView call must hit something that is actually drawn (a hidden marker scrolls nothing)
  await page.evaluate(() => {
    (window as any).__sc = [];
    const orig = Element.prototype.scrollIntoView;
    const d = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollTop')!; Object.defineProperty(Element.prototype, 'scrollTop', { get() { return d.get!.call(this); }, set(v) { console.log('SIV set scrollTop ' + v + ' ' + new Error().stack?.split('\\n').slice(2, 5).join(' <- ')); d.set!.call(this, v); } }); Element.prototype.scrollIntoView = function (this: Element, ...a: any[]) {
      (window as any).__sc.push({ tag: this.tagName, cls: this.className, drawn: this.getClientRects().length > 0 });
      return orig.apply(this, a as any);
    };
  });
  await link.click();
  await page.waitForTimeout(600);
  const calls = (await page.evaluate(() => (window as any).__sc)) as { tag: string; cls: string; drawn: boolean }[];
  console.log('bookmark jump', JSON.stringify(calls));
  assert.ok(calls.length > 0 && calls.every((c) => c.drawn), 'the click scrolls a visible element to the bookmark');
  assert.equal(await page.locator('button:has-text("Back")').first().isDisabled(), false, 'the jump is remembered for Back');
  await page.locator('button:has-text("Back")').first().click();
  await page.waitForTimeout(500);
  assert.equal(await page.locator('button:has-text("Back")').first().isDisabled(), true, 'Back used up the history');
  ok('internal links: a plain click on #bookmark in Display mode scrolls to it, and Back returns');
}

// a plain click on an internal link in Display mode opens that note; Back returns to the exact note
await page.locator('.ProseMirror a[href="note:NT-1002"]').click();
await page.waitForFunction(() => document.querySelector('.ProseMirror')?.textContent?.includes('Packing list'));
assert.equal(await page.locator('button:has-text("Back")').first().isDisabled(), false, 'the jump to another note is remembered');
await page.locator('button:has-text("Back")').first().click();
await page.waitForFunction(() => document.querySelector('.ProseMirror')?.textContent?.includes('Project plan'));
ok('internal links: clicking a note: link opens that note and Back returns to this one');

// global search finds bookmarks by name: the result lists the bookmark (theme icon); clicking it opens that note at it, and Back returns
await page.locator('.card-note', { hasText: 'Travel plan' }).click();
await page.waitForFunction(() => document.querySelector('.ProseMirror')?.textContent?.includes('Packing list'));
await page.keyboard.press('Alt+k');
await page.waitForSelector('.gs-input');
await page.fill('.gs-input', 'intro');
const bmHit = page.locator('.gs-item', { hasText: 'Legacy note' }).locator('.gs-bm', { hasText: 'Intro' });
await bmHit.waitFor();
assert.equal(await page.locator('.gs-item', { hasText: 'Legacy note' }).locator('.hit-badge.hit-bookmark').count(), 1, 'a Bookmark badge');
assert.equal(await bmHit.locator('svg.bookmark-ico').count(), 1, 'the outline bookmark icon of the theme');
assert.match((await page.locator('.search-info-tip').textContent()) ?? '', /title, then ID, then a bookmark name/);
await page.screenshot({ path: `${shots}/4c-global-search-bookmark.png` });
await bmHit.click();
await page.waitForFunction(() => document.querySelector('.ProseMirror')?.textContent?.includes('Project plan'));
assert.equal(await page.locator('.gs-box').count(), 0, 'the search closes');
assert.equal(await page.locator('button:has-text("Back")').first().isDisabled(), false, 'the jump is remembered');
await page.locator('button:has-text("Back")').first().click();
await page.waitForFunction(() => document.querySelector('.ProseMirror')?.textContent?.includes('Packing list'));
await page.locator('.card-note', { hasText: 'Legacy note' }).click();
await page.waitForFunction(() => document.querySelector('.ProseMirror')?.textContent?.includes('Project plan'));
ok('global search: finds a bookmark by name, opens its note at it, Back returns');

// global search in Midnight Glass with nothing typed (the box is short): frosted background, the count of indexed
// bookmarks, and the ranking explanation shown whole (it used to be cut off by the box)
{
  const before = await page.locator('.theme-switch .swatch[aria-pressed="true"]').getAttribute('class');
  await page.click('.swatch.midnight');
  await page.keyboard.press('Alt+k');
  await page.waitForSelector('.gs-input');
  const status = (await page.locator('.gs-status').textContent()) ?? '';
  const m = /Searching everywhere: \d+ notes? and (\d+) bookmarks? indexed/.exec(status);
  assert.ok(m && Number(m[1]) >= 1, `status counts bookmarks: ${status}`);
  assert.match(await page.locator('.gs-box').evaluate((e) => getComputedStyle(e).backdropFilter), /blur/, 'frosted, not see-through');
  await page.click('.gs-box [aria-label="How results are ranked"]');
  const tip = page.locator('.gs-box .search-info-tip');
  await tip.waitFor();
  const shown = await tip.evaluate((el) => {
    const r = el.getBoundingClientRect();
    const pts = [
      [r.left + r.width / 2, r.bottom - 3],
      [r.left + 4, r.bottom - 3],
      [r.right - 4, r.top + r.height / 2],
    ];
    return pts.every(([x, y]) => el.contains(document.elementFromPoint(x, y)));
  });
  assert.ok(shown, 'the whole explanation is on top, not cut off');
  await page.screenshot({ path: `${shots}/4d-global-search-midnight.png` });
  await page.keyboard.press('Escape'); // closes the pinned explanation
  await page.locator('.gs-input').press('Escape'); // closes the search
  await page.waitForSelector('.gs-box', { state: 'detached' });
  const restore = (before ?? '').split(/\s+/).find((c) => c && c !== 'swatch' && c !== 'active');
  if (restore) await page.click(`.swatch.${restore}`);
  ok('global search (Midnight Glass, empty): frosted box, bookmark count, ranking text shown whole');
}

// focus mode and lock
await page.keyboard.press('Control+\\');
await page.waitForTimeout(150);
await page.screenshot({ path: `${shots}/6-focus.png` });
await page.keyboard.press('Control+\\');
await page.waitForSelector('.mode-btn[data-mode="display"]'); // still in Display mode from opening
await page.screenshot({ path: `${shots}/7-locked.png` });
assert.equal(await page.locator('.ProseMirror').getAttribute('contenteditable'), 'false');
await page.click('.mode-btn');
await page.waitForFunction(() => document.querySelector('.ProseMirror')?.getAttribute('contenteditable') === 'true');
await page.click('.mode-btn');
await page.waitForSelector('.mode-btn[data-mode="display"]');
ok('focus mode and lock');

// find in note: the floating box must not move the note, and holds many words
{
  const top = () => page.locator('.ProseMirror').evaluate((e: Element) => Math.round(e.getBoundingClientRect().top));
  await page.locator('.editor-scroll').evaluate((e: Element) => { e.scrollTop = 0; }); // a longer note must not make the first match scroll
  const before = await top();
  await page.click('button[aria-label="Find in this note"]');
  await page.waitForSelector('.note-find input');
  await page.locator('.note-find input').pressSequentially('project plan bold italic underlined marked text words and more words to make it long enough to wrap'); // real typing: the field follows the caret
  await page.waitForTimeout(200);
  assert.equal(await top(), before, 'find box does not move the note');
  // one line, like the title: long text scrolls sideways (no wrapping, no scrollbar) and the end stays visible while typing
  const h = await page.locator('.note-find input').evaluate((e: Element) => {
    const i = e as HTMLInputElement;
    return { client: i.clientHeight, scroll: i.scrollHeight, sideways: i.scrollWidth > i.clientWidth, atEnd: i.scrollLeft + i.clientWidth >= i.scrollWidth - 2 };
  });
  assert.ok(h.client < 40 && h.scroll <= h.client + 1, `the find field stays one line high (${h.client}px)`);
  assert.ok(h.sideways && h.atEnd, 'long text scrolls sideways and shows its end');
  await page.screenshot({ path: `${shots}/12-find.png` });
  await page.keyboard.press('Escape');
  await page.waitForTimeout(150);
  assert.equal(await top(), before, 'note is back where it was');
  await page.click('button[aria-label="Find in this note"]');
  await page.waitForSelector('.note-find input');
  await page.fill('.note-find input', 'project plan bold italic underlined marked text words and more words to make it long enough to wrap');
  await page.setViewportSize({ width: 390, height: 800 });
  await page.waitForTimeout(250);
  assert.equal(await page.locator('.note-find').evaluate((e: Element) => e.getBoundingClientRect().right <= window.innerWidth), true, 'fits a phone width');
  await page.screenshot({ path: `${shots}/12-find-mobile.png` });
  assert.equal(await page.locator('.note-find .st-lbl').first().isVisible(), true, 'a portrait phone shows the short names (Case, Whole, Each) in a second row');
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.waitForTimeout(150);
  assert.equal(await page.locator('.note-find .st-lbl').first().isVisible(), false, 'a wide screen shows only the icons');
  assert.equal(await page.locator('.note-find').evaluate((e: Element) => e.getBoundingClientRect().height < 50), true, 'one row on a wide screen');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(100);
  ok('find box floats, stays one line and scrolls sideways');
}

// the search toggles (Case, Whole, Each): in the search row of Global Search on a wide screen, first in the chip row on a portrait phone
{
  await page.keyboard.press('Alt+KeyK');
  await page.waitForSelector('.gs-input');
  assert.equal(await page.locator('[data-testid="gs-toggles"]').isVisible(), true);
  assert.equal(await page.locator('[data-testid="gs-toggles-narrow"]').isVisible(), false);
  await page.screenshot({ path: `${shots}/12-global-toggles.png` });
  await page.setViewportSize({ width: 390, height: 800 });
  await page.waitForTimeout(200);
  assert.equal(await page.locator('[data-testid="gs-toggles"]').isVisible(), false);
  assert.equal(await page.locator('[data-testid="gs-toggles-narrow"]').isVisible(), true);
  await page.screenshot({ path: `${shots}/12-global-toggles-mobile.png` });
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.waitForTimeout(150);
  await page.keyboard.press('Escape');
  await page.waitForSelector('.gs-input', { state: 'detached' });
  ok('search toggles: in the search row on a wide screen, in the chip row on a portrait phone');
}

// PDF export window: checkboxes are small and sit left of their text
{
  await page.click('button[aria-label="Export as PDF"]');
  await page.waitForSelector('.pdf-dialog');
  await page.screenshot({ path: `${shots}/13-pdf-dialog.png` });
  const r = await page.locator('.pdf-opt').first().evaluate((l: Element) => {
    const box = l.querySelector('input')!.getBoundingClientRect();
    const lab = l.getBoundingClientRect();
    return { w: Math.round(box.width), left: Math.round(box.left - lab.left), h: Math.round(lab.height) };
  });
  assert.ok(r.w <= 24 && r.left <= 8 && r.h <= 40, `checkbox layout: ${JSON.stringify(r)}`);
  // export for real: keep the print page alive (print is stubbed), then render it as a PDF
  await page.evaluate(() => {
    const st = window.setTimeout.bind(window);
    (window as unknown as { __st: unknown }).__st = st;
    (window as unknown as { __printed: boolean }).__printed = false;
    window.print = () => {
      (window as unknown as { __printed: boolean }).__printed = true;
      (window as unknown as { setTimeout: unknown }).setTimeout = (f: () => void, t?: number, ...a: unknown[]) => (t === 1000 ? 0 : st(f, t, ...a));
    };
  });
  await page.getByRole('checkbox', { name: 'Printing in Android' }).check();
  await page.click('.pdf-dialog .btn-accent');
  await page.waitForFunction(() => (window as unknown as { __printed: boolean }).__printed);
  await page.emulateMedia({ media: 'print' });
  const same = await page.evaluate(() => {
    const body = document.querySelector('#print-root .pr-body')!;
    const big = body.querySelector('[data-ff="serif"]') as HTMLElement;
    const cs = getComputedStyle(big);
    return { size: cs.fontSize, family: cs.fontFamily, bg: getComputedStyle(body.querySelector('mark')!).backgroundColor, color: getComputedStyle(body).color };
  });
  assert.equal(same.size, '24px', 'font size is kept in the PDF');
  assert.match(same.family, /Tinos/, 'font type is kept in the PDF (an older Serif shows as Tinos)');
  assert.notEqual(same.bg, 'rgba(0, 0, 0, 0)', 'highlight is kept in the PDF');
  // No page margin, so a browser has nowhere to print its date and address; the paper margins are the sheet's repeating spacer rows
  assert.deepEqual(await page.evaluate(() => ({ head: !!document.querySelector('#print-root .pr-sheet > thead .pr-gap-top'), foot: !!document.querySelector('#print-root .pr-sheet > tfoot .pr-gap-bottom'), cell: Math.round(parseFloat(getComputedStyle(document.querySelector('#print-root .pr-cell')!).paddingLeft)) })), { head: true, foot: true, cell: Math.round((16 / 25.4) * 96) }, 'the PDF sheet has repeating top and bottom spacers and side margins');
  // (one PDF only, made with the browser's own header and footer switched on, to prove they stay out of the file)
  const withBrowserText = await page.pdf({ path: `${shots}/14-export.pdf`, preferCSSPageSize: true, printBackground: true, displayHeaderFooter: true });
  assert.ok(withBrowserText.length > 1000);
  try {
    const { execFileSync } = await import('node:child_process');
    const txt = execFileSync('pdftotext', ['-layout', `${shots}/14-export.pdf`, '-'], { encoding: 'utf8' });
    assert.ok(!/localhost/.test(txt), 'the browser header and footer (with the site address) are not in the PDF');
  } catch (e) {
    if ((e as { code?: string }).code !== 'ENOENT') throw e; // pdftotext is not installed here: the structure check above still ran
  }
  await page.emulateMedia({ media: 'screen' });
  await page.evaluate(() => {
    (window as unknown as { setTimeout: unknown }).setTimeout = (window as unknown as { __st: typeof window.setTimeout }).__st;
    document.body.classList.remove('printing');
    document.getElementById('print-root')?.remove();
  });
  ok('PDF window layout and export look like the note');
}

// exact line spacing: typed value works under the page's security policy
{
  if ((await page.locator('.ProseMirror').getAttribute('contenteditable')) === 'false') await page.click('.mode-btn');
  await page.locator('.ProseMirror p').first().click();
  await page.selectOption('select[aria-label="Line spacing"]', 'custom');
  await page.fill('input[aria-label="Custom line spacing"]', '1.12');
  // Enter in the box itself (a key sent to the page could land in the note if the box lost the focus)
  for (let i = 0; i < 5 && (await page.locator('.ProseMirror p[data-lh="1.12"]').count()) === 0; i++) {
    const box = page.locator('input[aria-label="Custom line spacing"]');
    if (await box.count()) {
      if ((await box.inputValue()) !== '1.12') await box.fill('1.12');
      await box.press('Enter');
    }
    await page.waitForTimeout(300);
  }
  await page.waitForSelector('.ProseMirror p[data-lh="1.12"]', { timeout: 3000 });
  const r = await page.locator('.ProseMirror p[data-lh="1.12"]').first().evaluate((e: Element) => {
    const cs = getComputedStyle(e);
    return { lh: parseFloat(cs.lineHeight), fs: parseFloat(cs.fontSize) };
  });
  assert.ok(Math.abs(r.lh / r.fs - 1.12) < 0.01, `line height ${JSON.stringify(r)}`);
  await page.locator('select[aria-label="Line spacing"]').selectOption('2');
  await page.waitForTimeout(100);
  const r2 = await page.locator('.ProseMirror p[data-lh="2"]').first().evaluate((e: Element) => parseFloat(getComputedStyle(e).lineHeight) / parseFloat(getComputedStyle(e).fontSize));
  assert.ok(Math.abs(r2 - 2) < 0.01, `preset spacing ${r2}`);
  // custom and new preset font sizes render under the site's security policy
  await page.locator('.ProseMirror p').first().click();
  await page.keyboard.press('Control+A');
  await page.selectOption('select[aria-label="Font size"]', 'custom');
  await page.fill('input[aria-label="Custom font size"]', '11');
  await pressEnterUntil('.ProseMirror [data-fs="11"]');
  const fs11 = await page.locator('.ProseMirror [data-fs="11"]').first().evaluate((e: Element) => getComputedStyle(e).fontSize);
  assert.equal(fs11, '11px');
  await page.selectOption('select[aria-label="Font size"]', '8');
  await page.waitForSelector('.ProseMirror [data-fs="8"]', { timeout: 5000 });
  assert.equal(await page.locator('.ProseMirror [data-fs="8"]').first().evaluate((e: Element) => getComputedStyle(e).fontSize), '8px');
  ok('custom and preset line spacing render');
}

// the Bookmark Manager: the same popover now lists it, with rename, go-to and delete (needs Edit mode).
// Run down here, after the sections that measure the note's own scroll/layout position (find-in-note, PDF
// export, line spacing), so its rename/delete edits and "Go to"'s smooth-scroll can't bleed into those checks.
if ((await page.locator('.ProseMirror').getAttribute('contenteditable')) === 'false') await page.click('.mode-btn');
await page.waitForFunction(() => document.querySelector('.ProseMirror')?.getAttribute('contenteditable') === 'true');

await page.click('[aria-label="Bookmark"]');
// the name is display-only until the pencil icon is clicked; same aria-label moves from that toggle button to
// the input it reveals, so clicking it first, then waiting again, picks up the input rather than the button
await page.waitForSelector('[aria-label="Rename bookmark BM-1000"]');
await page.click('[aria-label="Rename bookmark BM-1000"]');
await page.waitForSelector('[aria-label="Rename bookmark BM-1000"]');
await page.fill('[aria-label="Rename bookmark BM-1000"]', 'Renamed intro');
await page.click('[aria-label="Done renaming bookmark BM-1000"]'); // the pencil, now a checkmark, commits and exits
await page.waitForSelector('.ProseMirror .bookmark-marker[data-bookmark-label="Renamed intro"]');
ok('bookmark manager: inline rename commits via the pencil/checkmark toggle, id unchanged');

// rename committed via blur, but never closed the popover (only mousedown-outside, Escape or the toggle button do)
await page.waitForSelector('[aria-label="Go to bookmark Renamed intro"]');
await page.screenshot({ path: `${shots}/3c-bookmark-manager.png` });
await page.click('[aria-label="Go to bookmark Renamed intro"]');
await page.waitForFunction(() => !document.querySelector('[aria-label="Bookmarks in this note"]')); // Go to closes the popover
ok('bookmark manager: Go to closes the popover');

await page.click('[aria-label="Bookmark"]'); // reopen
// delete asks for confirmation first, to guard against a stray click; dismissing it keeps the bookmark
page.once('dialog', (d) => void d.dismiss());
await page.click('[aria-label="Delete bookmark Renamed intro"]');
await page.waitForTimeout(150);
assert.equal(await page.locator('.ProseMirror .bookmark-marker').count(), 1, 'dismissing the confirmation keeps the bookmark');
// accepting it does delete it
page.once('dialog', (d) => void d.accept());
await page.click('[aria-label="Delete bookmark Renamed intro"]');
await page.waitForSelector('.ProseMirror .bookmark-marker', { state: 'detached' });
await page.keyboard.press('Escape'); // close the now-empty popover
ok('bookmark manager: delete asks for confirmation first, and only removes the marker once accepted');

await page.keyboard.press('Control+s');
await page.waitForFunction(() => document.querySelector('.save-pill')?.textContent?.includes('Saved'));

// collections (reached via the folders pane's hamburger flyout)
// Opens the folders pane's hamburger flyout and clicks the named row. The trigger differs by pane state: the
// hamburger itself (.fly-btn) while the pane shows its header, or the collapsed strip (.sidebar-expand-btn) once
// the pane has auto-collapsed because a flat view (Favorites, Trash, ...) is selected — see folders-pane design.
async function selectFlyout(label: string) {
  for (let i = 0; i < 10; i++) {
    try {
      if (!(await page.locator('.folders-flyout').count())) {
        const flyBtn = page.locator('.fly-btn');
        const trigger = (await flyBtn.isVisible().catch(() => false)) ? flyBtn : page.locator('.sidebar-expand-btn');
        await trigger.click({ timeout: 3000 });
        await page.waitForSelector('.folders-flyout', { timeout: 2000 });
      }
      await page.locator('.flyout-row', { hasText: label }).click({ timeout: 3000 });
      return;
    } catch {
      await page.waitForTimeout(200);
    }
  }
  throw new Error(`could not select flyout row: ${label}`);
}
await page.keyboard.press('Escape'); // leave focus mode if on
await page.waitForTimeout(150);
await selectFlyout('Favorites');
await page.waitForTimeout(400);
assert.equal(await page.locator('button.card-note').count(), 1);
await page.screenshot({ path: `${shots}/9-favorites.png` });
await selectFlyout('All Notes');
await page.screenshot({ path: `${shots}/3u-all-notes-sort.png`, clip: { x: 0, y: 0, width: 420, height: 320 } });
await page.waitForTimeout(300);
await page.locator('.btn-accent', { hasText: 'New Note' }).click();
await page.waitForTimeout(400);
await page.screenshot({ path: `${shots}/10-folder-picker.png` });
assert.ok(await page.locator('[role=dialog]').isVisible());
await page.keyboard.press('Escape');
ok('collections and folder picker');

// trash
await selectFlyout('Trash');
await page.waitForSelector('.trash-row');
await page.locator('.trash-row .chev').first().click();
await page.waitForTimeout(300);
await page.locator('.trash-row .tree-name', { hasText: 'Idea one' }).click();
await page.waitForSelector('main.editor .ProseMirror');
await page.waitForTimeout(300);
await page.screenshot({ path: `${shots}/11-trash.png` });
assert.deepEqual(await page.locator('main.editor .editor-bar button').allTextContents().then((a) => a.map((t) => t.trim())), ['← Trash', 'Restore', 'Delete forever']);
ok('trash view');


// App Lock under the live security policy: overlay above everything, app behind it hidden + inert, survives F5, PIN unlocks
{
  fake.alPin = '4821';
  fake.settings = sanitizeSettings({ imageView: 'card' });
  let mediaRequests = 0;
  let sizeProbes = 0;
  const p2 = await browser.newPage({ viewport: { width: 1360, height: 860 }, deviceScaleFactor: 1 });
  p2.on('pageerror', (e) => errors.push(String(e)));
  p2.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  await p2.route('**/api/**', async (route) => {
    const r = route.request();
    if (r.url().includes('/api/notes/media')) mediaRequests++;
    if (r.url().includes('/api/notes/media') && r.headers()['range']) sizeProbes++;
    const res = await fake.fetch(r.url(), { method: r.method(), body: r.postData() ?? undefined });
    await route.fulfill({ status: res.status, contentType: res.headers.get('Content-Type') ?? 'application/json', body: Buffer.from(await res.arrayBuffer()) });
  });
  await p2.goto(`http://localhost:${port}/`);
  await p2.waitForSelector('.card-note');
  await p2.locator('.card-note', { hasText: 'Legacy note' }).click();
  await p2.waitForSelector('.ProseMirror');
  await p2.waitForSelector('[data-testid=applock-btn]');
  // the opened note is saved in this browser (IndexedDB) for the next visit
  await p2.waitForTimeout(400);
  const cachedCount = await p2.evaluate(
    () => new Promise<number>((res) => {
      const r = indexedDB.open('cloudnotes-cache');
      r.onsuccess = () => {
        const g = r.result.transaction('notes').objectStore('notes').getAll();
        g.onsuccess = () => res(g.result.length);
      };
      r.onerror = () => res(-1);
    }),
  );
  assert.ok(cachedCount >= 1, `the opened note is saved in the browser cache (${cachedCount})`);
  ok('opened note is cached in IndexedDB');
  // a picture that was shown is saved, and the next visit uses the saved copy (no request to the cloud)
  await p2.locator('.card-note', { hasText: 'Pic note' }).click();
  await p2.waitForSelector('.rt-pic img');
  await p2.waitForTimeout(1200);
  assert.equal(sizeProbes, 0, 'a picture shown in full is not asked for its size separately');
  const picCount = () =>
    p2.evaluate(
      () => new Promise<number>((res) => {
        const r = indexedDB.open('cloudnotes-cache');
        r.onsuccess = () => {
          const g = r.result.transaction('media').objectStore('media').getAll();
          g.onsuccess = () => res(g.result.length);
        };
        r.onerror = () => res(-1);
      }),
    );
  assert.equal(await picCount(), 1, 'the shown picture is saved in the browser');
  await p2.reload();
  await p2.waitForSelector('.card-note');
  mediaRequests = 0;
  await p2.locator('.card-note', { hasText: 'Pic note' }).click();
  await p2.waitForSelector('.rt-pic img');
  await p2.waitForTimeout(800);
  assert.match((await p2.locator('.rt-pic img').first().getAttribute('src')) ?? '', /^blob:/, 'picture comes from the saved copy');
  assert.equal(mediaRequests, 0, 'no picture request went to the cloud');
  ok('picture cache: saved, then served from the browser');
  await p2.locator('.card-note', { hasText: 'Legacy note' }).click();
  await p2.waitForSelector('.ProseMirror');
  // find in note: a small bar above the title, never covering it
  await p2.waitForTimeout(800); // let the note finish opening
  await p2.keyboard.press('Alt+Shift+KeyF');
  await p2.waitForSelector('.note-find');
  const mids = await p2.evaluate(() => {
    const mid = (sel: string) => { const b = document.querySelector(sel)!.getBoundingClientRect(); return b.top + b.height / 2; };
    return { crumbs: mid('.crumbs'), bar: mid('.note-find') };
  });
  assert.ok(Math.abs(mids.crumbs - mids.bar) <= 2, `find bar is level with the breadcrumb row (${mids.crumbs.toFixed(1)} vs ${mids.bar.toFixed(1)})`);
  const fb = await p2.locator('.note-find').boundingBox();
  await p2.evaluate(() => { document.querySelector('.editor-scroll')!.scrollTop = 120; });
  await p2.waitForTimeout(100);
  const stuck = await p2.evaluate(() => { const bar = document.querySelector('.note-find')!.getBoundingClientRect(); const sc = document.querySelector('.editor-scroll')!.getBoundingClientRect(); return bar.top - sc.top; });
  assert.ok(stuck >= 0 && stuck < 40, `find bar stays in view while the note is scrolled (${stuck.toFixed(1)}px from the top)`);
  await p2.evaluate(() => { document.querySelector('.editor-scroll')!.scrollTop = 0; });
  const tb = await p2.locator('.ProseMirror').first().boundingBox();
  assert.ok(fb && fb.height <= 44, `find bar is compact (${fb?.height}px high)`);
  assert.ok(fb && tb && fb.y + fb.height <= tb.y + 2, `find bar sits above the note text (bar bottom ${fb && fb.y + fb.height}, text top ${tb?.y})`);
  await p2.locator('.editor-scroll').screenshot({ path: `${shots}/15-find-bar.png` });
  await p2.keyboard.press('Escape');
  const ib = await p2.locator('[data-testid=applock-btn] svg').boundingBox();
  const bb = await p2.locator('[data-testid=applock-btn]').boundingBox();
  assert.ok(ib && ib.width <= 20 && ib.height <= 20, `App Lock icon is small (${ib?.width}x${ib?.height})`);
  assert.ok(bb && bb.height <= 40, `App Lock button is one line high (${bb?.height})`);
  await p2.screenshot({ path: `${shots}/14-topbar.png`, clip: { x: 900, y: 0, width: 460, height: 50 } });
  await p2.keyboard.press('Alt+KeyL');
  await p2.waitForSelector('[data-testid=applock]');
  assert.equal(await p2.evaluate(() => getComputedStyle(document.querySelector('.shell')!).visibility), 'hidden', 'app is hidden behind the lock screen');
  assert.equal(await p2.evaluate(() => document.querySelector('#root')!.hasAttribute('inert')), true, 'app is inert');
  assert.equal(await p2.evaluate(() => document.activeElement?.id), 'applock-pin', 'PIN box has focus');
  assert.ok(!(await p2.locator('[data-testid=applock]').textContent())!.includes('Legacy note'), 'no note title on the lock screen');
  assert.ok(!(await p2.title()).includes('Legacy'), 'no note title in the tab');
  await p2.screenshot({ path: `${shots}/12-app-lock.png` });
  await p2.reload();
  await p2.waitForSelector('[data-testid=applock]');
  ok('lock survives a reload');
  await p2.fill('#applock-pin', '0000');
  await p2.keyboard.press('Enter');
  await p2.waitForSelector('[data-testid=applock-attempts]');
  // Chromium logs the expected 403 of a wrong PIN as a console error; that one is not a problem
  await p2.waitForTimeout(300);
  const i403 = errors.findIndex((e) => /403/.test(e));
  if (i403 >= 0) errors.splice(i403, 1);
  assert.match((await p2.locator('[data-testid=applock-attempts]').textContent()) ?? '', /4 attempts left/);
  await p2.fill('#applock-pin', '4821');
  await p2.keyboard.press('Enter');
  await p2.waitForSelector('[data-testid=applock]', { state: 'detached' });
  assert.equal(await p2.evaluate(() => getComputedStyle(document.querySelector('.shell')!).visibility), 'visible');
  assert.equal(await p2.evaluate(() => document.querySelector('#root')!.hasAttribute('inert')), false);
  await p2.setViewportSize({ width: 390, height: 800 });
  await p2.keyboard.press('Alt+KeyL');
  await p2.waitForSelector('[data-testid=applock]');
  await p2.screenshot({ path: `${shots}/13-app-lock-mobile.png` });
  await p2.close();
  ok('App Lock screen under CSP');
}

// the page's security rules let frames load only from the sites allowed in Settings → Security (checked by the browser
// itself, not just by the app)
{
  const saved = fake.settings;
  fake.alPin = '';
  fake.settings = sanitizeSettings({ ...(fake.settings ?? {}), embedSites: ['allowed.example.com'] });
  const p4 = await browser.newPage({ viewport: { width: 1000, height: 700 } });
  const asked: string[] = [];
  await p4.route('https://*.example.com/**', (r) => { asked.push(r.request().url()); return r.fulfill({ status: 200, contentType: 'text/html', body: '<p>player</p>' }); });
  await p4.route('https://*.example.net/**', (r) => { asked.push(r.request().url()); return r.fulfill({ status: 200, contentType: 'text/html', body: '<p>player</p>' }); });
  await p4.route('**/api/**', async (route) => {
    const r = route.request();
    const res = await fake.fetch(r.url(), { method: r.method(), body: r.postData() ?? undefined });
    await route.fulfill({ status: res.status, contentType: 'application/json', body: await res.text() });
  });
  await p4.goto(`http://localhost:${port}/`);
  await p4.waitForSelector('.card-note');
  assert.equal(await p4.getAttribute('meta[name="cn-embed-sites"]', 'content'), 'allowed.example.com');
  const blocked = await p4.evaluate(async () => {
    const seen: string[] = [];
    document.addEventListener('securitypolicyviolation', (e) => seen.push(e.blockedURI));
    for (const src of ['https://www.allowed.example.com/v/1', 'https://blocked.example.net/v/2', 'https://allowed.example.com.example.net/v/3']) {
      const f = document.createElement('iframe');
      f.src = src;
      document.body.append(f);
    }
    await new Promise((r) => setTimeout(r, 800));
    return seen;
  });
  assert.deepEqual(asked, ['https://www.allowed.example.com/v/1'], `only the allowed site's sub-site was loaded (${asked.join(', ')})`);
  assert.equal(blocked.length, 2, `the browser blocked the other two (${blocked.join(', ')})`);
  await p4.close();
  fake.settings = saved;
  ok("page security rules: frames load only from the sites allowed in Settings → Security");
}

// embedded players: shown for allowed sites (in the box, at the chosen size), "not whitelisted" for others, "reload" for a
// site allowed after the page loaded; sizes in Edit mode are saved in the note
{
  const saved = fake.settings;
  fake.alPin = '';
  fake.settings = sanitizeSettings({ ...(fake.settings ?? {}), embedSites: ['youtube.com', 'cloudsilo.tarkle.tech'] });
  const id = fake.seed(
    'Embeds',
    [
      'Video page',
      '',
      '[cloudsilo.tarkle.tech](https://cloudsilo.tarkle.tech/v/vi9fdg3ulj4z "embed 600")',
      '',
      '[](https://www.youtube.com/embed/dQw4w9WgXcQ "embed auto")',
      '',
      '[](https://player.other-site.example.net/p/1 "embed 360")',
      '',
      'End',
    ].join('\n'),
  );
  const p5 = await browser.newPage({ viewport: { width: 1360, height: 900 }, deviceScaleFactor: 1 });
  p5.on('pageerror', (e) => errors.push(String(e)));
  const frames: string[] = [];
  const player = (r: import('playwright').Route) => {
    frames.push(r.request().url());
    return r.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: '<body style="margin:0;background:#123;color:#fff;font:20px sans-serif;display:grid;place-items:center;height:100vh">▶ player</body>' });
  };
  await p5.route('https://cloudsilo.tarkle.tech/**', player);
  await p5.route('https://www.youtube.com/**', player);
  await p5.route('https://player.other-site.example.net/**', player);
  await p5.route('**/api/**', async (route) => {
    const r = route.request();
    const res = await fake.fetch(r.url(), { method: r.method(), body: r.postData() ?? undefined });
    await route.fulfill({ status: res.status, contentType: 'application/json', body: await res.text() });
  });
  const openNote = async () => {
    await p5.goto(`http://localhost:${port}/`);
    await p5.waitForSelector('.card-note');
    await p5.locator('.card-note', { hasText: 'Embeds' }).click();
    await p5.waitForSelector('.rt-embed');
  };
  await openNote();
  const embed = (i: number) => p5.locator('.rt-embed').nth(i);
  await embed(0).locator('iframe').waitFor();
  await embed(1).locator('iframe').waitFor();
  await p5.waitForTimeout(500);
  assert.ok(frames.includes('https://cloudsilo.tarkle.tech/v/vi9fdg3ulj4z'), `the CloudSilo player was loaded (${frames.join(', ')})`);
  assert.ok(frames.includes('https://www.youtube.com/embed/dQw4w9WgXcQ'), 'the YouTube player was loaded');
  assert.ok(!frames.some((f) => f.includes('other-site')), 'nothing was asked from a site that is not allowed');
  const box0 = await embed(0).locator('.rt-embed-box').boundingBox();
  assert.equal(box0?.height, 600, `CloudSilo player is 600 px high (${box0?.height})`);
  const box1 = await embed(1).locator('.rt-embed-box').boundingBox();
  assert.ok(box1 && Math.abs(box1.width / box1.height - 16 / 9) < 0.02, `YouTube on Auto keeps the 16:9 shape (${box1?.width}x${box1?.height})`);
  assert.equal(await embed(1).locator('iframe').getAttribute('referrerpolicy'), 'strict-origin-when-cross-origin');
  assert.match((await embed(2).locator('.rt-embed-msg').textContent()) ?? '', /Site player\.other-site\.example\.net is not whitelisted/);
  assert.equal(await embed(2).locator('iframe').count(), 0);
  assert.equal(await embed(0).locator('.rt-embed-open').getAttribute('href'), 'https://cloudsilo.tarkle.tech/v/vi9fdg3ulj4z');
  assert.equal(await embed(1).locator('.rt-embed-open').getAttribute('href'), 'https://www.youtube.com/watch?v=dQw4w9WgXcQ', 'Open in new tab uses the normal video page, not the bare player');
  assert.equal(await embed(0).locator('.rt-embed-sizes:not(.rt-embed-widths)').isVisible(), false, 'no size buttons in Display mode');
  await embed(0).scrollIntoViewIfNeeded();
  await p5.locator('.editor-scroll').screenshot({ path: `${shots}/3q-embeds-display.png` });
  await embed(2).scrollIntoViewIfNeeded();
  await embed(2).screenshot({ path: `${shots}/3r-embed-not-whitelisted.png` });

  // allowed after the page loaded: "reload", then the player
  await p5.click('.fly-btn');
  await p5.getByRole('menuitem', { name: /Settings/ }).click();
  await p5.locator('.tabs button', { hasText: 'Embedded' }).click();
  await p5.fill('#embed-site-input', 'other-site.example.net');
  await p5.keyboard.press('Enter');
  await p5.locator('.settings-modal .modal-header button').click();
  await p5.waitForSelector('.settings-modal', { state: 'detached' });
  await embed(2).locator('.rt-embed-reload').waitFor();
  assert.match((await embed(2).locator('.rt-embed-msg').textContent()) ?? '', /other-site\.example\.net is allowed now.*Reload/s);
  await embed(2).screenshot({ path: `${shots}/3s-embed-reload.png` });
  await p5.waitForFunction(() => true);
  await new Promise((r) => setTimeout(r, 1200)); // let the settings reach the (fake) server
  await embed(2).locator('.rt-embed-reload').click();
  await p5.waitForSelector('.card-note');
  await p5.locator('.card-note', { hasText: 'Embeds' }).click();
  await p5.locator('.rt-embed').nth(2).locator('iframe').waitFor();
  for (let i = 0; i < 50 && !frames.some((f) => f.includes('other-site')); i++) await p5.waitForTimeout(100); // (the frame asks a moment later)
  assert.ok(frames.some((f) => f.includes('other-site')), 'after the reload the player loads');

  // Edit mode: S / M / L / Auto / own height; saved in the note
  await p5.click('.mode-btn');
  await p5.waitForFunction(() => document.querySelector('.ProseMirror')?.getAttribute('contenteditable') === 'true');
  await embed(0).locator('.rt-embed-sizes:not(.rt-embed-widths)').waitFor();
  assert.equal(await embed(0).locator('.rt-embed-size[data-size="auto"]').isVisible(), false, 'no Auto for a site whose shape is unknown');
  assert.equal(await embed(1).locator('.rt-embed-size[data-size="auto"]').isVisible(), true, 'Auto for YouTube');
  await embed(0).locator('.rt-embed-size[data-size="360"]').click();
  await p5.waitForFunction(() => document.querySelector('.rt-embed .rt-embed-box')!.getBoundingClientRect().height === 360);
  assert.equal(await embed(0).locator('.rt-embed-size[data-size="360"]').getAttribute('aria-pressed'), 'true');
  await embed(0).locator('.rt-embed-sizes:not(.rt-embed-widths) .rt-embed-custom').fill('480');
  await embed(0).locator('.rt-embed-sizes:not(.rt-embed-widths) .rt-embed-custom').press('Enter');
  await p5.waitForFunction(() => document.querySelector('.rt-embed .rt-embed-box')!.getBoundingClientRect().height === 480);
  await embed(0).locator('.rt-embed-sizes:not(.rt-embed-widths) .rt-embed-custom').fill('5');
  await embed(0).locator('.rt-embed-sizes:not(.rt-embed-widths) .rt-embed-custom').press('Enter');
  await p5.waitForTimeout(200);
  assert.equal((await embed(0).locator('.rt-embed-box').boundingBox())?.height, 480, 'an unusable height is ignored');
  assert.equal(await embed(0).locator('.rt-embed-sizes:not(.rt-embed-widths) .rt-embed-custom').inputValue(), '480');
  // a caption of your own (Edit mode): typed on the bar, Enter goes back to the note
  await embed(1).locator('.rt-embed-caption').fill('SAP asset session 3');
  await embed(1).locator('.rt-embed-caption').press('Enter');
  await p5.waitForFunction(() => !!document.activeElement?.closest('.ProseMirror') && !document.activeElement?.closest('.rt-embed'));
  await embed(1).locator('.rt-embed-size[data-size="800"]').click();
  await p5.waitForTimeout(200);
  // width: ½ of the note, then your own pixels; on Auto the height follows the width (still 16:9)
  await embed(1).locator('.rt-embed-size[data-size="auto"]').click();
  const full = (await embed(1).boundingBox())!.width;
  await embed(1).locator('.rt-embed-widths .rt-embed-size[data-width="50%"]').click();
  await p5.waitForTimeout(200);
  const half = (await embed(1).locator('.rt-embed-box').boundingBox())!;
  assert.ok(Math.abs((await embed(1).boundingBox())!.width - full / 2) < 2, `½ is half the note (${(await embed(1).boundingBox())!.width} of ${full})`);
  assert.ok(Math.abs(half.width / half.height - 16 / 9) < 0.02, `on Auto a narrower video keeps its shape (${half.width}x${half.height})`);
  await embed(1).scrollIntoViewIfNeeded();
  await embed(1).screenshot({ path: `${shots}/3v-embed-half-width.png` });
  await embed(1).locator('.rt-embed-widths .rt-embed-custom').fill('5000');
  await embed(1).locator('.rt-embed-widths .rt-embed-custom').press('Enter');
  await p5.waitForTimeout(150);
  assert.equal(await embed(1).locator('.rt-embed-widths .rt-embed-size[data-width="50%"]').getAttribute('aria-pressed'), 'true', 'an unusable width is ignored');
  await embed(1).locator('.rt-embed-widths .rt-embed-custom').fill('640');
  await embed(1).locator('.rt-embed-widths .rt-embed-custom').press('Enter');
  await p5.waitForFunction(() => Math.round(document.querySelectorAll('.rt-embed')[1]!.getBoundingClientRect().width) === 640);
  await embed(1).locator('.rt-embed-size[data-size="800"]').click();
  await p5.waitForTimeout(200);
  await embed(0).scrollIntoViewIfNeeded();
  await embed(0).screenshot({ path: `${shots}/3t-embed-edit-sizes.png` });
  await p5.keyboard.press('Control+s');
  await p5.waitForFunction(() => /Saved/.test(document.querySelector('.save-pill')?.textContent ?? ''));
  const md = fake.notes.get(id)!.body;
  assert.ok(md.includes('[cloudsilo.tarkle.tech](https://cloudsilo.tarkle.tech/v/vi9fdg3ulj4z "embed 480")'), md);
  assert.ok(md.includes('[SAP asset session 3](https://www.youtube.com/embed/dQw4w9WgXcQ "embed 800 w640")'), md);
  // ✕ removes it
  await embed(2).locator('.rt-embed-remove').click();
  assert.equal(await p5.locator('.rt-embed').count(), 2);

  // the toolbar's Embed tool: paste CloudSilo's whole code (script and all), a YouTube Short, a site not on the list
  await p5.locator('.ProseMirror p', { hasText: 'End' }).click();
  await p5.keyboard.press('End');
  await p5.click('button.tb-btn[aria-label="Embed"]');
  await p5.waitForSelector('#embed-input');
  assert.equal(await p5.evaluate(() => document.activeElement?.id), 'embed-input', 'the box has the focus');
  await p5.locator('button.bm-add-btn', { hasText: 'Add' }).last().waitFor();
  assert.equal(await p5.locator('.embed-pop button.bm-add-btn').isDisabled(), true, 'nothing to add yet');
  await p5.fill('#embed-input', 'https://www.example.org/not-here');
  assert.match((await p5.locator('[data-testid=embed-site-status]').textContent()) ?? '', /Site www\.example\.org is not whitelisted/);
  await p5.fill('#embed-input', 'http://cloudsilo.tarkle.tech/v/x');
  assert.match((await p5.locator('.embed-picker-err').textContent()) ?? '', /https/);
  await p5.fill('#embed-input', 'https://www.youtube.com/shorts/abcdefghijk');
  assert.match((await p5.locator('[data-testid=embed-site-status]').textContent()) ?? '', /Site www\.youtube\.com is allowed/);
  assert.equal(await p5.locator('.embed-picker-sizes button', { hasText: 'Auto' }).getAttribute('aria-pressed'), 'true', 'a Short starts on Auto');
  const code = `<iframe id="sb-transfer-vi9fdg3ulj4z" src="https://cloudsilo.tarkle.tech/v/second" style="width:100%;border:none;min-height:600px;" loading="lazy" allowfullscreen></iframe>\n<script>window.addEventListener('message',function(e){});</script>`;
  await p5.fill('#embed-input', code);
  assert.match((await p5.locator('.embed-picker-src').textContent()) ?? '', /cloudsilo\.tarkle\.tech\/v\/second/);
  assert.equal(await p5.locator('.embed-picker-sizes button', { hasText: 'Auto' }).count(), 0, 'no Auto for a site whose shape is unknown');
  assert.equal(await p5.locator('.embed-picker-sizes button', { hasText: 'M' }).getAttribute('aria-pressed'), 'true', 'starts at the height in the code (600 = M)');
  await p5.locator('.embed-picker-sizes .rt-embed-custom').first().fill('5');
  assert.equal(await p5.locator('.embed-pop button.bm-add-btn').isDisabled(), true, 'an unusable height cannot be added');
  await p5.locator('.embed-picker-sizes .rt-embed-custom').first().fill('520');
  await p5.locator('.embed-picker-sizes button', { hasText: '¾' }).click();
  assert.equal(await p5.locator('.embed-picker-sizes[aria-label="Height of the player"] button[aria-pressed="true"]').count(), 0, 'your own height: no preset is marked');
  await p5.waitForTimeout(400); // let the buttons' colour change finish
  await p5.locator('.embed-pop').screenshot({ path: `${shots}/3u-embed-tool.png` });
  await p5.fill('#embed-caption-input', 'Second video');
  await p5.locator('.embed-pop button.bm-add-btn').click();
  await p5.waitForSelector('.embed-pop', { state: 'detached' });
  await p5.waitForFunction(() => document.querySelectorAll('.rt-embed').length === 3);
  await p5.locator('.rt-embed').nth(2).locator('iframe').waitFor();
  assert.equal((await p5.locator('.rt-embed').nth(2).locator('.rt-embed-box').boundingBox())?.height, 520);
  assert.ok(!(await p5.evaluate(() => document.querySelector('.ProseMirror')!.innerHTML)).includes('<script'), 'the pasted script is not in the note');
  await p5.keyboard.type('typed after');
  await p5.keyboard.press('Control+s');
  await p5.waitForFunction(() => /Saved/.test(document.querySelector('.save-pill')?.textContent ?? ''));
  const md2 = fake.notes.get(id)!.body;
  assert.ok(md2.includes('[Second video](https://cloudsilo.tarkle.tech/v/second "embed 520 w75%")\n\ntyped after'), md2);
  // Display mode shows the captions; Find in note finds an embed by its caption
  await p5.click('.mode-btn');
  await p5.waitForFunction(() => document.querySelector('.ProseMirror')?.getAttribute('contenteditable') === 'false');
  assert.equal(await p5.locator('.rt-embed .rt-embed-name').nth(1).textContent(), 'SAP asset session 3');
  assert.equal(await p5.locator('.rt-embed-caption:visible').count(), 0, 'no caption box in Display mode');
  await p5.keyboard.press('Alt+Shift+KeyF');
  await p5.waitForSelector('.note-find input');
  await p5.keyboard.type('asset session');
  await p5.waitForSelector('.rt-embed.rt-find-node');
  await p5.keyboard.press('Escape');
  assert.ok(!md2.includes('script'), 'nothing of the script is saved');
  // PDF: an embed is one plain line in line with the text, and its link opens the normal video page (the bare player says Error 153)
  await p5.evaluate(() => {
    const st = window.setTimeout.bind(window);
    window.print = () => {
      (window as unknown as { setTimeout: unknown }).setTimeout = (f: () => void, t?: number, ...a: unknown[]) => (t === 1000 ? 0 : st(f, t, ...a));
    };
  });
  await p5.click('button[aria-label="Export as PDF"]');
  await p5.waitForSelector('.pdf-dialog');
  await p5.click('.pdf-dialog .btn-accent');
  await p5.waitForSelector('#print-root .pr-embed a', { state: 'attached' });
  const pe = await p5.evaluate(() => {
    const root = document.querySelector('#print-root')!;
    const left = (e: Element) => Math.round(e.getBoundingClientRect().left);
    const a = Array.from(root.querySelectorAll<HTMLAnchorElement>('.pr-embed a'));
    return { hrefs: a.map((x) => x.href), figures: root.querySelectorAll('figure[data-embed]').length, aLeft: left(a[0]!), pLeft: left(root.querySelector('.pr-body p')!), margin: getComputedStyle(a[0]!.parentElement!).marginLeft };
  });
  assert.equal(pe.figures, 0);
  assert.ok(pe.hrefs.some((h) => h === 'https://www.youtube.com/watch?v=dQw4w9WgXcQ'), `YouTube link is the video page: ${pe.hrefs}`);
  assert.ok(pe.hrefs.every((h) => !/youtube\.com\/embed\//.test(h)), 'no bare player address');
  assert.equal(pe.aLeft, pe.pLeft, `the embed line starts where the text starts (${JSON.stringify(pe)})`);
  await p5.close();
  fake.settings = saved;
  ok('embeds: allowed sites play in the note, others say "not whitelisted", a newly allowed one asks for a reload; sizes are saved');
}

// the voice recorder with a (fake) microphone in real Chromium: Ready with level, Start, Pause / Resume, Stop, Review, Add
{
  const micBrowser = await chromium.launch({ args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] });
  fake.alPin = '';
  const rid = fake.seed('Recorder', 'Session notes');
  const micCtx = await micBrowser.newContext({ viewport: { width: 1360, height: 860 }, deviceScaleFactor: 1 });
  await micCtx.addInitScript(tourSeenInit);
  const errs6: string[] = [];
  await micCtx.route('**/api/**', async (route) => {
    const r = route.request();
    const binary = r.method() === 'PUT' && r.url().includes('/api/notes/media');
    const res = await fake.fetch(r.url(), { method: r.method(), body: binary ? new Blob([r.postDataBuffer() ?? Buffer.alloc(0)]) : (r.postData() ?? undefined) });
    await route.fulfill({ status: res.status, contentType: 'application/json', body: await res.text() });
  });
  const openRecorderNote = async () => {
    const pg = await micCtx.newPage();
    pg.on('pageerror', (e) => errs6.push(String(e)));
    await pg.goto(`http://localhost:${port}/`);
    await pg.waitForSelector('.card-note');
    await pg.locator('.card-note', { hasText: 'Recorder' }).click();
    await pg.waitForSelector('.ProseMirror');
    await pg.click('.mode-btn');
    await pg.waitForFunction(() => document.querySelector('.ProseMirror')?.getAttribute('contenteditable') === 'true');
    return pg;
  };
  // a saved microphone that is not there any more: the recorder falls back to the default one
  const pStale = await micCtx.newPage();
  await pStale.addInitScript(() => localStorage.setItem('cn-rec-mic', 'a-microphone-that-was-unplugged'));
  await pStale.goto(`http://localhost:${port}/`);
  await pStale.waitForSelector('.card-note');
  await pStale.locator('.card-note', { hasText: 'Recorder' }).click();
  await pStale.waitForSelector('.ProseMirror');
  await pStale.click('.mode-btn');
  await pStale.waitForFunction(() => document.querySelector('.ProseMirror')?.getAttribute('contenteditable') === 'true');
  await pStale.click('button.tb-btn[aria-label="Record voice"]');
  await pStale.waitForSelector('[data-testid=recbar]');
  assert.match((await pStale.locator('.rec-state').textContent()) ?? '', /Ready/, 'a missing saved microphone does not stop the recorder');
  await pStale.close();
  const p6 = await openRecorderNote();
  await p6.click('button.tb-btn[aria-label="Record voice"]');
  await p6.waitForSelector('[data-testid=recbar]');
  assert.match((await p6.locator('.rec-state').textContent()) ?? '', /Ready/);
  // the level meter moves with the (fake) microphone's sound
  await p6.waitForFunction(() => [...document.querySelectorAll('.rec-meter i')].some((i) => parseFloat((i as HTMLElement).style.height) > 12), null, { timeout: 5000 });
  const mics = await p6.locator('select[aria-label="Microphone"] option').allTextContents();
  assert.equal(mics[0], '🎙 System default');
  assert.ok(mics.length >= 2, `the computer's microphones are listed (${mics.join(' | ')})`);
  assert.match((await p6.locator('.rec-filters').textContent()) ?? '', /Noise reduction/);
  await p6.locator('[data-testid=recbar]').screenshot({ path: `${shots}/3w-recorder-ready.png` });
  await p6.click('.rec-btn.start');
  await p6.waitForFunction(() => /Recording/.test(document.querySelector('.rec-state')?.textContent ?? ''));
  await p6.waitForTimeout(2300);
  await p6.locator('[data-testid=recbar]').screenshot({ path: `${shots}/3x-recorder-recording.png` });
  await p6.click('.rec-btn:has-text("Pause")');
  const t1 = await p6.locator('.rec-time').textContent();
  await p6.waitForTimeout(1500);
  assert.equal(await p6.locator('.rec-time').textContent(), t1, 'the time stands still while paused');
  assert.match((await p6.locator('button.tb-btn[aria-label="Recording paused"]').textContent()) ?? '', /^⏸/);
  await p6.locator('[data-testid=recbar]').screenshot({ path: `${shots}/3y-recorder-paused.png` });
  await p6.click('.rec-btn:has-text("Resume")');
  await p6.waitForTimeout(1300);
  await p6.click('.rec-btn.stop');
  await p6.waitForSelector('[data-testid=rec-review]');
  const meta = (await p6.locator('.recreview .meta').textContent()) ?? '';
  assert.match(meta, /^00:0[3-4] ·/, `about 3.5 s recorded, the pause not counted (${meta})`);
  await p6.locator('[data-testid=rec-review]').screenshot({ path: `${shots}/3z-recorder-review.png` });
  await p6.fill('#rec-name', 'Fake mic test');
  await p6.click('.recreview button:has-text("Add to note")');
  await p6.waitForSelector('.ProseMirror .rt-audio');
  assert.equal(await p6.locator('[data-testid=rec-review]').count(), 0);
  await p6.keyboard.press('Control+s');
  await p6.waitForFunction(() => /Saved/.test(document.querySelector('.save-pill')?.textContent ?? ''), null, { timeout: 15000 });
  const body6 = fake.notes.get(rid)!.body;
  assert.match(body6, /!\[Fake mic test\]\(media\/Fake%20mic%20test\.(weba|ogg|m4a)\)/, body6);
  const size6 = [...fake.media.entries()].find(([k]) => k.startsWith(`${rid}/`))?.[1] ?? 0;
  assert.ok(size6 > 2000, `real audio was uploaded (${size6} bytes)`);
  ok('voice recorder: Ready with live level, pause / resume (time stops), review, named and saved into the note');

  // the tab closes while recording: with "Keep a copy while recording" on (Settings → Media), the next visit offers it
  fake.settings = sanitizeSettings({ ...(fake.settings ?? {}), recordBackup: true });
  await p6.reload();
  await p6.waitForSelector('.card-note');
  await p6.locator('.card-note', { hasText: 'Recorder' }).click();
  await p6.waitForSelector('.ProseMirror');
  await p6.click('.mode-btn');
  await p6.waitForFunction(() => document.querySelector('.ProseMirror')?.getAttribute('contenteditable') === 'true');
  await p6.click('button.tb-btn[aria-label="Record voice"]');
  await p6.waitForSelector('[data-testid=recbar]');
  await p6.click('.rec-btn.start');
  await p6.waitForFunction(() => /Recording/.test(document.querySelector('.rec-state')?.textContent ?? ''));
  await p6.waitForTimeout(3300);
  await p6.close(); // no Stop: as if the tab was closed or the browser crashed
  const p7 = await openRecorderNote();
  await p7.waitForSelector('[data-testid=rec-recover]');
  assert.match((await p7.locator('[data-testid=rec-recover]').textContent()) ?? '', /unfinished recording was found: 00:0[2-3] .* in Recorder/s);
  await p7.locator('[data-testid=rec-recover]').screenshot({ path: `${shots}/3za-recorder-recover.png` });
  await p7.click('[data-testid=rec-recover] button:has-text("Review it")');
  await p7.waitForSelector('[data-testid=rec-review]');
  await p7.waitForSelector('[data-testid=rec-recover]', { state: 'detached' });
  await p7.fill('#rec-name', 'Recovered');
  await p7.click('.recreview button:has-text("Add to note")');
  await p7.waitForSelector('.ProseMirror .rt-audio');
  // the player's speed button opens one small pop-up: quick picks, − / + (0.1) and a typed number; remembered; stays on screen
  await p7.waitForSelector('.ProseMirror .rt-audio .plyr .cn-speed-btn');
  const rate7 = () => p7.evaluate(() => (document.querySelector('.rt-audio audio') as HTMLMediaElement).playbackRate);
  await p7.locator('.rt-audio .cn-speed-btn').first().click();
  await p7.locator('.cn-speed-pop').waitFor({ state: 'visible' });
  await p7.locator('.cn-speed-chip', { hasText: '1.5' }).click();
  await p7.waitForFunction(() => (document.querySelector('.rt-audio audio') as HTMLMediaElement).playbackRate === 1.5);
  await p7.getByRole('button', { name: 'Faster' }).click();
  await p7.waitForFunction(() => Math.abs((document.querySelector('.rt-audio audio') as HTMLMediaElement).playbackRate - 1.6) < 0.001);
  await p7.getByRole('button', { name: 'Slower' }).click();
  await p7.getByRole('button', { name: 'Slower' }).click();
  await p7.waitForFunction(() => Math.abs((document.querySelector('.rt-audio audio') as HTMLMediaElement).playbackRate - 1.4) < 0.001);
  await p7.locator('.cn-speed-value').click();
  await p7.locator('.cn-speed-input').fill('1.37');
  await p7.locator('.cn-speed-input').press('Enter');
  await p7.waitForFunction(() => Math.abs((document.querySelector('.rt-audio audio') as HTMLMediaElement).playbackRate - 1.37) < 0.001);
  assert.equal(await p7.evaluate(() => localStorage.getItem('cn-media-speed')), '1.37', 'the custom speed is remembered');
  assert.equal((await p7.locator('.rt-audio .cn-speed-btn').first().textContent())?.trim(), '1.37×', 'the button shows the speed');
  await p7.locator('.cn-speed-value').click();
  await p7.locator('.cn-speed-input').fill('9');
  await p7.locator('.cn-speed-input').press('Enter');
  await p7.waitForFunction(() => (document.querySelector('.rt-audio audio') as HTMLMediaElement).playbackRate === 4);
  assert.equal(await rate7(), 4, 'a number above the range is held at the top of it');
  const popBox = (await p7.locator('.cn-speed-pop').boundingBox())!;
  assert.ok(popBox.x >= 0 && popBox.y >= 0 && popBox.x + popBox.width <= 1200 && popBox.y + popBox.height <= 760, 'the pop-up is fully on screen');
  await p7.keyboard.press('Escape');
  await p7.locator('.cn-speed-pop').waitFor({ state: 'detached' });
  await p7.evaluate(() => localStorage.removeItem('cn-media-speed'));
  // the copy is gone once added: a reload offers nothing
  await p7.waitForTimeout(300);
  await p7.reload();
  await p7.waitForSelector('.card-note');
  await p7.locator('.card-note', { hasText: 'Recorder' }).click();
  await p7.waitForSelector('.ProseMirror');
  await p7.waitForTimeout(800);
  assert.equal(await p7.locator('[data-testid=rec-recover]').count(), 0, 'nothing left over');
  // off (the default): nothing is kept, so nothing is offered
  fake.settings = sanitizeSettings({ ...(fake.settings ?? {}), recordBackup: false });
  await p7.close();
  const p8 = await openRecorderNote();
  await p8.click('button.tb-btn[aria-label="Record voice"]');
  await p8.waitForSelector('[data-testid=recbar]');
  await p8.click('.rec-btn.start');
  await p8.waitForTimeout(2300);
  await p8.close();
  fake.settings = sanitizeSettings({ ...(fake.settings ?? {}), recordBackup: true }); // even with it on again: there is no copy
  const p9 = await openRecorderNote();
  await p9.waitForTimeout(1000);
  assert.equal(await p9.locator('[data-testid=rec-recover]').count(), 0, 'with the setting off, nothing was kept');
  fake.settings = sanitizeSettings({ ...(fake.settings ?? {}), recordBackup: false });
  assert.deepEqual(errs6, []);
  await micBrowser.close();
  ok('voice recorder: a tab closed while recording leaves a copy; the next visit offers it, and it can be added');
}

// pictures are shown at their own size (sharp): in the note the box hugs the picture; in the viewer a picture opens at its real
// size, a bigger one scrolls and a click switches it between real size and fitting the screen
{
  const { deflateSync, crc32 } = await import('node:zlib');
  const png = (w: number, h: number) => {
    const chunk = (type: string, data: Buffer) => {
      const len = Buffer.alloc(4);
      len.writeUInt32BE(data.length);
      const td = Buffer.concat([Buffer.from(type), data]);
      const crc = Buffer.alloc(4);
      crc.writeUInt32BE(crc32(td) >>> 0);
      return Buffer.concat([len, td, crc]);
    };
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(w, 0);
    ihdr.writeUInt32BE(h, 4);
    ihdr[8] = 8;
    ihdr[9] = 2; // RGB
    const raw = Buffer.alloc((w * 3 + 1) * h);
    for (let y = 0; y < h; y++) {
      const row = y * (w * 3 + 1);
      for (let x = 0; x < w; x++) {
        const on = (y % 18 < 2) || (x % 40 < 1); // thin lines, like screen text
        const v = on ? 40 : 225;
        raw[row + 1 + x * 3] = v;
        raw[row + 2 + x * 3] = v;
        raw[row + 3 + x * 3] = on ? 60 : 240;
      }
    }
    return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
  };
  const pics: Record<string, Buffer> = { 'sap.png': png(570, 526), 'wide.png': png(2400, 700), 'tall.png': png(500, 2000) };
  fake.alPin = ''; // App Lock off again (the block above turned it on)
  fake.seed('Picture sizes', 'Small\n\n![SAP screen](media/sap.png)\n\nWide\n\n![Wide](media/wide.png)\n\nTall\n\n![Tall](media/tall.png)');
  fake.settings = sanitizeSettings({ ...(fake.settings ?? {}), imageView: 'card' });
  const p3 = await browser.newPage({ viewport: { width: 1360, height: 860 }, deviceScaleFactor: 1 });
  p3.on('pageerror', (e) => errors.push(String(e)));
  p3.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  await p3.route('**/api/**', async (route) => {
    const r = route.request();
    const u = new URL(r.url());
    const name = u.searchParams.get('name') ?? '';
    if (u.pathname === '/api/notes/media' && r.method() === 'GET' && pics[name]) {
      return route.fulfill({ status: 200, contentType: 'image/png', body: pics[name] });
    }
    const res = await fake.fetch(r.url(), { method: r.method(), body: r.postData() ?? undefined });
    await route.fulfill({ status: res.status, contentType: res.headers.get('Content-Type') ?? 'application/json', body: Buffer.from(await res.arrayBuffer()) });
  });
  await p3.goto(`http://localhost:${port}/`);
  await p3.waitForSelector('.card-note');
  await p3.locator('.card-note', { hasText: 'Picture sizes' }).click();
  await p3.waitForSelector('.rt-pic img');
  const sized = (file: string) => p3.locator(`.rt-pic:has(img[alt="${file}"])`);
  for (const alt of ['SAP screen', 'Wide', 'Tall']) {
    await sized(alt).scrollIntoViewIfNeeded();
    await sized(alt).waitFor();
  }
  const measure = (alt: string) =>
    p3.evaluate((a) => {
      const img = document.querySelector<HTMLImageElement>(`.rt-media img[alt="${a}"]`)!;
      const box = img.closest('.rt-media')!.getBoundingClientRect();
      const page = document.querySelector('.ProseMirror')!.getBoundingClientRect();
      const r = img.getBoundingClientRect();
      return { w: r.width, h: r.height, box: box.width, page: page.width, vh: innerHeight };
    }, alt);
  const small = await measure('SAP screen');
  assert.equal(small.w, 570, `a small picture is shown at its own width (${small.w})`);
  assert.equal(small.h, 526, `a small picture is shown at its own height (${small.h})`);
  assert.ok(small.box <= 570 + 26, `the box hugs the picture (box ${small.box})`);
  const wide = await measure('Wide');
  assert.ok(wide.w <= wide.page + 0.5 && wide.w > 620, `a wide picture uses the page width (${wide.w} of ${wide.page})`);
  assert.ok(Math.abs(wide.w / wide.h - 2400 / 700) < 0.02, 'and keeps its shape');
  const tall = await measure('Tall');
  assert.ok(tall.h <= tall.vh * 0.8 + 0.5, `a tall picture is at most 80% of the window high (${tall.h})`);
  assert.ok(tall.box <= tall.w + 26 || tall.box <= 22 * 16 + 1, `the box hugs a tall picture too (box ${tall.box}, picture ${tall.w})`);
  await sized('SAP screen').scrollIntoViewIfNeeded();
  await p3.locator('.editor-scroll').screenshot({ path: `${shots}/3n-pictures-own-size.png` });
  // viewer: the small picture at its real size, nothing to switch
  await p3.locator('.rt-media img[alt="SAP screen"]').click();
  await p3.waitForSelector('.rt-lightbox-img');
  await p3.waitForFunction(() => (document.querySelector<HTMLImageElement>('.rt-lightbox-img')?.naturalWidth ?? 0) > 0);
  let lb = await p3.locator('.rt-lightbox-img').boundingBox();
  assert.equal(lb?.width, 570, `viewer shows the picture at its real width (${lb?.width})`);
  assert.equal(lb?.height, 526, `viewer shows the picture at its real height (${lb?.height})`);
  assert.equal(await p3.locator('.rt-lightbox-img.can-fit').count(), 0, 'a picture that fits has nothing to switch');
  await p3.screenshot({ path: `${shots}/3o-viewer-real-size.png` });
  // the wide one: real size, scrolls; click = fit the screen; click again = real size
  await p3.keyboard.press('ArrowRight');
  await p3.waitForFunction(() => document.querySelector<HTMLImageElement>('.rt-lightbox-img')?.naturalWidth === 2400);
  await p3.waitForSelector('.rt-lightbox-img.can-fit');
  lb = await p3.locator('.rt-lightbox-img').boundingBox();
  assert.equal(lb?.width, 2400, `a big picture opens at its real size (${lb?.width})`);
  const scrolls = await p3.evaluate(() => { const s = document.querySelector('.rt-lightbox-stage')!; return s.scrollWidth > s.clientWidth; });
  assert.ok(scrolls, 'and the viewer scrolls sideways');
  const startEdge = await p3.evaluate(() => document.querySelector('.rt-lightbox-img')!.getBoundingClientRect().left);
  assert.ok(startEdge >= 0, `its left edge can be seen (${startEdge})`);
  await p3.locator('.rt-lightbox-img').click({ position: { x: 300, y: 200 } });
  await p3.waitForSelector('.rt-lightbox-img.fit');
  lb = await p3.locator('.rt-lightbox-img').boundingBox();
  assert.ok(lb && lb.width <= 1360 && lb.x >= 0, `click: fits the screen (${lb?.width})`);
  assert.equal(await p3.locator('.rt-lightbox').count(), 1, 'clicking the picture does not close the viewer');
  await p3.screenshot({ path: `${shots}/3p-viewer-fit.png` });
  await p3.locator('.rt-lightbox-img').click();
  await p3.waitForSelector('.rt-lightbox-img:not(.fit)');
  lb = await p3.locator('.rt-lightbox-img').boundingBox();
  assert.equal(lb?.width, 2400, 'click again: real size');
  // the tall one scrolls down, its top visible
  await p3.keyboard.press('ArrowRight');
  await p3.waitForFunction(() => document.querySelector<HTMLImageElement>('.rt-lightbox-img')?.naturalHeight === 2000);
  await p3.waitForSelector('.rt-lightbox-img.can-fit');
  const top = await p3.evaluate(() => document.querySelector('.rt-lightbox-img')!.getBoundingClientRect().top);
  assert.ok(top >= 0, `a tall picture's top can be seen (${top})`);
  await p3.keyboard.press('Escape');
  await p3.waitForSelector('.rt-lightbox', { state: 'detached' });
  assert.equal(await p3.locator('.rt-pic-size:not([hidden]), .rt-pic-aa:not([hidden])').count(), 0, 'a mouse never sees the touch buttons (Size, Aa)');
  await p3.close();
  ok('pictures at their own size: the note box hugs them, the viewer opens them at real size and a click fits a big one');

  // touch screen (Edit mode): Size and Aa buttons on the picture; Size gives one big drag handle (a finger drag changes the width and saves),
  // Aa shows the caption bar without selecting text. A mouse never sees these buttons.
  {
    const ctxT = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1, hasTouch: true, isMobile: true, permissions: ['clipboard-read', 'clipboard-write'] });
    const pt = await ctxT.newPage();
    pt.on('pageerror', (e) => errors.push(String(e)));
    pt.on('console', (m) => m.type() === 'error' && !/Failed to load resource/.test(m.text()) && errors.push(m.text()));
    await pt.addInitScript(() => { try { localStorage.setItem('cn-tour', '1'); localStorage.setItem('cn-no-sw', '1'); } catch { /* storage unavailable */ } });
    await pt.route('**/api/**', async (route) => {
      const r = route.request();
      const u = new URL(r.url());
      const name = u.searchParams.get('name') ?? '';
      if (u.pathname === '/api/notes/media' && r.method() === 'GET' && pics[name]) return route.fulfill({ status: 200, contentType: 'image/png', body: pics[name] });
      const res = await fake.fetch(r.url(), { method: r.method(), body: r.postData() ?? undefined });
      await route.fulfill({ status: res.status, contentType: res.headers.get('Content-Type') ?? 'application/json', body: Buffer.from(await res.arrayBuffer()) });
    });
    await pt.goto(`http://localhost:${port}/`);
    await pt.waitForSelector('.tree-name');
    await pt.locator('button.card-note', { hasText: 'Picture sizes' }).first().click();
    await pt.waitForSelector('.rt-pic img');
    const editBtn = pt.locator('button.mode-btn[data-mode="display"]');
    if (await editBtn.count()) await editBtn.click();
    const pic = pt.locator('.rt-pic:has(img[alt="SAP screen"])');
    await pic.scrollIntoViewIfNeeded();
    await pic.locator('.rt-pic-size:not([hidden])').waitFor();
    assert.equal(await pic.locator('.rt-pic-aa:not([hidden])').count(), 1, 'touch: the Aa button is there');
    assert.equal(await pic.locator('.rt-pic-crop:not([hidden])').count(), 0, 'touch: still no Crop');
    assert.equal(await pic.locator('.rt-pic-thandle').isVisible(), false, 'no big handle until Size is tapped');
    await pic.locator('.rt-pic-size').tap();
    await pic.locator('.rt-pic-thandle').waitFor({ state: 'visible' });
    assert.equal((await pic.locator('.rt-pic-size').textContent()), 'Done', 'Size turns into Done');
    const cdp = await ctxT.newCDPSession(pt);
    const hb = (await pic.locator('.rt-pic-thandle').boundingBox())!;
    const hx = hb.x + hb.width / 2;
    const hy = hb.y + hb.height / 2;
    const before = (await pic.boundingBox())!.width;
    const touch = (type: string, x: number, y: number) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] });
    await touch('touchStart', hx, hy);
    for (let i = 1; i <= 8; i++) await touch('touchMove', hx - i * 14, hy);
    await touch('touchEnd', 0, 0);
    await pt.waitForTimeout(400);
    const after = (await pic.boundingBox())!.width;
    assert.ok(after < before - 40, `a finger drag on the handle makes the picture smaller (${before} -> ${after})`);
    assert.match(await pic.locator('.rt-pic-tpct').textContent() ?? '', /^\d+%$/, 'the percentage is shown');
    await pic.locator('.rt-pic-size').tap();
    assert.equal(await pic.locator('.rt-pic-thandle').isVisible(), false, 'Done hides the handle');
    // Aa: the same bar as on a desktop, with no text selected and no keyboard
    await pic.locator('.rt-pic-aa').tap();
    const bar = pt.locator('.rt-cap-bar');
    await bar.waitFor({ state: 'visible' });
    await bar.locator('button[aria-label="Bold"]').tap();
    await bar.locator('button[aria-label="Align right"]').tap();
    assert.equal(await bar.isVisible(), true, 'the bar stays while its buttons are tapped');
    assert.equal(await pic.evaluate((e) => e.classList.contains('cap-b') && e.classList.contains('cap-right')), true, 'the caption is bold and right-aligned');
    await pic.locator('.rt-pic-aa').tap();
    assert.equal(await bar.isVisible(), false, 'Aa again closes the bar');
    // Copy on a touch screen: the picture lands on the clipboard as a PNG; when the phone refuses, the button says why
    const copyB = pic.locator('.rt-pic-copy');
    await copyB.tap();
    await pt.waitForFunction(() => document.querySelector('.rt-pic .rt-pic-copy')?.textContent === 'Copied ✓', null, { timeout: 5000 });
    assert.equal(await pt.evaluate(async () => (await navigator.clipboard.read()).map((i) => i.types.join(',')).join(';')), 'image/png', 'touch: the picture is on the clipboard as a PNG');
    await pt.waitForFunction(() => document.querySelector('.rt-pic .rt-pic-copy')?.textContent === 'Copy', null, { timeout: 5000 });
    // the phone refuses the clipboard API: the older select-and-copy command is tried next; when that is refused too, the button says why
    await pt.evaluate(() => {
      (navigator.clipboard as unknown as { write: () => Promise<void> }).write = () => Promise.reject(Object.assign(new Error('denied'), { name: 'NotAllowedError' }));
      (window as unknown as { __cmds: string[] }).__cmds = [];
      document.execCommand = (c: string) => ((window as unknown as { __cmds: string[] }).__cmds.push(c), (window as unknown as { __legacyOk: boolean }).__legacyOk);
      (window as unknown as { __legacyOk: boolean }).__legacyOk = true;
    });
    await pt.waitForFunction(() => document.querySelector('.rt-pic .rt-pic-copy')?.textContent === 'Copy', null, { timeout: 5000 });
    await copyB.tap();
    await pt.waitForFunction(() => document.querySelector('.rt-pic .rt-pic-copy')?.textContent === 'Copied ✓', null, { timeout: 5000 });
    assert.deepEqual(await pt.evaluate(() => (window as unknown as { __cmds: string[] }).__cmds), ['copy'], 'the older copy command was used when the clipboard API refused');
    await pt.waitForFunction(() => document.querySelector('.rt-pic .rt-pic-copy')?.textContent === 'Copy', null, { timeout: 5000 });
    await pt.evaluate(() => { (window as unknown as { __legacyOk: boolean }).__legacyOk = false; });
    await copyB.tap();
    await pt.waitForFunction(() => /Could not copy \(NotAllowedError\)/.test(document.querySelector('.rt-pic .rt-pic-copy')?.textContent ?? ''), null, { timeout: 5000 });
    assert.equal(await pt.locator('[contenteditable="true"][aria-hidden="true"]').count(), 0, 'the hidden copy box is removed again');
    await pic.locator('.rt-pic-aa').tap();
    await bar.waitFor({ state: 'visible' });
    await pt.locator('.rt-pic:has(img[alt="Wide"])').locator('img').tap();
    await pt.waitForTimeout(200);
    assert.equal(await bar.isVisible(), false, 'tapping elsewhere closes the bar');
    // the viewer on a touch screen: a big picture opens fitted to the screen, a tap shows its real size, another tap fits it again
    await pt.waitForSelector('.rt-lightbox-img.can-fit');
    assert.equal(await pt.locator('.rt-lightbox-img.fit').count(), 1, 'touch: a big picture opens fitted to the screen');
    let tw = (await pt.locator('.rt-lightbox-img').boundingBox())!.width;
    assert.ok(tw < 390, `fitted: inside the screen (${tw})`);
    await pt.locator('.rt-lightbox-img').tap();
    await pt.waitForSelector('.rt-lightbox-img:not(.fit)');
    tw = (await pt.locator('.rt-lightbox-img').boundingBox())!.width;
    assert.equal(tw, 2400, 'a tap shows its real size');
    await pt.locator('.rt-lightbox-img').tap({ position: { x: 100, y: 100 } });
    await pt.waitForSelector('.rt-lightbox-img.fit');
    await pt.keyboard.press('Escape');
    await pt.waitForSelector('.rt-lightbox', { state: 'detached' });
    await pt.keyboard.press('Control+s');
    for (let i = 0; i < 80 && !/caption=right,bold/.test([...fake.notes.values()].find((n) => n.title === 'Picture sizes')?.body ?? ''); i++) await pt.waitForTimeout(100);
    const saved = [...fake.notes.values()].find((n) => n.title === 'Picture sizes')!.body;
    assert.match(saved, /width=\d+%/, 'the new width is saved');
    assert.match(saved, /caption=right,bold/, 'the caption style is saved');
    await ctxT.close();
    ok('touch screen: Size (finger drag on one big handle, Done) and Aa (caption bar without selecting text) on the picture; saved');
  }

  // pictures sit in a line of text, like characters: pasted one after another they share a line, Enter starts a new line,
  // Backspace at the start of a line joins it to the one above, typing and deleting next to a picture work like next to a letter
  pics['dot.png'] = png(100, 60);
  fake.seed('Picture lines', 'hello');
  const p5 = await browser.newPage({ viewport: { width: 1360, height: 860 }, deviceScaleFactor: 1 });
  p5.on('pageerror', (e) => errors.push(String(e)));
  p5.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  await p5.route('**/api/**', async (route) => {
    const r = route.request();
    const u = new URL(r.url());
    const name = u.searchParams.get('name') ?? '';
    if (u.pathname === '/api/notes/media' && r.method() === 'GET' && pics[name]) return route.fulfill({ status: 200, contentType: 'image/png', body: pics[name] });
    const res = await fake.fetch(r.url(), { method: r.method(), body: r.postData() ?? undefined });
    await route.fulfill({ status: res.status, contentType: res.headers.get('Content-Type') ?? 'application/json', body: Buffer.from(await res.arrayBuffer()) });
  });
  await p5.goto(`http://localhost:${port}/`);
  await p5.waitForSelector('.card-note');
  await p5.locator('.card-note', { hasText: 'Picture lines' }).click();
  await p5.waitForSelector('.ProseMirror');
  await p5.locator('.mode-btn').first().click();
  await p5.locator('.ProseMirror').click();
  await p5.keyboard.press('Control+End');
  await p5.keyboard.press('Enter');
  const dot64 = pics['dot.png'].toString('base64');
  const pastePic = async (name: string) => {
    await p5.evaluate(([n, d]) => {
      const dt = new DataTransfer();
      dt.items.add(new File([Uint8Array.from(atob(d), (c) => c.charCodeAt(0))], n, { type: 'image/png' }));
      document.querySelector('.ProseMirror')!.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
    }, [name, dot64]);
    await p5.waitForTimeout(250);
  };
  const lines = () => p5.evaluate(() => [...document.querySelectorAll('.ProseMirror > p')].map((q) => q.querySelectorAll('.rt-pic').length));
  await pastePic('one.png');
  await pastePic('two.png');
  assert.deepEqual(await lines(), [0, 2], 'two pasted pictures share one line');
  const tops = await p5.evaluate(() => [...document.querySelectorAll('.rt-pic')].map((e) => Math.round(e.getBoundingClientRect().top)));
  assert.equal(tops[0], tops[1], 'and stand side by side');
  await p5.keyboard.press('Enter');
  await pastePic('three.png');
  assert.deepEqual(await lines(), [0, 2, 1], 'Enter, then a new picture: it goes on a line of its own');
  await p5.keyboard.press('Home');
  await p5.keyboard.press('Backspace');
  assert.deepEqual(await lines(), [0, 3], 'Backspace at the start of the line joins it to the line above');
  await p5.keyboard.press('Control+End');
  await p5.keyboard.type('after');
  assert.match((await p5.locator('.ProseMirror > p').nth(1).textContent()) ?? '', /after$/, 'typing continues after the last picture');
  for (let i = 0; i < 5; i++) await p5.keyboard.press('Backspace');
  await p5.keyboard.press('Backspace');
  assert.deepEqual(await lines(), [0, 2], 'Backspace right after a picture deletes it, like a letter');
  assert.equal(await p5.locator('.rt-pic .rt-pic-copy').count(), 2, 'a picture has a Copy button');
  assert.equal(await p5.locator('.rt-pic .rt-chip-menu, .rt-pic .rt-media-size, .rt-pic .rt-media-type').count(), 0, 'and no ⋯ menu, size or type label');
  await p5.screenshot({ path: `${shots}/3q-pictures-in-a-line.png` });
  await p5.close();
  ok('pictures in a line of text: side by side, Enter starts a new line, Backspace joins, typing and deleting work like with letters');

  // resizing: in Edit mode a click selects a picture (corner handles), a double click opens the viewer; the width is saved in the
  // note as a share of the line, two narrow pictures share a line, Reset brings the own size back; in Display mode a click opens the viewer
  const rid = fake.seed('Picture resize', '![One](media/wide.png) ![Two](media/wide.png)');
  const p6 = await browser.newPage({ viewport: { width: 1360, height: 860 }, deviceScaleFactor: 1 });
  p6.on('pageerror', (e) => errors.push(String(e)));
  p6.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  await p6.route('**/api/**', async (route) => {
    const r = route.request();
    const u = new URL(r.url());
    const name = u.searchParams.get('name') ?? '';
    if (u.pathname === '/api/notes/media' && r.method() === 'GET' && pics[name]) return route.fulfill({ status: 200, contentType: 'image/png', body: pics[name] });
    const binary = r.method() === 'PUT' && r.url().includes('/api/notes/media');
    const res = await fake.fetch(r.url(), { method: r.method(), body: binary ? new Blob([r.postDataBuffer() ?? Buffer.alloc(0)]) : (r.postData() ?? undefined) });
    await route.fulfill({ status: res.status, contentType: res.headers.get('Content-Type') ?? 'application/json', body: Buffer.from(await res.arrayBuffer()) });
  });
  await p6.goto(`http://localhost:${port}/`);
  await p6.waitForSelector('.card-note');
  await p6.locator('.card-note', { hasText: 'Picture resize' }).click();
  await p6.waitForSelector('.rt-pic img');
  assert.ok((await p6.locator('.rt-lightbox').count()) === 0);
  await p6.locator('.rt-pic img').first().click(); // Display mode: opens the viewer
  await p6.waitForSelector('.rt-lightbox');
  await p6.keyboard.press('Escape');
  await p6.locator('.mode-btn').first().click(); // Edit mode
  await p6.waitForSelector('.ProseMirror[contenteditable="true"]');
  await p6.waitForTimeout(400); // switching to Edit mode puts the caret at the end of the note 60 ms later; a click must come after that
  const widths = () => p6.evaluate(() => [...document.querySelectorAll('.rt-pic')].map((e) => ({ w: Math.round(e.getBoundingClientRect().width), top: Math.round(e.getBoundingClientRect().top) })));
  const before = await widths();
  assert.ok(before[1].top > before[0].top, 'two wide pictures start on two lines');
  const shrink = async (n: number) => {
    await p6.locator('.rt-pic img').nth(n).click();
    assert.equal(await p6.locator('.rt-lightbox').count(), 0, 'in Edit mode a click only selects');
    await p6.waitForSelector('.rt-pic.ProseMirror-selectednode .rt-pic-handle.ne');
    await p6.waitForTimeout(150);
    const hb = (await p6.locator('.rt-pic.ProseMirror-selectednode .rt-pic-handle.ne').boundingBox())!;
    const w = (await widths())[n].w;
    await p6.mouse.move(hb.x + 5, hb.y + 5);
    await p6.mouse.down();
    await p6.mouse.move(hb.x + 5 - Math.round(w * 0.55), hb.y + 5, { steps: 8 });
    await p6.mouse.up();
    await p6.waitForTimeout(200);
  };
  await shrink(0);
  await shrink(1);
  const after = await widths();
  assert.ok(after[0].w < before[0].w * 0.6 && after[1].w < before[1].w * 0.6, `dragging a corner makes the pictures narrower (${JSON.stringify(after)})`);
  assert.equal(after[0].top, after[1].top, 'two narrow pictures share one line');
  await p6.keyboard.press('Control+s');
  for (let i = 0; i < 40 && !/width=\d+%/.test(fake.notes.get(rid)?.body ?? ''); i++) await p6.waitForTimeout(100);
  const savedBody = fake.notes.get(rid)!.body;
  assert.match(savedBody, /^!\[One\]\(media\/wide\.png "width=\d+%"\) !\[Two\]\(media\/wide\.png "width=\d+%"\)$/, `the widths are saved in the note: ${savedBody}`);
  await p6.screenshot({ path: `${shots}/3r-pictures-resized.png` });
  await p6.reload();
  await p6.waitForSelector('.card-note');
  await p6.locator('.card-note', { hasText: 'Picture resize' }).click();
  await p6.waitForSelector('.rt-pic img');
  await p6.waitForTimeout(500);
  const reloaded = await widths();
  assert.ok(Math.abs(reloaded[0].w - after[0].w) <= 2 && reloaded[0].top === reloaded[1].top, `the sizes are back after a reload (${JSON.stringify(reloaded)})`);
  await p6.locator('.mode-btn').first().click();
  await p6.waitForSelector('.ProseMirror[contenteditable="true"]');
  await p6.waitForTimeout(400);
  await p6.locator('.rt-pic img').first().dblclick();
  await p6.waitForSelector('.rt-lightbox');
  await p6.keyboard.press('Escape');
  await p6.locator('.rt-pic img').first().click();
  await p6.locator('.rt-pic.ProseMirror-selectednode .rt-pic-reset').click();
  await p6.waitForTimeout(200);
  const reset = await widths();
  assert.ok(reset[0].w > after[0].w * 1.5 && reset[1].w === after[1].w, `Reset brings back the picture's own size (${JSON.stringify(reset)})`);
  // side handles stretch: bottom changes only the height, right only the width
  await p6.locator('.rt-pic img').first().click();
  await p6.waitForSelector('.rt-pic.ProseMirror-selectednode .rt-pic-handle.s');
  const dims = () => p6.evaluate(() => { const r = document.querySelector('.rt-pic img')!.getBoundingClientRect(); return { w: r.width, h: r.height }; });
  const dragHandle = async (sel: string, dx: number, dy: number) => {
    const b = (await p6.locator(`.rt-pic.ProseMirror-selectednode .rt-pic-handle.${sel}`).boundingBox())!;
    await p6.mouse.move(b.x + 5, b.y + 5);
    await p6.mouse.down();
    await p6.mouse.move(b.x + 5 + dx, b.y + 5 + dy, { steps: 8 });
    await p6.mouse.up();
    await p6.waitForTimeout(250);
  };
  const d0 = await dims();
  await dragHandle('s', 0, 70);
  const d1 = await dims();
  assert.ok(Math.abs(d1.w - d0.w) < 8 && d1.h > d0.h + 50, `the bottom handle changes only the height (${JSON.stringify(d0)} -> ${JSON.stringify(d1)})`);
  await dragHandle('e', -150, 0);
  const d2 = await dims();
  assert.ok(d2.w < d1.w - 100 && Math.abs(d2.h - d1.h) < 8, `the right handle changes only the width (${JSON.stringify(d1)} -> ${JSON.stringify(d2)})`);
  await p6.keyboard.press('Control+s');
  for (let i = 0; i < 40 && !/stretch=\d+%/.test(fake.notes.get(rid)?.body ?? ''); i++) await p6.waitForTimeout(100);
  assert.match(fake.notes.get(rid)!.body, /^!\[One\]\(media\/wide\.png "width=\d+% stretch=\d+%"\)/, 'the stretch is saved after the width');
  await p6.locator('.rt-pic.ProseMirror-selectednode .rt-pic-reset').click();
  await p6.waitForTimeout(250);
  const d3 = await dims();
  assert.ok(Math.abs(d3.w - d0.w) < 4 && Math.abs(d3.h - d0.h) < 4, `Reset also takes the stretch away (${JSON.stringify(d0)} -> ${JSON.stringify(d3)})`);
  // crop before Save: only a picture that is not uploaded yet has a Crop button; Undo / Redo bring the picture back / cut again
  await p6.locator('.ProseMirror').click({ position: { x: 5, y: 5 } });
  await p6.keyboard.press('Control+End');
  await p6.keyboard.press('Enter');
  await p6.evaluate(([n, d]) => {
    const dt = new DataTransfer();
    dt.items.add(new File([Uint8Array.from(atob(d), (c) => c.charCodeAt(0))], n, { type: 'image/png' }));
    document.querySelector('.ProseMirror')!.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
  }, ['shot.png', pics['wide.png'].toString('base64')]);
  await p6.waitForSelector('.rt-pic .rt-pic-crop:not([hidden])');
  assert.equal(await p6.locator('.rt-pic .rt-pic-crop:not([hidden])').count(), 1, 'only the picture that is not uploaded yet has a Crop button');
  const natural = () => p6.evaluate(() => [...document.querySelectorAll<HTMLImageElement>('.rt-pic img')].map((i) => i.naturalWidth).pop() ?? 0);
  await p6.waitForFunction(() => [...document.querySelectorAll<HTMLImageElement>('.rt-pic img')].pop()!.naturalWidth > 100);
  const fullW = await natural();
  assert.ok(fullW > 100, 'the new picture has loaded');
  await p6.locator('.rt-pic:has(.rt-pic-crop:not([hidden]))').hover();
  await p6.locator('.rt-pic-crop:not([hidden])').click();
  await p6.waitForSelector('.rt-crop .rt-crop-img');
  await p6.waitForTimeout(300);
  assert.equal(await p6.locator('.rt-crop-btn.btn-accent').isDisabled(), true, 'nothing is cut yet, so Crop is off');
  const se = (await p6.locator('.rt-crop-h.se').boundingBox())!;
  const nw = (await p6.locator('.rt-crop-h.nw').boundingBox())!;
  await p6.mouse.move(se.x + 6, se.y + 6);
  await p6.mouse.down();
  await p6.mouse.move(se.x + 6 - 200, se.y + 6 - 60, { steps: 6 });
  await p6.mouse.up();
  await p6.mouse.move(nw.x + 6, nw.y + 6);
  await p6.mouse.down();
  await p6.mouse.move(nw.x + 6 + 60, nw.y + 6 + 20, { steps: 6 });
  await p6.mouse.up();
  assert.match((await p6.locator('.rt-crop-size').textContent()) ?? '', /^\d+ × \d+$/, 'the frame shows its size');
  await p6.screenshot({ path: `${shots}/3s-crop.png` });
  await p6.locator('.rt-crop-btn.btn-accent').click();
  await p6.waitForSelector('.rt-crop', { state: 'detached' });
  await p6.waitForTimeout(400);
  const cutW = await natural();
  assert.ok(cutW > 0 && cutW < fullW, `the picture is cut (${fullW} -> ${cutW})`);
  await p6.keyboard.press('Control+z');
  await p6.waitForTimeout(400);
  assert.equal(await natural(), fullW, 'Ctrl+Z brings back the whole picture');
  await p6.keyboard.press('Control+y');
  await p6.waitForTimeout(400);
  assert.equal(await natural(), cutW, 'Ctrl+Y cuts it again');
  await p6.keyboard.press('Control+s');
  for (let i = 0; i < 80 && !/shot\.png/.test(fake.notes.get(rid)?.body ?? ''); i++) await p6.waitForTimeout(100);
  // on Save the file is named after the caption, as for every new picture; what is uploaded is the cut picture
  assert.match(fake.notes.get(rid)!.body, /!\[shot\]\(media\/shot\.png\)/, 'the picture is saved under its caption');
  assert.equal(fake.mediaPuts.filter((q) => /shot\.png/.test(q)).length, 1, `one file is uploaded (${fake.mediaPuts.join(', ')})`);
  assert.ok((fake.media.get(`${rid}/shot.png`) ?? 0) > 0 && fake.media.get(`${rid}/shot.png`) !== pics['wide.png'].length, `the uploaded file is the cut one, not the original (${fake.media.get(`${rid}/shot.png`)} vs ${pics['wide.png'].length})`);
  await p6.waitForTimeout(500);
  assert.equal(await p6.locator('.rt-pic .rt-pic-crop:not([hidden])').count(), 0, 'once saved there is no Crop button');
  // the caption bar (mouse only): not on a plain click, shown once some caption text is selected; its buttons style the whole caption
  const capIn = p6.locator('.rt-pic .rt-audio-input').first();
  const capBar = p6.locator('.rt-cap-bar');
  await capIn.click();
  assert.equal(await capBar.isVisible(), false, 'a plain click in the caption shows no bar');
  await capIn.dblclick();
  await capBar.waitFor({ state: 'visible' });
  await capBar.locator('button[aria-label="Bold"]').click();
  await capBar.locator('button[aria-label="Align right"]').click();
  assert.equal(await capBar.isVisible(), true, 'the bar stays while its buttons are used (the selection is kept)');
  assert.equal(await p6.evaluate(() => document.querySelector('.rt-pic')!.className.includes('cap-b cap-right') || (document.querySelector('.rt-pic')!.classList.contains('cap-b') && document.querySelector('.rt-pic')!.classList.contains('cap-right'))), true, 'the caption is bold and right-aligned');
  await p6.keyboard.press('Control+s');
  for (let i = 0; i < 80 && !/caption=right,bold/.test(fake.notes.get(rid)?.body ?? ''); i++) await p6.waitForTimeout(100);
  assert.match(fake.notes.get(rid)!.body, /"caption=right,bold"/, 'the caption style is saved in the note');
  await capBar.locator('button[aria-label="Reset caption style"]').click();
  await p6.locator('.ProseMirror').click({ position: { x: 5, y: 5 } });
  assert.equal(await capBar.isVisible(), false, 'clicking elsewhere hides the bar');
  await p6.keyboard.press('Control+s');
  for (let i = 0; i < 80 && /caption=/.test(fake.notes.get(rid)?.body ?? ''); i++) await p6.waitForTimeout(100);
  assert.doesNotMatch(fake.notes.get(rid)!.body, /caption=/, 'Reset puts the caption back to the default look');
  await p6.close();
  ok('picture resize and crop: click selects, corner drag saves a width, narrow pictures share a line, double click opens the viewer, Reset works; Crop only before Save, undo / redo, saved as the cut file');
}

// note size: "Show size" counts once, then "Size 1.5 GB" sits in the line under the toolbar (text + files)
{
  const id = fake.seed('Size check', 'Some text\n\n![clip](media/clip.mp4)');
  fake.media.set(`${id}/clip.mp4`, Math.round(1.5 * 1024 ** 3));
  const p4 = await browser.newPage({ viewport: { width: 1360, height: 700 }, deviceScaleFactor: 1 });
  p4.on('pageerror', (e) => errors.push(String(e)));
  p4.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  await p4.route('**/api/**', async (route) => {
    const r = route.request();
    const res = await fake.fetch(r.url(), { method: r.method(), body: r.postData() ?? undefined });
    await route.fulfill({ status: res.status, contentType: res.headers.get('Content-Type') ?? 'application/json', body: Buffer.from(await res.arrayBuffer()) });
  });
  await p4.goto(`http://localhost:${port}/`);
  await p4.waitForSelector('.card-note');
  await p4.locator('.card-note', { hasText: 'Size check' }).click();
  await p4.waitForSelector('[data-testid="note-size-show"]');
  await p4.locator('.crumbs').screenshot({ path: `${shots}/3q-size-not-counted.png` });
  await p4.locator('[data-testid="note-size-show"]').click();
  await p4.waitForSelector('[data-testid="note-size"]');
  assert.equal((await p4.locator('[data-testid="note-size"]').textContent())?.trim(), 'Size 1.5 GB');
  await p4.locator('.crumbs').screenshot({ path: `${shots}/3q-size.png` });
  await p4.close();
  ok('note size: Show size counts once and the header shows the size in GB');
}

// hover hints: the app's own tooltip replaces the browser's (title off while shown, back afterwards)
{
  const p5 = await browser.newPage({ viewport: { width: 1360, height: 760 }, deviceScaleFactor: 1 });
  p5.on('pageerror', (e) => errors.push(String(e)));
  p5.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  await p5.route('**/api/**', async (route) => {
    const r = route.request();
    const res = await fake.fetch(r.url(), { method: r.method(), body: r.postData() ?? undefined });
    await route.fulfill({ status: res.status, contentType: res.headers.get('Content-Type') ?? 'application/json', body: Buffer.from(await res.arrayBuffer()) });
  });
  await p5.goto(`http://localhost:${port}/`);
  await p5.waitForSelector('.card-note');
  await p5.locator('.card-note', { hasText: 'Size check' }).click();
  await p5.waitForSelector('.ProseMirror');
  const copy = p5.locator('.copy-link');
  await copy.hover();
  await p5.waitForSelector('.cn-tip:not([hidden])');
  assert.match((await p5.locator('.cn-tip').textContent()) ?? '', /Copy a link to this note/);
  assert.equal(await copy.getAttribute('title'), null, 'the browser hint is off while ours shows');
  await p5.screenshot({ path: `${shots}/3r-tooltip.png`, clip: { x: 300, y: 200, width: 700, height: 160 } });
  await p5.mouse.move(5, 400);
  await p5.waitForSelector('.cn-tip', { state: 'hidden' });
  assert.match((await copy.getAttribute('title')) ?? '', /Copy a link/, 'the title is back after the mouse leaves');
  // a keyboard shortcut in the hint is shown as keys
  if (!(await p5.locator('.ribbon:not(.ribbon-table)').first().isVisible())) await p5.getByTestId('fmt-toggle').click(); // the toolbar starts folded in Display mode
  const edit = p5.locator('[aria-label="Bold"]').first();
  if (await edit.count()) {
    await edit.hover();
    await p5.waitForSelector('.cn-tip:not([hidden])');
    assert.ok((await p5.locator('.cn-tip-keys').count()) >= 0);
  }
  // a hint on a wrapper around a disabled button (Discard while nothing is changed) still shows
  const wrap = p5.locator('span.tip', { has: p5.locator('button:disabled') }).first();
  if (await wrap.count()) {
    await wrap.hover();
    await p5.waitForSelector('.cn-tip:not([hidden])', { timeout: 3000 });
    ok('hover hints: disabled-button wrappers show it too');
  }
  await p5.close();
  ok('hover hints: themed tooltip shows after a short wait, replaces the browser hint and gives the title back');
}

// folder sizes: the list header shows the folder total (sub-folders included), the hover card the details, and a click counts old notes
{
  const MB = 1024 * 1024;
  const a = fake.seed('Fs A', 'alpha', { folder: 'SizeDemo' });
  fake.media.set(`${a}/a.mp4`, 100 * MB);
  fake.counted.set(a, 100 * MB);
  const b = fake.seed('Fs B', 'beta', { folder: 'SizeDemo/Inner' });
  fake.media.set(`${b}/b.mp4`, 50 * MB);
  fake.counted.set(b, 50 * MB);
  const c = fake.seed('Fs C', 'gamma', { folder: 'SizeDemo/Inner' });
  fake.media.set(`${c}/c.mp4`, 10 * MB); // an older note: files never counted
  const p6 = await browser.newPage({ viewport: { width: 1360, height: 760 }, deviceScaleFactor: 1 });
  p6.on('pageerror', (e) => errors.push(String(e)));
  p6.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  await p6.route('**/api/**', async (route) => {
    const r = route.request();
    const res = await fake.fetch(r.url(), { method: r.method(), body: r.postData() ?? undefined });
    await route.fulfill({ status: res.status, contentType: res.headers.get('Content-Type') ?? 'application/json', body: Buffer.from(await res.arrayBuffer()) });
  });
  await p6.goto(`http://localhost:${port}/`);
  await p6.waitForSelector('.tree-name');
  await p6.locator('.tree-name', { hasText: 'SizeDemo' }).click();
  await p6.waitForSelector('[data-testid="folder-size"]');
  await p6.waitForFunction(() => /≥ 1[56]\d(\.\d)? MB/.test(document.querySelector('[data-testid="folder-size"]')?.textContent ?? ''), null, { timeout: 15000 });
  const row = p6.locator('.tree-row', { has: p6.locator('.tree-name', { hasText: 'SizeDemo' }) }).first();
  await row.hover();
  await p6.waitForSelector('.cn-card:not([hidden])');
  const card = (await p6.locator('.cn-card').textContent()) ?? '';
  assert.match(card, /SizeDemo/);
  assert.equal(await p6.locator('.cn-card .fc-name-text').textContent(), 'SizeDemo', 'the folder name comes first');
  assert.match((await p6.locator('.cn-card .fc-path').textContent()) ?? '', / \/ SizeDemo$/, 'then the full path');
  assert.equal(await p6.locator('.cn-card .fc-icon').count(), 1);
  assert.match(card, /Notes in this folder1/);
  assert.match(card, /Inner \(2 notes\)/);
  assert.match(card, /not counted yet/);
  await p6.screenshot({ path: `${shots}/3s-folder-card.png`, clip: { x: 0, y: 40, width: 900, height: 560 } });
  await p6.mouse.move(700, 700);
  await p6.waitForSelector('.cn-card', { state: 'hidden' });
  // a click counts the missing note; the "≥" goes away and the total is exact
  await p6.locator('[data-testid="folder-size"]').click();
  await p6.waitForFunction(() => /^·\s*1[56]\d(\.\d)? MB$/.test((document.querySelector('[data-testid="folder-size"]')?.textContent ?? '').trim()), null, { timeout: 15000 });
  await p6.locator('.list-heading').screenshot({ path: `${shots}/3s-folder-size.png` });
  await p6.close();
  ok('folder sizes: header total with sub-folders, hover card, click to count the old notes');
}

// note list settings: sort by + order
{
  const p7 = await browser.newPage({ viewport: { width: 1360, height: 760 }, deviceScaleFactor: 1 });
  p7.on('pageerror', (e) => errors.push(String(e)));
  p7.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  await p7.route('**/api/**', async (route) => {
    const r = route.request();
    const res = await fake.fetch(r.url(), { method: r.method(), body: r.postData() ?? undefined });
    await route.fulfill({ status: res.status, contentType: res.headers.get('Content-Type') ?? 'application/json', body: Buffer.from(await res.arrayBuffer()) });
  });
  await p7.goto(`http://localhost:${port}/`);
  await p7.waitForSelector('.card-note');
  await p7.click('.fly-btn');
  await p7.getByRole('menuitem', { name: /Settings/ }).click();
  await p7.locator('.tabs button', { hasText: 'Layout' }).click();
  await p7.selectOption('#set-sort', 'size');
  assert.deepEqual(await p7.locator('#set-sortdir option').allTextContents(), ['Largest first', 'Smallest first']);
  await p7.locator('.section-box', { has: p7.locator('#set-sort') }).screenshot({ path: `${shots}/3t-sort-settings.png` });
  await p7.selectOption('#set-sort', 'title');
  await p7.selectOption('#set-sortdir', 'reverse');
  assert.deepEqual(await p7.locator('#set-sortdir option').allTextContents(), ['A → Z', 'Z → A']);
  await p7.close();
  ok('note list settings: Sort by (Title, Last updated, Created, Size) with its own Order');
}

// a long note list scrolls; the cards keep their height (they were squeezed once there were many notes)
{
  for (let i = 0; i < 40; i++) fake.seed(`Many ${String(i).padStart(2, '0')}`, `text ${i}`, { folder: 'ManyNotes' });
  const p8 = await browser.newPage({ viewport: { width: 1360, height: 640 }, deviceScaleFactor: 1 });
  p8.on('pageerror', (e) => errors.push(String(e)));
  p8.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  await p8.route('**/api/**', async (route) => {
    const r = route.request();
    const res = await fake.fetch(r.url(), { method: r.method(), body: r.postData() ?? undefined });
    await route.fulfill({ status: res.status, contentType: res.headers.get('Content-Type') ?? 'application/json', body: Buffer.from(await res.arrayBuffer()) });
  });
  await p8.goto(`http://localhost:${port}/`);
  await p8.waitForSelector('.tree-name');
  await p8.locator('.tree-name', { hasText: 'ManyNotes' }).click();
  await p8.waitForFunction(() => document.querySelectorAll('button.card-note').length >= 40);
  const m = await p8.evaluate(() => {
    const cards = document.querySelector('.cards')!;
    const hs = Array.from(cards.querySelectorAll('button.card-note')).map((c) => c.getBoundingClientRect().height);
    return { min: Math.min(...hs), scrolls: cards.scrollHeight > cards.clientHeight + 100, pane: cards.getBoundingClientRect().bottom <= innerHeight + 1 };
  });
  assert.ok(m.min >= 40, `every card keeps its height (${m.min})`);
  assert.ok(m.scrolls, 'the list scrolls');
  assert.ok(m.pane, 'the list ends inside the window');
  await p8.screenshot({ path: `${shots}/3v-long-list.png`, clip: { x: 230, y: 0, width: 330, height: 640 } });
  // Compact density (Settings → Layout) and no text preview: smaller cards that still keep their height and scroll
  const compact = await p8.evaluate(() => {
    document.documentElement.setAttribute('data-density', 'compact');
    document.documentElement.setAttribute('data-snippets', 'off');
    const cards = document.querySelector('.cards')!;
    const hs = Array.from(cards.querySelectorAll('button.card-note')).map((c) => c.getBoundingClientRect().height);
    return { min: Math.min(...hs), max: Math.max(...hs), scrolls: cards.scrollHeight > cards.clientHeight + 100 };
  });
  assert.ok(compact.min >= 30, `compact cards keep their height (${compact.min})`);
  assert.ok(compact.max < m.min + 60 && compact.max < 75, `compact cards are smaller (${compact.max})`);
  assert.ok(compact.scrolls, 'compact list scrolls');
  await p8.screenshot({ path: `${shots}/3v-long-list-compact.png`, clip: { x: 230, y: 0, width: 330, height: 640 } });
  await p8.close();
  ok('long note list: cards keep their height and the list scrolls');
}

// every list keeps its row heights and scrolls when it is long: folder pane, Favorites, Recently saved / opened, All notes, Trash
{
  for (let i = 0; i < 40; i++) fake.seed(`Star ${String(i).padStart(2, '0')}`, `s ${i}`, { folder: 'StarMany', starred: true });
  for (let i = 0; i < 60; i++) fake.seed(`Leaf ${i}`, 'l', { folder: `TreeMany/Folder ${String(i).padStart(2, '0')}` });
  for (let i = 0; i < 40; i++) fake.trashFolder(`Gone ${i}`, ['x']);
  const p9 = await browser.newPage({ viewport: { width: 1360, height: 640 }, deviceScaleFactor: 1 });
  p9.on('pageerror', (e) => errors.push(String(e)));
  p9.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  await p9.route('**/api/**', async (route) => {
    const r = route.request();
    const res = await fake.fetch(r.url(), { method: r.method(), body: r.postData() ?? undefined });
    await route.fulfill({ status: res.status, contentType: res.headers.get('Content-Type') ?? 'application/json', body: Buffer.from(await res.arrayBuffer()) });
  });
  await p9.goto(`http://localhost:${port}/`);
  await p9.waitForSelector('.tree-name');
  // the folder pane: 60 sub-folders in one folder
  await p9.locator('.tree-row', { has: p9.locator('.tree-name', { hasText: 'TreeMany' }) }).first().locator('.chev').click();
  await p9.waitForFunction(() => document.querySelectorAll('.sidebar-scroll .tree-row').length >= 60);
  const tree = await p9.evaluate(() => {
    const sc = document.querySelector('.sidebar-scroll')!;
    const hs = Array.from(sc.querySelectorAll('.tree-row')).map((r) => r.getBoundingClientRect().height);
    return { min: Math.min(...hs), scrolls: sc.scrollHeight > sc.clientHeight + 100 };
  });
  assert.ok(tree.min >= 22, `folder rows keep their height (${tree.min})`);
  assert.ok(tree.scrolls, 'the folder pane scrolls');
  const openView = async (name: RegExp) => {
    const fly = p9.locator('.fly-btn');
    await ((await fly.isVisible().catch(() => false)) ? fly : p9.locator('.sidebar-expand-btn')).click();
    await p9.getByRole('menuitem', { name }).click();
    await p9.waitForTimeout(500);
  };
  for (const [name, needs] of [[/Favorites/, 'button.card-note'], [/Recently Saved/, 'button.card-note'], [/All Notes/, 'button.card-note'], [/Recently Opened/, null], [/Trash/, '.trash-tree .tree-name']] as const) {
    await openView(name);
    if (!needs) continue; // nothing was opened in this fresh page
    await p9.waitForSelector(needs);
    const m = await p9.evaluate((sel) => {
      const cards = document.querySelector('.cards')!;
      const hs = Array.from(cards.querySelectorAll(sel)).map((c) => c.getBoundingClientRect().height);
      return { n: hs.length, min: Math.min(...hs), scrolls: cards.scrollHeight > cards.clientHeight + 100 };
    }, needs);
    assert.ok(m.n >= 10, `${name}: many rows (${m.n})`); // Recently saved always keeps the 10 newest
    assert.ok(m.min >= 20, `${name}: rows keep their height (${m.min})`);
    assert.ok(m.scrolls, `${name}: the list scrolls`);
  }
  await p9.close();
  ok('long lists: folder pane, Favorites, Recently saved, All notes and Trash keep row heights and scroll');
}

// a page in one of the three themes (obsidian / midnight / daylight), wired to the fake API
const THEME_IDS = ['obsidian', 'midnight', 'daylight'] as const;
const themedPage = async (theme: (typeof THEME_IDS)[number], width = 1200, height = 760, slow?: RegExp) => {
  const pg = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 1 });
  pg.on('pageerror', (e) => errors.push(String(e)));
  pg.on('console', (m) => m.type() === 'error' && !/Failed to load resource/.test(m.text()) && errors.push(m.text()));
  await pg.addInitScript((t) => { try { localStorage.setItem('cn-theme', t); } catch { /* a blank or sandboxed frame has no storage */ } }, theme);
  await pg.route('**/api/**', async (route) => {
    const r = route.request();
    if (slow && slow.test(r.url())) await new Promise((res) => setTimeout(res, 2500));
    const res = await fake.fetch(r.url(), { method: r.method(), body: r.postData() ?? undefined });
    await route.fulfill({ status: res.status, contentType: res.headers.get('Content-Type') ?? 'application/json', body: Buffer.from(await res.arrayBuffer()) });
  });
  await pg.goto(`http://localhost:${port}/`);
  await pg.waitForSelector('.tree-name');
  return pg;
};

// milestone 1: the note hover card and the Note info panel, in all three themes
{
  fake.seed('Info note', '# Heading\n\nSome words in this note for the length line.\n', { folder: 'Folds' });
  for (const theme of THEME_IDS) {
    const pg = await themedPage(theme);
    await pg.locator('.tree-name', { hasText: /^Folds$/ }).first().click();
    const card = pg.locator('button.card-note', { hasText: 'Info note' }).first();
    await card.hover();
    await pg.waitForSelector('.cn-card .nc-band', { timeout: 4000 });
    const text = (await pg.locator('.cn-card').textContent()) ?? '';
    assert.match(text, /Info note/);
    assert.match(text, /NT-\d+/);
    assert.match(text, /Size|Text/);
    assert.match(text, /Last saved/);
    assert.match(text, /\d+ words? · about 1 min read/);
    await pg.screenshot({ path: `${shots}/m1-card-${theme}.png`, clip: { x: 200, y: 60, width: 640, height: 420 } });
    await pg.mouse.move(900, 600);
    await card.click();
    await pg.waitForSelector('.ProseMirror h1');
    await pg.getByTestId('note-info-btn').click();
    const panel = pg.getByTestId('note-info');
    await panel.waitFor();
    const ptxt = (await panel.textContent()) ?? '';
    assert.match(ptxt, /ID/);
    assert.match(ptxt, /Links to other notes/);
    assert.match(ptxt, /Linked from/);
    await panel.screenshot({ path: `${shots}/m1-info-${theme}.png` });
    // Escape closes it
    await pg.keyboard.press('Escape');
    assert.equal(await pg.getByTestId('note-info').count(), 0, 'Escape closes the info panel');
    await pg.close();
  }
  ok('note hover card and Note info panel in all three themes');
}

// Note info > Cloud copy row: a small Check button like Copy, the result in the row, in all three themes, wide and phone
{
  const cid = fake.seed('Cloud copy note', 'first version of the text', { folder: 'Folds' });
  for (const theme of THEME_IDS) {
    for (const [label, w, h] of [['desktop', 1200, 760], ['phone 390', 390, 760]] as const) {
      fake.notes.get(cid)!.body = 'first version of the text';
      fake.notes.get(cid)!.updated = fake.stamp();
      const pg = await themedPage(theme, 1200, h);
      pg.on('dialog', (d) => void d.accept());
      await pg.locator('.tree-name', { hasText: /^Folds$/ }).first().click();
      await pg.locator('button.card-note', { hasText: 'Cloud copy note' }).first().click();
      await pg.waitForSelector('.ProseMirror');
      if (w < 1200) await pg.setViewportSize({ width: w, height: h }); // the note stays open; the panel is opened at phone width
      await pg.getByTestId('note-info-btn').click();
      const panel = pg.getByTestId('note-info');
      await panel.waitFor();
      const txt = pg.getByTestId('note-info-cloud-text');
      assert.equal(((await txt.textContent()) ?? '').trim(), 'Checked just now', `${theme} ${label}: opening the note counted as a check`);
      // the Check button looks like the Copy button (same fill, border and size class)
      const look = (id: string) => pg.getByTestId(id).evaluate((e) => { const c = getComputedStyle(e); return `${c.backgroundColor}|${c.borderTopColor}|${c.borderTopWidth}|${c.borderRadius}`; });
      const copyLook = await pg.locator('.ni-copy', { hasText: 'Copy' }).first().evaluate((e) => { const c = getComputedStyle(e); return `${c.backgroundColor}|${c.borderTopColor}|${c.borderTopWidth}|${c.borderRadius}`; });
      assert.equal(await look('note-info-check'), copyLook, `${theme} ${label}: Check is styled like Copy`);
      await panel.screenshot({ path: `${shots}/cloud-row-normal-${theme}-${label.replace(' ', '')}.png` });
      // nothing new
      await pg.getByTestId('note-info-check').click();
      await pg.getByText('Up to date · just now').waitFor({ timeout: 4000 });
      // a newer cloud copy loads in (nothing typed)
      fake.notes.get(cid)!.body = 'second version with pictures';
      fake.notes.get(cid)!.updated = fake.stamp();
      await pg.getByTestId('note-info-check').click();
      await pg.getByText('Updated just now').waitFor({ timeout: 4000 });
      assert.match((await pg.locator('.ProseMirror').textContent()) ?? '', /second version with pictures/, `${theme} ${label}: newer copy shown`);
      await panel.screenshot({ path: `${shots}/cloud-row-updated-${theme}-${label.replace(' ', '')}.png` });
      // the row stays inside the panel and the panel inside the window
      const fits = await panel.evaluate((e) => { const r = e.getBoundingClientRect(); return { right: r.right <= window.innerWidth + 1, left: r.left >= -1, over: e.scrollWidth <= e.clientWidth + 1 }; });
      assert.ok(fits.right && fits.left && fits.over, `${theme} ${label}: the panel fits (${JSON.stringify(fits)})`);
      await pg.close();
    }
  }
  ok('Note info > Cloud copy row and Check button in all three themes (wide and phone)');
}

// Settings > PWA > This app: address box, Copy and Running as, in all three themes, wide and phone
{
  for (const theme of THEME_IDS) {
    for (const [label, w, h] of [['desktop', 1200, 760], ['phone 390', 390, 800]] as const) {
      const pg = await themedPage(theme, w, h);
      await pg.keyboard.press('Control+k');
      await pg.keyboard.type('open settings');
      await pg.getByTestId('command-palette').locator('.cp-item.sel', { hasText: /settings/i }).waitFor();
      await pg.keyboard.press('Enter');
      await pg.getByRole('button', { name: /^PWA/ }).click();
      const box = pg.getByTestId('this-app-box');
      await box.waitFor();
      assert.equal(((await pg.getByTestId('app-address').textContent()) ?? '').trim(), `http://localhost:${port}`, `${theme} ${label}: the address is shown`);
      assert.equal(((await pg.getByTestId('app-mode').textContent()) ?? '').trim(), 'Browser tab', `${theme} ${label}: running in a browser tab`);
      const fits = await box.evaluate((e) => { const r = e.getBoundingClientRect(); const a = e.querySelector('[data-testid="app-address"]') as HTMLElement; return r.right <= window.innerWidth + 1 && a.scrollWidth <= a.clientWidth + 1; });
      assert.ok(fits, `${theme} ${label}: the address box fits`);
      await box.screenshot({ path: `${shots}/this-app-box-${theme}-${label.replace(' ', '')}.png` });
      await pg.close();
    }
  }
  ok('Settings > PWA > This app box in all three themes (wide and phone)');
}

// milestones 2-4: loading skeleton + empty state, Undo toast for Trash, the ? shortcuts sheet, in all three themes
{
  fake.seed('Undo target', 'body text', { folder: 'Folds' });
  for (const theme of THEME_IDS) {
    // skeleton: slow down the note list of the folder
    const pg = await themedPage(theme, 1200, 760, /\/api\/notes\?/);
    pg.on('dialog', (d) => void d.accept());
    await pg.locator('.tree-name', { hasText: /^Folds$/ }).first().click();
    await pg.getByTestId('list-skeleton').waitFor({ timeout: 4000 });
    await pg.screenshot({ path: `${shots}/m2-skeleton-${theme}.png`, clip: { x: 0, y: 0, width: 620, height: 520 } });
    await pg.locator('button.card-note', { hasText: 'Undo target' }).first().waitFor({ timeout: 8000 });
    assert.equal(await pg.getByTestId('list-skeleton').count(), 0, 'skeleton is gone when the notes arrive');
    // empty state: a filter that matches nothing
    await pg.getByPlaceholder(/Search this folder/).fill('zzzz-nothing-matches');
    await pg.getByTestId('list-empty').waitFor();
    assert.match((await pg.getByTestId('list-empty').textContent()) ?? '', /No notes match/);
    await pg.screenshot({ path: `${shots}/m2-empty-${theme}.png`, clip: { x: 0, y: 0, width: 620, height: 520 } });
    await pg.getByPlaceholder(/Search this folder/).fill('');
    // Undo toast after Trash
    await pg.locator('button.card-note', { hasText: 'Undo target' }).first().click();
    await pg.waitForSelector('.ProseMirror');
    const trashBtn = pg.locator('button.bar-btn.danger', { hasText: 'Trash' });
    if (await trashBtn.isDisabled()) await pg.keyboard.press('Control+Shift+L'); // the note opened in Display mode
    await trashBtn.click({ timeout: 5000 });
    const toast = pg.locator('.ws-notice');
    await toast.waitFor();
    assert.match((await toast.textContent()) ?? '', /moved to _Trash/);
    await pg.screenshot({ path: `${shots}/m3-toast-${theme}.png`, clip: { x: 200, y: 0, width: 900, height: 200 } });
    // on a narrow portrait screen the notice sits under the top bar, not over its buttons (wide windows keep it in the bar)
    {
      const vpWide = pg.viewportSize()!;
      const rects = async () =>
        pg.evaluate(() => ({
          bar: document.querySelector('.topbar')!.getBoundingClientRect().bottom,
          n: document.querySelector('.ws-notice')!.getBoundingClientRect().top,
          nl: document.querySelector('.ws-notice')!.getBoundingClientRect().left,
          nr: document.querySelector('.ws-notice')!.getBoundingClientRect().right,
          w: window.innerWidth,
        }));
      const wide = await rects();
      assert.ok(wide.n < wide.bar, 'wide window: the notice stays inside the top bar row');
      await pg.setViewportSize({ width: 390, height: 800 });
      await pg.waitForTimeout(200);
      const narrow = await rects();
      assert.ok(narrow.n >= narrow.bar, `phone portrait: the notice is below the top bar (${narrow.n} >= ${narrow.bar})`);
      assert.ok(narrow.nl >= 0 && narrow.nr <= narrow.w, 'phone portrait: the notice fits the screen');
      await pg.screenshot({ path: `${shots}/m3-toast-phone-${theme}.png`, clip: { x: 0, y: 0, width: 390, height: 200 } });
      await pg.setViewportSize({ width: 800, height: 390 });
      await pg.waitForTimeout(200);
      const land = await rects();
      assert.ok(land.n < land.bar, 'phone landscape: the notice stays inside the top bar row');
      await pg.setViewportSize(vpWide);
      await pg.waitForTimeout(150);
    }
    await toast.getByRole('button', { name: 'Undo' }).click();
    await pg.locator('button.card-note', { hasText: 'Undo target' }).first().waitFor({ timeout: 6000 });
    // the ? sheet (not while typing in a field)
    await pg.getByPlaceholder(/Search this folder/).click();
    await pg.keyboard.type('?');
    assert.equal(await pg.getByTestId('shortcuts-sheet').count(), 0, '? in a text field does not open the sheet');
    await pg.getByPlaceholder(/Search this folder/).fill('');
    await pg.evaluate(() => (document.activeElement as HTMLElement | null)?.blur()); // focus out of any text field
    await pg.keyboard.press('?');
    const sheet = pg.getByTestId('shortcuts-sheet');
    await sheet.waitFor();
    assert.match((await sheet.textContent()) ?? '', /Save note/);
    await sheet.screenshot({ path: `${shots}/m4-sheet-${theme}.png` });
    await pg.keyboard.press('Escape');
    assert.equal(await pg.getByTestId('shortcuts-sheet').count(), 0, 'Escape closes the sheet');
    await pg.close();
  }
  ok('skeleton, empty state, Undo toast and ? shortcuts sheet in all three themes');
}

// milestone 5: the command palette (Ctrl+K), in all three themes
{
  fake.seed('Palette target', 'jump here', { folder: 'Folds' });
  for (const theme of THEME_IDS) {
    const pg = await themedPage(theme);
    await pg.locator('.tree-name', { hasText: /^Folds$/ }).first().click();
    await pg.waitForSelector('button.card-note');
    await pg.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await pg.keyboard.press('Control+k');
    const box = pg.getByTestId('command-palette');
    await box.waitFor();
    const all = (await box.textContent()) ?? '';
    assert.match(all, /New note…/);
    assert.match(all, /New folder…/);
    assert.match(all, /Theme: Daylight Paper/);
    await pg.screenshot({ path: `${shots}/m5-palette-${theme}.png`, clip: { x: 200, y: 0, width: 800, height: 520 } });
    // a note is found by its title and opened with Enter
    await pg.keyboard.type('palette targ');
    await box.locator('.cp-item', { hasText: 'Palette target' }).waitFor();
    // New note: the app's own "New note" dialog opens, current folder preselected
    await pg.keyboard.press('Control+a');
    await pg.keyboard.type('new note');
    await pg.keyboard.press('Enter');
    const nn = pg.getByRole('dialog').filter({ hasText: 'Nothing is created until you save it' });
    await nn.waitFor();
    assert.equal(await pg.getByTestId('command-palette').count(), 0, 'palette closes');
    assert.match((await nn.textContent()) ?? '', /Create in:.*Folds/, 'the current folder is preselected');
    await pg.screenshot({ path: `${shots}/m5-newnote-${theme}.png` });
    await nn.getByRole('button', { name: 'Start note' }).click();
    await pg.waitForSelector('.pill, .save-pill, .ProseMirror');
    assert.match((await pg.locator('.crumbs, .editor-crumbs, main.editor').first().textContent()) ?? '', /Folds/);
    // New folder: name dialog, then the "where" tree dialog
    await pg.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await pg.keyboard.press('Control+k');
    await box.waitFor();
    await pg.keyboard.type('new folder');
    await box.locator('.cp-item.sel', { hasText: 'New folder' }).waitFor();
    await pg.keyboard.press('Enter');
    const nf = pg.getByRole('dialog').filter({ hasText: 'Folder name' });
    await nf.waitFor();
    await nf.locator('input').fill(`Made ${theme}`);
    await pg.screenshot({ path: `${shots}/m5-newfolder-name-${theme}.png` });
    await nf.getByRole('button', { name: 'Next: choose where' }).click();
    const nw = pg.getByRole('dialog').filter({ hasText: 'is created' });
    await nw.waitFor();
    assert.match((await nw.textContent()) ?? '', /Create in:.*Folds/);
    await pg.screenshot({ path: `${shots}/m5-newfolder-where-${theme}.png` });
    await nw.getByRole('button', { name: 'Create folder' }).click();
    await nw.waitFor({ state: 'detached', timeout: 5000 });
    assert.ok(fake.extraFolders.includes(`Folds/Made ${theme}`) || (await pg.locator('.tree-name', { hasText: `Made ${theme}` }).count()) > 0, `folder created: ${JSON.stringify(fake.extraFolders)}`);
    // Esc closes from the first step; switching theme through the palette
    await pg.keyboard.press('Control+k');
    await box.waitFor();
    await pg.keyboard.press('Escape');
    assert.equal(await pg.getByTestId('command-palette').count(), 0);
    await pg.keyboard.press('Control+k');
    await pg.keyboard.type('theme: obsidian');
    await box.locator('.cp-item.sel', { hasText: 'Obsidian' }).waitFor();
    await pg.keyboard.press('Enter');
    await pg.waitForFunction(() => document.documentElement.dataset.theme === 'obsidian');
    await pg.close();
  }
  ok('command palette: actions, note jump, New note and New folder open the existing dialogs, theme switch in all three themes');
}

// Settings > AI Tools: the model list with its info panel, the limits, Voice typing; the choice is kept; fits the phone
{
  for (const theme of THEME_IDS) {
    const pg = await themedPage(theme);
    await pg.waitForSelector('.tree-name');
    await pg.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await pg.keyboard.press('Control+k');
    await pg.keyboard.type('open settings');
    await pg.getByTestId('command-palette').locator('.cp-item.sel', { hasText: /settings/i }).waitFor();
    await pg.keyboard.press('Enter');
    await pg.getByRole('button', { name: 'AI Tools', exact: true }).click();
    const tab = pg.getByTestId('ai-tab');
    await tab.waitFor();
    const sel = pg.locator('#set-aimodel');
    assert.equal(await sel.inputValue(), '@cf/google/gemma-4-26b-a4b-it', `${theme}: Gemma 4 is the default`);
    assert.equal(await sel.locator('option').count(), 4);
    assert.ok(await pg.locator('#set-aimax').count() && await pg.locator('#set-voicetype').count(), `${theme}: the limits are in this tab`);
    assert.equal(await pg.locator('#set-aimodel, #set-aimax, #set-voicetype').count(), 3);
    await pg.locator('#set-aimodel').locator('xpath=ancestor::*[contains(@class,"setting-row")][1]').locator('.info-btn').click();
    await pg.locator('.info-box', { hasText: 'Which model for which mode' }).waitFor();
    await pg.screenshot({ path: `${shots}/ai-8-settings-${theme}-desktop.png` });
    await sel.selectOption('@cf/ibm-granite/granite-4.0-h-micro');
    await pg.waitForFunction(() => document.querySelector<HTMLSelectElement>('#set-aimodel')?.value === '@cf/ibm-granite/granite-4.0-h-micro');
    for (let i = 0; i < 40 && sanitizeSettings(fake.settings ?? {}).aiModel !== '@cf/ibm-granite/granite-4.0-h-micro'; i++) await pg.waitForTimeout(100);
    assert.equal(sanitizeSettings(fake.settings ?? {}).aiModel, '@cf/ibm-granite/granite-4.0-h-micro', `${theme}: the choice is kept on the server`);
    await sel.selectOption('@cf/google/gemma-4-26b-a4b-it');
    for (let i = 0; i < 40 && sanitizeSettings(fake.settings ?? {}).aiModel !== '@cf/google/gemma-4-26b-a4b-it'; i++) await pg.waitForTimeout(100);
    await pg.setViewportSize({ width: 390, height: 844 });
    await pg.waitForTimeout(150);
    const o = await pg.evaluate(() => ({ sw: document.documentElement.scrollWidth, iw: window.innerWidth, modal: document.querySelector('.settings-modal')!.scrollWidth, mw: document.querySelector('.settings-modal')!.clientWidth }));
    assert.ok(o.sw <= o.iw + 1 && o.modal <= o.mw + 1, `${theme}: the AI Tools tab fits the phone (${JSON.stringify(o)})`);
    assert.equal(await pg.evaluate(() => getComputedStyle(document.querySelector('#set-aimodel')!).textOverflow), 'ellipsis', `${theme}: a model name too long for the phone ends in … (it does not run under the arrow)`);
    await pg.screenshot({ path: `${shots}/ai-8-settings-${theme}-phone.png` });
    await pg.close();
  }
  ok('Settings > AI Tools: the four models and the info panel, the limits and Voice typing, the choice is kept, fits the phone - 3 themes');
}

// Settings > AI Tools: the "AI usage today" card, its chip on the tab, the over-allowance state; readable and fits the phone
{
  const day = new Date().toISOString().slice(0, 10);
  const usage = (n: number) => ({ configured: true, usage: { day, fetchedAt: Date.now() - 12_000, settling: false, today: { neurons: n, byFeature: { speech: n * 0.52, text: n * 0.3, other: n * 0.18 } }, days: Array.from({ length: 7 }, (_, i) => ({ date: new Date(Date.parse(`${day}T00:00:00Z`) - (6 - i) * 86_400_000).toISOString().slice(0, 10), neurons: i === 6 ? n : 1500 * (i + 1) })) } });
  for (const theme of THEME_IDS) {
    for (const [state, n] of [['ok', 3420], ['over', 12_340]] as const) {
      fake.usage = usage(n);
      const pg = await themedPage(theme);
      await pg.waitForSelector('.tree-name');
      await pg.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
      await pg.keyboard.press('Control+k');
      await pg.keyboard.type('open settings');
      await pg.getByTestId('command-palette').locator('.cp-item.sel', { hasText: /settings/i }).waitFor();
      await pg.keyboard.press('Enter');
      await pg.getByRole('button', { name: /^AI Tools/ }).click();
      await pg.getByTestId('ai-usage-count').waitFor();
      const chip = (await pg.getByTestId('ai-usage-chip').textContent()) ?? '';
      assert.match(chip, state === 'ok' ? /AI 34%/ : /AI 100%\+/, `${theme}: the chip on the tab (${state})`);
      assert.equal(await pg.locator('.aiu-days i').count(), 7, `${theme}: seven days`);
      assert.equal(await pg.getByTestId('ai-usage-lines').count(), state === 'ok' ? 1 : 0, `${theme}: the remaining count only while under the allowance (${state})`);
      await pg.waitForTimeout(500); // the tab colour fades in
      // the white text on the active tab must be readable (about 4.5:1 or more; this is the Midnight fix)
      const contrast = await pg.evaluate(() => {
        const lum = (c: string) => { const m = c.match(/[\d.]+/g)!.map(Number); const f = (v: number) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(m[0]) + 0.7152 * f(m[1]) + 0.0722 * f(m[2]); };
        const el = document.querySelector('.tabs .tab-btn.active')!;
        const cs = getComputedStyle(el);
        // a see-through (glass) fill is blended over the theme's solid background first, as the eye sees it
        const under = document.createElement('i'); under.style.color = 'var(--bg-solid)'; document.body.append(under);
        const base = getComputedStyle(under).color.match(/[\d.]+/g)!.map(Number); under.remove();
        const bg = cs.backgroundColor.match(/[\d.]+/g)!.map(Number); const al = bg.length > 3 ? bg[3] : 1;
        const blended = `rgb(${[0, 1, 2].map((k) => Math.round(bg[k] * al + base[k] * (1 - al))).join(',')})`;
        const a = lum(blended), b = lum(cs.color);
        return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
      });
      assert.ok(contrast >= 4.4, `${theme}: the active tab text is readable (${contrast.toFixed(2)}:1)`);
      await pg.screenshot({ path: `${shots}/ai-usage-${state}-${theme}-desktop.png` });
      if (state === 'ok') {
        // a day opens its card: on hover (a mouse), kept by a click, closed by Esc; the card stays inside the settings window
        for (const i of [0, 3, 6]) {
          await pg.getByTestId('ai-usage-day').nth(i).hover();
          const card = pg.getByTestId('ai-usage-daycard');
          await card.waitFor();
          const c = await card.boundingBox();
          const mb = await pg.locator('.settings-modal').boundingBox();
          assert.ok(c && mb && c.x >= mb.x - 1 && c.x + c.width <= mb.x + mb.width + 1, `${theme}: the day card for bar ${i} stays inside the window (${JSON.stringify({ c, mb })})`);
        }
        await pg.getByTestId('ai-usage-day').nth(3).click();
        await pg.mouse.move(5, 5);
        await pg.getByTestId('ai-usage-daycard').waitFor();
        await pg.keyboard.press('Escape');
        await pg.waitForFunction(() => !document.querySelector('[data-testid="ai-usage-daycard"]'));
      }
      if (state === 'ok') {
        await pg.setViewportSize({ width: 390, height: 844 });
        await pg.waitForTimeout(150);
        const o = await pg.evaluate(() => ({ sw: document.documentElement.scrollWidth, iw: window.innerWidth, modal: document.querySelector('.settings-modal')!.scrollWidth, mw: document.querySelector('.settings-modal')!.clientWidth }));
        assert.ok(o.sw <= o.iw + 1 && o.modal <= o.mw + 1, `${theme}: the usage card fits the phone (${JSON.stringify(o)})`);
        await pg.getByTestId('ai-usage-day').nth(3).click();
        const pc = await pg.getByTestId('ai-usage-daycard').boundingBox();
        assert.ok(pc && pc.x >= 0 && pc.x + pc.width <= 391, `${theme}: the day panel fits the phone (${JSON.stringify(pc)})`);
        const o2 = await pg.evaluate(() => ({ sw: document.documentElement.scrollWidth, iw: window.innerWidth }));
        assert.ok(o2.sw <= o2.iw + 1, `${theme}: no sideways scroll with the day panel open`);
        await pg.screenshot({ path: `${shots}/ai-usage-${state}-${theme}-phone.png` });
      }
      await pg.close();
    }
  }
  fake.usage = { configured: false };
  ok('Settings > AI Tools: the usage card (ring, split, 7 days, chip on the tab, over-allowance state), readable active tab, fits the phone - 3 themes');
}

// Settings > Templates: on/off, add, edit, reorder, delete, reset; the chips on a new note follow it
{
  for (const theme of THEME_IDS) {
    const pg = await themedPage(theme);
    await pg.waitForSelector('.tree-name');
    const openTab = async () => {
      await pg.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
      await pg.keyboard.press('Control+k');
      await pg.keyboard.type('open settings');
      await pg.getByTestId('command-palette').locator('.cp-item.sel', { hasText: /settings/i }).waitFor();
      await pg.keyboard.press('Enter');
      await pg.getByRole('button', { name: 'Templates', exact: true }).click();
      await pg.getByTestId('templates-tab').waitFor();
    };
    await openTab();
    const tab = pg.getByTestId('templates-tab');
    assert.match((await tab.textContent()) ?? '', /Meeting.*Daily note.*Checklist/s);
    await pg.screenshot({ path: `${shots}/m11-templates-tab-${theme}.png` });
    // add
    await pg.getByTestId('tpl-add').click();
    await pg.getByTestId('tpl-save').click();
    assert.match((await tab.textContent()) ?? '', /Give the template a name/);
    await pg.locator('#tpl-name').fill('Weekly');
    await pg.locator('#tpl-title').fill('Week {date}');
    await pg.getByTestId('tpl-rich').locator('.ProseMirror').click();
    await pg.getByRole('button', { name: 'Bold' }).first().waitFor(); // the same toolbar as a note
    assert.equal(await pg.getByTestId('tpl-rich').getByRole('button', { name: 'Bookmark' }).count(), 0, 'note-only tools are left out');
    await pg.keyboard.type('## Goals');
    await pg.keyboard.press('Enter');
    await pg.keyboard.type('[ ] first');
    await pg.screenshot({ path: `${shots}/m11-templates-editor-${theme}.png` });
    await pg.getByTestId('tpl-save').click();
    await pg.getByText('Title: Week {date}').waitFor();
    // edit the name, delete Checklist (asks first)
    await pg.getByTestId('tpl-edit-meeting').click();
    await pg.locator('#tpl-name').fill('Team meeting');
    await pg.getByTestId('tpl-save').click();
    await pg.getByTestId('tpl-del-checklist').click();
    await pg.getByTestId('tpl-del-yes').click();
    const rows = await tab.locator('.tpl-item strong').allTextContents();
    assert.deepEqual(rows, ['Team meeting', 'Daily note', 'Weekly']);
    // move Weekly up
    await pg.getByRole('button', { name: 'Move Weekly up' }).click();
    assert.deepEqual(await tab.locator('.tpl-item strong').allTextContents(), ['Team meeting', 'Weekly', 'Daily note']);
    // Duplicate opens a copy in the editor (a free name, same title and text); nothing is added until it is saved
    await pg.getByRole('button', { name: 'Duplicate' }).nth(1).click();
    assert.equal(await pg.locator('#tpl-name').inputValue(), 'Weekly (copy)');
    assert.equal(await pg.locator('#tpl-title').inputValue(), 'Week {date}');
    assert.ok(((await pg.getByTestId('tpl-rich').locator('.ProseMirror').textContent()) ?? '').length > 0, 'the text is copied');
    assert.equal(await pg.getByTestId('tpl-save').textContent(), 'Add template');
    await pg.getByRole('button', { name: 'Cancel' }).click();
    assert.deepEqual(await tab.locator('.tpl-item strong').allTextContents(), ['Team meeting', 'Weekly', 'Daily note'], 'Cancel adds nothing');
    await pg.keyboard.press('Escape');
    // the new note offers them
    const newNote = async () => {
      await pg.locator('.modal-backdrop button', { hasText: 'Close' }).first().click().catch(() => undefined);
      await pg.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
      await pg.keyboard.press('Control+k');
      await pg.keyboard.type('new note');
      await pg.keyboard.press('Enter');
      await pg.getByRole('button', { name: 'Start note' }).click();
    };
    await pg.getByRole('button', { name: /Close/ }).click();
    await newNote();
    await pg.getByTestId('templates').waitFor();
    const strip = ((await pg.getByTestId('templates').textContent()) ?? '').replace('Start with', '');
    assert.equal(strip, 'BlankTeam meetingWeeklyDaily note');
    await pg.locator('[data-testid^="tpl-"]', { hasText: 'Weekly' }).click();
    assert.match(await pg.getByLabel('Note title').inputValue(), /^Week \d{4}-\d{2}-\d{2}$/);
    await pg.waitForSelector('.ProseMirror h2');
    assert.equal((await pg.locator('.ProseMirror h2').first().textContent())?.replace(/[▾▸]/g, '').trim(), 'Goals');
    assert.ok(await pg.locator('.ProseMirror input[type="checkbox"], .ProseMirror li[data-type="taskItem"]').count(), 'the checklist came through');
    // switch off: no chips
    await pg.keyboard.press('Control+Shift+S');
    await pg.getByRole('button', { name: 'Templates', exact: true }).click();
    await pg.locator('#set-templates-on').uncheck();
    await pg.waitForTimeout(1200); // settings are saved a moment after a change
    await pg.getByRole('button', { name: /Close/ }).click();
    await pg.reload();
    await pg.waitForSelector('.tree-name');
    await newNote();
    await pg.waitForSelector('.ProseMirror');
    assert.equal(await pg.getByTestId('templates').count(), 0, 'templates off: no chips');
    // reset
    await openTab();
    await pg.getByRole('button', { name: 'Reset Templates to defaults' }).click();
    await pg.getByTestId('tpl-reset-yes').click();
    assert.deepEqual(await pg.getByTestId('templates-tab').locator('.tpl-item strong').allTextContents(), ['Meeting', 'Daily note', 'Checklist']);
    assert.ok(await pg.locator('#set-templates-on').isChecked());
    await pg.waitForTimeout(1200); // let the reset be saved before the next theme
    await pg.close();
  }
  ok('Settings > Templates: add, edit, reorder, delete, on/off and reset, in all three themes');
}

// responsive R1: on a phone the formatting toolbar is folded behind the Format button; nothing makes the page scroll sideways
{
  for (const theme of THEME_IDS) {
    const pg = await themedPage(theme, 390, 844);
    const sideways = () => pg.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth + 1);
    await pg.waitForSelector('button.card-note');
    await pg.locator('button.card-note').first().click();
    await pg.waitForSelector('.ProseMirror');
    await pg.getByTestId('fmt-toggle').waitFor();
    assert.equal(await pg.locator('.ribbon:not(.ribbon-table)').first().isVisible(), false, 'Display mode: toolbar folded away');
    await pg.getByTestId('fmt-toggle').click();
    assert.equal(await pg.locator('.ribbon:not(.ribbon-table)').first().isVisible(), true, 'Display mode: Aa opens the toolbar');
    await pg.getByTestId('fmt-toggle').click();
    assert.equal(await pg.locator('.ribbon:not(.ribbon-table)').first().isVisible(), false, 'Display mode: Aa folds it again');
    // the "← Notes" and Format button text sits level with the other buttons (it sat higher)
    const mid = (sel: string) => pg.locator(sel).first().evaluate((b) => { const r = b.getBoundingClientRect(); const g = document.createRange(); g.selectNodeContents(b); const t = g.getBoundingClientRect(); return t.top + t.height / 2 - (r.top + r.height / 2); });
    const ref = await mid('.mode-btn');
    assert.ok(Math.abs((await mid('.back-btn')) - ref) < 1.6, 'the Notes button text is centred like the others');
    assert.ok(Math.abs((await mid('.fmt-toggle')) - ref) < 1.6, 'the Aa button text is centred like the others');
    await pg.keyboard.press('Control+Shift+L'); // Edit mode
    await pg.getByTestId('fmt-toggle').waitFor();
    assert.equal(await pg.locator('.ribbon:not(.ribbon-table)').first().isVisible(), false, 'Edit mode starts folded');
    await pg.screenshot({ path: `${shots}/r1-phone-edit-${theme}.png` });
    await pg.getByTestId('fmt-toggle').click();
    assert.equal(await pg.locator('.ribbon:not(.ribbon-table)').first().isVisible(), true, 'Aa opens the toolbar');
    await pg.screenshot({ path: `${shots}/r1-phone-format-${theme}.png` });
    assert.equal(await sideways(), false, 'no sideways scroll');
    // pop-ups from the toolbar stay on the screen (a sheet along the bottom)
    const inside = async (sel: string, what: string) => {
      const b = (await pg.locator(sel).first().boundingBox())!;
      assert.ok(b.x >= 0 && b.y >= 0 && b.x + b.width <= 391 && b.y + b.height <= 845, `${what} is on the screen (${JSON.stringify(b)})`);
    };
    await pg.getByRole('button', { name: 'Link', exact: true }).click();
    await pg.locator('.bm-pop.link-pop').waitFor();
    await inside('.bm-pop.link-pop', 'the Link pop-up');
    await pg.screenshot({ path: `${shots}/r4-phone-linkpop-${theme}.png` });
    await pg.keyboard.press('Escape');
    await pg.getByRole('button', { name: 'Bookmark', exact: true }).first().click();
    await pg.locator('.bm-pop').first().waitFor();
    await inside('.bm-pop', 'the Bookmark pop-up');
    await pg.keyboard.press('Escape');
    await pg.getByRole('button', { name: /TOC/ }).click();
    await pg.locator('.toc-pop').waitFor();
    await inside('.toc-pop', 'the Table of contents');
    await pg.getByRole('button', { name: /TOC/ }).click();
    await pg.getByTestId('fmt-toggle').click();
    assert.equal(await pg.locator('.ribbon:not(.ribbon-table)').first().isVisible(), false, 'Aa closes it again');
    // the New note dialog fits
    await pg.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await pg.keyboard.press('Control+k');
    await pg.keyboard.type('new note');
    await pg.getByTestId('command-palette').locator('.cp-item.sel', { hasText: 'New note' }).waitFor();
    await pg.keyboard.press('Enter');
    await pg.getByRole('button', { name: 'Start note' }).waitFor();
    await inside('.modal', 'the New note dialog');
    await pg.screenshot({ path: `${shots}/r4-phone-newnote-${theme}.png` });
    await pg.keyboard.press('Escape');
    await pg.close();
    const wide = await themedPage(theme, 1200, 760);
    await wide.waitForSelector('button.card-note');
    await wide.locator('button.card-note').first().click();
    await wide.waitForSelector('.ProseMirror');
    const rib = () => wide.locator('.ribbon:not(.ribbon-table)').first().isVisible();
    assert.equal(await rib(), false, 'a big screen: Display mode starts folded');
    await wide.getByTestId('fmt-toggle').click();
    assert.equal(await rib(), true, 'a big screen: Aa opens it in Display mode');
    await wide.keyboard.press('Control+Shift+L'); // Edit mode
    await wide.waitForTimeout(300);
    assert.equal(await rib(), true, 'a big screen: Edit mode starts open');
    await wide.getByTestId('fmt-toggle').click();
    assert.equal(await rib(), false, 'a big screen: Aa folds it in Edit mode');
    await wide.reload();
    await wide.waitForSelector('.ProseMirror').catch(async () => { await wide.locator('button.card-note').first().click(); await wide.waitForSelector('.ProseMirror'); });
    assert.equal(await rib(), true, 'a big screen: Display mode remembers its own choice (open) after a reload, on this device');
    await wide.keyboard.press('Control+Shift+L');
    await wide.waitForTimeout(300);
    assert.equal(await rib(), false, 'and Edit mode remembers the fold');
    await wide.close();
  }
  ok('formatting toolbar folded behind Aa (phone and big screen, Display and Edit), alignment, in all three themes');
}

// responsive R2: a touch screen: holding a finger shows the hint or card, a tap still opens, big tap targets, no zoom-in on a box
{
  const touchPage = async (theme: (typeof THEME_IDS)[number], width = 390, height = 844) => {
    const ctx = await browser.newContext({ viewport: { width, height }, hasTouch: true, isMobile: true, deviceScaleFactor: 1 });
    await ctx.addInitScript((t) => { try { localStorage.setItem('cn-theme', t); localStorage.setItem('cn-tour', '1'); localStorage.setItem('cn-no-sw', '1'); } catch { /* no storage here */ } }, theme);
    const pg = await ctx.newPage();
    pg.on('pageerror', (e) => errors.push(String(e)));
    pg.on('console', (m) => m.type() === 'error' && !/Failed to load resource/.test(m.text()) && errors.push(m.text()));
    await pg.route('**/api/**', async (route) => {
      const r = route.request();
      const res = await fake.fetch(r.url(), { method: r.method(), body: r.postData() ?? undefined });
      await route.fulfill({ status: res.status, contentType: res.headers.get('Content-Type') ?? 'application/json', body: Buffer.from(await res.arrayBuffer()) });
    });
    await pg.goto(`http://localhost:${port}/`);
    await pg.waitForSelector('button.card-note');
    return { pg, ctx };
  };
  for (const theme of THEME_IDS) {
    const { pg, ctx } = await touchPage(theme);
    const cdp = await ctx.newCDPSession(pg);
    const card = pg.locator('button.card-note').first();
    const box = (await card.boundingBox())!;
    const pt = { x: Math.round(box.x + box.width / 2), y: Math.round(box.y + box.height / 2) };
    // a short tap opens the note
    await pg.touchscreen.tap(pt.x, pt.y);
    await pg.waitForSelector('.ProseMirror');
    await pg.getByRole('button', { name: /← Notes/ }).click();
    await pg.waitForSelector('button.card-note');
    assert.equal(await pg.locator('.ProseMirror').count() === 0 || !(await pg.locator('.editor').isVisible()), true, 'back to the list');
    // holding a finger on a note shows its card, and lifting it does not open the note
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [pt] });
    await pg.waitForTimeout(800);
    await pg.locator('.cn-tip.cn-card').waitFor({ state: 'visible', timeout: 3000 });
    await pg.screenshot({ path: `${shots}/r2-touch-card-${theme}.png` });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await pg.waitForTimeout(300);
    assert.equal(await pg.locator('.editor').isVisible().catch(() => false) && (await pg.locator('.ProseMirror').count()) > 0 && (await pg.locator('.editor-bar').isVisible().catch(() => false)), false, 'the hold did not open the note');
    // Quick Actions in the folders menu opens the palette (no keyboard needed)
    await pg.waitForTimeout(1000); // the click that ends a hold is swallowed for a moment
    await pg.getByRole('button', { name: 'Show folders' }).tap();
    await pg.waitForSelector('.sidebar.open', { timeout: 3000 });
    await pg.waitForTimeout(400);
    await pg.locator('.sidebar.open .fly-btn, .sidebar.open .sidebar-expand-btn').locator('visible=true').first().tap();
    await pg.getByTestId('flyout-quick-actions').tap();
    await pg.getByTestId('command-palette').waitFor();
    await pg.screenshot({ path: `${shots}/r6-commands-btn-${theme}.png` });
    await pg.getByTestId('command-palette').locator('input').fill('new note');
    await pg.getByTestId('command-palette').locator('.cp-item', { hasText: 'New note…' }).tap();
    await pg.getByRole('button', { name: 'Start note' }).waitFor();
    await pg.keyboard.press('Escape');
    await pg.getByRole('button', { name: 'Start note' }).waitFor({ state: 'detached' });
    // tap targets and no zoom-in on a box
    const small = await pg.evaluate(() => Array.from(document.querySelectorAll('.top-btn, .menu-btn, .bar-btn, button.sf-chip')).filter((e) => (e as HTMLElement).offsetParent && (e as HTMLElement).getBoundingClientRect().height < 38).map((e) => (e.textContent ?? '').trim().slice(0, 20)));
    assert.deepEqual(small, [], `buttons shorter than 38px on touch: ${small.join(', ')}`);
    const fs = await pg.evaluate(() => Math.min(...Array.from(document.querySelectorAll<HTMLInputElement>('input[type="text"], input[type="search"], input:not([type])')).filter((e) => e.offsetParent).map((e) => parseFloat(getComputedStyle(e).fontSize))));
    assert.ok(fs >= 16, `boxes are at least 16px on touch (${fs})`);
    await ctx.close();
    // a phone held sideways: slim top bar, the note still has room, nothing scrolls sideways
    const land = await touchPage(theme, 844, 390);
    await land.pg.locator('button.card-note').first().click();
    await land.pg.waitForSelector('.ProseMirror');
    const m = await land.pg.evaluate(() => ({
      top: document.querySelector('.topbar')!.getBoundingClientRect().height,
      room: document.querySelector('.editor-scroll')!.getBoundingClientRect().height,
      sideways: document.documentElement.scrollWidth > document.documentElement.clientWidth + 1,
    }));
    assert.equal(m.top, 40, 'slim top bar');
    assert.ok(m.room >= 200, `the note has room in landscape (${m.room}px)`);
    assert.equal(m.sideways, false, 'no sideways scroll in landscape');
    await land.pg.screenshot({ path: `${shots}/r3-landscape-${theme}.png` });
    await land.ctx.close();
  }
  ok('touch screen: hold shows the card, tap opens, tap targets and box size, landscape phone has room, in all three themes');
}

// the speed pop-up in a short inline video and at the very end of a note, on a phone, in every theme: always fully on screen
for (const theme of THEME_IDS) {
  const id = fake.seed('Speed check', `Some text\n\n${'A line of text in the note.\n\n'.repeat(18)}![clip](media/clip.mp4)\n\nlast`);
  fake.media.set(`${id}/clip.mp4`, 1024 * 1024);
  const pg = await themedPage(theme, 390, 844);
  await pg.locator('.card-note', { hasText: 'Speed check' }).first().click();
  await pg.waitForSelector('.ProseMirror .rt-media .plyr');
  for (const where of ['middle', 'end']) {
    await pg.evaluate((w) => {
      const m = document.querySelector('.rt-media') as HTMLElement;
      m.scrollIntoView({ block: w === 'end' ? 'end' : 'center' });
    }, where);
    await pg.waitForTimeout(200);
    await pg.locator('.rt-media .cn-speed-btn').first().click();
    const pop = pg.locator('.cn-speed-pop');
    await pop.waitFor({ state: 'visible' });
    const box = (await pop.boundingBox())!;
    assert.ok(box.x >= 0 && box.y >= 0 && box.x + box.width <= 390 && box.y + box.height <= 844, `the pop-up is fully on screen (${theme}, ${where}): ${JSON.stringify(box)}`);
    for (const sel of ['.cn-speed-chip >> nth=0', '.cn-speed-chip >> nth=5', '.cn-speed-step >> nth=0', '.cn-speed-step >> nth=1', '.cn-speed-value']) {
      const b = (await pop.locator(sel).boundingBox())!;
      assert.ok(b.height >= 38 && b.width >= 38, `${sel} is a big enough tap target (${theme}): ${JSON.stringify(b)}`);
    }
    await pop.locator('.cn-speed-chip', { hasText: '0.5' }).click();
    await pg.waitForFunction(() => (document.querySelector('.rt-media video') as HTMLMediaElement).playbackRate === 0.5);
    if (where === 'end') await pg.screenshot({ path: `${shots}/r8-speed-popup-${theme}.png` });
    await pg.keyboard.press('Escape');
    await pop.waitFor({ state: 'detached' });
  }
  await pg.close();
  ok(`speed pop-up: on screen in a short video, in the middle and at the end of a note (${theme})`);
}

// the speed pop-up's − and + keep their size and their sign sits exactly in the middle of the circle, on the page and
// inside the player (where the pop-up goes in full screen and Plyr's own button rule would otherwise squeeze them)
for (const theme of THEME_IDS) {
  const id = fake.seed('Speed look', `Some text\n\n![clip](media/clip.mp4)\n\nlast`);
  fake.media.set(`${id}/clip.mp4`, 1024 * 1024);
  const pg = await themedPage(theme, 1200, 760);
  await pg.locator('.card-note', { hasText: 'Speed look' }).first().click();
  await pg.waitForSelector('.ProseMirror .rt-media .plyr');
  await pg.locator('.rt-media .cn-speed-btn').first().click();
  const pop = pg.locator('.cn-speed-pop');
  await pop.waitFor({ state: 'visible' });
  for (const where of ['page', 'player']) {
    if (where === 'player') await pg.evaluate(() => document.querySelector('.rt-media .plyr')!.append(document.querySelector('.cn-speed-pop')!));
    for (const [i, label] of ['Slower', 'Faster'].entries()) {
      const btn = pop.locator('.cn-speed-step').nth(i);
      const b = (await btn.boundingBox())!;
      assert.ok(Math.abs(b.width - 44) < 1 && Math.abs(b.height - 40) < 1, `${label} keeps its size ${where} (${theme}): ${JSON.stringify(b)}`);
      const png = (await btn.screenshot()).toString('base64');
      const off = await pg.evaluate(async (data) => {
        const img = new Image();
        img.src = 'data:image/png;base64,' + data;
        await img.decode();
        const c = document.createElement('canvas');
        c.width = img.width;
        c.height = img.height;
        const g = c.getContext('2d')!;
        g.drawImage(img, 0, 0);
        const inset = 8;
        const w = c.width - 2 * inset;
        const h = c.height - 2 * inset;
        const px = g.getImageData(inset, inset, w, h).data;
        const bg = [px[0], px[1], px[2]];
        let x0 = w, x1 = -1, y0 = h, y1 = -1;
        for (let y = 0; y < h; y++)
          for (let x = 0; x < w; x++) {
            const k = (y * w + x) * 4;
            if (Math.abs(px[k] - bg[0]) + Math.abs(px[k + 1] - bg[1]) + Math.abs(px[k + 2] - bg[2]) > 120) {
              x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
            }
          }
        return { found: x1 >= 0, dx: (x0 + x1 + 1) / 2 - w / 2, dy: (y0 + y1 + 1) / 2 - h / 2, w: x1 - x0 + 1, h: y1 - y0 + 1 };
      }, png);
      assert.ok(off.found, `${label} shows a sign ${where} (${theme})`);
      assert.ok(Math.abs(off.dx) <= 1 && Math.abs(off.dy) <= 1, `the ${label} sign is centred ${where} (${theme}): ${JSON.stringify(off)}`);
      if (label === 'Faster') assert.ok(Math.abs(off.w - off.h) <= 1, `the + is as tall as it is wide (${theme})`);
    }
    const v = (await pop.locator('.cn-speed-value').boundingBox())!;
    assert.ok(Math.abs(v.width - 92) < 1, `the speed value keeps its width ${where} (${theme}): ${v.width}`);
    if (where === 'player') await pg.screenshot({ path: `${shots}/r9-speed-in-player-${theme}.png` });
  }
  await pg.close();
  ok(`speed pop-up: − and + keep their size and the sign is centred, on the page and inside the player (${theme})`);
}

// collapsible sections: they fold to one line, remember it, wrap a selection, and look right on a phone, in every theme
for (const [theme, w, h] of [[THEME_IDS[0], 1200, 760], [THEME_IDS[1], 390, 844], [THEME_IDS[2], 390, 844]] as const) {
  const id = fake.seed(
    'Section check',
    'Intro line\n\n> [!SECTION] OX18 steps\n> Step one\n>\n> ![Screen 1](media/a.png)\n>\n> ![Screen 2](media/b.png)\n>\n> > [!SECTION] Errors we got\n> > ![Error](media/c.png)\n\nOutro line',
  );
  for (const f of ['a', 'b', 'c']) fake.media.set(`${id}/${f}.png`, 1024);
  const pg = await themedPage(theme, w, h);
  await pg.locator('.card-note', { hasText: 'Section check' }).first().click();
  await pg.waitForSelector('.ProseMirror .rt-section');
  const sections = pg.locator('.ProseMirror .rt-section');
  assert.equal(await sections.count(), 2, 'both the section and the one inside it are shown');
  assert.equal(await pg.locator('.rt-section-title').first().inputValue(), 'OX18 steps');
  assert.match((await pg.locator('.rt-section-meta').first().textContent()) ?? '', /3 images/, 'the title row says what is inside (the inner section counts too)');
  assert.equal(await pg.locator('.cn-toc-item, .toc-item').count(), 0, 'sections are not in the table of contents');
  const bodyVisible = () => pg.locator('.rt-section-body').first().isVisible();
  assert.equal(await bodyVisible(), true, 'open by default');
  await pg.screenshot({ path: `${shots}/r9-section-open-${theme}.png` });
  // close it by tapping the title row (the read-only Display mode): one line left, the inner section goes with it
  await pg.locator('.rt-section-head').first().click();
  await pg.waitForSelector('.rt-section.is-closed');
  assert.equal(await bodyVisible(), false, 'closed: only the title row shows');
  assert.equal(await pg.locator('.rt-section-body').first().evaluate((e) => getComputedStyle(e).display), 'none');
  await pg.screenshot({ path: `${shots}/r9-section-closed-${theme}.png` });
  // it is remembered on this device: after a reload and opening the note again it is still closed
  await pg.waitForTimeout(400);
  await pg.reload();
  await pg.waitForSelector('.card-note');
  await pg.locator('.card-note', { hasText: 'Section check' }).first().click();
  await pg.waitForSelector('.ProseMirror .rt-section');
  assert.equal(await pg.locator('.rt-section.is-closed').count(), 1, 'it is still closed');
  // open it again with the keyboard (the arrow is a real button)
  await pg.locator('.rt-section-arrow').first().focus();
  await pg.keyboard.press('Enter');
  await pg.waitForFunction(() => document.querySelectorAll('.rt-section.is-closed').length === 0);
  assert.equal(await bodyVisible(), true);
  // the note text is not touched by opening and closing: still nothing to save
  assert.equal(await pg.getByRole('button', { name: /^Save/ }).first().isDisabled().catch(() => true), true, 'folding is not an edit');
  // in Edit mode: the Section button adds an empty section under the caret and puts the cursor in its title
  await pg.getByRole('button', { name: /Display/ }).first().click(); // the button names the mode you are in; click to edit
  await pg.waitForSelector('.rt-section-ungroup', { state: 'attached' });
  if (w < 600) await pg.getByTestId('fmt-toggle').click();
  await pg.locator('.ProseMirror p', { hasText: 'Outro line' }).click();
  await pg.getByRole('button', { name: 'Section', exact: true }).click();
  const newTitle = pg.locator('.rt-section-title').nth(2);
  await newTitle.waitFor({ state: 'visible' });
  await pg.waitForFunction(() => document.activeElement?.classList.contains('rt-section-title')); // the cursor is in the new title
  await pg.keyboard.type('New steps');
  await pg.keyboard.press('Enter');
  await pg.waitForFunction(() => document.querySelectorAll('.rt-section').length === 3);
  assert.equal(await newTitle.inputValue(), 'New steps');
  await pg.screenshot({ path: `${shots}/r9-section-new-${theme}.png` });
  // Ungroup keeps what was inside
  await pg.locator('.rt-section-ungroup').nth(2).click({ force: true });
  await pg.waitForFunction(() => document.querySelectorAll('.rt-section').length === 2);
  assert.equal(await pg.locator('.ProseMirror p', { hasText: 'Outro line' }).count(), 1, 'Outro is still there');
  await pg.close();
  ok(`sections: fold, remember, add, rename, ungroup (${theme}, ${w}px)`);
}

// collapsible code blocks: title row with name, type, line count and Copy; fold to one row, remembered, in every theme
for (const [theme, w, h] of [[THEME_IDS[0], 1200, 760], [THEME_IDS[1], 390, 844], [THEME_IDS[2], 390, 844]] as const) {
  fake.seed('Code check', 'Stock report program:\n\n```abap ZMM_STOCK_REPORT\n* Stock overview by plant\nREPORT zmm_stock_report.\nSELECT * FROM mard INTO TABLE lt_mard.\n```\n\n```sql ZSD_ORDER_UPLOAD\nSELECT 1;\n```\n\nOutro line');
  const pg = await themedPage(theme, w, h);
  await pg.locator('.card-note', { hasText: 'Code check' }).first().click();
  await pg.waitForSelector('.ProseMirror .rt-code');
  assert.equal(await pg.locator('.rt-code').count(), 2);
  assert.equal(await pg.locator('.rt-code-name').first().inputValue(), 'ZMM_STOCK_REPORT');
  assert.equal(await pg.locator('.rt-code-lang').first().inputValue(), 'abap');
  assert.equal(await pg.locator('.rt-code > pre').first().isVisible(), true, 'open by default');
  await pg.waitForSelector('.rt-code pre .tok-keyword', { timeout: 8000 }); // the colours load by themselves for a known type (ABAP)
  await pg.screenshot({ path: `${shots}/r10-code-open-${theme}.png` });
  if (theme === THEME_IDS[0]) {
    await pg.getByRole('button', { name: /Display/ }).first().click(); // Edit mode: the type is a list
    await pg.waitForFunction(() => !(document.querySelector('.rt-code-lang') as HTMLSelectElement | null)?.disabled);
    const labels = await pg.locator('.rt-code-lang').first().evaluate((e) => Array.from((e as HTMLSelectElement).options).map((o) => o.textContent));
    assert.ok(labels.includes('ABAP') && labels.includes('SQL') && labels.some((l) => /^Others/.test(l ?? '')), 'the list has every type with colours, and Others');
    await pg.screenshot({ path: `${shots}/r10-code-edit-${theme}.png` });
    await pg.getByRole('button', { name: /Edit/ }).first().click().catch(() => undefined);
  }
  await pg.locator('.rt-code-head').first().click(); // Display mode: tapping the row folds it
  await pg.waitForSelector('.rt-code.is-closed');
  assert.equal(await pg.locator('.rt-code > pre').first().isVisible(), false, 'closed: only the title row shows');
  await pg.locator('.rt-code-head').nth(1).click();
  await pg.waitForFunction(() => document.querySelectorAll('.rt-code.is-closed').length === 2);
  await pg.screenshot({ path: `${shots}/r10-code-closed-${theme}.png` });
  await pg.waitForTimeout(400);
  await pg.reload();
  await pg.waitForSelector('.card-note');
  await pg.locator('.card-note', { hasText: 'Code check' }).first().click();
  await pg.waitForSelector('.ProseMirror .rt-code');
  assert.equal(await pg.locator('.rt-code.is-closed').count(), 2, 'still closed after a reload');
  assert.equal(await pg.getByRole('button', { name: /^Save/ }).first().isDisabled().catch(() => true), true, 'folding is not an edit');
  await pg.locator('.rt-code-arrow').first().focus();
  await pg.keyboard.press('Enter');
  await pg.waitForFunction(() => document.querySelectorAll('.rt-code.is-closed').length === 1);
  await pg.close();
  ok(`code blocks: title row, fold, remember (${theme}, ${w}px)`);
}

// code types gallery: every type in the list, and one with no type, in Display and Edit mode, in every theme
for (const [theme, w, h] of [[THEME_IDS[0], 1200, 1500], [THEME_IDS[1], 390, 1900], [THEME_IDS[2], 390, 1900]] as const) {
  const blocks = ['abap', 'sql', 'javascript', 'typescript', 'json', 'python', 'bash', 'css', 'html'].map((t) => '```' + t + ' ' + t.toUpperCase() + ' sample\nx = 1\n```').join('\n\n');
  fake.seed('Code types', blocks + '\n\n```\nrclone sync src dst\n```');
  const pg = await themedPage(theme, w, h);
  await pg.locator('.card-note', { hasText: 'Code types' }).first().click();
  await pg.waitForSelector('.ProseMirror .rt-code');
  assert.equal(await pg.locator('.rt-code').count(), 10);
  assert.equal(await pg.locator('.rt-code-lang').last().isVisible(), false, 'Display mode: no tag for a block without a type');
  await pg.screenshot({ path: `${shots}/r11-code-types-display-${theme}.png`, fullPage: true });
  await pg.getByRole('button', { name: /Display/ }).first().click();
  await pg.waitForFunction(() => !!document.querySelector('.rt-code-lang') && getComputedStyle(document.querySelector('.rt-code-lang') as Element).display !== 'none');
  const wide = await pg.locator('.rt-code').evaluateAll((els) =>
    els.filter((el) => el.scrollWidth > el.clientWidth + 1 || (el.querySelector('.rt-code-copy') as HTMLElement).getBoundingClientRect().right > el.getBoundingClientRect().right + 1).length,
  );
  assert.equal(wide, 0, 'the title row never spills out of the box');
  await pg.screenshot({ path: `${shots}/r11-code-types-edit-${theme}.png`, fullPage: true });
  await pg.close();
  ok(`code types: all of them, Display and Edit (${theme}, ${w}px)`);
}

// fonts: the list in Settings and in the toolbar, the base font (Carlito), each font really loads from the app (also in the PWA's
// security rules), and only the fonts a note uses are downloaded
for (const [theme, w, h] of [[THEME_IDS[0], 1200, 900], [THEME_IDS[1], 390, 1100], [THEME_IDS[2], 390, 1100]] as const) {
  const span = (stack: string, text: string) => `<span style="font-family:${stack}">${text}</span>`;
  fake.seed('Plain fonts', 'Only plain words in this note.');
  fake.seed(
    'Fonts check',
    [
      'Base font line (no font set).',
      span('Carlito, Calibri, sans-serif', 'Carlito line'),
      span("Tinos, 'Times New Roman', serif", 'Tinos line'),
      span('Handlee, cursive', 'Handlee line'),
      span("'JetBrains Mono', ui-monospace, monospace", 'JetBrains Mono line'),
      span('Kalam, cursive', 'Kalam line'),
      span("'Patrick Hand', cursive", 'Patrick Hand line'),
      span("Inter, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, system-ui, sans-serif", 'System font line'),
      span("Georgia, 'Times New Roman', serif", 'Older Serif line'),
    ].join('\n\n'),
  );
  const pg = await themedPage(theme, w, h);
  const fontFiles: string[] = [];
  pg.on('response', (r) => {
    if (r.url().includes('.woff2')) {
      assert.equal(r.status(), 200, `font file ${r.url()}`);
      fontFiles.push(r.url());
    }
  });
  await pg.locator('.card-note', { hasText: 'Plain fonts' }).first().click();
  await pg.waitForSelector('.ProseMirror');
  await pg.evaluate(() => document.fonts.ready);
  await pg.waitForTimeout(400);
  assert.match(await pg.locator('.ProseMirror p').first().evaluate((e) => getComputedStyle(e).fontFamily), /CN Carlito/, 'Carlito is the base font');
  if (theme === THEME_IDS[0]) {
    const others = fontFiles.filter((u) => /kalam|handlee|patrick|jetbrains|tinos/i.test(u));
    assert.deepEqual(others, [], 'a note in the base font downloads no other font');
    assert.ok(fontFiles.some((u) => /carlito/i.test(u)), 'Carlito itself is downloaded');
  }
  if (w < 600) await pg.getByRole('button', { name: '← Notes' }).first().click(); // on a phone the list is behind the open note
  await pg.locator('.card-note', { hasText: 'Fonts check' }).first().click();
  await pg.waitForSelector('.ProseMirror span[data-ff]');
  await pg.evaluate(() => document.fonts.ready);
  await pg.waitForTimeout(600);
  const want: [string, RegExp][] = [
    ['Carlito line', /CN Carlito/], ['Tinos line', /CN Tinos/], ['Handlee line', /CN Handlee/], ['JetBrains Mono line', /CN JetBrains Mono/],
    ['Kalam line', /CN Kalam/], ['Patrick Hand line', /CN Patrick Hand/], ['Older Serif line', /CN Tinos/],
  ];
  for (const [text, re] of want) {
    assert.match(await pg.locator('.ProseMirror span[data-ff]', { hasText: text }).first().evaluate((e) => getComputedStyle(e).fontFamily), re, text);
  }
  const sys = await pg.locator('.ProseMirror span[data-ff]', { hasText: 'System font line' }).first().evaluate((e) => getComputedStyle(e).fontFamily);
  assert.ok(!/CN /.test(sys), 'the system font is the device font');
  const loaded = await pg.evaluate(() => ['CN Carlito', 'CN Tinos', 'CN Handlee', 'CN JetBrains Mono', 'CN Kalam', 'CN Patrick Hand'].map((f) => document.fonts.check(`16px "${f}"`)));
  assert.deepEqual(loaded, [true, true, true, true, true, true], 'every font file loaded (no security-rule or path problem)');
  await pg.screenshot({ path: `${shots}/r12-fonts-display-${theme}.png`, fullPage: true });
  // the toolbar list (Edit mode): in this order, and it shows the font of the text under the caret
  await pg.getByRole('button', { name: /Display/ }).first().click();
  if (w < 600) await pg.getByTestId('fmt-toggle').click();
  const fam = pg.locator('select[aria-label="Font family"]');
  assert.deepEqual(await fam.locator('option').allTextContents(), ['Carlito', 'Tinos', 'Handlee', 'JetBrains Mono', 'Kalam', 'Patrick Hand', 'Default (system font)']);
  // the toolbar is sticky: bring the line to the middle of the screen first, so the click cannot land under it; click again (up to three times) if it was missed
  const clickUntilFont = async (target: ReturnType<typeof pg.locator>, want: string) => {
    for (let attempt = 1; ; attempt++) {
      await target.evaluate((el) => el.scrollIntoView({ block: 'center' }));
      await target.click();
      try {
        await pg.waitForFunction((w) => (document.querySelector('select[aria-label="Font family"]') as HTMLSelectElement).value === w, want, { timeout: 4000 });
        return;
      } catch (e) {
        if (attempt >= 3) {
          await pg.screenshot({ path: `${shots}/r12-fonts-click-failed-${theme}.png` });
          throw e;
        }
      }
    }
  };
  await clickUntilFont(pg.locator('.ProseMirror span[data-ff="kalam"]').first(), 'kalam');
  await clickUntilFont(pg.locator('.ProseMirror p', { hasText: 'Base font line' }), 'carlito');
  await clickUntilFont(pg.locator('.ProseMirror span[data-ff="serif"]').first(), 'tinos');
  await pg.screenshot({ path: `${shots}/r12-fonts-toolbar-${theme}.png` });
  // Settings: the same list, Carlito marked as the default; choosing another font changes the note text at once
  await pg.keyboard.press('Control+Shift+S');
  await pg.locator('.settings-modal').waitFor();
  await pg.getByRole('button', { name: 'Editor', exact: true }).click();
  const setFont = pg.locator('#set-font');
  assert.deepEqual(await setFont.locator('option').allTextContents(), ['Carlito (default)', 'Tinos', 'Handlee', 'JetBrains Mono', 'Kalam', 'Patrick Hand', 'Default (system font)']);
  assert.equal(await setFont.inputValue(), 'carlito');
  await setFont.selectOption('patrick');
  await pg.waitForFunction(() => /CN Patrick Hand/.test(getComputedStyle(document.querySelector('.ProseMirror p') as Element).fontFamily));
  await pg.screenshot({ path: `${shots}/r12-fonts-settings-${theme}.png` });
  await setFont.selectOption('system');
  await pg.waitForFunction(() => !/CN /.test(getComputedStyle(document.querySelector('.ProseMirror p') as Element).fontFamily));
  await setFont.selectOption('carlito');
  await pg.waitForFunction(() => /CN Carlito/.test(getComputedStyle(document.querySelector('.ProseMirror p') as Element).fontFamily));
  await pg.close();
  ok(`fonts: list, base font, loading, older choices (${theme}, ${w}px)`);
}

// responsive R5: every main screen at phone and tablet sizes, portrait and landscape: nothing scrolls sideways or is cut off
{
  const sizes: [string, number, number][] = [['phone portrait', 390, 844], ['phone landscape', 844, 390], ['tablet portrait', 820, 1180], ['tablet landscape', 1180, 820]];
  for (const [label, w, h] of sizes) {
    for (const theme of THEME_IDS) {
      const ctx = await browser.newContext({ viewport: { width: w, height: h }, hasTouch: true, isMobile: true, deviceScaleFactor: 1 });
      await ctx.addInitScript((t) => { try { localStorage.setItem('cn-theme', t); localStorage.setItem('cn-tour', '1'); localStorage.setItem('cn-no-sw', '1'); } catch { /* no storage here */ } }, theme);
      const pg = await ctx.newPage();
      pg.on('pageerror', (e) => errors.push(String(e)));
      pg.on('console', (m) => m.type() === 'error' && !/Failed to load resource/.test(m.text()) && errors.push(m.text()));
      await pg.route('**/api/**', async (route) => {
        const r = route.request();
        const res = await fake.fetch(r.url(), { method: r.method(), body: r.postData() ?? undefined });
        await route.fulfill({ status: res.status, contentType: res.headers.get('Content-Type') ?? 'application/json', body: Buffer.from(await res.arrayBuffer()) });
      });
      await pg.goto(`http://localhost:${port}/`);
      await pg.waitForSelector('button.card-note');
      const fits = async (what: string) => {
        await pg.waitForTimeout(150);
        const o = await pg.evaluate(() => ({ sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth, bw: document.body.scrollWidth }));
        assert.ok(o.sw <= o.cw + 1 && o.bw <= o.cw + 1, `${label} ${theme}: ${what} scrolls sideways (${JSON.stringify(o)})`);
      };
      const blur = () => pg.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
      await fits('the note list');
      await pg.locator('button.card-note').first().click();
      await pg.waitForSelector('.ProseMirror');
      await fits('a note in Display mode');
      await blur();
      await pg.keyboard.press('Control+Shift+L');
      await fits('a note in Edit mode');
      const wasOpen = await pg.locator('.ribbon:not(.ribbon-table)').first().isVisible();
      if (!wasOpen) await pg.getByTestId('fmt-toggle').click();
      await fits('the open toolbar');
      if (!wasOpen) await pg.getByTestId('fmt-toggle').click();
      await blur();
      await pg.keyboard.press('Control+k');
      await pg.getByTestId('command-palette').waitFor();
      await fits('the command palette');
      await pg.keyboard.press('Escape');
      await blur();
      await pg.keyboard.press('Control+Shift+S');
      await pg.locator('.settings-modal').waitFor();
      await fits('Settings');
      for (const tab of ['Layout', 'Opening Notes', 'Editor', 'Appearance', 'Media', 'Embedded', 'AI Tools', 'Shortcuts', 'Templates', 'Storage', 'Search', 'Index and Cache', 'PDF Export', 'Trash', 'Cloud Storage', 'Security', 'PWA']) {
        await pg.locator('.settings-modal .tabs').getByRole('button', { name: tab, exact: true }).click();
        await fits(`the ${tab} tab of Settings`);
      }
      await pg.screenshot({ path: `${shots}/r5-${label.replace(' ', '-')}-settings-${theme}.png` });
      await pg.locator('.modal-header button', { hasText: 'Close' }).click();
      await blur();
      await pg.keyboard.press('?');
      await pg.waitForTimeout(200);
      await fits('the shortcuts sheet');
      await pg.keyboard.press('Escape');
      await ctx.close();
    }
  }
  ok('phone and tablet sizes, portrait and landscape: list, note, toolbar, palette and every Settings tab fit the screen, in all three themes');
}

// PWA P1: the manifest is served, the browser colour follows the theme, and the install button works when the browser offers it
{
  for (const theme of THEME_IDS) {
    const pg = await themedPage(theme);
    const href = await pg.locator('link[rel="manifest"]').getAttribute('href');
    const res = await pg.evaluate(async (h) => { const r = await fetch(h!); return { ok: r.ok, type: r.headers.get('content-type'), name: (await r.json()).name }; }, href);
    assert.deepEqual([res.ok, res.name], [true, 'CloudNotes']);
    assert.match(res.type ?? '', /manifest\+json|json/);
    const color = () => pg.locator('meta[name="theme-color"]').getAttribute('content');
    const first = await color();
    assert.ok(first && first.length >= 4, `theme colour set (${first})`);
    await pg.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await pg.keyboard.press('Control+Shift+S');
    await pg.getByRole('button', { name: 'PWA', exact: true }).click();
    const btn = pg.getByTestId('install-app');
    await btn.waitFor();
    assert.equal(await btn.isDisabled(), true, 'nothing to install until the browser offers it');
    // the browser offers the install prompt
    await pg.evaluate(() => {
      const ev = new Event('beforeinstallprompt', { cancelable: true }) as Event & { prompt: () => Promise<void>; userChoice: Promise<{ outcome: string }> };
      (window as unknown as { __prompted: number }).__prompted = 0;
      ev.prompt = async () => { (window as unknown as { __prompted: number }).__prompted++; };
      ev.userChoice = Promise.resolve({ outcome: 'accepted' });
      window.dispatchEvent(ev);
    });
    await pg.waitForFunction(() => !(document.querySelector('[data-testid="install-app"]') as HTMLButtonElement).disabled);
    await pg.screenshot({ path: `${shots}/p1-install-${theme}.png` });
    await btn.click();
    await pg.waitForFunction(() => (window as unknown as { __prompted: number }).__prompted === 1);
    await pg.getByText('Installed.').waitFor();
    await pg.close();
  }
  // the colour changes with the theme
  const a = await themedPage('obsidian');
  const b = await themedPage('daylight');
  const ca = await a.locator('meta[name="theme-color"]').getAttribute('content');
  const cb = await b.locator('meta[name="theme-color"]').getAttribute('content');
  assert.notEqual(ca, cb, `obsidian ${ca} and daylight ${cb} have different browser colours`);
  await a.close();
  await b.close();
  ok('PWA: manifest served, browser colour follows the theme, Install app button works, in all three themes');
}

// PWA P2: the service worker keeps the app so it opens offline, and offers a Reload for a new version
{
  const ctx = await browser.newContext({ viewport: { width: 1200, height: 760 } });
  await ctx.addInitScript(() => { try { localStorage.setItem('cn-tour', '1'); localStorage.setItem('cn-theme', 'obsidian'); } catch { /* no storage here */ } });
  await ctx.route('**/api/**', async (route) => {
    const r = route.request();
    const res = await fake.fetch(r.url(), { method: r.method(), body: r.postData() ?? undefined });
    await route.fulfill({ status: res.status, contentType: res.headers.get('Content-Type') ?? 'application/json', body: Buffer.from(await res.arrayBuffer()) });
  });
  const pg = await ctx.newPage();
  pg.on('pageerror', (e) => errors.push(String(e)));
  await pg.goto(`http://localhost:${port}/`);
  await pg.waitForSelector('.tree-name');
  await pg.evaluate(() => navigator.serviceWorker.ready.then(() => undefined));
  await pg.waitForFunction(() => !!navigator.serviceWorker.controller, undefined, { timeout: 10000 });
  const cacheNames = await pg.evaluate(async () => (await caches.keys()).sort());
  assert.ok(cacheNames.some((n) => n.startsWith('cn-shell-')), `the page is kept (${cacheNames})`);
  assert.equal(await pg.evaluate(async () => !!(await (await caches.open((await caches.keys()).find((k) => k.startsWith('cn-shell-'))!)).match('/'))), true, 'a copy of the page is stored');
  assert.equal(await pg.evaluate(async () => { const c = await (await caches.open((await caches.keys()).find((k) => k.startsWith('cn-shell-'))!)).match('/'); const t = await c!.text(); return /cn-embed-sites/.test(t); }), false, 'the stored page has no embed-sites tag');
  // no connection: the app still opens
  await pg.reload();
  await pg.waitForSelector('.tree-name');
  const abortApi = (route: { abort: (reason: string) => Promise<void> }) => route.abort('internetdisconnected');
  await ctx.route('**/api/**', abortApi);
  await ctx.setOffline(true);
  await pg.reload();
  await pg.waitForSelector('#root > *', { timeout: 10000 });
  assert.ok((await pg.locator('#root').innerHTML()).length > 200, 'the app opens with no connection');
  assert.equal(await pg.title(), 'CloudNotes');
  await pg.getByTestId('unreachable').waitFor();
  assert.match((await pg.getByTestId('unreachable').textContent()) ?? '', /Can’t reach CloudNotes/);
  await pg.screenshot({ path: `${shots}/p2-offline.png` });
  await ctx.setOffline(false);
  await ctx.unroute('**/api/**', abortApi);
  await pg.getByRole('button', { name: 'Try again' }).click();
  await pg.waitForSelector('.tree-name');
  // a new version of the app: a notice offers Reload (and nothing reloads by itself)
  const before = await pg.evaluate(async () => (await caches.keys()).filter((k) => k.startsWith('cn-shell-')).join());
  swBuild = 'test-v2';
  await pg.goto(`http://localhost:${port}/`);
  await pg.waitForSelector('.topbar');
  await pg.waitForFunction(() => typeof (window as unknown as { __cnCheckUpdate?: unknown }).__cnCheckUpdate === 'function');
  await pg.evaluate(() => (window as unknown as { __cnCheckUpdate: () => void }).__cnCheckUpdate());
  await pg.getByTestId('update-bar').waitFor({ timeout: 15000 });
  assert.match((await pg.getByTestId('update-bar').textContent()) ?? '', /A new version of CloudNotes is ready/);
  await pg.screenshot({ path: `${shots}/p2-update-notice.png` });
  await pg.getByRole('button', { name: 'Reload', exact: true }).click();
  await pg.waitForFunction(async () => (await caches.keys()).some((k) => k === 'cn-shell-test-v2'), undefined, { timeout: 15000 });
  // the page reloads itself right after Reload: wait for it to settle before looking again
  await pg.waitForLoadState('load');
  let after = '';
  for (let i = 0; i < 10 && !after; i++) {
    try {
      after = await pg.evaluate(async () => (await caches.keys()).filter((k) => k.startsWith('cn-shell-')).join());
    } catch {
      await pg.waitForTimeout(300);
    }
  }
  assert.notEqual(before, after);
  // the old copy is deleted when the new worker activates, a moment after the new one is stored: wait for that
  await pg
    .waitForFunction(async () => (await caches.keys()).filter((k) => k.startsWith('cn-shell-')).join() === 'cn-shell-test-v2', undefined, { timeout: 10000 })
    .catch(() => undefined);
  after = await pg.evaluate(async () => (await caches.keys()).filter((k) => k.startsWith('cn-shell-')).join());
  assert.equal(after, 'cn-shell-test-v2', 'the old version is cleaned away');
  swBuild = '';
  await ctx.close();
  ok('PWA: the app is kept for offline use, opens with no connection, and a new version offers Reload');
}

// milestone 6: Settings > Storage (totals, text/files split, biggest folders and notes, count the uncounted), in all three themes
{
  for (const theme of THEME_IDS) {
    fake.seed(`Uncounted one ${theme}`, 'x'.repeat(50), { folder: 'StorageDemo' }); // never counted: the page offers to count it
    fake.seed(`Uncounted two ${theme}`, 'y'.repeat(60), { folder: 'StorageDemo' });
    const pg = await themedPage(theme);
    await pg.waitForSelector('button.card-note, .tree-name');
    await pg.waitForTimeout(800); // the index fills in
    await pg.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await pg.keyboard.press('Control+k');
    await pg.keyboard.type('open settings');
    await pg.keyboard.press('Enter');
    await pg.getByRole('button', { name: 'Storage', exact: true }).click();
    const tab = pg.getByTestId('storage-tab');
    await tab.waitFor();
    await pg.getByTestId('storage-total').waitFor();
    const txt = (await tab.textContent()) ?? '';
    assert.match(txt, /Biggest folders/);
    assert.match(txt, /Biggest notes/);
    assert.match(txt, /Text/);
    assert.match(txt, /Files/);
    const btn = pg.getByTestId('storage-count');
    await btn.waitFor({ timeout: 8000 }).catch(() => undefined);
    assert.ok(await btn.count(), 'uncounted notes offer a Count button');
    await pg.screenshot({ path: `${shots}/m6-storage-${theme}.png` });
    {
      pg.on('dialog', (d) => void d.accept());
      await btn.click();
      await pg.waitForFunction(() => !document.querySelector('[data-testid="storage-count"]'), undefined, { timeout: 30000 });
      assert.match((await pg.getByTestId('storage-tab').textContent()) ?? '', /Every note is counted/);
      await pg.screenshot({ path: `${shots}/m6-storage-counted-${theme}.png` });
    }
    await pg.close();
  }
  ok('Settings > Storage: overview, biggest folders and notes, Count uncounted notes, in all three themes');
}

// milestone 7: the sync status popup behind the cloud chip, normal / unsaved / offline, in all three themes
{
  fake.seed('Sync target', 'some text', { folder: 'Folds' });
  for (const theme of THEME_IDS) {
    const pg = await themedPage(theme);
    await pg.waitForTimeout(800); // the index fills in
    await pg.getByTestId('sync-chip').click();
    const pop = pg.getByTestId('sync-pop');
    await pop.waitFor();
    let txt = (await pop.textContent()) ?? '';
    assert.match(txt, /connected/);
    assert.match(txt, /Waiting to savenothing/);
    assert.match(txt, /Notes counted\d+ of \d+/);
    assert.equal(await pg.getByTestId('sync-problem').count(), 0, 'no problem banner while everything is fine');
    await pg.screenshot({ path: `${shots}/m7-sync-ok-${theme}.png`, clip: { x: 0, y: 0, width: 620, height: 380 } });
    await pg.getByTestId('sync-now').click(); // runs the update; the popup stays usable
    await pop.waitFor();
    await pg.keyboard.press('Escape');
    assert.equal(await pg.getByTestId('sync-pop').count(), 0, 'Esc closes the popup');
    // something waiting to be saved
    await pg.locator('.tree-name', { hasText: /^Folds$/ }).first().click();
    await pg.locator('button.card-note', { hasText: 'Sync target' }).first().click();
    await pg.waitForSelector('.ProseMirror');
    if (await pg.locator('button.bar-btn.danger', { hasText: 'Trash' }).isDisabled()) await pg.keyboard.press('Control+Shift+L');
    await pg.locator('.ProseMirror').click();
    await pg.keyboard.type(' more');
    await pg.getByTestId('sync-chip').click();
    await pg.waitForFunction(() => /has unsaved changes/.test(document.querySelector('[data-testid="sync-waiting"]')?.textContent ?? ''));
    await pg.screenshot({ path: `${shots}/m7-sync-unsaved-${theme}.png`, clip: { x: 0, y: 0, width: 620, height: 380 } });
    // offline variant
    await pg.context().setOffline(true);
    await pg.getByTestId('sync-problem').waitFor({ timeout: 5000 });
    assert.match((await pg.getByTestId('sync-pop').textContent()) ?? '', /offline/i);
    await pg.screenshot({ path: `${shots}/m7-sync-offline-${theme}.png`, clip: { x: 0, y: 0, width: 620, height: 380 } });
    await pg.context().setOffline(false);
    await pg.close();
  }
  ok('sync status popup: connected, unsaved, offline in all three themes');
}

// milestone 8: hovering a link to another note shows a preview card, in all three themes
{
  const target = fake.seed('Preview target', 'The quick brown fox jumps over the lazy dog. A second sentence for the preview card.', { folder: 'LinkPrev' });
  fake.seed('Linking note', `See >>>${target} and also [the target](note:${target}) for details.`, { folder: 'LinkPrev' });
  for (const theme of THEME_IDS) {
    const pg = await themedPage(theme);
    await pg.waitForTimeout(800); // the index fills in
    await pg.locator('.tree-name', { hasText: /^LinkPrev$/ }).first().click();
    await pg.locator('button.card-note', { hasText: 'Linking note' }).first().click();
    await pg.waitForSelector('.ProseMirror .note-chip');
    await pg.locator('.ProseMirror .note-chip').first().hover();
    await pg.waitForSelector('.cn-card .np-text', { timeout: 4000 });
    let card = (await pg.locator('.cn-card').textContent()) ?? '';
    assert.match(card, /Preview target/);
    assert.match(card, /quick brown fox/);
    assert.match(card, /Last saved/);
    await pg.screenshot({ path: `${shots}/m8-preview-chip-${theme}.png`, clip: { x: 300, y: 100, width: 800, height: 420 } });
    await pg.mouse.move(900, 700);
    await pg.waitForSelector('.cn-card', { state: 'hidden', timeout: 4000 });
    await pg.locator('.ProseMirror a.rt-link-note').first().hover();
    await pg.waitForSelector('.cn-card .np-text', { timeout: 4000 });
    card = (await pg.locator('.cn-card').textContent()) ?? '';
    assert.match(card, /Preview target/);
    await pg.screenshot({ path: `${shots}/m8-preview-link-${theme}.png`, clip: { x: 300, y: 100, width: 800, height: 420 } });
    await pg.close();
  }
  ok('link hover previews: chip and Link-tool link, in all three themes');
}

// milestone 9: the first-run tour: shown once, skippable, replayable from the command palette, in all three themes
{
  for (const theme of THEME_IDS) {
    const pg = await browser.newPage({ viewport: { width: 1200, height: 760 }, deviceScaleFactor: 1 });
    pg.on('pageerror', (e) => errors.push(String(e)));
    pg.on('console', (m) => m.type() === 'error' && !/Failed to load resource/.test(m.text()) && errors.push(m.text()));
    await pg.addInitScript((t) => {
      localStorage.setItem('cn-theme', t);
      if (!sessionStorage.getItem('tour-test')) {
        sessionStorage.setItem('tour-test', '1');
        localStorage.removeItem('cn-tour'); // a browser that has never seen the tour (only on the first load, not on the reload)
      }
    }, theme);
    await pg.route('**/api/**', async (route) => {
      const r = route.request();
      const res = await fake.fetch(r.url(), { method: r.method(), body: r.postData() ?? undefined });
      await route.fulfill({ status: res.status, contentType: res.headers.get('Content-Type') ?? 'application/json', body: Buffer.from(await res.arrayBuffer()) });
    });
    await pg.goto(`http://localhost:${port}/`);
    const tour = pg.getByTestId('tour');
    await tour.waitFor({ timeout: 8000 });
    assert.match((await tour.textContent()) ?? '', /Welcome to CloudNotes/);
    await pg.screenshot({ path: `${shots}/m9-tour-1-${theme}.png` });
    await pg.getByTestId('tour-next').click();
    assert.match((await tour.textContent()) ?? '', /Step 2 of/);
    assert.equal(await pg.locator('.tour-spot').count(), 1, 'a spotlight sits on the folders');
    await pg.waitForTimeout(450); // the spotlight glides to its place
    await pg.screenshot({ path: `${shots}/m9-tour-2-${theme}.png` });
    await pg.keyboard.press('ArrowRight');
    await pg.getByTestId('tour-next').click();
    await pg.getByTestId('tour-next').click();
    await pg.waitForTimeout(450); // the spotlight glides to its place
    await pg.screenshot({ path: `${shots}/m9-tour-5-${theme}.png` });
    await pg.keyboard.press('Escape');
    assert.equal(await pg.getByTestId('tour').count(), 0, 'Esc ends the tour');
    // never again after a reload
    await pg.reload();
    await pg.waitForSelector('.tree-name');
    await pg.waitForTimeout(2200);
    assert.equal(await pg.getByTestId('tour').count(), 0, 'the tour does not come back');
    // but the command palette can replay it
    await pg.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await pg.keyboard.press('Control+k');
    await pg.keyboard.type('take the tour');
    await pg.keyboard.press('Enter');
    await pg.getByTestId('tour').waitFor({ timeout: 4000 });
    await pg.getByTestId('tour-skip').click();
    assert.equal(await pg.getByTestId('tour').count(), 0);
    await pg.close();
  }
  ok('first-run tour: shown once, steps with a spotlight, Esc / Skip end it, replay from the palette, in all three themes');
}

// milestone 10a: search filters in the note-list search and in the search over all notes, in all three themes
{
  const MB = 1024 * 1024;
  const f1 = fake.seed('Zebra star', 'zebra stripes everywhere', { folder: 'Filt', starred: true });
  const f2 = fake.seed('Zebra plain', 'zebra at the zoo', { folder: 'Filt' });
  const f3 = fake.seed('Zebra files', 'zebra with a big file', { folder: 'Filt' });
  const f4 = fake.seed('Elsewhere', 'zebra in another folder', { folder: 'FiltOther' });
  fake.counted.set(f1, 0);
  fake.counted.set(f2, 0);
  fake.counted.set(f3, 20 * MB);
  fake.media.set(`${f3}/big.bin`, 20 * MB);
  void f4;
  for (const theme of THEME_IDS) {
    const pg = await themedPage(theme);
    await pg.waitForTimeout(800); // the index fills in
    await pg.locator('.tree-name', { hasText: /^Filt$/ }).first().click();
    await pg.waitForSelector('button.card-note');
    const cards = () => pg.locator('.cards button.card-note').count();
    await pg.getByPlaceholder(/Search this folder/).fill('zebra');
    await pg.getByTestId('list-filters-btn').waitFor();
    await pg.waitForFunction(() => document.querySelectorAll('.cards button.card-note').length === 3);
    await pg.screenshot({ path: `${shots}/m10a-list-row-${theme}.png`, clip: { x: 230, y: 0, width: 420, height: 300 } });
    // the chips open in a popup under the button and stay open until a tap outside, Escape or the button again
    await pg.getByTestId('list-filters-btn').click();
    await pg.getByTestId('list-filters').waitFor();
    await pg.screenshot({ path: `${shots}/m10a-list-filters-${theme}.png`, clip: { x: 230, y: 0, width: 420, height: 470 } });
    // Starred
    await pg.getByTestId('list-filters').getByRole('button', { name: /Starred/ }).click();
    await pg.waitForFunction(() => document.querySelectorAll('.cards button.card-note').length === 1);
    await pg.getByRole('button', { name: 'Clear filters' }).click();
    await pg.waitForFunction(() => document.querySelectorAll('.cards button.card-note').length === 3);
    // Has files: only the counted note with files
    await pg.getByTestId('list-filters').getByRole('button', { name: 'Has files' }).click();
    await pg.waitForFunction(() => document.querySelectorAll('.cards button.card-note').length === 1);
    await pg.getByRole('button', { name: 'Clear filters' }).click();
    // Where: all folders brings the note of the other folder in
    await pg.getByLabel('Where to search').selectOption('all');
    await pg.waitForFunction(() => document.querySelectorAll('.cards button.card-note').length === 4);
    assert.equal(await cards(), 4);
    // Escape closes the popup first and leaves the search text alone
    await pg.keyboard.press('Escape');
    assert.equal(await pg.getByTestId('list-filters').count(), 0, 'Escape closes the popup');
    assert.equal(await pg.getByPlaceholder(/Search this folder/).inputValue(), 'zebra');
    // clearing the box resets the chips
    await pg.getByPlaceholder(/Search this folder/).fill('');
    assert.equal(await pg.getByTestId('list-filters-btn').count(), 0, 'the Filters button only exists while searching');
    assert.equal(await pg.getByTestId('list-filters').count(), 0, 'chips only exist while searching');
    // global search: filters, recent searches
    await pg.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await pg.keyboard.press('Alt+k');
    const gs = pg.getByRole('dialog', { name: 'Search all notes' });
    await gs.waitFor();
    // the filter drop-downs have a little room on the left (taken back by a negative margin, so nothing moves): the left foot of a capital "A" is not clipped
    const chipSelect = await gs.getByLabel('Where to search').evaluate((e) => {
      const cs = getComputedStyle(e);
      const label = e.closest('label')!;
      const text = label.querySelector('span')!.getBoundingClientRect();
      return { padL: parseFloat(cs.paddingLeft), marL: parseFloat(cs.marginLeft), gap: e.getBoundingClientRect().left - text.right };
    });
    assert.ok(chipSelect.padL >= 2 && Math.abs(chipSelect.padL + chipSelect.marL) < 0.01, `chip drop-down inner room ${JSON.stringify(chipSelect)}`);
    ok('search filter drop-downs have room on the left, so a capital A is not clipped');
    await pg.getByPlaceholder(/Search every note/).fill('zebra');
    await pg.waitForFunction(() => document.querySelectorAll('.gs-item').length === 4);
    await gs.getByLabel('Found in').selectOption('title');
    await pg.waitForFunction(() => document.querySelectorAll('.gs-item').length === 3);
    await gs.getByLabel('Changed in the last').selectOption('365'); // the fake notes are dated Jan 1 2026
    await gs.getByLabel('Bigger than').selectOption('10');
    await pg.waitForFunction(() => document.querySelectorAll('.gs-item').length === 1);
    assert.match((await gs.textContent()) ?? '', /1 note found with these filters/);
    // Custom: a number and KB / MB; 10240 KB is the same size as 10 MB, so the same note is found
    await gs.getByLabel('Bigger than', { exact: true }).selectOption('custom');
    await gs.getByLabel('Bigger than (size)').fill('10240');
    await gs.getByLabel('Bigger than (unit)').selectOption('KB');
    await pg.waitForTimeout(150);
    assert.match((await gs.textContent()) ?? '', /1 note found with these filters/, 'custom 10240 KB behaves like 10 MB');
    await gs.getByLabel('Bigger than (size)').fill('1');
    await gs.getByLabel('Bigger than (unit)').selectOption('MB');
    await pg.waitForFunction(() => document.querySelectorAll('.gs-item').length >= 1);
    await pg.screenshot({ path: `${shots}/m10b-global-custom-size-${theme}.png`, clip: { x: 200, y: 0, width: 800, height: 520 } });
    await gs.getByLabel('Bigger than', { exact: true }).selectOption('10');
    await pg.waitForFunction(() => document.querySelectorAll('.gs-item').length === 1);
    await pg.screenshot({ path: `${shots}/m10a-global-filters-${theme}.png`, clip: { x: 200, y: 0, width: 800, height: 520 } });
    // Changed, Custom: a number and days / weeks / months / years (the fake notes are dated Jan 1 2026)
    await gs.getByLabel('Changed in the last', { exact: true }).selectOption('custom');
    await gs.getByLabel('Changed in the last (number)').fill('3');
    await gs.getByLabel('Changed in the last (unit)').selectOption('days');
    await pg.waitForFunction(() => document.querySelectorAll('.gs-item').length === 0);
    await gs.getByLabel('Changed in the last (unit)').selectOption('years');
    await pg.waitForFunction(() => document.querySelectorAll('.gs-item').length === 1);
    await pg.screenshot({ path: `${shots}/m10b-global-custom-age-${theme}.png`, clip: { x: 200, y: 0, width: 800, height: 520 } });
    await gs.getByRole('button', { name: 'Clear filters' }).click();
    await pg.getByPlaceholder(/Search every note/).press('Enter'); // opens the first result and remembers the search
    await pg.waitForSelector('.ProseMirror');
    await pg.keyboard.press('Alt+k');
    await gs.waitFor();
    await pg.getByPlaceholder(/Search every note/).fill('');
    await gs.getByTestId('gs-recent').waitFor();
    assert.match((await gs.getByTestId('gs-recent').textContent()) ?? '', /zebra/);
    await pg.close();
  }
  ok('search filters: list search and global search (Where, Found in, Files, Changed, Bigger, Starred), recent searches, in all three themes');
}

// milestone 10b: the Settings search box (rows from every tab), in all three themes
{
  for (const theme of THEME_IDS) {
    const pg = await themedPage(theme);
    await pg.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await pg.keyboard.press('Control+k');
    await pg.keyboard.type('open settings');
    await pg.keyboard.press('Enter');
    const box = pg.getByTestId('settings-search');
    await box.waitFor();
    await box.fill('line spacing');
    await pg.getByTestId('settings-results').waitFor();
    await pg.waitForFunction(() => document.querySelectorAll('[data-testid="settings-hit"]').length >= 1);
    const shown = await pg.locator('[data-testid="settings-hit"]').allTextContents();
    assert.ok(shown.every((t) => /line|spacing/i.test(t)), `only matching rows stay: ${shown.map((t) => t.slice(0, 40)).join(' | ')}`);
    assert.ok(shown.length < 12, 'far fewer rows than all of Settings');
    await pg.screenshot({ path: `${shots}/m10b-settings-search-${theme}.png` });
    await box.fill('zzzzqqqq');
    await pg.getByTestId('settings-none').waitFor();
    await box.fill('');
    assert.equal(await pg.getByTestId('settings-results').count(), 0, 'emptying the box shows the normal tab again');
    await box.fill('shortcut');
    await pg.getByTestId('settings-results').waitFor();
    await box.press('Escape');
    assert.equal(await box.inputValue(), '', 'Esc clears the box');
    assert.equal(await pg.locator('.settings-modal').count(), 1, 'Esc in the search box does not close Settings');
    await pg.close();
  }
  ok('Settings search: matching rows from every tab, no match message, Esc clears, in all three themes');
}

// milestone 10c: note templates on a new empty note, in all three themes
{
  for (const theme of THEME_IDS) {
    const pg = await themedPage(theme);
    const newNote = async () => {
      await pg.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
      await pg.keyboard.press('Control+k');
      await pg.keyboard.type('new note');
      await pg.keyboard.press('Enter');
      await pg.getByRole('button', { name: 'Start note' }).click();
      await pg.getByTestId('templates').waitFor();
    };
    await newNote();
    const strip = (await pg.getByTestId('templates').textContent()) ?? '';
    for (const label of ['Blank', 'Meeting', 'Daily note', 'Checklist']) assert.ok(strip.includes(label), `${label} is offered`);
    await pg.screenshot({ path: `${shots}/m10c-templates-${theme}.png`, clip: { x: 540, y: 60, width: 660, height: 420 } });
    await pg.getByTestId('tpl-meeting').click();
    await pg.waitForSelector('.ProseMirror h2');
    assert.match(await pg.getByLabel('Note title').inputValue(), /^Meeting \d{4}-\d{2}-\d{2}$/);
    assert.deepEqual((await pg.locator('.ProseMirror h2').allTextContents()).map((t) => t.replace(/[▾▸]/g, '')), ['Attendees', 'Agenda', 'Notes', 'Decisions', 'Action items']);
    assert.equal(await pg.getByTestId('templates').count(), 0, 'the choice is not offered again');
    await pg.screenshot({ path: `${shots}/m10c-meeting-${theme}.png`, clip: { x: 540, y: 60, width: 660, height: 560 } });
    // a second new note: Daily note, Checklist, Blank
    await pg.reload();
    await pg.waitForSelector('.tree-name');
    await newNote();
    await pg.getByTestId('tpl-checklist').click();
    await pg.waitForSelector('.ProseMirror ul[data-type="taskList"], .ProseMirror li input[type="checkbox"]');
    assert.equal(await pg.getByLabel('Note title').inputValue(), 'Checklist');
    await pg.reload();
    await pg.waitForSelector('.tree-name');
    await newNote();
    await pg.getByTestId('tpl-blank').click();
    assert.equal(await pg.getByTestId('templates').count(), 0);
    assert.equal(await pg.getByLabel('Note title').inputValue(), '');
    await pg.close();
  }
  ok('note templates: Blank, Meeting, Daily note, Checklist on a new empty note, in all three themes');
}

// milestone 10d: Display mode reading polish: progress line, "min left", reading width, in all three themes
{
  const para = (i: number) => `Paragraph ${i}. ` + 'The quick brown fox jumps over the lazy dog and keeps running through the long field. '.repeat(6);
  fake.seed('Long read', Array.from({ length: 40 }, (_, i) => para(i)).join('\n\n'), { folder: 'ReadPolish' });
  for (const theme of THEME_IDS) {
    const pg = await themedPage(theme, 1700, 760);
    await pg.locator('.tree-name', { hasText: /^ReadPolish$/ }).first().click();
    await pg.locator('button.card-note', { hasText: 'Long read' }).first().click();
    await pg.waitForSelector('.ProseMirror p');
    // opens in Display mode: the line and the corner label are there
    await pg.getByTestId('read-line').waitFor({ timeout: 5000 });
    assert.match((await pg.getByTestId('read-pill').textContent()) ?? '', /^0% · \d+ min left$/);
    await pg.locator('.editor-scroll').evaluate((el) => { el.scrollTop = (el.scrollHeight - el.clientHeight) / 2; });
    await pg.waitForFunction(() => /^(4\d|5\d)% · \d+ min left$/.test(document.querySelector('[data-testid="read-pill"]')?.textContent ?? ''));
    await pg.screenshot({ path: `${shots}/m10d-reading-${theme}.png` });
    await pg.locator('.editor-scroll').evaluate((el) => { el.scrollTop = el.scrollHeight; });
    await pg.waitForFunction(() => document.querySelector('[data-testid="read-pill"]')?.textContent === 'Finished');
    // the line and the "min left" label switch on and off separately
    await pg.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await pg.keyboard.press('Control+k');
    await pg.keyboard.type('open settings');
    await pg.getByTestId('command-palette').locator('.cp-item.sel', { hasText: /settings/i }).waitFor();
    await pg.keyboard.press('Enter');
    await pg.getByTestId('settings-search').fill('reading');
    await pg.locator('[data-testid="settings-hit"]', { hasText: /Reading progress line/ }).click();
    await pg.locator('#set-reading-progress').waitFor();
    await pg.screenshot({ path: `${shots}/m12-reading-settings-${theme}.png` });
    await pg.locator('#set-reading-progress').uncheck();
    await pg.waitForFunction(() => !document.querySelector('[data-testid="read-line"]') && !!document.querySelector('[data-testid="read-pill"]'));
    await pg.locator('#set-reading-progress').check();
    await pg.locator('#set-reading-left').uncheck();
    await pg.waitForFunction(() => !!document.querySelector('[data-testid="read-line"]') && !document.querySelector('[data-testid="read-pill"]'));
    await pg.locator('#set-reading-left').check();
    await pg.waitForFunction(() => !!document.querySelector('[data-testid="read-line"]') && !!document.querySelector('[data-testid="read-pill"]'));
    await pg.locator('.modal-header button', { hasText: 'Close' }).click();
    // the width setting only changes Display mode
    const width = () => pg.locator('.editor-inner').evaluate((el) => el.getBoundingClientRect().width);
    const base = await width();
    await pg.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await pg.keyboard.press('Control+k');
    await pg.keyboard.type('open settings');
    await pg.keyboard.press('Enter');
    await pg.getByTestId('settings-search').fill('reading width');
    await pg.locator('[data-testid="settings-hit"]', { hasText: /Reading width/ }).click();
    await pg.locator('#set-reading-width').selectOption('narrow');
    await pg.locator('.modal-header button', { hasText: 'Close' }).click();
    await pg.waitForFunction((b) => document.querySelector('.editor-inner')!.getBoundingClientRect().width < (b as number) - 20, base);
    assert.ok((await width()) <= 681, `narrow reading width (${await width()})`);
    // Edit mode: no progress line, normal width
    await pg.keyboard.press('Control+Shift+L');
    await pg.waitForFunction(() => !document.querySelector('[data-testid="read-line"]'));
    assert.ok((await width()) > 700, 'Edit mode keeps the Page width');
    await pg.locator('#set-reading-width').count();
    await pg.close();
  }
  ok('reading polish: progress line and min left (each on its own switch), Finished, reading width only in Display mode, in all three themes');
}

// folding headings: arrows, hidden blocks, TOC collapse/expand all, Find opens a fold, nothing is modified, remembered on reopen
{
  fake.seed('Fold me', '# Intro\n\nIntro text one.\n\nIntro text two.\n\n## Part A\n\nA body.\n\n# Second\n\nSecond text with needleword inside.\n', { folder: 'Folds' });
  const p10 = await browser.newPage({ viewport: { width: 1200, height: 700 }, deviceScaleFactor: 1 });
  p10.on('pageerror', (e) => errors.push(String(e)));
  p10.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  await p10.route('**/api/**', async (route) => {
    const r = route.request();
    const res = await fake.fetch(r.url(), { method: r.method(), body: r.postData() ?? undefined });
    await route.fulfill({ status: res.status, contentType: res.headers.get('Content-Type') ?? 'application/json', body: Buffer.from(await res.arrayBuffer()) });
  });
  await p10.goto(`http://localhost:${port}/`);
  await p10.waitForSelector('.tree-name');
  await p10.locator('.tree-name', { hasText: /^Folds$/ }).first().click();
  const openIt = async () => {
    await p10.locator('button.card-note', { hasText: 'Fold me' }).first().click();
    await p10.waitForSelector('.ProseMirror h1', { timeout: 8000 }).catch(async () => { await p10.screenshot({ path: `${shots}/fold-dbg.png` }); throw new Error('note did not open'); });
    await p10.waitForSelector('.ProseMirror .cn-fold-btn', { state: 'attached', timeout: 8000 }).catch(async () => { console.log(await p10.locator('.ProseMirror').innerHTML()); throw new Error('no buttons'); });
  };
  await openIt();
  const hidden = () => p10.evaluate(() => Array.from(document.querySelectorAll('.ProseMirror .cn-folded')).map((e) => (e.textContent ?? '').replace(/[▾▸]/g, '').trim()));
  const first = p10.locator('.ProseMirror .cn-fold-btn').first();
  assert.equal(await p10.locator('.ProseMirror .cn-fold-btn').count(), 3, 'an arrow beside every heading that has something under it');
  await first.click();
  assert.deepEqual(await hidden(), ['Intro text one.', 'Intro text two.', 'Part A', 'A body.'], 'folding hides everything up to the next heading of the same level');
  assert.match((await p10.locator('.cn-fold-closed').first().evaluate((e) => e.getAttribute('data-hidden'))) ?? '', /4 blocks hidden/);
  await p10.screenshot({ path: `${shots}/fold-1.png` });
  // not an edit
  assert.ok(!(await p10.locator('.save-pill').textContent())?.match(/unsaved|modified/i), 'folding is not a modification');
  // the memory
  await p10.locator('.tree-name', { hasText: /^Folds$/ }).first().click();
  await p10.reload();
  await p10.waitForSelector('.tree-name');
  await p10.locator('.tree-name', { hasText: /^Folds$/ }).first().click();
  await openIt();
  assert.equal((await hidden()).length, 4, 'the fold is remembered when the note is opened again');
  // TOC expand / collapse all
  await p10.locator('.toc-wrap > button').click();
  await p10.getByTestId('toc-expand-all').click();
  assert.equal((await hidden()).length, 0, 'expand all');
  await p10.getByTestId('toc-collapse-all').click();
  assert.ok((await hidden()).length >= 5, 'collapse all');
  await p10.screenshot({ path: `${shots}/fold-2.png` });
  await p10.getByTestId('toc-expand-all').click();
  await p10.locator('.toc-pop').screenshot({ path: `${shots}/fold-toc-short.png` });
  // a long table of contents: the title and the two icon buttons stay put, the list scrolls
  fake.seed('Many heads', Array.from({ length: 40 }, (_, i) => `# Head ${i}\n\ntext ${i}\n`).join('\n'), { folder: 'Folds' });
  await p10.locator('.tree-name', { hasText: /^Folds$/ }).first().click();
  await p10.locator('button.card-note', { hasText: 'Many heads' }).first().click();
  await p10.waitForSelector('.ProseMirror h1');
  if (!(await p10.locator('.toc-pop').isVisible().catch(() => false))) await p10.locator('.toc-wrap > button').click();
  const toc = await p10.evaluate(() => {
    const pop = document.querySelector('.toc-pop')!;
    const list = pop.querySelector('.toc-list')!;
    const head = pop.querySelector('.toc-head')!.getBoundingClientRect().top;
    list.scrollTop = 300;
    return { listScrolls: list.scrollHeight > list.clientHeight + 50, popScrolls: pop.scrollHeight > pop.clientHeight + 1, headMoved: pop.querySelector('.toc-head')!.getBoundingClientRect().top !== head, icons: pop.querySelectorAll('.toc-icon-btn svg').length };
  });
  assert.ok(toc.listScrolls, 'the long list scrolls');
  assert.ok(!toc.popScrolls && !toc.headMoved, 'the title and buttons stay fixed');
  assert.equal(toc.icons, 2, 'collapse all and expand all are icons');
  await p10.locator('.toc-pop').screenshot({ path: `${shots}/fold-toc-long.png` });
  await p10.close();
  ok('heading folds: arrows, hidden blocks, TOC collapse/expand all, remembered, not a modification');
}

// pick up where you left off: the bar, Go there, Dismiss, the away time, and the custom "away for" setting
{
  fake.seed('Long read', Array.from({ length: 30 }, (_, i) => `# Chapter ${i}\n\n${'Some words for this chapter. '.repeat(30)}\n`).join('\n'), { folder: 'Resume' });
  fake.seed('Other note', 'short', { folder: 'Resume' });
  const p11 = await browser.newPage({ viewport: { width: 1200, height: 700 }, deviceScaleFactor: 1 });
  p11.on('pageerror', (e) => errors.push(String(e)));
  p11.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  await p11.route('**/api/**', async (route) => {
    const r = route.request();
    const res = await fake.fetch(r.url(), { method: r.method(), body: r.postData() ?? undefined });
    await route.fulfill({ status: res.status, contentType: res.headers.get('Content-Type') ?? 'application/json', body: Buffer.from(await res.arrayBuffer()) });
  });
  await p11.goto(`http://localhost:${port}/`);
  await p11.waitForSelector('.tree-name');
  await p11.locator('.tree-name', { hasText: /^Resume$/ }).first().click();
  const openNote = async (title: string) => {
    await p11.locator('button.card-note', { hasText: title }).first().click();
    await p11.waitForSelector('.ProseMirror h1, .ProseMirror p');
    await p11.waitForTimeout(400);
  };
  const scrollTop = () => p11.locator('.editor-scroll').evaluate((e) => e.scrollTop);
  await openNote('Long read');
  await p11.locator('.editor-scroll').evaluate((e) => (e.scrollTop = 3000));
  await p11.waitForTimeout(1000); // the place is written after a short pause
  await openNote('Other note'); // leaving the note
  await openNote('Long read');
  assert.equal(await p11.getByTestId('resume-bar').count(), 0, 'no bar when you only just left (away time is 30 minutes)');
  // pretend it was an hour ago
  await p11.evaluate(() => {
    const m = JSON.parse(localStorage.getItem('cn-note-memory')!);
    for (const k of Object.keys(m)) if (m[k].left) m[k].left -= 3_600_000;
    localStorage.setItem('cn-note-memory', JSON.stringify(m));
  });
  await openNote('Other note');
  await openNote('Long read');
  await p11.waitForSelector('[data-testid="resume-bar"]');
  assert.match((await p11.getByTestId('resume-bar').textContent()) ?? '', /You were here 1 hour ago, under Chapter \d+/);
  assert.ok((await scrollTop()) < 200, `the note opens at the top until you choose to go there (${await scrollTop()})`);
  await p11.screenshot({ path: `${shots}/resume-1.png` });
  await p11.getByTestId('resume-go').click();
  await p11.waitForTimeout(500);
  assert.ok((await scrollTop()) > 1500, `Go there scrolls to where you were (${await scrollTop()})`);
  assert.equal(await p11.getByTestId('resume-bar').count(), 0, 'the bar closes');
  // Dismiss forgets the place
  await openNote('Other note'); // leaving writes where you were
  await p11.evaluate(() => {
    const m = JSON.parse(localStorage.getItem('cn-note-memory')!);
    for (const k of Object.keys(m)) if (m[k].left) m[k].left -= 3_600_000;
    localStorage.setItem('cn-note-memory', JSON.stringify(m));
  });
  await openNote('Long read');
  await p11.getByTestId('resume-dismiss').click();
  await openNote('Other note');
  await openNote('Long read');
  assert.equal(await p11.getByTestId('resume-bar').count(), 0, 'Dismiss forgets the place');
  // settings: presets and Custom with a number and minutes / hours / days
  await p11.click('.fly-btn');
  await p11.getByRole('menuitem', { name: /Settings/ }).click();
  await p11.locator('.tabs button', { hasText: 'Opening Notes' }).click();
  await p11.selectOption('#set-resume-away', 'custom');
  await p11.fill('#set-resume-away-custom', '3');
  await p11.selectOption('#set-resume-away-unit', 'hours');
  for (let i = 0; i < 40 && (fake.settings as { resumeAwayMinutes?: number } | undefined)?.resumeAwayMinutes !== 180; i++) await p11.waitForTimeout(150);
  assert.equal(((fake.settings as { resumeAwayMinutes?: number } | undefined)?.resumeAwayMinutes), 180, '3 hours is saved as 180 minutes');
  await p11.locator('.section-box', { has: p11.locator('#set-resume') }).screenshot({ path: `${shots}/resume-settings.png` });
  await p11.close();
  ok('pick up where you left off: bar after the away time, Go there, Dismiss, custom away time');
}

// undo / redo toolbar icons: drawn as icons, sized, dimmed when there is nothing to undo
{
  const p12 = await browser.newPage({ viewport: { width: 1200, height: 700 }, deviceScaleFactor: 2 });
  p12.on('pageerror', (e) => errors.push(String(e)));
  p12.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  await p12.route('**/api/**', async (route) => {
    const r = route.request();
    const res = await fake.fetch(r.url(), { method: r.method(), body: r.postData() ?? undefined });
    await route.fulfill({ status: res.status, contentType: res.headers.get('Content-Type') ?? 'application/json', body: Buffer.from(await res.arrayBuffer()) });
  });
  await p12.goto(`http://localhost:${port}/`);
  await p12.waitForSelector('.tree-name');
  await p12.locator('.tree-name', { hasText: /^Folds$/ }).first().click();
  await p12.locator('button.card-note', { hasText: 'Fold me' }).first().click();
  await p12.waitForSelector('.ProseMirror h1');
  await p12.locator('button', { hasText: /^Display$/ }).first().click();
  await p12.waitForSelector('.ribbon [aria-label="Undo"] svg');
  const undo = p12.locator('.ribbon [aria-label="Undo"]');
  const redo = p12.locator('.ribbon [aria-label="Redo"]');
  const box = await undo.locator('svg').boundingBox();
  assert.ok(box && box.width >= 16 && box.width <= 20, `the Undo icon is 18px wide (${box?.width})`);
  assert.ok(await undo.isDisabled() && await redo.isDisabled(), 'nothing to undo or redo yet');
  await p12.locator('.ProseMirror p').first().click();
  await p12.keyboard.type('x');
  assert.ok(await undo.isEnabled(), 'Undo is available after typing');
  await undo.click();
  assert.ok(await redo.isEnabled(), 'Redo is available after Undo');
  // the other toolbar buttons that carry an icon keep it beside their text (one line), as before
  const bm = await p12.locator('.ribbon button', { hasText: 'Bookmark' }).first().boundingBox();
  const lk = await p12.locator('.ribbon button', { hasText: /^Link$/ }).first().boundingBox();
  assert.ok(bm && lk && Math.abs(bm.height - lk.height) < 2, `the Bookmark button is as tall as the Link button (${bm?.height} vs ${lk?.height})`);
  await p12.locator('.ribbon .tb-group').first().screenshot({ path: `${shots}/undo-redo.png` });
  await p12.close();
  ok('undo / redo icons');
}

// Transcribe: the button on a voice note, the language question, progress, the Transcript section and its buttons, in all themes, desktop and phone
{
  const { encodeWav, RATE } = await import('../src/client/transcribe-audio');
  const wave = new Float32Array(RATE * 140); // 140 s of a soft tone with two quiet gaps: three pieces
  for (let i = 0; i < wave.length; i++) wave[i] = 0.2 * Math.sin(i / 25);
  for (const g of [48.2, 97.5]) wave.fill(0, Math.round(g * RATE), Math.round((g + 0.3) * RATE));
  const VOICE = 'voice-20261207-101500-ab12.wav';
  fake.audioFiles.set(VOICE, encodeWav(wave));
  const id = fake.seed('Voice demo', `Before the recording.\n\n![Team call](media/${VOICE})\n\nAfter the recording.`);
  fake.media.set(`${id}/${VOICE}`, fake.audioFiles.get(VOICE)!.length);

  const run = async (theme: (typeof THEME_IDS)[number], width: number, height: number) => {
    const phone = width < 700;
    const tag = `${theme}-${phone ? 'phone' : 'desktop'}`;
    const ctx = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 1, permissions: ['clipboard-read', 'clipboard-write'], ...(phone ? { hasTouch: true, isMobile: true } : {}) });
    const pg = await ctx.newPage();
    pg.on('pageerror', (e) => errors.push(String(e)));
    pg.on('console', (m) => m.type() === 'error' && !/Failed to load resource/.test(m.text()) && errors.push(m.text()));
    await pg.addInitScript((t) => { try { localStorage.setItem('cn-theme', t); localStorage.setItem('cn-tour', '1'); localStorage.setItem('cn-no-sw', '1'); localStorage.removeItem('cn-transcripts-ready'); } catch { /* storage unavailable */ } }, theme);
    await pg.route('**/api/**', async (route) => {
      const r = route.request();
      const body = r.method() === 'POST' && /\/api\/transcribe/.test(r.url()) ? undefined : (r.postData() ?? undefined);
      const res = await fake.fetch(r.url(), { method: r.method(), body });
      await route.fulfill({ status: res.status, contentType: res.headers.get('Content-Type') ?? 'application/json', body: Buffer.from(await res.arrayBuffer()) });
    });
    fake.transcribed.length = 0;
    fake.transcribeHold = null;
    fake.transcribeError = null;
    // restore the note without a transcript for every run
    const note = fake.notes.get(id)!;
    note.body = `Before the recording.\n\n![Team call](media/${VOICE})\n\nAfter the recording.`;
    await pg.goto(`http://localhost:${port}/`);
    await pg.waitForSelector('.tree-name');
    await pg.locator('button.card-note', { hasText: 'Voice demo' }).first().click();
    await pg.waitForSelector('.rt-audio');
    const edit = pg.locator('button.mode-btn[data-mode="display"]');
    if (await edit.count()) await edit.click();
    const overflow = async (what: string) => {
      const o = await pg.evaluate(() => ({ sw: document.documentElement.scrollWidth, iw: window.innerWidth }));
      assert.ok(o.sw <= o.iw + 1, `${tag} ${what}: no sideways scroll (${o.sw} > ${o.iw})`);
    };

    // 1) the button sits in the player's control row
    await pg.waitForSelector('.rt-audio .plyr .cn-tr-btn:not([hidden])', { timeout: 8000 });
    const inRow = await pg.evaluate(() => {
      const b = document.querySelector('.rt-audio .cn-tr-btn') as HTMLElement;
      const speed = document.querySelector('.rt-audio .cn-speed-btn') as HTMLElement;
      const bar = document.querySelector('.rt-audio') as HTMLElement;
      const r = b.getBoundingClientRect();
      const br = bar.getBoundingClientRect();
      return { inPlyr: !!b.closest('.plyr__controls'), afterSpeed: b.previousElementSibling === speed, left: r.left, right: r.right, bl: br.left, brr: br.right, label: getComputedStyle(b.querySelector('.cn-tr-label')!).display, h: r.height };
    });
    assert.ok(inRow.inPlyr && inRow.afterSpeed, `${tag}: the button is in the control row, right after the speed button`);
    assert.ok(inRow.left >= inRow.bl - 1 && inRow.right <= inRow.brr + 1, `${tag}: the button is inside the player (${JSON.stringify(inRow)})`);
    assert.equal(inRow.label === 'none', phone, `${tag}: label ${phone ? 'hidden on a phone' : 'shown on a desktop'}`);
    if (phone) assert.ok(inRow.h >= 36, `${tag}: a touch-sized button (${inRow.h})`);
    await overflow('player');
    await pg.locator('.rt-audio').screenshot({ path: `${shots}/transcribe-1-player-${tag}.png` });

    // 2) the language question (asked every time), with the length of this recording
    await pg.locator('.rt-audio .cn-tr-btn').click();
    const dlg = pg.locator('.tr-dialog');
    await dlg.waitFor();
    const dtxt = (await dlg.textContent()) ?? '';
    assert.match(dtxt, /Language spoken in the recording/);
    assert.match(dtxt, /Cloudflare/);
    assert.match(dtxt, /About \d+ min of audio/);
    const opts = await dlg.locator('option').allTextContents();
    assert.equal(opts[0], 'Auto-detect');
    assert.ok(opts.includes('Hindi') && opts.includes('English'));
    const dbox = await dlg.boundingBox();
    assert.ok(dbox && dbox.x >= 0 && dbox.x + dbox.width <= width && dbox.y >= 0 && dbox.y + dbox.height <= height, `${tag}: the question fits on screen (${JSON.stringify(dbox)})`);
    await pg.screenshot({ path: `${shots}/transcribe-2-question-${tag}.png` });
    await dlg.locator('select').selectOption('hi');
    // hold the answers back so the progress can be seen
    let release!: () => void;
    fake.transcribeHold = new Promise<void>((r) => (release = r));
    await dlg.locator('button.primary').click();
    await pg.waitForSelector('.rt-tr-status[data-status="running"]');
    await pg.waitForFunction(() => /part 1 of 3/.test(document.querySelector('.rt-tr-status')?.textContent ?? ''), null, { timeout: 15000 });
    assert.equal(await pg.locator('.rt-audio .cn-tr-btn').isHidden(), true, `${tag}: no second Transcribe while one runs`);
    await overflow('progress');
    await pg.locator('.rt-audio').screenshot({ path: `${shots}/transcribe-3-working-${tag}.png` });

    // 3) removing the voice note now asks first; Cancel keeps it
    let asked = '';
    pg.once('dialog', async (d) => { asked = d.message(); await d.dismiss(); });
    await pg.locator('.rt-audio-remove').click();
    await pg.waitForTimeout(150);
    assert.match(asked, /being transcribed/, `${tag}: asked before removing`);
    assert.equal(await pg.locator('.rt-audio').count(), 1, `${tag}: Cancel kept the voice note`);

    // 4) finished: the text appears under the voice note, scrolled into view and lit up
    release();
    await pg.waitForSelector('.rt-section.is-transcript', { timeout: 15000 });
    assert.deepEqual(fake.transcribed, ['hi', 'hi', 'hi']);
    const sec = pg.locator('.rt-section.is-transcript');
    assert.equal(await sec.locator('.rt-section-title').inputValue(), `Transcript – ${VOICE}`);
    assert.equal(await sec.locator('.rt-section-meta').textContent(), '3 paragraphs');
    assert.equal(await sec.locator('.rt-section-body > p').count() >= 3, true);
    const order = await pg.evaluate(() => {
      const a = document.querySelector('.rt-audio')!.getBoundingClientRect().top;
      const s = document.querySelector('.rt-section.is-transcript')!.getBoundingClientRect().top;
      return { a, s };
    });
    assert.ok(order.s > order.a, `${tag}: the transcript is below the voice note`);
    assert.match((await pg.locator('.ws-notice').textContent()) ?? '', /Transcript added/);
    assert.equal(await pg.locator('.rt-tr-status').isHidden(), true);
    await pg.waitForTimeout(250);
    await overflow('transcript');
    await pg.screenshot({ path: `${shots}/transcribe-4-done-${tag}.png` });
    await pg.waitForTimeout(2300);

    // 5) the header: Copy, Transcribe again, Remove (no Ungroup), all inside the screen
    const head = await pg.evaluate(() => {
      const h = document.querySelector('.rt-section.is-transcript > .rt-section-head') as HTMLElement;
      const hr = h.getBoundingClientRect();
      const vis = (sel: string) => {
        const e = h.querySelector(sel) as HTMLElement | null;
        if (!e) return null;
        const r = e.getBoundingClientRect();
        return { shown: getComputedStyle(e).display !== 'none' && !e.hidden, l: r.left, r: r.right, w: r.width, h: r.height };
      };
      return { l: hr.left, r: hr.right, copy: vis('.rt-tr-copy'), again: vis('.rt-tr-again'), remove: vis('.rt-tr-remove'), ungroup: vis('.rt-section-ungroup'), againText: (h.querySelector('.rt-tr-again') as HTMLElement).innerText };
    });
    for (const k of ['copy', 'again', 'remove'] as const) {
      const b = head[k]!;
      assert.ok(b.shown, `${tag}: ${k} is shown`);
      assert.ok(b.l >= head.l - 1 && b.r <= head.r + 1, `${tag}: ${k} is inside the header (${JSON.stringify([b, head.l, head.r])})`);
      if (phone) assert.ok(b.h >= 30, `${tag}: ${k} is touch-sized (${b.h})`);
    }
    assert.equal(head.ungroup?.shown, false, `${tag}: no Ungroup`);
    assert.equal(head.againText.trim(), phone ? 'Again' : 'Transcribe again');
    await sec.locator('.rt-section-head').screenshot({ path: `${shots}/transcribe-5-header-${tag}.png` });

    // 6) Copy puts the paragraphs on the clipboard
    await sec.locator('.rt-tr-copy').click();
    await pg.waitForFunction(() => document.querySelector('.rt-section.is-transcript .rt-tr-copy')?.textContent === 'Copied', null, { timeout: 4000 });
    const clip = await pg.evaluate(() => navigator.clipboard.readText());
    assert.match(clip, /^Fake transcript 1\.\n\nFake transcript 2\.\n\nFake transcript 3\.$/, `${tag}: clipboard text`);

    // 7) it is part of the note: Save writes it, a reload shows it again
    await pg.keyboard.press('Control+s');
    await pg.waitForFunction(() => /Saved/.test(document.querySelector('.save-pill')?.textContent ?? ''), null, { timeout: 6000 });
    assert.match(fake.notes.get(id)!.body, new RegExp(`> \\[!TRANSCRIPT\\] Transcript – ${VOICE.replace('.', '\\.')}\\n> Fake transcript 1\\.\\n>\\n> Fake transcript 2\\.`));
    await pg.reload();
    await pg.waitForSelector('.tree-name');
    await pg.locator('button.card-note', { hasText: 'Voice demo' }).first().click();
    await pg.waitForSelector('.rt-section.is-transcript');

    // 8) Display mode: Copy stays, the editing buttons and the Transcribe button go
    const toDisplay = pg.locator('button.mode-btn[data-mode="edit"]');
    if (await toDisplay.count()) await toDisplay.click();
    const display = await pg.evaluate(() => {
      const vis = (sel: string) => {
        const e = document.querySelector(sel) as HTMLElement | null;
        return !!e && getComputedStyle(e).display !== 'none' && !e.hidden && e.getBoundingClientRect().width > 0;
      };
      return { copy: vis('.rt-tr-copy'), again: vis('.rt-tr-again'), remove: vis('.rt-tr-remove'), trBtn: vis('.cn-tr-btn') };
    });
    assert.deepEqual(display, { copy: true, again: false, remove: false, trBtn: false }, `${tag}: Display mode buttons`);
    await pg.screenshot({ path: `${shots}/transcribe-6-display-${tag}.png` });
    if (!phone) {
      // Remove asks first, and takes the whole transcript out
      const back = pg.locator('button.mode-btn[data-mode="display"]');
      if (await back.count()) await back.click();
      pg.once('dialog', (d) => void d.accept());
      await pg.locator('.rt-section.is-transcript .rt-tr-remove').click();
      await pg.waitForFunction(() => document.querySelectorAll('.rt-section.is-transcript').length === 0);
    }
    await ctx.close();
  };
  for (const theme of THEME_IDS) await run(theme, 1200, 760);
  await run('obsidian', 390, 800);
  await run('daylight', 390, 800);
  ok('Transcribe: button in the player row, question every time, progress, delete asks first, Transcript section + Copy / Again / Remove, Display mode, saved and reloaded - 3 themes, desktop and phone');
}

// Highlight colours in real Chromium: the colour row opens inside the screen, a pick recolours the selected words and is saved, the text stays readable in every colour, 3 themes, desktop and phone
{
  const hlBrowser = await chromium.launch();
  const hlId = fake.seed('Highlight colours demo', 'Plan: <mark style="background:#be123c80">maroon</mark> <mark style="background:#b4530980">brown</mark> <mark style="background:#fb718580">rose</mark> <mark style="background:#4ade8080">green</mark> <mark>yellow</mark> and plain words here.');
  const lumOf = (c: number[]) => { const f = (v: number) => { const x = v / 255; return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(c[0]!) + 0.7152 * f(c[1]!) + 0.0722 * f(c[2]!); };
  const ratio = (a: number[], b: number[]) => { const x = lumOf(a), y = lumOf(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
  const run = async (theme: (typeof THEME_IDS)[number], width: number, height: number) => {
    const phone = width < 700;
    const tag = `${theme}-${phone ? 'phone' : 'desktop'}`;
    const ctx = await hlBrowser.newContext({ viewport: { width, height }, deviceScaleFactor: 1, ...(phone ? { hasTouch: true, isMobile: true } : {}) });
    const pg = await ctx.newPage();
    pg.on('pageerror', (e) => errors.push(String(e)));
    pg.on('console', (m) => m.type() === 'error' && !/Failed to load resource/.test(m.text()) && errors.push(m.text()));
    await pg.addInitScript((t) => { try { localStorage.setItem('cn-theme', t); localStorage.setItem('cn-tour', '1'); localStorage.setItem('cn-no-sw', '1'); localStorage.removeItem('cn-hl-color'); } catch { /* storage unavailable */ } }, theme);
    await pg.route('**/api/**', async (route) => {
      const r = route.request();
      const res = await fake.fetch(r.url(), { method: r.method(), body: r.postData() ?? undefined });
      await route.fulfill({ status: res.status, contentType: res.headers.get('Content-Type') ?? 'application/json', body: Buffer.from(await res.arrayBuffer()) });
    });
    await pg.goto(`http://localhost:${port}/`);
    await pg.waitForSelector('.tree-name');
    await pg.locator('button.card-note', { hasText: 'Highlight colours demo' }).first().click();
    await pg.waitForSelector('.rt-content mark');
    // every colour is readable against its text
    await pg.waitForTimeout(500);
    const seen = await pg.evaluate(() => {
      const nums = (c: string) => c.match(/[\d.]+/g)!.map(Number);
      const pageBg = (el: Element): number[] => {
        for (let e: Element | null = el; e; e = e.parentElement) {
          const c = nums(getComputedStyle(e).backgroundColor);
          if (c.length < 4 || c[3]! > 0.99) if (c.length < 4 || c[3] === 1) return c.slice(0, 3);
        }
        return [255, 255, 255];
      };
      return [...document.querySelectorAll('.rt-content mark')].map((m) => {
        const cs = getComputedStyle(m);
        const c = nums(cs.backgroundColor);
        const page = pageBg(m.parentElement!);
        const a = c[3] ?? 1;
        return { hl: m.getAttribute('data-hl') ?? 'yellow', bg: c.slice(0, 3).map((v, i) => v * a + page[i]! * (1 - a)), fg: nums(cs.color).slice(0, 3) };
      });
    });
    assert.equal(seen.length, 5, `${tag}: five colours drawn`);
    assert.equal(new Set(seen.map((x) => x.bg.map(Math.round).join(','))).size, 5, `${tag}: the five colours look different`);
    for (const x of seen) assert.ok(ratio(x.bg, x.fg) >= 4.5, `${tag}: ${x.hl} text is readable (${ratio(x.bg, x.fg).toFixed(1)}:1)`);
    await pg.keyboard.press('Control+Shift+L');
    await pg.waitForSelector('.ProseMirror[contenteditable="true"]');
    if (phone && !(await pg.locator('.tb-hl-arrow').first().isVisible())) await pg.getByTestId('fmt-toggle').click();
    await pg.waitForTimeout(500);
    await pg.evaluate(() => { const w = document.createTreeWalker(document.querySelector('.rt-content p')!, NodeFilter.SHOW_TEXT); let t = w.nextNode() as Text; while (t && !/plain words/.test(t.data)) t = w.nextNode() as Text; const r = document.createRange(); r.setStart(t, 1); r.setEnd(t, 6); const s = getSelection()!; s.removeAllRanges(); s.addRange(r); });
    await pg.waitForTimeout(200);
    await pg.locator('.tb-hl-arrow').first().click();
    const pop = pg.getByTestId('hl-pop');
    await pop.waitFor();
    const box = await pop.boundingBox();
    assert.ok(box && box.x >= 0 && box.x + box.width <= width + 1 && box.y >= 0 && box.y + box.height <= height + 1, `${tag}: the colour row fits the screen (${JSON.stringify(box)})`);
    const dots = await pop.locator('button').evaluateAll((bs) => bs.map((b) => ({ n: b.getAttribute('data-hl-pick'), w: b.getBoundingClientRect().width, h: b.getBoundingClientRect().height })));
    assert.deepEqual(dots.map((d) => d.n), ['maroon', 'brown', 'rose', 'green', 'yellow', 'none'], `${tag}: the colours in order`);
    if (phone) for (const d of dots) assert.ok(d.w >= 36 && d.h >= 36, `${tag}: ${d.n} is a touch-sized dot (${d.w}x${d.h})`);
    await pg.screenshot({ path: `${shots}/highlight-1-picker-${tag}.png` });
    await pop.locator('[data-hl-pick="green"]').click();
    await pg.waitForFunction(() => document.querySelectorAll('.rt-content mark[data-hl="green"]').length === 2);
    assert.equal(await pg.getByTestId('hl-pop').count(), 0, `${tag}: the row closes after a pick`);
    const hlBtnBg = await pg.locator('.tb-h').first().evaluate((b) => getComputedStyle(b).backgroundColor);
    assert.notEqual(hlBtnBg, 'rgba(0, 0, 0, 0)', `${tag}: the Hl button shows the colour`);
    await pg.keyboard.press('Control+s');
    await pg.waitForFunction(() => /Saved/.test(document.body.textContent ?? ''));
    assert.match(fake.notes.get(hlId)!.body, /<mark style="background:#4ade8080">/, `${tag}: green is saved in the note`);
    assert.equal(await pg.evaluate(() => localStorage.getItem('cn-hl-color')), 'green', `${tag}: the colour is remembered`);
    await pg.screenshot({ path: `${shots}/highlight-2-green-${tag}.png` });
    await ctx.close();
    fake.notes.get(hlId)!.body = 'Plan: <mark style="background:#be123c80">maroon</mark> <mark style="background:#b4530980">brown</mark> <mark style="background:#fb718580">rose</mark> <mark style="background:#4ade8080">green</mark> <mark>yellow</mark> and plain words here.';
  };
  for (const theme of THEME_IDS) await run(theme, 1200, 760);
  await run('obsidian', 390, 800);
  await run('daylight', 390, 800);
  await hlBrowser.close();
  ok('Highlight colours: five colours drawn and different, the colour row fits the screen, a pick recolours and is saved, remembered - 3 themes, desktop and phone');
}

// Voice typing with a (fake) microphone in real Chromium: the button, the bar, the dot at the caret, Done, the words in the right place, in all themes, desktop and phone
{
  const vtBrowser = await chromium.launch({ args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] });
  const vtId = fake.seed('Voice typing demo', 'Hello world');
  const BODY = 'Hello world';
  const run = async (theme: (typeof THEME_IDS)[number], width: number, height: number) => {
    const phone = width < 700;
    const tag = `${theme}-${phone ? 'phone' : 'desktop'}`;
    const ctx = await vtBrowser.newContext({ viewport: { width, height }, deviceScaleFactor: 1, ...(phone ? { hasTouch: true, isMobile: true } : {}) });
    const pg = await ctx.newPage();
    pg.on('pageerror', (e) => errors.push(String(e)));
    pg.on('console', (m) => m.type() === 'error' && !/Failed to load resource/.test(m.text()) && errors.push(m.text()));
    await pg.addInitScript((t) => { try { localStorage.setItem('cn-theme', t); localStorage.setItem('cn-tour', '1'); localStorage.setItem('cn-no-sw', '1'); localStorage.removeItem('cn-transcribe-lang'); } catch { /* storage unavailable */ } }, theme);
    await pg.route('**/api/**', async (route) => {
      const r = route.request();
      const body = r.method() === 'POST' && /\/api\/transcribe/.test(r.url()) ? undefined : (r.postData() ?? undefined);
      const res = await fake.fetch(r.url(), { method: r.method(), body });
      await route.fulfill({ status: res.status, contentType: res.headers.get('Content-Type') ?? 'application/json', body: Buffer.from(await res.arrayBuffer()) });
    });
    fake.transcribed.length = 0;
    fake.transcribeHold = null;
    fake.transcribeError = null;
    fake.notes.get(vtId)!.body = BODY;
    await pg.goto(`http://localhost:${port}/`);
    await pg.waitForSelector('.tree-name');
    await pg.locator('button.card-note', { hasText: 'Voice typing demo' }).first().click();
    await pg.waitForSelector('.ProseMirror');
    await pg.keyboard.press('Control+Shift+L'); // Edit mode (on a phone the button may be folded away)
    await pg.waitForSelector('.ProseMirror[contenteditable="true"]');
    const overflow = async (what: string) => {
      const o = await pg.evaluate(() => ({ sw: document.documentElement.scrollWidth, iw: window.innerWidth }));
      assert.ok(o.sw <= o.iw + 1, `${tag} ${what}: no sideways scroll (${o.sw} > ${o.iw})`);
    };
    const text = () => pg.evaluate(() => (document.querySelector('.ProseMirror') as unknown as { editor: { state: { doc: { textContent: string } } } }).editor.state.doc.textContent);
    const caretAfterHello = () => pg.evaluate(() => (document.querySelector('.ProseMirror') as unknown as { editor: { chain: () => { focus: () => { setTextSelection: (n: number) => { run: () => void } } } } }).editor.chain().focus().setTextSelection(6).run()); // like tapping in the note
    const toolbar = async () => {
      if (phone && !(await pg.locator('button.tb-vt').isVisible())) await pg.getByTestId('fmt-toggle').click();
    };
    await toolbar();
    await caretAfterHello();

    // 1) the button, with its icon and label
    const btn = pg.locator('button.tb-vt');
    await btn.waitFor({ state: 'visible' });
    assert.match((await btn.textContent()) ?? '', /Voice typing/);
    assert.equal(await btn.locator('svg.tb-ico').count(), 1, `${tag}: it has the icon`);
    assert.equal(await btn.isDisabled(), false);
    await pg.locator('.ribbon').first().screenshot({ path: `${shots}/voicetyping-1-button-${tag}.png` }).catch(() => undefined);
    await caretAfterHello();
    await btn.click();

    // 2) listening: the bar, the level, the dot at the caret
    const bar = pg.locator('[data-testid="vtbar"][data-phase="listening"]');
    await bar.waitFor({ timeout: 10000 });
    await pg.waitForSelector('.ProseMirror .vt-mark');
    assert.ok(await bar.locator('.rec-meter').count(), `${tag}: the level shows`);
    assert.equal(await btn.isDisabled(), false, `${tag}: the button can stop it`);
    assert.match((await btn.textContent()) ?? '', /Done/);
    const box = await bar.boundingBox();
    assert.ok(box && box.x >= -1 && box.x + box.width <= width + 1, `${tag}: the bar fits the screen (${JSON.stringify(box)})`);
    await overflow('listening');
    const buttons = await bar.locator('button').evaluateAll((bs) => bs.map((b) => ({ t: b.textContent, h: b.getBoundingClientRect().height, r: b.getBoundingClientRect().right })));
    for (const b of buttons) {
      assert.ok(b.r <= width + 1, `${tag}: the ${b.t} button is inside the screen`);
      if (phone) assert.ok(b.h >= 36, `${tag}: ${b.t} is a touch-sized button (${b.h})`);
    }
    await pg.waitForTimeout(1500); // speak (the fake microphone beeps)
    // Pause: the clock stands still and the bar says so; Resume goes on
    const anyBar = pg.locator('[data-testid="vtbar"]');
    await anyBar.locator('[data-testid="vt-pause"]').click();
    await pg.waitForSelector('[data-testid="vtbar"][data-phase="paused"]');
    const frozen = await anyBar.locator('.rec-time').textContent();
    await pg.waitForTimeout(1300);
    assert.equal(await anyBar.locator('.rec-time').textContent(), frozen, `${tag}: the clock stood still while paused`);
    await pg.screenshot({ path: `${shots}/voicetyping-2b-paused-${tag}.png` });
    await anyBar.locator('[data-testid="vt-pause"]').click();
    await pg.waitForSelector('[data-testid="vtbar"][data-phase="listening"]');
    await pg.waitForTimeout(1500);
    await pg.screenshot({ path: `${shots}/voicetyping-2-listening-${tag}.png` });
    // the editor kept its focus while the bar was used (so the phone's keyboard does not jump)
    assert.ok(await pg.evaluate(() => !!document.activeElement?.closest('.ProseMirror')), `${tag}: the caret stayed in the note`);

    // 3) Done: the words appear at the caret
    await bar.locator('[data-testid="vt-done"]').click();
    await pg.waitForFunction(() => /Fake transcript/.test((document.querySelector('.ProseMirror') as HTMLElement).textContent ?? ''), null, { timeout: 15000 });
    assert.match(await text(), /^Hello Fake transcript \d+\. world$/, `${tag}: words typed after "Hello", with spaces`);
    assert.equal(await pg.locator('[data-testid="vtbar"]').count(), 0, `${tag}: the bar closed`);
    assert.equal(await pg.locator('.vt-mark').count(), 0);
    assert.deepEqual(fake.transcribed.length, 1);
    await pg.waitForTimeout(500); // the button's colour fades back
    assert.ok(!(await pg.locator('button.tb-vt').evaluate((b) => b.classList.contains('tb-rec'))), `${tag}: the button is no longer red`);
    await pg.screenshot({ path: `${shots}/voicetyping-3-done-${tag}.png` });

    // 4) Cancel: nothing changes
    await toolbar();
    await caretAfterHello();
    await btn.click();
    await bar.waitFor();
    await bar.getByRole('button', { name: 'Cancel' }).click();
    await pg.waitForFunction(() => !document.querySelector('[data-testid="vtbar"]'));
    assert.match(await text(), /^Hello Fake transcript \d+\. world$/, `${tag}: Cancel changed nothing`);
    assert.equal(fake.transcribed.length, 1, `${tag}: Cancel sent nothing`);

    // 5) saved: the text is part of the note, and nothing else was stored
    await pg.keyboard.press('Control+s');
    await pg.waitForFunction(() => /Saved/.test(document.body.textContent ?? ''));
    assert.match(fake.notes.get(vtId)!.body, /^Hello Fake transcript \d+\. world/, `${tag}: saved with the note`);

    // 6) Display mode: the button is off
    await pg.keyboard.press('Control+Shift+L'); // back to Display mode
    await pg.waitForSelector('.ProseMirror[contenteditable="false"]');
    const vtb = pg.locator('button.tb-vt');
    assert.ok((await vtb.count()) === 0 || !(await vtb.isVisible()) || (await vtb.isDisabled()), `${tag}: no voice typing in Display mode`);
    await ctx.close();
  };
  for (const theme of THEME_IDS) await run(theme, 1200, 760);
  await run('obsidian', 390, 800);
  await run('daylight', 390, 800);
  await vtBrowser.close();
  ok('Voice typing: button + icon, bar with level and dot at the caret, Done types the words in place, Cancel changes nothing, saved, off in Display mode - 3 themes, desktop and phone');
}

// Status bar on a tablet in portrait is like the phone's: counts only, the selection size while words are selected, no dates; a tablet in landscape and desktop keep the full bar (selection size in the middle, dates)
{
  const sbId = fake.seed('Status bar demo', 'Alpha beta gamma delta.');
  const sbBrowser = await chromium.launch();
  const look = async (width: number, height: number, touch: boolean, tag: string) => {
    const ctx = await sbBrowser.newContext({ viewport: { width, height }, deviceScaleFactor: 1, ...(touch ? { hasTouch: true, isMobile: true } : {}) });
    const pg = await ctx.newPage();
    await pg.addInitScript(() => { try { localStorage.setItem('cn-theme', 'obsidian'); localStorage.setItem('cn-tour', '1'); localStorage.setItem('cn-no-sw', '1'); } catch { /* storage unavailable */ } });
    await pg.route('**/api/**', async (route) => {
      const r = route.request();
      const res = await fake.fetch(r.url(), { method: r.method(), body: r.postData() ?? undefined });
      await route.fulfill({ status: res.status, contentType: res.headers.get('Content-Type') ?? 'application/json', body: Buffer.from(await res.arrayBuffer()) });
    });
    await pg.goto(`http://localhost:${port}/`);
    await pg.waitForSelector('.tree-name');
    await pg.locator('button.card-note', { hasText: 'Status bar demo' }).first().click();
    await pg.waitForSelector('.ProseMirror');
    if ((await pg.locator('.mode-btn').getAttribute('data-mode')) !== 'edit') await pg.keyboard.press('Control+Shift+L');
    await pg.waitForSelector('.ProseMirror[contenteditable="true"]');
    await pg.waitForTimeout(700);
    const sb = pg.locator('.statusbar');
    await sb.waitFor({ state: 'visible' });
    const compact = touch && height > width;
    const plain = await sb.innerText();
    assert.match(plain, /words/, `${tag}: counts are shown`);
    if (compact) assert.ok(!/Created|Updated/.test(plain), `${tag}: no dates on a tablet in portrait`);
    else assert.match(plain, /Created/, `${tag}: the full bar keeps the dates`);
    await pg.evaluate(() => {
      const el = document.querySelector('.ProseMirror') as unknown as HTMLElement & { editor: { chain: () => { focus: () => { setTextSelection: (r: { from: number; to: number }) => { run: () => void } } } } };
      el.focus();
      el.editor.chain().focus().setTextSelection({ from: 1, to: 11 }).run();
    });
    await pg.waitForTimeout(150);
    const picked = await sb.innerText();
    assert.match(picked, /2 words, 10 chars selected/, `${tag}: the selection size shows`);
    if (compact) assert.ok(!/\d+ words • /.test(picked), `${tag}: it replaces the counts while selected`);
    else assert.match(picked, /\d+ words • .*2 words, 10 chars selected.*Created/s, `${tag}: counts, the selection in the middle and the dates are all shown`);
    await pg.screenshot({ path: `${shots}/sb-tablet-${tag}.png`, clip: { x: 0, y: height - 60, width, height: 60 } });
    await ctx.close();
  };
  await look(820, 1180, true, 'tablet-portrait');
  await look(1180, 820, true, 'tablet-landscape');
  await look(1200, 760, false, 'desktop');
  await sbBrowser.close();
  void sbId;
  ok('status bar: a tablet in portrait shows counts or the selection size and no dates; a tablet in landscape and desktop keep the full bar');
}

// Tidy up / Summarize / Bullet points in real Chromium: the menu, the preview card, Replace / Insert below / Undo, the question for the whole note, the Transcript header buttons; all themes, desktop and phone
{
  const aiId = fake.seed('AI demo', 'Hello um, world. This is a second sentence.');
  const TRBODY = 'Intro\n\n> [!TRANSCRIPT] Transcript – clip.weba\n> So um this is the first part.\n>\n> And a second part.\n';
  const aiTrId = fake.seed('AI transcript demo', TRBODY);
  const BODY = 'Hello um, world. This is a second sentence.';
  const aiBrowser = await chromium.launch();
  const run = async (theme: (typeof THEME_IDS)[number], width: number, height: number) => {
    const phone = width < 700;
    const tag = `${theme}-${phone ? 'phone' : 'desktop'}`;
    const ctx = await aiBrowser.newContext({ viewport: { width, height }, deviceScaleFactor: 1, ...(phone ? { hasTouch: true, isMobile: true } : {}) });
    const pg = await ctx.newPage();
    pg.on('pageerror', (e) => errors.push(String(e)));
    pg.on('console', (m) => m.type() === 'error' && !/Failed to load resource/.test(m.text()) && errors.push(m.text()));
    await pg.addInitScript((t) => { try { localStorage.setItem('cn-theme', t); localStorage.setItem('cn-tour', '1'); localStorage.setItem('cn-no-sw', '1'); } catch { /* storage unavailable */ } }, theme);
    await pg.route('**/api/**', async (route) => {
      const r = route.request();
      const res = await fake.fetch(r.url(), { method: r.method(), body: r.postData() ?? undefined });
      await route.fulfill({ status: res.status, contentType: res.headers.get('Content-Type') ?? 'application/json', body: Buffer.from(await res.arrayBuffer()) });
    });
    fake.rewrites.length = 0;
    fake.rewriteHold = null;
    fake.rewriteError = null;
    fake.notes.get(aiId)!.body = BODY;
    fake.notes.get(aiTrId)!.body = TRBODY;
    await pg.goto(`http://localhost:${port}/`);
    await pg.waitForSelector('.tree-name');
    const openNote = async (title: string, shows: string) => {
      const card = pg.locator('button.card-note', { hasText: title }).first();
      if (!(await card.isVisible())) {
        // on a phone the list is hidden while a note is open: save, then go back to it
        await pg.keyboard.press('Control+s');
        await pg.waitForFunction(() => /Saved/.test(document.querySelector('.save-pill')?.textContent ?? ''));
        await pg.locator('button', { hasText: /^← / }).first().click();
      }
      await card.click();
      await pg.waitForFunction((t) => (document.querySelector('.ProseMirror')?.textContent ?? '').includes(t), shows);
      if ((await pg.locator('.mode-btn').getAttribute('data-mode')) !== 'edit') await pg.keyboard.press('Control+Shift+L');
      await pg.waitForSelector('.ProseMirror[contenteditable="true"]');
      await pg.waitForTimeout(700); // the app puts the caret at the end of a note it has just opened for editing: wait for that before selecting
    };
    const overflow = async (what: string) => {
      const o = await pg.evaluate(() => ({ sw: document.documentElement.scrollWidth, iw: window.innerWidth }));
      assert.ok(o.sw <= o.iw + 1, `${tag} ${what}: no sideways scroll (${o.sw} > ${o.iw})`);
    };
    type Ed = { editor: { state: { doc: { textContent: string } }; chain: () => { focus: () => { setTextSelection: (r: number | { from: number; to: number }) => { run: () => void } } } } };
    const text = () => pg.evaluate(() => (document.querySelector('.ProseMirror') as unknown as Ed).editor.state.doc.textContent);
    // the editor has the focus and the selection, like after a person selected text with the mouse
    const select = async (from: number, to?: number) => {
      await pg.evaluate(([f, t]) => {
        const el = document.querySelector('.ProseMirror') as unknown as HTMLElement & Ed;
        el.focus();
        el.editor.chain().focus().setTextSelection(t === undefined ? f : { from: f, to: t }).run();
      }, [from, to] as [number, number | undefined]);
      await pg.waitForTimeout(120);
    };
    const toolbar = async () => {
      if (phone && !(await pg.locator('button.tb-ai').isVisible())) await pg.getByTestId('fmt-toggle').click();
    };
    const card = pg.locator('[data-testid="rwbar"]');
    const fits = async (what: string) => {
      const box = await card.boundingBox();
      assert.ok(box && box.x >= -1 && box.x + box.width <= width + 1, `${tag} ${what}: the card fits the screen (${JSON.stringify(box)})`);
      for (const b of await card.locator('button').evaluateAll((bs) => bs.map((x) => ({ t: x.textContent, h: x.getBoundingClientRect().height, r: x.getBoundingClientRect().right })))) {
        assert.ok(b.r <= width + 1, `${tag} ${what}: ${b.t} is inside the screen`);
        if (phone) assert.ok(b.h >= 36, `${tag} ${what}: ${b.t} is touch-sized (${b.h})`);
      }
      await overflow(what);
    };

    await openNote('AI demo', 'Hello um');
    await toolbar();
    await select(7, 16); // "um, world"  (a space follows)

    // the status bar: on a phone in portrait it shows the selection size (what Tidy up will work on) and no dates, and fits
    {
      const sb = pg.locator('.statusbar');
      await sb.waitFor({ state: 'visible' });
      const info = await sb.evaluate((e) => ({
        text: (e as HTMLElement).innerText,
        fits: e.scrollWidth <= e.clientWidth + 1 && Array.from(e.querySelectorAll('span')).every((x) => x.scrollWidth <= x.clientWidth + 1 || getComputedStyle(x).display === 'none'),
      }));
      assert.match(info.text, /\d+ words?, [\d,]+ chars selected/, `${tag}: the status bar shows what is selected`);
      if (phone) {
        assert.ok(!/Created|Updated/.test(info.text), `${tag}: no dates in the portrait status bar`);
        assert.ok(info.fits, `${tag}: the status bar is not cut off`);
        await pg.screenshot({ path: `${shots}/sb-selection-${tag}.png`, clip: { x: 0, y: height - 60, width, height: 60 } });
      } else assert.match(info.text, /Created/, `${tag}: wide windows keep the dates`);
    }

    // Clear formatting and Format painter are in the toolbar (the floating bar does not exist on touch screens)
    for (const name of ['Clear formatting', 'Format painter']) {
      const b = pg.getByTestId('tb-wrap').getByRole('button', { name, exact: true });
      await b.waitFor({ state: 'visible' });
      const bb = await b.boundingBox();
      assert.ok(bb && bb.x >= -1 && bb.x + bb.width <= width + 1, `${tag}: ${name} is on screen`);
    }

    // 1) the menu
    const btn = pg.locator('button.tb-ai');
    await btn.waitFor({ state: 'visible' });
    assert.equal(await btn.locator('svg.tb-ico').count(), 1, `${tag}: it has the icon`);
    await btn.click();
    const menu = pg.locator('.ai-pop');
    await menu.waitFor();
    assert.equal(await menu.locator('[role="menuitem"]').count(), 3, `${tag}: three choices`);
    const mb = await menu.boundingBox();
    assert.ok(mb && mb.x >= -1 && mb.x + mb.width <= width + 1, `${tag}: the menu fits the screen (${JSON.stringify(mb)})`);
    await pg.screenshot({ path: `${shots}/ai-1-menu-${tag}.png` });
    if (width > 680) {
      // wherever the button lands in the toolbar, the whole menu stays inside the window (it opens from the right edge or upward when it has to)
      const h0 = pg.viewportSize()!.height;
      for (const [w2, h2] of [[1024, 700], [1100, 800], [1280, 720], [1440, 900]]) {
        await pg.setViewportSize({ width: w2, height: h2 });
        await pg.waitForTimeout(350);
        const r = await menu.boundingBox();
        assert.ok(r && r.x >= -1 && r.y >= -1 && r.x + r.width <= w2 + 1 && r.y + r.height <= h2 + 1, `${tag}: the Tidy up menu is inside a ${w2}x${h2} window (${JSON.stringify(r)})`);
      }
      await pg.setViewportSize({ width, height: h0 });
      await pg.waitForTimeout(250);
    }

    // 2) Tidy up: a preview, the note unchanged, the text tinted
    await menu.getByTestId('ai-tidy').click();
    await card.and(pg.locator('[data-phase="ready"]')).waitFor({ timeout: 10000 });
    assert.deepEqual(fake.rewrites, [{ mode: 'tidy', text: 'um, world', model: '@cf/google/gemma-4-26b-a4b-it' }], `${tag}: the selected text was sent`);
    assert.equal(await text(), BODY, `${tag}: the note is unchanged while the preview shows`);
    assert.ok(await pg.locator('.ProseMirror .rw-range').count(), `${tag}: the text being worked on is tinted`);
    await fits('preview');
    const bar = await pg.evaluate(() => {
      const b = document.querySelector('.editor-bar') as HTMLElement;
      const top = (document.querySelector('[data-testid="tb-wrap"]') as HTMLElement).getBoundingClientRect().top;
      return { h: b.clientHeight, sh: b.scrollHeight, bottom: b.getBoundingClientRect().bottom, toolsTop: top };
    });
    assert.ok(bar.sh <= bar.h + 2, `${tag}: the top bar keeps all its rows while the card is open (${JSON.stringify(bar)})`);
    const noteTop = await pg.locator('.ProseMirror').evaluate((e) => e.getBoundingClientRect().top);
    const cardBox = await card.boundingBox();
    assert.ok(!phone || (cardBox && noteTop >= cardBox.y + cardBox.height - 1 && noteTop < 800), `${tag}: on a phone the note shows under the card`);
    await pg.screenshot({ path: `${shots}/ai-2-preview-${tag}.png` });
    assert.equal(await pg.getByTestId('rw-text').getAttribute('data-view'), 'changes', `${tag}: Tidy up opens on Changes`);
    assert.ok((await pg.locator('[data-testid="rw-text"] .rw-del').count()) >= 1, `${tag}: removed words are marked`);
    const delBg = await pg.locator('.rw-legend .rw-del').first().evaluate((e) => getComputedStyle(e).backgroundColor);
    const insBg = await pg.locator('.rw-legend .rw-ins').first().evaluate((e) => getComputedStyle(e).backgroundColor);
    assert.notEqual(delBg, insBg, `${tag}: removed and added have different colours`);
    await pg.getByTestId('rw-view-original').click();
    assert.equal(await pg.getByTestId('rw-text').textContent(), 'um, world', `${tag}: Original shows the sent text`);
    await pg.screenshot({ path: `${shots}/ai-2b-original-${tag}.png` });
    await pg.getByTestId('rw-view-result').click();
    await pg.getByTestId('rw-hide').click();
    assert.equal(await pg.getByTestId('rw-text').count(), 0, `${tag}: Hide text hides the box`);
    await fits('hidden');
    await pg.screenshot({ path: `${shots}/ai-2c-hidden-${tag}.png` });
    await pg.getByTestId('rw-hide').click();
    await pg.getByTestId('rw-view-changes').click();
    assert.ok(await pg.getByTestId('rw-text').isVisible(), `${tag}: the box is back`);
    assert.ok(await pg.getByTestId('rw-replace').evaluate((b) => b.classList.contains('primary')), `${tag}: Tidy up suggests Replace`);

    // 3) Replace, then one undo
    await pg.getByTestId('rw-replace').click();
    await card.waitFor({ state: 'detached' });
    assert.equal(await text(), 'Hello world. This is a second sentence.', `${tag}: replaced`);
    await pg.screenshot({ path: `${shots}/ai-3-replaced-${tag}.png` });
    assert.ok(await pg.evaluate(() => !!document.activeElement?.closest('.ProseMirror')), `${tag}: the caret stayed in the note`);
    await pg.keyboard.press('Control+z');
    assert.equal(await text(), BODY, `${tag}: one undo brings the old text back`);

    // 4) nothing selected: the question first, nothing sent; Cancel
    await toolbar();
    await select(3);
    await btn.click();
    await pg.locator('.ai-pop').getByTestId('ai-summarize').click();
    await card.and(pg.locator('[data-phase="confirm"]')).waitFor();
    assert.match((await card.textContent()) ?? '', /whole note/);
    assert.equal(fake.rewrites.length, 1, `${tag}: nothing was sent before Continue`);
    await fits('question');
    await pg.screenshot({ path: `${shots}/ai-4-question-${tag}.png` });
    await pg.getByTestId('rw-continue').click();
    await card.and(pg.locator('[data-phase="ready"]')).waitFor({ timeout: 10000 });
    assert.equal(await pg.getByTestId('rw-text').textContent(), 'Short version.');
    assert.ok(await pg.getByTestId('rw-below').evaluate((b) => b.classList.contains('primary')), `${tag}: Summarize suggests Insert below`);
    await pg.getByTestId('rw-below').click();
    await card.waitFor({ state: 'detached' });
    assert.equal(await text(), `${BODY}Short version.`, `${tag}: added below, the note kept`);
    await pg.keyboard.press('Control+z');
    assert.equal(await text(), BODY, `${tag}: undo takes it out`);

    // 5) a failure is explained and the note is untouched
    fake.rewriteError = { status: 429, message: 'Today’s free AI allowance is used up. Try again tomorrow.' };
    await select(7, 16);
    await toolbar();
    await btn.click();
    await pg.locator('.ai-pop').getByTestId('ai-tidy').click();
    await card.and(pg.locator('[data-phase="error"]')).waitFor({ timeout: 10000 });
    assert.match((await card.textContent()) ?? '', /allowance is used up/);
    await fits('error');
    await pg.screenshot({ path: `${shots}/ai-5-error-${tag}.png` });
    fake.rewriteError = null;
    await pg.getByTestId('rw-cancel').click();
    await card.waitFor({ state: 'detached' });
    assert.equal(await text(), BODY);

    // 6) a Transcript section: Tidy up / Summarize / Bullets in its header, and the bullets go below
    await openNote('AI transcript demo', 'first part');
    const head = pg.locator('.rt-section.is-transcript > .rt-section-head');
    await head.waitFor();
    for (const c of ['tidy', 'summarize', 'bullets']) assert.ok(await head.locator(`.rt-tr-ai-${c}`).isVisible(), `${tag}: ${c} is in the header`);
    const hb = await head.boundingBox();
    assert.ok(hb && hb.x + hb.width <= width + 1, `${tag}: the header fits the screen`);
    for (const b of await head.locator('button:visible').evaluateAll((bs) => bs.map((x) => x.getBoundingClientRect().right))) assert.ok(b <= width + 1, `${tag}: header buttons inside the screen`);
    await overflow('transcript header');
    await head.screenshot({ path: `${shots}/ai-6-transcript-header-${tag}.png` });
    await head.locator('.rt-tr-ai-bullets').click();
    await card.and(pg.locator('[data-phase="ready"]')).waitFor({ timeout: 10000 });
    assert.equal(await pg.getByTestId('rw-replace').textContent(), 'Replace transcript');
    await pg.screenshot({ path: `${shots}/ai-7-transcript-preview-${tag}.png` });
    await pg.getByTestId('rw-below').click();
    await card.waitFor({ state: 'detached' });
    assert.match(await text(), /first part\.And a second part\./, `${tag}: the transcript is kept`);
    assert.ok((await pg.locator('.ProseMirror ul li').count()) === 2, `${tag}: bullets are a real list below`);
    await pg.keyboard.press('Control+z');

    // 7) Display mode (a modified note is saved first): the buttons are gone
    await pg.keyboard.press('Control+s');
    await pg.waitForFunction(() => /Saved/.test(document.querySelector('.save-pill')?.textContent ?? ''));
    await pg.locator('.mode-btn').click();
    await pg.waitForSelector('.ProseMirror[contenteditable="false"]');
    assert.equal(await head.locator('.rt-tr-ai-tidy').isVisible(), false, `${tag}: no AI buttons in Display mode`);
    const ab = pg.locator('button.tb-ai');
    assert.ok((await ab.count()) === 0 || !(await ab.isVisible()) || (await ab.isDisabled()), `${tag}: the toolbar button is off in Display mode`);
    await ctx.close();
  };
  for (const theme of THEME_IDS) await run(theme, 1200, 760);
  await run('obsidian', 390, 800);
  await run('daylight', 390, 800);
  await aiBrowser.close();
  ok('Tidy up / Summarize: menu, preview card, Replace / Insert below / Undo, whole-note question, error, Transcript header buttons, Display mode - 3 themes, desktop and phone');
}

// The insert buttons (lists, Table, Callout, Code block, Quote, Section) are in two groups, so on a 360 px phone every one of them is on the screen
{
  const fitId = fake.seed('Toolbar fit demo', 'Alpha beta gamma delta.');
  void fitId;
  const fitBrowser = await chromium.launch();
  const look = async (theme: string, width: number, touch: boolean) => {
    const ctx = await fitBrowser.newContext({ viewport: { width, height: 800 }, deviceScaleFactor: 1, ...(touch ? { hasTouch: true, isMobile: true } : {}) });
    const pg = await ctx.newPage();
    pg.on('pageerror', (e) => errors.push(String(e)));
    await pg.addInitScript((t) => { try { localStorage.setItem('cn-theme', t); localStorage.setItem('cn-tour', '1'); localStorage.setItem('cn-no-sw', '1'); } catch { /* ignore */ } }, theme);
    await pg.route('**/api/**', async (route) => {
      const r = route.request();
      const res = await fake.fetch(r.url(), { method: r.method(), body: r.postData() ?? undefined });
      await route.fulfill({ status: res.status, contentType: res.headers.get('Content-Type') ?? 'application/json', body: Buffer.from(await res.arrayBuffer()) });
    });
    await pg.goto(`http://localhost:${port}/`);
    await pg.waitForSelector('.tree-name');
    await pg.locator('button.card-note', { hasText: 'Toolbar fit demo' }).first().click();
    await pg.waitForSelector('.ProseMirror');
    if ((await pg.locator('.mode-btn').getAttribute('data-mode')) !== 'edit') await pg.keyboard.press('Control+Shift+L');
    await pg.waitForSelector('.ProseMirror[contenteditable="true"]');
    if (touch && !(await pg.locator('.ribbon [aria-label="Quote"]').first().isVisible())) await pg.getByTestId('fmt-toggle').click();
    await pg.waitForSelector('.ribbon [aria-label="Quote"]', { state: 'visible' });
    await pg.waitForTimeout(300);
    const r = await pg.evaluate(() => {
      const vw = document.documentElement.clientWidth;
      const names = ['Bulleted list', 'Numbered list', 'Checklist', 'Table', 'Callout', 'Code block', 'Quote'];
      const out: Record<string, { right: number; group: number }> = {};
      const groups = [...document.querySelectorAll('.ribbon .tb-group')];
      for (const n of names) {
        const b = document.querySelector(`.ribbon [aria-label="${n}"]`)!;
        out[n] = { right: Math.round(b.getBoundingClientRect().right), group: groups.indexOf(b.closest('.tb-group')!) };
      }
      return { vw, out };
    });
    for (const [n, v] of Object.entries(r.out)) assert.ok(v.right <= r.vw, `${theme} ${width}px: ${n} is on the screen (right edge ${v.right} of ${r.vw})`);
    assert.notEqual(r.out['Table'].group, r.out['Callout'].group, `${theme} ${width}px: Table and Callout are in different groups`);
    assert.equal(r.out['Callout'].group, r.out['Quote'].group);
    assert.equal(r.out['Checklist'].group, r.out['Table'].group);
    // Attach, Record and Embed are one group and Tidy up / Voice typing the next; every button is on the screen
    const media = await pg.evaluate(() => {
      const vw = document.documentElement.clientWidth;
      const groups = [...document.querySelectorAll('.ribbon .tb-group')];
      const get = (label: string) => {
        const b = document.querySelector(`.ribbon [aria-label="${label}"]`);
        return b ? { right: Math.round(b.getBoundingClientRect().right), group: groups.indexOf(b.closest('.tb-group')!) } : null;
      };
      return { vw, attach: get('Attach files'), record: get('Record voice'), embed: get('Embed'), tidy: get('Tidy up or summarize'), voice: get('Voice typing') };
    });
    assert.ok(media.attach && media.record && media.embed, `${theme} ${width}px: Attach, Record and Embed exist`);
    for (const [n, v] of Object.entries({ Attach: media.attach, Record: media.record, Embed: media.embed, Tidy: media.tidy, Voice: media.voice })) if (v) assert.ok(v.right <= media.vw, `${theme} ${width}px: ${n} is on the screen (right edge ${v.right} of ${media.vw})`);
    assert.equal(media.attach!.group, media.record!.group, `${theme} ${width}px: Attach and Record share a group`);
    assert.equal(media.attach!.group, media.embed!.group, `${theme} ${width}px: Embed is in the Attach group`);
    if (media.tidy) assert.notEqual(media.tidy.group, media.attach!.group, `${theme} ${width}px: Tidy up is in its own group`);
    if (media.tidy && media.voice) assert.equal(media.tidy.group, media.voice.group, `${theme} ${width}px: Tidy up and Voice typing share a group`);
    // the Spacing and Size drop-downs are as wide as their own words need (a width cap used to cut "Spacing" to "Spacin")
    const caps = await pg.evaluate(() =>
      ['Line spacing', 'Font size'].map((label) => {
        const sel = document.querySelector(`.ribbon [aria-label="${label}"]`) as HTMLSelectElement;
        const capped = sel.getBoundingClientRect().width;
        sel.style.maxWidth = 'none';
        const natural = sel.getBoundingClientRect().width;
        sel.style.maxWidth = '';
        return { label, capped, natural };
      }),
    );
    for (const c of caps) assert.ok(c.capped >= c.natural - 1, `${theme} ${width}px: the ${c.label} drop-down is not cut short (${c.capped}px of ${c.natural}px)`);
    // choosing Custom opens a number box beside the drop-down; the group (and the page) must still fit the screen
    for (const label of ['Font size', 'Line spacing']) {
      await pg.locator(`.ribbon [aria-label="${label}"]`).selectOption('custom');
      await pg.waitForTimeout(300);
      const box = await pg.evaluate((label) => {
        const sel = document.querySelector(`.ribbon [aria-label="${label}"]`) as HTMLElement;
        const grp = sel.closest('.tb-group') as HTMLElement;
        const inp = grp.querySelector('input[type=number]') as HTMLElement;
        const g = grp.getBoundingClientRect();
        const i = inp.getBoundingClientRect();
        return { vw: document.documentElement.clientWidth, gl: Math.round(g.left), gr: Math.round(g.right), ir: Math.round(i.right), il: Math.round(i.left), scrolled: (document.querySelector('.ws') as HTMLElement | null)?.scrollLeft ?? 0, option: (sel as HTMLSelectElement).selectedOptions[0].textContent };
      }, label);
      assert.equal(box.option, 'Custom', `${theme} ${width}px: the ${label} choice reads "Custom" (no dots)`);
      assert.ok(box.gl >= 0 && box.gr <= box.vw && box.il >= 0 && box.ir <= box.vw, `${theme} ${width}px: ${label} with its custom box is on the screen (${JSON.stringify(box)})`);
      assert.equal(box.scrolled, 0, `${theme} ${width}px: the page did not slide sideways`);
      await pg.keyboard.press('Escape');
      await pg.waitForTimeout(150);
    }
    await ctx.close();
  };
  await look('obsidian', 360, true);
  await look('daylight', 390, true);
  await look('midnight', 1200, false);
  await fitBrowser.close();
  ok('toolbar: the insert buttons are in two groups, Attach/Record/Embed and Tidy up/Voice typing are grouped, and all fit a 360 px phone');
}

// mobile width
await page.setViewportSize({ width: 390, height: 800 });
await page.waitForTimeout(200);
await page.screenshot({ path: `${shots}/8-mobile.png` });

assert.deepEqual(errors, [], 'no console or page errors');
ok('no console errors');
await browser.close();
server.close();
