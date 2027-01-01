import { describe, expect, test } from 'vitest';
import { emptySnapshot } from '../src/ppu/snapshot';
import type { Bus } from '../src/voxel/bus';
import { OPENING, openingOf, readDoors } from '../src/voxel/doors';
import type { GameLayout } from '../src/voxel/games';
import { mountModel } from '../src/voxel/mount';

const CAMERA = 0x03000e90;
const game = { cameraOffset: CAMERA } as GameLayout;
/** O mapa do ecrã já rodou: a célula do canto não está no início da memória. */
const bus = { u8: (a: number) => (a === CAMERA + 2 ? 30 : a === CAMERA + 3 ? 6 : 0) } as Bus;
const plain = new Uint16Array(8).fill(5);

function screen(): { s: ReturnType<typeof emptySnapshot>; put: (bg: number, col: number, row: number, entry: number) => void } {
  const s = emptySnapshot();
  const bases = [0, 29, 28, 30];
  for (let bg = 1; bg < 4; bg++) s.io[4 + bg] = (bases[bg]! << 8) | bg;
  return { s, put: (bg, col, row, entry) => (s.vram16[bases[bg]! * 0x400 + ((row + 6) & 31) * 32 + ((col + 30) & 31)] = entry) };
}

describe('portas a abrir', () => {
  test('uma célula que no ecrã usa os tiles das portas e no mapa não', () => {
    const { s, put } = screen();
    // célula 9, 5 da janela, só na camada de baixo; paleta 4
    for (let q = 0; q < 4; q++) put(3, 18 + (q & 1), 10 + (q >> 1), 0x4000 | (1016 + q));
    const doors = readDoors(s, bus, game, 20, 11, () => plain);
    expect(doors).toHaveLength(1);
    expect(doors[0]).toMatchObject({ x: 20 - 7 + 9, y: 11 - 7 + 5 });
    expect(doors[0]!.entries.slice(0, 4)).toEqual([0, 1, 2, 3].map((q) => 0x4000 | (1016 + q)));
    expect(doors[0]!.entries.slice(4)).toEqual(new Array(8).fill(0));
  });
  test('um cenário que use esses tiles, ou o que está fora do mapa, não é uma porta', () => {
    const { s, put } = screen();
    for (let q = 0; q < 4; q++) put(3, 18 + (q & 1), 10 + (q >> 1), 1016 + q);
    expect(readDoors(s, bus, game, 20, 11, () => Uint16Array.from([1016, 1017, 1018, 1019, 0, 0, 0, 0]))).toEqual([]);
    expect(readDoors(s, bus, game, 20, 11, () => null)).toEqual([]);
  });
  test('um ecrã com outra disposição de camadas não se lê', () => {
    const { s, put } = screen();
    put(3, 18, 10, 1016);
    s.io[6] = s.io[6]! | 0x80; // 256 cores
    expect(readDoors(s, bus, game, 20, 11, () => plain)).toEqual([]);
  });
  test('o vão são os píxeis que mudaram, cheios de ponta a ponta em cada linha', () => {
    const cells = [{ x: 4, y: 7, entries: [] }, { x: 4, y: 8, entries: [] }];
    // na célula de baixo mudam as colunas 3 e 10 da última linha; na de cima, a coluna 5 da primeira
    const shown = (c: { y: number }, i: number) => (c.y === 8 ? (i === 15 * 16 + 3 || i === 15 * 16 + 10 ? 9 : 1) : i === 5 ? 9 : 1);
    const hole = openingOf(cells, 4, 8, shown, () => 1);
    const row = (y: number) => Array.from(hole.subarray(y * OPENING, (y + 1) * OPENING)).flatMap((v, x) => (v ? [x] : []));
    expect(row(0)).toEqual([3, 4, 5, 6, 7, 8, 9, 10]);
    expect(row(31)).toEqual([5]);
    expect(hole.reduce((n, v) => n + (v ? 1 : 0), 0)).toBe(9);
  });
});

describe('a montada na água', () => {
  /** Um corpo redondo de 20 por 16 e uma pata solta, na mesma coluna que ele não toca. */
  const turtle = (x: number, y: number) => Math.hypot((x - 15.5) / 10, (y - 14) / 8) <= 1 || (x >= 2 && x < 6 && y >= 24 && y < 28);
  const model = mountModel(turtle)!;
  const corners = Array.from({ length: model.position.length / 3 }, (_, i) => [model.position[i * 3]!, model.position[i * 3 + 1]!, model.position[i * 3 + 2]!] as const);

  test('não há montada sem desenho', () => {
    expect(mountModel(() => false)).toBeNull();
  });
  test('visto a 45 graus, cada píxel do dorso e da frente está onde o jogo o desenhou', () => {
    let seen = 0;
    corners.forEach(([x, y, z], i) => {
      const [nx, ny, nz] = [model.normal[i * 3]!, model.normal[i * 3 + 1]!, model.normal[i * 3 + 2]!];
      if (Math.abs(nx) > Math.max(ny, nz)) return; // os lados não estão desenhados
      expect(model.uv[i * 2]! - 16).toBeCloseTo(x);
      expect(z + 32 - y).toBeCloseTo(model.uv[i * 2 + 1]!);
      seen++;
    });
    expect(seen).toBeGreaterThan(100);
  });
  test('o corpo é alto, a pata é rasa, e nada as liga', () => {
    const heights = (from: number, to: number) => Math.max(...corners.filter(([x]) => x >= from - 16 && x <= to - 16).map(([, y]) => y));
    expect(heights(12, 20)).toBe(model.seat.height);
    expect(heights(2, 5)).toBe(2);
    expect(corners.every(([, y, z]) => y >= 0 && z <= 0)).toBe(true);
  });
  test('o assento fica entre as costas e a frente', () => {
    expect(model.seat.back).toBeLessThan(model.seat.front - 6);
  });
});
