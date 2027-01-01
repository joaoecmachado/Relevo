/**
 * Portas a abrir. O jogo desenha a animação só no ecrã: escreve os quadros nos
 * últimos tiles da memória de vídeo e aponta para eles as células da porta, sem
 * tocar no mapa. Por isso comparam-se as duas coisas: uma célula que no ecrã
 * usa esses tiles e no mapa não, é uma porta a abrir ou a fechar.
 */
import type { VideoSnapshot } from '../ppu/snapshot';
import { CELL } from './art';
import type { Bus } from './bus';
import type { GameLayout } from './games';
import { MAP_OFFSET } from './maps';

/** Os tiles de trabalho das portas: os últimos 8, ou 16 nas de duas folhas. */
const FIRST_DOOR_TILE = 1024 - 16;

export interface DoorCell {
  /** Célula do mapa. */
  x: number;
  y: number;
  /** Entradas de tilemap que lá estão agora: três camadas, da de baixo para a de cima, quatro quadrantes. */
  entries: number[];
}

/** Um cenário que use esses tiles como outros quaisquer não é uma porta. */
function usesDoorTiles(entries: ArrayLike<number>): boolean {
  for (let i = 0; i < entries.length; i++) if ((entries[i]! & 0x3ff) >= FIRST_DOOR_TILE) return true;
  return false;
}

/**
 * As células do ecrã com uma porta em movimento. `closed` dá as entradas que o
 * mapa diz que lá deviam estar, ou null fora dele.
 */
export function readDoors(s: Pick<VideoSnapshot, 'io' | 'vram16'>, bus: Bus, game: GameLayout, playerX: number, playerY: number, closed: (x: number, y: number) => ArrayLike<number> | null): DoorCell[] {
  const layers: number[] = [];
  for (let bg = 3; bg >= 1; bg--) {
    const control = s.io[4 + bg]!;
    // 32x32 entradas de 16 cores, com os tiles do mapa
    if (control & 0xc08c) return [];
    layers.push(((control >> 8) & 31) * 0x400);
  }
  const tileX = bus.u8(game.cameraOffset + 2);
  const tileY = bus.u8(game.cameraOffset + 3);
  let found: Map<number, DoorCell> | null = null;
  for (const base of layers) {
    for (let i = 0; i < 0x400; i++) {
      if ((s.vram16[base + i]! & 0x3ff) < FIRST_DOOR_TILE) continue;
      const col = ((i & 31) - tileX) & 31;
      const row = ((i >> 5) - tileY) & 31;
      const key = (row >> 1) * 16 + (col >> 1);
      if (found?.has(key)) continue;
      const x = (col >> 1) + playerX - MAP_OFFSET;
      const y = (row >> 1) + playerY - MAP_OFFSET;
      const expected = closed(x, y);
      if (!expected || usesDoorTiles(expected)) continue;
      const entries: number[] = [];
      const left = (tileX + (col & 30)) & 31;
      const top = (tileY + (row & 30)) & 31;
      for (const layer of layers) for (let q = 0; q < 4; q++) entries.push(s.vram16[layer + ((top + (q >> 1)) & 31) * 32 + ((left + (q & 1)) & 31)]!);
      (found ??= new Map()).set(key, { x, y, entries });
    }
  }
  return found ? [...found.values()].sort((a, b) => a.y - b.y || a.x - b.x) : [];
}

/** Lado, em píxeis, do recorte do vão (três células). */
export const OPENING = 48;

/**
 * O vão de uma porta: os píxeis em que o que está no ecrã difere da porta
 * fechada. Cada linha enche-se de ponta a ponta, porque o contorno e a folha
 * encostada podem ter por acaso a mesma cor. Devolve OPENING x OPENING, com a
 * linha 0 em baixo e a célula (x0, y1) no canto.
 */
export function openingOf(cells: DoorCell[], x0: number, y1: number, color: (cell: DoorCell, i: number) => number, closed: (cell: DoorCell, i: number) => number): Uint8Array {
  const out = new Uint8Array(OPENING * OPENING);
  for (const cell of cells) {
    const left = (cell.x - x0) * CELL;
    const bottom = (y1 - cell.y) * CELL;
    if (left < 0 || bottom < 0 || left + CELL > OPENING || bottom + CELL > OPENING) continue;
    for (let i = 0; i < CELL * CELL; i++) {
      if (color(cell, i) !== closed(cell, i)) out[(bottom + CELL - 1 - (i >> 4)) * OPENING + left + (i & 15)] = 255;
    }
  }
  for (let y = 0; y < OPENING; y++) {
    const row = out.subarray(y * OPENING, (y + 1) * OPENING);
    const a = row.indexOf(255);
    if (a >= 0) row.fill(255, a, row.lastIndexOf(255) + 1);
  }
  return out;
}
