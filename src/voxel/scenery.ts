/**
 * O que se percebe de um mapa antes de separar objetos: que células por onde
 * "se anda" são afinal floresta fechada, que metatiles são o mesmo desenho
 * com vizinhos diferentes, e quais são rocha.
 *
 * Tudo isto veio da verificação de um jogo inteiro, que mostrou centenas de
 * árvores em chão livre, meias árvores e montanhas feitas casa.
 */
import { CELL } from './art';
import type { MetatileArt } from './art';
import type { Region } from './shapes';

const PX = CELL * CELL;

/**
 * As matas à beira dos mapas têm muitas vezes colisão zero, porque ninguém lá
 * chega. Passam a sólidas, senão os troncos contam como chão e as árvores do
 * mapa inteiro perdem a base. Reconhecem-se coluna a coluna: por baixo da ponta
 * de uma árvore anda-se, mas ninguém anda por baixo de três filas seguidas de
 * folhas cujos metatiles noutros sítios são sólidos.
 */
export function closeWoods(region: Region, art: MetatileArt, passage: (id: number) => boolean): number {
  const { w, h, cells, unknown } = region;
  const n = w * h;
  const id = (i: number) => cells[i]! & 0x3ff;
  const free = (i: number) => (cells[i]! & 0xc00) === 0 && !unknown[i];
  const blocked = new Uint32Array(1024);
  const open = new Uint32Array(1024);
  for (let i = 0; i < n; i++) {
    if (unknown[i]) continue;
    if (free(i)) open[id(i)]!++;
    else blocked[id(i)]!++;
  }
  // a base de uma árvore pode não ter folhas: conhece-se por estar sempre por baixo delas
  const under = new Uint32Array(1024);
  for (let i = w; i < n; i++) if (!unknown[i] && !unknown[i - w] && art.topCount(id(i - w)) > 24) under[id(i)]!++;
  const isBase = (m: number) => under[m]! >= (open[m]! + blocked[m]!) * 0.9;
  const covered = (i: number) => free(i) && art.topCount(id(i)) > 24 && !passage(id(i));
  let shut = 0;
  const close = (i: number) => {
    cells[i]! |= 0x400;
    shut++;
  };
  for (let x = 0; x < w; x++) {
    for (let y = 0; y < h; y++) {
      if (!covered(y * w + x)) continue;
      const top = y;
      let known = 0;
      while (y < h && covered(y * w + x)) if (blocked[id(y++ * w + x)]) known++;
      const run = y - top;
      if (run >= 3 && known >= run * 0.5) {
        // a ponta da primeira árvore continua a passar por cima do que lá estiver
        const tip = id(top * w + x);
        for (let k = blocked[tip]! >= open[tip]! ? top : top + 1; k < y; k++) close(k * w + x);
        if (y < h && free(y * w + x) && !passage(id(y * w + x)) && isBase(id(y * w + x))) close(y * w + x);
        continue;
      }
      // uma célula solta com um desenho que é quase sempre sólido
      for (let k = top; k < y; k++) if (blocked[id(k * w + x)]! >= 4 && blocked[id(k * w + x)]! >= open[id(k * w + x)]! * 4) close(k * w + x);
    }
  }
  return shut;
}

/** Metatiles que quase só aparecem à volta de portas: são de casas, seja qual for o seu recorte. */
export function houseIds(region: Region, id: Int16Array, door: (i: number) => boolean): Uint8Array {
  const { w, h } = region;
  const near = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) {
    if (!door(i)) continue;
    const x = i % w;
    const y = Math.floor(i / w);
    for (let b = Math.max(0, y - 7); b <= y; b++) near.fill(1, b * w + Math.max(0, x - 8), b * w + Math.min(w, x + 9));
  }
  const all = new Uint32Array(1024);
  const there = new Uint32Array(1024);
  for (let i = 0; i < w * h; i++) {
    if (id[i]! < 0) continue;
    all[id[i]!]!++;
    if (near[i]) there[id[i]!]!++;
  }
  return Uint8Array.from({ length: 1024 }, (_, m) => (all[m]! > 0 && there[m]! >= all[m]! * 0.75 ? 1 : 0));
}

/**
 * Junta os metatiles que são o mesmo desenho com pormenores diferentes: a copa
 * de uma árvore sozinha e a da mesma árvore com folhas da vizinha a entrar
 * pelo lado. Devolve, para cada um, o mais limpo do seu grupo.
 */
export function canonical(ids: Iterable<number>, art: MetatileArt, usable: (id: number) => boolean): Int16Array {
  const out = Int16Array.from({ length: 1024 }, (_, i) => i);
  const list: { id: number; mask: Uint8Array; colour: Uint8Array; n: number }[] = [];
  for (const id of new Set(ids)) {
    if (id < 0 || !usable(id)) continue;
    const mask = art.mask(id);
    let n = 0;
    for (const v of mask) n += v;
    if (n < 40) continue;
    const colour = new Uint8Array(PX);
    for (let i = 0; i < PX; i++) if (mask[i]) colour[i] = art.color(id, i);
    list.push({ id, mask, colour, n });
  }
  // do mais limpo para o mais cheio: cada um junta-se ao primeiro com que se parece
  list.sort((a, b) => a.n - b.n || a.id - b.id);
  // o que muda de um para o outro tem de ser folhagem, de borda irregular. Uma
  // parede com ombreira muda numa faixa direita: não é a mesma parede
  type Entry = (typeof list)[number];
  const ragged = (a: Entry, b: Entry) => {
    const widths = new Set<number>();
    for (let y = 0; y < CELL; y++) {
      let changed = 0;
      for (let i = y * CELL; i < y * CELL + CELL; i++) if (a.mask[i] !== b.mask[i] || a.colour[i] !== b.colour[i]) changed++;
      widths.add(changed);
    }
    return widths.size >= 3 || (widths.size === 1 && widths.has(0));
  };
  const heads: typeof list = [];
  for (const e of list) {
    const head = heads.find((o) => {
      // folhas da vizinha são poucos píxeis; o tronco de outra árvore já são muitos
      if (o.n < e.n * 0.82) return false;
      let same = 0;
      for (let i = 0; i < PX; i++) if (o.mask[i] && o.colour[i] === e.colour[i]) same++;
      // tudo o que o mais limpo tem, o outro também tem
      return same >= o.n * 0.86 && ragged(o, e);
    });
    if (head) out[e.id] = head.id;
    else heads.push(e);
  }
  return out;
}

/**
 * Metatiles de rocha: os que enchem blocos inteiros com o mesmo desenho, e os
 * que estão quase sempre pegados a esses. Uma casa tem peças que se repetem
 * numa fila, mas não em blocos, e não anda atrás das montanhas. Devolve 1 nas
 * células que são rocha.
 */
export function findRock(region: Region, art: MetatileArt, look: Int16Array, solid: Uint8Array): Uint8Array {
  const { w, h } = region;
  const n = w * h;
  const full = new Map<number, boolean>();
  const isFull = (m: number) => {
    let v = full.get(m);
    if (v === undefined) {
      let c = 0;
      for (const p of art.mask(m)) c += p;
      full.set(m, (v = c >= PX * 0.86));
    }
    return v;
  };
  const count = new Uint32Array(1024);
  const blocks = new Uint32Array(1024);
  for (let i = 0; i < n; i++) {
    const m = look[i]!;
    if (m < 0 || !solid[i]) continue;
    count[m]!++;
    if (i % w === w - 1 || i + w + 1 >= n) continue;
    if (look[i + 1] === m && look[i + w] === m && look[i + w + 1] === m && solid[i + 1] && solid[i + w] && solid[i + w + 1]) blocks[m]!++;
  }
  const rock = new Set<number>();
  for (let m = 0; m < 1024; m++) if (blocks[m]! >= 2 && count[m]! >= 9 && isFull(m)) rock.add(m);
  if (!rock.size) return new Uint8Array(n);
  const around = (i: number) => {
    const x = i % w;
    return [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, i - w, i + w].filter((j) => j >= 0 && j < n && solid[j] === 1 && look[j]! >= 0 && isThing(look[j]!));
  };
  const things = new Map<number, boolean>();
  function isThing(m: number): boolean {
    let v = things.get(m);
    if (v === undefined) {
      let c = 0;
      for (const p of art.mask(m)) c += p;
      things.set(m, (v = c > 24));
    }
    return v;
  }
  // Nestes jogos cada degrau de falésia tem uma célula de altura: um rebordo só
  // toca em rocha, nele próprio ou em chão. Uma fila de telhado toca na seguinte.
  for (let round = 0; round < 5; round++) {
    const beside = new Uint32Array(1024);
    const foreign = new Uint32Array(1024);
    for (let i = 0; i < n; i++) {
      const m = look[i]!;
      if (m < 0 || !solid[i] || rock.has(m)) continue;
      const near = around(i);
      if (near.some((j) => rock.has(look[j]!))) beside[m]!++;
      if (near.some((j) => !rock.has(look[j]!) && look[j] !== m)) foreign[m]!++;
    }
    let grew = false;
    for (let m = 0; m < 1024; m++) {
      if (!beside[m] || count[m]! < 3 || beside[m]! < count[m]! * 0.6 || foreign[m]! > count[m]! * 0.5) continue;
      let c = 0;
      for (const p of art.mask(m)) c += p;
      if (c < PX * 0.4) continue;
      rock.add(m);
      grew = true;
    }
    if (!grew) break;
  }
  const out = new Uint8Array(n);
  for (let i = 0; i < n; i++) if (look[i]! >= 0 && solid[i] && rock.has(look[i]!)) out[i] = 1;
  // peças raras (cantos, a boca de uma gruta): são rocha se só tocarem em rocha
  for (let round = 0; round < 3; round++) {
    const more: number[] = [];
    for (let i = 0; i < n; i++) {
      if (out[i] || look[i]! < 0 || !solid[i] || !isThing(look[i]!)) continue;
      const near = around(i);
      if (near.length && near.every((j) => out[j])) more.push(i);
    }
    if (!more.length) break;
    for (const i of more) out[i] = 1;
  }
  return out;
}
