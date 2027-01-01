/**
 * O estado do mundo neste frame: mapa atual, câmara e personagens, lidos da
 * RAM. Tudo é confirmado antes de se usar; à primeira incoerência devolve-se
 * null e o ecrã fica em 2D.
 */
import type { Bus } from './bus';
import type { GameLayout } from './games';

export interface FieldSprite {
  /** Número no array de sprites do jogo: identifica-o de frame para frame. */
  id: number;
  /** Canto superior esquerdo, em píxeis do mapa, sem o deslocamento do salto. */
  x: number;
  y: number;
  /** Altura acima do chão (o salto), em píxeis. */
  lift: number;
  w: number;
  h: number;
  flipX: boolean;
  flipY: boolean;
  tile: number;
  palette: number;
  priority: number;
  /** Ordem do jogo entre sprites sobrepostos: menor fica à frente. */
  order: number;
  blend: boolean;
  /** Pertence a uma personagem ou objeto do mapa. */
  object: boolean;
  player: boolean;
  /** Partes, quando a figura é feita de vários retângulos (posições relativas ao canto). */
  parts: { x: number; y: number; w: number; h: number; tile: number }[] | null;
}

export interface FieldState {
  header: number;
  mapGroup: number;
  mapNum: number;
  mapType: number;
  layout: number;
  /** Píxel do mapa no canto superior esquerdo do ecrã. */
  camX: number;
  camY: number;
  /** Célula do jogador. */
  playerX: number;
  playerY: number;
  /** Raio de luz à volta da personagem numa gruta às escuras; 0 = tudo à vista. */
  darkness: number;
  /** Paleta dos sprites do tempo (chuva, neve), ou -1. */
  weatherPalette: number;
  /** Personagens e efeitos presos ao mundo. */
  sprites: FieldSprite[];
}

const SPRITE_SIZE = 0x44;
const OBJECT_SIZE = 0x24;
/** [forma][tamanho] -> largura e altura. */
const SIZES: [number, number][][] = [
  [[8, 8], [16, 16], [32, 32], [64, 64]],
  [[16, 8], [32, 8], [32, 16], [64, 32]],
  [[8, 16], [8, 32], [16, 32], [32, 64]],
];
const s8 = (v: number) => (v << 24) >> 24;

/** Porque é que não há mundo para mostrar (vai para o relatório). */
export type FieldFailure = 'not-overworld' | 'map' | 'camera';

/** Em que mapa o jogo está, ou que mapa está a carregar. */
export type Place = Pick<FieldState, 'header' | 'layout' | 'mapGroup' | 'mapNum'> & { save: number; w: number; h: number };

/** Null enquanto as várias cópias que o jogo tem do mapa não disserem o mesmo. */
export function readPlace(bus: Bus, game: GameLayout): Place | null {
  const layout = bus.u32(game.mapHeader);
  if (!bus.inRom(layout, 0x18)) return null;
  const w = bus.s32(layout);
  const h = bus.s32(layout + 4);
  if (bus.s32(game.backupLayout) !== w + 15 || bus.s32(game.backupLayout + 4) !== h + 14) return null;
  const save = game.saveIsPointer ? bus.u32(game.save) : game.save;
  if (!bus.inEwram(save, 8)) return null;
  return { header: game.mapHeader, layout, mapGroup: bus.u8(save + 4), mapNum: bus.u8(save + 5), save, w, h };
}

export function readField(bus: Bus, game: GameLayout): FieldState | FieldFailure {
  // o bit baixo do endereço da rotina diz só que é código de 16 bits
  if (((bus.u32(game.mainState + 4) & ~1) >>> 0) !== game.overworld) return 'not-overworld';
  const place = readPlace(bus, game);
  if (!place) return 'map';
  const { save, w, h } = place;
  const posX = bus.s16(save);
  const posY = bus.s16(save + 2);
  if (posX < -MARGIN || posY < -MARGIN || posX > w + MARGIN || posY > h + MARGIN) return 'camera';

  const pan = (address: number) => bus.s16(address);
  const camX = (posX - 7) * 16 + s8(bus.u8(game.cameraOffset) + pan(game.cameraPan) - bus.u8(game.cameraOffset + 2) * 8);
  const camY = (posY - 7) * 16 + s8(bus.u8(game.cameraOffset + 1) + pan(game.cameraPan + 2) + 8 - bus.u8(game.cameraOffset + 3) * 8);

  const state: FieldState = {
    header: place.header,
    mapGroup: place.mapGroup,
    mapNum: place.mapNum,
    mapType: bus.u8(game.mapHeader + 0x17),
    layout: place.layout,
    camX,
    camY,
    playerX: posX,
    playerY: posY,
    darkness: game.darkness[bus.u8(save + 0x30)] ?? 0,
    weatherPalette: weatherSpritePalette(bus, game),
    sprites: [],
  };
  readSprites(bus, game, state);
  return state;
}
const MARGIN = 8;

function readSprites(bus: Bus, game: GameLayout, state: FieldState): void {
  // que sprites pertencem a personagens
  const owner = new Int8Array(64).fill(-1);
  for (let i = 0; i < 16; i++) {
    const at = game.objectEvents + i * OBJECT_SIZE;
    const flags = bus.u32(at);
    if (!(flags & 1)) continue;
    const sprite = bus.u8(at + 4);
    if (sprite < 64) owner[sprite] = (flags >> 16) & 1;
  }
  const offsetX = bus.s16(game.coordOffsetX);
  const offsetY = bus.s16(game.coordOffsetY);
  const { weatherPalette } = state;
  const figures = new Set<number>();

  for (let pass = 0; pass < 2; pass++) {
    for (let i = 0; i < 64; i++) {
      // primeiro as personagens: os reflexos reconhecem-se por lhes copiarem os tiles
      if ((owner[i]! >= 0) !== (pass === 0)) continue;
      const at = game.sprites + i * SPRITE_SIZE;
      const flags = bus.u8(at + 0x3e);
      // em uso, presos ao mundo e visíveis
      if ((flags & 7) !== 3) continue;
      const oam0 = bus.u16(at);
      const oam1 = bus.u16(at + 2);
      const oam2 = bus.u16(at + 4);
      const mode = (oam0 >> 10) & 3;
      if (mode === 2) continue; // janela de objetos
      const size = SIZES[oam0 >> 14]?.[oam1 >> 14];
      if (!size) continue;
      const tile = oam2 & 0x3ff;
      const priority = (oam2 >> 10) & 3;
      if (pass === 1 && figures.has(tile) && priority === 3) continue; // reflexo do jogo: a água da maqueta tem os seus
      const palette = oam2 >> 12;
      if (owner[i]! < 0 && palette === weatherPalette) continue;
      const affine = (oam0 & 0x100) !== 0;
      const lift = -bus.s16(at + 0x26);
      const x = bus.s16(at + 0x20) + bus.s16(at + 0x24) + bus.s8(at + 0x28) + offsetX + state.camX;
      const y = bus.s16(at + 0x22) + bus.s8(at + 0x29) + offsetY + state.camY;
      if (pass === 0) figures.add(tile);
      const flipX = !affine && (oam1 & 0x1000) !== 0;
      state.sprites.push({
        id: i,
        x,
        y,
        lift,
        w: size[0],
        h: size[1],
        flipX,
        flipY: !affine && (oam1 & 0x2000) !== 0,
        tile,
        palette,
        priority,
        order: bus.u8(at + 0x43),
        blend: mode === 1,
        object: owner[i]! >= 0,
        player: owner[i]! === 1,
        parts: readParts(bus, game, at, tile, flipX),
      });
    }
  }
}

function readParts(bus: Bus, game: GameLayout, at: number, tile: number, flipX: boolean): FieldSprite['parts'] {
  const tables = bus.u32(at + 0x18);
  if (!bus.inRom(tables, 8)) return null;
  const table = tables + (bus.u8(at + 0x42) & 63) * 8;
  const count = bus.u8(table);
  const list = bus.u32(table + 4);
  if (count === 0 || count > 32 || !bus.inRom(list, count * 4)) return null;
  const wide = game.family === 'S';
  const stride = wide ? 6 : 4;
  const parts: NonNullable<FieldSprite['parts']> = [];
  const originX = bus.s8(at + 0x28);
  const originY = bus.s8(at + 0x29);
  for (let k = 0; k < count; k++) {
    const p = list + k * stride;
    let x = wide ? bus.s16(p) : bus.s8(p);
    const y = wide ? bus.s16(p + 2) : bus.s8(p + 1);
    const bits = bus.u16(p + (wide ? 4 : 2));
    const size = SIZES[bits & 3]?.[(bits >> 2) & 3];
    if (!size) return null;
    if (flipX) x = -x - size[0];
    parts.push({ x: x - originX, y: y - originY, w: size[0], h: size[1], tile: (tile + ((bits >> 4) & 0x3ff)) & 0x3ff });
  }
  return parts;
}

/** Paleta dos sprites do tempo (chuva, neve, nuvens): ficam de fora, cobrem o ecrã todo. */
function weatherSpritePalette(bus: Bus, game: GameLayout): number {
  const current = bus.u8(game.weather + 0x6d0);
  return current !== 0 && current !== 2 ? bus.u8(game.weather + 0x6d4) & 15 : -1;
}
