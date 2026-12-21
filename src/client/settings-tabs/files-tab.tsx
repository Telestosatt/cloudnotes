import { getMediaLimits } from '../media';
import { PART_SIZE_CHOICES, SINGLE_FILE_CHOICES, maxMediaBytes, formatBytes, MAX_AUDIO_BYTES } from '../../shared/media';
import { DEFAULT_REC_QUALITY, REC_PRESETS, REC_QUALITIES, durationText, mbPerHour, secondsFor } from '../../shared/recording';
import { NOTE_MB_DEFAULT, NOTE_MB_MAX, NOTE_MB_MIN, noteMbEstimate, updateEditedSettings, useEditSettings, type Settings } from '../settings';
import { MEDIA_KEYS, MbChoice, NOTE_MB_PRESETS, NumberChoice, SettingRow, SyncBadge, TabReset, ScopeIntro } from './common';

/** Attachments and pictures: how big files are stored and how pictures show in notes. */
export function FilesTab() {
  const s = useEditSettings();
  const set = <K extends keyof Settings>(key: K, value: Settings[K]) => updateEditedSettings({ [key]: value } as Partial<Settings>);
  return (
    <div className="settings-tab" data-testid="media-tab">
      <ScopeIntro>
        Changes apply immediately and are kept on the server. <SyncBadge />
      </ScopeIntro>

      <div className="section-box">
        <h4>Media</h4>
        <SettingRow keys={['singleFileMb']}
          id="set-singlefile"
          label="Biggest file stored as one piece"
          hint={`Files up to ${s.singleFileMb} MB are stored as one normal file. Bigger ones can be stored in numbered parts; your note still shows one file.`}
          info={
            <>
              <p><strong>Cloudflare Workers limits (free plan)</strong></p>
              <ul>
                <li>One request may carry at most <strong>100 MB</strong>. A file stored as one piece is one request, so 95 MB is the highest that works there (a little room is kept for headers).</li>
                <li>The Worker has <strong>128 MB</strong> of memory, but files are streamed through it, so a 95 MB file does not fill it.</li>
                <li>If an upload breaks halfway (weak Wi-Fi, a sleeping laptop), a single file must start again from the beginning, while a split file only repeats the part that failed.</li>
              </ul>
              <p><strong>Recommendation:</strong> on Cloudflare keep <strong>95 MB</strong> on a fast, stable connection, or <strong>25–50 MB</strong> if uploads often fail.</p>
              <p><strong>Type your own</strong> is for a server of your own, where these limits can be raised (set <code>MEDIA_MAX_REQUEST_MB</code> on that server). While the server is still Cloudflare, a bigger number is not used: the app keeps to what the server accepts and tells you so.</p>
              <p>A part is never bigger than this limit. Files that are already stored keep working unchanged.</p>
            </>
          }
        >
          <MbChoice id="set-singlefile" value={s.singleFileMb} presets={SINGLE_FILE_CHOICES} recommended={95} onChange={(n) => set('singleFileMb', n)} />
        </SettingRow>
        <SettingRow keys={['imageView']}
          id="set-imageview"
          label="Pictures in notes"
          hint="The full picture shows every picture in full size. A one-line chip keeps a note with many screenshots short: click it to Open, Copy or Download; rest the mouse on it for a preview."
        >
          <select id="set-imageview" value={s.imageView} onChange={(e) => set('imageView', e.target.value as Settings['imageView'])}>
            <option value="chip">One-line chip</option>
            <option value="card">Full picture (default)</option>
          </select>
        </SettingRow>
        <SettingRow keys={['recordQuality']}
          id="set-recquality"
          label="Voice recording quality"
          hint={`What the recorder starts with. A different choice in the recorder is for that one recording only. ${REC_PRESETS[s.recordQuality].hint}: about ${mbPerHour(s.recordQuality)} MB per hour, up to about ${durationText(secondsFor(s.recordQuality, MAX_AUDIO_BYTES))} in one recording.`}
        >
          <select id="set-recquality" value={s.recordQuality} onChange={(e) => set('recordQuality', e.target.value as Settings['recordQuality'])}>
            {REC_QUALITIES.map((q) => (
              <option key={q} value={q}>
                {REC_PRESETS[q].label}
                {q === DEFAULT_REC_QUALITY ? ' (default)' : ''}
              </option>
            ))}
          </select>
        </SettingRow>
        <SettingRow keys={['recordBackup']}
          id="set-recbackup"
          label="Keep a copy while recording"
          hint="Saves the recording in this browser second by second, so a closed tab, a browser crash or a flat battery does not lose it: next time you open a note, it is offered back (Review it / Discard). Off: a recording that was not stopped is lost."
        >
          <input id="set-recbackup" type="checkbox" checked={s.recordBackup} onChange={(e) => set('recordBackup', e.target.checked)} />
        </SettingRow>
        <SettingRow keys={['singleFileMb', 'bigFiles']}
          id="set-bigfiles"
          label={`Files over ${s.singleFileMb} MB`}
          hint="What to do when you add a file that is bigger than the limit above: split it into parts, ask you each time, or refuse it."
        >
          <select id="set-bigfiles" value={s.bigFiles} onChange={(e) => set('bigFiles', e.target.value as Settings['bigFiles'])}>
            <option value="ask">Ask me each time (default)</option>
            <option value="split">Always split into parts</option>
            <option value="skip">Never accept them</option>
          </select>
        </SettingRow>
        <SettingRow keys={['partSizeMb', 'singleFileMb']}
          id="set-partsize"
          label="Size of one part"
          hint={`Used when a bigger file is split (never more than the limit above). Largest file with these settings: ${formatBytes(maxMediaBytes(s.partSizeMb, s.singleFileMb, getMediaLimits()))}.`}
          info={
            <>
              <p><strong>Cloudflare Workers limits (free plan)</strong></p>
              <ul>
                <li>One request may carry at most <strong>100 MB</strong>. Every part is one request, so a part can never be bigger than that.</li>
                <li>A Worker may make at most <strong>50 calls</strong> to your cloud storage per request. Playing or downloading a split file reads all its parts in one request, so a file may have at most <strong>32 parts</strong>. That is why a smaller part size lowers the largest file you can add (5 MB → 160 MB, 25 MB → 800 MB, 50 MB → 1.6 GB, 90 MB → 2.8 GB).</li>
                <li>The Worker has <strong>128 MB</strong> of memory, but files are streamed through it, so this does not limit you.</li>
              </ul>
              <p><strong>Recommendation:</strong> keep <strong>50 MB</strong> on a good connection (a part takes seconds to send, and a failed one is simply repeated). Choose 5–25 MB on a slow or unreliable connection, because a small part costs less to repeat. 90 MB gains little over 50 MB.</p>
              <p><strong>Type your own</strong> is for a server of your own, where the limits can be raised (<code>MEDIA_MAX_REQUEST_MB</code> and <code>MEDIA_MAX_PARTS</code>). Files that are already split keep the part size they were saved with.</p>
            </>
          }
        >
          <MbChoice id="set-partsize" value={s.partSizeMb} presets={PART_SIZE_CHOICES} recommended={50} onChange={(n) => set('partSizeMb', n)} />
        </SettingRow>
      </div>
      <div className="section-box">
        <h4>Note</h4>
        <SettingRow keys={['noteMaxMb']}
          id="set-notemax"
          label="Biggest note (text only)"
          hint={`A note's text may be up to ${s.noteMaxMb} MB: about ${noteMbEstimate(s.noteMaxMb).words.toLocaleString('en-US')} words, or ${noteMbEstimate(s.noteMaxMb).pages.toLocaleString('en-US')} pages. Pictures and files are not counted.${s.noteMaxMb > NOTE_MB_DEFAULT ? ' Above 10 MB, saving may fail on Cloudflare\'s free plan.' : ''}`}
          info={
            <>
              <p><strong>What the limit means</strong></p>
              <ul>
                {[5, 10, 20, NOTE_MB_MAX].map((mb) => (
                  <li key={mb}>
                    <strong>{mb} MB</strong> ≈ {noteMbEstimate(mb).words.toLocaleString('en-US')} words ≈ {noteMbEstimate(mb).pages.toLocaleString('en-US')} pages
                  </li>
                ))}
              </ul>
              <p>This is a rough guide: 6 characters per word (with its space) and 500 words per page. A page of a printed book holds about 330 words, so it counts as more pages there. Tables, code and formatting marks use more characters for the same words.</p>
              <p>The limit counts characters of text. A note that is already bigger than a lowered limit still opens; it just cannot be saved until you shorten it or raise the limit.</p>
              <p><strong>Highest value: {NOTE_MB_MAX} MB.</strong> A save is copied several times in the Worker, which has 128 MB of memory (and 10 ms of CPU time on the free plan), so a very large note can fail to save. <strong>10 MB</strong> is the safe default.</p>
            </>
          }
        >
          <NumberChoice id="set-notemax" value={s.noteMaxMb} onChange={(n) => set('noteMaxMb', n)} presets={NOTE_MB_PRESETS} min={NOTE_MB_MIN} max={NOTE_MB_MAX} def={NOTE_MB_DEFAULT} unit="MB" label="Size in MB" />
        </SettingRow>
      </div>
      <TabReset keys={MEDIA_KEYS} name="Media" />
    </div>
  );
}
