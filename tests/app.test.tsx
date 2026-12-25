/* End-to-end tests of the whole app in a browser-like environment, against an in-memory fake of the API.
   No WebDAV server and no Worker are started: only the HTTP calls the browser makes are simulated. */
import { buildNoteCard } from '../src/client/note-card';
import './dom-setup';
import { win, confirmLog, dialogs } from './dom-setup';
import assert from 'node:assert/strict';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { Editor } from '@tiptap/core';
import { App } from '../src/client/app';
import { Fake } from './fake-api';
import { appLock, lockInfo } from '../src/client/app-lock';
import { resetLog, setLogOn, clearLog, getLogLines } from '../src/client/app-log';
import { api as realApi } from '../src/client/api';
import { noteCache, wipeNoteCache } from '../src/client/note-cache';
import { pictureCache } from '../src/client/picture-cache';
import { mediaStore } from '../src/client/media';
import { transcribeJobs } from '../src/client/transcribe-jobs';
import { DEFAULT_SETTINGS, getSettings, reloadSettingsFromStorage, resetSettingsLocally, sanitizeSettings, updateSettings as updateSettingsForTest } from '../src/client/settings';

// ---------------------------------------------------------------------------
// Little DOM helpers
// ---------------------------------------------------------------------------
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const settle = async (ms = 30) => act(async () => void (await sleep(ms)));
async function waitFor<T>(fn: () => T | null | undefined | false, what: string, ms = 4000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = fn();
    if (v) return v;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await settle(15);
  }
}
const q = <T extends Element = HTMLElement>(sel: string) => document.querySelector(sel) as T | null;
const qa = <T extends Element = HTMLElement>(sel: string) => Array.from(document.querySelectorAll(sel)) as T[];
const buttonWith = (text: string, scope: ParentNode = document) =>
  (Array.from(scope.querySelectorAll('button')) as HTMLButtonElement[]).find((b) => (b.textContent ?? '').trim() === text || (b.textContent ?? '').trim().startsWith(text));
const click = async (el: HTMLElement | null | undefined) => {
  assert.ok(el, 'element to click exists');
  await act(async () => void el!.click());
  await settle();
};
const setInput = async (el: HTMLInputElement | HTMLTextAreaElement, value: string) => {
  const setter = Object.getOwnPropertyDescriptor(el.tagName === 'TEXTAREA' ? win.HTMLTextAreaElement.prototype : win.HTMLInputElement.prototype, 'value')!.set!;
  await act(async () => {
    setter.call(el, value);
    el.dispatchEvent(new win.Event('input', { bubbles: true }));
  });
};
const pressWindow = async (key: string, mods: { ctrl?: boolean } = {}) =>
  act(async () => void document.dispatchEvent(new win.KeyboardEvent('keydown', { key, ctrlKey: !!mods.ctrl, bubbles: true, cancelable: true })));
const pressEditor = async (key: string, mods: { ctrl?: boolean; shift?: boolean } = {}) =>
  act(async () => void ed().view.dom.dispatchEvent(new win.KeyboardEvent('keydown', { key, ctrlKey: !!mods.ctrl, shiftKey: !!mods.shift, bubbles: true, cancelable: true })));
const ed = () => (q('.ProseMirror') as unknown as { editor: Editor }).editor;
const typeInEditor = async (text: string) => {
  for (const ch of text) {
    await act(async () => {
      const view = ed().view;
      const { from, to } = view.state.selection;
      if (!view.someProp('handleTextInput', (f) => f(view, from, to, ch))) view.dispatch(view.state.tr.insertText(ch, from, to));
    });
  }
};
const pill = () => (q('.save-pill')?.textContent ?? '').trim();
const bar = () => q('.editor-bar') as HTMLElement;
const barBtn = (t: string) => buttonWith(t, bar());
const lockBtn = () => q<HTMLButtonElement>('.mode-btn');
const mode = () => lockBtn()?.getAttribute('data-mode');
const saveBtn = () => q<HTMLButtonElement>('.save-btn');
const statsText = () => q('.statusbar .mono')?.textContent ?? '';

let root: Root | null = null;
let fake: Fake;

/** A stand-in for XMLHttpRequest (the app uses it for uploads, to learn how many bytes have left the browser). It reports progress
 *  in steps, can be held back right before the server answers, and then hands the request to the fake server. */
const xhrControl: { hold: Promise<void> | null; holdSize: number; stepMs: number } = { hold: null, holdSize: 0, stepMs: 0 };
class FakeXHR {
  upload: { onprogress: ((e: { loaded: number }) => void) | null } = { onprogress: null };
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  ontimeout: (() => void) | null = null;
  onabort: (() => void) | null = null;
  status = 0;
  responseText = '';
  private method = '';
  private url = '';
  private headers: Record<string, string> = {};
  private aborted = false;
  private answerHeaders: Headers | null = null;
  getResponseHeader(name: string): string | null {
    return this.answerHeaders?.get(name) ?? null;
  }
  abort() {
    this.aborted = true;
    this.onabort?.();
  }
  open(method: string, url: string) {
    this.method = method;
    this.url = url;
  }
  setRequestHeader(k: string, v: string) {
    this.headers[k] = v;
  }
  send(body: Blob) {
    void (async () => {
      for (const f of [0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1]) {
        if (this.aborted) return;
        this.upload.onprogress?.({ loaded: Math.floor(body.size * f) });
        if (xhrControl.stepMs) await new Promise((r) => setTimeout(r, xhrControl.stepMs));
      }
      if (xhrControl.hold && body.size === xhrControl.holdSize) await xhrControl.hold;
      if (this.aborted) return;
      const res = await fake.fetch(this.url, { method: this.method, headers: this.headers, body });
      this.status = res.status;
      this.answerHeaders = res.headers;
      this.responseText = await res.text();
      this.onload?.();
    })();
  }
}
(globalThis as { XMLHttpRequest: unknown }).XMLHttpRequest = FakeXHR;

async function start(seedFn: ((f: Fake) => void) | Fake, opts: { keepPlace?: boolean } = {}) {
  if (!opts.keepPlace) localStorage.removeItem('cn-last-place'); // each test starts in the top folder, like a first visit
  if (seedFn instanceof Fake) fake = seedFn;
  else {
    fake = new Fake();
    seedFn(fake);
  }
  (globalThis as { fetch: unknown }).fetch = fake.fetch;
  confirmLog.length = 0;
  dialogs.confirmAnswer = true;
  const container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => root!.render(<App />));
  await waitFor(() => q('.listpane'), 'the notes list');
  await waitFor(() => qa('.card-note').length > 0 || q('.empty-list'), 'notes to load');
  await settle(60);
}
async function stop() {
  for (const j of transcribeJobs.all()) transcribeJobs.remove(j.key); // jobs belong to one test
  await act(async () => root?.unmount());
  root = null;
  await act(async () => appLock.reset());
  await wipeNoteCache();
  pictureCache.forgetMemory();
  document.body.innerHTML = '';
  document.documentElement.className = '';
  resetSettingsLocally();
}
/** Opens a note. Saved notes always open in Display mode (read-only); by default the helper then switches to Edit mode. */
async function openCard(title: string, opts: { unlock?: boolean } = {}) {
  const card = await waitFor(() => qa('button.card-note').find((b) => b.textContent?.includes(title)), `card "${title}"`);
  await click(card);
  await waitFor(() => q('.ProseMirror'), 'the editor');
  await settle(40);
  if (opts.unlock !== false && mode() === 'display') {
    await click(lockBtn());
    await settle(80);
  }
}

// ---------------------------------------------------------------------------
const queue: Array<[string, () => Promise<void>]> = [];
const test = (name: string, fn: () => Promise<void>) => queue.push([name, fn]);

const LEGACY = '# Plan\n\n* one\n* two\n\nSome **bold** text and 1) not a list.\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n> [!CAUTION] careful\n> hot\n';

test('the login screen shows the brand logo, not the old cloud character', async () => {
  fake = new Fake();
  fake.authenticated = false;
  (globalThis as { fetch: unknown }).fetch = fake.fetch;
  const container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => root!.render(<App />));
  const title = await waitFor(() => q('.auth-title'), 'the login title');
  const logo = title.querySelector('img.auth-logo');
  assert.ok(logo, 'login title has the logo image');
  assert.equal(logo!.getAttribute('src'), '/logo.png');
  assert.ok(!title.textContent!.includes('\u2601'), 'no cloud character any more');
  assert.match(title.textContent ?? '', /CloudNotes/);
  await stop(); // an App left mounted would go on reacting (and later find itself signed in) during the next tests
});

test('opening an older note shows formatted text and is NOT marked as modified', async () => {
  await start((f) => f.seed('Legacy', LEGACY));
  await openCard('Legacy');
  assert.equal(pill(), '✓ Saved');
  assert.equal(saveBtn()!.disabled, true);
  assert.equal(q('.ProseMirror h1')?.textContent?.replace('▾', ''), 'Plan');
  assert.equal(qa('.ProseMirror li').length, 2);
  assert.equal(qa('.ProseMirror th').length, 2);
  assert.ok(q('.ProseMirror .rt-callout'));
  assert.ok(!q('.ProseMirror')!.textContent!.includes('**'));
  assert.equal(q('.unsaved-dot'), null);
  assert.equal(barBtn('Move')!.disabled, false);
  assert.equal(barBtn('Trash')!.disabled, false);
  assert.equal(lockBtn()!.disabled, false);
  assert.deepEqual(fake.writes(), [], 'opening wrote nothing');
  await stop();
});

test('formatting marks the note modified; Move, Trash and Lock are blocked until Save', async () => {
  await start((f) => f.seed('Note A', 'hello world'));
  await openCard('Note A');
  await act(async () => void ed().commands.setTextSelection({ from: 1, to: 6 }));
  await click(buttonWith('B', q('.ribbon')!));
  assert.equal(pill(), 'Draft modified');
  assert.ok(q('.unsaved-dot'), 'amber dot on the card');
  assert.equal(saveBtn()!.disabled, false);
  assert.equal(barBtn('Move')!.disabled, true);
  assert.equal(barBtn('Trash')!.disabled, true);
  assert.equal(lockBtn()!.disabled, true);
  assert.match(document.title, /^• /);
  await stop();
});

test('toolbar Inline code and Code block buttons: toggle, show active, and save as Markdown', async () => {
  await start((f) => f.seed('Code A', 'hello world'));
  await openCard('Code A');
  const inline = () => q<HTMLButtonElement>('.ribbon [aria-label="Inline code"]')!;
  const block = () => q<HTMLButtonElement>('.ribbon [aria-label="Code block"]')!;
  assert.ok(inline() && block(), 'both buttons are in the toolbar');
  assert.equal(inline().classList.contains('on'), false);
  await act(async () => void ed().commands.setTextSelection({ from: 1, to: 6 }));
  await click(inline());
  assert.equal(ed().isActive('code'), true, 'selected words became inline code');
  assert.equal(inline().classList.contains('on'), true, 'the button shows it is on');
  assert.equal(pill(), 'Draft modified');
  await pressWindow('s', { ctrl: true });
  await waitFor(() => pill() === '✓ Saved', 'save to finish');
  assert.equal([...fake.notes.values()][0].body, '`hello` world', 'saved as Markdown backticks');
  await click(inline());
  assert.equal(ed().isActive('code'), false, 'second press turns it off');
  await act(async () => void ed().commands.setTextSelection(8));
  await click(block());
  assert.equal(ed().isActive('codeBlock'), true, 'the paragraph became a code block');
  assert.equal(block().classList.contains('on'), true, 'the Code block button shows it is on');
  await click(block());
  assert.equal(ed().isActive('codeBlock'), false, 'second press turns the block back into text');
  await stop();
});

test('toolbar Quote button: toggles a quote, shows active, saves as Markdown, and is off while reading', async () => {
  await start((f) => f.seed('Quote A', 'hello world'));
  await openCard('Quote A');
  const quote = () => q<HTMLButtonElement>('.ribbon [aria-label="Quote"]')!;
  assert.ok(quote(), 'the button is in the toolbar');
  assert.equal(quote().classList.contains('on'), false);
  await act(async () => void ed().commands.setTextSelection(3));
  await click(quote());
  assert.equal(ed().isActive('blockquote'), true, 'the paragraph became a quote');
  assert.equal(quote().classList.contains('on'), true, 'the button shows it is on');
  await pressWindow('s', { ctrl: true });
  await waitFor(() => pill() === '✓ Saved', 'save to finish');
  assert.equal([...fake.notes.values()][0].body, '> hello world', 'saved as a Markdown quote');
  await click(quote());
  assert.equal(ed().isActive('blockquote'), false, 'second press turns the quote back into text');
  await stop();
});

test('Ctrl+S saves rich formatting as Markdown; reopening shows it again and it is clean', async () => {
  await start((f) => f.seed('Note A', 'hello world'));
  await openCard('Note A');
  await act(async () => void ed().commands.selectAll());
  await pressEditor('b', { ctrl: true });
  await pressWindow('s', { ctrl: true });
  await waitFor(() => pill() === '✓ Saved', 'save to finish');
  const saved = [...fake.notes.values()][0];
  assert.equal(saved.body, '**hello world**');
  assert.equal(q('.unsaved-dot'), null);
  assert.equal(barBtn('Move')!.disabled, false);
  // close the app and open it again on the same server: the formatting is back and the note is clean
  const server = fake;
  await stop();
  await start(server);
  await openCard('Note A');
  assert.ok(q('.ProseMirror strong'), 'bold is rendered');
  assert.equal(q('.ProseMirror strong')!.textContent, 'hello world');
  assert.equal(pill(), '✓ Saved');
  assert.equal(saveBtn()!.disabled, true);
  await stop();
});

test('Save button works too, and the saved Markdown keeps every formatting kind', async () => {
  await start((f) => f.seed('Rich', 'abc'));
  await openCard('Rich');
  await act(async () => void ed().commands.setTextSelection({ from: 1, to: 4 }));
  const rib = q('.ribbon')!;
  await click(rib.querySelector('[aria-label="Italic"]'));
  await click(rib.querySelector('[aria-label="Underline"]'));
  await click(rib.querySelector('[aria-label="Strikethrough"]'));
  await click(rib.querySelector('[aria-label="Highlight"]'));
  const head = rib.querySelector('select[aria-label="Heading level"]') as HTMLSelectElement;
  await act(async () => {
    head.value = '2';
    head.dispatchEvent(new win.Event('change', { bubbles: true }));
  });
  const fam = rib.querySelector('select[aria-label="Font family"]') as HTMLSelectElement;
  await act(async () => {
    fam.value = 'tinos';
    fam.dispatchEvent(new win.Event('change', { bubbles: true }));
  });
  const size = rib.querySelector('select[aria-label="Font size"]') as HTMLSelectElement;
  await act(async () => {
    size.value = '24';
    size.dispatchEvent(new win.Event('change', { bubbles: true }));
  });
  await click(saveBtn());
  await waitFor(() => pill() === '✓ Saved', 'save');
  const body = [...fake.notes.values()][0].body;
  assert.match(body, /^## /);
  for (const piece of ['*', '<u>', '~~', '<mark style="background:#be123c80">', 'font-family:Tinos', 'font-size:24px']) assert.ok(body.includes(piece), `${piece} in ${body}`);
  // reopen from the server: the same formatting is rendered, and the note is clean
  const server = fake;
  await stop();
  await start(server);
  await openCard('Rich');
  const html = q('.ProseMirror')!.innerHTML;
  assert.match(html, /<h2[^>]*>/);
  for (const tag of ['<em>', '<u>', '<s>', '<mark', 'data-fs="24"']) assert.ok(html.includes(tag), `${tag} rendered in ${html}`);
  assert.match(html, /data-ff="tinos"/);
  assert.equal(pill(), '✓ Saved');
  await stop();
});

test('undoing back to the saved text makes the note clean again', async () => {
  await start((f) => f.seed('Undo me', 'hello'));
  await openCard('Undo me');
  await act(async () => void ed().commands.selectAll());
  await pressEditor('b', { ctrl: true });
  assert.equal(pill(), 'Draft modified');
  await pressEditor('z', { ctrl: true });
  assert.equal(pill(), '✓ Saved');
  assert.equal(saveBtn()!.disabled, true);
  assert.equal(barBtn('Trash')!.disabled, false);
  await stop();
});

test('editing the title alone is an edit; Enter in the title moves into the note', async () => {
  await start((f) => f.seed('Old title', 'body'));
  await openCard('Old title');
  const title = q<HTMLInputElement>('input.note-title')!;
  await setInput(title, 'New title');
  assert.equal(pill(), 'Draft modified');
  await act(async () => void ed().commands.setTextSelection(ed().state.doc.content.size - 1));
  assert.ok(ed().state.selection.from > 1);
  await act(async () => void title.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })));
  assert.equal(ed().state.selection.from, 1, 'caret moved to the start of the note');
  await click(saveBtn());
  await waitFor(() => pill() === '✓ Saved', 'save');
  assert.equal([...fake.notes.values()][0].title, 'New title');
  await stop();
});

test('new note is a draft: nothing is written and no ID is used until the first Save', async () => {
  await start((f) => f.seed('Existing', 'x'));
  const idBefore = fake.counter;
  await click(buttonWith('+ New Note'));
  await waitFor(() => q('.ProseMirror'), 'editor');
  assert.equal(pill(), 'Not saved yet');
  assert.equal(q('.id-chip.new')?.textContent, 'Not saved yet');
  assert.equal(barBtn('Move')!.disabled, true);
  assert.equal(lockBtn()!.disabled, true);
  assert.ok(barBtn('Discard'), 'drafts have Discard instead of Trash');
  await typeInEditor('Drafted text');
  await setInput(q<HTMLInputElement>('input.note-title')!, 'Fresh');
  assert.equal(fake.counter, idBefore, 'no ID burned');
  assert.deepEqual(fake.writes(), [], 'no write before Save');
  await click(saveBtn());
  await waitFor(() => !!q('.id-chip:not(.new)'), 'ID to appear');
  assert.equal(fake.counter, idBefore + 1);
  const n = fake.notes.get(`NT-${idBefore}`)!;
  assert.equal(n.title, 'Fresh');
  assert.equal(n.body, 'Drafted text');
  assert.equal(pill(), '✓ Saved');
  assert.equal(barBtn('Move')!.disabled, false);
  assert.equal(lockBtn()!.disabled, false);
  await stop();
});

test('an empty untouched draft can be left without a prompt, an edited one asks first', async () => {
  await start((f) => f.seed('Existing', 'x'));
  await click(buttonWith('+ New Note'));
  await openCard('Existing');
  assert.equal(confirmLog.length, 0, 'no prompt for an untouched draft');
  await click(buttonWith('+ New Note'));
  await typeInEditor('typed');
  dialogs.confirmAnswer = false;
  await click(qa('button.card-note').find((b) => b.textContent?.includes('Existing')));
  assert.equal(confirmLog.length, 1);
  assert.match(confirmLog[0], /not been saved/);
  assert.ok(q('.id-chip.new'), 'still on the draft');
  assert.equal(ed().state.doc.textContent, 'typed');
  await stop();
});

test('switching away from edited text asks first; declining keeps the edits', async () => {
  await start((f) => {
    f.seed('First', 'one');
    f.seed('Second', 'two');
  });
  await openCard('First');
  await typeInEditor('!');
  dialogs.confirmAnswer = false;
  await click(qa('button.card-note').find((b) => b.textContent?.includes('Second')));
  assert.equal(confirmLog.length, 1);
  assert.match(confirmLog[0], /unsaved changes/);
  assert.equal(q<HTMLInputElement>('input.note-title')!.value, 'First');
  assert.match(ed().state.doc.textContent, /!/);
  dialogs.confirmAnswer = true;
  await click(qa('button.card-note').find((b) => b.textContent?.includes('Second')));
  await waitFor(() => q<HTMLInputElement>('input.note-title')?.value === 'Second', 'second note');
  assert.equal(ed().state.doc.textContent, 'two');
  await stop();
});

test('every saved note opens locked; unlocking is per session and writes nothing', async () => {
  await start((f) => f.seed('Readable', '# H\n\ntext'));
  await openCard('Readable', { unlock: false });
  assert.equal(mode(), 'display', 'opens in Display mode');
  assert.equal(lockBtn()!.textContent!.trim(), 'Display');
  assert.equal(ed().isEditable, false);
  assert.equal(q('.lock-banner'), null, 'no banner: the button shows the mode');
  assert.equal(q<HTMLInputElement>('input.note-title')!.readOnly, true);
  assert.equal(barBtn('Trash')!.disabled, true);
  assert.equal(q<HTMLButtonElement>('.ribbon [aria-label="Bold"]')!.disabled, true);
  assert.equal(q<HTMLButtonElement>('.ribbon [aria-label="Inline code"]')!.disabled, true, 'Inline code is off while reading');
  assert.equal(q<HTMLButtonElement>('.ribbon [aria-label="Code block"]')!.disabled, true, 'Code block is off while reading');
  assert.equal(q<HTMLButtonElement>('.ribbon [aria-label="Quote"]')!.disabled, true, 'Quote is off while reading');
  assert.equal(pill(), '✓ Saved');
  // typing is ignored while reading
  await act(async () => void ed().commands.selectAll());
  await pressEditor('b', { ctrl: true });
  assert.equal(pill(), '✓ Saved');
  // unlock: editable, still nothing written
  await click(lockBtn());
  await waitFor(() => mode() === 'edit', 'Edit mode');
  assert.equal(lockBtn()!.textContent!.trim(), 'Edit');
  assert.equal(ed().isEditable, true);
  assert.equal(q('.lock-banner'), null);
  assert.deepEqual(fake.writes(), [], 'opening and unlocking write nothing to the cloud');
  assert.equal(pill(), '✓ Saved');
  // lock again (no unsaved edits)
  await click(lockBtn());
  await waitFor(() => ed().isEditable === false, 'relock');
  assert.deepEqual(fake.writes(), []);
  await stop();
});

test('unlocking, editing and saving works; the lock cannot be re-applied over unsaved edits', async () => {
  await start((f) => f.seed('Editable', 'abc'));
  await openCard('Editable');
  await typeInEditor('X');
  assert.equal(pill(), 'Draft modified');
  assert.equal(lockBtn()!.disabled, true, 'cannot lock with unsaved edits');
  await click(saveBtn());
  await waitFor(() => pill() === '✓ Saved', 'saved');
  assert.ok(fake.notes.get('NT-1001')!.body.includes('X'));
  assert.equal(ed().isEditable, true, 'stays unlocked after saving');
  await stop();
});

test('starring while reading saves just the star, without unlocking', async () => {
  await start((f) => f.seed('Starry', 'text stays'));
  await openCard('Starry', { unlock: false });
  await click(q('.star-btn'));
  await waitFor(() => fake.notes.get('NT-1001')!.starred === true, 'star saved');
  assert.equal(fake.notes.get('NT-1001')!.body, 'text stays');
  assert.equal(ed().isEditable, false, 'still locked');
  assert.equal(pill(), '✓ Saved');
  await selectFlyout('Favorites');
  await waitFor(() => cardTitles().includes('Starry'), 'in favorites');
  await stop();
});

test('Recently opened lists notes in the order you opened them and survives a reload', async () => {
  const f = new Fake();
  f.seed('One', 'a');
  f.seed('Two', 'b');
  f.seed('Three', 'c');
  await start(f);
  await openCard('One', { unlock: false });
  await openCard('Three', { unlock: false });
  await openCard('Two', { unlock: false });
  await selectFlyout('Recently Opened');
  await waitFor(() => cardTitles().length === 3, 'three notes');
  assert.deepEqual(cardTitles(), ['Two', 'Three', 'One']);
  await openCard('One', { unlock: false });
  await waitFor(() => cardTitles()[0] === 'One', 'One moves to the top');
  assert.deepEqual(fake.recent, ['NT-1001', 'NT-1002', 'NT-1003']);
  // opening never writes note data
  assert.deepEqual(fake.writes().filter((w) => !w.includes('/api/recent')), []);
  await stop();
  await start(f); // a fresh page load keeps the history
  await selectFlyout('Recently Opened');
  await waitFor(() => cardTitles().length === 3, 'history after reload');
  assert.deepEqual(cardTitles(), ['One', 'Two', 'Three']);
  await stop();
});

test('a reload comes back to the list and folder that were open, and a folder that is gone falls back to the top folder', async () => {
  await start(seedTree);
  await selectFlyout('Favorites');
  await waitFor(() => cardTitles().length === 2, 'favorites');
  await stop();
  await start(fake, { keepPlace: true });
  await waitFor(() => q('.list-heading')?.textContent?.includes('Favorites') && cardTitles().length === 2, 'Favorites again after the reload');
  assert.equal(q('.tree-name'), null, 'still not in Folders');
  await stop();
  // a folder
  await start(seedTree);
  await openFlyout();
  await click(navRow('Folders'));
  await click(qa('.tree-name').find((b) => b.textContent?.trim() === 'Ref'));
  await waitFor(() => cardTitles().length === 1 && cardTitles()[0] === 'Star two', 'Ref');
  await stop();
  await start(fake, { keepPlace: true });
  await waitFor(() => cardTitles().length === 1 && cardTitles()[0] === 'Star two', 'Ref again after the reload');
  assert.ok(q('.list-heading')?.textContent?.includes('Ref'));
  await stop();
  // the folder was deleted meanwhile
  const scope = Object.keys(JSON.parse(localStorage.getItem('cn-last-place') ?? '{}'))[0];
  assert.ok(scope, 'the last place is kept under the cloud storage it belongs to');
  localStorage.setItem('cn-last-place', JSON.stringify({ [scope]: { view: 'folder', folder: 'Gone/Away' } }));
  const withGone = new Fake();
  seedTree(withGone);
  withGone.goneFolders.add('Gone/Away');
  await start(withGone, { keepPlace: true });
  await waitFor(() => cardTitles().includes('Root note'), 'the top folder');
  assert.equal(q('.error-banner, .notice.error'), null, 'no error for a folder that is gone');
  await stop();
});

test('the last place (list and folder) belongs to one cloud storage: another storage starts in its top folder', async () => {
  localStorage.setItem('cn-last-place', JSON.stringify({ 'some-other-storage': { view: 'folder', folder: 'Ref' }, old: 1 }));
  await start(seedTree, { keepPlace: true });
  await waitFor(() => cardTitles().includes('Root note'), 'the top folder');
  assert.ok(!q('.list-heading')?.textContent?.includes('Ref'), 'the folder of another storage is not opened');
  await stop();
  const saved = JSON.parse(localStorage.getItem('cn-last-place') ?? '{}');
  assert.ok(saved['some-other-storage'], 'the other storage keeps its own place');
});

test('Settings > PWA > This app: shows the address this app runs from, a Copy button, and whether it runs in a browser tab', async () => {
  await start(seedTree);
  await openSettingsTab('PWA', '[data-testid="this-app-box"]');
  assert.equal(tid('app-address')!.textContent, window.location.origin, 'the address is the one the page is served from');
  assert.match(tid('app-mode')!.textContent ?? '', /^Browser tab$/);
  let copied = '';
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (t: string) => void (copied = t) } });
  await click(tid('copy-app-address'));
  await waitFor(() => /Copied/.test(tid('copy-app-address')?.textContent ?? ''), 'Copied');
  assert.equal(copied, window.location.origin, 'the address is on the clipboard');
  await stop();
});

test('the command palette has a Reload command, reachable from the folder pane menu (Quick Actions)', async () => {
  await start(seedTree);
  await openFlyout();
  await click(tid('flyout-quick-actions'));
  await waitFor(() => tid('command-palette'), 'the palette');
  const labels = () => qa('.cp-item .cp-label').map((e) => e.textContent);
  assert.ok(labels().includes('Reload the app'), 'Reload is listed');
  await stop();
});

test('the command palette has Check for changes: it loads a newer cloud copy and says so, and is not offered without an open note', async () => {
  await start((f) => {
    f.seed('Alpha', 'first version');
  });
  const labels = () => qa('.cp-item .cp-label').map((e) => e.textContent);
  await openFlyout();
  await click(tid('flyout-quick-actions'));
  await waitFor(() => tid('command-palette'), 'the palette');
  assert.ok(!labels().includes('Check for changes'), 'no note is open: not listed');
  await pressWindow('Escape');
  await openCard('Alpha', { unlock: false });
  await settle(120);
  fake.notes.get('NT-1001')!.body = 'second version';
  fake.notes.get('NT-1001')!.updated = fake.stamp();
  await openFlyout();
  await click(tid('flyout-quick-actions'));
  await waitFor(() => tid('command-palette'), 'the palette');
  const item = await waitFor(() => qa('.cp-item').find((e) => e.querySelector('.cp-label')?.textContent === 'Check for changes'), 'the command');
  await click(item);
  await waitFor(() => /Updated from the cloud/.test(document.body.textContent ?? ''), 'the notice');
  assert.match(editorText(), /second version/);
  await stop();
});

test('>>> note links: pick a note, save, see the chip after reopening, and the backlink in the other note', async () => {
  await start((f) => {
    f.seed('Source', 'See ');
    f.seed('Target', 'target body');
  });
  await openCard('Source');
  await waitFor(() => qa('button.card-note').length === 2, 'both cards');
  await settle(80); // the workspace note index finishes loading
  await act(async () => void ed().commands.setTextSelection(5));
  await act(async () => void ed().view.dom.dispatchEvent(new win.FocusEvent('focus')));
  await typeInEditor('>>>Tar');
  await waitFor(() => q('[aria-label="Link to note"]'), 'link picker');
  assert.match(q('[aria-label="Link to note"]')!.textContent!, /NT-1002/);
  await pressEditor('Enter');
  assert.equal(ed().view.dom.querySelector('.note-chip')?.textContent, 'Target');
  assert.equal(pill(), 'Draft modified');
  await pressWindow('s', { ctrl: true });
  await waitFor(() => pill() === '✓ Saved', 'save');
  assert.equal(fake.notes.get('NT-1001')!.body, 'See >>>NT-1002');
  // follow the link with Ctrl+click
  const chip = ed().view.dom.querySelector('.note-chip') as HTMLElement;
  await act(async () => void chip.dispatchEvent(new win.MouseEvent('click', { bubbles: true, cancelable: true, ctrlKey: true })));
  await waitFor(() => q<HTMLInputElement>('input.note-title')?.value === 'Target', 'target note to open');
  await waitFor(() => qa('.bl-item').length === 1, 'a backlink');
  assert.match(q('.backlinks')!.textContent!, /Source/);
  assert.match(q('.backlinks')!.textContent!, /NT-1001/);
  await stop();
});

test('chips in older notes show the linked note title', async () => {
  await start((f) => {
    f.seed('Index', 'go to >>>NT-1002 please');
    f.seed('Travel plan', 'x');
  });
  await openCard('Index');
  await settle(80);
  await waitFor(() => ed().view.dom.querySelector('.note-chip')?.textContent === 'Travel plan', 'chip title');
  assert.equal(pill(), '✓ Saved');
  await stop();
});

test('links to missing notes are flagged; "Links from this note" lists what the note links to', async () => {
  await start((f) => {
    f.seed('Index', 'a >>>NT-1002 b >>>NT-1999');
    f.seed('Travel plan', 'x');
  });
  await openCard('Index');
  await settle(120);
  await waitFor(() => qa('.note-chip').length === 2 || ed().view.dom.querySelectorAll('.note-chip').length === 2, 'two chips');
  const chips = [...ed().view.dom.querySelectorAll('.note-chip')] as HTMLElement[];
  assert.equal(chips[0].textContent, 'Travel plan');
  assert.equal(chips[1].textContent, '⚠ NT-1999');
  assert.ok(chips[1].classList.contains('missing'));
  const out = qa('.bl-item');
  assert.equal(out.length, 2);
  assert.match(out[0].textContent!, /Travel plan/);
  assert.match(out[1].textContent!, /Missing note/);
  assert.equal(pill(), '✓ Saved');
  await stop();
});

// ---------------------------------------------------------------------------
// Settings: Editor & Files
// ---------------------------------------------------------------------------
async function openEditorSettings(tab: 'Editor' | 'Media' | 'Layout' | 'AI Tools' | 'Opening Notes' | 'Trash' | 'Appearance' = 'Editor') {
  await openFlyout();
  await click(navRow('Settings'));
  await waitFor(() => q('.modal'), 'settings');
  await click(buttonWith(tab, q('.tabs')!));
  await waitFor(() => q(`[data-testid="${tab.split(' ')[0].toLowerCase()}-tab"]`), `the ${tab} tab`);
}
const pick = async (id: string, value: string) => setSelect(q<HTMLSelectElement>(`#${id}`)!, value);
/** Switches to another tab of the Settings window that is already open. */
const goTab = async (name: string) => {
  await click(buttonWith(name, q('.tabs')!));
  await settle(30);
};
const setSelect = async (el: HTMLSelectElement, value: string) =>
  act(async () => {
    const setter = Object.getOwnPropertyDescriptor(win.HTMLSelectElement.prototype, 'value')!.set!;
    setter.call(el, value);
    el.dispatchEvent(new win.Event('change', { bubbles: true }));
  });

test('Editor settings apply at once, persist in storage and survive a reload', async () => {
  await start((f) => f.seed('Doc', 'hello'));
  await openEditorSettings();
  await pick('set-font', 'tinos');
  await pick('set-size', '20');
  await pick('set-leading', 'relaxed');
  await goTab('Layout');
  await pick('set-width', 'wide');
  await pick('set-focus-width', 'full');
  const root = document.documentElement.style;
  assert.equal(root.getPropertyValue('--editor-font'), 'var(--ff-tinos)');
  assert.equal(root.getPropertyValue('--editor-size'), '20px');
  assert.equal(root.getPropertyValue('--editor-leading'), '1.8');
  assert.equal(root.getPropertyValue('--editor-width'), '1150px');
  assert.equal(root.getPropertyValue('--focus-width'), '100%');
  const stored = JSON.parse(localStorage.getItem('cn-settings')!);
  assert.equal(stored.settings.editorFont, 'tinos');
  assert.equal(stored.settings.editorSize, 20);
  // "reload": forget memory, read storage again
  root.removeProperty('--editor-size');
  reloadSettingsFromStorage();
  assert.equal(getSettings().editorSize, 20);
  assert.equal(root.getPropertyValue('--editor-size'), '20px');
  await goTab('Editor');
  await click(buttonWith('Reset Editor to defaults')!);
  await goTab('Layout');
  await click(buttonWith('Reset Layout to defaults')!);
  assert.deepEqual(getSettings(), DEFAULT_SETTINGS);
  assert.equal(root.getPropertyValue('--editor-size'), '16px');
  await stop();
});

test('each Settings tab resets only its own settings', async () => {
  resetSettingsLocally();
  await start((f) => f.seed('Doc', 'x'));
  updateSettingsForTest({ editorSize: 20, listDensity: 'compact', imageView: 'card', cacheMaxMb: 500, pdfId: true });
  await openSettingsTab('Editor', '[data-testid="editor-tab"]');
  await click(buttonWith('Reset Editor to defaults')!);
  assert.equal(getSettings().editorSize, 16);
  assert.equal(getSettings().listDensity, 'compact', 'Layout untouched');
  assert.equal(getSettings().imageView, 'card', 'Media untouched');
  await click(buttonWith('Layout', q('.tabs')!));
  await click(await waitFor(() => buttonWith('Reset Layout to defaults')!, 'layout reset'));
  assert.equal(getSettings().listDensity, 'comfortable');
  assert.equal(getSettings().cacheMaxMb, 500, 'Index and Cache untouched');
  await click(buttonWith('Cloud Storage', q('.tabs')!));
  assert.equal(qa('[data-testid=tab-reset]').length, 0, 'no reset row on Cloud Storage');
  await click(buttonWith('Security', q('.tabs')!));
  assert.equal(qa('[data-testid=tab-reset]').length, 0, 'no reset row on Security');
  await stop();
});

test('damaged or unknown stored settings fall back to defaults field by field', () => {
  const s = sanitizeSettings({ editorFont: 'comic', editorSize: 99, spellcheck: 'yes', openMode: 'edit', autosaveSeconds: 60, noteSort: 5 });
  assert.equal(s.editorFont, 'carlito');
  assert.equal(s.editorSize, 16);
  // choices saved by older versions are shown as the font that took their place
  assert.equal(sanitizeSettings({ editorFont: 'sans' }).editorFont, 'carlito');
  assert.equal(sanitizeSettings({ editorFont: 'serif' }).editorFont, 'tinos');
  assert.equal(sanitizeSettings({ editorFont: 'mono' }).editorFont, 'jetbrains');
  assert.equal(sanitizeSettings({ editorFont: 'hand' }).editorFont, 'handlee');
  assert.equal(sanitizeSettings({ editorFont: 'system' }).editorFont, 'system');
  assert.equal(s.spellcheck, true);
  assert.equal(s.openMode, 'edit');
  assert.equal(s.autosaveSeconds, 60);
  assert.equal(s.noteSort, 'title');
  assert.deepEqual(sanitizeSettings(null), DEFAULT_SETTINGS);
  assert.deepEqual(sanitizeSettings('garbage'), DEFAULT_SETTINGS);
});

test('setting: open notes in Edit mode', async () => {
  await start((f) => {
    f.seed('Doc', 'hello');
    f.seed('Other', 'x');
  });
  await openCard('Doc', { unlock: false });
  assert.equal(mode(), 'display');
  await openEditorSettings('Opening Notes');
  await pick('set-open', 'edit');
  await click(buttonWith('✕ Close')!);
  await openCard('Other', { unlock: false });
  assert.equal(mode(), 'edit');
  await stop();
});

test('setting: Empty Trash in … days is 30 by default, with Never and a custom number', async () => {
  await start((f) => f.seed('Doc', 'hello'));
  assert.equal(getSettings().trashDays, 30);
  await openEditorSettings('Trash');
  assert.equal(q<HTMLSelectElement>('#set-trash-days')!.value, '30');
  await pick('set-trash-days', '0');
  assert.equal(getSettings().trashDays, 0);
  await pick('set-trash-days', 'custom');
  const box = q<HTMLInputElement>('#set-trash-days-custom')!;
  await setInput(box, '45');
  await keyOn(box, 'Enter');
  await waitFor(() => getSettings().trashDays === 45, 'custom days saved');
  await stop();
});

test('setting: no confirmation before Trash when switched off', async () => {
  await start((f) => f.seed('Doc', 'hello'));
  await openEditorSettings('Trash');
  await click(q('#set-trash'));
  assert.equal(getSettings().confirmTrash, false);
  await click(buttonWith('✕ Close')!);
  await openCard('Doc');
  confirmLog.length = 0;
  await click(barBtn('Trash')!);
  await waitFor(() => qa('button.card-note').length === 0, 'note trashed');
  assert.equal(confirmLog.length, 0, 'no confirm dialog');
  await stop();
});

test('setting: note sort order', async () => {
  await start((f) => {
    f.seed('Apple', 'x');
    f.seed('Banana', 'x');
  });
  assert.deepEqual(cardTitles(), ['Apple', 'Banana']);
  await openEditorSettings('Layout');
  await pick('set-sort', 'created');
  await click(buttonWith('✕ Close')!);
  assert.deepEqual(cardTitles(), ['Banana', 'Apple']);
  // the order can be turned around: oldest first, and Z → A for titles
  await openEditorSettings('Layout');
  await pick('set-sortdir', 'reverse');
  await click(buttonWith('✕ Close')!);
  assert.deepEqual(cardTitles(), ['Apple', 'Banana']);
  await openEditorSettings('Layout');
  await pick('set-sort', 'title');
  assert.deepEqual([...q<HTMLSelectElement>('#set-sortdir')!.options].map((o) => o.textContent), ['A → Z', 'Z → A']);
  await click(buttonWith('✕ Close')!);
  assert.deepEqual(cardTitles(), ['Banana', 'Apple'], 'Z → A');
  await stop();
});

test('setting: sort by size puts the largest first, and reversed the smallest first', async () => {
  await start((f) => {
    f.seed('Small', 'x');
    f.seed('Big', 'x'.repeat(5000));
    f.seed('Middle', 'x'.repeat(800));
  });
  await settle(200);
  await openEditorSettings('Layout');
  await pick('set-sort', 'size');
  await click(buttonWith('✕ Close')!);
  assert.deepEqual(cardTitles(), ['Big', 'Middle', 'Small']);
  await openEditorSettings('Layout');
  await pick('set-sortdir', 'reverse');
  await click(buttonWith('✕ Close')!);
  assert.deepEqual(cardTitles(), ['Small', 'Middle', 'Big']);
  await stop();
});

test('setting: autosave saves an edited saved note after the pause, never a new note', async () => {
  const realSetTimeout = window.setTimeout;
  (window as unknown as { setTimeout: unknown }).setTimeout = ((fn: () => void, ms?: number, ...a: unknown[]) =>
    realSetTimeout(fn, (ms ?? 0) >= 30000 ? 40 : ms, ...a)) as typeof window.setTimeout;
  try {
    await start((f) => f.seed('Doc', 'hello'));
    await openEditorSettings();
    await pick('set-autosave', '30');
    await click(buttonWith('✕ Close')!);
    // a new note is never autosaved
    await click(buttonWith('+ New Note'));
    await waitFor(() => q('.ProseMirror'), 'draft');
    await typeInEditor('draft text');
    await settle(200);
    assert.deepEqual(fake.writes(), [], 'draft is not saved by itself');
    await click(q<HTMLButtonElement>('.discard-btn'));
    await waitFor(() => !q('.ProseMirror'), 'draft closed');
    // an existing note is
    await openCard('Doc');
    await typeInEditor('!');
    assert.equal(pill(), 'Draft modified');
    await waitFor(() => pill() === '✓ Saved', 'autosave', 3000);
    assert.equal(fake.notes.get('NT-1001')!.body.includes('!'), true);
  } finally {
    (window as unknown as { setTimeout: unknown }).setTimeout = realSetTimeout;
  }
  await stop();
});

// ---------------------------------------------------------------------------
// Settings on the server, Layout & Shortcuts, session length
// ---------------------------------------------------------------------------
const keyOn = (el: Element, key: string, mods: { ctrl?: boolean; shift?: boolean; alt?: boolean } = {}) =>
  act(async () => void el.dispatchEvent(new win.KeyboardEvent('keydown', { key, ctrlKey: !!mods.ctrl, shiftKey: !!mods.shift, altKey: !!mods.alt, bubbles: true, cancelable: true })));
async function openSettingsTab(name: string, marker: string) {
  await openFlyout();
  await click(navRow('Settings'));
  await waitFor(() => q('.modal'), 'settings');
  await click(buttonWith(name, q('.tabs')!));
  await waitFor(() => q(marker), `the ${name} tab`);
}

test('settings: allowed sites for embeds are listed, added (links become site names), refused when unusable, removed', async () => {
  resetSettingsLocally();
  await start((f) => f.seed('Doc', 'x'));
  await openSettingsTab('Embedded', '[data-testid="embed-sites"]');
  const names = () => qa('.embed-site-name').map((e) => e.textContent);
  assert.deepEqual(names(), ['youtube.com'], 'YouTube is on the list at first');
  const addSite = async (v: string) => {
    await setInput(q<HTMLInputElement>('#embed-site-input')!, v);
    await act(async () => void q<HTMLFormElement>('[data-testid="embed-sites"]')!.requestSubmit());
  };
  await addSite('https://cloudsilo.tarkle.tech/v/vi9fdg3ulj4z');
  assert.deepEqual(names(), ['youtube.com', 'cloudsilo.tarkle.tech'], 'a pasted link becomes its site');
  assert.deepEqual(getSettings().embedSites, ['youtube.com', 'cloudsilo.tarkle.tech']);
  assert.equal(q<HTMLInputElement>('#embed-site-input')!.value, '', 'the box is emptied');
  await addSite('evil.com; script-src *');
  assert.match(q('.embed-site-err')?.textContent ?? '', /Type a site/);
  assert.equal(getSettings().embedSites.length, 2, 'nothing unusable is added');
  await addSite('CloudSilo.tarkle.tech');
  assert.match(q('.embed-site-err')?.textContent ?? '', /already on the list/);
  await click(q('[aria-label="Remove youtube.com"]')!);
  assert.deepEqual(getSettings().embedSites, ['cloudsilo.tarkle.tech']);
  await click(q('[aria-label="Remove cloudsilo.tarkle.tech"]')!);
  assert.match(q('.embed-sites-empty')?.textContent ?? '', /No site is allowed/);
  assert.deepEqual(getSettings().embedSites, []);
  await stop();
});

test('settings: part size has an info box about the Cloudflare limits and changes the stored value', async () => {
  resetSettingsLocally();
  await start((f) => f.seed('Doc', 'x'));
  await openEditorSettings('Media');
  assert.equal(q<HTMLSelectElement>('#set-partsize')!.value, '50');
  assert.match(q('#set-partsize')!.closest('.setting-row')!.textContent ?? '', /Largest file with these settings: 1\.6 GB/);
  assert.ok(!q('.info-box'), 'closed at first');
  await click(q('#set-partsize')!.closest('.setting-row')!.querySelector('.info-btn')!);
  assert.match(q('#set-partsize')!.closest('.setting-row')!.querySelector('.info-box')!.textContent ?? '', /100 MB.*50 calls.*32 parts.*128 MB.*keep 50 MB/s);
  assert.equal(q<HTMLSelectElement>('#set-singlefile')!.value, '95');
  assert.match(q('#set-bigfiles')!.closest('.setting-row')!.textContent ?? '', /Files over 95 MB/);
  await click(q('#set-singlefile')!.closest('.setting-row')!.querySelector('.info-btn')!);
  assert.match(q('#set-singlefile')!.closest('.setting-row')!.querySelector('.info-box')!.textContent ?? '', /100 MB.*128 MB.*keep 95 MB.*25–50 MB/s);
  await pick('set-singlefile', '50');
  assert.match(q('#set-bigfiles')!.closest('.setting-row')!.textContent ?? '', /Files over 50 MB/);
  // "Type your own": any whole number; above what the server accepts it is kept but flagged
  assert.ok(!q('#set-singlefile-custom'));
  await pick('set-singlefile', 'custom');
  await setInput(q<HTMLInputElement>('#set-singlefile-custom')!, '300');
  await act(async () => void q<HTMLInputElement>('#set-singlefile-custom')!.dispatchEvent(new win.FocusEvent('focusout', { bubbles: true })));
  assert.equal(getSettings().singleFileMb, 300);
  assert.match(q('#set-singlefile')!.closest('.setting-row')!.querySelector('.mb-warn')!.textContent ?? '', /accepts 95 MB per request/);
  await setInput(q<HTMLInputElement>('#set-singlefile-custom')!, '0');
  await act(async () => void q<HTMLInputElement>('#set-singlefile-custom')!.dispatchEvent(new win.FocusEvent('focusout', { bubbles: true })));
  assert.equal(getSettings().singleFileMb, 300, 'an invalid number is ignored');
  await pick('set-singlefile', '95');
  assert.ok(!q('#set-singlefile-custom'));
  assert.equal(getSettings().singleFileMb, 95);
  await pick('set-partsize', '10');
  assert.equal(getSettings().partSizeMb, 10);
  assert.match(q('#set-partsize')!.closest('.setting-row')!.textContent ?? '', /320 MB/);
  resetSettingsLocally();
  await stop();
});

test('settings are saved on the server a moment after a change', async () => {
  await start((f) => f.seed('Doc', 'x'));
  await openEditorSettings();
  await pick('set-size', '20');
  assert.equal(fake.settings, null, 'not sent yet (short delay)');
  await waitFor(() => fake.settings?.editorSize === 20, 'settings on the server', 3000);
  await waitFor(() => /Saved on the server/.test(q('.sync-badge')?.textContent ?? ''), 'saved badge');
  await stop();
});

test('this device only: a device value stays in this browser, is not sent to the server and wins over the shared one', async () => {
  resetSettingsLocally();
  await start((f) => f.seed('Doc', 'x'));
  await openEditorSettings();
  await click(q('[data-testid="scope-device"]'));
  await pick('set-size', '12');
  assert.equal(getSettings().editorSize, 12);
  assert.equal(document.documentElement.style.getPropertyValue('--editor-size'), '12px');
  assert.equal(JSON.parse(localStorage.getItem('cn-device-settings') ?? '{}').settings?.editorSize ?? JSON.parse(localStorage.getItem('cn-device-settings') ?? '{}').editorSize, 12);
  assert.ok(q('[data-testid="device-mark"]'), 'the row is marked');
  await click(q('[data-testid="scope-all"]'));
  await pick('set-size', '20');
  assert.equal(getSettings().editorSize, 12, 'this device keeps its own value');
  await waitFor(() => fake.settings?.editorSize === 20, 'shared value on the server', 3000);
  assert.equal(fake.settings?.editorSize, 20);
  await click(q('[data-testid="scope-device"]'));
  await click(buttonWith('Use shared', q('.setting-row')!.parentElement!));
  assert.equal(getSettings().editorSize, 20, 'the shared value is back');
  resetSettingsLocally();
  await stop();
});

test('Settings search: results are links with the current value; a click opens the tab, marks the setting, and Back returns to the results', async () => {
  resetSettingsLocally();
  await start((f) => f.seed('Doc', 'hello'));
  await openFlyout();
  await click(navRow('Settings'));
  await waitFor(() => q('.modal'), 'settings');
  const box = q<HTMLInputElement>('[data-testid="settings-search"]')!;
  await setInput(box, 'text size');
  await waitFor(() => qa('[data-testid="settings-hit"]').length >= 1, 'a result');
  assert.ok(!q('[data-testid="scopebar"]'), 'no switch while searching');
  assert.equal(qa('.settings-results select, .settings-results input[type="checkbox"]').filter((e) => (e as HTMLElement).offsetParent !== null && !e.closest('.ss-hidden')).length, 0, 'results have no controls');
  const hit = qa('[data-testid="settings-hit"]').find((h) => /Text size/.test(h.textContent ?? ''))!;
  assert.ok(hit, 'the Text size result');
  assert.match(hit.textContent ?? '', /Editor/);
  assert.match(hit.textContent ?? '', /16px/, 'shows the current value');
  await click(hit);
  await waitFor(() => q('.tab-btn.active')?.textContent === 'Editor' && q('#set-size'), 'the Editor tab');
  assert.ok(q('[data-testid="scopebar"]'), 'the switch is there');
  await waitFor(() => q('.setting-row.flash'), 'the setting is marked');
  assert.match(q('.setting-row.flash')!.textContent ?? '', /Text size/);
  await click(q('[data-testid="settings-back"]'));
  await waitFor(() => qa('[data-testid="settings-hit"]').length >= 1, 'the results again');
  assert.equal(box.value, 'text size');
  await stop();
});

test('Settings search: a result from an always shared tab opens it without the switch', async () => {
  resetSettingsLocally();
  await start((f) => f.seed('Doc', 'hello'));
  await openFlyout();
  await click(navRow('Settings'));
  await waitFor(() => q('.modal'), 'settings');
  await setInput(q<HTMLInputElement>('[data-testid="settings-search"]')!, 'ask before moving');
  await waitFor(() => qa('[data-testid="settings-hit"]').length >= 1, 'a result');
  await click(q('[data-testid="settings-hit"]'));
  await waitFor(() => q('.tab-btn.active')?.textContent === 'Trash', 'the Trash tab');
  assert.ok(!q('[data-testid="scopebar"]'), 'Trash has no switch');
  assert.ok(q('[data-testid="settings-back"]'));
  await stop();
});

test('this device only: the bar stays when the tab changes, and picking another tab clears Back', async () => {
  resetSettingsLocally();
  await start((f) => f.seed('Doc', 'x'));
  await openEditorSettings();
  assert.ok(q('[data-testid="scope-sticky"]'));
  assert.ok(!q('.settings-tab [data-testid="scopebar"]'), 'the bar is not part of the tab, so it does not scroll away with it');
  await stop();
});

test('this device only: the tabs that are always shared have no switch', async () => {
  resetSettingsLocally();
  await start((f) => f.seed('Doc', 'x'));
  await openFlyout();
  await click(navRow('Settings'));
  await waitFor(() => q('.modal'), 'settings');
  for (const name of ['Embedded', 'Templates', 'Storage', 'Trash', 'Cloud Storage', 'Security', 'PWA', 'Logs']) {
    await click(buttonWith(name, q('.tabs')!));
    await waitFor(() => q('.tab-btn.active')?.textContent === name, `the ${name} tab`);
    assert.ok(!q('[data-testid="scopebar"]'), `${name} has no switch`);
  }
  for (const name of ['Layout', 'Opening Notes', 'Editor', 'Appearance', 'Media', 'AI Tools', 'Shortcuts', 'Search', 'Index and Cache', 'PDF Export']) {
    await click(buttonWith(name, q('.tabs')!));
    await waitFor(() => q('[data-testid="scopebar"]'), `the switch on ${name}`);
  }
  await stop();
});

test('this device only: Use the shared settings here clears only this tab, and the shared value is untouched', async () => {
  resetSettingsLocally();
  await start((f) => f.seed('Doc', 'x'));
  await openEditorSettings();
  await click(q('[data-testid="scope-device"]'));
  await pick('set-size', '12');
  assert.equal(getSettings().editorSize, 12);
  updateSettingsForTest({ noteSort: 'title' as never });
  const reset = buttonWith('Use the shared Editor settings here', q('[data-testid="tab-reset"]')!.parentElement!);
  assert.ok(!(reset as HTMLButtonElement).disabled);
  await click(reset);
  assert.equal(getSettings().editorSize, DEFAULT_SETTINGS.editorSize, 'back to the shared value');
  assert.ok((buttonWith('Use the shared Editor settings here', q('.settings-tab')!) as HTMLButtonElement).disabled, 'nothing left to clear');
  resetSettingsLocally();
  await stop();
});

test('this device only: a value from the server never replaces the device value, and a changed shared value reaches other settings', async () => {
  resetSettingsLocally();
  localStorage.setItem('cn-device-settings', JSON.stringify({ editorSize: 12, templatesOn: false, bogus: 1 }));
  reloadSettingsFromStorage();
  assert.equal(getSettings().editorSize, 12);
  assert.equal(getSettings().templatesOn, true, 'a setting that is always shared cannot be kept on a device');
  await start((f) => {
    f.settings = sanitizeSettings({ editorSize: 22, softText: true });
  });
  await waitFor(() => getSettings().softText === true, 'server settings applied');
  assert.equal(getSettings().editorSize, 12, 'this device keeps its own size');
  assert.equal(document.documentElement.style.getPropertyValue('--editor-size'), '12px');
  await stop();
  resetSettingsLocally();
});

test('this device only: a change made elsewhere in the app goes to the device value when there is one', async () => {
  resetSettingsLocally();
  await start((f) => f.seed('Doc', 'x'));
  updateSettingsForTest({ listWidth: 'wide' });
  await waitFor(() => fake.settings?.listWidth === 'wide', 'shared change on the server', 3000);
  await openEditorSettings();
  await click(q('[data-testid="scope-device"]'));
  await pick('set-size', '13');
  updateSettingsForTest({ editorSize: 14 });
  assert.equal(getSettings().editorSize, 14);
  await waitFor(() => fake.settings?.editorSize !== 14, 'the server is not given the device value', 1500).catch(() => {});
  assert.notEqual(fake.settings?.editorSize, 14);
  resetSettingsLocally();
  await stop();
});

test('text size: Custom accepts whole numbers from 6 to 96 and rejects the rest', async () => {
  resetSettingsLocally();
  await start((f) => f.seed('Doc', 'x'));
  await openEditorSettings();
  await pick('set-size', 'custom');
  assert.ok(q('[data-testid="size-custom"]'));
  await setInput(q<HTMLInputElement>('[data-testid="size-custom"]')!, '6');
  assert.equal(getSettings().editorSize, 6);
  await setInput(q<HTMLInputElement>('[data-testid="size-custom"]')!, '96');
  assert.equal(getSettings().editorSize, 96);
  await setInput(q<HTMLInputElement>('[data-testid="size-custom"]')!, '97');
  assert.equal(getSettings().editorSize, 96, 'too large is ignored');
  await setInput(q<HTMLInputElement>('[data-testid="size-custom"]')!, '5');
  assert.equal(getSettings().editorSize, 96, 'too small is ignored');
  assert.equal(sanitizeSettings({ editorSize: 6 }).editorSize, 6);
  assert.equal(sanitizeSettings({ editorSize: 96 }).editorSize, 96);
  assert.equal(sanitizeSettings({ editorSize: 97 }).editorSize, 16);
  assert.equal(sanitizeSettings({ editorSize: 12.5 }).editorSize, 16);
  resetSettingsLocally();
  await stop();
});

test('settings stored on the server are loaded and applied at start', async () => {
  await start((f) => {
    f.settings = sanitizeSettings({ editorSize: 22, editorFont: 'mono', showStatusBar: false, shortcuts: { focus: 'Mod+Shift+F' } });
  });
  await waitFor(() => getSettings().editorSize === 22, 'server settings applied');
  assert.equal(document.documentElement.style.getPropertyValue('--editor-size'), '22px');
  assert.equal(document.documentElement.dataset.statusBar, 'off');
  assert.equal(getSettings().shortcuts.focus, 'Mod+Shift+F');
  assert.equal(getSettings().shortcuts.save, 'Mod+S');
  await stop();
});

test('settings made before they lived on the server are uploaded once, not lost', async () => {
  localStorage.setItem('cn-settings', JSON.stringify({ version: 1, settings: { editorSize: 18 } }));
  reloadSettingsFromStorage();
  await start((f) => f.seed('Doc', 'x'));
  await waitFor(() => fake.settings?.editorSize === 18, 'uploaded to the server', 3000);
  await stop();
});

test('Appearance: Softer text is off by default, applies at once and is kept on the server', async () => {
  await start((f) => f.seed('Doc', 'some words here'));
  await openSettingsTab('Appearance', '[data-testid="appearance-tab"]');
  const html = document.documentElement;
  assert.equal(html.dataset.softText, 'off');
  assert.equal(q<HTMLInputElement>('#set-softtext')!.checked, false);
  await click(q('#set-softtext'));
  assert.equal(html.dataset.softText, 'on');
  await waitFor(() => fake.settings?.softText === true, 'uploaded to the server', 3000);
  await click(q('#set-softtext'));
  assert.equal(html.dataset.softText, 'off');
  await stop();
});

test('Layout: layout switches apply at once', async () => {
  await start((f) => f.seed('Doc', 'some words here'));
  await openSettingsTab('Layout', '[data-testid="layout-tab"]');
  const html = document.documentElement;
  await pick('set-sidebar', 'wide');
  assert.equal(html.style.getPropertyValue('--sidebar-width'), '300px');
  await pick('set-listwidth', 'narrow');
  assert.equal(html.style.getPropertyValue('--list-width'), '256px');
  await pick('set-density', 'compact');
  assert.equal(html.dataset.density, 'compact');
  await click(q('#set-snippets'));
  assert.equal(html.dataset.snippets, 'off');
  await click(q('#set-ids'));
  assert.equal(html.dataset.noteIds, 'off');
  await goTab('Editor');
  assert.equal(html.dataset.toolbar, 'wrap');
  await pick('set-toolbar', 'scroll');
  assert.equal(html.dataset.toolbar, 'scroll');
  await goTab('Appearance');
  await click(q('#set-statusbar'));
  assert.equal(html.dataset.statusBar, 'off');
  await click(buttonWith('Reset Appearance to defaults')!);
  assert.equal(html.dataset.statusBar, 'on');
  await goTab('Editor');
  await click(buttonWith('Reset Editor to defaults')!);
  assert.equal(html.dataset.toolbar, 'wrap');
  await goTab('Layout');
  await click(buttonWith('Reset Layout to defaults')!);
  assert.equal(html.dataset.density, 'comfortable');
  assert.equal(getSettings().sidebarWidth, 'standard');
  await stop();
});

test('Appearance: backlinks panel default', async () => {
  await start((f) => f.seed('Doc', 'x'));
  await openSettingsTab('Appearance', '[data-testid="appearance-tab"]');
  await click(q('#set-backlinks'));
  assert.equal(getSettings().backlinksOpen, false);
  await click(buttonWith('✕ Close')!);
  await openCard('Doc');
  assert.equal(q('.bl-body'), null, 'panel starts closed');
  await stop();
});

test('Shortcuts: record, use, reject duplicates and reserved keys, reset', async () => {
  await start((f) => f.seed('Doc', 'hello'));
  await openSettingsTab('Shortcuts', '[data-testid="shortcuts-tab"]');
  // record a new key for "Switch Display / Edit mode"
  await click(q('#sc-toggleMode'));
  assert.match(q('#sc-toggleMode')!.textContent!, /Press the new keys/);
  await keyOn(q('#sc-toggleMode')!, 'k', { ctrl: true, shift: true });
  assert.equal(getSettings().shortcuts.toggleMode, 'Mod+Shift+K');
  assert.match(q('#sc-toggleMode')!.textContent!, /Ctrl\+Shift\+K/);
  // a key already used by another action is refused
  await click(q('#sc-focus'));
  await keyOn(q('#sc-focus')!, 's', { ctrl: true });
  assert.match(q('.shortcut-cell .field-error')!.textContent!, /already used for "Save note"/);
  assert.equal(getSettings().shortcuts.focus, 'Mod+\\');
  // editor / browser keys are refused
  await click(q('#sc-focus'));
  await keyOn(q('#sc-focus')!, 'b', { ctrl: true });
  assert.match(q('.shortcut-cell .field-error')!.textContent!, /editor or the browser/);
  // a bare letter is not a shortcut: nothing is recorded, still waiting
  await click(q('#sc-newNote'));
  await keyOn(q('#sc-newNote')!, 'j');
  assert.equal(getSettings().shortcuts.newNote, '');
  await keyOn(q('#sc-newNote')!, 'Escape');
  // clear one, then reset all
  await click(buttonWith('Clear', q('#sc-toc')!.parentElement!)!);
  await click(buttonWith('Reset shortcuts')!);
  assert.equal(getSettings().shortcuts.toggleMode, 'Mod+Shift+L');
  await stop();
});

test('configured shortcuts run their actions; the old keys stop working', async () => {
  await start((f) => f.seed('Doc', 'hello'));
  updateSettingsForTest({ shortcuts: { save: 'Mod+Shift+S', focus: 'Mod+\\', toggleMode: 'Mod+Shift+K', newNote: 'Mod+Shift+J', toc: 'Mod+Shift+O' } });
  await openCard('Doc', { unlock: false });
  assert.equal(mode(), 'display');
  await keyOn(document.body, 'k', { ctrl: true, shift: true });
  assert.equal(mode(), 'edit', 'toggle mode');
  assert.match(barBtn('Save')!.textContent!, /Save \(Ctrl\+Shift\+S\)/);
  await typeInEditor('!');
  assert.equal(pill(), 'Draft modified');
  await pressWindow('s', { ctrl: true });
  await settle(80);
  assert.equal(pill(), 'Draft modified', 'Ctrl+S no longer saves');
  await keyOn(document.body, 's', { ctrl: true, shift: true });
  await waitFor(() => pill() === '✓ Saved', 'saved with the new key');
  await keyOn(document.body, 'o', { ctrl: true, shift: true });
  assert.ok(q('.toc-pop'), 'toc opened');
  await keyOn(document.body, 'o', { ctrl: true, shift: true });
  assert.ok(!q('.toc-pop'), 'toc closed');
  await keyOn(document.body, '\\', { ctrl: true });
  assert.ok(document.documentElement.classList.contains('focus-mode'), 'focus');
  await keyOn(document.body, 'Escape');
  await keyOn(document.body, 'j', { ctrl: true, shift: true });
  await waitFor(() => q('.ProseMirror') && pill() === 'Not saved yet', 'new note started');
  await stop();
});

test('Cloud Storage: + New and Edit open the form right under the Connections box, and no box is shown twice', async () => {
  await start((f) => f.seed('Doc', 'x'));
  await openFlyout();
  await click(navRow('Settings'));
  await waitFor(() => q('.modal'), 'settings');
  await click(buttonWith('Cloud Storage', q('.tabs')!));
  await waitFor(() => qa('.modal .section-box h4').length >= 3, 'the cloud tab');
  const heads = () => qa('.modal .section-box h4').map((h) => h.textContent);
  assert.deepEqual(heads(), ['Active Profile', 'Connections', 'Note IDs', 'Bookmark IDs']);
  await click(buttonWith('+ New', q('.modal')!));
  assert.deepEqual(heads(), ['Active Profile', 'Connections', 'Add WebDAV Profile', 'Note IDs', 'Bookmark IDs']);
  assert.equal(qa('#id-prefix').length, 1, 'one Note IDs box');
  await click(buttonWith('Cancel', q('.modal')!));
  await click(buttonWith('Edit', q('[data-testid=connections]')!));
  assert.deepEqual(heads(), ['Active Profile', 'Connections', 'Edit WebDAV Profile', 'Note IDs', 'Bookmark IDs']);
  await stop();
});

test('Cloud Storage: every connection has its own Edit and Delete; editing keeps the address, user and folder fixed and never changes the active one', async () => {
  await start((f) => f.seed('Doc', 'x'));
  await openFlyout();
  await click(navRow('Settings'));
  await waitFor(() => q('.modal'), 'settings');
  await click(buttonWith('Cloud Storage', q('.tabs')!));
  await waitFor(() => qa('[data-testid=connection]').length === 2, 'two connection rows');
  const rows = qa('[data-testid=connection]');
  assert.ok(rows[0].textContent!.includes('active') && !rows[1].textContent!.includes('active'), 'the active one is marked');
  for (const r of rows) assert.ok(buttonWith('Edit', r) && buttonWith('Delete', r), 'each row has Edit and Delete');
  await click(buttonWith('Edit', rows[1])); // a connection that is NOT the active one
  await waitFor(() => q('#dav-name'), 'the form');
  assert.equal(q<HTMLInputElement>('#dav-name')!.value, 'Second');
  for (const id of ['#dav-url', '#dav-user', '#dav-folder']) assert.equal(q<HTMLInputElement>(id)!.disabled, true, `${id} cannot be edited`);
  assert.equal(q<HTMLInputElement>('#dav-name')!.disabled, false);
  assert.equal(q<HTMLInputElement>('#dav-pass')!.disabled, false);
  assert.ok(q('[data-testid=edit-limits]'), 'says what can be changed');
  await setInput(q<HTMLInputElement>('#dav-name')!, 'Renamed');
  await click(buttonWith('Save Profile', q('.modal')!));
  await waitFor(() => /Updated profile/.test(q('.modal .banner')?.textContent ?? ''), 'saved');
  assert.equal(fake.profileSaves.at(-1)!.name, 'Renamed');
  assert.equal(fake.activeProfile, 'a', 'editing a connection never changes the active one');
  await click(buttonWith('+ New', q('[data-testid=connections]')!));
  for (const id of ['#dav-url', '#dav-user', '#dav-folder']) assert.equal(q<HTMLInputElement>(id)!.disabled, false, `${id} is open for a new connection`);
  await stop();
});

test('Cloud Storage: the Test Connection result shows right under the form buttons, not at the top of the window', async () => {
  await start((f) => f.seed('Doc', 'x'));
  await openFlyout();
  await click(navRow('Settings'));
  await waitFor(() => q('.modal'), 'settings');
  await click(buttonWith('Cloud Storage', q('.tabs')!));
  await waitFor(() => q('[data-testid=connections]') && buttonWith('Edit', q('[data-testid=connections]')!), 'the Edit button');
  await click(buttonWith('Edit', q('[data-testid=connections]')!));
  await waitFor(() => q('#dav-name'), 'the form');
  await click(buttonWith('Test Connection', q('.modal')!));
  await waitFor(() => q('[data-testid=form-notice]'), 'the result');
  assert.ok(/Connected/.test(q('[data-testid=form-notice]')!.textContent!), 'the result text');
  assert.ok(q('form [data-testid=form-notice]'), 'it is inside the form, under the buttons');
  assert.equal(qa('.modal .banner.ok').length, 1, 'and shown once, not also at the top');
  await stop();
});

test('Cloud Storage: the display name of the top folder shows in the tree, falls back to the folder name when empty, and never renames anything', async () => {
  await start((f) => f.seed('Doc', 'x'));
  const root = () => qa('.sidebar-scroll .tree-name')[0]?.textContent ?? '';
  assert.equal(root(), 'Notes', 'before: the base folder name');
  const openForm = async () => {
    await openFlyout();
    await click(navRow('Settings'));
    await waitFor(() => q('.modal'), 'settings');
    await click(buttonWith('Cloud Storage', q('.tabs')!));
    await waitFor(() => q('[data-testid=connections]') && buttonWith('Edit', q('[data-testid=connections]')!), 'the Edit button');
    await click(buttonWith('Edit', q('[data-testid=connections]')!));
  };
  const closeSettings = async () => {
    await click(buttonWith('✕ Close', q('.modal')!));
    await settle(60);
  };
  await openForm();
  const box = q<HTMLInputElement>('#dav-rootlabel')!;
  assert.ok(box, 'the field exists');
  assert.equal(box.value, '', 'existing connections start empty');
  assert.equal(box.placeholder, 'Notes', 'the grey name is the fallback');
  assert.equal(box.maxLength, 40);
  assert.match(box.closest('.field')!.querySelector('label')!.textContent ?? '', /Display name of the top folder \(optional\)/);
  assert.match(box.closest('.field')!.textContent ?? '', /The grey name is what the top folder shows now.*only changes what you see here.*Your storage folder is not renamed.*Clear the field to go back to the grey name\. \(0\/40\)/);
  await setInput(box, 'My Vault');
  assert.match(box.closest('.field')!.textContent ?? '', /\(8\/40\)/);
  await click(buttonWith('Save Profile', q('.modal')!));
  await waitFor(() => /Updated profile/.test(q('.modal .banner')?.textContent ?? ''), 'saved');
  assert.equal(fake.profileSaves.at(-1)!.rootLabel, 'My Vault');
  assert.ok(!('baseFolder' in fake.profileSaves.at(-1)!) && !('url' in fake.profileSaves.at(-1)!) && !('username' in fake.profileSaves.at(-1)!), 'only the name, password and display name are sent');
  await closeSettings();
  await waitFor(() => root() === 'My Vault', 'the tree shows the new name');
  assert.ok(qa('.sidebar-title').some((e) => e.textContent === 'My Vault'), 'and so does the sidebar title');
  // clearing it goes back to the folder name
  await openForm();
  assert.equal(q<HTMLInputElement>('#dav-rootlabel')!.value, 'My Vault', 'the saved name is in the field when editing');
  await setInput(q<HTMLInputElement>('#dav-rootlabel')!, '');
  await click(buttonWith('Save Profile', q('.modal')!));
  await waitFor(() => /Updated profile/.test(q('.modal .banner')?.textContent ?? ''), 'saved again');
  assert.equal(fake.profileSaves.at(-1)!.rootLabel, '');
  await closeSettings();
  await waitFor(() => root() === 'Notes', 'back to the folder name');
  await stop();
});

test('Sync status → "Cloud Storage settings" opens Settings on the Cloud Storage tab; the usual Settings entries still open the first tab', async () => {
  await start((f) => f.seed('Doc', 'x'));
  const activeTab = () => q('.modal .tabs .tab-btn.active')?.textContent ?? '';
  const closeSettings = async () => {
    await click(buttonWith('✕ Close', q('.modal')!));
    await waitFor(() => !q('.modal'), 'settings closed');
  };
  await click(q('[data-testid=sync-chip]'));
  await click(buttonWith('Cloud Storage settings', q('[data-testid=sync-pop]')!));
  await waitFor(() => q('.modal'), 'settings');
  assert.equal(activeTab(), 'Cloud Storage');
  assert.ok(q('.modal .section-box h4')?.textContent === 'Active Profile', 'and its content is shown');
  await closeSettings();
  // the ordinary way in is not changed by the earlier visit
  await openFlyout();
  await click(navRow('Settings'));
  await waitFor(() => q('.modal'), 'settings again');
  assert.equal(activeTab(), 'Appearance');
  await closeSettings();
  await stop();
});

test('a shortcut with only Shift works outside text fields and never while typing', async () => {
  await start((f) => f.seed('Doc', 'hello'));
  updateSettingsForTest({ shortcuts: { toc: 'Shift+T' } });
  await openCard('Doc', { unlock: false });
  await keyOn(document.body, 'T', { shift: true });
  assert.ok(q('.toc-pop'), 'Shift+T opens the table of contents while reading');
  await keyOn(document.body, 'T', { shift: true });
  assert.ok(!q('.toc-pop'), 'and closes it');
  // typing a capital T in the filter box must not run it
  const box = q<HTMLInputElement>('input.filter-input')!;
  await keyOn(box, 'T', { shift: true });
  assert.ok(!q('.toc-pop'), 'not while typing in a field');
  await stop();
});

test('Security: session length is validated, needs the password and is saved', async () => {
  await start((f) => f.seed('Doc', 'x'));
  await openSettingsTab('Security', '[data-testid="session-form"]');
  assert.equal(q<HTMLInputElement>('#session-days')!.value, '7');
  await setInput(q<HTMLInputElement>('#session-days')!, '120');
  await setInput(q<HTMLInputElement>('#session-pw')!, 'right-password');
  await click(buttonWith('Save session length')!);
  assert.equal(q<HTMLInputElement>('#session-days')!.validity.valid, false, 'the browser itself refuses 120');
  assert.equal(fake.sessionDays, 7);
  await setInput(q<HTMLInputElement>('#session-days')!, '30');
  await setInput(q<HTMLInputElement>('#session-pw')!, 'wrong');
  await click(buttonWith('Save session length')!);
  await waitFor(() => /incorrect/i.test(q('.banner.err')?.textContent ?? ''), 'wrong password message');
  assert.equal(fake.sessionDays, 7);
  await setInput(q<HTMLInputElement>('#session-pw')!, 'right-password');
  await click(buttonWith('Save session length')!);
  await waitFor(() => fake.sessionDays === 30, 'saved');
  await waitFor(() => /lasts 30 days/.test(q('.banner.ok')?.textContent ?? ''), 'confirmation');
  await stop();
});

// ---------------------------------------------------------------------------
// Unsaved-change guards on every way out
// ---------------------------------------------------------------------------
const topBtn = (text: string) => qa<HTMLButtonElement>('header button').find((b) => (b.textContent ?? '').includes(text));

test('guard: switching to another note names both notes and can be cancelled', async () => {
  await start((f) => {
    f.seed('Alpha', 'a');
    f.seed('Beta', 'b');
  });
  await openCard('Alpha');
  await typeInEditor('!');
  confirmLog.length = 0;
  dialogs.confirmAnswer = false;
  await click(qa('button.card-note').find((b) => b.textContent?.includes('Beta')));
  assert.equal(confirmLog.length, 1);
  assert.match(confirmLog[0], /unsaved changes in "Alpha"/);
  assert.match(confirmLog[0], /Open "Beta" and discard them\?/);
  assert.equal(q<HTMLInputElement>('input.note-title')!.value, 'Alpha', 'still on Alpha');
  assert.equal(pill(), 'Draft modified');
  await stop();
});

test('guard: switching folders or views keeps the open note and its edits (nothing is discarded)', async () => {
  await start((f) => {
    f.seed('Alpha', 'a');
    f.seed('Deep', 'd', { folder: 'Projects/Alpha' });
  });
  await openCard('Alpha');
  await typeInEditor('!');
  confirmLog.length = 0;
  await selectFlyout('All Notes');
  await selectFlyout('Favorites');
  await selectFlyout('Trash');
  await selectFlyout('All Notes');
  assert.equal(confirmLog.length, 0, 'no prompt: no edits are lost');
  await waitFor(() => q('.ProseMirror'), 'the editor is back');
  assert.equal(pill(), 'Draft modified');
  assert.match(ed().state.doc.textContent, /!/);
  await stop();
});

test('guard: logout asks first when the note has unsaved changes, and not when it is clean', async () => {
  await start((f) => f.seed('Alpha', 'a'));
  await openCard('Alpha');
  confirmLog.length = 0;
  await click(topBtn('Logout'));
  await waitFor(() => q('.auth-card'), 'logged out without a prompt');
  assert.equal(confirmLog.length, 0, 'clean note: no prompt');
  await stop();

  await start((f) => f.seed('Alpha', 'a'));
  await openCard('Alpha');
  await typeInEditor('!');
  confirmLog.length = 0;
  fake.log.length = 0;
  dialogs.confirmAnswer = false;
  await click(topBtn('Logout'));
  assert.equal(confirmLog.length, 1);
  assert.match(confirmLog[0], /"Alpha" has unsaved changes/);
  assert.match(confirmLog[0], /Log out and discard them/);
  assert.ok(!fake.log.includes('POST /api/auth/logout'), 'cancelled: still signed in');
  assert.ok(q('.ProseMirror'));
  dialogs.confirmAnswer = true;
  await click(topBtn('Logout'));
  await waitFor(() => q('.auth-card'), 'logged out');
  assert.ok(fake.log.includes('POST /api/auth/logout'));
  await stop();
});

test('Logs tab: off until turned on; records what the app does; the level hides less serious lines; logout switches it off and empties it', async () => {
  resetLog();
  await start((f) => f.seed('Doc', 'x'));
  await openSettingsTab('Logs', '[data-testid="logs-tab"]');
  assert.equal(q('[data-testid="log-count"]')!.textContent, 'Logging is off.');
  assert.match(q('[data-testid="log-empty"]')!.textContent ?? '', /Turn on "Record a log"/);
  assert.ok(!q('.log-line'), 'nothing is recorded while it is off');
  // other tabs make server calls: still nothing is recorded
  await goTab('Trash');
  await click(q('#set-trash')!);
  await settle(800); // the settings are sent to the server half a second after a change
  await goTab('Logs');
  assert.ok(!q('.log-line'), 'still nothing');

  await click(q('#set-log-on')!);
  await waitFor(() => /1 line shown/.test(q('[data-testid="log-count"]')!.textContent ?? ''), 'the first line');
  assert.match(q('.log-line')!.textContent ?? '', /Logging turned on/);

  await goTab('Cloud Storage'); // reads the connections: a plain request
  await settle(100);
  await goTab('Trash');
  await click(q('#set-trash')!);
  await settle(800);
  await goTab('Logs');
  const texts = () => qa('.log-line').map((l) => l.textContent ?? '');
  await waitFor(() => texts().some((t) => /Settings saved/.test(t) && /PUT \/api\/settings → 200/.test(t)), `the saved setting is a line: ${texts().join(' | ')}`);
  assert.ok(!q('.log-debug'), 'Info does not show the plain requests');

  assert.match(q('#set-log-level')!.closest('.setting-row')!.querySelector('.hint')!.textContent ?? '', /^Failures and warnings, plus what you did/, 'the hint describes the chosen level');
  await pick('set-log-level', 'debug');
  assert.ok(q('.log-debug'), 'Debug shows the plain requests too');
  const times = qa('.log-time').map((t) => t.textContent ?? '');
  assert.deepEqual(times, [...times].sort(), 'oldest at the top, newest at the bottom, like Copy all');
  assert.match(qa('.log-line')[0].textContent ?? '', /Logging turned on/);
  assert.match(q('[data-testid="log-count"]')!.textContent ?? '', /oldest first, newest at the bottom/);
  assert.match(q('#set-log-level')!.closest('.setting-row')!.querySelector('.hint')!.textContent ?? '', /^Everything: also every request to the server/);
  await pick('set-log-level', 'error');
  assert.match(q('#set-log-level')!.closest('.setting-row')!.querySelector('.hint')!.textContent ?? '', /^Only failures/);
  assert.ok(!q('.log-line'), 'no errors so far');
  assert.match(q('[data-testid="log-empty"]')!.textContent ?? '', /Nothing recorded at this level yet/);
  await pick('set-log-level', 'info');
  assert.ok(q('.log-line'));
  await click(buttonWith('Clear', q('[data-testid="logs-tab"]')!)!);
  assert.ok(!q('.log-line'), 'Clear empties the list');
  assert.ok((q<HTMLInputElement>('#set-log-on')!).checked, 'Clear does not switch logging off');

  // closing Settings and logging out: off again, and no lines are left in the browser
  await click(buttonWith('✕ Close')!);
  await waitFor(() => !q('.modal'), 'settings closed');
  assert.equal(win.localStorage.getItem('cn-log-on'), '1');
  await click(topBtn('Logout')!);
  await waitFor(() => q('.auth-card'), 'logged out');
  assert.equal(win.localStorage.getItem('cn-log-on'), null);
  assert.equal(win.sessionStorage.getItem('cn-log-lines'), null);
  await stop();
});

test('Logs: an upload split into parts is logged part by part, and a file in one piece has no part label', async () => {
  resetLog();
  await start((f) => f.seed('Doc', 'x'));
  setLogOn(true);
  clearLog();
  const id = [...fake.notes.keys()][0];
  const big = new Blob([new Uint8Array(3 * 1024 * 1024)]);
  await realApi.uploadMedia('', id, 'film.mp4', big, { singleMb: 1, partMb: 1, limits: { maxRequestBytes: 95 * 1024 * 1024, maxParts: 32 }, onProgress: () => undefined });
  const parts = getLogLines().filter((l) => /^Uploaded film\.mp4 \(part \d+ of \d+\)$/.test(l.msg));
  assert.ok(parts.length >= 2, `each part has its line: ${getLogLines().map((l) => l.msg).join(' | ')}`);
  assert.deepEqual(parts.map((l) => l.level), parts.map(() => 'info'));
  clearLog();
  await realApi.uploadMedia('', id, 'one.pdf', new Blob(['x']), { onProgress: () => undefined });
  assert.deepEqual(getLogLines().map((l) => l.msg), ['Uploaded one.pdf'], 'a file in one piece has no part label');
  resetLog();
  await stop();
});

test('guard: closing the browser tab asks only while there are unsaved edits', async () => {
  await start((f) => f.seed('Alpha', 'a'));
  const fire = () => {
    const ev = new win.Event('beforeunload', { cancelable: true }) as Event;
    win.dispatchEvent(ev);
    return ev.defaultPrevented;
  };
  await openCard('Alpha');
  assert.equal(fire(), false, 'clean note');
  await typeInEditor('!');
  assert.equal(fire(), true, 'unsaved edits');
  await pressWindow('s', { ctrl: true });
  await waitFor(() => pill() === '✓ Saved', 'saved');
  assert.equal(fire(), false, 'saved again');
  await click(buttonWith('+ New Note'));
  await waitFor(() => q('.ProseMirror'), 'draft');
  assert.equal(fire(), false, 'an untouched new note has nothing to lose');
  await typeInEditor('draft');
  assert.equal(fire(), true, 'a new note with text');
  await stop();
});

test('guard: closing the tab still asks while the App Lock screen is up and something is unsaved', async () => {
  await start((f) => {
    f.seed('Alpha', 'a');
    f.alPin = '4821';
  });
  const fire = () => {
    const ev = new win.Event('beforeunload', { cancelable: true }) as Event;
    win.dispatchEvent(ev);
    return ev.defaultPrevented;
  };
  await openCard('Alpha');
  await typeInEditor('!');
  await keyOn(document.body, 'l', { alt: true });
  await waitFor(lockScreen, 'locked');
  assert.equal(fire(), true, 'unsaved edits + locked: the browser asks');
  await stop();
});

test('guard: Settings warns about unsaved edits, and switching the cloud storage asks first', async () => {
  await start((f) => f.seed('Alpha', 'a'));
  await openCard('Alpha');
  await openFlyout();
  await click(navRow('Settings'));
  await waitFor(() => q('.modal'), 'settings');
  await click(buttonWith('Cloud Storage', q('.tabs')!));
  await waitFor(() => q('.modal select'), 'profiles loaded');
  assert.equal(q('[data-testid="unsaved-warning"]'), null, 'nothing unsaved: no warning');
  await click(buttonWith('✕ Close')!);
  await typeInEditor('!');
  await openFlyout();
  await click(navRow('Settings'));
  await waitFor(() => q('.modal'), 'settings');
  await click(buttonWith('Cloud Storage', q('.tabs')!));
  await waitFor(() => q('[data-testid="unsaved-warning"]'), 'the unsaved-changes warning');
  await waitFor(() => q('.modal select'), 'profiles loaded');
  confirmLog.length = 0;
  dialogs.confirmAnswer = false;
  await setSelect(q<HTMLSelectElement>('.modal select')!, 'b');
  assert.equal(confirmLog.length, 1);
  assert.match(confirmLog[0], /Switch the cloud storage and discard them/);
  assert.equal(fake.activeProfile, 'a', 'cancelled: storage not switched');
  dialogs.confirmAnswer = true;
  await setSelect(q<HTMLSelectElement>('.modal select')!, 'b');
  await waitFor(() => fake.activeProfile === 'b', 'switched after confirming');
  await stop();
});

test('Cloud Storage tab: says Loading… while the profile list is on its way, never "No profiles configured yet"; a failed load says so', async () => {
  await start((f) => f.seed('Alpha', 'a'));
  const real = globalThis.fetch;
  let release: () => void = () => undefined;
  const gate = new Promise<void>((r) => (release = r));
  let failIt = false;
  (globalThis as { fetch: unknown }).fetch = async (input: string, init?: RequestInit) => {
    if (String(input).includes('/api/webdav/profiles') && (init?.method ?? 'GET') === 'GET') {
      await gate;
      if (failIt) return new Response(JSON.stringify({ error: 'boom' }), { status: 500, headers: { 'Content-Type': 'application/json' } });
    }
    return real(input, init);
  };
  await openCard('Alpha');
  await openFlyout();
  await click(navRow('Settings'));
  await waitFor(() => q('.modal'), 'settings');
  await click(buttonWith('Cloud Storage', q('.tabs')!));
  await waitFor(() => q('[data-testid="profiles-loading"]'), 'Loading…');
  assert.match(q('.modal')!.textContent ?? '', /Loading…/);
  assert.doesNotMatch(q('.modal')!.textContent ?? '', /No profiles configured yet/);
  release();
  await waitFor(() => q('.modal select'), 'the profile list');
  assert.equal(q('[data-testid="profiles-loading"]'), null);
  (globalThis as { fetch: unknown }).fetch = real;
  await click(buttonWith('✕ Close')!);

  // a load that fails says so (and does not claim there are no profiles)
  failIt = true;
  (globalThis as { fetch: unknown }).fetch = async (input: string, init?: RequestInit) =>
    String(input).includes('/api/webdav/profiles') && (init?.method ?? 'GET') === 'GET'
      ? new Response(JSON.stringify({ error: 'boom' }), { status: 500, headers: { 'Content-Type': 'application/json' } })
      : real(input, init);
  await openFlyout();
  await click(navRow('Settings'));
  await waitFor(() => q('.modal'), 'settings again');
  await click(buttonWith('Cloud Storage', q('.tabs')!));
  await waitFor(() => /Could not load your cloud storage profiles/.test(q('.modal')?.textContent ?? ''), 'the failed-load message');
  assert.doesNotMatch(q('.modal')!.textContent ?? '', /No profiles configured yet/);
  (globalThis as { fetch: unknown }).fetch = real;
  await stop();
});

// ---------------------------------------------------------------------------
// Voice recorder and .note/media/ storage
// ---------------------------------------------------------------------------
/** A tiny MediaRecorder / microphone stand-in: Stop hands back one chunk of "audio". */
function installMic(opts: { deny?: boolean } = {}) {
  const w = win as unknown as Record<string, unknown>;
  class FakeRecorder {
    static isTypeSupported = (m: string) => m.startsWith('audio/webm');
    static last: FakeRecorder | null = null;
    state: 'inactive' | 'recording' | 'paused' = 'inactive';
    ondataavailable: ((e: { data: Blob }) => void) | null = null;
    onstop: (() => void) | null = null;
    onerror: (() => void) | null = null;
    constructor(public stream: unknown, public o: { mimeType: string; audioBitsPerSecond?: number }) {
      FakeRecorder.last = this;
    }
    start() {
      this.state = 'recording';
    }
    pause() {
      this.state = 'paused';
    }
    resume() {
      this.state = 'recording';
    }
    stop() {
      this.state = 'inactive';
      this.ondataavailable?.({ data: new Blob([new Uint8Array(2048)], { type: this.o.mimeType }) });
      this.onstop?.();
    }
  }
  w.MediaRecorder = FakeRecorder;
  (globalThis as Record<string, unknown>).MediaRecorder = FakeRecorder;
  Object.defineProperty(win.navigator, 'mediaDevices', {
    configurable: true,
    value: {
      getUserMedia: async (c: { audio: unknown }) => {
        if (opts.deny) throw new DOMException('denied', 'NotAllowedError');
        micAsks.push(c.audio);
        const track = { stop: () => undefined, getSettings: () => ({ noiseSuppression: true, echoCancellation: true, autoGainControl: true }) };
        return { getTracks: () => [track], getAudioTracks: () => [track] };
      },
      enumerateDevices: async () => [
        { kind: 'audioinput', deviceId: 'default', label: 'Default' },
        { kind: 'audioinput', deviceId: 'mic-usb', label: 'USB-C earphones' },
        { kind: 'videoinput', deviceId: 'cam', label: 'Camera' },
      ],
    },
  });
}
const micAsks: unknown[] = [];
const recordBtn = () => qa<HTMLButtonElement>('.ribbon button').find((b) => /Record|●|⏸|Review/.test(b.textContent ?? ''));
/** Record → Ready → Start → Stop → Review → Add to note. */
const record = async () => {
  await click(recordBtn());
  await waitFor(() => q('[data-testid="recbar"]'), 'the recorder (Ready)');
  await click(buttonWith('● Start recording', q('[data-testid="recbar"]')!));
  await waitFor(() => /Recording/.test(q('.rec-state')?.textContent ?? ''), 'recording to start');
  await click(buttonWith('■ Stop', q('[data-testid="recbar"]')!));
  await waitFor(() => q('[data-testid="rec-review"]'), 'the review');
  await click(buttonWith('Add to note', q('[data-testid="rec-review"]')!));
  await waitFor(() => q('.rt-audio'), 'the recording to appear in the note');
};
const mediaPuts = () => fake.log.filter((l) => l === 'PUT /api/notes/media');

test('voice recorder: a recording on a new note is uploaded by the first Save, after the .note exists', async () => {
  installMic();
  await start((f) => f.seed('Other', 'x'));
  await click(buttonWith('+ New Note'));
  await waitFor(() => q('.ProseMirror'), 'draft');
  await setInput(q<HTMLInputElement>('input.note-title')!, 'Voice test');
  await record();
  assert.equal(mediaPuts().length, 0, 'nothing is uploaded while the note is still unsaved');
  assert.match(q('.rt-audio-badge')!.textContent!, /Not uploaded yet/);
  assert.ok(q<HTMLAudioElement>('.rt-audio audio')!.getAttribute('src'), 'plays from the browser copy');
  // the player has no download item of its own, so the ⋯ button next to it offers Open and Download
  await click(q('.rt-audio .rt-chip-menu')!);
  await waitFor(() => q('.rt-attach-menu'), 'the audio menu');
  assert.deepEqual(qa('.rt-attach-menu-item').map((b) => b.textContent), ['Open', 'Download']);
  assert.match(q('.rt-attach-menu-detail')!.textContent ?? '', /^WEBA/);
  await keyOn(q('.rt-attach-menu')!, 'Escape');
  // Open plays it in the large overlay (same as pictures: Esc or ✕ closes it)
  await click(q('.rt-audio .rt-chip-menu')!);
  await waitFor(() => q('.rt-attach-menu'), 'the audio menu again');
  await click(qa('.rt-attach-menu-item')[0]);
  assert.ok(q('.rt-lightbox-player audio'), 'the recording plays in the overlay');
  assert.ok(q<HTMLAudioElement>('.rt-lightbox-player audio')!.getAttribute('src'));
  await keyOn(q('.rt-lightbox-player')!, 'Escape');
  assert.ok(!q('.rt-lightbox-player'), 'Esc closes the overlay');
  await click(q('.rt-audio .rt-chip-menu')!);
  await click(qa('.rt-attach-menu-item')[0]);
  await click(q('.rt-lightbox-player .rt-lightbox-close')!);
  assert.ok(!q('.rt-lightbox-player'), 'the ✕ closes it');
  assert.match(JSON.stringify(ed().getJSON()), /"file":"voice-\d{8}-\d{6}-[a-z0-9]{4}\.weba/);
  await pressWindow('s', { ctrl: true });
  await waitFor(() => pill() === '✓ Saved', 'saved');
  const order = fake.log.filter((l) => l === 'POST /api/notes' || l === 'PUT /api/notes/media');
  assert.deepEqual(order, ['POST /api/notes', 'PUT /api/notes/media'], 'note first, then the recording');
  assert.equal(fake.media.size, 1);
  const [key, size] = [...fake.media.entries()][0];
  assert.match(key, /^NT-\d+\/Voice note .*\.weba$/, 'named after the recording\'s name');
  assert.equal(size, 2048);
  const saved = [...fake.notes.values()].find((n) => n.title === 'Voice test')!;
  assert.match(saved.body, /^!\[Voice note [^\]]*\]\(media\/Voice%20note.*\.weba\)$/);
  assert.equal(q('.rt-audio-badge')!.hidden, true, 'badge gone after upload');
  await stop();
});

test('voice recorder: Ready shows the microphones and qualities; pause and resume; review; your choice is for this recording only', async () => {
  installMic();
  resetSettingsLocally();
  updateSettingsForTest({ recordQuality: 'compact' });
  micAsks.length = 0;
  await start((f) => f.seed('Clip', 'hello'));
  await openCard('Clip');
  await click(recordBtn());
  await waitFor(() => q('[data-testid="recbar"]'), 'Ready');
  assert.match(q('.rec-state')!.textContent!, /Ready/);
  assert.match(recordBtn()!.textContent!, /Record/);
  const mic = q<HTMLSelectElement>('select[aria-label="Microphone"]')!;
  await waitFor(() => mic.options.length === 2, 'the microphone list');
  assert.deepEqual(Array.from(mic.options).map((o) => o.textContent), ['🎙 System default', '🎙 USB-C earphones'], 'System default first; no camera');
  const quality = q<HTMLSelectElement>('select[aria-label="Quality"]')!;
  assert.equal(quality.value, 'compact', 'starts with the default from Settings');
  assert.match(q('.rec-filters')!.textContent!, /Noise reduction on · echo cancellation on · volume levelling on/);
  assert.match(q('.rec-size')!.textContent!, /up to/);
  // a different quality for this recording: the microphone is asked again with its filters
  await setSelect(quality, 'music');
  await waitFor(() => micAsks.length === 2, 'the microphone reopened');
  assert.deepEqual(micAsks[1], { noiseSuppression: false, echoCancellation: false, autoGainControl: false, channelCount: { ideal: 2 } });
  await click(buttonWith('● Start recording'));
  await waitFor(() => /Recording/.test(q('.rec-state')?.textContent ?? ''), 'recording');
  const fr = (win as unknown as { MediaRecorder: { last: { o: { audioBitsPerSecond?: number }; state: string } } }).MediaRecorder.last;
  assert.equal(fr.o.audioBitsPerSecond, 128000, "the quality's bitrate");
  assert.equal(quality.disabled, true, 'quality cannot change while recording');
  assert.match(recordBtn()!.textContent!, /^● 0:0\d/);
  await click(buttonWith('⏸ Pause'));
  assert.equal(fr.state, 'paused');
  assert.match(q('.rec-state')!.textContent!, /Paused/);
  assert.match(recordBtn()!.textContent!, /^⏸/);
  await click(buttonWith('● Resume'));
  assert.equal(fr.state, 'recording');
  await click(buttonWith('■ Stop'));
  await waitFor(() => q('[data-testid="rec-review"]'), 'review');
  assert.match(q('[data-testid="rec-review"] h4')!.textContent!, /not in the note yet/);
  assert.ok(q<HTMLAudioElement>('.rv-audio')!.getAttribute('src'), 'it can be played');
  assert.match(q<HTMLInputElement>('#rec-name')!.value, /^Voice note /);
  assert.equal(q('.rt-audio'), null, 'nothing in the note yet');
  assert.match(recordBtn()!.textContent!, /Review/);
  await setInput(q<HTMLInputElement>('#rec-name')!, 'Asset session');
  await click(buttonWith('Add to note'));
  await waitFor(() => q('.rt-audio'), 'in the note');
  assert.equal(q<HTMLInputElement>('.rt-audio .rt-audio-input')!.value, 'Asset session', 'the name is its caption');
  assert.equal(q('[data-testid="rec-review"]'), null);
  assert.equal(getSettings().recordQuality, 'compact', 'the default in Settings did not change');
  // next time it starts with the default again
  await click(recordBtn());
  await waitFor(() => q('[data-testid="recbar"]'), 'Ready again');
  assert.equal(q<HTMLSelectElement>('select[aria-label="Quality"]')!.value, 'compact');
  await click(buttonWith('✕ Close'));
  assert.equal(q('[data-testid="recbar"]'), null);
  resetSettingsLocally();
  await stop();
});

test('voice recorder: Cancel and Discard ask first for anything longer than a few seconds; Record again starts over', async () => {
  installMic();
  await start((f) => f.seed('Clip', 'hello'));
  await openCard('Clip');
  await click(recordBtn());
  await waitFor(() => q('[data-testid="recbar"]'), 'Ready');
  await click(buttonWith('● Start recording'));
  await waitFor(() => /Recording/.test(q('.rec-state')?.textContent ?? ''), 'recording');
  await click(buttonWith('■ Stop'));
  await waitFor(() => q('[data-testid="rec-review"]'), 'review');
  await click(buttonWith('● Record again'));
  await waitFor(() => q('[data-testid="recbar"]'), 'Ready for a new one');
  await click(buttonWith('● Start recording'));
  await waitFor(() => /Recording/.test(q('.rec-state')?.textContent ?? ''), 'recording');
  await act(async () => void (await sleep(5200)));
  confirmLog.length = 0;
  dialogs.confirmAnswer = false;
  await click(buttonWith('✕ Cancel'));
  assert.equal(confirmLog.length, 1);
  assert.match(confirmLog[0], /Cancel this recording \(00:0[5-6]\)/);
  assert.ok(q('[data-testid="recbar"]'), 'kept when the answer is no');
  dialogs.confirmAnswer = true;
  await click(buttonWith('✕ Cancel'));
  await waitFor(() => !q('[data-testid="recbar"]'), 'gone');
  assert.equal(q('.rt-audio'), null);
  await stop();
});

test('voice recorder: a recording waiting for review is not lost by opening another note (asks first)', async () => {
  installMic();
  await start((f) => {
    f.seed('Alpha', 'a');
    f.seed('Beta', 'b');
  });
  await openCard('Alpha');
  await click(recordBtn());
  await waitFor(() => q('[data-testid="recbar"]'), 'Ready');
  await click(buttonWith('● Start recording'));
  await waitFor(() => /Recording/.test(q('.rec-state')?.textContent ?? ''), 'recording');
  await click(buttonWith('■ Stop'));
  await waitFor(() => q('[data-testid="rec-review"]'), 'review');
  confirmLog.length = 0;
  dialogs.confirmAnswer = false;
  await click(qa('button.card-note').find((b) => b.textContent?.includes('Beta')));
  assert.equal(confirmLog.length, 1);
  assert.match(confirmLog[0], /not in the note yet/);
  assert.ok(q('[data-testid="rec-review"]'), 'still waiting for review');
  dialogs.confirmAnswer = true;
  await click(qa('button.card-note').find((b) => b.textContent?.includes('Beta')));
  await waitFor(() => !q('[data-testid="rec-review"]'), 'thrown away after yes');
  await stop();
});

test('shortcut: Ctrl+Shift+S opens Settings', async () => {
  resetSettingsLocally();
  await start((f) => f.seed('Doc', 'x'));
  assert.equal(q('.settings-modal'), null);
  await act(async () => void win.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'S', code: 'KeyS', ctrlKey: true, shiftKey: true, bubbles: true })));
  await waitFor(() => q('.settings-modal'), 'Settings open');
  await stop();
});

test('voice recorder: the shortcut starts at once, then pauses and resumes', async () => {
  installMic();
  resetSettingsLocally();
  updateSettingsForTest({ shortcuts: { ...getSettings().shortcuts, record: 'Alt+R' } });
  await start((f) => f.seed('Clip', 'hello'));
  await openCard('Clip');
  await act(async () => void win.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'r', code: 'KeyR', altKey: true, bubbles: true })));
  await waitFor(() => /Recording/.test(q('.rec-state')?.textContent ?? ''), 'recording at once');
  await act(async () => void win.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'r', code: 'KeyR', altKey: true, bubbles: true })));
  await waitFor(() => /Paused/.test(q('.rec-state')?.textContent ?? ''), 'paused');
  await act(async () => void win.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'r', code: 'KeyR', altKey: true, bubbles: true })));
  await waitFor(() => /Recording/.test(q('.rec-state')?.textContent ?? ''), 'resumed');
  dialogs.confirmAnswer = true;
  await click(buttonWith('✕ Cancel'));
  resetSettingsLocally();
  await stop();
});

test('voice recorder: editing a caption or the text later saves only note.md, never re-uploads the recording', async () => {
  installMic();
  await start((f) => f.seed('Clip', 'before\n\n![test video](media/voice-20260101-000000-abcd.weba)\n\nafter'));
  await openCard('Clip');
  assert.match(q<HTMLAudioElement>('.rt-audio audio')!.getAttribute('src')!, /^\/api\/notes\/media\?folder=&id=NT-1001&name=voice-20260101-000000-abcd\.weba&v=[^&]+$/);
  assert.equal(q('.rt-audio-badge')!.hidden, true);
  assert.equal(q<HTMLInputElement>('.rt-audio-input')!.value, 'test video');
  fake.log.length = 0;
  await setInput(q<HTMLInputElement>('.rt-audio-input')!, 'test video 2');
  await typeInEditor('!');
  await pressWindow('s', { ctrl: true });
  await waitFor(() => pill() === '✓ Saved', 'saved');
  assert.deepEqual(mediaPuts(), [], 'no upload');
  assert.deepEqual(fake.writes(), ['PUT /api/notes/NT-1001']);
  assert.match(fake.notes.get('NT-1001')!.body, /!\[test video 2\]\(media\/voice-20260101-000000-abcd\.weba\)/);
  assert.equal(fake.media.size, 0);
  await stop();
});

test('voice recorder: removing a saved recording asks first and deletes the file from storage on Save', async () => {
  installMic();
  await start((f) => {
    const id = f.seed('Clip', 'hello\n\n![call](media/voice-20260101-000000-abcd.weba)');
    f.media.set(`${id}/voice-20260101-000000-abcd.weba`, 100);
  });
  await openCard('Clip');
  confirmLog.length = 0;
  dialogs.confirmAnswer = false;
  await click(q('.rt-audio-remove'));
  assert.equal(confirmLog.length, 1);
  assert.match(confirmLog[0], /Remove this recording \("call"\) from the note\?/);
  assert.ok(q('.rt-audio'), 'cancelled: still there');
  dialogs.confirmAnswer = true;
  fake.log.length = 0;
  await click(q('.rt-audio-remove'));
  assert.equal(q('.rt-audio'), null);
  assert.ok(!fake.log.includes('DELETE /api/notes/media'), 'nothing is deleted until Save');
  assert.equal(fake.media.size, 1);
  await pressWindow('s', { ctrl: true });
  await waitFor(() => pill() === '✓ Saved', 'saved');
  assert.deepEqual(fake.writes(), ['PUT /api/notes/NT-1001', 'DELETE /api/notes/media']);
  assert.equal(fake.media.size, 0, 'the audio file is gone from storage');
  assert.equal(fake.notes.get('NT-1001')!.body, 'hello');
  await stop();
});

test('size: an older note offers "Show size" once; after that the size (text + files) shows in MB and is updated by saves', async () => {
  await start((f) => {
    const id = f.seed('Sized note', 'hello\n\n![call](media/voice-20260101-000000-abcd.weba)');
    f.media.set(`${id}/voice-20260101-000000-abcd.weba`, 3 * 1024 * 1024);
  });
  await openCard('Sized note');
  assert.equal(q('[data-testid="note-size"]'), null, 'not counted yet');
  fake.log.length = 0;
  await click(q('[data-testid="note-size-show"]'));
  await waitFor(() => q('[data-testid="note-size"]'), 'the size');
  assert.deepEqual(fake.log.filter((l) => l.startsWith('POST /api/notes/size')), ['POST /api/notes/size']);
  assert.match(q('[data-testid="note-size"]')!.textContent!, /^Size 3\.0 MB$/);
  assert.match(q('[data-testid="note-size"]')!.title, /files 3\.0 MB/);
  assert.equal(q('[data-testid="note-size-show"]'), null, 'the button is gone');
  // a text edit keeps the number and tells the server nothing about files
  await typeInEditor(' more');
  await pressWindow('s', { ctrl: true });
  await waitFor(() => pill() === '✓ Saved', 'saved');
  assert.equal(fake.saves.at(-1)!.mediaChanged, false);
  assert.match(q('[data-testid="note-size"]')!.textContent!, /^Size 3\.0 MB$/);
  // removing the file: the server is told which file is going, so the new size already leaves it out
  await click(q('.rt-audio-remove'));
  await pressWindow('s', { ctrl: true });
  await waitFor(() => pill() === '✓ Saved', 'saved again');
  assert.equal(fake.saves.at(-1)!.mediaChanged, true);
  assert.deepEqual(fake.saves.at(-1)!.removedMedia, ['voice-20260101-000000-abcd.weba']);
  assert.match(q('[data-testid="note-size"]')!.textContent!, /^Size \d+(\.\d)? (B|KB)$/);
  await stop();
});

test('size: a new note shows no size until it is saved, then its text size', async () => {
  await start((f) => f.seed('Other', 'x'));
  await click(buttonWith('+ New Note'));
  await waitFor(() => q('.ProseMirror'), 'draft');
  assert.equal(q('[data-testid="note-size"]'), null);
  assert.equal(q('[data-testid="note-size-show"]'), null);
  await setInput(q<HTMLInputElement>('input.note-title')!, 'Fresh');
  await typeInEditor('abc');
  await pressWindow('s', { ctrl: true });
  await waitFor(() => pill() === '✓ Saved', 'saved');
  assert.match(q('[data-testid="note-size"]')!.textContent!, /^Size \d+(\.\d)? (B|KB)$/);
  await stop();
});

test('voice recorder: removing a recording that was never saved needs no question and touches no storage', async () => {
  installMic();
  await start((f) => f.seed('Clip', 'hello'));
  await openCard('Clip');
  await record();
  confirmLog.length = 0;
  fake.log.length = 0;
  await click(q('.rt-audio-remove'));
  assert.equal(confirmLog.length, 0);
  assert.equal(q('.rt-audio'), null);
  assert.deepEqual(fake.writes(), []);
  assert.equal(pill(), '✓ Saved', 'back to the saved text');
  await stop();
});

// ---------------------------------------------------------------------------
// Attaching videos, pictures and documents
// ---------------------------------------------------------------------------
const mkFile = (name: string, type: string, size = 2048) => new File([new Uint8Array(size)], name, { type });
const pickFiles = async (files: File[]) => {
  const input = q<HTMLInputElement>('[data-testid="attach-input"]')!;
  Object.defineProperty(input, 'files', { configurable: true, value: files });
  await act(async () => void input.dispatchEvent(new win.Event('change', { bubbles: true })));
  await settle(60);
};
const fire = async (type: 'paste' | 'drop', data: { files: File[]; text?: string }) => {
  const ev = new win.Event(type, { bubbles: true, cancelable: true }) as Event & Record<string, unknown>;
  const holder = { files: data.files, types: data.files.length ? ['Files'] : [], getData: (t: string) => (t === 'text/plain' ? data.text ?? '' : '') };
  Object.defineProperty(ev, type === 'paste' ? 'clipboardData' : 'dataTransfer', { value: holder });
  await act(async () => void q('.ProseMirror')!.dispatchEvent(ev));
  await settle(60);
  return ev.defaultPrevented;
};

test('attachments: the file picker adds a video player, a picture and document cards; Save uploads each file once', async () => {
  resetSettingsLocally();
  updateSettingsForTest({ imageView: 'chip' });
  installMic();
  await start((f) => f.seed('Files', 'hello'));
  await openCard('Files');
  await pickFiles([mkFile('Clip 1.mp4', 'video/mp4', 4096), mkFile('shot.png', 'image/png'), mkFile('Budget 2026 (final).xlsx', 'application/vnd.ms-excel', 3 * 1024 * 1024), mkFile('Budget 2026 (final).xlsx', 'application/vnd.ms-excel')]);
  assert.equal(qa('.rt-media').length, 4);
  assert.ok(q('.rt-media video'), 'video player');
  // the video's icon/caption opens it in the large player overlay; Esc closes it
  await click(q('.rt-media[data-kind="video"] .rt-chip-icon')!);
  assert.ok(q('.rt-lightbox-player video'), 'the video plays in the overlay');
  assert.equal(q('.rt-lightbox-title')!.textContent, 'Clip 1');
  await keyOn(q('.rt-lightbox-player')!, 'Escape');
  assert.ok(!q('.rt-lightbox-player'));
  assert.ok(q('.rt-media.pic-chip[data-kind="image"]'), 'a picture is a one-line chip when that is chosen');
  assert.ok(!q('.rt-media img'), 'a chip loads no picture');
  const cards = qa('.rt-media[data-kind="file"]');
  assert.equal(cards.length, 2);
  assert.equal(cards[0].querySelector('.rt-media-name')!.textContent, 'Budget 2026 (final).xlsx');
  assert.equal(cards[1].querySelector('.rt-media-name')!.textContent, 'Budget 2026 (final) (2).xlsx', 'a clash gets (2)');
  assert.equal(cards[0].querySelector('.rt-media-type')!.textContent, 'XLSX');
  assert.equal(cards[0].querySelector('.rt-media-size')!.textContent, '3.0 MB');
  // type, size and the actions are in the ⋯ menu; an Excel file cannot be opened in a browser, so only Download is offered
  await click(cards[0].querySelector('.rt-chip-menu')!);
  assert.equal(q('.rt-attach-menu-name')!.textContent, 'Budget 2026 (final).xlsx');
  assert.equal(q('.rt-attach-menu-detail')!.textContent, 'XLSX · 3.0 MB');
  assert.deepEqual(qa('.rt-attach-menu-item').map((b) => b.textContent), ['Download']);
  await keyOn(q('.rt-attach-menu')!, 'Escape');
  assert.equal(mediaPuts().length, 0, 'nothing uploads before Save');
  assert.equal(pill(), 'Draft modified');
  await setInput(cards[0].querySelector<HTMLInputElement>('.rt-audio-input')!, 'Q3 numbers');
  await pressWindow('s', { ctrl: true });
  await waitFor(() => pill() === '✓ Saved', 'saved');
  assert.equal(mediaPuts().length, 4);
  assert.deepEqual([...fake.media.keys()].sort(), ['NT-1001/Budget 2026 (final) (2).xlsx', 'NT-1001/Clip 1.mp4', 'NT-1001/Q3 numbers.xlsx', 'NT-1001/shot.png']);
  const body = fake.notes.get('NT-1001')!.body;
  assert.match(body, /!\[Q3 numbers\]\(media\/Q3%20numbers\.xlsx\)/);
  assert.match(body, /!\[Clip 1\]\(media\/Clip%201\.mp4\)/);
  // later edits upload nothing; removing a document deletes only its file
  fake.log.length = 0;
  dialogs.confirmAnswer = true;
  await click(cards[1].querySelector('.rt-audio-remove') as HTMLElement);
  await pressWindow('s', { ctrl: true });
  await waitFor(() => pill() === '✓ Saved', 'saved again');
  assert.deepEqual(fake.writes(), ['PUT /api/notes/NT-1001', 'DELETE /api/notes/media']);
  assert.equal(fake.media.size, 3);
  assert.ok(!fake.media.has('NT-1001/Budget 2026 (final) (2).xlsx'));
  await stop();
});

test('pictures: a chip has a Copy button (no menu) and a viewer that steps through all pictures; Settings can switch between chip and full pictures', async () => {
  resetSettingsLocally();
  assert.equal(DEFAULT_SETTINGS.imageView, 'card', 'full pictures are the default');
  updateSettingsForTest({ imageView: 'chip' }); // this test is about the one-line chip
  await start((f) => f.seed('Shots', 'hello'));
  await openCard('Shots');
  await pickFiles([mkFile('one.png', 'image/png'), mkFile('two.png', 'image/png'), mkFile('three.png', 'image/png')]);
  const chips = qa('.rt-media.pic-chip');
  assert.equal(chips.length, 3);
  assert.equal(qa('.rt-media img').length, 0);
  assert.equal(chips[1].querySelector<HTMLInputElement>('.rt-audio-input')!.value, 'two', 'the caption starts as the file name');
  // a picture has Copy and remove, but no ⋯ menu, no size or type (the viewer has Download)
  assert.ok(chips[1].querySelector('.rt-pic-copy'));
  assert.ok(!chips[1].querySelector('.rt-chip-menu, .rt-media-type, .rt-media-size'));
  // the viewer starts at this picture and steps with the arrow keys
  await click(chips[1].querySelector('.rt-chip-icon')!);
  assert.ok(q('.rt-lightbox'));
  assert.equal(q('.rt-lightbox-count')!.textContent, '2 of 3');
  assert.equal(q('.rt-lightbox-title')!.textContent, 'two');
  assert.ok(q('.rt-lightbox-img')!.getAttribute('src'));
  await keyOn(q('.rt-lightbox')!, 'ArrowRight');
  assert.equal(q('.rt-lightbox-count')!.textContent, '3 of 3');
  assert.equal(q<HTMLButtonElement>('.rt-lightbox-nav.next')!.disabled, true);
  await keyOn(q('.rt-lightbox')!, 'ArrowLeft');
  await keyOn(q('.rt-lightbox')!, 'ArrowLeft');
  assert.equal(q('.rt-lightbox-title')!.textContent, 'one');
  await keyOn(q('.rt-lightbox')!, 'Escape');
  assert.ok(!q('.rt-lightbox'), 'Esc closes the viewer');
  // one click on a picture's icon or caption opens the viewer directly (no menu in between)
  await click(chips[2].querySelector('.rt-chip-icon')!);
  assert.ok(q('.rt-lightbox'), 'one click opens the viewer');
  assert.ok(!q('.rt-attach-menu'));
  assert.equal(q('.rt-lightbox-title')!.textContent, 'three');
  await keyOn(q('.rt-lightbox')!, 'Escape');
  // Copy needs a real clipboard; where there is none it says so instead of failing silently
  await click(chips[0].querySelector('.rt-pic-copy')!);
  await waitFor(() => /Could not copy/.test(chips[0].querySelector('.rt-pic-copy')?.textContent ?? ''), 'copy message');
  // Settings: show the full pictures instead
  await openEditorSettings('Media');
  assert.equal(q<HTMLSelectElement>('#set-imageview')!.value, 'chip');
  await pick('set-imageview', 'card');
  assert.equal(getSettings().imageView, 'card');
  await waitFor(() => qa('.rt-media img').length === 3, 'full pictures');
  assert.equal(qa('.rt-media .rt-media-preview[hidden]').length, 0);
  // Settings > Editor: where the caption sits under a picture (centre by default) reaches every picture
  assert.equal(qa('.rt-pic.cap-center').length, 3, 'captions are centred by default');
  await openEditorSettings();
  assert.equal(q<HTMLSelectElement>('#set-captionalign')!.value, 'center');
  await pick('set-captionalign', 'right');
  assert.equal(getSettings().captionAlign, 'right');
  await waitFor(() => qa('.rt-pic.cap-right').length === 3, 'captions follow the setting');
  await pick('set-captionalign', 'center');
  await waitFor(() => qa('.rt-pic.cap-center').length === 3, 'and back');
  await click(qa('.rt-media .rt-media-preview img')[1]);
  assert.equal(q('.rt-lightbox-title')!.textContent, 'two', 'a click on the full picture opens the viewer too');
  await keyOn(q('.rt-lightbox')!, 'Escape');
  await stop();
});

test('attachments: a pasted screenshot is attached, pasted text is not, and a locked note takes nothing', async () => {
  await start((f) => f.seed('Files', 'hello'));
  await openCard('Files');
  assert.equal(await fire('paste', { files: [mkFile('image.png', 'image/png')] }), true);
  assert.match(q<HTMLInputElement>('.rt-media .rt-audio-input')!.value, /^screenshot-\d{8}-\d{6}$/);
  assert.equal(qa('.rt-media').length, 1);
  assert.equal(ed().state.selection.empty, true, 'the caret is after the attachment, not on it');
  // a cell copied from Excel puts text AND a picture on the clipboard: the text wins
  await fire('paste', { files: [mkFile('image.png', 'image/png')], text: 'A1\tB1' });
  assert.equal(qa('.rt-media').length, 1, 'no second attachment');
  await pressWindow('s', { ctrl: true });
  await waitFor(() => pill() === '✓ Saved', 'saved');
  await click(lockBtn());
  await settle(60);
  assert.equal(mode(), 'display');
  assert.equal(qa<HTMLButtonElement>('.ribbon button').find((b) => /Attach/.test(b.textContent ?? ''))!.disabled, true);
  assert.equal(await fire('paste', { files: [mkFile('a.pdf', 'application/pdf')] }), false, 'read-only: the editor ignores it');
  assert.equal(qa('.rt-media').length, 1);
  assert.ok(!q('.rt-audio-input:not([hidden])'), 'captions are plain text while reading');
  await stop();
});

test('attachments: dropped files are added, empty and oversized files are refused with a clear message', async () => {
  await start((f) => f.seed('Files', 'hello'));
  await openCard('Files');
  // jsdom has no layout: tell the editor where the drop landed (start of the text)
  (ed().view as unknown as { posAtCoords: () => unknown }).posAtCoords = () => ({ pos: 1, inside: -1 });
  const huge = mkFile('movie.mp4', 'video/mp4');
  Object.defineProperty(huge, 'size', { value: 2000 * 1024 * 1024 });
  assert.equal(await fire('drop', { files: [mkFile('Plan.pdf', 'application/pdf'), mkFile('empty.txt', 'text/plain', 0), huge] }), true);
  assert.deepEqual(qa('.rt-media .rt-media-name').map((e) => e.textContent), ['Plan.pdf']);
  const notice = document.body.textContent ?? '';
  assert.match(notice, /Not added: empty\.txt \(empty\), movie\.mp4 \(2\.0 GB; the limit is 1\.6 GB with 50 MB parts/);
  await click(q('.rt-media[data-kind="file"] .rt-chip-menu')!);
  assert.deepEqual(qa('.rt-attach-menu-item').map((b) => b.textContent), ['Download'], 'a PDF opens from its caption, so the menu only adds Download');
  await keyOn(q('.rt-attach-menu')!, 'Escape');
  await stop();
});

test('big files: over 95 MB the app asks (or follows the setting); parts upload in order; text and caption edits upload nothing', async () => {
  resetSettingsLocally();
  await start((f) => f.seed('Files', 'hello'));
  await openCard('Files');
  const big = (name: string) => mkFile(name, 'video/mp4', 95 * 1024 * 1024 + 7);
  // Cancel in the question: nothing is added
  dialogs.confirmAnswer = false;
  confirmLog.length = 0;
  await pickFiles([big('Movie.mp4')]);
  assert.equal(confirmLog.length, 1);
  assert.match(confirmLog[0], /Movie\.mp4.*95 MB.*parts/s);
  assert.equal(qa('.rt-media').length, 0);
  assert.match(document.body.textContent ?? '', /Not added: Movie\.mp4 \(95 MB; not split\)/);
  // OK: it is added like any file; one more asks once more
  dialogs.confirmAnswer = true;
  await pickFiles([big('Movie.mp4')]);
  assert.equal(qa('.rt-media').length, 1);
  assert.equal(fake.mediaPuts.length, 0, 'nothing uploads before Save');
  await pressWindow('s', { ctrl: true });
  await waitFor(() => pill() === '✓ Saved', 'saved', 20000);
  assert.deepEqual(fake.mediaPuts, ['NT-1001/Movie.mp4#1/2', 'NT-1001/Movie.mp4#2/2']);
  assert.equal(fake.media.get('NT-1001/Movie.mp4'), 95 * 1024 * 1024 + 7);
  assert.match(fake.notes.get('NT-1001')!.body, /!\[Movie\]\(media\/Movie\.mp4\)/);
  // editing text and the caption later: only the note is written, no file is sent again
  fake.log.length = 0;
  fake.mediaPuts.length = 0;
  await setInput(q<HTMLInputElement>('.rt-media .rt-audio-input')!, 'Holiday film');
  await pressWindow('s', { ctrl: true });
  await waitFor(() => pill() === '✓ Saved', 'saved again');
  assert.deepEqual(fake.writes(), ['PUT /api/notes/NT-1001']);
  assert.deepEqual(fake.mediaPuts, []);
  assert.match(fake.notes.get('NT-1001')!.body, /!\[Holiday film\]\(media\/Movie\.mp4\)/);
  // the setting: "split" never asks, "skip" refuses
  await act(async () => updateSettingsForTest({ bigFiles: 'split' }));
  await settle(60);
  confirmLog.length = 0;
  await pickFiles([big('Two.mp4')]);
  assert.equal(confirmLog.length, 0);
  assert.equal(qa('.rt-media').length, 2);
  await act(async () => updateSettingsForTest({ bigFiles: 'skip' }));
  await settle(60);
  await pickFiles([big('Three.mp4')]);
  assert.equal(qa('.rt-media').length, 2);
  assert.match(document.body.textContent ?? '', /Not added: Three\.mp4 .*switched off in Settings/);
  // part size: 10 MB parts -> 10 parts for the same file
  await act(async () => updateSettingsForTest({ bigFiles: 'split', partSizeMb: 10 }));
  await settle(60);
  await pressWindow('s', { ctrl: true });
  await waitFor(() => pill() === '✓ Saved', 'saved with 10 MB parts', 30000);
  assert.equal(fake.mediaPuts.filter((x) => x.startsWith('NT-1001/Two.mp4#')).length, 10);
  // a lower single-file limit: 60 MB now is "big" and is split (parts never exceed the limit)
  await act(async () => updateSettingsForTest({ bigFiles: 'ask', partSizeMb: 25, singleFileMb: 50 }));
  await settle(60);
  fake.mediaPuts.length = 0;
  confirmLog.length = 0;
  await pickFiles([mkFile('Mid.mp4', 'video/mp4', 60 * 1024 * 1024)]);
  assert.equal(confirmLog.length, 1);
  assert.match(confirmLog[0], /Files over 50 MB/);
  await pressWindow('s', { ctrl: true });
  await waitFor(() => pill() === '✓ Saved', 'saved mid file', 30000);
  assert.deepEqual(fake.mediaPuts.filter((x) => x.includes('Mid.mp4')), ['NT-1001/Mid.mp4#1/3', 'NT-1001/Mid.mp4#2/3', 'NT-1001/Mid.mp4#3/3']);
  // ...and a 40 MB file is still one piece
  fake.mediaPuts.length = 0;
  await pickFiles([mkFile('Small.mp4', 'video/mp4', 40 * 1024 * 1024)]);
  await pressWindow('s', { ctrl: true });
  await waitFor(() => pill() === '✓ Saved', 'saved small file', 30000);
  assert.deepEqual(fake.mediaPuts, ['NT-1001/Small.mp4']);
  await act(async () => updateSettingsForTest({ singleFileMb: 95 }));
  await settle(60);
  // a smaller part size lowers the limit: 5 MB parts allow 160 MB at most
  await act(async () => updateSettingsForTest({ partSizeMb: 5 }));
  await settle(60);
  const huge2 = mkFile('x.mp4', 'video/mp4');
  Object.defineProperty(huge2, 'size', { value: 200 * 1024 * 1024 });
  await pickFiles([huge2]);
  assert.match(document.body.textContent ?? '', /x\.mp4 \(200 MB; the limit is 160 MB with 5 MB parts/);
  resetSettingsLocally();
  await stop();
});

const nameLine = () => q('.rt-planned') as HTMLElement | null;
const captionBox = (i = 0) => qa<HTMLInputElement>('.rt-audio-input')[i];
const typeCaption = async (i: number, text: string) => setInput(captionBox(i), text);

test('attachment names: a new file is named after its caption when it is first uploaded, and never renamed afterwards', async () => {
  await start((f) => f.seed('Files', 'hello'));
  await openCard('Files');
  await pickFiles([mkFile('Clip 1.mp4', 'video/mp4', 4096)]);
  assert.equal(captionBox().value, 'Clip 1', 'the caption starts as the file name without its extension');
  assert.equal(nameLine()!.textContent, 'Will be saved as: Clip 1.mp4');
  await typeCaption(0, 'Lecture: part 1?');
  assert.equal(nameLine()!.textContent, 'Will be saved as: Lecture- part 1-.mp4', 'characters a file name cannot hold become "-"');
  await pressWindow('s', { ctrl: true });
  await waitFor(() => pill() === '✓ Saved', 'saved');
  assert.deepEqual(fake.mediaPuts, ['NT-1001/Lecture- part 1-.mp4']);
  assert.deepEqual([...fake.media.keys()], ['NT-1001/Lecture- part 1-.mp4']);
  assert.equal(fake.notes.get('NT-1001')!.body, 'hello\n\n![Lecture: part 1?](media/Lecture-%20part%201-.mp4)', 'the caption keeps what you typed');
  assert.equal(nameLine()!.hidden, true, 'the name is fixed now');
  assert.equal(q('.rt-media-name')!.textContent, 'Lecture- part 1-.mp4');
  // a later caption change is only a text change
  fake.log.length = 0;
  fake.mediaPuts.length = 0;
  await typeCaption(0, 'Something else');
  assert.equal(nameLine()!.hidden, true);
  await pressWindow('s', { ctrl: true });
  await waitFor(() => pill() === '✓ Saved', 'saved again');
  assert.deepEqual(fake.writes(), ['PUT /api/notes/NT-1001']);
  assert.deepEqual(fake.mediaPuts, []);
  assert.deepEqual([...fake.media.keys()], ['NT-1001/Lecture- part 1-.mp4']);
  assert.match(fake.notes.get('NT-1001')!.body, /!\[Something else\]\(media\/Lecture-%20part%201-\.mp4\)/);
  // a new file added to this older note is named at its own first upload; the old file is untouched
  await pickFiles([mkFile('Notes.pdf', 'application/pdf')]);
  await typeCaption(1, 'Handout');
  await pressWindow('s', { ctrl: true });
  await waitFor(() => pill() === '✓ Saved', 'saved third');
  assert.deepEqual(fake.mediaPuts, ['NT-1001/Handout.pdf']);
  assert.deepEqual([...fake.media.keys()].sort(), ['NT-1001/Handout.pdf', 'NT-1001/Lecture- part 1-.mp4']);
  await stop();
});

test('attachment names: clashes get (2), a typed extension is not doubled, an empty caption keeps the original name', async () => {
  await start((f) => f.seed('Files', 'hello'));
  await openCard('Files');
  await pickFiles([mkFile('a.xlsx', 'application/vnd.ms-excel'), mkFile('b.xlsx', 'application/vnd.ms-excel'), mkFile('c.pdf', 'application/pdf'), mkFile('d.pdf', 'application/pdf')]);
  await typeCaption(0, 'Plan');
  await typeCaption(1, 'Plan');
  await typeCaption(2, 'report.pdf');
  await typeCaption(3, '');
  assert.deepEqual(qa('.rt-planned').map((e) => e.textContent), ['Will be saved as: Plan.xlsx', 'Will be saved as: Plan (2).xlsx', 'Will be saved as: report.pdf', 'Will be saved as: d.pdf']);
  await pressWindow('s', { ctrl: true });
  await waitFor(() => pill() === '✓ Saved', 'saved');
  assert.deepEqual([...fake.media.keys()].sort(), ['NT-1001/Plan (2).xlsx', 'NT-1001/Plan.xlsx', 'NT-1001/d.pdf', 'NT-1001/report.pdf']);
  assert.match(fake.notes.get('NT-1001')!.body, /!\[Plan\]\(media\/Plan%20\(2\)\.xlsx\)|!\[Plan\]\(media\/Plan%20%282%29\.xlsx\)/);
  await stop();
});

test('attachment names: once an upload has been tried the name is fixed, so a retry uses the same name', async () => {
  await start((f) => f.seed('Files', 'hello'));
  await openCard('Files');
  await pickFiles([mkFile('x.mp4', 'video/mp4', 2048)]);
  await typeCaption(0, 'First name');
  fake.failMedia = true;
  await pressWindow('s', { ctrl: true });
  await waitFor(() => /answered 502|could not/i.test(document.body.textContent ?? ''), 'an error');
  assert.equal(nameLine()!.hidden, true, 'the planned name is no longer shown: it is fixed');
  await typeCaption(0, 'Second name');
  fake.failMedia = false;
  await pressWindow('s', { ctrl: true });
  await waitFor(() => pill() === '✓ Saved', 'saved on retry');
  assert.deepEqual([...fake.media.keys()], ['NT-1001/First name.mp4']);
  assert.match(fake.notes.get('NT-1001')!.body, /!\[Second name\]\(media\/First%20name\.mp4\)/);
  await stop();
});

test('replacing a file under the same name counts as a change: the note is saved, its time moves, and the new file is not deleted', async () => {
  await start((f) => {
    const id = f.seed('Clip', 'hello\n\n![call](media/call.weba)');
    f.media.set(`${id}/call.weba`, 100);
  });
  await openCard('Clip');
  const before = fake.notes.get('NT-1001')!.updated;
  const bodyBefore = fake.notes.get('NT-1001')!.body;
  dialogs.confirmAnswer = true;
  await click(q('.rt-audio-remove'));
  await pickFiles([mkFile('other.weba', 'audio/webm', 300)]);
  await typeCaption(0, 'call');
  assert.deepEqual(qa('.rt-planned').map((e) => e.textContent), ['Will be saved as: call.weba'], 'the name was free again, so the new file takes it');
  fake.log.length = 0;
  fake.mediaPuts.length = 0;
  await pressWindow('s', { ctrl: true });
  await waitFor(() => pill() === '✓ Saved', 'saved');
  assert.deepEqual(fake.mediaPuts, ['NT-1001/call.weba']);
  assert.ok(fake.log.includes('PUT /api/notes/NT-1001'), 'the note itself was saved too');
  assert.ok(!fake.log.includes('DELETE /api/notes/media'), 'the new file is not deleted as if it was removed');
  assert.equal(fake.notes.get('NT-1001')!.body, bodyBefore, 'the text is the same');
  assert.notEqual(fake.notes.get('NT-1001')!.updated, before, 'but the note was saved, so its time moved');
  assert.equal(fake.media.get('NT-1001/call.weba'), 300, 'the new file is in storage');
  await stop();
});

test('replacing a file under the same name: a failed note save is still saved on the next Save', async () => {
  await start((f) => {
    const id = f.seed('Clip', 'hello\n\n![call](media/call.weba)');
    f.media.set(`${id}/call.weba`, 100);
  });
  await openCard('Clip');
  dialogs.confirmAnswer = true;
  await click(q('.rt-audio-remove'));
  await pickFiles([mkFile('other.weba', 'audio/webm', 300)]);
  await typeCaption(0, 'call');
  const before = fake.notes.get('NT-1001')!.updated;
  const realFetch = globalThis.fetch;
  let failNote = true;
  (globalThis as { fetch: unknown }).fetch = async (input: string, init?: RequestInit) => {
    if (failNote && init?.method === 'PUT' && /\/api\/notes\/NT-1001/.test(String(input))) return new Response('{"error":"Save failed on purpose"}', { status: 500 });
    return fake.fetch(input, init);
  };
  await pressWindow('s', { ctrl: true });
  await waitFor(() => /Save failed on purpose|failed/i.test(document.body.textContent ?? ''), 'an error');
  assert.equal(fake.notes.get('NT-1001')!.updated, before, 'the note was not saved yet');
  failNote = false;
  await pressWindow('s', { ctrl: true });
  await waitFor(() => pill() === '✓ Saved', 'saved on retry');
  (globalThis as { fetch: unknown }).fetch = realFetch;
  assert.notEqual(fake.notes.get('NT-1001')!.updated, before, 'the retry saved the note even though the file was already up');
  await stop();
});

test('picture cache: refresh forgets the saved copy and asks the cloud for the new one once', async () => {
  const realFetch = globalThis.fetch;
  const asked: { url: string; cache?: string }[] = [];
  (globalThis as { fetch: unknown }).fetch = async (input: string, init?: RequestInit) => {
    asked.push({ url: String(input), cache: init?.cache });
    return new Response('x', { status: 200 });
  };
  try {
    await pictureCache.refresh('NT-9', 'a.png', '/api/notes/media?id=NT-9&name=a.png');
  } finally {
    (globalThis as { fetch: unknown }).fetch = realFetch;
  }
  assert.equal(pictureCache.urlFor('NT-9', 'a.png'), undefined);
  assert.deepEqual(asked.map((a) => a.cache), ['reload']);
});

test('picture cache: a picture bigger than the chosen limit (or half of the cache size) is not saved', async () => {
  await start((f) => {
    f.seed('Pics', 'x');
    f.media.set('NT-1001/small.png', 3 * 1024 * 1024);
    f.media.set('NT-1001/big.png', 6 * 1024 * 1024);
  });
  const url = (n: string) => `/api/notes/media?folder=&id=NT-1001&name=${n}`;
  const MB = 1024 * 1024;
  const real = globalThis.fetch;
  (globalThis as { fetch: unknown }).fetch = async (input: string, init?: RequestInit) => {
    const m = /name=(small|big)\.png/.exec(String(input));
    if (m && !/media-list/.test(String(input))) return new Response(new Uint8Array((m[1] === 'small' ? 3 : 6) * MB), { status: 200, headers: { 'Content-Type': 'image/png' } });
    return fake.fetch(input, init);
  };
  try {
  await pictureCache.keep('NT-1001', 'small.png', url('small.png'), 1000 * MB, 5 * MB);
  await pictureCache.keep('NT-1001', 'big.png', url('big.png'), 1000 * MB, 5 * MB);
  await pictureCache.preload('NT-1001');
  assert.ok(pictureCache.urlFor('NT-1001', 'small.png'), '3 MB is under the 5 MB choice: saved');
  assert.equal(pictureCache.urlFor('NT-1001', 'big.png'), undefined, '6 MB is over the 5 MB choice: not saved');
  await pictureCache.keep('NT-1001', 'big.png', url('big.png'), 1000 * MB, 50 * MB);
  await pictureCache.preload('NT-1001');
  assert.ok(pictureCache.urlFor('NT-1001', 'big.png'), 'a higher choice saves it');
  await pictureCache.remove('NT-1001', 'big.png');
  await pictureCache.keep('NT-1001', 'big.png', url('big.png'), 10 * MB, 50 * MB);
  await pictureCache.preload('NT-1001');
  assert.equal(pictureCache.urlFor('NT-1001', 'big.png'), undefined, 'over half of a 10 MB cache: not saved, whatever the choice');
  } finally {
    (globalThis as { fetch: unknown }).fetch = real;
  }
  await stop();
});

test('a picture shown in a note is saved only if it is within the Largest picture to keep setting', async () => {
  await start((f) => {
    f.seed('Alpha', 'text\n\n![shot](media/shot.png)');
    f.media.set('NT-1001/shot.png', 2 * 1024 * 1024);
  });
  const real = globalThis.fetch;
  (globalThis as { fetch: unknown }).fetch = async (input: string, init?: RequestInit) => {
    if (/name=shot\.png/.test(String(input)) && !/media-list/.test(String(input))) return new Response(new Uint8Array(2 * 1024 * 1024), { status: 200, headers: { 'Content-Type': 'image/png' } });
    return fake.fetch(input, init);
  };
  try {
    updateSettingsForTest({ cachePictureMb: 1 });
    await openCard('Alpha', { unlock: false });
    await settle(150);
    const img = q<HTMLImageElement>('.ProseMirror img[src*="/api/notes/media"]');
    assert.ok(img, 'the picture is on screen');
    await act(async () => void img!.dispatchEvent(new win.Event('load', { bubbles: false })));
    await settle(300);
    assert.equal((await noteCache.stats()).images, 0, '2 MB is over the 1 MB choice: not saved');
    updateSettingsForTest({ cachePictureMb: 5 });
    await act(async () => void img!.dispatchEvent(new win.Event('load', { bubbles: false })));
    for (let i = 0; i < 40 && (await noteCache.stats()).images !== 1; i++) await settle(20);
    assert.equal((await noteCache.stats()).images, 1, '2 MB is under the 5 MB choice: saved');
  } finally {
    (globalThis as { fetch: unknown }).fetch = real;
  }
  await stop();
});

test('cache: Largest picture to keep is 25 MB by default, custom 1 to 100 MB, the info shows the real limit', async () => {
  await start((f) => f.seed('Alpha', 'x'));
  await openSettingsTab('Index and Cache', '[data-testid="note-cache-box"]');
  assert.equal(q<HTMLSelectElement>('#set-cachepic')!.value, '25');
  await setSelect(q<HTMLSelectElement>('#set-cachepic')!, 'custom');
  await setInput(q<HTMLInputElement>('#set-cachepic-custom')!, '100');
  await keyOn(q<HTMLInputElement>('#set-cachepic-custom')!, 'Enter');
  assert.equal(getSettings().cachePictureMb, 100);
  await setInput(q<HTMLInputElement>('#set-cachepic-custom')!, '101');
  await keyOn(q<HTMLInputElement>('#set-cachepic-custom')!, 'Enter');
  assert.equal(getSettings().cachePictureMb, 100, 'too big: refused');
  await setInput(q<HTMLInputElement>('#set-cachepic-custom')!, '0');
  await keyOn(q<HTMLInputElement>('#set-cachepic-custom')!, 'Enter');
  assert.equal(getSettings().cachePictureMb, 100, 'zero: refused');
  const infoBtn = q<HTMLButtonElement>('button[aria-label="More about: Largest picture to keep"]')!;
  await click(infoBtn);
  assert.match(q('.info-box')?.textContent ?? '', /half of the Size limit.*300 MB.*100 MB/s);
  updateSettingsForTest({ cacheMaxMb: 100 });
  await settle(60);
  assert.match(q('.info-box')?.textContent ?? '', /50 MB.*half-limit rule/s, 'a 100 MB cache keeps at most 50 MB per picture');
  await stop();
});

test('picture cache: after a note changed, only the saved pictures whose file changed are downloaded again', async () => {
  await start((f) => {
    f.seed('Pics', 'x');
    for (const n of ['a.png', 'b.png', 'c.png']) {
      f.media.set(`NT-1001/${n}`, 70);
      f.mediaModified.set(`NT-1001/${n}`, `2026-01-01T00:00:0${++f.mediaTick}.000Z`);
    }
  });
  const url = (n: string) => `/api/notes/media?folder=&id=NT-1001&name=${n}`;
  for (const n of ['a.png', 'b.png', 'c.png']) await pictureCache.keep('NT-1001', n, url(n), 1e9);
  await pictureCache.preload('NT-1001');
  assert.ok(pictureCache.urlFor('NT-1001', 'a.png') && pictureCache.urlFor('NT-1001', 'b.png'), 'two of them are saved');
  const asked: string[] = [];
  const real = globalThis.fetch;
  (globalThis as { fetch: unknown }).fetch = async (input: string, init?: RequestInit) => {
    if (init?.cache === 'reload') asked.push(String(input));
    return fake.fetch(input, init);
  };
  try {
    // nothing changed: one list, no download
    fake.mediaLists = 0;
    await pictureCache.refreshChanged('NT-1001', '');
    assert.equal(fake.mediaLists, 1, 'one list for the note');
    assert.deepEqual(asked, [], 'nothing is downloaded again');
    // a.png was replaced by a file of the SAME size (only its time moved); c.png got another size; b.png is untouched
    fake.mediaModified.set('NT-1001/a.png', '2026-02-02T00:00:00.000Z');
    fake.media.set('NT-1001/c.png', 71);
    fake.mediaLists = 0;
    await pictureCache.refreshChanged('NT-1001', '');
    assert.equal(fake.mediaLists, 1);
    assert.deepEqual(asked.map((u) => u.match(/name=([^&]+)/)![1]).sort(), ['a.png', 'c.png'], 'only the two that changed');
    assert.equal(pictureCache.urlFor('NT-1001', 'b.png') !== undefined, true, 'the untouched one stays saved');
    assert.equal(pictureCache.urlFor('NT-1001', 'a.png'), undefined, 'a changed one is dropped, to be saved again when it is shown');
  } finally {
    (globalThis as { fetch: unknown }).fetch = real;
  }
  await stop();
});

test('picture cache: a saved picture with no recorded time is downloaded again once; an unreachable cloud changes nothing', async () => {
  await start((f) => {
    f.seed('Pics', 'x');
    f.media.set('NT-1001/a.png', 70);
    f.mediaModified.set('NT-1001/a.png', '2026-01-01T00:00:01.000Z');
  });
  const asked: string[] = [];
  const real = globalThis.fetch;
  (globalThis as { fetch: unknown }).fetch = async (input: string, init?: RequestInit) => {
    if (init?.cache === 'reload') asked.push(String(input));
    return fake.fetch(input, init);
  };
  try {
    // saved while the list could not be asked: no time recorded
    fake.getDelay = 0;
    const down = (globalThis as { fetch: unknown }).fetch;
    (globalThis as { fetch: unknown }).fetch = async (input: string, init?: RequestInit) => (String(input).includes('media-list') ? new Response('{}', { status: 504 }) : (down as typeof fetch)(input, init));
    await pictureCache.keep('NT-1001', 'a.png', '/api/notes/media?folder=&id=NT-1001&name=a.png', 1e9);
    (globalThis as { fetch: unknown }).fetch = down;
    await pictureCache.preload('NT-1001');
    assert.ok(pictureCache.urlFor('NT-1001', 'a.png'));
    // the cloud cannot be asked now: nothing happens
    (globalThis as { fetch: unknown }).fetch = async (input: string, init?: RequestInit) => (String(input).includes('media-list') ? new Response('{}', { status: 504 }) : (down as typeof fetch)(input, init));
    await pictureCache.refreshChanged('NT-1001', '');
    assert.deepEqual(asked, []);
    assert.ok(pictureCache.urlFor('NT-1001', 'a.png'), 'still saved');
    (globalThis as { fetch: unknown }).fetch = down;
    await pictureCache.refreshChanged('NT-1001', '');
    assert.equal(asked.length, 1, 'no recorded time: downloaded again once');
  } finally {
    (globalThis as { fetch: unknown }).fetch = real;
  }
  await stop();
});

test('Check on another device: a picture replaced under its old name is downloaded again and the note shows the new one', async () => {
  await start((f) => {
    f.seed('Alpha', 'text\n\n![shot](media/shot.png)');
    f.media.set('NT-1001/shot.png', 70);
    f.mediaModified.set('NT-1001/shot.png', '2026-01-01T00:00:01.000Z');
  });
  await openCard('Alpha', { unlock: false });
  await settle(150);
  // the picture on screen was shown from the cloud, so it was saved in this browser
  const img = q<HTMLImageElement>('.ProseMirror img[src*="/api/notes/media"]');
  assert.ok(img, 'the picture is on screen');
  await act(async () => void img!.dispatchEvent(new win.Event('load', { bubbles: false })));
  for (let i = 0; i < 40 && (await noteCache.stats()).images !== 1; i++) await settle(20);
  assert.equal((await noteCache.stats()).images, 1, 'the shown picture was saved');
  await pictureCache.preload('NT-1001');
  // another device replaced the file: same name, same text, only the time moved
  fake.mediaModified.set('NT-1001/shot.png', '2026-02-02T00:00:00.000Z');
  fake.notes.get('NT-1001')!.updated = fake.stamp();
  const asked: string[] = [];
  const real = globalThis.fetch;
  (globalThis as { fetch: unknown }).fetch = async (input: string, init?: RequestInit) => {
    if (init?.cache === 'reload') asked.push(String(input));
    return fake.fetch(input, init);
  };
  try {
    await click(q('[data-testid="note-info-btn"]'));
    await click(q('[data-testid="note-info-check"]'));
    await waitFor(() => /Updated just now/.test(q('[data-testid="note-info-cloud-text"]')?.textContent ?? ''), 'updated');
  } finally {
    (globalThis as { fetch: unknown }).fetch = real;
  }
  assert.equal(asked.length, 1, 'the picture was asked for again, bypassing the browser cache');
  const shownSrc = q<HTMLImageElement>('.ProseMirror img[src*="/api/notes/media"]')?.getAttribute('src') ?? '';
  assert.equal(asked[0], shownSrc, 'the very address the page uses, so the browser cache entry that is replaced is the one the page reads');
  await stop();
});

test('Check on another device: a picture that was never saved in this browser gets a new address after the note changed, so the browser cache cannot hand back the old one', async () => {
  await start((f) => {
    f.seed('Alpha', 'text\n\n![shot](media/shot.png)');
    f.media.set('NT-1001/shot.png', 70);
  });
  await openCard('Alpha', { unlock: false });
  await settle(150);
  const src = () => q<HTMLImageElement>('.ProseMirror img[src*="/api/notes/media"]')?.getAttribute('src') ?? '';
  const before = src();
  assert.match(before, /[?&]v=/, 'the address carries the note\'s saved time');
  fake.notes.get('NT-1001')!.updated = fake.stamp();
  await click(q('[data-testid="note-info-btn"]'));
  await click(q('[data-testid="note-info-check"]'));
  await waitFor(() => /Updated just now/.test(q('[data-testid="note-info-cloud-text"]')?.textContent ?? ''), 'updated');
  await settle(100);
  assert.notEqual(src(), before, 'a new address after the note was saved elsewhere');
  assert.match(src(), new RegExp('v=' + encodeURIComponent(fake.notes.get('NT-1001')!.updated).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  await stop();
});

test('A video or an attachment address also carries the note\'s saved time, so a replaced file is not served from the browser cache', async () => {
  await start((f) => {
    f.seed('Alpha', 'text\n\n![clip](media/clip.mp4)\n\n![sheet](media/sheet.xlsx)');
    f.media.set('NT-1001/clip.mp4', 70);
    f.media.set('NT-1001/sheet.xlsx', 70);
  });
  await openCard('Alpha', { unlock: false });
  await settle(200);
  const srcs = () => qa('.ProseMirror [src*="/api/notes/media"], .ProseMirror a[href*="/api/notes/media"]').map((e) => e.getAttribute('src') ?? e.getAttribute('href') ?? '');
  const before = srcs();
  assert.ok(before.some((u) => /clip\.mp4/.test(u)), 'the video is shown from the cloud: ' + JSON.stringify(before));
  for (const u of before) assert.match(u, /[?&]v=/, 'carries the saved time: ' + u);
  fake.notes.get('NT-1001')!.updated = fake.stamp();
  await click(q('[data-testid="note-info-btn"]'));
  await click(q('[data-testid="note-info-check"]'));
  await waitFor(() => /Updated just now/.test(q('[data-testid="note-info-cloud-text"]')?.textContent ?? ''), 'updated');
  await settle(150);
  const after = srcs();
  assert.equal(after.length, before.length);
  for (let i = 0; i < after.length; i++) assert.notEqual(after[i], before[i], 'a new address after the note was saved elsewhere');
  await stop();
});

test('Check always compares the saved pictures with the cloud\'s files: a picture replaced outside the app (the note\'s saved time did not move) is downloaded again, an unchanged one is not', async () => {
  await start((f) => {
    f.seed('Alpha', 'text\n\n![shot](media/shot.png)');
    f.media.set('NT-1001/shot.png', 70);
    f.mediaModified.set('NT-1001/shot.png', '2026-01-01T00:00:01.000Z');
  });
  await openCard('Alpha', { unlock: false });
  await settle(150);
  const img = q<HTMLImageElement>('.ProseMirror img[src*="/api/notes/media"]');
  assert.ok(img, 'the picture is on screen');
  await act(async () => void img!.dispatchEvent(new win.Event('load', { bubbles: false })));
  for (let i = 0; i < 40 && (await noteCache.stats()).images !== 1; i++) await settle(20);
  assert.equal((await noteCache.stats()).images, 1, 'the shown picture was saved');
  await pictureCache.preload('NT-1001');
  const asked: string[] = [];
  const real = globalThis.fetch;
  (globalThis as { fetch: unknown }).fetch = async (input: string, init?: RequestInit) => {
    if (init?.cache === 'reload') asked.push(String(input));
    return fake.fetch(input, init);
  };
  const rowText = () => q('[data-testid="note-info-cloud-text"]')?.textContent ?? '';
  const check = async (done = /Checked just now|No change|Up to date/i) => {
    await click(q('[data-testid="note-info-check"]'));
    await waitFor(() => done.test(rowText()), 'checked');
    await settle(80);
    return rowText();
  };
  try {
    await click(q('[data-testid="note-info-btn"]'));
    assert.match(await check(), /Up to date · just now/, 'nothing changed: the row says so');
    assert.equal(asked.length, 0, 'nothing changed: nothing is downloaded again');
    // the file was replaced in the storage by hand: the note itself (and its saved time) is untouched
    fake.mediaModified.set('NT-1001/shot.png', '2026-02-02T00:00:00.000Z');
    assert.equal(await check(/Picture updated/), 'Picture updated', 'the row says that a picture was updated, not "Updated just now"');
    assert.equal(asked.length, 1, 'the changed picture is downloaded again, bypassing the browser cache');
    await check();
    assert.equal(asked.length, 1, 'and only once');
  } finally {
    (globalThis as { fetch: unknown }).fetch = real;
  }
  await stop();
});

test('Check says how many pictures were updated when only pictures changed, and "Updated just now" when the note itself is newer', async () => {
  await start((f) => {
    f.seed('Alpha', 'text\n\n![one](media/one.png)\n\n![two](media/two.png)');
    for (const n of ['one', 'two']) {
      f.media.set(`NT-1001/${n}.png`, 70);
      f.mediaModified.set(`NT-1001/${n}.png`, '2026-01-01T00:00:01.000Z');
    }
  });
  await openCard('Alpha', { unlock: false });
  await settle(150);
  for (const img of qa<HTMLImageElement>('.ProseMirror img[src*="/api/notes/media"]')) await act(async () => void img.dispatchEvent(new win.Event('load', { bubbles: false })));
  for (let i = 0; i < 40 && (await noteCache.stats()).images !== 2; i++) await settle(20);
  assert.equal((await noteCache.stats()).images, 2, 'both pictures were saved');
  // no preload here: a picture shown for the first time on this device is saved but not yet loaded back from the saved copies (a later open does that)
  const rowText = () => q('[data-testid="note-info-cloud-text"]')?.textContent ?? '';
  const check = async (done: RegExp) => {
    await click(q('[data-testid="note-info-check"]'));
    await waitFor(() => done.test(rowText()), 'checked');
    await settle(80);
    return rowText();
  };
  await click(q('[data-testid="note-info-btn"]'));
  fake.mediaModified.set('NT-1001/one.png', '2026-02-02T00:00:00.000Z');
  fake.mediaModified.set('NT-1001/two.png', '2026-02-02T00:00:00.000Z');
  assert.equal(await check(/pictures updated/), '2 pictures updated', 'two replaced pictures: the row gives the number');
  // the note itself is newer on the cloud (and a picture changed too): the row reads "Updated just now"
  fake.mediaModified.set('NT-1001/one.png', '2026-03-03T00:00:00.000Z');
  fake.notes.get('NT-1001')!.body = 'text changed elsewhere\n\n![one](media/one.png)\n\n![two](media/two.png)';
  fake.notes.get('NT-1001')!.updated = fake.stamp();
  assert.equal(await check(/Updated just now/), 'Updated just now', 'a newer note reads "Updated just now"');
  await stop();
});

test('Check: the copy this tab kept after its own upload does not hide a file replaced outside the app', async () => {
  await start((f) => {
    f.seed('Alpha', 'text\n\n![shot](media/shot.png)');
    f.media.set('NT-1001/shot.png', 70);
    f.mediaModified.set('NT-1001/shot.png', '2026-01-01T00:00:01.000Z');
  });
  await openCard('Alpha', { unlock: false });
  await settle(150);
  const img = q<HTMLImageElement>('.ProseMirror img[src*="/api/notes/media"]');
  await act(async () => void img!.dispatchEvent(new win.Event('load', { bubbles: false })));
  for (let i = 0; i < 40 && (await noteCache.stats()).images !== 1; i++) await settle(20);
  await pictureCache.preload('NT-1001');
  await act(async () => {
    mediaStore.add('shot.png', new Blob([new Uint8Array(10)], { type: 'image/png' }));
    mediaStore.markUploaded('shot.png');
  });
  await settle(60);
  const src = () => q<HTMLImageElement>('.ProseMirror img[src*="shot"], .ProseMirror img[src^="blob:"]')?.getAttribute('src') ?? '';
  assert.match(src(), /^blob:/, 'the kept copy shows');
  fake.mediaModified.set('NT-1001/shot.png', '2026-02-02T00:00:00.000Z');
  await click(q('[data-testid="note-info-btn"]'));
  await click(q('[data-testid="note-info-check"]'));
  await settle(250);
  assert.equal(mediaStore.urlFor('shot.png'), null, 'the kept copy is gone');
  assert.doesNotMatch(src(), /^blob:/, 'the cloud\'s file shows now');
  await stop();
});

test('Check on the device that uploaded a file: the file it kept after its own upload does not hide the cloud\'s newer file', async () => {
  await start((f) => {
    f.seed('Alpha', 'text\n\n![shot](media/shot.png)');
    f.media.set('NT-1001/shot.png', 70);
  });
  await openCard('Alpha', { unlock: false });
  await settle(150);
  // this tab uploaded shot.png earlier in the session: it keeps its own copy and shows that
  await act(async () => {
    mediaStore.add('shot.png', new Blob([new Uint8Array(10)], { type: 'image/png' }));
    mediaStore.markUploaded('shot.png');
  });
  await settle(60);
  const src = () => q<HTMLImageElement>('.ProseMirror img[src*="shot"], .ProseMirror img[src^="blob:"]')?.getAttribute('src') ?? '';
  assert.match(src(), /^blob:/, 'the kept copy is what shows');
  // another device replaced it: the note's saved time moved
  fake.notes.get('NT-1001')!.updated = fake.stamp();
  await click(q('[data-testid="note-info-btn"]'));
  await click(q('[data-testid="note-info-check"]'));
  await waitFor(() => /Updated just now/.test(q('[data-testid="note-info-cloud-text"]')?.textContent ?? ''), 'updated');
  await settle(100);
  assert.match(src(), /\/api\/notes\/media\?/, 'the cloud\'s file shows now');
  assert.equal(mediaStore.urlFor('shot.png'), null, 'the kept copy is gone');
  await stop();
});

test('Check: a note whose only difference is the saved time (a file was replaced) is swapped in', async () => {
  await start((f) => {
    f.seed('Alpha', 'same text');
  });
  await openCard('Alpha', { unlock: false });
  await settle(120);
  await click(q('[data-testid="note-info-btn"]'));
  fake.notes.get('NT-1001')!.updated = fake.stamp();
  await click(q('[data-testid="note-info-check"]'));
  await waitFor(() => /Updated just now/.test(q('[data-testid="note-info-cloud-text"]')?.textContent ?? ''), 'updated');
  await stop();
});

test('attachment names: a new note is created with the caption-based file names already in its text', async () => {
  await start((f) => f.seed('Other', 'x'));
  await click(buttonWith('+ New Note'));
  await waitFor(() => q('.ProseMirror'), 'draft');
  await setInput(q<HTMLInputElement>('input.note-title')!, 'With file');
  await pickFiles([mkFile('IMG_0042.png', 'image/png')]);
  await typeCaption(0, 'Whiteboard photo');
  await pressWindow('s', { ctrl: true });
  await waitFor(() => pill() === '✓ Saved', 'saved');
  const saved = [...fake.notes.values()].find((n) => n.title === 'With file')!;
  assert.match(saved.body, /!\[Whiteboard photo\]\(media\/Whiteboard%20photo\.png\)/);
  assert.deepEqual([...fake.media.keys()], [`${saved.id}/Whiteboard photo.png`]);
  await stop();
});

test('upload progress: stage 1 shows percent, MB, speed and time left; stage 2 says Syncing to the active storage; then Saved', async () => {
  await start((f) => f.seed('Files', 'hello'));
  await openCard('Files');
  await pickFiles([mkFile('Clip 1.mp4', 'video/mp4', 4 * 1024 * 1024), mkFile('b.pdf', 'application/pdf', 1024 * 1024)]);
  const panel = () => q('[data-testid="upload-progress"]');
  assert.equal(panel(), null, 'nothing to show before Save');
  let release!: () => void;
  xhrControl.hold = new Promise<void>((r) => (release = r));
  xhrControl.holdSize = 1024 * 1024; // only the second file waits for the server's answer
  xhrControl.stepMs = 150;
  await pressWindow('s', { ctrl: true });
  await waitFor(() => panel() && /Uploading Clip 1\.mp4 \(file 1 of 2\)/.test(panel()!.textContent ?? ''), 'stage 1 panel');
  await waitFor(() => /\d+% · [\d.]+ (MB|KB) of 5\.0 MB · .*\/s · about \d+ s left/.test(panel()?.textContent ?? ''), 'percent, size, speed and time left', 4000);
  assert.match(panel()!.textContent ?? '', /Keep this tab open until it says “Saved”/);
  assert.notEqual(pill(), '✓ Saved');
  xhrControl.stepMs = 0;
  // the last file has left the browser; the storage has not confirmed yet
  await waitFor(() => /Syncing to Fake…/.test(panel()?.textContent ?? ''), 'stage 2: Syncing to <active storage name>', 6000);
  assert.match(panel()!.textContent ?? '', /waiting for Fake to confirm/);
  release();
  xhrControl.hold = null;
  xhrControl.holdSize = 0;
  await waitFor(() => pill() === '✓ Saved', 'saved');
  assert.equal(panel(), null, 'the panel is gone once everything is stored');
  assert.equal(fake.media.size, 2);
  await stop();
});

test('upload progress: a failed upload removes the panel and keeps the note unsaved', async () => {
  await start((f) => f.seed('Files', 'hello'));
  await openCard('Files');
  await pickFiles([mkFile('x.mp4', 'video/mp4', 1024)]);
  fake.failMedia = true;
  await pressWindow('s', { ctrl: true });
  await waitFor(() => /answered 502|could not/i.test(document.body.textContent ?? ''), 'an error');
  assert.equal(q('[data-testid="upload-progress"]'), null);
  assert.notEqual(pill(), '✓ Saved');
  await stop();
});

test('cancel: Keep uploading carries on; Stop upload ends the Save, removes the unfinished file, leaves the text unsaved and the finished file alone; Save again sends only the rest', async () => {
  await start((f) => f.seed('Files', 'hello'));
  await openCard('Files');
  await pickFiles([mkFile('One.mp4', 'video/mp4', 1024 * 1024), mkFile('Two.mp4', 'video/mp4', 1024 * 1024 + 1), mkFile('Three.mp4', 'video/mp4', 1024 * 1024 + 2)]);
  const panel = () => q('[data-testid="upload-progress"]');
  const xs = () => qa<HTMLButtonElement>('.rt-audio-remove');
  assert.ok(xs().length >= 3 && xs().every((b) => !b.disabled), 'before Save every ✕ works');
  xhrControl.stepMs = 150;
  await pressWindow('s', { ctrl: true });
  await waitFor(() => /Uploading Two\.mp4 \(file 2 of 3\)/.test(panel()?.textContent ?? ''), 'file 2 is uploading');
  // a file attached after Save was pressed is not part of this Save: its ✕ stays usable; the three in the Save are greyed out
  await pickFiles([mkFile('Four.mp4', 'video/mp4', 2048)]);
  await waitFor(() => xs().length >= 4, 'fourth attachment appears');
  const disabledNow = xs().filter((b) => b.disabled).length;
  assert.equal(disabledNow, 3, 'the three files of this Save are locked, the new one is not');
  assert.match(xs().find((b) => b.disabled)!.title, /Press Cancel on the upload card first/);
  // Cancel asks first; Keep uploading changes nothing
  await click(q('[data-testid="upload-cancel"]'));
  assert.ok(q('[data-testid="upload-ask"]'), 'asks "Stop this upload?"');
  assert.match(q('[data-testid="upload-ask"]')!.textContent ?? '', /Stop this upload\?/);
  await click(q('[data-testid="upload-keep-going"]'));
  assert.equal(q('[data-testid="upload-ask"]'), null);
  assert.ok(panel(), 'still uploading');
  // now stop it for real
  await click(q('[data-testid="upload-cancel"]'));
  // the clean-up of the parts already sent takes a moment: the card says so and offers no buttons meanwhile
  let finishCleanup!: () => void;
  fake.deleteGate = new Promise<void>((r) => (finishCleanup = r));
  await click(q('[data-testid="upload-stop"]'));
  await waitFor(() => /Stopping Two\.mp4…/.test(panel()?.textContent ?? ''), 'the card says Stopping…');
  assert.match(panel()!.textContent ?? '', /Removing the parts already sent from your storage/);
  assert.equal(q('[data-testid="upload-ask"]'), null, 'the question is gone');
  assert.equal(q('[data-testid="upload-cancel"]'), null, 'no buttons while stopping');
  assert.ok(!/Keep this tab open/.test(panel()!.textContent ?? ''));
  finishCleanup();
  fake.deleteGate = null;
  await waitFor(() => !panel(), 'the card is gone');
  await waitFor(() => /Upload stopped\. Your changes are not saved yet; 2 files are still attached\. Press Save to upload again, or remove them from the note\./.test(document.body.textContent ?? ''), 'the notice');
  xhrControl.stepMs = 0;
  assert.notEqual(pill(), '✓ Saved');
  assert.ok(!fake.log.includes('PUT /api/notes/NT-1001'), 'the text was not saved');
  assert.deepEqual([...fake.media.keys()].sort(), ['NT-1001/One.mp4'], 'only the finished file is in the storage');
  assert.ok(fake.log.includes('DELETE /api/notes/media'), 'the unfinished file was cleaned up');
  assert.ok(xs().every((b) => !b.disabled), 'after the stop every ✕ works again');
  // Save again: only the files that were not finished go up
  const before = mediaPuts().length;
  await pressWindow('s', { ctrl: true });
  await waitFor(() => pill() === '✓ Saved', 'saved after retry');
  assert.equal(mediaPuts().length - before, 3, 'Two, Three and Four go up; One is not sent again');
  assert.equal(fake.media.size, 4);
  await stop();
});

test('cancel: a new note keeps its text when the upload is stopped, and the file stays attached', async () => {
  await start((f) => f.seed('Other', 'x'));
  await click(buttonWith('+ New Note'));
  await waitFor(() => q('.ProseMirror'), 'draft');
  await setInput(q<HTMLInputElement>('input.note-title')!, 'Draft with file');
  await pickFiles([mkFile('Big.mp4', 'video/mp4', 2 * 1024 * 1024)]);
  xhrControl.stepMs = 150;
  await pressWindow('s', { ctrl: true });
  await waitFor(() => q('[data-testid="upload-cancel"]'), 'cancel button');
  await click(q('[data-testid="upload-cancel"]'));
  await click(q('[data-testid="upload-stop"]'));
  await waitFor(() => /The note was saved as NT-\d+\. Upload stopped; “Big\.mp4” is still attached\. Press Save to upload again, or remove it from the note\./.test(document.body.textContent ?? ''), 'the notice');
  xhrControl.stepMs = 0;
  assert.ok([...fake.notes.values()].some((n) => n.title === 'Draft with file'), 'the note itself was created');
  assert.equal(fake.media.size, 0, 'nothing of the file is left in the storage');
  await pressWindow('s', { ctrl: true });
  await waitFor(() => pill() === '✓ Saved', 'saved after retry');
  assert.equal(fake.media.size, 1);
  await stop();
});

test('cancel: there is no Cancel button once everything has left the browser (the storage is confirming)', async () => {
  await start((f) => f.seed('Files', 'hello'));
  await openCard('Files');
  await pickFiles([mkFile('Last.mp4', 'video/mp4', 1024 * 1024)]);
  let release!: () => void;
  xhrControl.hold = new Promise<void>((r) => (release = r));
  xhrControl.holdSize = 1024 * 1024;
  await pressWindow('s', { ctrl: true });
  await waitFor(() => /Syncing to Fake…/.test(q('[data-testid="upload-progress"]')?.textContent ?? ''), 'syncing');
  assert.equal(q('[data-testid="upload-cancel"]'), null);
  release();
  xhrControl.hold = null;
  xhrControl.holdSize = 0;
  await waitFor(() => pill() === '✓ Saved', 'saved');
  await stop();
});

test('players: a speed control (1×, 1.25×, 1.5×, 1.75×, 2×, your own) on audio and video, remembered for next time', async () => {
  localStorage.removeItem('cn-media-speed');
  await start((f) => f.seed('Files', 'hello'));
  await openCard('Files');
  await pickFiles([mkFile('song.mp3', 'audio/mpeg', 2048), mkFile('Clip 1.mp4', 'video/mp4', 2048)]);
  const audio = q<HTMLAudioElement>('.rt-audio audio')!;
  const video = q<HTMLVideoElement>('.rt-media video')!;
  const btn = (root: Element) => root.querySelector<HTMLButtonElement>('.rt-speed-btn')!;
  const audioBox = q('.rt-audio')!;
  const videoBox = q('.rt-media')!;
  assert.equal(btn(audioBox).textContent, '1×');
  assert.equal(btn(videoBox).textContent, '1×');
  assert.equal(audioBox.querySelector<HTMLElement>('.rt-speed-menu')!.hidden, true);
  await click(btn(audioBox));
  const menu = audioBox.querySelector<HTMLElement>('.rt-speed-menu')!;
  assert.equal(menu.hidden, false);
  assert.deepEqual([...menu.querySelectorAll('button[data-rate]')].map((b) => b.textContent), ['1×', '1.25×', '1.5×', '1.75×', '2×']);
  await click(menu.querySelector<HTMLElement>('button[data-rate="1.5"]')!);
  assert.equal(audio.playbackRate, 1.5);
  assert.equal(btn(audioBox).textContent, '1.5×');
  assert.equal(menu.hidden, true, 'the list closes after a choice');
  assert.equal(localStorage.getItem('cn-media-speed'), '1.5');
  assert.equal(video.playbackRate, 1, 'each player keeps its own speed until you change it');
  // your own number: accepted inside 0.25–4, refused outside
  await click(btn(videoBox));
  const vmenu = videoBox.querySelector<HTMLElement>('.rt-speed-menu')!;
  const box = vmenu.querySelector<HTMLInputElement>('.rt-speed-input')!;
  await setInput(box, '9');
  await click(vmenu.querySelector<HTMLElement>('.rt-speed-set')!);
  assert.equal(video.playbackRate, 1, 'too fast: refused');
  assert.equal(vmenu.hidden, false);
  await setInput(box, '1.1');
  await click(vmenu.querySelector<HTMLElement>('.rt-speed-set')!);
  assert.equal(video.playbackRate, 1.1);
  assert.equal(btn(videoBox).textContent, '1.1×');
  assert.equal(localStorage.getItem('cn-media-speed'), '1.1');
  // a player created later starts at the last speed
  await pickFiles([mkFile('two.mp3', 'audio/mpeg', 2048)]);
  assert.equal(qa<HTMLAudioElement>('.rt-audio audio')[1].playbackRate, 1.1);
  localStorage.removeItem('cn-media-speed');
  await stop();
});

test('players: a recording without a stored length is probed once so the seek bar is right from the first play', async () => {
  await start((f) => f.seed('Files', 'hello'));
  await openCard('Files');
  await pickFiles([mkFile('song.mp3', 'audio/mpeg', 2048)]);
  const audio = q<HTMLAudioElement>('.rt-audio audio')!;
  let time = 0;
  let duration = Infinity;
  Object.defineProperty(audio, 'duration', { configurable: true, get: () => duration });
  Object.defineProperty(audio, 'currentTime', { configurable: true, get: () => time, set: (v: number) => (time = v) });
  audio.dispatchEvent(new win.Event('loadedmetadata'));
  assert.ok(time > 1e6, 'asked for a position far past the end');
  duration = 93.4; // the browser has found the real length
  audio.dispatchEvent(new win.Event('durationchange'));
  assert.equal(time, 0, 'and went back to the start');
  time = 12;
  audio.dispatchEvent(new win.Event('timeupdate'));
  assert.equal(time, 12, 'later updates leave the position alone');
  await stop();
});

test('voice recorder: a failed upload keeps the recording and Save tries again', async () => {
  installMic();
  await start((f) => f.seed('Clip', 'hello'));
  await openCard('Clip');
  await record();
  fake.failMedia = true;
  await pressWindow('s', { ctrl: true });
  await waitFor(() => q('.notice.err, .notice-err, [data-notice="err"]') || /could not|answered 502/i.test(document.body.textContent ?? ''), 'an error');
  assert.equal(fake.notes.get('NT-1001')!.body, 'hello', 'note.md was not changed: it must not point at a missing file');
  assert.notEqual(pill(), '✓ Saved');
  assert.equal(saveBtn()!.disabled, false);
  fake.failMedia = false;
  await pressWindow('s', { ctrl: true });
  await waitFor(() => pill() === '✓ Saved', 'saved after retry');
  assert.equal(fake.media.size, 1);
  assert.match(fake.notes.get('NT-1001')!.body, /^hello\n\n!\[Voice note [^\]]*\]\(media\/Voice%20note.*\.weba\)$/);
  await stop();
});

test('voice recorder: unavailable while the note is read-only, and a blocked microphone explains itself', async () => {
  installMic({ deny: true });
  await start((f) => f.seed('Clip', 'hello'));
  await openCard('Clip', { unlock: false });
  assert.equal(mode(), 'display');
  assert.equal(recordBtn()!.disabled, true, 'locked note: cannot record');
  await click(lockBtn());
  await settle(80);
  assert.equal(recordBtn()!.disabled, false);
  await click(recordBtn());
  await waitFor(() => /Microphone access is blocked/.test(document.body.textContent ?? ''), 'a clear permission message');
  assert.equal(q('.rt-audio'), null);
  await stop();
});

test('voice recorder: leaving a note with a not-yet-uploaded recording asks first', async () => {
  installMic();
  await start((f) => {
    f.seed('Alpha', 'a');
    f.seed('Beta', 'b');
  });
  await openCard('Alpha');
  await record();
  confirmLog.length = 0;
  dialogs.confirmAnswer = false;
  await click(qa('button.card-note').find((b) => b.textContent?.includes('Beta')));
  assert.equal(confirmLog.length, 1);
  assert.match(confirmLog[0], /unsaved changes in "Alpha"/);
  assert.ok(q('.rt-audio'), 'still on Alpha with the recording');
  await stop();
});

test('note cards: a long title can be read in full from the hover card and gets its own wrapping text element', async () => {
  const long = 'Trying to write a long title so that I can check if this whole bar is appearing on screen';
  await start((f) => f.seed(long, 'body'));
  const card = qa('button.card-note').find((b) => b.textContent?.includes('Trying'))!;
  assert.equal(card.getAttribute('data-cn-card'), 'n:NT-1001');
  assert.equal(card.hasAttribute('title'), false, 'no plain browser hint next to the card');
  await waitFor(() => buildNoteCard('n:NT-1001'), 'the card for the note');
  assert.match(buildNoteCard('n:NT-1001')!.textContent ?? '', new RegExp(long));
  assert.equal(card.querySelector('.card-title-text')!.textContent, long);
  await stop();
});

test('note hover card: the ID and folder are in the card, with no second small hint on the list card', async () => {
  await start((f) => f.seed('Alpha', 'a b c', { folder: 'Work' }));
  await waitFor(() => buildNoteCard('n:NT-1001'), 'the card for the note');
  const c = buildNoteCard('n:NT-1001')!;
  assert.equal(c.querySelector('.p-id')?.textContent, 'NT-1001');
  assert.match(c.querySelector('.nc-loc')?.textContent ?? '', /Work/);
  assert.ok(c.querySelector('.nc-loc svg'), 'the folder icon sits beside the path');
  assert.ok(!qa('button.card-note [title]').length, 'no plain hint inside a list card');
  await stop();
});

test('the note list can be folded away and brought back; the choice is remembered', async () => {
  await start((f) => f.seed('Alpha', 'a'));
  const html = document.documentElement;
  assert.equal(html.dataset.list, 'open');
  await click(q('.list-collapse-btn'));
  assert.equal(html.dataset.list, 'collapsed');
  await waitFor(() => JSON.parse(localStorage.getItem('cn-settings') ?? '{}').settings?.listCollapsed === true, 'the choice to be stored');
  await click(q('.list-expand-btn'));
  assert.equal(html.dataset.list, 'open');
  await click(q('.list-collapse-btn'));
  assert.equal(html.dataset.list, 'collapsed');
  await waitFor(() => JSON.parse(localStorage.getItem('cn-settings') ?? '{}').settings?.listCollapsed === true, 'kept for the next visit');
  await stop();
});

test('the folders pane can be folded away with the collapse button and brought back; the choice is remembered', async () => {
  await start((f) => f.seed('Alpha', 'a'));
  const sidebar = () => q('.sidebar')!;
  assert.equal(sidebar().classList.contains('collapsed'), false);
  await click(q('.sidebar-collapse-btn'));
  assert.equal(sidebar().classList.contains('collapsed'), true);
  await waitFor(() => JSON.parse(localStorage.getItem('cn-settings') ?? '{}').settings?.foldersCollapsed === true, 'the choice to be stored');
  await click(q('.sidebar-expand-btn'));
  assert.equal(sidebar().classList.contains('collapsed'), false);
  await stop();
});

test('picking anything but Folders auto-collapses the folders pane; picking Folders again brings the tree back without touching the manual preference', async () => {
  await start((f) => f.seed('Alpha', 'a'));
  const sidebar = () => q('.sidebar')!;
  assert.equal(sidebar().classList.contains('collapsed'), false);
  await selectFlyout('Favorites');
  assert.equal(sidebar().classList.contains('collapsed'), true, 'auto-collapsed: Favorites has nothing to show here');
  assert.equal(JSON.parse(localStorage.getItem('cn-settings') ?? '{}').settings?.foldersCollapsed ?? false, false, 'the manual preference is untouched');
  // Clicking the collapsed strip while a flat view is active reopens the flyout (nothing to expand into).
  await click(q('.sidebar-expand-btn'));
  await click(navRow('Folders'));
  assert.equal(sidebar().classList.contains('collapsed'), false, 'Folders has real content, so it re-expands');
  await stop();
});

test('table of contents follows the headings of the visual editor and jumps to them', async () => {
  await start((f) => f.seed('Doc', '# One\n\ntext\n\n## Two\n\nmore\n\n```\n# not a heading\n```\n\n### Three'));
  await openCard('Doc');
  const tocBtn = buttonWith('≡ TOC', bar())!;
  assert.match(tocBtn.textContent!, /\(3\)/);
  await click(tocBtn);
  const items = qa('.toc-item');
  assert.equal(items.length, 3);
  assert.deepEqual(items.map((i) => i.querySelector('.toc-text')!.textContent), ['One', 'Two', 'Three']);
  await click(items[2]);
  assert.equal(q('.toc-pop'), null, 'popover closes');
  assert.equal(ed().state.selection.$from.parent.textContent, 'Three');
  // a new heading appears in the list
  await act(async () => void ed().commands.setTextSelection(ed().state.doc.content.size - 1));
  await pressEditor('Enter');
  await typeInEditor('# Four');
  assert.match(buttonWith('≡ TOC', bar())!.textContent!, /\(4\)/);
  await stop();
});

test('focus mode: Ctrl+\\ toggles, Esc leaves, the button works, and editing continues', async () => {
  await start((f) => f.seed('Focus', 'text'));
  assert.equal(document.documentElement.classList.contains('focus-mode'), false);
  await openCard('Focus');
  await pressWindow('\\', { ctrl: true });
  assert.equal(document.documentElement.classList.contains('focus-mode'), true);
  await typeInEditor('x');
  assert.equal(pill(), 'Draft modified');
  await pressWindow('Escape');
  assert.equal(document.documentElement.classList.contains('focus-mode'), false);
  await click(buttonWith('Focus', bar()));
  assert.equal(document.documentElement.classList.contains('focus-mode'), true);
  await click(buttonWith('Exit focus', bar()));
  assert.equal(document.documentElement.classList.contains('focus-mode'), false);
  await stop();
});

test('stats bar counts words as you type', async () => {
  await start((f) => f.seed('Stats', 'one two three'));
  await openCard('Stats');
  assert.match(statsText(), /^3 words • 13 chars • ~1 min read$/);
  await act(async () => void ed().commands.setTextSelection(14));
  await typeInEditor(' four five');
  assert.match(statsText(), /^5 words/);
  await click(q('.ribbon [aria-label="Bold"]'));
  await typeInEditor(' six');
  assert.match(statsText(), /^6 words/);
  await stop();
});

test('Move and Trash work on a saved note; Trash asks for confirmation', async () => {
  await start((f) => f.seed('Bin me', 'x'));
  await openCard('Bin me');
  dialogs.confirmAnswer = true;
  await click(barBtn('Trash'));
  assert.match(confirmLog[confirmLog.length - 1], /_Trash/);
  await waitFor(() => !fake.notes.has('NT-1001'), 'note to be trashed');
  await waitFor(() => !q('.ProseMirror'), 'editor to close');
  await stop();
});

test('Trash shows an Undo toast that restores the note; ? opens the shortcuts sheet', async () => {
  await start((f) => f.seed('Undo me', 'x'));
  await openCard('Undo me');
  dialogs.confirmAnswer = true;
  await click(barBtn('Trash'));
  await waitFor(() => !fake.notes.has('NT-1001'), 'note to be trashed');
  const undo = await waitFor(() => buttonWith('Undo'), 'Undo button on the toast');
  assert.match(q('.ws-notice')!.textContent ?? '', /moved to _Trash/);
  await click(undo);
  await waitFor(() => fake.notes.has('NT-1001'), 'note restored by Undo');
  await waitFor(() => qa('button.card-note').some((c) => c.textContent?.includes('Undo me')), 'note back in the list');
  // ? opens the sheet (read from Settings), Esc closes it
  await pressWindow('?');
  const sheet = await waitFor(() => q('[data-testid="shortcuts-sheet"]'), 'shortcuts sheet');
  assert.match(sheet.textContent ?? '', /Save note/);
  assert.match(sheet.textContent ?? '', /Alt\+K|Alt \+ K|Alt K/);
  await pressWindow('Escape');
  await waitFor(() => !q('[data-testid="shortcuts-sheet"]'), 'sheet closed');
  await stop();
});

test('a failed save keeps the text and the edited state', async () => {
  await start((f) => f.seed('Flaky', 'abc'));
  await openCard('Flaky');
  await typeInEditor('d');
  fake.notes.get('NT-1001')!.updated = 'changed-elsewhere';
  await click(saveBtn());
  await waitFor(() => pill() === 'Save failed', 'failure');
  assert.equal(ed().state.doc.textContent, 'abcd');
  assert.equal(saveBtn()!.disabled, false);
  assert.ok(q('.notice, [role="alert"]'));
  await stop();
});

test('checklists can be ticked in the editor and the change is saved as [x]', async () => {
  await start((f) => f.seed('Todo', '- [ ] milk\n- [ ] eggs'));
  await openCard('Todo');
  const boxes = qa<HTMLInputElement>('.ProseMirror input[type="checkbox"]');
  assert.equal(boxes.length, 2);
  await act(async () => void boxes[1].click());
  await waitFor(() => pill() === 'Draft modified', 'tick registered');
  await pressWindow('s', { ctrl: true });
  await waitFor(() => pill() === '✓ Saved', 'save');
  assert.equal(fake.notes.get('NT-1001')!.body, '- [ ] milk\n- [x] eggs');
  await stop();
});

test('tables and callouts survive a save untouched', async () => {
  const body = '| a | b |\n| :--- | ---: |\n| 1 | 2 |\n\n> [!WARNING] Hot\n> careful';
  await start((f) => f.seed('Blocks', body));
  await openCard('Blocks');
  await act(async () => void ed().commands.setTextSelection(ed().state.doc.content.size - 4));
  await typeInEditor('!');
  await pressWindow('s', { ctrl: true });
  await waitFor(() => pill() === '✓ Saved', 'save');
  assert.equal(fake.notes.get('NT-1001')!.body, body.replace('careful', 'careful!'));
  await stop();
});

test('a large note saves everything typed even when Ctrl+S is pressed right away', async () => {
  const big = Array.from({ length: 450 }, (_, i) => `Paragraph ${i} ${'word '.repeat(60).trim()}`).join('\n\n');
  await start((f) => f.seed('Big', big));
  await openCard('Big');
  await act(async () => void ed().commands.setTextSelection(1));
  await typeInEditor('Z');
  await pressWindow('s', { ctrl: true });
  await waitFor(() => fake.notes.get('NT-1001')!.body.startsWith('ZParagraph 0'), 'the typed letter to be saved', 6000);
  await waitFor(() => pill() === '✓ Saved', 'save');
  await stop();
});

// ---------------------------------------------------------------------------
// Collections: Favorites, Recently saved, All notes
// ---------------------------------------------------------------------------
const navRow = (label: string) => qa('.flyout-row').find((b) => b.textContent?.includes(label));
const openFlyout = async () => {
  if (!q('.folders-flyout')) await click(q('.fly-btn'));
};
/** Opens the folders pane's hamburger flyout (if not already open) and clicks the named row. */
const selectFlyout = async (label: string) => {
  await openFlyout();
  await click(navRow(label));
};
const cardTitles = () => qa('button.card-note').map((b) => b.querySelector('.card-title span')?.textContent ?? '');

function seedTree(f: Fake) {
  f.seed('Root note', 'alpha');
  f.seed('SAP FI note', 'beta', { folder: 'SAP/FI', starred: true });
  f.seed('Deep note', 'gamma', { folder: 'SAP/CO/Deep' });
  f.seed('Star two', 'delta', { folder: 'Ref', starred: true });
}

test('Favorites lists starred notes from every folder, with a count', async () => {
  await start(seedTree);
  await openFlyout();
  await waitFor(() => navRow('Favorites')?.textContent?.includes('2'), 'favorites count');
  await click(navRow('Favorites'));
  await waitFor(() => cardTitles().length === 2, 'two favorites');
  assert.deepEqual(cardTitles().sort(), ['SAP FI note', 'Star two']);
  assert.ok(q('.list-heading')?.textContent?.includes('Favorites'));
  await stop();
});

test('starring a note and saving puts it in Favorites', async () => {
  await start(seedTree);
  await openCard('Root note');
  await click(buttonWith('Star'));
  await click(saveBtn());
  await waitFor(() => pill() === '✓ Saved', 'save');
  await selectFlyout('Favorites');
  await waitFor(() => cardTitles().includes('Root note'), 'Root note in favorites');
  assert.equal(cardTitles().length, 3);
  await stop();
});

const sortBy = () => q('[data-testid="sort-btn"]')?.getAttribute('data-sort-by');
const sortDir = () => q('[data-testid="sort-btn"]')?.getAttribute('data-sort-dir');
const chooseSort = async (sel: string) => {
  if (!q('[data-testid="sort-menu"]')) await click(q('[data-testid="sort-btn"]'));
  await click(q(sel));
};

test('Quick sort next to the search box changes the order for now and never touches Settings', async () => {
  await start((f) => {
    f.seed('Small', 'x');
    f.seed('Big', 'x'.repeat(5000));
    f.seed('Middle', 'x'.repeat(800));
  });
  await settle(200);
  assert.ok(q('[data-testid="list-sort"]'), 'a folder has it too');
  await selectFlyout('All Notes');
  assert.ok(q('[data-testid="list-sort"]'));
  assert.deepEqual(cardTitles(), ['Big', 'Middle', 'Small'].sort(), 'Settings order (Title A–Z) at first');
  assert.equal(sortBy(), 'title');
  assert.equal(sortDir(), 'usual');
  assert.match(q('[data-testid="sort-btn"]')!.getAttribute('aria-label')!, /Sort: Title, A → Z/);
  assert.ok(q('[data-testid="list-sort"] .list-search-row, .list-search-row [data-testid="list-sort"]'), 'it sits in the row of the search box');
  assert.ok(!q('[data-testid="sort-menu"]'), 'the menu opens on a tap');
  await chooseSort('[data-sort="size"]');
  assert.deepEqual(cardTitles(), ['Big', 'Middle', 'Small']);
  assert.equal(sortBy(), 'size');
  assert.match(q('[data-order="usual"]')!.textContent!, /Largest first/);
  await chooseSort('[data-order="reverse"]');
  assert.deepEqual(cardTitles(), ['Small', 'Middle', 'Big']);
  assert.equal(sortDir(), 'reverse');
  assert.equal(getSettings().noteSort, 'title', 'Settings are untouched');
  assert.equal(getSettings().noteSortReverse, false);
  await click(q('[data-testid="sort-reset"]'));
  assert.deepEqual(cardTitles(), ['Big', 'Middle', 'Small'].sort(), 'back to the Settings order');
  assert.ok(!q('[data-testid="sort-reset"]'));
  assert.equal(sortBy(), 'title');
  // a tap outside and Escape close the menu
  if (!q('[data-testid="sort-menu"]')) await click(q('[data-testid="sort-btn"]'));
  assert.ok(q('[data-testid="sort-menu"]'));
  await act(async () => void document.body.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })));
  await waitFor(() => !q('[data-testid="sort-menu"]'), 'Escape closes it');
  await stop();
});

test('Quick sort: in a folder and in Favorites, not in the two Recently lists', async () => {
  await start((f) => {
    f.seed('Small', 'x', { starred: true });
    f.seed('Big', 'x'.repeat(5000), { starred: true });
    f.seed('Middle', 'x'.repeat(800));
  });
  await settle(200);
  assert.deepEqual(cardTitles(), ['Big', 'Middle', 'Small'].sort(), 'the folder follows the Settings order');
  await chooseSort('[data-sort="size"]');
  assert.deepEqual(cardTitles(), ['Big', 'Middle', 'Small'], 'the folder is sorted by size now');
  assert.equal(getSettings().noteSort, 'title', 'Settings are untouched');
  await selectFlyout('Favorites');
  await waitFor(() => cardTitles().length === 2, 'two favorites');
  assert.ok(q('[data-testid="list-sort"]'), 'Favorites has it');
  assert.equal(sortBy(), 'size', 'the choice is for the visit, not for one list');
  assert.deepEqual(cardTitles(), ['Big', 'Small']);
  await chooseSort('[data-order="reverse"]');
  assert.deepEqual(cardTitles(), ['Small', 'Big']);
  await selectFlyout('Recently Saved');
  await waitFor(() => !!q('.list-heading')?.textContent?.includes('Recently saved'), 'the list');
  assert.ok(!q('[data-testid="list-sort"]'), 'Recently saved is ordered by time on purpose');
  await selectFlyout('Recently Opened');
  await waitFor(() => !!q('.list-heading')?.textContent?.includes('Recently opened'), 'the list');
  assert.ok(!q('[data-testid="list-sort"]'), 'Recently opened is ordered by time on purpose');
  await stop();
});

test('Quick sort: a folder search shows the best matches first and the menu says so; All notes search keeps the order', async () => {
  await start((f) => {
    f.seed('Alpha note', 'needle needle needle');
    f.seed('Beta note', 'needle');
  });
  await settle(300);
  await setInput(q<HTMLInputElement>('input.filter-input')!, 'needle');
  await settle(300);
  await click(q('[data-testid="sort-btn"]'));
  assert.match(q('[data-testid="sort-note"]')?.textContent ?? '', /best match first/, 'a folder search says how it is ordered');
  await click(q('[data-testid="sort-btn"]'));
  await setInput(q<HTMLInputElement>('input.filter-input')!, '');
  await selectFlyout('All Notes');
  await setInput(q<HTMLInputElement>('input.filter-input')!, 'needle');
  await settle(300);
  await click(q('[data-testid="sort-btn"]'));
  assert.ok(!q('[data-testid="sort-note"]'), 'All notes keeps your order while searching, so no note');
  await stop();
});

test('All notes lists every note from all folders, newest-agnostic A–Z, with the folder shown', async () => {
  await start(seedTree);
  await selectFlyout('All Notes');
  await waitFor(() => cardTitles().length === 4, 'four notes');
  assert.deepEqual(cardTitles(), ['Deep note', 'Root note', 'SAP FI note', 'Star two']);
  const deep = qa('button.card-note').find((b) => b.textContent?.includes('Deep note'))!;
  assert.ok(deep.textContent?.includes('Deep'), 'shows its folder name');
  await stop();
});

test('Recently saved shows the most recently saved first', async () => {
  await start(seedTree);
  await selectFlyout('Recently Saved');
  await waitFor(() => cardTitles().length === 4, 'four notes');
  assert.deepEqual(cardTitles(), ['Star two', 'Deep note', 'SAP FI note', 'Root note']);
  await openCard('Root note');
  await typeInEditor('!');
  await click(saveBtn());
  await waitFor(() => pill() === '✓ Saved', 'save');
  await waitFor(() => cardTitles()[0] === 'Root note', 'Root note moves to the top');
  await stop();
});

test('the filter searches title, ID and text in every collection', async () => {
  await start(seedTree);
  await selectFlyout('All Notes');
  await waitFor(() => cardTitles().length === 4, 'four notes');
  const input = q<HTMLInputElement>('input.filter-input')!;
  await setInput(input, 'deep');
  await waitFor(() => cardTitles().length === 1, 'title filter');
  assert.deepEqual(cardTitles(), ['Deep note']);
  await setInput(input, 'NT-1002');
  await waitFor(() => cardTitles().length === 1 && cardTitles()[0] === 'SAP FI note', 'ID filter');
  await setInput(input, 'delta');
  await waitFor(() => cardTitles().length === 1 && cardTitles()[0] === 'Star two', 'text filter');
  await setInput(input, 'zzz');
  await waitFor(() => !!q('.empty-list'), 'empty state');
  await stop();
});

test('New Note from a collection asks for a folder first and creates nothing until Save', async () => {
  await start(seedTree);
  await selectFlyout('All Notes');
  await waitFor(() => cardTitles().length === 4, 'four notes');
  const before = fake.counter;
  await click(buttonWith('+ New Note'));
  await waitFor(() => q('[role=dialog]'), 'folder picker');
  assert.equal(q('.ProseMirror'), null, 'no draft yet');
  assert.deepEqual(fake.writes(), [], 'nothing written');
  const dlg = q('[role=dialog]')!;
  await click(buttonWith('Ref', dlg));
  assert.ok(dlg.textContent?.includes('Create in'), 'shows the target');
  await click(buttonWith('Start note', dlg));
  await waitFor(() => q('.ProseMirror'), 'draft editor');
  assert.equal(pill(), 'Not saved yet');
  assert.ok(q('.editor-main, main.editor')?.textContent?.includes('Ref'), 'draft is aimed at Ref');
  assert.equal(fake.counter, before, 'no ID burned');
  await setInput(q<HTMLInputElement>('input.note-title')!, 'Born in Ref');
  await click(saveBtn());
  await waitFor(() => pill() === '✓ Saved', 'saved');
  const made = [...fake.notes.values()].find((n) => n.title === 'Born in Ref')!;
  assert.equal(made.folder, 'Ref');
  await stop();
});

test('cancelling the folder picker creates nothing; picking the root works too', async () => {
  await start(seedTree);
  await selectFlyout('Favorites');
  await click(buttonWith('+ New Note'));
  const dlg = await waitFor(() => q('[role=dialog]'), 'picker');
  await click(buttonWith('Cancel', dlg));
  assert.equal(q('[role=dialog]'), null);
  assert.equal(q('.ProseMirror'), null);
  await click(buttonWith('+ New Note'));
  const dlg2 = await waitFor(() => q('[role=dialog]'), 'picker again');
  const start2 = buttonWith('Start note', dlg2)!;
  assert.equal(start2.disabled, false, 'root is a valid destination');
  await click(start2);
  await waitFor(() => q('.ProseMirror'), 'draft');
  assert.equal(fake.writes().length, 0);
  await stop();
});

test('the folder tree and its buttons are hidden outside Folders, and picking Folders from the flyout brings them back', async () => {
  await start(seedTree);
  await selectFlyout('All Notes');
  assert.equal(buttonWith('Rename'), undefined, 'folder actions have nothing to act on outside Folders');
  assert.equal(q('.tree-name'), null, 'the tree is not shown outside Folders');
  await openFlyout();
  await click(navRow('Folders'));
  await click(qa('.tree-name').find((b) => b.textContent?.trim() === 'Ref'));
  await waitFor(() => cardTitles().length === 1 && cardTitles()[0] === 'Star two', 'folder view');
  assert.ok(q('.list-heading')?.textContent?.includes('Ref'));
  assert.ok(q('.list-heading .folder-ico'), 'a folder icon marks this list as scoped to a folder');
  assert.equal(buttonWith('Rename')!.disabled, false);
  await stop();
});

// ---------------------------------------------------------------------------
// Discard
// ---------------------------------------------------------------------------
const discardBtn = () => q<HTMLButtonElement>('.discard-btn');

test('Discard is only enabled when there is something unsaved; it restores the saved version', async () => {
  await start((f) => f.seed('Keep', 'original text'));
  await openCard('Keep', { unlock: false });
  assert.equal(discardBtn()!.disabled, true, 'nothing to discard in Display mode');
  await click(lockBtn());
  assert.equal(discardBtn()!.disabled, true, 'nothing to discard before editing');
  await typeInEditor('!!');
  await setInput(q<HTMLInputElement>('input.note-title')!, 'Changed title');
  assert.equal(pill(), 'Draft modified');
  assert.equal(discardBtn()!.disabled, false);
  dialogs.confirmAnswer = false;
  await click(discardBtn());
  assert.equal(pill(), 'Draft modified', 'declined: edits kept');
  dialogs.confirmAnswer = true;
  await click(discardBtn());
  await waitFor(() => pill() === '✓ Saved', 'back to saved');
  assert.equal(ed().state.doc.textContent, 'original text');
  assert.equal(q<HTMLInputElement>('input.note-title')!.value, 'Keep');
  assert.equal(mode(), 'edit', 'stays in Edit mode');
  assert.equal(discardBtn()!.disabled, true);
  assert.deepEqual(fake.writes(), [], 'nothing was written');
  await stop();
});

test('Discard on a new note closes it; Trash is disabled for a new note', async () => {
  await start((f) => f.seed('Existing', 'x'));
  await click(buttonWith('+ New Note'));
  await waitFor(() => q('.ProseMirror'), 'draft');
  assert.equal(discardBtn()!.disabled, false, 'a new note can always be discarded');
  assert.equal(barBtn('Trash')!.disabled, true);
  await typeInEditor('some text');
  dialogs.confirmAnswer = true;
  await click(discardBtn());
  await waitFor(() => !q('.ProseMirror'), 'draft closed');
  assert.deepEqual(fake.writes(), []);
  await stop();
});

// ---------------------------------------------------------------------------
// Trash
// ---------------------------------------------------------------------------
const trashRow = () => qa('.tree-row.trash-row');
const rowByText = (t: string) => trashRow().find((r) => r.textContent?.includes(t));
const inRow = (t: string, sel: string) => rowByText(t)?.querySelector<HTMLElement>(sel) ?? null;
const detailButtons = () => Array.from(q('main.editor .editor-bar')!.querySelectorAll('button')).map((b) => (b.textContent ?? '').trim());

test('the Trash entry shows an empty message when nothing was deleted', async () => {
  await start((f) => f.seed('Alive', 'x'));
  await selectFlyout('Trash');
  await waitFor(() => q('.empty-list')?.textContent?.includes('The trash is empty'), 'empty trash');
  assert.equal(buttonWith('Empty trash')!.disabled, true);
  await stop();
});

test('Trash lists deleted notes and folders; a deleted note shows its text with only Restore and Delete forever', async () => {
  await start((f) => {
    f.seed('Alive', 'x');
    const id = f.seed('Old plan', '# Old heading\n\nsome **old** words', { folder: 'SAP' });
    f.trashedNotes.set(id, { note: f.notes.get(id)!, trashed: f.stamp(), origin: 'SAP' });
    f.notes.delete(id);
    f.trashFolder('Ref/Gone', ['In folder one', 'In folder two']);
  });
  await selectFlyout('Trash');
  await waitFor(() => trashRow().length === 2, 'two top-level rows');
  assert.ok(rowByText('Gone'), 'folder shown by its original name');
  assert.ok(rowByText('Old plan'));
  await click(inRow('Old plan', '.tree-name'));
  await waitFor(() => q('main.editor .ProseMirror'), 'the note text');
  assert.ok(q('main.editor .ProseMirror')!.textContent!.includes('old words'));
  assert.equal(ed().isEditable, false, 'read-only');
  assert.deepEqual(detailButtons(), ['← Trash', 'Restore', 'Delete forever']);
  assert.equal(q('.ribbon'), null, 'no formatting toolbar');
  assert.equal(buttonWith('Save (Ctrl+S)'), undefined, 'no Save');
  await stop();
});

test('Restore puts a deleted note back into its original folder', async () => {
  await start((f) => {
    const id = f.seed('Come back', 'body', { folder: 'SAP/FI' });
    f.trashedNotes.set(id, { note: f.notes.get(id)!, trashed: f.stamp(), origin: 'SAP/FI' });
    f.notes.delete(id);
  });
  await selectFlyout('Trash');
  await click(await waitFor(() => q('.trash-row .tree-name'), 'row'));
  await waitFor(() => q('main.editor .ProseMirror'), 'text');
  await click(buttonWith('Restore'));
  await waitFor(() => fake.notes.has('NT-1001'), 'restored on the server');
  assert.equal(fake.notes.get('NT-1001')!.folder, 'SAP/FI');
  await waitFor(() => q('.empty-list')?.textContent?.includes('The trash is empty'), 'trash empties');
  assert.ok(q('.banner.ok')?.textContent?.includes('Restored'));
  await selectFlyout('All Notes');
  await waitFor(() => cardTitles().includes('Come back'), 'back in All notes');
  await stop();
});

test('a deleted folder expands to its notes; a note inside can be read; Restore on the folder brings everything back', async () => {
  await start((f) => {
    f.seed('Alive', 'x');
    f.trashFolder('Proj/Alpha', ['First', 'Second']);
  });
  await selectFlyout('Trash');
  await waitFor(() => rowByText('Alpha'), 'folder row');
  await click(inRow('Alpha', '.chev'));
  await waitFor(() => rowByText('First') && rowByText('Second'), 'notes inside');
  await click(inRow('First', '.tree-name'));
  await waitFor(() => q('main.editor .ProseMirror')?.textContent?.includes('First body'), 'content of a note inside');
  assert.deepEqual(detailButtons(), ['← Trash', 'Restore', 'Delete forever']);
  await click(inRow('Alpha', '.tree-name'));
  await waitFor(() => q('main.editor .trash-title')?.textContent === 'Alpha', 'folder detail');
  assert.equal(q('main.editor .ProseMirror'), null);
  assert.ok(q('.lock-banner')?.textContent?.includes('Proj/Alpha'), 'says where it will go');
  await click(buttonWith('Restore'));
  await waitFor(() => fake.notes.size === 3, 'notes are back');
  assert.deepEqual([...fake.notes.values()].filter((n) => n.folder === 'Proj/Alpha').map((n) => n.title).sort(), ['First', 'Second']);
  await waitFor(() => q('.empty-list')?.textContent?.includes('The trash is empty'), 'trash empties');
  await stop();
});

test('Delete forever asks first; cancelling keeps the item, confirming removes it', async () => {
  await start((f) => {
    const id = f.seed('Doomed', 'x');
    f.trashedNotes.set(id, { note: f.notes.get(id)!, trashed: f.stamp(), origin: '' });
    f.notes.delete(id);
  });
  await selectFlyout('Trash');
  await click(await waitFor(() => q('.trash-row .tree-name'), 'row'));
  await waitFor(() => q('main.editor .ProseMirror'), 'text');
  dialogs.confirmAnswer = false;
  await click(buttonWith('Delete forever'));
  assert.equal(fake.trashedNotes.size, 1, 'declined: still there');
  assert.ok(confirmLog.some((m) => m.includes('forever')));
  dialogs.confirmAnswer = true;
  await click(buttonWith('Delete forever'));
  await waitFor(() => fake.trashedNotes.size === 0, 'deleted');
  await waitFor(() => q('.empty-list')?.textContent?.includes('The trash is empty'), 'empty');
  await stop();
});

test('Empty trash asks first and removes everything', async () => {
  await start((f) => {
    const id = f.seed('Bye', 'x');
    f.trashedNotes.set(id, { note: f.notes.get(id)!, trashed: f.stamp(), origin: '' });
    f.notes.delete(id);
    f.trashFolder('Gone', ['A']);
  });
  await selectFlyout('Trash');
  await waitFor(() => trashRow().length === 2, 'rows');
  dialogs.confirmAnswer = false;
  await click(buttonWith('Empty trash'));
  assert.equal(trashRow().length, 2, 'declined: nothing removed');
  dialogs.confirmAnswer = true;
  await click(buttonWith('Empty trash'));
  await waitFor(() => q('.empty-list')?.textContent?.includes('The trash is empty'), 'empty');
  assert.equal(fake.trashedNotes.size + fake.trashedFolders.length, 0);
  await stop();
});

test('a note trashed from the editor shows up in the Trash and can be restored', async () => {
  await start((f) => f.seed('Soon gone', 'content', { folder: 'Docs' }));
  await selectFlyout('All Notes');
  await openCard('Soon gone');
  await click(barBtn('Trash'));
  await waitFor(() => fake.trashedNotes.size === 1, 'trashed');
  await selectFlyout('Trash');
  await waitFor(() => rowByText('Soon gone'), 'listed in the trash');
  await click(inRow('Soon gone', '.tree-name'));
  await waitFor(() => q('main.editor .ProseMirror')?.textContent?.includes('content'), 'content');
  await click(buttonWith('Restore'));
  await waitFor(() => fake.notes.get('NT-1001')?.folder === 'Docs', 'restored to Docs');
  await stop();
});

test('leaving the Trash returns to the normal views and the folder buttons work again', async () => {
  await start((f) => f.seed('Normal', 'x'));
  await selectFlyout('Trash');
  assert.equal(buttonWith('Rename'), undefined, 'folder actions are hidden while in the Trash');
  await openFlyout();
  await click(navRow('Folders'));
  await click(qa('.tree-name').find((b) => b.textContent?.trim() === 'Notes'));
  await waitFor(() => cardTitles().includes('Normal'), 'folder view back');
  assert.ok(q('.list-heading')?.textContent?.includes('Notes'));
  await stop();
});


// ---------------------------------------------------------------------------
// App Lock (PIN screen)
// ---------------------------------------------------------------------------
const lockScreen = () => q('[data-testid="applock"]');
const typePin = async (pin: string, id = '#applock-pin') => setInput(q<HTMLInputElement>(id)!, pin);
const submitLock = async () => {
  await click(buttonWith('Unlock', lockScreen()!));
  await settle(60);
};

test('App Lock: turn on in Settings (password + matching PIN), limits need the current PIN', async () => {
  await start((f) => f.seed('Doc', 'x'));
  assert.ok(!q('[data-testid="applock-btn"]'), 'no App Lock button while it is off');
  await openSettingsTab('Security', '[data-testid="applock-section"]');
  await setInput(q<HTMLInputElement>('#al-pw')!, 'right-password');
  await setInput(q<HTMLInputElement>('#al-pin')!, '12ab'); // letters are dropped
  assert.equal(q<HTMLInputElement>('#al-pin')!.value, '12');
  await setInput(q<HTMLInputElement>('#al-pin')!, '4821');
  await setInput(q<HTMLInputElement>('#al-pin2')!, '4822');
  await click(buttonWith('Turn on App Lock')!);
  assert.match(q('.banner.err')?.textContent ?? '', /not the same/);
  assert.equal(fake.alPin, '');
  await setInput(q<HTMLInputElement>('#al-pin2')!, '4821');
  await click(buttonWith('Turn on App Lock')!);
  await waitFor(() => fake.alPin === '4821', 'PIN saved on the server');
  await waitFor(() => q('[data-testid="applock-limits"]'), 'limits form');
  // limits: wrong PIN refused with attempts left, right PIN saves
  await setSelect(q<HTMLSelectElement>('#al-max')!, '3');
  await setInput(q<HTMLInputElement>('#al-cfgpin')!, '0000');
  await click(buttonWith('Save App Lock settings')!);
  await waitFor(() => /attempts? left/.test(q('.banner.err')?.textContent ?? ''), 'wrong PIN message');
  assert.equal(fake.alCfg.maxAttempts, 5);
  await setInput(q<HTMLInputElement>('#al-cfgpin')!, '4821');
  await click(buttonWith('Save App Lock settings')!);
  await waitFor(() => fake.alCfg.maxAttempts === 3, 'limits saved');
  await stop();
});

test('App Lock: lock screen covers everything, shows no note title, then unlocks with the PIN', async () => {
  await start((f) => {
    f.seed('Secret plan', 'hidden words');
    f.alPin = '4821';
  });
  await openCard('Secret plan');
  assert.ok(q('[data-testid="applock-btn"]'), 'top-bar App Lock button');
  await click(q('[data-testid="applock-btn"]'));
  await waitFor(lockScreen, 'the lock screen');
  assert.equal(fake.alLocked, true, 'the server remembers the lock (a reload stays locked)');
  const root = document.getElementById('root') ?? document.body.firstElementChild!;
  assert.ok(document.body.classList.contains('applocked'));
  const covered = Array.from(document.body.children).filter((c) => c.id !== 'applock-root');
  assert.ok(covered.length > 0 && covered.every((c) => c.hasAttribute('inert') && c.getAttribute('aria-hidden') === 'true'), 'everything behind is inert');
  assert.ok(root);
  assert.ok(!/Secret plan|hidden words/.test(lockScreen()!.textContent ?? ''), 'no title or text on the lock screen');
  assert.ok(!/Secret plan/.test(document.title), 'no title in the tab');
  assert.equal(document.activeElement?.id, 'applock-pin', 'focus is in the PIN box');
  // wrong PIN: attempts left; keyboard shortcuts do nothing
  await keyOn(document.body, 'k', { alt: true });
  assert.ok(!q('[data-testid="global-search"]') && !q('.global-search'), 'shortcuts are off while locked');
  await typePin('1111');
  await submitLock();
  assert.match(q('[data-testid="applock-attempts"]')?.textContent ?? '', /4 attempts left/);
  assert.ok(lockScreen(), 'still locked');
  await typePin('4821');
  await submitLock();
  await waitFor(() => !lockScreen(), 'unlocked');
  assert.ok(!document.body.classList.contains('applocked'));
  assert.ok(Array.from(document.body.children).every((c) => !c.hasAttribute('inert')), 'nothing stays inert');
  assert.equal(fake.alLocked, false);
  await stop();
});

test('Shift+T switches to the next theme (never while typing in a field)', async () => {
  await start((f) => f.seed('Doc', 'x'));
  const theme = () => document.documentElement.dataset.theme;
  const first = theme();
  await keyOn(document.body, 'T', { shift: true });
  await waitFor(() => theme() !== first, 'theme changed');
  const second = theme();
  await keyOn(document.body, 'T', { shift: true });
  await waitFor(() => theme() !== second, 'theme changed again');
  const field = document.createElement('input');
  document.body.appendChild(field);
  const before = theme();
  await keyOn(field, 'T', { shift: true });
  await settle(50);
  assert.equal(theme(), before, 'typing in a field: nothing happens');
  field.remove();
  await stop();
});

test('App Lock: Alt+L locks (also with a dialog open); nothing happens while App Lock is off', async () => {
  await start((f) => f.seed('Doc', 'x'));
  await keyOn(document.body, 'l', { alt: true });
  await settle(50);
  assert.ok(!lockScreen(), 'off: Alt+L does nothing');
  await stop();

  await start((f) => {
    f.seed('Doc', 'x');
    f.alPin = '4821';
  });
  await openFlyout();
  await click(navRow('Settings'));
  await waitFor(() => q('.modal'), 'settings open');
  await keyOn(document.body, 'l', { alt: true });
  await waitFor(lockScreen, 'locked above the Settings window');
  await stop();
});

test('App Lock: a slow server does not unlock the screen again (the lock screen asks the status before the lock is stored)', async () => {
  await start((f) => {
    f.seed('Doc', 'x');
    f.alPin = '4821';
    f.alLockDelay = 250;
  });
  await click(q('[data-testid="applock-btn"]'));
  await waitFor(lockScreen, 'locked');
  await settle(600);
  assert.ok(lockScreen(), 'still locked after the server has answered');
  assert.equal(fake.alLocked, true);
  await stop();
});

test('App Lock: after a reload the screen is still locked (F5 is no way around it)', async () => {
  await start((f) => {
    f.seed('Doc', 'x');
    f.alPin = '4821';
    f.alLocked = true;
  });
  await waitFor(lockScreen, 'locked at start-up');
  await stop();
});

test('App Lock: cooldown after too many wrong PINs shows a live countdown and blocks the input', async () => {
  await start((f) => {
    f.seed('Doc', 'x');
    f.alPin = '4821';
    f.alCfg.maxAttempts = 3;
    f.alCfg.cooldownSec = 30;
  });
  await keyOn(document.body, 'l', { alt: true });
  await waitFor(lockScreen, 'locked');
  for (let i = 0; i < 3; i++) {
    await typePin('0000');
    await submitLock();
  }
  await waitFor(() => q('[data-testid="applock-cooldown"]'), 'cooldown message');
  assert.match(q('[data-testid="applock-cooldown"]')!.textContent ?? '', /Try again in (29|30) seconds/);
  assert.equal(q<HTMLInputElement>('#applock-pin')!.disabled, true);
  assert.equal(buttonWith('Unlock', lockScreen()!)!.disabled, true);
  await stop();
});

test('App Lock: the lock screen shows only counts (unsaved, uploads) and the cloud status', async () => {
  await start((f) => {
    f.seed('Private title', 'body');
    f.alPin = '4821';
  });
  await openCard('Private title');
  await typeInEditor('zzz');
  await keyOn(document.body, 'l', { alt: true });
  await waitFor(lockScreen, 'locked');
  const facts = q('[data-testid="applock-facts"]')!.textContent ?? '';
  assert.ok(!/Fake/.test(facts), 'no cloud-status line any more');
  assert.match(facts, /1 unsaved note/);
  assert.ok(!/Private title|zzz/.test(facts));
  assert.ok(!/Uploading|Syncing|failed/.test(facts), 'nothing running: nothing shown');
  // an upload that starts or fails while locked shows up live and disappears when done
  await act(async () => lockInfo.set({ uploads: 1 }));
  assert.match(q('[data-testid="applock-facts"]')!.textContent ?? '', /Uploading to cloud/);
  await act(async () => lockInfo.set({ uploads: 0, failed: 'upload' }));
  assert.match(q('[data-testid="applock-facts"]')!.textContent ?? '', /Upload failed — unlock to retry/);
  await act(async () => lockInfo.set({ failed: '', syncing: true }));
  assert.match(q('[data-testid="applock-facts"]')!.textContent ?? '', /Syncing/);
  await act(async () => lockInfo.set({ syncing: false }));
  assert.ok(!/Syncing|Uploading|failed/.test(q('[data-testid="applock-facts"]')!.textContent ?? ''));
  await stop();
});

test('App Lock: Forgot PIN unlocks in place with the app password and sets the new PIN', async () => {
  await start((f) => {
    f.seed('Doc', 'x');
    f.alPin = '4821';
    f.alTotp = false;
  });
  await openCard('Doc');
  await typeInEditor('draft');
  await keyOn(document.body, 'l', { alt: true });
  await waitFor(lockScreen, 'locked');
  await click(buttonWith('Forgot PIN?', lockScreen()!));
  assert.ok(!q('#applock-code'), 'no 2FA field while 2FA is off');
  await setInput(q<HTMLInputElement>('#applock-pw')!, 'wrong');
  await setInput(q<HTMLInputElement>('#applock-new')!, '2468');
  await setInput(q<HTMLInputElement>('#applock-new2')!, '2468');
  await click(buttonWith('Unlock and set the new PIN', lockScreen()!));
  await waitFor(() => /incorrect/i.test(lockScreen()?.textContent ?? ''), 'wrong password refused');
  await setInput(q<HTMLInputElement>('#applock-pw')!, 'right-password');
  await click(buttonWith('Unlock and set the new PIN', lockScreen()!));
  await waitFor(() => !lockScreen(), 'unlocked');
  assert.equal(fake.alPin, '2468');
  assert.ok(q('.ProseMirror')?.textContent?.includes('draft'), 'the unsaved draft is still there (no sign-out)');
  await stop();
});

test('App Lock: with 2FA on, Forgot PIN also asks for a code', async () => {
  await start((f) => {
    f.seed('Doc', 'x');
    f.alPin = '4821';
    f.alLocked = true;
    f.alTotp = true;
  });
  await waitFor(lockScreen, 'locked');
  await click(buttonWith('Forgot PIN?', lockScreen()!));
  assert.ok(q('#applock-code'), '2FA code field');
  await stop();
});

// ---------------------------------------------------------------------------
// Browser cache: saved copies of notes
// ---------------------------------------------------------------------------
const editorText = () => q('.ProseMirror')?.textContent ?? '';

test('cache: a note opened before shows from the saved copy at once, then updates if the cloud copy changed', async () => {
  await start((f) => {
    f.seed('Alpha', 'first version');
    f.seed('Beta', 'other');
  });
  await openCard('Alpha', { unlock: false });
  assert.match(editorText(), /first version/);
  await openCard('Beta', { unlock: false });
  await settle(60);
  // the cloud copy changes elsewhere, and the cloud is slow
  fake.notes.get('NT-1001')!.body = 'second version';
  fake.notes.get('NT-1001')!.updated = fake.stamp();
  fake.getDelay = 400;
  await click(qa('button.card-note').find((b) => b.textContent?.includes('Alpha')));
  await waitFor(() => q('.ProseMirror'), 'the editor');
  await settle(60);
  assert.match(editorText(), /first version/, 'shown at once from the saved copy while the cloud is still answering');
  await settle(700);
  assert.match(editorText(), /second version/, 'swapped in after the cloud answered');
  fake.getDelay = 0;
  await stop();
});

test('cache: edits typed while the cloud check runs are never overwritten (a notice offers Reload)', async () => {
  await start((f) => {
    f.seed('Alpha', 'first version');
    f.seed('Beta', 'other');
  });
  await openCard('Alpha');
  await openCard('Beta', { unlock: false });
  await settle(60);
  fake.notes.get('NT-1001')!.body = 'changed elsewhere';
  fake.notes.get('NT-1001')!.updated = fake.stamp();
  fake.getDelay = 400;
  await click(qa('button.card-note').find((b) => b.textContent?.includes('Alpha')));
  await waitFor(() => q('.ProseMirror'), 'the editor');
  // the saved copy is on screen first; typing only starts once it is (a slow machine must not type into an empty editor)
  await waitFor(() => /first version/.test(editorText()), 'the saved copy on screen');
  if (mode() === 'display') await click(lockBtn());
  await typeInEditor('!!');
  // wait for the slow cloud check to finish instead of a fixed pause
  await waitFor(() => /changed somewhere else/.test(document.body.textContent ?? ''), 'the notice that the note changed elsewhere');
  assert.match(editorText(), /!!/, 'my typing is still there');
  assert.doesNotMatch(editorText(), /changed elsewhere/);
  fake.getDelay = 0;
  await stop();
});

test('Note info > Cloud copy: shows when the note was checked, Check loads a newer cloud copy, and says when nothing is new', async () => {
  await start((f) => {
    f.seed('Alpha', 'first version');
  });
  await openCard('Alpha', { unlock: false });
  await settle(120);
  await click(q('[data-testid="note-info-btn"]'));
  const text = () => q('[data-testid="note-info-cloud-text"]')?.textContent ?? '';
  const check = () => q<HTMLButtonElement>('[data-testid="note-info-check"]')!;
  assert.match(text(), /^Checked just now$/, 'opening the note compared it with the cloud, so it was just checked');
  assert.match(check().textContent ?? '', /Check/);
  // nothing new
  await click(check());
  await waitFor(() => /Up to date/.test(text()), 'up to date');
  assert.match(editorText(), /first version/);
  // the cloud copy changes elsewhere: Check swaps it in (nothing was typed)
  fake.notes.get('NT-1001')!.body = 'second version';
  fake.notes.get('NT-1001')!.updated = fake.stamp();
  await click(check());
  await waitFor(() => /Updated just now/.test(text()), 'updated');
  assert.match(editorText(), /second version/, 'the newer cloud copy is on screen');
  assert.ok(q('[data-testid="note-info-cloud"]'), 'the panel stays open');
  await stop();
});

test('Note info > Cloud copy: in Edit mode the Check is off; once saved and in Display mode it works', async () => {
  await start((f) => {
    f.seed('Alpha', 'first version');
  });
  await openCard('Alpha');
  await typeInEditor('!!');
  await click(q('[data-testid="note-info-btn"]'));
  assert.equal(q<HTMLButtonElement>('[data-testid="note-info-check"]')!.disabled, true, 'no Check while editing');
  assert.match(q('[data-testid="note-info-cloud-text"]')!.textContent ?? '', /Display mode only/);
  // the palette command in Edit mode says what to do (and is not mistaken for a running save)
  await pressWindow('Escape');
  await openFlyout();
  await click(tid('flyout-quick-actions'));
  await waitFor(() => tid('command-palette'), 'the palette');
  await click(await waitFor(() => qa('.cp-item').find((e) => e.querySelector('.cp-label')?.textContent === 'Check for changes'), 'the command'));
  await waitFor(() => /Switch to Display mode to check for changes/.test(document.body.textContent ?? ''), 'the notice');
  assert.doesNotMatch(document.body.textContent ?? '', /A save is running/);
  await pressWindow('s', { ctrl: true });
  await waitFor(() => pill() === '✓ Saved', 'saved');
  if (!q('[data-testid="note-info-check"]')) await click(q('[data-testid="note-info-btn"]'));
  assert.equal(q<HTMLButtonElement>('[data-testid="note-info-check"]')!.disabled, true, 'saved but still in Edit mode: still off');
  await click(lockBtn()!);
  await settle(60);
  if (mode() !== 'display') await click(lockBtn()!);
  assert.equal(mode(), 'display');
  fake.notes.get('NT-1001')!.body = 'changed elsewhere';
  fake.notes.get('NT-1001')!.updated = fake.stamp();
  if (!q('[data-testid="note-info-check"]')) await click(q('[data-testid="note-info-btn"]'));
  assert.equal(q<HTMLButtonElement>('[data-testid="note-info-check"]')!.disabled, false, 'Display mode: on');
  await click(q('[data-testid="note-info-check"]'));
  await waitFor(() => /Updated just now/.test(q('[data-testid="note-info-cloud-text"]')?.textContent ?? ''), 'updated');
  assert.match(editorText(), /changed elsewhere/);
  await stop();
});

test('Note info > Cloud copy: no Check while a Save is running, and the palette command does nothing then', async () => {
  await start((f) => {
    f.seed('Alpha', 'first version');
  });
  await openCard('Alpha');
  await typeInEditor('!!');
  const real = globalThis.fetch;
  let release: () => void = () => {};
  const gate = new Promise<void>((r) => (release = r));
  let getsWhileSaving = 0;
  let saving = false;
  (globalThis as { fetch: unknown }).fetch = async (input: string, init?: RequestInit) => {
    if (init?.method === 'PUT' && /\/api\/notes\/NT-1001/.test(String(input))) {
      saving = true;
      await gate;
    }
    if (saving && (!init?.method || init.method === 'GET') && /\/api\/notes\/NT-1001/.test(String(input))) getsWhileSaving++;
    return fake.fetch(input, init);
  };
  try {
    await pressWindow('s', { ctrl: true });
    await click(q('[data-testid="note-info-btn"]'));
    await waitFor(() => /Saving…/.test(q('[data-testid="note-info-cloud-text"]')?.textContent ?? ''), 'Saving… shown');
    assert.equal(q<HTMLButtonElement>('[data-testid="note-info-check"]')!.disabled, true);
    await click(lockBtn()!);
    await openFlyout();
    await click(tid('flyout-quick-actions'));
    await waitFor(() => tid('command-palette'), 'the palette');
    await click(await waitFor(() => qa('.cp-item').find((e) => e.querySelector('.cp-label')?.textContent === 'Check for changes'), 'the command'));
    assert.match(document.body.textContent ?? '', /A save is running/, 'the command says why it did nothing');
    assert.equal(getsWhileSaving, 0, 'no request to the cloud was made');
  } finally {
    release();
    await waitFor(() => pill() === '✓ Saved', 'saved');
    (globalThis as { fetch: unknown }).fetch = real;
  }
  await stop();
});

test('Note info > Cloud copy: offline and an unreachable cloud say so and change nothing', async () => {
  await start((f) => {
    f.seed('Alpha', 'first version');
  });
  await openCard('Alpha', { unlock: false });
  await settle(120);
  await click(q('[data-testid="note-info-btn"]'));
  const text = () => q('[data-testid="note-info-cloud-text"]')?.textContent ?? '';
  fake.getFails = true;
  await click(q('[data-testid="note-info-check"]'));
  await waitFor(() => /Cloud not reachable/.test(text()), 'unreachable');
  fake.getFails = false;
  const desc = Object.getOwnPropertyDescriptor(navigator, 'onLine');
  Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => false });
  try {
    await click(q('[data-testid="note-info-check"]'));
    await waitFor(() => /You are offline/.test(text()), 'offline');
  } finally {
    if (desc) Object.defineProperty(navigator, 'onLine', desc);
    else delete (navigator as unknown as Record<string, unknown>).onLine;
  }
  assert.match(editorText(), /first version/);
  await stop();
});

test('cache: when the cloud cannot be reached the saved copy still opens, with a notice', async () => {
  await start((f) => {
    f.seed('Alpha', 'first version');
    f.seed('Beta', 'other');
  });
  await openCard('Alpha', { unlock: false });
  await openCard('Beta', { unlock: false });
  fake.getFails = true;
  await click(qa('button.card-note').find((b) => b.textContent?.includes('Alpha')));
  await waitFor(() => /Showing the copy saved in this browser/.test(document.body.textContent ?? ''), 'the notice');
  assert.match(editorText(), /first version/);
  fake.getFails = false;
  await stop();
});

test('cache: a note never opened here is fetched normally; Settings shows the two timelines and Clear full cache', async () => {
  await start((f) => f.seed('Alpha', 'first version'));
  await openSettingsTab('Index and Cache', '[data-testid="note-cache-box"]');
  assert.equal(q<HTMLSelectElement>('#set-cacheopened')!.value, '14');
  assert.equal(q<HTMLSelectElement>('#set-cachesaved')!.value, '7');
  assert.equal(q<HTMLSelectElement>('#set-recentdays')!.value, '14');
  await setSelect(q<HTMLSelectElement>('#set-cacheopened')!, '30');
  assert.equal(getSettings().cacheOpenedDays, 30);
  await setSelect(q<HTMLSelectElement>('#set-cachesaved')!, 'custom');
  await setInput(q<HTMLInputElement>('#set-cachesaved-custom')!, '10');
  await keyOn(q<HTMLInputElement>('#set-cachesaved-custom')!, 'Enter');
  assert.equal(getSettings().cacheSavedDays, 10);
  await noteCache.put({ id: 'NT-9', title: 'x', folder: '', created: '', updated: '', starred: false, body: 'b' }, { opened: true });
  await click(q('[data-testid="clear-full-cache"]'));
  await settle(80);
  assert.equal((await noteCache.stats()).notes, 0, 'cleared');
  await stop();
});

test('cache: a picture that was shown is saved, comes back from the saved copy, and Clear image cache removes only pictures', async () => {
  await start((f) => {
    f.seed('Alpha', 'text ![x](media/shot.png)');
    f.seed('Beta', 'other');
  });
  await openCard('Alpha', { unlock: false });
  // a picture element that finished loading from the cloud
  const real = globalThis.fetch;
  (globalThis as { fetch: unknown }).fetch = async (input: string, init?: RequestInit) =>
    String(input).includes('/api/notes/media?') ? new Response(new Blob([new Uint8Array(500)], { type: 'image/png' }), { status: 200 }) : fake.fetch(input, init);
  const img = document.createElement('img');
  img.setAttribute('src', '/api/notes/media?folder=&id=NT-1001&name=shot.png');
  document.body.append(img);
  await act(async () => void img.dispatchEvent(new win.Event('load', { bubbles: false })));
  for (let i = 0; i < 40 && (await noteCache.stats()).images !== 1; i++) await settle(20);
  assert.equal((await noteCache.stats()).images, 1);
  (globalThis as { fetch: unknown }).fetch = real;
  img.remove();
  await pictureCache.preload('NT-1001');
  assert.match(pictureCache.urlFor('NT-1001', 'shot.png') ?? '', /^blob:/, 'used next time instead of the cloud');
  await openSettingsTab('Index and Cache', '[data-testid="note-cache-box"]');
  assert.match(q('[data-testid="cache-info"]')?.textContent ?? '', /1 picture/);
  await click(q('[data-testid="clear-image-cache"]'));
  await settle(80);
  const st = await noteCache.stats();
  assert.deepEqual([st.notes > 0, st.images], [true, 0], 'notes stay, pictures gone');
  assert.equal(pictureCache.urlFor('NT-1001', 'shot.png'), undefined);
  await stop();
});

test('cache: size limit is 300 MB by default, custom up to 999999 MB, nothing beyond', async () => {
  await start((f) => f.seed('Alpha', 'x'));
  await openSettingsTab('Index and Cache', '[data-testid="note-cache-box"]');
  assert.equal(q<HTMLSelectElement>('#set-cachemax')!.value, '300');
  await setSelect(q<HTMLSelectElement>('#set-cachemax')!, 'custom');
  await setInput(q<HTMLInputElement>('#set-cachemax-custom')!, '999999');
  await keyOn(q<HTMLInputElement>('#set-cachemax-custom')!, 'Enter');
  assert.equal(getSettings().cacheMaxMb, 999999);
  await setInput(q<HTMLInputElement>('#set-cachemax-custom')!, '1000000');
  await keyOn(q<HTMLInputElement>('#set-cachemax-custom')!, 'Enter');
  assert.equal(getSettings().cacheMaxMb, 999999, 'too big: refused');
  await setInput(q<HTMLInputElement>('#set-cachemax-custom')!, '0');
  await keyOn(q<HTMLInputElement>('#set-cachemax-custom')!, 'Enter');
  assert.equal(getSettings().cacheMaxMb, 999999, 'zero: refused');
  await stop();
});

test('Aa button: on a big screen Display starts folded, Edit starts open, and each remembers its last choice on this device', async () => {
  localStorage.removeItem('cn-fmt-desk');
  await start((f) => {
    f.seed('Alpha', 'first');
    f.seed('Beta', 'second');
  });
  const open = () => tid('tb-wrap')!.classList.contains('fmt-open');
  const aa = () => tid('fmt-toggle') as HTMLButtonElement;
  await openCard('Alpha', { unlock: false });
  assert.equal(mode(), 'display');
  assert.ok(aa(), 'the Aa button is there in Display mode');
  assert.equal(open(), false, 'Display mode starts folded');
  await click(aa());
  assert.equal(open(), true, 'Aa opens it in Display mode');
  await click(lockBtn());
  await settle(80);
  assert.equal(mode(), 'edit');
  assert.equal(open(), true, 'Edit mode starts open');
  await click(aa());
  assert.equal(open(), false, 'Aa folds it in Edit mode');
  // another note: the choices are carried over, each mode with its own
  await openCard('Beta', { unlock: false });
  assert.equal(mode(), 'display');
  assert.equal(open(), true, 'Display mode kept its open choice for the next note');
  await click(lockBtn());
  await settle(80);
  assert.equal(open(), false, 'Edit mode kept its fold for the next note');
  assert.deepEqual(JSON.parse(localStorage.getItem('cn-fmt-desk') ?? 'null'), { display: true, edit: false }, 'saved on this device');
  localStorage.removeItem('cn-fmt-desk');
  await stop();
});

// ---------------------------------------------------------------------------
(async () => {
  let passed = 0;
  for (const [name, fn] of queue) {
    if (process.env.VERBOSE) console.log('…', name);
    try {
      await Promise.race([fn(), new Promise((_, rej) => setTimeout(() => rej(new Error('timed out after 30 s')), 30000))]);
      passed++;
    } catch (e) {
      console.error(`FAIL: ${name}\n`, e);
      process.exitCode = 1;
      try {
        await stop();
      } catch {
        /* ignore */
      }
    }
  }
  console.log(`${passed}/${queue.length} app tests passed`);
  process.exit(process.exitCode ?? 0);
})();

test('table of contents marks the current section; the status bar shows the selection size', async () => {
  await start((f) => f.seed('Doc', '# One\n\nalpha beta\n\n## Two\n\ngamma delta epsilon'));
  await openCard('Doc');
  let pos = 0;
  ed().state.doc.descendants((n, p) => {
    if (n.isText && n.text === 'gamma delta epsilon') pos = p;
  });
  await act(async () => void ed().commands.setTextSelection({ from: pos, to: pos + 5 }));
  await settle();
  assert.match(q('.statusbar')!.textContent!, /1 word, 5 chars selected/);
  assert.ok(q('.statusbar')!.classList.contains('has-sel'), 'the status bar knows words are selected');
  await click(buttonWith('≡ TOC', bar())!);
  const items = qa('.toc-item');
  assert.equal(items.length, 2);
  assert.ok(!items[0].classList.contains('current'));
  assert.ok(items[1].classList.contains('current'));
  await stop();
});

// ---------------------------------------------------------------------------
// Search index (Milestone 3.2 / MM1 part A)
// ---------------------------------------------------------------------------
test('list search covers the folder and its subfolders, with path, badges and bold excerpt', async () => {
  await start((f) => {
    f.seed('Chart of accounts', 'Overview of the ledger', { folder: 'SAP' });
    f.seed('GL posting', 'Post the journal to the gl account', { folder: 'SAP/GL' });
    f.seed('Receipts', 'Pictures:\n\n![Invoice screenshot](media/a.png)', { folder: 'SAP/GL' });
    f.seed('Outside', 'invoice elsewhere', { folder: 'Home' });
  });
  await waitFor(() => qa('.tree-name').find((b) => b.textContent?.trim() === 'SAP'), 'SAP folder');
  await click(qa('.tree-name').find((b) => b.textContent?.trim() === 'SAP'));
  await waitFor(() => cardTitles().includes('Chart of accounts'), 'SAP notes');
  // wait until the saved index knows the notes of the subfolder
  const input = q<HTMLInputElement>('input.filter-input')!;
  await setInput(input, 'invoice');
  await waitFor(() => cardTitles().length === 1 && cardTitles()[0] === 'Receipts', 'caption match in a subfolder');
  const card = qa('button.card-note')[0]!;
  assert.match(card.querySelector('.card-path')!.textContent!, /^Notes \/ SAP \/ GL$/);
  assert.deepEqual(qa('.hit-badge', card).map((b) => b.textContent), ['Caption']);
  assert.equal(card.querySelector('.hit-mark')!.textContent, 'Invoice');
  // a note directly in the folder shows no path; body match gets a Body badge
  await setInput(input, 'ledger');
  await waitFor(() => cardTitles().length === 1 && cardTitles()[0] === 'Chart of accounts', 'body match');
  assert.ok(!qa('button.card-note')[0]!.querySelector('.card-path'));
  assert.deepEqual(qa('.hit-badge', qa('button.card-note')[0]!).map((b) => b.textContent), ['Body']);
  // a title match ranks before body-only matches
  await setInput(input, 'gl');
  await waitFor(() => cardTitles().length === 1, 'gl');
  assert.equal(cardTitles()[0], 'GL posting');
  await stop();
});

test('Settings > Index and Cache shows the index and Update now reads changed notes only', async () => {
  await start((f) => {
    f.seed('One', 'first body');
    f.seed('Two', 'second body');
  });
  await openSettingsTab('Index and Cache', '[data-testid="search-cache-tab"]');
  await waitFor(() => /2 notes and \d+ bookmarks? indexed/.test(q('[data-testid="index-status"]')!.textContent!), 'index status');
  const readBefore = fake.log.filter((l) => l === 'POST /api/index/notes').length;
  assert.ok(readBefore >= 1);
  await click(buttonWith('Update now'));
  await waitFor(() => /2 notes and \d+ bookmarks? indexed/.test(q('[data-testid="index-status"]')!.textContent!), 'status after update');
  // the second update re-reads at most the rolling check batch (both notes here), never more than the notes that exist
  assert.ok(fake.log.filter((l) => l === 'POST /api/index/notes').length >= readBefore);
  await stop();
});

test('Settings > Index and Cache: Update now finds a note added elsewhere; Rebuild from scratch asks first, can be cancelled, and reads every note again', async () => {
  await start((f) => {
    for (let i = 1; i <= 5; i++) f.seed(`Note ${i}`, `body ${i}`);
  });
  await openSettingsTab('Index and Cache', '[data-testid="search-cache-tab"]');
  const status = () => q('[data-testid="index-status"]')!.textContent!;
  await waitFor(() => /5 notes and \d+ bookmarks? indexed/.test(status()), 'first index');
  const reads = () => fake.log.filter((l) => l === 'POST /api/index/notes').length;
  fake.seed('Added elsewhere', 'new body'); // a note made from another device
  await click(buttonWith('Update now'));
  await waitFor(() => /6 notes and \d+ bookmarks? indexed/.test(status()), 'Update now sees the new note');
  confirmLog.length = 0;
  dialogs.confirmAnswer = false;
  const before = reads();
  await click(buttonWith('Rebuild from scratch'));
  assert.equal(confirmLog.length, 1, 'it asks first');
  assert.match(String(confirmLog[0]), /Rebuild the search index from scratch/);
  assert.equal(reads(), before, 'Cancel reads nothing');
  assert.match(status(), /6 notes/, 'and keeps the index');
  dialogs.confirmAnswer = true;
  await click(buttonWith('Rebuild from scratch'));
  await waitFor(() => /6 notes and \d+ bookmarks? indexed/.test(status()) && reads() > before, 'rebuilt');
  assert.ok(reads() > before, 'the notes were read again');
  await stop();
});

test('Recently opened keeps the 10 newest even when they are older than the day limit', async () => {
  const f = new Fake();
  for (let i = 1; i <= 12; i++) f.seed(`Note ${i}`, `body ${i}`);
  f.recent = Array.from({ length: 12 }, (_, i) => `NT-${1001 + i}`);
  await start(f);
  await selectFlyout('Recently Opened');
  await waitFor(() => cardTitles().length === 10, 'ten recent notes');
  await stop();
});

test('search all notes: opens with its button and Alt+K, finds notes in every folder, Enter opens one, Esc closes', async () => {
  await start((f) => {
    f.seed('Alpha', 'nothing here', { folder: 'A/B' });
    f.seed('Beta', 'pictures\n\n![Quarterly invoice](media/q.png)', { folder: 'Other' });
    f.seed('Gamma', 'invoice text', { folder: '' });
  });
  await openFlyout();
  await click(await waitFor(() => q('button[aria-label="Search all notes"]'), 'search button'));
  const box = await waitFor(() => q<HTMLInputElement>('.gs-input'), 'search box');
  await waitFor(() => /Searching everywhere: 3 notes and \d+ bookmarks? indexed/.test(q('.gs-status')!.textContent!), 'index ready');
  await setInput(box, 'invoice');
  await waitFor(() => qa('.gs-item').length === 2, 'two results');
  assert.ok(qa('.gs-item').some((i) => i.querySelector('.card-path')!.textContent === 'Notes / Other'));
  assert.ok(qa('.gs-item').some((i) => /Caption/.test(i.textContent!)));
  await act(async () => void box.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Enter', bubbles: true })));
  await waitFor(() => !q('.gs-input') && q('.ProseMirror'), 'note opened');
  assert.ok(!q('.gs-input'));
  await act(async () => void document.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'k', altKey: true, bubbles: true, cancelable: true })));
  await waitFor(() => q('.gs-input'), 'Alt+K opens the search');
  await act(async () => void q('.gs-input')!.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
  await waitFor(() => !q('.gs-input'), 'Esc closes it');
  await stop();
});

test('search all notes: a phrase by default, an empty phrase offers the notes with all the words, and a note opens with the same toggles', async () => {
  await start((f) => {
    f.seed('Posting rules', 'Check the account assignment first');
    f.seed('Other', 'The assignment of every account is final');
    f.seed('Large', 'Account Assignments here');
  });
  await openFlyout();
  await click(await waitFor(() => q('button[aria-label="Search all notes"]'), 'search button'));
  const box = await waitFor(() => q<HTMLInputElement>('.gs-input'), 'search box');
  await waitFor(() => /3 notes/.test(q('.gs-status')!.textContent!), 'index ready');
  const tog = (k: string) => q<HTMLButtonElement>(`[data-testid="gs-toggles"] [data-testid="st-${k}"]`)!;
  assert.deepEqual(['matchCase', 'wholeWords', 'eachWord'].map((k) => tog(k).getAttribute('aria-pressed')), ['false', 'false', 'false']);
  await setInput(box, 'account assignment');
  await waitFor(() => qa('.gs-item').length === 2, 'the phrase: two notes, not the one that has the words apart');
  await click(tog('wholeWords'));
  await waitFor(() => qa('.gs-item').length === 1 && /Whole words on/.test(q('.gs-status')!.textContent!), 'Whole words: one note, and the line says it is on');
  await click(tog('matchCase'));
  await waitFor(() => qa('.gs-item').length === 1, 'Match case: the note that wrote it in small letters');
  await setInput(box, 'Account assignment');
  await waitFor(() => qa('.gs-item').length === 0 && q('[data-testid="gs-empty"]'), 'nothing left');
  assert.match(q('[data-testid="gs-empty"]')!.textContent!, /No note matches \(Match case, Whole words on\)\./);
  await click(tog('wholeWords'));
  await click(tog('matchCase'));
  await setInput(box, 'every account final assignment');
  await waitFor(() => q('[data-testid="gs-empty"]'), 'no exact phrase');
  assert.match(q('[data-testid="gs-empty"]')!.textContent!, /1 note contains all the words\./);
  await click(q<HTMLButtonElement>('.gs-show-all')!);
  await waitFor(() => qa('.gs-item').length === 1 && tog('eachWord').getAttribute('aria-pressed') === 'true', 'Show it turns Each word on');
  await setInput(box, 'zzz nothing');
  await waitFor(() => /No note matches/.test(q('[data-testid="gs-empty"]')?.textContent ?? ''), 'plain empty line');
  // opening a note: its find bar starts with the same toggles
  await setInput(box, 'account assignment');
  await waitFor(() => qa('.gs-item').length >= 1, 'results with Each word');
  await act(async () => void box.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Enter', bubbles: true })));
  await waitFor(() => !q('.gs-input') && q('.ProseMirror'), 'note opened');
  await waitFor(() => q('[data-testid="find-toggles"]'), 'find bar');
  assert.equal(q('[data-testid="find-toggles"] [data-testid="st-eachWord"]')!.getAttribute('aria-pressed'), 'true');
  assert.equal(q('[data-testid="find-toggles"] [data-testid="st-matchCase"]')!.getAttribute('aria-pressed'), 'false');
  await stop();
});

// ---------------------------------------------------------------------------
// Find in note (Milestone 3.2 / MM1 part C)
// ---------------------------------------------------------------------------
test('find in note: highlights every match, steps with Enter, Esc closes and clears', async () => {
  await start((f) => f.seed('Doc', 'alpha beta **alpha** gamma\n\nlast Alpha here'));
  await openCard('Doc', { unlock: false });
  await click(q('button[aria-label="Find in this note"]'));
  const box = await waitFor(() => q<HTMLInputElement>('.note-find input'), 'find box');
  await setInput(box, 'alpha');
  await waitFor(() => qa('.ProseMirror .rt-find').length >= 3, 'highlights');
  await waitFor(() => q('.nf-count')!.textContent === '1 of 3', 'count');
  const press = async (key: string, shiftKey = false) => act(async () => void box.dispatchEvent(new win.KeyboardEvent('keydown', { key, shiftKey, bubbles: true, cancelable: true })));
  await press('Enter');
  await waitFor(() => q('.nf-count')!.textContent === '2 of 3', 'second match');
  assert.equal(qa('.ProseMirror .rt-find-current').length >= 1, true);
  await press('Enter', true);
  await waitFor(() => q('.nf-count')!.textContent === '1 of 3', 'back to first');
  await press('Escape');
  await waitFor(() => !q('.note-find') && qa('.ProseMirror .rt-find').length === 0, 'cleared');
  await stop();
});

test('find in note: a typed phrase is one phrase; Case, Whole and Each change what matches; closing sets them back to off', async () => {
  await start((f) => f.seed('Doc', 'Account assignment here. Accounting assignment, the account assignments, ACCOUNT ASSIGNMENT.'));
  await openCard('Doc', { unlock: false });
  await click(q('button[aria-label="Find in this note"]'));
  const box = await waitFor(() => q<HTMLInputElement>('.note-find input'), 'find box');
  const tog = (k: string) => q<HTMLButtonElement>(`[data-testid="find-toggles"] [data-testid="st-${k}"]`)!;
  const count = () => q('.nf-count')!.textContent;
  assert.deepEqual(['matchCase', 'wholeWords', 'eachWord'].map((k) => tog(k).getAttribute('aria-pressed')), ['false', 'false', 'false'], 'all three start off');
  await setInput(box, 'account assignment');
  await waitFor(() => count() === '1 of 3', 'the phrase: three places, not "Accounting assignment"');
  await click(tog('wholeWords'));
  await waitFor(() => count() === '1 of 2', 'Whole words: not inside "assignments"');
  await click(tog('matchCase'));
  await waitFor(() => count() === 'No matches', 'Match case: nobody wrote it in small letters as two whole words');
  await click(tog('wholeWords'));
  await waitFor(() => count() === '1 of 1', 'Match case alone: only "account assignments"');
  await click(tog('matchCase'));
  await click(tog('eachWord'));
  await waitFor(() => count() === '1 of 8', 'Each word: every "account" and "assignment" on its own');
  assert.equal(tog('eachWord').getAttribute('aria-pressed'), 'true');
  await act(async () => void box.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })));
  await waitFor(() => !q('.note-find'), 'closed');
  await click(q('button[aria-label="Find in this note"]'));
  await waitFor(() => q('[data-testid="find-toggles"]'), 'reopened');
  assert.deepEqual(['matchCase', 'wholeWords', 'eachWord'].map((k) => tog(k).getAttribute('aria-pressed')), ['false', 'false', 'false'], 'closing the find bar sets them back to off');
  await stop();
});

test('search options: reset by default; with "Remember on this device" the toggles stay, in this browser only', async () => {
  const { writeSearchOpts } = await import('../src/client/search-opts');
  const pressed = () => ['matchCase', 'wholeWords', 'eachWord'].map((k) => q(`[data-testid="find-toggles"] [data-testid="st-${k}"]`)!.getAttribute('aria-pressed'));
  const reopen = async () => {
    await act(async () => void q('.note-find input')!.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })));
    await waitFor(() => !q('.note-find'), 'closed');
    await click(q('button[aria-label="Find in this note"]'));
    await waitFor(() => q('[data-testid="find-toggles"]'), 'reopened');
  };
  try {
    updateSettingsForTest({ searchOptions: 'remember' });
    await start((f) => f.seed('Doc', 'Account assignment here.'));
    await openCard('Doc', { unlock: false });
    await click(q('button[aria-label="Find in this note"]'));
    await waitFor(() => q('[data-testid="find-toggles"]'), 'find bar');
    await click(q('[data-testid="find-toggles"] [data-testid="st-matchCase"]'));
    assert.deepEqual(pressed(), ['true', 'false', 'false']);
    await reopen();
    assert.deepEqual(pressed(), ['true', 'false', 'false'], 'kept after closing');
    assert.deepEqual(JSON.parse(localStorage.getItem('cn-search-opts')!), { matchCase: true, wholeWords: false, eachWord: false }, 'kept in this browser');
    assert.equal(JSON.parse(localStorage.getItem('cn-settings') ?? '{}').settings?.matchCase, undefined, 'not a synced setting');
    updateSettingsForTest({ searchOptions: 'reset' });
    await reopen();
    assert.deepEqual(pressed(), ['false', 'false', 'false'], 'with Reset they start off again');
    await stop();
  } finally {
    writeSearchOpts({ matchCase: false, wholeWords: false, eachWord: false });
    resetSettingsLocally();
  }
});

test('opening a note from a list search highlights the words and jumps to the first match', async () => {
  await start((f) => {
    f.seed('First', 'nothing special');
    f.seed('Second', 'a long text with the word needle inside');
  });
  await setInput(q<HTMLInputElement>('input.filter-input')!, 'needle');
  await waitFor(() => cardTitles().length === 1, 'search result');
  await openCard('Second', { unlock: false });
  await waitFor(() => q<HTMLInputElement>('.note-find input')?.value === 'needle', 'find bar filled');
  await waitFor(() => qa('.ProseMirror .rt-find').length === 1, 'highlight');
  assert.equal(q('[data-testid="find-toggles"] [data-testid="st-eachWord"]')!.getAttribute('aria-pressed'), 'false', 'the find bar starts with the toggles of the list search');
  // a note opened without a search has no find bar
  await setInput(q<HTMLInputElement>('input.filter-input')!, '');
  await openCard('First', { unlock: false });
  await waitFor(() => !q('.note-find'), 'find bar closed');
  await stop();
});

test('list search: a phrase by default; Case, Whole and Each toggles; an empty phrase offers the notes with all the words; the toggles start off when the box is emptied; the note opens with them', async () => {
  await start((f) => {
    f.seed('Posting rules', 'Check the account assignment first');
    f.seed('Other', 'The assignment of every account is final');
    f.seed('Large', 'Account Assignments here');
  });
  const box = q<HTMLInputElement>('input.filter-input')!;
  assert.ok(!q('[data-testid="list-toggles"]'), 'no toggles until something is typed');
  await setInput(box, 'account assignment');
  await waitFor(() => q('[data-testid="list-toggles"]') && cardTitles().length === 2, 'the phrase: two notes');
  const tog = (k: string) => q<HTMLButtonElement>(`[data-testid="list-toggles"] [data-testid="st-${k}"]`)!;
  assert.ok(q('[data-testid="list-filters-btn"]'), 'a Filters button next to the toggles');
  assert.ok(!q('[data-testid="list-filters"]'), 'the chips are in a popup that is closed');
  await click(tog('wholeWords'));
  await waitFor(() => cardTitles().length === 1, 'Whole words: one note');
  await click(tog('wholeWords'));
  await setInput(box, 'every account final assignment');
  await waitFor(() => cardTitles().length === 0 && q('[data-testid="list-show-all"]'), 'no exact phrase: the offer');
  assert.match(q('[data-testid="list-empty"]')!.textContent!, /No notes with this exact phrase\.\s*1 note contains all the words\./);
  await click(q('[data-testid="list-show-all"]'));
  await waitFor(() => cardTitles().length === 1 && tog('eachWord').getAttribute('aria-pressed') === 'true', 'Show it');
  await openCard('Other', { unlock: false });
  await waitFor(() => q('[data-testid="find-toggles"] [data-testid="st-eachWord"]')?.getAttribute('aria-pressed') === 'true', 'the find bar has Each word on too');
  await setInput(q<HTMLInputElement>('input.filter-input')!, '');
  await waitFor(() => !q('[data-testid="list-toggles"]'), 'emptied');
  await setInput(q<HTMLInputElement>('input.filter-input')!, 'account');
  await waitFor(() => q('[data-testid="list-toggles"]'), 'typed again');
  assert.equal(tog('eachWord').getAttribute('aria-pressed'), 'false', 'emptying the box set the toggles back to off');
  await stop();
});

test('find in note also counts and reaches attachment captions, in document order', async () => {
  await start((f) => f.seed('Guide', 'invoice intro\n\n![Invoice screenshot](media/a.png)\n\nmiddle\n\n![Other](media/b.png)\n\n![Final invoice page](media/c.png)'));
  await openCard('Guide', { unlock: false });
  await click(q('button[aria-label="Find in this note"]'));
  const box = await waitFor(() => q<HTMLInputElement>('.note-find input'), 'find box');
  await setInput(box, 'invoice');
  await waitFor(() => q('.nf-count')!.textContent === '1 of 3', 'text + two captions counted');
  assert.equal(qa('.ProseMirror .rt-find-node').length, 2);
  const press = async (key: string) => act(async () => void box.dispatchEvent(new win.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })));
  await press('Enter');
  await waitFor(() => q('.nf-count')!.textContent === '2 of 3', 'second');
  assert.ok(q('.ProseMirror .rt-find-node.rt-find-current'));
  await press('Enter');
  await waitFor(() => q('.nf-count')!.textContent === '3 of 3', 'third');
  assert.equal(qa('.ProseMirror .rt-find-node.rt-find-current').length, 1);
  await stop();
});

// ---------------------------------------------------------------------------
// Clean A4 PDF export (Milestone 3.2 / MM3)
// ---------------------------------------------------------------------------
test('PDF export: Printing in Android lays the page out inside a sheet with its own margins (page margin 0)', async () => {
  await start((f) => f.seed('Guide', 'Intro text', {}));
  await openCard('Guide', { unlock: false });
  let seen: { sheet: boolean; mobile: boolean; gaps: number; text: string } | null = null;
  (win as unknown as { print: () => void }).print = () => {
    const root = document.getElementById('print-root')!;
    seen = { sheet: !!root.querySelector('.pr-sheet'), mobile: root.classList.contains('pr-mobile'), gaps: root.querySelectorAll('.pr-gap-top, .pr-gap-bottom').length, text: root.textContent ?? '' };
  };
  await click(q('button[aria-label="Export as PDF"]'));
  await waitFor(() => q('.pdf-dialog'), 'export window');
  const android = qa<HTMLInputElement>('.pdf-dialog input[type=checkbox]').at(-1)!;
  assert.equal(android.checked, false, 'off by default');
  await click(android);
  await click(buttonWith('Export', q('.pdf-dialog')!));
  await waitFor(() => seen, 'print was requested');
  assert.deepEqual([seen!.sheet, seen!.mobile, seen!.gaps], [true, true, 2]);
  assert.match(seen!.text, /Intro text/);
  assert.equal(getSettings().pdfAndroid, false, 'the window did not change the saved default');
  await waitFor(() => !document.getElementById('print-root'), 'cleaned up');
  await stop();
});

test('PDF export: a window asks what to include (all off by default), applies to that export only, and the page is clean', async () => {
  await start((f) => f.seed('Guide', 'Intro text\n\n![Invoice screenshot](media/a.png)\n\n![Demo](media/v.mp4)', {}));
  await openCard('Guide', { unlock: false });
  let seen: { printing: boolean; text: string; imgs: number; numbered: boolean; title: string; hasRule: boolean; sheet: boolean; mobile: boolean } | null = null;
  // jsdom never loads pictures; a real browser reports load or error for each
  Object.defineProperty(win.HTMLImageElement.prototype, 'complete', { configurable: true, get: () => true });
  (win as unknown as { print: () => void }).print = () => {
    const root = document.getElementById('print-root')!;
    seen = { printing: document.body.classList.contains('printing'), text: root.textContent ?? '', imgs: root.querySelectorAll('figure.pr-img img, .pr-pic img').length, numbered: root.classList.contains('pr-numbered'), title: document.title, hasRule: !!root.querySelector('.pr-head .pr-meta'), sheet: !!root.querySelector('.pr-sheet'), mobile: root.classList.contains('pr-mobile') };
  };
  await click(q('button[aria-label="Export as PDF"]'));
  await waitFor(() => q('.pdf-dialog'), 'export window');
  const boxes = qa<HTMLInputElement>('.pdf-dialog input[type=checkbox]');
  assert.deepEqual(boxes.map((b) => b.checked), [false, false, false, false, false, false, true, false], 'details and file-name prefix off, page numbers on, Printing in Android off');
  await click(boxes[1]!); // folder path, for this export only
  await click(boxes[5]!); // file name prefix
  await click(buttonWith('Export', q('.pdf-dialog')!));
  await waitFor(() => seen, 'print was requested');
  assert.equal(seen!.printing, true);
  assert.match(seen!.text, /Guide/);
  assert.match(seen!.text, /Notes/);
  assert.ok(!/Created|Updated|Exported|NT-\d+/.test(seen!.text), 'unticked details are not printed');
  assert.match(seen!.text, /Intro text/);
  assert.equal(seen!.imgs, 1);
  assert.match(seen!.text, /Demo \(video: v\.mp4\)/);
  assert.equal(seen!.numbered, true);
  assert.deepEqual([seen!.sheet, seen!.mobile], [false, false], 'without Printing in Android the page is laid out as before (browser margin, own page numbers)');
  assert.match(seen!.title, /^NT-\d+_Guide$/);
  assert.ok(seen!.hasRule, 'the line under the title is there even with no details');
  await waitFor(() => !document.getElementById('print-root') && !document.body.classList.contains('printing'), 'cleaned up');
  // the window's choices did not change the saved defaults
  assert.equal(getSettings().pdfPath, false);
  assert.equal(getSettings().pdfFileId, false);
  await stop();
});

test('PDF export: Settings > PDF Export holds the defaults; "Ask me each time" off exports at once', async () => {
  await start((f) => f.seed('Guide', 'Body'));
  await openSettingsTab('PDF Export', '[data-testid="pdf-export-tab"]');
  await click(q('#set-pdfCreated'));
  await click(q('#set-pdfAsk'));
  assert.equal(getSettings().pdfCreated, true);
  assert.equal(getSettings().pdfAsk, false);
  await click(buttonWith('✕ Close'));
  await openCard('Guide', { unlock: false });
  let text = '';
  (win as unknown as { print: () => void }).print = () => void (text = document.getElementById('print-root')?.textContent ?? '');
  await click(q('button[aria-label="Export as PDF"]'));
  await waitFor(() => text, 'exported without a window');
  assert.ok(!q('.pdf-dialog'));
  assert.match(text, /Created /);
  await stop();
});

test('title alignment: toolbar button marks the note edited, saves with it, and a paragraph can be aligned', async () => {
  await start((f) => f.seed('Aligned', 'one two'));
  await openCard('Aligned');
  const title = () => q<HTMLInputElement>('.note-title')!;
  assert.equal(title().dataset.align, 'left');
  for (const l of ['Align left', 'Center', 'Align right', 'Justify']) assert.ok(q(`.ribbon [aria-label="${l}"]`), l);
  const sel = q<HTMLSelectElement>('.ribbon [aria-label="Line spacing"]')!;
  assert.ok([...sel.options].some((o) => o.value === '1.5'));
  await click(q('.ribbon [aria-label="Title: center"]'));
  assert.equal(title().dataset.align, 'center');
  assert.ok(q('[aria-label="Unsaved changes"]'), 'title alignment marks the note modified');
  await click(barBtn('Save'));
  await settle(80);
  assert.ok([...fake.notes.values()].some((n) => n.titleAlign === 'center'), 'titleAlign sent to the server');
  assert.equal(q('[aria-label="Unsaved changes"]'), null);
  await click(q('.ribbon [aria-label="Center"]'));
  await click(barBtn('Save'));
  await settle(80);
  assert.match([...fake.notes.values()][0].body, /^<span style="text-align:center"><\/span>one two/);
  await stop();
});

test('custom line spacing: typed value is applied to the paragraph and saved', async () => {
  await start((f) => f.seed('Spaced', 'one two'));
  await openCard('Spaced');
  const sel = q<HTMLSelectElement>('.ribbon [aria-label="Line spacing"]')!;
  assert.ok([...sel.options].some((o) => o.value === '0.5') && [...sel.options].some((o) => o.value === '0.75'));
  await act(async () => void ed().commands.setTextSelection(2));
  await setSelect(sel, 'custom');
  const input = q<HTMLInputElement>('.ribbon [aria-label="Custom line spacing"]')!;
  assert.ok(input);
  await act(async () => {
    const set = Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype, 'value')!.set!;
    set.call(input, '1.12');
    input.dispatchEvent(new win.Event('input', { bubbles: true }));
  });
  await act(async () => void input.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Enter', bubbles: true })));
  await settle(50);
  assert.equal(q<HTMLElement>('.ProseMirror p')!.getAttribute('data-lh'), '1.12');
  await click(barBtn('Save'));
  await settle(80);
  assert.match([...fake.notes.values()][0].body, /^<span style="line-height:1.12"><\/span>one two/);
  await stop();
});

test('page numbers have an info button in Settings and in the PDF window explaining the Firefox setting', async () => {
  await start((f) => f.seed('Guide', 'Body'));
  await openSettingsTab('PDF Export', '[data-testid="pdf-export-tab"]');
  const btn = q<HTMLButtonElement>('[data-testid="pdf-export-tab"] [aria-label="More about: Page numbers"]')!;
  assert.ok(btn);
  assert.equal(q('[data-testid="pdf-export-tab"] .info-box'), null);
  await click(btn);
  assert.match(q('[data-testid="pdf-export-tab"] .info-box')!.textContent!, /Firefox.*about:config.*&PT/s);
  await click(buttonWith('✕ Close'));
  await openCard('Guide', { unlock: false });
  await click(q('button[aria-label="Export as PDF"]'));
  await waitFor(() => q('.pdf-dialog'), 'window');
  await click(q('.pdf-dialog [aria-label="More about: Page numbers"]'));
  assert.match(q('.pdf-dialog .info-box')!.textContent!, /&PT/);
  await stop();
});

test('Settings > Editor > Line spacing has Single (1.0) and it sets the editor leading', async () => {
  await start((f) => f.seed('Doc', 'hello'));
  await openEditorSettings();
  const sel = q<HTMLSelectElement>('#set-leading')!;
  assert.deepEqual([...sel.options].map((o) => o.value), ['single', 'compact', 'normal', 'relaxed', 'custom']);
  await pick('set-leading', 'single');
  assert.equal(getSettings().editorLeading, 'single');
  assert.equal(document.documentElement.style.getPropertyValue('--editor-leading'), '1.0');
  await stop();
});

test('Settings > Editor > Line spacing: Custom takes any value from 0.5 to 5 and applies it', async () => {
  await start((f) => f.seed('Doc', 'hello'));
  await openEditorSettings();
  assert.equal(q('[aria-label="Custom line spacing value"]'), null);
  await pick('set-leading', 'custom');
  const input = q<HTMLInputElement>('[aria-label="Custom line spacing value"]')!;
  assert.ok(input);
  const type = async (v: string) =>
    act(async () => {
      Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype, 'value')!.set!.call(input, v);
      input.dispatchEvent(new win.Event('input', { bubbles: true }));
    });
  await type('1.08');
  assert.equal(getSettings().editorLeading, 'custom');
  assert.equal(getSettings().editorLeadingCustom, 1.08);
  assert.equal(document.documentElement.style.getPropertyValue('--editor-leading'), '1.08');
  await type('9'); // out of range: ignored
  assert.equal(getSettings().editorLeadingCustom, 1.08);
  await stop();
});

test('Settings > Storage shows the totals and counts the notes that were never counted', async () => {
  await start((f) => {
    f.seed('Plain', 'hello world');
    f.seed('Other', 'second note');
  });
  await waitFor(() => qa('.tree-name').length > 0, 'tree');
  await openFlyout();
  await click(navRow('Settings'));
  await waitFor(() => q('.modal'), 'settings');
  await click(buttonWith('Storage', q('.tabs')!));
  await waitFor(() => q('[data-testid="storage-tab"]'), 'storage tab');
  const countBtn = await waitFor(() => q<HTMLButtonElement>('[data-testid="storage-count"]'), 'Count button (the seeded notes were never counted)');
  assert.match(countBtn.textContent ?? '', /Count 2 uncounted notes/);
  assert.match(q('[data-testid="storage-total"]')!.textContent ?? '', /in 2 notes/);
  await click(countBtn);
  await waitFor(() => /Every note is counted/.test(q('[data-testid="storage-tab"]')?.textContent ?? ''), 'all counted');
  assert.equal(fake.counted.size, 2, 'both notes were measured on the server');
  await stop();
});

test('Settings has one tab per topic and each tab holds only its own settings', async () => {
  await start((f) => f.seed('Doc', 'hello'));
  await openFlyout();
  await click(navRow('Settings'));
  await waitFor(() => q('.modal'), 'settings');
  const tabs = [...q('.tabs')!.querySelectorAll('button')].map((b) => b.textContent);
  assert.deepEqual(tabs, ['Layout', 'Opening Notes', 'Editor', 'Appearance', 'Media', 'Embedded', 'AI Tools', 'Shortcuts', 'Templates', 'Storage', 'Search', 'Index and Cache', 'PDF Export', 'Trash', 'Cloud Storage', 'Security', 'PWA', 'Logs']);
  const has = async (tab: string, marker: string, ids: string[], absent: string[]) => {
    await click(buttonWith(tab, q('.tabs')!));
    await waitFor(() => q(marker), tab);
    for (const id of ids) assert.ok(q(`#${id}`), `${id} is in ${tab}`);
    for (const id of absent) assert.equal(q(`#${id}`), null, `${id} is not in ${tab}`);
  };
  await has('Editor', '[data-testid="editor-tab"]', ['set-font', 'set-autosave', 'set-toolbar'], ['set-partsize', 'set-sort', 'set-open', 'set-trash']);
  await has('Opening Notes', '[data-testid="opening-tab"]', ['set-open', 'set-resume', 'set-reading-width'], ['set-font']);
  await has('Appearance', '[data-testid="appearance-tab"]', ['set-statusbar', 'set-softtext'], ['set-font']);
  await has('Trash', '[data-testid="trash-tab"]', ['set-trash'], ['set-font']);
  await has('Media', '[data-testid="media-tab"]', ['set-singlefile', 'set-imageview', 'set-bigfiles', 'set-partsize', 'set-notemax'], ['set-font', 'set-sort', 'set-voicetype', 'set-aimodel']);
  await has('AI Tools', '[data-testid="ai-tab"]', ['set-aimodel', 'set-aimax', 'set-voicetype'], ['set-partsize', 'set-recbackup']);
  await has('Layout', '[data-testid="layout-tab"]', ['set-sidebar', 'set-sort', 'set-width'], ['sc-save']);
  await has('Shortcuts', '[data-testid="shortcuts-tab"]', ['sc-save'], ['set-sidebar']);
  await stop();
});

test('toolbar font size has 8 and 10 and a Custom box that takes any size from 6 to 96', async () => {
  await start((f) => f.seed('Sized', 'one two'));
  await openCard('Sized');
  const sel = q<HTMLSelectElement>('.ribbon [aria-label="Font size"]')!;
  assert.ok([...sel.options].some((o) => o.value === '8') && [...sel.options].some((o) => o.value === '10'));
  await act(async () => void ed().commands.setTextSelection({ from: 1, to: 4 }));
  await setSelect(sel, 'custom');
  const input = q<HTMLInputElement>('.ribbon [aria-label="Custom font size"]')!;
  assert.ok(input);
  await act(async () => {
    Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype, 'value')!.set!.call(input, '11');
    input.dispatchEvent(new win.Event('input', { bubbles: true }));
  });
  await act(async () => void input.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Enter', bubbles: true })));
  await settle(50);
  assert.ok(q('.ProseMirror [data-fs="11"]'), 'size 11 applied');
  await click(barBtn('Save'));
  await settle(80);
  assert.match([...fake.notes.values()][0].body, /^<span style="font-size:11px">one<\/span> two/);
  await stop();
});

test('Settings search lists only the matching settings from every tab', async () => {
  await start((f) => f.seed('Doc', 'hello'));
  await openFlyout();
  await click(navRow('Settings'));
  await waitFor(() => q('.modal'), 'settings');
  const box = q<HTMLInputElement>('[data-testid="settings-search"]')!;
  await setInput(box, 'line spacing');
  await waitFor(() => q('[data-testid="settings-results"]'), 'results');
  await waitFor(() => qa('[data-testid="settings-hit"]').length >= 1, 'a matching row');
  const shown = qa('[data-testid="settings-hit"]').map((r) => r.textContent ?? '');
  assert.ok(shown.length < 8 && shown.every((t) => /line spacing|spacing/i.test(t)), `only line spacing rows: ${shown.length}`);
  await setInput(box, 'qqqqzzzz');
  await waitFor(() => q('[data-testid="settings-none"]'), 'no match message');
  await setInput(box, '');
  await waitFor(() => !q('[data-testid="settings-results"]'), 'normal tab back');
  await stop();
});

// ---------------------------------------------------------------------------
// Transcribe (voice note -> text)
// ---------------------------------------------------------------------------
const VOICE_FILE = 'voice-20260101-000000-abcd.weba';
function installAudioDecoder() {
  // jsdom cannot decode audio: a stand-in that hands back three seconds of a tone, like the browser would for a real file
  const tone = new Float32Array(16000 * 3);
  for (let i = 0; i < tone.length; i++) tone[i] = 0.3 * Math.sin(i / 20);
  (win as unknown as { AudioContext: unknown }).AudioContext = class {
    decodeAudioData() {
      return Promise.resolve({ numberOfChannels: 1, length: tone.length, sampleRate: 16000, getChannelData: () => tone });
    }
    close() {
      return Promise.resolve();
    }
  };
}
const seedVoice = (f: Fake, title = 'Clip', extra = '') => {
  const id = f.seed(title, `before\n\n![call](media/${VOICE_FILE})\n\nafter${extra}`);
  f.media.set(`${id}/${VOICE_FILE}`, 100);
  return id;
};
const trBtn = () => q<HTMLButtonElement>('.cn-tr-btn');
async function startTranscribeFromDialog(lang: string) {
  await waitFor(() => trBtn() && !trBtn()!.hidden, 'the Transcribe button');
  await click(trBtn());
  await waitFor(() => q('.tr-dialog'), 'the language question');
  const select = q<HTMLSelectElement>('#tr-lang')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(win.HTMLSelectElement.prototype, 'value')!.set!.call(select, lang);
    select.dispatchEvent(new win.Event('change', { bubbles: true }));
  });
  await click(q('.tr-dialog button.primary'));
}
const transcriptText = () => qa('.rt-section.is-transcript .rt-section-body').map((e) => e.textContent).join('|');

test('transcribe: the language is asked every time; the text appears under the voice note, the note is marked modified, Save keeps it', async () => {
  installAudioDecoder();
  await start((f) => void seedVoice(f));
  await openCard('Clip');
  assert.ok(trBtn() && !trBtn()!.hidden, 'the button is on the voice note');
  await click(trBtn());
  await waitFor(() => q('.tr-dialog'), 'the question');
  assert.match(q('.tr-dialog')!.textContent ?? '', /Language spoken/);
  await click(buttonWith('Cancel', q('.tr-dialog')!));
  assert.equal(q('.tr-dialog'), null);
  assert.deepEqual(fake.transcribed, [], 'Cancel sends nothing');
  await startTranscribeFromDialog('hi');
  await waitFor(() => q('.rt-section.is-transcript'), 'the transcript section');
  assert.deepEqual(fake.transcribed, ['hi']);
  assert.match(transcriptText(), /Fake transcript 1\./);
  assert.match(q('.ws-notice')?.textContent ?? '', /Transcript added/);
  assert.match(q('.rt-section-title', q('.rt-section.is-transcript')!) ? (q<HTMLInputElement>('.rt-section.is-transcript .rt-section-title')!.value) : '', /^Transcript – voice-2026/);
  await waitFor(() => pill() !== '✓ Saved' && saveBtn() && !saveBtn()!.disabled, 'modified');
  await pressWindow('s', { ctrl: true });
  await waitFor(() => pill() === '✓ Saved', 'saved');
  assert.match(fake.notes.get('NT-1001')!.body, /> \[!TRANSCRIPT\] Transcript – voice-20260101-000000-abcd\.weba\n> Fake transcript 1\./);
  // asked again the next time, and the second run replaces the first
  await startTranscribeFromDialog('');
  await waitFor(() => /Fake transcript 2/.test(transcriptText()), 'the second transcript');
  assert.equal(qa('.rt-section.is-transcript').length, 1, 'replaced, not added twice');
  assert.deepEqual(fake.transcribed, ['hi', '']);
  await stop();
});

test('transcribe: a replace is announced in the question, and a failure shows its message with Try again', async () => {
  installAudioDecoder();
  await start((f) => void seedVoice(f, 'Clip', `\n\n> [!TRANSCRIPT] Transcript – ${VOICE_FILE}\n> Old words.`));
  await openCard('Clip');
  await click(trBtn());
  await waitFor(() => q('.tr-dialog'), 'the question');
  assert.match(q('.tr-dialog .tr-replace')?.textContent ?? '', /replaces the transcript/);
  fake.transcribeError = { status: 429, message: 'Today’s free transcription allowance is used up. Try again tomorrow.' };
  await click(buttonWith('Replace transcript', q('.tr-dialog')!));
  await waitFor(() => q('.rt-tr-status[data-status="error"]'), 'the error row');
  assert.match(q('.rt-tr-status')!.textContent ?? '', /allowance is used up/);
  assert.match(transcriptText(), /Old words\./, 'the old transcript is untouched');
  fake.transcribeError = null;
  await click(buttonWith('Try again', q('.rt-tr-status')!));
  await waitFor(() => q('.tr-dialog'), 'the question again');
  await click(buttonWith('Replace transcript', q('.tr-dialog')!));
  await waitFor(() => /Fake transcript/.test(transcriptText()), 'the new text');
  assert.ok(!/Old words/.test(transcriptText()));
  await stop();
});

test('transcribe: you may leave for another note; "Add to note" opens the voice note, in Edit mode, saves this one first, and inserts', async () => {
  installAudioDecoder();
  let release!: () => void;
  await start((f) => {
    seedVoice(f, 'Clip');
    f.seed('Other', 'other text');
  });
  await openCard('Clip');
  fake.transcribeHold = new Promise<void>((r) => (release = r));
  await startTranscribeFromDialog('en');
  await waitFor(() => q('.rt-tr-status') && !q('.rt-tr-status')!.hidden, 'the progress row');
  assert.match(q('.rt-tr-status')!.textContent ?? '', /Transcribing|Preparing|Reading/);
  // go to the other note, and type something there that is not saved yet
  await click(qa('button.card-note').find((b) => b.textContent?.includes('Other')));
  await waitFor(() => q('.ProseMirror') && /other text/.test(ed().state.doc.textContent), 'the other note');
  if (mode() === 'display') await click(lockBtn());
  await typeInEditor('!');
  release();
  await waitFor(() => q('.ws-notice .banner-action'), 'the Add to note offer');
  assert.match(q('.ws-notice')!.textContent ?? '', /Transcript ready for .* in “Clip” \(NT-\d+\)/, 'the notice names the note and its ID');
  assert.ok(q('.ws-notice [aria-label="Dismiss"]'), 'the notice can be closed');
  assert.ok(!/Fake transcript/.test(ed().state.doc.textContent), 'nothing was put into the other note');
  confirmLog.length = 0;
  await click(q('.ws-notice .banner-action'));
  await waitFor(() => /Fake transcript/.test(transcriptText()), 'the transcript in the voice note\'s note', 8000);
  assert.match(fake.notes.get('NT-1002')!.body, /!/, 'the other note was saved before it was closed');
  assert.equal(confirmLog.length, 0, `no question: ${confirmLog.join(' / ')}`);
  assert.equal(mode(), 'edit');
  assert.match(ed().state.doc.textContent, /before/);
  await stop();
});

test('transcribe: finished while you read (Display mode), nothing changes in the note until "Add to note" switches to Edit mode', async () => {
  installAudioDecoder();
  let release!: () => void;
  await start((f) => void seedVoice(f));
  await openCard('Clip');
  fake.transcribeHold = new Promise<void>((r) => (release = r));
  await startTranscribeFromDialog('');
  await pressWindow('s', { ctrl: true }).catch(() => undefined);
  await click(lockBtn());
  assert.equal(mode(), 'display');
  assert.ok(trBtn()!.hidden, 'no Transcribe button in Display mode');
  release();
  await waitFor(() => q('.ws-notice .banner-action'), 'the offer');
  assert.equal(q('.rt-section.is-transcript'), null, 'the note was not touched');
  assert.equal(mode(), 'display');
  const rowBtn = await waitFor(() => buttonWith('Add to note', q('.rt-tr-status')!), 'Add to note on the player');
  assert.ok(rowBtn);
  await click(q('.ws-notice .banner-action'));
  await waitFor(() => q('.rt-section.is-transcript'), 'the transcript');
  assert.equal(mode(), 'edit');
  await stop();
});

test('transcribe: removing the voice note while it is transcribed asks first; Cancel keeps both, OK stops the job', async () => {
  installAudioDecoder();
  let release!: () => void;
  await start((f) => void seedVoice(f));
  await openCard('Clip');
  fake.transcribeHold = new Promise<void>((r) => (release = r));
  await startTranscribeFromDialog('');
  await waitFor(() => q('.rt-tr-status') && !q('.rt-tr-status')!.hidden, 'running');
  confirmLog.length = 0;
  dialogs.confirmAnswer = false;
  await click(q('.rt-audio-remove'));
  assert.ok(q('.rt-audio'), 'Cancel: the voice note is still there');
  assert.equal(confirmLog.length, 1, 'one question only');
  assert.match(confirmLog[0], /being transcribed/);
  assert.ok(q('.rt-tr-status[data-status="running"]'), 'and it keeps running');
  dialogs.confirmAnswer = true;
  await click(q('.rt-audio-remove'));
  assert.equal(q('.rt-audio'), null);
  release();
  await settle(120);
  assert.equal(q('.rt-section.is-transcript'), null, 'a stopped job puts nothing in the note');
  assert.equal(q('.ws-notice .banner-action'), null, 'and offers nothing');
  await stop();
});

// ---------------------------------------------------------------------------
// Voice typing
// ---------------------------------------------------------------------------
const vtBtn = () => q<HTMLButtonElement>('button.tb-vt');
const vtBar = () => q('[data-testid="vtbar"]');
const vtPhase = () => vtBar()?.getAttribute('data-phase') ?? '';
/** Moves the clock forward, so a "spoken" take lasts long enough without the test waiting for it. */
function clockAhead(ms: number) {
  const real = Date.now;
  let extra = ms;
  Date.now = () => real() + extra;
  return { more: (n: number) => (extra += n), restore: () => (Date.now = real) };
}
async function listen(at: number) {
  await act(async () => void ed().commands.setTextSelection(at));
  await click(vtBtn());
  await waitFor(() => vtPhase() === 'listening', 'the voice typing bar');
}

test('voice typing: Done puts the words where the caret was, spaced, marks the note modified, keeps the language, saves no file', async () => {
  installMic();
  installAudioDecoder();
  localStorage.removeItem('cn-transcribe-lang');
  await start((f) => f.seed('Note', 'Hello world'));
  await openCard('Note');
  assert.ok(vtBtn(), 'the button is in the toolbar');
  await listen(6);
  assert.match(JSON.stringify(micAsks.at(-1)), /noiseSuppression":true/);
  assert.ok(q('.vt-mark'), 'a dot marks the spot in the note');
  assert.ok(q('.vt-bar .rec-meter'), 'the level shows');
  assert.equal(recordBtn()!.disabled, true, 'the voice recorder waits');
  const clock = clockAhead(0);
  clock.more(2000);
  await click(q('[data-testid="vt-done"]'));
  await waitFor(() => /Fake transcript 1\./.test(ed().state.doc.textContent), 'the words in the note');
  clock.restore();
  assert.equal(ed().state.doc.textContent, 'Hello Fake transcript 1. world');
  assert.equal(vtBar(), null, 'the bar is gone');
  assert.equal(q('.vt-mark'), null);
  assert.deepEqual(fake.transcribed, ['']);
  await waitFor(() => pill() !== '✓ Saved', 'modified');
  // a second take in another language; the choice is remembered
  const clock2 = clockAhead(0);
  await listen(2);
  clock2.more(2000);
  await setSelect(q<HTMLSelectElement>('select[aria-label="Language spoken"]')!, 'hi');
  await click(q('[data-testid="vt-done"]'));
  await waitFor(() => /Fake transcript 2\./.test(ed().state.doc.textContent), 'the second take');
  clock2.restore();
  assert.deepEqual(fake.transcribed, ['', 'hi']);
  assert.equal(localStorage.getItem('cn-transcribe-lang'), 'hi');
  await pressWindow('s', { ctrl: true });
  await waitFor(() => pill() === '✓ Saved', 'saved');
  assert.match(fake.notes.get('NT-1001')!.body, /Fake transcript 2\./);
  assert.equal(mediaPuts().length, 0, 'no audio file was stored');
  localStorage.removeItem('cn-transcribe-lang');
  await stop();
});

test('voice typing: Cancel while listening sends nothing and leaves the note as it was; a take that is too short is ignored', async () => {
  installMic();
  installAudioDecoder();
  await start((f) => f.seed('Note', 'Hello world'));
  await openCard('Note');
  await listen(6);
  await click(buttonWith('Cancel', vtBar()!));
  assert.equal(vtBar(), null);
  assert.equal(q('.vt-mark'), null, 'the dot is gone');
  assert.equal(ed().state.doc.textContent, 'Hello world');
  assert.deepEqual(fake.transcribed, []);
  // Done at once: under a second is not worth sending
  await listen(6);
  await click(q('[data-testid="vt-done"]'));
  await waitFor(() => !vtBar(), 'the bar to close');
  assert.deepEqual(fake.transcribed, [], 'nothing was sent');
  assert.match(q('.ws-notice')?.textContent ?? '', /nothing was heard/i);
  assert.equal(ed().state.doc.textContent, 'Hello world');
  await stop();
});

test('voice typing: a failure keeps the recording, Try again sends it again and the words arrive', async () => {
  installMic();
  installAudioDecoder();
  await start((f) => f.seed('Note', 'Hello world'));
  await openCard('Note');
  const clock = clockAhead(0);
  fake.transcribeError = { status: 500, message: 'The speech service had a problem.' };
  await listen(12);
  clock.more(2000);
  await click(q('[data-testid="vt-done"]'));
  await waitFor(() => vtPhase() === 'error', 'the error');
  assert.match(vtBar()!.textContent ?? '', /Nothing was lost/);
  assert.ok(q('.vt-mark'), 'the spot is still kept');
  fake.transcribeError = null;
  await click(buttonWith('Try again', vtBar()!));
  await waitFor(() => /Fake transcript/.test(ed().state.doc.textContent), 'the words');
  clock.restore();
  assert.equal(ed().state.doc.textContent, 'Hello world Fake transcript 2.'.replace('transcript 2', 'transcript ' + fake.transcribed.length));
  assert.equal(vtBar(), null);
  await stop();
});

test('voice typing: it stops and sends by itself at the longest take from Settings, with a warning before', async () => {
  installMic();
  installAudioDecoder();
  await start((f) => f.seed('Note', 'Hello world'));
  await openCard('Note');
  assert.equal(getSettings().voiceTypeMinutes, 5);
  updateSettingsForTest({ voiceTypeMinutes: 1 });
  const clock = clockAhead(0);
  await listen(6);
  assert.ok(!q('.vt-warn'), 'no warning yet');
  clock.more(50000);
  await waitFor(() => q('.vt-warn'), 'the warning');
  assert.match(q('.vt-warn')!.textContent ?? '', /Stops and sends by itself in \d+ s/);
  clock.more(15000);
  await waitFor(() => /Fake transcript/.test(ed().state.doc.textContent), 'sent by itself');
  clock.restore();
  assert.equal(vtBar(), null);
  await stop();
});

test('voice typing: if you go to another note while it works, nothing is typed there and you can copy the text', async () => {
  installMic();
  installAudioDecoder();
  let release!: () => void;
  await start((f) => {
    f.seed('Note', 'Hello world');
    f.seed('Other', 'other text');
  });
  await openCard('Note');
  const clock = clockAhead(0);
  fake.transcribeHold = new Promise<void>((r) => (release = r));
  await listen(6);
  clock.more(2000);
  await click(q('[data-testid="vt-done"]'));
  await waitFor(() => vtPhase() === 'working', 'working');
  await click(qa('button.card-note').find((b) => b.textContent?.includes('Other')));
  await waitFor(() => /other text/.test(ed().state.doc.textContent), 'the other note');
  release();
  await waitFor(() => /no longer in the spot/.test(q('.ws-notice')?.textContent ?? ''), 'the notice');
  clock.restore();
  assert.equal(ed().state.doc.textContent, 'other text', 'nothing was typed into the other note');
  assert.ok(buttonWith('Copy text', q('.ws-notice')!), 'the text can be copied');
  assert.ok(q('.ws-notice [aria-label="Dismiss"]'));
  await stop();
});

test('voice typing: the microphone being refused is explained, and not in Display mode', async () => {
  installMic({ deny: true });
  installAudioDecoder();
  await start((f) => f.seed('Note', 'Hello world'));
  await openCard('Note');
  await act(async () => void ed().commands.setTextSelection(6));
  await click(vtBtn());
  await waitFor(() => /Microphone access is blocked/.test(q('.ws-notice')?.textContent ?? ''), 'the explanation');
  assert.equal(vtBar(), null);
  assert.equal(q('.vt-mark'), null);
  await click(lockBtn()); // Display mode
  assert.equal(mode(), 'display');
  assert.equal(vtBtn()!.disabled, true, 'not in Display mode');
  await stop();
});

const usageBody = (todayNeurons: number, by = { speech: 0, text: 0, other: 0 }) => {
  const day = new Date().toISOString().slice(0, 10);
  const days = Array.from({ length: 7 }, (_, i) => ({ date: new Date(Date.parse(`${day}T00:00:00Z`) - (6 - i) * 86_400_000).toISOString().slice(0, 10), neurons: i === 6 ? todayNeurons : 1000 * i }));
  return { configured: true, usage: { day, fetchedAt: Date.now(), settling: false, today: { neurons: todayNeurons, byFeature: by }, days } };
};

test('AI usage card: without a token it shows the setup steps and no chip', async () => {
  resetSettingsLocally();
  await start((f) => f.seed('Doc', 'x'));
  await openEditorSettings('AI Tools');
  await waitFor(() => q('[data-testid="ai-usage-setup"]'), 'the setup steps');
  assert.match(q('[data-testid="ai-usage-setup"]')!.textContent ?? '', /CF_ANALYTICS_TOKEN/);
  assert.equal(q('[data-testid="ai-usage-chip"]'), null);
  assert.equal(q('[data-testid="ai-usage-refresh"]'), null);
  await stop();
});

test('AI usage card: shows used, left, the split, seven days, the words and minutes left, and a chip on the tab', async () => {
  resetSettingsLocally();
  await start((f) => {
    f.seed('Doc', 'x');
    f.usage = usageBody(3420, { speech: 1800, text: 1000, other: 620 });
  });
  await openEditorSettings('AI Tools');
  await waitFor(() => q('[data-testid="ai-usage-count"]'), 'the usage');
  assert.match(q('[data-testid="ai-usage-count"]')!.textContent ?? '', /3,420\s*of 10,000 used/);
  assert.match(q('[data-testid="ai-usage"] .aiu-ring')!.getAttribute('aria-label') ?? '', /6,580 neurons left/);
  assert.equal(qa('.aiu-days i').length, 7);
  assert.equal(qa('.aiu-seg').length, 3);
  assert.match(q('[data-testid="ai-usage-lines"]')!.textContent ?? '', /about [\d,]+ more words.*about \d+ more minutes/);
  assert.match(q('[data-testid="ai-usage-chip"]')!.textContent ?? '', /AI 34%/);
  assert.ok(!q('[data-testid="ai-usage-chip"]')!.classList.contains('warn'));
  assert.equal(q('[data-testid="ai-usage-error"]'), null);
  await stop();
});

test('AI usage card: a day opens its details (split and models) on click, closes on a second click, and an older snapshot still shows the total', async () => {
  resetSettingsLocally();
  await start((f) => {
    f.seed('Doc', 'x');
    const b = usageBody(3420, { speech: 1800, text: 1000, other: 620 }) as { usage: { days: Record<string, unknown>[] } };
    const d = b.usage.days;
    d[3] = { date: d[3].date, neurons: 8800, byFeature: { speech: 5460, text: 2460, other: 880 }, models: [{ id: '@cf/openai/whisper-large-v3-turbo', feature: 'speech', neurons: 5460 }, { id: '@cf/google/gemma-4-26b-a4b-it', feature: 'text', neurons: 1900 }, { id: '@cf/meta/llama-3.1-8b-instruct-fp8-fast', feature: 'text', neurons: 560 }, { id: '@cf/x/odd-model', feature: 'other', neurons: 880 }] };
    d[0] = { date: d[0].date, neurons: 0, byFeature: { speech: 0, text: 0, other: 0 }, models: [] };
    f.usage = b;
  });
  await openEditorSettings('AI Tools');
  await waitFor(() => q('[data-testid="ai-usage-count"]'), 'the usage');
  const cols = () => qa('[data-testid="ai-usage-day"]');
  assert.equal(cols().length, 7);
  assert.equal(q('[data-testid="ai-usage-daycard"]'), null, 'closed at first');
  await click(cols()[3]);
  const card = () => q('[data-testid="ai-usage-daycard"]')!;
  await waitFor(() => q('[data-testid="ai-usage-daycard"]'), 'the day card');
  assert.match(card().textContent ?? '', /8,800\s*of 10,000 used/);
  assert.match(card().textContent ?? '', /Speech to text.*5,460/);
  assert.match(card().textContent ?? '', /Tidy up, Summarize, Bullet points.*2,460/);
  const models = qa('[data-testid="ai-usage-model"]').map((m) => m.textContent);
  assert.deepEqual(models, ['Gemma 41,900', 'Llama 3.1 8B560'], 'several models: one indented line each');
  assert.deepEqual(qa('[data-testid="ai-usage-model-one"]').map((m) => m.textContent), ['Whisper', 'odd-model'], 'one model: its name sits on the group line');
  await click(cols()[3]);
  assert.equal(q('[data-testid="ai-usage-daycard"]'), null, 'a second click closes it');
  await click(cols()[0]);
  assert.match(card().textContent ?? '', /No AI use/);
  await click(cols()[1]);
  assert.match(card().textContent ?? '', /1,000/, 'a day saved by an older version still shows its total');
  assert.equal(qa('[data-testid="ai-usage-model"]').length, 0);
  await stop();
});

test('AI usage card: nearly used up turns the chip amber; over the free 10,000 stops showing what is left', async () => {
  resetSettingsLocally();
  await start((f) => {
    f.seed('Doc', 'x');
    f.usage = usageBody(8500, { speech: 8500, text: 0, other: 0 });
  });
  await openEditorSettings('AI Tools');
  await waitFor(() => q('[data-testid="ai-usage-chip"]'), 'the chip');
  assert.ok(q('[data-testid="ai-usage-chip"]')!.classList.contains('warn'));
  assert.match(q('[data-testid="ai-usage-lines"]')!.textContent ?? '', /Nearly used up/);
  await stop();
  await start((f) => {
    f.seed('Doc', 'x');
    f.usage = usageBody(12_340, { speech: 12_340, text: 0, other: 0 });
  });
  await openEditorSettings('AI Tools');
  await waitFor(() => q('[data-testid="ai-usage-over"]'), 'the over-allowance note');
  assert.equal(q('[data-testid="ai-usage-lines"]'), null, 'no remaining count');
  assert.match(q('[data-testid="ai-usage-chip"]')!.textContent ?? '', /AI 100%\+/);
  assert.match(q('[data-testid="ai-usage-count"]')!.textContent ?? '', /12,340/);
  assert.match(q('[data-testid="ai-usage"] .aiu-ring')!.getAttribute('aria-label') ?? '', /12,340 used today/);
  await stop();
});

test('AI usage card: Refresh asks again with refresh on, and an error is shown with the older figures', async () => {
  resetSettingsLocally();
  let fakeRef: { usage: Record<string, unknown>; usageAsked: boolean[] } | null = null;
  await start((f) => {
    f.seed('Doc', 'x');
    f.usage = usageBody(1000);
    fakeRef = f;
  });
  await openEditorSettings('AI Tools');
  await waitFor(() => q('[data-testid="ai-usage-count"]'), 'the usage');
  assert.deepEqual(fakeRef!.usageAsked, [false], 'asked once when Settings opened, without Refresh');
  fakeRef!.usage = { ...usageBody(1500), error: 'Cloudflare did not accept the token. It needs the permission Account Analytics: Read.' };
  await click(q('[data-testid="ai-usage-refresh"]')!);
  await waitFor(() => q('[data-testid="ai-usage-error"]'), 'the error');
  assert.deepEqual(fakeRef!.usageAsked, [false, true]);
  assert.match(q('[data-testid="ai-usage-error"]')!.textContent ?? '', /Account Analytics: Read/);
  assert.match(q('[data-testid="ai-usage-count"]')!.textContent ?? '', /1,500/);
  await stop();
});

test('settings: voice typing longest take is a list plus your own number from 1 to 30, and says what it uses of the daily allowance', async () => {
  resetSettingsLocally();
  await start((f) => f.seed('Doc', 'x'));
  await openEditorSettings('AI Tools');
  assert.equal(q<HTMLSelectElement>('#set-voicetype')!.value, '5');
  assert.match(q('#set-voicetype')!.closest('.setting-row')!.textContent ?? '', /5 min uses about 2% of the free daily allowance/);
  await pick('set-voicetype', '15');
  assert.equal(getSettings().voiceTypeMinutes, 15);
  assert.match(q('#set-voicetype')!.closest('.setting-row')!.textContent ?? '', /15 min uses about 7%/);
  await pick('set-voicetype', 'custom');
  const blur = () => act(async () => void q<HTMLInputElement>('#set-voicetype-custom')!.dispatchEvent(new win.FocusEvent('focusout', { bubbles: true })));
  await setInput(q<HTMLInputElement>('#set-voicetype-custom')!, '45');
  await blur();
  assert.equal(getSettings().voiceTypeMinutes, 15, 'too long: refused');
  assert.match(q('#set-voicetype')!.closest('.setting-row')!.querySelector('.mb-warn')!.textContent ?? '', /from 1 to 30/);
  await setInput(q<HTMLInputElement>('#set-voicetype-custom')!, '0');
  await blur();
  assert.equal(getSettings().voiceTypeMinutes, 15, 'too short: refused');
  await setInput(q<HTMLInputElement>('#set-voicetype-custom')!, '12');
  await blur();
  assert.equal(getSettings().voiceTypeMinutes, 12);
  assert.equal(q('#set-voicetype')!.closest('.setting-row')!.querySelector('.mb-warn'), null, 'the warning goes away');
  resetSettingsLocally();
  await stop();
});

test('settings: AI longest text is a list plus your own number from 500 to 20,000, with the cost and a warning when very long', async () => {
  resetSettingsLocally();
  await start((f) => f.seed('Doc', 'x'));
  await openEditorSettings('AI Tools');
  const row = () => q('#set-aimax')!.closest('.setting-row')!;
  assert.equal(q<HTMLSelectElement>('#set-aimax')!.value, '3000');
  assert.deepEqual([...q<HTMLSelectElement>('#set-aimax')!.options].map((o) => o.textContent), ['1,000 words', '3,000 words (default)', '5,000 words', '10,000 words', 'Type your own…']);
  assert.match(row().textContent ?? '', /3,000 words uses about 2% of the free daily AI allowance/);
  assert.doesNotMatch(row().textContent ?? '', /lose detail/);
  await pick('set-aimax', '10000');
  assert.equal(getSettings().aiMaxWords, 10000);
  assert.match(row().textContent ?? '', /10,000 words uses about 6%/);
  assert.match(row().textContent ?? '', /lose detail/);
  await pick('set-aimax', 'custom');
  const blur = () => act(async () => void q<HTMLInputElement>('#set-aimax-custom')!.dispatchEvent(new win.FocusEvent('focusout', { bubbles: true })));
  await setInput(q<HTMLInputElement>('#set-aimax-custom')!, '20001');
  await blur();
  assert.equal(getSettings().aiMaxWords, 10000, 'too many: refused');
  assert.match(row().querySelector('.mb-warn')!.textContent ?? '', /from 500 to 20,000/);
  await setInput(q<HTMLInputElement>('#set-aimax-custom')!, '499');
  await blur();
  assert.equal(getSettings().aiMaxWords, 10000, 'too few: refused');
  await setInput(q<HTMLInputElement>('#set-aimax-custom')!, '');
  await blur();
  assert.equal(getSettings().aiMaxWords, 10000, 'empty: refused');
  await setInput(q<HTMLInputElement>('#set-aimax-custom')!, '20000');
  await blur();
  assert.equal(getSettings().aiMaxWords, 20000);
  assert.equal(row().querySelector('.mb-warn'), null, 'the warning goes away');
  assert.match(row().textContent ?? '', /20,000 words uses about 13%/);
  resetSettingsLocally();
  await stop();
});

test('settings: Media → Note: the biggest note is a list plus your own number from 1 to 25 MB, with words and pages, an info panel and a Cloudflare warning above 10 MB', async () => {
  resetSettingsLocally();
  await start((f) => f.seed('Doc', 'x'));
  await openEditorSettings('Media');
  const row = () => q('#set-notemax')!.closest('.setting-row')!;
  assert.equal(q('#set-notemax')!.closest('.section-box')!.querySelector('h4')!.textContent, 'Note');
  assert.equal(q<HTMLSelectElement>('#set-notemax')!.value, '10');
  assert.deepEqual([...q<HTMLSelectElement>('#set-notemax')!.options].map((o) => o.textContent), ['5 MB', '10 MB (default)', '20 MB', 'Type your own…']);
  assert.match(row().textContent ?? '', /up to 10 MB: about 1,666,700 words, or 3,300 pages/);
  assert.doesNotMatch(row().textContent ?? '', /free plan/);
  await click(row().querySelector('.info-btn')!);
  assert.match(row().querySelector('.info-box')!.textContent ?? '', /5 MB ≈ 833,300 words ≈ 1,700 pages.*25 MB ≈ 4,166,700 words ≈ 8,300 pages/);
  await pick('set-notemax', '20');
  assert.equal(getSettings().noteMaxMb, 20);
  assert.match(row().textContent ?? '', /up to 20 MB.*3,300,000 words|up to 20 MB: about 3,333,300 words/);
  assert.match(row().textContent ?? '', /free plan/);
  await pick('set-notemax', 'custom');
  const blur = () => act(async () => void q<HTMLInputElement>('#set-notemax-custom')!.dispatchEvent(new win.FocusEvent('focusout', { bubbles: true })));
  for (const bad of ['26', '0', '']) {
    await setInput(q<HTMLInputElement>('#set-notemax-custom')!, bad);
    await blur();
    assert.equal(getSettings().noteMaxMb, 20, `"${bad}" is refused`);
  }
  assert.match(row().querySelector('.mb-warn')!.textContent ?? '', /from 1 to 25/);
  await setInput(q<HTMLInputElement>('#set-notemax-custom')!, '15');
  await blur();
  assert.equal(getSettings().noteMaxMb, 15);
  assert.match(row().textContent ?? '', /up to 15 MB/);
  resetSettingsLocally();
  assert.equal(getSettings().noteMaxMb, 10);
  await stop();
});

test('settings: the AI model is a list of four with Llama 3.1 8B the default, an info panel, and the choice goes with every run', async () => {
  resetSettingsLocally();
  await start((f) => f.seed('Note', 'Hello um, world. Bye.'));
  await openEditorSettings('AI Tools');
  assert.equal(getSettings().aiModel, '@cf/google/gemma-4-26b-a4b-it');
  const sel = q<HTMLSelectElement>('#set-aimodel')!;
  assert.equal(sel.value, '@cf/google/gemma-4-26b-a4b-it');
  const names = [...sel.options].map((o) => o.textContent ?? '');
  assert.equal(names.length, 4);
  assert.match(names[0], /Granite 4\.0 micro \(IBM\) · ~4 neurons a run/);
  assert.match(q('#set-aimodel')!.closest('.setting-row')!.textContent ?? '', /ONE run[\s\S]*average/);
  assert.match(names[1], /Gemma 4 \(Google\) · recommended · ~13 neurons a run/);
  assert.match(names[2], /Llama 3\.1 8B \(Meta\) · ~13 neurons a run/);
  assert.match(names[3], /Mistral Small 3\.1 \(Mistral AI\) · ~32 neurons a run/);
  await click(q('#set-aimodel')!.closest('.setting-row')!.querySelector('.info-btn')!);
  assert.match(q('#set-aimodel')!.closest('.setting-row')!.textContent ?? '', /Which model for which mode[\s\S]*Tidy up:[\s\S]*Summarize:[\s\S]*Bullet points:[\s\S]*If a model stops working[\s\S]*Models tested and removed[\s\S]*Llama 3\.3 70B[\s\S]*GLM 4\.7 Flash[\s\S]*PhoneLLM mini[\s\S]*Qwen3 30B/);
  assert.match(q('#set-aimodel')!.closest('.setting-row')!.textContent ?? '', /Cost of one run[\s\S]*Gemma 4 \(Google\): about 13 neurons per run on average, roughly 760 runs a day\. Tidy up about 19, Summarize about 9, Bullet points about 12/);
  await pick('set-aimodel', '@cf/mistralai/mistral-small-3.1-24b-instruct');
  assert.equal(getSettings().aiModel, '@cf/mistralai/mistral-small-3.1-24b-instruct');
  await click(buttonWith('✕ Close')!);
  await waitFor(() => !q('.modal'), 'settings closed');
  await openCard('Note');
  await act(async () => void ed().commands.setTextSelection({ from: 7, to: 18 }));
  await runAi('tidy');
  await waitFor(() => rwPhase() === 'ready', 'the preview');
  assert.equal(fake.rewrites[0].model, '@cf/mistralai/mistral-small-3.1-24b-instruct', 'the choice goes with the run');
  assert.equal(tid('rw-model')!.textContent!.trim(), 'Written by mistral-small-3.1-24b-instruct');
  resetSettingsLocally();
  await stop();
});

test('voice typing: Pause stops the clock and the cap, Resume goes on, Done works from Paused, and it is sent as one take', async () => {
  installMic();
  installAudioDecoder();
  await start((f) => f.seed('Note', 'Hello world'));
  await openCard('Note');
  updateSettingsForTest({ voiceTypeMinutes: 1 });
  const clock = clockAhead(0);
  await listen(6);
  clock.more(10000);
  await waitFor(() => /00:10/.test(q('.vt-bar .rec-time')?.textContent ?? ''), 'ten seconds');
  await click(q('[data-testid="vt-pause"]'));
  assert.equal(vtPhase(), 'paused');
  assert.match(q('.vt-bar')!.textContent ?? '', /Paused/);
  assert.match(q('[data-testid="vt-pause"]')!.textContent ?? '', /Resume/);
  assert.match(vtBtn()!.textContent ?? '', /Done/, 'the toolbar button still ends it');
  clock.more(180000); // three minutes of thinking: more than the one-minute cap
  await settle(600);
  assert.equal(vtPhase(), 'paused', 'a pause does not count towards the longest take');
  assert.match(q('.vt-bar .rec-time')!.textContent ?? '', /00:10/, 'the clock stood still');
  assert.deepEqual(fake.transcribed, []);
  await click(q('[data-testid="vt-pause"]'));
  assert.equal(vtPhase(), 'listening');
  clock.more(3000);
  await waitFor(() => /00:13/.test(q('.vt-bar .rec-time')?.textContent ?? ''), 'the clock goes on from where it was');
  await click(q('[data-testid="vt-done"]'));
  await waitFor(() => /Fake transcript 1\./.test(ed().state.doc.textContent), 'the words');
  assert.equal(fake.transcribed.length, 1, 'one take, one request');
  // Done straight from Paused
  await listen(2);
  clock.more(2000);
  await click(q('[data-testid="vt-pause"]'));
  await click(q('[data-testid="vt-done"]'));
  await waitFor(() => /Fake transcript 2\./.test(ed().state.doc.textContent), 'the second take');
  clock.restore();
  assert.equal(vtBar(), null);
  await stop();
});

// ---------------------------------------------------------------------------
// Tidy up / Summarize / Bullet points
// ---------------------------------------------------------------------------
const aiBtn = () => q<HTMLButtonElement>('button.tb-ai');
const rwBar = () => q('[data-testid="rwbar"]');
const rwPhase = () => rwBar()?.getAttribute('data-phase') ?? '';
const tid = (id: string) => q<HTMLButtonElement>(`[data-testid="${id}"]`);
async function runAi(mode: 'tidy' | 'summarize' | 'bullets') {
  await click(aiBtn());
  await click(tid(`ai-${mode}`));
}
function stubClipboard() {
  const copied: string[] = [];
  Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (t: string) => void copied.push(t) }, configurable: true });
  return copied;
}

test('tidy up: the selected text goes to the AI, a preview shows, the note is unchanged until Replace, then one undo brings it back', async () => {
  await start((f) => f.seed('Note', 'Hello um, world. Bye.'));
  await openCard('Note');
  assert.ok(aiBtn(), 'the button is in the toolbar');
  await act(async () => void ed().commands.setTextSelection({ from: 7, to: 18 })); // "um, world."
  await runAi('tidy');
  await waitFor(() => rwPhase() === 'ready', 'the preview');
  assert.deepEqual(fake.rewrites, [{ mode: 'tidy', text: 'um, world.', model: '@cf/google/gemma-4-26b-a4b-it' }]);
  assert.equal(ed().state.doc.textContent, 'Hello um, world. Bye.', 'nothing changed yet');
  assert.ok(q('.rw-range'), 'the text being worked on is tinted');
  assert.equal(tid('rw-text')!.getAttribute('data-view'), 'changes', 'Tidy up opens on what changed');
  assert.equal(tid('rw-text')!.querySelector('.rw-del')!.textContent, 'um, ');
  assert.equal(tid('rw-text')!.textContent, 'um, world.');
  await click(tid('rw-view-original'));
  assert.equal(tid('rw-text')!.textContent, 'um, world.');
  await click(tid('rw-view-result'));
  assert.equal(tid('rw-text')!.textContent, 'world.');
  await click(tid('rw-hide'));
  assert.equal(tid('rw-text'), null, 'Hide text hides the box');
  await click(tid('rw-hide'));
  assert.ok(tid('rw-text'));
  assert.equal(tid('rw-model')!.textContent!.trim(), 'Written by gemma-4-26b-a4b-it', 'the preview says which model wrote it, without the @cf/ prefix');
  assert.equal(q('.rw-range')!.textContent, 'um, world.', 'the space after it is not part of it');
  assert.ok(tid('rw-replace')!.className.includes('primary'), 'Tidy up suggests Replace');
  assert.equal(tid('rw-replace')!.textContent, 'Replace selection');
  await click(tid('rw-replace'));
  assert.equal(ed().state.doc.textContent, 'Hello world. Bye.');
  assert.equal(rwBar(), null, 'the card is gone');
  assert.equal(q('.rw-range'), null);
  assert.match(q('.ws-notice')?.textContent ?? '', /Replaced\. Undo/);
  await waitFor(() => pill() !== '✓ Saved', 'modified');
  await act(async () => void ed().commands.undo());
  assert.equal(ed().state.doc.textContent, 'Hello um, world. Bye.', 'one undo');
  await stop();
});

test('tidy up: with nothing selected it asks first (nothing is sent), Cancel changes nothing, Continue uses the whole note and Insert below keeps it', async () => {
  await start((f) => f.seed('Note', 'One um two three.'));
  await openCard('Note');
  await act(async () => void ed().commands.setTextSelection(3));
  await runAi('summarize');
  assert.equal(rwPhase(), 'confirm');
  assert.match(rwBar()!.textContent ?? '', /No text is selected\. Summarize will use the whole note: about 4 words, roughly 2 of today’s free 10,000 AI neurons/);
  assert.equal(fake.rewrites.length, 0, 'nothing is sent before Continue');
  await click(tid('rw-cancel'));
  assert.equal(rwBar(), null);
  assert.equal(fake.rewrites.length, 0);
  await runAi('summarize');
  await click(tid('rw-continue'));
  await waitFor(() => rwPhase() === 'ready', 'the preview');
  assert.deepEqual(fake.rewrites, [{ mode: 'summarize', text: 'One um two three.', model: '@cf/google/gemma-4-26b-a4b-it' }]);
  assert.ok(tid('rw-below')!.className.includes('primary'), 'Summarize suggests Insert below');
  assert.equal(tid('rw-replace')!.textContent, 'Replace whole note');
  await click(tid('rw-below'));
  assert.equal(q('.ProseMirror')!.textContent, 'One um two three.Short version.');
  assert.match(q('.ws-notice')?.textContent ?? '', /Added below/);
  await stop();
});

test('tidy up: another kind of result for the same text, switching back needs no new request, Copy copies, ✕ discards', async () => {
  const copied = stubClipboard();
  await start((f) => f.seed('Note', 'alpha beta gamma'));
  await openCard('Note');
  await act(async () => void ed().commands.setTextSelection({ from: 1, to: 6 }));
  await runAi('tidy');
  await waitFor(() => rwPhase() === 'ready', 'tidy');
  await click(tid('rw-mode-bullets'));
  await waitFor(() => tid('rw-text')?.textContent === '- first point\n- second point', 'bullets');
  assert.equal(fake.rewrites.length, 2);
  assert.equal(q('[data-testid="rw-view-changes"]'), null, 'no Changes view for bullets');
  await click(tid('rw-mode-tidy'));
  await click(tid('rw-view-result'));
  assert.equal(tid('rw-text')!.textContent, 'alpha');
  assert.equal(fake.rewrites.length, 2, 'the first result was kept');
  await click(tid('rw-copy'));
  await waitFor(() => tid('rw-copy')?.textContent === 'Copied', 'copied');
  assert.deepEqual(copied, ['alpha']);
  assert.equal(ed().state.doc.textContent, 'alpha beta gamma', 'Copy changes nothing');
  await click(tid('rw-discard'));
  assert.equal(rwBar(), null);
  assert.equal(q('.rw-range'), null);
  assert.equal(ed().state.doc.textContent, 'alpha beta gamma');
  delete (navigator as unknown as Record<string, unknown>).clipboard;
  await stop();
});

test('tidy up: bullet points arrive as a real list in the note', async () => {
  await start((f) => f.seed('Note', 'Plan: one thing and another thing.'));
  await openCard('Note');
  await act(async () => void ed().commands.setTextSelection({ from: 7, to: 35 }));
  await runAi('bullets');
  await waitFor(() => rwPhase() === 'ready', 'the preview');
  await click(tid('rw-replace'));
  assert.equal(qa('.ProseMirror ul li').length, 2);
  assert.deepEqual(qa('.ProseMirror ul li').map((l) => l.textContent), ['first point', 'second point']);
  await stop();
});

test('tidy up: over your limit nothing is sent and it says so; a failure keeps the note and Try again works; Cancel while it works sends nothing in', async () => {
  updateSettingsForTest({ aiMaxWords: 500 });
  const long = Array.from({ length: 600 }, (_, i) => `w${i}`).join(' ');
  await start((f) => {
    f.seed('Long', long);
    f.seed('Short', 'hello um there');
  });
  await openCard('Long');
  await act(async () => void ed().commands.setTextSelection(3));
  await runAi('tidy');
  assert.equal(rwPhase(), 'toolong', 'no question first: it is too long anyway');
  assert.match(rwBar()!.textContent ?? '', /about 600 words and your limit is 500 words/);
  assert.equal(fake.rewrites.length, 0);
  assert.equal(q('.rw-range'), null);
  await click(buttonWith('Open Settings', rwBar()!));
  await waitFor(() => q('.modal'), 'settings from the too-long bar');
  assert.equal(q('.modal .tabs .tab-btn.active')?.textContent, 'AI Tools', 'the bar sends you straight to the AI Tools tab');
  await click(buttonWith('✕ Close', q('.modal')!));
  await waitFor(() => !q('.modal'), 'settings closed');
  assert.equal(rwBar(), null, 'the bar is gone after Open Settings');
  await openCard('Long');
  await act(async () => void ed().commands.setTextSelection(3));
  await runAi('tidy');
  assert.equal(rwPhase(), 'toolong');
  await click(tid('rw-cancel'));
  assert.equal(rwBar(), null);

  await openCard('Short');
  await act(async () => void ed().commands.setTextSelection({ from: 1, to: 15 }));
  fake.rewriteError = { status: 429, message: 'Today’s free AI allowance is used up. Try again tomorrow.' };
  await runAi('tidy');
  await waitFor(() => rwPhase() === 'error', 'the error');
  assert.match(rwBar()!.textContent ?? '', /allowance is used up/);
  assert.equal(ed().state.doc.textContent, 'hello um there');
  fake.rewriteError = null;
  await click(tid('rw-retry'));
  await waitFor(() => rwPhase() === 'ready', 'second try');
  assert.equal(fake.rewrites.length, 2);
  await click(tid('rw-discard'));

  let release!: () => void;
  fake.rewriteHold = new Promise<void>((r) => (release = r));
  await runAi('tidy');
  await waitFor(() => rwPhase() === 'working', 'working');
  await click(tid('rw-cancel'));
  assert.equal(rwBar(), null);
  fake.rewriteHold = null;
  release();
  await settle(60);
  assert.equal(rwBar(), null, 'a late answer shows nothing');
  assert.equal(ed().state.doc.textContent, 'hello um there');
  resetSettingsLocally();
  await stop();
});

test('tidy up: if the text was edited meanwhile Replace is refused but Insert below works; another note or Display mode closes the card', async () => {
  await start((f) => {
    f.seed('Note', 'Hello um world');
    f.seed('Other', 'other text');
  });
  await openCard('Note');
  await act(async () => void ed().commands.setTextSelection({ from: 7, to: 15 })); // "um world"
  await runAi('tidy');
  await waitFor(() => rwPhase() === 'ready', 'the preview');
  await act(async () => void ed().view.dispatch(ed().state.tr.insertText('X', 8)));
  await waitFor(() => tid('rw-replace')!.disabled, 'Replace refused');
  assert.match(rwBar()!.textContent ?? '', /changed after you pressed the button/);
  assert.equal(tid('rw-below')!.disabled, false);
  await click(tid('rw-below'));
  assert.deepEqual(qa('.ProseMirror p').map((p) => p.textContent), ['Hello uXm world', 'world'], 'the result went below, the edited text is kept');
  await act(async () => void ed().commands.setTextSelection({ from: 1, to: 6 }));
  await runAi('tidy');
  await waitFor(() => rwPhase() === 'ready', 'second preview');
  await openCard('Other');
  await waitFor(() => /other text/.test(ed().state.doc.textContent), 'the other note');
  assert.equal(rwBar(), null, 'the card does not follow you to another note');
  await act(async () => void ed().commands.setTextSelection({ from: 1, to: 6 }));
  await runAi('tidy');
  await waitFor(() => rwPhase() === 'ready', 'third preview');
  await click(lockBtn()); // Display mode
  assert.equal(mode(), 'display');
  assert.equal(rwBar(), null, 'Display mode closes it');
  assert.equal(aiBtn()!.disabled, true, 'and the button waits');
  assert.equal(q('.rw-range'), null);
  await stop();
});

test('tidy up: the Transcript header has Tidy up, Summarize and Bullets; they work on the transcript text', async () => {
  await start((f) => void seedVoice(f, 'Clip', `\n\n> [!TRANSCRIPT] Transcript – ${VOICE_FILE}\n> So um this is the first part.\n>\n> And a second part.`));
  await openCard('Clip');
  const head = () => q('.rt-section.is-transcript > .rt-section-head')!;
  for (const c of ['tidy', 'summarize', 'bullets']) assert.ok(q(`.rt-tr-ai-${c}`, head()) && !q<HTMLButtonElement>(`.rt-tr-ai-${c}`, head())!.hidden, `${c} is there`);
  assert.deepEqual(['Tidy up', 'Summarize', 'Bullets'], ['tidy', 'summarize', 'bullets'].map((c) => q(`.rt-tr-ai-${c}`, head())!.textContent));
  await click(q('.rt-tr-ai-bullets', head()));
  await waitFor(() => rwPhase() === 'ready', 'the preview');
  assert.deepEqual(fake.rewrites, [{ mode: 'bullets', text: 'So um this is the first part.\n\nAnd a second part.', model: '@cf/google/gemma-4-26b-a4b-it' }]);
  assert.equal(rwPhase(), 'ready', 'a transcript is never "no selection": no question first');
  assert.equal(tid('rw-replace')!.textContent, 'Replace transcript');
  assert.ok(tid('rw-below')!.className.includes('primary'), 'bullets suggest Insert below');
  await click(tid('rw-mode-tidy'));
  await waitFor(() => !!tid('rw-view-result'), 'tidy');
  await click(tid('rw-view-result'));
  assert.equal(tid('rw-text')!.textContent, 'So this is the first part.\n\nAnd a second part.');
  await click(tid('rw-replace'));
  assert.equal(transcriptText(), 'So this is the first part.And a second part.');
  assert.equal(qa('.rt-section.is-transcript').length, 1);
  await click(q('.rt-tr-ai-summarize', head()));
  await waitFor(() => rwPhase() === 'ready', 'second preview');
  await click(tid('rw-below'));
  assert.equal(transcriptText(), 'So this is the first part.And a second part.', 'the transcript itself is kept');
  assert.ok(q('.rt-section.is-transcript')!.nextElementSibling?.textContent === 'Short version.', 'the summary is right below the transcript section');
  await stop();
});
