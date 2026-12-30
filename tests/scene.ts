/**
 * Bancada: um mapa desenhado aqui mesmo, píxel a píxel, e cortado em metatiles
 * como os dos jogos. Serve para repetir em pequeno as situações que a
 * verificação encontra em jogos que não se podem ter no repositório.
 */
import { MetatileArt } from '../src/voxel/art';
import type { PaddedRegion } from '../src/voxel/region';
import { analyze } from '../src/voxel/shapes';
import type { MetatileTable } from '../src/voxel/tileset';

/** Paleta: 1-3 relva, 4 sombra na relva, 5-8 folhas e tronco, 9-11 rocha, 12-15 casa e madeira. */
const RGB: [number, number, number][] = [
  [0, 0, 0], [12, 24, 13], [10, 21, 11], [15, 26, 16], [7, 15, 8], [4, 10, 6], [6, 16, 9], [12, 22, 9], [12, 8, 5],
  [22, 18, 14], [16, 12, 10], [10, 7, 6], [26, 10, 8], [29, 28, 24], [3, 3, 4], [18, 14, 8],
];
export const palette = new Uint16Array(256);
RGB.forEach(([r, g, b], i) => (palette[i] = r | (g << 5) | (b << 10)));

export class Scene {
  readonly ground: Uint8Array;
  readonly over: Uint8Array;
  readonly solid: Uint8Array;
  readonly behavior: Uint8Array;
  /** Elevação de cada célula, como o jogo a guarda. */
  readonly level: Uint8Array;
  constructor(readonly w: number, readonly h: number, readonly indoor = false, readonly underground = false) {
    this.ground = new Uint8Array(w * h * 256);
    this.over = new Uint8Array(w * h * 256);
    this.solid = new Uint8Array(w * h);
    this.behavior = new Uint8Array(w * h);
    this.level = new Uint8Array(w * h).fill(3);
    this.paint(this.ground, 0, 0, w * 16, h * 16, (x, y) => (((x % 16) * 5 + (y % 16) * 3) % 23 === 0 ? 3 : ((x % 16) + (y % 16) * 7) % 29 === 0 ? 2 : 1));
  }
  paint(layer: Uint8Array, x0: number, y0: number, w: number, h: number, at: (x: number, y: number) => number): void {
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const c = at(x, y);
        const px = x0 + x;
        const py = y0 + y;
        if (c && px >= 0 && py >= 0 && px < this.w * 16 && py < this.h * 16) layer[py * this.w * 16 + px] = c;
      }
    }
  }
  block(x: number, y: number, w: number, h: number, solid = 1): void {
    for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) if (x + i >= 0 && y + j >= 0 && x + i < this.w && y + j < this.h) this.solid[(y + j) * this.w + x + i] = solid;
  }

  study() {
    const tiles: number[][] = [new Array<number>(64).fill(0)];
    const tileOf = new Map<string, number>([[tiles[0]!.join(), 0]]);
    const entries: number[] = [];
    const behaviors: number[] = [];
    const known = new Map<string, number>();
    const cells = new Uint16Array(this.w * this.h);
    for (let i = 0; i < cells.length; i++) {
      const cx = (i % this.w) * 16;
      const cy = Math.floor(i / this.w) * 16;
      const parts: number[] = [];
      for (const layer of [this.ground, this.over]) {
        for (let q = 0; q < 4; q++) {
          const px: number[] = [];
          for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) px.push(layer[(cy + (q >> 1) * 8 + y) * this.w * 16 + cx + (q & 1) * 8 + x]!);
          const key = px.join();
          let t = tileOf.get(key);
          if (t === undefined) tileOf.set(key, (t = tiles.push(px) - 1));
          parts.push(t);
        }
      }
      const key = `${parts.join()}/${this.behavior[i]}`;
      let id = known.get(key);
      if (id === undefined) {
        known.set(key, (id = behaviors.length));
        entries.push(...parts);
        behaviors.push(this.behavior[i]!);
      }
      cells[i] = id | (this.solid[i] ? 0x400 : 0) | (this.level[i]! << 12);
    }
    const bytes = new Uint8Array(0x8000);
    tiles.forEach((px, t) => px.forEach((c, i) => (bytes[t * 32 + (i >> 1)]! |= c << ((i & 1) * 4))));
    const table = {
      entries: Uint16Array.from({ length: 8192 }, (_, i) => entries[i] ?? 0),
      behavior: Uint8Array.from({ length: 1024 }, (_, i) => behaviors[i] ?? 0),
      layer: new Uint8Array(1024),
      game: { family: 'F' },
    } as unknown as MetatileTable;
    const n = this.w * this.h;
    const region: PaddedRegion = { w: this.w, h: this.h, x0: 0, y0: 0, cells, unknown: new Uint8Array(n), own: new Uint8Array(n).fill(1), indoor: this.indoor, underground: this.underground };
    const art = new MetatileArt(table, bytes, palette);
    return { region, art, shapes: analyze(region, art) };
  }

  // ------------------------------------------------------------- desenhos

  /**
   * Uma árvore de 2x3 células, só com a copa e a base sólidas. Como nos jogos,
   * o desenho muda com os vizinhos: a folhagem deles entra pelos lados.
   */
  tree(x: number, y: number, near: { left?: boolean; right?: boolean } = {}, solid = 1): void {
    const X = x * 16;
    const Y = y * 16;
    const leaf = (i: number, j: number) => (Math.hypot((i - 15.5) / 14.5, (j - 21) / 18) < 1 ? ((i * 3 + j * 5) % 11 < 3 ? 7 : (i + j) % 5 === 0 ? 5 : 6) : 0);
    this.paint(this.ground, X + 2, Y + 38, 28, 9, (i, j) => (Math.hypot((i - 13.5) / 14, (j - 4) / 5) < 1 ? 4 : 0));
    this.paint(this.ground, X + 12, Y + 34, 8, 11, () => 8);
    // como nos jogos, as folhas de baixo estão na mesma camada da relva e da sombra
    this.paint(this.over, X, Y, 32, 32, leaf);
    this.paint(this.ground, X, Y + 32, 32, 8, (i, j) => leaf(i, j + 32));
    if (near.left) this.paint(this.over, X, Y + 22, 3, 12, (i, j) => (i < 3 - Math.abs(j - 6) / 3 ? 5 : 0));
    if (near.right) this.paint(this.over, X + 29, Y + 22, 3, 12, (i, j) => (i > Math.abs(j - 6) / 3 ? 5 : 0));
    this.block(x, y + 1, 2, 2, solid);
  }
  /** Uma mata: filas de árvores encostadas, cada fila por cima da anterior. */
  wood(x: number, y: number, columns: number, rows: number, solid = 1): void {
    for (let r = 0; r < rows; r++) for (let c = 0; c < columns; c++) this.tree(x + c * 2, y + r * 2, { left: c > 0, right: c < columns - 1 }, solid);
  }
  /** Rocha: topo claro igual em toda a parte, rebordos e uma face escura de uma célula a sul. */
  rock(x: number, y: number, w: number, h: number): void {
    this.paint(this.ground, x * 16, y * 16, w * 16, h * 16, (i, j) => {
      const u = i % 16;
      const v = j % 16;
      if (j >= h * 16 - 16) return u % 4 === 0 ? 11 : v < 2 ? 11 : 10;
      if (i < 3 || j < 3 || i >= w * 16 - 3) return 11;
      return (u * 3 + v * 5) % 13 === 0 ? 10 : 9;
    });
    this.block(x, y, w, h);
  }
  /** Um patamar por onde se anda: só o rebordo é sólido, e o chão de cima está um nível acima. */
  plateau(x: number, y: number, w: number, h: number): void {
    this.rock(x, y, w, h);
    this.block(x + 1, y + 1, w - 2, h - 2, 0);
    for (let j = 1; j < h - 1; j++) for (let i = 1; i < w - 1; i++) this.level[(y + j) * this.w + x + i] = 4;
  }
  /** Uma sala no meio do vazio: preto opaco a toda a volta, como nos jogos. */
  room(x: number, y: number, w: number, h: number, wall = 2): void {
    this.paint(this.ground, 0, 0, this.w * 16, this.h * 16, () => 14);
    this.block(0, 0, this.w, this.h);
    this.paint(this.ground, x * 16, y * 16, w * 16, h * 16, (i, j) => (i % 16 === 0 && j % 16 < 9 ? 3 : j % 8 === 7 ? 2 : 1));
    this.block(x, y, w, h, 0);
    this.paint(this.ground, x * 16, y * 16, w * 16, wall * 16, (_, j) => (j < 3 ? 14 : j > wall * 16 - 7 ? 8 : 15));
    this.block(x, y, w, wall);
  }
  /** Chão aos quadrados, com as juntas mais escuras, e fora dele uma cor que não é preto. */
  hall(x: number, y: number, w: number, h: number, wall = 3): void {
    this.room(x, y, w, h, wall);
    this.paint(this.ground, 0, 0, this.w * 16, this.h * 16, (i, j) => (i >= x * 16 && j >= y * 16 && i < (x + w) * 16 && j < (y + h) * 16 ? 0 : 11));
    this.paint(this.ground, x * 16, (y + wall) * 16, w * 16, (h - wall) * 16, (i, j) => (i % 16 === 0 || j % 16 === 0 ? 2 : 1));
  }
  /**
   * Divisória a correr para o lado, com a base na linha `y`: 8 píxeis de cimo e
   * 21 de frente. A frente é da cor do chão, e o cimo cai na célula de trás.
   */
  across(x: number, y: number, w: number): void {
    const Y = (y + 1) * 16;
    this.paint(this.over, x * 16, Y - 29, w * 16, 13, (_, j) => (j === 0 || j === 7 ? 14 : j < 7 ? 13 : 1));
    this.paint(this.ground, x * 16, Y - 16, w * 16, 16, (_, j) => (j > 13 ? 8 : 1));
    this.block(x, y, w, 1);
  }
  /** Parede do fundo feita das mesmas peças que as divisórias: 8 linhas de cimo e o resto de frente. */
  same(x: number, y: number, w: number, h: number): void {
    this.paint(this.ground, x * 16, y * 16, w * 16, h * 16, (_, j) => (j === 0 || j === 7 ? 14 : j < 7 ? 13 : j > h * 16 - 3 ? 8 : 1));
    this.block(x, y, w, h);
  }
  /** Divisória a correr para norte: uma faixa de 8 píxeis, vista de topo. */
  down(x: number, y: number, h: number, layer = this.over): void {
    this.paint(layer, x * 16, y * 16, 8, h * 16, (i) => (i === 0 || i === 7 ? 14 : 13));
    this.block(x, y, 1, h);
  }
  shelf(x: number, y: number, w: number, layer = this.over): void {
    this.paint(layer, x * 16, y * 16 - 14, w * 16, 29, (i, j) => (i % 32 === 0 || i % 32 === 31 || j === 0 || j === 28 || j === 10 ? 8 : j < 10 ? 13 : (i >> 2) % 3 === 0 ? 12 : (i >> 2) % 3 === 1 ? 7 : 10));
    this.block(x, y, w, 1);
  }
  house(x: number, y: number, w: number, h: number): void {
    this.paint(this.ground, x * 16, y * 16, w * 16, h * 16, (i, j) => {
      const wall = h * 16 - 24;
      if (i === 0 || i === w * 16 - 1 || j === 0 || j === h * 16 - 1 || j === wall) return 14;
      if (j < wall) return (j >> 2) % 3 === 0 ? 14 : 12;
      const door = (w >> 1) * 16;
      if (i >= door + 2 && i < door + 14 && j > h * 16 - 18) return 15;
      return (i % 24) < 10 && j > wall + 5 && j < wall + 13 ? 8 : 13;
    });
    this.block(x, y, w, h);
    this.behavior[(y + h - 1) * this.w + x + (w >> 1)] = 0x69;
  }
}
