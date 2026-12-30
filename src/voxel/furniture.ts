/**
 * Móveis: do desenho para um sólido.
 *
 * Estes jogos desenham tudo a 45 graus. Um ponto (x, y, z) cai na linha
 * z - y da imagem, e por isso uma coisa com H píxeis de altura vê-se H linhas
 * mais a norte. Lido ao contrário: em cada coluna do desenho, as H linhas de
 * baixo são a frente, de pé, e as que sobram são o tampo, deitado à altura H.
 * Só falta saber H. Vem, por esta ordem:
 *
 *  1. do que o desenho passa para lá do chão que ocupa (a parte pintada sobre
 *     a parede, ou sobre células por onde se anda, só pode ser altura);
 *  2. do tipo que o próprio jogo dá à célula (estante, televisão, balcão);
 *  3. do costume: uma mesa tem oito a doze píxeis.
 *
 * Isso dá um intervalo curto; dentro dele escolhe-se a linha onde a cor mais
 * muda. Errar aí são dois ou três píxeis, nunca uma mesa posta ao alto.
 */
import { CELL } from './art';
import type { MetatileArt } from './art';
import type { StampImage } from './shapes';

/** Um troço de uma coluna do desenho e o chão que ele ocupa, em linhas da imagem. */
export interface Run {
  /** Linhas desenhadas: [top, foot). */
  top: number;
  foot: number;
  /** Altura da frente. */
  height: number;
  /** Onde acaba atrás: o chão ocupado é [back, foot). */
  back: number;
  /** Linhas vazias por baixo: aqui o móvel está no ar, entre as pernas. */
  gap: number;
}

export interface FurnitureModel {
  /** Troços de cada coluna, a contar de `left`. */
  columns: Run[][];
  left: number;
  /** Linhas da imagem até à base do objeto. */
  h: number;
  /** A altura viu-se nalgum lado (no desenho, no chão ou no tipo), ou é só o costume? */
  sure: boolean;
}

/** Buracos até este tamanho são da peça (o vão por baixo de uma mesa). */
const GAP = 5;
/** Quanto uma perna pode descer abaixo do resto. */
const LEG = 6;
/** Fundo mínimo do que está desenhado todo de frente. */
const LEAST_DEPTH = 10;

const lineOf = (run: Run) => run.foot - run.height;
export { lineOf as splitOf };

export function furnitureModel(image: StampImage, art: MetatileArt, palette: ArrayLike<number>): FurnitureModel {
  const { left, right, stamp } = image;
  const columns: Run[][] = [];
  for (let x = left; x < right; x++) columns.push(runsOf(image, x));
  levelFeet(columns);
  const shade = colours(image, art, palette);
  // o chão livre começa aqui: atrás disto há parede, ou alguém pode passar
  const wall = stamp.wallRows * CELL - (stamp.inset ?? 0);
  const free = wall || image.h - stamp.solidRows * CELL;
  const parts = segments(columns, wall > 0 ? 4 : 7);
  let sure = true;
  for (const [from, to] of parts) {
    const { height, seen } = estimate(image, columns, from, to, free, shade);
    if (!seen && to - from > CELL / 2) sure = false;
    for (let i = from; i < to; i++) {
      for (const run of columns[i]!) {
        run.height = Math.min(height, run.foot - run.top);
        // um troço à frente de outro (a perna de um L) tem a mesma altura
        run.back = Math.min(run.top + run.height, run.foot);
      }
    }
  }
  for (const [from, to] of parts) deepen(columns.slice(from, to), wall, free);
  return { columns, left, h: image.h, sure };
}

/** Altura do tampo num ponto do desenho, e até onde ele vai para trás e para a frente. */
export function topAt(model: FurnitureModel, x: number, y: number): { height: number; back: number; foot: number } | null {
  const runs = model.columns[Math.floor(x) - model.left];
  if (!runs) return null;
  let best: Run | null = null;
  for (const run of runs) if (y >= run.top - 4 && y < run.foot + 4 && (!best || run.foot > best.foot)) best = run;
  return best && { height: best.height, back: best.back, foot: best.foot };
}

function runsOf(image: StampImage, x: number): Run[] {
  const out: Run[] = [];
  for (let y = image.top; y < image.bottom; y++) {
    if (!image.at(x, y)) continue;
    const last = out[out.length - 1];
    if (last && y - last.foot <= GAP) last.foot = y + 1;
    else out.push({ top: y, foot: y + 1, height: 0, back: y, gap: 0 });
  }
  return out;
}

const touch = (a: Run, b: Run) => a.top < b.foot + 2 && b.top < a.foot + 2;

/** Entre duas pernas, a frente do móvel continua à mesma distância. */
function levelFeet(columns: Run[][]): void {
  const sweep = (order: number[]): number[][] => {
    const level: number[][] = columns.map((runs) => runs.map((r) => r.foot));
    order.forEach((i, k) => {
      if (k === 0) return;
      const before = order[k - 1]!;
      columns[i]!.forEach((run, r) => {
        columns[before]!.forEach((other, o) => {
          const reach = level[before]![o]!;
          if (touch(run, other) && reach > run.foot && reach - run.foot <= LEG) level[i]![r] = Math.max(level[i]![r]!, reach);
        });
      });
    });
    return level;
  };
  const order = columns.map((_, i) => i);
  const a = sweep(order);
  const b = sweep([...order].reverse());
  columns.forEach((runs, i) =>
    runs.forEach((run, r) => {
      const foot = Math.min(a[i]![r]!, b[i]![r]!);
      run.gap = foot - run.foot;
      run.foot = foot;
    }),
  );
}

/** Parte as colunas onde o topo dá um salto: ao lado de um armário, uma secretária. */
function segments(columns: Run[][], jump: number): [number, number][] {
  const tops = columns.map((runs) => (runs.length ? runs[0]!.top : NaN));
  const cuts = [0];
  let level = tops[0]!;
  for (let i = 1; i < tops.length; i++) {
    const top = tops[i]!;
    // só conta se durar: um canto redondo ou um pormenor não separa nada
    const lasts = [0, 1, 2, 3, 4, 5].every((k) => i + k >= tops.length || Math.abs(tops[i + k]! - top) <= 2);
    if (Math.abs(top - level) >= jump && lasts && i - cuts[cuts.length - 1]! >= 3 && tops.length - i >= 3) {
      cuts.push(i);
      level = top;
    } else if (Math.abs(top - level) < jump) level = top;
  }
  return cuts.map((c, i) => [c, cuts[i + 1] ?? columns.length]);
}

type Colour = [number, number, number];

function colours(image: StampImage, art: MetatileArt, palette: ArrayLike<number>): (x: number, y: number) => Colour | null {
  const { stamp } = image;
  return (x, y) => {
    if (!image.at(x, y)) return null;
    const id = stamp.ids[Math.floor(y / CELL) * stamp.w + Math.floor(x / CELL)]!;
    const c = palette[art.color(id, (y % CELL) * CELL + (x % CELL))]!;
    return [c & 31, (c >> 5) & 31, (c >> 10) & 31];
  };
}

function estimate(image: StampImage, columns: Run[][], from: number, to: number, free: number, shade: (x: number, y: number) => Colour | null): { height: number; seen: boolean } {
  const { stamp } = image;
  // o troço da frente de cada coluna; os de trás seguem-no
  const front: { x: number; run: Run }[] = [];
  for (let i = from; i < to; i++) {
    const runs = columns[i]!;
    if (runs.length) front.push({ x: i + image.left, run: runs[runs.length - 1]! });
  }
  if (!front.length) return { height: 0, seen: true };
  const middle = (list: number[]) => list.sort((a, b) => a - b)[Math.floor(list.length / 2)]!;
  const length = middle(front.map((f) => f.run.foot - f.run.top));
  const top = middle(front.map((f) => f.run.top));
  const hang = Math.max(0, free - top);
  const width = to - from;

  const upright = stamp.form === 'front' || (stamp.form !== 'low' && hang === 0 && width <= 20 && length >= 26);
  let least: number;
  let most: number;
  let usual: number;
  if (hang > 4) {
    // dentro da parede o desenho não obedece bem à régua: dá-se mais folga
    least = Math.max(5, hang - (stamp.inset ? 9 : 2));
    most = Math.min(length, hang + 10);
    usual = upright ? hang + 3 : hang + 1;
    if (upright) least = Math.max(least, Math.round(length * 0.45));
  } else if (upright) {
    least = Math.round(length * 0.5);
    most = length - 3;
    usual = Math.round(length * 0.66);
  } else if (stamp.form === 'counter') {
    least = 8;
    most = 16;
    usual = 11;
  } else {
    least = 5;
    most = 14;
    usual = 9;
  }
  // sobra sempre um pouco de tampo, a não ser que a peça seja só frente
  most = Math.min(most, Math.max(5, length - 2));
  least = Math.min(least, most);
  usual = Math.max(least, Math.min(most, usual));

  let best = usual;
  let bestScore = 3; // abaixo disto não há linha nenhuma: fica o costume
  for (let h = least; h <= most; h++) {
    const above: Colour = [0, 0, 0];
    const below: Colour = [0, 0, 0];
    let a = 0;
    let b = 0;
    for (const { x, run } of front) {
      const line = run.foot - h;
      if (line - 2 < run.top) continue;
      for (let k = 1; k <= 3; k++) {
        const up = shade(x, line - k);
        if (up) {
          a++;
          for (let c = 0; c < 3; c++) above[c]! += up[c]!;
        }
        const down = shade(x, line + k - 1);
        if (down) {
          b++;
          for (let c = 0; c < 3; c++) below[c]! += down[c]!;
        }
      }
    }
    if (a < width || b < width) continue;
    const d = [0, 1, 2].map((c) => above[c]! / a - below[c]! / b);
    // o tampo apanha a luz de cima: a frente é quase sempre mais escura
    const darker = Math.max(0, (d[0]! + d[1]! + d[2]!) / 3);
    const score = Math.hypot(d[0]!, d[1]!, d[2]!) + darker * 0.8 - Math.abs(h - usual) * 0.7;
    if (score > bestScore) {
      bestScore = score;
      best = h;
    }
  }
  return { height: best, seen: bestScore > 3 || hang > 4 || stamp.form !== undefined };
}

/** O que está desenhado só de frente ganha fundo; o que está à parede chega lá. */
function deepen(columns: Run[][], wall: number, free: number): void {
  // pela peça toda: a ponta de uma mesa redonda é estreita e assim fica
  const depths = columns.flatMap((runs) => runs.slice(-1).map((run) => run.foot - run.back)).sort((a, b) => a - b);
  const shallow = (depths[Math.floor(depths.length / 2)] ?? 0) < LEAST_DEPTH;
  for (const runs of columns) {
    runs.forEach((run, r) => {
      const behind = runs[r - 1];
      if (wall && !behind) {
        if (run.back > wall && run.back - wall <= CELL) run.back = wall;
        run.back = Math.max(run.back, Math.min(wall, run.foot));
      } else if (shallow && run.foot - run.back < LEAST_DEPTH) {
        run.back = Math.min(run.back, Math.max(behind ? behind.foot : free, run.foot - LEAST_DEPTH));
      }
    });
  }
}
