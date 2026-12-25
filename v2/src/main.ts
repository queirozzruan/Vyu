import './style.css';
import { invoke } from '@tauri-apps/api/core';
import { element } from './dom';
import { mountLibrary, type LibraryView } from './library/library';
import { mountReader, readingMode, type ReaderMode } from './reader/reader';

const libraryScreen = element('library-screen');
const readerScreen = element('reader-screen');
const readerHeading = element('reader-heading');
const support = element('support');
const notification = element('notification');
const openButton = element<HTMLButtonElement>('open-comic');
const theme = element<HTMLSelectElement>('theme');
const themeToggle = element<HTMLButtonElement>('theme-toggle');
const settingsMode = element<HTMLSelectElement>('settings-reader-mode');
let notificationTimer = 0;

function notify(message: string): void {
  notification.textContent = message;
  notification.hidden = false;
  clearTimeout(notificationTimer);
  notificationTimer = window.setTimeout(() => { notification.hidden = true; }, 5000);
}

function preference(key: string, value: string): void {
  void invoke('set_preference', { key, value }).catch(() => notify('Não foi possível salvar a preferência.'));
}

function setTheme(value: 'dark' | 'light'): void {
  document.documentElement.dataset.theme = value;
  theme.value = value;
  const label = value === 'dark' ? 'Alternar para o tema claro' : 'Alternar para o tema escuro';
  themeToggle.textContent = value === 'dark' ? '☼' : '☾';
  themeToggle.title = label;
  themeToggle.setAttribute('aria-label', label);
}

function setMode(mode: ReaderMode, save = true): void {
  settingsMode.value = mode;
  reader.setMode(mode);
  if (save) preference('mode', mode);
}

const library = mountLibrary({
  onOpen: id => void reader.open(id),
  onView: view => { library.setView(view); preference('view', view); },
  onError: notify,
});

const reader = mountReader({
  onShow: () => {
    libraryScreen.hidden = true;
    support.hidden = true;
    themeToggle.hidden = true;
    readerHeading.hidden = false;
    readerScreen.hidden = false;
  },
  onClose: () => {
    readerScreen.hidden = true;
    readerHeading.hidden = true;
    support.hidden = false;
    themeToggle.hidden = false;
    libraryScreen.hidden = false;
    openButton.focus();
    void library.refresh();
  },
  onError: notify,
  onMode: setMode,
  onDirection: direction => {
    reader.setDirection(direction);
    preference('spreadDirection', direction);
  },
});

openButton.addEventListener('click', () => void reader.open());
element('settings').addEventListener('click', () => element<HTMLDialogElement>('settings-dialog').showModal());
support.addEventListener('click', () => element<HTMLDialogElement>('support-dialog').showModal());
for (const button of document.querySelectorAll<HTMLButtonElement>('[data-support]')) {
  button.addEventListener('click', () => {
    void invoke('open_support_link', { link: button.dataset.support }).catch(() => notify('Não foi possível abrir o link.'));
  });
}
function changeTheme(value: 'dark' | 'light'): void {
  setTheme(value);
  preference('theme', value);
}
theme.addEventListener('change', () => changeTheme(theme.value === 'light' ? 'light' : 'dark'));
themeToggle.addEventListener('click', () => changeTheme(theme.value === 'dark' ? 'light' : 'dark'));
settingsMode.addEventListener('change', () => setMode(readingMode(settingsMode.value)));

async function initialize(): Promise<void> {
  const preferences = await invoke<Record<string, string>>('get_preferences').catch(() => ({}));
  const { theme, mode, view, spreadDirection } = preferences as Record<string, string>;
  setTheme(theme === 'light' ? 'light' : 'dark');
  reader.setDirection(spreadDirection === 'rtl' ? 'rtl' : 'ltr');
  setMode(readingMode(mode), false);
  const selected: LibraryView = view === 'recent' || view === 'favorites' ? view : 'collection';
  library.setView(selected);
  await library.refresh();
  void library.rescan();
}

void initialize();
