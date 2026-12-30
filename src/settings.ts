/** Definições da app, guardadas neste dispositivo. */
import { store } from './saves/store';

export type Quality = 'auto' | 'high' | 'medium' | 'low';

export interface Effects {
  shadows: boolean;
  ao: boolean;
  reflections: boolean;
  wind: boolean;
  fog: boolean;
  dof: boolean;
}

export interface Settings {
  view: '2d' | '3d';
  autoResume: boolean;
  autoGuess: boolean;
  quality: Quality;
  fx: Effects;
  showFps: boolean;
  volume: number;
  /** null = decidir pelo tipo de dispositivo */
  showPad: boolean | null;
}

export function defaultSettings(): Settings {
  // quem pede menos movimento ao sistema começa sem vento (pode ligá-lo no menu)
  const calm = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
  return {
    view: '3d',
    autoResume: true,
    autoGuess: true,
    quality: 'auto',
    fx: { shadows: true, ao: true, reflections: true, wind: !calm, fog: true, dof: true },
    showFps: false,
    volume: 0.8,
    showPad: null,
  };
}

const KEY = 'app';

export async function loadSettings(): Promise<Settings> {
  const base = defaultSettings();
  try {
    const saved = await store.getSetting<Partial<Settings>>(KEY);
    if (saved && typeof saved === 'object') {
      return { ...base, ...saved, fx: { ...base.fx, ...(saved.fx ?? {}) } };
    }
  } catch {
    /* sem IndexedDB: ficam as definições por omissão */
  }
  return base;
}

export function saveSettings(settings: Settings): void {
  void store.putSetting(KEY, settings).catch(() => undefined);
}
