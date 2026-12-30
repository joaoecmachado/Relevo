/** Comandos (Gamepad API), lidos uma vez por frame. */
import type { Button } from '../core/emulator';

export interface GamepadHandlers {
  press(button: Button): void;
  release(button: Button): void;
  toggleView(): void;
  toggleCamera(): void;
  togglePause(): void;
  /** Rotação da câmara com o manípulo direito, em unidades por frame. */
  orbit(dx: number, dy: number): void;
}

// Disposição "standard": o botão da direita é o A da consola e o de baixo o B.
const MAP: readonly (readonly [number, Button])[] = [
  [1, 'a'],
  [0, 'b'],
  [4, 'l'],
  [5, 'r'],
  [6, 'l'],
  [7, 'r'],
  [8, 'select'],
  [9, 'start'],
  [12, 'up'],
  [13, 'down'],
  [14, 'left'],
  [15, 'right'],
];
const BUTTON_VIEW = 3;
const BUTTON_CAMERA = 2;
const BUTTON_PAUSE = 16;
const STICK_ON = 0.55;
const STICK_DEAD = 0.18;

export class GamepadInput {
  private held = new Set<Button>();
  private viewDown = false;
  private cameraDown = false;
  private pauseDown = false;
  connected = false;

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
    const want = new Set<Button>();
    if (pad) {
      for (const [index, button] of MAP) {
        if (pad.buttons[index]?.pressed) want.add(button);
      }
      const ax = pad.axes[0] ?? 0;
      const ay = pad.axes[1] ?? 0;
      if (ax < -STICK_ON) want.add('left');
      if (ax > STICK_ON) want.add('right');
      if (ay < -STICK_ON) want.add('up');
      if (ay > STICK_ON) want.add('down');

      const view = pad.buttons[BUTTON_VIEW]?.pressed ?? false;
      if (view && !this.viewDown) this.handlers.toggleView();
      this.viewDown = view;
      const camera = pad.buttons[BUTTON_CAMERA]?.pressed ?? false;
      if (camera && !this.cameraDown) this.handlers.toggleCamera();
      this.cameraDown = camera;
      const pause = pad.buttons[BUTTON_PAUSE]?.pressed ?? false;
      if (pause && !this.pauseDown) this.handlers.togglePause();
      this.pauseDown = pause;

      const rx = pad.axes[2] ?? 0;
      const ry = pad.axes[3] ?? 0;
      if (Math.abs(rx) > STICK_DEAD || Math.abs(ry) > STICK_DEAD) this.handlers.orbit(rx, ry);
    }
    for (const b of want) {
      if (!this.held.has(b)) {
        this.held.add(b);
        this.handlers.press(b);
      }
    }
    for (const b of [...this.held]) {
      if (!want.has(b)) {
        this.held.delete(b);
        this.handlers.release(b);
      }
    }
  }
}
