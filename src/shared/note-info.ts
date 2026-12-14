/** Small facts about a note, shared by the note hover card and the Note info panel. */

/** "about 2 min read" (200 words a minute, like the status line), or '' for an empty note. */
export function readingTime(words: number): string {
  if (words <= 0) return '';
  return `about ${Math.max(1, Math.ceil(words / 200))} min read`;
}

/** "412 words · about 2 min read". */
export function wordsLine(words: number): string {
  const base = `${words.toLocaleString('en-US')} ${words === 1 ? 'word' : 'words'}`;
  const r = readingTime(words);
  return r ? `${base} · ${r}` : base;
}
