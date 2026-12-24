import { getCurrentWindow } from '@tauri-apps/api/window';
import { element, make } from '../dom';
import { closeComic, openComic, saveProgress, type OpenedComic, type Position } from './api';
import { openSource, type PageMedia, type PageSource } from './source';
import { Webtoon } from './webtoon';

export type ReaderMode = 'paged' | 'webtoon';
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
}) {
  const screen = element('reader-screen');
  const stage = element('stage');
  const status = element('reader-status');
  const title = element('document-title');
  const counter = element('page-count');
  const previous = element<HTMLButtonElement>('previous-page');
  const next = element<HTMLButtonElement>('next-page');
  const slider = element<HTMLInputElement>('page-slider');
  const zoomLabel = element<HTMLButtonElement>('zoom-value');
  const fitButton = element<HTMLButtonElement>('fit-mode');
  const modeButton = element<HTMLSelectElement>('reader-mode');
  const backButton = element<HTMLButtonElement>('back-library');
  const openButton = element<HTMLButtonElement>('open-comic');
  const overlay = element('reader-controls');

  let comic: OpenedComic | null = null;
  let source: PageSource | null = null;
  let mode: ReaderMode = 'paged';
  let fit: Fit = 'height';
  let zoom = 1;
  let position: Position = { page: 0, anchor: 0 };
  let desired = 0;
  let pending: number | null = null;
  let rendering = false;
  let currentRender: AbortController | undefined;
  let displayed: PageMedia | null = null;
  let webtoon: Webtoon | null = null;
  let opening = false;
  let closing = false;
  let dirty = false;
  let saveTimer = 0;
  let saving: Promise<void> = Promise.resolve();
  let idle = 0;

  function wake(): void {
    overlay.classList.remove('idle');
    clearTimeout(idle);
    idle = window.setTimeout(() => overlay.classList.add('idle'), 2450);
  }

  function updateControls(): void {
    if (!source) return;
    previous.disabled = desired === 0;
    next.disabled = desired === source.count - 1;
    counter.textContent = `Página ${position.page + 1} de ${source.count}`;
    slider.max = String(source.count);
    slider.value = String(desired + 1);
    slider.disabled = source.count === 1;
    zoomLabel.textContent = `${Math.round(zoom * 100)}%`;
    fitButton.textContent = fit === 'width' ? 'Largura' : 'Altura';
    fitButton.title = fit === 'width' ? 'Ajustar à altura (F)' : 'Ajustar à largura (F)';
    modeButton.value = mode;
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
    const height = Math.max(1, stage.clientHeight - 24);
    return (fit === 'width' ? Math.min(width, 1050) : Math.min(width, height * .72)) * zoom;
  }

  function resize(): void {
    if (webtoon) {
      webtoon.resize(webtoonWidth());
    } else if (displayed) {
      const width = Math.max(1, stage.clientWidth - 24);
      const height = Math.max(1, stage.clientHeight - 24);
      displayed.element.style.width = `${Math.round(
        (fit === 'width' ? width : height * displayed.width / displayed.height) * zoom,
      )}px`;
    }
  }

  function showStatus(text: string): void {
    status.textContent = text;
    status.hidden = !text;
  }

  function selectPage(index: number): void {
    if (!source || index < 0 || index >= source.count) return;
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
        if (target === position.page && displayed) {
          showStatus('');
          continue;
        }
        stage.setAttribute('aria-busy', 'true');
        showStatus(`Carregando página ${target + 1}…`);
        const controller = new AbortController();
        currentRender = controller;
        let page: PageMedia;
        try {
          page = await requested.render(target, controller.signal);
        } catch {
          if (!controller.signal.aborted && source === requested && desired === target) {
            showStatus(`Não foi possível exibir a página ${target + 1}.`);
          }
          continue;
        }
        if (controller.signal.aborted || source !== requested || desired !== target) continue;
        displayed = page;
        if (page.element instanceof HTMLCanvasElement) page.element.setAttribute('aria-label', `Página ${target + 1}`);
        const sheet = make('div', 'paged-sheet');
        sheet.append(page.element);
        stage.replaceChildren(sheet);
        resize();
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
    currentRender?.abort();
    pending = null;
    webtoon?.close();
    webtoon = null;
    displayed = null;
    stage.replaceChildren();
    stage.scrollTo(0, 0);
    showStatus('');
    stage.classList.toggle('is-webtoon', mode === 'webtoon');
    if (!source) return;
    if (mode === 'webtoon') {
      webtoon = new Webtoon(stage, source, updatePosition);
      webtoon.resize(webtoonWidth(), at);
    } else {
      selectPage(at.page);
    }
    updateControls();
  }

  async function open(id?: string): Promise<void> {
    if (opening || closing) return;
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
      fit = mode === 'paged' ? 'height' : 'width';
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
        slider.disabled = true;
        counter.textContent = '';
      }
      opening = false;
      openButton.disabled = false;
    }
  }

  async function clear(): Promise<void> {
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
    displayed = null;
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
    zoom = Math.min(3, Math.max(.25, Math.round(value * 100) / 100));
    resize();
    updateControls();
    wake();
  }

  function toggleFit(): void {
    fit = fit === 'height' ? 'width' : 'height';
    resize();
    updateControls();
  }

  previous.addEventListener('click', () => selectPage(desired - 1));
  next.addEventListener('click', () => selectPage(desired + 1));
  slider.addEventListener('change', () => selectPage(slider.valueAsNumber - 1));
  backButton.addEventListener('click', () => void leave());
  element('zoom-in').addEventListener('click', () => setZoom(zoom + .2));
  element('zoom-out').addEventListener('click', () => setZoom(zoom - .2));
  zoomLabel.addEventListener('click', () => setZoom(1));
  fitButton.addEventListener('click', toggleFit);
  modeButton.addEventListener('change', () => options.onMode(modeButton.value === 'webtoon' ? 'webtoon' : 'paged'));
  screen.addEventListener('pointermove', wake);
  screen.addEventListener('focusin', wake);
  window.addEventListener('resize', resize);
  stage.addEventListener('wheel', event => {
    wake();
    if (!event.ctrlKey) return;
    event.preventDefault();
    setZoom(zoom + (event.deltaY < 0 ? .2 : -.2));
  }, { passive: false });

  let drag: { x: number; y: number; left: number; top: number } | null = null;
  stage.addEventListener('pointerdown', event => {
    if (event.button !== 0 || webtoon || (stage.scrollWidth <= stage.clientWidth && stage.scrollHeight <= stage.clientHeight)) return;
    drag = { x: event.clientX, y: event.clientY, left: stage.scrollLeft, top: stage.scrollTop };
    stage.setPointerCapture(event.pointerId);
    stage.classList.add('dragging');
  });
  stage.addEventListener('pointermove', event => {
    if (!drag) return;
    stage.scrollTo(drag.left + drag.x - event.clientX, drag.top + drag.y - event.clientY);
  });
  stage.addEventListener('lostpointercapture', () => {
    drag = null;
    stage.classList.remove('dragging');
  });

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
      case 'ArrowLeft': case 'PageUp': selectPage(desired - 1); break;
      case 'ArrowRight': case 'PageDown': selectPage(desired + 1); break;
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

  return { open, setMode };
}
