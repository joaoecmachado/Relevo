/**
 * Descodificação dos sprites (OAM) e desenho dos seus píxeis.
 * As contas dos sprites com rotação e escala seguem as do hardware, tal como
 * o renderizador por software do core as faz.
 */
import { tileKey } from '../shared/tilehash';
import type { VideoRegs } from './regs';
import type { VideoSnapshot } from './snapshot';
import { SCREEN_H, SCREEN_W } from './snapshot';

const OBJ_BASE = 0x10000;
const OBJ_MASK = 0x7fff;

// [forma][tamanho] -> largura, altura
const SIZES: readonly (readonly [number, number])[][] = [
  [[8, 8], [16, 16], [32, 32], [64, 64]],
  [[16, 8], [32, 8], [32, 16], [64, 32]],
  [[8, 16], [8, 32], [16, 32], [32, 64]],
  [[8, 8], [8, 8], [8, 8], [8, 8]],
];

export interface Sprite {
  /** Posição na OAM (0 = à frente dos outros). */
  index: number;
  /** Canto superior esquerdo da caixa no ecrã (pode ser negativo). */
  x: number;
  y: number;
  /** Tamanho da textura. */
  w: number;
  h: number;
  /** Tamanho da caixa desenhada (o dobro nos sprites afins de tamanho duplo). */
  bw: number;
  bh: number;
  affine: boolean;
  semiTransparent: boolean;
  priority: number;
  bpp8: boolean;
  bank: number;
  tile: number;
  hflip: boolean;
  vflip: boolean;
  pa: number;
  pb: number;
  pc: number;
  pd: number;
  /** Chave do primeiro tile, para identificar o sprite sem guardar gráficos. */
  key: number;
}

function newSprite(): Sprite {
  return {
    index: 0, x: 0, y: 0, w: 8, h: 8, bw: 8, bh: 8, affine: false, semiTransparent: false, priority: 0,
    bpp8: false, bank: 0, tile: 0, hflip: false, vflip: false, pa: 256, pb: 0, pc: 0, pd: 256, key: 0,
  };
}

const s16 = (v: number) => (v << 16) >> 16;

/**
 * Lista os sprites visíveis, por ordem da OAM. `out` é reutilizado entre
 * frames; devolve quantos ficaram preenchidos.
 */
export function decodeSprites(s: VideoSnapshot, regs: VideoRegs, out: Sprite[]): number {
  if (!regs.objEnabled) return 0;
  const { oam, vram } = s;
  let count = 0;
  for (let i = 0; i < 128; i++) {
    const a0 = oam[i * 4]!;
    const a1 = oam[i * 4 + 1]!;
    const a2 = oam[i * 4 + 2]!;
    const affine = (a0 & 0x100) !== 0;
    if (!affine && (a0 & 0x200) !== 0) continue; // escondido
    const mode = (a0 >> 10) & 3;
    if (mode >= 2) continue; // janela de sprites ou valor proibido
    const shape = a0 >> 14;
    if (shape === 3) continue;
    const [w, h] = SIZES[shape]![a1 >> 14]!;
    const double = affine && (a0 & 0x200) !== 0;
    const bw = double ? w * 2 : w;
    const bh = double ? h * 2 : h;
    let x = a1 & 0x1ff;
    let y = a0 & 0xff;
    if (x >= SCREEN_W) x -= 512;
    if (y >= SCREEN_H) y -= 256;
    if (x + bw <= 0 || y + bh <= 0) continue;

    const sp = (out[count] ??= newSprite());
    sp.index = i;
    sp.x = x;
    sp.y = y;
    sp.w = w;
    sp.h = h;
    sp.bw = bw;
    sp.bh = bh;
    sp.affine = affine;
    sp.semiTransparent = mode === 1;
    sp.priority = (a2 >> 10) & 3;
    sp.bpp8 = (a0 & 0x2000) !== 0;
    sp.bank = sp.bpp8 ? 0 : a2 >> 12;
    sp.tile = a2 & 0x3ff;
    if (affine) {
      const group = ((a1 >> 9) & 31) * 16;
      sp.pa = s16(oam[group + 3]!);
      sp.pb = s16(oam[group + 7]!);
      sp.pc = s16(oam[group + 11]!);
      sp.pd = s16(oam[group + 15]!);
      sp.hflip = false;
      sp.vflip = false;
    } else {
      sp.hflip = (a1 & 0x1000) !== 0;
      sp.vflip = (a1 & 0x2000) !== 0;
    }
    const first = OBJ_BASE + ((sp.tile * 32) & OBJ_MASK);
    sp.key = first + (sp.bpp8 ? 64 : 32) <= OBJ_BASE + OBJ_MASK + 1 ? tileKey(vram, first, sp.bpp8, sp.bank) : 0;
    count++;
  }
  return count;
}

/** Índice de paleta do pixel (lx, ly) da textura do sprite; 0 = transparente. */
function texel(vram: ArrayLike<number>, sp: Sprite, obj1D: boolean, lx: number, ly: number): number {
  const tx = lx >> 3;
  const ty = ly >> 3;
  if (sp.bpp8) {
    const unit = obj1D ? (ty * (sp.w >> 3) + tx) * 2 : ty * 32 + tx * 2;
    const addr = OBJ_BASE + (((sp.tile + unit) * 32) & OBJ_MASK);
    return vram[addr + (ly & 7) * 8 + (lx & 7)]!;
  }
  const unit = obj1D ? ty * (sp.w >> 3) + tx : ty * 32 + tx;
  const addr = OBJ_BASE + (((sp.tile + unit) * 32) & OBJ_MASK);
  const byte = vram[addr + (ly & 7) * 4 + ((lx & 7) >> 1)]!;
  return lx & 1 ? byte >> 4 : byte & 15;
}

/**
 * Desenha a caixa do sprite em `dst`, com o canto superior esquerdo em
 * (ox, oy). Só escreve píxeis opacos. `pal` são as 512 cores; os sprites usam
 * a segunda metade.
 */
export function drawSprite(
  s: VideoSnapshot,
  sp: Sprite,
  obj1D: boolean,
  pal: Uint32Array,
  dst: Uint32Array,
  dstW: number,
  dstH: number,
  ox: number,
  oy: number,
  mask?: Uint8Array | null,
  maskBit = 0,
  mark?: Uint8Array | null,
  markValue = 0,
): void {
  const { vram } = s;
  const palBase = 256 + (sp.bpp8 ? 0 : sp.bank * 16);
  const { w, h, bw, bh } = sp;
  if (sp.affine) {
    const halfW = bw >> 1;
    const halfH = bh >> 1;
    for (let y = 0; y < bh; y++) {
      const dy = oy + y;
      if (dy < 0 || dy >= dstH) continue;
      let ax = sp.pa * -halfW + sp.pb * (y - halfH) + (w << 7);
      let ay = sp.pc * -halfW + sp.pd * (y - halfH) + (h << 7);
      for (let x = 0; x < bw; x++, ax += sp.pa, ay += sp.pc) {
        const dx = ox + x;
        if (dx < 0 || dx >= dstW) continue;
        const lx = ax >> 8;
        const ly = ay >> 8;
        if (lx < 0 || ly < 0 || lx >= w || ly >= h) continue;
        const idx = texel(vram, sp, obj1D, lx, ly);
        if (!idx) continue;
        const o = dy * dstW + dx;
        if (mask && (mask[o]! & maskBit) === 0) continue;
        dst[o] = pal[palBase + idx]!;
        if (mark) mark[o] = markValue;
      }
    }
    return;
  }
  for (let y = 0; y < h; y++) {
    const dy = oy + y;
    if (dy < 0 || dy >= dstH) continue;
    const ly = sp.vflip ? h - 1 - y : y;
    for (let x = 0; x < w; x++) {
      const dx = ox + x;
      if (dx < 0 || dx >= dstW) continue;
      const idx = texel(vram, sp, obj1D, sp.hflip ? w - 1 - x : x, ly);
      if (!idx) continue;
      const o = dy * dstW + dx;
      if (mask && (mask[o]! & maskBit) === 0) continue;
      dst[o] = pal[palBase + idx]!;
      if (mark) mark[o] = markValue;
    }
  }
}
