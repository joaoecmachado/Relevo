/** Tudo o que se pode comandar por tecla ou por comando, e as escolhas de origem. */
import type { Button } from '../core/emulator';
import { BUTTONS } from '../core/emulator';

export type AppAction = 'fast' | 'rewind' | 'save' | 'load' | 'view' | 'camera' | 'pause' | 'mute' | 'menu' | 'fullscreen' | 'editor';
export type Action = Button | AppAction;

export const APP_ACTIONS: readonly AppAction[] = ['fast', 'rewind', 'save', 'load', 'view', 'camera', 'pause', 'mute', 'menu', 'fullscreen', 'editor'];
export const ACTIONS: readonly Action[] = [...BUTTONS, ...APP_ACTIONS];

export const isButton = (action: Action): action is Button => (BUTTONS as readonly string[]).includes(action);

export type KeyBinds = Partial<Record<Action, string>>;
/** Índices dos botões na disposição "standard" da Gamepad API. */
export type PadBinds = Partial<Record<Action, number>>;

export const DEFAULT_KEYS: Readonly<Record<Action, string>> = {
  up: 'ArrowUp', down: 'ArrowDown', left: 'ArrowLeft', right: 'ArrowRight',
  a: 'KeyX', b: 'KeyZ', l: 'KeyA', r: 'KeyS', start: 'Enter', select: 'Backspace',
  fast: 'Space', rewind: 'KeyR', save: 'F2', load: 'F4', view: 'KeyV', camera: 'KeyC', pause: 'KeyP', mute: 'KeyM', menu: 'Escape', fullscreen: 'KeyF', editor: 'KeyE',
};

// O botão da direita é o A da consola e o de baixo o B, como no aparelho.
export const DEFAULT_PAD: Readonly<PadBinds> = {
  a: 1, b: 0, l: 4, r: 5, select: 8, start: 9, up: 12, down: 13, left: 14, right: 15,
  camera: 2, view: 3, rewind: 6, fast: 7, pause: 16, menu: 11,
};

const KEY_NAMES: Readonly<Record<string, string>> = {
  ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→', Space: 'Space', Escape: 'Esc', Backspace: 'Backspace', Enter: 'Enter',
  ShiftLeft: 'Shift', ShiftRight: 'Shift →', ControlLeft: 'Ctrl', ControlRight: 'Ctrl →', AltLeft: 'Alt', AltRight: 'Alt →',
};

export function keyName(code: string | undefined): string {
  if (!code) return '';
  return KEY_NAMES[code] ?? code.replace(/^Key|^Digit/, '').replace(/^Numpad/, 'Num ');
}
