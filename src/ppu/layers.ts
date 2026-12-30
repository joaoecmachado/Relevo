/**
 * Descodificação das camadas de fundo a partir da VRAM.
 *
 * Uma camada de texto é descodificada para uma janela alinhada à grelha de
 * tiles, de 64x64 células (512x512 píxeis) — o tamanho do maior mapa que uma
 * camada destas pode ter. A janela é posta de uma de duas maneiras:
 *
 *  - Presa ao ecrã (o caso geral): só se descodificam as 31x21 células que o
 *    ecrã mostra, contando a do resto do scroll, sempre no mesmo sítio da
 *    janela. O mapa dá a volta, como no hardware.
 *  - Presa ao mapa: a janela é o mapa inteiro, e o ecrã é que anda dentro
 *    dela. Serve para ver para lá do ecrã, e só é verdade em jogos que têm o
 *    mapa todo na memória de vídeo — quem o diz é o perfil. Andar deixa de
 *    obrigar a descodificar o que quer que seja.
 *
 * Cada célula fica também com a chave do seu tile, que é o que os perfis usam
 * para lhe dar altura e material.
 */
import { tileKey } from '../shared/tilehash';
import type { BgRegs } from './regs';
import type { VideoSnapshot } from './snapshot';
import { SCREEN_H, SCREEN_W } from './snapshot';

export const GRID_W = 64;
export const GRID_H = 64;
export const TEX_W = GRID_W * 8;
export const TEX_H = GRID_H * 8;
/** Onde fica o ecrã dentro da janela quando ela está presa ao ecrã (a meio). */
export const MARGIN_X = 16;
export const MARGIN_Y = 21;
/** Células do ecrã: 30x20 visíveis mais uma de scroll. */
export const SCREEN_COLS = 31;
export const SCREEN_ROWS = 21;

const BG_VRAM = 0x10000;

export interface LayerGrid {
  /** RGBA, 0 = transparente. Origem na célula (0,0) da janela. */
  color: Uint32Array;
  /** Chave do tile de cada célula; 0 se a célula não tiver nenhum pixel visível. */
  key: Float64Array;
  /** Coordenadas no mapa da célula (0,0) da janela (podem ser negativas). */
  tx0: number;
  ty0: number;
  /** Do ecrã para a janela, em píxeis: x na janela = x no ecrã + offX. */
  offX: number;
  offY: number;
  /** Células descodificadas: [x0, x1) por [y0, y1). */
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  /** As células que o ecrã mostra, dentro das descodificadas: [sx0, sx1) por [sy0, sy1). */
  sx0: number;
  sy0: number;
  sx1: number;
  sy1: number;
  /** A janela está presa ao mapa (e não ao ecrã). */
  anchored: boolean;
  /** Primeiro e último byte de VRAM dos tiles que o mapa descodificado refere. */
  tileLo: number;
  tileHi: number;
  /** Células do ecrã com algum pixel visível. */
  filled: number;
  /** Muda sempre que o conteúdo (cores ou chaves) é descodificado de novo. */
  version: number;
  /** Muda só quando a camada é descodificada por inteiro. */
  fullVersion: number;
  /**
   * Quando a última alteração foi só a algumas células (tiles animados, por
   * exemplo): quais foram. Quem já tinha visto a versão anterior pode
   * limitar-se a estas; -1 = foi a camada toda.
   */
  dirty: Int32Array;
  dirtyCount: number;
}

export function newLayerGrid(): LayerGrid {
  return {
    color: new Uint32Array(TEX_W * TEX_H),
    key: new Float64Array(GRID_W * GRID_H),
    tx0: 0, ty0: 0, offX: MARGIN_X * 8, offY: MARGIN_Y * 8,
    x0: MARGIN_X, y0: MARGIN_Y, x1: MARGIN_X + SCREEN_COLS, y1: MARGIN_Y + SCREEN_ROWS,
    sx0: MARGIN_X, sy0: MARGIN_Y, sx1: MARGIN_X + SCREEN_COLS, sy1: MARGIN_Y + SCREEN_ROWS,
    anchored: false, tileLo: 0, tileHi: 0, filled: 0, version: 0, fullVersion: 0,
    dirty: new Int32Array(GRID_W * GRID_H), dirtyCount: -1,
  };
}

/** Índice, na janela, do pixel que está em (x, y) do ecrã; -1 se ficar fora dela. */
export function pixelIndexAt(grid: LayerGrid, x: number, y: number): number {
  const sx = x + grid.offX;
  const sy = y + grid.offY;
  return sx < 0 || sy < 0 || sx >= TEX_W || sy >= TEX_H ? -1 : sy * TEX_W + sx;
}

/** Índice da célula que contém o ponto (x, y) do ecrã; -1 se ficar fora da janela. */
export function cellIndexAt(grid: LayerGrid, x: number, y: number): number {
  const sx = x + grid.offX;
  const sy = y + grid.offY;
  return sx < 0 || sy < 0 || sx >= TEX_W || sy >= TEX_H ? -1 : (sy >> 3) * GRID_W + (sx >> 3);
}

/**
 * A janela pode ficar presa ao mapa? Só quando o ecrã cabe todo dentro dele:
 * se o scroll passa da borda, o jogo está a usar o mapa às voltas e o que
 * está do outro lado não é vizinho de coisa nenhuma.
 */
export function canAnchor(bg: BgRegs): boolean {
  return bg.hofs + SCREEN_W <= bg.mapW * 8 && bg.vofs + SCREEN_H <= bg.mapH * 8;
}

/**
 * Acerta a posição da janela pelo scroll, sem descodificar nada, e volta a
 * contar as células do ecrã se ele passou para outras.
 */
export function placeLayerGrid(bg: BgRegs, out: LayerGrid, anchored: boolean, recount = false): void {
  if (anchored) {
    out.tx0 = 0;
    out.ty0 = 0;
    out.offX = bg.hofs;
    out.offY = bg.vofs;
    out.x0 = 0;
    out.y0 = 0;
    out.x1 = bg.mapW;
    out.y1 = bg.mapH;
  } else {
    out.tx0 = (bg.hofs >> 3) - MARGIN_X;
    out.ty0 = (bg.vofs >> 3) - MARGIN_Y;
    out.offX = (bg.hofs & 7) + MARGIN_X * 8;
    out.offY = (bg.vofs & 7) + MARGIN_Y * 8;
    out.x0 = MARGIN_X;
    out.y0 = MARGIN_Y;
    out.x1 = MARGIN_X + SCREEN_COLS;
    out.y1 = MARGIN_Y + SCREEN_ROWS;
  }
  out.anchored = anchored;
  const sx0 = out.offX >> 3;
  const sy0 = out.offY >> 3;
  const sx1 = Math.min(out.x1, sx0 + SCREEN_COLS);
  const sy1 = Math.min(out.y1, sy0 + SCREEN_ROWS);
  if (!recount && sx0 === out.sx0 && sy0 === out.sy0 && sx1 === out.sx1 && sy1 === out.sy1) return;
  out.sx0 = sx0;
  out.sy0 = sy0;
  out.sx1 = sx1;
  out.sy1 = sy1;
  let filled = 0;
  const keys = out.key;
  for (let cy = sy0; cy < sy1; cy++) {
    const row = cy * GRID_W;
    for (let cx = sx0; cx < sx1; cx++) if (keys[row + cx] !== 0) filled++;
  }
  out.filled = filled;
}

/**
 * Memória das chaves já calculadas neste frame, por posição na VRAM e banco
 * de paleta: num ecrã há centenas de células mas poucas dezenas de tiles.
 */
export class TileKeyCache {
  // 3072 posições de 32 bytes cobrem os 96 KiB da VRAM (fundos e sprites).
  private readonly stamp = new Uint32Array(3072 * 17);
  private readonly value = new Float64Array(3072 * 17);
  private serial = 0;

  /** Chamar uma vez por instantâneo. */
  next(): void {
    this.serial = (this.serial + 1) >>> 0;
    if (this.serial === 0) {
      this.stamp.fill(0);
      this.serial = 1;
    }
  }

  /** Chave do tile em `addr`, ou 0 se estiver vazio. */
  get(vram: ArrayLike<number>, addr: number, bpp8: boolean, bank: number): number {
    const slot = (addr >> 5) * 17 + (bpp8 ? 16 : bank);
    if (this.stamp[slot] === this.serial) return this.value[slot]!;
    const size = bpp8 ? 64 : 32;
    let blank = true;
    for (let i = addr; i < addr + size; i++) {
      if (vram[i] !== 0) {
        blank = false;
        break;
      }
    }
    const key = blank ? 0 : tileKey(vram, addr, bpp8, bank);
    this.stamp[slot] = this.serial;
    this.value[slot] = key;
    return key;
  }
}

/** Desenha os 8x8 píxeis de um tile numa célula da janela (os píxeis de índice 0 ficam como estavam). */
function drawCell(vram: ArrayLike<number>, addr: number, bpp8: boolean, entry: number, pal: Uint32Array, color: Uint32Array, base: number): void {
  const hflip = (entry & 0x400) !== 0;
  const vflip = (entry & 0x800) !== 0;
  if (bpp8) {
    for (let py = 0; py < 8; py++) {
      const row = addr + (vflip ? 7 - py : py) * 8;
      const o = base + py * TEX_W;
      for (let px = 0; px < 8; px++) {
        const idx = vram[row + (hflip ? 7 - px : px)]!;
        if (idx) color[o + px] = pal[idx]!;
      }
    }
    return;
  }
  const pb = (entry >> 12) << 4;
  for (let py = 0; py < 8; py++) {
    const row = addr + (vflip ? 7 - py : py) * 4;
    const o = base + py * TEX_W;
    const b0 = vram[row]!;
    const b1 = vram[row + 1]!;
    const b2 = vram[row + 2]!;
    const b3 = vram[row + 3]!;
    if ((b0 | b1 | b2 | b3) === 0) continue;
    let i: number;
    if (hflip) {
      if ((i = b3 >> 4)) color[o] = pal[pb + i]!;
      if ((i = b3 & 15)) color[o + 1] = pal[pb + i]!;
      if ((i = b2 >> 4)) color[o + 2] = pal[pb + i]!;
      if ((i = b2 & 15)) color[o + 3] = pal[pb + i]!;
      if ((i = b1 >> 4)) color[o + 4] = pal[pb + i]!;
      if ((i = b1 & 15)) color[o + 5] = pal[pb + i]!;
      if ((i = b0 >> 4)) color[o + 6] = pal[pb + i]!;
      if ((i = b0 & 15)) color[o + 7] = pal[pb + i]!;
    } else {
      if ((i = b0 & 15)) color[o] = pal[pb + i]!;
      if ((i = b0 >> 4)) color[o + 1] = pal[pb + i]!;
      if ((i = b1 & 15)) color[o + 2] = pal[pb + i]!;
      if ((i = b1 >> 4)) color[o + 3] = pal[pb + i]!;
      if ((i = b2 & 15)) color[o + 4] = pal[pb + i]!;
      if ((i = b2 >> 4)) color[o + 5] = pal[pb + i]!;
      if ((i = b3 & 15)) color[o + 6] = pal[pb + i]!;
      if ((i = b3 >> 4)) color[o + 7] = pal[pb + i]!;
    }
  }
}

/**
 * Descodifica uma camada de texto: com a janela presa ao mapa, o mapa todo
 * (sem dar a volta); presa ao ecrã, só as células que o ecrã mostra.
 */
export function decodeTextLayer(
  s: VideoSnapshot,
  bg: BgRegs,
  pal: Uint32Array,
  cache: TileKeyCache,
  out: LayerGrid,
  anchored = false,
): LayerGrid {
  const { vram, vram16 } = s;
  const { mapW, mapH, screenBase, charBase, bpp8 } = bg;
  const color = out.color;
  const keys = out.key;
  color.fill(0);
  keys.fill(0);
  placeLayerGrid(bg, out, anchored);
  out.version++;
  out.fullVersion++;
  out.dirtyCount = -1;
  const wide = mapW === 64;
  const tall = mapH === 64;
  const tileSize = bpp8 ? 64 : 32;
  const { x0, y0, x1, y1 } = out;
  // de que tiles depende o que se descodifica (mesmo dos que agora estão vazios)
  let tileLo = BG_VRAM;
  let tileHi = 0;

  for (let cy = y0; cy < y1; cy++) {
    const ty = (out.ty0 + cy) & (mapH - 1);
    for (let cx = x0; cx < x1; cx++) {
      const tx = (out.tx0 + cx) & (mapW - 1);
      const block = (wide ? tx >> 5 : 0) + (tall ? (ty >> 5) * (wide ? 2 : 1) : 0);
      const entryAddr = (screenBase + block * 0x800 + ((((ty & 31) << 5) + (tx & 31)) << 1)) & 0xfffe;
      const entry = vram16[entryAddr >> 1]!;
      const addr = charBase + (entry & 0x3ff) * tileSize;
      if (addr + tileSize > BG_VRAM) continue;
      if (addr < tileLo) tileLo = addr;
      if (addr > tileHi) tileHi = addr;
      const key = cache.get(vram, addr, bpp8, bpp8 ? 0 : entry >> 12);
      if (key === 0) continue;
      keys[cy * GRID_W + cx] = key;
      drawCell(vram, addr, bpp8, entry, pal, color, cy * 8 * TEX_W + cx * 8);
    }
  }
  out.tileLo = tileLo;
  out.tileHi = tileHi + tileSize - 1;
  // com as chaves novas, conta outra vez as células do ecrã
  placeLayerGrid(bg, out, anchored, true);
  return out;
}

/**
 * Volta a descodificar só as células cujo tile mudou de desenho (o mapa e a
 * paleta estão como estavam): é o caso dos tiles animados, que um jogo
 * reescreve a cada poucos frames. `changed` tem uma entrada por cada 32 bytes
 * de VRAM. Devolve quantas células mudaram.
 */
export function refreshTextLayer(
  s: VideoSnapshot,
  bg: BgRegs,
  pal: Uint32Array,
  cache: TileKeyCache,
  out: LayerGrid,
  anchored: boolean,
  changed: Uint8Array,
): number {
  const { vram, vram16 } = s;
  const { mapW, mapH, screenBase, charBase, bpp8 } = bg;
  const color = out.color;
  const keys = out.key;
  const dirty = out.dirty;
  const wide = mapW === 64;
  const tall = mapH === 64;
  const tileSize = bpp8 ? 64 : 32;
  let count = 0;
  for (let cy = out.y0; cy < out.y1; cy++) {
    const ty = (out.ty0 + cy) & (mapH - 1);
    for (let cx = out.x0; cx < out.x1; cx++) {
      const tx = (out.tx0 + cx) & (mapW - 1);
      const block = (wide ? tx >> 5 : 0) + (tall ? (ty >> 5) * (wide ? 2 : 1) : 0);
      const entryAddr = (screenBase + block * 0x800 + ((((ty & 31) << 5) + (tx & 31)) << 1)) & 0xfffe;
      const entry = vram16[entryAddr >> 1]!;
      const addr = charBase + (entry & 0x3ff) * tileSize;
      if (addr + tileSize > BG_VRAM) continue;
      if (!changed[addr >> 5] && !(bpp8 && changed[(addr >> 5) + 1])) continue;
      const cell = cy * GRID_W + cx;
      const base = cy * 8 * TEX_W + cx * 8;
      for (let py = 0; py < 8; py++) color.fill(0, base + py * TEX_W, base + py * TEX_W + 8);
      const key = cache.get(vram, addr, bpp8, bpp8 ? 0 : entry >> 12);
      keys[cell] = key;
      if (key !== 0) drawCell(vram, addr, bpp8, entry, pal, color, base);
      dirty[count++] = cell;
    }
  }
  if (count > 0) {
    out.version++;
    out.dirtyCount = count;
    placeLayerGrid(bg, out, anchored, true);
  }
  return count;
}

/**
 * Descodifica um fundo com rotação e escala diretamente para o ecrã (240x160).
 * Usa os registos do fim do frame; efeitos por linha não são reproduzidos.
 */
export function decodeAffineLayer(s: VideoSnapshot, bg: BgRegs, pal: Uint32Array, out: Uint32Array): number {
  const { vram } = s;
  const sizePx = bg.mapW * 8;
  const mask = sizePx - 1;
  const { pa, pb, pc, pd, refX, refY, screenBase, charBase, wrap } = bg;
  let drawn = 0;
  out.fill(0);
  for (let y = 0; y < SCREEN_H; y++) {
    let fx = refX + pb * y;
    let fy = refY + pd * y;
    const o = y * SCREEN_W;
    for (let x = 0; x < SCREEN_W; x++, fx += pa, fy += pc) {
      let tx = fx >> 8;
      let ty = fy >> 8;
      if (wrap) {
        tx &= mask;
        ty &= mask;
      } else if (tx < 0 || ty < 0 || tx >= sizePx || ty >= sizePx) {
        continue;
      }
      const mapAddr = screenBase + (ty >> 3) * bg.mapW + (tx >> 3);
      if (mapAddr >= BG_VRAM) continue;
      const tileAddr = charBase + vram[mapAddr]! * 64;
      if (tileAddr + 64 > BG_VRAM) continue;
      const idx = vram[tileAddr + (ty & 7) * 8 + (tx & 7)]!;
      if (idx) {
        out[o + x] = pal[idx]!;
        drawn++;
      }
    }
  }
  return drawn;
}

/** Mistura alfa simples de uma camada inteira sobre o ecrã (eva em 0..16). */
export function blendOver(dst: Uint32Array, i: number, src: number, eva: number, evb: number): void {
  const d = dst[i]!;
  if ((d >>> 24) === 0) {
    dst[i] = src;
    return;
  }
  const r = Math.min(255, (((src & 0xff) * eva) + ((d & 0xff) * evb)) >> 4);
  const g = Math.min(255, ((((src >> 8) & 0xff) * eva) + (((d >> 8) & 0xff) * evb)) >> 4);
  const b = Math.min(255, ((((src >> 16) & 0xff) * eva) + (((d >> 16) & 0xff) * evb)) >> 4);
  dst[i] = (0xff000000 | (b << 16) | (g << 8) | r) >>> 0;
}
