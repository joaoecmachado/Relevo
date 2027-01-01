/** Definições da app, guardadas neste dispositivo. */
import type { KeyBinds, PadBinds } from './input/actions';
import { store } from './saves/store';

export type Quality = 'auto' | 'high' | 'medium' | 'low';

export interface Effects {
  shadows: boolean;
  ao: boolean;
  reflections: boolean;
  wind: boolean;
  fog: boolean;
  dof: boolean;
  /** Luz, água e céu adaptados do Meadow, na vista em voxels. */
  modern: boolean;
}

/** Câmara da vista 3D por perfis: baixa e atrás da personagem, ou a maqueta vista de cima. */
export type CameraChoice = 'follow' | 'model';
/** Luz da vista em voxels: fixa, ou conforme as horas do dispositivo. */
export type Daylight = 'day' | 'sunset' | 'night' | 'clock';
export type Filter = 'sharp' | 'smooth' | 'lcd';
export type Orientation = 'landscape' | 'portrait';
/** Desvio de cada botão do ecrã, em percentagem da largura e da altura da janela. */
export type PadLayout = Record<string, [number, number]>;

export interface Settings {
  view: '2d' | '3d';
  camera: CameraChoice;
  autoResume: boolean;
  autoGuess: boolean;
  quality: Quality;
  fx: Effects;
  showFps: boolean;
  volume: number;
  /** Sem som, sem perder o volume escolhido. */
  muted: boolean;
  /** null = decidir pelo tipo de dispositivo */
  showPad: boolean | null;
  speed: number;
  rewind: boolean;
  filter: Filter;
  colors: boolean;
  integer: boolean;
  /** Inclinação da câmara dos voxels: graus entre o chão e a direção em que ela olha. */
  tilt: number;
  /** Distância da câmara dos voxels, em percentagem. */
  zoom: number;
  light: Daylight;
  padSize: number;
  padOpacity: number;
  padLayout: Record<Orientation, PadLayout>;
  keys: KeyBinds;
  pad: PadBinds;
}

export function defaultSettings(): Settings {
  // quem pede menos movimento ao sistema começa sem vento (pode ligá-lo no menu)
  const calm = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
  return {
    view: '3d',
    camera: 'follow',
    autoResume: true,
    autoGuess: true,
    quality: 'auto',
    fx: { shadows: true, ao: true, reflections: true, wind: !calm, fog: true, dof: true, modern: true },
    showFps: false,
    volume: 0.8,
    muted: false,
    showPad: null,
    speed: 3,
    rewind: true,
    filter: 'sharp',
    colors: false,
    integer: false,
    tilt: 42,
    zoom: 100,
    light: 'day',
    padSize: 100,
    padOpacity: 55,
    padLayout: { landscape: {}, portrait: {} },
    keys: {},
    pad: {},
  };
}

const KEY = 'app';

export async function loadSettings(): Promise<Settings> {
  const base = defaultSettings();
  try {
    const saved = await store.getSetting<Partial<Settings>>(KEY);
    if (saved && typeof saved === 'object') {
      const merged: Settings = {
        ...base,
        ...saved,
        fx: { ...base.fx, ...(saved.fx ?? {}) },
        padLayout: { ...base.padLayout, ...(saved.padLayout ?? {}) },
      };
      if (merged.camera !== 'follow' && merged.camera !== 'model') merged.camera = base.camera;
      return merged;
    }
  } catch {
    /* sem IndexedDB: ficam as definições por omissão */
  }
  return base;
}

export function saveSettings(settings: Settings): void {
  void store.putSetting(KEY, settings).catch(() => undefined);
}
