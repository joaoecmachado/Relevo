/**
 * Patches de ROM: IPS, UPS e BPS. O patch é aplicado a uma cópia; a ROM de
 * origem fica como estava. UPS e BPS trazem os CRC32 da ROM certa e do
 * resultado, e são verificados.
 */
import { crc32 } from '../shared/hash';

export class PatchError extends Error {
  constructor(readonly code: 'format' | 'wrong-rom' | 'corrupt') {
    super(code);
    this.name = 'PatchError';
  }
}

const ascii = (bytes: Uint8Array, at: number, n: number) => String.fromCharCode(...bytes.subarray(at, at + n));

export function patchFormat(bytes: Uint8Array): 'ips' | 'ups' | 'bps' | null {
  if (bytes.length > 8 && ascii(bytes, 0, 5) === 'PATCH') return 'ips';
  if (bytes.length > 16 && ascii(bytes, 0, 4) === 'UPS1') return 'ups';
  if (bytes.length > 16 && ascii(bytes, 0, 4) === 'BPS1') return 'bps';
  return null;
}

function applyIps(rom: Uint8Array, patch: Uint8Array): Uint8Array {
  let out = rom.slice();
  let length = rom.length;
  const need = (end: number) => {
    if (end > out.length) {
      const bigger = new Uint8Array(Math.max(end, Math.min(32 << 20, out.length * 2)));
      bigger.set(out);
      out = bigger;
    }
    if (end > length) length = end;
  };
  let at = 5;
  for (;;) {
    if (at + 3 > patch.length) throw new PatchError('corrupt');
    if (ascii(patch, at, 3) === 'EOF') {
      at += 3;
      break;
    }
    const offset = (patch[at]! << 16) | (patch[at + 1]! << 8) | patch[at + 2]!;
    const size = (patch[at + 3]! << 8) | patch[at + 4]!;
    at += 5;
    if (size > 0) {
      if (at + size > patch.length) throw new PatchError('corrupt');
      need(offset + size);
      out.set(patch.subarray(at, at + size), offset);
      at += size;
    } else {
      const run = (patch[at]! << 8) | patch[at + 1]!;
      need(offset + run);
      out.fill(patch[at + 2]!, offset, offset + run);
      at += 3;
    }
  }
  // extensão comum: três bytes no fim com o tamanho a que o resultado é cortado
  if (at + 3 === patch.length) length = Math.min(length, (patch[at]! << 16) | (patch[at + 1]! << 8) | patch[at + 2]!);
  return out.slice(0, length);
}

/** Leitor do número de tamanho variável que UPS e BPS usam. */
function reader(patch: Uint8Array, start: number) {
  let at = start;
  return {
    get at() {
      return at;
    },
    byte: () => patch[at++]!,
    number(): number {
      let value = 0;
      let shift = 1;
      for (;;) {
        const x = patch[at++];
        if (x === undefined) throw new PatchError('corrupt');
        value += (x & 0x7f) * shift;
        if (x & 0x80) return value;
        shift *= 128;
        value += shift;
      }
    },
  };
}

function checksums(patch: Uint8Array): { source: number; target: number } {
  const view = new DataView(patch.buffer, patch.byteOffset, patch.byteLength);
  const end = patch.length;
  if (crc32(patch.subarray(0, end - 4)) !== view.getUint32(end - 4, true)) throw new PatchError('corrupt');
  return { source: view.getUint32(end - 12, true), target: view.getUint32(end - 8, true) };
}

function applyUps(rom: Uint8Array, patch: Uint8Array): Uint8Array {
  const sums = checksums(patch);
  if (crc32(rom) !== sums.source) throw new PatchError('wrong-rom');
  const r = reader(patch, 4);
  r.number();
  const targetSize = r.number();
  const out = new Uint8Array(targetSize);
  out.set(rom.subarray(0, Math.min(rom.length, targetSize)));
  let at = 0;
  while (r.at < patch.length - 12) {
    at += r.number();
    for (;;) {
      const x = r.byte();
      if (x === 0) break;
      if (at < targetSize) out[at] = (rom[at] ?? 0) ^ x;
      at++;
    }
    at++;
  }
  if (crc32(out) !== sums.target) throw new PatchError('corrupt');
  return out;
}

function applyBps(rom: Uint8Array, patch: Uint8Array): Uint8Array {
  const sums = checksums(patch);
  if (crc32(rom) !== sums.source) throw new PatchError('wrong-rom');
  const r = reader(patch, 4);
  r.number();
  const out = new Uint8Array(r.number());
  const skip = r.number();
  for (let i = 0; i < skip; i++) r.byte();
  let at = 0;
  let fromSource = 0;
  let fromTarget = 0;
  const signed = (n: number) => (n % 2 ? -Math.floor(n / 2) : Math.floor(n / 2));
  while (r.at < patch.length - 12) {
    const data = r.number();
    let length = Math.floor(data / 4) + 1;
    switch (data % 4) {
      case 0:
        while (length--) out[at] = rom[at++]!;
        break;
      case 1:
        while (length--) out[at++] = r.byte();
        break;
      case 2:
        fromSource += signed(r.number());
        while (length--) out[at++] = rom[fromSource++]!;
        break;
      default:
        fromTarget += signed(r.number());
        while (length--) out[at++] = out[fromTarget++]!;
    }
  }
  if (crc32(out) !== sums.target) throw new PatchError('corrupt');
  return out;
}

export function applyPatch(rom: Uint8Array, patch: Uint8Array): Uint8Array {
  switch (patchFormat(patch)) {
    case 'ips':
      return applyIps(rom, patch);
    case 'ups':
      return applyUps(rom, patch);
    case 'bps':
      return applyBps(rom, patch);
    default:
      throw new PatchError('format');
  }
}
