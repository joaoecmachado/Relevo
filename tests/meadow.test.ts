/** A água, a luz e o céu adaptados do Meadow: o que se pode verificar sem placa gráfica. */
import { describe, expect, it } from 'vitest';
import { fitFade } from '../src/voxel/atlas';
import { lightAt, modernLight } from '../src/voxel/daylight';
import { noiseTexture, shoreDistance } from '../src/voxel/meadow';

describe('distância à margem', () => {
  it('é a distância em linha reta ao chão mais próximo, em píxeis', () => {
    // lago de 5 por 3 células com terra a toda a volta
    const d = shoreDistance(7, 5, (x, y) => x > 0 && x < 6 && y > 0 && y < 4);
    const at = (px: number, py: number) => d[(py / 8) * 15 + px / 8]!;
    expect(at(16, 24)).toBe(0); // na margem
    expect(at(24, 40)).toBe(8); // meia célula para dentro
    expect(at(56, 40)).toBe(24); // no meio: a margem está a célula e meia
    expect(at(0, 0)).toBe(0);
  });

  it('confere com a conta feita ponto a ponto, também na diagonal', () => {
    const land = new Set(['3,2', '9,7', '0,8']);
    const [w, h] = [12, 10];
    const d = shoreDistance(w, h, (x, y) => !land.has(`${x},${y}`));
    for (let j = 0; j <= h * 2; j++) {
      for (let i = 0; i <= w * 2; i++) {
        let best = Infinity;
        for (const cell of land) {
          const [x, y] = cell.split(',').map(Number) as [number, number];
          for (let b = 0; b <= 2; b++) for (let a = 0; a <= 2; a++) best = Math.min(best, Math.hypot(x * 2 + a - i, y * 2 + b - j) * 8);
        }
        expect(d[j * (w * 2 + 1) + i]).toBeCloseTo(best, 2);
      }
    }
  });

  it('o que não se conhece não é margem, e um mar sem terra não tem nenhuma', () => {
    const d = shoreDistance(4, 4, (x) => (x === 0 ? null : true));
    expect(Math.min(...d)).toBeGreaterThan(1000);
  });
});

describe('textura da água', () => {
  it('é sempre a mesma, usa a escala toda e repete-se sem costura', () => {
    const size = 64;
    const a = noiseTexture(size);
    expect(noiseTexture(size)).toEqual(a);
    for (let k = 0; k < 4; k++) {
      const v = a.filter((_, i) => i % 4 === k);
      expect(Math.min(...v)).toBe(0);
      expect(Math.max(...v)).toBe(255);
    }
    // de uma borda à outra salta tanto como entre dois píxeis seguidos (canal largo)
    const at = (x: number, y: number) => a[(y * size + x) * 4 + 3]!;
    let seam = 0;
    let inside = 0;
    for (let y = 0; y < size; y++) {
      seam = Math.max(seam, Math.abs(at(size - 1, y) - at(0, y)));
      for (let x = 1; x < size; x++) inside = Math.max(inside, Math.abs(at(x, y) - at(x - 1, y)));
    }
    expect(seam).toBeLessThanOrEqual(inside);
  });
});

describe('luz', () => {
  it('doura o sol e deixa a lua azul', () => {
    const ratio = (c: [number, number, number]) => c[0] / c[2];
    for (const mode of ['day', 'sunset'] as const) expect(ratio(modernLight(lightAt(mode, 12)).sunColor)).toBeGreaterThan(ratio(lightAt(mode, 12).sunColor));
    expect(modernLight(lightAt('night', 12))).toEqual(lightAt('night', 12));
  });
});

describe('escurecer e clarear', () => {
  const rom = Uint16Array.from({ length: 256 }, (_, i) => ((i * 7) % 32) | (((i * 5) % 32) << 5) | (((i * 3) % 32) << 10));
  const change = (f: (v: number) => number) => rom.map((c) => f(c & 31) | (f((c >> 5) & 31) << 5) | (f((c >> 10) & 31) << 10));

  it('reconhece um ecrã parado, a meio de escurecer, preto e branco', () => {
    const still = fitFade(rom, rom, 112);
    for (const s of still.slope) expect(s).toBeCloseTo(1, 5);
    const half = fitFade(rom, change((v) => v >> 1), 112);
    for (const s of half.slope) expect(s).toBeCloseTo(0.5, 1);
    const black = fitFade(rom, new Uint16Array(256), 112);
    for (const s of black.slope) expect(s).toBeCloseTo(0, 5);
    const white = fitFade(rom, new Uint16Array(256).fill(0x7fff), 112);
    for (const o of white.offset) expect(o).toBeCloseTo(31, 3);
  });
});
