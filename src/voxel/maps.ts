/** Mapas: o cabeçalho, a grelha de células e o que está ligado a cada lado. */
import type { Bus } from './bus';
import type { GameLayout } from './games';
import { readTileset } from './tileset';
import type { TilesetInfo } from './tileset';

export const SOUTH = 1;
export const NORTH = 2;
export const WEST = 3;
export const EAST = 4;

/** Margem que o jogo junta à volta do mapa na cópia em RAM. */
export const MAP_OFFSET = 7;
const UNDEFINED_CELL = 0x3ff;
const MAX_SIDE = 512;

export interface MapInfo {
  key: string;
  header: number;
  layout: number;
  w: number;
  h: number;
  /** Endereço da grelha na ROM (u16 por célula). */
  grid: number;
  border: { w: number; h: number; cells: number };
  primary: TilesetInfo;
  secondary: TilesetInfo;
  type: number;
  connections: { direction: number; offset: number; key: string; header: number }[];
}

export interface PlacedMap {
  map: MapInfo;
  /** Posição do canto, em células, no referencial do mapa atual. */
  x: number;
  y: number;
}

/** Mapa interior: sem ligações nem céu. */
export const isIndoor = (type: number): boolean => type === 8 || type === 9 || type === 0;

export function mapHeaderAddress(bus: Bus, game: GameLayout, group: number, num: number): number {
  const list = bus.u32(game.mapGroups + group * 4);
  return bus.inRom(list) ? bus.u32(list + num * 4) : 0;
}

/** Lê um mapa a partir do seu cabeçalho (na ROM ou na cópia em RAM). */
export function readMap(bus: Bus, game: GameLayout, header: number, key: string): MapInfo | null {
  const layout = bus.u32(header);
  if (!bus.inRom(layout, 0x18)) return null;
  const w = bus.s32(layout);
  const h = bus.s32(layout + 4);
  if (w < 1 || h < 1 || w > MAX_SIDE || h > MAX_SIDE || w * h > 0x4000) return null;
  const border = bus.u32(layout + 8);
  const grid = bus.u32(layout + 0xc);
  if (!bus.inRom(grid, w * h * 2)) return null;
  const primary = readTileset(bus, game, bus.u32(layout + 0x10));
  const secondary = readTileset(bus, game, bus.u32(layout + 0x14));
  if (!primary || !secondary) return null;
  const bw = game.family === 'F' ? bus.u8(layout + 0x18) || 2 : 2;
  const bh = game.family === 'F' ? bus.u8(layout + 0x19) || 2 : 2;

  const connections: MapInfo['connections'] = [];
  const links = bus.u32(header + 0xc);
  if (bus.inRom(links, 8)) {
    const count = bus.s32(links);
    const list = bus.u32(links + 4);
    for (let i = 0; i < Math.min(count, 16) && bus.inRom(list + i * 12, 12); i++) {
      const at = list + i * 12;
      const direction = bus.u8(at);
      if (direction < SOUTH || direction > EAST) continue;
      const group = bus.u8(at + 8);
      const num = bus.u8(at + 9);
      connections.push({ direction, offset: bus.s32(at + 4), key: `${group}.${num}`, header: mapHeaderAddress(bus, game, group, num) });
    }
  }
  return { key, header, layout, w, h, grid, border: { w: bw, h: bh, cells: border }, primary, secondary, type: bus.u8(header + 0x17), connections };
}

/** Onde fica, em relação ao mapa, o canto de um mapa ligado a ele. */
export function connectionOrigin(from: MapInfo, to: MapInfo, direction: number, offset: number): [number, number] {
  switch (direction) {
    case NORTH: return [offset, -to.h];
    case SOUTH: return [offset, from.h];
    case WEST: return [-to.w, offset];
    default: return [from.w, offset];
  }
}

/** Célula da moldura que o jogo repete fora dos mapas, em coordenadas do mapa. */
export function borderCell(bus: Bus, game: GameLayout, map: MapInfo, x: number, y: number): number {
  const { w, h, cells } = map.border;
  const mod = (a: number, n: number) => ((a % n) + n) % n;
  // nas disposições E e S a moldura conta a partir da margem da cópia (7 células)
  const shift = game.family === 'F' ? 0 : MAP_OFFSET + 1;
  return bus.u16(cells + (mod(y + shift, h) * w + mod(x + shift, w)) * 2) | 0xc00;
}

/** Todas as células de um mapa, da ROM. */
export function romCells(bus: Bus, map: MapInfo): Uint16Array {
  const out = new Uint16Array(map.w * map.h);
  for (let i = 0; i < out.length; i++) out[i] = bus.u16(map.grid + i * 2);
  return out;
}

/**
 * As células do mapa atual tal como estão agora em RAM: o jogo troca algumas
 * enquanto se joga (árvores cortadas, portas, pedras). Null se a cópia não
 * for a deste mapa.
 */
export function liveCells(bus: Bus, game: GameLayout, map: MapInfo, out: Uint16Array): boolean {
  const width = bus.s32(game.backupLayout);
  const height = bus.s32(game.backupLayout + 4);
  const cells = bus.u32(game.backupLayout + 8);
  if (width !== map.w + MAP_OFFSET * 2 + 1 || height !== map.h + MAP_OFFSET * 2 || !bus.inEwram(cells, width * height * 2)) return false;
  const base = (cells & 0x3ffff) + (MAP_OFFSET * width + MAP_OFFSET) * 2;
  const { ewram } = bus;
  for (let y = 0; y < map.h; y++) {
    let from = base + y * width * 2;
    for (let x = 0; x < map.w; x++, from += 2) {
      const cell = ewram[from]! | (ewram[from + 1]! << 8);
      out[y * map.w + x] = cell === UNDEFINED_CELL ? 0xc00 : cell;
    }
  }
  return true;
}
