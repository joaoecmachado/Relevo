import { deflateRawSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { extractRom, readHeader, titleFromFile } from '../src/library/library';
import { applyPatch, PatchError } from '../src/library/patch';
import { crc32 } from '../src/shared/hash';

function rom(size = 0x400): Uint8Array {
  const out = new Uint8Array(size).map((_, i) => (i * 7) & 0xff);
  out.set(new TextEncoder().encode('TESTE\0\0\0\0\0\0\0ABCD01'), 0xa0);
  out[0xb2] = 0x96;
  out[0xbc] = 2;
  return out;
}

function zip(name: string, data: Uint8Array, compress: boolean): Uint8Array {
  const body = compress ? new Uint8Array(deflateRawSync(data)) : data;
  const n = new TextEncoder().encode(name);
  const local = new DataView(new ArrayBuffer(30));
  local.setUint32(0, 0x04034b50, true);
  local.setUint16(8, compress ? 8 : 0, true);
  local.setUint16(26, n.length, true);
  const central = new DataView(new ArrayBuffer(46));
  central.setUint32(0, 0x02014b50, true);
  central.setUint16(10, compress ? 8 : 0, true);
  central.setUint32(20, body.length, true);
  central.setUint32(24, data.length, true);
  central.setUint16(28, n.length, true);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(10, 1, true);
  end.setUint32(16, 30 + n.length + body.length, true);
  return Uint8Array.from([local, n, body, central, n, end].flatMap((p) => [...new Uint8Array(p.buffer, p.byteOffset, p.byteLength)]));
}

const varint = (value: number): number[] => {
  const out: number[] = [];
  for (;;) {
    const x = value & 0x7f;
    value = Math.floor(value / 128);
    if (value === 0) return [...out, x | 0x80];
    out.push(x);
    value--;
  }
};
const le32 = (n: number) => [n & 255, (n >>> 8) & 255, (n >>> 16) & 255, n >>> 24];
const seal = (body: number[], source: Uint8Array, target: Uint8Array): Uint8Array => {
  const head = [...body, ...le32(crc32(source)), ...le32(crc32(target))];
  return Uint8Array.from([...head, ...le32(crc32(Uint8Array.from(head)))]);
};

describe('biblioteca', () => {
  it('lê o cabeçalho e recusa o que não é uma ROM', () => {
    expect(readHeader(rom())).toEqual({ title: 'TESTE', code: 'ABCD', revision: 2 });
    expect(readHeader(new Uint8Array(0x400))).toBeNull();
  });

  it('faz um título legível a partir do nome do ficheiro', () => {
    const h = readHeader(rom())!;
    expect(titleFromFile('1234 - Um_Jogo (Europe) [!].gba', h)).toBe('Um Jogo');
    expect(titleFromFile('(x).gba', h)).toBe('TESTE');
  });

  it.each([true, false])('tira a ROM de um ZIP (comprimido: %s)', async (compress) => {
    const picked = await extractRom('jogo.zip', zip('pasta/jogo.gba', rom(), compress));
    expect(picked?.name).toBe('pasta/jogo.gba');
    expect(picked?.bytes).toEqual(rom());
    expect(await extractRom('x.zip', zip('leia-me.txt', rom(), compress))).toBeNull();
  });
});

describe('patches', () => {
  it('IPS: substitui, repete e aumenta', () => {
    const patch = Uint8Array.from([...new TextEncoder().encode('PATCH'), 0, 0, 5, 0, 2, 9, 8, 0, 3, 254, 0, 0, 0, 4, 7, ...new TextEncoder().encode('EOF')]);
    const out = applyPatch(rom(), patch);
    expect([...out.subarray(4, 8)]).toEqual([28, 9, 8, 49]);
    expect(out.length).toBe(0x402);
    expect([...out.subarray(0x3fe)]).toEqual([7, 7, 7, 7]);
  });

  it('UPS: aplica e confirma a ROM de origem', () => {
    const source = rom();
    const target = source.slice();
    target[10] = 1;
    target[11] = 2;
    target[300] = 3;
    const body = [...new TextEncoder().encode('UPS1'), ...varint(source.length), ...varint(target.length)];
    body.push(...varint(10), source[10]! ^ 1, source[11]! ^ 2, 0, ...varint(300 - 13), source[300]! ^ 3, 0);
    const patch = seal(body, source, target);
    expect(applyPatch(source, patch)).toEqual(target);
    expect(() => applyPatch(target, patch)).toThrow(PatchError);
    patch[8]! ^= 1;
    expect(() => applyPatch(source, patch)).toThrow('corrupt');
  });

  it('BPS: as quatro operações', () => {
    const source = rom(0x100);
    const op = (kind: number, length: number) => varint((length - 1) * 4 + kind);
    // 16 iguais, 3 novos, 8 copiados da origem em 0x40, 5 repetidos do destino
    const target = Uint8Array.from([...source.subarray(0, 16), 1, 2, 3, ...source.subarray(0x40, 0x48), 1, 2, 3, source[0x40]!, source[0x41]!]);
    const body = [...new TextEncoder().encode('BPS1'), ...varint(source.length), ...varint(target.length), ...varint(0)];
    body.push(...op(0, 16), ...op(1, 3), 1, 2, 3, ...op(2, 8), ...varint(0x40 * 2), ...op(3, 5), ...varint(16 * 2));
    expect(applyPatch(source, seal(body, source, target))).toEqual(target);
  });
});
