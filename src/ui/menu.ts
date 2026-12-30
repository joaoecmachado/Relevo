/** O menu: separadores, estados guardados, batotas e escolha de teclas. */
import type { Action } from '../input/actions';
import { ACTIONS, DEFAULT_KEYS, DEFAULT_PAD, keyName } from '../input/actions';
import type { GamepadInput } from '../input/gamepad';
import { language, t } from '../i18n';
import type { MessageKey } from '../i18n';
import type { Cheat, SlotRecord } from '../saves/store';
import { SLOT_COUNT } from '../saves/store';
import type { Settings } from '../settings';
import { byId } from './dom';

export interface MenuHandlers {
  settings(): Settings;
  saveSettings(): void;
  hasGame(): boolean;
  slots(): Promise<(SlotRecord | undefined)[]>;
  saveSlot(slot: number): Promise<void>;
  loadSlot(slot: number): Promise<void>;
  cheats(): Cheat[];
  setCheats(cheats: Cheat[]): boolean;
  report(): string;
  onAbout(): void;
  storageLine(): Promise<string>;
  onOpen(): void;
  onClose(): void;
}

type Tab = 'game' | 'picture' | 'controls' | 'cheats' | 'files' | 'about';

export class Menu {
  readonly dialog = byId<HTMLDialogElement>('dlg-menu');
  private readonly body = byId('sheet-body');
  private readonly tabs = [...byId('tabs').querySelectorAll<HTMLButtonElement>('[data-tab]')];
  private tab: Tab = 'game';
  private urls: string[] = [];
  private waiting: { cancel: () => void } | null = null;
  gamepad: GamepadInput | null = null;

  constructor(private readonly h: MenuHandlers) {
    for (const button of this.tabs) button.addEventListener('click', () => this.show(button.dataset.tab as Tab));
    byId('m-close').addEventListener('click', () => this.close());
    this.dialog.addEventListener('click', (ev) => {
      if (ev.target === this.dialog) this.close();
    });
    this.dialog.addEventListener('close', () => {
      this.waiting?.cancel();
      this.h.onClose();
    });
    byId('m-binds-reset').addEventListener('click', () => {
      const s = this.h.settings();
      s.keys = {};
      s.pad = {};
      this.h.saveSettings();
      this.drawBinds();
    });
    byId<HTMLFormElement>('cheat-form').addEventListener('submit', (ev) => {
      ev.preventDefault();
      this.addCheat();
    });
  }

  get isOpen(): boolean {
    return this.dialog.open;
  }

  open(tab?: Tab): void {
    if (this.dialog.open) return;
    const game = this.h.hasGame();
    for (const button of this.tabs) button.hidden = !game && (button.dataset.tab === 'game' || button.dataset.tab === 'cheats');
    for (const el of this.dialog.querySelectorAll<HTMLElement>('[data-needs-game]')) el.hidden = !game;
    let next = tab ?? this.tab;
    if (!game && (next === 'game' || next === 'cheats')) next = 'picture';
    if (game && !tab) next = 'game';
    this.h.onOpen();
    this.dialog.showModal();
    this.show(next);
  }

  close(): void {
    if (this.dialog.open) this.dialog.close();
  }

  show(tab: Tab): void {
    this.tab = tab;
    this.waiting?.cancel();
    for (const button of this.tabs) button.setAttribute('aria-selected', String(button.dataset.tab === tab));
    for (const panel of this.body.querySelectorAll<HTMLElement>('[data-panel]')) panel.hidden = panel.dataset.panel !== tab;
    this.body.scrollTop = 0;
    if (tab === 'game') void this.drawSlots();
    if (tab === 'controls') this.drawBinds();
    if (tab === 'cheats') this.drawCheats();
    if (tab === 'about') {
      byId('report').textContent = this.h.report();
      this.h.onAbout();
    }
    if (tab === 'files') void this.h.storageLine().then((line) => (byId('storage-line').textContent = line));
  }

  // --------------------------------------------------------------- estados

  async drawSlots(): Promise<void> {
    if (!this.h.hasGame()) return;
    const slots = await this.h.slots();
    for (const url of this.urls) URL.revokeObjectURL(url);
    this.urls = [];
    const format = new Intl.DateTimeFormat(language === 'pt' ? 'pt-PT' : 'en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
    const items: HTMLElement[] = [];
    for (let i = 0; i < SLOT_COUNT; i++) {
      const record = slots[i];
      const li = document.createElement('li');
      li.className = 'slot';
      li.dataset.full = String(!!record);
      const img = document.createElement(record?.thumb ? 'img' : 'div');
      img.className = 'slot-pic';
      if (record?.thumb) {
        const url = URL.createObjectURL(record.thumb);
        this.urls.push(url);
        (img as HTMLImageElement).src = url;
        (img as HTMLImageElement).alt = '';
      }
      const when = document.createElement('span');
      when.className = 'slot-when';
      when.textContent = `${i + 1}. ${record ? format.format(record.savedAt) : t('slots.empty')}`;
      const actions = document.createElement('div');
      actions.className = 'slot-actions';
      const make = (key: MessageKey, id: string, run: () => Promise<void>, disabled = false) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'btn';
        b.id = `${id}-${i + 1}`;
        b.textContent = t(key);
        b.setAttribute('aria-label', `${t(key)}: ${t('slots.name', { n: i + 1 })}`);
        b.disabled = disabled;
        b.addEventListener('click', () => void run());
        return b;
      };
      actions.append(
        make('action.save', 'slot-save', async () => {
          await this.h.saveSlot(i);
          await this.drawSlots();
        }),
        make('action.load', 'slot-load', () => this.h.loadSlot(i), !record),
      );
      li.append(img, when, actions);
      items.push(li);
    }
    byId('slots').replaceChildren(...items);
  }

  // --------------------------------------------------------------- teclas

  private drawBinds(): void {
    const s = this.h.settings();
    const rows = ACTIONS.map((action) => {
      const tr = document.createElement('tr');
      const name = document.createElement('td');
      name.textContent = t(`act.${action}` as MessageKey);
      const key = document.createElement('td');
      const keyButton = document.createElement('button');
      keyButton.type = 'button';
      keyButton.className = 'btn';
      keyButton.dataset.bind = action;
      keyButton.textContent = keyName(s.keys[action] ?? DEFAULT_KEYS[action]);
      keyButton.addEventListener('click', () => this.waitKey(action, keyButton));
      key.append(keyButton);
      const pad = document.createElement('td');
      const padButton = document.createElement('button');
      padButton.type = 'button';
      padButton.className = 'btn';
      const index = s.pad[action] ?? DEFAULT_PAD[action];
      padButton.textContent = index === undefined || index < 0 ? '–' : String(index);
      padButton.addEventListener('click', () => this.waitPad(action, padButton));
      pad.append(padButton);
      tr.append(name, key, pad);
      return tr;
    });
    byId('binds').replaceChildren(...rows);
  }

  private startWaiting(button: HTMLButtonElement, cleanup: () => void): void {
    this.waiting?.cancel();
    button.dataset.waiting = 'true';
    button.textContent = t('binds.press');
    this.waiting = {
      cancel: () => {
        this.waiting = null;
        cleanup();
        this.drawBinds();
      },
    };
  }

  private waitKey(action: Action, button: HTMLButtonElement): void {
    const onKey = (ev: KeyboardEvent) => {
      ev.preventDefault();
      ev.stopPropagation();
      const binds = this.h.settings().keys;
      // uma tecla só faz uma coisa: quem a tinha fica com a que esta ação larga
      const previous = binds[action] ?? DEFAULT_KEYS[action];
      for (const other of ACTIONS) if (other !== action && (binds[other] ?? DEFAULT_KEYS[other]) === ev.code) binds[other] = previous;
      binds[action] = ev.code;
      this.h.saveSettings();
      this.waiting?.cancel();
    };
    this.startWaiting(button, () => window.removeEventListener('keydown', onKey, true));
    window.addEventListener('keydown', onKey, true);
  }

  private waitPad(action: Action, button: HTMLButtonElement): void {
    const pad = this.gamepad;
    if (!pad) return;
    this.startWaiting(button, () => (pad.capture = null));
    pad.capture = (index) => {
      const binds = this.h.settings().pad;
      const previous = binds[action] ?? DEFAULT_PAD[action] ?? -1;
      for (const other of ACTIONS) if (other !== action && (binds[other] ?? DEFAULT_PAD[other]) === index) binds[other] = previous;
      binds[action] = index;
      this.h.saveSettings();
      this.waiting?.cancel();
    };
  }

  // -------------------------------------------------------------- batotas

  private drawCheats(): void {
    const cheats = this.h.cheats();
    const list = byId('cheats');
    if (cheats.length === 0) {
      const li = document.createElement('li');
      li.className = 'fine';
      li.textContent = t('cheats.none');
      list.replaceChildren(li);
      return;
    }
    list.replaceChildren(
      ...cheats.map((cheat) => {
        const li = document.createElement('li');
        const label = document.createElement('label');
        label.className = 'check';
        const input = document.createElement('input');
        input.type = 'checkbox';
        input.checked = cheat.enabled;
        input.addEventListener('change', () => {
          cheat.enabled = input.checked;
          this.h.setCheats(this.h.cheats());
        });
        const span = document.createElement('span');
        span.textContent = cheat.name;
        label.append(input, span);
        const remove = document.createElement('button');
        remove.type = 'button';
        remove.className = 'btn btn-quiet';
        remove.textContent = t('action.delete');
        remove.addEventListener('click', () => {
          this.h.setCheats(this.h.cheats().filter((c) => c !== cheat));
          this.drawCheats();
        });
        li.append(label, remove);
        return li;
      }),
    );
  }

  private addCheat(): void {
    const name = byId<HTMLInputElement>('cheat-name');
    const code = byId<HTMLTextAreaElement>('cheat-code');
    const lines = code.value.toUpperCase().split(/\r?\n/).map((l) => l.trim().replace(/[:\-+]/g, ' ').replace(/\s+/g, ' ')).filter(Boolean);
    if (lines.length === 0) return;
    const cheat: Cheat = { id: String(Date.now()), name: name.value.trim() || lines[0]!, code: lines.join('\n'), enabled: true };
    if (!this.h.setCheats([...this.h.cheats(), cheat])) return;
    name.value = '';
    code.value = '';
    this.drawCheats();
  }
}
