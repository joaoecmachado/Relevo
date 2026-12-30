/** Botões no ecrã, com vários dedos ao mesmo tempo. */
import type { Button } from '../core/emulator';

export interface TouchHandlers {
  press(button: Button): void;
  release(button: Button): void;
  /** Os botões estão a ser arrumados: não devem comandar o jogo. */
  editing(): boolean;
}

const DIRECTIONS: readonly Button[] = ['up', 'down', 'left', 'right'];

function vibrate(): void {
  try {
    navigator.vibrate?.(8);
  } catch {
    /* sem vibração */
  }
}

export function installTouchPad(pad: HTMLElement, handlers: TouchHandlers): void {
  // Botões simples: um dedo carrega, levantar ou sair solta.
  for (const key of pad.querySelectorAll<HTMLElement>('[data-btn]')) {
    const button = key.dataset.btn as Button;
    const pointers = new Set<number>();
    const down = (ev: PointerEvent) => {
      if (handlers.editing()) return;
      ev.preventDefault();
      key.setPointerCapture(ev.pointerId);
      if (pointers.size === 0) {
        handlers.press(button);
        key.dataset.down = 'true';
        vibrate();
      }
      pointers.add(ev.pointerId);
    };
    const up = (ev: PointerEvent) => {
      if (!pointers.delete(ev.pointerId)) return;
      if (pointers.size === 0) {
        handlers.release(button);
        key.dataset.down = 'false';
      }
    };
    key.addEventListener('pointerdown', down);
    key.addEventListener('pointerup', up);
    key.addEventListener('pointercancel', up);
    key.addEventListener('lostpointercapture', up);
    key.addEventListener('contextmenu', (ev) => ev.preventDefault());
  }

  // Cruzeta: a direção sai da posição do dedo, e pode deslizar entre direções.
  const dpad = pad.querySelector<HTMLElement>('#dpad');
  if (!dpad) return;
  let pointer: number | null = null;
  const held = new Set<Button>();

  const apply = (next: Set<Button>) => {
    for (const dir of DIRECTIONS) {
      const want = next.has(dir);
      if (want && !held.has(dir)) {
        held.add(dir);
        handlers.press(dir);
      } else if (!want && held.has(dir)) {
        held.delete(dir);
        handlers.release(dir);
      }
      dpad.dataset[dir] = want ? 'true' : 'false';
    }
  };

  const fromEvent = (ev: PointerEvent): Set<Button> => {
    const rect = dpad.getBoundingClientRect();
    const x = (ev.clientX - rect.left) / rect.width - 0.5;
    const y = (ev.clientY - rect.top) / rect.height - 0.5;
    const next = new Set<Button>();
    const dead = 0.12;
    if (Math.hypot(x, y) < dead) return next;
    // oito direções: cada eixo conta se passar de um terço do outro
    if (Math.abs(x) > Math.abs(y) * 0.42) next.add(x < 0 ? 'left' : 'right');
    if (Math.abs(y) > Math.abs(x) * 0.42) next.add(y < 0 ? 'up' : 'down');
    return next;
  };

  dpad.addEventListener('pointerdown', (ev) => {
    if (handlers.editing()) return;
    ev.preventDefault();
    if (pointer !== null) return;
    pointer = ev.pointerId;
    dpad.setPointerCapture(ev.pointerId);
    apply(fromEvent(ev));
    vibrate();
  });
  dpad.addEventListener('pointermove', (ev) => {
    if (ev.pointerId === pointer) apply(fromEvent(ev));
  });
  const end = (ev: PointerEvent) => {
    if (ev.pointerId !== pointer) return;
    pointer = null;
    apply(new Set());
  };
  dpad.addEventListener('pointerup', end);
  dpad.addEventListener('pointercancel', end);
  dpad.addEventListener('lostpointercapture', end);
  dpad.addEventListener('contextmenu', (ev) => ev.preventDefault());
}

/**
 * Um botão que se pode usar de duas maneiras: segurar liga enquanto estiver
 * premido; um toque curto deixa ligado até ao toque seguinte (se `latch`).
 */
export function installHoldButton(el: HTMLElement, latch: boolean, set: (on: boolean) => void, blocked: () => boolean): (on: boolean) => void {
  let on = false;
  let startedAt = 0;
  let wasOn = false;
  let pointer: number | null = null;
  const apply = (next: boolean) => {
    if (on === next) return;
    on = next;
    el.dataset.down = next ? 'true' : 'false';
    set(next);
  };
  el.addEventListener('pointerdown', (ev) => {
    if (blocked() || pointer !== null) return;
    ev.preventDefault();
    el.setPointerCapture(ev.pointerId);
    pointer = ev.pointerId;
    startedAt = performance.now();
    wasOn = on;
    apply(true);
    vibrate();
  });
  const end = (ev: PointerEvent) => {
    if (ev.pointerId !== pointer) return;
    pointer = null;
    const short = performance.now() - startedAt < 260;
    apply(latch && short ? !wasOn : false);
  };
  el.addEventListener('pointerup', end);
  el.addEventListener('pointercancel', end);
  el.addEventListener('contextmenu', (ev) => ev.preventDefault());
  // acerta o botão quando o estado muda por outro lado (teclado, comando)
  return (next) => {
    on = next;
    el.dataset.down = next ? 'true' : 'false';
  };
}
