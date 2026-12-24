import { pageUrl, type OpenedComic } from './api';

export interface PageMedia {
  element: HTMLImageElement | HTMLCanvasElement;
  width: number;
  height: number;
}

export interface PageSource {
  count: number;
  render(index: number, signal?: AbortSignal): Promise<PageMedia>;
  close(): Promise<void>;
}

export async function openSource(comic: OpenedComic): Promise<PageSource> {
  if (comic.pdfBytes !== null) {
    const { openPdf } = await import('./pdf');
    return openPdf(comic.sessionId, comic.pdfBytes);
  }
  return {
    count: comic.pageCount,
    async render(index, signal) {
      signal?.throwIfAborted();
      const img = new Image();
      img.alt = `Página ${index + 1} de ${comic.title}`;
      img.draggable = false;
      img.dataset.pageIndex = String(index);
      const abort = () => img.removeAttribute('src');
      signal?.addEventListener('abort', abort, { once: true });
      try {
        img.src = pageUrl(comic.sessionId, index);
        await img.decode();
        signal?.throwIfAborted();
        return { element: img, width: img.naturalWidth, height: img.naturalHeight };
      } finally {
        signal?.removeEventListener('abort', abort);
      }
    },
    close: async () => {},
  };
}
