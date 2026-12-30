/**
 * Um mapa com margem à volta: as células dos mapas ligados e, fora deles, a
 * moldura que o jogo repete. A margem dá contexto (uma floresta não acaba no
 * limite do mapa) e o que se vê para lá dele.
 */
import type { Bus } from './bus';
import type { GameLayout } from './games';
import { borderCell, connectionOrigin, isIndoor, readMap } from './maps';
import type { MapInfo } from './maps';
import type { Region } from './shapes';

const UNDERGROUND = 4;

export interface PaddedRegion extends Region {
  /** 1 nas células deste mapa ou da sua moldura; 0 nas que são de outro mapa. */
  own: Uint8Array;
}

export function buildRegion(bus: Bus, game: GameLayout, map: MapInfo, cells: Uint16Array, margin: number): PaddedRegion {
  const indoor = isIndoor(map.type);
  const pad = indoor ? 1 : margin;
  const w = map.w + pad * 2;
  const h = map.h + pad * 2;
  const out = new Uint16Array(w * h);
  const unknown = new Uint8Array(w * h);
  const own = new Uint8Array(w * h).fill(1);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const mx = x - pad;
      const my = y - pad;
      const inside = mx >= 0 && my >= 0 && mx < map.w && my < map.h;
      out[y * w + x] = inside ? cells[my * map.w + mx]! : borderCell(bus, game, map, mx, my);
    }
  }
  for (const link of map.connections) {
    const other = readMap(bus, game, link.header, link.key);
    if (!other) continue;
    const [ox, oy] = connectionOrigin(map, other, link.direction, link.offset);
    const samePrimary = other.primary.address === map.primary.address;
    const sameSecondary = other.secondary.address === map.secondary.address;
    for (let y = Math.max(0, oy + pad); y < Math.min(h, oy + pad + other.h); y++) {
      for (let x = Math.max(0, ox + pad); x < Math.min(w, ox + pad + other.w); x++) {
        const i = y * w + x;
        const mx = x - pad;
        const my = y - pad;
        if (mx >= 0 && my >= 0 && mx < map.w && my < map.h) continue;
        const cell = bus.u16(other.grid + ((y - pad - oy) * other.w + (x - pad - ox)) * 2);
        out[i] = cell;
        own[i] = 0;
        const primary = (cell & 0x3ff) < game.primaryMetatiles;
        unknown[i] = (primary ? samePrimary : samePrimary && sameSecondary) ? 0 : 1;
      }
    }
  }
  return { w, h, x0: -pad, y0: -pad, cells: out, unknown, own, indoor, underground: map.type === UNDERGROUND };
}
