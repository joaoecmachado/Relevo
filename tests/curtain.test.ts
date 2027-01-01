import { describe, expect, test } from 'vitest';
import { emptySnapshot } from '../src/ppu/snapshot';
import { flatColor, isBlack } from '../src/voxel/curtain';

const screen = (colors: (i: number) => number, io: Record<number, number> = {}) => {
  const s = emptySnapshot();
  s.io[0] = 0x1f00;
  for (const [at, v] of Object.entries(io)) s.io[Number(at)] = v;
  for (let i = 0; i < 512; i++) s.pal[i] = colors(i);
  return s;
};

describe('o ecrã de uma só cor entre dois mapas', () => {
  test('uma paleta com cores diferentes é uma imagem', () => {
    expect(flatColor(screen((i) => i))).toBeNull();
  });
  test('tudo preto, ou quase', () => {
    expect(flatColor(screen(() => 0))).toBe(0);
    const almost = flatColor(screen((i) => (i % 7 === 0 ? 0x0421 : 0)));
    expect(almost !== null && isBlack(almost)).toBe(true);
  });
  test('tudo branco, à saída de uma gruta, não é preto', () => {
    const color = flatColor(screen(() => 0x7fff));
    expect(color).toBe(0x7fff);
    expect(isBlack(color!)).toBe(false);
  });
  test('a paleta limpa com o fundo ainda por limpar', () => {
    expect(flatColor(screen((i) => (i ? 0 : 0x7fff)))).toBe(0x7fff);
  });
  test('sem camadas ligadas vê-se a cor do fundo, seja qual for o resto', () => {
    expect(flatColor(screen((i) => i, { 0: 0 }))).toBe(0);
  });
  test('o efeito de brilho no máximo tapa tudo; a meio, não', () => {
    expect(flatColor(screen((i) => i, { 0x28: 0xff, 0x2a: 16 }))).toBe(0);
    expect(flatColor(screen((i) => i, { 0x28: 0xbf, 0x2a: 16 }))).toBe(0x7fff);
    expect(flatColor(screen((i) => i, { 0x28: 0xff, 0x2a: 9 }))).toBeNull();
  });
});
