/**
 * Descodificação das camadas de fundo a partir da VRAM.
 *
 * Uma camada de texto é descodificada para uma janela alinhada à grelha de
 * tiles (32x22 células, 256x176 píxeis) que cobre o ecrã mais o resto do
 * scroll. Cada célula fica também com a chave do seu tile, que é o que os
 * perfis usam para lhe dar altura e material.
 */
import { tileKey } from '../shared/tilehash';
import type { BgRegs } from './regs';
import type { VideoSnapshot } from './snapshot';
import { SCREEN_H, SCREEN_W } from './snapshot';

export const GRID_W = 32;
export const GRID_H = 22;
export const TEX_W = GRID_W * 8;
export const TEX_H = GRID_H * 8;
/** Células realmente necessárias: 30x20 visíveis mais uma de scroll. */
export const GRID_COLS = 31;
export const GRID_ROWS = 21;

const BG_VRAM = 0x10000;

export interface LayerGrid {
  /** RGBA, 0 = transparente. Origem na célula (0,0). */
  color: Uint32Array;
  /** Chave do tile de cada célula; 0 se a célula não tiver nenhum pixel visível. */
  key: Float64Array;
  /** Coordenadas no mapa da célula (0,0). */
  tx0: number;
  ty0: number;
  /** Parte do scroll abaixo de um tile: x no ecrã = célula*8 - offX. */
  offX: number;
  offY: number;
  /** Células com algum pixel visível. */
  filled: number;
}

export function newLayerGrid(): LayerGrid {
  return {
    color: new Uint32Array(TEX_W * TEX_H),
    key: new Float64Array(GRID_W * GRID_H),
    tx0: 0, ty0: 0, offX: 0, offY: 0, filled: 0,
  };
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

/** Descodifica a janela visível de uma camada de texto. */
export function decodeTextLayer(
  s: VideoSnapshot,
  bg: BgRegs,
  pal: Uint32Array,
  cache: TileKeyCache,
  out: LayerGrid,
): LayerGrid {
  const { vram, vram16 } = s;
  const { mapW, mapH, screenBase, charBase, bpp8 } = bg;
  const color = out.color;
  const keys = out.key;
  color.fill(0);
  keys.fill(0);
  out.tx0 = bg.hofs >> 3;
  out.ty0 = bg.vofs >> 3;
  out.offX = bg.hofs & 7;
  out.offY = bg.vofs & 7;
  const wide = mapW === 64;
  const tall = mapH === 64;
  const tileSize = bpp8 ? 64 : 32;
  let filled = 0;

  for (let cy = 0; cy < GRID_ROWS; cy++) {
    const ty = (out.ty0 + cy) & (mapH - 1);
    for (let cx = 0; cx < GRID_COLS; cx++) {
      const tx = (out.tx0 + cx) & (mapW - 1);
      const block = (wide ? tx >> 5 : 0) + (tall ? (ty >> 5) * (wide ? 2 : 1) : 0);
      const entryAddr = (screenBase + block * 0x800 + ((((ty & 31) << 5) + (tx & 31)) << 1)) & 0xfffe;
      const entry = vram16[entryAddr >> 1]!;
      const addr = charBase + (entry & 0x3ff) * tileSize;
      if (addr + tileSize > BG_VRAM) continue;
      const bank = bpp8 ? 0 : entry >> 12;
      const key = cache.get(vram, addr, bpp8, bank);
      if (key === 0) continue;
      keys[cy * GRID_W + cx] = key;
      filled++;

      const hflip = (entry & 0x400) !== 0;
      const vflip = (entry & 0x800) !== 0;
      const base = cy * 8 * TEX_W + cx * 8;
      if (bpp8) {
        for (let py = 0; py < 8; py++) {
          const row = addr + (vflip ? 7 - py : py) * 8;
          const o = base + py * TEX_W;
          for (let px = 0; px < 8; px++) {
            const idx = vram[row + (hflip ? 7 - px : px)]!;
            if (idx) color[o + px] = pal[idx]!;
          }
        }
      } else {
        const pb = bank << 4;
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
    }
  }
  out.filled = filled;
  return out;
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
