import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { bootRom, DEMO_ROM, openApp, pause, runFrames, tap } from './helpers';

/**
 * A reconstrução parte da descodificação de tilemaps, camadas e sprites.
 * Aqui compara-se essa descodificação, composta em 2D por software, com os
 * píxeis que o próprio core desenhou para o mesmo frame.
 */
async function compareWithCore(page: Page): Promise<{ different: number; firstAt: string; mode: number }> {
  return page.evaluate(() => {
    const { emulator, frame } = window.__relevo.app.debug;
    const emu = emulator!;
    emu.setCapturePixels(true);
    emu.runFrames(1);
    const serial = emu.takeSnapshot();
    if (!serial) throw new Error('sem instantâneo');
    frame.decode(emu.snapshot);
    const mine = new Uint32Array(240 * 160);
    frame.compose(mine, { backdrop: true, layers: [1, 1, 1, 1], sprite: () => true });
    const core = new Uint32Array(emu.pixels.buffer, emu.pixels.byteOffset, 240 * 160);
    let different = 0;
    let firstAt = '';
    for (let i = 0; i < mine.length; i++) {
      if ((mine[i]! & 0xffffff) !== (core[i]! & 0xffffff)) {
        if (!firstAt) firstAt = `${i % 240},${(i / 240) | 0}: ${(mine[i]! & 0xffffff).toString(16)} vs ${(core[i]! & 0xffffff).toString(16)}`;
        different++;
      }
    }
    return { different, firstAt, mode: frame.regs.mode };
  });
}

test.describe('descodificação de vídeo', () => {
  test('coincide pixel a pixel com o 2D do core em todos os ecrãs de tiles da demo', async ({ page }) => {
    await openApp(page);
    await bootRom(page, DEMO_ROM);
    await pause(page);
    await runFrames(page, 30);

    // ecrã de título: duas camadas de texto, uma com scroll
    expect(await compareWithCore(page), 'título').toMatchObject({ different: 0 });

    // entrada no jogo, a meio do fade (efeito de brilho)
    await tap(page, 'start', 4, 5);
    expect(await compareWithCore(page), 'fade').toMatchObject({ different: 0 });
    await runFrames(page, 40);

    // mapa: chão, copas, texto, sprites normais e com rotação
    for (let i = 0; i < 6; i++) {
      await page.evaluate((b) => window.__relevo.press(b), i % 2 ? 'down' : 'right');
      await runFrames(page, 23);
      await page.evaluate((b) => window.__relevo.release(b), i % 2 ? 'down' : 'right');
      expect(await compareWithCore(page), `mapa ${i}`).toMatchObject({ different: 0 });
    }

    // menu de pausa, com o cursor que é um sprite à frente do texto
    await tap(page, 'start', 4, 6);
    expect(await compareWithCore(page), 'pausa').toMatchObject({ different: 0 });
    await tap(page, 'b', 4, 6);

    // caixa de diálogo
    await page.evaluate(() => window.__relevo.press('left'));
    await runFrames(page, 60);
    await page.evaluate(() => window.__relevo.release('left'));
    expect(await compareWithCore(page), 'depois de andar').toMatchObject({ different: 0 });

    // controlo negativo: com a paleta do instantâneo trocada, a comparação tem de dar por isso
    const broken = await page.evaluate(() => {
      const { emulator, frame } = window.__relevo.app.debug;
      const emu = emulator!;
      emu.setCapturePixels(true);
      emu.runFrames(1);
      emu.takeSnapshot();
      const palette = emu.snapshot.pal;
      for (let i = 0; i < palette.length; i++) palette[i] = palette[i]! ^ 0x4210;
      frame.decode(emu.snapshot);
      const mine = new Uint32Array(240 * 160);
      frame.compose(mine, { backdrop: true, layers: [1, 1, 1, 1], sprite: () => true });
      const core = new Uint32Array(emu.pixels.buffer, emu.pixels.byteOffset, 240 * 160);
      let different = 0;
      for (let i = 0; i < mine.length; i++) if ((mine[i]! & 0xffffff) !== (core[i]! & 0xffffff)) different++;
      return different;
    });
    expect(broken, 'a comparação deteta uma descodificação errada').toBeGreaterThan(240 * 160 * 0.9);
  });

  test('um ecrã em modo bitmap não é reconhecido e fica em 2D', async ({ page }) => {
    await openApp(page);
    await bootRom(page, DEMO_ROM);
    await pause(page);
    await runFrames(page, 30);
    await tap(page, 'down', 4, 6); // "SOBRE"
    await tap(page, 'a', 4, 30);
    await page.evaluate(() => window.__relevo.app.debug.emulator!.resume());
    await page.waitForFunction(() => window.__relevo.status().mode === 3);
    const status = await page.evaluate(() => window.__relevo.status());
    expect(status.recognized).toBe(false);
    expect(status.reason).toBe('bitmap-mode');
    expect(status.showing3d).toBe(false);
  });
});
