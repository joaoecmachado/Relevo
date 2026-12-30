import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Page } from '@playwright/test';
import type { App } from '../src/app';

const here = dirname(fileURLToPath(import.meta.url));

/** A única ROM usada nos testes: o homebrew de primeira parte do repositório. */
export const DEMO_ROM = readFileSync(join(here, '..', 'public', 'demo', 'relevo-demo.gba'));

/**
 * A mesma demo com um byte reservado do cabeçalho alterado: o jogo é igual,
 * mas o SHA-256 é outro, por isso a app não lhe conhece nenhum perfil.
 */
export const UNKNOWN_ROM = (() => {
  const rom = Uint8Array.from(DEMO_ROM);
  rom[0xbe] = 7;
  return rom;
})();

export type Hooks = {
  app: App;
  ready(): Promise<boolean>;
  openRom(bytes: number[], resume?: boolean): Promise<boolean>;
  exportSave(): Promise<number[]>;
  importSave(bytes: number[], acceptMismatch?: boolean): Promise<string>;
  addFiles(files: { name: string; bytes: number[] }[]): Promise<void>;
  leave(): Promise<void>;
  setCheats(cheats: { id: string; name: string; code: string; enabled: boolean }[]): boolean;
  importSav(bytes: number[]): boolean;
  report(): string;
  layout(): { immersive: string; stage: { x: number; y: number; width: number; height: number }; game: { x: number; y: number; width: number; height: number } };
  webgl2(): boolean;
  has3d(): boolean;
  perf(): { decode: number; scene: number; draw: number; autoQuality: string; calls?: number; triangles?: number; width?: number; height?: number; quality?: string };
  profileJson(): { format: string; version: number; rom: { sha256: string }; settings?: Record<string, unknown>; tiles: Record<string, Record<string, unknown>> } | null;
  press(button: string): void;
  release(button: string): void;
  view3d(): {
    camera: string; wide: boolean; bounds: number[]; player: { found: boolean; x: number; y: number; vx: number; vy: number };
    eye: number[]; crane: number; lead: number;
  } | null;
  setCamera(camera: 'follow' | 'model'): void;
  status(): {
    game: boolean; paused: boolean; view: string; camera: string; showing3d: boolean; recognized: boolean; reason: string;
    roles: string[]; coverage: number; uiSprites: number; frame: number; serial: number;
    romSha256: string | null; profileTiles: number; fps: number; mode: number;
  };
};

declare global {
  interface Window {
    __relevo: Hooks;
  }
}

/**
 * Abre a app com os ganchos de teste e espera pelo emulador. Por omissão fica
 * na vista 2D, para os testes que não precisam do 3D não o pagarem (nos
 * testes o WebGL corre em software).
 */
export async function openApp(page: Page, query = '&view=2d'): Promise<void> {
  // os testes que não dizem que câmara querem ficam com a maqueta
  if (!query.includes('camera=')) query += '&camera=model';
  await page.goto(`/?hooks=1&lang=pt${query}`);
  await page.waitForFunction(() => window.__relevo !== undefined);
  await page.evaluate(() => window.__relevo.ready());
}

/** Arranca uma ROM a partir de bytes, sem retomar autosaves, e espera pelo primeiro frame. */
export async function bootRom(page: Page, rom: Uint8Array, resume = false): Promise<void> {
  const ok = await page.evaluate(([bytes, r]) => window.__relevo.openRom(bytes as number[], r as boolean), [Array.from(rom), resume] as const);
  if (!ok) throw new Error('a ROM não arrancou');
  await page.waitForFunction(() => {
    const s = window.__relevo.status();
    return s.game && s.frame > 2;
  });
}

/** Abre o menu num separador. */
export async function openMenu(page: Page, tab: 'game' | 'picture' | 'controls' | 'cheats' | 'files' | 'about'): Promise<void> {
  await page.click('#btn-menu');
  await page.click(`#tabs [data-tab="${tab}"]`);
}

/**
 * Com o jogo em pausa, carrega num botão durante `hold` frames e deixa passar
 * mais `after`. Tudo em frames exatos, para os testes serem determinísticos.
 */
export async function tap(page: Page, button: string, hold = 4, after = 12): Promise<void> {
  await page.evaluate(
    ([b, h, a]) => {
      const { app, press, release } = window.__relevo;
      const emulator = app.debug.emulator!;
      press(b as string);
      emulator.runFrames(h as number);
      release(b as string);
      emulator.runFrames(a as number);
    },
    [button, hold, after] as const,
  );
}

export async function runFrames(page: Page, count: number): Promise<void> {
  await page.evaluate((n) => window.__relevo.app.debug.emulator!.runFrames(n), count);
}

export async function pause(page: Page): Promise<void> {
  await page.evaluate(() => window.__relevo.app.debug.emulator!.pause());
}

/** Resumo do estado do jogo: RAM de trabalho, vídeo, save do cartucho e save state. */
export async function fingerprint(page: Page): Promise<{ ram: string; video: string; cart: string; state: string; frame: number }> {
  return page.evaluate(async () => {
    const emulator = window.__relevo.app.debug.emulator!;
    const hex = async (bytes: Uint8Array | null) => {
      if (!bytes) return 'none';
      const copy = new Uint8Array(bytes.length);
      copy.set(bytes);
      const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', copy));
      return Array.from(digest, (b) => b.toString(16).padStart(2, '0')).join('');
    };
    // Os save states saem idênticos byte a byte, exceto a contabilidade de tempo
    // dos canais de som 1 e 2 (0x130-0x153), que o core recalcula ao carregar.
    const state = emulator.saveState();
    state?.fill(0, 0x130, 0x154);
    emulator.takeSnapshotNow();
    const s = emulator.snapshot;
    const video = new Uint8Array(s.vram.length + 1024 + 1024 + 0x60);
    video.set(s.vram, 0);
    video.set(new Uint8Array(s.pal.buffer, s.pal.byteOffset, 1024), s.vram.length);
    video.set(new Uint8Array(s.oam.buffer, s.oam.byteOffset, 1024), s.vram.length + 1024);
    video.set(new Uint8Array(s.io.buffer, s.io.byteOffset, 0x60), s.vram.length + 2048);
    return {
      ram: await hex(emulator.readWorkRam()),
      video: await hex(video),
      cart: await hex(emulator.getCartSave()),
      state: await hex(state),
      frame: emulator.frameCounter(),
    };
  });
}

/** Leva a demo do título até ao jogo, anda, e grava no cartucho pelo menu de pausa. */
export async function playAndSaveInGame(page: Page): Promise<void> {
  await pause(page);
  await runFrames(page, 30);
  await tap(page, 'start', 4, 40); // título -> jogo (com o fade de entrada)
  await page.evaluate(() => window.__relevo.press('right'));
  await runFrames(page, 90);
  await page.evaluate(() => window.__relevo.release('right'));
  await page.evaluate(() => window.__relevo.press('down'));
  await runFrames(page, 40);
  await page.evaluate(() => window.__relevo.release('down'));
  await tap(page, 'start', 4, 8); // menu de pausa
  await tap(page, 'down', 4, 8); // "GUARDAR"
  await tap(page, 'a', 4, 20); // grava na SRAM
  await tap(page, 'a', 4, 20); // fecha o aviso
}

/** Do arranque até ao mapa do jogo, em frames exatos e com a emulação em pausa. */
export async function enterPlay(page: Page): Promise<void> {
  await pause(page);
  await runFrames(page, 30);
  await tap(page, 'start', 4, 40);
}

export async function resume(page: Page): Promise<void> {
  await page.evaluate(() => window.__relevo.app.debug.emulator!.resume());
}

/** Centro, em píxeis da página, do tile (tx, ty) do ecrã do jogo (30 x 20 tiles). */
export async function tilePoint(page: Page, tx: number, ty: number): Promise<{ x: number; y: number }> {
  const box = (await page.locator('#screen2d').boundingBox())!;
  return { x: box.x + ((tx * 8 + 4) / 240) * box.width, y: box.y + ((ty * 8 + 4) / 160) * box.height };
}

/**
 * Compara duas capturas PNG do mesmo tamanho: devolve a fração de píxeis que
 * diferem a sério e quantas cores distintas tem a segunda.
 */
export async function comparePng(page: Page, a: Buffer, b: Buffer, threshold = 48): Promise<{ changed: number; colors: number }> {
  return page.evaluate(
    async ([a64, b64, limit]) => {
      const load = async (b64: unknown) => {
        const bytes = Uint8Array.from(atob(b64 as string), (c) => c.charCodeAt(0));
        const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
        const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
        const ctx = canvas.getContext('2d')!;
        ctx.drawImage(bitmap, 0, 0);
        return ctx.getImageData(0, 0, bitmap.width, bitmap.height);
      };
      const ia = await load(a64);
      const ib = await load(b64);
      if (ia.width !== ib.width || ia.height !== ib.height) return { changed: 1, colors: 0 };
      let changed = 0;
      const colors = new Set<number>();
      for (let i = 0; i < ia.data.length; i += 4) {
        const d = Math.abs(ia.data[i]! - ib.data[i]!) + Math.abs(ia.data[i + 1]! - ib.data[i + 1]!) + Math.abs(ia.data[i + 2]! - ib.data[i + 2]!);
        if (d > (limit as number)) changed++;
        colors.add((ib.data[i]! << 16) | (ib.data[i + 1]! << 8) | ib.data[i + 2]!);
      }
      return { changed: changed / (ia.data.length / 4), colors: colors.size };
    },
    [a.toString('base64'), b.toString('base64'), threshold] as const,
  );
}

/**
 * Posição do jogador no mapa da demo, lida da memória de vídeo: o sprite 1
 * (posição no ecrã) mais o deslocamento do fundo 2 (a câmara).
 */
export async function playerPosition(page: Page): Promise<{ x: number; y: number }> {
  return page.evaluate(() => {
    const emulator = window.__relevo.app.debug.emulator!;
    emulator.takeSnapshotNow();
    const s = emulator.snapshot;
    const x = s.oam[4 + 1]! & 0x1ff;
    const y = s.oam[4]! & 0xff;
    return { x: (x + s.io[0x18 >> 1]!) & 0x1ff, y: (y + s.io[0x1a >> 1]!) & 0x1ff };
  });
}

/** Pausa, reinicia o jogo e deixa-o no frame zero: a partir daqui tudo é frame a frame. */
export async function restartPaused(page: Page): Promise<void> {
  await page.evaluate(() => {
    const emulator = window.__relevo.app.debug.emulator!;
    emulator.pause();
    emulator.reset();
  });
  await page.waitForFunction(() => window.__relevo.app.debug.emulator!.frameCounter() === 0);
}

/** Espera que a página desenhe (e leia os comandos) pelo menos mais uma vez. */
export async function nextTick(page: Page): Promise<void> {
  await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
}
