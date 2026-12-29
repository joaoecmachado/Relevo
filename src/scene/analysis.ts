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
import { GRID_COLS, GRID_H, GRID_ROWS, GRID_W, TEX_W } from '../ppu/layers';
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
  /** Células do mundo conhecidas pelo perfil / células preenchidas, na melhor camada. */
  coverage: number;
  knownCells: number;
  /** Quantos sprites são tratados como parte dos menus. */
  uiSprites: number;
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
    coverage: 0,
    knownCells: 0,
    uiSprites: 0,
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

/** Ordem de desenho de uma camada: maior = mais atrás. */
const depthOf = (priority: number, index: number) => priority * 4 + index;

export function analyzeFrame(frame: FrameDecoder, profile: Profile | null, autoGuess: boolean, out: SceneAnalysis): SceneAnalysis {
  const { regs } = frame;
  out.recognized = false;
  out.worldOrder.length = 0;
  out.hasWater = false;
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
    const cells = out.cells[i]!;
    const ui = out.uiCells[i]!;
    let known = 0;
    let uiCount = 0;
    for (let cy = 0; cy < GRID_ROWS; cy++) {
      for (let cx = 0; cx < GRID_COLS; cx++) {
        const c = cy * GRID_W + cx;
        const key = grid.key[c]!;
        const o = c * CELL_FIELDS;
        ui[c] = 0;
        if (key === 0) {
          cells[o + CELL_PRESENT] = 0;
          cells[o + CELL_TOP] = 0;
          cells[o + CELL_BASE] = 0;
          cells[o + CELL_MATERIAL] = 0;
          continue;
        }
        const entry = profile.get(key);
        if (entry?.ui) {
          ui[c] = 1;
          uiCount++;
          cells[o + CELL_PRESENT] = 0;
          cells[o + CELL_TOP] = 0;
          cells[o + CELL_BASE] = 0;
          cells[o + CELL_MATERIAL] = 0;
          continue;
        }
        cells[o + CELL_PRESENT] = 1;
        if (entry) {
          known++;
          cells[o + CELL_TOP] = entry.h;
          cells[o + CELL_BASE] = entry.b;
          cells[o + CELL_MATERIAL] = entry.material;
        } else {
          cells[o + CELL_TOP] = 0;
          cells[o + CELL_BASE] = 0;
          // 255 = por decidir; só se calcula o palpite se a camada for mesmo mundo
          cells[o + CELL_MATERIAL] = 255;
        }
      }
    }
    out.hasUiCells[i] = uiCount > 0;
    const candidates = grid.filled - uiCount;
    const isWorld = known >= MIN_KNOWN_CELLS && known >= candidates * MIN_KNOWN_RATIO;
    if (isWorld) {
      out.roles[i] = 'world';
      const depth = depthOf(bg.priority, i);
      frontWorldDepth = Math.min(frontWorldDepth, depth);
      backWorldDepth = Math.max(backWorldDepth, depth);
      const ratio = candidates > 0 ? known / candidates : 0;
      if (ratio > out.coverage) out.coverage = ratio;
      out.knownCells += known;
      for (let cy = 0; cy < GRID_ROWS; cy++) {
        for (let cx = 0; cx < GRID_COLS; cx++) {
          const o = (cy * GRID_W + cx) * CELL_FIELDS;
          if (!cells[o + CELL_PRESENT]) continue;
          if (cells[o + CELL_MATERIAL] === 255) {
            cells[o + CELL_MATERIAL] = autoGuess ? guessMaterial(grid.color, cx, cy) : MATERIAL_ID.none;
          }
          if (cells[o + CELL_MATERIAL] === MATERIAL_ID.water) {
            const level = cells[o + CELL_TOP]!;
            waterLevels.set(level, (waterLevels.get(level) ?? 0) + 1);
          }
        }
      }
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
    let best = 0;
    let bestCount = -1;
    for (const [level, count] of waterLevels) {
      if (count > bestCount) {
        best = level;
        bestCount = count;
      }
    }
    out.waterLevel = best;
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
  const px = Math.min(SCREEN_W - 1, Math.max(0, Math.floor(x)));
  const py = Math.min(SCREEN_H - 1, Math.max(0, Math.floor(y)));
  for (let k = 0; k < analysis.worldOrder.length; k++) {
    const i = analysis.worldOrder[k]!;
    const grid = frame.grids[i]!;
    const sx = px + grid.offX;
    const sy = py + grid.offY;
    const o = ((sy >> 3) * GRID_W + (sx >> 3)) * CELL_FIELDS;
    const cells = analysis.cells[i]!;
    if (!cells[o + CELL_PRESENT] || cells[o + CELL_BASE]! > 0) continue;
    // nas camadas por cima do chão só conta o que está mesmo desenhado nesse ponto
    if (k > 0 && grid.color[sy * TEX_W + sx] === 0) continue;
    const top = cells[o + CELL_TOP]!;
    if (!found || top > height) {
      height = top;
      found = true;
    }
  }
  return height;
}
