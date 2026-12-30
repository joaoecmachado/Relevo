/**
 * Perfis: para cada tile (identificado por hash), a altura e o material com
 * que entra no diorama. Um perfil só tem hashes e parâmetros — nenhum
 * gráfico — e pertence a uma ROM, identificada pelo seu SHA-256.
 */
import { hexToKey, keyToHex } from '../shared/tilehash';

export const MATERIALS = ['none', 'grass', 'water', 'stone', 'wood'] as const;
export type Material = (typeof MATERIALS)[number];

export const MATERIAL_ID: Readonly<Record<Material, number>> = { none: 0, grass: 1, water: 2, stone: 3, wood: 4 };

export const HEIGHT_MIN = -8;
export const HEIGHT_MAX = 64;

/** Parâmetros de um tile tal como vão para o JSON. */
export interface TileParams {
  /** Altura do topo, em píxeis do jogo. */
  h?: number;
  /** Base de uma laje suspensa (copas, pontes altas); 0 = assente no chão. */
  b?: number;
  m?: Material;
  /** 'ui' = este tile é texto ou menu e fica em 2D por cima da cena. */
  r?: 'ui';
}

/** O mesmo, pronto a usar pelo renderizador. */
export interface TileEntry {
  h: number;
  b: number;
  material: number;
  ui: boolean;
}

export interface ProfileSettings {
  /** Direção de onde vem o sol, em graus (0 = norte, 90 = este). */
  sunAzimuth?: number;
  /** Altura do sol acima do horizonte, em graus. */
  sunElevation?: number;
  /**
   * O jogo tem o mapa inteiro na memória de vídeo, e não só o que cabe no
   * ecrã. Só nesse caso se pode mostrar o que fica para lá do ecrã: noutros
   * jogos, o que lá está são restos do scroll.
   */
  fullMap?: boolean;
}

export interface ProfileJson {
  format: 'relevo-profile';
  version: 1;
  name?: string;
  rom: { sha256: string; size?: number };
  settings?: ProfileSettings;
  tiles: Record<string, TileParams>;
}

export class ProfileError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ProfileError';
  }
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const SHA_RE = /^[0-9a-f]{64}$/;
const KEY_RE = /^[0-9a-f]{14}$/;

function toEntry(p: TileParams): TileEntry {
  const h = clamp(Number.isFinite(p.h) ? Number(p.h) : 0, HEIGHT_MIN, HEIGHT_MAX);
  const b = clamp(Number.isFinite(p.b) ? Number(p.b) : 0, 0, Math.max(0, h));
  const material = MATERIAL_ID[(p.m ?? 'none') as Material] ?? 0;
  return { h, b, material, ui: p.r === 'ui' };
}

function toParams(e: TileEntry): TileParams {
  if (e.ui) return { r: 'ui' };
  const p: TileParams = { h: e.h, m: MATERIALS[e.material] ?? 'none' };
  if (e.b > 0) p.b = e.b;
  return p;
}

export class Profile {
  name = '';
  settings: ProfileSettings = {};
  /** Muda sempre que o perfil é alterado; serve para saber quando gravar. */
  revision = 0;
  private readonly entries = new Map<number, TileEntry>();

  constructor(public romSha256: string) {}

  get size(): number {
    return this.entries.size;
  }

  get(key: number): TileEntry | undefined {
    return this.entries.get(key);
  }

  set(key: number, params: TileParams): void {
    this.entries.set(key, toEntry(params));
    this.revision++;
  }

  delete(key: number): boolean {
    const had = this.entries.delete(key);
    if (had) this.revision++;
    return had;
  }

  clear(): void {
    this.entries.clear();
    this.revision++;
  }

  toJSON(): ProfileJson {
    const tiles: Record<string, TileParams> = {};
    const keys = [...this.entries.keys()].sort((a, b) => a - b);
    for (const key of keys) tiles[keyToHex(key)] = toParams(this.entries.get(key)!);
    const json: ProfileJson = { format: 'relevo-profile', version: 1, rom: { sha256: this.romSha256 }, settings: { ...this.settings }, tiles };
    if (this.name) json.name = this.name;
    return json;
  }

  /**
   * Lê um perfil de JSON. Só aceita os campos conhecidos; tudo o resto é
   * descartado, para que um perfil nunca possa transportar outra coisa além
   * de hashes e parâmetros.
   */
  static fromJSON(input: unknown): Profile {
    if (typeof input !== 'object' || input === null) throw new ProfileError('o perfil não é um objeto JSON');
    const json = input as Partial<ProfileJson>;
    if (json.format !== 'relevo-profile') throw new ProfileError('não é um perfil do Relevo');
    if (json.version !== 1) throw new ProfileError(`versão de perfil não suportada: ${String(json.version)}`);
    const sha = json.rom?.sha256;
    if (typeof sha !== 'string' || !SHA_RE.test(sha)) throw new ProfileError('o perfil não indica a ROM a que pertence');
    if (typeof json.tiles !== 'object' || json.tiles === null) throw new ProfileError('o perfil não tem tiles');

    const profile = new Profile(sha);
    if (typeof json.name === 'string') profile.name = json.name.slice(0, 80);
    const st = json.settings;
    if (typeof st === 'object' && st !== null) {
      if (Number.isFinite(st.sunAzimuth)) profile.settings.sunAzimuth = clamp(Number(st.sunAzimuth), 0, 360);
      if (Number.isFinite(st.sunElevation)) profile.settings.sunElevation = clamp(Number(st.sunElevation), 15, 85);
      if (typeof st.fullMap === 'boolean') profile.settings.fullMap = st.fullMap;
    }
    for (const [hex, raw] of Object.entries(json.tiles)) {
      if (!KEY_RE.test(hex) || typeof raw !== 'object' || raw === null) continue;
      const p = raw as TileParams;
      const params: TileParams = {};
      if (p.r === 'ui') params.r = 'ui';
      if (Number.isFinite(p.h)) params.h = Number(p.h);
      if (Number.isFinite(p.b)) params.b = Number(p.b);
      if (typeof p.m === 'string' && (MATERIALS as readonly string[]).includes(p.m)) params.m = p.m;
      profile.entries.set(hexToKey(hex), toEntry(params));
    }
    profile.revision = 0;
    return profile;
  }

  clone(): Profile {
    const copy = Profile.fromJSON(this.toJSON());
    copy.name = this.name;
    return copy;
  }
}
