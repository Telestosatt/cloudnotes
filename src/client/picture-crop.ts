/**
 * Crop dialog for a picture that has not been uploaded yet (mouse only). The picture is cut in the browser; the result is a
 * new file, and the editor swaps the picture's file name for it, so Undo / Redo work like for any other edit.
 */
export interface CropResult {
  blob: Blob;
  /** File extension of the result, with the dot (".png", ".jpg", ".webp"). */
  ext: string;
}

const MIN = 8; // smallest crop side, in screen pixels

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text) e.textContent = text;
  return e;
}

type Edge = 'n' | 's' | 'e' | 'w' | 'nw' | 'ne' | 'sw' | 'se' | 'move';

let closeCrop: (() => void) | null = null;

/** Opens the crop dialog on `src`; resolves with the cut picture, or null when it was cancelled or nothing was cut. */
export function openCrop(src: string, mime: string): Promise<CropResult | null> {
  closeCrop?.();
  return new Promise((resolve) => {
    const previouslyFocused = document.activeElement as HTMLElement | null;
    const root = el('div', 'rt-crop');
    root.setAttribute('role', 'dialog');
    root.setAttribute('aria-modal', 'true');
    root.setAttribute('aria-label', 'Crop picture');
    root.tabIndex = -1;
    const stage = el('div', 'rt-crop-stage');
    const wrap = el('div', 'rt-crop-wrap');
    const img = el('img', 'rt-crop-img');
    img.alt = '';
    img.draggable = false;
    const box = el('div', 'rt-crop-box');
    const edges: Edge[] = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'];
    for (const e of edges) {
      const h = el('span', `rt-crop-h ${e}`);
      h.setAttribute('data-edge', e);
      box.append(h);
    }
    box.setAttribute('data-edge', 'move');
    const size = el('div', 'rt-crop-size');
    wrap.append(img, box, size);
    stage.append(wrap);
    const bar = el('div', 'rt-crop-bar');
    const hint = el('span', 'rt-crop-hint', 'Drag the frame or its handles. Enter applies, Esc cancels.');
    const whole = el('button', 'rt-crop-btn', 'Whole picture');
    whole.type = 'button';
    whole.title = 'Put the frame back around the whole picture';
    const cancel = el('button', 'rt-crop-btn', 'Cancel');
    cancel.type = 'button';
    const apply = el('button', 'rt-crop-btn btn-accent', 'Crop');
    apply.type = 'button';
    bar.append(hint, whole, cancel, apply);
    root.append(stage, bar);
    document.body.append(root);

    // The frame, in screen pixels inside the displayed picture
    let x = 0;
    let y = 0;
    let w = 0;
    let h = 0;
    const scale = () => (img.naturalWidth > 0 && img.clientWidth > 0 ? img.naturalWidth / img.clientWidth : 1);
    const draw = () => {
      box.style.left = `${x}px`;
      box.style.top = `${y}px`;
      box.style.width = `${w}px`;
      box.style.height = `${h}px`;
      const s = scale();
      size.textContent = `${Math.round(w * s)} × ${Math.round(h * s)}`;
      const full = Math.abs(w - img.clientWidth) < 1 && Math.abs(h - img.clientHeight) < 1;
      apply.disabled = full;
      whole.disabled = full;
      whole.title = full ? 'The frame already covers the whole picture' : 'Put the frame back around the whole picture';
      apply.title = full ? 'Nothing to crop yet: drag the frame or its handles first' : 'Cut the picture to the frame (Enter)';
    };
    const resetFrame = () => {
      x = 0;
      y = 0;
      w = img.clientWidth;
      h = img.clientHeight;
      draw();
    };

    let finished = false;
    const finish = (r: CropResult | null) => {
      if (finished) return;
      finished = true;
      document.removeEventListener('keydown', onKey, true);
      window.removeEventListener('resize', resetFrame);
      root.remove();
      closeCrop = null;
      previouslyFocused?.focus?.({ preventScroll: true });
      resolve(r);
    };
    closeCrop = () => finish(null);

    const cut = () => {
      const s = scale();
      const sx = Math.round(x * s);
      const sy = Math.round(y * s);
      const sw = Math.max(1, Math.min(img.naturalWidth - sx, Math.round(w * s)));
      const sh = Math.max(1, Math.min(img.naturalHeight - sy, Math.round(h * s)));
      const canvas = document.createElement('canvas');
      canvas.width = sw;
      canvas.height = sh;
      const ctx = canvas.getContext('2d');
      if (!ctx) return finish(null);
      ctx.drawImage(img, sx, sy, sw, sh, 0, 0, sw, sh);
      const type = /jpe?g/i.test(mime) ? 'image/jpeg' : /webp/i.test(mime) ? 'image/webp' : 'image/png';
      const ext = type === 'image/jpeg' ? '.jpg' : type === 'image/webp' ? '.webp' : '.png';
      canvas.toBlob((blob) => finish(blob ? { blob, ext } : null), type, 0.92);
    };

    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        finish(null);
      } else if (e.key === 'Enter' && !apply.disabled && document.activeElement?.tagName !== 'BUTTON') {
        e.preventDefault();
        e.stopPropagation();
        cut();
      }
    };
    document.addEventListener('keydown', onKey, true);
    window.addEventListener('resize', resetFrame);
    whole.addEventListener('click', resetFrame);
    cancel.addEventListener('click', () => finish(null));
    apply.addEventListener('click', cut);

    // Dragging the frame or one of its handles
    box.addEventListener('pointerdown', (ev) => {
      if (ev.button !== 0) return;
      const edge = ((ev.target as HTMLElement).closest('[data-edge]') as HTMLElement | null)?.getAttribute('data-edge') as Edge | null;
      if (!edge) return;
      ev.preventDefault();
      box.setPointerCapture(ev.pointerId);
      const sx = ev.clientX;
      const sy = ev.clientY;
      const o = { x, y, w, h };
      const maxW = img.clientWidth;
      const maxH = img.clientHeight;
      const move = (m: PointerEvent) => {
        const dx = m.clientX - sx;
        const dy = m.clientY - sy;
        if (edge === 'move') {
          x = Math.min(Math.max(0, o.x + dx), maxW - o.w);
          y = Math.min(Math.max(0, o.y + dy), maxH - o.h);
        } else {
          let l = o.x;
          let t = o.y;
          let r = o.x + o.w;
          let b = o.y + o.h;
          if (edge.includes('w')) l = Math.min(Math.max(0, o.x + dx), r - MIN);
          if (edge.includes('e')) r = Math.max(Math.min(maxW, r + dx), l + MIN);
          if (edge.includes('n')) t = Math.min(Math.max(0, o.y + dy), b - MIN);
          if (edge.includes('s')) b = Math.max(Math.min(maxH, b + dy), t + MIN);
          x = l;
          y = t;
          w = r - l;
          h = b - t;
        }
        draw();
      };
      const up = () => {
        box.removeEventListener('pointermove', move);
        box.removeEventListener('pointerup', up);
        box.removeEventListener('pointercancel', up);
      };
      box.addEventListener('pointermove', move);
      box.addEventListener('pointerup', up);
      box.addEventListener('pointercancel', up);
    });

    img.addEventListener('load', () => {
      resetFrame();
      root.focus({ preventScroll: true });
    });
    img.addEventListener('error', () => finish(null));
    img.src = src;
  });
}
