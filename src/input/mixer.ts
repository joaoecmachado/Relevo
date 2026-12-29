/**
 * Junta teclado, toque e comando: um botão do jogo está premido enquanto
 * alguma das origens o tiver premido.
 */
import type { Button } from '../core/emulator';

export type InputSource = 'keyboard' | 'touch' | 'gamepad' | 'script';

export class InputMixer {
  private readonly held = new Map<InputSource, Set<Button>>();

  constructor(private readonly sink: { press(b: Button): void; release(b: Button): void }) {}

  private isDown(button: Button): boolean {
    for (const set of this.held.values()) if (set.has(button)) return true;
    return false;
  }

  set(source: InputSource, button: Button, down: boolean): void {
    let set = this.held.get(source);
    if (!set) {
      set = new Set();
      this.held.set(source, set);
    }
    const before = this.isDown(button);
    if (down) set.add(button);
    else set.delete(button);
    const after = this.isDown(button);
    if (after && !before) this.sink.press(button);
    else if (!after && before) this.sink.release(button);
  }

  releaseAll(): void {
    for (const [source, set] of this.held) {
      for (const button of [...set]) this.set(source, button, false);
    }
  }
}
