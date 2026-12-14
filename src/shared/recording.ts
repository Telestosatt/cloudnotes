/**
 * Recording quality choices for the voice recorder. Shared by the browser (recorder, Settings) and the Settings
 * validation. The filters are the browser's own (noise suppression, echo cancellation, automatic volume levelling);
 * the bitrate is a target the browser aims for, so real files can be a little smaller or bigger.
 */
export type RecQuality = 'compact' | 'voice' | 'meeting' | 'music' | 'raw';

export interface RecPreset {
  label: string;
  /** What it is for (shown under the choice). */
  hint: string;
  noiseSuppression: boolean;
  echoCancellation: boolean;
  autoGainControl: boolean;
  channels: 1 | 2;
  kbps: number;
}

export const REC_QUALITIES: readonly RecQuality[] = ['compact', 'voice', 'meeting', 'music', 'raw'];
export const DEFAULT_REC_QUALITY: RecQuality = 'voice';

export const REC_PRESETS: Record<RecQuality, RecPreset> = {
  compact: { label: 'Voice – compact', hint: 'Long dictation, small files', noiseSuppression: true, echoCancellation: true, autoGainControl: true, channels: 1, kbps: 24 },
  voice: { label: 'Voice – standard', hint: 'Normal voice notes (earphones or laptop mic)', noiseSuppression: true, echoCancellation: true, autoGainControl: true, channels: 1, kbps: 48 },
  meeting: { label: 'Meeting / lecture', hint: 'A room, people further from the mic', noiseSuppression: true, echoCancellation: false, autoGainControl: true, channels: 1, kbps: 64 },
  music: { label: 'Music / high quality', hint: 'Music, natural sound (no filters)', noiseSuppression: false, echoCancellation: false, autoGainControl: false, channels: 2, kbps: 128 },
  raw: { label: 'Raw / best', hint: 'Unfiltered, for editing elsewhere', noiseSuppression: false, echoCancellation: false, autoGainControl: false, channels: 2, kbps: 192 },
};

export const cleanRecQuality = (v: unknown): RecQuality | null => (REC_QUALITIES.includes(v as RecQuality) ? (v as RecQuality) : null);

/** About how many MB one hour takes at this quality. */
export const mbPerHour = (q: RecQuality) => Math.round((REC_PRESETS[q].kbps * 1000 * 3600) / 8 / 1024 / 1024);

/** About how long a recording can be before it reaches `maxBytes` (one file), in seconds. */
export const secondsFor = (q: RecQuality, maxBytes: number) => Math.floor(maxBytes / ((REC_PRESETS[q].kbps * 1000) / 8));

/** "1 h 30 min", "45 min", "2 min" */
export function durationText(seconds: number): string {
  const m = Math.max(0, Math.floor(seconds / 60));
  const h = Math.floor(m / 60);
  if (h === 0) return `${m} min`;
  return m % 60 ? `${h} h ${m % 60} min` : `${h} h`;
}
