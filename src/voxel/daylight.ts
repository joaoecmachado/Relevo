/** As cores da luz a cada hora do dia, na vista em voxels. */
import type { Daylight } from '../settings';

type Rgb = [number, number, number];

export interface LightPreset {
  /** Direção para onde está o sol (ou a lua): leste, cima, sul. */
  sun: Rgb;
  sunColor: Rgb;
  sky: Rgb;
  bounce: Rgb;
  fog: Rgb;
  zenith: Rgb;
  /** Luz quente à volta da personagem, para a noite se poder jogar. */
  lamp: Rgb;
}

const DAY: LightPreset = {
  sun: [-0.62, 0.86, 0.42],
  sunColor: [0.82, 0.77, 0.66],
  sky: [0.34, 0.4, 0.51],
  bounce: [0.26, 0.245, 0.216],
  fog: [0.6, 0.78, 0.93],
  zenith: [0.2, 0.45, 0.82],
  lamp: [0, 0, 0],
};
const SUNSET: LightPreset = {
  sun: [-0.86, 0.52, 0.36],
  sunColor: [1.05, 0.62, 0.3],
  sky: [0.36, 0.3, 0.46],
  bounce: [0.3, 0.2, 0.2],
  fog: [0.95, 0.55, 0.36],
  zenith: [0.28, 0.24, 0.52],
  lamp: [0.05, 0.03, 0.01],
};
const NIGHT: LightPreset = {
  sun: [-0.5, 0.88, 0.4],
  sunColor: [0.14, 0.2, 0.36],
  sky: [0.1, 0.14, 0.3],
  bounce: [0.06, 0.08, 0.16],
  fog: [0.03, 0.05, 0.13],
  zenith: [0.01, 0.015, 0.05],
  lamp: [0.42, 0.29, 0.14],
};

function blend(a: LightPreset, b: LightPreset, t: number): LightPreset {
  const mix = (x: Rgb, y: Rgb): Rgb => [x[0] + (y[0] - x[0]) * t, x[1] + (y[1] - x[1]) * t, x[2] + (y[2] - x[2]) * t];
  return {
    sun: mix(a.sun, b.sun),
    sunColor: mix(a.sunColor, b.sunColor),
    sky: mix(a.sky, b.sky),
    bounce: mix(a.bounce, b.bounce),
    fog: mix(a.fog, b.fog),
    zenith: mix(a.zenith, b.zenith),
    lamp: mix(a.lamp, b.lamp),
  };
}

/** Horas em que cada luz está no auge; entre elas passa-se de uma para a outra. */
const HOURS: [number, LightPreset][] = [
  [0, NIGHT],
  [5.5, NIGHT],
  [7, SUNSET],
  [9, DAY],
  [17, DAY],
  [19.5, SUNSET],
  [21, NIGHT],
  [24, NIGHT],
];

export function lightAt(mode: Daylight, hour: number): LightPreset {
  if (mode === 'day') return DAY;
  if (mode === 'sunset') return SUNSET;
  if (mode === 'night') return NIGHT;
  const h = ((hour % 24) + 24) % 24;
  const next = HOURS.findIndex(([at]) => at > h);
  const [t0, a] = HOURS[next - 1]!;
  const [t1, b] = HOURS[next]!;
  return blend(a, b, (h - t0) / (t1 - t0));
}

/**
 * A mesma hora com a luz de dois tons do Meadow: dourada ao sol, fria à sombra.
 * As proporções são as dele (ver meadow.ts); a força é a de cada hora. À noite
 * não se aplica: a lua é azul, e dourá-la dava um cinzento.
 */
export function modernLight(p: LightPreset): LightPreset {
  const warm = Math.max(0, Math.min(1, (p.sunColor[0] - p.sunColor[2]) * 8));
  const by = (c: Rgb, k: Rgb): Rgb => [c[0] * (1 + (k[0] - 1) * warm), c[1] * (1 + (k[1] - 1) * warm), c[2] * (1 + (k[2] - 1) * warm)];
  return { ...p, sunColor: by(p.sunColor, [1.22, 1.03, 0.68]), sky: by(p.sky, [0.94, 0.99, 1.06]), bounce: by(p.bounce, [0.98, 1.06, 0.9]), fog: by(p.fog, [0.88, 0.98, 1]), zenith: by(p.zenith, [0.62, 0.78, 0.95]) };
}

/** Dentro de casa a luz é sempre a mesma, mais suave do que a da rua. */
export const INDOOR: LightPreset = { ...DAY, sunColor: [0.62, 0.58, 0.5], sky: [0.46, 0.47, 0.5], bounce: [0.36, 0.34, 0.31], fog: [0, 0, 0], zenith: [0, 0, 0] };
export const CAVE: LightPreset = { ...DAY, sunColor: [0.55, 0.52, 0.5], sky: [0.34, 0.36, 0.46], bounce: [0.24, 0.22, 0.24], fog: [0, 0, 0], zenith: [0, 0, 0] };
