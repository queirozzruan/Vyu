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
const shortDate = new Intl.DateTimeFormat('pt-BR', { day: 'numeric', month: 'short' });

function recentDate(timestamp: number): string {
  const day = (date: Date) => Date.UTC(date.getFullYear(), date.getMonth(), date.getDate());
  const date = new Date(timestamp);
  const days = (day(new Date()) - day(date)) / 86_400_000;
  if (days <= 0) return 'Hoje';
  if (days === 1) return 'Ontem';
  if (days < 7) return `${days} dias atrás`;
  return shortDate.format(date);
}

function searchText(value: string): string {
  return value.normalize('NFD').replace(/\p{M}/gu, '').toLocaleLowerCase('pt-BR');
}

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
  const folder = element<HTMLSelectElement>('library-folder');
  const browse = element<HTMLButtonElement>('browse-folders');
  const search = element<HTMLInputElement>('library-search');
  const tabs = [...document.querySelectorAll<HTMLButtonElement>('[data-view]')];

  let snapshot: Snapshot = { books: [], roots: [] };
  let view: LibraryView = 'collection';
  let visible = PAGE_SIZE;
  let browseFolders = false;
  let busy = false;
  let request = 0;

  function card(book: Book): HTMLElement {
    const entry = make('article', 'book-card');
    const main = action('', () => options.onOpen(book.id), 'book-main');
    main.setAttribute('aria-label', `Abrir ${book.title}`);
    const heading = make('strong', 'book-title', book.title);
    heading.title = book.title;
    const details = [book.format.toUpperCase(), book.directoryName];
    if (view === 'recent' && book.lastOpened !== null) details.push(recentDate(book.lastOpened));
    const info = make('span', 'book-path', details.join(' · '));
    info.title = info.textContent;
    main.append(cover(book), heading, info);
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
    folder.hidden = view !== 'collection' || folder.options.length <= 2;
    browse.hidden = view !== 'collection' || !collection.length;
    browse.setAttribute('aria-pressed', String(browseFolders));
    const query = searchText(search.value.trim());
    if (view === 'collection' && !folder.value && !query) {
      const resume = recent.find(book => !book.seen && book.pageCount > 0);
      if (resume) {
        const banner = make('section', 'resume');
        const copy = make('div');
        copy.append(make('h2', '', 'Continuar lendo'), make('p', 'resume-title', resume.title),
          make('span', 'book-path', `Página ${Math.min(resume.page + 1, resume.pageCount)} de ${resume.pageCount}`),
          action('Retomar leitura', () => options.onOpen(resume.id), 'button primary'));
        banner.append(copy, cover(resume));
        content.append(banner);
      }
    }

    const books = view === 'recent' ? recent : (view === 'favorites' ? favorites
      : collection.filter(book => !folder.value || book.directory === folder.value))
      .sort((a, b) => sorter.compare(a.title, b.title));
    const matches = query ? books.filter(book => searchText(book.title).includes(query)) : books;
    title.textContent = labels[view];
    subtitle.textContent = countTitles(matches.length);
    if (view === 'collection' && browseFolders && !folder.value && matches.length) {
      const totals = new Map<string, number>();
      for (const book of matches) totals.set(book.directory, (totals.get(book.directory) ?? 0) + 1);
      const folders = [...folder.options].filter(option => totals.has(option.value));
      const grid = make('div', 'folder-grid');
      for (const option of folders.slice(0, visible)) {
        const button = action('', () => {
          folder.value = option.value;
          search.value = '';
          filterBooks();
          content.querySelector<HTMLButtonElement>('.back-folders')?.focus();
        }, 'folder-card');
        button.append(make('strong', '', option.textContent),
          make('span', 'book-path', countTitles(totals.get(option.value)!)),
          make('small', 'book-path', option.value));
        grid.append(button);
      }
      content.append(grid);
      showMore(folders.length);
      return;
    }
    if (view === 'collection' && browseFolders && folder.value) {
      title.textContent = folder.selectedOptions[0].textContent;
      content.append(action('← Pastas', () => {
        folder.value = '';
        filterBooks();
        content.querySelector<HTMLButtonElement>('.folder-card')?.focus();
      }, 'button quiet back-folders'));
    }
    if (!matches.length) {
      const emptyState = make('div', 'empty');
      emptyState.append(make('p', '', query ? 'Nenhum título encontrado.' : empty[view]));
      if (!query && view === 'collection') emptyState.append(action('Adicionar pasta', () => add.click(), 'button primary'));
      content.append(emptyState);
      return;
    }
    const grid = make('div', 'book-grid');
    for (const book of matches.slice(0, visible)) grid.append(card(book));
    content.append(grid);
    showMore(matches.length);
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
      const selected = folder.value;
      const directories = new Map(result.books.filter(book => book.inCollection)
        .map(book => [book.directory, book.directoryName]));
      const sorted = [...directories].sort(([pathA, nameA], [pathB, nameB]) =>
        sorter.compare(nameA, nameB) || sorter.compare(pathA, pathB));
      const nameCounts = new Map<string, number>();
      for (const name of directories.values()) nameCounts.set(name, (nameCounts.get(name) ?? 0) + 1);
      folder.replaceChildren(new Option('Todas as pastas', ''));
      for (const [path, name] of sorted) {
        const option = new Option(nameCounts.get(name) === 1 ? name : path, path);
        option.title = path;
        folder.add(option);
      }
      folder.value = directories.has(selected) ? selected : '';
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
    folder.value = '';
    search.value = '';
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
  const filterBooks = () => { visible = PAGE_SIZE; render(); };
  folder.addEventListener('change', filterBooks);
  browse.addEventListener('click', () => {
    browseFolders = !browseFolders;
    folder.value = '';
    filterBooks();
  });
  search.addEventListener('input', filterBooks);
  add.addEventListener('click', () => void scan(() => invoke('add_folder')));
  manage.addEventListener('click', () => {
    renderRoots();
    element<HTMLDialogElement>('folders-dialog').showModal();
  });
  element('refresh-library').addEventListener('click', () => void rescan());

  return { refresh, setView, rescan };
}
