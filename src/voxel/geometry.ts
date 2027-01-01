/**
 * Geometria: os objetos feitos de cubos, o terreno, a água e as paredes.
 *
 * Unidade: um píxel do jogo. x cresce para leste, z para sul, y para cima.
 * Cada face aponta para píxeis do atlas (ver atlas.ts), por isso as cores
 * acompanham o jogo sem se mexer na geometria. As faces viradas a norte e
 * para baixo não existem: a câmara está sempre a sul.
 */
import { CELL } from './art';
import type { MetatileArt } from './art';
import { furnitureModel, splitOf } from './furniture';
import type { FurnitureModel, Run } from './furniture';
import { FLAT, GRASS, LEDGE, MASS, OBJECT, StampImage, SUB, WATER } from './shapes';
import type { Shapes, Stamp } from './shapes';
import { shoreDistance } from './meadow';
import type { PaddedRegion } from './region';

/** Partes do atlas. */
export const PART_BOTTOM = 0;
export const PART_ALL = 1;
export const PART_OBJECT = 2;
export const ATLAS_COLUMNS = 64;
export const ATLAS_W = ATLAS_COLUMNS * CELL;
export const ATLAS_PART_H = (1024 / ATLAS_COLUMNS) * CELL;
export const ATLAS_H = ATLAS_PART_H * 3;

/** A água fica um pouco abaixo da margem. */
export const WATER_DROP = 5;

/** Comportamento do vértice no shader. */
export const FLAG_SOLID = 0;
export const FLAG_BLADE = 1;

export interface MeshData {
  position: Float32Array;
  /** Píxeis do atlas, em dezasseis avos. */
  uv: Uint16Array;
  /** Célula do atlas (coluna, linha), sombra 0..255 e comportamento. */
  cell: Uint8Array;
  normal: Int8Array;
  index: Uint32Array;
  /** Topo mais alto, para os limites. */
  height: number;
}

export type V3 = [number, number, number];

export class MeshBuilder {
  private position = new Float32Array(3 * 4096);
  private uv = new Uint16Array(2 * 4096);
  private cell = new Uint8Array(4 * 4096);
  private normal = new Int8Array(4 * 4096);
  private count = 0;
  private top = 0;

  private grow(): void {
    const wider = <T extends Float32Array | Uint16Array | Uint8Array | Int8Array>(a: T): T => {
      const b = new (a.constructor as new (n: number) => T)(a.length * 2);
      b.set(a as never);
      return b;
    };
    this.position = wider(this.position);
    this.uv = wider(this.uv);
    this.cell = wider(this.cell);
    this.normal = wider(this.normal);
  }

  /**
   * Um retângulo: cantos a, b, c, d no sentido contrário ao dos ponteiros do
   * relógio (vistos da frente), com os píxeis [u0, u1] x [v0, v1] de um
   * metatile. a = (u0, v0), b = (u0, v1), c = (u1, v1), d = (u1, v0).
   */
  quad(a: V3, b: V3, c: V3, d: V3, id: number, part: number, u0: number, v0: number, u1: number, v1: number, n: V3, shade: [number, number, number, number] | number = 1, flag = FLAG_SOLID): void {
    if ((this.count + 4) * 2 > this.uv.length) this.grow();
    const col = id % ATLAS_COLUMNS;
    const row = Math.floor(id / ATLAS_COLUMNS) + part * (1024 / ATLAS_COLUMNS);
    const corners = [a, b, c, d];
    const us = [u0, u0, u1, u1];
    const vs = [v0, v1, v1, v0];
    for (let k = 0; k < 4; k++) {
      const i = this.count++;
      const p = corners[k]!;
      this.position[i * 3] = p[0];
      this.position[i * 3 + 1] = p[1];
      this.position[i * 3 + 2] = p[2];
      this.top = Math.max(this.top, p[1]);
      this.uv[i * 2] = Math.round((col * CELL + us[k]!) * 16);
      this.uv[i * 2 + 1] = Math.round((row * CELL + vs[k]!) * 16);
      this.cell[i * 4] = col;
      this.cell[i * 4 + 1] = row;
      this.cell[i * 4 + 2] = Math.round((typeof shade === 'number' ? shade : shade[k]!) * 255);
      this.cell[i * 4 + 3] = flag;
      this.normal[i * 4] = Math.round(n[0] * 127);
      this.normal[i * 4 + 1] = Math.round(n[1] * 127);
      this.normal[i * 4 + 2] = Math.round(n[2] * 127);
    }
  }

  get empty(): boolean {
    return this.count === 0;
  }

  build(): MeshData {
    const quads = this.count / 4;
    const index = new Uint32Array(quads * 6);
    for (let q = 0; q < quads; q++) index.set([q * 4, q * 4 + 1, q * 4 + 2, q * 4, q * 4 + 2, q * 4 + 3], q * 6);
    return {
      position: this.position.slice(0, this.count * 3),
      uv: this.uv.slice(0, this.count * 2),
      cell: this.cell.slice(0, this.count * 4),
      normal: this.normal.slice(0, this.count * 4),
      index,
      height: this.top,
    };
  }
}

const unit = (x: number, y: number, z: number): V3 => {
  const l = Math.hypot(x, y, z) || 1;
  return [x / l, y / l, z / l];
};
export const UP: V3 = [0, 1, 0];
const FRONT: V3 = [0, 0, 1];
const LEFT: V3 = [-1, 0, 0];
const RIGHT: V3 = [1, 0, 0];

// ------------------------------------------------------------------ objetos

/**
 * Geometria de um objeto. A origem é o canto sudoeste da célula da base, ao
 * nível do chão.
 */
export function buildStamp(stamp: Stamp, art: MetatileArt, palette: Uint16Array): MeshData {
  const mesh = new MeshBuilder();
  const image = new StampImage(stamp, art);
  if (image.right > image.left) {
    if (stamp.kind === 'round') buildRound(mesh, image, ROUNDNESS, MAX_HALF_DEPTH);
    // folhas e braços de estátua não são discos: o desenho, só com algum volume
    else if (stamp.kind === 'plant') buildRound(mesh, image, 0.5, 3);
    else if (stamp.kind === 'thin') buildThin(mesh, image);
    else if (stamp.kind === 'furniture') buildFurniture(mesh, image, art, palette);
    else buildHouse(mesh, image, art, palette);
  }
  return mesh.build();
}

/** Metatile e píxel dentro dele, para um píxel da imagem. */
const idAt = (image: StampImage, x: number, y: number) => image.stamp.ids[Math.floor(y / CELL) * image.stamp.w + Math.floor(x / CELL)]!;

/** Um píxel do objeto até três colunas para dentro da borda, numa das duas linhas do cubo. */
function innerPixel(image: StampImage, x: number, y: number, dir: number): [number, number] {
  let best: [number, number] = [x, y];
  let depth = -1;
  for (const line of [y, y + 1]) {
    for (let k = 0; k <= 3; k++) {
      if (!image.at(x + dir * k, line)) continue;
      if (k > depth) [depth, best] = [k, [x + dir * k, line]];
    }
  }
  return best;
}

/** Um dos píxeis do objeto num cubo de 2x2. */
function solidPixel(image: StampImage, x: number, y: number): [number, number] {
  for (const [dx, dy] of [[0, 1], [1, 1], [0, 0], [1, 0]] as const) if (image.at(x + dx, y + dy)) return [x + dx, y + dy];
  return [x, y];
}

const VOXEL = 2;
/** Profundidade de um objeto redondo em relação à largura. */
const ROUNDNESS = 0.86;
const MAX_HALF_DEPTH = 9; // em cubos

/**
 * Sólido de revolução feito de cubos: cada linha da imagem é um disco com a
 * largura que tem no desenho. De frente vê-se exatamente a imagem do jogo.
 */
function buildRound(mesh: MeshBuilder, image: StampImage, roundness: number, most: number): void {
  const cols = Math.ceil(image.w / VOXEL);
  const rows = Math.ceil((image.bottom - image.top) / VOXEL);
  const top = image.bottom - rows * VOXEL;
  const depth: Int8Array[] = [];
  let deepest = 1;
  for (let j = 0; j < rows; j++) {
    const row = new Int8Array(cols);
    const y = top + j * VOXEL;
    const on = (i: number) => image.at(i * 2, y) + image.at(i * 2 + 1, y) + image.at(i * 2, y + 1) + image.at(i * 2 + 1, y + 1) >= 2;
    for (let i = 0; i < cols; ) {
      if (!on(i)) {
        i++;
        continue;
      }
      let end = i;
      while (end < cols && on(end)) end++;
      const r = (end - i) / 2;
      const middle = (i + end) / 2;
      for (let k = i; k < end; k++) {
        const d = Math.sqrt(Math.max(0, r * r - (k + 0.5 - middle) ** 2)) * roundness;
        row[k] = Math.max(1, Math.min(most, Math.round(d)));
        deepest = Math.max(deepest, row[k]!);
      }
      i = end;
    }
    depth.push(row);
  }
  const baseZ = -(image.h - image.bottom) - 1;
  const cz = baseZ - Math.min(deepest * VOXEL, image.stamp.solidRows * 8);
  const empty = new Int8Array(cols);
  const full = (i: number, y: number) => (image.at(i * 2, y) & image.at(i * 2 + 1, y) & image.at(i * 2, y + 1) & image.at(i * 2 + 1, y + 1)) === 1;
  const centre = (image.left + image.right) / 2 / VOXEL;
  const half = (image.right - image.left) / 2 / VOXEL;

  for (let j = 0; j < rows; j++) {
    const row = depth[j]!;
    const above = depth[j - 1] ?? empty;
    const y1 = (rows - j) * VOXEL;
    const y0 = y1 - VOXEL;
    const py = top + j * VOXEL;
    const v0 = py % CELL;
    for (let i = 0; i < cols; ) {
      const d = row[i]!;
      if (!d) {
        i++;
        continue;
      }
      // um cubo na borda, com píxeis transparentes, fica todo da cor de um dos seus
      const whole = full(i, py);
      // corre enquanto a profundidade e a célula forem as mesmas
      let end = i + 1;
      while (whole && end < cols && full(end, py) && row[end] === d && above[end] === above[i] && Math.floor((end * VOXEL) / CELL) === Math.floor((i * VOXEL) / CELL)) end++;
      const id = idAt(image, i * VOXEL, py);
      if (id >= 0) {
        const x0 = i * VOXEL;
        const x1 = end * VOXEL;
        const u0 = x0 % CELL;
        const u1 = u0 + (x1 - x0);
        const z = cz + d * VOXEL;
        const side = ((i + end) / 2 - centre) / half;
        const front = unit(side * 0.75, 0.12, 1);
        const [sx, sy] = whole ? [0, 0] : solidPixel(image, x0, py);
        const solid = whole ? id : idAt(image, sx, sy);
        const su = (sx % CELL) + 0.5;
        const sv = (sy % CELL) + 0.5;
        if (whole) mesh.quad([x0, y1, z], [x0, y0, z], [x1, y0, z], [x1, y1, z], id, PART_OBJECT, u0, v0, u1, v0 + VOXEL, front);
        else mesh.quad([x0, y1, z], [x0, y0, z], [x1, y0, z], [x1, y1, z], solid, PART_OBJECT, su, sv, su, sv, front);
        const a = above[i]!;
        if (a < d) {
          const n = unit(side * 0.35, 1, 0.35);
          const lid = (za: number, zb: number, sa: number, sb: number) =>
            mesh.quad([x0, y1, za], [x0, y1, zb], [x1, y1, zb], [x1, y1, za], solid, PART_OBJECT, whole ? u0 : su, whole ? v0 + 0.5 : sv, whole ? u1 : su, whole ? v0 + 0.5 : sv, n, [sa, sb, sb, sa]);
          if (a === 0) lid(cz - d * VOXEL, z, 1, 1);
          else {
            // o rebordo por baixo da linha de cima apanha menos luz
            lid(cz + a * VOXEL, z, 0.72, 1);
            lid(cz - d * VOXEL, cz - a * VOXEL, 1, 0.72);
          }
        }
        for (const dir of [-1, 1] as const) {
          const edge = dir < 0 ? i : end - 1;
          const next = row[edge + dir] ?? 0;
          if (next >= d) continue;
          const x = dir < 0 ? x0 : x1;
          // a cor vem de um pouco para dentro: na borda há quase sempre um contorno escuro
          const [inner, line] = innerPixel(image, x + (dir < 0 ? 0 : -1), py, -dir);
          const uid = idAt(image, inner, line);
          const u = (inner % CELL) + 0.5;
          const v = (line % CELL) + 0.5;
          const flank = (za: number, zb: number, n: V3) => {
            if (dir < 0) mesh.quad([x, y1, za], [x, y0, za], [x, y0, zb], [x, y1, zb], uid, PART_OBJECT, u, v, u, v, n);
            else mesh.quad([x, y1, zb], [x, y0, zb], [x, y0, za], [x, y1, za], uid, PART_OBJECT, u, v, u, v, n);
          };
          if (next === 0) flank(cz - d * VOXEL, z, unit(dir, 0.12, 0.35));
          else {
            flank(cz + next * VOXEL, z, unit(dir, 0.12, 0.45));
            flank(cz - d * VOXEL, cz - next * VOXEL, unit(dir, 0.12, -0.2));
          }
        }
      }
      i = end;
    }
  }
}

const THICKNESS = 4;

/** Cerca, placa: a imagem recortada, com alguma espessura. */
function buildThin(mesh: MeshBuilder, image: StampImage): void {
  const z1 = -(image.h - image.bottom) - Math.min(7, image.stamp.solidRows * 8 - 1) + THICKNESS / 2;
  const z0 = z1 - THICKNESS;
  const done = new Uint8Array(image.w * image.h);
  const height = (y: number) => image.bottom - y;
  for (let y = image.top; y < image.bottom; y++) {
    for (let x = image.left; x < image.right; x++) {
      if (!image.at(x, y)) continue;
      const id = idAt(image, x, y);
      if (id < 0) continue;
      const u = x % CELL;
      const v = y % CELL;
      // frente: o maior retângulo que ainda não foi feito, sem sair da célula
      if (!done[y * image.w + x]) {
        let w = 1;
        while (u + w < CELL && image.at(x + w, y) && !done[y * image.w + x + w]) w++;
        let h = 1;
        grow: while (v + h < CELL && y + h < image.bottom) {
          for (let k = 0; k < w; k++) if (!image.at(x + k, y + h) || done[(y + h) * image.w + x + k]) break grow;
          h++;
        }
        for (let j = 0; j < h; j++) for (let k = 0; k < w; k++) done[(y + j) * image.w + x + k] = 1;
        mesh.quad([x, height(y), z1], [x, height(y + h), z1], [x + w, height(y + h), z1], [x + w, height(y), z1], id, PART_OBJECT, u, v, u + w, v + h, FRONT);
      }
      if (!image.at(x, y - 1) && (u === 0 || !image.at(x - 1, y) || image.at(x - 1, y - 1))) {
        let w = 1;
        while (u + w < CELL && image.at(x + w, y) && !image.at(x + w, y - 1)) w++;
        mesh.quad([x, height(y), z0], [x, height(y), z1], [x + w, height(y), z1], [x + w, height(y), z0], id, PART_OBJECT, u, v + 0.5, u + w, v + 0.5, UP);
      }
      for (const dir of [-1, 1] as const) {
        if (image.at(x + dir, y) || (v !== 0 && image.at(x, y - 1) && !image.at(x + dir, y - 1))) continue;
        let h = 1;
        while (v + h < CELL && image.at(x, y + h) && !image.at(x + dir, y + h)) h++;
        const ex = dir < 0 ? x : x + 1;
        if (dir < 0) mesh.quad([ex, height(y), z0], [ex, height(y + h), z0], [ex, height(y + h), z1], [ex, height(y), z1], id, PART_OBJECT, u + 0.5, v, u + 0.5, v + h, LEFT);
        else mesh.quad([ex, height(y), z1], [ex, height(y + h), z1], [ex, height(y + h), z0], [ex, height(y), z0], id, PART_OBJECT, u + 0.5, v, u + 0.5, v + h, RIGHT);
      }
    }
  }
}

/**
 * Põe um retângulo da imagem numa superfície: `at(s, t)` dá o ponto para a
 * fração horizontal s e vertical t. Corta-se nos limites das células, que no
 * atlas não estão juntas.
 */
/** O que está desenhado na parede partilha tiles com ela: recorta-se pela geometria, não pela cor. */
const partOf = (image: StampImage) => (image.stamp.inset ? PART_ALL : PART_OBJECT);

function panel(mesh: MeshBuilder, image: StampImage, x0: number, y0: number, x1: number, y1: number, at: (s: number, t: number) => V3, n: V3, shade = 1): void {
  const part = partOf(image);
  for (let y = y0; y < y1; ) {
    const ye = Math.min(y1, (Math.floor(y / CELL) + 1) * CELL);
    for (let x = x0; x < x1; ) {
      const xe = Math.min(x1, (Math.floor(x / CELL) + 1) * CELL);
      const id = idAt(image, x, y);
      if (id >= 0) {
        const s0 = (x - x0) / (x1 - x0);
        const s1 = (xe - x0) / (x1 - x0);
        const t0 = (y - y0) / (y1 - y0);
        const t1 = (ye - y0) / (y1 - y0);
        const u = x % CELL;
        const v = y % CELL;
        mesh.quad(at(s0, t0), at(s0, t1), at(s1, t1), at(s1, t0), id, part, u, v, u + (xe - x), v + (ye - y), n, shade);
      }
      x = xe;
    }
    y = ye;
  }
}

/**
 * Um móvel lido coluna a coluna (ver furniture.ts). O tampo é o próprio
 * desenho, deitado; a frente, o próprio desenho, de pé: visto a 45 graus é a
 * imagem do jogo. Os lados não estão desenhados: levam a cor da ponta da frente.
 */
function buildFurniture(mesh: MeshBuilder, image: StampImage, art: MetatileArt, palette: Uint16Array): void {
  const model = furnitureModel(image, art, palette);
  const { columns, left, h } = model;
  const same = (a: Run[], b: Run[] | undefined) => b !== undefined && a.length === b.length && a.every((r, i) => r.top === b[i]!.top && r.foot === b[i]!.foot && r.height === b[i]!.height && r.back === b[i]!.back);
  /** Para onde está virada a frente: numa peça redonda, a base vai recuando para os lados. */
  const facing = (i: number, run: Run): V3 => {
    const reach = (dir: -1 | 1) => {
      let foot = run.foot;
      let k = 0;
      while (k < 4) {
        const next = columns[i + dir * (k + 1)]?.find((r) => Math.abs(r.foot - foot) <= 5);
        if (!next) break;
        foot = next.foot;
        k++;
      }
      return [foot, k] as const;
    };
    const [west, a] = reach(-1);
    const [east, b] = reach(1);
    return a + b ? unit((west - east) / (a + b), 0, 1) : FRONT;
  };
  for (let i = 0; i < columns.length; ) {
    let end = i + 1;
    while (end < columns.length && same(columns[i]!, columns[end])) end++;
    const x0 = left + i;
    const x1 = left + end;
    for (const run of columns[i]!) {
      const split = splitOf(run);
      panel(mesh, image, x0, split, x1, run.foot, (s, t) => [x0 + (x1 - x0) * s, run.height * (1 - t), run.foot - h], facing((i + end - 1) >> 1, run));
      if (split <= run.top) {
        // só frente: a primeira linha por dentro do contorno, esticada para trás
        const line = Math.min(run.top + 1, run.foot - 1);
        panel(mesh, image, x0, line, x1, line + 1, (s, t) => [x0 + (x1 - x0) * s, run.height, run.back - h + (run.foot - run.back) * t], UP);
        continue;
      }
      const drawn = run.top + run.height;
      const flat = (y0: number, y1: number, z: number) => panel(mesh, image, x0, y0, x1, y1, (s, t) => [x0 + (x1 - x0) * s, run.height, z - h + (y1 - y0) * t], UP);
      const missing = drawn - run.back;
      if (missing <= 0 || split - run.top < 3) {
        flat(run.top, split, drawn);
        for (let z = drawn; z > run.back; z--) flat(split - 1, split, z - 1);
        continue;
      }
      // o que falta para trás: o contorno recua e as linhas a seguir repetem-se
      const inner = run.top + 1;
      flat(inner, split, drawn + 1);
      flat(run.top, inner, run.back);
      const rows = Math.min(6, split - inner - 1);
      for (let z = drawn + 1; z > run.back + 1; z -= rows) {
        const n = Math.min(rows, z - run.back - 1);
        flat(inner, inner + n, z - n);
      }
    }
    i = end;
  }
  const seen = new Map<number, number>();
  const brightness = (x: number, run: Run) => {
    const key = x * 4096 + run.foot;
    let sum = seen.get(key);
    if (sum === undefined) {
      sum = 0;
      for (let y = splitOf(run); y < run.foot; y++) {
        if (!image.at(x, y)) continue;
        const c = palette[art.color(idAt(image, x, y), (y % CELL) * CELL + (x % CELL))]!;
        sum += (c & 31) + ((c >> 5) & 31) + ((c >> 10) & 31);
      }
      seen.set(key, (sum /= Math.max(1, run.height)));
    }
    return sum;
  };
  for (let i = 0; i < columns.length; i++) {
    for (const run of columns[i]!) for (const dir of [-1, 1] as const) sideWalls(mesh, image, model, brightness, facing(i, run), i, run, dir);
  }
}

/** Paredes viradas a oeste ou a leste, onde a coluna do lado é mais baixa ou não há. */
function sideWalls(mesh: MeshBuilder, image: StampImage, model: FurnitureModel, brightness: (x: number, run: Run) => number, facing: V3, i: number, run: Run, dir: -1 | 1): void {
  const { columns, left, h } = model;
  const beside = columns[i + dir] ?? [];
  const low = (z: number) => {
    let most = 0;
    for (const r of beside) if (z >= r.back && z < r.foot) most = Math.max(most, r.height);
    return most;
  };
  // a cor vem de uma só coluna da frente, junto à aresta e sem a do contorno
  let cloth = i;
  let light = -1;
  // o vão por baixo do tampo vê-se também de lado
  let gap = 0;
  let leg = 0;
  for (let k = 0; k < 14; k++) {
    const next = columns[i - dir * k]?.find((r) => r.foot === run.foot && r.height === run.height);
    if (!next) break;
    if (k >= 1 && k <= 4) {
      const l = brightness(i - dir * k + left, run);
      if (l > light + 1) [light, cloth] = [l, i - dir * k];
    }
    if (next.gap > 1 && !gap) [gap, leg] = [next.gap, Math.max(2, k)];
  }
  const x = left + i + (dir > 0 ? 1 : 0);
  let n = dir < 0 ? LEFT : RIGHT;
  /** Tira da parede entre z0 e z1, linhas y0 a y1 do desenho, com a cor da coluna `column`. */
  const strip = (column: number, z0: number, z1: number, y0: number, y1: number) => {
    if (z1 <= z0 || y1 <= y0) return;
    const u = column + left;
    const y = (t: number) => run.foot - y0 - (y1 - y0) * t;
    const [a, b] = dir < 0 ? [z0 - h, z1 - h] : [z1 - h, z0 - h];
    for (let from = y0; from < y1; ) {
      const to = Math.min(y1, (Math.floor(from / CELL) + 1) * CELL);
      const id = idAt(image, u, from);
      const [t0, t1] = [(from - y0) / (y1 - y0), (to - y0) / (y1 - y0)];
      const v = from % CELL;
      if (id >= 0) mesh.quad([x, y(t0), a], [x, y(t1), a], [x, y(t1), b], [x, y(t0), b], id, partOf(image), (u % CELL) + 0.5, v, (u % CELL) + 0.5, v + (to - from), n, 0.9);
      from = to;
    }
  };
  for (let z = run.foot; z > run.back; ) {
    const base = low(z - 1);
    let end = z - 1;
    while (end > run.back && low(end - 1) === base) end--;
    if (base < run.height) {
      // os degraus de uma curva são a própria curva
      n = z === run.foot && z - end <= 5 && facing[0] * dir > 0 ? facing : dir < 0 ? LEFT : RIGHT;
      const top = splitOf(run);
      const bottom = run.foot - Math.max(base, gap);
      // a aresta de trás leva o contorno, como a da frente já tem
      const outline = end === run.back && z - end >= 6 ? 1 : 0;
      strip(cloth, end + outline, z, top, bottom);
      if (outline) strip(i, end, end + 1, top, bottom);
      if (gap && base < gap) {
        strip(cloth, z - leg, z, bottom, run.foot - base);
        if (z - end > leg * 3) strip(cloth, end, end + leg, bottom, run.foot - base);
      }
    }
    z = end;
  }
}

/** Casas: frente a direito, telhado inclinado, e lados. */
function buildHouse(mesh: MeshBuilder, image: StampImage, art: MetatileArt, palette: Uint16Array): void {
  const split = splitRow(image, art, palette);
  const wall = extent(image, split, image.bottom);
  const upper = split > image.top ? extent(image, image.top, split) : wall;
  const z1 = -(image.h - image.bottom);
  const wallH = image.bottom - split;
  const upperH = split - image.top;
  const pitched = upperH >= 20 && upper[1] - upper[0] >= 40;
  const rise = pitched ? upperH * 0.6 : 0;
  const run = pitched ? upperH * 0.8 : upperH;
  const depth = Math.max(image.stamp.solidRows * CELL - 4, run + (pitched ? 10 : 0));

  panel(mesh, image, wall[0], split, wall[1], image.bottom, (s, t) => [wall[0] + (wall[1] - wall[0]) * s, wallH * (1 - t), z1], FRONT);

  // lados: a primeira coluna de células da frente, repetida pela profundidade
  const [plainX, plainY] = commonPixel(image, art, wall[0], split, wall[1], image.bottom);
  // sem a coluna do contorno, que se repetiria a cada faixa
  const strip = Math.min(CELL - (wall[0] % CELL) - 2, Math.floor((wall[1] - wall[0]) / 2) - 1, 14);
  for (const dir of [-1, 1] as const) {
    const x = dir < 0 ? wall[0] : wall[1];
    const from = dir < 0 ? wall[0] + 1 : wall[1] - 1 - strip;
    for (let d = 0; d < depth; d += strip) {
      const w = Math.min(strip, depth - d);
      const near = z1 - d;
      // visto de fora: no lado esquerdo o fundo está à esquerda
      if (dir < 0) panel(mesh, image, from, split, from + w, image.bottom, (s, t) => [x, wallH * (1 - t), near - w + w * s], LEFT, 0.94);
      else panel(mesh, image, from, split, from + w, image.bottom, (s, t) => [x, wallH * (1 - t), near - w * s], RIGHT, 0.94);
    }
    if (pitched) {
      // empena: triângulo da cor da parede
      const id = idAt(image, plainX, plainY);
      const u = (plainX % CELL) + 0.5;
      const v = (plainY % CELL) + 0.5;
      const n = dir < 0 ? LEFT : RIGHT;
      const front: V3 = [x, wallH, z1];
      const peak: V3 = [x, wallH + rise, z1 - run];
      const back: V3 = [x, wallH, z1 - depth];
      if (id >= 0) mesh.quad(dir < 0 ? back : front, dir < 0 ? front : back, peak, peak, id, PART_OBJECT, u, v, u, v, n, 0.94);
    }
  }

  if (upperH <= 0) return;
  const [l, r] = upper;
  if (pitched) {
    const over = 2; // o beiral avança um pouco
    const slope = rise / run;
    const n = unit(0, 1, slope);
    panel(mesh, image, l, image.top, r, split, (s, t) => [l + (r - l) * s, wallH + rise * (1 - t) - slope * over * t, z1 - run * (1 - t) + over * t], n);
    // a água de trás, que só conta para a sombra e para câmaras baixas
    panel(mesh, image, l, image.top, r, split, (s, t) => [r - (r - l) * s, wallH + rise * (1 - t), z1 - run - (depth - run) * t], unit(0, 1, -rise / (depth - run)), 0.85);
  } else {
    panel(mesh, image, l, image.top, r, split, (s, t) => [l + (r - l) * s, wallH, z1 - depth + depth * t], UP);
  }
}

/** Um píxel da cor mais comum de uma zona da imagem. */
function commonPixel(image: StampImage, art: MetatileArt, x0: number, y0: number, x1: number, y1: number): [number, number] {
  const seen = new Map<number, { n: number; at: [number, number] }>();
  let best: { n: number; at: [number, number] } = { n: 0, at: [x0, y0] };
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      if (!image.at(x, y)) continue;
      const c = art.color(idAt(image, x, y), (y % CELL) * CELL + (x % CELL));
      let e = seen.get(c);
      if (!e) seen.set(c, (e = { n: 0, at: [x, y] }));
      if (++e.n > best.n) best = e;
    }
  }
  return best.at;
}

/** Primeira e última coluna com píxeis em pelo menos metade das linhas pedidas. */
function extent(image: StampImage, y0: number, y1: number): [number, number] {
  let l = -1;
  let r = -1;
  for (let x = image.left; x < image.right; x++) {
    let n = 0;
    for (let y = y0; y < y1; y++) n += image.at(x, y);
    if (n * 2 < y1 - y0) continue;
    if (l < 0) l = x;
    r = x + 1;
  }
  return l < 0 ? [image.left, image.right] : [l, r];
}

/** Linha onde acaba o telhado e começa a frente: onde a cor mais muda. */
function splitRow(image: StampImage, art: MetatileArt, palette: Uint16Array): number {
  const h = image.bottom - image.top;
  const rows: V3[] = [];
  for (let y = image.top; y < image.bottom; y++) {
    const sum: V3 = [0, 0, 0];
    let n = 0;
    for (let x = image.left; x < image.right; x++) {
      if (!image.at(x, y)) continue;
      const id = idAt(image, x, y);
      const c = palette[art.color(id, (y % CELL) * CELL + (x % CELL))]!;
      sum[0] += c & 31;
      sum[1] += (c >> 5) & 31;
      sum[2] += (c >> 10) & 31;
      n++;
    }
    rows.push(n ? [sum[0] / n, sum[1] / n, sum[2] / n] : [0, 0, 0]);
  }
  const mean = (a: number, b: number): V3 => {
    const m: V3 = [0, 0, 0];
    const from = Math.max(0, a);
    const to = Math.min(rows.length, b);
    for (let i = from; i < to; i++) for (let k = 0; k < 3; k++) m[k]! += rows[i]![k]! / Math.max(1, to - from);
    return m;
  };
  const least = Math.min(h * 0.3, image.stamp.door ? 21 : 14);
  const most = h * 0.72;
  const fallback = h * 0.45;
  let best = -1;
  let bestScore = 0;
  for (let wall = Math.ceil(least); wall <= most; wall++) {
    const y = h - wall;
    const a = mean(y - 5, y);
    const b = mean(y + 1, y + 6);
    const change = Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
    // entre empates, fica mais perto do que é costume
    const score = change - Math.abs(wall - fallback) * 0.06;
    if (score > bestScore) {
      bestScore = score;
      best = wall;
    }
  }
  return image.bottom - Math.round(bestScore > 1.5 && best > 0 ? best : fallback);
}

// ------------------------------------------------------------------- terreno

export interface TerrainMeshes {
  ground: MeshData | null;
  water: MeshData | null;
  grass: MeshData | null;
}

/** Chão, falésias, degraus, paredes de sala, água e relva alta das células próprias. */
export function buildTerrain(region: PaddedRegion, shapes: Shapes, only?: (x: number, y: number) => boolean): TerrainMeshes {
  const { w, h, cells, own, unknown, x0, y0 } = region;
  const { kind, heights, floor, tall, wall } = shapes;
  const ground = new MeshBuilder();
  const water = new MeshBuilder();
  const grass = new MeshBuilder();
  const W = w * SUB;
  const S = CELL / SUB;
  const cellHeight = (x: number, y: number) => heights[y * SUB * W + x * SUB]!;
  /** Altura de uma coluna, com a água no seu nível; fora da região não há desnível. */
  const heightAt = (sx: number, sy: number, fallback: number): number => {
    if (sx < 0 || sy < 0 || sx >= W || sy >= h * SUB) return fallback;
    const i = Math.floor(sy / SUB) * w + Math.floor(sx / SUB);
    if (unknown[i]) return fallback;
    const v = heights[sy * W + sx]!;
    return kind[i] === WATER ? v - WATER_DROP : v;
  };
  let shore: Float32Array | null = null;
  const isTall = (x: number, y: number) => (x >= 0 && y >= 0 && x < w && y < h ? tall[y * w + x]! : 0);

  // altura de cada célula plana; NaN nas que têm relevo próprio
  const plain = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const v = cellHeight(x, y);
      let same = kind[y * w + x] !== WATER;
      for (let sy = 0; sy < SUB && same; sy++) for (let sx = 0; sx < SUB; sx++) if (heights[(y * SUB + sy) * W + x * SUB + sx] !== v) same = false;
      plain[y * w + x] = same ? v : NaN;
    }
  }
  /** O vizinho está ao mesmo nível, sem nada que se veja entre os dois? */
  const level = (x: number, y: number, v: number) => x < 0 || y < 0 || x >= w || y >= h || unknown[y * w + x] === 1 || plain[y * w + x] === v;

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (!own[i] || wall[i] || (only && !only(x + x0, y + y0))) continue;
      const id = cells[i]! & 0x3ff;
      const k = kind[i]!;
      const wx = (x + x0) * CELL;
      const wz = (y + y0) * CELL;
      const base = cellHeight(x, y);
      if (k === WATER) {
        const top = base - WATER_DROP;
        // a distância à margem vai em cada canto, em meios píxeis; perto dela a célula parte-se em quatro
        shore ??= shoreDistance(w, h, (cx, cy) => (unknown[cy * w + cx] ? null : kind[cy * w + cx] === WATER));
        const far = (i2: number, j: number) => Math.min(1, shore![(y * 2 + j) * (w * 2 + 1) + x * 2 + i2]! / 127.5);
        const size = Math.min(far(0, 0), far(2, 0), far(0, 2), far(2, 2)) * 127.5 > 3 * CELL ? 2 : 1;
        for (let j = 0; j < 2; j += size) {
          for (let i2 = 0; i2 < 2; i2 += size) {
            const [ax, az, bx, bz] = [i2 * 8, j * 8, (i2 + size) * 8, (j + size) * 8];
            water.quad([wx + ax, top, wz + az], [wx + ax, top, wz + bz], [wx + bx, top, wz + bz], [wx + bx, top, wz + az], id, PART_ALL, ax, az, bx, bz, UP, [far(i2, j), far(i2, j + size), far(i2 + size, j + size), far(i2 + size, j)]);
          }
        }
        continue;
      }
      const under = k === OBJECT ? floor[i]! : -1;
      const src = under >= 0 ? under : id;
      const part = k === OBJECT && under < 0 ? PART_BOTTOM : PART_ALL;
      // escurecido nos cantos junto a coisas altas
      const corner = (cx: number, cy: number) => 1 - 0.1 * (isTall(cx - 1, cy - 1) + isTall(cx, cy - 1) + isTall(cx - 1, cy) + isTall(cx, cy));
      const shade: [number, number, number, number] = k === MASS ? [1, 1, 1, 1] : [corner(x, y), corner(x, y + 1), corner(x + 1, y + 1), corner(x + 1, y)];

      if (k === GRASS) {
        for (const [z, v] of [[5, 0], [13, 8]] as const) {
          const hh = 11;
          // em quatro troços, para se poder dobrar só à volta de um pé; a sombra a 0 marca a raiz
          for (let u = 0; u < CELL; u += 4) {
            grass.quad([wx + u, base + hh, wz + z], [wx + u, base, wz + z], [wx + u + 4, base, wz + z], [wx + u + 4, base + hh, wz + z], id, PART_ALL, u, v, u + 4, v + 8, unit(0, 1, 0.6), [1, 0, 0, 1], FLAG_BLADE);
          }
        }
      }
      const flat = plain[i] === base;
      if (flat) {
        ground.quad([wx, base, wz], [wx, base, wz + CELL], [wx + CELL, base, wz + CELL], [wx + CELL, base, wz], src, part, 0, 0, CELL, CELL, UP, shade);
        if (level(x, y + 1, base) && level(x - 1, y, base) && level(x + 1, y, base)) continue;
      }

      for (let sy = 0; sy < SUB; sy++) {
        for (let sx = 0; sx < SUB; ) {
          const gx = x * SUB + sx;
          const gy = y * SUB + sy;
          const v = heights[gy * W + gx]!;
          const south = heightAt(gx, gy + 1, v);
          let run = 1;
          while (sx + run < SUB && heights[gy * W + gx + run] === v && heightAt(gx + run, gy + 1, v) === south) run++;
          const px0 = wx + sx * S;
          const px1 = px0 + run * S;
          const pz0 = wz + sy * S;
          const pz1 = pz0 + S;
          const drop = v - south;
          // o piso e a frente dividem entre si os píxeis desta fila
          const tread = drop > 0 && drop <= CELL ? S * (S / (S + drop)) : S;
          const u0 = sx * S;
          const u1 = u0 + run * S;
          if (!flat) ground.quad([px0, v, pz0], [px0, v, pz1], [px1, v, pz1], [px1, v, pz0], src, part, u0, sy * S, u1, sy * S + tread, UP);
          if (drop > 0) {
            if (drop <= CELL) {
              const v0 = flat ? (sy + 1) * S - 0.5 : sy * S + tread;
              ground.quad([px0, v, pz1], [px0, south, pz1], [px1, south, pz1], [px1, v, pz1], src, part, u0, v0, u1, Math.max(v0, (sy + 1) * S - (flat ? 0.5 : 0)), FRONT, flat ? 0.8 : 1);
            } else cliff(ground, px0, px1, pz1, south, v, src, part, u0, u1);
          }
          sx += run;
        }
        // lados
        for (let sx = 0; sx < SUB; sx++) {
          const gx = x * SUB + sx;
          const gy = y * SUB + sy;
          const v = heights[gy * W + gx]!;
          for (const dir of [-1, 1] as const) {
            const next = heightAt(gx + dir, gy, v);
            if (next >= v) continue;
            const ex = wx + (dir < 0 ? sx : sx + 1) * S;
            const u = sx * S + S / 2;
            const za = wz + sy * S;
            const zb = za + S;
            const v0 = sy * S;
            if (dir < 0) ground.quad([ex, v, za], [ex, next, za], [ex, next, zb], [ex, v, zb], src, part, u, v0, u, v0 + S, LEFT, 0.92);
            else ground.quad([ex, v, zb], [ex, next, zb], [ex, next, za], [ex, v, za], src, part, u, v0, u, v0 + S, RIGHT, 0.92);
          }
        }
      }
    }
  }

  // parede do fundo das salas
  const { inset } = shapes;
  for (const c of shapes.walls) {
    const wx = (c.x + x0) * CELL;
    const z = (c.to + y0) * CELL;
    for (let y = c.from; y < c.to; y++) {
      const i = y * w + c.x;
      const top = (c.to - y) * CELL;
      const paper = shapes.paper.get(i);
      const back = z - inset;
      ground.quad([wx, top, back], [wx, top - CELL, back], [wx + CELL, top - CELL, back], [wx + CELL, top, back], paper ?? cells[i]! & 0x3ff, paper === undefined && kind[i] === OBJECT ? PART_BOTTOM : PART_ALL, 0, 0, CELL, CELL, FRONT);
    }
    if (!inset || c.to >= region.h) continue;
    // o chão que aparece entre a parede recuada e a primeira fila da sala
    const i = c.to * w + c.x;
    const m = shapes.floor[i]! >= 0 ? shapes.floor[i]! : cells[i]! & 0x3ff;
    ground.quad([wx, 0, z - inset], [wx, 0, z], [wx + CELL, 0, z], [wx + CELL, 0, z - inset], m, PART_BOTTOM, 0, CELL - inset, CELL, CELL, UP, [0.72, 0.94, 0.94, 0.72]);
  }
  return { ground: ground.empty ? null : ground.build(), water: water.empty ? null : water.build(), grass: grass.empty ? null : grass.build() };
}

/** Face alta: a textura da célula repete-se de alto a baixo. */
function cliff(mesh: MeshBuilder, x0: number, x1: number, z: number, low: number, high: number, id: number, part: number, u0: number, u1: number): void {
  for (let top = high; top > low; top -= CELL) {
    const bottom = Math.max(low, top - CELL);
    mesh.quad([x0, top, z], [x0, bottom, z], [x1, bottom, z], [x1, top, z], id, part, u0, 0, u1, top - bottom, FRONT);
  }
}

export { FLAT, LEDGE };
