import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Page } from '@playwright/test';
import type { App } from '../src/app';

const here = dirname(fileURLToPath(import.meta.url));

/** A única ROM usada nos testes: o homebrew de primeira parte do repositório. */
export const DEMO_ROM = readFileSync(join(here, '..', 'public', 'demo', 'relevo-demo.gba'));

export type Hooks = {
  app: App;
  ready(): Promise<boolean>;
  openRom(bytes: number[], resume?: boolean): Promise<boolean>;
  exportSave(): Promise<number[]>;
  importSave(bytes: number[], acceptMismatch?: boolean): Promise<string>;
  press(button: string): void;
  release(button: string): void;
  status(): {
    game: boolean; paused: boolean; view: string; showing3d: boolean; recognized: boolean; reason: string;
    roles: string[]; coverage: number; uiSprites: number; frame: number; serial: number;
    romSha256: string | null; profileTiles: number; fps: number; mode: number;
  };
};

declare global {
  interface Window {
    __relevo: Hooks;
  }
}

/** Abre a app com os ganchos de teste e espera pelo emulador. */
export async function openApp(page: Page, query = ''): Promise<void> {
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
