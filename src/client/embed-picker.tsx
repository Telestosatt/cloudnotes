import { useEffect, useMemo, useRef, useState } from 'react';
import {
  EMBED_MAX, EMBED_MIN, EMBED_SIZES, EMBED_W_MAX, EMBED_W_MIN, cleanEmbedHeight, cleanEmbedWidth, parseEmbedInput, siteAllowed,
  type EmbedHeight, type EmbedWidth,
} from '../shared/embed';
import { useSettings } from './settings';

/**
 * The Embed tool's popup: paste a link or a site's embed code, see which site it is and whether it is allowed,
 * pick a size, Add. Only the player's address is kept (a pasted <script> never is).
 */
export function EmbedPicker({ onAdd }: { onAdd: (src: string, height: EmbedHeight, caption: string, width: EmbedWidth) => void }) {
  const sites = useSettings().embedSites;
  const [text, setText] = useState('');
  const [height, setHeight] = useState<EmbedHeight>(EMBED_SIZES.M);
  const [customText, setCustomText] = useState('');
  const [width, setWidth] = useState<EmbedWidth>('full');
  const [wText, setWText] = useState('');
  const [caption, setCaption] = useState('');
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const result = useMemo(() => parseEmbedInput(text), [text]);
  const target = 'error' in result ? null : result;

  useEffect(() => {
    inputRef.current?.focus();
  }, []);
  // a new address starts at its own size (from the pasted code, the video's shape, or Medium)
  useEffect(() => {
    if (!target) return;
    setHeight(target.height);
    setCustomText(typeof target.height === 'number' && !(Object.values(EMBED_SIZES) as number[]).includes(target.height) ? String(target.height) : '');
  }, [target?.src, target?.height]);

  const allowed = target ? siteAllowed(target.host, sites) : false;
  const pick = (h: EmbedHeight) => {
    setHeight(h);
    setCustomText('');
  };
  const typeCustom = (v: string) => {
    setCustomText(v);
    const n = cleanEmbedHeight(v);
    if (typeof n === 'number') setHeight(n);
  };
  const customBad = customText !== '' && typeof cleanEmbedHeight(customText) !== 'number';
  const wBad = wText !== '' && typeof cleanEmbedWidth(wText) !== 'number';
  const pickWidth = (w: EmbedWidth) => {
    setWidth(w);
    setWText('');
  };
  const typeWidth = (v: string) => {
    setWText(v);
    const n = cleanEmbedWidth(v);
    if (typeof n === 'number') setWidth(n);
  };
  const add = () => {
    if (!target || customBad || wBad) return;
    onAdd(target.src, height, caption.replace(/\s+/g, ' ').trim() || target.host, width);
  };
  const isAuto = height === 'auto' || height === 'tall';

  return (
    <div className="embed-picker">
      <label htmlFor="embed-input" className="bm-new-label">
        Link or embed code
      </label>
      <textarea
        id="embed-input"
        ref={inputRef}
        rows={3}
        spellCheck={false}
        placeholder="Paste a link (YouTube, Vimeo, your cloud’s video page …) or the site’s embed code"
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
            e.preventDefault();
            add();
          }
        }}
      />
      {text.trim() && 'error' in result && (
        <p className="embed-picker-err" role="alert">
          {result.error}
        </p>
      )}
      {target && (
        <>
          <div className={`embed-picker-site ${allowed ? 'ok' : 'bad'}`} data-testid="embed-site-status">
            {allowed ? (
              <>
                <span aria-hidden="true">✓</span> Site <b>{target.host}</b> is allowed
              </>
            ) : (
              <>
                <span aria-hidden="true">✕</span> Site <b>{target.host}</b> is not whitelisted — add it in Settings → Embedded, or the note
                shows this message instead of the player
              </>
            )}
          </div>
          <div className="embed-picker-src" title={target.src}>
            Plays <code>{target.src}</code>
          </div>
          <label htmlFor="embed-caption-input" className="bm-new-label">
            Caption (optional)
          </label>
          <input
            id="embed-caption-input"
            type="text"
            maxLength={200}
            placeholder={`e.g. what this video is about (else ${target.host})`}
            value={caption}
            onChange={(e) => setCaption(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                add();
              }
            }}
          />
          <div className="embed-picker-sizes" role="group" aria-label="Height of the player">
            <span className="bm-new-label">Height</span>
            {target.video && (
              <button type="button" className={`rt-embed-size ${isAuto ? 'on' : ''}`} aria-pressed={isAuto} title="The video's own shape, as wide as the note" onClick={() => pick(target.height === 'tall' ? 'tall' : 'auto')}>
                Auto
              </button>
            )}
            {(['S', 'M', 'L'] as const).map((k) => (
              <button
                key={k}
                type="button"
                className={`rt-embed-size ${height === EMBED_SIZES[k] && !customText ? 'on' : ''}`}
                aria-pressed={height === EMBED_SIZES[k] && !customText}
                title={`${k === 'S' ? 'Small' : k === 'M' ? 'Medium' : 'Large'} (${EMBED_SIZES[k]} px high)`}
                onClick={() => pick(EMBED_SIZES[k])}
              >
                {k}
              </button>
            ))}
            <input
              className={`rt-embed-custom ${customText ? 'on' : ''}`}
              type="number"
              min={EMBED_MIN}
              max={EMBED_MAX}
              step={10}
              inputMode="numeric"
              placeholder="px"
              aria-label="Your own height in pixels"
              title={`Your own height in pixels (${EMBED_MIN}–${EMBED_MAX})`}
              value={customText}
              onChange={(e) => typeCustom(e.target.value)}
            />
          </div>
          {customBad && <p className="embed-picker-err">A height from {EMBED_MIN} to {EMBED_MAX} pixels.</p>}
          <div className="embed-picker-sizes" role="group" aria-label="Width of the player">
            <span className="bm-new-label">Width</span>
            {([['full', 'Full', 'As wide as the note'], ['75%', '¾', 'Three quarters of the note width'], ['50%', '½', 'Half the note width']] as const).map(([w, label, title]) => (
              <button key={w} type="button" className={`rt-embed-size ${width === w && !wText ? 'on' : ''}`} aria-pressed={width === w && !wText} title={title} onClick={() => pickWidth(w)}>
                {label}
              </button>
            ))}
            <input
              className={`rt-embed-custom ${wText ? 'on' : ''}`}
              type="number"
              min={EMBED_W_MIN}
              max={EMBED_W_MAX}
              step={10}
              inputMode="numeric"
              placeholder="px"
              aria-label="Your own width in pixels"
              title={`Your own width in pixels (${EMBED_W_MIN}–${EMBED_W_MAX}; never wider than the note)`}
              value={wText}
              onChange={(e) => typeWidth(e.target.value)}
            />
          </div>
          {wBad && <p className="embed-picker-err">A width from {EMBED_W_MIN} to {EMBED_W_MAX} pixels.</p>}
        </>
      )}
      <div className="embed-picker-actions">
        <button type="button" className="primary bm-add-btn" disabled={!target || customBad || wBad} onClick={add}>
          Add
        </button>
      </div>
    </div>
  );
}
