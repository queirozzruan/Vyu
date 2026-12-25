import { getCurrentWindow } from '@tauri-apps/api/window';
import { element, make } from '../dom';
import { closeComic, openComic, readBytes, saveProgress, type OpenedComic, type Position } from './api';
import { openSource, type PageMedia, type PageSource } from './source';
import { Webtoon } from './webtoon';
import { mountPageLens } from './pageLens';
import { mountPageTurn } from './pageTurn';

export type ReaderMode = 'paged' | 'spread' | 'webtoon';
export function readingMode(value?: string): ReaderMode {
  return value === 'webtoon' || value === 'spread' ? value : 'paged';
}

export type ReadingDirection = 'ltr' | 'rtl';
type Fit = 'height' | 'width';

const openingErrors = new Map([
  ['fileNotFound', 'O arquivo não foi encontrado.'],
  ['unreadableFile', 'O Vyu não conseguiu acessar esse arquivo.'],
  ['unsupportedFormat', 'Selecione um arquivo CBZ, CBR ou PDF.'],
  ['invalidArchive', 'O arquivo está danificado ou tem um formato incompatível.'],
  ['archiveTooLarge', 'O arquivo excede o limite de tamanho ou de entradas.'],
  ['protectedArchive', 'Este quadrinho é protegido por senha.'],
  ['multiVolumeArchive', 'Este CBR usa vários volumes.'],
  ['noPages', 'O arquivo não contém imagens em um formato compatível.'],
]);

export function mountReader(options: {
  onShow: () => void;
  onClose: () => void;
  onError: (message: string) => void;
  onMode: (mode: ReaderMode) => void;
  onDirection: (direction: ReadingDirection) => void;
}) {
  const screen = element('reader-screen');
  const stage = element('stage');
  const viewport = element('reader-viewport');
  const status = element('reader-status');
  const title = element('document-title');
  const counter = element('page-count');
  const previous = element<HTMLButtonElement>('previous-page');
  const next = element<HTMLButtonElement>('next-page');
  const sidePrevious = element<HTMLButtonElement>('side-previous');
  const sideNext = element<HTMLButtonElement>('side-next');
  const slider = element<HTMLInputElement>('page-slider');
  const zoomLabel = element<HTMLButtonElement>('zoom-value');
  const fitButton = element<HTMLButtonElement>('fit-mode');
  const modeButton = element<HTMLSelectElement>('reader-mode');
  const directionButton = element<HTMLSelectElement>('spread-direction');
  const backButton = element<HTMLButtonElement>('back-library');
  const openButton = element<HTMLButtonElement>('open-comic');
  const overlay = element('reader-controls');
  const pageTurn = mountPageTurn(stage);

  let comic: OpenedComic | null = null;
  let source: PageSource | null = null;
  let mode: ReaderMode = 'paged';
  let direction: ReadingDirection = 'ltr';
  let fit: Fit = 'height';
  let zoom = 1;
  let position: Position = { page: 0, anchor: 0 };
  let desired = 0;
  let pending: number | null = null;
  let rendering = false;
  let currentRender: AbortController | undefined;
  let displayed: { element: HTMLElement; width: number; height: number }[] = [];
  let bookSpread: HTMLElement | undefined;
  let webtoon: Webtoon | null = null;
  let opening = false;
  let closing = false;
  let dirty = false;
  let saveTimer = 0;
  let saving: Promise<void> = Promise.resolve();
  let idle = 0;

  const cancelLens = mountPageLens(
    stage,
    () => stage.scrollWidth > stage.clientWidth || stage.scrollHeight > stage.clientHeight,
    async page => {
      if (!comic || page.dataset.pageIndex === undefined) throw new Error('Página indisponível.');
      const bytes = await readBytes('read_page_image', {
        sessionId: comic.sessionId, index: Number(page.dataset.pageIndex),
      });
      return createImageBitmap(new Blob([bytes]));
    },
  );

  function wake(): void {
    overlay.classList.remove('idle');
    screen.classList.remove('idle');
    clearTimeout(idle);
    idle = window.setTimeout(() => {
      overlay.classList.add('idle');
      screen.classList.add('idle');
    }, 2450);
  }

  function firstPage(index: number): number {
    return mode === 'spread' && index > 0 ? index - (index + 1) % 2 : index;
  }

  function lastPage(index: number): number {
    if (!source || mode !== 'spread' || index === 0) return index;
    return Math.min(firstPage(index) + 1, source.count - 1);
  }

  function updateControls(): void {
    if (!source) return;
    previous.disabled = desired === 0;
    next.disabled = lastPage(desired) === source.count - 1;
    sidePrevious.disabled = previous.disabled;
    sideNext.disabled = next.disabled;
    updateNavigationShortcuts();
    const end = lastPage(position.page);
    counter.textContent = end > position.page
      ? `Páginas ${position.page + 1}–${end + 1} de ${source.count}`
      : `Página ${position.page + 1} de ${source.count}`;
    slider.max = String(source.count);
    slider.value = String(desired + 1);
    slider.disabled = source.count === 1;
    zoomLabel.textContent = `${Math.round(zoom * 100)}%`;
    fitButton.textContent = fit === 'width' ? 'Largura' : 'Altura';
    fitButton.title = fit === 'width' ? 'Ajustar à altura (F)' : 'Ajustar à largura (F)';
    modeButton.value = mode;
    directionButton.hidden = mode !== 'spread';
    directionButton.value = direction;
  }

  function updatePosition(value: Position): void {
    if (position.page === value.page && Math.abs(position.anchor - value.anchor) < .001) return;
    position = value;
    desired = value.page;
    updateControls();
    scheduleSave();
  }

  function scheduleSave(): void {
    dirty = true;
    clearTimeout(saveTimer);
    saveTimer = window.setTimeout(() => { void flush(); }, 180);
  }

  function flush(): Promise<void> {
    clearTimeout(saveTimer);
    if (!dirty || !comic || !source) return saving;
    const { sessionId } = comic;
    const { page, anchor } = position;
    const count = source.count;
    dirty = false;
    saving = saving.then(() => saveProgress(sessionId, page, count, anchor)).catch(() => {
      if (comic?.sessionId === sessionId) dirty = true;
      options.onError('Não foi possível salvar o progresso de leitura.');
    });
    return saving;
  }

  function webtoonWidth(): number {
    const width = Math.max(1, stage.clientWidth - 24);
    const height = Math.max(1, viewport.clientHeight - 24);
    return (fit === 'width' ? Math.min(width, 1050) : Math.min(width, height * .72)) * zoom;
  }

  function resize(): void {
    pageTurn.cancel();
    resizePages();
  }

  function resizePages(): void {
    if (webtoon) {
      webtoon.resize(webtoonWidth());
    } else if (displayed.length) {
      const width = Math.max(1, stage.clientWidth - 24);
      const height = Math.max(1, viewport.clientHeight - 24);
      const combinedRatio = displayed.reduce((total, page) => total + page.width / page.height, 0);
      const heightAtWidth = width / combinedRatio;
      const heightAtFit = bookSpread ? Math.min(height, heightAtWidth) : height;
      const pageHeight = (fit === 'width' ? heightAtWidth : heightAtFit) * zoom;
      for (const page of displayed) {
        page.element.style.width = `${pageHeight * page.width / page.height}px`;
      }
    }
  }

  function showStatus(text: string): void {
    status.textContent = text;
    status.hidden = !text;
  }

  function selectPage(index: number): void {
    if (!source || index < 0 || index >= source.count) return;
    cancelLens();
    pageTurn.cancel();
    index = firstPage(index);
    desired = index;
    wake();
    if (webtoon) {
      webtoon.jump({ page: index, anchor: 0 });
    } else {
      pending = index;
      void renderPending();
    }
    updateControls();
  }

  async function renderPending(): Promise<void> {
    if (rendering) return;
    rendering = true;
    try {
      while (source && !webtoon && pending !== null) {
        const target = pending;
        const requested = source;
        pending = null;
        if (target === position.page && displayed.length && !bookSpread?.querySelector('.spread-missing')) {
          showStatus('');
          continue;
        }
        stage.setAttribute('aria-busy', 'true');
        const end = lastPage(target);
        const indices = target === end ? [target] : [target, end];
        showStatus(end === target ? `Carregando página ${target + 1}…` : 'Carregando páginas…');
        const controller = new AbortController();
        currentRender = controller;
        const results = await Promise.allSettled(indices.map(index => requested.render(index, controller.signal)));
        if (controller.signal.aborted || source !== requested || desired !== target) continue;
        const available = results.find((result): result is PromiseFulfilledResult<PageMedia> => result.status === 'fulfilled');
        if (!available) {
          showStatus(end === target ? `Não foi possível exibir a página ${target + 1}.` : 'Não foi possível exibir esta dupla.');
          continue;
        }

        const forward = target === lastPage(position.page) + 1;
        const backward = position.page > 0 && target === firstPage(position.page - 1);
        const outgoing = forward ? displayed.at(-1) : displayed[0];
        const turnPage = (forward || backward) && zoom === 1 && !stage.scrollTop && !stage.scrollLeft;
        const rtl = mode === 'spread' && direction === 'rtl';

        displayed = results.map((result, slot) => {
          const label = `Página ${indices[slot] + 1}`;
          if (result.status === 'fulfilled') {
            const page = result.value;
            if (page.element instanceof HTMLCanvasElement) page.element.setAttribute('aria-label', label);
            return page;
          }

          const { width, height } = available.value;
          const missing = make('div', 'spread-missing', `${label} indisponível`);
          missing.style.aspectRatio = `${width} / ${height}`;
          return { element: missing, width, height };
        });
        const sheet = make('div', 'paged-sheet');
        bookSpread = end === target ? undefined : make('div', 'book-spread');
        if (bookSpread) {
          bookSpread.classList.toggle('is-rtl', direction === 'rtl');
          for (const page of displayed) {
            const leaf = make('div', 'book-leaf');
            leaf.append(page.element);
            bookSpread.append(leaf);
          }
          sheet.append(bookSpread);
        } else {
          sheet.append(displayed[0].element);
        }
        cancelLens();
        if (turnPage) {
          pageTurn.play(outgoing?.element, forward !== rtl ? 'left' : 'right');
        }
        stage.replaceChildren(sheet);
        resizePages();
        stage.scrollTop = 0;
        stage.scrollLeft = 0;
        position = { page: target, anchor: 0 };
        updateControls();
        scheduleSave();
        showStatus('');
      }
    } finally {
      currentRender = undefined;
      rendering = false;
      stage.setAttribute('aria-busy', 'false');
    }
  }

  function showMode(at: Position): void {
    cancelLens();
    pageTurn.cancel();
    currentRender?.abort();
    pending = null;
    webtoon?.close();
    webtoon = null;
    displayed = [];
    bookSpread = undefined;
    stage.replaceChildren();
    stage.scrollTo(0, 0);
    showStatus('');
    stage.classList.toggle('is-webtoon', mode === 'webtoon');
    if (!source) return;
    if (mode === 'webtoon') {
      webtoon = new Webtoon(stage, source, updatePosition);
      webtoon.resize(webtoonWidth(), at);
    } else {
      position = { page: firstPage(at.page), anchor: 0 };
      selectPage(position.page);
    }
    updateControls();
  }

  async function open(id?: string): Promise<void> {
    if (opening || closing) return;
    cancelLens();
    opening = true;
    openButton.disabled = true;
    try {
      await flush();
      const replacement = await openComic(id);
      if (!replacement) return;
      await clear();
      comic = replacement;
      options.onShow();
      title.textContent = comic.title;
      title.title = comic.title;
      stage.focus({ preventScroll: true });
      showStatus('Abrindo quadrinho…');
      source = await openSource(comic);
      if (source.count < 1 || source.count > 20_000) {
        await source.close().catch(() => {});
        source = null;
        throw new Error('Quantidade de páginas incompatível.');
      }
      zoom = 1;
      fit = mode === 'webtoon' ? 'width' : 'height';
      position = { page: Math.min(source.count - 1, replacement.position.page), anchor: replacement.position.anchor };
      desired = position.page;
      showMode(position);
      scheduleSave();
      wake();
    } catch (error) {
      if (comic && !source) {
        const password = error instanceof Error && error.name === 'PasswordException';
        showStatus(password ? 'Este PDF é protegido por senha.' : 'Não foi possível abrir este quadrinho.');
      } else {
        options.onError(typeof error === 'string'
          ? openingErrors.get(error) ?? 'Não foi possível abrir o arquivo.'
          : 'Não foi possível abrir o arquivo.');
      }
    } finally {
      if (comic && !source) {
        previous.disabled = true;
        next.disabled = true;
        sidePrevious.disabled = true;
        sideNext.disabled = true;
        slider.disabled = true;
        counter.textContent = '';
      }
      opening = false;
      openButton.disabled = false;
    }
  }

  async function clear(): Promise<void> {
    cancelLens();
    pageTurn.cancel();
    const previousSource = source;
    const previousComic = comic;
    source = null;
    comic = null;
    dirty = false;
    clearTimeout(saveTimer);
    pending = null;
    currentRender?.abort();
    webtoon?.close();
    webtoon = null;
    displayed = [];
    bookSpread = undefined;
    stage.replaceChildren();
    showStatus('');
    await previousSource?.close().catch(() => {});
    if (previousComic) await closeComic(previousComic.sessionId).catch(() => {});
  }

  async function leave(): Promise<void> {
    if (opening || closing) return;
    closing = true;
    try {
      await flush();
      await clear();
      options.onClose();
    } finally {
      closing = false;
    }
  }

  function setMode(value: ReaderMode): void {
    if (value === mode) return;
    const at = webtoon?.position() ?? position;
    mode = value;
    fit = mode === 'webtoon' ? 'width' : 'height';
    zoom = 1;
    if (source) showMode(at);
  }

  function setZoom(value: number): void {
    cancelLens();
    zoom = Math.min(4, Math.max(.25, Math.round(value * 100) / 100));
    resize();
    updateControls();
    wake();
  }

  function toggleFit(): void {
    cancelLens();
    fit = fit === 'height' ? 'width' : 'height';
    resize();
    updateControls();
  }

  function updateNavigationShortcuts(): void {
    const rightToLeft = mode === 'spread' && direction === 'rtl';
    screen.classList.toggle('is-rtl', rightToLeft);
    sidePrevious.textContent = rightToLeft ? '›' : '‹';
    sideNext.textContent = rightToLeft ? '‹' : '›';
    previous.setAttribute('aria-keyshortcuts', rightToLeft ? 'ArrowRight PageUp' : 'ArrowLeft PageUp');
    next.setAttribute('aria-keyshortcuts', rightToLeft ? 'ArrowLeft PageDown' : 'ArrowRight PageDown');
  }

  function setDirection(value: ReadingDirection): void {
    cancelLens();
    pageTurn.cancel();
    direction = value;
    bookSpread?.classList.toggle('is-rtl', direction === 'rtl');
    directionButton.value = value;
    updateNavigationShortcuts();
  }

  const goPrevious = () => selectPage(desired - 1);
  const goNext = () => selectPage(lastPage(desired) + 1);
  previous.addEventListener('click', goPrevious);
  next.addEventListener('click', goNext);
  sidePrevious.addEventListener('click', goPrevious);
  sideNext.addEventListener('click', goNext);
  slider.addEventListener('change', () => selectPage(slider.valueAsNumber - 1));
  backButton.addEventListener('click', () => void leave());
  element('zoom-in').addEventListener('click', () => setZoom(zoom + .2));
  element('zoom-out').addEventListener('click', () => setZoom(zoom - .2));
  zoomLabel.addEventListener('click', () => setZoom(1));
  fitButton.addEventListener('click', toggleFit);
  modeButton.addEventListener('change', () => options.onMode(readingMode(modeButton.value)));
  directionButton.addEventListener('change', () => options.onDirection(directionButton.value === 'rtl' ? 'rtl' : 'ltr'));
  screen.addEventListener('pointermove', wake);
  screen.addEventListener('focusin', wake);
  window.addEventListener('resize', resize);
  stage.addEventListener('wheel', event => {
    wake();
    if (!event.ctrlKey) return;
    event.preventDefault();
    setZoom(zoom + (event.deltaY < 0 ? .2 : -.2));
  }, { passive: false });

  window.addEventListener('keydown', event => {
    if (event.altKey || event.metaKey || event.defaultPrevented) return;
    if (event.ctrlKey && !event.shiftKey && event.key.toLowerCase() === 'o') {
      event.preventDefault();
      if (!document.querySelector('dialog[open]')) void open();
      return;
    }
    if (event.ctrlKey || opening || !source || screen.hidden || document.querySelector('dialog[open]')) return;
    if (event.shiftKey && event.key !== '+' && event.key !== '_') return;
    if (event.target instanceof HTMLElement && event.target.closest('input, select, textarea, [contenteditable]')) return;
    switch (event.key) {
      case 'PageUp': goPrevious(); break;
      case 'PageDown': goNext(); break;
      case 'ArrowLeft': (mode === 'spread' && direction === 'rtl' ? goNext : goPrevious)(); break;
      case 'ArrowRight': (mode === 'spread' && direction === 'rtl' ? goPrevious : goNext)(); break;
      case 'Home': selectPage(0); break;
      case 'End': selectPage(source.count - 1); break;
      case 'ArrowUp': stage.scrollTop -= 100; break;
      case 'ArrowDown': stage.scrollTop += 100; break;
      case 'f': case 'F': toggleFit(); break;
      case '0': setZoom(1); break;
      case '+': case '=': setZoom(zoom + .2); break;
      case '-': case '_': setZoom(zoom - .2); break;
      case 'Escape': void leave(); break;
      default: return;
    }
    event.preventDefault();
    wake();
  });

  void getCurrentWindow().onCloseRequested(async event => {
    event.preventDefault();
    await flush();
    await getCurrentWindow().destroy();
  }).catch(() => {});

  return { open, setMode, setDirection };
}
