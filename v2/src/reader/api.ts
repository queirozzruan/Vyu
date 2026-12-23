import { convertFileSrc, invoke } from '@tauri-apps/api/core';

export type Position = { page: number; anchor: number };
export type OpenedComic = {
  sessionId: string;
  title: string;
  pageCount: number;
  pdfBytes: number | null;
  position: Position;
};

export function openComic(id?: string): Promise<OpenedComic | null> {
  return id ? invoke('open_library_comic', { id }) : invoke('open_comic');
}

export function closeComic(sessionId: string): Promise<void> {
  return invoke('close_comic', { sessionId });
}

export function saveProgress(sessionId: string, page: number, count: number, anchor: number): Promise<void> {
  return invoke('save_progress', { sessionId, page, count, anchor });
}

export function pageUrl(sessionId: string, pageIndex: number): string {
  return `${convertFileSrc(sessionId, 'vyu')}/${pageIndex}`;
}

export function coverUrl(id: string, revision: string): string {
  return `${convertFileSrc('cover', 'vyu')}/${id}/${revision}`;
}

export async function readPdfBytes(command: string, arguments_: Record<string, unknown>): Promise<Uint8Array<ArrayBuffer>> {
  const result = await invoke<ArrayBuffer | number[]>(command, arguments_);
  return Array.isArray(result) ? Uint8Array.from(result) : new Uint8Array(result);
}
