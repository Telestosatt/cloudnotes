/**
 * Tidy up / Summarize / Bullet points: the steps between pressing the button and the note. Nothing reaches the note until the person
 * chooses Replace or Insert below, and nothing is sent to the AI before the checks (some text, not over the limit, and "the whole
 * note" confirmed when nothing was selected).
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { type RewriteMode, estimateNeurons } from '../shared/rewrite';
import { api } from './api';
import type { RewriteSpot, RewriteTarget } from './rewrite-mark';

export type RwPhase = 'idle' | 'confirm' | 'toolong' | 'working' | 'ready' | 'error';
/** What the text is: the selection, the whole note, or a Transcript section. */
export type RwWhat = 'selection' | 'note' | 'transcript';

export interface RewriteOptions {
  maxWords: number;
  /** The model picked in Settings. */
  aiModel: string;
  /** Marks the text to work on and returns it (null: there is none). */
  begin: (scope?: { from: number; to: number }) => RewriteTarget | null;
  put: (text: string, how: 'replace' | 'below') => boolean;
  end: () => void;
  spot: () => RewriteSpot | null;
  /** Nothing to work on / the result went in: a short message. */
  say: (text: string) => void;
}

export interface Rewrite {
  phase: RwPhase;
  mode: RewriteMode;
  what: RwWhat;
  words: number;
  neurons: number;
  maxWords: number;
  result: string;
  /** The text that was sent to the AI (what the result is compared with). */
  original: string;
  /** The model that wrote the result, short ("granite-4.0-h-micro"); empty when unknown. */
  model: string;
  error: string;
  copied: boolean;
  spot: RewriteSpot | null;
  /** Starts: `scope` is a Transcript section's inside; without it the selection (or, with none, the whole note after a question). */
  open: (mode: RewriteMode, scope?: { from: number; to: number }) => void;
  /** Answers the "whole note?" question with Continue. */
  confirm: () => void;
  /** Shows another kind of result for the same text (runs it if it was not run yet). */
  switchTo: (mode: RewriteMode) => void;
  putIn: (how: 'replace' | 'below') => void;
  copy: () => void;
  retry: () => void;
  discard: () => void;
  active: boolean;
}

export function useRewrite(opts: RewriteOptions): Rewrite {
  const o = useRef(opts);
  o.current = opts;
  const [phase, setPhase] = useState<RwPhase>('idle');
  const [mode, setMode] = useState<RewriteMode>('tidy');
  const [what, setWhat] = useState<RwWhat>('selection');
  const [words, setWords] = useState(0);
  const [result, setResult] = useState('');
  const [model, setModel] = useState('');
  const [error, setError] = useState('');
  const [copied, setCopied] = useState(false);
  const text = useRef('');
  const cache = useRef<Partial<Record<RewriteMode, string>>>({});
  const models = useRef<Partial<Record<RewriteMode, string>>>({});
  const abort = useRef<AbortController | null>(null);
  const copyTimer = useRef(0);
  const run = useRef(0);

  const stop = () => {
    run.current++;
    abort.current?.abort();
    abort.current = null;
  };
  const reset = useCallback(() => {
    stop();
    window.clearTimeout(copyTimer.current);
    text.current = '';
    cache.current = {};
    models.current = {};
    setPhase('idle');
    setResult('');
    setError('');
    setCopied(false);
  }, []);
  const discard = useCallback(() => {
    o.current.end();
    reset();
  }, [reset]);
  useEffect(() => () => stop(), []);

  const go = useCallback((m: RewriteMode) => {
    setMode(m);
    setError('');
    setCopied(false);
    const hit = cache.current[m];
    if (hit !== undefined) {
      setResult(hit);
      setModel(models.current[m] ?? '');
      setPhase('ready');
      return;
    }
    stop();
    const id = ++run.current;
    const ctl = new AbortController();
    abort.current = ctl;
    setPhase('working');
    api.rewrite(m, text.current, o.current.aiModel, ctl.signal).then(
      ({ text: out, model: used }) => {
        if (id !== run.current) return;
        if (!out.trim()) {
          setError('The AI did not give back any text. Try again.');
          setPhase('error');
          return;
        }
        cache.current[m] = out;
        models.current[m] = used.replace(/^@cf\/[^/]+\//, '');
        setResult(out);
        setModel(models.current[m] ?? '');
        setPhase('ready');
      },
      (e: unknown) => {
        if (id !== run.current || ctl.signal.aborted) return;
        setError(e instanceof Error && e.message ? e.message : 'The connection was lost.');
        setPhase('error');
      },
    );
  }, []);

  const open = useCallback(
    (m: RewriteMode, scope?: { from: number; to: number }) => {
      reset();
      o.current.end();
      const t = o.current.begin(scope);
      if (!t) {
        o.current.say('There is no text to work on here.');
        return;
      }
      text.current = t.text;
      setWords(t.words);
      setMode(m);
      setWhat(scope ? 'transcript' : t.whole ? 'note' : 'selection');
      if (t.words > o.current.maxWords) setPhase('toolong');
      else if (t.whole) setPhase('confirm');
      else go(m);
    },
    [go, reset],
  );

  const confirm = useCallback(() => go(mode), [go, mode]);
  const switchTo = useCallback((m: RewriteMode) => go(m), [go]);
  const retry = useCallback(() => go(mode), [go, mode]);

  const putIn = useCallback(
    (how: 'replace' | 'below') => {
      if (!o.current.put(result, how)) {
        setError(how === 'replace' ? 'The text was changed meanwhile, or has pictures or tables in it, so it cannot be replaced. Use Insert below or Copy.' : 'Could not put it in the note.');
        return;
      }
      o.current.end();
      reset();
      o.current.say(how === 'replace' ? 'Replaced. Undo (Ctrl+Z) puts the old text back.' : 'Added below. Undo (Ctrl+Z) takes it out.');
    },
    [reset, result],
  );

  const copy = useCallback(() => {
    void navigator.clipboard?.writeText(result).then(
      () => {
        setCopied(true);
        window.clearTimeout(copyTimer.current);
        copyTimer.current = window.setTimeout(() => setCopied(false), 1800);
      },
      () => setError('Could not copy. Select the text in the box and copy it by hand.'),
    );
  }, [result]);

  return {
    phase,
    mode,
    what,
    words,
    neurons: estimateNeurons(words, mode, opts.aiModel),
    maxWords: opts.maxWords,
    result,
    original: text.current,
    model,
    error,
    copied,
    spot: phase === 'ready' ? opts.spot() : null,
    open,
    confirm,
    switchTo,
    putIn,
    copy,
    retry,
    discard,
    active: phase !== 'idle',
  };
}
