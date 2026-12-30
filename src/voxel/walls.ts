/**
 * A parede do fundo de uma sala e o que lhe está encostado.
 *
 * Os jogos guardam a parede como duas ou três filas de células sólidas e
 * desenham os armários e as máquinas dentro dela, muitas vezes na mesma camada
 * do papel de parede. Para os pôr de pé é preciso saber que píxeis são deles:
 * são os que assentam no chão e não têm as cores que a parede lisa tem nessa
 * linha. Um quadro ou uma janela não chegam ao chão e continuam pintados.
 */
import { CELL } from './art';
import type { MetatileArt } from './art';
import { formOf } from './games';
import type { Region, WallColumn } from './shapes';

/** Quanto a parede recua quando tem móveis dentro: é o fundo deles. */
export const INSET = 12;

export interface Walls {
  columns: WallColumn[];
  /** Metatile a desenhar na parede, onde não é o do próprio mapa. */
  paper: Map<number, number>;
  /** 1 nas células de parede (ou logo à frente dela) com um móvel. */
  furnished: Uint8Array;
  inset: number;
  /** Para a verificação: por sala, as linhas de chão ao pé de cada coluna (-1 porta, -2 móvel já sabido). */
  strips: number[][];
  /** Para a verificação: colunas que não se leram como parede, por razão, e as alturas que tinham. */
  refused: Record<string, number>;
  /** 1 nas células de parede lisa cujo desenho também se usa em divisórias: ali não são objeto. */
  plain: Uint8Array;
}

/**
 * O que enche o que está fora de uma sala quando não é preto: um metatile quase
 * liso, que nunca se pisa, em blocos, e que chega à borda do mapa.
 */
export function findBlanks(region: Region, id: Int16Array, solid: Uint8Array, art: MetatileArt): void {
  const { w, h, x0, y0 } = region;
  const count = new Map<number, { solid: number; free: number; block: number; edge: number }>();
  for (let i = 0; i < w * h; i++) {
    const m = id[i]!;
    if (m < 0) continue;
    let c = count.get(m);
    if (!c) count.set(m, (c = { solid: 0, free: 0, block: 0, edge: 0 }));
    const x = i % w;
    const y = Math.floor(i / w);
    if (solid[i]) c.solid++;
    else c.free++;
    if (x <= -x0 || y <= -y0 || x >= w - 1 + x0 || y >= h - 1 + y0) c.edge++;
    if (x + 1 < w && y + 1 < h && id[i + 1] === m && id[i + w] === m && id[i + w + 1] === m) c.block++;
  }
  for (const [m, c] of count) {
    if (c.free || art.isVoid(m)) continue;
    const plain = art.colours(m);
    if ((c.block >= 4 && c.edge >= 3 && plain <= 3) || (c.edge >= 12 && plain === 1)) art.addBlank(m);
  }
}

export interface Network {
  /** 1 nas células de uma divisória vista de topo (a faixa estreita que corre para norte). */
  strip: Uint8Array;
  /** 1 em tudo o que está pegado a essas faixas. */
  joined: Uint8Array;
  /** Grossura das divisórias, em píxeis; 0 se não houver nenhuma. */
  thick: number;
}

/**
 * Divisórias no meio de uma sala. Reconhecem-se pelas que correm para norte: uma
 * faixa estreita, sempre com a mesma largura, por várias células. A grossura
 * delas é também a das que correm para os lados, e daí sai a altura.
 */
export function findNetwork(region: Region, id: Int16Array, solid: Uint8Array, art: MetatileArt): Network {
  const { w, h } = region;
  const n = w * h;
  const bands = new Map<number, [number, number] | null>();
  const bandOf = (m: number): [number, number] | null => {
    let band = bands.get(m);
    if (band !== undefined) return band;
    band = null;
    const mask = art.draft(m);
    let [a, b] = [CELL, 0];
    let [least, most] = [CELL, 0];
    let whole = true;
    for (let y = 0; y < CELL && whole; y++) {
      let [from, to, c] = [CELL, 0, 0];
      for (let x = 0; x < CELL; x++) {
        if (!mask[y * CELL + x]) continue;
        from = Math.min(from, x);
        to = x + 1;
        c++;
      }
      whole = c === to - from && c >= 3 && c <= 12;
      [least, most] = [Math.min(least, c), Math.max(most, c)];
      [a, b] = [Math.min(a, from), Math.max(b, to)];
    }
    if (whole && most - least <= 1 && b - a <= most + 1) band = [a, b];
    bands.set(m, band);
    return band;
  };
  const seeds = new Set<number>();
  const widths: number[] = [];
  for (let x = 0; x < w; x++) {
    for (let y = 0; y < h; ) {
      const start = y;
      let last: [number, number] | null = null;
      while (y < h) {
        const i = y * w + x;
        const band = solid[i] && id[i]! >= 0 && !art.isVoid(id[i]!) ? bandOf(id[i]!) : null;
        if (!band || (last && (Math.abs(band[0] - last[0]) > 1 || Math.abs(band[1] - last[1]) > 1))) break;
        last = band;
        y++;
      }
      if (y - start >= 3) {
        for (let k = start; k < y; k++) seeds.add(id[k * w + x]!);
        widths.push(last![1] - last![0]);
      }
      if (y === start) y++;
    }
  }
  const strip = new Uint8Array(n);
  const joined = new Uint8Array(n);
  if (!seeds.size) return { strip, joined, thick: 0 };
  const queue: number[] = [];
  for (let i = 0; i < n; i++) {
    if (!solid[i] || !seeds.has(id[i]!)) continue;
    strip[i] = joined[i] = 1;
    queue.push(i);
  }
  const drafts = new Map<number, Uint8Array>();
  const draft = (m: number) => {
    let mask = drafts.get(m);
    if (!mask) drafts.set(m, (mask = art.draft(m)));
    return mask;
  };
  const shared = (a: number, b: number, down: boolean) => {
    const [ma, mb] = [draft(id[a]!), draft(id[b]!)];
    let both = 0;
    for (let k = 0; k < CELL; k++) both += down ? ma[(CELL - 1) * CELL + k]! & mb[k]! : ma[k * CELL + CELL - 1]! & mb[k * CELL]!;
    return both;
  };
  for (let k = 0; k < queue.length; k++) {
    const i = queue[k]!;
    const x = i % w;
    for (const [j, down] of [[x > 0 ? i - 1 : -1, false], [x < w - 1 ? i + 1 : -1, false], [i - w, true], [i + w, true]] as const) {
      if (j < 0 || j >= n || joined[j] || id[j]! < 0 || art.isVoid(id[j]!)) continue;
      if (!solid[j] && art.topCount(id[j]!) <= 6) continue;
      if (shared(Math.min(i, j), Math.max(i, j), down) < 4) continue;
      joined[j] = 1;
      queue.push(j);
    }
  }
  widths.sort((a, b) => a - b);
  return { strip, joined, thick: widths[widths.length >> 1]! };
}

export function readWalls(region: Region, id: Int16Array, solid: Uint8Array, art: MetatileArt, network: Network): Walls {
  const { w, h } = region;
  const columns: WallColumn[] = [];
  const refused: Record<string, number> = {};
  // uma parede pode ser feita dos mesmos tiles que o chão: o que conta é não se parecer com ele
  const isWall = (i: number) => id[i]! >= 0 && solid[i] === 1 && !art.isVoid(id[i]!) && (!art.allGround(id[i]!) || art.isOpaque(id[i]!));
  const long: { x: number; from: number; to: number; open: boolean }[] = [];
  for (let x = 0; x < w; x++) {
    for (let y = 0; y < h; y++) {
      if (!isWall(y * w + x)) continue;
      const from = y;
      while (y < h && isWall(y * w + x)) y++;
      // a sala tem de continuar por baixo; paredes altas demais são outra coisa
      const open = y < h && id[y * w + x]! >= 0 && !art.isVoid(id[y * w + x]!);
      if (open && y - from <= 4) columns.push({ x, from, to: y });
      else long.push({ x, from, to: y, open });
      break;
    }
  }
  // onde um móvel ou uma divisória continua a parede para baixo, a parede acaba onde acaba a do lado
  const read = columns.length;
  for (const c of long) {
    const near = columns.slice(0, read).filter((o) => o.from === c.from && Math.abs(o.x - c.x) <= 3 && o.to < c.to);
    const beside = near.some((o) => o.x < c.x) && near.some((o) => o.x > c.x);
    if (near.length < 2 || (!beside && !c.open)) {
      const why = `${c.open ? 'tall' : 'shut'} ${c.to - c.from}`;
      refused[why] = (refused[why] ?? 0) + 1;
      continue;
    }
    const feet = near.map((o) => o.to).sort((a, b) => a - b);
    columns.push({ x: c.x, from: c.from, to: feet[feet.length >> 1]! });
  }
  columns.sort((a, b) => a.x - b.x);
  const walls: Walls = { columns, paper: new Map(), furnished: new Uint8Array(w * h), inset: 0, strips: [], refused, plain: new Uint8Array(w * h) };
  // tiles de coisas sólidas soltas na sala: se a parede também os tem, são móveis encostados a ela
  const inWall = new Uint8Array(w * h);
  for (const c of columns) for (let y = c.from; y < c.to; y++) inWall[y * w + c.x] = 1;
  const loose = new Set<number>();
  // e as divisórias têm os seus metatiles, que não passam a ser papel por a parede também os ter
  const shared = new Set<number>();
  const kept = new Set<number>();
  for (let i = 0; i < w * h; i++) {
    if (network.joined[i] && !inWall[i] && solid[i]) {
      shared.add(id[i]!);
      for (const t of art.allTiles(id[i]!)) if (!art.groundTiles.has(t)) kept.add(t);
    }
    // uma divisória é da mesma tinta que a parede: não prova que lá haja um móvel
    if (inWall[i] || network.joined[i] || !solid[i] || id[i]! < 0 || art.isVoid(id[i]!)) continue;
    for (const t of art.allTiles(id[i]!)) if (!art.groundTiles.has(t)) loose.add(t);
  }
  // cada sala é uma fila de colunas seguidas com o mesmo cimo
  for (let a = 0; a < columns.length; ) {
    let b = a + 1;
    while (b < columns.length && columns[b]!.x === columns[b - 1]!.x + 1 && columns[b]!.from === columns[a]!.from) b++;
    furnish(walls, columns.slice(a, b), w, id, solid, art, loose, network);
    a = b;
  }
  // o papel de parede passa a contar como fundo: o que está à frente é que é objeto
  for (const t of loose) kept.add(t);
  for (const c of columns) {
    for (let y = c.from; y < c.to; y++) {
      const i = y * w + c.x;
      if (walls.furnished[i]) continue;
      if (network.thick) {
        // a copa de uma planta que passa por cima da parede continua a ser da planta
        if (art.topCount(id[i]!) <= 6) walls.plain[i] = 1;
        else if (!shared.has(id[i]!)) art.setMask(id[i]!, art.top(id[i]!).map((c) => (c ? 1 : 0)));
      }
      if (!shared.has(id[i]!)) art.addPaper(id[i]!, kept);
    }
  }
  return walls;
}

function furnish(walls: Walls, room: WallColumn[], w: number, id: Int16Array, solid: Uint8Array, art: MetatileArt, loose: Set<number>, network: Network): void {
  if (room.length < 4) return;
  const family = art.table.game.family;
  // até onde vai a parede: a menor altura que não seja só a de uma porta
  const feet = [...new Set(room.map((c) => c.to))].sort((a, b) => a - b);
  const foot = feet.find((to) => room.filter((c) => c.to === to).length >= Math.max(2, room.length * 0.15));
  if (foot === undefined) return;
  const at = (c: WallColumn, y: number) => id[y * w + c.x]!;
  const colour = (m: number, x: number, y: number) => art.color(m, y * CELL + x);

  /** Quantas linhas de chão se veem por baixo do que está nesta coluna. */
  const strip = (c: WallColumn) => {
    let rows = 0;
    for (let y = CELL - 1; y >= CELL / 2; y--, rows++) {
      let n = 0;
      for (let x = 0; x < CELL; x++) if (art.groundColors[colour(at(c, c.to - 1), x, y)]) n++;
      if (n < CELL * 0.75) break;
    }
    return rows;
  };
  const behavior = (c: WallColumn) => art.table.behavior[at(c, c.to - 1)]!;
  // portas, escadas e setas de saída fazem parte da parede
  const passage = (c: WallColumn) => behavior(c) >= 0x60 && behavior(c) <= 0x6f;
  // o que se repete por mais de metade da parede é papel, mesmo que um móvel também o tenha por trás
  const spread = new Map<number, number>();
  for (const c of room) for (const t of new Set(art.allTiles(at(c, c.to - 1)))) spread.set(t, (spread.get(t) ?? 0) + 1);
  /** O pé da parede tem o mesmo desenho que um móvel solto na sala? */
  const shared = (c: WallColumn) => new Set(art.allTiles(at(c, c.to - 1)).filter((t) => loose.has(t) && spread.get(t)! <= room.length / 2)).size >= 2;
  /** Uma divisória que nasce na parede: por trás dela a parede é lisa. */
  const born = (c: WallColumn) => network.strip[c.to * w + c.x] === 1 && network.joined[(c.to - 1) * w + c.x] === 1;
  const front = (c: WallColumn) => formOf(family, behavior(c)) === 'front' || shared(c) || born(c);
  const reach = room.filter((c) => c.to === foot);
  // o rodapé acaba antes do que está à frente dele: a parede lisa é a que deixa ver mais chão
  const floor = Math.max(...reach.map((c) => (front(c) || passage(c) ? 0 : strip(c))));
  walls.strips.push(room.map((c) => (passage(c) ? -1 : front(c) ? -2 : strip(c))));
  const plain = reach.filter((c) => !front(c) && !passage(c) && strip(c) === floor);
  // sem essa faixa de chão, só se sabe o que o próprio jogo disser
  const busy = room.filter((c) => !passage(c) && (c.to > foot || (c.to === foot && (front(c) || (floor > 0 && strip(c) < floor)))));
  if (!busy.length || !plain.length) return;

  // a parede lisa: em cada fila, o metatile que mais se repete
  const from = room[0]!.from;
  const bare: number[] = [];
  const colours: Set<number>[] = [];
  for (let y = from; y < foot; y++) {
    const seen = new Map<number, number>();
    for (const c of plain) seen.set(at(c, y), (seen.get(at(c, y)) ?? 0) + (art.topCount(at(c, y)) ? 1 : 1.5));
    const [best] = [...seen].sort((a, b) => b[1] - a[1])[0]!;
    bare.push(best);
    for (let j = 0; j < CELL; j++) {
      const row = new Set<number>();
      for (let x = 0; x < CELL; x++) row.add(colour(best, x, j));
      colours.push(row);
    }
  }
  const isPaper = (m: number, x: number, line: number) => (line < colours.length ? colours[line]!.has(colour(m, x, line % CELL)) : false);

  // o papel de parede é o que se alcança a partir do cimo sem mudar de cor: o
  // tampo branco de um armário numa parede branca fica preso no contorno dele
  const lines = (Math.max(...room.map((c) => c.to)) - from) * CELL;
  const wide = room.length * CELL;
  const open = new Uint8Array(wide * lines);
  const queue: number[] = [];
  const visit = (x: number, line: number) => {
    if (x < 0 || line < 0 || x >= wide || line >= lines || open[line * wide + x]) return;
    const c = room[Math.floor(x / CELL)]!;
    const y = from + Math.floor(line / CELL);
    if (y >= c.to || !isPaper(at(c, y), x % CELL, line)) return;
    open[line * wide + x] = 1;
    queue.push(line * wide + x);
  };
  for (let x = 0; x < wide; x++) visit(x, 0);
  for (const c of plain) for (let line = 0; line < colours.length; line += 4) visit((c.x - room[0]!.x) * CELL + 8, line);
  for (let k = 0; k < queue.length; k++) {
    const x = queue[k]! % wide;
    const line = Math.floor(queue[k]! / wide);
    visit(x - 1, line);
    visit(x + 1, line);
    visit(x, line - 1);
    visit(x, line + 1);
  }

  let inside = false;
  for (let k = 0; k < busy.length; ) {
    let end = k + 1;
    while (end < busy.length && busy[end]!.x === busy[end - 1]!.x + 1) end++;
    const run = busy.slice(k, end);
    k = end;
    // o cimo do móvel em cada coluna de píxeis, subindo desde o chão
    const tops: number[] = [];
    const feetOf: number[] = [];
    for (const c of run) {
      const x0 = (c.x - room[0]!.x) * CELL;
      for (let x = 0; x < CELL; x++) {
        let line = (c.to - from) * CELL - 1;
        const drawn = (l: number) => !open[l * wide + x0 + x];
        const onFloor = (l: number) => art.groundColors[colour(at(c, from + Math.floor(l / CELL)), x, l % CELL)] === 1;
        const lowest = line - 8;
        while (line > lowest && (!drawn(line) || onFloor(line))) line--;
        feetOf.push(line + 1);
        let top = line + 1;
        for (let l = line, gap = 0; l >= 0 && gap <= 3; l--) {
          if (drawn(l)) [top, gap] = [l, 0];
          else gap++;
        }
        tops.push(top);
      }
    }
    const smooth = tops.map((t, i) => {
      if (feetOf[i]! - t < 2) return t; // o vão entre duas peças fica vão
      const near = [-2, -1, 0, 1, 2].map((d) => tops[i + d] ?? t).sort((a, b) => a - b);
      return Math.abs(near[2]! - t) > 2 ? near[2]! : t;
    });
    run.forEach((c, n) => {
      for (let y = from; y < c.to; y++) {
        const m = at(c, y);
        const mask = new Uint8Array(CELL * CELL);
        let mine = 0;
        let other = 0;
        for (let j = 0; j < CELL; j++) {
          for (let x = 0; x < CELL; x++) {
            const line = (y - from) * CELL + j;
            const i = n * CELL + x;
            if (line >= smooth[i]! && line < feetOf[i]!) {
              mask[j * CELL + x] = 1;
              mine++;
            } else if (y < foot && !open[line * wide + (c.x - room[0]!.x) * CELL + x]) other++;
          }
        }
        if (mine < 8) continue;
        art.setMask(m, mask);
        walls.furnished[y * w + c.x] = 1;
        if (y >= foot) continue;
        inside = true;
        // por trás do móvel a parede é lisa, a não ser que haja lá mais alguma coisa
        if (other < 40) walls.paper.set(y * w + c.x, bare[y - from]!);
      }
      if (c.to > foot) c.to = foot;
    });
  }
  // se o móvel está à frente da parede já tem fundo; se está dentro dela, a parede recua
  if (inside && busy.some((c) => walls.furnished[(foot - 1) * w + c.x] && !walls.furnished[foot * w + c.x] && !solid[foot * w + c.x])) walls.inset = INSET;
}
