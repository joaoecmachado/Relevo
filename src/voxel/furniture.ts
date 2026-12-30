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
  const free = freeLines(image, columns, wall || image.h - stamp.solidRows * CELL);
  if (stamp.rise) {
    for (const runs of columns) for (const run of runs) stand(run, stamp.rise, wall);
    return { columns, left, h: image.h, sure: true };
  }
  const parts = segments(columns, wall > 0 ? 4 : 7, free);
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
  for (const [from, to] of parts) deepen(columns.slice(from, to), wall, free.slice(from, to));
  return { columns, left, h: image.h, sure };
}

/** Põe ao alto um troço de divisória: a altura é a de todas, o resto é a grossura. */
function stand(run: Run, rise: number, wall: number): void {
  const length = run.foot - run.top;
  run.height = Math.min(rise, length);
  run.back = run.top + run.height;
  // desenhada só de frente, ou só o cimo dela (a do lado sul da sala): um murete com fundo
  if (run.foot - run.back < 4) run.back = run.foot - 6;
  if (wall > 0) run.back = Math.max(run.back, Math.min(wall, run.foot));
}

/**
 * A altura das divisórias de um grupo. As que correm para os lados mostram o
 * cimo e a frente inteira: tirando a grossura, que é a das que correm para
 * norte, o que sobra é a altura. Devolve 0 se não houver nenhuma dessas, e os
 * metatiles em que essas estão desenhadas (os do que lhes está encostado não).
 */
export function partitionHeight(image: StampImage, thick: number): { rise: number; width: number; ids: Set<number> } {
  const votes = new Map<number, number>();
  const spans: { length: number; from: number; to: number }[] = [];
  const ids = new Set<number>();
  let last = -1;
  let since = 0;
  const count = (to: number) => {
    // só conta se durar: uma ponta ou um canto não são uma parede
    if (last <= 0 || to - since < CELL * 0.75) return;
    votes.set(last, (votes.get(last) ?? 0) + to - since);
    spans.push({ length: last, from: since, to });
  };
  for (let x = image.left; x < image.right; x++) {
    const runs = runsOf(image, x);
    const run = runs[runs.length - 1];
    const length = run ? run.foot - run.top : -1;
    if (length === last) continue;
    count(x);
    [last, since] = [length, x];
  }
  count(image.right);
  const least = (thick || 8) + 10;
  const [best] = [...votes].filter(([l]) => l >= least && l <= CELL * 3.5).sort((a, b) => b[1] - a[1]);
  if (!best) return { rise: 0, width: 0, ids };
  const { stamp } = image;
  for (const { length, from, to } of spans) {
    if (length !== best[0]) continue;
    for (let x = from; x < to; x += CELL / 2) {
      const runs = runsOf(image, x);
      const run = runs[runs.length - 1]!;
      for (let y = run.top; y < run.foot + CELL - 1; y += CELL) ids.add(stamp.ids[Math.floor(Math.min(y, run.foot - 1) / CELL) * stamp.w + Math.floor(x / CELL)]!);
    }
  }
  return { rise: Math.min(40, best[0] - (thick || 8)), width: best[1], ids };
}

/** Altura do tampo num ponto do desenho, e até onde ele vai para trás e para a frente. */
export function topAt(model: FurnitureModel, x: number, y: number): { height: number; back: number; foot: number } | null {
  const runs = model.columns[Math.floor(x) - model.left];
  if (!runs) return null;
  let best: Run | null = null;
  for (const run of runs) if (y >= run.top - 4 && y < run.foot + 4 && (!best || run.foot > best.foot)) best = run;
  return best && { height: best.height, back: best.back, foot: best.foot };
}

/** Em cada coluna, a linha onde começa o chão que o móvel ocupa. */
function freeLines(image: StampImage, columns: Run[][], usual: number): number[] {
  const { stamp } = image;
  if (!stamp.solid) return columns.map(() => usual);
  const lines = columns.map((_, i) => {
    const cx = Math.floor((image.left + i) / CELL);
    let y = stamp.h;
    while (y > 0 && stamp.solid![(y - 1) * stamp.w + cx] !== '1') y--;
    if (y === 0) return -1; // aqui não ocupa chão nenhum: só passa por cima
    while (y > 0 && stamp.solid![(y - 1) * stamp.w + cx] === '1') y--;
    return y * CELL;
  });
  // a borda que entra um pouco na célula do lado acompanha o resto da peça
  return lines.map((line, i) => {
    if (line >= 0) return line;
    for (let k = 1; k <= CELL; k++) for (const j of [i - k, i + k]) if ((lines[j] ?? -1) >= 0) return lines[j]!;
    return usual;
  });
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
function segments(columns: Run[][], jump: number, free: number[]): [number, number][] {
  const tops = columns.map((runs) => (runs.length ? runs[0]!.top : NaN));
  const cuts = [0];
  let level = tops[0]!;
  for (let i = 1; i < tops.length; i++) {
    const top = tops[i]!;
    if (free[i] !== free[i - 1]) {
      // os braços de uma peça em L medem-se cada um por si
      cuts.push(i);
      level = top;
      continue;
    }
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

function estimate(image: StampImage, columns: Run[][], from: number, to: number, free: number[], shade: (x: number, y: number) => Colour | null): { height: number; seen: boolean } {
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
  const hang = Math.max(0, middle(front.map((f) => free[f.x - image.left]!)) - top);
  const width = to - from;

  // estreito e com mais de duas células de fundo não está ao alto: é um muro ou
  // uma cerca a correr para norte, visto de topo
  const lane = (width <= 20 && length > CELL * 2.5) || (width <= 10 && length >= 26);
  const upright = stamp.form === 'front' || (stamp.form !== 'low' && hang === 0 && width <= 20 && length >= 26 && !lane);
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
  } else if (lane) {
    least = 6;
    most = 22;
    usual = 14;
  } else {
    least = 5;
    most = 14;
    usual = 9;
  }
  // sobra sempre um pouco de tampo, a não ser que a peça seja só frente
  most = Math.max(1, Math.min(most, Math.max(5, length - 2), length));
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
function deepen(columns: Run[][], wall: number, free: number[]): void {
  // pela peça toda: a ponta de uma mesa redonda é estreita e assim fica
  const depths = columns.flatMap((runs) => runs.slice(-1).map((run) => run.foot - run.back)).sort((a, b) => a - b);
  const shallow = (depths[Math.floor(depths.length / 2)] ?? 0) < LEAST_DEPTH;
  columns.forEach((runs, i) => {
    runs.forEach((run, r) => {
      const behind = runs[r - 1];
      if (wall && !behind) {
        if (run.back > wall && run.back - wall <= CELL) run.back = wall;
        run.back = Math.max(run.back, Math.min(wall, run.foot));
      } else if (shallow && run.foot - run.back < LEAST_DEPTH) {
        run.back = Math.min(run.back, Math.max(behind ? behind.foot : free[i]!, run.foot - LEAST_DEPTH));
      }
    });
  });
}
