/**
 * Descodificação de um frame inteiro e composição 2D por software.
 *
 * `FrameDecoder.decode` lê os registos, as paletas, as camadas ligadas e os
 * sprites uma única vez por instantâneo. O resultado serve para três coisas:
 * as texturas do diorama, a sobreposição 2D nítida (menus e texto) e a vista
 * 2D do editor. `compose` junta as partes pedidas num ecrã de 240x160 pela
 * ordem de prioridades do hardware.
 */
import { blendOver, canAnchor, decodeAffineLayer, decodeTextLayer, GRID_W, newLayerGrid, placeLayerGrid, refreshTextLayer, TEX_W, TileKeyCache } from './layers';
import type { LayerGrid } from './layers';
import { buildPalettes, newPalettes } from './palette';
import type { Palettes } from './palette';
import { decodeRegs, isTileMode, newVideoRegs } from './regs';
import type { VideoRegs } from './regs';
import { SCREEN_H, SCREEN_W } from './snapshot';
import type { VideoSnapshot } from './snapshot';
import { decodeSprites, drawSprite } from './sprites';
import type { Sprite } from './sprites';

/** Os fundos de tiles só leem os primeiros 64 KiB da VRAM; o resto é dos sprites. */
const BG_VRAM_BYTES = 0x10000;
const VRAM_BLOCKS = 32;
const BLOCK_WORDS = BG_VRAM_BYTES / 4 / VRAM_BLOCKS;
/** A unidade em que se seguem as alterações aos tiles: um tile de 16 cores. */
const TILE_BYTES = 32;
const SIGNATURE_FIELDS = 10;

export const LAYER_OBJ = 4;
export const LAYER_BACKDROP = 5;

export type LayerPick = 0 | 1 | 2;

export interface ComposeSelection {
  /** Preencher primeiro com a cor de fundo. */
  backdrop: boolean;
  /** Por camada: 0 não desenha, 1 desenha tudo, 2 só as células marcadas em `cells`. */
  layers: readonly [LayerPick, LayerPick, LayerPick, LayerPick];
  /** Máscaras por camada (GRID_W x GRID_H) para o modo 2. */
  cells?: readonly (Uint8Array | null)[];
  /** Que sprites entram; por omissão nenhum. */
  sprite?: (sprite: Sprite) => boolean;
  /**
   * Sobreposição: o que não for desenhado fica transparente e as camadas
   * translúcidas ficam com alfa parcial em vez de se misturarem com o fundo.
   */
  overlay?: boolean;
}

export class FrameDecoder {
  readonly regs: VideoRegs = newVideoRegs();
  readonly palettes: Palettes = newPalettes();
  readonly grids: LayerGrid[] = [newLayerGrid(), newLayerGrid(), newLayerGrid(), newLayerGrid()];
  /** Fundos afins já no espaço do ecrã (índices 2 e 3). */
  readonly affine: (Uint32Array | null)[] = [null, null, null, null];
  readonly affineDrawn = [0, 0, 0, 0];
  readonly sprites: Sprite[] = [];
  spriteCount = 0;
  /** true quando o modo de vídeo é de tiles e não há ecrã apagado. */
  tileMode = false;
  /**
   * Descodificar o mapa inteiro de cada camada, e não só o que o ecrã
   * mostra. Só dá uma imagem certa em jogos que têm o mapa todo na memória de
   * vídeo; quem o diz é o perfil.
   */
  wholeMap = false;

  private readonly cache = new TileKeyCache();
  /** Cópia da parte da VRAM e da paleta de que os fundos dependem, para saber quando mudam. */
  private readonly lastVram = new Uint32Array(BG_VRAM_BYTES / 4);
  private readonly lastPal = new Uint16Array(256);
  /** Conta as descodificações; serve de relógio às alterações abaixo. */
  private epoch = 1;
  /** Em que época mudou pela última vez cada bloco de 2 KiB da VRAM dos fundos. */
  private readonly blockEpoch = new Uint32Array(VRAM_BLOCKS);
  private palEpoch = 1;
  /** Que tiles (de 32 em 32 bytes) mudaram desde a descodificação anterior. */
  private readonly changedTiles = new Uint8Array(BG_VRAM_BYTES / TILE_BYTES);
  private anyTileChanged = false;
  /** Em que época cada camada ficou em dia pela última vez. */
  private readonly layerEpoch = [0, 0, 0, 0];
  private vramBytes: Uint8Array | null = null;
  private vramWords: Uint32Array | null = null;
  /** Do que dependeu a última descodificação de cada camada. */
  private readonly signatures = [0, 1, 2, 3].map(() => new Float64Array(SIGNATURE_FIELDS));
  private readonly nextSignature = new Float64Array(SIGNATURE_FIELDS);
  private readonly windowMask = new Uint8Array(SCREEN_W * SCREEN_H);
  private hasWindows = false;
  private readonly topLayer = new Uint8Array(SCREEN_W * SCREEN_H);
  private snapshot: VideoSnapshot | null = null;

  /** Paleta com que uma camada (0-3 fundos, 4 sprites, 5 cor de fundo) é desenhada. */
  paletteFor(layer: number): Uint32Array {
    const { regs, palettes } = this;
    return regs.bldMode >= 2 && (regs.bldFirst >> layer) & 1 ? palettes.faded : palettes.plain;
  }

  decode(s: VideoSnapshot): void {
    this.snapshot = s;
    const regs = decodeRegs(s.io, this.regs);
    buildPalettes(s.pal, regs.bldMode, regs.evy, this.palettes);
    this.tileMode = isTileMode(regs);
    this.cache.next();
    this.spriteCount = 0;
    if (!this.tileMode) return;
    this.trackContent(s);
    const epoch = this.epoch;

    for (let i = 0; i < 4; i++) {
      const bg = regs.bgs[i]!;
      const grid = this.grids[i]!;
      const signature = this.signatures[i]!;
      this.affineDrawn[i] = 0;
      if (!bg.enabled) {
        if (grid.filled !== 0) this.retire(grid);
        signature[0] = 0;
        continue;
      }
      if (bg.affine) {
        const buf = (this.affine[i] ??= new Uint32Array(SCREEN_W * SCREEN_H));
        this.affineDrawn[i] = decodeAffineLayer(s, bg, this.paletteFor(i), buf);
        if (grid.filled !== 0) this.retire(grid);
        signature[0] = 0;
        continue;
      }
      // Uma camada só é descodificada de novo, por inteiro, quando muda o seu
      // mapa, a paleta, os seus registos ou o fade (e, presa ao ecrã, quando o
      // scroll passa para outro tile). Se o que mudou foi só o desenho de
      // alguns tiles — animações —, refazem-se as células que os usam. Com a
      // janela presa ao mapa, andar não obriga a nada disto.
      const anchored = this.wholeMap && canAnchor(bg);
      const faded = regs.bldMode >= 2 && ((regs.bldFirst >> i) & 1) === 1;
      const next = this.nextSignature;
      next[0] = 1;
      next[1] = anchored ? -1 : bg.hofs >> 3;
      next[2] = anchored ? -1 : bg.vofs >> 3;
      next[3] = bg.charBase;
      next[4] = bg.screenBase;
      next[5] = bg.mapW;
      next[6] = bg.mapH;
      next[7] = bg.bpp8 ? 1 : 0;
      next[8] = faded ? 1 + regs.bldMode * 32 + regs.evy : 0;
      next[9] = anchored ? 1 : 0;
      // uma camada que esteve desligada perdeu alterações: recomeça do zero
      let whole = this.layerEpoch[i] !== epoch - 1 || this.palEpoch === epoch;
      for (let k = 0; k < SIGNATURE_FIELDS; k++) {
        if (signature[k] !== next[k]) {
          whole = true;
          signature[k] = next[k]!;
        }
      }
      if (!whole) {
        const first = (bg.screenBase >> 11) & 31;
        const count = (bg.mapW === 64 ? 2 : 1) * (bg.mapH === 64 ? 2 : 1);
        for (let k = 0; k < count; k++) if (this.blockEpoch[(first + k) & 31] === epoch) whole = true;
      }
      this.layerEpoch[i] = epoch;
      if (whole) {
        decodeTextLayer(s, bg, this.paletteFor(i), this.cache, grid, anchored);
        continue;
      }
      placeLayerGrid(bg, grid, anchored);
      if (!this.anyTileChanged || grid.tileHi < grid.tileLo) continue;
      const last = Math.min(VRAM_BLOCKS - 1, grid.tileHi >> 11);
      for (let b = grid.tileLo >> 11; b <= last; b++) {
        if (this.blockEpoch[b] === epoch) {
          refreshTextLayer(s, bg, this.paletteFor(i), this.cache, grid, anchored, this.changedTiles);
          break;
        }
      }
    }
    this.spriteCount = decodeSprites(s, regs, this.sprites);
    this.buildWindowMask();
  }

  /** Uma camada de texto deixou de o ser (desligada, ou passou a ter rotação): fica vazia. */
  private retire(grid: LayerGrid): void {
    grid.filled = 0;
    grid.version++;
    grid.dirtyCount = -1;
  }

  /**
   * Dá conta de alterações à VRAM dos fundos (os primeiros 64 KiB) e à sua
   * paleta desde a descodificação anterior: que blocos de 2 KiB mudaram e,
   * dentro deles, que tiles.
   */
  private trackContent(s: VideoSnapshot): void {
    const { lastVram, lastPal, blockEpoch, changedTiles } = this;
    if (this.vramBytes !== s.vram) {
      // outra memória (o core recriou as vistas, ou é outro instantâneo): compara-se de novo
      this.vramBytes = s.vram;
      this.vramWords = (s.vram.byteOffset & 3) === 0 && s.vram.byteLength >= BG_VRAM_BYTES ? new Uint32Array(s.vram.buffer, s.vram.byteOffset, BG_VRAM_BYTES / 4) : null;
    }
    const words = this.vramWords;
    const next = ++this.epoch;
    if (this.anyTileChanged) {
      changedTiles.fill(0);
      this.anyTileChanged = false;
    }
    if (words) {
      for (let b = 0; b < VRAM_BLOCKS; b++) {
        const start = b * BLOCK_WORDS;
        const end = start + BLOCK_WORDS;
        let differs = false;
        for (let i = start; i < end; i++) {
          if (words[i] !== lastVram[i]) {
            differs = true;
            break;
          }
        }
        if (!differs) continue;
        // que tiles deste bloco mudaram (8 palavras cada)
        for (let t = start; t < end; t += TILE_BYTES / 4) {
          for (let i = t; i < t + TILE_BYTES / 4; i++) {
            if (words[i] !== lastVram[i]) {
              changedTiles[(t * 4) / TILE_BYTES] = 1;
              break;
            }
          }
        }
        lastVram.set(words.subarray(start, end), start);
        blockEpoch[b] = next;
        this.anyTileChanged = true;
      }
    } else {
      // sem alinhamento para comparar depressa: conta tudo como mudado
      blockEpoch.fill(next);
      changedTiles.fill(1);
      this.anyTileChanged = true;
    }
    const pal = s.pal;
    for (let i = 0; i < 256; i++) {
      if (pal[i] !== lastPal[i]) {
        lastPal.set(pal.subarray(0, 256));
        this.palEpoch = next;
        break;
      }
    }
  }

  private buildWindowMask(): void {
    const { regs, windowMask } = this;
    this.hasWindows = regs.win0On || regs.win1On || regs.winObjOn;
    if (!this.hasWindows) return;
    const in0 = regs.winIn & 0x3f;
    const in1 = (regs.winIn >> 8) & 0x3f;
    const outside = regs.winOut & 0x3f;
    const { win0, win1 } = regs;
    for (let y = 0; y < SCREEN_H; y++) {
      const row0 = regs.win0On && y >= win0.y1 && y < win0.y2;
      const row1 = regs.win1On && y >= win1.y1 && y < win1.y2;
      const o = y * SCREEN_W;
      for (let x = 0; x < SCREEN_W; x++) {
        windowMask[o + x] =
          row0 && x >= win0.x1 && x < win0.x2 ? in0 : row1 && x >= win1.x1 && x < win1.x2 ? in1 : outside;
      }
    }
  }

  /**
   * Compõe as partes pedidas em `dst` (240x160, RGBA). Fora do modo de tiles
   * não desenha nada: aí vale o 2D original do core.
   */
  compose(dst: Uint32Array, sel: ComposeSelection): void {
    const { regs } = this;
    const s = this.snapshot;
    const overlay = sel.overlay === true;
    const top = this.topLayer;
    if (sel.backdrop) {
      dst.fill(this.paletteFor(LAYER_BACKDROP)[0]!);
      top.fill(LAYER_BACKDROP);
    } else {
      dst.fill(0);
      top.fill(255);
    }
    if (!s || !this.tileMode) return;
    const mask = this.hasWindows ? this.windowMask : null;
    const alphaMode = regs.bldMode === 1;

    for (let prio = 3; prio >= 0; prio--) {
      for (let i = 3; i >= 0; i--) {
        const bg = regs.bgs[i]!;
        const pick = sel.layers[i]!;
        if (!pick || !bg.enabled || bg.priority !== prio) continue;
        const blend = alphaMode && ((regs.bldFirst >> i) & 1) === 1;
        if (bg.affine) {
          this.drawAffine(dst, i, mask, blend, overlay);
        } else {
          this.drawGrid(dst, i, pick === 2 ? (sel.cells?.[i] ?? null) : null, pick === 2, mask, blend, overlay);
        }
      }
      if (!sel.sprite) continue;
      const objBlendAll = alphaMode && ((regs.bldFirst >> LAYER_OBJ) & 1) === 1;
      const pal = this.paletteFor(LAYER_OBJ);
      for (let n = this.spriteCount - 1; n >= 0; n--) {
        const sp = this.sprites[n]!;
        if (sp.priority !== prio || !sel.sprite(sp)) continue;
        if (sp.semiTransparent || objBlendAll) {
          this.drawSpriteBlended(dst, sp, pal, mask, overlay);
        } else {
          drawSprite(s, sp, regs.obj1D, pal, dst, SCREEN_W, SCREEN_H, sp.x, sp.y, mask, 1 << LAYER_OBJ, top, LAYER_OBJ);
        }
      }
    }
  }

  private readonly scratch = new Uint32Array(128 * 128);

  private drawSpriteBlended(dst: Uint32Array, sp: Sprite, pal: Uint32Array, mask: Uint8Array | null, overlay: boolean): void {
    const s = this.snapshot!;
    const { regs, scratch, topLayer } = this;
    scratch.fill(0, 0, sp.bw * sp.bh);
    drawSprite(s, sp, regs.obj1D, pal, scratch, sp.bw, sp.bh, 0, 0);
    const alpha = Math.round((regs.eva * 255) / 16);
    for (let y = 0; y < sp.bh; y++) {
      const dy = sp.y + y;
      if (dy < 0 || dy >= SCREEN_H) continue;
      for (let x = 0; x < sp.bw; x++) {
        const dx = sp.x + x;
        if (dx < 0 || dx >= SCREEN_W) continue;
        const c = scratch[y * sp.bw + x]!;
        if (!c) continue;
        const o = dy * SCREEN_W + dx;
        if (mask && (mask[o]! & (1 << LAYER_OBJ)) === 0) continue;
        const below = topLayer[o]!;
        if (below !== 255 && (regs.bldSecond >> below) & 1) blendOver(dst, o, c, regs.eva, regs.evb);
        else if (overlay && below === 255 && regs.bldSecond) dst[o] = ((c & 0x00ffffff) | (alpha << 24)) >>> 0;
        else dst[o] = c;
        topLayer[o] = LAYER_OBJ;
      }
    }
  }

  private drawGrid(
    dst: Uint32Array,
    layer: number,
    cells: Uint8Array | null,
    onlyCells: boolean,
    mask: Uint8Array | null,
    blend: boolean,
    overlay: boolean,
  ): void {
    const grid = this.grids[layer]!;
    if (grid.filled === 0 || (onlyCells && !cells)) return;
    const { regs, topLayer } = this;
    const { color, offX, offY } = grid;
    const bit = 1 << layer;
    const alpha = Math.round((regs.eva * 255) / 16);
    for (let y = 0; y < SCREEN_H; y++) {
      const sy = y + offY;
      const srcRow = sy * TEX_W + offX;
      const dstRow = y * SCREEN_W;
      const cellRow = (sy >> 3) * GRID_W;
      for (let x = 0; x < SCREEN_W; x++) {
        const c = color[srcRow + x]!;
        if (c === 0) continue;
        if (onlyCells && !cells![cellRow + ((x + offX) >> 3)]) continue;
        const o = dstRow + x;
        if (mask && (mask[o]! & bit) === 0) continue;
        if (blend) {
          const below = topLayer[o]!;
          if (below !== 255 && (regs.bldSecond >> below) & 1) blendOver(dst, o, c, regs.eva, regs.evb);
          else if (overlay && below === 255 && regs.bldSecond) dst[o] = ((c & 0x00ffffff) | (alpha << 24)) >>> 0;
          else dst[o] = c;
        } else {
          dst[o] = c;
        }
        topLayer[o] = layer;
      }
    }
  }

  private drawAffine(dst: Uint32Array, layer: number, mask: Uint8Array | null, blend: boolean, overlay: boolean): void {
    const src = this.affine[layer];
    if (!src || this.affineDrawn[layer] === 0) return;
    const { regs, topLayer } = this;
    const bit = 1 << layer;
    const alpha = Math.round((regs.eva * 255) / 16);
    for (let o = 0; o < SCREEN_W * SCREEN_H; o++) {
      const c = src[o]!;
      if (c === 0) continue;
      if (mask && (mask[o]! & bit) === 0) continue;
      if (blend) {
        const below = topLayer[o]!;
        if (below !== 255 && (regs.bldSecond >> below) & 1) blendOver(dst, o, c, regs.eva, regs.evb);
        else if (overlay && below === 255 && regs.bldSecond) dst[o] = ((c & 0x00ffffff) | (alpha << 24)) >>> 0;
        else dst[o] = c;
      } else {
        dst[o] = c;
      }
      topLayer[o] = layer;
    }
  }
}

export const ALL_LAYERS: readonly [LayerPick, LayerPick, LayerPick, LayerPick] = [1, 1, 1, 1];
