/**
 * Tilesets tal como estão na ROM: tiles de 8x8 a 4 bits, paletas, metatiles
 * (8 entradas de tilemap: 4 da camada de baixo, 4 da de cima) e atributos.
 */
import { lz77 } from './bus';
import type { Bus } from './bus';
import type { GameLayout } from './games';

/** Forma como o jogo distribui um metatile pelas camadas. */
export const LAYER_NORMAL = 0; // a de cima tapa as personagens
export const LAYER_COVERED = 1; // tudo por baixo das personagens
export const LAYER_SPLIT = 2;

export interface TilesetInfo {
  address: number;
  compressed: boolean;
  tiles: number;
  palettes: number;
  metatiles: number;
  attributes: number;
}

export function readTileset(bus: Bus, game: GameLayout, address: number): TilesetInfo | null {
  if (!bus.inRom(address, 0x18)) return null;
  const info: TilesetInfo = {
    address,
    compressed: bus.u8(address) !== 0,
    tiles: bus.u32(address + 4),
    palettes: bus.u32(address + 8),
    metatiles: bus.u32(address + 0xc),
    attributes: bus.u32(address + (game.family === 'F' ? 0x14 : 0x10)),
  };
  const ok = [info.tiles, info.palettes, info.metatiles, info.attributes].every((p) => bus.inRom(p));
  return ok ? info : null;
}

/** Os 1024 tiles (4bpp, 32 KiB) que o jogo teria na VRAM com este par de tilesets. */
export function decodeTiles(bus: Bus, game: GameLayout, primary: TilesetInfo, secondary: TilesetInfo): Uint8Array {
  const out = new Uint8Array(1024 * 32);
  const put = (set: TilesetInfo, first: number, count: number) => {
    const size = count * 32;
    let data: Uint8Array<ArrayBufferLike> | null;
    if (set.compressed) data = lz77(bus, set.tiles);
    else {
      const room = bus.rom.length - (set.tiles & 0x1ffffff);
      data = bus.bytes(set.tiles, Math.min(size, room));
    }
    if (data) out.set(data.subarray(0, size), first * 32);
  };
  put(primary, 0, game.primaryTiles);
  put(secondary, game.primaryTiles, 1024 - game.primaryTiles);
  return out;
}

/** 16 paletas de 16 cores (BGR555) para este par. */
export function decodePalettes(bus: Bus, game: GameLayout, primary: TilesetInfo, secondary: TilesetInfo): Uint16Array {
  const out = new Uint16Array(256);
  for (let p = 0; p < 13; p++) {
    const from = (p < game.primaryPalettes ? primary : secondary).palettes + p * 32;
    for (let i = 0; i < 16; i++) out[p * 16 + i] = bus.u16(from + i * 2);
  }
  return out;
}

/** Os metatiles de um par, com o que a vista precisa de saber de cada um. */
export class MetatileTable {
  /** 8 entradas por metatile. */
  readonly entries = new Uint16Array(1024 * 8);
  readonly behavior = new Uint8Array(1024);
  readonly layer = new Uint8Array(1024);

  constructor(
    bus: Bus,
    readonly game: GameLayout,
    readonly primary: TilesetInfo,
    readonly secondary: TilesetInfo,
  ) {
    for (let id = 0; id < 1024; id++) {
      const first = id < game.primaryMetatiles;
      const set = first ? primary : secondary;
      const n = first ? id : id - game.primaryMetatiles;
      for (let k = 0; k < 8; k++) this.entries[id * 8 + k] = bus.u16(set.metatiles + (n * 8 + k) * 2);
      if (game.family === 'F') {
        const a = bus.u32(set.attributes + n * 4);
        this.behavior[id] = a & 0xff;
        this.layer[id] = (a >>> 29) & 3;
      } else {
        const a = bus.u16(set.attributes + n * 2);
        this.behavior[id] = a & 0xff;
        this.layer[id] = (a >> 12) & 15;
      }
    }
  }
}
