/* Word's pasted lists (plain paragraphs with a hidden marker) become real lists; every other paste is returned untouched. */
import './dom-setup';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { wordListsToHtml } from '../src/client/paste-word';

const li = (level: number, marker: string, text: string) =>
  `<p class=MsoListParagraph style='margin-left:36pt;text-indent:-18pt;mso-list:l0 level${level} lfo1'><![if !supportLists]><span style='mso-list:Ignore'>${marker}<span style='font:7pt "Times New Roman"'>&nbsp;&nbsp;</span></span><![endif]>${text}</p>`;
const norm = (h: string) => h.replace(/\s+/g, ' ').trim();

test('bullets become a list, the marker is gone, the text stays', () => {
  const out = wordListsToHtml(`<p>Before</p>${li(1, '·', 'One')}${li(1, '·', 'Two <b>bold</b>')}<p>After</p>`);
  assert.equal(norm(out), '<p>Before</p><ul><li>One</li><li>Two <b>bold</b></li></ul><p>After</p>');
});

test('numbers and letters make a numbered list; a nested level nests', () => {
  const out = wordListsToHtml(`${li(1, '1.', 'A')}${li(2, 'a.', 'A1')}${li(2, 'b.', 'A2')}${li(1, '2.', 'B')}`);
  assert.equal(norm(out), '<ol><li>A<ol><li>A1</li><li>A2</li></ol></li><li>B</li></ol>');
});

test('a bullet list that follows a numbered one is a separate list; text between lists splits them', () => {
  assert.equal(norm(wordListsToHtml(`${li(1, '1.', 'N')}${li(1, '·', 'B')}`)), '<ol><li>N</li></ol><ul><li>B</li></ul>');
  assert.equal(norm(wordListsToHtml(`${li(1, '·', 'x')}<p>mid</p>${li(1, '·', 'y')}`)), '<ul><li>x</li></ul><p>mid</p><ul><li>y</li></ul>');
});

test('a paste without Word lists is returned exactly as it came (no parsing)', () => {
  for (const h of ['<p>plain</p>', '<b style="font-weight:normal"><p>from Docs</p></b>', '<table><tr><td>1</td></tr></table>', '']) {
    assert.equal(wordListsToHtml(h), h);
  }
});
