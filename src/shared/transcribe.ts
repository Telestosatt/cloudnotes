/** Shared by the Worker and the app: the languages offered and the size of one piece of audio. */
export const TRANSCRIBE_MAX_BYTES = 4 * 1024 * 1024;

/** Whisper language codes. An empty code means "detect the language". */
export const TRANSCRIBE_LANGS: { code: string; name: string }[] = [
  { code: '', name: 'Auto-detect' },
  { code: 'en', name: 'English' },
  { code: 'hi', name: 'Hindi' },
  { code: 'te', name: 'Telugu' },
  { code: 'ta', name: 'Tamil' },
  { code: 'kn', name: 'Kannada' },
  { code: 'ml', name: 'Malayalam' },
  { code: 'mr', name: 'Marathi' },
  { code: 'bn', name: 'Bengali' },
  { code: 'gu', name: 'Gujarati' },
  { code: 'pa', name: 'Punjabi' },
  { code: 'ur', name: 'Urdu' },
  { code: 'ar', name: 'Arabic' },
  { code: 'zh', name: 'Chinese' },
  { code: 'nl', name: 'Dutch' },
  { code: 'fr', name: 'French' },
  { code: 'de', name: 'German' },
  { code: 'id', name: 'Indonesian' },
  { code: 'it', name: 'Italian' },
  { code: 'ja', name: 'Japanese' },
  { code: 'ko', name: 'Korean' },
  { code: 'pt', name: 'Portuguese' },
  { code: 'ru', name: 'Russian' },
  { code: 'es', name: 'Spanish' },
  { code: 'tr', name: 'Turkish' },
];

/** The free allowance of Workers AI for Whisper, in minutes of audio per day (10,000 neurons at about 46.6 per minute). */
export const FREE_MINUTES_PER_DAY = 214;

/** Voice typing: the longest single take, in minutes (the Settings choice is kept between these). */
export const VOICE_TYPE_MIN_MINUTES = 1;
export const VOICE_TYPE_MAX_MINUTES = 30;
export const VOICE_TYPE_DEFAULT_MINUTES = 5;
export const VOICE_TYPE_PRESETS: readonly number[] = [2, 5, 10, 15, 30];
