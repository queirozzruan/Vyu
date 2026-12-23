import { invoke } from '@tauri-apps/api/core';
import { element, make } from '../dom';
import { coverUrl } from '../reader/api';

export type LibraryView = 'collection' | 'recent' | 'favorites';

interface Root {
  id: string;
  path: string;
  name: string;
}
interface Book {
  id: string;
  title: string;
  directory: string;
  directoryName: string;
  format: 'cbz' | 'cbr' | 'pdf';
  revision: string;
  inCollection: boolean;
  lastOpened: number | null;
  favorite: boolean;
  seen: boolean;
  page: number;
  pageCount: number;
}
interface Snapshot {
  books: Book[];
  roots: Root[];
}

const labels = { collection: 'Coleção', recent: 'Recentes', favorites: 'Favoritos' };
const empty = {
  collection: 'Adicione uma pasta com seus quadrinhos.',
  recent: 'Os quadrinhos abertos aparecem aqui.',
  favorites: 'Marque um quadrinho como favorito para encontrá-lo aqui.',
};
const sorter = new Intl.Collator('pt-BR', { numeric: true, sensitivity: 'base' });
const PAGE_SIZE = 72;

function progress(book: Book): number {
  if (book.seen) return 100;
  return book.pageCount ? Math.min(100, Math.round(100 * (book.page + 1) / book.pageCount)) : 0;
}

function countTitles(count: number): string {
  return `${count} ${count === 1 ? 'título' : 'títulos'}`;
}

function action(label: string, callback: () => void, className = 'button'): HTMLButtonElement {
  const button = make('button', className, label);
  button.type = 'button';
  button.addEventListener('click', callback);
  return button;
}

let coverQueue: Promise<void> = Promise.resolve();

function cover(book: Book): HTMLElement {
  const frame = make('div', 'cover');
  const fallback = make('span', 'cover-fallback', book.format.toUpperCase());
  const image = make('img', 'cover-image');
  image.alt = '';
  image.loading = 'lazy';
  image.decoding = 'async';
  image.addEventListener('load', () => frame.classList.add('has-cover'));
  if (book.format === 'pdf') {
    image.addEventListener('error', () => {
      coverQueue = coverQueue.then(async () => {
        if (!image.isConnected) return;
        const { makePdfCover } = await import('../reader/pdf');
        const blob = await makePdfCover(book.id, book.revision);
        if (!image.isConnected) return;
        const url = URL.createObjectURL(blob);
        image.addEventListener('load', () => URL.revokeObjectURL(url), { once: true });
        image.addEventListener('error', () => URL.revokeObjectURL(url), { once: true });
        image.src = url;
      }).catch(() => {});
    }, { once: true });
  }
  image.src = coverUrl(book.id, book.revision);
  frame.append(fallback, image);
  return frame;
}

export function mountLibrary(options: {
  onOpen: (id: string) => void;
  onView: (view: LibraryView) => void;
  onError: (error: string) => void;
}) {
  const content = element('library-content');
  const title = element('library-title');
  const subtitle = element('library-meta');
  const add = element<HTMLButtonElement>('add-folder');
  const manage = element<HTMLButtonElement>('manage-folders');
  const rootList = element('folder-list');
  const scanning = element('library-status');
  const tabs = [...document.querySelectorAll<HTMLButtonElement>('[data-view]')];

  let snapshot: Snapshot = { books: [], roots: [] };
  let view: LibraryView = 'collection';
  let directory: string | null = null;
  let visible = PAGE_SIZE;
  let busy = false;
  let request = 0;

  function card(book: Book): HTMLElement {
    const entry = make('article', 'book-card');
    const main = action('', () => options.onOpen(book.id), 'book-main');
    main.setAttribute('aria-label', `Abrir ${book.title}`);
    const heading = make('strong', 'book-title', book.title);
    heading.title = book.title;
    main.append(cover(book), heading, make('span', 'book-path', book.directoryName));
    const bar = make('progress', 'progress');
    bar.max = 100;
    bar.value = progress(book);
    bar.setAttribute('aria-label', `Progresso de ${book.title}`);
    const meta = make('div', 'book-meta');
    const favorite = action(book.favorite ? '★' : '☆', () => void update(book.id, { favorite: !book.favorite }), 'icon-button');
    favorite.title = book.favorite ? 'Remover dos favoritos' : 'Adicionar aos favoritos';
    favorite.setAttribute('aria-label', favorite.title);
    favorite.setAttribute('aria-pressed', String(book.favorite));
    const seen = action(book.seen ? '✓' : '○', () => void update(book.id, { seen: !book.seen }), 'icon-button');
    seen.title = book.seen ? 'Marcar como não lido' : 'Marcar como lido';
    seen.setAttribute('aria-label', seen.title);
    seen.setAttribute('aria-pressed', String(book.seen));
    meta.append(bar, favorite, seen);
    entry.append(main, meta);
    return entry;
  }

  async function update(id: string, update: { favorite?: boolean; seen?: boolean }): Promise<void> {
    try {
      await invoke('update_book', { id, update });
      await refresh();
    } catch {
      options.onError('Não foi possível atualizar o quadrinho.');
    }
  }

  function render(): void {
    for (const button of tabs) {
      if (button.dataset.view === view) button.setAttribute('aria-current', 'page');
      else button.removeAttribute('aria-current');
    }
    content.replaceChildren();

    const collection = snapshot.books.filter(book => book.inCollection);
    const recent = snapshot.books.filter(book => book.lastOpened !== null)
      .sort((a, b) => (b.lastOpened ?? 0) - (a.lastOpened ?? 0));
    const favorites = snapshot.books.filter(book => book.favorite);
    if (directory && !collection.some(book => book.directory === directory)) directory = null;

    if (view === 'collection' && !directory) {
      title.textContent = 'Coleção';
      const groups = new Map<string, Book[]>();
      for (const book of collection) {
        const group = groups.get(book.directory);
        if (group) group.push(book);
        else groups.set(book.directory, [book]);
      }
      subtitle.textContent = countTitles(collection.length);
      const resume = recent.find(book => !book.seen && book.pageCount > 0);
      if (resume) {
        const banner = make('section', 'resume');
        const copy = make('div');
        copy.append(make('h2', '', 'Continuar lendo'), make('p', '', resume.title),
          make('span', 'book-path', `Página ${Math.min(resume.page + 1, resume.pageCount)} de ${resume.pageCount}`));
        banner.append(cover(resume), copy, action('Continuar', () => options.onOpen(resume.id), 'button primary'));
        content.append(banner);
      }
      if (!groups.size) {
        content.append(make('p', 'empty', empty.collection));
        return;
      }
      const groupSection = make('section', 'folder-grid');
      const sorted = [...groups].sort((a, b) => sorter.compare(a[1][0].directoryName, b[1][0].directoryName));
      for (const [path, books] of sorted.slice(0, visible)) {
        const button = action('', () => { directory = path; visible = PAGE_SIZE; render(); }, 'folder-card');
        button.append(make('strong', '', books[0].directoryName), make('span', '', countTitles(books.length)),
          make('small', '', path));
        groupSection.append(button);
      }
      content.append(groupSection);
      showMore(sorted.length);
      return;
    }

    const books = view === 'recent' ? recent : (view === 'favorites' ? favorites
      : collection.filter(book => book.directory === directory)).sort((a, b) => sorter.compare(a.title, b.title));
    title.textContent = view === 'collection' ? books[0]?.directoryName ?? 'Coleção' : labels[view];
    subtitle.textContent = countTitles(books.length);
    if (directory) content.append(action('Voltar às pastas', () => { directory = null; visible = PAGE_SIZE; render(); }));
    if (!books.length) {
      content.append(make('p', 'empty', empty[view]));
      return;
    }
    const grid = make('div', 'book-grid');
    for (const book of books.slice(0, visible)) grid.append(card(book));
    content.append(grid);
    showMore(books.length);
  }

  function showMore(total: number): void {
    if (visible < total) content.append(action('Mostrar mais', () => { visible += PAGE_SIZE; render(); }));
  }

  async function refresh(): Promise<void> {
    const version = ++request;
    try {
      const result = await invoke<Snapshot>('library_snapshot');
      if (version !== request) return;
      snapshot = result;
      render();
      renderRoots();
    } catch {
      options.onError('Não foi possível carregar a biblioteca.');
    }
  }

  function renderRoots(): void {
    rootList.replaceChildren();
    for (const root of snapshot.roots) {
      const row = make('li', 'root-row');
      const text = make('div');
      text.append(make('strong', '', root.name), make('small', '', root.path));
      row.append(text,
        action('Atualizar', () => void scan(() => invoke('scan_folder', { id: root.id }))),
        action('Remover', () => void scan(() => invoke('remove_folder', { id: root.id }))));
      rootList.append(row);
    }
    if (!snapshot.roots.length) rootList.append(make('li', 'book-path', 'Nenhuma pasta adicionada.'));
    for (const button of rootList.querySelectorAll('button')) button.disabled = busy;
  }

  async function scan(work: () => Promise<unknown>): Promise<void> {
    if (busy) return;
    busy = true;
    add.disabled = true;
    renderRoots();
    scanning.textContent = 'Atualizando biblioteca…';
    try {
      await work();
    } catch {
      options.onError('Não foi possível acessar uma das pastas da biblioteca.');
    } finally {
      scanning.textContent = '';
      busy = false;
      add.disabled = false;
      await refresh();
    }
  }

  function setView(value: LibraryView): void {
    view = value;
    directory = null;
    visible = PAGE_SIZE;
    render();
  }

  async function rescan(): Promise<void> {
    if (snapshot.roots.length) await scan(async () => {
      let failed = false;
      for (const root of snapshot.roots) {
        try { await invoke('scan_folder', { id: root.id }); }
        catch { failed = true; }
      }
      if (failed) throw new Error('Pastas indisponíveis.');
    });
  }

  for (const tab of tabs) tab.addEventListener('click', () => options.onView(tab.dataset.view as LibraryView));
  add.addEventListener('click', () => void scan(() => invoke('add_folder')));
  manage.addEventListener('click', () => {
    renderRoots();
    element<HTMLDialogElement>('folders-dialog').showModal();
  });
  element('refresh-library').addEventListener('click', () => void rescan());

  return { refresh, setView, rescan };
}
