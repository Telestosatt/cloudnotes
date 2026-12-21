import React, { useState } from 'react';
import { updateEditedSettings, useEditSettings, type Settings } from '../settings';
import { PDF_KEYS, SettingRow, SyncBadge, TabReset, ScopeIntro } from './common';
import { ANDROID_PRINT_HINT } from '../ui-common';

/** Defaults for the PDF export window. Only changed here; a single export can differ without touching them. */
/** Number box for the custom default line spacing: any value from 0.5 to 5, applied as soon as it is valid. */
export function LeadingCustomInput({ value, onChange }: { value: number; onChange: (n: number) => void }) {
  const [text, setText] = useState(String(value));
  return (
    <input
      className="tb-lh-input"
      type="number"
      aria-label="Custom line spacing value"
      min={0.5}
      max={5}
      step="0.01"
      value={text}
      onChange={(e) => {
        setText(e.target.value);
        const n = Number(e.target.value);
        if (e.target.value !== '' && Number.isFinite(n) && n >= 0.5 && n <= 5) onChange(Math.round(n * 100) / 100);
      }}
      onBlur={() => setText(String(value))}
    />
  );
}

/** Explains why page numbers depend on the browser, and the Firefox setting that prints them. */
export function PageNumbersInfo() {
  return (
    <>
      <p style={{ margin: '0 0 0.4rem' }}>
        <strong>Chrome and Edge</strong> print “1 / 3” at the bottom of every page from this option. <strong>Firefox</strong> does not support that feature, so nothing is printed there. Firefox has its own header and footer settings instead, which can print the page numbers:
      </p>
      <ol style={{ margin: '0 0 0.4rem', paddingLeft: '1.2rem' }}>
        <li>Open <code>about:config</code> in Firefox and search for <code>print.print_header</code> and <code>print.print_footer</code>.</li>
        <li>Clear <code>print_headerleft</code>, <code>print_headercenter</code>, <code>print_headerright</code>, <code>print_footerleft</code> and <code>print_footercenter</code>.</li>
        <li>Set <code>print_footerright</code> to <code>&amp;PT</code>, which prints “page of total”.</li>
        <li>In the print window, tick “Print headers and footers”.</li>
      </ol>
      <p style={{ margin: 0 }}>You then get only the page number at the bottom, with no site address or date. Firefox remembers this for every note on that device; on another device (phone, tablet) set it there too. Not checked in every Firefox version.</p>
    </>
  );
}

export function PdfExportTab() {
  const s = useEditSettings();
  const set = <K extends keyof Settings>(key: K, value: Settings[K]) => updateEditedSettings({ [key]: value } as Partial<Settings>);
  const box = (key: keyof Settings & `pdf${string}`, label: string, hint?: string, info?: React.ReactNode) => (
    <SettingRow keys={[key]} id={`set-${key}`} label={label} hint={hint} info={info}>
      <input id={`set-${key}`} type="checkbox" checked={s[key] as boolean} onChange={(e) => set(key, e.target.checked as never)} />
    </SettingRow>
  );
  return (
    <div className="settings-tab" data-testid="pdf-export-tab">
      <ScopeIntro>
        These are the starting choices of the PDF export window. Changing them in the window affects only that one export. <SyncBadge />
      </ScopeIntro>
      <div className="section-box">
        <h4>Export window</h4>
        {box('pdfAsk', 'Ask me each time', 'Show the export window when you click PDF. When off, the choices below are used straight away.')}
      </div>
      <div className="section-box">
        <h4>Details under the title</h4>
        {box('pdfId', 'Note ID')}
        {box('pdfPath', 'Folder full path')}
        {box('pdfCreated', 'Created time')}
        {box('pdfUpdated', 'Last updated time')}
        {box('pdfExported', 'Export time')}
      </div>
      <div className="section-box">
        <h4>File name</h4>
        {box('pdfFileId', 'Start the file name with the note ID', 'The file name is taken from the note title. Some browsers (Edge, for one) may suggest their own name instead.')}
      </div>
      <div className="section-box">
        <h4>Pages</h4>
        {box('pdfPageNumbers', 'Page numbers', 'Printed at the bottom of every page in Chrome and Edge. Tap ⓘ for Firefox.', <PageNumbersInfo />)}
        {box('pdfAndroid', 'Printing in Android', ANDROID_PRINT_HINT)}
      </div>
      <TabReset keys={PDF_KEYS} name="PDF Export" />
    </div>
  );
}
