/**
 * Os píxeis de cada metatile (como índices de paleta) e o que neles é chão ou
 * objeto. Só serve para decidir formas: a cor que se vê é sempre lida da
 * memória do jogo, em cada frame.
 */
import type { MetatileTable } from './tileset';

export const CELL = 16;
const PX = CELL * CELL;

export class MetatileArt {
  private readonly bottoms: (Uint8Array | undefined)[] = [];
  private readonly tops: (Uint8Array | undefined)[] = [];
  private readonly masks: (Uint8Array | undefined)[] = [];
  /** Tiles que aparecem na camada de baixo de células por onde se anda. */
  readonly groundTiles = new Set<number>();
  /**
   * Cores (banco*16 + índice) do chão e das sombras pintadas nele. A base de
   * uma árvore pode vir no mesmo tile que a relva onde assenta: aí só a cor
   * os distingue.
   */
  readonly groundColors = new Uint8Array(256);
  private colorsKnown = false;
  /** Chãos por onde se anda dentro de casa, e em quantas células aparece cada um. */
  private readonly floors = new Map<number, number>();
  /** Metatiles lisos que só enchem o que está fora de uma sala. */
  private readonly blanks = new Set<number>();

  constructor(
    readonly table: MetatileTable,
    readonly romTiles: Uint8Array,
    private readonly palette: Uint16Array,
  ) {}

  /** Uma camada de um metatile: 16x16 de banco*16 + índice; 0 é transparente. */
  private paint(id: number, layer: 0 | 1): Uint8Array {
    const out = new Uint8Array(PX);
    for (let q = 0; q < 4; q++) {
      const entry = this.table.entries[id * 8 + layer * 4 + q]!;
      const at = (entry & 0x3ff) * 32;
      const bank = (entry >> 12) << 4;
      const ox = (q & 1) * 8;
      const oy = (q >> 1) * 8;
      for (let y = 0; y < 8; y++) {
        const sy = entry & 0x800 ? 7 - y : y;
        for (let x = 0; x < 8; x++) {
          const sx = entry & 0x400 ? 7 - x : x;
          const c = (this.romTiles[at + sy * 4 + (sx >> 1)]! >> ((sx & 1) * 4)) & 15;
          if (c) out[(oy + y) * CELL + ox + x] = bank | c;
        }
      }
    }
    return out;
  }
  bottom(id: number): Uint8Array {
    return (this.bottoms[id] ??= this.paint(id, 0));
  }
  top(id: number): Uint8Array {
    return (this.tops[id] ??= this.paint(id, 1));
  }

  /** Parede lisa: é fundo, mesmo que o desenho não seja o do chão. */
  private readonly paper = new Set<number>();
  addPaper(id: number, except?: Set<number>): void {
    this.paper.add(id);
    this.addGround(id, except);
  }
  addGround(id: number, except?: Set<number>): void {
    for (let q = 0; q < 4; q++) {
      const t = this.table.entries[id * 8 + q]! & 0x3ff;
      if (!except?.has(t)) this.groundTiles.add(t);
    }
  }
  /** Dentro de casa: um chão por onde se anda, para o comparar com o que é sólido. */
  addFloor(id: number): void {
    this.floors.set(id, (this.floors.get(id) ?? 0) + 1);
  }
  private common: number[] | null = null;
  private commonAt = 0;
  /** Os chãos que se veem muito: é com esses que uma parede se pode confundir. */
  private mainFloors(): number[] {
    if (!this.common || this.commonAt !== this.floors.size) {
      const total = [...this.floors.values()].reduce((a, b) => a + b, 0);
      this.common = [...this.floors].filter(([, n]) => n >= total * 0.08).map(([m]) => m);
      this.commonAt = this.floors.size;
    }
    return this.common;
  }
  private light(c: number): number {
    const v = this.palette[c]!;
    return (v & 31) + ((v >> 5) & 31) + ((v >> 10) & 31);
  }
  /**
   * Uma divisória pintada com as cores do chão não é chão: falta-lhe o desenho
   * dele. Compara os píxeis com cor de chão de uma célula com os chãos do mapa,
   * só nos sítios onde estes têm alguma coisa desenhada (juntas, riscas); uma
   * sombra também os muda, mas só para mais escuro.
   */
  private unlikeFloor(id: number): boolean {
    const top = this.top(id);
    const bottom = this.bottom(id);
    let best = -Infinity;
    let verdict = false;
    for (const f of this.mainFloors()) {
      const floor = this.bottom(f);
      const seen = new Uint16Array(256);
      for (const c of floor) seen[c]!++;
      const main = seen.indexOf(Math.max(...seen));
      let hit = 0;
      let miss = 0;
      for (let i = 0; i < PX; i++) {
        const c = bottom[i]!;
        if (top[i] || !c || floor[i] === main || !this.groundColors[c]) continue;
        if (c === floor[i]) hit++;
        else if (this.light(c) >= this.light(floor[i]!)) miss++;
      }
      if (hit - miss <= best) continue;
      best = hit - miss;
      verdict = miss >= 4 && miss > hit * 2;
    }
    return verdict;
  }
  private readonly empties = new Map<number, boolean>();
  private isEmpty(tile: number): boolean {
    let v = this.empties.get(tile);
    if (v === undefined) this.empties.set(tile, (v = this.romTiles.subarray(tile * 32, tile * 32 + 32).every((b) => b === 0)));
    return v;
  }
  /** Os tiles das duas camadas, sem os que não têm nada (cada jogo tem o seu, nem sempre o zero). */
  allTiles(id: number): number[] {
    return [0, 1, 2, 3, 4, 5, 6, 7].map((q) => this.table.entries[id * 8 + q]! & 0x3ff).filter((t) => !this.isEmpty(t));
  }
  /** Os tiles da camada de baixo de um metatile. */
  tilesOf(id: number): number[] {
    return [0, 1, 2, 3].map((q) => this.table.entries[id * 8 + q]! & 0x3ff);
  }
  /** O quadrante `q` da camada de baixo é chão (e não parte de um objeto)? */
  isGround(id: number, q: number): boolean {
    return this.groundTiles.has(this.table.entries[id * 8 + q]! & 0x3ff);
  }
  allGround(id: number): boolean {
    return this.isGround(id, 0) && this.isGround(id, 1) && this.isGround(id, 2) && this.isGround(id, 3);
  }

  /**
   * Escolhe as cores do chão a partir das células por onde se anda. Fica
   * decidido no primeiro mapa de cada par de tilesets.
   */
  learnColors(walkable: Iterable<number>, present: Iterable<number>): void {
    if (this.colorsKnown) return;
    // uma sombra pinta-se no chão; a cor de uma folha também aparece na camada de cima
    const above = new Uint32Array(256);
    for (const id of new Set(present)) if (id >= 0) for (const c of this.top(id)) if (c) above[c]!++;
    const seen = new Uint32Array(256);
    let total = 0;
    for (const id of walkable) {
      for (const c of this.bottom(id)) {
        if (!c) continue;
        seen[c]!++;
        total++;
      }
    }
    if (total < PX * 8) return;
    this.colorsKnown = true;
    const rgb = (c: number): [number, number, number] => [this.palette[c]! & 31, (this.palette[c]! >> 5) & 31, (this.palette[c]! >> 10) & 31];
    const main: number[] = [];
    for (let c = 1; c < 256; c++) {
      if (seen[c]! < total * 0.015) continue;
      this.groundColors[c] = 1;
      if (seen[c]! > total * 0.08) main.push(c);
    }
    // uma sombra pintada é a mesma cor do chão, mais escura
    for (let c = 1; c < 256; c++) {
      if (this.groundColors[c] || above[c]! > 24) continue;
      const a = rgb(c);
      const la = Math.hypot(...a);
      if (la < 6) continue;
      for (const g of main) {
        if (g >> 4 !== c >> 4) continue;
        const b = rgb(g);
        const lb = Math.hypot(...b);
        const same = (a[0] * b[0] + a[1] * b[1] + a[2] * b[2]) / (la * lb);
        if (same > 0.988 && la < lb * 0.94 && la > lb * 0.5) this.groundColors[c] = 1;
      }
    }
  }

  private readonly opaque = new Map<number, boolean>();
  /** Tem as cores do chão, mas é uma coisa pintada: nada nesta célula é chão. */
  isOpaque(id: number): boolean {
    if (!this.floors.size || this.floors.has(id) || this.paper.has(id)) return false;
    let v = this.opaque.get(id);
    if (v === undefined) this.opaque.set(id, (v = this.unlikeFloor(id)));
    return v;
  }
  /** Píxeis que pertencem a um objeto pousado no chão. Só depois de juntar todo o chão. */
  mask(id: number): Uint8Array {
    return (this.masks[id] ??= this.draft(id));
  }
  /** O mesmo, enquanto ainda falta saber que tiles são do papel de parede. */
  draft(id: number): Uint8Array {
    const top = this.top(id);
    const bottom = this.bottom(id);
    const mask = new Uint8Array(PX);
    const wall = this.isOpaque(id);
    for (let i = 0; i < PX; i++) {
      const q = ((i >> 7) & 1) * 2 + ((i >> 3) & 1);
      mask[i] = top[i] || (bottom[i] && (wall || (!this.isGround(id, q) && !this.groundColors[bottom[i]!]))) ? 1 : 0;
    }
    return mask;
  }
  /** Diz à mão que píxeis são objeto: numa parede, as camadas não chegam para saber. */
  setMask(id: number, mask: Uint8Array): void {
    this.masks[id] = mask;
  }
  /** Já se decidiu o que neste metatile é objeto (e portanto já não muda). */
  decided(id: number): boolean {
    return this.masks[id] !== undefined;
  }
  /** A cor de chão que mais se vê na camada de baixo; 0 se quase não houver chão. */
  mainGround(id: number): number {
    const seen = new Map<number, number>();
    let best = 0;
    let most = 15;
    for (const c of this.bottom(id)) {
      if (!c || !this.groundColors[c]) continue;
      const n = (seen.get(c) ?? 0) + 1;
      seen.set(c, n);
      if (n > most) [most, best] = [n, c];
    }
    return best;
  }

  /** Este metatile só serve para encher o que está fora da sala, seja de que cor for. */
  addBlank(id: number): void {
    this.blanks.add(id);
  }
  /** Quantas cores diferentes se veem numa célula. */
  colours(id: number): number {
    const seen = new Set<number>();
    for (let i = 0; i < PX; i++) seen.add(this.color(id, i));
    return seen.size;
  }
  /** Uma célula toda da mesma cor escura é o vazio à volta de uma sala. */
  isVoid(id: number): boolean {
    if (this.blanks.has(id)) return true;
    const first = this.color(id, 0);
    const c = first ? this.palette[first]! : 0;
    if ((c & 31) + ((c >> 5) & 31) + ((c >> 10) & 31) > 14) return false;
    for (let i = 1; i < PX; i++) if (this.color(id, i) !== first) return false;
    return true;
  }

  /** Quantos píxeis tem a camada de cima. */
  topCount(id: number): number {
    let n = 0;
    for (const v of this.top(id)) if (v) n++;
    return n;
  }
  /** Índice de paleta que se vê neste píxel. */
  color(id: number, i: number): number {
    return this.top(id)[i] || this.bottom(id)[i]!;
  }
}
