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
}

export function readWalls(region: Region, id: Int16Array, solid: Uint8Array, art: MetatileArt): Walls {
  const { w, h } = region;
  const columns: WallColumn[] = [];
  const isWall = (i: number) => id[i]! >= 0 && solid[i] === 1 && !art.allGround(id[i]!) && !art.isVoid(id[i]!);
  for (let x = 0; x < w; x++) {
    for (let y = 0; y < h; y++) {
      if (!isWall(y * w + x)) continue;
      const from = y;
      while (y < h && isWall(y * w + x)) y++;
      // a sala tem de continuar por baixo; paredes altas demais são outra coisa
      if (y < h && y - from <= 4 && id[y * w + x]! >= 0 && !art.isVoid(id[y * w + x]!)) columns.push({ x, from, to: y });
      break;
    }
  }
  const walls: Walls = { columns, paper: new Map(), furnished: new Uint8Array(w * h), inset: 0, strips: [] };
  // tiles de coisas sólidas soltas na sala: se a parede também os tem, são móveis encostados a ela
  const inWall = new Uint8Array(w * h);
  for (const c of columns) for (let y = c.from; y < c.to; y++) inWall[y * w + c.x] = 1;
  const loose = new Set<number>();
  for (let i = 0; i < w * h; i++) {
    if (inWall[i] || !solid[i] || id[i]! < 0 || art.isVoid(id[i]!)) continue;
    for (const t of art.allTiles(id[i]!)) if (!art.groundTiles.has(t)) loose.add(t);
  }
  // cada sala é uma fila de colunas seguidas com o mesmo cimo
  for (let a = 0; a < columns.length; ) {
    let b = a + 1;
    while (b < columns.length && columns[b]!.x === columns[b - 1]!.x + 1 && columns[b]!.from === columns[a]!.from) b++;
    furnish(walls, columns.slice(a, b), w, id, art, loose);
    a = b;
  }
  // o papel de parede passa a contar como fundo: o que está à frente é que é objeto
  for (const c of columns) for (let y = c.from; y < c.to; y++) if (!walls.furnished[y * w + c.x]) art.addGround(id[y * w + c.x]!, loose);
  return walls;
}

function furnish(walls: Walls, room: WallColumn[], w: number, id: Int16Array, art: MetatileArt, loose: Set<number>): void {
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
  const front = (c: WallColumn) => formOf(family, behavior(c)) === 'front' || shared(c);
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
  if (inside && busy.some((c) => walls.furnished[(foot - 1) * w + c.x] && !walls.furnished[foot * w + c.x])) walls.inset = INSET;
}
