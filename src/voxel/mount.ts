/**
 * A montada que leva a personagem pela água. O jogo desenha-a visto a 45
 * graus, como tudo o resto, mas é um sprite: de pé, ficava uma placa espetada
 * na água. Aqui lê-se coluna a coluna, como os móveis: as linhas de baixo são a
 * frente e as outras o dorso, deitado.
 */
import { UP } from './geometry';
import type { V3 } from './geometry';

export const MOUNT_SIZE = 32;
/** Altura do dorso acima da água, em píxeis. */
const HEIGHT = 8;

export interface MountModel {
  /** x a contar do centro, y da água, z da última linha da imagem para cima (negativo). */
  position: Float32Array;
  /** Píxel da imagem. */
  uv: Float32Array;
  normal: Float32Array;
  index: Uint16Array;
  /** Medidas na coluna do meio, na mesma escala: altura, e onde o dorso acaba atrás e à frente. */
  seat: { height: number; back: number; front: number };
}

/** Um troço de píxeis seguidos de uma coluna: linhas `top` a `foot`. */
interface Run { top: number; foot: number; height: number }

/** `opaque(x, y)`: há píxel nesse ponto da imagem, já com as inversões aplicadas. */
export function mountModel(opaque: (x: number, y: number) => boolean): MountModel | null {
  const columns: Run[][] = [];
  for (let x = 0; x < MOUNT_SIZE; x++) {
    const runs: Run[] = [];
    for (let y = 0; y < MOUNT_SIZE; ) {
      if (!opaque(x, y)) {
        y++;
        continue;
      }
      const top = y;
      while (y < MOUNT_SIZE && opaque(x, y)) y++;
      if (y - top >= 2) runs.push({ top, foot: y, height: Math.max(1, Math.min(HEIGHT, Math.round((y - top) * 0.45))) });
    }
    columns.push(runs);
  }
  const longest = (runs: Run[] | undefined) => runs?.reduce<Run | null>((a, b) => (a && a.foot - a.top >= b.foot - b.top ? a : b), null);
  const middle = longest(columns[MOUNT_SIZE / 2]) ?? longest(columns[MOUNT_SIZE / 2 - 1]);
  if (!middle) return null;
  /** Altura de uma coluna na linha de chão z. */
  const heightAt = (x: number, z: number) => {
    let most = 0;
    for (const r of columns[x] ?? []) if (z >= r.top + r.height && z < r.foot) most = Math.max(most, r.height);
    return most;
  };

  const position: number[] = [];
  const uv: number[] = [];
  const normal: number[] = [];
  const index: number[] = [];
  const half = MOUNT_SIZE / 2;
  /** Quatro cantos (x, y, linha de chão) com o píxel de cada um. */
  const quad = (p: [V3, V3, V3, V3], t: [number, number][], n: V3) => {
    const at = position.length / 3;
    const l = Math.hypot(...n);
    for (let i = 0; i < 4; i++) {
      position.push(p[i]![0] - half, p[i]![1], p[i]![2] - MOUNT_SIZE);
      uv.push(...t[i]!);
      normal.push(n[0] / l, n[1] / l, n[2] / l);
    }
    index.push(at, at + 1, at + 2, at, at + 2, at + 3);
  };
  columns.forEach((runs, x) => {
    // a luz arredonda o dorso, que na geometria é plano
    const side = (x + 0.5 - half) / half;
    for (const { top, foot, height: h } of runs) {
      const split = foot - h;
      const back = top + h;
      quad([[x, h, foot], [x, 0, foot], [x + 1, 0, foot], [x + 1, h, foot]], [[x, split], [x, foot], [x + 1, foot], [x + 1, split]], [side * 0.7, 0.45, 1]);
      quad([[x, h, back], [x, h, foot], [x + 1, h, foot], [x + 1, h, back]], [[x, top], [x, split], [x + 1, split], [x + 1, top]], [side * 0.6, UP[1], 0.15]);
      // lados, onde a coluna vizinha é mais baixa ou não há
      for (const dir of [-1, 1] as const) {
        for (let z = back; z < foot; ) {
          const low = heightAt(x + dir, z);
          let end = z + 1;
          while (end < foot && heightAt(x + dir, end) === low) end++;
          if (low < h) {
            const edge = dir < 0 ? x : x + 1;
            const [a, b] = dir < 0 ? [z, end] : [end, z];
            const row = (v: number) => Math.min(split - 0.5, Math.max(top + 0.5, v - h));
            const u = x + 0.5;
            quad([[edge, h, a], [edge, low, a], [edge, low, b], [edge, h, b]], [[u, row(a)], [u, row(a)], [u, row(b)], [u, row(b)]], [dir, 0.35, 0.2]);
          }
          z = end;
        }
      }
    }
  });
  return {
    position: Float32Array.from(position),
    uv: Float32Array.from(uv),
    normal: Float32Array.from(normal),
    index: Uint16Array.from(index),
    seat: { height: middle.height, back: middle.top + middle.height - MOUNT_SIZE, front: middle.foot - MOUNT_SIZE },
  };
}
