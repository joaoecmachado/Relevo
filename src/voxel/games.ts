/**
 * Onde cada jogo que a vista em voxels conhece guarda o mapa, a câmara e as
 * personagens. São só endereços e formatos: factos sobre a memória, sem
 * código nem gráficos. Os jogos identificam-se pelo código de cartucho.
 */

/** F, E e S: as três disposições de dados. S é a mais antiga, F a que tem mais tiles primários. */
export type Family = 'F' | 'E' | 'S';

export interface GameLayout {
  code: string;
  revision: number;
  family: Family;
  /** Rotina de ecrã que está ativa enquanto se anda pelo mundo. */
  overworld: number;
  /** Tabela de grupos de mapas, na ROM. */
  mapGroups: number;
  mapHeader: number;
  backupLayout: number;
  objectEvents: number;
  mainState: number;
  /** Posição e mapa atual: endereço direto, ou o de um ponteiro. */
  save: number;
  saveIsPointer: boolean;
  sprites: number;
  coordOffsetX: number;
  coordOffsetY: number;
  cameraOffset: number;
  cameraPan: number;
  paletteUnfaded: number;
  paletteFaded: number;
  weather: number;
  /** Raio de luz, em píxeis, para cada nível de escuridão das grutas; o nível 0 é às claras. */
  darkness: readonly number[];
  primaryTiles: number;
  primaryMetatiles: number;
  primaryPalettes: number;
}

type Common = Omit<GameLayout, 'code' | 'revision' | 'overworld' | 'mapGroups'>;

const F: Common = {
  family: 'F',
  mapHeader: 0x02036dfc,
  backupLayout: 0x03005040,
  objectEvents: 0x02036e38,
  mainState: 0x030030f0,
  save: 0x03005008,
  saveIsPointer: true,
  sprites: 0x0202063c,
  coordOffsetX: 0x02021bc8,
  coordOffsetY: 0x02021bca,
  cameraOffset: 0x03000e90,
  cameraPan: 0x03000e98,
  paletteUnfaded: 0x020371f8,
  paletteFaded: 0x020375f8,
  weather: 0x02037f34,
  darkness: [0, 72, 56, 40, 24],
  primaryTiles: 640,
  primaryMetatiles: 640,
  primaryPalettes: 7,
};
const E: Common = {
  family: 'E',
  mapHeader: 0x02037318,
  backupLayout: 0x03005dc0,
  objectEvents: 0x02037350,
  mainState: 0x030022c0,
  save: 0x03005d8c,
  saveIsPointer: true,
  sprites: 0x02020630,
  coordOffsetX: 0x02021bbc,
  coordOffsetY: 0x02021bbe,
  cameraOffset: 0x03000e20,
  cameraPan: 0x03000e28,
  paletteUnfaded: 0x02037714,
  paletteFaded: 0x02037b14,
  weather: 0x02038454,
  darkness: [0, 72, 64, 56, 48, 40, 32, 24, 8],
  primaryTiles: 512,
  primaryMetatiles: 512,
  primaryPalettes: 6,
};
const S: Common = {
  family: 'S',
  mapHeader: 0x0202e828,
  backupLayout: 0x03004870,
  objectEvents: 0x030048a0,
  mainState: 0x03001770,
  save: 0x02025734,
  saveIsPointer: false,
  sprites: 0x02020004,
  coordOffsetX: 0x030024d0,
  coordOffsetY: 0x030027e0,
  cameraOffset: 0x03000590,
  cameraPan: 0x03000598,
  paletteUnfaded: 0x0202eac8,
  paletteFaded: 0x0202eec8,
  weather: 0x0202f7e8,
  darkness: [0, 72, 56, 40, 24],
  primaryTiles: 512,
  primaryMetatiles: 512,
  primaryPalettes: 6,
};

/** Código de cartucho -> disposição e, por revisão, [rotina do mundo, tabela de mapas]. */
const GAMES: Record<string, [Common, [number, number][]]> = {
  BPRE: [F, [[0x080565b4, 0x083526a8], [0x080565c8, 0x08352718]]],
  BPGE: [F, [[0x080565b4, 0x08352688], [0x080565c8, 0x083526f8]]],
  BPEE: [E, [[0x08085e5c, 0x08486578]]],
  AXVE: [S, [[0x080543a4, 0x08308588], [0x080543c4, 0x083085a0], [0x080543c4, 0x083085a0]]],
  AXPE: [S, [[0x080543a8, 0x08308518], [0x080543c8, 0x08308530], [0x080543c8, 0x08308530]]],
  // o homebrew de teste deste projeto, nas três disposições: a tabela está apontada em 0xC0
  RLVF: [F, [[0x08001000, 0]]],
  RLVE: [E, [[0x08001000, 0]]],
  RLVS: [S, [[0x08001000, 0]]],
};

export function detectGame(rom: Uint8Array): GameLayout | null {
  if (rom.length < 0xc4) return null;
  const code = String.fromCharCode(rom[0xac]!, rom[0xad]!, rom[0xae]!, rom[0xaf]!);
  const revision = rom[0xbc]!;
  const known = GAMES[code];
  const addresses = known?.[1][revision];
  if (!known || !addresses) return null;
  const groups = addresses[1] || (rom[0xc0]! | (rom[0xc1]! << 8) | (rom[0xc2]! << 16) | (rom[0xc3]! << 24)) >>> 0;
  return { ...known[0], code, revision, overworld: addresses[0], mapGroups: groups };
}

// ---------------------------------------------------------- comportamentos

/** O que a vista precisa de saber de um metatile, tirado do seu comportamento. */
export type Surface = 'ground' | 'grass' | 'water' | 'ledge' | 'door' | 'sign' | 'counter' | 'stairs';

export function surfaceOf(family: Family, behavior: number): Surface {
  if (behavior === 0x02 || (behavior === 0x03 && family !== 'F')) return 'grass';
  if (behavior >= 0x10 && behavior <= 0x15) return 'water';
  if (behavior === 0x19 || behavior === 0x1a || behavior === 0x1b) return family === 'F' ? 'water' : 'ground';
  if (behavior >= 0x38 && behavior <= 0x3f) return 'ledge';
  if (behavior >= 0x50 && behavior <= 0x53) return 'water'; // correntes
  if (behavior === 0x60 || behavior === 0x69 || (behavior === 0x8d && family !== 'F')) return 'door';
  if (behavior === 0x80) return 'counter';
  if (behavior === 0x84 && family === 'F') return 'sign';
  return 'ground';
}

/**
 * O que o próprio jogo diz de um móvel, quando lhe dá um comportamento para
 * se poder examinar: `front` vê-se de frente e é alto (estantes, ecrãs,
 * máquinas), `counter` é um balcão, `low` está pousado numa mesa ou é uma,
 * `small` é uma coisa redonda de uma célula (jarra, caixote do lixo).
 */
export type Form = 'front' | 'counter' | 'low' | 'small';

const FORMS: Record<'F' | 'ES', Record<number, Form>> = {
  F: {
    0x80: 'counter',
    0x81: 'front', 0x82: 'front', 0x83: 'front', 0x86: 'front', 0x89: 'front', 0x8a: 'front', 0x8b: 'front', 0x8d: 'front',
    0x95: 'front', 0x97: 'front', 0x9e: 'front', 0x9f: 'front', 0xa0: 'front', 0xa1: 'front', 0xa3: 'front',
    0x8c: 'low', 0x90: 'low', 0x93: 'low', 0x96: 'low', 0x99: 'low', 0x9b: 'low',
    0x9a: 'small',
  },
  ES: {
    0x80: 'counter',
    0x83: 'front', 0x86: 'front', 0x89: 'front', 0xb0: 'front', 0xb1: 'front', 0xc4: 'front', 0xc5: 'front',
    0xe0: 'front', 0xe1: 'front', 0xe2: 'front', 0xe5: 'front',
    0x8a: 'low', 0xe6: 'low',
    0xe3: 'small', 0xe4: 'small',
  },
};

export function formOf(family: Family, behavior: number): Form | undefined {
  return FORMS[family === 'F' ? 'F' : 'ES'][behavior];
}
