import { openComic, pageUrl } from './api';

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
  const stage = getElement('stage');
  const status = getElement('status');
  const documentInfo = getElement('document');
  const title = getElement('document-title');
  const pageCount = getElement('page-count');

  async function chooseComic(): Promise<void> {
    if (openButton.disabled) return;
    openButton.disabled = true;
    stage.setAttribute('aria-busy', 'true');

    try {
      const comic = await openComic();
      if (!comic) return;

      stage.replaceChildren();
      documentInfo.hidden = true;
      status.hidden = false;
      status.textContent = 'Carregando a primeira página…';

      const image = new Image();
      image.alt = `Primeira página de ${comic.title}`;
      image.src = pageUrl(comic.sessionId, 0);
      try {
        await image.decode();
      } catch {
        status.textContent = 'Não foi possível exibir a primeira página do quadrinho.';
        return;
      }

      stage.replaceChildren(image);
      title.textContent = comic.title;
      title.title = comic.title;
      pageCount.textContent = `Página 1 de ${comic.pageCount}`;
      documentInfo.hidden = false;
      status.hidden = true;
    } catch (error) {
      const message = typeof error === 'string' ? openingErrors.get(error) : undefined;
      status.textContent = message ?? 'Não foi possível abrir o arquivo.';
      status.hidden = false;
    } finally {
      openButton.disabled = false;
      stage.setAttribute('aria-busy', 'false');
    }
  }

  openButton.addEventListener('click', () => void chooseComic());
  window.addEventListener('keydown', (event) => {
    if (event.ctrlKey && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'o') {
      event.preventDefault();
      void chooseComic();
    }
  });
}
