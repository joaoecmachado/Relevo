/** Comandos (Gamepad API), lidos uma vez por frame, com botões à escolha. */
import type { Action, PadBinds } from './actions';
import { ACTIONS, DEFAULT_PAD } from './actions';

export interface GamepadHandlers {
  down(action: Action): void;
  up(action: Action): void;
  binds(): PadBinds;
  /** Rotação da câmara com o manípulo direito, em unidades por frame. */
  orbit(dx: number, dy: number): void;
}

const STICK_ON = 0.55;
const STICK_DEAD = 0.18;

export class GamepadInput {
  private held = new Set<Action>();
  private pressed = new Set<number>();
  connected = false;
  /** Quando definido, o próximo botão premido é entregue aqui em vez de comandar alguma coisa. */
  capture: ((button: number) => void) | null = null;

  constructor(private readonly handlers: GamepadHandlers) {}

  poll(): void {
    const pads = navigator.getGamepads?.() ?? [];
    let pad: Gamepad | null = null;
    for (const p of pads) {
      if (p && p.connected) {
        pad = p;
        break;
      }
    }
    this.connected = pad !== null;
    if (!pad && this.held.size === 0) return;

    if (pad && this.capture) {
      for (let i = 0; i < pad.buttons.length; i++) {
        const on = pad.buttons[i]!.pressed;
        if (on && !this.pressed.has(i)) {
          const deliver = this.capture;
          this.capture = null;
          this.pressed.add(i);
          deliver(i);
          break;
        }
        if (!on) this.pressed.delete(i);
      }
      return;
    }

    const want = new Set<Action>();
    if (pad) {
      this.pressed.clear();
      for (let i = 0; i < pad.buttons.length; i++) if (pad.buttons[i]!.pressed) this.pressed.add(i);
      const binds = this.handlers.binds();
      for (const action of ACTIONS) {
        const index = binds[action] ?? DEFAULT_PAD[action];
        if (index !== undefined && this.pressed.has(index)) want.add(action);
      }
      const ax = pad.axes[0] ?? 0;
      const ay = pad.axes[1] ?? 0;
      if (ax < -STICK_ON) want.add('left');
      if (ax > STICK_ON) want.add('right');
      if (ay < -STICK_ON) want.add('up');
      if (ay > STICK_ON) want.add('down');
      const rx = pad.axes[2] ?? 0;
      const ry = pad.axes[3] ?? 0;
      if (Math.abs(rx) > STICK_DEAD || Math.abs(ry) > STICK_DEAD) this.handlers.orbit(rx, ry);
    }
    for (const action of want) {
      if (this.held.has(action)) continue;
      this.held.add(action);
      this.handlers.down(action);
    }
    for (const action of [...this.held]) {
      if (want.has(action)) continue;
      this.held.delete(action);
      this.handlers.up(action);
    }
  }
}
