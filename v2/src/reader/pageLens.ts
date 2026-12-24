import { make } from '../dom';
import { findBalloon } from './balloonMask';
import { sharpenBalloon } from './sharpenBalloon';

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
const MAGNIFICATION = 1.85;
const ANALYSIS_SIZE = 1400;
const OUTLINE_WIDTH = 2;
const OUTLINE_SAMPLES = 12;

export function mountPageLens(
  stage: HTMLElement,
  canPan: () => boolean,
  readableImage: (page: HTMLImageElement) => Promise<ImageBitmap>,
): () => void {
  const backdrop = make('div', 'balloon-backdrop');
  const lens = make('canvas', 'balloon-cutout');
  backdrop.hidden = lens.hidden = true;
  backdrop.setAttribute('aria-hidden', 'true');
  lens.setAttribute('aria-hidden', 'true');
  stage.after(backdrop, lens);
  let press: Press | null = null;
  let hold = 0;
  let animation: Animation | undefined;

  function cancel(): void {
    clearTimeout(hold);
    hold = 0;
    animation?.cancel();
    const id = press?.id;
    press = null;
    backdrop.hidden = lens.hidden = true;
    stage.classList.remove('dragging');
    if (id !== undefined && stage.hasPointerCapture(id)) stage.releasePointerCapture(id);
  }

  async function highlight(): Promise<void> {
    hold = 0;
    const gesture = press;
    const page = gesture?.page;
    if (!gesture || !page || !stage.contains(page)) return;

    const rect = page.getBoundingClientRect();
    const nativeWidth = page instanceof HTMLImageElement ? page.naturalWidth : page.width;
    const nativeHeight = page instanceof HTMLImageElement ? page.naturalHeight : page.height;
    if (!rect.width || !rect.height || !nativeWidth || !nativeHeight) return;
    const ratio = Math.min(1, ANALYSIS_SIZE / Math.max(nativeWidth, nativeHeight));
    const sample = make('canvas');
    sample.width = Math.max(1, Math.round(nativeWidth * ratio));
    sample.height = Math.max(1, Math.round(nativeHeight * ratio));
    const context = sample.getContext('2d', { willReadFrequently: true });
    const output = lens.getContext('2d');
    if (!context || !output) return;

    let image: ImageBitmap | undefined;
    try {
      context.drawImage(page, 0, 0, sample.width, sample.height);
      let pixels: ImageData;
      try {
        pixels = context.getImageData(0, 0, sample.width, sample.height);
      } catch (error) {
        if (!(page instanceof HTMLImageElement) || !(error instanceof DOMException) || error.name !== 'SecurityError') throw error;
        image = await readableImage(page);
        if (press !== gesture || gesture.panning) return;
        // Resizing clears the origin restriction left by the protocol image.
        const width = sample.width;
        sample.width = width;
        context.drawImage(image, 0, 0, sample.width, sample.height);
        pixels = context.getImageData(0, 0, sample.width, sample.height);
      }

      const scaleX = sample.width / rect.width;
      const scaleY = sample.height / rect.height;
      const target = findBalloon(pixels, Math.floor((gesture.startX - rect.left) * scaleX),
        Math.floor((gesture.startY - rect.top) * scaleY), Math.min(33, Math.ceil(18 * scaleX)));
      if (!target || press !== gesture || gesture.panning) return;

      const viewport = stage.getBoundingClientRect();
      const originalWidth = target.width / scaleX;
      const originalHeight = target.height / scaleY;
      const zoom = Math.min(MAGNIFICATION, (viewport.width - 36) / originalWidth, (viewport.height - 36) / originalHeight);
      const width = originalWidth * zoom;
      const height = originalHeight * zoom;
      const centerX = rect.left + (target.x + target.width / 2) / scaleX;
      const centerY = rect.top + (target.y + target.height / 2) / scaleY;
      const left = Math.max(viewport.left + 18, Math.min(centerX - width / 2, viewport.right - width - 18));
      const top = Math.max(viewport.top + 18, Math.min(centerY - height / 2, viewport.bottom - height - 18));

      const mask = make('canvas');
      mask.width = target.width;
      mask.height = target.height;
      const maskContext = mask.getContext('2d');
      if (!maskContext) return;
      const alpha = maskContext.createImageData(mask.width, mask.height);
      for (let i = 0; i < target.alpha.length; i++) alpha.data[i * 4 + 3] = target.alpha[i];
      maskContext.putImageData(alpha, 0, 0);

      const dpi = Math.min(2, devicePixelRatio);
      const contentWidth = Math.max(1, Math.round(width * dpi));
      const contentHeight = Math.max(1, Math.round(height * dpi));
      const outline = OUTLINE_WIDTH * dpi;
      const padding = Math.ceil(outline);
      lens.width = contentWidth + 2 * padding;
      lens.height = contentHeight + 2 * padding;
      const sx = nativeWidth / sample.width;
      const sy = nativeHeight / sample.height;
      const sourceWidth = target.width * sx;
      const sourceHeight = target.height * sy;
      output.imageSmoothingQuality = 'high';
      output.drawImage(image ?? page, target.x * sx, target.y * sy, sourceWidth, sourceHeight,
        padding, padding, contentWidth, contentHeight);
      output.globalCompositeOperation = 'destination-in';
      output.drawImage(mask, padding, padding, contentWidth, contentHeight);
      const upscale = Math.max(contentWidth / sourceWidth, contentHeight / sourceHeight);
      const strength = Math.min(.6, .32 * Math.max(0, zoom - 1) + .35 * Math.max(0, upscale - 1));
      sharpenBalloon(output, padding, padding, contentWidth, contentHeight, strength);
      // The mask is black. Offset copies behind the cutout trace its silhouette.
      output.globalCompositeOperation = 'destination-over';
      for (let step = 0; step < OUTLINE_SAMPLES; step++) {
        const angle = 2 * Math.PI * step / OUTLINE_SAMPLES;
        output.drawImage(mask, padding + outline * Math.cos(angle), padding + outline * Math.sin(angle),
          contentWidth, contentHeight);
      }
      output.globalCompositeOperation = 'source-over';

      Object.assign(backdrop.style, {
        left: `${viewport.left}px`, top: `${viewport.top}px`,
        width: `${viewport.width}px`, height: `${viewport.height}px`,
      });
      Object.assign(lens.style, {
        left: `${left - padding / dpi}px`, top: `${top - padding / dpi}px`,
        width: `${width + 2 * padding / dpi}px`, height: `${height + 2 * padding / dpi}px`,
      });
      backdrop.hidden = lens.hidden = false;
      if (!matchMedia('(prefers-reduced-motion: reduce)').matches) {
        const dx = centerX - left - width / 2;
        const dy = centerY - top - height / 2;
        animation = lens.animate([
          { transform: `translate(${dx}px, ${dy}px) scale(${1 / zoom})` },
          { transform: 'none' },
        ], { duration: 230, easing: 'cubic-bezier(.2,.8,.25,1)' });
      }
    } catch {
      // Leave the page undisturbed when its pixels cannot be read.
    } finally {
      image?.close();
    }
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
    if (page) hold = window.setTimeout(() => void highlight(), HOLD_MS);
  });

  stage.addEventListener('pointermove', event => {
    if (!press || press.id !== event.pointerId) return;
    press.x = event.clientX;
    press.y = event.clientY;
    if (!lens.hidden) return;

    const dx = press.x - press.startX;
    const dy = press.y - press.startY;
    if (!press.panning && Math.hypot(dx, dy) < DRAG_DISTANCE) return;
    clearTimeout(hold);
    if (!press.canPan) { cancel(); return; }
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
