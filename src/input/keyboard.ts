/** Teclado: botões do jogo e atalhos da app, com teclas à escolha. */
import type { Action, KeyBinds } from './actions';
import { ACTIONS, DEFAULT_KEYS } from './actions';

export interface KeyboardHandlers {
  down(action: Action): void;
  up(action: Action): void;
  binds(): KeyBinds;
  /** false quando as teclas não devem chegar ao jogo (diálogo aberto, sem jogo). */
  active(): boolean;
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
  const held = new Map<string, Action>();

  const actionFor = (code: string): Action | null => {
    const binds = handlers.binds();
    for (const action of ACTIONS) if ((binds[action] ?? DEFAULT_KEYS[action]) === code) return action;
    return null;
  };

  window.addEventListener('keydown', (ev) => {
    if (ev.ctrlKey || ev.metaKey || ev.altKey) return;
    if (document.querySelector('dialog[open]') || isTyping(ev.target) || !handlers.active()) return;
    const action = actionFor(ev.code);
    if (!action) return;
    // num botão ou ligação com foco, Enter e Espaço são para esse controlo
    const onControl = ev.target instanceof HTMLButtonElement || ev.target instanceof HTMLAnchorElement;
    if (onControl && (ev.code === 'Enter' || ev.code === 'Space')) return;
    ev.preventDefault();
    if (ev.repeat || held.has(ev.code)) return;
    held.set(ev.code, action);
    handlers.down(action);
  });

  window.addEventListener('keyup', (ev) => {
    const action = held.get(ev.code);
    if (!action) return;
    held.delete(ev.code);
    handlers.up(action);
  });

  // Ao perder o foco não fica nenhuma tecla presa.
  window.addEventListener('blur', () => {
    for (const action of held.values()) handlers.up(action);
    held.clear();
  });
}
