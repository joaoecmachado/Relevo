/**
 * Vistoria: percorre um mapa já analisado e procura o que ficou mal, sem ser
 * preciso ninguém olhar. Serve os testes e a verificação que cada pessoa pode
 * fazer ao seu próprio jogo, no seu aparelho.
 *
 * Nada do que sai daqui são gráficos: só posições, medidas e contagens.
 */
import { CELL } from './art';
import type { MetatileArt } from './art';
import { ATLAS_COLUMNS, buildStamp, PART_ALL, PART_BOTTOM } from './geometry';
import type { MeshData } from './geometry';
import type { PaddedRegion } from './region';
import { furnitureModel } from './furniture';
import type { FurnitureModel } from './furniture';
import { surfaceOf } from './games';
import { FLAT, LEDGE, MASS, OBJECT, StampImage, WATER } from './shapes';
import type { Shapes, Stamp } from './shapes';
import { LAYER_NORMAL } from './tileset';

/** O que pode estar mal, do mais ao menos grave. */
export type Fault =
  /** A análise rebentou. */
  | 'error'
  /** Falta um bocado da parede do fundo. */
  | 'wall-gap'
  /** Dentro de casa, móveis que se fundiram num bloco de terreno. */
  | 'lump'
  /** Um objeto sólido em cima de chão por onde se anda. */
  | 'in-the-way'
  /** Visto a 45 graus não é o que o jogo desenha. */
  | 'mismatch'
  /** Muito mais alto do que largo: quase sempre uma coluna mal separada. */
  | 'tower'
  /** Uma coisa sólida que ficou pintada no chão. */
  | 'flat'
  /** Um móvel cuja altura não se vê em lado nenhum: levou a de uma mesa. */
  | 'guess';

export interface Finding {
  fault: Fault;
  /** Célula do mapa. */
  x: number;
  y: number;
  /** Quantas células, ou que fração, conforme o caso. */
  size: number;
  /** Metatiles envolvidos, para se saber de que se está a falar sem o mostrar. */
  ids: number[];
}

/** Fração dos píxeis de um objeto que, vistos a 45 graus, não são os do desenho. */
export function mismatchAt45(stamp: Stamp, art: MetatileArt, mesh: MeshData): number {
  const image = new StampImage(stamp, art);
  const { w, h } = image;
  const near = new Float32Array(w * h).fill(-Infinity);
  const seen = new Int16Array(w * h).fill(-1);
  const { position: p, uv, cell, index } = mesh;
  for (let q = 0; q < index.length; q += 6) {
    const a = index[q]! & ~3;
    const c = a + 2;
    const xa = p[a * 3]!, xc = p[c * 3]!;
    const ra = p[a * 3 + 2]! - p[a * 3 + 1]! + h, rc = p[c * 3 + 2]! - p[c * 3 + 1]! + h;
    const da = p[a * 3 + 2]! + p[a * 3 + 1]!, dc = p[c * 3 + 2]! + p[c * 3 + 1]!;
    if (Math.abs(xc - xa) < 0.01 || Math.abs(rc - ra) < 0.01) continue; // de lado não se vê
    const column = cell[a * 4]!;
    const row = cell[a * 4 + 1]!;
    const part = Math.floor(row / (1024 / ATLAS_COLUMNS));
    const id = (row % (1024 / ATLAS_COLUMNS)) * ATLAS_COLUMNS + column;
    const mask = part === PART_ALL || part === PART_BOTTOM ? null : art.mask(id);
    for (let y = Math.max(0, Math.ceil(Math.min(ra, rc) - 0.5)); y < Math.min(h, Math.max(ra, rc) - 0.5); y++) {
      const t = (y + 0.5 - ra) / (rc - ra);
      for (let x = Math.max(0, Math.ceil(Math.min(xa, xc) - 0.5)); x < Math.min(w, Math.max(xa, xc) - 0.5); x++) {
        const s = (x + 0.5 - xa) / (xc - xa);
        const u = Math.min(CELL - 1, Math.floor((uv[a * 2]! + (uv[c * 2]! - uv[a * 2]!) * s) / 16 - column * CELL));
        const v = Math.min(CELL - 1, Math.floor((uv[a * 2 + 1]! + (uv[c * 2 + 1]! - uv[a * 2 + 1]!) * t) / 16 - row * CELL));
        const i = v * CELL + u;
        if (u < 0 || v < 0 || (mask && !mask[i])) continue;
        const depth = da + (dc - da) * t;
        if (depth <= near[y * w + x]!) continue;
        near[y * w + x] = depth;
        seen[y * w + x] = art.color(id, i);
      }
    }
  }
  let drawn = 0;
  let wrong = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (!image.at(x, y)) continue;
      drawn++;
      const id = stamp.ids[Math.floor(y / CELL) * stamp.w + Math.floor(x / CELL)]!;
      if (seen[y * w + x] !== art.color(id, (y % CELL) * CELL + (x % CELL))) wrong++;
    }
  }
  return drawn ? wrong / drawn : 0;
}

const STEP = 4;
/** Chão ocupado por uma malha, em quadrados de STEP píxeis: a altura de cada um. */
function footprint(mesh: MeshData): Map<string, number> {
  const out = new Map<string, number>();
  const { position: p, normal, index } = mesh;
  for (let q = 0; q < index.length; q += 6) {
    const a = index[q]! & ~3;
    if (normal[a * 4 + 1]! < 60) continue; // só o que está virado para cima
    const xs = [0, 1, 2, 3].map((k) => p[(a + k) * 3]!);
    const zs = [0, 1, 2, 3].map((k) => p[(a + k) * 3 + 2]!);
    const y = Math.min(...[0, 1, 2, 3].map((k) => p[(a + k) * 3 + 1]!));
    for (let z = Math.floor(Math.min(...zs) / STEP); z * STEP + STEP / 2 < Math.max(...zs); z++) {
      if (z * STEP + STEP / 2 < Math.min(...zs)) continue;
      for (let x = Math.floor(Math.min(...xs) / STEP); x * STEP + STEP / 2 < Math.max(...xs); x++) {
        if (x * STEP + STEP / 2 < Math.min(...xs)) continue;
        const key = `${x},${z}`;
        out.set(key, Math.max(out.get(key) ?? 0, y));
      }
    }
  }
  return out;
}

/**
 * Um objeto descrito por medidas, para se poder afinar as regras sem o ver:
 * que tamanho tem, o que o jogo diz que é e como foi lido. Não dá para o
 * desenhar a partir daqui.
 */
export interface ShapeNote {
  kind: string;
  /** Células de largura e de altura, filas que ocupam chão, filas sobre a parede. */
  cells: [number, number, number, number];
  /** Limites do desenho, em píxeis: esquerda, cimo, direita, base. */
  box: [number, number, number, number];
  /** Quanto desses limites está preenchido. */
  fill: number;
  form?: string | undefined;
  /** Comportamentos das células, tal como o jogo os numera. */
  behaviors: number[];
  ids: number[];
  height: number;
  /** Móveis: [coluna onde começa, altura, fundo] de cada troço, e se a altura se viu ou foi adivinhada. */
  parts?: [number, number, number][];
  sure?: boolean;
  /** Divisória de uma sala, e a altura que lhe foi dada. */
  rise?: number | undefined;
  /** Primeiro sítio onde aparece, e quantas vezes neste mapa. */
  x: number;
  y: number;
  n: number;
}

/** Em que deu cada célula sólida do mapa, em contagens, e como se leu a parede. */
export interface Outcome {
  wall: number;
  furnished: number;
  object: number;
  mass: number;
  water: number;
  /** Sólidas sem nada desenhado que se distinga do chão. */
  bare: number;
  /** Colunas de parede com cada altura, em células. */
  heights: Record<string, number>;
  inset: number;
  strips: number[][];
  /** Metatiles que ficaram como terreno (até 60). */
  terrain: number[];
  /** Dentro de casa: colunas em que não se leu parede, por razão e altura em células. */
  refused: Record<string, number>;
  /** Divisórias: alturas medidas, e em quantos píxeis de largura cada uma. */
  rises: Record<string, number>;
  /**
   * O que ficou por explicar: os metatiles sólidos que mais vezes não deram
   * objeto nenhum. De cada um: número, células, quantas cores tem, quantos dos
   * quatro cantos usam tiles de chão, quantos píxeis se tomaram por objeto e
   * quantos tem na camada de cima, e o tipo que o jogo lhe dá.
   */
  doubts: [number, number, number, number, number, number, number][];
}

export interface Inspection {
  outcome: Outcome;
  shapes: Map<string, ShapeNote>;
  findings: Finding[];
  /** Objetos de cada feitio. */
  pieces: Record<string, number>;
  triangles: number;
}

function describe(stamp: Stamp, image: StampImage, model: FurnitureModel | null, mesh: MeshData, art: MetatileArt, x: number, y: number): ShapeNote {
  const { left, top, right, bottom } = image;
  let drawn = 0;
  for (let j = top; j < bottom; j++) for (let i = left; i < right; i++) drawn += image.at(i, j);
  const ids = [...new Set(stamp.ids)].filter((m) => m >= 0);
  const note: ShapeNote = {
    kind: stamp.kind,
    cells: [stamp.w, stamp.h, stamp.solidRows, stamp.wallRows],
    box: right > left ? [left, top, right, bottom] : [0, 0, 0, 0],
    fill: right > left ? drawn / ((right - left) * (bottom - top)) : 0,
    form: stamp.form,
    behaviors: [...new Set(ids.map((m) => art.table.behavior[m]!))],
    ids,
    height: mesh.height,
    rise: stamp.rise,
    x, y, n: 0,
  };
  if (!model) return note;
  note.sure = model.sure;
  note.parts = [];
  // uma peça redonda muda de fundo a cada coluna: só interessa onde muda a sério
  model.columns.forEach((runs, i) => {
    const run = runs[runs.length - 1];
    if (!run) return;
    const last = note.parts![note.parts!.length - 1];
    const depth = run.foot - run.back;
    if (note.parts!.length >= 16) return;
    if (!last || last[1] !== run.height || Math.abs(last[2] - depth) > 5) note.parts!.push([i, run.height, depth]);
  });
  return note;
}

export function inspect(region: PaddedRegion, shapes: Shapes, art: MetatileArt, palette: Uint16Array): Inspection {
  const { w, h, cells, x0, y0, own, indoor } = region;
  const findings: Finding[] = [];
  const pieces: Record<string, number> = {};
  let triangles = 0;
  const id = (i: number) => cells[i]! & 0x3ff;
  const free = (i: number) => (cells[i]! & 0xc00) === 0;
  // onde o próprio jogo desenha por cima de quem passa, ficar escondido é o que se espera;
  // e uma porta está sempre dentro da casa
  const { family } = art.table.game;
  const under = (i: number) => (art.table.layer[id(i)] === LAYER_NORMAL && art.topCount(id(i)) >= (CELL * CELL) / 2) || surfaceOf(family, art.table.behavior[id(i)]!) === 'door';
  // a margem à volta repete-se: só interessa o próprio mapa
  const inside = (x: number, y: number) => x + x0 >= 0 && y + y0 >= 0 && x < w + x0 && y < h + y0;

  const shapeNotes = new Map<string, ShapeNote>();
  const studied = new Map<Stamp, { mesh: MeshData; ground: Map<string, number>; wrong: number; sure: boolean }>();
  for (const p of shapes.placements) {
    if (!own[p.y * w + p.x] || !inside(p.x, p.y)) continue;
    const { stamp } = p;
    const piece = stamp.rise ? 'partition' : stamp.kind;
    pieces[piece] = (pieces[piece] ?? 0) + 1;
    let s = studied.get(stamp);
    if (!s) {
      const mesh = buildStamp(stamp, art, palette);
      const image = new StampImage(stamp, art);
      const model = stamp.kind === 'furniture' ? furnitureModel(image, art, palette) : null;
      s = { mesh, ground: footprint(mesh), wrong: model ? mismatchAt45(stamp, art, mesh) : 0, sure: model?.sure ?? true };
      studied.set(stamp, s);
      shapeNotes.set(stamp.key, describe(stamp, image, model, mesh, art, p.x + x0, p.y + y0));
    }
    shapeNotes.get(stamp.key)!.n++;
    triangles += s.mesh.index.length / 3;
    const at = { x: p.x + x0, y: p.y + y0, ids: [...new Set(stamp.ids)].filter((m) => m >= 0) };
    if (!s.sure) findings.push({ fault: 'guess', ...at, size: 1 });
    if (s.wrong > 0.2) findings.push({ fault: 'mismatch', ...at, size: s.wrong });
    // uma casa também: a mais alta que faz sentido anda pelas nove filas
    if (stamp.kind === 'box' ? s.mesh.height > 112 : s.mesh.height > 40 && s.mesh.height > stamp.w * CELL * 2.6) findings.push({ fault: 'tower', ...at, size: s.mesh.height });

    // células livres com mais de metade do chão tapado por alguma coisa que não seja rasteira
    const covered = new Map<number, number>();
    for (const [key, height] of s.ground) {
      if (height < 5) continue;
      const [gx, gz] = key.split(',').map(Number) as [number, number];
      const cx = p.x + Math.floor((gx * STEP) / CELL);
      const cy = p.y + 1 + Math.floor((gz * STEP) / CELL);
      if (!inside(cx, cy)) continue;
      const i = cy * w + cx;
      if (free(i) && !under(i) && !shapes.wall[i] && !shapes.paper.has(i)) covered.set(i, (covered.get(i) ?? 0) + 1);
    }
    const blocked = [...covered].filter(([, n]) => n > (CELL / STEP) ** 2 / 2);
    if (blocked.length) {
      const [i] = blocked[0]!;
      findings.push({ fault: 'in-the-way', x: (i % w) + x0, y: Math.floor(i / w) + y0, size: blocked.length, ids: at.ids });
    }
  }

  // sólido, com desenho próprio, e mesmo assim deitado: juntam-se as células pegadas
  const lying = new Set<number>();
  // a margem de um lago é sólida e é mesmo deitada
  const wet = new Set<number>();
  for (let i = 0; i < w * h; i++) if (shapes.kind[i] === WATER) for (const t of art.tilesOf(id(i))) if (!art.groundTiles.has(t)) wet.add(t);
  for (let i = 0; i < w * h; i++) {
    if (!own[i] || free(i) || shapes.kind[i] !== FLAT || shapes.wall[i] || art.isVoid(id(i))) continue;
    if (!inside(i % w, Math.floor(i / w))) continue;
    if (art.tilesOf(id(i)).some((t) => wet.has(t))) continue;
    if (art.mask(id(i)).reduce((n, v) => n + v, 0) > 60) lying.add(i);
  }
  while (lying.size) {
    const [first] = lying as unknown as [number];
    const group = [first!];
    lying.delete(first!);
    for (let k = 0; k < group.length; k++) {
      for (const d of [-1, 1, -w, w]) {
        if (!lying.delete(group[k]! + d)) continue;
        group.push(group[k]! + d);
      }
    }
    findings.push({ fault: 'flat', x: (first! % w) + x0, y: Math.floor(first! / w) + y0, size: group.length, ids: [...new Set(group.map(id))] });
  }

  if (indoor && shapes.walls.length > 2) {
    const have = new Set(shapes.walls.map((c) => c.x));
    const top = Math.min(...shapes.walls.map((c) => c.from));
    for (let x = Math.min(...have); x < Math.max(...have); x++) {
      if (have.has(x)) continue;
      const i = top * w + x;
      if (inside(x, top) && !free(i) && !art.isVoid(id(i)) && shapes.kind[i] !== MASS) findings.push({ fault: 'wall-gap', x: x + x0, y: top + y0, size: 1, ids: [id(i)] });
    }
  }
  const outcome: Outcome = { wall: 0, furnished: 0, object: 0, mass: 0, water: 0, bare: 0, heights: {}, inset: shapes.inset, strips: shapes.strips, terrain: [], refused: shapes.refused, rises: shapes.rises, doubts: [] };
  const terrain = new Set<number>();
  const unexplained = new Map<number, number>();
  for (let i = 0; i < w * h; i++) {
    if (free(i) || !own[i] || !inside(i % w, Math.floor(i / w)) || art.isVoid(id(i))) continue;
    if (shapes.paper.has(i)) outcome.furnished++;
    else if (shapes.wall[i]) outcome.wall++;
    else if (shapes.kind[i] === MASS) {
      outcome.mass++;
      terrain.add(id(i));
    }
    else if (shapes.kind[i] === WATER) outcome.water++;
    else if (shapes.kind[i] === OBJECT || shapes.kind[i] === LEDGE) outcome.object++;
    else {
      outcome.bare++;
      unexplained.set(id(i), (unexplained.get(id(i)) ?? 0) + 1);
    }
  }
  outcome.doubts = [...unexplained]
    .filter(([, n]) => n >= 3)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 8)
    .map(([m, n]) => [m, n, art.colours(m), [0, 1, 2, 3].filter((q) => art.isGround(m, q)).length, art.mask(m).reduce((c, v) => c + v, 0), art.topCount(m), art.table.behavior[m]!]);
  if (indoor && outcome.mass) {
    const i = shapes.kind.findIndex((k, j) => k === MASS && own[j] === 1 && inside(j % w, Math.floor(j / w)));
    if (i >= 0) findings.push({ fault: 'lump', x: (i % w) + x0, y: Math.floor(i / w) + y0, size: outcome.mass, ids: [...terrain].sort((a, b) => a - b).slice(0, 12) });
  }
  outcome.terrain = [...terrain].sort((a, b) => a - b).slice(0, 60);
  for (const c of shapes.walls) outcome.heights[c.to - c.from] = (outcome.heights[c.to - c.from] ?? 0) + 1;
  return { outcome, shapes: shapeNotes, findings, pieces, triangles };
}
