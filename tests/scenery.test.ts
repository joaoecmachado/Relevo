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

/** O terceiro relatório: divisórias, enchimento e peças que se perdiam. */
describe('terceira volta', () => {
  const offices = () => {
    const scene = new Scene(26, 22, true);
    scene.hall(1, 1, 24, 20);
    // três gabinetes: uma parede comprida com braços para norte, e um canto solto
    scene.across(3, 10, 12);
    scene.down(8, 5, 5);
    scene.down(15, 5, 6);
    scene.across(19, 8, 3);
    scene.down(22, 6, 3);
    scene.across(4, 16, 4);
    return scene;
  };

  it('divisórias da cor do chão ficam de pé, todas com a mesma altura', () => {
    const s = offices().study();
    const walls = s.shapes.placements.filter((p) => p.stamp.rise);
    expect(walls.length).toBeGreaterThanOrEqual(3);
    expect(new Set(walls.map((p) => p.stamp.rise))).toEqual(new Set([21]));
    expect(s.shapes.placements.filter((p) => !p.stamp.rise)).toEqual([]);
    expect(Array.from(s.shapes.kind).filter((k) => k === MASS)).toHaveLength(0);
    // a frente, que tem as cores do chão, faz parte da peça
    expect(s.shapes.kind[10 * 26 + 5]).toBe(OBJECT);
    for (const p of walls) expect(buildStamp(p.stamp, s.art, palette).height).toBe(21);
    expect(faults(s)).toEqual([]);
  });

  it('uma secretária encostada a uma divisória não faz das outras divisórias', () => {
    const scene = offices();
    const desk = (x: number, y: number) => {
      scene.paint(scene.over, x * 16, y * 16, 32, 16, (i, j) => (i === 0 || i === 31 || j === 0 || j === 15 || j === 7 ? 14 : j < 7 ? 12 : 9));
      scene.block(x, y, 2, 1);
    };
    desk(9, 7);
    desk(4, 11); // encostada à frente da parede comprida
    desk(12, 14);
    const s = scene.study();
    const loose = s.shapes.placements.find((p) => p.x === 12 && p.y === 14)!;
    expect(loose.stamp.rise).toBeUndefined();
    expect(buildStamp(loose.stamp, s.art, palette).height).toBeLessThan(15);
    expect(faults(s).filter((f) => !f.startsWith('guess'))).toEqual([]);
  });

  it('o que enche o que está fora da sala não é parede, seja de que cor for', () => {
    const s = offices().study();
    expect(s.shapes.walls).toHaveLength(24);
    expect(new Set(s.shapes.walls.map((c) => c.to - c.from))).toEqual(new Set([3]));
  });

  it('um tapete ou uma sombra no chão não se levantam', () => {
    const scene = new Scene(20, 16, true);
    scene.hall(1, 1, 18, 14);
    // sombra ao lado de um armário: as juntas continuam lá, mais escuras
    scene.shelf(5, 8, 3);
    scene.paint(scene.ground, 8 * 16, 8 * 16, 16, 16, (i, j) => (i === 0 || j === 0 ? 4 : 2));
    scene.block(8, 8, 1, 1);
    const s = scene.study();
    expect(s.shapes.placements.every((p) => p.x + p.stamp.w <= 8)).toBe(true);
  });

  it('uma mata cortada pelo limite do mapa são árvores, e nada se perde', () => {
    const scene = new Scene(30, 24);
    scene.wood(0, -2, 6, 9);
    scene.house(12, 9, 5, 5);
    scene.wood(16, -3, 5, 8);
    const s = scene.study();
    let lost = 0;
    for (let i = 0; i < 30 * 24; i++) if (scene.solid[i] && s.shapes.kind[i] === 0) lost++;
    expect(lost).toBe(0);
    const trees = s.shapes.placements.filter((p) => p.stamp.kind === 'round');
    expect(trees.length).toBeGreaterThanOrEqual(6 * 8);
    expect(trees.every((p) => p.stamp.w === 2 && p.stamp.h <= 4)).toBe(true);
    expect(faults(s).filter((f) => f.startsWith('flat'))).toEqual([]);
  });

  it('o pé de uma árvore é dela, mesmo que noutros sítios haja mais árvores por baixo', () => {
    const scene = new Scene(26, 26);
    scene.wood(2, 1, 4, 8);
    // um pé muito mais estreito do que a copa
    const s0 = scene;
    for (const x of [14, 18, 22]) for (const y of [2, 8, 14]) s0.tree(x, y);
    const s = s0.study();
    expect(kinds(s)).toEqual({ 'round 2x3': 4 * 8 + 9 });
  });

  it('três células seguidas a ocupar chão não são um poste', () => {
    const scene = new Scene(16, 14);
    scene.paint(scene.over, 6 * 16, 4 * 16, 14, 48, (i, j) => (i === 0 || i === 13 || j === 0 || j === 47 ? 14 : j < 16 ? 12 : 13));
    scene.block(6, 4, 1, 3);
    const s = scene.study();
    expect(s.shapes.placements).toHaveLength(1);
    expect(buildStamp(s.shapes.placements[0]!.stamp, s.art, palette).height).toBeLessThan(24);
    expect(faults(s)).toEqual(['guess 6,6']); // a altura não se vê em lado nenhum
  });

  it('uma casa não ocupa o caminho ao lado, mesmo que uma copa lhe toque', () => {
    const scene = new Scene(22, 16);
    scene.house(5, 5, 6, 4);
    // folhagem que passa por cima do caminho, encostada à parede
    scene.paint(scene.over, 11 * 16, 5 * 16, 32, 64, (i, j) => ((i + j) % 9 === 0 ? 5 : 6));
    const s = scene.study();
    expect(kinds(s)).toEqual({ 'box 6x4': 1 });
  });
});

/** O quarto relatório: paredes e divisórias feitas das mesmas peças. */
describe('quarta volta', () => {
  const floor = () => {
    const scene = new Scene(26, 22, true);
    scene.hall(1, 1, 24, 20, 2);
    scene.same(1, 1, 24, 2);
    scene.across(4, 9, 8);
    scene.across(15, 9, 7);
    scene.down(12, 6, 4);
    scene.down(8, 12, 5);
    return scene;
  };
  const shape = (s: ReturnType<Scene['study']>) => ({
    walls: s.shapes.walls.map((c) => c.to - c.from),
    rises: [...new Set(s.shapes.placements.map((p) => p.stamp.rise))],
  });

  it('divisórias iguais à parede do fundo não ficam pintadas no chão', () => {
    const s = floor().study();
    expect(shape(s)).toEqual({ walls: new Array(24).fill(2), rises: [21] });
    for (const x of [5, 10, 16, 21]) expect(s.shapes.kind[9 * 26 + x], `coluna ${x}`).toBe(OBJECT);
    expect(faults(s)).toEqual([]);
  });

  it('a parede continua por trás do que lhe está encostado', () => {
    const scene = floor();
    // uma divisória que nasce na parede, e um armário que desce dela três células
    scene.down(6, 1, 7, scene.ground);
    scene.paint(scene.ground, 18 * 16, 2 * 16, 32, 64, (i, j) => (i === 0 || i === 31 || j === 0 || j === 63 || j === 40 ? 14 : j < 40 ? 12 : 9));
    scene.block(18, 2, 2, 4);
    const s = scene.study();
    expect(shape(s).walls).toEqual(new Array(24).fill(2));
    expect(s.shapes.placements.some((p) => p.x <= 6 && p.x + p.stamp.w > 6 && p.y === 7)).toBe(true);
    expect(s.shapes.placements.some((p) => p.x === 18 && p.y === 5)).toBe(true);
    expect(faults(s).filter((f) => !f.startsWith('guess'))).toEqual([]);
  });

  it('a mesma sala tem as divisórias todas da mesma altura', () => {
    const scene = floor();
    // um canto a que só se vê o cimo, e uma peça de uma célula de fundo
    scene.paint(scene.over, 16 * 16, 14 * 16, 48, 16, (_, j) => (j === 0 || j === 15 ? 14 : 13));
    scene.block(16, 14, 3, 1);
    scene.down(19, 13, 4);
    const s = scene.study();
    expect(shape(s).rises.filter(Boolean)).toEqual([21]);
  });

  it('dentro de casa não há terreno, por mais comprida que a peça seja', () => {
    const scene = new Scene(14, 20, true);
    scene.hall(1, 1, 12, 18, 2);
    scene.paint(scene.over, 5 * 16, 6 * 16, 48, 9 * 16, (i, j) => (i === 0 || i === 47 || j === 0 || j === 143 || (j % 23 === 5 && i > 20) ? 14 : (i * 3 + j * 7) % 31 < 9 ? 12 : 9));
    scene.block(5, 6, 3, 9);
    const s = scene.study();
    expect(Array.from(s.shapes.kind).filter((k) => k === MASS)).toHaveLength(0);
    expect(s.shapes.placements.every((p) => buildStamp(p.stamp, s.art, palette).height < 24)).toBe(true);
  });

  it('uma planta em frente a uma parede dessas não perde a copa', () => {
    const scene = floor();
    scene.paint(scene.over, 22 * 16, 2 * 16 + 2, 16, 30, (i, j) => (j > 20 ? (i > 3 && i < 12 ? 8 : 0) : Math.hypot(i - 7.5, (j - 10) * 0.75) < 7.8 ? ((i + j) % 5 === 0 ? 5 : 6) : 0));
    scene.block(22, 3, 1, 1);
    const s = scene.study();
    const plant = s.shapes.placements.find((p) => p.x === 22 && p.y === 3)!;
    expect(plant.stamp.h).toBe(2);
    expect(shape(s).walls).toEqual(new Array(24).fill(2));
  });

  it('o pé de uma árvore com o tronco da cor do caminho ainda é dela', () => {
    const scene = new Scene(24, 22);
    // um caminho da cor do tronco
    scene.paint(scene.ground, 0, 18 * 16, 24 * 16, 32, (i, j) => (((i * 5 + j * 3) % 7) < 3 ? 8 : 15));
    for (const x of [2, 6, 10, 14, 18]) {
      for (const y of [2, 8, 13]) {
        scene.tree(x, y);
        // do pé só ficam as saias dos dois lados: meia célula à esquerda e quase meia à direita
        scene.paint(scene.ground, x * 16, y * 16 + 32, 32, 16, (i, j) => (j < 14 && (i < 8 || (i > 23 && i < 31)) ? ((i + j) % 5 === 0 ? 5 : 6) : j < 14 ? 8 : 1));
      }
    }
    const s = scene.study();
    expect(kinds(s)).toEqual({ 'round 2x3': 15 });
    expect(faults(s)).toEqual([]);
  });

  it('um monte de pedras iguais são pedras, lado a lado ou umas atrás das outras', () => {
    const scene = new Scene(16, 14);
    for (const [x, y] of [[5, 4], [6, 4], [5, 5], [6, 5], [6, 6], [6, 7]] as const) {
      scene.paint(scene.ground, x * 16, y * 16, 16, 16, (i, j) => (Math.hypot((i - 7.5) / 8.6, (j - 7.5) / 8.6) < 1 ? ((i + j) % 4 === 0 ? 11 : 10) : 0));
      scene.block(x, y, 1, 1);
    }
    const s = scene.study();
    expect(kinds(s)).toEqual({ 'round 1x1': 6 });
  });

  it('uma peça de rocha muito larga não é uma bola', () => {
    const scene = new Scene(20, 14);
    scene.paint(scene.over, 4 * 16, 4 * 16, 112, 48, (i, j) => (i + j < 26 || i - j > 85 || (i > 34 && i < 78 && j < 16) ? 0 : (i * 5 + j * 3) % 17 < 4 ? 11 : j > 34 ? 10 : 9));
    scene.block(4, 4, 7, 3);
    const s = scene.study();
    expect(s.shapes.placements.every((p) => p.stamp.kind !== 'round' && buildStamp(p.stamp, s.art, palette).height < 24)).toBe(true);
  });
});
