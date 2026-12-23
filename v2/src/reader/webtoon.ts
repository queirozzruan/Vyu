import { make } from '../dom';
import type { PageSource } from './source';
import type { Position } from './api';

const OVERSCAN = 2;
const PARALLEL_PAGES = 2;

export class Webtoon {
  private readonly strip = make('div', 'webtoon-strip');
  private readonly slots: HTMLElement[];
  private readonly active = new Map<number, AbortController>();
  private readonly mounted = new Set<number>();
  private readonly failed = new Set<number>();
  private windowStart = 0;
  private windowEnd = 0;
  private frame = 0;
  private closed = false;

  constructor(
    private readonly stage: HTMLElement,
    private readonly source: PageSource,
    private readonly onPosition: (position: Position) => void,
  ) {
    this.slots = Array.from({ length: source.count }, () => make('div', 'webtoon-page'));
    this.strip.append(...this.slots);
    stage.replaceChildren(this.strip);
    stage.addEventListener('scroll', this.onScroll, { passive: true });
  }

  resize(width: number, preserve?: Position): void {
    const position = preserve ?? this.position();
    this.strip.style.width = `${Math.round(width)}px`;
    this.strip.style.paddingBottom = `${this.stage.clientHeight}px`;
    this.jump(position);
  }

  jump(position: Position): void {
    const slot = this.slots[position.page];
    if (!slot) return;
    this.stage.scrollTop = this.offset(slot) + position.anchor * slot.offsetHeight;
    this.update();
  }

  position(): Position {
    const y = this.stage.scrollTop;
    const index = this.at(y + 1);
    const slot = this.slots[index];
    return { page: index, anchor: Math.min(1, Math.max(0, (y - this.offset(slot)) / Math.max(1, slot.offsetHeight))) };
  }

  close(): void {
    this.closed = true;
    this.stage.removeEventListener('scroll', this.onScroll);
    cancelAnimationFrame(this.frame);
    this.active.forEach(controller => controller.abort());
    this.strip.remove();
  }

  private readonly onScroll = () => {
    if (!this.frame) this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      this.update();
    });
  };

  private offset(slot: HTMLElement): number {
    return this.strip.offsetTop + slot.offsetTop;
  }

  private at(position: number): number {
    let lo = 0;
    let hi = this.slots.length - 1;
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2);
      if (this.offset(this.slots[mid]) <= position) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  }

  private update(): void {
    if (this.closed) return;
    const position = this.position();
    this.onPosition(position);
    this.windowStart = Math.max(0, position.page - OVERSCAN);
    this.windowEnd = Math.min(
      this.slots.length - 1,
      this.at(this.stage.scrollTop + this.stage.clientHeight) + OVERSCAN,
    );
    const outsideWindow = (index: number) => index < this.windowStart || index > this.windowEnd;
    for (const index of this.mounted) {
      if (!outsideWindow(index)) continue;
      this.slots[index].replaceChildren();
      this.mounted.delete(index);
    }
    for (const [index, controller] of this.active) {
      if (outsideWindow(index)) controller.abort();
    }
    this.fill(position.page);
  }

  private fill(focus: number): void {
    if (this.closed || this.active.size >= PARALLEL_PAGES) return;
    const indices = Array.from({ length: this.windowEnd - this.windowStart + 1 }, (_, index) =>
      this.windowStart + index);
    indices.sort((left, right) => Math.abs(left - focus) - Math.abs(right - focus));
    for (const index of indices) {
      if (this.active.size >= PARALLEL_PAGES) break;
      if (this.mounted.has(index) || this.active.has(index)) continue;
      if (this.failed.has(index)) {
        this.showError(index);
        continue;
      }
      const controller = new AbortController();
      this.active.set(index, controller);
      void this.load(index, controller);
    }
  }

  private async load(index: number, controller: AbortController): Promise<void> {
    try {
      const page = await this.source.render(index, controller.signal);
      if (controller.signal.aborted) return;
      const before = this.position();
      const slot = this.slots[index];
      slot.style.aspectRatio = `${page.width} / ${page.height}`;
      if (page.element instanceof HTMLCanvasElement) page.element.setAttribute('aria-label', `Página ${index + 1}`);
      slot.replaceChildren(page.element);
      this.mounted.add(index);
      if (index <= before.page) this.jump(before);
    } catch {
      if (!controller.signal.aborted) {
        this.failed.add(index);
        this.showError(index);
      }
    } finally {
      this.active.delete(index);
      if (!this.closed) this.update();
    }
  }

  private showError(index: number): void {
    const retry = make('button', 'button', `Recarregar página ${index + 1}`);
    retry.type = 'button';
    retry.addEventListener('click', () => {
      this.slots[index].replaceChildren();
      this.mounted.delete(index);
      this.failed.delete(index);
      this.update();
    });
    this.slots[index].replaceChildren(retry);
    this.mounted.add(index);
  }
}
