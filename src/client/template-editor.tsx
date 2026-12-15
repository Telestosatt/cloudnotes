import { DEFAULT_HL } from '../shared/highlight';
import { useRef, useState } from 'react';
import { DEFAULT_FORMAT } from './editing';
import { EditorToolbar } from './editor-ui';
import { RichEditor, type RichEditorHandle, type RichState } from './rich-editor';

const NONE: never[] = [];
const noop = () => undefined;

/**
 * The text of a template, written in the same editor as a note: the toolbar, the / menu and the selection bar, so
 * nobody has to know Markdown. It reports Markdown (what a template is stored as). Remount it with a new `key` to load another text.
 */
export function TemplateBodyEditor({ initial, onChange }: { initial: string; onChange: (markdown: string) => void }) {
  const rt = useRef<RichEditorHandle>(null);
  const [st, setSt] = useState<RichState>({ format: DEFAULT_FORMAT, canUndo: false, canRedo: false, inTable: false, callout: null, checklist: null, sectionDepth: 0, section: -1, selection: null, painter: false, highlighter: 'off', hlColor: DEFAULT_HL });
  const h = () => rt.current;
  return (
    <div className="tpl-rich" data-testid="tpl-rich">
      <EditorToolbar
        simple
        disabled={false}
        disabledReason=""
        canUndo={st.canUndo}
        canRedo={st.canRedo}
        inTable={st.inTable}
        onTableOp={(op) => h()?.tableOp(op)}
        callout={st.callout}
        checklist={st.checklist}
        block={{
          calloutKind: (k) => h()?.calloutKind(k),
          calloutTitle: (t) => h()?.calloutTitle(t),
          calloutRemove: () => h()?.calloutRemove(),
          checklistAll: (d) => h()?.checklistAll(d),
          checklistClearDone: () => h()?.checklistClearDone(),
        }}
        format={st.format}
        onUndo={() => h()?.undo()}
        onRedo={() => h()?.redo()}
        onHeading={(l) => h()?.heading(l)}
        onFamily={(f) => h()?.family(f)}
        onSize={(n) => h()?.size(n)}
        onAlign={(a) => h()?.align(a)}
        onLineSpacing={(lh) => h()?.lineSpacing(lh)}
        titleAlign="left"
        onTitleAlign={noop}
        onBold={() => h()?.bold()}
        onItalic={() => h()?.italic()}
        onUnderline={() => h()?.underline()}
        onStrike={() => h()?.strike()}
        onCode={() => h()?.code()}
        onCodeBlock={() => h()?.codeBlock()}
        onQuote={() => h()?.quote()}
        onHighlight={(sticky) => h()?.highlight(sticky)}
        onHighlightColor={(c) => h()?.highlightColor(c)}
        hlColor={st.hlColor}
        highlighter={st.highlighter}
        onClearFormat={() => h()?.clearFormat()}
        onFormatPainter={(sticky) => h()?.formatPainter(sticky)}
        painterOn={st.painter}
        onBulletList={() => h()?.bulletList()}
        onOrderedList={() => h()?.orderedList()}
        onChecklist={() => h()?.checklist()}
        onTable={() => h()?.table()}
        onCallout={() => h()?.callout()}
        onLinkNote={noop}
        onSlash={() => h()?.trigger('/')}
        onBookmark={noop}
        bookmarks={NONE}
        linkNotes={NONE}
        linkIndexing={false}
        onRenameBookmark={noop}
        onDeleteBookmark={noop}
        onGoToBookmark={noop}
        getLinkContext={() => h()?.linkContext() ?? { text: '', href: null }}
        onApplyLink={(text, href) => h()?.applyLink(text, href)}
        onRemoveLink={() => h()?.removeLink()}
        onLinkPopClosed={() => h()?.focus()}
        recordPhase="idle"
        recordSeconds={0}
        onRecord={noop}
        onAttach={noop}
        onEmbed={noop}
      />
      <div className="tpl-rich-body editor-inner">
        <RichEditor
          ref={rt}
          initialMarkdown={initial}
          editable
          placeholder="Write the template here. Type / for headings, lists and checklists, or use the toolbar."
          notes={NONE}
          resolveTitle={() => null}
          onOpenNote={noop}
          onDoc={(md) => onChange(md)}
          onState={setSt}
        />
      </div>
    </div>
  );
}
