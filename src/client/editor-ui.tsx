import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { getBaseFont } from './settings';
import { FONT_CHOICES, SHOWN_AS, FONT_SIZES, FS_MAX, FS_MIN, LH_MAX, LH_MIN, LINE_SPACINGS, cleanFontSize, cleanLh, type FontKey, type ParaAlign } from './markdown';
import { CALLOUT_LABELS, isSafeHref } from './rt-extensions';
import { BookmarkIcon, CheckIcon, ChevronIcon, CollapseAllIcon, ExpandAllIcon, RedoIcon, UndoIcon, GlobeIcon, LinkIcon, NoteBookmarkIcon, NoteIcon, PencilIcon, TrashIcon, VoiceTypeIcon, AiIcon } from './icons';
import { parseInternalHref } from '../shared/links';
import { rankLinkBookmarks, rankLinkNotes, type FormatState, type LinkNote, type NoteRef, type SlashCommand } from './editing';
import type { TableOp } from './rich-editor';
import type { BookmarkEntry } from './richtext';
import { EmbedPicker } from './embed-picker';
import type { RecPhase } from './recorder';
import type { VtPhase } from './voice-typing';
import { HL_COLORS, HL_LABELS, type HlColor } from '../shared/highlight';
import { REWRITE_LABELS, REWRITE_MODES, type RewriteMode } from '../shared/rewrite';
import type { EmbedHeight, EmbedWidth } from '../shared/embed';

/**
 * Presentational pieces of the note editor (toolbar, slash menu, link picker, table of contents, backlinks).
 * All state and behaviour lives in the workspace; these components only render and report clicks.
 */

// ---------------------------------------------------------------------------
// Formatting toolbar
// ---------------------------------------------------------------------------
export interface ToolbarProps {
  /** A cut-down toolbar for short texts (no title alignment, attachments, recording, embeds, note links or bookmarks). */
  simple?: boolean;
  /** Formatting is unavailable (note locked, preview mode, or a note is loading). */
  disabled: boolean;
  /** Why it is unavailable, shown as a tooltip. */
  disabledReason: string;
  canUndo: boolean;
  canRedo: boolean;
  inTable: boolean;
  onTableOp: (op: TableOp) => void;
  callout: { kind: string; title: string } | null;
  checklist: { done: number; total: number } | null;
  block: {
    calloutKind: (kind: string) => void;
    calloutTitle: (title: string) => void;
    calloutRemove: () => void;
    checklistAll: (done: boolean) => void;
    checklistClearDone: () => void;
  };
  format: FormatState;
  onUndo: () => void;
  onRedo: () => void;
  onHeading: (level: number) => void;
  onFamily: (family: FontKey | 'sans') => void;
  onSize: (size: number) => void;
  /** Alignment and line spacing of the paragraphs/headings in the selection. */
  onAlign: (align: ParaAlign) => void;
  onLineSpacing: (lh: number) => void;
  /** The note title above the text: its alignment is saved with the note. */
  titleAlign: 'left' | 'center' | 'right';
  onTitleAlign: (align: 'left' | 'center' | 'right') => void;
  onBold: () => void;
  onItalic: () => void;
  onUnderline: () => void;
  onStrike: () => void;
  onCode: () => void;
  onCodeBlock: () => void;
  onQuote: () => void;
  /** Highlight: with words selected it highlights them; double-click keeps it on for several selections. */
  onHighlight: (sticky?: boolean) => void;
  onHighlightColor: (color: HlColor | null) => void;
  hlColor: HlColor;
  highlighter: 'off' | 'once' | 'sticky';
  onClearFormat: () => void;
  /** Format Painter: pressed once for one painting, double-clicked to keep painting; pressed again to let go. */
  onFormatPainter: (sticky?: boolean) => void;
  painterOn: boolean;
  onBulletList: () => void;
  onOrderedList: () => void;
  onChecklist: () => void;
  onTable: () => void;
  onCallout: () => void;
  /** Wraps the selection in a collapsible section, or adds an empty one. Not offered (not passed) in the template editor. */
  onSection?: () => void;
  /** The caret is already as deep in sections as Settings allows. */
  sectionFull?: boolean;
  sectionMax?: number;
  onLinkNote: () => void;
  onSlash: () => void;
  /** Stamps a bookmark at the caret with the given name (an ID is allocated for it before this is called). */
  onBookmark: (label: string) => void;
  /** The bookmarks in the note currently open, for the Bookmark Manager (same popover as onBookmark). */
  bookmarks: BookmarkEntry[];
  /** Notes the link picker's Notes tab offers. */
  linkNotes: LinkNote[];
  /** The search index is still being read (the Other notes tab may be incomplete). */
  linkIndexing: boolean;
  onRenameBookmark: (id: string, label: string) => void;
  onDeleteBookmark: (id: string) => void;
  onGoToBookmark: (id: string) => void;
  /** What the link popup starts from when it opens: the selected words and the link they are in (if any). */
  getLinkContext: () => { text: string; href: string | null };
  /** Links the selected words (or inserts the text at the caret when nothing is selected). */
  onApplyLink: (text: string, href: string) => void;
  onRemoveLink: () => void;
  /** The link popup was closed with Esc: the note takes the typing focus back. */
  onLinkPopClosed?: () => void;
  /** Voice recorder: start/stop, and the state to show. */
  /** The voice recorder's state, for the Record button (the recorder itself sits under the toolbar). */
  recordPhase: RecPhase;
  recordSeconds: number;
  onRecord: () => void;
  /** Voice typing: its state for the button (the bar itself sits under the toolbar) and the press. */
  voiceTypePhase?: VtPhase;
  onVoiceType?: () => void;
  /** Tidy up / Summarize / Bullet points: the press (the card itself sits under the toolbar). Hidden when not given. */
  onRewrite?: (mode: RewriteMode) => void;
  /** Called the moment the Tidy up button is pressed (before the editor can lose what is highlighted). */
  onRewritePrepare?: () => void;
  /** Files chosen with the file picker. */
  onAttach: (files: File[]) => void;
  /** Adds an embedded player at the caret (Embed tool). */
  onEmbed: (src: string, height: EmbedHeight, caption: string, width: EmbedWidth) => void;
}

/** A paint roller for the Format Painter button. */
function PainterIcon() {
  return (
    <svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
      <rect x="2" y="2" width="10" height="4" rx="1" />
      <path d="M12 4h1.5v4H7v2" />
      <rect x="6" y="10" width="2.4" height="4" rx="0.8" />
    </svg>
  );
}

/** Little line drawing for the alignment buttons. */
function AlignIcon({ kind }: { kind: ParaAlign }) {
  const widths = [14, 9, 14, 6];
  return (
    <svg viewBox="0 0 18 16" width="16" height="14" aria-hidden="true" focusable="false">
      {widths.map((w0, i) => {
        const w = kind === 'justify' ? 14 : w0;
        const x = kind === 'center' ? 2 + (14 - w) / 2 : kind === 'right' ? 2 + (14 - w) : 2;
        return <rect key={i} x={x} y={2 + i * 3.6} width={w} height="1.6" rx="0.8" fill="currentColor" />;
      })}
    </svg>
  );
}
const ALIGN_LABEL: Record<ParaAlign, string> = { left: 'Align left', center: 'Center', right: 'Align right', justify: 'Justify' };

interface TbButtonProps {
  label: string;
  title: string;
  disabled?: boolean;
  active?: boolean;
  className?: string;
  onClick: () => void;
  onDoubleClick?: () => void;
  style?: React.CSSProperties;
  children: React.ReactNode;
}

/** The little arrow beside the Highlight button: opens a row of colour dots (and "none"). Picking applies at once and is remembered. */
export function HlPicker({ color, disabled, onPick }: { color: HlColor; disabled?: boolean; onPick: (c: HlColor | null) => void }) {
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLSpanElement>(null);
  const pop = useRef<HTMLDivElement>(null);
  // Fixed to the window (the toolbar may scroll sideways), kept inside the screen, and opened upward when there is no room below.
  useLayoutEffect(() => {
    if (!open) return;
    const fit = () => {
      const el = pop.current;
      const a = wrap.current?.getBoundingClientRect();
      if (!el || !a) return;
      const w = el.offsetWidth;
      const h = el.offsetHeight;
      el.style.left = `${Math.max(8, Math.min(a.left, window.innerWidth - w - 8))}px`;
      const below = window.innerHeight - a.bottom - 8;
      el.style.top = `${below >= h + 6 || a.top < h + 14 ? a.bottom + 6 : a.top - h - 6}px`;
    };
    fit();
    window.addEventListener('resize', fit);
    return () => window.removeEventListener('resize', fit);
  }, [open]);
  useEffect(() => {
    if (!open) return;
    const away = (e: Event) => {
      if (wrap.current && !wrap.current.contains(e.target as Node) && !pop.current?.contains(e.target as Node)) setOpen(false);
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('pointerdown', away, true);
    document.addEventListener('keydown', key);
    return () => {
      document.removeEventListener('pointerdown', away, true);
      document.removeEventListener('keydown', key);
    };
  }, [open]);
  const pick = (c: HlColor | null) => {
    onPick(c);
    setOpen(false);
  };
  return (
    <span className="hl-wrap" ref={wrap}>
      <TbButton label="Highlight colour" title="Highlight colour: Maroon, Brown, Rose, Green, Yellow, or none. Applies to the selected words at once." disabled={disabled} active={open} className="tb-hl-arrow" onClick={() => setOpen(!open)}>
        ▾
      </TbButton>
      {open && (
        <div className="hl-pop" ref={pop} role="group" aria-label="Highlight colour" data-testid="hl-pop">
          {HL_COLORS.map((c) => (
            <button
              key={c}
              type="button"
              className={`hl-dot${c === color ? ' on' : ''}`}
              style={{ background: `var(--hl-${c}-dot)` }}
              aria-label={HL_LABELS[c]}
              aria-pressed={c === color}
              title={HL_LABELS[c]}
              data-hl-pick={c}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => pick(c)}
            />
          ))}
          <button type="button" className="hl-dot hl-none" aria-label="No highlight" title="No highlight: removes it from the selected words" data-hl-pick="none" onMouseDown={(e) => e.preventDefault()} onClick={() => pick(null)}>
            none
          </button>
        </div>
      )}
    </span>
  );
}

export function TbButton({ label, title, disabled, active, className, onClick, onDoubleClick, style, children }: TbButtonProps) {
  return (
    <button
      type="button"
      className={`tb-btn ${active ? 'on' : ''} ${className ?? ''}`}
      title={title}
      aria-label={label}
      aria-pressed={active === undefined ? undefined : active}
      disabled={disabled}
      // Keep the caret and selection in the text area while a toolbar button is pressed.
      onMouseDown={(e) => e.preventDefault()}
      onClick={onClick}
      onDoubleClick={onDoubleClick}
      style={style}
    >
      {children}
    </button>
  );
}

/** One row of the Bookmark Manager: an editable name, the permanent id (never editable), a little context,
 * a Go To button and a Delete button. Renaming commits on blur or Enter — never on every keystroke, so typing
 * isn't fighting the list's own re-render as the doc changes underneath it. */
function BookmarkRow({ bookmark, onRename, onDelete, onGoTo }: { bookmark: BookmarkEntry; onRename: (label: string) => void; onDelete: () => void; onGoTo: () => void }) {
  const [label, setLabel] = useState(bookmark.label);
  const [editing, setEditing] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => setLabel(bookmark.label), [bookmark.label]);
  useEffect(() => {
    if (editing) inputRef.current?.focus();
  }, [editing]);
  const commit = () => {
    const v = label.trim();
    if (v && v !== bookmark.label) onRename(v);
    else setLabel(bookmark.label);
  };
  const finishEditing = () => {
    commit();
    setEditing(false);
  };
  // Keeps focus on the input when the pencil/check toggle itself is clicked, so that click's own handler
  // is the one thing that commits and flips editing — otherwise the resulting blur would commit and flip
  // it first, the button would re-render as the other icon mid-click, and the click would then re-open it.
  const keepFocus = (e: React.MouseEvent) => e.preventDefault();
  return (
    <li className="bm-row">
      <div className="bm-row-main">
        {editing ? (
          <input
            ref={inputRef}
            className="bm-row-name"
            value={label}
            maxLength={80}
            onChange={(e) => setLabel(e.target.value)}
            onBlur={finishEditing}
            onKeyDown={(e) => {
              if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
              if (e.key === 'Escape') {
                setLabel(bookmark.label);
                setEditing(false);
              }
            }}
            aria-label={`Rename bookmark ${bookmark.id}`}
          />
        ) : (
          <span className="bm-row-name-display" title={bookmark.label}>
            {bookmark.label}
          </span>
        )}
        <span className="mono bm-row-id">{bookmark.id}</span>
        <button
          type="button"
          className="bm-ico-btn"
          title={editing ? 'Done renaming' : 'Rename this bookmark'}
          aria-label={editing ? `Done renaming bookmark ${bookmark.id}` : `Rename bookmark ${bookmark.id}`}
          onMouseDown={keepFocus}
          onClick={() => (editing ? finishEditing() : setEditing(true))}
        >
          {editing ? <CheckIcon /> : <PencilIcon className="" />}
        </button>
        <button type="button" className="bm-ico-btn" title="Go to this bookmark" aria-label={`Go to bookmark ${bookmark.label || bookmark.id}`} onClick={onGoTo}>
          <ChevronIcon />
        </button>
        <button
          type="button"
          className="bm-ico-btn bm-ico-danger"
          title="Delete this bookmark"
          aria-label={`Delete bookmark ${bookmark.label || bookmark.id}`}
          onClick={() => {
            if (window.confirm(`Delete the bookmark "${bookmark.label || bookmark.id}"?\n\nAny link pointing to it will no longer jump anywhere. This cannot be undone.`)) onDelete();
          }}
        >
          <TrashIcon className="" />
        </button>
      </div>
      {bookmark.context && (
        <div className="bm-row-context" title={bookmark.context}>
          {bookmark.context}
        </div>
      )}
    </li>
  );
}

export function EditorToolbar(p: ToolbarProps) {
  const [customLh, setCustomLh] = useState<string | null>(null);
  const [customFs, setCustomFs] = useState<string | null>(null);
  const fileInput = React.useRef<HTMLInputElement>(null);
  const off = p.disabled;
  const why = (t: string) => (off ? `${t} (${p.disabledReason})` : t);

  // ---- bookmark naming popover: open/close, focus, close on outside click or Escape ----
  const [bmOpen, setBmOpen] = useState(false);
  const [bmLabel, setBmLabel] = useState('');
  const bmWrapRef = useRef<HTMLDivElement>(null);
  const bmInputRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!bmOpen) return;
    setBmLabel('');
    bmInputRef.current?.focus();
    const onDown = (e: MouseEvent) => {
      if (bmWrapRef.current && !bmWrapRef.current.contains(e.target as Node)) setBmOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setBmOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bmOpen]);
  const addBookmark = () => {
    const label = bmLabel.trim();
    if (!label) return;
    p.onBookmark(label);
    setBmOpen(false);
  };

  const rec = p.recordPhase;
  const vtPhase = p.voiceTypePhase ?? 'idle';
  const recTime = `${Math.floor(p.recordSeconds / 60)}:${String(p.recordSeconds % 60).padStart(2, '0')}`;

  // ---- embed popover: closes on an outside click or Escape (the note takes the typing focus back on Escape) ----
  const [embedOpen, setEmbedOpen] = useState(false);
  const embedWrapRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!embedOpen) return;
    const onDown = (e: MouseEvent) => {
      if (embedWrapRef.current && !embedWrapRef.current.contains(e.target as Node)) setEmbedOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setEmbedOpen(false);
        p.onLinkPopClosed?.();
      }
    };
    document.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [embedOpen]);

  // ---- Tidy up / Summarize menu: closes on an outside click or Escape ----
  const [aiOpen, setAiOpen] = useState(false);
  const aiWrapRef = useRef<HTMLDivElement>(null);
  // The menu opens under the button, from its left edge. Near the right edge of the window it opens from the button's right edge instead,
  // and near the bottom it opens upward, so none of it is cut off (a phone shows it as a sheet along the bottom, see the CSS).
  useLayoutEffect(() => {
    if (!aiOpen) return;
    const fit = () => {
      const el = aiWrapRef.current?.querySelector<HTMLElement>('.ai-pop');
      const anchor = aiWrapRef.current?.getBoundingClientRect();
      if (!el || !anchor) return;
      const w = el.offsetWidth;
      const h = el.offsetHeight;
      const end = anchor.left + w > window.innerWidth - 8 && anchor.right - w >= 8;
      const below = window.innerHeight - anchor.bottom - 12;
      const above = anchor.top - 12;
      el.classList.toggle('end', end);
      el.classList.toggle('up', below < h && above > below);
    };
    fit();
    window.addEventListener('resize', fit);
    return () => window.removeEventListener('resize', fit);
  }, [aiOpen]);
  useEffect(() => {
    if (!aiOpen) return;
    const onDown = (e: MouseEvent) => {
      if (aiWrapRef.current && !aiWrapRef.current.contains(e.target as Node)) setAiOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setAiOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [aiOpen]);

  // ---- link popover: open/close, focus, close on outside click or Escape (mirrors the bookmark popover above) ----
  const [linkOpen, setLinkOpen] = useState(false);
  // the selection the popup was opened on (read once, when it opens)
  const [linkCtx, setLinkCtx] = useState<{ text: string; href: string | null }>({ text: '', href: null });
  const toggleLinkPop = () => {
    if (!linkOpen) setLinkCtx(p.getLinkContext());
    setLinkOpen(!linkOpen);
  };
  const linkWrapRef = useRef<HTMLDivElement>(null);
  const linkPopRef = useRef<HTMLDivElement>(null);
  // In a short window the popup must not run off the screen: it opens on the side of the button with more room
  // (below unless that is too little) and is never taller than that room (it scrolls inside).
  useLayoutEffect(() => {
    if (!linkOpen) return;
    const fit = () => {
      const el = linkPopRef.current;
      const anchor = linkWrapRef.current?.getBoundingClientRect();
      if (!el || !anchor) return;
      const below = window.innerHeight - anchor.bottom - 12;
      const above = anchor.top - 12;
      const up = below < LINK_POP_HEIGHT && above > below;
      el.classList.toggle('up', up);
      el.style.maxHeight = `${Math.max(120, (up ? above : below) - 6)}px`;
    };
    fit();
    window.addEventListener('resize', fit);
    return () => window.removeEventListener('resize', fit);
  }, [linkOpen]);
  useEffect(() => {
    if (!linkOpen) return;
    const onDown = (e: MouseEvent) => {
      if (linkWrapRef.current && !linkWrapRef.current.contains(e.target as Node)) setLinkOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setLinkOpen(false);
        p.onLinkPopClosed?.(); // back to the note, selection kept (the floating bar shows again)
      }
    };
    document.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [linkOpen]);

  return (
    <>
    <div className="ribbon" role="toolbar" aria-label="Formatting">
      <div className="tb-group">
        <TbButton label="Undo" className="tb-icon" title={why('Undo (Ctrl+Z)')} disabled={off || !p.canUndo} onClick={p.onUndo}>
          <UndoIcon />
        </TbButton>
        <TbButton label="Redo" className="tb-icon" title={why('Redo (Ctrl+Y)')} disabled={off || !p.canRedo} onClick={p.onRedo}>
          <RedoIcon />
        </TbButton>
      </div>

      <div className="tb-group">
        <select
          className="tb-select"
          aria-label="Heading level"
          title={why('Heading level')}
          disabled={off}
          value={String(p.format.heading)}
          onChange={(e) => p.onHeading(Number(e.target.value))}
        >
          <option value="0">Paragraph</option>
          {[1, 2, 3, 4, 5, 6].map((n) => (
            <option key={n} value={n}>
              Heading {n}
            </option>
          ))}
        </select>
        <select
          className="tb-select"
          aria-label="Font family"
          title={why('Font family (applies to the selected text)')}
          disabled={off}
          value={p.format.family === 'sans' ? getBaseFont() : SHOWN_AS[p.format.family]}
          onChange={(e) => p.onFamily(e.target.value as FontKey)}
        >
          {FONT_CHOICES.map((f) => (
            <option key={f.key} value={f.key} className={`fo-${f.key}`}>
              {f.label}
            </option>
          ))}
        </select>
        <select
          className="tb-select tb-narrow"
          aria-label="Font size"
          title={why('Font size (applies to the selected text)')}
          disabled={off}
          value={customFs !== null ? 'custom' : String(p.format.size)}
          onChange={(e) => {
            if (e.target.value === 'custom') setCustomFs(String(p.format.size || 16));
            else {
              setCustomFs(null);
              p.onSize(Number(e.target.value));
            }
          }}
        >
          <option value="0">Size</option>
          {FONT_SIZES.map((n) => (
            <option key={n} value={n}>
              {n}px
            </option>
          ))}
          {p.format.size > 0 && !(FONT_SIZES as readonly number[]).includes(p.format.size) && <option value={String(p.format.size)}>{p.format.size}px</option>}
          <option value="custom">Custom</option>
        </select>
        {customFs !== null && (
          <input
            className="tb-lh-input"
            type="number"
            aria-label="Custom font size"
            title={why(`Type any size from ${FS_MIN} to ${FS_MAX} px (like 11), then press Enter`)}
            min={FS_MIN}
            max={FS_MAX}
            step="1"
            ref={(el) => {
              if (el && !el.dataset.focused) {
                el.dataset.focused = '1';
                setTimeout(() => el.focus(), 60);
              }
            }}
            value={customFs}
            onChange={(e) => setCustomFs(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') setCustomFs(null);
              if (e.key === 'Enter') {
                e.preventDefault();
                const v = cleanFontSize(e.currentTarget.value);
                if (v) {
                  p.onSize(v);
                  setCustomFs(null);
                }
              }
            }}
          />
        )}
      </div>

      <div className="tb-group" role="group" aria-label="Paragraph alignment and spacing">
        {(['left', 'center', 'right', 'justify'] as ParaAlign[]).map((a) => (
          <TbButton key={a} label={ALIGN_LABEL[a]} title={why(`${ALIGN_LABEL[a]} (the paragraph or heading the cursor is in)`)} disabled={off} active={p.format.align === a} onClick={() => p.onAlign(a)}>
            <AlignIcon kind={a} />
          </TbButton>
        ))}
        <select
          className="tb-select tb-narrow"
          aria-label="Line spacing"
          title={why('Line spacing (the paragraphs or headings you selected)')}
          disabled={off}
          value={customLh !== null ? 'custom' : String(p.format.lineHeight)}
          onChange={(e) => {
            if (e.target.value === 'custom') setCustomLh(String(p.format.lineHeight || 1.08));
            else {
              setCustomLh(null);
              p.onLineSpacing(Number(e.target.value));
            }
          }}
        >
          <option value="0">Spacing</option>
          {LINE_SPACINGS.map((n) => (
            <option key={n} value={n}>
              {n.toFixed(n === 1.15 || n === 0.75 ? 2 : 1)}
            </option>
          ))}
          {p.format.lineHeight > 0 && !LINE_SPACINGS.includes(p.format.lineHeight) && <option value={String(p.format.lineHeight)}>{p.format.lineHeight}</option>}
          <option value="custom">Custom</option>
        </select>
        {customLh !== null && (
          <input
            className="tb-lh-input"
            type="number"
            aria-label="Custom line spacing"
            title={why(`Type any line spacing from ${LH_MIN} to ${LH_MAX} (like 1.12), then press Enter`)}
            min={LH_MIN}
            max={LH_MAX}
            step="0.01"
            ref={(el) => {
              // after the list closes the browser may give focus back to it, so ask a moment later
              if (el && !el.dataset.focused) {
                el.dataset.focused = '1';
                setTimeout(() => el.focus(), 60);
              }
            }}
            value={customLh}
            onChange={(e) => setCustomLh(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') setCustomLh(null);
              if (e.key === 'Enter') {
                e.preventDefault();
                // read the box itself, not the state, so a value typed an instant ago is never missed
                const v = cleanLh(e.currentTarget.value);
                if (v) {
                  p.onLineSpacing(v);
                  setCustomLh(null);
                }
              }
            }}
          />
        )}
      </div>

      {!p.simple && (
      <div className="tb-group" role="group" aria-label="Title alignment">
        <span className="tb-label">Title</span>
        {(['left', 'center', 'right'] as const).map((a) => (
          <TbButton key={a} label={`Title: ${ALIGN_LABEL[a].toLowerCase()}`} title={why(`Title: ${ALIGN_LABEL[a].toLowerCase()} (saved with this note)`)} disabled={off} active={p.titleAlign === a} onClick={() => p.onTitleAlign(a)}>
            <AlignIcon kind={a} />
          </TbButton>
        ))}
      </div>
      )}

      <div className="tb-group">
        <TbButton label="Bold" title={why('Bold (Ctrl+B)')} disabled={off} active={p.format.bold} className="tb-b" onClick={p.onBold}>
          B
        </TbButton>
        <TbButton label="Italic" title={why('Italic (Ctrl+I)')} disabled={off} active={p.format.italic} className="tb-i" onClick={p.onItalic}>
          I
        </TbButton>
        <TbButton label="Underline" title={why('Underline (Ctrl+U)')} disabled={off} active={p.format.underline} className="tb-u" onClick={p.onUnderline}>
          U
        </TbButton>
        <TbButton label="Strikethrough" title={why('Strikethrough')} disabled={off} active={p.format.strike} className="tb-s" onClick={p.onStrike}>
          S
        </TbButton>
        <TbButton label="Inline code" title={why('Inline code: shows the selected words in fixed-width type')} disabled={off} active={p.format.code} className="tb-mono" onClick={p.onCode}>
          {'</>'}
        </TbButton>
        <TbButton
          label="Highlight"
          title={why('Highlight (Ctrl+Shift+H): highlights the selected words in the colour shown. Double-click to keep highlighting more words; Esc lets go.')}
          disabled={off}
          active={p.format.mark || p.highlighter !== 'off'}
          className="tb-h"
          style={{ '--hl-now': `var(--hl-${p.hlColor})` } as React.CSSProperties}
          onClick={() => p.onHighlight()}
          onDoubleClick={() => p.onHighlight(true)}
        >
          Hl
        </TbButton>
        <HlPicker color={p.hlColor} disabled={off} onPick={p.onHighlightColor} />
        <TbButton label="Clear formatting" title={why('Clear formatting (keeps links, headings and lists)')} disabled={off} onClick={p.onClearFormat}>
          Tₓ
        </TbButton>
        <TbButton
          label="Format painter"
          title={why('Format painter: copies the look of the words at the cursor, then select other words to paint it on them. Double-click to paint more than once.')}
          disabled={off}
          active={p.painterOn}
          className="tb-painter"
          onClick={() => p.onFormatPainter()}
          onDoubleClick={() => p.onFormatPainter(true)}
        >
          <PainterIcon />
        </TbButton>
      </div>

      <div className="tb-group">
        <TbButton label="Bulleted list" title={why('Bulleted list')} disabled={off} active={p.format.bullet} onClick={p.onBulletList}>
          • List
        </TbButton>
        <TbButton label="Numbered list" title={why('Numbered list')} disabled={off} active={p.format.ordered} onClick={p.onOrderedList}>
          1. List
        </TbButton>
        <TbButton label="Checklist" title={why('Checklist')} disabled={off} onClick={p.onChecklist}>
          ☑ Checklist
        </TbButton>
        <TbButton label="Table" title={why('Insert table')} disabled={off} onClick={p.onTable}>
          ▦ Table
        </TbButton>
      </div>

      <div className="tb-group">
        <TbButton label="Callout" title={why('Insert callout box')} disabled={off} onClick={p.onCallout}>
          ❝ Callout
        </TbButton>
        <TbButton label="Code block" title={why('Code block: a box for several lines of code')} disabled={off} active={p.format.codeBlock} onClick={p.onCodeBlock}>
          {'{ }'} Code block
        </TbButton>
        <TbButton label="Quote" title={why('Quote: a block with a bar at its left, for words quoted from somewhere else')} disabled={off} active={p.format.quote} onClick={p.onQuote}>
          ❙ Quote
        </TbButton>
        {p.onSection && (
          <TbButton
            label="Section"
            title={
              p.sectionFull
                ? `Sections can only be nested ${p.sectionMax ?? 5} levels deep (change it in Settings)`
                : why('Collapsible section: wraps what you selected (pictures, steps …), or adds an empty one you can fold away')
            }
            disabled={off || !!p.sectionFull}
            onClick={p.onSection}
          >
            ▸ Section
          </TbButton>
        )}
      </div>

      {!p.simple && (
      <div className="tb-group">
        <TbButton label="Attach files" title={why('Attach videos, documents or pictures (you can also drag them in or paste them)')} disabled={off} onClick={() => fileInput.current?.click()}>
          📎 Attach
        </TbButton>
        <input
          ref={fileInput}
          type="file"
          multiple
          hidden
          data-testid="attach-input"
          onChange={(e) => {
            const list = Array.from(e.target.files ?? []);
            e.target.value = '';
            if (list.length) p.onAttach(list);
          }}
        />
        <TbButton
          label={rec === 'recording' ? 'Recording' : rec === 'paused' ? 'Recording paused' : rec === 'review' ? 'Review the recording' : 'Record voice'}
          title={
            rec === 'idle'
              ? why('Record a voice note (saved in this note\'s media folder when you Save)')
              : rec === 'ready'
                ? 'Close the recorder'
                : 'Show the recorder'
          }
          disabled={(off && rec === 'idle') || (vtPhase !== 'idle' && rec === 'idle')}
          active={rec !== 'idle'}
          className={rec === 'recording' ? 'tb-rec' : ''}
          onClick={p.onRecord}
        >
          {rec === 'recording' ? `● ${recTime}` : rec === 'paused' ? `⏸ ${recTime}` : rec === 'review' ? '🎤 Review' : '🎤 Record'}
        </TbButton>
        <div className="bm-wrap" ref={embedWrapRef}>
          <TbButton label="Embed" title={why('Embed a player: a YouTube video, your cloud’s video page … (paste its link or embed code)')} disabled={off} active={embedOpen} onClick={() => setEmbedOpen((o) => !o)}>
            ▶ Embed
          </TbButton>
          {embedOpen && (
            <div className="bm-pop embed-pop" role="dialog" aria-label="Embed a player">
              <strong className="bm-pop-head">Embed a player</strong>
              <EmbedPicker
                onAdd={(src, height, caption, width) => {
                  p.onEmbed(src, height, caption, width);
                  setEmbedOpen(false);
                }}
              />
            </div>
          )}
        </div>
      </div>
      )}

      {!p.simple && (p.onRewrite || p.voiceTypePhase !== undefined) && (
      <div className="tb-group" role="group" aria-label="AI tools">
        {p.onRewrite && (
          <div className="bm-wrap" ref={aiWrapRef} onMouseDownCapture={() => !aiOpen && p.onRewritePrepare?.()}>
            <TbButton
              label="Tidy up or summarize"
              title={why('Tidy up, summarize or turn into bullet points: the selected text, or the whole note if nothing is selected. You see a preview first; nothing changes until you choose.')}
              disabled={off || vtPhase !== 'idle'}
              active={aiOpen}
              className="tb-ai"
              onClick={() => setAiOpen((o) => !o)}
            >
              <AiIcon /> <span className="tb-long">Tidy / Summarize</span>
              <span className="tb-short">Tidy up</span>
            </TbButton>
            {aiOpen && (
              <div className="bm-pop ai-pop" role="menu" aria-label="Tidy up or summarize">
                {REWRITE_MODES.map((m) => (
                  <button
                    key={m}
                    type="button"
                    role="menuitem"
                    className="ai-item"
                    data-testid={`ai-${m}`}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => {
                      setAiOpen(false);
                      p.onRewrite?.(m);
                    }}
                  >
                    <strong>{REWRITE_LABELS[m]}</strong>
                    <span>{m === 'tidy' ? 'Fix filler words, repeats and punctuation' : m === 'summarize' ? 'A short version of the text' : 'One short line for each point'}</span>
                  </button>
                ))}
                <p className="bm-empty">Works on the selected text. With nothing selected it asks before using the whole note.</p>
              </div>
            )}
          </div>
        )}
        {p.voiceTypePhase !== undefined && (
        <TbButton
          label={vtPhase === 'listening' || vtPhase === 'paused' ? 'Voice typing: listening' : vtPhase === 'idle' ? 'Voice typing' : 'Voice typing: working'}
          title={
            vtPhase === 'idle'
              ? why('Voice typing: speak and the words are typed where your cursor is')
              : vtPhase === 'listening' || vtPhase === 'paused'
                ? 'Stop listening and turn what you said into text'
                : 'Voice typing is working (use Cancel in the bar to stop it)'
          }
          disabled={(off && vtPhase === 'idle') || vtPhase === 'starting' || vtPhase === 'working' || vtPhase === 'error' || rec !== 'idle'}
          active={vtPhase !== 'idle'}
          className={`tb-vt ${vtPhase === 'listening' ? 'tb-rec' : ''}`}
          onClick={() => p.onVoiceType?.()}
        >
          <VoiceTypeIcon /> {vtPhase === 'listening' || vtPhase === 'paused' ? 'Done' : 'Voice typing'}
        </TbButton>
        )}
      </div>
      )}

      <div className="tb-group">
        {!p.simple && (
        <TbButton label="Link to a note" title={why('Link to a note: type >>> and pick a note (Ctrl/Cmd+click a link to open it)')} disabled={off} className="tb-mono" onClick={p.onLinkNote}>
          &gt;&gt;&gt;
        </TbButton>
        )}
        <TbButton label="Slash menu" title={why('Quick insert menu: type / anywhere')} disabled={off} className="tb-mono" onClick={p.onSlash}>
          /
        </TbButton>
        {!p.simple && (
        <div className="bm-wrap" ref={bmWrapRef}>
          <TbButton label="Bookmark" title={why('Mark this spot, so a link can jump straight to it')} disabled={off} active={bmOpen} onClick={() => setBmOpen((o) => !o)}>
            <BookmarkIcon /> Bookmark
          </TbButton>
          {bmOpen && (
            <div className="bm-pop" role="dialog" aria-label="Bookmarks in this note">
              <strong className="bm-pop-head">Bookmarks in this note</strong>
              {p.bookmarks.length === 0 ? (
                <p className="bm-empty">None yet — name one below to add it at the caret.</p>
              ) : (
                <ul className="bm-list">
                  {p.bookmarks.map((b) => (
                    <BookmarkRow
                      key={b.id}
                      bookmark={b}
                      onRename={(label) => p.onRenameBookmark(b.id, label)}
                      onDelete={() => p.onDeleteBookmark(b.id)}
                      onGoTo={() => {
                        p.onGoToBookmark(b.id);
                        setBmOpen(false);
                      }}
                    />
                  ))}
                </ul>
              )}
              <div className="bm-divider" />
              <label htmlFor="bm-label-input" className="bm-new-label">
                New bookmark, at the caret
              </label>
              <div className="bm-new-row">
                <input
                  id="bm-label-input"
                  ref={bmInputRef}
                  type="text"
                  value={bmLabel}
                  placeholder="e.g. Introduction"
                  maxLength={80}
                  onChange={(e) => setBmLabel(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') addBookmark();
                  }}
                />
                <button type="button" className="primary bm-add-btn" disabled={!bmLabel.trim()} onClick={addBookmark}>
                  Add
                </button>
              </div>
            </div>
          )}
        </div>
        )}
        <div className="bm-wrap" ref={linkWrapRef}>
          <TbButton label="Link" title={why('Insert a hyperlink')} disabled={off} active={linkOpen} onClick={toggleLinkPop}>
            Link
          </TbButton>
          {linkOpen && (
            <div className="bm-pop link-pop" ref={linkPopRef} role="dialog" aria-label="Insert a link">
              <strong className="bm-pop-head">{linkCtx.href ? 'Edit the link' : 'Insert a link'}</strong>
              <LinkPicker
                textId="link-text-input"
                hrefId="link-href-input"
                initialText={linkCtx.text}
                initialHref={linkCtx.href ?? ''}
                editing={!!linkCtx.href}
                bookmarks={p.bookmarks}
                notes={p.linkNotes}
                indexing={p.linkIndexing}
                onApply={(text, href) => {
                  p.onApplyLink(text, href);
                  setLinkOpen(false);
                }}
                onRemove={() => {
                  p.onRemoveLink();
                  setLinkOpen(false);
                }}
              />
            </div>
          )}
        </div>
      </div>
    </div>
    {!off && p.callout && (
      <div className="ribbon ribbon-table" role="toolbar" aria-label="Callout tools">
        <span className="tb-label">Callout</span>
        {Object.entries(CALLOUT_LABELS).map(([k, label]) => (
          <TbButton key={k} label={`${label} callout`} title={`Make this a ${label} box`} active={p.callout!.kind === k} onClick={() => p.block.calloutKind(k)}>
            {label}
          </TbButton>
        ))}
        <input
          className="tb-title"
          aria-label="Callout title"
          placeholder="Title (optional)"
          maxLength={80}
          value={p.callout.title}
          onChange={(e) => p.block.calloutTitle(e.target.value)}
        />
        <TbButton label="Remove callout" title="Keep the text, remove the box" className="tb-danger" onClick={p.block.calloutRemove}>
          ✕ Box
        </TbButton>
      </div>
    )}
    {!off && p.checklist && (
      <div className="ribbon ribbon-table" role="toolbar" aria-label="Checklist tools">
        <span className="tb-label">Checklist</span>
        <span className="tb-count" aria-label="Progress">
          {p.checklist.done} / {p.checklist.total} done
        </span>
        <TbButton label="Tick all" title="Tick every item in this list" onClick={() => p.block.checklistAll(true)}>
          ☑ Tick all
        </TbButton>
        <TbButton label="Untick all" title="Untick every item in this list" onClick={() => p.block.checklistAll(false)}>
          ☐ Untick all
        </TbButton>
        <TbButton label="Remove ticked" title="Delete the ticked items" className="tb-danger" disabled={p.checklist.done === 0} onClick={p.block.checklistClearDone}>
          − Ticked
        </TbButton>
      </div>
    )}
    {!off && p.inTable && (
      <div className="ribbon ribbon-table tb-table" role="toolbar" aria-label="Table tools">
        <span className="tb-label">Table</span>
        {([
          ['rowBefore', 'Row above', 'Add a row above', '＋ Row ↑'],
          ['rowAfter', 'Row below', 'Add a row below', '＋ Row ↓'],
          ['colBefore', 'Column left', 'Add a column to the left', '＋ Col ←'],
          ['colAfter', 'Column right', 'Add a column to the right', '＋ Col →'],
          ['delRow', 'Delete row', 'Delete this row', '− Row'],
          ['delCol', 'Delete column', 'Delete this column', '− Col'],
          ['delTable', 'Delete table', 'Delete the whole table', '✕ Table'],
        ] as const).map(([op, label, title, text]) => (
          <TbButton key={op} label={label} title={why(title)} disabled={off} className={op.startsWith('del') ? 'tb-danger' : undefined} onClick={() => p.onTableOp(op)}>
            {text}
          </TbButton>
        ))}
      </div>
    )}
    </>
  );
}

// ---------------------------------------------------------------------------
// Slash menu and note-link picker (floating next to the caret)
// ---------------------------------------------------------------------------
export interface MenuPos {
  top: number;
  left: number;
}

/** Keeps the active menu row visible while arrowing through a long list. */
function useScrollActive(active: number) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    ref.current?.querySelector<HTMLElement>('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [active]);
  return ref;
}

export function SlashMenu(props: {
  items: SlashCommand[];
  active: number;
  pos: MenuPos;
  onPick: (c: SlashCommand) => void;
  onHover: (i: number) => void;
}) {
  const ref = useScrollActive(props.active);
  return (
    <div ref={ref} className="float-menu" role="listbox" aria-label="Insert block" style={{ top: props.pos.top, left: props.pos.left }}>
      {props.items.map((c, i) => (
        <div
          key={c.id}
          role="option"
          aria-selected={i === props.active}
          className={`menu-item ${i === props.active ? 'active' : ''}`}
          onMouseDown={(e) => e.preventDefault()}
          onMouseEnter={() => props.onHover(i)}
          onClick={() => props.onPick(c)}
        >
          <span className="menu-main">{c.label}</span>
          <span className="menu-hint">{c.hint}</span>
        </div>
      ))}
    </div>
  );
}

export function LinkMenu(props: {
  items: NoteRef[];
  active: number;
  pos: MenuPos;
  onPick: (n: NoteRef) => void;
  onHover: (i: number) => void;
}) {
  const ref = useScrollActive(props.active);
  return (
    <div ref={ref} className="float-menu" role="listbox" aria-label="Link to note" style={{ top: props.pos.top, left: props.pos.left }}>
      {props.items.map((n, i) => (
        <div
          key={n.id}
          role="option"
          aria-selected={i === props.active}
          className={`menu-item ${i === props.active ? 'active' : ''}`}
          onMouseDown={(e) => e.preventDefault()}
          onMouseEnter={() => props.onHover(i)}
          onClick={() => props.onPick(n)}
        >
          <span className="menu-main">
            <span className="mono id-chip">{n.id}</span> {n.title}
          </span>
          <span className="menu-hint">{n.folder || 'Root'}</span>
        </div>
      ))}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Floating bar that appears over selected text
// ---------------------------------------------------------------------------
export interface SelBarState {
  top: number;
  left: number;
  /** Selection range in the document; the bar closes its link popup when this changes. */
  from: number;
  to: number;
  /** The selected text (single line), pre-filled into the link popup. */
  text: string;
  bold: boolean;
  italic: boolean;
  underline: boolean;
  strike: boolean;
  highlight: boolean;
  code: boolean;
  bullet: boolean;
  ordered: boolean;
  task: boolean;
  /** Address of the link the selection is in, or null. */
  href: string | null;
}

/** About how tall the link popup is with a full list; below this much room under the bar it may open above instead. */
const LINK_POP_HEIGHT = 460;

export type SelBarAction = 'bold' | 'italic' | 'underline' | 'strike' | 'highlight' | 'code' | 'bullet' | 'ordered' | 'task' | 'grow' | 'shrink' | 'clear' | 'bookmark' | 'cut' | 'copy';

export function SelectionBar(props: {
  state: SelBarState;
  onAction: (a: SelBarAction) => void;
  hlColor: HlColor;
  onHighlightColor: (color: HlColor | null) => void;
  onApplyLink: (text: string, href: string) => void;
  onRemoveLink: () => void;
  /** This note's bookmarks, read when the link popup opens. */
  getBookmarks: () => BookmarkEntry[];
  notes: LinkNote[];
  indexing: boolean;
  /** The link popup was closed with Esc (the editor takes the typing focus back). */
  onLinkClosed?: () => void;
  /** The focus left the bar for something other than the note (the bar is then dismissed for this selection). */
  onFocusAway?: () => void;
}) {
  const s = props.state;
  const [linkOpen, setLinkOpen] = useState(false);
  // A new selection starts with the link popup closed.
  useEffect(() => setLinkOpen(false), [s.from, s.to]);
  const toggleLink = () => setLinkOpen(!linkOpen);
  // Open the link popup on the side of the bar with more room, and never taller than that room (it scrolls inside).
  const barRef = useRef<HTMLDivElement>(null);
  const barH = barRef.current?.offsetHeight ?? 40;
  const below = window.innerHeight - (s.top + barH) - 12;
  const above = s.top - 12;
  const up = below < LINK_POP_HEIGHT && above > below;
  const room = { up, max: Math.max(180, (up ? above : below) - 6) };
  const a = props.onAction;
  return (
    <div
      className="sel-bar"
      ref={barRef}
      role="toolbar"
      aria-label="Selected text"
      style={{ top: s.top, left: s.left }}
      onBlur={(e) => {
        const to = e.relatedTarget as Element | null;
        if (to && (e.currentTarget.contains(to) || to.closest('.ProseMirror'))) return; // still in the bar, or back in the note
        props.onFocusAway?.();
      }}
    >
      <div className="sel-bar-row">
        <TbButton label="Link" title="Make the selected words a link" active={!!s.href || linkOpen} onClick={toggleLink}>
          <LinkIcon />
        </TbButton>
        <span className="sel-sep" />
        <TbButton label="Bold" title="Bold (Ctrl+B)" active={s.bold} className="tb-b" onClick={() => a('bold')}>
          B
        </TbButton>
        <TbButton label="Italic" title="Italic (Ctrl+I)" active={s.italic} className="tb-i" onClick={() => a('italic')}>
          I
        </TbButton>
        <TbButton label="Underline" title="Underline (Ctrl+U)" active={s.underline} className="tb-u" onClick={() => a('underline')}>
          U
        </TbButton>
        <TbButton label="Strikethrough" title="Strikethrough" active={s.strike} className="tb-s" onClick={() => a('strike')}>
          S
        </TbButton>
        <TbButton label="Highlight" title="Highlight (Ctrl+Shift+H)" active={s.highlight} className="tb-h" style={{ '--hl-now': `var(--hl-${props.hlColor})` } as React.CSSProperties} onClick={() => a('highlight')}>
          HI
        </TbButton>
        <HlPicker color={props.hlColor} onPick={props.onHighlightColor} />
        <TbButton label="Inline code" title="Inline code" active={s.code} className="tb-mono" onClick={() => a('code')}>
          {'</>'}
        </TbButton>
        <span className="sel-sep" />
        <TbButton label="Smaller text" title="Smaller text" onClick={() => a('shrink')}>
          A−
        </TbButton>
        <TbButton label="Larger text" title="Larger text" onClick={() => a('grow')}>
          A+
        </TbButton>
        <TbButton label="Clear formatting" title="Clear formatting (keeps links)" onClick={() => a('clear')}>
          Tₓ
        </TbButton>
        <span className="sel-sep" />
        <TbButton label="Bulleted list" title="Bulleted list" active={s.bullet} onClick={() => a('bullet')}>
          •≡
        </TbButton>
        <TbButton label="Numbered list" title="Numbered list" active={s.ordered} onClick={() => a('ordered')}>
          1.
        </TbButton>
        <TbButton label="Checklist" title="Checklist" active={s.task} onClick={() => a('task')}>
          ☑
        </TbButton>
        <span className="sel-sep" />
        <TbButton label="Bookmark here" title="Bookmark this spot, named after the selected words" onClick={() => a('bookmark')}>
          <BookmarkIcon />
        </TbButton>
        <TbButton label="Cut" title="Cut (Ctrl+X)" onClick={() => a('cut')}>
          ✂
        </TbButton>
        <TbButton label="Copy" title="Copy (Ctrl+C)" onClick={() => a('copy')}>
          ⧉
        </TbButton>
      </div>
      {linkOpen && (
        <div
          className={`bm-pop sel-link-pop link-pop ${room.up ? 'up' : ''}`}
          style={{ maxHeight: room.max }}
          role="dialog"
          aria-label="Link the selected words"
          // Esc closes the popup (like the toolbar's) and gives the typing focus back to the note, selection kept
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              e.preventDefault();
              e.stopPropagation();
              setLinkOpen(false);
              props.onLinkClosed?.();
            }
          }}
        >
          <LinkPicker
            textId="sel-link-text"
            hrefId="sel-link-href"
            initialText={s.text}
            initialHref={s.href ?? ''}
            editing={!!s.href}
            bookmarks={props.getBookmarks()}
            notes={props.notes}
            indexing={props.indexing}
            onApply={(text, href) => {
              props.onApplyLink(text, href);
              setLinkOpen(false);
            }}
            onRemove={() => {
              props.onRemoveLink();
              setLinkOpen(false);
            }}
          />
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Table of contents popover
// ---------------------------------------------------------------------------
export interface TocHeading {
  level: number;
  text: string;
  line: number;
}

export function TocPopover(props: { headings: TocHeading[]; current?: number; onJump: (h: TocHeading) => void; onClose: () => void; onFoldAll?: (on: boolean) => void }) {
  const minLevel = props.headings.length ? Math.min(...props.headings.map((h) => h.level)) : 1;
  return (
    <div className="toc-pop" role="dialog" aria-label="Table of contents">
      <div className="toc-head">
        <strong>Table of Contents</strong>
        <span className="toc-head-btns">
          {props.onFoldAll && props.headings.length > 0 && (
            <>
              <button type="button" className="bar-btn toc-icon-btn" data-testid="toc-collapse-all" aria-label="Collapse all sections" title="Collapse all sections" onClick={() => props.onFoldAll?.(true)}>
                <CollapseAllIcon />
              </button>
              <button type="button" className="bar-btn toc-icon-btn" data-testid="toc-expand-all" aria-label="Expand all sections" title="Expand all sections" onClick={() => props.onFoldAll?.(false)}>
                <ExpandAllIcon />
              </button>
            </>
          )}
        <button type="button" className="bar-btn" aria-label="Close table of contents" onClick={props.onClose}>
          ✕
        </button>
        </span>
      </div>
      {props.headings.length === 0 ? (
        <p className="toc-empty">No headings yet. Start a line with # (or use the Heading menu) to build a table of contents.</p>
      ) : (
        <>
        <ul className="toc-list">
          {props.headings.map((h) => (
            <li key={h.line}>
              <button
                type="button"
                className={`toc-item toc-l${Math.min(4, h.level - minLevel + 1)} ${props.current === h.line ? 'current' : ''}`}
                aria-current={props.current === h.line ? 'location' : undefined}
                onClick={() => props.onJump(h)}
              >
                <span className="toc-lvl">H{h.level}</span>
                <span className="toc-text">{h.text}</span>
              </button>
            </li>
          ))}
        </ul>
        </>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Backlinks
// ---------------------------------------------------------------------------
export interface BacklinksProps {
  items: NoteRef[];
  /** Notes this note links to; title is null when the note cannot be found. */
  outgoing: { id: string; title: string | null }[];
  open: boolean;
  /** Notes whose links have not been read yet (backlinks may be incomplete until this reaches 0). */
  pending: number;
  indexing: boolean;
  failed: boolean;
  isDraft: boolean;
  onToggle: () => void;
  onOpenNote: (id: string) => void;
  onRescan: () => void;
}

export function Backlinks(p: BacklinksProps) {
  return (
    <section className="backlinks" aria-label="Backlinks">
      <button type="button" className="bl-head" aria-expanded={p.open} onClick={p.onToggle}>
        <span className={`bl-chev ${p.open ? 'open' : ''}`} aria-hidden="true">
          ›
        </span>
        Backlinks <span className="bl-count">{p.items.length}</span>
      </button>
      {p.open && (
        <div className="bl-body">
          {p.isDraft ? (
            <p className="bl-empty">Save this note first. Other notes can link to it once it has an ID.</p>
          ) : p.items.length === 0 ? (
            <p className="bl-empty">
              No other note links here yet. In another note, type <code>&gt;&gt;&gt;</code> and pick this note.
            </p>
          ) : (
            <ul className="bl-list">
              {p.items.map((n) => (
                <li key={n.id}>
                  <button type="button" className="bl-item" onClick={() => p.onOpenNote(n.id)}>
                    <span className="mono id-chip">{n.id}</span>
                    <span className="bl-title">{n.title}</span>
                    <span className="bl-folder">{n.folder || 'Root'}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
          {!p.isDraft || p.outgoing.length > 0 ? (
            <>
              <div className="bl-sub">Links from this note</div>
              {p.outgoing.length === 0 ? (
                <p className="bl-empty">
                  This note links to no other note. Type <code>&gt;&gt;&gt;</code> to add one.
                </p>
              ) : (
                <ul className="bl-list">
                  {p.outgoing.map((n) => (
                    <li key={n.id}>
                      <button type="button" className={`bl-item ${n.title === null ? 'missing' : ''}`} onClick={() => p.onOpenNote(n.id)}>
                        <span className="mono id-chip">{n.id}</span>
                        <span className="bl-title">{n.title ?? 'Missing note (deleted or in the Trash)'}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </>
          ) : null}
          <div className="bl-status">
            {p.indexing || p.pending > 0 ? (
              <span>{p.failed ? 'Some notes could not be scanned.' : `Scanning notes for links… ${p.pending > 0 ? `${p.pending} left` : ''}`}</span>
            ) : (
              <span>All notes scanned.</span>
            )}
            <button type="button" className="bar-btn" onClick={p.onRescan} disabled={p.indexing && !p.failed}>
              Re-scan all
            </button>
          </div>
        </div>
      )}
    </section>
  );
}

// ---------------------------------------------------------------------------------------------------------------
// Link picker: the content of both link popups (toolbar Link button and the floating selection bar)
// ---------------------------------------------------------------------------------------------------------------

type LinkTab = 'web' | 'this' | 'other' | 'notes';
/** How many notes the Notes tab lists at once (type to narrow the rest). */
const NOTE_LIST_MAX = 100;

/** Pressing a tab or a list entry must not take the typing focus away from the field being filled in. */
const holdFocus = (e: React.MouseEvent) => e.preventDefault();

/**
 * Text plus a target picked on a tab: Web (an address) or This note (one of its bookmarks). Opens on the tab that
 * matches the link being edited. Enter adds, double-clicking a bookmark adds it straight away.
 */
export function LinkPicker(p: {
  textId: string;
  hrefId: string;
  initialText: string;
  /** The link being edited, '' for a new one. */
  initialHref: string;
  editing: boolean;
  bookmarks: BookmarkEntry[];
  /** Every note but this one, for the Notes tab (and, with their bookmarks, the Other notes tab). */
  notes: LinkNote[];
  /** The search index is still being read: the Other notes tab may be incomplete. */
  indexing?: boolean;
  onApply: (text: string, href: string) => void;
  onRemove?: () => void;
}) {
  const start = parseInternalHref(p.initialHref);
  const startBm = start && !start.note ? start.bookmark : null;
  const startNote = start?.note && !start.bookmark ? start.note : null;
  const startOther = start?.note && start.bookmark ? `${start.note}#${start.bookmark}` : null;
  const [tab, setTab] = useState<LinkTab>(startBm ? 'this' : startNote ? 'notes' : startOther ? 'other' : 'web');
  const [text, setText] = useState(p.initialText);
  const [web, setWeb] = useState(startBm || startNote || startOther ? '' : p.initialHref);
  const [otherSel, setOtherSel] = useState<string | null>(startOther);
  const [otherQuery, setOtherQuery] = useState('');
  const [bm, setBm] = useState<string | null>(startBm);
  const [filter, setFilter] = useState('');
  const [noteSel, setNoteSel] = useState<string | null>(startNote);
  const [noteQuery, setNoteQuery] = useState('');
  const textRef = useRef<HTMLInputElement>(null);
  useEffect(() => textRef.current?.focus(), []);

  const words = filter.toLowerCase().split(/\s+/).filter(Boolean);
  const shown = p.bookmarks.filter((b) => words.every((w) => `${b.label}\n${b.id}\n${b.context}`.toLowerCase().includes(w)));
  const noteHits = tab === 'notes' ? rankLinkNotes(p.notes, noteQuery) : [];
  const noteShown = noteHits.slice(0, NOTE_LIST_MAX);
  const otherHits = tab === 'other' ? rankLinkBookmarks(p.notes, otherQuery) : [];
  const otherShown = otherHits.slice(0, NOTE_LIST_MAX);
  const otherKey = (x: { note: LinkNote; id: string }) => `${x.note.id}#${x.id}`;
  const target =
    tab === 'web' ? web.trim() : tab === 'notes' ? (noteSel ? `note:${noteSel}` : '') : tab === 'other' ? (otherSel ? `note:${otherSel}` : '') : bm ? `#${bm}` : '';
  const valid =
    tab === 'web'
      ? isSafeHref(target)
      : tab === 'notes'
        ? !!noteSel && p.notes.some((n) => n.id === noteSel)
        : tab === 'other'
          ? !!otherSel && p.notes.some((n) => (n.bookmarks ?? []).some((b) => `${n.id}#${b.id}` === otherSel))
          : !!bm && p.bookmarks.some((b) => b.id === bm);
  const ok = !!text.trim() && valid;
  const chosenOther = tab === 'other' && otherSel ? otherShown.find((x) => otherKey(x) === otherSel) ?? rankLinkBookmarks(p.notes, '').find((x) => otherKey(x) === otherSel) : undefined;
  const chosenNote = tab === 'notes' && noteSel ? p.notes.find((n) => n.id === noteSel) : undefined;
  const chosenBm = tab === 'this' && bm ? p.bookmarks.find((b) => b.id === bm) : undefined;
  const hasList = (tab === 'other' && (otherHits.length > 0 || !!otherQuery.trim())) || (tab === 'notes' && p.notes.length > 0) || (tab === 'this' && p.bookmarks.length > 0);
  const chosen = chosenOther ? (
    <>
      <b>{chosenOther.label || chosenOther.id}</b> <span className="mono">{chosenOther.id}</span> in <b>{chosenOther.note.title || chosenOther.note.id}</b>{' '}
      <span className="mono">{chosenOther.note.id}</span> · {chosenOther.note.place}
    </>
  ) : chosenNote ? (
    <>
      <b>{chosenNote.title || chosenNote.id}</b> <span className="mono">{chosenNote.id}</span> · {chosenNote.place}
    </>
  ) : chosenBm ? (
    <>
      <b>{chosenBm.label || chosenBm.id}</b> <span className="mono">{chosenBm.id}</span>
      {chosenBm.context ? <> · {chosenBm.context}</> : null}
    </>
  ) : null;
  const apply = (href = target) => {
    if (!text.trim() || !href) return;
    p.onApply(text.trim(), href);
  };
  const onEnter = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter' && ok) {
      e.preventDefault();
      apply();
    }
  };
  const move = (step: number) => {
    if (shown.length === 0) return;
    const i = shown.findIndex((b) => b.id === bm);
    setBm(shown[Math.max(0, Math.min(shown.length - 1, i < 0 ? 0 : i + step))]!.id);
  };
  const moveOther = (step: number) => {
    if (otherShown.length === 0) return;
    const i = otherShown.findIndex((x) => otherKey(x) === otherSel);
    setOtherSel(otherKey(otherShown[Math.max(0, Math.min(otherShown.length - 1, i < 0 ? 0 : i + step))]!));
  };
  const moveNote = (step: number) => {
    if (noteShown.length === 0) return;
    const i = noteShown.findIndex((n) => n.id === noteSel);
    setNoteSel(noteShown[Math.max(0, Math.min(noteShown.length - 1, i < 0 ? 0 : i + step))]!.id);
  };

  const tabs: { id: LinkTab; label: string; icon: React.ReactNode }[] = [
    { id: 'web', label: 'Web', icon: <GlobeIcon /> },
    { id: 'this', label: 'This note', icon: <BookmarkIcon /> },
    { id: 'other', label: 'Other notes', icon: <NoteBookmarkIcon /> },
    { id: 'notes', label: 'Notes', icon: <NoteIcon className="bookmark-ico" /> },
  ];
  return (
    <div className="lp">
      <div className="lp-tabs" role="tablist" aria-label="Link to">
        {tabs.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            aria-selected={tab === t.id}
            className={`lp-tab ${tab === t.id ? 'on' : ''}`}
            onMouseDown={holdFocus}
            onClick={() => setTab(t.id)}
          >
            {t.icon}
            {t.label}
          </button>
        ))}
      </div>
      <label htmlFor={p.textId} className="bm-new-label">
        Text
      </label>
      <input id={p.textId} ref={textRef} type="text" value={text} placeholder="e.g. our pricing page" maxLength={200} onChange={(e) => setText(e.target.value)} onKeyDown={onEnter} />
      {tab === 'web' ? (
        <>
          <label htmlFor={p.hrefId} className="bm-new-label">
            Address
          </label>
          <input id={p.hrefId} type="text" value={web} placeholder="https://example.com" maxLength={2000} onChange={(e) => setWeb(e.target.value)} onKeyDown={onEnter} />
          {web.trim() && !isSafeHref(web.trim()) ? (
            <p className="bm-empty">Only https://, http:// and mailto: links are allowed.</p>
          ) : (
            <p className="lp-hint">https://, http:// or mailto: · opens in a new tab</p>
          )}
        </>
      ) : tab === 'other' ? (
        <>
          {otherHits.length === 0 && !otherQuery.trim() ? (
            <p className="bm-empty lp-none">No other note has bookmarks yet.</p>
          ) : (
            <>
              <input
                type="text"
                className="lp-filter"
                aria-label="Find a bookmark in any note"
                placeholder="Find a bookmark in any note"
                value={otherQuery}
                onChange={(e) => setOtherQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                    e.preventDefault();
                    moveOther(e.key === 'ArrowDown' ? 1 : -1);
                  } else onEnter(e);
                }}
              />
              {otherShown.length === 0 ? (
                <p className="bm-empty lp-none">No bookmark or note matches “{otherQuery.trim()}”.</p>
              ) : (
                <ul className="lp-list" role="listbox" aria-label="Bookmarks in other notes">
                  {otherShown.map((x) => (
                    <li key={otherKey(x)} role="option" aria-selected={otherSel === otherKey(x)}>
                      <button
                        type="button"
                        className={`lp-item ${otherSel === otherKey(x) ? 'on' : ''}`}
                        onMouseDown={holdFocus}
                        onClick={() => setOtherSel(otherKey(x))}
                        onDoubleClick={() => apply(`note:${otherKey(x)}`)}
                        title={`${x.label || x.id} (${x.id})\nin ${x.note.title || x.note.id} (${x.note.id})\n${x.note.place}\n\nClick to choose, double-click to add the link`}
                      >
                        <span className="lp-top">
                          <span className="lp-name">{x.label || x.id}</span>
                          <span className="lp-id">{x.id}</span>
                        </span>
                        {/* title and folder each get about half the line and end in … when long; the note ID always shows */}
                        <span className="lp-sub lp-parts">
                          {/* the spaces between the pieces keep the text readable for screen readers and copy (the layout ignores them) */}
                          <span className="lp-keep">in</span> <b className="lp-in lp-half">{x.note.title || x.note.id}</b> <span className="lp-keep">·</span>{' '}
                          <span className="mono lp-keep">{x.note.id}</span> <span className="lp-keep">·</span> <span className="lp-rest">{x.note.place}</span>
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
              {otherHits.length > otherShown.length && (
                <p className="lp-hint">
                  Showing {otherShown.length} of {otherHits.length}. Type to narrow the list.
                </p>
              )}
            </>
          )}
          <p className="lp-hint">
            {p.indexing ? 'Still reading your notes… the list may be incomplete. ' : ''}Searches the bookmarks of every other note. Type a note's title to see just its bookmarks.
          </p>
        </>
      ) : tab === 'notes' ? (
        p.notes.length === 0 ? (
          <p className="bm-empty lp-none">No other notes yet (or the note list is still loading).</p>
        ) : (
          <>
            <input
              type="text"
              className="lp-filter"
              aria-label="Find a note"
              placeholder="Find a note by title, ID or folder"
              value={noteQuery}
              onChange={(e) => setNoteQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                  e.preventDefault();
                  moveNote(e.key === 'ArrowDown' ? 1 : -1);
                } else onEnter(e);
              }}
            />
            {noteShown.length === 0 ? (
              <p className="bm-empty lp-none">No note matches “{noteQuery.trim()}”.</p>
            ) : (
              <ul className="lp-list" role="listbox" aria-label="Notes">
                {noteShown.map((n) => (
                  <li key={n.id} role="option" aria-selected={noteSel === n.id}>
                    <button
                      type="button"
                      className={`lp-item ${noteSel === n.id ? 'on' : ''}`}
                      onMouseDown={holdFocus}
                      onClick={() => setNoteSel(n.id)}
                      onDoubleClick={() => apply(`note:${n.id}`)}
                      title={`${n.title || n.id} (${n.id})\n${n.place}\n\nClick to choose, double-click to add the link`}
                    >
                      <span className="lp-top">
                        <span className="lp-name">{n.title || n.id}</span>
                        {n.starred && (
                          <span className="lp-star" aria-label="Starred">
                            ★
                          </span>
                        )}
                        <span className="lp-id">{n.id}</span>
                      </span>
                      <span className="lp-sub">{n.place}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
            {noteHits.length > noteShown.length && (
              <p className="lp-hint">
                Showing {noteShown.length} of {noteHits.length}. Type to narrow the list.
              </p>
            )}
          </>
        )
      ) : p.bookmarks.length === 0 ? (
        <p className="bm-empty lp-none">This note has no bookmarks yet. Put the cursor where one should go and use Bookmark in the toolbar.</p>
      ) : (
        <>
          <input
            type="text"
            className="lp-filter"
            aria-label="Find a bookmark in this note"
            placeholder="Find a bookmark in this note"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                e.preventDefault();
                move(e.key === 'ArrowDown' ? 1 : -1);
              } else onEnter(e);
            }}
          />
          {shown.length === 0 ? (
            <p className="bm-empty lp-none">No bookmark matches “{filter.trim()}”.</p>
          ) : (
            <ul className="lp-list" role="listbox" aria-label="Bookmarks in this note">
              {shown.map((b) => (
                <li key={b.id} role="option" aria-selected={bm === b.id}>
                  <button
                    type="button"
                    className={`lp-item ${bm === b.id ? 'on' : ''}`}
                    onMouseDown={holdFocus}
                    onClick={() => setBm(b.id)}
                    onDoubleClick={() => apply(`#${b.id}`)}
                    title={`${b.label || b.id} (${b.id})${b.context ? `\n${b.context}` : ''}\n\nClick to choose, double-click to add the link`}
                  >
                    <span className="lp-top">
                      <span className="lp-name">{b.label || b.id}</span>
                      <span className="lp-id">{b.id}</span>
                    </span>
                    {b.context && <span className="lp-sub">{b.context}</span>}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
      {hasList && (
        // The chosen entry in full, never cut: on a touch screen there is no hovering to read a shortened name.
        // Always there, at a fixed height, so choosing an entry never moves the list under the pointer (a popup
        // that opens upward would otherwise grow up and a double-click would land on another entry).
        <div className={`lp-chosen ${chosen ? '' : 'none'}`} aria-label="Chosen" aria-live="polite">
          {chosen ?? 'Click an entry to see it in full here.'}
        </div>
      )}
      <div className="lp-target">
        Links to <code>{target || '—'}</code>
      </div>
      <div className="sel-link-actions">
        <button type="button" className="primary bm-add-btn" disabled={!ok} onClick={() => apply()}>
          {p.editing ? 'Update' : 'Add'}
        </button>
        {p.editing && p.onRemove && (
          <button type="button" className="bar-btn danger" onClick={p.onRemove}>
            Remove link
          </button>
        )}
      </div>
    </div>
  );
}
