import { formatBytes } from '../shared/media';

/** Measures upload speed over the last few seconds (a steady figure, not a jumpy one). */
export class SpeedMeter {
  private samples: { t: number; bytes: number }[] = [];
  constructor(private windowMs = 4000, private now: () => number = () => Date.now()) {}

  /** Records the total number of bytes sent so far. */
  add(bytes: number) {
    const t = this.now();
    this.samples.push({ t, bytes });
    while (this.samples.length > 2 && t - this.samples[0].t > this.windowMs) this.samples.shift();
  }
  /** Bytes per second, or 0 while there is not enough to tell. */
  speed(): number {
    const a = this.samples[0];
    const b = this.samples[this.samples.length - 1];
    if (!a || !b || b.t - a.t < 400 || b.bytes < a.bytes) return 0;
    return ((b.bytes - a.bytes) * 1000) / (b.t - a.t);
  }
  /** Seconds left at the current speed, or null when unknown. */
  eta(remaining: number): number | null {
    const s = this.speed();
    return s > 0 ? Math.max(0, remaining / s) : null;
  }
}

export function formatDuration(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} min ${String(s % 60).padStart(2, '0')} s`;
  return `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')} min`;
}

export interface UploadView {
  /** The file being sent and its place among the files of this Save. */
  name: string;
  index: number;
  count: number;
  /** Bytes sent of everything this Save uploads, and its total. */
  sent: number;
  total: number;
  /** Bytes per second (0 = not known yet) and seconds left (null = not known yet). */
  speed: number;
  eta: number | null;
  /** 'sending': the browser is still sending. 'syncing': everything has left the browser and the storage has not confirmed yet. */
  stage: 'sending' | 'syncing';
}

export function progressPercent(v: UploadView): number {
  return v.total > 0 ? Math.min(100, Math.floor((v.sent / v.total) * 100)) : 0;
}

/** The detail line under the bar for stage 1. */
export function sendingText(v: UploadView): string {
  const parts = [`${progressPercent(v)}%`, `${formatBytes(v.sent)} of ${formatBytes(v.total)}`];
  if (v.speed > 0) parts.push(`${formatBytes(v.speed)}/s`);
  if (v.eta !== null) parts.push(`about ${formatDuration(v.eta)} left`);
  return parts.join(' · ');
}
