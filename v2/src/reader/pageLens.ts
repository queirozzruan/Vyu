import { make } from '../dom';

type Page = HTMLImageElement | HTMLCanvasElement;

interface Press {
  id: number;
  page: Page | null;
  startX: number;
  startY: number;
  x: number;
  y: number;
  left: number;
  top: number;
  canPan: boolean;
  panning: boolean;
}

const HOLD_MS = 380;
const DRAG_DISTANCE = 7;
const MAGNIFICATION = 2.4;

export function mountPageLens(stage: HTMLElement, canPan: () => boolean): () => void {
  const lens = make('canvas', 'page-lens');
  lens.hidden = true;
  lens.setAttribute('aria-hidden', 'true');
  stage.after(lens);
  const context = lens.getContext('2d');
  let press: Press | null = null;
  let hold = 0;
  let frame = 0;

  function cancel(): void {
    clearTimeout(hold);
    hold = 0;
    cancelAnimationFrame(frame);
    frame = 0;
    const id = press?.id;
    press = null;
    lens.hidden = true;
    stage.classList.remove('dragging');
    if (id !== undefined && stage.hasPointerCapture(id)) stage.releasePointerCapture(id);
  }

  function draw(): void {
    frame = 0;
    const page = press?.page;
    if (!press || !page || !stage.contains(page) || !context) {
      cancel();
      return;
    }

    const rect = page.getBoundingClientRect();
    const viewport = stage.getBoundingClientRect();
    const width = Math.min(330, viewport.width - 16, rect.width * MAGNIFICATION);
    const height = Math.min(228, viewport.height - 16, rect.height * MAGNIFICATION);
    if (width <= 0 || height <= 0) {
      cancel();
      return;
    }

    const left = Math.max(viewport.left + 8, Math.min(press.x - width / 2, viewport.right - width - 8));
    const top = Math.max(viewport.top + 8, Math.min(press.y - height / 2, viewport.bottom - height - 8));
    const x = Math.max(0, Math.min(press.x - rect.left - width / (2 * MAGNIFICATION), rect.width - width / MAGNIFICATION));
    const y = Math.max(0, Math.min(press.y - rect.top - height / (2 * MAGNIFICATION), rect.height - height / MAGNIFICATION));
    const scaleX = (page instanceof HTMLImageElement ? page.naturalWidth : page.width) / rect.width;
    const scaleY = (page instanceof HTMLImageElement ? page.naturalHeight : page.height) / rect.height;
    const dpi = Math.min(2, devicePixelRatio);
    const pixelsWide = Math.round(width * dpi);
    const pixelsHigh = Math.round(height * dpi);
    if (lens.width !== pixelsWide) lens.width = pixelsWide;
    if (lens.height !== pixelsHigh) lens.height = pixelsHigh;
    lens.style.left = `${left}px`;
    lens.style.top = `${top}px`;
    lens.style.width = `${width}px`;
    lens.style.height = `${height}px`;
    context.drawImage(page, x * scaleX, y * scaleY, width * scaleX / MAGNIFICATION,
      height * scaleY / MAGNIFICATION, 0, 0, pixelsWide, pixelsHigh);
    lens.hidden = false;
  }

  stage.addEventListener('pointerdown', event => {
    if (event.button !== 0 || !event.isPrimary || press) return;
    const target = event.target;
    if (target instanceof HTMLElement && target.closest('button')) return;
    const page = target instanceof HTMLImageElement || target instanceof HTMLCanvasElement ? target : null;
    const pan = event.pointerType !== 'touch' && canPan();
    if (!page && !pan) return;

    press = {
      id: event.pointerId, page, startX: event.clientX, startY: event.clientY,
      x: event.clientX, y: event.clientY, left: stage.scrollLeft, top: stage.scrollTop,
      canPan: pan, panning: false,
    };
    stage.setPointerCapture(event.pointerId);
    if (page && context) hold = window.setTimeout(draw, HOLD_MS);
  });

  stage.addEventListener('pointermove', event => {
    if (!press || press.id !== event.pointerId) return;
    press.x = event.clientX;
    press.y = event.clientY;
    if (!lens.hidden) {
      if (!frame) frame = requestAnimationFrame(draw);
      return;
    }

    const dx = press.x - press.startX;
    const dy = press.y - press.startY;
    if (!press.panning && Math.hypot(dx, dy) < DRAG_DISTANCE) return;
    clearTimeout(hold);
    if (!press.canPan) return;
    press.panning = true;
    stage.classList.add('dragging');
    stage.scrollTo(press.left - dx, press.top - dy);
  });

  for (const name of ['pointerup', 'pointercancel', 'lostpointercapture'] as const) {
    stage.addEventListener(name, event => {
      if (press?.id === event.pointerId) cancel();
    });
  }
  stage.addEventListener('scroll', () => {
    if (press && !press.panning) cancel();
  }, { passive: true });
  window.addEventListener('blur', cancel);
  window.addEventListener('resize', cancel);
  return cancel;
}
