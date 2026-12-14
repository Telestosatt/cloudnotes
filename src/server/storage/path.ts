import { HttpError } from '../env';

const bad = (m: string) => new HttpError(400, m);

/** Splits a path into validated segments. Rejects ".", "..", encoded variants, backslashes and control chars. */
export function cleanSegments(raw: string, label: string): string[] {
  if (raw.includes('\\')) throw bad(`${label} must not contain backslashes.`);
  const segs = raw.split('/').filter((s) => s.length > 0);
  if (segs.length > 20) throw bad(`${label} is too deep.`);
  for (const s of segs) {
    let d = s;
    try {
      d = decodeURIComponent(s);
    } catch {
      /* keep raw */
    }
    if (
      s === '.' || s === '..' || d === '.' || d === '..' ||
      s.length > 255 || /[\u0000-\u001f\u007f]/.test(d) || d.includes('/') || d.includes('\\')
    ) {
      throw bad(`${label} contains an invalid path segment.`);
    }
  }
  return segs;
}
