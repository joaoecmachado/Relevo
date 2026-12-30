/**
 * Reconhecimento do ecrã: decide, a partir do frame descodificado e do perfil
 * da ROM, que camadas formam o mundo (e vão para o diorama), quais são menus
 * ou texto (e ficam em 2D nítido por cima) e se o ecrã é de todo reconhecido.
 *
 * Regra de fundo: o que o perfil não conhece fica em 2D. Um ecrã só passa a
 * 3D quando pelo menos uma camada é feita, em boa parte, de tiles a que o
 * perfil dá altura e material; caso contrário mostra-se o 2D original.
 */
import type { FrameDecoder } from '../ppu/frame';
import type { LayerGrid } from '../ppu/layers';
import { GRID_H, GRID_W, TEX_W } from '../ppu/layers';
import type { Sprite } from '../ppu/sprites';
import { SCREEN_H, SCREEN_W } from '../ppu/snapshot';
import type { Profile } from './profile';
import { MATERIAL_ID } from './profile';

export type LayerRole = 'off' | 'world' | 'overlay' | 'under' | 'between';

/** Mínimo de células conhecidas para uma camada contar como mundo. */
const MIN_KNOWN_CELLS = 12;
/** Fração mínima das células preenchidas (sem contar as de texto) que o perfil tem de conhecer. */
const MIN_KNOWN_RATIO = 0.35;

export const CELL_FIELDS = 4;
export const CELL_TOP = 0;
export const CELL_BASE = 1;
export const CELL_MATERIAL = 2;
export const CELL_PRESENT = 3;

export type UnrecognizedReason = 'none' | 'no-game' | 'bitmap-mode' | 'blank' | 'no-world-layer';

export interface SceneAnalysis {
  recognized: boolean;
  reason: UnrecognizedReason;
  roles: LayerRole[];
  /** Camadas do mundo, de trás para a frente. */
  worldOrder: number[];
  /** Por camada do mundo: topo, base, material e presença de cada célula (GRID_W x GRID_H x 4). */
  cells: Float32Array[];
  /** Por camada: células marcadas como texto/menu no perfil. */
  uiCells: Uint8Array[];
  hasUiCells: boolean[];
  /** Há água visível em alguma camada do mundo. */
  hasWater: boolean;
  /** Cota da água (a mais comum entre os tiles de água visíveis). */
  waterLevel: number;
  /** O mesmo, contando também o que está descodificado para lá do ecrã. */
  hasWaterAround: boolean;
  waterLevelAround: number;
  /** Células do mundo conhecidas pelo perfil / células preenchidas, na melhor camada. */
  coverage: number;
  knownCells: number;
  /** Quantos sprites são tratados como parte dos menus. */
  uiSprites: number;
  /** Por camada: muda sempre que as células são calculadas de novo. */
  cellsVersion: number[];
  /** Do que dependeu o último cálculo de cada camada, e o que dele saiu. */
  memo: LayerMemo[];
}

interface LayerMemo {
  profile: Profile | null;
  revision: number;
  gridVersion: number;
  autoGuess: boolean;
  /** Células que o perfil conhece (as outras, se a camada for mundo, levam um palpite). */
  knownCells: Uint8Array;
  guessed: boolean;
  /** Cotas dos tiles de água de tudo o que está descodificado, e quantos há de cada. */
  waterAround: Map<number, number>;
  /** As células do ecrã para que valem as contas abaixo. */
  sx0: number;
  sy0: number;
  sx1: number;
  sy1: number;
  known: number;
  uiCount: number;
  isWorld: boolean;
  /** O mesmo que `waterAround`, só para o ecrã. */
  water: Map<number, number>;
}

export function newAnalysis(): SceneAnalysis {
  return {
    recognized: false,
    reason: 'no-game',
    roles: ['off', 'off', 'off', 'off'],
    worldOrder: [],
    cells: [0, 1, 2, 3].map(() => new Float32Array(GRID_W * GRID_H * CELL_FIELDS)),
    uiCells: [0, 1, 2, 3].map(() => new Uint8Array(GRID_W * GRID_H)),
    hasUiCells: [false, false, false, false],
    hasWater: false,
    waterLevel: 0,
    hasWaterAround: false,
    waterLevelAround: 0,
    coverage: 0,
    knownCells: 0,
    uiSprites: 0,
    cellsVersion: [0, 0, 0, 0],
    memo: [0, 1, 2, 3].map(() => ({
      profile: null, revision: -1, gridVersion: -1, autoGuess: false,
      knownCells: new Uint8Array(GRID_W * GRID_H), guessed: false, waterAround: new Map(),
      sx0: -1, sy0: -1, sx1: -1, sy1: -1, known: 0, uiCount: 0, isWorld: false, water: new Map(),
    })),
  };
}

/**
 * Palpite de material pela cor média de um tile que o perfil ainda não
 * conhece. Só afeta o aspeto (nunca a altura) e só dentro de ecrãs que já
 * foram reconhecidos por outros tiles.
 */
export function guessMaterial(color: Uint32Array, cellX: number, cellY: number): number {
  let r = 0;
  let g = 0;
  let b = 0;
  let n = 0;
  const base = cellY * 8 * TEX_W + cellX * 8;
  for (let y = 0; y < 8; y++) {
    for (let x = 0; x < 8; x++) {
      const c = color[base + y * TEX_W + x]!;
      if (c === 0) continue;
      r += c & 0xff;
      g += (c >> 8) & 0xff;
      b += (c >> 16) & 0xff;
      n++;
    }
  }
  if (n < 16) return MATERIAL_ID.none;
  r /= n;
  g /= n;
  b /= n;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  if (b > r * 1.25 && b > g * 1.05 && b > 70) return MATERIAL_ID.water;
  if (g > r * 1.12 && g > b * 1.12 && g > 60) return MATERIAL_ID.grass;
  if (max - min < 26 && max > 50) return MATERIAL_ID.stone;
  if (r > g && g > b && r - b > 36 && r < 215) return MATERIAL_ID.wood;
  return MATERIAL_ID.none;
}

/**
 * Dá a cada célula descodificada de uma camada o que o perfil diz dela: topo,
 * base e material, ou "é menu". O que o perfil não conhece fica plano e com o
 * material por decidir (255).
 */
function classifyCells(grid: LayerGrid, profile: Profile, cells: Float32Array, ui: Uint8Array, memo: LayerMemo): void {
  const known = memo.knownCells;
  cells.fill(0);
  ui.fill(0);
  known.fill(0);
  for (let cy = grid.y0; cy < grid.y1; cy++) {
    for (let cx = grid.x0; cx < grid.x1; cx++) {
      const c = cy * GRID_W + cx;
      const key = grid.key[c]!;
      if (key === 0) continue;
      const o = c * CELL_FIELDS;
      const entry = profile.get(key);
      if (entry?.ui) {
        ui[c] = 1;
        continue;
      }
      cells[o + CELL_PRESENT] = 1;
      if (entry) {
        known[c] = 1;
        cells[o + CELL_TOP] = entry.h;
        cells[o + CELL_BASE] = entry.b;
        cells[o + CELL_MATERIAL] = entry.material;
      } else {
        cells[o + CELL_MATERIAL] = 255;
      }
    }
  }
  memo.guessed = false;
}

/**
 * O mesmo, só para as células que a camada diz terem mudado (tiles animados).
 * Devolve true se alguma ficou com valores diferentes dos que tinha.
 */
function reclassifyDirty(grid: LayerGrid, profile: Profile, autoGuess: boolean, cells: Float32Array, ui: Uint8Array, memo: LayerMemo): boolean {
  const known = memo.knownCells;
  let changed = false;
  for (let d = 0; d < grid.dirtyCount; d++) {
    const c = grid.dirty[d]!;
    const key = grid.key[c]!;
    const entry = key === 0 ? undefined : profile.get(key);
    let present = 0;
    let top = 0;
    let base = 0;
    let material = 0;
    let isKnown = 0;
    let isUi = 0;
    if (key !== 0) {
      if (entry?.ui) {
        isUi = 1;
      } else if (entry) {
        present = 1;
        isKnown = 1;
        top = entry.h;
        base = entry.b;
        material = entry.material;
      } else {
        present = 1;
        // numa camada que já é mundo o palpite é dado logo; senão fica por decidir
        material = memo.guessed ? (autoGuess ? guessMaterial(grid.color, c % GRID_W, Math.floor(c / GRID_W)) : MATERIAL_ID.none) : 255;
      }
    }
    const o = c * CELL_FIELDS;
    if (cells[o + CELL_PRESENT] !== present || cells[o + CELL_TOP] !== top || cells[o + CELL_BASE] !== base || cells[o + CELL_MATERIAL] !== material || known[c] !== isKnown || ui[c] !== isUi) {
      changed = true;
      cells[o + CELL_PRESENT] = present;
      cells[o + CELL_TOP] = top;
      cells[o + CELL_BASE] = base;
      cells[o + CELL_MATERIAL] = material;
      known[c] = isKnown;
      ui[c] = isUi;
    }
  }
  return changed;
}

/**
 * Conta, nas células que o ecrã mostra, quantas o perfil conhece e quantas
 * são menu, e decide com isso se a camada é mundo. A decisão é sempre pelo
 * que está no ecrã, mesmo quando há mais mapa descodificado à volta.
 */
function measureScreen(grid: LayerGrid, ui: Uint8Array, memo: LayerMemo): void {
  let known = 0;
  let uiCount = 0;
  for (let cy = grid.sy0; cy < grid.sy1; cy++) {
    const row = cy * GRID_W;
    for (let cx = grid.sx0; cx < grid.sx1; cx++) {
      known += memo.knownCells[row + cx]!;
      uiCount += ui[row + cx]!;
    }
  }
  memo.sx0 = grid.sx0;
  memo.sy0 = grid.sy0;
  memo.sx1 = grid.sx1;
  memo.sy1 = grid.sy1;
  memo.known = known;
  memo.uiCount = uiCount;
  const candidates = grid.filled - uiCount;
  memo.isWorld = known >= MIN_KNOWN_CELLS && known >= candidates * MIN_KNOWN_RATIO;
}

/** Numa camada do mundo, dá material aos tiles que o perfil não conhece e conta a água. */
function finishWorldCells(grid: LayerGrid, autoGuess: boolean, cells: Float32Array, memo: LayerMemo): void {
  memo.waterAround.clear();
  for (let cy = grid.y0; cy < grid.y1; cy++) {
    for (let cx = grid.x0; cx < grid.x1; cx++) {
      const o = (cy * GRID_W + cx) * CELL_FIELDS;
      if (!cells[o + CELL_PRESENT]) continue;
      if (cells[o + CELL_MATERIAL] === 255) {
        cells[o + CELL_MATERIAL] = autoGuess ? guessMaterial(grid.color, cx, cy) : MATERIAL_ID.none;
      }
      if (cells[o + CELL_MATERIAL] === MATERIAL_ID.water) {
        const level = cells[o + CELL_TOP]!;
        memo.waterAround.set(level, (memo.waterAround.get(level) ?? 0) + 1);
      }
    }
  }
  memo.guessed = true;
}

function countScreenWater(grid: LayerGrid, cells: Float32Array, memo: LayerMemo): void {
  memo.water.clear();
  if (memo.waterAround.size === 0) return;
  for (let cy = grid.sy0; cy < grid.sy1; cy++) {
    for (let cx = grid.sx0; cx < grid.sx1; cx++) {
      const o = (cy * GRID_W + cx) * CELL_FIELDS;
      if (cells[o + CELL_PRESENT] && cells[o + CELL_MATERIAL] === MATERIAL_ID.water) {
        const level = cells[o + CELL_TOP]!;
        memo.water.set(level, (memo.water.get(level) ?? 0) + 1);
      }
    }
  }
}

function commonest(levels: Map<number, number>): number {
  let best = 0;
  let bestCount = -1;
  for (const [level, count] of levels) {
    if (count > bestCount) {
      best = level;
      bestCount = count;
    }
  }
  return best;
}

/** Ordem de desenho de uma camada: maior = mais atrás. */
const depthOf = (priority: number, index: number) => priority * 4 + index;

export function analyzeFrame(frame: FrameDecoder, profile: Profile | null, autoGuess: boolean, out: SceneAnalysis): SceneAnalysis {
  const { regs } = frame;
  out.recognized = false;
  out.worldOrder.length = 0;
  out.hasWater = false;
  out.hasWaterAround = false;
  out.coverage = 0;
  out.knownCells = 0;
  out.uiSprites = 0;
  for (let i = 0; i < 4; i++) {
    out.roles[i] = 'off';
    out.hasUiCells[i] = false;
  }
  if (regs.forcedBlank) {
    out.reason = 'blank';
    return out;
  }
  if (!frame.tileMode) {
    out.reason = 'bitmap-mode';
    return out;
  }
  out.reason = 'no-world-layer';
  if (!profile) return out;

  const waterLevels = new Map<number, number>();
  const waterAround = new Map<number, number>();
  let frontWorldDepth = Infinity;
  let backWorldDepth = -Infinity;

  for (let i = 0; i < 4; i++) {
    const bg = regs.bgs[i]!;
    if (!bg.enabled) continue;
    if (bg.affine) {
      // Fundos com rotação não têm grelha de tiles alinhada ao ecrã: nunca são mundo.
      out.roles[i] = frame.affineDrawn[i]! > 0 ? 'overlay' : 'off';
      continue;
    }
    const grid = frame.grids[i]!;
    if (grid.filled === 0) continue;
    const memo = out.memo[i]!;
    const cells = out.cells[i]!;
    // As células só mudam quando muda a camada descodificada ou o perfil; as
    // contas do ecrã, também quando o ecrã passa para outras células.
    let moved = memo.sx0 !== grid.sx0 || memo.sy0 !== grid.sy0 || memo.sx1 !== grid.sx1 || memo.sy1 !== grid.sy1;
    const stale = memo.profile !== profile || memo.revision !== profile.revision || memo.autoGuess !== autoGuess;
    if (stale || memo.gridVersion !== grid.version) {
      // se desde a última vez só mudaram algumas células, só essas são vistas de novo
      const partial = !stale && grid.dirtyCount >= 0 && memo.gridVersion === grid.version - 1;
      memo.profile = profile;
      memo.revision = profile.revision;
      memo.gridVersion = grid.version;
      memo.autoGuess = autoGuess;
      if (!partial) {
        classifyCells(grid, profile, cells, out.uiCells[i]!, memo);
        out.cellsVersion[i]!++;
        moved = true;
      } else if (reclassifyDirty(grid, profile, autoGuess, cells, out.uiCells[i]!, memo)) {
        out.cellsVersion[i]!++;
        moved = true;
        // a água é contada outra vez
        memo.guessed = false;
      }
    }
    if (moved) measureScreen(grid, out.uiCells[i]!, memo);
    out.hasUiCells[i] = memo.uiCount > 0;
    if (memo.isWorld) {
      if (!memo.guessed) {
        finishWorldCells(grid, autoGuess, cells, memo);
        out.cellsVersion[i]!++;
        moved = true;
      }
      if (moved) countScreenWater(grid, cells, memo);
      out.roles[i] = 'world';
      const depth = depthOf(bg.priority, i);
      frontWorldDepth = Math.min(frontWorldDepth, depth);
      backWorldDepth = Math.max(backWorldDepth, depth);
      const candidates = grid.filled - memo.uiCount;
      const ratio = candidates > 0 ? memo.known / candidates : 0;
      if (ratio > out.coverage) out.coverage = ratio;
      out.knownCells += memo.known;
      for (const [level, count] of memo.water) waterLevels.set(level, (waterLevels.get(level) ?? 0) + count);
      for (const [level, count] of memo.waterAround) waterAround.set(level, (waterAround.get(level) ?? 0) + count);
    } else {
      // por agora "overlay"; a posição relativa ao mundo decide-se abaixo
      out.roles[i] = 'overlay';
    }
  }

  if (frontWorldDepth === Infinity) return out;

  // O que não é mundo: à frente de todo o mundo fica em 2D por cima; atrás de
  // todo o mundo é pintado no chão; no meio fica como decalque entre camadas.
  for (let i = 0; i < 4; i++) {
    if (out.roles[i] !== 'overlay') continue;
    const depth = depthOf(regs.bgs[i]!.priority, i);
    if (depth < frontWorldDepth) out.roles[i] = 'overlay';
    else if (depth > backWorldDepth) out.roles[i] = 'under';
    else out.roles[i] = 'between';
  }
  // de trás para a frente: prioridade maior primeiro, depois índice maior
  const world = [0, 1, 2, 3].filter((i) => out.roles[i] === 'world');
  world.sort((a, b) => depthOf(regs.bgs[b]!.priority, b) - depthOf(regs.bgs[a]!.priority, a));
  out.worldOrder.push(...world);

  if (waterLevels.size > 0) {
    out.hasWater = true;
    out.waterLevel = commonest(waterLevels);
  }
  if (waterAround.size > 0) {
    out.hasWaterAround = true;
    // com água no ecrã, manda a do ecrã: é a que está mais perto de quem vê
    out.waterLevelAround = out.hasWater ? out.waterLevel : commonest(waterAround);
  }
  out.recognized = true;
  out.reason = 'none';
  return out;
}

/**
 * Um sprite pertence aos menus quando está à frente de uma camada 2D e
 * assenta em cima de píxeis opacos dela (um cursor dentro de uma caixa de
 * texto, por exemplo). Os outros são personagens e objetos do mundo.
 */
export function isUiSprite(frame: FrameDecoder, analysis: SceneAnalysis, sp: Sprite): boolean {
  const { regs } = frame;
  for (let i = 0; i < 4; i++) {
    const role = analysis.roles[i];
    const bg = regs.bgs[i]!;
    const hasUi = role === 'overlay' || (role === 'world' && analysis.hasUiCells[i]);
    if (!hasUi || sp.priority > bg.priority) continue;
    let hits = 0;
    const points: readonly (readonly [number, number])[] = [
      [0.5, 0.5], [0.25, 0.25], [0.75, 0.25], [0.25, 0.75], [0.75, 0.75],
    ];
    for (const [fx, fy] of points) {
      const x = Math.floor(sp.x + sp.bw * fx);
      const y = Math.floor(sp.y + sp.bh * fy);
      if (x < 0 || y < 0 || x >= SCREEN_W || y >= SCREEN_H) continue;
      if (bg.affine) {
        if ((frame.affine[i]?.[y * SCREEN_W + x] ?? 0) !== 0) hits++;
        continue;
      }
      const grid = frame.grids[i]!;
      const sx = x + grid.offX;
      const sy = y + grid.offY;
      if (grid.color[sy * TEX_W + sx] === 0) continue;
      if (role === 'world' && !analysis.uiCells[i]![(sy >> 3) * GRID_W + (sx >> 3)]) continue;
      hits++;
    }
    if (hits >= 3) return true;
  }
  return false;
}

/**
 * Cota do chão num ponto do ecrã: o topo mais alto entre as camadas do mundo,
 * ignorando lajes suspensas (ninguém anda em cima das copas).
 */
export function groundHeightAt(frame: FrameDecoder, analysis: SceneAnalysis, x: number, y: number): number {
  let height = 0;
  let found = false;
  const px = Math.floor(x);
  const py = Math.floor(y);
  for (let k = 0; k < analysis.worldOrder.length; k++) {
    const i = analysis.worldOrder[k]!;
    const grid = frame.grids[i]!;
    // fora do que está descodificado vale a borda (uns pés meio fora do ecrã, por exemplo)
    const wx = Math.min(grid.x1 * 8 - 1, Math.max(grid.x0 * 8, px + grid.offX));
    const wy = Math.min(grid.y1 * 8 - 1, Math.max(grid.y0 * 8, py + grid.offY));
    const pixel = wy * TEX_W + wx;
    const o = ((wy >> 3) * GRID_W + (wx >> 3)) * CELL_FIELDS;
    const cells = analysis.cells[i]!;
    if (!cells[o + CELL_PRESENT] || cells[o + CELL_BASE]! > 0) continue;
    // nas camadas por cima do chão só conta o que está mesmo desenhado nesse ponto
    if (k > 0 && grid.color[pixel] === 0) continue;
    const top = cells[o + CELL_TOP]!;
    if (!found || top > height) {
      height = top;
      found = true;
    }
  }
  return height;
}
