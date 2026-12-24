import { DEFAULT_SETTINGS, updateEditedSettings, useEditSettings, type Settings } from '../settings';
import { AI_MODELS, AI_WORDS_DEFAULT, AI_WORDS_MAX, AI_WORDS_MIN, AI_WORDS_PRESETS, FREE_NEURONS_PER_DAY, estimateNeurons } from '../../shared/rewrite';
import { FREE_MINUTES_PER_DAY, VOICE_TYPE_MAX_MINUTES, VOICE_TYPE_MIN_MINUTES } from '../../shared/transcribe';
import { AiUsageCard, type AiUsageState } from '../ai-usage-ui';
import { AI_KEYS, MinutesChoice, NumberChoice, SettingRow, SyncBadge, TabReset, ScopeIntro } from './common';

/** The AI tools (Voice typing, Tidy up / Summarize / Bullet points): the limits and the model. */
/** How many runs fit into the free daily allowance, if each costs the average of the three modes (rounded to tens). */
const runsPerDay = (neuronsForThree: number): number => Math.round(FREE_NEURONS_PER_DAY / (neuronsForThree / 3) / 10) * 10;

export function AiTab({ usage }: { usage: AiUsageState }) {
  const s = useEditSettings();
  const set = <K extends keyof Settings>(key: K, value: Settings[K]) => updateEditedSettings({ [key]: value } as Partial<Settings>);
  return (
    <div className="settings-tab" data-testid="ai-tab">
      <ScopeIntro>
        Changes apply immediately and are kept on the server. <SyncBadge />
      </ScopeIntro>

      <AiUsageCard state={usage} model={s.aiModel} />

      <div className="section-box">
        <h4>Tidy up, Summarize and Bullet points</h4>
        <SettingRow keys={['aiModel']}
          id="set-aimodel"
          label="Tidy up and Summarize: AI model"
          hint={`Which AI model writes the result of Tidy up, Summarize and Bullet points. The neurons shown are what ONE run (one Tidy up, Summarize or Bullet points) costs on average for a note of about 300 words; a summary costs less than a Tidy up. The cost is counted against the free 10,000 AI neurons a day (shared with Voice typing and Transcribe). Your choice is used right away; no server setting needs changing.`}
          info={
            <>
              <p>This picks the AI model that writes the result of Tidy up, Summarize and Bullet points. The "Written by …" line under a result says which model wrote it. Each run uses some of your free 10,000 AI neurons a day (shared with Voice typing and Transcribe); a longer text costs more.</p>

              <p><strong>Which model for which mode (best first)</strong></p>
              <ul>
                <li><strong>Tidy up:</strong> 1. Gemma 4 (keeps every fact, list and layout, and fixes typos), 2. Llama 3.1 8B, 3. Mistral Small 3.1. Avoid Granite here: it can drop facts.</li>
                <li><strong>Summarize:</strong> 1. Gemma 4, 2. Mistral Small 3.1 (accurate, but hardly shorter), 3. Llama 3.1 8B (sometimes names the wrong main reason). Avoid Granite here: it can turn a sentence around.</li>
                <li><strong>Bullet points:</strong> 1. Gemma 4, 2. Granite 4.0 micro (good for bullets, and the cheapest), 3. Llama 3.1 8B, 4. Mistral Small 3.1.</li>
              </ul>

              <p><strong>Cost of one run</strong> (a 287-word note: the measured cost of Tidy up, Summarize and Bullet points together, divided by 3)</p>
              <ul>
                {AI_MODELS.map((m) => (
                  <li key={m.id}>
                    {m.name} ({m.maker}): about {Math.round(m.neurons / 3)} neurons per run on average, roughly {runsPerDay(m.neurons).toLocaleString('en-US')} runs a day. Tidy up about {estimateNeurons(287, 'tidy', m.id)}, Summarize about {estimateNeurons(287, 'summarize', m.id)}, Bullet points about {estimateNeurons(287, 'bullets', m.id)} (the split is an estimate).
                  </li>
                ))}
              </ul>

              <p><strong>If a model stops working</strong> (an error saying it is retired or deprecated), switch to Llama 3.1 8B, then Mistral Small 3.1, which is from another company.</p>

              <p><strong>Models tested and removed</strong> (so you do not test them again)</p>
              <ul>
                <li>Llama 3.3 70B (Meta): about 217 neurons, 5 times Gemma 4, and no better.</li>
                <li>GLM 4.7 Flash (Zhipu AI): about 39 neurons; dropped your open question in Summarize and Bullet points.</li>
                <li>PhoneLLM mini (Daily): about 24 neurons; Tidy up turned the note into one paragraph, Bullet points were too short.</li>
                <li>Qwen3 30B (Alibaba): retired by Cloudflare on 20 November 2026.</li>
              </ul>
              <p>Untested ones worth a look later: check Cloudflare's price list first, skip thinking models (they cost hidden extra tokens) and paid-only ones.</p>

              <p>Always read the preview first: any model can drop or change a fact. Nothing in your note changes until you press Replace or Insert below, and Undo takes it back.</p>
            </>
          }
        >
          <select id="set-aimodel" value={s.aiModel} onChange={(e) => set('aiModel', e.target.value)}>
            {AI_MODELS.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name} ({m.maker}){m.id === DEFAULT_SETTINGS.aiModel ? ' · recommended' : ''} · ~{Math.round(m.neurons / 3)} neurons a run
              </option>
            ))}
          </select>
        </SettingRow>
        <SettingRow keys={['aiMaxWords', 'aiModel']}
          id="set-aimax"
          label="Tidy up and Summarize: longest text"
          hint={`The most words one Tidy up, Summarize or Bullet points run may send (from ${AI_WORDS_MIN.toLocaleString('en-US')} to ${AI_WORDS_MAX.toLocaleString('en-US')}); a longer text is not sent, and you are asked to select a smaller part. A full-size run of ${s.aiMaxWords.toLocaleString('en-US')} words uses about ${Math.max(1, Math.round((estimateNeurons(s.aiMaxWords, 'tidy', s.aiModel) / FREE_NEURONS_PER_DAY) * 100))}% of the free daily AI allowance (shared with Voice typing and Transcribe). It is a rough estimate.${s.aiMaxWords > 5000 ? ' Very long text may lose detail: a summary of a huge note is better done in two parts.' : ''}`}
        >
          <NumberChoice id="set-aimax" value={s.aiMaxWords} onChange={(n) => set('aiMaxWords', n)} presets={AI_WORDS_PRESETS} min={AI_WORDS_MIN} max={AI_WORDS_MAX} def={AI_WORDS_DEFAULT} unit="words" label="Words" />
        </SettingRow>
      </div>

      <div className="section-box">
        <h4>Voice typing</h4>
        <SettingRow keys={['voiceTypeMinutes']}
          id="set-voicetype"
          label="Voice typing: longest take"
          hint={`Voice typing stops and sends by itself after this long (you can stop it sooner). From ${VOICE_TYPE_MIN_MINUTES} to ${VOICE_TYPE_MAX_MINUTES} minutes. ${s.voiceTypeMinutes} min uses about ${Math.max(1, Math.round((s.voiceTypeMinutes / FREE_MINUTES_PER_DAY) * 100))}% of the free daily allowance of speech-to-text (about ${FREE_MINUTES_PER_DAY} minutes a day, shared with Transcribe). The text comes back after you stop, so a long take means a longer wait.`}
        >
          <MinutesChoice id="set-voicetype" value={s.voiceTypeMinutes} onChange={(n) => set('voiceTypeMinutes', n)} />
        </SettingRow>
      </div>
      <TabReset keys={AI_KEYS} name="AI Tools" />
    </div>
  );
}
