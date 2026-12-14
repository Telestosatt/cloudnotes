import assert from 'node:assert/strict';
import { test } from 'node:test';
import { errName, micErrorMessage } from '../src/client/recorder';

test('known microphone errors get their own wording', () => {
  assert.match(micErrorMessage(new DOMException('x', 'NotAllowedError')), /blocked/);
  assert.match(micErrorMessage(new DOMException('x', 'NotFoundError')), /No microphone/);
  assert.match(micErrorMessage(new DOMException('x', 'NotReadableError')), /in use/);
});

test('an unknown microphone error says what the browser reported', () => {
  const warn = console.warn;
  console.warn = () => {};
  try {
    assert.equal(micErrorMessage(new DOMException('Starting audio failed', 'AbortError')), 'Could not start the recording (AbortError: Starting audio failed).');
    assert.equal(micErrorMessage('???'), 'Could not start the recording.');
  } finally {
    console.warn = warn;
  }
});

test('an error that is not a DOMException (Firefox OverconstrainedError) still reads by name', () => {
  const e = Object.assign(new Error('Constraints could not be satisfied.'), { name: 'OverconstrainedError' });
  assert.equal(errName(e), 'OverconstrainedError');
  assert.match(micErrorMessage(e), /No microphone/);
});
