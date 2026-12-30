/** As situações que a verificação de um jogo inteiro mostrou, repetidas em pequeno com desenhos próprios. */
import { describe, expect, it } from 'vitest';
import { inspect } from '../src/voxel/check';
import { buildStamp } from '../src/voxel/geometry';
import { MASS, OBJECT } from '../src/voxel/shapes';
import { palette, Scene } from './scene';

const kinds = (s: ReturnType<Scene['study']>) => {
  const out: Record<string, number> = {};
  for (const p of s.shapes.placements) out[`${p.stamp.kind} ${p.stamp.w}x${p.stamp.h}`] = (out[`${p.stamp.kind} ${p.stamp.w}x${p.stamp.h}`] ?? 0) + 1;
  return out;
};
const faults = (s: ReturnType<Scene['study']>) => inspect(s.region, s.shapes, s.art, palette).findings.map((f) => `${f.fault} ${f.x},${f.y}`);

describe('florestas', () => {
  it('uma mata cujas árvores mudam de desenho com as vizinhas são árvores iguais', () => {
    const scene = new Scene(24, 20);
    scene.wood(3, 3, 5, 4);
    scene.tree(16, 8);
    scene.tree(19, 12);
    const s = scene.study();
    expect(kinds(s)).toEqual({ 'round 2x3': 22 });
    // o desenho escolhido é o que não tem folhas das vizinhas
    expect(new Set(s.shapes.placements.map((p) => p.stamp)).size).toBeLessThanOrEqual(4);
    expect(faults(s)).toEqual([]);
  });

  it('uma mata fechada com colisão zero fica de pé, e o caminho continua livre', () => {
    const scene = new Scene(30, 22);
    scene.wood(20, 1, 5, 9, 0); // ninguém lá chega: o mapa não a marca como sólida
    scene.wood(18, 1, 1, 9);
    scene.wood(2, 2, 3, 2);
    const s = scene.study();
    expect(Object.keys(kinds(s))).toEqual(['round 2x3']);
    expect(kinds(s)['round 2x3']).toBe(5 * 9 + 9 + 6);
    expect(faults(s)).toEqual([]);
    expect(s.shapes.kind[15 * 30 + 10]).toBe(0);
    expect(s.region.cells[15 * 30 + 10]! & 0xc00).toBe(0);
  });

  it('por baixo da ponta de uma árvore continua a passar-se', () => {
    const scene = new Scene(20, 14);
    scene.wood(3, 4, 5, 3);
    const s = scene.study();
    // a fila das pontas é chão livre, e nada se fecha à volta
    for (let x = 0; x < 20; x++) expect(s.region.cells[4 * 20 + x]! & 0xc00).toBe(0);
    expect(s.region.cells.filter((c) => c & 0xc00).length).toBe(scene.solid.reduce((a, b) => a + b, 0));
  });

  it('uma mata cortada a meio por outra coisa ainda são árvores', () => {
    const scene = new Scene(24, 20);
    scene.wood(3, 2, 4, 3);
    // o fundo da última fila fica escondido atrás de um muro
    scene.paint(scene.ground, 3 * 16, 8 * 16, 8 * 16, 16, () => 13);
    scene.paint(scene.over, 3 * 16, 8 * 16, 8 * 16, 16, () => 13);
    scene.tree(14, 6);
    const s = scene.study();
    const trees = s.shapes.placements.filter((p) => p.stamp.w === 2 && p.stamp.kind === 'round');
    expect(trees.length).toBeGreaterThanOrEqual(9);
    expect(s.shapes.placements.every((p) => buildStamp(p.stamp, s.art, palette).height < 60)).toBe(true);
  });
});

describe('rocha', () => {
  it('uma casa encostada a uma montanha é só a casa', () => {
    const scene = new Scene(34, 28);
    scene.rock(4, 2, 24, 14);
    scene.house(12, 14, 5, 5);
    const s = scene.study();
    const houses = s.shapes.placements.filter((p) => p.stamp.kind === 'box');
    expect(houses).toHaveLength(1);
    expect(houses[0]!.stamp).toMatchObject({ w: 5, h: 5 });
    expect(s.shapes.kind[5 * 34 + 20]).toBe(MASS);
    expect(s.shapes.placements).toHaveLength(1);
  });

  it('a entrada de uma gruta não faz da montanha uma casa', () => {
    const scene = new Scene(34, 28);
    scene.rock(4, 2, 24, 16);
    scene.paint(scene.ground, 12 * 16, 17 * 16, 16, 16, (i, j) => (i > 1 && i < 14 && j > 2 ? 14 : 11));
    scene.behavior[17 * 34 + 12] = 0x60;
    const s = scene.study();
    expect(s.shapes.placements).toEqual([]);
    expect(s.shapes.kind[17 * 34 + 12]).toBe(MASS);
  });

  it('um patamar dentro de uma gruta é relevo', () => {
    const scene = new Scene(20, 16, false, true);
    scene.rock(4, 4, 5, 3);
    scene.rock(12, 8, 3, 4);
    const s = scene.study();
    expect(s.shapes.placements).toEqual([]);
    expect(s.shapes.kind[5 * 20 + 6]).toBe(MASS);
  });

  it('as peças de uma fachada não se trocam umas pelas outras', () => {
    const scene = new Scene(20, 14);
    scene.house(3, 4, 6, 4);
    // a mesma parede com e sem uma ombreira que deixa ver o chão
    scene.paint(scene.ground, 4 * 16, 6 * 16 + 2, 3, 28, () => 1);
    const s = scene.study();
    expect(kinds(s)).toEqual({ 'box 6x4': 1 });
    const [house] = s.shapes.placements;
    const drawn = Array.from({ length: 24 }, (_, k) => s.region.cells[(4 + Math.floor(k / 6)) * 20 + 3 + (k % 6)]! & 0x3ff);
    expect([...house!.stamp.ids]).toEqual(drawn);
  });

  it('uma casa grande com o telhado todo igual continua a ser uma casa', () => {
    const scene = new Scene(34, 24);
    scene.house(8, 6, 14, 7);
    const s = scene.study();
    expect(kinds(s)).toEqual({ 'box 14x7': 1 });
  });
});

describe('dentro de casa', () => {
  it('uma divisória a correr para norte é um muro baixo, não uma torre', () => {
    const scene = new Scene(16, 20, true);
    scene.paint(scene.over, 6 * 16, 3 * 16, 8, 12 * 16, (i, j) => (j > 12 * 16 - 15 ? 10 : i === 0 || i === 7 || j === 0 ? 14 : 13));
    scene.block(6, 3, 1, 12);
    const s = scene.study();
    expect(s.shapes.placements).toHaveLength(1);
    const { height } = buildStamp(s.shapes.placements[0]!.stamp, s.art, palette);
    expect(height).toBeGreaterThan(9);
    expect(height).toBeLessThan(23);
    expect(faults(s)).toEqual([]);
  });

  it('uma máquina em L não ocupa o canto por onde se anda', () => {
    const scene = new Scene(12, 12, true);
    // braço esquerdo de duas células, direito de uma; o canto vazio é passagem
    scene.paint(scene.over, 4 * 16, 4 * 16, 16, 40, (i, j) => (i === 0 || j === 0 || j === 39 || j === 26 ? 14 : j < 26 ? 13 : 10));
    scene.paint(scene.over, 5 * 16, 5 * 16 + 4, 32, 20, (i, j) => (i === 31 || j === 0 || j === 19 || j === 8 ? 14 : j < 8 ? 13 : 10));
    scene.block(4, 4, 1, 3);
    scene.block(5, 6, 2, 1);
    const s = scene.study();
    expect(s.shapes.placements.length).toBeGreaterThan(0);
    expect(faults(s)).toEqual([]);
  });

  it('um risco que sobra do desenho do lado não se levanta', () => {
    const scene = new Scene(12, 12, true);
    scene.paint(scene.over, 5 * 16 + 15, 5 * 16, 1, 12, () => 14);
    scene.block(5, 5, 1, 1);
    const s = scene.study();
    expect(s.shapes.placements).toEqual([]);
    expect(s.shapes.kind[5 * 12 + 5]).not.toBe(OBJECT);
  });

  it('uma estante desenhada na parede e outra igual solta na sala são as duas móveis', () => {
    const scene = new Scene(14, 14, true);
    // a parede não deixa ver chão no rodapé, e o jogo não diz o que lá está
    scene.paint(scene.ground, 0, 0, 14 * 16, 48, (_, j) => (j < 3 ? 14 : j > 41 ? 8 : 15));
    scene.block(0, 0, 14, 3);
    const shelf = (x: number, y: number) => scene.paint(scene.ground, x * 16, y * 16, 32, 32, (i, j) => (i === 0 || i === 31 || j === 0 || j === 31 || j === 11 ? 14 : j < 11 ? 13 : (i >> 2) % 3 === 0 ? 12 : (i >> 2) % 3 === 1 ? 7 : 10));
    shelf(9, 1);
    shelf(3, 7);
    scene.block(3, 7, 2, 2);
    const s = scene.study();
    const pieces = s.shapes.placements.filter((p) => p.stamp.kind === 'furniture').map((p) => [p.x, p.y]);
    expect(pieces).toContainEqual([3, 8]);
    expect(pieces).toContainEqual([9, 2]);
    expect(s.shapes.inset).toBeGreaterThan(0);
  });
});

/** O segundo relatório: o que ainda falhava depois das primeiras regras. */
describe('segunda volta', () => {
  it('o vazio preto à volta de uma sala não se cola aos móveis', () => {
    const scene = new Scene(17, 14, true);
    scene.room(2, 1, 13, 12);
    scene.shelf(2, 8, 4);
    scene.shelf(11, 8, 4);
    const s = scene.study();
    expect(Array.from(s.shapes.kind).filter((k) => k === MASS)).toHaveLength(0);
    const shelves = s.shapes.placements.filter((p) => p.y === 8);
    expect(shelves.reduce((n, p) => n + p.stamp.w, 0)).toBe(8);
    expect(shelves.every((p) => p.stamp.kind === 'furniture')).toBe(true);
    expect(s.shapes.walls).toHaveLength(13);
    expect(faults(s)).toEqual([]);
    // e se voltasse a acontecer, a verificação dizia
    s.shapes.kind[8 * 17 + 3] = MASS;
    expect(faults(s)).toContain('lump 3,8');
  });

  it('um patamar por onde se anda é relevo, com o rebordo em rampa', () => {
    for (const underground of [true, false]) {
      const scene = new Scene(24, 18, false, underground);
      scene.plateau(4, 4, 6, 6);
      scene.plateau(14, 8, 4, 5);
      const s = scene.study();
      expect(s.shapes.placements).toEqual([]);
      expect(s.shapes.kind[6 * 24 + 4]).toBe(MASS); // rebordo esquerdo
      const height = (x: number, y: number) => s.shapes.heights[(y * 4 + 1) * 24 * 4 + x * 4 + 1]!;
      expect(height(6, 6)).toBeGreaterThan(height(2, 6) + 8);
    }
  });

  it('uma só fila de árvores com colisão zero também é mata', () => {
    const scene = new Scene(26, 14);
    scene.wood(2, 1, 5, 1, 0);
    scene.wood(14, 6, 5, 2);
    const s = scene.study();
    expect(kinds(s)).toEqual({ 'round 2x3': 15 });
    expect(faults(s)).toEqual([]);
  });

  it.each([['com porta', 0x69], ['sem porta que se conheça', 0]])('árvores encostadas a uma casa %s são árvores, e a casa é a casa', (_, door) => {
    const scene = new Scene(30, 24);
    scene.house(12, 9, 6, 5);
    // a mata desce por trás do telhado e por um dos lados
    scene.wood(10, 1, 5, 4);
    scene.wood(18, 7, 2, 3);
    scene.house(12, 9, 6, 5);
    scene.paint(scene.over, 12 * 16, 9 * 16, 96, 80, () => 0);
    for (let i = 9 * 16; i < 14 * 16; i++) scene.over.fill(0, i * 30 * 16 + 12 * 16, i * 30 * 16 + 18 * 16);
    scene.tree(3, 16);
    scene.behavior[13 * 30 + 15] = door;
    const s = scene.study();
    const houses = s.shapes.placements.filter((p) => p.stamp.kind === 'box');
    expect(houses).toHaveLength(1);
    expect(houses[0]!.stamp.w).toBe(6);
    expect(houses[0]!.stamp.h).toBeLessThanOrEqual(6);
    expect(s.shapes.placements.filter((p) => p.stamp.kind === 'round' && p.stamp.w === 2).length).toBeGreaterThanOrEqual(20);
    expect(s.shapes.placements.every((p) => p.stamp.kind === 'box' || buildStamp(p.stamp, s.art, palette).height < 50)).toBe(true);
  });

  it('pedras iguais umas atrás das outras são pedras, e não uma coluna', () => {
    const scene = new Scene(14, 12, false, true);
    const boulder = (x: number, y: number) => {
      scene.paint(scene.ground, x * 16, y * 16, 16, 16, (i, j) => (Math.hypot((i - 7.5) / 8, (j - 7.5) / 8.4) < 1 ? ((i + j) % 4 === 0 ? 11 : 10) : 0));
      scene.block(x, y, 1, 1);
    };
    for (let y = 3; y < 9; y++) boulder(5, y);
    const s = scene.study();
    expect(kinds(s)).toEqual({ 'round 1x1': 6 });
  });
});
