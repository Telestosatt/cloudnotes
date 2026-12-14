import { useEffect, useRef, useState } from 'react';
import { FREE_MINUTES_PER_DAY, TRANSCRIBE_LANGS } from '../shared/transcribe';
import { MAX_MINUTES } from './transcribe-audio';

const LANG_KEY = 'cn-transcribe-lang';
/** The language chosen last (Transcribe and Voice typing share it). '' = Auto-detect. */
export function lastLang(): string {
  try {
    const v = localStorage.getItem(LANG_KEY) ?? '';
    return TRANSCRIBE_LANGS.some((l) => l.code === v) ? v : '';
  } catch {
    return '';
  }
}

export function saveLang(code: string) {
  try {
    localStorage.setItem(LANG_KEY, code);
  } catch {
    /* optional */
  }
}

/** "about 2 min" / "about 1 h 5 min" */
export function approxLength(seconds: number): string {
  const m = Math.max(1, Math.round(seconds / 60));
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`;
}

/** The question asked every time the Transcribe button is used: which language is spoken. */
export function TranscribeDialog(props: {
  file: string;
  /** The recording's length in seconds, 0 when it is not known yet. */
  seconds: number;
  /** The voice note already has a transcript, which would be replaced. */
  replaces: boolean;
  onStart: (lang: string) => void;
  onClose: () => void;
}) {
  const [lang, setLang] = useState(lastLang);
  const startRef = useRef<HTMLButtonElement>(null);
  const minutes = props.seconds / 60;
  const tooLong = minutes > MAX_MINUTES;
  const share = Math.max(1, Math.round((minutes / FREE_MINUTES_PER_DAY) * 100));

  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      if (e.key === 'Escape') props.onClose();
    };
    window.addEventListener('keydown', h);
    startRef.current?.focus();
    return () => window.removeEventListener('keydown', h);
  }, [props.onClose]);

  const start = () => {
    try {
      localStorage.setItem(LANG_KEY, lang);
    } catch {
      /* optional */
    }
    props.onStart(lang);
  };

  return (
    <div className="modal-backdrop" onClick={props.onClose}>
      <form
        className="modal sm tr-dialog"
        role="dialog"
        aria-modal="true"
        aria-label="Transcribe this voice note"
        onClick={(e) => e.stopPropagation()}
        onSubmit={(e) => {
          e.preventDefault();
          if (!tooLong) start();
        }}
      >
        <div className="modal-header">
          <h3>Transcribe this voice note</h3>
          <button type="button" onClick={props.onClose} aria-label="Close">
            ✕
          </button>
        </div>
        <p className="tr-file">{props.file}</p>
        <p className="tr-privacy">The audio is sent to Cloudflare’s speech service (Workers AI) to be turned into text. Nothing else leaves your storage.</p>
        {props.seconds > 0 && (
          <p className="tr-estimate">
            {tooLong
              ? `This recording is about ${approxLength(props.seconds)} long. The most that can be transcribed at once is ${MAX_MINUTES} minutes.`
              : `About ${approxLength(props.seconds)} of audio · roughly ${share}% of the free daily allowance (about 3½ hours).`}
          </p>
        )}
        <div className="field">
          <label htmlFor="tr-lang">Language spoken in the recording</label>
          <select id="tr-lang" value={lang} onChange={(e) => setLang(e.target.value)}>
            {TRANSCRIBE_LANGS.map((l) => (
              <option key={l.code} value={l.code}>
                {l.name}
              </option>
            ))}
          </select>
          <div className="hint">Choosing the language is more accurate than Auto-detect, especially for short or mixed-language recordings.</div>
        </div>
        {props.replaces && <div className="banner err tr-replace">This replaces the transcript below it. Changes you made to that transcript are lost.</div>}
        <div className="modal-actions">
          <button type="button" onClick={props.onClose}>
            Cancel
          </button>
          <button ref={startRef} type="submit" className="primary" disabled={tooLong}>
            {props.replaces ? 'Replace transcript' : 'Start'}
          </button>
        </div>
      </form>
    </div>
  );
}
