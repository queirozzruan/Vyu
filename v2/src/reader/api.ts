import { convertFileSrc, invoke } from '@tauri-apps/api/core';

export interface OpenedComic {
  sessionId: string;
  title: string;
  pageCount: number;
}

export function openComic(): Promise<OpenedComic | null> {
  return invoke('open_comic');
}

export function pageUrl(sessionId: string, pageIndex: number): string {
  return `${convertFileSrc(sessionId, 'vyu')}/${pageIndex}`;
}
