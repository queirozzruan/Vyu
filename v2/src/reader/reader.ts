import { openComic, pageUrl, type OpenedComic } from './api';

const openingErrors = new Map([
  ['fileNotFound', 'O arquivo não foi encontrado.'],
  ['unreadableFile', 'O Vyu não conseguiu acessar esse arquivo.'],
  ['unsupportedFormat', 'Selecione um arquivo com extensão .cbz ou .cbr.'],
  ['invalidArchive', 'O arquivo está danificado ou tem um formato incompatível.'],
  ['archiveTooLarge', 'O arquivo excede o limite de tamanho ou de entradas.'],
  ['protectedArchive', 'O Vyu ainda não abre quadrinhos protegidos por senha.'],
  ['multiVolumeArchive', 'O Vyu ainda não abre arquivos RAR divididos em volumes.'],
  ['noPages', 'O arquivo não contém páginas em JPEG, PNG, WebP ou GIF.'],
]);

function getElement<T extends HTMLElement>(id: string): T {
  const element = document.getElementById(id);
  if (!element) throw new Error(`Elemento ausente: ${id}`);
  return element as T;
}

export function mountReader(): void {
  const openButton = getElement<HTMLButtonElement>('open-comic');
  const previousButton = getElement<HTMLButtonElement>('previous-page');
  const nextButton = getElement<HTMLButtonElement>('next-page');
  const stage = getElement('stage');
  const status = getElement('status');
  const documentInfo = getElement('document');
  const title = getElement('document-title');
  const pageCount = getElement('page-count');

  let comic: OpenedComic | null = null;
  let selectedPage = 0;
  let displayedPage: number | null = null;
  let pendingPage: number | null = null;
  let opening = false;
  let rendering = false;

  function showStatus(message: string): void {
    status.textContent = message;
    status.hidden = message === '';
  }

  function updateControls(): void {
    openButton.disabled = opening;
    previousButton.disabled = opening || selectedPage === 0;
    nextButton.disabled = opening || !comic || selectedPage >= comic.pageCount - 1;
    stage.setAttribute('aria-busy', String(opening || rendering));
  }

  async function renderPendingPages(): Promise<void> {
    if (rendering) return;
    rendering = true;
    updateControls();

    try {
      // Only one page decodes at a time. Rapid input replaces the queued target.
      while (comic && pendingPage !== null) {
        const requestedComic = comic;
        const page = pendingPage;
        pendingPage = null;
        if (page === displayedPage) {
          showStatus('');
          continue;
        }

        const pageNumber = page + 1;
        showStatus(`Carregando página ${pageNumber}…`);
        const image = new Image();
        image.alt = `Página ${pageNumber} de ${requestedComic.title}`;
        image.src = pageUrl(requestedComic.sessionId, page);
        try {
          await image.decode();
        } catch {
          if (comic === requestedComic && selectedPage === page) {
            showStatus(`Não foi possível exibir a página ${pageNumber}.`);
          }
          continue;
        }
        if (comic !== requestedComic || selectedPage !== page) continue;

        stage.replaceChildren(image);
        displayedPage = page;
        pageCount.textContent = `Página ${pageNumber} de ${requestedComic.pageCount}`;
        showStatus('');
      }
    } finally {
      rendering = false;
      updateControls();
    }
  }

  function selectPage(page: number): void {
    if (!comic || page < 0 || page >= comic.pageCount) return;
    selectedPage = page;
    pendingPage = page;
    updateControls();
    void renderPendingPages();
  }

  async function chooseComic(): Promise<void> {
    if (opening) return;
    opening = true;
    updateControls();

    try {
      const openedComic = await openComic();
      if (!openedComic) return;

      comic = openedComic;
      displayedPage = null;
      stage.replaceChildren();
      title.textContent = comic.title;
      title.title = comic.title;
      pageCount.textContent = `${comic.pageCount} páginas`;
      documentInfo.hidden = false;
      selectPage(0);
    } catch (error) {
      const message = typeof error === 'string' ? openingErrors.get(error) : undefined;
      showStatus(message ?? 'Não foi possível abrir o arquivo.');
    } finally {
      opening = false;
      updateControls();
    }
  }

  openButton.addEventListener('click', () => void chooseComic());
  previousButton.addEventListener('click', () => selectPage(selectedPage - 1));
  nextButton.addEventListener('click', () => selectPage(selectedPage + 1));
  window.addEventListener('keydown', (event) => {
    if (event.altKey || event.metaKey || event.shiftKey || event.defaultPrevented) return;
    if (event.ctrlKey && event.key.toLowerCase() === 'o') {
      event.preventDefault();
      void chooseComic();
      return;
    }
    if (event.ctrlKey || opening || !comic) return;

    let destination: number;
    switch (event.key) {
      case 'ArrowLeft':
      case 'PageUp':
        destination = selectedPage - 1;
        break;
      case 'ArrowRight':
      case 'PageDown':
        destination = selectedPage + 1;
        break;
      case 'Home':
        destination = 0;
        break;
      case 'End':
        destination = comic.pageCount - 1;
        break;
      default:
        return;
    }
    event.preventDefault();
    selectPage(destination);
  });
}
