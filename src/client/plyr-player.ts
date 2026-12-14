import Plyr from 'plyr';
import 'plyr/dist/plyr.css';
import iconSprite from './assets/plyr.svg?url'; // copy of plyr/dist/plyr.svg (the package does not export it)
import { createSpeedControl, formatSpeed, MAX_SPEED, MIN_SPEED, savedSpeed, saveSpeed } from './media-speed';

/** Quick picks in the speed pop-up (any number from MIN_SPEED to MAX_SPEED can still be set with − / + or by typing it). */
const PRESETS = [0.5, 0.75, 1, 1.25, 1.5, 2];
const STEP = 0.1;
const round2 = (n: number) => Math.round(n * 100) / 100;
const clampSpeed = (n: number) => round2(Math.min(MAX_SPEED, Math.max(MIN_SPEED, n)));

/**
 * The player's speed control: a small "1×" button in the control bar that opens one compact pop-up with quick picks, − / + (0.1 each,
 * hold to repeat) and the current number (tap it to type your own). It is only ~120px tall and is placed on the page itself (not inside
 * the player), kept inside the screen: opens above the button when there is room, below otherwise, so a short video or a voice note at the
 * very end of a note can never cut it off. Never throws: without it the player still plays.
 */
function addSpeedControl(player: Plyr, extra?: HTMLElement): () => void {
  let popup: HTMLElement | null = null;
  let button: HTMLButtonElement | null = null;
  let repaint: (() => void) | null = null;
  let stopWatching: (() => void) | null = null;

  const close = () => {
    stopWatching?.();
    stopWatching = null;
    popup?.remove();
    popup = null;
    repaint = null;
    button?.setAttribute('aria-expanded', 'false');
  };

  const place = () => {
    if (!popup || !button) return;
    const vv = window.visualViewport;
    const vw = vv?.width ?? window.innerWidth;
    const top0 = vv?.offsetTop ?? 0;
    const vh = vv?.height ?? window.innerHeight;
    const box = button.getBoundingClientRect();
    const w = popup.offsetWidth;
    const h = popup.offsetHeight;
    const left = Math.min(Math.max(8, box.left + box.width / 2 - w / 2), Math.max(8, vw - w - 8));
    const above = box.top - top0 - 8;
    const below = top0 + vh - box.bottom - 8;
    let top = above >= h || above >= below ? box.top - h - 8 : box.bottom + 8;
    top = Math.min(Math.max(top0 + 8, top), Math.max(top0 + 8, top0 + vh - h - 8));
    popup.style.left = `${left}px`;
    popup.style.top = `${top}px`;
  };

  const open = () => {
    if (!button) return;
    close();
    const el = document.createElement('div');
    el.className = 'cn-speed-pop';
    el.setAttribute('role', 'dialog');
    el.setAttribute('aria-label', 'Playback speed');

    const chips = document.createElement('div');
    chips.className = 'cn-speed-chips';
    const chipButtons: HTMLButtonElement[] = [];
    for (const r of PRESETS) {
      const c = document.createElement('button');
      c.type = 'button';
      c.className = 'cn-speed-chip';
      c.textContent = r === 1 ? '1×' : String(r);
      c.addEventListener('click', () => {
        player.speed = r;
      });
      chipButtons.push(c);
      chips.append(c);
    }

    const stepper = document.createElement('div');
    stepper.className = 'cn-speed-stepper';
    const mk = (label: string, aria: string, delta: number) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'cn-speed-step';
      b.textContent = label;
      b.setAttribute('aria-label', aria);
      const bump = () => {
        player.speed = clampSpeed(player.speed + delta);
      };
      let delay = 0;
      let every = 0;
      const stop = () => {
        window.clearTimeout(delay);
        window.clearInterval(every);
      };
      b.addEventListener('pointerdown', (e) => {
        if (e.button !== 0) return;
        bump();
        stop();
        delay = window.setTimeout(() => {
          every = window.setInterval(bump, 90);
        }, 400);
      });
      for (const ev of ['pointerup', 'pointerleave', 'pointercancel', 'blur']) b.addEventListener(ev, stop);
      // keyboard (Enter / Space) arrives as a click with no pointer
      b.addEventListener('click', (e) => {
        if (e.detail === 0) bump();
      });
      return b;
    };
    const minus = mk('−', 'Slower', -STEP);
    const plus = mk('+', 'Faster', STEP);
    const value = document.createElement('button');
    value.type = 'button';
    value.className = 'cn-speed-value';
    value.title = 'Tap to type a speed';
    const input = document.createElement('input');
    input.type = 'text';
    input.inputMode = 'decimal';
    input.className = 'cn-speed-input';
    input.hidden = true;
    input.maxLength = 5;
    input.setAttribute('aria-label', `Speed (${MIN_SPEED} to ${MAX_SPEED})`);
    const edit = () => {
      value.hidden = true;
      input.hidden = false;
      input.value = String(round2(player.speed));
      input.focus();
      input.select();
    };
    let editing = false;
    const finish = (apply: boolean) => {
      if (input.hidden) return;
      const n = Number(input.value.replace(',', '.'));
      input.hidden = true;
      value.hidden = false;
      editing = false;
      if (apply && input.value.trim() !== '' && Number.isFinite(n)) player.speed = clampSpeed(n);
      else paint();
    };
    value.addEventListener('click', () => {
      editing = true;
      edit();
    });
    input.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter') {
        e.preventDefault();
        finish(true);
      } else if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        finish(false);
      }
    });
    input.addEventListener('blur', () => {
      if (editing) finish(true);
    });
    stepper.append(minus, value, input, plus);

    const paint = () => {
      const r = round2(player.speed);
      value.textContent = formatSpeed(r);
      for (const [i, c] of chipButtons.entries()) c.classList.toggle('on', PRESETS[i] === r);
      minus.disabled = r <= MIN_SPEED;
      plus.disabled = r >= MAX_SPEED;
    };
    repaint = paint;
    paint();

    el.append(chips, stepper);
    // Keys typed in the pop-up are for it: they must not seek, mute or play the media (or reach the editor behind it).
    el.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        close();
        button?.focus();
      } else {
        e.stopPropagation();
      }
    });
    // On the page, or (while the video is full screen) inside the full-screen element, which is all that is shown then.
    (document.fullscreenElement ?? document.body).append(el);
    popup = el;
    button.setAttribute('aria-expanded', 'true');
    place();

    const outside = (e: Event) => {
      const t = e.target as Node;
      if (!el.contains(t) && !button?.contains(t)) close();
    };
    // Escape closes it from anywhere (typing a number is cancelled first, by the box itself)
    const esc = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || !input.hidden) return;
      e.stopPropagation();
      close();
      button?.focus();
    };
    document.addEventListener('keydown', esc, true);
    const move = () => place();
    const scrolled = (e: Event) => {
      if (!el.contains(e.target as Node)) place();
    };
    document.addEventListener('pointerdown', outside, true);
    window.addEventListener('resize', move);
    window.visualViewport?.addEventListener('resize', move);
    window.addEventListener('scroll', scrolled, true);
    stopWatching = () => {
      document.removeEventListener('pointerdown', outside, true);
      document.removeEventListener('keydown', esc, true);
      window.removeEventListener('resize', move);
      window.visualViewport?.removeEventListener('resize', move);
      window.removeEventListener('scroll', scrolled, true);
    };
  };

  const mount = () => {
    try {
      const controls = (player.elements as unknown as { controls?: HTMLElement }).controls;
      if (!controls || button) return;
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'plyr__controls__item plyr__control cn-speed-btn';
      b.title = 'Playback speed';
      b.setAttribute('aria-haspopup', 'dialog');
      b.setAttribute('aria-expanded', 'false');
      const label = () => {
        b.textContent = formatSpeed(round2(player.speed));
        repaint?.();
      };
      label();
      b.addEventListener('click', () => (popup ? close() : open()));
      player.on('ratechange', label);
      button = b;
      // before picture-in-picture / full screen when the player has them, otherwise at the end
      const anchor = controls.querySelector('[data-plyr="pip"], [data-plyr="fullscreen"]');
      if (anchor) controls.insertBefore(b, anchor);
      else controls.append(b);
      // an extra button of ours (Transcribe) sits right after the speed button
      if (extra && extra.parentElement !== b.parentElement) b.after(extra); // (also when it was placed elsewhere meanwhile)
    } catch {
      /* the player works without a speed button */
    }
  };
  mount();
  if (!button) player.on('ready', mount);
  return close;
}

/**
 * Turns a plain <audio> or <video> element (already in the page) into a Plyr player: play, seek bar, volume, speed, fullscreen,
 * picture-in-picture. The icons come from our own file (the default is another website, which the site's security rules forbid).
 * If Plyr cannot start, the browser's own player stays and gets our small speed button, so a file always plays.
 * Returns a function that undoes it.
 */
export function upgradePlayer(media: HTMLMediaElement, kind: 'audio' | 'video', extra?: HTMLElement): () => void {
  try {
    const saved = savedSpeed();
    const player = new Plyr(media, {
      iconUrl: iconSprite,
      controls:
        kind === 'audio'
          ? ['play', 'progress', 'current-time', 'duration', 'mute']
          : ['play-large', 'play', 'progress', 'current-time', 'duration', 'mute', 'volume', 'pip', 'fullscreen'],
      settings: [],
      speed: { selected: saved, options: [saved] },
      keyboard: { focused: true, global: false },
      tooltips: { controls: false, seek: true },
      clickToPlay: kind === 'video',
      invertTime: false,
      blankVideo: '',
    });
    player.on('ratechange', () => saveSpeed(player.speed));
    const closeSpeed = addSpeedControl(player, extra);
    return () => {
      closeSpeed();
      try {
        player.destroy();
      } catch {
        /* ignore */
      }
    };
  } catch {
    const speed = createSpeedControl(media);
    media.after(speed);
    return () => speed.remove();
  }
}
