import { describe, expect, it } from 'vitest';
import { BundleError, bundleFileName, decodeBundle, encodeBundle } from '../src/saves/bundle';
import type { SaveBundle } from '../src/saves/bundle';

const sha = 'ab'.repeat(32);

function sample(): SaveBundle {
  return {
    app: 'Relevo 0.1.0',
    core: 'mGBA 0.11.0 (threaded)',
    createdAt: '2026-12-29T12:00:00.000Z',
    rom: { sha256: sha, size: 31924 },
    frame: 1234,
    state: Uint8Array.from({ length: 4096 }, (_, i) => (i * 7) & 255),
    cart: Uint8Array.from({ length: 512 }, (_, i) => 255 - (i & 255)),
  };
}

async function expectCode(promise: Promise<unknown>, code: string) {
  await expect(promise).rejects.toSatisfy((e: unknown) => e instanceof BundleError && e.code === code);
}

describe('ficheiro de save', () => {
  it('codifica e descodifica sem perder nada', async () => {
    const original = sample();
    const file = await encodeBundle(original);
    const back = await decodeBundle(file);
    expect(back).toEqual(original);
  });

  it('nunca contém mais do que cabeçalho, estado e save do cartucho', async () => {
    const original = sample();
    const file = await encodeBundle(original);
    const headerLength = new DataView(file.buffer).getUint32(12, true);
    expect(file.length).toBe(16 + headerLength + original.state!.length + original.cart!.length + 32);
    const header = JSON.parse(new TextDecoder().decode(file.subarray(16, 16 + headerLength)));
    expect(Object.keys(header).sort()).toEqual(['app', 'core', 'createdAt', 'frame', 'rom', 'sections']);
    expect(header.rom).toEqual({ sha256: sha, size: 31924 });
  });

  it('aceita saves só com cartucho ou só com estado', async () => {
    const onlyCart = await decodeBundle(await encodeBundle({ ...sample(), state: null }));
    expect(onlyCart.state).toBeNull();
    expect(onlyCart.cart).toHaveLength(512);
    const onlyState = await decodeBundle(await encodeBundle({ ...sample(), cart: null }));
    expect(onlyState.cart).toBeNull();
    expect(onlyState.state).toHaveLength(4096);
  });

  it('rejeita um ficheiro com um byte trocado', async () => {
    const file = await encodeBundle(sample());
    for (const at of [20, file.length - 40, file.length - 1, 600]) {
      const broken = file.slice();
      broken[at] = broken[at]! ^ 0x01;
      await expectCode(decodeBundle(broken), 'corrupt');
    }
  });

  it('rejeita ficheiros truncados e ficheiros que não são saves', async () => {
    const file = await encodeBundle(sample());
    await expectCode(decodeBundle(file.subarray(0, file.length - 10)), 'corrupt');
    await expectCode(decodeBundle(new Uint8Array(100)), 'not-a-bundle');
    await expectCode(decodeBundle(new Uint8Array(10)), 'not-a-bundle');
  });

  it('rejeita versões que não conhece', async () => {
    const file = await encodeBundle(sample());
    new DataView(file.buffer).setUint32(8, 99, true);
    await expectCode(decodeBundle(file), 'unsupported-version');
  });

  it('dá um nome de ficheiro que só usa o início do hash', () => {
    const name = bundleFileName(sha, new Date(2026, 11, 29, 9, 5, 7));
    expect(name).toBe('relevo-abababab-20261229-090507.relevo');
  });
});
