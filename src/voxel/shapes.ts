/**
 * Do mapa 2D às formas: que células são chão, água, relva alta, degraus,
 * falésias, e que conjuntos de células são um objeto (árvore, casa, cerca).
 *
 * O jogo não diz o que é uma árvore. O que diz é: por onde se anda, a
 * elevação de cada célula, o comportamento de cada metatile e que píxeis
 * ficam por cima das personagens. O resto deduz-se da arte: um objeto é um
 * grupo de células sólidas cujos píxeis continuam uns nos outros; uma
 * floresta é o mesmo grupo repetido.
 */
import { CELL } from './art';
import type { MetatileArt } from './art';
import { formOf, surfaceOf } from './games';
import type { Form, Surface } from './games';
import { partitionHeight } from './furniture';
import { canonical, closeWoods, findRock, houseIds } from './scenery';
import { LAYER_NORMAL } from './tileset';
import { findBlanks, findNetwork, readWalls } from './walls';
import type { Network, Walls } from './walls';

/** Resolução do relevo: colunas por lado de célula. */
export const SUB = 4;
const STEP = CELL / SUB;

export type Kind = 'round' | 'plant' | 'thin' | 'box' | 'furniture';

/** Um objeto: uma imagem de w x h células que se põe de pé. */
export interface Stamp {
  key: string;
  kind: Kind;
  w: number;
  h: number;
  /** Metatile de cada célula; -1 onde não há nada. */
  ids: Int16Array;
  /** Linhas de células que ocupam chão (as outras só passam por cima). */
  solidRows: number;
  /** Linhas de células desenhadas por cima da parede do fundo: o objeto é pelo menos dessa altura. */
  wallRows: number;
  door: boolean;
  /** O que o jogo diz que isto é, se o disser. */
  form?: Form | undefined;
  /** Desenhado dentro da parede, que recua isto para lhe dar fundo. */
  inset?: number | undefined;
  /** Que células ocupam chão, quando não são as filas de baixo inteiras (uma máquina em L). */
  solid?: string | undefined;
  /** Divisórias de uma sala: têm todas esta altura, em píxeis, por mais voltas que deem. */
  rise?: number | undefined;
}
export interface Placement {
  stamp: Stamp;
  /** Célula mais a sudoeste da base. */
  x: number;
  y: number;
}
/** Parede do fundo de uma sala: coluna x, da linha `from` até ao chão em `to`. */
export interface WallColumn {
  x: number;
  from: number;
  to: number;
}

export type CellKind = 0 | 1 | 2 | 3 | 4 | 5;
export const FLAT = 0;
export const WATER = 1;
export const GRASS = 2;
export const LEDGE = 3;
/** Há um objeto por cima: o chão desenha-se só com a camada de baixo. */
export const OBJECT = 4;
/** Massa sólida (falésia, parede de gruta): sobe do chão. */
export const MASS = 5;

export interface Region {
  /** Tamanho com margem, em células. */
  w: number;
  h: number;
  /** Célula do mapa que corresponde ao canto da região. */
  x0: number;
  y0: number;
  /** id | colisão << 10 | elevação << 12. */
  cells: Uint16Array;
  /** Célula de outro mapa com tiles que este par não tem. */
  unknown: Uint8Array;
  indoor: boolean;
  /** Gruta: não há casas, só rocha. */
  underground: boolean;
}

export interface Shapes {
  kind: Uint8Array;
  /** Altura do terreno, SUB x SUB por célula, em píxeis. */
  heights: Float32Array;
  /** Metatile cuja camada de baixo serve de chão sob os objetos; -1 = o próprio. */
  floor: Int16Array;
  placements: Placement[];
  walls: WallColumn[];
  /** 1 nas células que são parede: não têm chão. */
  wall: Uint8Array;
  /** Metatile da parede lisa, atrás dos móveis que o jogo desenhou nela. */
  paper: Map<number, number>;
  /** Quanto a parede recua, em píxeis, para esses móveis terem fundo. */
  inset: number;
  /** Medidas da parede, para a verificação. */
  strips: number[][];
  /** Colunas da sala em que não se leu parede, por razão e altura. */
  refused: Record<string, number>;
  /** Alturas que se mediram nas divisórias, e em quantos píxeis de largura cada uma. */
  rises: Record<string, number>;
  /** Células com alguma coisa alta em cima (para o escurecido junto à base). */
  tall: Uint8Array;
  levelHeight: number;
}

export function analyze(region: Region, art: MetatileArt): Shapes {
  const { w, h, cells, unknown, indoor } = region;
  const n = w * h;
  const family = art.table.game.family;
  const trunks = indoor ? new Uint8Array(1024) : closeWoods(region, art, (m) => ['door', 'water', 'grass', 'ledge'].includes(surfaceOf(family, art.table.behavior[m]!)));
  const id = new Int16Array(n);
  const solid = new Uint8Array(n);
  const surface: Surface[] = new Array(n);
  for (let i = 0; i < n; i++) {
    id[i] = unknown[i] ? -1 : cells[i]! & 0x3ff;
    surface[i] = id[i]! < 0 ? 'ground' : surfaceOf(family, art.table.behavior[id[i]!]!);
    // uma porta faz parte da casa, mesmo quando se pode andar por cima dela
    solid[i] = id[i]! >= 0 && ((cells[i]! & 0xc00) !== 0 || surface[i] === 'door') ? 1 : 0;
  }
  // o chão conhece-se primeiro: é o que está por baixo de quem anda
  for (let i = 0; i < n; i++) if (id[i]! >= 0 && !solid[i] && surface[i] !== 'water' && !trunks[id[i]!]) {
    art.addGround(id[i]!);
    if (indoor && art.topCount(id[i]!) === 0) art.addFloor(id[i]!);
  }

  art.learnColors(id.filter((m, i) => m >= 0 && !solid[i] && surface[i] === 'ground' && !trunks[m]), id);
  // tiles que só aparecem em água: uma célula sólida que os use é a margem de um lago, não um muro
  const waterTiles = new Set<number>();
  for (let i = 0; i < n; i++) if (surface[i] === 'water' && id[i]! >= 0) for (const t of art.tilesOf(id[i]!)) if (!art.groundTiles.has(t)) waterTiles.add(t);

  if (indoor) findBlanks(region, id, solid, art);
  const network = indoor ? findNetwork(region, id, solid, art) : null;
  const read = network && readWalls(region, id, solid, art, network);
  const walls = read?.columns ?? [];
  const wall = new Uint8Array(n);
  for (const c of walls) for (let y = c.from; y < c.to; y++) wall[y * w + c.x] = 1;
  const kind = new Uint8Array(n);
  const object = new Uint8Array(n);
  const tall = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const m = id[i]!;
    // o preto à volta das salas não é um objeto: colava-se a tudo o que lhe toca
    if (m < 0 || art.isVoid(m)) continue;
    // e o que uma sala tem fora do mapa é só a moldura que se repete
    if (indoor && (i % w < -region.x0 || i < -region.y0 * w || i % w >= w + region.x0 || i >= n + region.y0 * w)) continue;
    const s = surface[i]!;
    if (s === 'water') kind[i] = WATER;
    else if (s === 'ledge') kind[i] = LEDGE;
    else {
      if (s === 'grass') kind[i] = GRASS;
      if (solid[i] && waterTiles.size && s !== 'door' && art.tilesOf(m).some((t) => waterTiles.has(t))) continue;
      if (read?.plain[i]) continue;
      if (read?.furnished[i]) object[i] = 1;
      else if (solid[i]) object[i] = count(art.mask(m)) > 6 ? 1 : 0;
      else if (art.table.layer[m] === LAYER_NORMAL && art.topCount(m) > 6) object[i] = 2; // passa por cima
    }
  }

  // daqui em diante, duas variantes da mesma árvore são a mesma árvore
  // uma porta de gruta não faz da montanha uma casa
  const houses = indoor ? null : houseIds(region, id, (i) => surface[i] === 'door' && !(family === 'F' && art.table.behavior[id[i]!] === CAVE_DOOR));
  const twins = houses && canonical(id.filter((_, i) => object[i]! > 0), art, (m) => !houses[m] && surfaceOf(family, art.table.behavior[m]!) === 'ground');
  const look = twins ? id.map((m) => (m < 0 ? m : twins[m]!)) : id;
  // água e margens também são sólidas e também enchem blocos: não são rocha
  const firm = object.map((o) => (o === 1 ? 1 : 0));
  const rock = houses && findRock(region, art, look, id, firm, houses);
  // a rocha é terreno: sai de cena antes de se separarem os objetos
  if (rock) {
    for (let i = 0; i < n; i++) {
      if (!rock[i]) continue;
      kind[i] = MASS;
      tall[i] = 1;
      object[i] = 0;
    }
  }
  const placer = new Placer(region, art, look, id, solid, surface, object, wall, kind, tall, read, rock, houses, network);
  const placements = placer.run();
  for (let i = 0; i < n; i++) if (wall[i]) tall[i] = 1;

  const floor = new Int16Array(n).fill(-1);
  fillFloor(region, id, kind, art, floor);
  const { heights, levelHeight } = buildHeights(region, solid, surface, kind);
  return { kind, heights, floor, placements, walls, wall, paper: read?.paper ?? new Map(), inset: read?.inset ?? 0, strips: read?.strips ?? [], refused: read?.refused ?? {}, rises: placer.rises, tall, levelHeight };
}

function count(mask: Uint8Array): number {
  let c = 0;
  for (const v of mask) c += v;
  return c;
}

// ------------------------------------------------------------------ paredes

// ------------------------------------------------------------------ objetos

interface Group {
  cells: number[];
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/** Fila de um objeto repetido em altura, e a que distância está da base. */
interface Known {
  stamp: Stamp;
  phase: number;
  period: number;
}

/** Filas a partir das quais uma coluna estreita já não é um objeto só. */
const TOWER = 5;
/** Dentro de casa, mais células pegadas do que estas não são um móvel. */
const MAX_FURNITURE = 40;
/** Entrada de gruta na família F; nas outras o mesmo número é uma porta de casa. */
const CAVE_DOOR = 0x60;
/** Maior do que isto não é uma casa: é uma casa pegada a outra coisa. */
const MAX_HOUSE_W = 16;
const MAX_HOUSE_H = 9;

class Placer {
  private readonly out: Placement[] = [];
  /** Filas já vistas em objetos completos: servem os que a margem corta. */
  private readonly known = new Map<string, Known>();
  private readonly deferred: { group: Group; rows: Int16Array[] }[] = [];
  private readonly mixed: Group[] = [];
  readonly rises: Record<string, number> = {};

  constructor(
    private readonly region: Region,
    private readonly art: MetatileArt,
    /** O metatile de cada célula, já sem as variantes de vizinhança. */
    private readonly id: Int16Array,
    /** O que o mapa lá tem mesmo. */
    private readonly own: Int16Array,
    private readonly solid: Uint8Array,
    private readonly surface: Surface[],
    private readonly object: Uint8Array,
    private readonly wall: Uint8Array,
    private readonly kind: Uint8Array,
    private readonly tall: Uint8Array,
    private readonly backdrop: Walls | null,
    private readonly rock: Uint8Array | null,
    private readonly houses: Uint8Array | null,
    private readonly network: Network | null,
  ) {}

  run(): Placement[] {
    const small = (g: Group) => (g.x1 - g.x0 + 1) * (g.y1 - g.y0 + 1) <= 4 && g.cells.some((i) => this.surface[i] === 'door');
    let groups = this.components();
    if (this.network) groups = this.partitions(groups);
    // a entrada de uma gruta só se percebe depois de se saber onde está a montanha
    for (const group of groups) if (!small(group)) this.place(group);
    for (const group of groups) if (small(group)) this.place(group);
    // as que ficaram para o fim: cortadas, ou sem se lhes ver a copa
    this.placeDeferred();
    // e as misturas: agora que se sabe como são as árvores deste mapa, tiram-se de lá
    for (const group of this.mixed) for (const part of this.pullTrees(group)) this.place(part, true);
    this.placeDeferred();
    return this.out;
  }
  private placeDeferred(): void {
    for (const { group, rows } of this.deferred.splice(0)) this.placeCut(group, rows);
  }

  /**
   * Divisórias de uma sala: o grupo todo é uma peça com uma só altura. Trata delas
   * e devolve o resto. Um grupo é divisória se tiver uma das faixas que correm para
   * norte, se for feito só das mesmas peças, ou se for grande demais para um móvel.
   */
  private partitions(groups: Group[]): Group[] {
    const { strip, thick } = this.network!;
    const solids = (g: Group) => g.cells.filter((i) => this.solid[i]).length;
    const free = (g: Group) => !g.cells.every((i) => this.wall[i] && !this.backdrop?.furnished[i]);
    const inner = groups.filter((g) => free(g) && (g.cells.some((i) => strip[i]) || solids(g) > MAX_FURNITURE));
    if (!inner.length) return groups;
    // a altura vê-se nas que correm para os lados, e é a mesma em toda a sala: a mais vista
    const votes = new Map<number, number>();
    const pieces = new Set<number>();
    const measure = (g: Group) => {
      const { rise, width, ids } = partitionHeight(new StampImage(this.partitionStamp(g, 0), this.art), thick);
      if (!rise) return;
      votes.set(rise, (votes.get(rise) ?? 0) + width);
      if (g.cells.some((i) => strip[i])) for (const m of ids) pieces.add(m);
    };
    inner.forEach(measure);
    for (let i = 0; i < strip.length; i++) if (strip[i]) pieces.add(this.own[i]!);
    for (const g of groups) {
      if (inner.includes(g) || !free(g) || !solids(g) || !g.cells.every((i) => !this.solid[i] || pieces.has(this.own[i]!))) continue;
      inner.push(g);
      measure(g);
    }
    for (const [rise, width] of votes) this.rises[rise] = width;
    const [usual] = [...votes].sort((a, b) => b[1] - a[1])[0] ?? [0];
    // uma vedação sozinha, sem nada que lhe diga a altura, trata-se como as outras peças
    const done = new Set(inner.filter((g) => usual || solids(g) > MAX_FURNITURE));
    for (const g of done) this.emit(this.partitionStamp(g, usual || 16), g.x0, g.y1, g.cells);
    return groups.filter((g) => !done.has(g));
  }
  private partitionStamp(group: Group, rise: number): Stamp {
    const gw = group.x1 - group.x0 + 1;
    const gh = group.y1 - group.y0 + 1;
    let wallRows = 0;
    for (let y = group.y0; y <= group.y1; y++) if (group.cells.some((i) => this.wall[i] && Math.floor(i / this.region.w) === y)) wallRows++;
    const inset = this.backdrop?.inset && wallRows && group.cells.some((i) => this.backdrop!.furnished[i]) ? this.backdrop.inset : 0;
    return this.stampOf(this.rowsOf(group, gw, gh, this.own), gw, this.solidRows(group), false, wallRows, 'furniture', undefined, inset, undefined, rise);
  }
  private components(): Group[] {
    const { w, h } = this.region;
    const n = w * h;
    const parent = new Int32Array(n);
    for (let i = 0; i < n; i++) parent[i] = i;
    const find = (i: number): number => {
      while (parent[i] !== i) i = parent[i] = parent[parent[i]!]!;
      return i;
    };
    const below = this.neighbourStats(w);
    const above = this.neighbourStats(-w);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = y * w + x;
        if (!this.object[i]) continue;
        if (x + 1 < w && this.object[i + 1] && this.joined(this.id[i]!, this.id[i + 1]!, false)) parent[find(i)] = find(i + 1);
        if (y + 1 < h && this.object[i + w]) {
          const a = this.id[i]!;
          const b = this.id[i + w]!;
          // uma base com muitas coisas diferentes por baixo não continua nelas, a não
          // ser que a de baixo nunca apareça sem ela: o pé de uma árvore é dessa árvore
          const alone = (from: Map<number, Map<number, number>>, p: number, q: number) => (from.get(p)?.get(q) ?? 0) * 2 < (from.get(p)?.get(-1) ?? 0) && (from.get(p)?.get(-1) ?? 0) >= 3;
          const own = (above.get(b)?.get(-1) ?? 0) >= 3 && (above.get(b)?.get(a) ?? 0) >= (above.get(b)?.get(-1) ?? 0) * 0.8;
          const loose = this.solid[i] === 1 && alone(below, a, b) && !own;
          const upright = this.backdrop?.furnished[i] && this.backdrop.furnished[i + w];
          // e um pé estreito, meio escondido por ter cores do chão, ainda lhe toca
          if (upright || this.joined(a, b, true, loose) || (own && !this.region.indoor && (this.edge(a, b, true) & 255) >= 4)) parent[find(i)] = find(i + w);
        }
      }
    }
    const groups = new Map<number, Group>();
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = y * w + x;
        if (!this.object[i]) continue;
        const root = find(i);
        let g = groups.get(root);
        if (!g) groups.set(root, (g = { cells: [], x0: x, y0: y, x1: x, y1: y }));
        g.cells.push(i);
        g.x0 = Math.min(g.x0, x);
        g.x1 = Math.max(g.x1, x);
        g.y1 = y;
      }
    }
    return [...groups.values()];
  }

  /** Para cada metatile, o que tem a `step` células dele e quantas vezes (a chave -1 guarda o total). */
  private neighbourStats(step: number): Map<number, Map<number, number>> {
    const stats = new Map<number, Map<number, number>>();
    const { id } = this;
    for (let i = Math.max(0, -step); i < id.length && i + step < id.length; i++) {
      if (!this.object[i] || id[i + step]! < 0) continue;
      let m = stats.get(id[i]!);
      if (!m) stats.set(id[i]!, (m = new Map()));
      m.set(id[i + step]!, (m.get(id[i + step]!) ?? 0) + 1);
      m.set(-1, (m.get(-1) ?? 0) + 1);
    }
    return stats;
  }

  private readonly edges = new Map<number, number>();
  /** Píxeis que se tocam na fronteira entre dois metatiles: comuns | maior lado << 8. */
  private edge(a: number, b: number, vertical: boolean): number {
    const key = a * 2048 + b * 2 + (vertical ? 1 : 0);
    let v = this.edges.get(key);
    if (v === undefined) {
      const ma = this.art.mask(a);
      const mb = this.art.mask(b);
      let both = 0;
      let na = 0;
      let nb = 0;
      for (let k = 0; k < CELL; k++) {
        const pa = vertical ? ma[15 * CELL + k]! : ma[k * CELL + 15]!;
        const pb = vertical ? mb[k]! : mb[k * CELL]!;
        both += pa & pb;
        na += pa;
        nb += pb;
      }
      v = both | (Math.max(na, nb) << 8);
      this.edges.set(key, v);
    }
    return v;
  }
  private joined(a: number, b: number, vertical: boolean, loose = false): boolean {
    const v = this.edge(a, b, vertical);
    const both = v & 255;
    const most = v >> 8;
    if (loose) return both >= 6 && both >= most * 0.9;
    return both >= 6 && both >= most * 0.55;
  }

  // ---- que objeto é cada grupo

  private place(all: Group, last = false): void {
    if (!all.cells.some((i) => this.solid[i])) return; // só passa por cima: fica pintado no chão
    const group = this.trim(all);
    if (group.cells.every((i) => this.wall[i] && !this.backdrop?.furnished[i])) return; // janelas e quadros ficam na parede
    const door = group.cells.some((i) => this.surface[i] === 'door');
    const gw = group.x1 - group.x0 + 1;
    const gh = group.y1 - group.y0 + 1;
    const loose = group.cells.length < gw * gh * 0.78;
    if (!last && !this.region.indoor && gh >= 3 && (door ? loose || gh > 7 : gw >= 3)) {
      this.mixed.push(group);
      return;
    }
    if (!door && this.isTerrain(group)) {
      this.massOf(group);
      return;
    }
    if (door && gw * gh <= 4 && this.besideMass(group)) {
      this.massOf(group); // a boca de uma gruta é da montanha
      return;
    }
    if (door && gw * gh > 6 && (loose || gw > MAX_HOUSE_W || gh > MAX_HOUSE_H)) {
      const parts = this.carve(group);
      if (parts) {
        for (const part of parts) this.place(part, last);
        return;
      }
      if (loose && (gw > MAX_HOUSE_W || gh > MAX_HOUSE_H)) {
        this.massOf(group); // uma porta numa encosta, sem casa nenhuma à volta
        return;
      }
    }
    if (!door && this.placeAlike(group)) return;
    if (!door && gw >= 4) {
      const parts = this.splitColumns(group, gw);
      if (parts) {
        for (const part of parts) this.place(part, last);
        return;
      }
    }
    const rows = this.rowsOf(group, gw, gh);
    if (!door && gw <= 3 && (group.y0 === 0 || group.y1 === this.region.h - 1 || this.unknownBeside(group, -1) || this.unknownBeside(group, 1))) {
      // cortado pela margem: espera-se por outro igual e inteiro
      this.deferred.push({ group, rows });
      return;
    }
    // uma fila de árvores para trás é cheia e repetida como a rocha, mas tem copa
    if (!door && gw <= 4 && this.placeStack(group, rows, gw, gh)) return;
    if (!door && !this.region.indoor && gw <= 4 && gh >= 2 && (this.coverage(rows[0]!) >= 0.82 || rows[gh - 1]!.join() === rows[gh - 3]?.join())) {
      // sem copa à vista, ou a acabar a meio de uma árvore: pode ser parte de outra
      this.deferred.push({ group, rows });
      return;
    }
    if (!door && this.isMass(group, gw, gh)) {
      this.massOf(group);
      return;
    }
    if (!door && this.placeLane(group, gw, gh)) return;
    if (!door && gw <= 3 && gh >= TOWER) {
      this.deferred.push({ group, rows });
      return;
    }
    this.placeOne(group, rows, gw, gh, door);
  }

  /**
   * Terreno que não se reconheceu pelas peças: está quase todo pegado a rocha, ou
   * separa duas alturas. Uma árvore não enche as células, e uma casa tem porta.
   */
  private isTerrain(group: Group): boolean {
    if (!this.rock) return false;
    const { w, h, cells, unknown } = this.region;
    const solids = group.cells.filter((i) => this.solid[i]);
    if (!solids.length || solids.some((i) => this.houses![this.own[i]!])) return false;
    if (solids.reduce((n, i) => n + count(this.art.mask(this.id[i]!)), 0) < solids.length * CELL * CELL * 0.86) return false;
    if (solids.filter((i) => [i - 1, i + 1, i - w, i + w].some((j) => this.rock![j] === 1)).length >= solids.length * 0.5) return true;
    const level = (i: number) => {
      const e = i >= 0 && i < w * h && !unknown[i] && !this.solid[i] ? cells[i]! >> 12 : 0;
      return e >= 3 && e < 15 ? e : 0;
    };
    let apart = 0;
    const columns = new Map<number, [number, number]>();
    for (const i of solids) {
      const y = Math.floor(i / w);
      const c = columns.get(i % w);
      if (!c) columns.set(i % w, [y, y]);
      else c[1] = y;
    }
    for (const [x, [y0, y1]] of columns) {
      const above = level((y0 - 1) * w + x);
      const below = level((y1 + 1) * w + x);
      if (above && below && above !== below) apart++;
    }
    return apart >= 2 && apart >= columns.size * 0.5;
  }
  /** Tira de um grupo as árvores já conhecidas de outros sítios do mapa; devolve o que sobra, separado. */
  private pullTrees(group: Group): Group[] {
    const { w } = this.region;
    const member = new Set(group.cells);
    const used = new Set<number>();
    const placed = new Map<number, Stamp>();
    for (const i of [...group.cells].reverse()) {
      const j = i + 1;
      if (i % w === w - 1 || used.has(i) || used.has(j) || !member.has(j)) continue;
      const known = this.known.get(`${this.id[i]},${this.id[j]}`);
      if (!known || known.stamp.kind !== 'round' || known.stamp.w !== 2 || known.stamp.h < 3) continue;
      placed.set(i + known.phase * w, known.stamp);
      used.add(i);
      used.add(j);
    }
    if (!placed.size) return [group];
    for (const [at, stamp] of placed) if (at < this.id.length) this.out.push({ stamp, x: at % w, y: Math.floor(at / w) });
    this.mark([...used]);
    return this.regroup(group.cells.filter((i) => !used.has(i)));
  }
  private besideMass(group: Group): boolean {
    const { w, h } = this.region;
    return group.cells.some((i) => {
      const x = i % w;
      return [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, i - w].filter((j) => j >= 0 && j < w * h && this.kind[j] === MASS).length >= 2;
    });
  }

  /**
   * Uma casa encostada a uma falésia ou a árvores: recorta o maior retângulo
   * que assenta na fila da porta; o resto volta a ser separado.
   */
  private carve(group: Group): Group[] | null {
    const { w } = this.region;
    const member = new Set(group.cells);
    const door = group.cells.filter((i) => this.surface[i] === 'door').pop()!;
    const dx = door % w;
    const dy = Math.floor(door / w);
    let left = -Infinity;
    let right = Infinity;
    let best: { area: number; x0: number; x1: number; y0: number } | null = null;
    for (let up = 0; up < MAX_HOUSE_H; up++) {
      const y = dy - up;
      if (y < 0 || !member.has(y * w + dx)) break;
      let a = dx;
      while (a - 1 >= Math.max(0, left, dx - 9) && member.has(y * w + a - 1)) a--;
      let b = dx;
      while (b + 1 <= Math.min(w - 1, right, dx + 9) && member.has(y * w + b + 1)) b++;
      left = a;
      right = b;
      const area = (b - a + 1) * (up + 1);
      if (b - a >= 1 && (!best || area > best.area)) best = { area, x0: a, x1: b, y0: y };
    }
    if (!best || best.area < 4 || best.area === group.cells.length) return null;
    const { x0, x1, y0 } = best;
    const inside = (i: number) => i % w >= x0 && i % w <= x1 && Math.floor(i / w) >= y0 && Math.floor(i / w) <= dy;
    const house: Group = { cells: group.cells.filter(inside), x0, y0, x1, y1: dy };
    return [house, ...this.regroup(group.cells.filter((i) => !inside(i)))];
  }

  /** Volta a separar em grupos as células que sobraram, por contacto. */
  private regroup(cells: number[]): Group[] {
    const { w } = this.region;
    const left = new Set(cells);
    const groups: Group[] = [];
    for (const seed of cells) {
      if (!left.delete(seed)) continue;
      const g: Group = { cells: [], x0: seed % w, y0: Math.floor(seed / w), x1: seed % w, y1: Math.floor(seed / w) };
      const stack = [seed];
      while (stack.length) {
        const i = stack.pop()!;
        const x = i % w;
        const y = Math.floor(i / w);
        g.cells.push(i);
        g.x0 = Math.min(g.x0, x);
        g.x1 = Math.max(g.x1, x);
        g.y0 = Math.min(g.y0, y);
        g.y1 = Math.max(g.y1, y);
        for (const [j, vertical] of [[x > 0 ? i - 1 : -1, false], [x < w - 1 ? i + 1 : -1, false], [i - w, true], [i + w, true]] as const) {
          if (!left.has(j) || !this.joined(this.id[Math.min(i, j)]!, this.id[Math.max(i, j)]!, vertical)) continue;
          left.delete(j);
          stack.push(j);
        }
      }
      g.cells.sort((a, b) => a - b);
      groups.push(g);
    }
    return groups;
  }

  /** Uma casa acaba onde deixa de ocupar chão: as colunas de fora por onde se passa não são dela. */
  private trim(group: Group): Group {
    const { w } = this.region;
    if (this.region.indoor || group.x1 === group.x0 || !group.cells.some((i) => this.surface[i] === 'door')) return group;
    const firm = group.cells.filter((i) => this.solid[i]).map((i) => i % w);
    const x0 = Math.min(...firm);
    const x1 = Math.max(...firm);
    if (x0 === group.x0 && x1 === group.x1) return group;
    const cells = group.cells.filter((i) => i % w >= x0 && i % w <= x1);
    const ys = cells.map((i) => Math.floor(i / w));
    return { cells, x0, x1, y0: Math.min(...ys), y1: Math.max(...ys) };
  }

  private massOf(group: Group): void {
    for (const i of group.cells) {
      // o que passa por cima do caminho continua a ser caminho
      if (!this.solid[i]) continue;
      this.kind[i] = MASS;
      this.tall[i] = 1;
    }
  }

  private placeOne(group: Group, rows: Int16Array[], gw: number, gh: number, door: boolean): void {
    const solidRows = this.solidRows(group);
    let wallRows = 0;
    for (let y = group.y0; y <= group.y1; y++) if (group.cells.some((i) => this.wall[i] && Math.floor(i / this.region.w) === y)) wallRows++;
    const inset = this.backdrop?.inset && wallRows && group.cells.some((i) => this.backdrop!.furnished[i]) ? this.backdrop.inset : 0;
    let solid: string | undefined;
    if (this.region.indoor && !wallRows) {
      const own = new Set(group.cells.filter((i) => this.solid[i]));
      const flags = Array.from({ length: gw * gh }, (_, k) => (own.has((group.y0 + Math.floor(k / gw)) * this.region.w + group.x0 + (k % gw)) ? '1' : '0')).join('');
      if (flags !== '0'.repeat(gw * (gh - solidRows)) + '1'.repeat(gw * solidRows)) solid = flags;
    }
    const make = (from: Int16Array[]) => this.stampOf(from, gw, solidRows, door, wallRows, undefined, this.formOf(group), inset, solid);
    // só as árvores usam o desenho sem as vizinhas; o resto usa o seu
    let stamp = make(rows);
    if (stamp.kind !== 'round') stamp = make(this.rowsOf(group, gw, gh, this.own));
    const image = new StampImage(stamp, this.art);
    // um risco ou meia dúzia de píxeis soltos são a ponta de outro desenho: ficam pintados
    const faint = this.region.indoor && gw * gh === 1 && image.drawn < 60 && stamp.kind === 'furniture';
    if (!door && (faint || image.right - image.left < 3 || image.bottom - image.top < 3 || image.drawn < 24)) return;
    // fica conhecido, para o reconhecer onde a margem o corta
    if (gw <= 3 && !door) rows.forEach((row, i) => i >= gh - solidRows && this.known.set(row.join(), { stamp, phase: gh - 1 - i, period: solidRows }));
    this.emit(stamp, group.x0, group.y1, group.cells);
  }

  /** Faixa estreita que continua de uma célula para a de baixo, sempre da mesma largura. */
  private isRail(rows: Int16Array[]): boolean {
    let thin = 0;
    for (const row of rows) {
      const mask = this.art.mask(row[0]!);
      let widest = 0;
      let least = CELL;
      for (let y = 0; y < CELL; y++) {
        let n = 0;
        for (let x = 0; x < CELL; x++) n += mask[y * CELL + x]!;
        widest = Math.max(widest, n);
        least = Math.min(least, n);
      }
      if (widest <= 11 && least >= 2) thin++;
    }
    return thin >= rows.length - 1;
  }

  /** Quanto da fila de cima está pintado: uma copa não enche as suas células. */
  private coverage(row: Int16Array): number {
    let n = 0;
    for (const id of row) if (id >= 0) n += count(this.art.mask(id));
    return n / (row.length * CELL * CELL);
  }

  private rowsOf(group: Group, gw: number, gh: number, ids = this.id): Int16Array[] {
    const rows = Array.from({ length: gh }, () => new Int16Array(gw).fill(-1));
    for (const i of group.cells) rows[Math.floor(i / this.region.w) - group.y0]![(i % this.region.w) - group.x0] = ids[i]!;
    return rows;
  }
  /** O tipo que o jogo dá às células do grupo; conta o que mais obriga a ser alto. */
  private formOf(group: Group): Form | undefined {
    const seen = new Map<Form, number>();
    for (const i of group.cells) {
      const f = this.solid[i] ? formOf(this.art.table.game.family, this.art.table.behavior[this.id[i]!]!) : undefined;
      if (f) seen.set(f, (seen.get(f) ?? 0) + 1);
    }
    // um telefone ou um ecrã na ponta de uma mesa comprida não a põe ao alto
    const across = group.x1 - group.x0 + 1;
    if ((seen.get('front') ?? 0) * 2 >= across) return 'front';
    for (const f of ['counter', 'low', 'small'] as const) if (seen.has(f)) return f;
    return undefined;
  }

  private solidRows(group: Group): number {
    let top = group.y1;
    for (const i of group.cells) if (this.solid[i]) top = Math.min(top, Math.floor(i / this.region.w));
    return group.y1 - top + 1;
  }

  /**
   * Objetos iguais encostados lado a lado (uma fila de árvores) formam um
   * grupo só: separam-se pelo período, cortando por onde menos se tocam.
   */
  private splitColumns(group: Group, gw: number): Group[] | null {
    const { w } = this.region;
    const member = new Set(group.cells);
    for (let q = 2; q <= 4 && q * 2 <= gw; q++) {
      let same = 0;
      let pairs = 0;
      for (const i of group.cells) {
        if (!member.has(i + q) || Math.floor(i / w) !== Math.floor((i + q) / w)) continue;
        pairs++;
        if (this.id[i] === this.id[i + q]) same++;
      }
      if (pairs < 4 || same < pairs * 0.6) continue;
      let best = -1;
      let bestCut = Infinity;
      for (let phase = 0; phase < q; phase++) {
        let touch = 0;
        let cuts = 0;
        for (const i of group.cells) {
          if (((i % w) - group.x0) % q !== phase || !member.has(i - 1) || i % w === 0) continue;
          touch += this.edge(this.id[i - 1]!, this.id[i]!, false) & 255;
          cuts++;
        }
        const cut = cuts ? touch / cuts : Infinity;
        if (cut < bestCut) {
          bestCut = cut;
          best = phase;
        }
      }
      // onde se cortava os píxeis continuam: é uma coisa só (um muro, uma falésia)
      if (best < 0 || bestCut >= 11) continue;
      const parts = new Map<number, Group>();
      for (const i of group.cells) {
        const x = i % w;
        const y = Math.floor(i / w);
        const slot = Math.floor((x - group.x0 - best) / q);
        let g = parts.get(slot);
        if (!g) parts.set(slot, (g = { cells: [], x0: x, y0: y, x1: x, y1: y }));
        g.cells.push(i);
        g.x0 = Math.min(g.x0, x);
        g.x1 = Math.max(g.x1, x);
        g.y0 = Math.min(g.y0, y);
        g.y1 = Math.max(g.y1, y);
      }
      if (parts.size > 1) return [...parts.values()];
    }
    return null;
  }

  /** Falésias e paredes de rocha: cheias, com os mesmos tiles repetidos, sem forma própria. */
  private isMass(group: Group, gw: number, gh: number): boolean {
    const area = gw * gh;
    const ids = new Set<number>();
    let opaque = 0;
    let solids = 0;
    for (const i of group.cells) {
      if (!this.solid[i]) continue;
      solids++;
      ids.add(this.id[i]!);
      opaque += count(this.art.mask(this.id[i]!));
    }
    const fill = opaque / (solids * CELL * CELL);
    // numa gruta, o que ocupa várias células seguidas é parede ou patamar
    if (this.region.underground && solids >= 3 && fill >= 0.55) return true;
    const { w, h, indoor } = this.region;
    if (indoor) return false; // o que é grande demais para um móvel já saiu, como divisória
    if (fill < 0.86) return area > 60 && solids > 24; // floresta que não se conseguiu separar
    const touches = group.x0 === 0 || group.y0 === 0 || group.x1 === w - 1 || group.y1 === h - 1;
    if (area > 300 || (touches && solids > 6)) return true;
    const filled = solids / area;
    if (filled < 0.62 && solids > 4) return true;
    const repeated = 1 - ids.size / solids;
    return solids >= 4 && (repeated > 0.62 || (gh === 1 && gw > 2));
  }

  /**
   * Coluna de objetos repetidos para trás (as árvores de uma floresta). O de
   * trás está meio tapado pelo da frente, por isso a imagem completa junta o
   * topo do primeiro com a base do último.
   */
  private placeStack(group: Group, rows: Int16Array[], gw: number, gh: number): boolean {
    const keys = rows.map((r) => r.join());
    if (gw === 1 && gh >= 2 && this.isRail(rows)) {
      // cerca vista de topo: um murete comprido, e não uma torre
      this.emit(this.stampOf(this.rowsOf(group, gw, gh, this.own), gw, gh, false, 0, 'furniture'), group.x0, group.y1, group.cells);
      return true;
    }
    if (gw === 1 && gh >= 2 && !this.region.indoor && keys.every((k) => k === keys[0])) {
      // a mesma peça repetida para norte: pedras umas atrás das outras se cada uma se
      // fecha em si, uma linha contínua (corda, muro) se não
      const mask = this.art.mask(rows[0]![0]!);
      const width = (y: number) => count(mask.subarray(y * CELL, y * CELL + CELL));
      const widest = Math.max(...Array.from({ length: CELL }, (_, y) => width(y)));
      if (Math.max(width(0), width(CELL - 1)) <= widest * 0.75) {
        const single = this.stampOf([rows[0]!], 1, 1, false);
        for (const i of group.cells) if (this.solid[i]) this.emit(single, group.x0, Math.floor(i / this.region.w), [i]);
      } else this.emit(this.stampOf(this.rowsOf(group, gw, gh, this.own), gw, gh, false, 0, 'furniture'), group.x0, group.y1, group.cells);
      return true;
    }
    if (gh < 4) return false;
    const solidRows = this.solidRows(group);
    const crowned = this.coverage(rows[0]!) < 0.82;
    // sem copa, só as filas de peças soltas (cercas) contam como repetição
    for (let p = crowned ? 2 : 1; p <= (crowned ? 4 : 1); p++) {
      if (p === 1 && (gw > 1 || this.coverage(rows[1]!) > 0.8)) break;
      const last = gh - 2 - p;
      if (last < 1) break;
      let same = 0;
      for (let i = 1; i <= last; i++) if (keys[i] === keys[i + p]) same++;
      if (same < last * 0.8 || same === 0) continue;
      const over = (((gh % p) + p) % p) || (gh - solidRows >= p ? p : 0);
      const n = (gh - over) / p;
      if (n < 2) continue;
      const height = over + p;
      const picture = [...rows.slice(0, height - 1), rows[gh - 1]!];
      const stamp = this.stampOf(picture, gw, p, false);
      for (let k = 0; k < p; k++) {
        this.known.set(keys[gh - 1 - k]!, { stamp, phase: k, period: p });
        this.known.set(keys[gh - 1 - k - p]!, { stamp, phase: k, period: p });
      }
      this.mark(group.cells);
      for (let k = 0; k < n; k++) this.out.push({ stamp, x: group.x0, y: group.y1 - k * p });
      return true;
    }
    return false;
  }

  /**
   * Coluna cortada pela margem, ou alta demais para ser uma coisa só: de baixo
   * para cima, cada fila já conhecida diz que objeto é e onde tem a base.
   */
  private placeCut(group: Group, rows: Int16Array[]): void {
    let placed = 0;
    for (let i = rows.length - 1; i >= 0; ) {
      const known = this.known.get(rows[i]!.join());
      if (!known) {
        i--;
        continue;
      }
      const base = i + known.phase;
      if (group.y0 + base < this.region.h) this.out.push({ stamp: known.stamp, x: group.x0, y: group.y0 + base });
      placed++;
      i = base - known.period;
    }
    if (placed) {
      this.mark(group.cells);
      return;
    }
    const gw = rows[0]!.length;
    if (this.placeLane(group, gw, rows.length) || this.placeRepeated(group, rows, gw)) return;
    // sem nada conhecido, uma coluna alta fica como sebe: nunca como uma torre
    if (!this.region.indoor && (rows.length >= TOWER || this.isMass(group, gw, rows.length))) this.massOf(group);
    else this.placeOne(group, rows, gw, rows.length, false);
  }

  /** A mesma pedra repetida em várias células pegadas: cada uma fecha-se em si, dos quatro lados. */
  private placeAlike(group: Group): boolean {
    const m = this.id[group.cells[0]!]!;
    if (this.region.indoor || group.cells.length < 2 || !group.cells.every((i) => this.id[i] === m && this.solid[i])) return false;
    const mask = this.art.mask(m);
    const across = (y: number) => count(mask.subarray(y * CELL, y * CELL + CELL));
    const along = (x: number) => Array.from({ length: CELL }, (_, y) => mask[y * CELL + x]!).reduce((a, b) => a + b, 0);
    const each = Array.from({ length: CELL }, (_, k) => k);
    const closed = (size: (k: number) => number) => Math.max(size(0), size(CELL - 1)) <= Math.max(...each.map(size)) * 0.75;
    if (!closed(across) || !closed(along)) return false;
    const single = this.stampOf([Int16Array.of(m)], 1, 1, false);
    if (single.kind !== 'round') return false;
    for (const i of group.cells) this.emit(single, i % this.region.w, Math.floor(i / this.region.w), [i]);
    return true;
  }

  /** Uma só célula de largura e três ou mais seguidas a ocupar chão: é uma coisa comprida, não um poste. */
  private placeLane(group: Group, gw: number, gh: number): boolean {
    if (gw !== 1 || gh < 3 || this.region.indoor || !group.cells.every((i) => this.solid[i])) return false;
    this.emit(this.stampOf(this.rowsOf(group, gw, gh, this.own), gw, gh, false, 0, 'furniture'), group.x0, group.y1, group.cells);
    return true;
  }

  /**
   * Fila de árvores a que o limite do mapa cortou a copa: não se vê nenhuma
   * inteira, mas vê-se que se repetem. Cada uma é o que há entre dois pés, com a
   * fila de cima ainda meio tapada pela de trás.
   */
  private placeRepeated(group: Group, rows: Int16Array[], gw: number): boolean {
    const gh = rows.length;
    if (gw !== 2 || gh < 4 || this.region.indoor) return false;
    const keys = rows.map((r) => r.join());
    // uma falésia também se repete, mas não deixa ver o chão entre as peças
    if (Math.min(...rows.map((r) => this.coverage(r))) > 0.95) return false;
    for (let p = 2; p <= 3; p++) {
      let same = 0;
      let pairs = 0;
      for (let i = 1; i + p < gh - 1; i++, pairs++) if (keys[i] === keys[i + p]) same++;
      if (pairs < 2 || same < pairs * 0.8) continue;
      const height = Math.min(gh, p + 1);
      const stamp = this.stampOf(rows.slice(gh - height), gw, p, false, 0, 'round');
      this.mark(group.cells);
      for (let y = group.y1; y > group.y0; y -= p) this.out.push({ stamp, x: group.x0, y });
      return true;
    }
    return false;
  }

  /** A fila logo acima (-1) ou abaixo (1) do grupo é de um mapa com outros tiles? */
  private unknownBeside(g: Group, side: -1 | 1): boolean {
    const { w, h, unknown } = this.region;
    const y = side < 0 ? g.y0 - 1 : g.y1 + 1;
    if (y < 0 || y >= h) return false;
    for (let x = g.x0; x <= g.x1; x++) if (unknown[y * w + x]) return true;
    return false;
  }

  private emit(stamp: Stamp, x: number, y: number, cells: number[]): void {
    this.mark(cells);
    this.out.push({ stamp, x, y });
  }
  private mark(cells: number[]): void {
    for (const i of cells) {
      if (this.kind[i] !== GRASS || this.solid[i]) this.kind[i] = OBJECT;
      if (this.solid[i]) this.tall[i] = 1;
    }
  }

  private readonly stamps = new Map<string, Stamp>();
  private stampOf(rows: Int16Array[], w: number, solidRows: number, door: boolean, wallRows = 0, kind?: Kind, form?: Form, inset = 0, solid?: string, rise?: number): Stamp {
    const key = `${w}:${rows.map((r) => r.join()).join('/')}:${solidRows}:${wallRows}:${form ?? ''}:${inset}:${solid ?? ''}:${rise ?? ''}`;
    let stamp = this.stamps.get(key);
    if (!stamp) {
      const ids = new Int16Array(w * rows.length);
      rows.forEach((r, i) => ids.set(r, i * w));
      stamp = { key, kind: 'round', w, h: rows.length, ids, solidRows: Math.min(solidRows, rows.length), wallRows, door, form, inset, solid, rise };
      stamp.kind = kind ?? this.kindOf(stamp);
      this.stamps.set(key, stamp);
    }
    return stamp;
  }

  /** Redondo (árvores, pedras), fino (cercas, placas) ou caixa (casas, móveis). */
  private kindOf(stamp: Stamp): Kind {
    const { indoor } = this.region;
    const image = new StampImage(stamp, this.art);
    const { left, right, top, bottom } = image;
    const pw = right - left;
    const ph = bottom - top;
    if (pw <= 0 || ph <= 0) return 'thin';
    let filled = 0;
    for (let y = top; y < bottom; y++) for (let x = left; x < right; x++) filled += image.at(x, y);
    const fill = filled / (pw * ph);
    const lower = image.rowWidth(bottom - 3);
    const widest = image.widest();
    if (indoor) {
      if (stamp.form === 'small' && pw <= 18) return 'round';
      // uma planta, uma estátua, uma jarra: estreita, alta e com recortes
      const upright = !stamp.form && stamp.solidRows - stamp.wallRows <= 2;
      return upright && fill <= 0.8 && pw < 34 && ph > 20 && ph > pw * 1.1 ? 'plant' : 'furniture';
    }
    if (stamp.door || (pw >= 40 && fill >= 0.8)) return 'box';
    if (ph <= 20) {
      // uma placa assenta num poste; uma cerca tem buracos; uma pedra é cheia
      if (lower < widest * 0.6) return 'thin';
      if (image.gaps() > 0.3 || pw > 18) return 'thin';
      return fill > 0.96 && pw >= 15 ? 'furniture' : 'round';
    }
    if (pw >= 56 && fill < 0.6) return 'thin';
    // mais largo do que uma árvore e a ocupar todo o chão que tem desenhado: é baixo
    if (pw >= 56 && stamp.solidRows === stamp.h) return 'furniture';
    return fill > 0.94 ? 'box' : 'round';
  }
}

/** Os píxeis de um objeto montado, com as extensões que interessam. */
export class StampImage {
  readonly w: number;
  readonly h: number;
  private readonly mask: Uint8Array;
  left = Infinity;
  right = 0;
  top = Infinity;
  bottom = 0;
  /** Quantos píxeis tem. */
  drawn = 0;

  constructor(readonly stamp: Stamp, art: MetatileArt) {
    this.w = stamp.w * CELL;
    this.h = stamp.h * CELL;
    this.mask = new Uint8Array(this.w * this.h);
    for (let cy = 0; cy < stamp.h; cy++) {
      for (let cx = 0; cx < stamp.w; cx++) {
        const id = stamp.ids[cy * stamp.w + cx]!;
        if (id < 0) continue;
        const m = art.mask(id);
        for (let y = 0; y < CELL; y++) {
          for (let x = 0; x < CELL; x++) {
            if (!m[y * CELL + x]) continue;
            const px = cx * CELL + x;
            const py = cy * CELL + y;
            this.mask[py * this.w + px] = 1;
            this.drawn++;
            this.left = Math.min(this.left, px);
            this.right = Math.max(this.right, px + 1);
            this.top = Math.min(this.top, py);
            this.bottom = Math.max(this.bottom, py + 1);
          }
        }
      }
    }
  }
  at(x: number, y: number): number {
    return x >= 0 && y >= 0 && x < this.w && y < this.h ? this.mask[y * this.w + x]! : 0;
  }
  rowWidth(y: number): number {
    let n = 0;
    for (let x = 0; x < this.w; x++) n += this.at(x, y);
    return n;
  }
  /** Fração das linhas em que há buracos (as cercas têm, as pedras não). */
  gaps(): number {
    let broken = 0;
    for (let y = this.top; y < this.bottom; y++) {
      let runs = 0;
      for (let x = this.left; x < this.right; x++) if (this.at(x, y) && !this.at(x - 1, y)) runs++;
      if (runs > 1) broken++;
    }
    return broken / Math.max(1, this.bottom - this.top);
  }
  widest(): number {
    let most = 0;
    for (let y = this.top; y < this.bottom; y++) most = Math.max(most, this.rowWidth(y));
    return most;
  }
}

// ------------------------------------------------------------------- terreno

/** Que chão se vê por baixo dos objetos cuja camada de baixo não é chão. */
function fillFloor(region: Region, id: Int16Array, kind: Uint8Array, art: MetatileArt, floor: Int16Array): void {
  const { w, h } = region;
  const queue: number[] = [];
  const from = new Int16Array(w * h).fill(-1);
  const frequency = new Map<number, number>();
  for (let i = 0; i < w * h; i++) {
    if (kind[i] === FLAT && id[i]! >= 0 && art.allGround(id[i]!) && !art.isOpaque(id[i]!) && art.topCount(id[i]!) === 0) {
      from[i] = id[i]!;
      queue.push(i);
      frequency.set(id[i]!, (frequency.get(id[i]!) ?? 0) + 1);
    }
  }
  // o chão liso mais comum de cada cor: uma árvore à beira do caminho tem relva por baixo
  const byColor = new Map<number, number>();
  for (const [m] of [...frequency].sort((a, b) => a[1] - b[1])) byColor.set(art.mainGround(m), m);
  for (let k = 0; k < queue.length; k++) {
    const i = queue[k]!;
    const x = i % w;
    for (const j of [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, i - w, i + w]) {
      if (j < 0 || j >= w * h || from[j]! >= 0 || (kind[j] !== OBJECT && kind[j] !== MASS)) continue;
      from[j] = from[i]!;
      queue.push(j);
    }
  }
  for (let i = 0; i < w * h; i++) if (kind[i] === OBJECT && id[i]! >= 0 && (!art.allGround(id[i]!) || art.isOpaque(id[i]!))) {
    const own = art.mainGround(id[i]!);
    floor[i] = (own ? byColor.get(own) : undefined) ?? from[i]!;
  }
}

function buildHeights(region: Region, solid: Uint8Array, surface: Surface[], kind: Uint8Array): { heights: Float32Array; levelHeight: number } {
  const { w, h, cells, unknown, indoor } = region;
  const n = w * h;
  const heights = new Float32Array(n * SUB * SUB);
  const at = (x: number, y: number) => y * w + x;

  // nível de cada célula por onde se anda; NaN = por saber (escadas, pontes)
  const level = new Float32Array(n).fill(NaN);
  const open = (i: number) => !unknown[i] && (!solid[i] || kind[i] === OBJECT) && kind[i] !== MASS;
  for (let i = 0; i < n; i++) {
    if (!open(i) || kind[i] === WATER) continue;
    const e = cells[i]! >> 12;
    if (e >= 3 && e < 15 && !solid[i]) level[i] = e - 3;
  }

  // quantas filas de rocha separam dois níveis: dá a altura de cada um
  const spans: number[] = [];
  let contradictions = 0;
  if (!indoor) {
    for (let x = 0; x < w; x++) {
      for (let y = 0; y < h; y++) {
        const a = level[at(x, y)]!;
        if (Number.isNaN(a)) continue;
        let k = y + 1;
        while (k < h && kind[at(x, k)] === MASS) k++;
        if (k >= h) break;
        const b = level[at(x, k)]!;
        if (Number.isNaN(b) || a === b) continue;
        if (k === y + 1) contradictions++;
        else if (a > b) spans.push((k - y - 1) / (a - b));
      }
    }
  }
  spans.sort((a, b) => a - b);
  // sem falésias entre níveis, a elevação é só uma regra do jogo e não se vê
  const useLevels = spans.length > 0 && contradictions <= spans.length;
  const levelHeight = useLevels ? Math.min(44, Math.max(14, spans[spans.length >> 1]! * 14)) : 0;
  if (!useLevels) for (let i = 0; i < n; i++) if (!Number.isNaN(level[i]!)) level[i] = 0;

  // o que não tem nível herda dos vizinhos (média: dá rampas entre dois níveis)
  const base = new Float32Array(n);
  const fixed = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    if (Number.isNaN(level[i]!)) continue;
    base[i] = level[i]! * levelHeight;
    fixed[i] = 1;
  }
  if (useLevels) spread(w, h, base, fixed, kind);

  // massas: entre níveis diferentes são rampa; entre níveis iguais sobem
  const mass = labelMasses(w, h, kind);
  const bump = new Uint8Array(mass.count);
  if (mass.count) {
    const low = new Float32Array(mass.count).fill(Infinity);
    const high = new Float32Array(mass.count).fill(-Infinity);
    for (let i = 0; i < n; i++) {
      if (kind[i] !== MASS) continue;
      const m = mass.label[i]!;
      const x = i % w;
      for (const j of [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, i - w, i + w]) {
        if (j < 0 || j >= n || kind[j] === MASS || !fixed[j]) continue;
        low[m] = Math.min(low[m]!, base[j]!);
        high[m] = Math.max(high[m]!, base[j]!);
      }
    }
    for (let m = 0; m < mass.count; m++) bump[m] = high[m]! - low[m]! < 1 ? 1 : 0;
  }

  const W = w * SUB;
  for (let i = 0; i < n; i++) {
    const cx = i % w;
    const cy = (i - cx) / w;
    const k = kind[i]!;
    const own = base[i]!;
    const cap = indoor ? 18 : 26;
    let run: [number, number, number, number] | null = null;
    if (k === MASS && bump[mass.label[i]!]) run = [distance(kind, w, h, cx, cy, 0, 1), distance(kind, w, h, cx, cy, 0, -1), distance(kind, w, h, cx, cy, 1, 0), distance(kind, w, h, cx, cy, -1, 0)];
    const behavior = surface[i] === 'ledge';
    for (let sy = 0; sy < SUB; sy++) {
      for (let sx = 0; sx < SUB; sx++) {
        let v = own;
        const px = (sx + 0.5) * STEP;
        const py = (sy + 0.5) * STEP;
        if (k === MASS) {
          if (run) {
            // a face pintada está virada a sul: sobe devagar desse lado e a pique dos outros
            const south = run[0] * CELL + CELL - py;
            const north = run[1] * CELL + py;
            const east = run[2] * CELL + CELL - px;
            const west = run[3] * CELL + px;
            v = own + Math.min(cap, south * 1.15, north * 7, east * 3, west * 3);
          } else v = slope(base, fixed, kind, w, h, cx, cy, px, py) ?? blend(base, w, h, cx, cy, px / CELL, py / CELL);
          v = Math.round(v / STEP) * STEP;
        } else if (useLevels && !Number.isNaN(level[i]!)) v = own;
        else if (useLevels && k !== WATER && k !== OBJECT) v = Math.round(blend(base, w, h, cx, cy, px / CELL, py / CELL) / 2) * 2;
        if (behavior) v = own + [3, 6, 4, 0][sy]!;
        heights[(cy * SUB + sy) * W + cx * SUB + sx] = v;
      }
    }
  }
  return { heights, levelHeight };
}

/** Quantas células de massa há a partir de (x, y) nesta direção, sem a contar. */
function distance(kind: Uint8Array, w: number, h: number, x: number, y: number, dx: number, dy: number): number {
  let n = 0;
  for (let k = 1; k < 8; k++) {
    const a = x + dx * k;
    const b = y + dy * k;
    if (a < 0 || b < 0 || a >= w || b >= h) return 8;
    if (kind[b * w + a] !== MASS) return n;
    n++;
  }
  return n;
}

function labelMasses(w: number, h: number, kind: Uint8Array): { label: Int32Array; count: number } {
  const label = new Int32Array(w * h).fill(-1);
  let countOf = 0;
  const stack: number[] = [];
  for (let s = 0; s < w * h; s++) {
    if (kind[s] !== MASS || label[s]! >= 0) continue;
    label[s] = countOf;
    stack.push(s);
    while (stack.length) {
      const i = stack.pop()!;
      const x = i % w;
      for (const j of [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, i - w, i + w]) {
        if (j < 0 || j >= w * h || kind[j] !== MASS || label[j]! >= 0) continue;
        label[j] = countOf;
        stack.push(j);
      }
    }
    countOf++;
  }
  return { label, count: countOf };
}

/** Preenche o que não tem altura com a média dos vizinhos, até assentar. */
function spread(w: number, h: number, base: Float32Array, fixed: Uint8Array, kind: Uint8Array): void {
  const n = w * h;
  const seen = Uint8Array.from(fixed);
  const queue: number[] = [];
  for (let i = 0; i < n; i++) if (fixed[i]) queue.push(i);
  for (let k = 0; k < queue.length; k++) {
    const i = queue[k]!;
    const x = i % w;
    for (const j of [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, i - w, i + w]) {
      if (j < 0 || j >= n || seen[j]) continue;
      seen[j] = 1;
      base[j] = base[i]!;
      queue.push(j);
    }
  }
  // só interessa alisar onde dois níveis diferentes se encontram
  const around = (i: number, visit: (j: number) => void) => {
    const x = i % w;
    if (x > 0) visit(i - 1);
    if (x < w - 1) visit(i + 1);
    if (i >= w) visit(i - w);
    if (i + w < n) visit(i + w);
  };
  let active: number[] = [];
  const queued = new Int8Array(n).fill(-1);
  for (let i = 0; i < n; i++) {
    // debaixo de árvores e casas o chão é plano: fica com o nível mais próximo
    if (fixed[i] || kind[i] === OBJECT) continue;
    let differs = false;
    around(i, (j) => (differs ||= base[j] !== base[i]));
    if (differs) active.push(i);
  }
  for (let pass = 0; pass < 24 && active.length; pass++) {
    const next: number[] = [];
    for (const i of active) {
      let sum = 0;
      let c = 0;
      around(i, (j) => {
        // rocha e caminho não se influenciam, a não ser que a altura já seja certa
        if (!fixed[j] && (kind[j] === MASS) !== (kind[i] === MASS)) return;
        sum += base[j]!;
        c++;
      });
      if (!c) continue;
      const v = sum / c;
      if (Math.abs(v - base[i]!) < 0.05) continue;
      base[i] = v;
      around(i, (j) => {
        if (!fixed[j] && kind[j] !== OBJECT && queued[j] !== pass) {
          queued[j] = pass;
          next.push(j);
        }
      });
      if (queued[i] !== pass) {
        queued[i] = pass;
        next.push(i);
      }
    }
    active = next;
  }
}

/** Píxeis planos junto ao rebordo, antes de a falésia começar a descer. */
const LIP = 7;

/**
 * Perfil de uma falésia entre dois níveis: plano no rebordo e depois a descer
 * até ao nível de baixo. Procura os dois lados na vertical e na horizontal.
 */
function slope(base: Float32Array, fixed: Uint8Array, kind: Uint8Array, w: number, h: number, cx: number, cy: number, px: number, py: number): number | null {
  const seek = (dx: number, dy: number): { d: number; v: number } | null => {
    for (let k = 1; k <= 8; k++) {
      const x = cx + dx * k;
      const y = cy + dy * k;
      if (x < 0 || y < 0 || x >= w || y >= h) return null;
      const i = y * w + x;
      if (kind[i] === MASS) continue;
      return fixed[i] ? { d: (k - 1) * CELL, v: base[i]! } : null;
    }
    return null;
  };
  const across = (a: { d: number; v: number } | null, b: { d: number; v: number } | null, pa: number): number | null => {
    if (!a || !b) return null;
    const da = a.d + pa;
    const db = b.d + CELL - pa;
    if (a.v === b.v) return a.v;
    const [high, low, fromHigh] = a.v > b.v ? [a.v, b.v, da] : [b.v, a.v, db];
    const t = Math.max(0, fromHigh - LIP) / Math.max(4, da + db - LIP);
    return high + (low - high) * Math.min(1, t);
  };
  const v = across(seek(0, -1), seek(0, 1), py);
  const u = across(seek(-1, 0), seek(1, 0), px);
  return v === null ? u : u === null ? v : Math.min(u, v);
}

/** Altura dentro de uma célula por saber: bilinear entre os centros das vizinhas. */
function blend(base: Float32Array, w: number, h: number, cx: number, cy: number, fx: number, fy: number): number {
  const get = (x: number, y: number) => base[Math.min(h - 1, Math.max(0, y)) * w + Math.min(w - 1, Math.max(0, x))]!;
  const x = fx - 0.5;
  const y = fy - 0.5;
  const x1 = cx + (x < 0 ? -1 : 1);
  const y1 = cy + (y < 0 ? -1 : 1);
  const ax = Math.abs(x);
  const ay = Math.abs(y);
  const a = get(cx, cy) * (1 - ax) + get(x1, cy) * ax;
  const b = get(cx, y1) * (1 - ax) + get(x1, y1) * ax;
  return a * (1 - ay) + b * ay;
}
