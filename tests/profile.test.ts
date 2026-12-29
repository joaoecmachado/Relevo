import { describe, expect, it } from 'vitest';
import demo from '../src/profiles/builtin/relevo-demo.json';
import { MATERIAL_ID, Profile, ProfileError } from '../src/scene/profile';
import { hashBytes53, hexToKey, keyToHex, tileIsBlank, tileKey } from '../src/shared/tilehash';

const sha = 'cd'.repeat(32);

describe('hash de tiles', () => {
  it('é estável e depende do banco de paleta e da profundidade de cor', () => {
    const vram = new Uint8Array(128).map((_, i) => (i * 13 + 5) & 255);
    const a = tileKey(vram, 0, false, 0);
    expect(tileKey(vram, 0, false, 0)).toBe(a);
    expect(tileKey(vram, 0, false, 1)).not.toBe(a);
    expect(tileKey(vram, 0, true, 0)).not.toBe(a);
    expect(tileKey(vram, 32, false, 0)).not.toBe(a);
    expect(Number.isSafeInteger(a)).toBe(true);
  });

  it('passa por hexadecimal sem perder bits', () => {
    const key = hashBytes53([1, 2, 3, 4], 0, 4, 7);
    expect(keyToHex(key)).toMatch(/^[0-9a-f]{14}$/);
    expect(hexToKey(keyToHex(key))).toBe(key);
    expect(Number.isNaN(hexToKey('xyz'))).toBe(true);
  });

  it('reconhece tiles vazios', () => {
    const vram = new Uint8Array(96);
    vram[70] = 1;
    expect(tileIsBlank(vram, 0, false)).toBe(true);
    expect(tileIsBlank(vram, 64, false)).toBe(false);
    expect(tileIsBlank(vram, 0, true)).toBe(true);
  });
});

describe('perfis', () => {
  it('guarda e devolve parâmetros, com limites', () => {
    const p = new Profile(sha);
    p.set(123, { h: 16, m: 'stone' });
    p.set(456, { h: 999, b: 500, m: 'grass' });
    p.set(789, { r: 'ui' });
    expect(p.get(123)).toEqual({ h: 16, b: 0, material: MATERIAL_ID.stone, ui: false });
    expect(p.get(456)).toEqual({ h: 64, b: 64, material: MATERIAL_ID.grass, ui: false });
    expect(p.get(789)?.ui).toBe(true);
    expect(p.size).toBe(3);
  });

  it('o JSON só tem hashes e parâmetros', () => {
    const p = new Profile(sha);
    p.name = 'teste';
    p.set(hexToKey('00000000000abc'), { h: 8, b: 2, m: 'wood' });
    p.set(hexToKey('00000000000def'), { r: 'ui' });
    const json = p.toJSON();
    expect(json).toEqual({
      format: 'relevo-profile',
      version: 1,
      name: 'teste',
      rom: { sha256: sha },
      settings: {},
      tiles: { '00000000000abc': { h: 8, b: 2, m: 'wood' }, '00000000000def': { r: 'ui' } },
    });
    expect(Profile.fromJSON(JSON.parse(JSON.stringify(json))).toJSON()).toEqual(json);
  });

  it('ao importar descarta tudo o que não conhece', () => {
    const p = Profile.fromJSON({
      format: 'relevo-profile',
      version: 1,
      rom: { sha256: sha, title: 'coisa' },
      pixels: 'AAAA',
      settings: { sunAzimuth: 500, extra: 1 },
      tiles: {
        '00000000000abc': { h: 4, m: 'stone', image: 'data:image/png;base64,AAAA', pixels: [1, 2, 3] },
        'not-a-hash': { h: 4 },
        '00000000000def': { h: 'alto', m: 'lava' },
      },
    });
    const json = JSON.stringify(p.toJSON());
    expect(json).not.toContain('image');
    expect(json).not.toContain('pixels');
    expect(json).not.toContain('title');
    expect(json).not.toContain('extra');
    expect(p.size).toBe(2);
    expect(p.get(hexToKey('00000000000def'))).toEqual({ h: 0, b: 0, material: 0, ui: false });
    expect(p.settings.sunAzimuth).toBe(360);
  });

  it('rejeita o que não é um perfil', () => {
    expect(() => Profile.fromJSON(null)).toThrow(ProfileError);
    expect(() => Profile.fromJSON({ format: 'outro' })).toThrow(ProfileError);
    expect(() => Profile.fromJSON({ format: 'relevo-profile', version: 2, rom: { sha256: sha }, tiles: {} })).toThrow(ProfileError);
    expect(() => Profile.fromJSON({ format: 'relevo-profile', version: 1, rom: { sha256: 'curto' }, tiles: {} })).toThrow(ProfileError);
  });

  it('o perfil embutido da demo é válido e não tem nada além de parâmetros', () => {
    const p = Profile.fromJSON(demo);
    expect(p.size).toBeGreaterThan(50);
    const allowed = new Set(['h', 'b', 'm', 'r']);
    for (const [hex, params] of Object.entries(demo.tiles)) {
      expect(hex).toMatch(/^[0-9a-f]{14}$/);
      for (const k of Object.keys(params)) expect(allowed.has(k)).toBe(true);
    }
  });
});
