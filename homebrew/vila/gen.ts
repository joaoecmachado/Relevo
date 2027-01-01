/**
 * Relevo Vila — gerador de gráficos e mapas. Tudo desenhado por código para
 * este projeto (licença MIT), sem gráficos de terceiros.
 *
 * A vila existe para testar a vista em voxels: guarda os mapas em metatiles
 * de 16x16 com colisão e elevação, tilesets primário e secundário, ligações
 * entre mapas e personagens em estruturas com a mesma forma que os jogos de
 * aventura deste sistema usam. Cada mapa é desenhado inteiro em duas telas
 * (chão e objetos) e depois cortado em metatiles.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';
import { ACCENTED, G } from '../font';

const here = dirname(fileURLToPath(import.meta.url));
/** F, E ou S: as três disposições de memória que o leitor conhece. */
const VARIANT = process.argv[2] ?? 'F';
const out = join(here, '..', 'build', `vila-${VARIANT}`);
mkdirSync(out, { recursive: true });

const rgb15 = (hex: string): number => {
  const n = parseInt(hex.slice(1), 16);
  return ((n >> 19) & 31) | (((n >> 11) & 31) << 5) | (((n >> 3) & 31) << 10);
};

// ------------------------------------------------------------------ paletas

const PALS: string[][] = [];
const GROUND = (PALS[0] = ['#000000', '#63bf6c', '#52ad5d', '#7dd083', '#e8d6a6', '#d6bf8a', '#f5e9c6', '#b99c69', '#5a9a2e', '#3c6e20', '#98e48f', '#e65b5b', '#f8d34c', '#ffffff', '#83552e', '#468a4c']);
PALS[1] = ['#000000', '#1c4630', '#2b7440', '#3d944c', '#5cb657', '#8bd56b', '#573820', '#83552e', '#a8763e', '#b8ec8c', '#245c38'];
PALS[2] = ['#000000', '#3f7dd4', '#5a99e4', '#8ac0f4', '#d8edff', '#2f61b0', '#80603c', '#a98454', GROUND[1]!, GROUND[2]!, '#c9a878'];
PALS[3] = ['#000000', '#2b2633', '#f2ebda', '#dacfb7', '#b7aa90', '#cb4b3e', '#a93b34', '#e66c57', '#7c2b2b', '#72b7ea', '#3d79ba', '#8b5b35', '#6a4226', '#eac25c', '#ffffff', '#8f8675'];
PALS[4] = [...PALS[3]!];
PALS[4]!.splice(5, 4, '#4b76cb', '#3a5da8', '#7199e6', '#28427d');
PALS[5] = ['#000000', '#473933', '#8a7163', '#a58977', '#c3a791', '#6a554a', GROUND[1]!, GROUND[2]!, GROUND[3]!, '#989aa5', '#c5c6d0', '#686a77', '#e3e4ea'];
PALS[6] = ['#000000', '#472d1b', '#875831', '#b37d48', '#d5a569', '#f2ebda', '#2b2633', '#e65b5b'];
PALS[7] = ['#000000', '#2b2633', '#dbbb8c', '#caa774', '#ebd1a5', '#e8e2f1', '#d0c7de', '#a89cbe', '#b7543f', '#da795d', '#8b5b35', '#b37d48', '#6a4226', '#5cb657', '#3d7f4b', '#72b7ea'];
PALS[8] = ['#000000', '#5a2a1a', '#a8481f', '#cf6a24', '#e8923a', '#f8c25a', '#573820', '#83552e', '#a8763e', '#ffe08a', '#7c3a1c'];
PALS[9] = ['#000000', '#2b2b3a', '#f0f0ee', '#cfcfd8', '#9a9aae', '#5e5e74', '#7fb184', '#4f8a5c', '#d2563c', '#ee8a62', '#4f86d6', '#9cc8f2', '#e2c14e', '#a98f34', '#5fc074', '#a6ec9c'];
const NUM_PRIMARY_PALS = VARIANT === 'F' ? 7 : 6;
const PRIMARY = VARIANT === 'F' ? 640 : 512;

// -------------------------------------------------------------------- telas

/** Imagem com a cor como banco*16 + índice; 0 = transparente. */
class Canvas {
  readonly px: Uint16Array;
  constructor(readonly w: number, readonly h: number) {
    this.px = new Uint16Array(w * h);
  }
  set(x: number, y: number, bank: number, c: number): void {
    x = Math.floor(x);
    y = Math.floor(y);
    if (x >= 0 && y >= 0 && x < this.w && y < this.h) this.px[y * this.w + x] = c === 0 ? 0 : bank * 16 + c;
  }
  get(x: number, y: number): number {
    return x >= 0 && y >= 0 && x < this.w && y < this.h ? this.px[y * this.w + x]! : 0;
  }
  rect(x: number, y: number, w: number, h: number, bank: number, c: number): void {
    for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) this.set(x + i, y + j, bank, c);
  }
}

const noise = (x: number, y: number, seed = 0): number => {
  let n = (x * 374761393 + y * 668265263 + seed * 2147483647) | 0;
  n = Math.imul(n ^ (n >>> 13), 1274126177);
  return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
};

// ----------------------------------------------------------------- desenhos

function grassCell(c: Canvas, cx: number, cy: number, variant: number): void {
  c.rect(cx * 16, cy * 16, 16, 16, 0, 1);
  const tufts: [number, number][] = variant === 0 ? [] : variant === 1 ? [[3, 4], [10, 11]] : [[9, 3], [2, 12]];
  for (const [x, y] of tufts) {
    for (const [dx, dy, k] of [[0, 1, 2], [1, 0, 2], [2, 1, 2], [3, 0, 2], [4, 1, 2], [1, 1, 3], [3, 1, 3]] as const) c.set(cx * 16 + x + dx, cy * 16 + y + dy, 0, k);
  }
}

function flowerCell(c: Canvas, cx: number, cy: number): void {
  grassCell(c, cx, cy, 0);
  for (const [x, y, k] of [[3, 3, 11], [11, 5, 12], [6, 11, 11], [13, 12, 12]] as const) {
    for (const [dx, dy] of [[0, -1], [-1, 0], [1, 0], [0, 1]] as const) c.set(cx * 16 + x + dx, cy * 16 + y + dy, 0, k);
    c.set(cx * 16 + x, cy * 16 + y, 0, 13);
    c.set(cx * 16 + x, cy * 16 + y + 2, 0, 8);
  }
}

function tallGrassCell(c: Canvas, cx: number, cy: number): void {
  c.rect(cx * 16, cy * 16, 16, 16, 0, 2);
  for (const [ox, oy] of [[0, 0], [8, 0], [4, 8], [12, 8]] as const) {
    for (let i = 0; i < 8; i++) {
      const lean = i < 4 ? i : 7 - i;
      const top = 6 - lean * 1.6;
      for (let y = Math.floor(top); y < 8; y++) {
        const k = y === Math.floor(top) ? 10 : i === 3 || i === 4 ? 1 : y > 5 ? 9 : 8;
        c.set(cx * 16 + ((ox + i) & 15), cy * 16 + oy + y, 0, k);
      }
    }
  }
}

/** Caminho com rebordo onde o vizinho não é caminho. `at` diz se (x, y) é caminho. */
function pathCell(c: Canvas, cx: number, cy: number, at: (x: number, y: number) => boolean): void {
  grassCell(c, cx, cy, 0);
  const n = at(cx, cy - 1), s = at(cx, cy + 1), w = at(cx - 1, cy), e = at(cx + 1, cy);
  for (let y = 0; y < 16; y++) {
    for (let x = 0; x < 16; x++) {
      const d = Math.min(n ? 9 : y, s ? 9 : 15 - y, w ? 9 : x, e ? 9 : 15 - x);
      const corner = (!n && !w && x + y < 5) || (!n && !e && 15 - x + y < 5) || (!s && !w && x + 15 - y < 5) || (!s && !e && 30 - x - y < 5);
      if (d < 1 || corner) continue;
      const speck = noise(x, y, 7);
      c.set(cx * 16 + x, cy * 16 + y, 0, d < 2 ? 7 : speck > 0.94 ? 6 : speck < 0.06 ? 5 : 4);
    }
  }
}

function waterCell(c: Canvas, cx: number, cy: number, at: (x: number, y: number) => boolean): void {
  const n = at(cx, cy - 1), s = at(cx, cy + 1), w = at(cx - 1, cy), e = at(cx + 1, cy);
  for (let y = 0; y < 16; y++) {
    for (let x = 0; x < 16; x++) {
      const d = Math.min(n ? 9 : y / 1.6, s ? 9 : 15 - y, w ? 9 : x, e ? 9 : 15 - x);
      const wave = (x + (y >> 2) * 5) % 16;
      let k = (y & 3) === 1 && wave > 2 && wave < 7 ? 3 : (y & 3) === 2 && wave > 8 && wave < 12 ? 2 : 1;
      if (d < 1) k = 8;
      else if (d < 2) k = !n && y < 5 ? 7 : 6;
      else if (d < 3.2) k = !n && y < 6 ? 6 : 4;
      c.set(cx * 16 + x, cy * 16 + y, 2, k);
    }
  }
}

/** Árvore: 32 px de largo, base em (x, y); a copa sobe 42 px. */
function tree(c: Canvas, x: number, y: number, bank: number): void {
  for (let j = 0; j < 9; j++) for (let i = 12; i < 20; i++) c.set(x + i, y - 9 + j, bank, i === 12 || i === 19 ? 1 : i < 15 ? 8 : i < 17 ? 7 : 6);
  // três saias de folhagem, da de baixo para a de cima
  const skirts: [number, number, number][] = [[6, 27, 15], [16, 23, 12.5], [27, 16, 8.5]];
  for (const [low, height, half] of skirts) {
    for (let j = 0; j < height; j++) {
      const t = j / height;
      const r = half * Math.pow(1 - t, 0.62);
      for (let i = -Math.ceil(r); i <= Math.ceil(r); i++) {
        if (Math.abs(i + 0.5) > r) continue;
        const py = y - low - j;
        const edge = Math.abs(i + 0.5) > r - 1.1 || j === 0;
        const light = -i / half + (j / height) * 0.9 + (noise(i, j, half) - 0.5) * 0.7;
        const k = edge ? 1 : j < 3 ? 10 : light > 0.95 ? 9 : light > 0.55 ? 5 : light > 0.1 ? 4 : light > -0.35 ? 3 : 2;
        c.set(x + 16 + i, py, bank, k);
      }
    }
  }
}

/**
 * Árvore de jardim: a copa vai na camada de cima, mas a base partilha a
 * camada do chão (e a paleta) com a relva e com uma sombra pintada.
 */
function gardenTree(objects: Canvas, ground: Canvas, x: number, y: number): void {
  const base = y - 16;
  for (let j = 0; j < 9; j++) for (let i = 2; i < 30; i++) {
    if (Math.hypot((i - 15.5) / 14, (j - 4) / 4.5) < 1) ground.set(x + i, y - 10 + j, 0, 15);
  }
  const put = (px: number, py: number, k: number) => (py >= base ? ground : objects).set(px, py, 0, k);
  for (let j = 0; j < 6; j++) for (let i = 13; i < 19; i++) put(x + i, y - 1 - j, 14);
  for (let j = 0; j < 36; j++) {
    const r = 13.5 * Math.sin(Math.PI * Math.min(1, (j + 3) / 40)) ** 0.7;
    for (let i = -14; i < 14; i++) {
      if (Math.abs(i + 0.5) > r) continue;
      const light = -i / 14 + j / 36 + (noise(i, j, 5) - 0.5) * 0.6;
      put(x + 16 + i, y - 6 - j, Math.abs(i + 0.5) > r - 1.2 ? 9 : light > 0.9 ? 10 : light > 0.2 ? 8 : 9);
    }
  }
}

/** Casa: `w` metatiles de largo, paredes de 2 e telhado de 3; base em (x, y). */
function house(c: Canvas, x: number, y: number, w: number, bank: number, door: number): void {
  const px = w * 16;
  const wall = 30;
  const roof = 44;
  for (let j = 0; j < wall; j++) {
    for (let i = 2; i < px - 2; i++) {
      const edge = i === 2 || i === px - 3 || j === 0;
      c.set(x + i, y - 1 - j, bank, edge ? 1 : j < 4 ? 15 : j > wall - 5 ? 4 : (j & 7) === 7 ? 3 : 2);
    }
  }
  for (let k = 0; k < w; k++) {
    if (k === door) continue;
    const wx = x + k * 16 + 3;
    const wy = y - 23;
    for (let j = 0; j < 12; j++) for (let i = 0; i < 11; i++) c.set(wx + i, wy + j, bank, i === 0 || j === 0 || i === 10 || j === 11 ? 1 : i === 5 ? 14 : i + j < 8 ? 9 : 10);
  }
  const dx = x + door * 16 + 2;
  for (let j = 0; j < 20; j++) for (let i = 0; i < 12; i++) c.set(dx + i, y - 1 - j, bank, i === 0 || i === 11 || j === 19 ? 1 : i === 9 && j === 9 ? 13 : i < 3 ? 12 : 11);
  for (let j = 0; j < roof; j++) {
    for (let i = 0; i < px; i++) {
      const inset = j > roof - 6 ? (j - roof + 6) >> 1 : 0;
      if (i < inset || i >= px - inset) continue;
      const row = Math.floor(j / 6);
      const tile = (i + (row & 1) * 5) % 10;
      const edge = i === inset || i === px - inset - 1 || j === 0 || j === roof - 1;
      c.set(x + i, y - wall - j, bank, edge ? 1 : j % 6 === 0 ? 8 : tile === 0 ? 6 : j > roof - 8 ? 7 : j % 6 === 5 ? 7 : 5);
    }
  }
}

function fence(c: Canvas, cx: number, cy: number): void {
  const x = cx * 16, y = cy * 16;
  for (const yy of [6, 10]) for (let i = 0; i < 16; i++) { c.set(x + i, y + yy, 6, 4); c.set(x + i, y + yy + 1, 6, 2); c.set(x + i, y + yy + 2, 6, 1); }
  for (const px of [2, 10]) for (let j = 2; j < 15; j++) for (let i = 0; i < 4; i++) c.set(x + px + i, y + j, 6, i === 0 || i === 3 || j === 2 || j === 14 ? 1 : i === 1 ? 4 : 3);
}

function sign(c: Canvas, cx: number, cy: number): void {
  const x = cx * 16, y = cy * 16;
  for (let j = 9; j < 16; j++) for (let i = 6; i < 10; i++) c.set(x + i, y + j, 6, i === 6 || i === 9 ? 1 : 2);
  for (let j = 1; j < 11; j++) for (let i = 1; i < 15; i++) c.set(x + i, y + j, 6, i === 1 || i === 14 || j === 1 || j === 10 ? 1 : (j === 4 || j === 7) && i > 3 && i < 12 ? 6 : 4);
}

function rock(c: Canvas, cx: number, cy: number): void {
  for (let j = 0; j < 14; j++) {
    for (let i = 0; i < 16; i++) {
      const d = Math.hypot((i - 7.5) / 7.6, (j - 7.5) / 6.6);
      if (d > 1) continue;
      const light = (8 - i) / 10 + (6 - j) / 8;
      c.set(cx * 16 + i, cy * 16 + 1 + j, 5, d > 0.86 ? 11 : light > 0.8 ? 12 : light > 0.1 ? 10 : 9);
    }
  }
}

/** Degrau que se salta para sul. */
function ledge(c: Canvas, cx: number, cy: number, first: boolean, last: boolean): void {
  for (let j = 0; j < 16; j++) {
    for (let i = 0; i < 16; i++) {
      if ((first && i < 2) || (last && i > 13)) { c.set(cx * 16 + i, cy * 16 + j, 5, 6); continue; }
      c.set(cx * 16 + i, cy * 16 + j, 5, j < 7 ? 6 : j === 7 ? 8 : j < 13 ? ((i + (j >> 1) * 3) % 7 === 0 ? 5 : j < 10 ? 3 : 2) : j === 13 ? 1 : 7);
    }
  }
}

/** Falésia: `face` linhas de rocha por baixo de um rebordo de relva. */
function cliffCell(c: Canvas, cx: number, cy: number, part: 'top' | 'face' | 'base' | 'left' | 'right'): void {
  for (let j = 0; j < 16; j++) {
    for (let i = 0; i < 16; i++) {
      let k: number;
      const crack = noise((cx * 16 + i) >> 2, j >> 1, 3);
      const stone = (i + (j >> 2) * 5) % 11 === 0 ? 5 : crack > 0.7 ? 4 : crack < 0.25 ? 2 : 3;
      if (part === 'top') k = j < 8 ? 6 : j === 8 ? 8 : j === 9 ? 1 : stone;
      else if (part === 'left') k = i > 9 ? 6 : i === 9 ? 8 : i < 2 ? 1 : stone;
      else if (part === 'right') k = i < 6 ? 6 : i === 6 ? 8 : i > 13 ? 1 : stone;
      else k = part === 'base' && j > 13 ? 1 : stone;
      c.set(cx * 16 + i, cy * 16 + j, 5, k);
    }
  }
}

function stairs(c: Canvas, cx: number, cy: number): void {
  for (let j = 0; j < 16; j++) for (let i = 0; i < 16; i++) c.set(cx * 16 + i, cy * 16 + j, 5, i === 0 || i === 15 ? 1 : (j & 3) === 3 ? 5 : (j & 3) === 0 ? 4 : 3);
}

// -------------------------------------------------------------------- mapas

const MB = { TALL_GRASS: 2, WATER: VARIANT === 'F' ? 0x15 : 0x10, SIGN: VARIANT === 'F' ? 0x84 : 0, DOOR: 0x69, JUMP_SOUTH: 0x3b, EXIT: 0x65, COUNTER: 0x80, SHELF: VARIANT === 'F' ? 0x81 : 0xe1, SCREEN: 0x86, BIN: VARIANT === 'F' ? 0x9a : 0xe4 };

interface Cell { solid: boolean; elevation: number; behavior: number; over: boolean }

interface MapDef {
  name: string;
  w: number;
  h: number;
  ground: Canvas;
  objects: Canvas;
  cells: Cell[];
}

function newMap(name: string, w: number, h: number): MapDef {
  return { name, w, h, ground: new Canvas(w * 16, h * 16), objects: new Canvas(w * 16, h * 16), cells: Array.from({ length: w * h }, () => ({ solid: false, elevation: 3, behavior: 0, over: false })) };
}

/**
 * Desenha um mapa a partir de letras:
 *  . relva  , flores  ; relva alta  = caminho  ~ água  T árvore (canto superior esquerdo do seu bloco de 2x2 sólido)
 *  t resto da árvore  U árvore de jardim  u resto dela  R casa vermelha  B casa azul (canto superior esquerdo do bloco sólido 5x4)  r resto da casa
 *  F cerca  S placa  O pedra  L degrau  # falésia (rebordo)  % falésia (face)  & face de baixo  [ ] lados  H escadas  ^ planalto
 */
function draw(map: MapDef, rows: string[], treeBank: number): void {
  if (rows.length !== map.h) throw new Error(`${map.name}: ${rows.length} linhas em vez de ${map.h}`);
  const at = (x: number, y: number) => rows[Math.min(map.h - 1, Math.max(0, y))]![Math.min(map.w - 1, Math.max(0, x))]!;
  rows.forEach((row, y) => {
    if (row.length !== map.w) throw new Error(`${map.name}: a linha ${y} tem ${row.length} colunas em vez de ${map.w}`);
    for (let x = 0; x < map.w; x++) {
      const k = row[x]!;
      const cell = map.cells[y * map.w + x]!;
      const plain = '.^'.includes(k) ? Math.floor(noise(x, y, 11) * 3) : 0;
      if (k === '=') pathCell(map.ground, x, y, (a, b) => '=HD'.includes(at(a, b)));
      else if (k === '~') { waterCell(map.ground, x, y, (a, b) => at(a, b) === '~'); cell.solid = true; cell.elevation = 1; cell.behavior = MB.WATER; }
      else if (k === ',') flowerCell(map.ground, x, y);
      else if (k === ';') { tallGrassCell(map.ground, x, y); cell.behavior = MB.TALL_GRASS; }
      else grassCell(map.ground, x, y, plain);
      if ('TtUuRBrFSO#%&[]'.includes(k)) cell.solid = true;
      if (k === '^') cell.elevation = 4;
      if (k === 'H') { stairs(map.ground, x, y); cell.elevation = 0; }
      if (k === 'F') fence(map.objects, x, y);
      if (k === 'S') { sign(map.objects, x, y); cell.behavior = MB.SIGN; }
      if (k === 'O') rock(map.objects, x, y);
      if (k === 'L') { ledge(map.ground, x, y, at(x - 1, y) !== 'L', at(x + 1, y) !== 'L'); cell.solid = true; cell.behavior = MB.JUMP_SOUTH; }
      if (k === '#') cliffCell(map.ground, x, y, 'top');
      if (k === '%') cliffCell(map.ground, x, y, 'face');
      if (k === '&') cliffCell(map.ground, x, y, 'base');
      if (k === '[') cliffCell(map.ground, x, y, 'left');
      if (k === ']') cliffCell(map.ground, x, y, 'right');
      if (k === 'R' || k === 'B') {
        const bank = k === 'R' ? 3 : 4;
        house(map.objects, x * 16, (y + 4) * 16, 5, bank, 2);
        for (let i = 0; i < 5; i++) map.cells[(y - 1) * map.w + x + i]!.over = true;
        map.cells[(y + 3) * map.w + x + 2]!.behavior = MB.DOOR;
      }
    }
  });
  // árvores de norte para sul: as da frente tapam as de trás
  rows.forEach((row, y) => {
    for (let x = 0; x < map.w; x++) {
      if (row[x] === 'U') gardenTree(map.objects, map.ground, x * 16, (y + 2) * 16);
      else if (row[x] === 'T') tree(map.objects, x * 16, (y + 2) * 16, treeBank);
      else continue;
      for (const i of [0, 1]) {
        const above = map.cells[(y - 1) * map.w + x + i];
        if (above && !above.solid) above.over = true;
      }
    }
  });
}

/** Árvores de 2x2 a encher um retângulo de letras. */
function plant(rows: string[], x0: number, y0: number, nx: number, ny: number): void {
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    for (const [dx, dy, k] of [[0, 0, 'T'], [1, 0, 't'], [0, 1, 't'], [1, 1, 't']] as const) {
      const y = y0 + j * 2 + dy, x = x0 + i * 2 + dx;
      rows[y] = rows[y]!.slice(0, x) + k + rows[y]!.slice(x + 1);
    }
  }
}
function put(rows: string[], x: number, y: number, block: string[]): void {
  block.forEach((b, j) => (rows[y + j] = rows[y + j]!.slice(0, x) + b + rows[y + j]!.slice(x + b.length)));
}
const HOUSE = (k: string) => [`${k}rrrr`, 'rrrrr', 'rrrrr', 'rrrrr'];

const W = 40, H = 36;
const town = newMap('vila', W, H);
{
  const rows = Array.from({ length: H }, () => '.'.repeat(W));
  plant(rows, 0, 0, 2, 18);
  plant(rows, 36, 0, 2, 18);
  plant(rows, 4, 32, 16, 2);
  plant(rows, 4, 0, 6, 2);
  plant(rows, 22, 0, 7, 2);
  for (let y = 0; y < 30; y++) put(rows, 18, y, ['===']);
  put(rows, 7, 13, ['='.repeat(27)]);
  put(rows, 7, 14, ['='.repeat(27)]);
  put(rows, 8, 8, HOUSE('R'));
  put(rows, 10, 12, ['=']);
  put(rows, 25, 8, HOUSE('B'));
  put(rows, 27, 12, ['=']);
  put(rows, 14, 12, ['S']);
  put(rows, 5, 17, ['FFFFFFFF', 'F,,,,,,.', 'F,,,,,,.', 'F,,,,,,.', 'FFFFFFFF']);
  put(rows, 24, 18, ['.~~~~~~~..', '~~~~~~~~~.', '~~~~~~~~~~', '~~~~~~~~~~', '.~~~~~~~~.', '..~~~~~~..']);
  put(rows, 22, 27, [';;;;;;;;', ';;;;;;;;', ';;;;;;;;']);
  put(rows, 6, 24, ['LLLLLLLLL']);
  put(rows, 21, 24, ['Uu', 'uu']);
  put(rows, 34, 20, ['Uu', 'uu']);
  put(rows, 33, 16, ['O']);
  put(rows, 16, 22, ['O']);
  put(rows, 7, 28, ['OO']);
  plant(rows, 12, 27, 1, 1);
  plant(rows, 32, 26, 1, 1);
  plant(rows, 21, 5, 1, 1);
  plant(rows, 15, 6, 1, 1);
  draw(town, rows, 1);
}

const route = newMap('estrada', W, H);
{
  const rows = Array.from({ length: H }, () => '.'.repeat(W));
  plant(rows, 0, 0, 2, 18);
  plant(rows, 36, 0, 2, 18);
  plant(rows, 4, 0, 16, 2);
  plant(rows, 4, 32, 6, 2);
  plant(rows, 22, 32, 7, 2);
  for (let y = 16; y < H; y++) put(rows, 18, y, ['===']);
  for (let y = 4; y < 10; y++) put(rows, 7, y, ['[' + '^'.repeat(24) + ']']);
  put(rows, 7, 10, ['#'.repeat(26), '%'.repeat(26), '&'.repeat(26)]);
  put(rows, 18, 10, ['HHH', 'HHH', 'HHH']);
  put(rows, 18, 13, ['===', '===', '===']);
  put(rows, 6, 18, [';;;;;;;;;', ';;;;;;;;;', ';;;;;;;;;', ';;;;;;;;;']);
  put(rows, 24, 19, ['LLLLLLLL']);
  put(rows, 25, 25, ['O', '.', 'O']);
  plant(rows, 26, 14, 4, 1);
  plant(rows, 7, 25, 3, 1);
  plant(rows, 12, 7, 1, 1);
  plant(rows, 25, 7, 1, 1);
  draw(route, rows, 8);
}

const room = newMap('sala', 11, 9);
{
  const { ground: g, objects: o, cells } = room;
  const solid = (x: number, y: number, b = 0) => { const c = cells[y * 11 + x]!; c.solid = true; c.behavior = b; };
  for (let y = 0; y < 9; y++) for (let x = 0; x < 11; x++) {
    if (y < 2) {
      for (let j = 0; j < 16; j++) for (let i = 0; i < 16; i++) {
        const yy = y * 16 + j;
        g.set(x * 16 + i, yy, 7, yy < 2 || yy === 31 ? 1 : yy > 26 ? 7 : (i & 7) === 0 ? 6 : 5);
      }
      solid(x, y);
    } else {
      for (let j = 0; j < 16; j++) for (let i = 0; i < 16; i++) g.set(x * 16 + i, y * 16 + j, 7, (j & 7) === 7 ? 3 : (i + (j >> 3) * 6) % 16 === 0 ? 3 : (j & 7) === 0 ? 4 : 2);
    }
  }
  for (let y = 4 * 16; y < 7 * 16; y++) for (let x = 3 * 16; x < 8 * 16; x++) g.set(x, y, 7, x < 50 || x > 125 || y < 66 || y > 109 ? 9 : 8);
  const box = (x: number, y: number, w: number, h: number, front: number) => {
    for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
      const edge = i === 0 || i === w - 1 || j === 0 || j === h - 1 || j === h - front;
      o.set(x + i, y + j, 7, edge ? 1 : j < h - front ? 11 : 10);
    }
  };
  box(4 * 16 + 1, 4 * 16 + 4, 46, 26, 8);
  for (const x of [4, 5, 6]) solid(x, 5, 0), solid(x, 4, 0);
  box(16, 8, 30, 38, 28);
  for (let r = 0; r < 3; r++) for (let i = 0; i < 26; i++) for (let j = 0; j < 6; j++) o.set(18 + i, 21 + r * 8 + j, 7, j === 5 ? 1 : [8, 13, 15, 9, 14][(i * 7 + r) % 5]!);
  solid(1, 2); solid(2, 2);
  for (let j = 0; j < 26; j++) for (let i = 0; i < 16; i++) {
    const d = Math.hypot((i - 7.5) / 7.5, (j - 9) / 9);
    if (d < 1) o.set(9 * 16 + i, 2 * 16 - 10 + j, 7, d > 0.85 ? 14 : (i + j) % 5 === 0 ? 14 : 13);
    else if (j > 15 && i > 3 && i < 12) o.set(9 * 16 + i, 2 * 16 - 10 + j, 7, i === 4 || i === 11 || j === 25 ? 1 : 9);
  }
  solid(9, 2);
  cells[8 * 11 + 5]!.behavior = MB.EXIT;
  for (let x = 0; x < 11; x++) if (x !== 5) solid(x, 8);
  for (let j = 0; j < 16; j++) for (let i = 0; i < 16; i++) g.set(5 * 16 + i, 8 * 16 + j, 7, j > 12 ? 1 : 9);
}

/**
 * A oficina: um exemplar de cada feitio de móvel, desenhado como estes jogos
 * desenham (a 45 graus: H píxeis de altura são H linhas para norte).
 */
const LAB_W = 15, LAB_H = 14;
const lab = newMap('oficina', LAB_W, LAB_H);
{
  const { ground: g, objects: o, cells } = lab;
  const B = 9;
  const solid = (x: number, y: number, w = 1, h = 1, b = 0) => {
    for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) { const c = cells[(y + j) * LAB_W + x + i]!; c.solid = true; c.behavior = b; }
  };
  for (let y = 0; y < LAB_H * 16; y++) for (let x = 0; x < LAB_W * 16; x++) {
    // três filas de parede, com os móveis desenhados dentro dela e uma faixa de chão à sombra no fim
    if (y < 48) g.set(x, y, B, y < 2 || y === 43 ? 1 : y < 8 ? 3 : y === 8 ? 4 : y > 43 ? (y > 46 ? 3 : 4) : y > 36 ? 13 : 2);
    else g.set(x, y, B, (x + (y >> 3) * 5) % 16 === 0 && (y & 7) < 6 ? 4 : (y & 7) === 7 ? 3 : 2);
  }
  solid(0, 0, LAB_W, 3);
  /** Em que camada se desenha: os jogos põem os móveis da parede ora numa, ora noutra. */
  let on = o;
  const rect = (x: number, y: number, w: number, h: number, c: number) => on.rect(x, y, w, h, B, c);
  /** Caixa: contorno, tampo e frente de `front` linhas. */
  const crate = (x: number, y: number, w: number, h: number, front: number, top: number, face: number) => {
    rect(x, y, w, h, 1);
    rect(x + 1, y + 1, w - 2, h - front - 1, top);
    rect(x + 1, y + h - front + 1, w - 2, front - 2, face);
  };
  const books = (x: number, y: number, w: number, seed: number) => {
    rect(x, y, w, 7, 5);
    for (let i = 0; i + 1 < w; i += 3) rect(x + i, y + 1 + ((i + seed) % 4 === 0 ? 1 : 0), 2, 6 - ((i + seed) % 4 === 0 ? 1 : 0), [8, 10, 12, 6, 9, 11][(i / 3 + seed) % 6]!);
  };
  const shelf = (x: number, y: number, w: number, h: number, front: number) => {
    crate(x, y, w, h, front, 2, 4);
    rect(x + 1, y + 1, 2, h - 2, 3);
    rect(x + w - 3, y + 1, 2, h - 2, 3);
    books(x + 3, y + h - front + 2, w - 6, x);
    books(x + 3, y + h - front + 11, w - 6, x + 1);
  };
  // encostados à parede: tudo o que passa por cima dela é altura
  crate(1, 12, 15, 34, 20, 3, 5);
  for (let i = 0; i < 4; i++) rect(4 + i * 3, 30, 2, 2, [8, 12, 6, 10][i]!), rect(4, 36 + i * 2, 9 - i, 1, 11);
  crate(17, 22, 14, 24, 13, 2, 4);
  rect(20, 36, 8, 4, 7);
  rect(20, 42, 2, 2, 8), rect(24, 42, 2, 2, 12);
  crate(32, 28, 46, 18, 8, 12, 13);
  crate(36, 13, 17, 24, 20, 3, 4);
  rect(39, 20, 11, 9, 1), rect(40, 21, 9, 7, 10), rect(41, 22, 3, 2, 11);
  on = g;
  shelf(176, 7, 32, 39, 25);
  shelf(208, 7, 31, 39, 25);
  on = o;
  solid(11, 2, 4, 1, MB.SHELF);
  // quadro e janela, pintados na própria parede
  rect(104, 10, 18, 14, 1), rect(105, 11, 16, 12, 2), rect(108, 14, 10, 1, 4), rect(108, 17, 8, 1, 4), rect(108, 20, 10, 1, 4);
  rect(136, 9, 20, 15, 1), rect(137, 10, 18, 13, 11), rect(146, 10, 1, 13, 1), rect(139, 12, 4, 3, 2);
  // mesa baixa com pernas; em cima há três coisas que são personagens do jogo
  rect(145, 70, 46, 21, 1), rect(146, 71, 44, 19, 2), rect(148, 73, 40, 12, 6), rect(148, 73, 40, 1, 7);
  rect(146, 89, 44, 1, 4), rect(147, 91, 4, 3, 1), rect(185, 91, 4, 3, 1);
  solid(9, 5, 3, 1);
  // máquina redonda
  for (let j = 0; j < 30; j++) for (let i = 0; i < 46; i++) {
    const at = (cy: number, rx: number, ry: number) => Math.hypot((i - 22.5) / rx, (j - cy) / ry);
    const c = at(9, 11, 5) < 1 ? (i < 20 && j < 8 ? 9 : 8) : at(10, 15, 7) < 1 ? 2 : at(11, 19, 9) < 1 ? 11 : at(12, 23, 12) < 1 ? (at(12, 21.5, 10.8) < 1 ? 3 : 1) : 0;
    const low = at(20, 23, 10) < 1 && j > 12 ? (at(20, 21.5, 8.8) < 1 ? (j > 22 && i > 16 && i < 30 ? 5 : 4) : 1) : 0;
    if (c || low) o.set(17 + i, 65 + j, B, c || low);
  }
  solid(1, 4, 3, 2);
  // caixote
  crate(0, 58, 16, 21, 13, 11, 10);
  rect(2, 60, 12, 2, 2), rect(2, 69, 12, 3, 8), rect(2, 73, 12, 1, 12);
  solid(0, 4);
  // estantes a meio da sala, com uma ponta de cada lado do corredor
  for (const x of [0, 160]) {
    shelf(x, 113, 32, 30, 19);
    shelf(x + 32, 113, 32, 30, 19);
    shelf(x + 64, 113, 16, 30, 19);
    solid(x / 16, 8, 5, 1, MB.SHELF);
  }
  // balcão em L
  rect(160, 154, 48, 22, 1), rect(160, 154, 16, 38, 1);
  rect(161, 155, 46, 10, 12), rect(161, 155, 14, 26, 12);
  rect(176, 166, 31, 9, 13), rect(161, 182, 14, 9, 13);
  solid(10, 10, 3, 1, MB.COUNTER);
  solid(10, 11, 1, 1, MB.COUNTER);
  // televisão
  crate(48, 152, 16, 22, 17, 4, 5);
  rect(50, 159, 9, 9, 1), rect(51, 160, 7, 7, 11), rect(60, 160, 2, 2, 8), rect(60, 164, 2, 2, 12), rect(51, 171, 10, 1, 4);
  solid(3, 10, 1, 1, MB.SCREEN);
  // cama
  crate(80, 158, 16, 32, 8, 10, 13);
  rect(82, 160, 12, 8, 2), rect(81, 170, 14, 2, 11);
  solid(5, 10, 1, 2);
  // caixote do lixo
  for (let j = 0; j < 14; j++) for (let i = 0; i < 12; i++) {
    const rim = Math.hypot((i - 5.5) / 6, (j - 3) / 3) < 1;
    if (rim || (j > 2 && i > Math.floor(j / 7) && i < 11 - Math.floor(j / 7))) o.set(8 * 16 + 2 + i, 2 * 16 + 1 + j, B, rim ? (Math.hypot((i - 5.5) / 4.5, (j - 3) / 1.8) < 1 ? 1 : 4) : i < 4 ? 3 : 5);
  }
  solid(8, 2, 1, 1, MB.BIN);
  // plantas: a copa passa por cima da célula a norte do vaso
  for (const x of [0, 224]) {
    for (let j = 0; j < 30; j++) for (let i = 0; i < 16; i++) {
      const leaf = [[8, 6, 5], [4, 11, 4.5], [12, 11, 4.5], [8, 15, 6]].some(([cx, cy, r]) => Math.hypot(i - cx! + 0.5, (j - cy!) * 0.9) < r!);
      if (leaf && (i * 3 + j * 5) % 17 !== 0) o.set(x + i, 178 + j, B, (i + j * 2) % 7 < 2 ? 7 : (i * 2 + j) % 5 < 2 ? 15 : 14);
      else if (j > 18 && i > 3 && i < 12) o.set(x + i, 178 + j, B, i === 4 || i === 11 || j === 29 ? 1 : j < 22 ? 9 : 8);
    }
    solid(x / 16, 12);
  }
  for (let x = 0; x < LAB_W; x++) if (x !== 7) solid(x, 13);
  cells[13 * LAB_W + 7]!.behavior = MB.EXIT;
  for (let j = 0; j < 16; j++) for (let i = 0; i < 16; i++) g.set(7 * 16 + i, 13 * 16 + j, B, j > 12 ? 1 : 9);
  // o que está desenhado sobre chão livre passa por cima de quem anda
  cells.forEach((c, n) => {
    const x = (n % LAB_W) * 16, y = Math.floor(n / LAB_W) * 16;
    for (let j = 0; j < 16 && !c.over; j++) for (let i = 0; i < 16; i++) if (o.get(x + i, y + j)) { c.over = !c.solid; break; }
  });
}

/**
 * Os escritórios: divisórias com as cores do chão, que é como estes jogos fazem
 * gabinetes e labirintos, e uma sala que não chega ao limite do mapa. Não se
 * chega lá a pé: abre-se pela verificação dos mapas.
 */
const OFFICE_W = 24, OFFICE_H = 21;
const office = newMap('escritorios', OFFICE_W, OFFICE_H);
{
  const { ground: g, objects: o, cells } = office;
  const B = 9;
  const at = (x: number, y: number) => cells[y * OFFICE_W + x]!;
  const solid = (x: number, y: number, w = 1, h = 1) => { for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) at(x + i, y + j).solid = true; };
  const [X0, Y0, X1, Y1] = [2, 2, 22, 19];
  for (let y = 0; y < OFFICE_H * 16; y++) for (let x = 0; x < OFFICE_W * 16; x++) {
    const j = y - Y0 * 16;
    if (x < X0 * 16 || x >= X1 * 16 || j < 0 || y >= Y1 * 16) g.set(x, y, B, 5); // fora da sala: uma cor só
    else if (j < 48) g.set(x, y, B, j === 0 || j === 7 || j === 47 ? 1 : j < 7 ? 3 : j > 43 ? 13 : 2); // as mesmas peças das divisórias
    else g.set(x, y, B, x % 16 === 0 || y % 16 === 0 ? 4 : (x + y) % 16 === 5 ? 3 : 2);
  }
  for (let y = 0; y < OFFICE_H; y++) for (let x = 0; x < OFFICE_W; x++) if (x < X0 || x >= X1 || y < Y0 + 3 || y >= Y1) solid(x, y);
  /** Divisória para o lado: 8 linhas de cimo, sobre a célula de trás, e 21 de frente da cor do chão. */
  const across = (x: number, y: number, w: number) => {
    const base = (y + 1) * 16;
    o.rect(x * 16, base - 29, w * 16, 13, B, 2);
    o.rect(x * 16, base - 29, w * 16, 1, B, 1), o.rect(x * 16, base - 28, w * 16, 6, B, 3), o.rect(x * 16, base - 22, w * 16, 1, B, 1);
    g.rect(x * 16, base - 16, w * 16, 16, B, 2);
    g.rect(x * 16, base - 4, w * 16, 3, B, 13), g.rect(x * 16, base - 1, w * 16, 1, B, 1);
    solid(x, y, w);
  };
  /** Divisória para norte: a mesma grossura, vista de topo. */
  const down = (x: number, y: number, h: number) => {
    o.rect(x * 16, y * 16, 8, h * 16, B, 3);
    o.rect(x * 16, y * 16, 1, h * 16, B, 1), o.rect(x * 16 + 7, y * 16, 1, h * 16, B, 1);
    solid(x, y, 1, h);
  };
  across(2, 10, 5), across(9, 10, 6), across(17, 10, 5);
  down(8, 2, 8), down(15, 2, 8);
  across(5, 15, 4), down(9, 13, 3);
  across(14, 14, 3), across(17, 17, 4), down(17, 14, 3);
  // uma secretária em cada gabinete
  for (const [x, y] of [[4, 7], [11, 7], [18, 7]] as const) {
    o.rect(x * 16 - 1, y * 16 - 3, 34, 19, B, 1), o.rect(x * 16, y * 16 - 2, 32, 9, B, 12), o.rect(x * 16, y * 16 + 8, 32, 7, B, 13);
    solid(x, y, 2);
  }
  cells.forEach((c, n) => {
    const x = (n % OFFICE_W) * 16, y = Math.floor(n / OFFICE_W) * 16;
    for (let j = 0; j < 16 && !c.over; j++) for (let i = 0; i < 16; i++) if (o.get(x + i, y + j)) { c.over = !c.solid; break; }
  });
}

// ---------------------------------------------------------------- metatiles

class Tileset {
  tiles: Uint8Array[] = [];
  private index = new Map<string, number>();
  metatiles: number[][] = [];
  attributes: number[] = [];
  constructor(readonly base: number, readonly metaBase: number) {}
  add(px: Uint8Array): { tile: number; flip: number } {
    for (const flip of [0, 1, 2, 3]) {
      const key = flipped(px, flip).join();
      const found = this.index.get(key);
      if (found !== undefined) return { tile: found, flip };
    }
    this.index.set(px.join(), this.tiles.length + this.base);
    this.tiles.push(px);
    return { tile: this.tiles.length - 1 + this.base, flip: 0 };
  }
}
function flipped(px: Uint8Array, flip: number): Uint8Array {
  return px.map((_, i) => px[(flip & 2 ? 7 - (i >> 3) : i >> 3) * 8 + (flip & 1 ? 7 - (i & 7) : i & 7)]!);
}

const primary = new Tileset(0, 0);
primary.add(new Uint8Array(64));
const secondaryTown = new Tileset(PRIMARY, PRIMARY);
const secondaryRoute = new Tileset(PRIMARY, PRIMARY);
const secondaryRoom = new Tileset(PRIMARY, PRIMARY);
const secondaryLab = new Tileset(PRIMARY, PRIMARY);
const secondaryOffice = new Tileset(PRIMARY, PRIMARY);

/** Entrada de tilemap do quadrante (qx, qy) de uma célula. */
function entryOf(c: Canvas, x0: number, y0: number, secondary: Tileset): { entry: number; second: boolean } {
  const px = new Uint8Array(64);
  let bank = -1;
  for (let j = 0; j < 8; j++) for (let i = 0; i < 8; i++) {
    const v = c.get(x0 + i, y0 + j);
    if (v === 0) continue;
    if (bank < 0) bank = v >> 4;
    if (bank !== v >> 4) throw new Error(`dois bancos no mesmo tile em ${x0 >> 4},${y0 >> 4}: ${bank} e ${v >> 4}`);
    px[j * 8 + i] = v & 15;
  }
  if (bank < 0) return { entry: 0, second: false };
  const set = bank >= NUM_PRIMARY_PALS ? secondary : primary;
  const { tile, flip } = set.add(px);
  return { entry: tile | (flip << 10) | (bank << 12), second: set === secondary };
}

/** Corta um mapa em metatiles e devolve a grelha: id | colisão << 10 | elevação << 12. */
function slice(map: MapDef, secondary: Tileset): number[] {
  const known = new Map<string, number>();
  for (const [set, base] of [[primary, 0], [secondary, PRIMARY]] as const) set.metatiles.forEach((m, i) => known.set(`${m.join()}/${set.attributes[i]}`, base + i));
  return map.cells.map((cell, n) => {
    const x = (n % map.w) * 16;
    const y = Math.floor(n / map.w) * 16;
    const parts = [map.ground, map.objects].flatMap((c) => [[0, 0], [8, 0], [0, 8], [8, 8]].map(([dx, dy]) => entryOf(c, x + dx!, y + dy!, secondary)));
    const entries = parts.map((p) => p.entry);
    const hasTop = entries.slice(4).some((e) => e !== 0);
    // 0: por cima das personagens; 1: tudo por baixo delas
    const layer = hasTop && cell.over && !cell.solid ? 0 : 1;
    const attribute = VARIANT === 'F' ? (cell.behavior | (layer << 29)) >>> 0 : cell.behavior | (layer << 12);
    const key = `${entries.join()}/${attribute}`;
    let id = known.get(key);
    if (id === undefined) {
      const second = parts.some((p) => p.second);
      const set = second ? secondary : primary;
      id = set.metatiles.length + (second ? PRIMARY : 0);
      set.metatiles.push(entries);
      set.attributes.push(attribute);
      known.set(key, id);
    }
    return id | (cell.solid ? 1 << 10 : 0) | (cell.elevation << 12);
  });
}

const gridTown = slice(town, secondaryTown);
const gridRoute = slice(route, secondaryRoute);
const gridRoom = slice(room, secondaryRoom);
const gridLab = slice(lab, secondaryLab);
const gridOffice = slice(office, secondaryOffice);
// moldura do mapa: um bloco de 2x2 com a árvore do interior da floresta
const borderTown = [gridTown[2 * W + 0]!, gridTown[2 * W + 1]!, gridTown[3 * W + 0]!, gridTown[3 * W + 1]!];
// fora da sala não há nada: um metatile vazio, sólido
const nothing = primary.metatiles.push(new Array(8).fill(0)) - 1;
primary.attributes.push(VARIANT === 'F' ? (1 << 29) >>> 0 : 1 << 12);
const borderRoom = [nothing, nothing, nothing, nothing].map((id) => id | 0xc00);
const borderRoute = [gridRoute[2 * W + 0]!, gridRoute[2 * W + 1]!, gridRoute[3 * W + 0]!, gridRoute[3 * W + 1]!];

// ------------------------------------------------------------------- portas

/**
 * Animação das portas das casas: meia aberta e aberta. Os jogos escrevem-na nos
 * últimos tiles da memória e só no ecrã, sem tocar no mapa: uma célula de alto
 * na disposição F, duas nas outras.
 */
const DOOR_ROWS = VARIANT === 'F' ? 1 : 2;
const doorTiles: Uint8Array[] = [];
{
  const row = town.cells.findIndex((c) => c.behavior === MB.DOOR);
  const x0 = (row % W) * 16;
  const y1 = (Math.floor(row / W) + 1) * 16;
  for (const leaf of [6, 2]) {
    const px = (x: number, y: number) => {
      const i = x - 2;
      const j = y1 - 1 - y; // linhas a contar do chão
      const inside = i > 0 && i < 11 && j < 19;
      if (!inside) return town.objects.get(x0 + x, y) & 15;
      if (i <= leaf) return i === leaf ? 1 : 12; // a folha, encostada a oeste
      return j < 3 ? 12 : 1; // lá dentro está escuro; no chão vê-se a soleira
    };
    for (let ty = DOOR_ROWS * 2; ty > 0; ty--) for (const tx of [0, 8]) doorTiles.push(new Uint8Array(64).map((_, k) => px(tx + (k & 7), y1 - ty * 8 + (k >> 3))));
  }
}

// -------------------------------------------------------------- personagens

const FRONT = [
  '......oooo......', '....oohhhhoo....', '...ohhhhhhhho...', '..ohhhhhhhhhho..', '..ohhhhhhhhhho..', '..ohhsssssshho..', '..ohsossssosho..', '..ohsossssosho..',
  '...osssssssso...', '....osssssso....', '...oorrrrrroo...', '..osrrrrrrrrso..', '..osrrrrrrrrso..', '..osrrrrrrrrso..', '...oorrrrrroo...', '....obbbbbbo....', '....obbbbbbo....', '....obboobbo....', '....owwoowwo....', '.....oo..oo.....',
];
const BACK = FRONT.map((r, i) => (i >= 5 && i <= 7 ? '..ohhhhhhhhhho..' : i === 8 ? '...ohhhhhhho....' : i === 9 ? '....ohhhhhho....' : r));
const SIDE = [
  '......oooo......', '....oohhhhoo....', '...ohhhhhhhho...', '...ohhhhhhhhho..', '...osshhhhhhho..', '...ossshhhhhho..', '...osossshhhho..', '...ososssshhho..',
  '...ossssssshoo..', '....ossssssoo...', '....orrrrrro....', '...orrrssrro....', '...orrrssrro....', '...orrrssrro....', '....orrrrro.....', '....obbbbbo.....', '....obbbbbo.....', '....obbbbbo.....', '...owwwwwwo.....', '....oooooo......',
];
const step = (rows: string[], legs: string[]) => [...rows.slice(0, 16), ...legs];
const FRAMES = [
  FRONT, step(FRONT, ['....obbbbbbo....', '....obbo.obo....', '....owwo.oo.....', '.....oo.........']), step(FRONT, ['....obbbbbbo....', '....obo.obbo....', '.....oo.owwo....', '.........oo.....']),
  BACK, step(BACK, ['....obbbbbbo....', '....obbo.obo....', '....owwo.oo.....', '.....oo.........']), step(BACK, ['....obbbbbbo....', '....obo.obbo....', '.....oo.owwo....', '.........oo.....']),
  SIDE, step(SIDE, ['....obbbbbo.....', '...obbbobbbo....', '..owwoo.owwo....', '...oo....oo.....']), step(SIDE, ['....obbbbbo.....', '....obbbbo......', '....owwwwo......', '.....oooo.......']),
];
const PERSON: Record<string, number> = { '.': 0, o: 1, h: 2, s: 3, r: 4, b: 5, w: 6 };
const objTiles: Uint8Array[] = [];
function cut(w: number, h: number, get: (x: number, y: number) => number): number {
  const first = objTiles.length;
  for (let ty = 0; ty < h; ty += 8) for (let tx = 0; tx < w; tx += 8) objTiles.push(new Uint8Array(64).map((_, i) => get(tx + (i & 7), ty + (i >> 3))));
  return first;
}
for (const rows of FRAMES) cut(16, 32, (x, y) => PERSON[rows[y - 11]?.[x] ?? '.'] ?? 0);
const OBJ_CHEST = cut(16, 16, (x, y) => {
  if (x < 2 || x > 13 || y < 4 || y > 14) return 0;
  return x === 2 || x === 13 || y === 4 || y === 14 || y === 9 ? 1 : (x === 7 || x === 8) && y > 7 && y < 12 ? 3 : y < 9 ? 4 : 2;
});
const OBJ_BALL = cut(16, 16, (x, y) => {
  const d = Math.hypot(x - 7.5, y - 8.5);
  return d > 5 ? 0 : d > 4 ? 1 : y < 9 ? (x < 7 && y < 7 ? 3 : 2) : 5;
});
/** Tartaruga que leva a personagem pela água: de frente, de costas e de lado (a olhar para oeste). */
const turtle = (view: 'front' | 'back' | 'side') => (x: number, y: number): number => {
  const shell = Math.hypot((x - 15.5) / 12.5, (y - 15) / 10);
  if (shell <= 1) {
    if (shell > 0.9) return 1;
    const ring = Math.hypot((x - 15.5) / 12.5, (y - 13) / 10);
    if (Math.abs(ring - 0.55) < 0.06) return 2;
    return ring < 0.55 ? (x + y < 26 ? 5 : 4) : (Math.floor((Math.atan2(y - 13, x - 15.5) + Math.PI) * 1.6) & 1 ? 3 : 4);
  }
  const [hx, hy] = view === 'front' ? [15.5, 25] : view === 'back' ? [15.5, 5] : [4.5, 17];
  const head = Math.hypot((x - hx) / 4.6, (y - hy) / 4.2);
  if (head <= 1) return head > 0.78 ? 1 : view !== 'back' && y === Math.round(hy) && (view === 'side' ? x === hx - 1.5 : Math.abs(x - hx) === 1.5) ? 1 : y < hy - 1 ? 7 : 6;
  for (const [px, py] of [[5, 9], [26, 9], [6, 23], [25, 23]] as const) {
    const paw = Math.hypot((x - px) / 4.4, (y - py) / 2.8);
    if (paw <= 1) return paw > 0.72 ? 1 : 6;
  }
  return 0;
};
const OBJ_MOUNT = (['front', 'back', 'side'] as const).map((view) => cut(32, 32, turtle(view)))[0]!;
const OBJ_PALS = [
  ['#000000', '#241c22', '#d94b3e', '#f3c7a0', '#3f6fc0', '#3a4258', '#f2ebda'],
  ['#000000', '#241c22', '#7a4a9c', '#f3c7a0', '#e8e2f1', '#6a8a4a', '#8b5b35'],
  ['#000000', '#241c22', '#a9a9b5', '#e9b890', '#5a8f5f', '#6a4b38', '#2b2633'],
  ['#000000', '#3a2412', '#a8763e', '#f8d34c', '#c98f4e'],
  ['#000000', '#241c22', '#7a4a9c', '#c9a6e8', '#ffffff', '#f2c84a'],
  ['#000000', '#3b2a1c', '#7c5a2e', '#b98a45', '#d3a75c', '#efcf86', '#7fb35a', '#a9d67c'],
];

// ------------------------------------------------------------------- letras

const FONT: Uint8Array[] = [new Uint8Array(64)];
const GLYPH = new Map<string, number>();
for (const [ch, rows] of [...Object.entries(G), ...Object.entries(ACCENTED)]) {
  const top = rows.length === 8 ? 0 : 1;
  GLYPH.set(ch, FONT.length);
  FONT.push(new Uint8Array(64).map((_, i) => (rows[(i >> 3) - top]?.[(i & 7) - 1] === '#' ? 1 : 2)));
}
const FRAME_TILE = FONT.push(new Uint8Array(64).map((_, i) => ((i >> 3) < 6 && (i >> 3) > 3 ? 3 : 2))) - 1;
const text = (s: string) => [...s].map((ch) => GLYPH.get(ch) ?? (() => { throw new Error(`sem glifo: ${ch}`); })());

// -------------------------------------------------------------------- saída

const pack = (t: Uint8Array): number[] => Array.from({ length: 32 }, (_, i) => t[i * 2]! | (t[i * 2 + 1]! << 4));

/** Compressão LZ77 no formato que a BIOS deste sistema descomprime. */
function lz77(data: number[]): number[] {
  const res = [0x10, data.length & 255, (data.length >> 8) & 255, data.length >> 16];
  let at = 0;
  while (at < data.length) {
    let flags = 0;
    const chunk: number[] = [];
    for (let bit = 0; bit < 8 && at < data.length; bit++) {
      let best = 0, from = 0;
      for (let back = 2; back <= Math.min(at, 4096); back++) {
        let n = 0;
        while (n < 18 && at + n < data.length && data[at + n - back] === data[at + n]) n++;
        if (n > best) { best = n; from = back; }
      }
      if (best >= 3) {
        flags |= 0x80 >> bit;
        chunk.push(((best - 3) << 4) | ((from - 1) >> 8), (from - 1) & 255);
        at += best;
      } else chunk.push(data[at++]!);
    }
    res.push(flags, ...chunk);
  }
  while (res.length % 4) res.push(0);
  return res;
}

let c = '/* Gerado por homebrew/vila/gen.ts. Gráficos originais, licença MIT. */\n#include "vila.h"\n';
const arr = (type: string, name: string, values: number[], align = 4) =>
  (c += `const ${type} ${name}[] __attribute__((aligned(${align}))) = {${values.map((v, i) => (i % 24 ? '' : '\n') + v).join(',')}\n};\n`);
const words = (b: number[]) => Array.from({ length: b.length / 4 }, (_, i) => (b[i * 4]! | (b[i * 4 + 1]! << 8) | (b[i * 4 + 2]! << 16) | (b[i * 4 + 3]! << 24)) >>> 0);
const pal16 = (p: string[] | undefined) => Array.from({ length: 16 }, (_, i) => (p?.[i] ? rgb15(p[i]!) : 0));
const pals = Array.from({ length: 16 }, (_, i) => pal16(PALS[i])).flat();

const sets: [string, Tileset, boolean][] = [['Primary', primary, true], ['Town', secondaryTown, false], ['Route', secondaryRoute, true], ['Room', secondaryRoom, false], ['Lab', secondaryLab, false], ['Office', secondaryOffice, false]];
for (const [name, set, compressed] of sets) {
  if (set.metatiles.length === 0) { set.metatiles.push(new Array(8).fill(0)); set.attributes.push(0); }
  if (set.tiles.length === 0) set.tiles.push(new Uint8Array(64));
  const limit = set === primary ? PRIMARY : 1024 - PRIMARY;
  if (set.tiles.length > limit || set.metatiles.length > limit) throw new Error(`${name}: demasiados tiles (${set.tiles.length}) ou metatiles (${set.metatiles.length})`);
  const raw = set.tiles.flatMap(pack);
  arr('u32', `Tiles${name}`, words(compressed ? lz77(raw) : raw));
  arr('u16', `Metatiles${name}`, set.metatiles.flat());
  arr(VARIANT === 'F' ? 'u32' : 'u16', `Attributes${name}`, set.attributes);
  c += `const struct Tileset Tileset${name} = {${compressed ? 1 : 0}, ${set === primary ? 0 : 1}, Tiles${name}, (const u16 (*)[16]) Palettes, Metatiles${name}, ${VARIANT === 'F' ? `0, Attributes${name}` : `Attributes${name}, 0`}};\n`;
  c += `const u32 TileBytes${name} = ${raw.length};\n`;
}
c = c.replace('#include "vila.h"\n', `#include "vila.h"\nconst u16 Palettes[] = {${pals.join(',')}};\n`);
for (const [name, grid, map, border, set] of [['Town', gridTown, town, borderTown, 'Town'], ['Route', gridRoute, route, borderRoute, 'Route'], ['Room', gridRoom, room, borderRoom, 'Room'], ['Lab', gridLab, lab, borderRoom, 'Lab'], ['Office', gridOffice, office, borderRoom, 'Office']] as const) {
  arr('u16', `Grid${name}`, grid);
  arr('u16', `Border${name}`, [...border]);
  c += `const struct MapLayout Layout${name} = {${map.w}, ${map.h}, Border${name}, Grid${name}, &TilesetPrimary, &Tileset${set}, 2, 2};\n`;
}
arr('u32', 'DoorTiles', words(doorTiles.flatMap(pack)));
arr('u32', 'ObjTiles', words(objTiles.flatMap(pack)));
c += `const u32 ObjTileBytes = ${objTiles.length * 32};\n`;
arr('u16', 'ObjPalettes', OBJ_PALS.flatMap(pal16));
arr('u32', 'FontTiles', words(FONT.flatMap(pack)));
c += `const u32 FontTileBytes = ${FONT.length * 32};\n`;
arr('u16', 'FontPalette', pal16(['#000000', '#f2ebda', '#1b2b33', '#f4c84a']));
const LINES: Record<string, string[]> = {
  Sign: ['VILA DO RELEVO', 'A ESTRADA FICA A NORTE.'],
  Friend: ['OLÁ! ISTO TUDO É FEITO', 'DE MAPAS, NÃO DE IMAGENS.'],
  Elder: ['AS ÁRVORES DAQUI SÃO', 'CUBOS. REPARA BEM.'],
  Chest: ['ESTÁ FECHADA.', ''],
  Room: ['TANTOS LIVROS!', ''],
  Lab: ['CADA MÓVEL TEM FRENTE,', 'TAMPO E LADOS.'],
  Ball: ['ESTÁ POUSADA NA MESA.', ''],
  Help: ['RELEVO VILA', '', 'SETAS: ANDAR', 'B: CORRER', 'A: FALAR E LER', 'SELECT: ESTA AJUDA', '', 'A ESTRADA FICA A NORTE.', 'NAS CASAS ENTRA-SE', 'PELA PORTA. JUNTO AO LAGO', 'O A CHAMA A TARTARUGA.', ''],
};
for (const [name, lines] of Object.entries(LINES)) arr('u8', `Text${name}`, lines.flatMap((l) => [...text(l.padEnd(26, ' ').slice(0, 26))]));
writeFileSync(join(out, 'assets.c'), c);
writeFileSync(join(out, 'assets.h'), `/* Gerado por homebrew/vila/gen.ts */\n#define NUM_PRIMARY ${PRIMARY}\n#define NUM_PRIMARY_PALS ${NUM_PRIMARY_PALS}\n#define MB_WATER ${MB.WATER}\n#define GLYPH_SPACE ${GLYPH.get(' ')}\n#define TILE_FRAME ${FRAME_TILE}\n#define OBJ_CHEST ${OBJ_CHEST}\n#define OBJ_BALL ${OBJ_BALL}\n#define OBJ_MOUNT ${OBJ_MOUNT}\n#define DOOR_ROWS ${DOOR_ROWS}\n`);

// imagem de conferência (não vai para o repositório)
function png(path: string, map: MapDef): void {
  const w = map.w * 16, h = map.h * 16;
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const v = map.objects.get(x, y) || map.ground.get(x, y);
    const n = parseInt((PALS[v >> 4]![v & 15] ?? '#ff00ff').slice(1), 16);
    raw.writeUIntBE(n, y * (w * 3 + 1) + 1 + x * 3, 3);
  }
  const crc = (b: Buffer) => { let k = 0xffffffff; for (const v of b) { k ^= v; for (let i = 0; i < 8; i++) k = k & 1 ? (k >>> 1) ^ 0xedb88320 : k >>> 1; } return (k ^ 0xffffffff) >>> 0; };
  const chunk = (type: string, data: Buffer) => { const b = Buffer.concat([Buffer.from(type), data]); const l = Buffer.alloc(4); l.writeUInt32BE(data.length); const k = Buffer.alloc(4); k.writeUInt32BE(crc(b)); return Buffer.concat([l, b, k]); };
  const head = Buffer.alloc(13); head.writeUInt32BE(w, 0); head.writeUInt32BE(h, 4); head[8] = 8; head[9] = 2;
  writeFileSync(path, Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]));
}
for (const m of [town, route, room, lab, office]) png(join(out, `preview-${m.name}.png`), m);
console.log(sets.map(([n, s]) => `${n}: ${s.tiles.length} tiles, ${s.metatiles.length} metatiles`).join('; '));
