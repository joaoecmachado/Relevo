/** Teclado: botões do jogo e atalhos da app. */
import type { Button } from '../core/emulator';

const GAME_KEYS: Readonly<Record<string, Button>> = {
  ArrowUp: 'up',
  ArrowDown: 'down',
  ArrowLeft: 'left',
  ArrowRight: 'right',
  KeyX: 'a',
  KeyZ: 'b',
  KeyA: 'l',
  KeyS: 'r',
  Enter: 'start',
  Backspace: 'select',
  ShiftRight: 'select',
};

export interface KeyboardHandlers {
  press(button: Button): void;
  release(button: Button): void;
  toggleView(): void;
  toggleCamera(): void;
  togglePause(): void;
  toggleEditor(): void;
  fastForward(on: boolean): void;
  /** false quando as teclas não devem chegar ao jogo (diálogo aberto, sem jogo). */
  gameActive(): boolean;
}

function isTyping(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  const tag = target.tagName;
  if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (tag === 'INPUT') {
    const type = (target as HTMLInputElement).type;
    return type !== 'checkbox' && type !== 'button' && type !== 'file';
  }
  return false;
}

export function installKeyboard(handlers: KeyboardHandlers): void {
  const down = new Set<string>();

  window.addEventListener('keydown', (ev) => {
    if (ev.ctrlKey || ev.metaKey || ev.altKey) return;
    if (document.querySelector('dialog[open]')) return;
    if (isTyping(ev.target)) return;
    const active = handlers.gameActive();

    // V de "vista". O Tab fica para o que sempre fez: mudar o foco entre controlos.
    if (ev.code === 'KeyV' && active) {
      if (!ev.repeat) handlers.toggleView();
      return;
    }
    if (ev.code === 'KeyC' && active) {
      if (!ev.repeat) handlers.toggleCamera();
      return;
    }
    if (ev.code === 'KeyP' && active) {
      if (!ev.repeat) handlers.togglePause();
      return;
    }
    if (ev.code === 'KeyE' && active) {
      if (!ev.repeat) handlers.toggleEditor();
      return;
    }
    if (ev.code === 'Space' && active) {
      // num botão com foco, o espaço é para o botão
      if (ev.target instanceof HTMLButtonElement) return;
      ev.preventDefault();
      if (!ev.repeat) handlers.fastForward(true);
      down.add(ev.code);
      return;
    }
    const button = GAME_KEYS[ev.code];
    if (button && active) {
      // Enter num botão ou ligação com foco ativa esse controlo, não o Start do jogo
      if (ev.code === 'Enter' && (ev.target instanceof HTMLButtonElement || ev.target instanceof HTMLAnchorElement)) return;
      ev.preventDefault();
      if (!ev.repeat) {
        down.add(ev.code);
        handlers.press(button);
      }
    }
  });

  window.addEventListener('keyup', (ev) => {
    if (!down.delete(ev.code)) return;
    if (ev.code === 'Space') {
      handlers.fastForward(false);
      return;
    }
    const button = GAME_KEYS[ev.code];
    if (button) handlers.release(button);
  });

  // Ao perder o foco não fica nenhuma tecla presa.
  window.addEventListener('blur', () => {
    for (const code of down) {
      if (code === 'Space') handlers.fastForward(false);
      const button = GAME_KEYS[code];
      if (button) handlers.release(button);
    }
    down.clear();
  });
}
