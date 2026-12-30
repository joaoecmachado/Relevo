import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { MetatileArt } from '../src/voxel/art';
import { carryFade } from '../src/voxel/atlas';
import { Bus, lz77 } from '../src/voxel/bus';
import { readField } from '../src/voxel/field';
import { detectGame } from '../src/voxel/games';
import { inspect, mismatchAt45 } from '../src/voxel/check';
import { furnitureModel, topAt } from '../src/voxel/furniture';
import { buildStamp, buildTerrain } from '../src/voxel/geometry';
import { borderCell, connectionOrigin, mapHeaderAddress, NORTH, readMap, romCells } from '../src/voxel/maps';
import { buildRegion } from '../src/voxel/region';
import { analyze, GRASS, LEDGE, MASS, StampImage, SUB, WATER } from '../src/voxel/shapes';
import { listMaps, rankIssues, survey, surveyMap } from '../src/voxel/survey';
import { decodePalettes, decodeTiles, MetatileTable } from '../src/voxel/tileset';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
/** O mesmo homebrew nas três disposições de memória. */
const ROMS = { F: 'public/demo/relevo-vila.gba', E: 'tests/roms/vila-e.gba', S: 'tests/roms/vila-s.gba' };
const TOWN = 0;
const ROUTE = 1;
const ROOM = 2;
/** A oficina: um exemplar de cada feitio de móvel. */
const LAB = 3;
const OFFICE = 4;

function open(path: string) {
  const rom = new Uint8Array(readFileSync(join(root, path)));
  const bus = new Bus(rom, new Uint8Array(0x40000), new Uint8Array(0x8000));
  const game = detectGame(rom)!;
  const map = (num: number) => readMap(bus, game, mapHeaderAddress(bus, game, 0, num), `0.${num}`)!;
  const study = (num: number) => {
    const m = map(num);
    const region = buildRegion(bus, game, m, romCells(bus, m), 12);
    const palette = decodePalettes(bus, game, m.primary, m.secondary);
    const art = new MetatileArt(new MetatileTable(bus, game, m.primary, m.secondary), decodeTiles(bus, game, m.primary, m.secondary), palette);
    const shapes = analyze(region, art);
    /** Objetos cuja base está dentro do próprio mapa, em coordenadas dele. */
    const objects = shapes.placements
      .map((p) => ({ kind: p.stamp.kind, w: p.stamp.w, h: p.stamp.h, stamp: p.stamp, x: p.x + region.x0, y: p.y + region.y0 }))
      .filter((o) => o.x >= 0 && o.y >= 0 && o.x < m.w && o.y < m.h);
    const kindAt = (x: number, y: number) => shapes.kind[(y - region.y0) * region.w + x - region.x0]!;
    const heightAt = (x: number, y: number) => shapes.heights[((y - region.y0) * SUB + 1) * region.w * SUB + (x - region.x0) * SUB + 1]!;
    return { map: m, region, art, shapes, palette, objects, kindAt, heightAt };
  };
  return { rom, bus, game, map, study };
}

describe('memória', () => {
  it('endereços fora das zonas conhecidas dão zero em vez de rebentar', () => {
    const bus = new Bus(new Uint8Array(16).fill(7), new Uint8Array(0x40000), new Uint8Array(0x8000));
    expect(bus.u32(0x08000000)).toBe(0x07070707);
    expect(bus.u32(0x0800000e)).toBe(0);
    expect(bus.u32(0)).toBe(0);
    expect(bus.u16(0xffffffff)).toBe(0);
    expect(bus.bytes(0x02040000 - 4, 4)).toHaveLength(4);
    expect(bus.inRom(0x08000010)).toBe(false);
  });

  it('descomprime LZ77 e recusa dados estragados', () => {
    // "abcabcabcabc": três letras e uma cópia de nove para trás
    const data = [0x10, 12, 0, 0, 0b00010000, 97, 98, 99, 0x60, 0x02];
    const bus = new Bus(Uint8Array.from(data), new Uint8Array(4), new Uint8Array(4));
    expect(String.fromCharCode(...lz77(bus, 0x08000000)!)).toBe('abcabcabcabc');
    const broken = new Bus(Uint8Array.from([0x10, 12, 0, 0, 0x80, 0x60, 0x02]), new Uint8Array(4), new Uint8Array(4));
    expect(lz77(broken, 0x08000000)).toBeNull();
    expect(lz77(new Bus(new Uint8Array(8), new Uint8Array(4), new Uint8Array(4)), 0x08000000)).toBeNull();
  });

  it('só aceita os jogos que conhece, na revisão que conhece', () => {
    const { rom } = open(ROMS.F);
    expect(detectGame(rom)).toMatchObject({ code: 'RLVF', family: 'F' });
    const other = Uint8Array.from(rom);
    other[0xbc] = 9;
    expect(detectGame(other)).toBeNull();
    other[0xbc] = 0;
    other[0xac] = 0x58;
    expect(detectGame(other)).toBeNull();
    expect(detectGame(new Uint8Array(10))).toBeNull();
  });

  it('lê a posição, a câmara e a escuridão das grutas; recusa RAM incoerente', () => {
    const { rom, game } = open(ROMS.F);
    const ewram = new Uint8Array(0x40000);
    const iwram = new Uint8Array(0x8000);
    const bus = new Bus(rom, ewram, iwram);
    const poke = (address: number, value: number, bytes: number) => {
      const memory = address >>> 24 === 2 ? ewram : iwram;
      const at = address & (address >>> 24 === 2 ? 0x3ffff : 0x7fff);
      for (let i = 0; i < bytes; i++) memory[at + i] = (value >> (i * 8)) & 0xff;
    };
    const save = 0x02025500;
    const header = mapHeaderAddress(bus, game, 0, TOWN);
    for (let i = 0; i < 0x1c; i++) poke(game.mapHeader + i, bus.u8(header + i), 1);
    poke(game.mainState + 4, game.overworld | 1, 4);
    poke(game.backupLayout, 40 + 15, 4);
    poke(game.backupLayout + 4, 36 + 14, 4);
    poke(game.save, save, 4);
    poke(save, 19, 2);
    poke(save + 2, 15, 2);
    poke(game.cameraPan + 2, 32, 2);
    expect(readField(bus, game)).toMatchObject({ playerX: 19, playerY: 15, camX: 12 * 16, camY: 8 * 16 + 40, darkness: 0, mapType: 1, sprites: [] });
    // às escuras, o jogo diz por níveis quanto se vê à volta da personagem
    poke(save + 0x30, 4, 1);
    expect(readField(bus, game)).toMatchObject({ darkness: 24 });
    poke(save + 0x30, 0, 1);
    poke(game.backupLayout, 99, 4);
    expect(readField(bus, game)).toBe('map');
  });

  it('com a RAM a zeros não há mundo', () => {
    const { bus, game } = open(ROMS.F);
    expect(readField(bus, game)).toBe('not-overworld');
  });
});

describe.each(Object.entries(ROMS))('disposição %s', (_, path) => {
  const { bus, game, map, study } = open(path);

  it('lê mapas, ligações e moldura', () => {
    const town = map(TOWN);
    expect([town.w, town.h, town.type]).toEqual([40, 36, 1]);
    expect(town.connections).toHaveLength(1);
    expect(town.connections[0]).toMatchObject({ direction: NORTH, offset: 0, key: '0.1' });
    expect(connectionOrigin(town, map(ROUTE), NORTH, 0)).toEqual([0, -36]);
    // a moldura continua a floresta do interior do mapa, com o mesmo alinhamento
    const cells = romCells(bus, town);
    for (const [x, y] of [[0, 0], [1, 0], [0, 1], [1, 1]] as const) {
      expect(borderCell(bus, game, town, x - 2, y - 2) & 0x3ff).toBe(cells[(2 + y) * town.w + x]! & 0x3ff);
    }
  });

  it('reconhece casas, árvores, cercas, água, relva e degraus', () => {
    const { objects, kindAt, art } = study(TOWN);
    const boxes = objects.filter((o) => o.kind === 'box');
    expect(boxes.map((o) => [o.x, o.y, o.w, o.h])).toEqual([[8, 11, 5, 5], [25, 11, 5, 5]]);
    // uma árvore sozinha e as da floresta são o mesmo objeto de 2x3
    const trees = objects.filter((o) => o.w === 2 && o.h === 3);
    expect(trees.every((o) => o.kind === 'round')).toBe(true);
    expect(trees.some((o) => o.x === 12 && o.y === 28)).toBe(true);
    // floresta: 2 colunas de cada lado x 18, mais 6 + 7 no topo x 2, 16 em baixo x 2, e 4 soltas
    expect(trees).toHaveLength(2 * 2 * 18 + (6 + 7) * 2 + 16 * 2 + 6);
    // a base destas duas partilha o tile com a relva e com uma sombra pintada: só contam as folhas
    for (const [x, y] of [[21, 25], [34, 21]] as const) {
      const tree = trees.find((o) => o.x === x && o.y === y)!;
      const image = new StampImage(tree.stamp, art);
      expect(image.rowWidth(image.bottom - 1)).toBeLessThan(12);
      expect(image.widest()).toBeLessThan(30);
    }
    expect(objects.filter((o) => o.kind === 'thin').length).toBeGreaterThan(8);
    expect(kindAt(28, 20)).toBe(WATER);
    expect(kindAt(24, 28)).toBe(GRASS);
    expect(kindAt(8, 24)).toBe(LEDGE);
  });

  it('uma falésia separa dois níveis e a escada sobe entre eles', () => {
    const { shapes, kindAt, heightAt } = study(ROUTE);
    expect(kindAt(10, 11)).toBe(MASS);
    expect(shapes.levelHeight).toBeGreaterThan(20);
    expect(heightAt(12, 8)).toBe(shapes.levelHeight);
    expect(heightAt(12, 16)).toBe(0);
    const stairs = [10, 11, 12].map((y) => heightAt(19, y));
    expect(stairs[0]).toBeGreaterThan(stairs[1]!);
    expect(stairs[1]).toBeGreaterThan(stairs[2]!);
    // debaixo das árvores o chão continua plano
    expect(heightAt(0, 30)).toBe(0);
  });

  it('numa sala há parede ao fundo e os móveis ficam de pé', () => {
    const { shapes, objects, art, palette, map: room } = study(ROOM);
    expect(shapes.walls).toHaveLength(room.w);
    expect(shapes.walls.every((c) => c.to - c.from === 2)).toBe(true);
    const shelf = objects.find((o) => o.x === 1)!;
    expect(shelf).toMatchObject({ kind: 'furniture', w: 2, h: 3 });
    // a estante está desenhada por cima da parede: é mais alta do que funda
    expect(buildStamp(shelf.stamp, art, palette).height).toBeGreaterThan(24);
    const table = objects.find((o) => o.w === 3)!;
    expect(buildStamp(table.stamp, art, palette).height).toBeLessThan(14);
  });

  describe('móveis', () => {
    const { shapes, region, objects, art, palette } = study(LAB);
    const at = (x: number, y: number) => objects.find((o) => x >= o.x && x < o.x + o.w && y <= o.y && y > o.y - o.h)!;
    const model = (x: number, y: number) => furnitureModel(new StampImage(at(x, y).stamp, art), art, palette);
    const heights = (x: number, y: number) => [...new Set(model(x, y).columns.flatMap((c) => c.map((r) => r.height)))];

    it('cada um tem a altura com que foi desenhado', () => {
      // [célula, altura no desenho]: nenhuma pode falhar por mais de dois píxeis
      const drawn: [string, number, number, number][] = [
        ['mesa', 10, 5, 7], ['máquina redonda', 2, 5, 9], ['caixote', 0, 4, 13], ['estante', 1, 8, 19], ['televisão', 3, 10, 17], ['cama', 5, 11, 8], ['balcão', 10, 11, 10],
      ];
      for (const [name, x, y, want] of drawn) for (const h of heights(x, y)) expect(Math.abs(h - want), `${name}: ${h} em vez de ${want}`).toBeLessThanOrEqual(2);
    });

    it('visto a 45 graus é o próprio desenho', () => {
      for (const o of objects.filter((o) => o.kind === 'furniture')) {
        expect(mismatchAt45(o.stamp, art, buildStamp(o.stamp, art, palette)), `${o.x},${o.y}`).toBeLessThan(0.12);
      }
      // e a medida dá mesmo pelos erros: a mesa seis píxeis fora do sítio
      const table = at(10, 5).stamp;
      const moved = buildStamp(table, art, palette);
      for (let i = 2; i < moved.position.length; i += 3) moved.position[i]! -= 6;
      expect(mismatchAt45(table, art, moved)).toBeGreaterThan(0.2);
    });

    it('o que o jogo desenha dentro da parede sai dela, e o quadro e a janela ficam', () => {
      expect(shapes.walls).toHaveLength(15);
      expect(shapes.walls.every((c) => c.to - c.from === 3)).toBe(true);
      expect(shapes.inset).toBeGreaterThan(0);
      // máquina, máquina baixa, ecrã em cima da secretária, estantes
      expect(heights(0, 2)[0]).toBeGreaterThan(17);
      expect(heights(1, 2)[0]).toBeLessThan(16);
      expect(heights(3, 2).length).toBeGreaterThan(1);
      expect(heights(12, 2)[0]).toBeGreaterThan(22);
      const wall = (x: number, y: number) => shapes.paper.has((y - region.y0) * region.w + x - region.x0);
      expect(wall(12, 1)).toBe(true);
      expect(wall(7, 0) || wall(7, 1) || wall(8, 1)).toBe(false);
    });

    it('sabe-se a que altura pousar o que está em cima da mesa', () => {
      const table = at(10, 5);
      const top = topAt(model(10, 5), 24, table.h * 16 - 8)!;
      expect(top.height).toBeGreaterThan(5);
      expect(top.foot - top.back).toBeGreaterThan(9);
      // o balcão em L mantém o canto: os dois braços acabam em sítios diferentes
      const feet = model(10, 11).columns.map((c) => c[c.length - 1]!.foot);
      expect(Math.max(...feet) - Math.min(...feet)).toBe(16);
    });
  });

  it('a vistoria não encontra nada nos mapas de teste, e encontra o que se estragar', () => {
    for (const num of [TOWN, ROUTE, ROOM, LAB, OFFICE]) {
      const { region, shapes, art, palette } = study(num);
      const { findings, pieces } = inspect(region, shapes, art, palette);
      expect(findings, `mapa ${num}`).toEqual([]);
      expect(Object.values(pieces).reduce((a, b) => a + b, 0)).toBeGreaterThan(1);
    }
    const { region, shapes, art, palette } = study(LAB);
    // tira-se uma coluna à parede e põe-se a mesa um passo para o lado de quem anda
    const broken = { ...shapes, walls: shapes.walls.filter((c) => c.x !== 6 - region.x0), placements: shapes.placements.map((p) => (p.stamp.w === 3 && p.y + region.y0 === 5 ? { ...p, y: p.y + 1 } : p)) };
    const faults = inspect(region, broken, art, palette).findings.map((f) => f.fault);
    expect(faults).toContain('wall-gap');
    expect(faults).toContain('in-the-way');
  });

  it('percorre todos os mapas do jogo a partir da ROM', async () => {
    const entries = listMaps(bus, game);
    expect(entries.map((e) => e.map.key)).toEqual(['0.0', '0.1', '0.2', '0.3', '0.4']);
    const seen: number[] = [];
    const result = (await survey(bus, game, (done) => seen.push(done), () => false))!;
    expect(result.maps).toHaveLength(5);
    expect(result.issues).toEqual([]);
    expect(seen[seen.length - 1]).toBe(5);
    // cada objeto diferente vem descrito uma vez, só com medidas
    const table = result.shapes.find((o) => o.map === '0.3' && o.x === 9 && o.y === 5)!;
    expect(table).toMatchObject({ kind: 'furniture', cells: [3, 2, 1, 0], sure: true, n: 1 });
    expect(table.parts!.length).toBeGreaterThan(0);
    const shelf = result.shapes.find((o) => o.map === '0.3' && o.y === 8)!;
    expect(shelf.form).toBe('front');
    expect(shelf.n).toBeGreaterThan(0);
    // e nada disto é uma imagem: nem textos compridos nem listas do tamanho de um tile
    const walk = (v: unknown): void => {
      if (typeof v === 'string') expect(v.length).toBeLessThan(16);
      else if (Array.isArray(v)) {
        if (v.every((n) => typeof n === 'number')) expect(v.length).toBeLessThan(64);
        v.forEach(walk);
      } else if (v && typeof v === 'object') Object.values(v).forEach(walk);
    };
    walk(result.shapes);
    walk(result.maps);
    expect(new Set(Object.keys(result.maps[0]!))).toEqual(new Set(['key', 'twins', 'w', 'h', 'type', 'sets', 'pieces', 'triangles', 'ms', 'findings', 'outcome']));
  });

  it('um mapa estragado não para a verificação, e o mesmo defeito em várias casas conta uma vez', () => {
    const [town] = listMaps(bus, game);
    const report = surveyMap(bus, game, { map: { ...town!.map, w: -1 }, twins: [] });
    expect(report.findings[0]!.fault).toBe('error');
    expect(report.error).toBeTruthy();
    const flat = { fault: 'flat' as const, x: 1, y: 2, size: 2, ids: [5, 4] };
    const good = surveyMap(bus, game, town!);
    const issues = rankIssues([{ ...good, findings: [flat] }, { ...good, key: '0.9', findings: [{ ...flat, x: 7, ids: [4, 5] }] }, report], game.primaryMetatiles);
    expect(issues.map((i) => i.fault)).toEqual(['error', 'flat']);
    expect(issues[1]!.places.map((p) => p.key)).toEqual(['0.0', '0.9']);
  });

  it('a geometria só aponta para píxeis do próprio metatile e não tem buracos nos números', () => {
    const { region, shapes, objects, art, palette } = study(TOWN);
    const meshes = [...Object.values(buildTerrain(region, shapes)), ...new Set(objects.map((o) => o.stamp))].flatMap((m) =>
      m === null ? [] : 'position' in m ? [m] : [buildStamp(m, art, palette)],
    );
    expect(meshes.length).toBeGreaterThan(6);
    for (const m of meshes) {
      expect(m.position.every(Number.isFinite)).toBe(true);
      for (let i = 0; i < m.uv.length / 2; i++) {
        const u = m.uv[i * 2]! / 16 - m.cell[i * 4]! * 16;
        const v = m.uv[i * 2 + 1]! / 16 - m.cell[i * 4 + 1]! * 16;
        if (u < 0 || v < 0 || u > 16 || v > 16) throw new Error(`fora da célula: ${u}, ${v}`);
      }
    }
  });
});

it('um fade do mapa atual passa para as paletas dos mapas vizinhos', () => {
  const rom = new Uint16Array(256).map((_, i) => (i * 1237) & 0x7fff);
  const half = rom.map((c) => ((c & 31) >> 1) | ((((c >> 5) & 31) >> 1) << 5) | ((((c >> 10) & 31) >> 1) << 10));
  const out = new Uint16Array(256);
  carryFade(rom, half, 112, rom, out);
  for (let i = 0; i < 256; i++) for (const k of [0, 5, 10]) expect(Math.abs(((out[i]! >> k) & 31) - ((half[i]! >> k) & 31))).toBeLessThanOrEqual(1);
  carryFade(rom, new Uint16Array(256), 112, rom, out);
  expect(out.every((c) => c === 0)).toBe(true);
});
