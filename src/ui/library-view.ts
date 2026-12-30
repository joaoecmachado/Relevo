/** A biblioteca no ecrã: um cartão por jogo, o último jogado primeiro. */
import { t } from '../i18n';
import { store } from '../saves/store';
import type { GameRecord } from '../saves/store';
import { confirmDialog } from './confirm';
import { byId } from './dom';

export interface LibraryHandlers {
  open(game: GameRecord): void;
  changed(): void;
}

const formatTime = (seconds: number): string => {
  const minutes = Math.round(seconds / 60);
  return minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
};

export class LibraryView {
  private readonly list = byId('games');
  private readonly dialog = byId<HTMLDialogElement>('dlg-game');
  private readonly nameInput = byId<HTMLInputElement>('g-name');
  private urls: string[] = [];
  private editing: GameRecord | null = null;
  games: GameRecord[] = [];

  constructor(private readonly handlers: LibraryHandlers) {
    byId('g-done').addEventListener('click', () => this.dialog.close());
    this.dialog.addEventListener('click', (ev) => {
      if (ev.target === this.dialog) this.dialog.close();
    });
    this.nameInput.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter') this.dialog.close();
    });
    this.dialog.addEventListener('close', () => {
      const game = this.editing;
      const name = this.nameInput.value.trim();
      this.editing = null;
      if (!game || !name || name === game.title) return;
      game.title = name;
      void store.putGame(game).then(() => this.refresh());
    });
    byId('g-delete').addEventListener('click', () => void this.remove());
  }

  async refresh(): Promise<void> {
    this.games = await store.listGames().catch(() => []);
    this.games.sort((a, b) => Math.max(b.playedAt, b.addedAt) - Math.max(a.playedAt, a.addedAt));
    for (const url of this.urls) URL.revokeObjectURL(url);
    this.urls = [];
    byId('empty').hidden = this.games.length > 0;
    this.list.replaceChildren(...this.games.map((game) => this.card(game)));
  }

  private card(game: GameRecord): HTMLElement {
    const li = document.createElement('li');
    li.className = 'game';
    const open = document.createElement('button');
    open.type = 'button';
    open.className = 'game-open';
    let pic: HTMLElement;
    if (game.thumb) {
      const img = document.createElement('img');
      const url = URL.createObjectURL(game.thumb);
      this.urls.push(url);
      img.src = url;
      img.alt = '';
      pic = img;
    } else {
      pic = document.createElement('span');
      pic.dataset.code = game.code;
    }
    pic.className = 'game-pic';
    const name = document.createElement('span');
    name.className = 'game-name';
    name.textContent = game.title;
    open.append(pic, name);
    open.addEventListener('click', () => this.handlers.open(game));
    const more = document.createElement('button');
    more.type = 'button';
    more.className = 'game-more';
    more.textContent = '•••';
    more.setAttribute('aria-label', t('library.options', { name: game.title }));
    more.addEventListener('click', () => this.edit(game));
    li.append(open, more);
    return li;
  }

  private edit(game: GameRecord): void {
    this.editing = game;
    byId('g-title').textContent = game.title;
    this.nameInput.value = game.title;
    const info = t('game.info', { code: game.code, rev: game.revision, mb: (game.size / 1048576).toFixed(0), time: formatTime(game.seconds) });
    byId('g-info').textContent = game.patch ? `${info} ${t('game.patched', { patch: game.patch })}` : info;
    this.dialog.showModal();
  }

  private async remove(): Promise<void> {
    const game = this.editing;
    if (!game) return;
    this.editing = null;
    this.dialog.close();
    const ok = await confirmDialog(t('confirm.delete.title', { name: game.title }), t('confirm.delete.body'), t('confirm.delete.ok'));
    if (!ok) return;
    await store.deleteGame(game.sha256, true).catch(() => undefined);
    await this.refresh();
    this.handlers.changed();
  }
}
