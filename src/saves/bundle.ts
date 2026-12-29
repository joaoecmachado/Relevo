/**
 * Ficheiro de save do Relevo (.relevo).
 *
 * Um único ficheiro com o save state, o save do cartucho, a versão, um
 * checksum e o hash da ROM a que pertence. Nunca contém a ROM.
 *
 *   0   8 bytes  assinatura "RELEVO" 0x1A 0x0A
 *   8   u32 LE   versão do formato
 *   12  u32 LE   tamanho N do cabeçalho
 *   16  N bytes  cabeçalho JSON (UTF-8)
 *   ..           secções, pela ordem indicada no cabeçalho
 *   fim 32 bytes SHA-256 de tudo o que está antes
 */
import { concatBytes, equalBytes, sha256, toHex } from '../shared/hash';

export const BUNDLE_VERSION = 1;
export const BUNDLE_EXTENSION = '.relevo';
const MAGIC = new Uint8Array([0x52, 0x45, 0x4c, 0x45, 0x56, 0x4f, 0x1a, 0x0a]);
const MAX_HEADER = 64 * 1024;
const MAX_FILE = 64 * 1024 * 1024;

export interface SaveBundle {
  /** Versão da app que escreveu o ficheiro. */
  app: string;
  /** Identificação do core, porque os save states dependem dele. */
  core: string;
  createdAt: string;
  rom: { sha256: string; size: number };
  /** Frame do jogo em que o estado foi tirado. */
  frame: number;
  state: Uint8Array | null;
  cart: Uint8Array | null;
}

interface SectionHeader {
  name: 'state' | 'cart';
  size: number;
  sha256: string;
}

interface BundleHeader {
  app: string;
  core: string;
  createdAt: string;
  rom: { sha256: string; size: number };
  frame: number;
  sections: SectionHeader[];
}

export type BundleErrorCode = 'not-a-bundle' | 'unsupported-version' | 'corrupt' | 'too-large';

export class BundleError extends Error {
  constructor(readonly code: BundleErrorCode, message: string) {
    super(message);
    this.name = 'BundleError';
  }
}

export async function encodeBundle(bundle: SaveBundle): Promise<Uint8Array> {
  const sections: SectionHeader[] = [];
  const payload: Uint8Array[] = [];
  for (const name of ['state', 'cart'] as const) {
    const data = bundle[name];
    if (!data || data.length === 0) continue;
    sections.push({ name, size: data.length, sha256: toHex(await sha256(data)) });
    payload.push(data);
  }
  const header: BundleHeader = {
    app: bundle.app,
    core: bundle.core,
    createdAt: bundle.createdAt,
    rom: { sha256: bundle.rom.sha256, size: bundle.rom.size },
    frame: bundle.frame,
    sections,
  };
  const headerBytes = new TextEncoder().encode(JSON.stringify(header));
  const prefix = new Uint8Array(16);
  prefix.set(MAGIC, 0);
  const view = new DataView(prefix.buffer);
  view.setUint32(8, BUNDLE_VERSION, true);
  view.setUint32(12, headerBytes.length, true);
  const body = concatBytes([prefix, headerBytes, ...payload]);
  return concatBytes([body, await sha256(body)]);
}

export async function decodeBundle(file: Uint8Array): Promise<SaveBundle> {
  if (file.length > MAX_FILE) throw new BundleError('too-large', 'ficheiro demasiado grande');
  if (file.length < 16 + 32 || !equalBytes(file.subarray(0, 8), MAGIC)) {
    throw new BundleError('not-a-bundle', 'não é um ficheiro de save do Relevo');
  }
  const view = new DataView(file.buffer, file.byteOffset, file.byteLength);
  const version = view.getUint32(8, true);
  if (version !== BUNDLE_VERSION) {
    throw new BundleError('unsupported-version', `versão ${version} não suportada`);
  }
  const body = file.subarray(0, file.length - 32);
  const checksum = file.subarray(file.length - 32);
  if (!equalBytes(await sha256(body), checksum)) {
    throw new BundleError('corrupt', 'o checksum não corresponde');
  }
  const headerLength = view.getUint32(12, true);
  if (headerLength > MAX_HEADER || 16 + headerLength > body.length) {
    throw new BundleError('corrupt', 'cabeçalho inválido');
  }
  let header: BundleHeader;
  try {
    header = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(body.subarray(16, 16 + headerLength))) as BundleHeader;
  } catch {
    throw new BundleError('corrupt', 'cabeçalho ilegível');
  }
  if (
    typeof header !== 'object' || header === null || typeof header.rom?.sha256 !== 'string' ||
    !/^[0-9a-f]{64}$/.test(header.rom.sha256) || !Array.isArray(header.sections)
  ) {
    throw new BundleError('corrupt', 'cabeçalho incompleto');
  }

  const out: SaveBundle = {
    app: String(header.app ?? ''),
    core: String(header.core ?? ''),
    createdAt: String(header.createdAt ?? ''),
    rom: { sha256: header.rom.sha256, size: Number(header.rom.size) || 0 },
    frame: Number(header.frame) || 0,
    state: null,
    cart: null,
  };
  let offset = 16 + headerLength;
  for (const section of header.sections) {
    const size = Number(section?.size);
    if (!Number.isInteger(size) || size < 0 || offset + size > body.length) {
      throw new BundleError('corrupt', 'secção fora do ficheiro');
    }
    const data = body.slice(offset, offset + size);
    offset += size;
    if (toHex(await sha256(data)) !== section.sha256) {
      throw new BundleError('corrupt', `a secção ${String(section.name)} está danificada`);
    }
    if (section.name === 'state') out.state = data;
    else if (section.name === 'cart') out.cart = data;
    // secções desconhecidas de versões futuras são ignoradas
  }
  if (offset !== body.length) throw new BundleError('corrupt', 'sobram bytes no ficheiro');
  return out;
}

/** Nome sugerido para o ficheiro: nada que identifique o jogo além do início do hash. */
export function bundleFileName(romSha256: string, date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  const stamp = `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
  return `relevo-${romSha256.slice(0, 8)}-${stamp}${BUNDLE_EXTENSION}`;
}
