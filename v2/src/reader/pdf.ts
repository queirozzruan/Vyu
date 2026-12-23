import {
  getDocument, GlobalWorkerOptions, PDFDataRangeTransport, type PDFDocumentProxy,
} from 'pdfjs-dist/legacy/build/pdf.mjs';
import workerUrl from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url';
import { invoke } from '@tauri-apps/api/core';
import { readPdfBytes } from './api';
import type { PageSource, PageMedia } from './source';

GlobalWorkerOptions.workerSrc = workerUrl;

const RANGE_SIZE = 256 * 1024;
const MAX_CHUNK = 1024 * 1024;

async function documentFromRange(
  size: number, read: (start: number, end: number) => Promise<Uint8Array<ArrayBuffer>>,
) {
  if (!Number.isSafeInteger(size) || size <= 0) throw new Error('PDF vazio ou incompatível.');
  const first = await read(0, Math.min(size, RANGE_SIZE));
  let transport: PDFDataRangeTransport;
  const options = {
    cMapUrl: './pdf/cmaps/',
    cMapPacked: true,
    standardFontDataUrl: './pdf/standard_fonts/',
    wasmUrl: './pdf/wasm/',
    useWorkerFetch: false,
    isEvalSupported: false,
    disableAutoFetch: true,
    disableStream: true,
    rangeChunkSize: RANGE_SIZE,
  };
  if (first.length === size) return getDocument({ ...options, data: first });

  let stopped = false;
  const getRange = async (begin: number, end: number): Promise<void> => {
    try {
      const parts = new Uint8Array(end - begin);
      for (let cursor = begin; cursor < end; cursor += MAX_CHUNK) {
        if (stopped) return;
        const part = await read(cursor, Math.min(end, cursor + MAX_CHUNK));
        parts.set(part, cursor - begin);
      }
      if (!stopped) transport.onDataRange(begin, parts);
    } catch {
      if (!stopped) {
        stopped = true;
        rejectRange(new Error('Não foi possível ler parte do PDF.'));
      }
    }
  };
  transport = new PDFDataRangeTransport(size, first, true);
  transport.abort = () => { stopped = true; };
  let rejectRange: (error: Error) => void = () => {};
  const rangeFailure = new Promise<never>((_, reject) => { rejectRange = reject; });
  transport.requestDataRange = (begin, end) => { void getRange(begin, end); };
  const task = getDocument({ ...options, range: transport });
  const promise = Promise.race([task.promise, rangeFailure]);
  void rangeFailure.catch(() => task.destroy().catch(() => {}));
  return { promise, destroy: () => task.destroy() };
}

async function rasterize(
  pdf: PDFDocumentProxy, index: number, width: number, height: number, pixels: number, signal?: AbortSignal,
): Promise<PageMedia> {
  signal?.throwIfAborted();
  const page = await pdf.getPage(index + 1);
  try {
    signal?.throwIfAborted();
    const original = page.getViewport({ scale: 1 });
    const scale = Math.min(width / original.width, height / original.height,
      Math.sqrt(pixels / (original.width * original.height)));
    const viewport = page.getViewport({ scale });
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.floor(viewport.width));
    canvas.height = Math.max(1, Math.floor(viewport.height));
    const render = page.render({ canvas, viewport });
    const cancel = () => render.cancel();
    signal?.addEventListener('abort', cancel, { once: true });
    try {
      await render.promise;
      return { element: canvas, width: original.width, height: original.height };
    } finally {
      signal?.removeEventListener('abort', cancel);
    }
  } finally {
    page.cleanup();
  }
}

export async function openPdf(sessionId: string, size: number): Promise<PageSource> {
  const task = await documentFromRange(size, (start, end) =>
    readPdfBytes('read_pdf_range', { sessionId, start, end }));
  try {
    const pdf = await task.promise;
    return {
      count: pdf.numPages,
      render: (index, signal) => rasterize(pdf, index, 2100, 3000, 5_000_000, signal),
      close: () => task.destroy(),
    };
  } catch (error) {
    await task.destroy().catch(() => {});
    throw error;
  }
}

export async function makePdfCover(id: string, revision: string): Promise<Blob> {
  const size = await invoke<number>('pdf_cover_size', { id, revision });
  const task = await documentFromRange(size, (start, end) =>
    readPdfBytes('read_pdf_cover_range', { id, revision, start, end }));
  try {
    const pdf = await task.promise;
    const { element } = await rasterize(pdf, 0, 320, 480, 153_600);
    const blob = await new Promise<Blob>((resolve, reject) =>
      (element as HTMLCanvasElement).toBlob(result =>
        result ? resolve(result) : reject(new Error('Falha ao criar capa')), 'image/webp', .82));
    await invoke('save_pdf_cover', await blob.arrayBuffer(), {
      headers: { 'x-vyu-book': id, 'x-vyu-revision': revision },
    }).catch(() => {});
    return blob;
  } finally {
    await task.destroy().catch(() => {});
  }
}
