import { test } from 'node:test';
import assert from 'node:assert/strict';
import { wordDiff } from '../src/shared/diff';

const show = (d: ReturnType<typeof wordDiff>) => d!.parts.map((p) => (p.kind === 'same' ? p.text : p.kind === 'del' ? `[-${p.text}-]` : `{+${p.text}+}`)).join('');

test('diff: identical texts have no changes, white space differences are ignored', () => {
  const d = wordDiff('one  two\nthree', 'one two three')!;
  assert.equal(d.changes, 0);
  assert.equal(d.parts.every((p) => p.kind === 'same'), true);
});

test('diff: replaced, removed and added words and punctuation are marked', () => {
  const d = wordDiff('After through investigation we found the IUC was low, still unknown.', 'After thorough investigation, we found the AUC was low. Still unknown.');
  assert.equal(show(d), 'After [-through-]{+thorough+} investigation{+,+} we found the [-IUC-]{+AUC+} was low[-,-]{+.+} [-still-]{+Still+} unknown.');
  assert.equal(d!.changes, 5);
});

test('diff: everything new / everything removed / empty sides', () => {
  assert.equal(show(wordDiff('', 'hello there')), '{+hello there+}');
  assert.equal(show(wordDiff('hello there', '')), '[-hello there-]');
  assert.equal(wordDiff('', '')!.changes, 0);
});

test('diff: the new text is rebuilt from same + ins, the old from same + del', () => {
  const before = 'Hello um, world. Bye now.';
  const after = 'Hello world. Goodbye now.';
  const d = wordDiff(before, after)!;
  assert.equal(d.parts.filter((p) => p.kind !== 'del').map((p) => p.text).join(''), after);
  assert.equal(d.parts.filter((p) => p.kind !== 'ins').map((p) => p.text).join('').replace(/\s+/g, ' '), before);
});

test('diff: too long to compare gives null, a long text with few changes is fine', () => {
  const a = Array.from({ length: 5000 }, (_, i) => `a${i}`).join(' ');
  const b = Array.from({ length: 5000 }, (_, i) => `b${i}`).join(' ');
  assert.equal(wordDiff(a, b), null);
  const long = Array.from({ length: 4000 }, (_, i) => `w${i}`).join(' ');
  const d = wordDiff(long, long.replace('w2000 ', 'x '))!;
  assert.equal(d.changes, 1);
});
