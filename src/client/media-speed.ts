/**
 * Extras for the audio and video players: a playback speed control (1×, 1.25×, 1.5×, 1.75×, 2× or your own number) and a
 * workaround for recordings whose length is not stored in the file.
 */
export const SPEEDS = [1, 1.25, 1.5, 1.75, 2] as const;
const KEY = 'cn-media-speed';
export const MIN_SPEED = 0.25;
export const MAX_SPEED = 4;

export const formatSpeed = (r: number) => `${Number.isInteger(r) ? r : Number(r.toFixed(2))}×`;

/** The speed used last time (a per-browser convenience; storage can be unavailable, so it is always optional). */
export function savedSpeed(): number {
  try {
    const n = Number(localStorage.getItem(KEY));
    return n >= MIN_SPEED && n <= MAX_SPEED ? n : 1;
  } catch {
    return 1;
  }
}
export function saveSpeed(n: number) {
  try {
    localStorage.setItem(KEY, String(n));
  } catch {
    /* ignore */
  }
}

/**
 * Voice recordings made by the browser (WebM) do not say how long they are, so a player first shows a full or jumpy seek bar until
 * it has read the whole file. Asking for a position far past the end makes the browser find the real length at once.
 */
export function fixUnknownDuration(media: HTMLMediaElement) {
  let probing = false;
  const finish = () => {
    if (!probing || !Number.isFinite(media.duration)) return;
    probing = false;
    media.currentTime = 0;
  };
  media.addEventListener('loadedmetadata', () => {
    if (media.duration === Infinity) {
      probing = true;
      try {
        media.currentTime = 1e7;
      } catch {
        probing = false;
      }
    }
  });
  media.addEventListener('durationchange', finish);
  media.addEventListener('timeupdate', finish);
}

/** Free space above and below `el` inside the part of the page that scrolls (the list must not be cut off by it). */
export function roomAround(el: HTMLElement, need: number) {
  let p: HTMLElement | null = el.parentElement;
  while (p && p !== document.body) {
    const oy = getComputedStyle(p).overflowY;
    if ((oy === 'auto' || oy === 'scroll') && p.scrollHeight > p.clientHeight) break;
    p = p.parentElement;
  }
  const box = el.getBoundingClientRect();
  const top = p && p !== document.body ? p.getBoundingClientRect().top : 0;
  const bottom = p && p !== document.body ? p.getBoundingClientRect().bottom : window.innerHeight;
  return { above: box.top - top, below: bottom - box.bottom, need };
}

/** A small "1×" button that opens a list of speeds. Returns the element to put next to the player. */
export function createSpeedControl(media: HTMLMediaElement): HTMLElement {
  const root = document.createElement('span');
  root.className = 'rt-speed';

  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'rt-speed-btn';
  btn.title = 'Playback speed';
  btn.setAttribute('aria-haspopup', 'true');
  btn.setAttribute('aria-expanded', 'false');

  const menu = document.createElement('div');
  menu.className = 'rt-speed-menu';
  menu.hidden = true;
  menu.setAttribute('role', 'menu');

  const apply = (rate: number) => {
    media.defaultPlaybackRate = rate;
    media.playbackRate = rate;
    saveSpeed(rate);
    paint();
  };
  const paint = () => {
    const r = media.playbackRate || 1;
    btn.textContent = formatSpeed(r);
    for (const b of menu.querySelectorAll<HTMLButtonElement>('button[data-rate]')) b.classList.toggle('on', Number(b.dataset.rate) === r);
  };
  const close = () => {
    menu.hidden = true;
    btn.setAttribute('aria-expanded', 'false');
    document.removeEventListener('pointerdown', outside, true);
  };
  const outside = (e: Event) => {
    if (!root.contains(e.target as Node)) close();
  };
  const open = () => {
    // The list normally opens upwards; near the top of the window there is no room, so it opens downwards.
    menu.hidden = false;
    const room = roomAround(btn, menu.offsetHeight || 200);
    menu.classList.toggle('down', room.above < room.need && room.below > room.above);
    btn.setAttribute('aria-expanded', 'true');
    document.addEventListener('pointerdown', outside, true);
  };

  for (const r of SPEEDS) {
    const b = document.createElement('button');
    b.type = 'button';
    b.dataset.rate = String(r);
    b.setAttribute('role', 'menuitem');
    b.textContent = formatSpeed(r);
    b.addEventListener('click', () => {
      apply(r);
      close();
    });
    menu.append(b);
  }
  const custom = document.createElement('div');
  custom.className = 'rt-speed-custom';
  const input = document.createElement('input');
  input.type = 'number';
  input.className = 'rt-speed-input';
  input.min = String(MIN_SPEED);
  input.max = String(MAX_SPEED);
  input.step = '0.05';
  input.placeholder = 'Custom';
  input.setAttribute('aria-label', `Custom speed (${MIN_SPEED} to ${MAX_SPEED})`);
  const set = document.createElement('button');
  set.type = 'button';
  set.className = 'rt-speed-set';
  set.textContent = 'Set';
  const commit = () => {
    const n = Number(input.value);
    if (!(n >= MIN_SPEED && n <= MAX_SPEED)) {
      input.value = '';
      input.placeholder = `${MIN_SPEED}–${MAX_SPEED}`;
      return;
    }
    apply(Math.round(n * 100) / 100);
    input.value = '';
    close();
  };
  set.addEventListener('click', commit);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      commit();
    } else if (e.key === 'Escape') close();
  });
  custom.append(input, set);
  menu.append(custom);

  btn.addEventListener('click', () => (menu.hidden ? open() : close()));
  media.addEventListener('ratechange', paint);
  root.append(btn, menu);

  // New players start at the speed you used last.
  const start = savedSpeed();
  media.defaultPlaybackRate = start;
  media.playbackRate = start;
  paint();
  return root;
}
