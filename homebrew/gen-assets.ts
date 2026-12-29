/**
 * Relevo Demo — gerador de arte, mapa e perfil.
 *
 * Tudo o que a ROM de demonstração mostra nasce aqui: os tiles são funções
 * ou grelhas de texto escritas para este projeto, o mapa é gerado por regras
 * e o tipo de letra é uma matriz 5x7 desenhada à mão neste ficheiro.
 * Não há nenhum recurso de terceiros.
 *
 * Saídas:
 *   homebrew/build/assets.h          dados para o código C
 *   homebrew/build/profile-body.json parâmetros por hash de tile (sem gráficos)
 *   homebrew/build/preview-*.png     pré-visualizações (não vão para o repositório)
 *
 * Licença MIT (código e arte).
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { hashBytes53, keyToHex, tileSeed } from '../src/shared/tilehash';

const here = dirname(fileURLToPath(import.meta.url));
const outDir = join(here, 'build');
mkdirSync(outDir, { recursive: true });

// ---------------------------------------------------------------- utilidades

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Ruído determinístico por pixel, em [0, 1). */
function noise(x: number, y: number, seed: number): number {
  let h = Math.imul(x + 1, 374761393) ^ Math.imul(y + 1, 668265263) ^ Math.imul(seed + 1, 2246822519);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

function rgb15(hex: string): number {
  const v = parseInt(hex.replace('#', ''), 16);
  const r = (v >> 16) & 255;
  const g = (v >> 8) & 255;
  const b = v & 255;
  return (r >> 3) | ((g >> 3) << 5) | ((b >> 3) << 10);
}

function rgb15to24(c: number): [number, number, number] {
  const r = c & 31;
  const g = (c >> 5) & 31;
  const b = (c >> 10) & 31;
  return [(r << 3) | (r >> 2), (g << 3) | (g >> 2), (b << 3) | (b >> 2)];
}

type Tile = Uint8Array; // 64 índices de paleta, linha a linha

function tileFrom(fn: (x: number, y: number) => number): Tile {
  const t = new Uint8Array(64);
  for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) t[y * 8 + x] = fn(x, y) & 15;
  return t;
}

/** 4bpp tal como fica na VRAM: 32 bytes, pixel par no nibble baixo. */
function pack4(t: Tile): Uint8Array {
  const out = new Uint8Array(32);
  for (let y = 0; y < 8; y++) {
    for (let x = 0; x < 8; x += 2) {
      out[y * 4 + (x >> 1)] = t[y * 8 + x]! | (t[y * 8 + x + 1]! << 4);
    }
  }
  return out;
}

function words(bytes: Uint8Array): number[] {
  const w: number[] = [];
  for (let i = 0; i < bytes.length; i += 4) {
    w.push((bytes[i]! | (bytes[i + 1]! << 8) | (bytes[i + 2]! << 16) | (bytes[i + 3]! << 24)) >>> 0);
  }
  return w;
}

function grid(rows: string[], legend: Record<string, number>, w: number, h: number, name: string): Uint8Array {
  if (rows.length !== h) throw new Error(`${name}: ${rows.length} linhas, esperava ${h}`);
  const out = new Uint8Array(w * h);
  rows.forEach((row, y) => {
    if (row.length !== w) throw new Error(`${name}: linha ${y} tem ${row.length} colunas, esperava ${w}`);
    for (let x = 0; x < w; x++) {
      const v = legend[row[x]!];
      if (v === undefined) throw new Error(`${name}: símbolo desconhecido "${row[x]}"`);
      out[y * w + x] = v;
    }
  });
  return out;
}

/** Corta uma imagem indexada em tiles 8x8, da esquerda para a direita e de cima para baixo. */
function cutTiles(img: Uint8Array, w: number, h: number): Tile[] {
  const tiles: Tile[] = [];
  for (let ty = 0; ty < h; ty += 8) {
    for (let tx = 0; tx < w; tx += 8) {
      tiles.push(tileFrom((x, y) => img[(ty + y) * w + tx + x]!));
    }
  }
  return tiles;
}

function writePng(path: string, w: number, h: number, rgba: Uint8Array): void {
  const crcTable = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crcTable[n] = c >>> 0;
  }
  const crc = (buf: Uint8Array) => {
    let c = 0xffffffff;
    for (const b of buf) c = crcTable[(c ^ b) & 255]! ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type: string, data: Uint8Array) => {
    const out = new Uint8Array(12 + data.length);
    const dv = new DataView(out.buffer);
    dv.setUint32(0, data.length);
    for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
    out.set(data, 8);
    dv.setUint32(8 + data.length, crc(out.subarray(4, 8 + data.length)));
    return out;
  };
  const ihdr = new Uint8Array(13);
  const dv = new DataView(ihdr.buffer);
  dv.setUint32(0, w);
  dv.setUint32(4, h);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const raw = new Uint8Array((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) raw.set(rgba.subarray(y * w * 4, (y + 1) * w * 4), y * (w * 4 + 1) + 1);
  const parts = [
    new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', new Uint8Array(0)),
  ];
  writeFileSync(path, Buffer.concat(parts));
}

// ------------------------------------------------------------------- paletas

const PAL_BG: number[] = new Array(48).fill(0);
const bank0 = [
  '#16302a', // 0 fundo
  '#2f6b2a', // 1 relva escura
  '#3f8a35', // 2 relva
  '#63b049', // 3 relva clara
  '#1d4f8f', // 4 água funda
  '#2b6fbe', // 5 água
  '#86bdec', // 6 água clara
  '#575763', // 7 pedra escura
  '#84848f', // 8 pedra
  '#b6b6bf', // 9 pedra clara
  '#5a3a1e', // 10 madeira escura
  '#8a5a2b', // 11 madeira
  '#b98540', // 12 madeira clara
  '#c9a66b', // 13 terra
  '#ecd651', // 14 flor
  '#1a1a22', // 15 contorno
];
bank0.forEach((c, i) => (PAL_BG[i] = rgb15(c)));
const bank1 = ['#000000', '#f6f5ec', '#12121a', '#e0c070', '#a6a6b0', '#72d0ff'];
bank1.forEach((c, i) => (PAL_BG[16 + i] = rgb15(c)));
const bank2 = ['#000000', '#6e221c', '#a23428', '#cf5a3c'];
bank2.forEach((c, i) => (PAL_BG[32 + i] = rgb15(c)));
PAL_BG[32 + 15] = rgb15('#1a1a22');

const PAL_OBJ: number[] = new Array(80).fill(0);
const objBanks: string[][] = [
  ['#000000', '#f0c8a0', '#5a3218', '#d04848', '#3a4a8a', '#2a2a30', '#1a1a22', '#f8f8f0', '#a03038'],
  ['#000000', '#e8c0a0', '#8a8a92', '#3f9a5a', '#5a4632', '#2a2a30', '#1a1a22', '#f8f8f0', '#2c7040'],
  ['#000000', '#40e0d0', '#1f9aa2', '#c8fff8', '#12303a'],
  ['#000000', '#ffb040', '#ffffff', '#402010'],
  ['#000000', '#f8f8f0', '#12121a'],
];
objBanks.forEach((bank, b) => bank.forEach((c, i) => (PAL_OBJ[b * 16 + i] = rgb15(c))));

// --------------------------------------------------------------- tiles mundo

type Material = 'none' | 'grass' | 'water' | 'stone' | 'wood';
interface WorldTile {
  name: string;
  tile: Tile;
  bank: number;
  /** altura do topo, em pixels */
  h: number;
  /** base de uma laje suspensa (copas), em pixels */
  b?: number;
  m: Material;
  /** padrões alternativos que ocupam o mesmo lugar na VRAM (animação) */
  frames?: Tile[];
}

const grass = (seed: number) => (x: number, y: number) => {
  const v = noise(x, y, seed);
  return v < 0.16 ? 1 : v > 0.88 ? 3 : 2;
};

const waterFrame = (f: number, variant: number) => (x: number, y: number) => {
  const row = (y + variant * 2) & 7;
  const phase = (x + f * 2 + variant * 3) & 7;
  if ((row === 1 && phase < 3) || (row === 5 && ((phase + 4) & 7) < 3)) return 6;
  if (noise(x, y, 40 + variant) < 0.12) return 4;
  return 5;
};

const wall = (seed: number, moss: boolean) => (x: number, y: number) => {
  if (y === 0 || x === 0) return 9;
  if (y === 7 || x === 7) return 7;
  const v = noise(x, y, seed);
  if (moss && v < 0.22) return v < 0.1 ? 1 : 2;
  return v > 0.9 ? 9 : v < 0.08 ? 7 : 8;
};

const dist = (x: number, y: number, cx: number, cy: number) => Math.hypot(x + 0.5 - cx, y + 0.5 - cy);

function canopyQuadrant(qx: number, qy: number): Tile {
  return tileFrom((x, y) => {
    const px = qx * 8 + x;
    const py = qy * 8 + y;
    const d = dist(px, py, 8, 8);
    if (d > 7.7) return 0;
    if (d > 6.5) return 1;
    const v = noise(px, py, 77);
    const lit = px + py;
    if (lit < 11) return v < 0.2 ? 2 : 3;
    if (lit < 20) return v < 0.15 ? 1 : v > 0.85 ? 3 : 2;
    return v < 0.35 ? 2 : 1;
  });
}

const roof = (ridge: boolean) => (x: number, y: number) => {
  if (ridge && (y === 3 || y === 4)) return y === 3 ? 3 : 15;
  const band = y >> 2;
  if ((y & 3) === 3) return 1;
  if (((x + band * 2) & 3) === 0) return 1;
  return (y & 3) === 0 ? 3 : 2;
};

const WT: WorldTile[] = [];
const add = (t: WorldTile) => {
  WT.push(t);
  return WT.length - 1;
};

const T_EMPTY = add({ name: 'EMPTY', tile: tileFrom(() => 0), bank: 0, h: 0, m: 'none' });
const T_GRASS_A = add({ name: 'GRASS_A', tile: tileFrom(grass(1)), bank: 0, h: 0, m: 'grass' });
const T_GRASS_B = add({ name: 'GRASS_B', tile: tileFrom(grass(2)), bank: 0, h: 0, m: 'grass' });
const T_GRASS_C = add({
  name: 'GRASS_C',
  tile: tileFrom((x, y) => {
    const tuft = (cx: number, cy: number) =>
      (x === cx && y === cy) || (x === cx - 1 && y === cy + 1) || (x === cx + 1 && y === cy + 1);
    if (tuft(2, 1) || tuft(5, 4)) return 3;
    if ((x === 2 && y === 2) || (x === 5 && y === 5)) return 1;
    return grass(3)(x, y);
  }),
  bank: 0,
  h: 0,
  m: 'grass',
});
const T_FLOWERS = add({
  name: 'FLOWERS',
  tile: tileFrom((x, y) => {
    if ((x === 2 && y === 2) || (x === 5 && y === 5) || (x === 6 && y === 1)) return 14;
    if ((x === 2 && y === 3) || (x === 5 && y === 6)) return 1;
    return grass(4)(x, y);
  }),
  bank: 0,
  h: 0,
  m: 'grass',
});
const T_TALLGRASS = add({
  name: 'TALLGRASS',
  tile: tileFrom((x, y) => ((x + (y >> 1)) % 3 === 0 ? 1 : (x + y) % 4 === 1 ? 3 : 2)),
  bank: 0,
  h: 2,
  m: 'grass',
});
const T_WATER_A = add({
  name: 'WATER_A',
  tile: tileFrom(waterFrame(0, 0)),
  frames: [0, 1, 2, 3].map((f) => tileFrom(waterFrame(f, 0))),
  bank: 0,
  h: -3,
  m: 'water',
});
const T_WATER_B = add({
  name: 'WATER_B',
  tile: tileFrom(waterFrame(0, 1)),
  frames: [0, 1, 2, 3].map((f) => tileFrom(waterFrame(f, 1))),
  bank: 0,
  h: -3,
  m: 'water',
});
const path = (seed: number) => (x: number, y: number) => {
  const v = noise(x, y, seed);
  return v < 0.1 ? 12 : v > 0.93 ? 9 : 13;
};
const T_PATH_A = add({ name: 'PATH_A', tile: tileFrom(path(10)), bank: 0, h: 0, m: 'none' });
const T_PATH_B = add({ name: 'PATH_B', tile: tileFrom(path(11)), bank: 0, h: 0, m: 'none' });
const T_COBBLE = add({
  name: 'COBBLE',
  tile: tileFrom((x, y) => {
    const mortar = x === 0 || y === 0 || y === 4 || (x === 4 && y < 4) || (x === 2 && y > 4) || (x === 6 && y > 4);
    if (mortar) return 7;
    const corner = (x === 1 && (y === 1 || y === 5)) || (x === 5 && y === 1) || (x === 3 && y === 5) || (x === 7 && y === 5);
    return corner ? 9 : 8;
  }),
  bank: 0,
  h: 0,
  m: 'stone',
});
const T_WALL = add({ name: 'WALL', tile: tileFrom(wall(20, false)), bank: 0, h: 16, m: 'stone' });
const T_WALL_MOSS = add({ name: 'WALL_MOSS', tile: tileFrom(wall(21, true)), bank: 0, h: 16, m: 'stone' });
const planksV = (x: number) => (x % 4 === 0 ? 10 : x % 4 === 1 ? 12 : 11);
const T_BRIDGE = add({ name: 'BRIDGE', tile: tileFrom((x) => planksV(x)), bank: 0, h: 1, m: 'wood' });
const T_WOOD_FLOOR = add({
  name: 'WOOD_FLOOR',
  tile: tileFrom((_x, y) => (y % 4 === 0 ? 10 : y % 4 === 1 ? 12 : 11)),
  bank: 0,
  h: 1,
  m: 'wood',
});
const T_PLATEAU = add({
  name: 'PLATEAU',
  tile: tileFrom((x, y) => {
    const v = noise(x, y, 30);
    return v < 0.22 ? 2 : v > 0.95 ? 14 : 3;
  }),
  bank: 0,
  h: 8,
  m: 'grass',
});
const T_CLIFF = add({
  name: 'CLIFF',
  tile: tileFrom((x, y) => {
    if (y === 0) return 9;
    if (noise(x, y, 31) < 0.08) return 15;
    return y % 3 === 0 ? 7 : 8;
  }),
  bank: 0,
  h: 8,
  m: 'stone',
});
const T_STAIRS = add({
  name: 'STAIRS',
  tile: tileFrom((x, y) => (x === 0 || x === 7 ? 7 : (y & 1) === 0 ? 9 : 8)),
  bank: 0,
  h: 4,
  m: 'stone',
});
const T_ROOF_LOW = add({ name: 'ROOF_LOW', tile: tileFrom(roof(false)), bank: 2, h: 22, m: 'wood' });
const T_ROOF_HIGH = add({ name: 'ROOF_HIGH', tile: tileFrom(roof(true)), bank: 2, h: 28, m: 'wood' });
const T_CANOPY_TL = add({ name: 'CANOPY_TL', tile: canopyQuadrant(0, 0), bank: 0, h: 26, b: 12, m: 'grass' });
const T_CANOPY_TR = add({ name: 'CANOPY_TR', tile: canopyQuadrant(1, 0), bank: 0, h: 26, b: 12, m: 'grass' });
const T_CANOPY_BL = add({ name: 'CANOPY_BL', tile: canopyQuadrant(0, 1), bank: 0, h: 26, b: 12, m: 'grass' });
const T_CANOPY_BR = add({ name: 'CANOPY_BR', tile: canopyQuadrant(1, 1), bank: 0, h: 26, b: 12, m: 'grass' });
// Camada do meio: objetos recortados (fundo transparente). No 2D ficam por
// cima do chão; no 3D ganham volume pelo contorno do desenho.
const T_ROCK = add({
  name: 'ROCK',
  tile: tileFrom((x, y) => {
    const d = dist(x, y, 4, 4.2);
    if (d > 3.3) return 0;
    if (d > 2.4) return 7;
    return x < 4 && y < 4 ? 9 : 8;
  }),
  bank: 0,
  h: 5,
  m: 'stone',
});
const T_RAIL = add({
  name: 'RAIL',
  tile: tileFrom((_x, y) => (y >= 2 && y <= 5 ? (y === 2 ? 12 : y === 5 ? 15 : 10) : 0)),
  bank: 0,
  h: 5,
  m: 'wood',
});
const T_FENCE_H = add({
  name: 'FENCE_H',
  tile: tileFrom((x, y) => {
    if ((x === 1 || x === 6) && y >= 1 && y <= 6) return 10;
    if (y === 2) return 12;
    if (y === 3) return 11;
    return 0;
  }),
  bank: 0,
  h: 7,
  m: 'wood',
});
const T_FENCE_V = add({
  name: 'FENCE_V',
  tile: tileFrom((x, y) => {
    if ((y === 1 || y === 6) && x >= 1 && x <= 6) return 10;
    if (x === 3) return 12;
    if (x === 4) return 11;
    return 0;
  }),
  bank: 0,
  h: 7,
  m: 'wood',
});
// tronco: um círculo ao centro do bloco 2x2 da árvore, repartido por quatro tiles
const trunkQuadrant = (qx: number, qy: number) =>
  tileFrom((x, y) => {
    const d = dist(qx * 8 + x, qy * 8 + y, 8, 8);
    if (d > 3.3) return 0;
    return d > 2.3 ? 10 : 11;
  });
const T_TRUNK_TL = add({ name: 'TRUNK_TL', tile: trunkQuadrant(0, 0), bank: 0, h: 13, m: 'wood' });
const T_TRUNK_TR = add({ name: 'TRUNK_TR', tile: trunkQuadrant(1, 0), bank: 0, h: 13, m: 'wood' });
const T_TRUNK_BL = add({ name: 'TRUNK_BL', tile: trunkQuadrant(0, 1), bank: 0, h: 13, m: 'wood' });
const T_TRUNK_BR = add({ name: 'TRUNK_BR', tile: trunkQuadrant(1, 1), bank: 0, h: 13, m: 'wood' });
const T_SIGN = add({
  name: 'SIGN',
  tile: tileFrom((x, y) => {
    if (x >= 1 && x <= 6 && y >= 1 && y <= 4) return x === 1 || x === 6 || y === 1 || y === 4 ? 10 : 12;
    if ((x === 3 || x === 4) && y >= 5) return 10;
    return 0;
  }),
  bank: 0,
  h: 9,
  m: 'wood',
});
const T_SLAB = add({
  name: 'SLAB',
  tile: tileFrom((x, y) => {
    if (x >= 1 && x <= 6 && y >= 2 && y <= 5) return y === 2 || x === 1 ? 9 : y === 5 || x === 6 ? 7 : 8;
    return path(12)(x, y);
  }),
  bank: 0,
  h: 1,
  m: 'stone',
});
/** Fundo do ecrã de título: fica de fora do perfil de propósito. */
const T_TITLE_BG = add({
  name: 'TITLE_BG',
  tile: tileFrom((x, y) => (((x + y) & 7) < 4 ? 15 : ((x - y) & 7) === 0 ? 8 : 7)),
  bank: 0,
  h: 0,
  m: 'none',
});

// ------------------------------------------------------------- tipo de letra

const G: Record<string, string[]> = {
  ' ': ['.....', '.....', '.....', '.....', '.....', '.....', '.....'],
  A: ['.###.', '#...#', '#...#', '#####', '#...#', '#...#', '#...#'],
  B: ['####.', '#...#', '#...#', '####.', '#...#', '#...#', '####.'],
  C: ['.###.', '#...#', '#....', '#....', '#....', '#...#', '.###.'],
  D: ['####.', '#...#', '#...#', '#...#', '#...#', '#...#', '####.'],
  E: ['#####', '#....', '#....', '####.', '#....', '#....', '#####'],
  F: ['#####', '#....', '#....', '####.', '#....', '#....', '#....'],
  G: ['.###.', '#...#', '#....', '#.###', '#...#', '#...#', '.###.'],
  H: ['#...#', '#...#', '#...#', '#####', '#...#', '#...#', '#...#'],
  I: ['.###.', '..#..', '..#..', '..#..', '..#..', '..#..', '.###.'],
  J: ['..###', '...#.', '...#.', '...#.', '...#.', '#..#.', '.##..'],
  K: ['#...#', '#..#.', '#.#..', '##...', '#.#..', '#..#.', '#...#'],
  L: ['#....', '#....', '#....', '#....', '#....', '#....', '#####'],
  M: ['#...#', '##.##', '#.#.#', '#.#.#', '#...#', '#...#', '#...#'],
  N: ['#...#', '##..#', '#.#.#', '#..##', '#...#', '#...#', '#...#'],
  O: ['.###.', '#...#', '#...#', '#...#', '#...#', '#...#', '.###.'],
  P: ['####.', '#...#', '#...#', '####.', '#....', '#....', '#....'],
  Q: ['.###.', '#...#', '#...#', '#...#', '#.#.#', '#..#.', '.##.#'],
  R: ['####.', '#...#', '#...#', '####.', '#.#..', '#..#.', '#...#'],
  S: ['.####', '#....', '#....', '.###.', '....#', '....#', '####.'],
  T: ['#####', '..#..', '..#..', '..#..', '..#..', '..#..', '..#..'],
  U: ['#...#', '#...#', '#...#', '#...#', '#...#', '#...#', '.###.'],
  V: ['#...#', '#...#', '#...#', '#...#', '#...#', '.#.#.', '..#..'],
  W: ['#...#', '#...#', '#...#', '#.#.#', '#.#.#', '##.##', '#...#'],
  X: ['#...#', '#...#', '.#.#.', '..#..', '.#.#.', '#...#', '#...#'],
  Y: ['#...#', '#...#', '.#.#.', '..#..', '..#..', '..#..', '..#..'],
  Z: ['#####', '....#', '...#.', '..#..', '.#...', '#....', '#####'],
  '0': ['.###.', '#...#', '#..##', '#.#.#', '##..#', '#...#', '.###.'],
  '1': ['..#..', '.##..', '..#..', '..#..', '..#..', '..#..', '.###.'],
  '2': ['.###.', '#...#', '....#', '...#.', '..#..', '.#...', '#####'],
  '3': ['####.', '....#', '....#', '.###.', '....#', '....#', '####.'],
  '4': ['...#.', '..##.', '.#.#.', '#..#.', '#####', '...#.', '...#.'],
  '5': ['#####', '#....', '####.', '....#', '....#', '#...#', '.###.'],
  '6': ['.###.', '#....', '#....', '####.', '#...#', '#...#', '.###.'],
  '7': ['#####', '....#', '...#.', '..#..', '.#...', '.#...', '.#...'],
  '8': ['.###.', '#...#', '#...#', '.###.', '#...#', '#...#', '.###.'],
  '9': ['.###.', '#...#', '#...#', '.####', '....#', '....#', '.###.'],
  '!': ['..#..', '..#..', '..#..', '..#..', '..#..', '.....', '..#..'],
  '?': ['.###.', '#...#', '....#', '...#.', '..#..', '.....', '..#..'],
  '.': ['.....', '.....', '.....', '.....', '.....', '.##..', '.##..'],
  ',': ['.....', '.....', '.....', '.....', '.##..', '..#..', '.#...'],
  ':': ['.....', '.##..', '.##..', '.....', '.##..', '.##..', '.....'],
  '-': ['.....', '.....', '.....', '#####', '.....', '.....', '.....'],
  '/': ['....#', '....#', '...#.', '..#..', '.#...', '#....', '#....'],
  "'": ['..#..', '..#..', '.....', '.....', '.....', '.....', '.....'],
  '(': ['...#.', '..#..', '.#...', '.#...', '.#...', '..#..', '...#.'],
  ')': ['.#...', '..#..', '...#.', '...#.', '...#.', '..#..', '.#...'],
  '+': ['.....', '..#..', '..#..', '#####', '..#..', '..#..', '.....'],
  '>': ['#....', '.#...', '..#..', '...#.', '..#..', '.#...', '#....'],
  '<': ['....#', '...#.', '..#..', '.#...', '..#..', '...#.', '....#'],
  '=': ['.....', '.....', '#####', '.....', '#####', '.....', '.....'],
  '*': ['.....', '#.#.#', '.###.', '#####', '.###.', '#.#.#', '.....'],
};

/** Maiúsculas acentuadas: acento em duas linhas, letra comprimida em seis. */
const A6 = ['.###.', '#...#', '#...#', '#####', '#...#', '#...#'];
const E6 = ['#####', '#....', '####.', '#....', '#....', '#####'];
const I6 = ['.###.', '..#..', '..#..', '..#..', '..#..', '.###.'];
const O6 = ['.###.', '#...#', '#...#', '#...#', '#...#', '.###.'];
const U6 = ['#...#', '#...#', '#...#', '#...#', '#...#', '.###.'];
const ACUTE = ['...#.', '..#..'];
const GRAVE = ['.#...', '..#..'];
const CIRC = ['..#..', '.#.#.'];
const TILDE = ['.##.#', '#.##.'];
const ACCENTED: Record<string, string[]> = {
  Á: [...ACUTE, ...A6],
  À: [...GRAVE, ...A6],
  Â: [...CIRC, ...A6],
  Ã: [...TILDE, ...A6],
  É: [...ACUTE, ...E6],
  Ê: [...CIRC, ...E6],
  Í: [...ACUTE, ...I6],
  Ó: [...ACUTE, ...O6],
  Ô: [...CIRC, ...O6],
  Õ: [...TILDE, ...O6],
  Ú: [...ACUTE, ...U6],
  // cedilha: a letra sobe uma linha e o gancho ocupa a última
  Ç: ['.###.', '#...#', '#....', '#....', '#...#', '.###.', '..#..', '.##..'],
};

/** Um glifo 5x7 (linhas 1..7) ou 5x8 (linhas 0..7) numa célula 8x8; fundo escuro (2), tinta clara (1). */
function glyphTile(rows: string[]): Tile {
  const top = rows.length === 8 ? 0 : 1;
  return tileFrom((x, y) => {
    const gy = y - top;
    const gx = x - 1;
    if (gy >= 0 && gy < rows.length && gx >= 0 && gx < 5 && rows[gy]![gx] === '#') return 1;
    return 2;
  });
}

const FONT: Tile[] = [tileFrom(() => 0)]; // 0 = transparente
const GLYPH: Map<string, number> = new Map();
for (const [ch, rows] of Object.entries(G)) {
  if (rows.length !== 7 || rows.some((r) => r.length !== 5)) throw new Error(`glifo ${ch} mal formado`);
  GLYPH.set(ch, FONT.length);
  FONT.push(glyphTile(rows));
}
for (const [ch, rows] of Object.entries(ACCENTED)) {
  if (rows.length !== 8 || rows.some((r) => r.length !== 5)) throw new Error(`glifo ${ch} mal formado`);
  GLYPH.set(ch, FONT.length);
  FONT.push(glyphTile(rows));
}
// Moldura das caixas: linha dourada (3) a um pixel da margem, cantos cortados.
const boxTile = (left: boolean, right: boolean, top: boolean, bottom: boolean) =>
  tileFrom((x, y) => {
    const l = left && x === 1;
    const r = right && x === 6;
    const t = top && y === 1;
    const b = bottom && y === 6;
    const outside = (left && x === 0) || (right && x === 7) || (top && y === 0) || (bottom && y === 7);
    const cornerCut = (left && top && x <= 1 && y <= 1) || (right && top && x >= 6 && y <= 1) ||
      (left && bottom && x <= 1 && y >= 6) || (right && bottom && x >= 6 && y >= 6);
    if (cornerCut) return 0;
    if (outside) return 2;
    if (l || r || t || b) return 3;
    return 2;
  });
const BOX = {
  TL: FONT.push(boxTile(true, false, true, false)) - 1,
  T: FONT.push(boxTile(false, false, true, false)) - 1,
  TR: FONT.push(boxTile(false, true, true, false)) - 1,
  L: FONT.push(boxTile(true, false, false, false)) - 1,
  R: FONT.push(boxTile(false, true, false, false)) - 1,
  BL: FONT.push(boxTile(true, false, false, true)) - 1,
  B: FONT.push(boxTile(false, false, false, true)) - 1,
  BR: FONT.push(boxTile(false, true, false, true)) - 1,
};
const GLYPH_FILL = GLYPH.get(' ')!;

function encodeText(s: string): number[] {
  const out: number[] = [];
  for (const ch of s) {
    const g = GLYPH.get(ch);
    if (g === undefined) throw new Error(`sem glifo para "${ch}" em "${s}"`);
    out.push(g);
  }
  out.push(0xff);
  return out;
}

const TEXTS: Record<string, string> = {
  TITLE: 'RELEVO DEMO',
  SUBTITLE: 'HOMEBREW LIVRE - MIT',
  M_NEW: 'NOVO JOGO',
  M_CONT: 'CONTINUAR',
  M_ABOUT: 'SOBRE',
  HINT: 'A/START: ESCOLHER',
  HUD_STEPS: 'PASSOS',
  HUD_GEMS: 'GEMAS',
  PAUSE: 'PAUSA',
  P_CONT: 'CONTINUAR',
  P_SAVE: 'GUARDAR',
  P_QUIT: 'SAIR',
  SAVED: 'JOGO GUARDADO!',
  NPC1: 'OLÁ! ISTO É UM HOMEBREW',
  NPC2: 'LIVRE FEITO PARA O RELEVO.',
  SIGN1: 'PONTE DO RIO.',
  SIGN2: 'RUÍNAS A ESTE. CUIDADO!',
  ALL1: 'ENCONTRASTE AS 5 GEMAS!',
  ALL2: 'OBRIGADO POR JOGAR.',
  ABOUT1: 'RELEVO DEMO',
  ABOUT2: 'CÓDIGO E ARTE ORIGINAIS',
  ABOUT3: 'LICENÇA MIT',
  ABOUT4: 'B: VOLTAR',
  CURSOR: '>',
};

// ------------------------------------------------------------------- sprites

const LP = { '.': 0, s: 1, h: 2, r: 3, p: 4, b: 5, o: 6, w: 7, R: 8 };
const body = [
  '...oorrrrrroo...',
  '..osorrrrrroso..',
  '..osoRrrrrRoso..',
  '...ooRrrrrRoo...',
];
const legsA = ['....opppppo.....', '....oppoppo.....', '....obbobbo.....', '....ooo.ooo.....'];
const legsB = ['....opppppo.....', '....oppoppo.....', '...obbo.obbo....', '...ooo...ooo....'];
const headDown = [
  '................',
  '.....oooooo.....',
  '....ohhhhhho....',
  '...ohhhhhhhho...',
  '...ohhsssshho...',
  '...ohsossosho...',
  '...oossssssoo...',
  '....osssssso....',
];
const headUp = [
  '................',
  '.....oooooo.....',
  '....ohhhhhho....',
  '...ohhhhhhhho...',
  '...ohhhhhhhho...',
  '...ohhhhhhhho...',
  '...oohhhhhhoo...',
  '....osssssso....',
];
const sideTop = [
  '................',
  '.....oooooo.....',
  '....ohhhhhho....',
  '...ohhhhhhhho...',
  '...ohhhhsssso...',
  '...ohhhsssoso...',
  '...oohsssssso...',
  '....ohssssso....',
  '....oorrrroo....',
  '....orrrrrso....',
  '....oRrrrrso....',
  '....ooRrrroo....',
];
const sideLegsA = ['.....oppppo.....', '.....oppppo.....', '.....obbbbo.....', '.....oooooo.....'];
const sideLegsB = ['....oppoppo.....', '...oppo.oppo....', '...obbo.obbo....', '...ooo...ooo....'];

const playerFrames = [
  grid([...headDown, ...body, ...legsA], LP, 16, 16, 'down0'),
  grid([...headDown, ...body, ...legsB], LP, 16, 16, 'down1'),
  grid([...headUp, ...body, ...legsA], LP, 16, 16, 'up0'),
  grid([...headUp, ...body, ...legsB], LP, 16, 16, 'up1'),
  grid([...sideTop, ...sideLegsA], LP, 16, 16, 'side0'),
  grid([...sideTop, ...sideLegsB], LP, 16, 16, 'side1'),
];

const gem = grid(
  [
    '................',
    '................',
    '................',
    '.......oo.......',
    '......olgo......',
    '.....ollggo.....',
    '....olllgggo....',
    '...olllggggdo...',
    '...oggggggddo...',
    '....ogggdddo....',
    '.....oggddo.....',
    '......ogdo......',
    '.......oo.......',
    '................',
    '................',
    '................',
  ],
  { '.': 0, g: 1, d: 2, l: 3, o: 4 },
  16,
  16,
  'gem',
);

const LB = { '.': 0, a: 1, w: 2, k: 3 };
const butterfly = [
  grid(['........', 'aa....aa', 'awa..awa', 'aaakkaaa', '.aakkaa.', '.aw..wa.', '..a..a..', '........'], LB, 8, 8, 'bf0'),
  grid(['........', '........', '..a..a..', '..akka..', '..akka..', '..a..a..', '........', '........'], LB, 8, 8, 'bf1'),
];
const cursor = grid(
  ['kk......', 'kwkk....', 'kwwwkk..', 'kwwwwwkk', 'kwwwwwkk', 'kwwwkk..', 'kwkk....', 'kk......'],
  { '.': 0, w: 1, k: 2 },
  8,
  8,
  'cursor',
);

const OBJ: Tile[] = [];
const OBJ_PLAYER = OBJ.length;
for (const f of playerFrames) OBJ.push(...cutTiles(f, 16, 16));
const OBJ_GEM = OBJ.length;
OBJ.push(...cutTiles(gem, 16, 16));
const OBJ_BUTTERFLY = OBJ.length;
for (const f of butterfly) OBJ.push(...cutTiles(f, 8, 8));
const OBJ_CURSOR = OBJ.length;
OBJ.push(...cutTiles(cursor, 8, 8));

// ---------------------------------------------------------------------- mapa

const MW = 64;
const MH = 64;
const ground = new Uint16Array(MW * MH);
const mid = new Uint16Array(MW * MH);
const over = new Uint16Array(MW * MH);
const solid = new Uint8Array(MW * MH);
const reserved = new Uint8Array(MW * MH);
const at = (x: number, y: number) => y * MW + x;
const rng = mulberry32(0x5eed);

const plainGrass = new Set([T_GRASS_A, T_GRASS_B, T_GRASS_C, T_FLOWERS]);
for (let y = 0; y < MH; y++) {
  for (let x = 0; x < MW; x++) {
    const r = rng();
    ground[at(x, y)] = r < 0.5 ? T_GRASS_A : r < 0.8 ? T_GRASS_B : r < 0.93 ? T_GRASS_C : T_FLOWERS;
  }
}

const setWater = (x: number, y: number) => {
  ground[at(x, y)] = (x + y) & 1 ? T_WATER_B : T_WATER_A;
  solid[at(x, y)] = 1;
};
const isWater = (x: number, y: number) => ground[at(x, y)] === T_WATER_A || ground[at(x, y)] === T_WATER_B;

// rio de norte a sul
const riverX = (y: number) => Math.round(30 + 4 * Math.sin(y / 6.5) + 2 * Math.sin(y / 2.7 + 1));
for (let y = 1; y < MH - 1; y++) {
  const rx = riverX(y);
  for (let x = rx - 2; x <= rx + 1; x++) setWater(x, y);
}
// lago
for (let y = 38; y <= 50; y++) {
  for (let x = 8; x <= 22; x++) {
    const e = ((x - 15) / 5.2) ** 2 + ((y - 44) / 3.6) ** 2;
    if (e <= 1) setWater(x, y);
  }
}
// erva alta à volta da água
for (let y = 1; y < MH - 1; y++) {
  for (let x = 1; x < MW - 1; x++) {
    if (!plainGrass.has(ground[at(x, y)]!)) continue;
    let near = false;
    for (let dy = -2; dy <= 2 && !near; dy++) {
      for (let dx = -2; dx <= 2 && !near; dx++) {
        const nx = x + dx;
        const ny = y + dy;
        if (nx > 0 && ny > 0 && nx < MW && ny < MH && isWater(nx, ny)) near = true;
      }
    }
    if (near && rng() < 0.55) ground[at(x, y)] = T_TALLGRASS;
  }
}

const setPath = (x: number, y: number) => {
  if (isWater(x, y)) {
    ground[at(x, y)] = T_BRIDGE;
  } else {
    ground[at(x, y)] = rng() < 0.5 ? T_PATH_A : T_PATH_B;
  }
  solid[at(x, y)] = 0;
  reserved[at(x, y)] = 1;
};

// caminho principal, com ponte e corrimões onde cruza o rio
for (let x = 2; x <= 61; x++) {
  const crossing = isWater(x, 30) || isWater(x, 31);
  setPath(x, 30);
  setPath(x, 31);
  if (crossing) {
    // tabuleiro mais largo do que o caminho, com um corrimão de cada lado
    for (const ry of [29, 32]) {
      ground[at(x, ry)] = T_BRIDGE;
      mid[at(x, ry)] = T_RAIL;
      solid[at(x, ry)] = 1;
      reserved[at(x, ry)] = 1;
    }
  }
}

// cabana
for (let y = 19; y <= 22; y++) {
  for (let x = 9; x <= 14; x++) {
    ground[at(x, y)] = y === 19 || y === 22 ? T_ROOF_LOW : T_ROOF_HIGH;
    solid[at(x, y)] = 1;
    reserved[at(x, y)] = 1;
  }
}
for (const x of [11, 12]) {
  ground[at(x, 23)] = T_WOOD_FLOOR;
  ground[at(x, 24)] = T_SLAB;
  reserved[at(x, 23)] = reserved[at(x, 24)] = 1;
  for (let y = 25; y <= 29; y++) setPath(x, y);
}
// horta cercada
for (let y = 19; y <= 24; y++) {
  for (let x = 16; x <= 21; x++) {
    const edgeX = x === 16 || x === 21;
    const edgeY = y === 19 || y === 24;
    reserved[at(x, y)] = 1;
    ground[at(x, y)] = rng() < 0.7 ? T_FLOWERS : T_GRASS_C;
    if (edgeY && !(y === 24 && (x === 18 || x === 19))) {
      mid[at(x, y)] = T_FENCE_H;
      solid[at(x, y)] = 1;
    } else if (edgeX) {
      mid[at(x, y)] = T_FENCE_V;
      solid[at(x, y)] = 1;
    }
  }
}
for (let y = 25; y <= 29; y++) for (const x of [18, 19]) setPath(x, y);

// ruínas
for (let y = 11; y <= 20; y++) {
  for (let x = 40; x <= 51; x++) {
    const ring = x === 40 || x === 51 || y === 11 || y === 20;
    reserved[at(x, y)] = 1;
    if (ring && !(y === 20 && (x === 45 || x === 46))) {
      ground[at(x, y)] = rng() < 0.4 ? T_WALL_MOSS : T_WALL;
      solid[at(x, y)] = 1;
    } else {
      ground[at(x, y)] = T_COBBLE;
      solid[at(x, y)] = 0;
    }
  }
}
for (const [x, y] of [[44, 14], [44, 15], [44, 16], [48, 13], [48, 17], [49, 17]] as const) {
  ground[at(x, y)] = T_WALL;
  solid[at(x, y)] = 1;
}
for (let y = 21; y <= 29; y++) for (const x of [45, 46]) setPath(x, y);

// planalto com escadas a norte e a sul
for (let y = 36; y <= 49; y++) {
  for (let x = 42; x <= 57; x++) {
    const ring = x === 42 || x === 57 || y === 36 || y === 49;
    reserved[at(x, y)] = 1;
    if (ring) {
      const stairs = (x === 49 || x === 50) && (y === 36 || y === 49);
      ground[at(x, y)] = stairs ? T_STAIRS : T_CLIFF;
      solid[at(x, y)] = stairs ? 0 : 1;
    } else {
      ground[at(x, y)] = T_PLATEAU;
      solid[at(x, y)] = 0;
    }
  }
}
for (let y = 32; y <= 35; y++) for (const x of [49, 50]) setPath(x, y);
for (let y = 50; y <= 53; y++) for (const x of [49, 50]) setPath(x, y);

// muro velho à volta do mapa
for (let i = 0; i < MW; i++) {
  for (const [x, y] of [[i, 0], [i, MH - 1], [0, i], [MW - 1, i]] as const) {
    ground[at(x, y)] = rng() < 0.6 ? T_WALL_MOSS : T_WALL;
    solid[at(x, y)] = 1;
    reserved[at(x, y)] = 1;
  }
}

// posições fixas
const START = { x: 8, y: 30 };
const NPC = { x: 14, y: 25 };
const SIGN = { x: 26, y: 29 };
const GEMS = [
  { x: 46, y: 15 },
  { x: 51, y: 42 },
  { x: 24, y: 44 },
  { x: 11, y: 17 },
  { x: 60, y: 30 },
];
const BUTTERFLIES = [
  { x: 18 * 8 + 4, y: 21 * 8 + 4 },
  { x: 15 * 8, y: 37 * 8 },
];
const reserveAround = (cx: number, cy: number, r: number) => {
  for (let y = cy - r; y <= cy + r; y++) {
    for (let x = cx - r; x <= cx + r; x++) {
      if (x > 0 && y > 0 && x < MW - 1 && y < MH - 1) reserved[at(x, y)] = 1;
    }
  }
};
reserveAround(START.x, START.y, 2);
reserveAround(NPC.x, NPC.y, 1);
for (const g of GEMS) reserveAround(g.x, g.y, 1);
// a gema junto ao lago e a de trás da cabana ficam em relva limpa
for (const g of GEMS) {
  if (isWater(g.x, g.y) || solid[at(g.x, g.y)]) throw new Error(`gema em sítio sólido: ${g.x},${g.y}`);
}
mid[at(SIGN.x, SIGN.y)] = T_SIGN;
solid[at(SIGN.x, SIGN.y)] = 1;
reserved[at(SIGN.x, SIGN.y)] = 1;
solid[at(NPC.x, NPC.y)] = 1;

const freeGrass = (x: number, y: number) =>
  x > 0 && y > 0 && x < MW - 1 && y < MH - 1 && !reserved[at(x, y)] && !solid[at(x, y)] &&
  (plainGrass.has(ground[at(x, y)]!) || ground[at(x, y)] === T_TALLGRASS);

// árvores: copa 2x2 na camada de cima, tronco nos dois tiles de baixo
let trees = 0;
for (let tries = 0; tries < 1400 && trees < 85; tries++) {
  const x = 1 + Math.floor(rng() * (MW - 3));
  const y = 1 + Math.floor(rng() * (MH - 3));
  let ok = true;
  for (let dy = -1; dy <= 2 && ok; dy++) {
    for (let dx = -1; dx <= 2 && ok; dx++) {
      const nx = x + dx;
      const ny = y + dy;
      if (nx < 0 || ny < 0 || nx >= MW || ny >= MH) continue;
      if (over[at(nx, ny)] !== 0) ok = false;
      if (dx >= 0 && dx <= 1 && dy >= 0 && dy <= 1 && !freeGrass(nx, ny)) ok = false;
    }
  }
  if (!ok) continue;
  over[at(x, y)] = T_CANOPY_TL;
  over[at(x + 1, y)] = T_CANOPY_TR;
  over[at(x, y + 1)] = T_CANOPY_BL;
  over[at(x + 1, y + 1)] = T_CANOPY_BR;
  mid[at(x, y)] = T_TRUNK_TL;
  mid[at(x + 1, y)] = T_TRUNK_TR;
  mid[at(x, y + 1)] = T_TRUNK_BL;
  mid[at(x + 1, y + 1)] = T_TRUNK_BR;
  solid[at(x, y + 1)] = solid[at(x + 1, y + 1)] = 1;
  for (let dy = 0; dy <= 1; dy++) for (let dx = 0; dx <= 1; dx++) reserved[at(x + dx, y + dy)] = 1;
  trees++;
}
// pedras soltas
let rocks = 0;
for (let tries = 0; tries < 600 && rocks < 34; tries++) {
  const x = 1 + Math.floor(rng() * (MW - 2));
  const y = 1 + Math.floor(rng() * (MH - 2));
  if (!freeGrass(x, y) || over[at(x, y)] !== 0 || mid[at(x, y)] !== 0) continue;
  mid[at(x, y)] = T_ROCK;
  solid[at(x, y)] = 1;
  reserved[at(x, y)] = 1;
  rocks++;
}

// O jogador tem de conseguir chegar a todas as gemas a partir do início.
{
  const seen = new Uint8Array(MW * MH);
  const queue = [at(START.x, START.y)];
  seen[queue[0]!] = 1;
  while (queue.length) {
    const i = queue.pop()!;
    const x = i % MW;
    const y = (i / MW) | 0;
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
      const nx = x + dx;
      const ny = y + dy;
      if (nx < 0 || ny < 0 || nx >= MW || ny >= MH) continue;
      const j = at(nx, ny);
      if (seen[j] || solid[j]) continue;
      seen[j] = 1;
      queue.push(j);
    }
  }
  for (const g of GEMS) if (!seen[at(g.x, g.y)]) throw new Error(`gema inalcançável: ${g.x},${g.y}`);
}

const entry = (id: number) => id | (WT[id]!.bank << 12);
const mapGround = Array.from(ground, entry);
const mapMid = Array.from(mid, entry);
const mapOver = Array.from(over, entry);
const collision = new Uint8Array((MW * MH) / 8);
for (let i = 0; i < MW * MH; i++) if (solid[i]) collision[i >> 3]! |= 1 << (i & 7);

// ------------------------------------------------------------------- escrita

const hex32 = (v: number) => '0x' + (v >>> 0).toString(16).padStart(8, '0');
const hex16 = (v: number) => '0x' + (v & 0xffff).toString(16).padStart(4, '0');
const hex8 = (v: number) => '0x' + (v & 0xff).toString(16).padStart(2, '0');
const cArray = (type: string, name: string, values: (string | number)[], perLine = 8) => {
  const lines: string[] = [];
  for (let i = 0; i < values.length; i += perLine) lines.push('\t' + values.slice(i, i + perLine).join(', ') + ',');
  return `static const ${type} ${name}[${values.length}] = {\n${lines.join('\n')}\n};\n`;
};

let h = '/* Gerado por homebrew/gen-assets.ts — não editar à mão. Licença MIT. */\n';
h += '#ifndef RELEVO_ASSETS_H\n#define RELEVO_ASSETS_H\n\n';
h += `#define MAP_W ${MW}\n#define MAP_H ${MH}\n`;
h += `#define N_WORLD_TILES ${WT.length}\n#define N_FONT_TILES ${FONT.length}\n#define N_OBJ_TILES ${OBJ.length}\n`;
h += `#define T_WATER_A ${T_WATER_A}\n#define T_WATER_B ${T_WATER_B}\n#define T_TITLE_BG ${T_TITLE_BG}\n`;
h += `#define OBJ_PLAYER ${OBJ_PLAYER}\n#define OBJ_GEM ${OBJ_GEM}\n#define OBJ_BUTTERFLY ${OBJ_BUTTERFLY}\n#define OBJ_CURSOR ${OBJ_CURSOR}\n`;
h += `#define GLYPH_FILL ${GLYPH_FILL}\n#define GLYPH_0 ${GLYPH.get('0')}\n#define GLYPH_SLASH ${GLYPH.get('/')}\n`;
for (const [k, v] of Object.entries(BOX)) h += `#define BOX_${k} ${v}\n`;
h += `#define START_X ${START.x * 8 - 4}\n#define START_Y ${START.y * 8 - 6}\n`;
h += `#define NPC_TX ${NPC.x}\n#define NPC_TY ${NPC.y}\n#define SIGN_TX ${SIGN.x}\n#define SIGN_TY ${SIGN.y}\n`;
h += `#define N_GEMS ${GEMS.length}\n#define N_BUTTERFLIES ${BUTTERFLIES.length}\n\n`;
h += cArray('u16', 'PAL_BG', PAL_BG.map(hex16));
h += cArray('u16', 'PAL_OBJ', PAL_OBJ.map(hex16));
h += cArray('u32', 'TILES_WORLD', WT.flatMap((t) => words(pack4(t.tile))).map(hex32));
h += cArray('u32', 'WATER_FRAMES', [0, 1, 2, 3].flatMap((f) => [T_WATER_A, T_WATER_B].flatMap((id) => words(pack4(WT[id]!.frames![f]!)))).map(hex32));
h += cArray('u32', 'TILES_FONT', FONT.flatMap((t) => words(pack4(t))).map(hex32));
h += cArray('u32', 'TILES_OBJ', OBJ.flatMap((t) => words(pack4(t))).map(hex32));
h += cArray('u16', 'MAP_GROUND', mapGround.map(hex16), 16);
h += cArray('u16', 'MAP_MID', mapMid.map(hex16), 16);
h += cArray('u16', 'MAP_OVER', mapOver.map(hex16), 16);
h += cArray('u8', 'COLLISION', Array.from(collision, hex8), 16);
h += cArray('s16', 'SIN_LUT', Array.from({ length: 256 }, (_, i) => Math.round(Math.sin((i / 256) * Math.PI * 2) * 256)), 16);
h += cArray('u8', 'GEM_TX', GEMS.map((g) => g.x));
h += cArray('u8', 'GEM_TY', GEMS.map((g) => g.y));
h += cArray('u16', 'BUTTERFLY_X', BUTTERFLIES.map((b) => b.x));
h += cArray('u16', 'BUTTERFLY_Y', BUTTERFLIES.map((b) => b.y));
for (const [k, v] of Object.entries(TEXTS)) h += cArray('u8', `TXT_${k}`, encodeText(v).map(hex8), 16);
h += '\n#endif\n';
writeFileSync(join(outDir, 'assets.h'), h);

// perfil: só hashes e parâmetros
const tiles: Record<string, Record<string, unknown>> = {};
const putProfile = (t: Tile, bank: number, params: Record<string, unknown>) => {
  const packed = pack4(t);
  if (packed.every((b) => b === 0)) return;
  tiles[keyToHex(hashBytes53(packed, 0, 32, tileSeed(false, bank)))] = params;
};
for (const t of WT) {
  if (t.name === 'EMPTY' || t.name === 'TITLE_BG') continue;
  const params: Record<string, unknown> = { h: t.h, m: t.m };
  if (t.b !== undefined) params.b = t.b;
  for (const f of t.frames ?? [t.tile]) putProfile(f, t.bank, params);
}
for (const t of FONT) putProfile(t, 1, { r: 'ui' });
writeFileSync(join(outDir, 'profile-body.json'), JSON.stringify({ tiles }, null, 1));

// pré-visualizações
{
  const sheetW = 16 * 9;
  const rowsN = Math.ceil(WT.length / 16);
  const rgba = new Uint8Array(sheetW * rowsN * 9 * 4);
  WT.forEach((t, i) => {
    const ox = (i % 16) * 9;
    const oy = ((i / 16) | 0) * 9;
    for (let y = 0; y < 8; y++) {
      for (let x = 0; x < 8; x++) {
        const idx = t.tile[y * 8 + x]!;
        const [r, g, b] = rgb15to24(PAL_BG[t.bank * 16 + idx]!);
        const o = ((oy + y) * sheetW + ox + x) * 4;
        rgba.set([r, g, b, idx === 0 ? 60 : 255], o);
      }
    }
  });
  writePng(join(outDir, 'preview-tiles.png'), sheetW, rowsN * 9, rgba);
}
{
  const w = MW * 8;
  const hh = MH * 8;
  const rgba = new Uint8Array(w * hh * 4);
  for (let ty = 0; ty < MH; ty++) {
    for (let tx = 0; tx < MW; tx++) {
      for (const layer of [ground, mid, over]) {
        const id = layer[at(tx, ty)]!;
        const t = WT[id]!;
        for (let y = 0; y < 8; y++) {
          for (let x = 0; x < 8; x++) {
            const idx = t.tile[y * 8 + x]!;
            if (idx === 0 && layer !== ground) continue;
            const [r, g, b] = rgb15to24(PAL_BG[(idx === 0 ? 0 : t.bank * 16) + idx]!);
            rgba.set([r, g, b, 255], ((ty * 8 + y) * w + tx * 8 + x) * 4);
          }
        }
      }
    }
  }
  writePng(join(outDir, 'preview-map.png'), w, hh, rgba);
}
{
  const n = OBJ.length;
  const w = n * 9;
  const rgba = new Uint8Array(w * 8 * 4);
  OBJ.forEach((t, i) => {
    const bank = i >= OBJ_CURSOR ? 4 : i >= OBJ_BUTTERFLY ? 3 : i >= OBJ_GEM ? 2 : 0;
    for (let y = 0; y < 8; y++) {
      for (let x = 0; x < 8; x++) {
        const idx = t[y * 8 + x]!;
        const [r, g, b] = rgb15to24(PAL_OBJ[bank * 16 + idx]!);
        rgba.set([r, g, b, idx === 0 ? 40 : 255], (y * w + i * 9 + x) * 4);
      }
    }
  });
  writePng(join(outDir, 'preview-obj.png'), w, 8, rgba);
}

console.log(
  `assets: ${WT.length} tiles de mundo, ${FONT.length} de texto, ${OBJ.length} de sprites; ` +
    `${trees} árvores, ${rocks} pedras; perfil com ${Object.keys(tiles).length} entradas`,
);
