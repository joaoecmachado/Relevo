/** A biblioteca: ler ficheiros escolhidos, reconhecer jogos e guardá-los neste dispositivo. */
import { store } from '../saves/store';
import type { GameRecord } from '../saves/store';
import { sha256Hex } from '../shared/hash';
import { applyPatch, patchFormat } from './patch';
import { isZip, listZip } from './zip';

export const MAX_ROM_BYTES = 32 * 1024 * 1024;

export interface RomHeader {
  title: string;
  code: string;
  revision: number;
}

/** O cabeçalho de um cartucho, ou null se o ficheiro não for uma ROM deste sistema. */
export function readHeader(rom: Uint8Array): RomHeader | null {
  if (rom.length < 0xc0 || rom.length > MAX_ROM_BYTES || rom[0xb2] !== 0x96) return null;
  const text = (at: number, n: number) =>
    String.fromCharCode(...rom.subarray(at, at + n)).replace(/\0.*$/, '').replace(/[^\x20-\x7e]/g, '').trim();
  return { title: text(0xa0, 12), code: text(0xac, 4), revision: rom[0xbc]! };
}

/** Um nome apresentável a partir do nome do ficheiro: sem extensão nem etiquetas entre parênteses. */
export function titleFromFile(name: string, header: RomHeader): string {
  const base = name
    .replace(/^.*[\\/]/, '')
    .replace(/\.[a-z0-9]{2,4}$/i, '')
    .replace(/\s*[([][^)\]]*[)\]]/g, '')
    .replace(/_/g, ' ')
    .replace(/^\d{3,4}\s*-\s*/, '')
    .trim();
  return base || header.title || header.code || 'GBA';
}

export interface PickedRom {
  name: string;
  bytes: Uint8Array;
}

const looksLikeRom = (name: string) => /\.(gba|agb|bin)$/i.test(name);

/** Tira a ROM de um ficheiro escolhido: o próprio ficheiro, ou a primeira ROM dentro de um ZIP. */
export async function extractRom(name: string, bytes: Uint8Array): Promise<PickedRom | null> {
  if (isZip(bytes)) {
    const entry = listZip(bytes).find((e) => looksLikeRom(e.name) && e.size <= MAX_ROM_BYTES);
    if (!entry) return null;
    const inner = await entry.read();
    return readHeader(inner) ? { name: entry.name, bytes: inner } : null;
  }
  return readHeader(bytes) ? { name, bytes } : null;
}

/** O mesmo para um patch. */
export async function extractPatch(name: string, bytes: Uint8Array): Promise<PickedRom | null> {
  if (isZip(bytes)) {
    for (const entry of listZip(bytes)) {
      if (!/\.(ips|ups|bps)$/i.test(entry.name)) continue;
      const inner = await entry.read();
      if (patchFormat(inner)) return { name: entry.name, bytes: inner };
    }
    return null;
  }
  return patchFormat(bytes) ? { name, bytes } : null;
}

/** Guarda (ou atualiza) um jogo. Devolve a ficha. */
export async function addGame(picked: PickedRom, extra: Partial<GameRecord> = {}): Promise<GameRecord> {
  const header = readHeader(picked.bytes)!;
  const sha256 = await sha256Hex(picked.bytes);
  const known = await store.getGame(sha256).catch(() => undefined);
  const game: GameRecord = {
    title: titleFromFile(picked.name, header),
    addedAt: Date.now(),
    playedAt: 0,
    seconds: 0,
    thumb: null,
    ...known,
    ...extra,
    sha256,
    code: header.code,
    revision: header.revision,
    size: picked.bytes.length,
  };
  await store.putRom(sha256, picked.bytes);
  await store.putGame(game);
  return game;
}

/** Cria na biblioteca um jogo novo, aplicando um patch a outro que já lá está. */
export async function addPatched(source: GameRecord, patch: PickedRom): Promise<GameRecord> {
  const rom = await store.getRom(source.sha256);
  if (!rom) throw new Error('sem ROM');
  const bytes = applyPatch(rom, patch.bytes);
  if (!readHeader(bytes)) throw new Error('resultado inválido');
  const title = patch.name.replace(/^.*[\\/]/, '').replace(/\.[a-z]{3}$/i, '').replace(/_/g, ' ').trim();
  return addGame({ name: `${title}.gba`, bytes }, { title, patch: patch.name.replace(/^.*[\\/]/, '') });
}
