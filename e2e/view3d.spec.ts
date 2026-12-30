import { expect, test } from '@playwright/test';
import { bootRom, comparePng, DEMO_ROM, enterPlay, openApp, pause, resume, runFrames, tap } from './helpers';

const status = (page: import('@playwright/test').Page) => page.evaluate(() => window.__relevo.status());

test.describe('vista 3D', () => {
  test('ecrã reconhecido passa a diorama, o resto fica no 2D original, e a tecla alterna', async ({ page }) => {
    await openApp(page, '&view=3d');
    await bootRom(page, DEMO_ROM);

    // Título: o perfil não o conhece, por isso mostra-se o 2D do core.
    await page.waitForFunction(() => window.__relevo.status().frame > 20);
    let s = await status(page);
    expect(s.view).toBe('3d');
    expect(s.recognized).toBe(false);
    expect(s.showing3d).toBe(false);
    await expect(page.locator('#screen3d')).toBeHidden();
    await expect(page.locator('#screen2d')).toBeVisible();
    await expect(page.locator('#status')).toContainText('2D original');

    // Mapa: reconhecido pelo perfil embutido da demo. Fica em pausa num frame certo.
    await enterPlay(page);
    await runFrames(page, 60);
    await runFrames(page, 1);
    await page.waitForFunction(() => window.__relevo.status().showing3d, null, { timeout: 60_000 });
    s = await status(page);
    expect(s.recognized).toBe(true);
    expect(s.roles).toEqual(['overlay', 'world', 'world', 'world']);
    await expect(page.locator('#screen3d')).toBeVisible();
    await page.waitForTimeout(1500); // deixa o 3D desenhar o frame parado
    const relief = await page.locator('#screen2d').screenshot();

    // Menus e texto: ficam numa camada 2D por cima, com os píxeis exatos do jogo.
    const hud = await page.evaluate(() => {
      const canvas = document.getElementById('hud') as HTMLCanvasElement;
      const data = canvas.getContext('2d')!.getImageData(0, 0, 240, 160).data;
      let band = 0;
      let below = 0;
      for (let y = 0; y < 160; y++) {
        for (let x = 0; x < 240; x++) {
          if (data[(y * 240 + x) * 4 + 3] === 0) continue;
          if (y < 8) band++;
          else if (y >= 16) below++;
        }
      }
      return { band, below, width: canvas.width, height: canvas.height, rendering: getComputedStyle(canvas).imageRendering, hidden: canvas.hidden };
    });
    expect(hud).toMatchObject({ width: 240, height: 160, rendering: 'pixelated', hidden: false, below: 0 });
    expect(hud.band).toBeGreaterThan(240 * 8 * 0.9);

    // A tecla alterna 2D/3D, mesmo com o jogo em pausa, e o 2D é sempre o mesmo.
    await page.keyboard.press('KeyV');
    await page.waitForFunction(() => !window.__relevo.status().showing3d);
    expect((await status(page)).view).toBe('2d');
    await expect(page.locator('#screen3d')).toBeHidden();
    const flat = await page.locator('#screen2d').screenshot();
    const diff = await comparePng(page, flat, relief);
    expect(diff.changed, 'o diorama devia ser bem diferente do 2D').toBeGreaterThan(0.3);
    expect(diff.colors, 'o diorama não devia sair liso').toBeGreaterThan(400);

    await page.keyboard.press('KeyV');
    await page.waitForFunction(() => window.__relevo.status().showing3d);
    await expect(page.locator('#btn-3d')).toHaveAttribute('aria-pressed', 'true');
    await page.click('#btn-2d');
    await page.waitForFunction(() => !window.__relevo.status().showing3d);
    const back = await page.locator('#screen2d').screenshot();
    expect((await comparePng(page, flat, back)).changed, 'o 2D devia voltar tal como era').toBeLessThan(0.002);
    await page.click('#btn-3d');
    await page.waitForFunction(() => window.__relevo.status().showing3d);

    // o Tab continua a servir para andar pelos controlos com o teclado
    const focusBefore = await page.evaluate(() => document.activeElement?.id ?? '');
    await page.keyboard.press('Tab');
    expect(await page.evaluate(() => document.activeElement?.id ?? '')).not.toBe(focusBefore);
    expect((await status(page)).view).toBe('3d');

    // Um menu por cima do mapa não tira o ecrã do 3D; o cursor (um sprite) vai com o menu.
    await tap(page, 'start', 4, 8);
    await runFrames(page, 1);
    await page.waitForTimeout(1200);
    s = await status(page);
    expect(s.showing3d).toBe(true);
    expect(s.uiSprites).toBeGreaterThan(0);
  });

  test('um ecrã que não é de tiles volta ao 2D e o 3D regressa depois, sem erros', async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => {
      if (m.type() === 'error') errors.push(m.text());
    });
    await openApp(page, '&view=3d');
    await bootRom(page, DEMO_ROM);
    await pause(page);
    await runFrames(page, 30);
    await tap(page, 'down', 4, 6); // "SOBRE": um ecrã em modo bitmap
    await tap(page, 'a', 4, 30);
    await resume(page);
    await page.waitForFunction(() => window.__relevo.status().mode === 3);
    await page.waitForTimeout(400);
    let s = await status(page);
    expect(s.showing3d).toBe(false);
    expect(s.reason).toBe('bitmap-mode');
    await expect(page.locator('#screen3d')).toBeHidden();
    await expect(page.locator('#status')).toContainText('não é feito de tiles');

    // de volta ao título e daí para o mapa
    await pause(page);
    await tap(page, 'b', 4, 30);
    await tap(page, 'start', 4, 40);
    await resume(page);
    await page.waitForFunction(() => window.__relevo.status().showing3d, null, { timeout: 60_000 });
    s = await status(page);
    expect(s.recognized).toBe(true);
    expect(errors, 'não devia haver erros na consola').toEqual([]);
  });

  test('em pausa, o 2D mostra o frame atual mesmo quando o canvas do core ficou para trás', async ({ page }) => {
    await openApp(page); // vista 2D
    await bootRom(page, DEMO_ROM);
    await expect(page.locator('#hud')).toBeHidden();

    // avanço frame a frame com o jogo em pausa: o core não redesenha o seu canvas
    await enterPlay(page);
    await runFrames(page, 60);
    await expect(page.locator('#hud')).toBeVisible();
    const different = await page.evaluate(() => {
      const emulator = window.__relevo.app.debug.emulator!;
      emulator.setCapturePixels(true);
      emulator.runFrames(1);
      return new Promise<number>((resolve) =>
        requestAnimationFrame(() =>
          requestAnimationFrame(() => {
            const canvas = document.getElementById('hud') as HTMLCanvasElement;
            const shown = new Uint32Array(canvas.getContext('2d')!.getImageData(0, 0, 240, 160).data.buffer);
            emulator.takeSnapshot();
            const core = new Uint32Array(emulator.pixels.buffer, emulator.pixels.byteOffset, 240 * 160);
            let n = 0;
            for (let i = 0; i < shown.length; i++) if ((shown[i]! & 0xffffff) !== (core[i]! & 0xffffff)) n++;
            resolve(n);
          }),
        ),
      );
    });
    expect(different, 'a imagem parada é igual, pixel a pixel, à que o core desenharia').toBe(0);

    // ao retomar, volta a mandar o canvas do core
    await resume(page);
    await expect(page.locator('#hud')).toBeHidden();
  });

  test('se o browser tirar o contexto gráfico à vista 3D, fica o 2D e a maqueta volta quando ele regressa', async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await openApp(page, '&view=3d');
    await bootRom(page, DEMO_ROM);
    await enterPlay(page);
    await resume(page);
    await page.waitForFunction(() => window.__relevo.status().showing3d, null, { timeout: 60_000 });

    // perde-se o contexto (é o que acontece com pouca memória ou num separador esquecido)
    await page.evaluate(() => {
      const gl = (document.getElementById('screen3d') as HTMLCanvasElement).getContext('webgl2')!;
      (window as unknown as { __lose: WEBGL_lose_context }).__lose = gl.getExtension('WEBGL_lose_context')!;
      (window as unknown as { __lose: WEBGL_lose_context }).__lose.loseContext();
    });
    await page.waitForFunction(() => !window.__relevo.status().showing3d);
    expect(await page.evaluate(() => window.__relevo.has3d())).toBe(false);
    await expect(page.locator('#screen3d')).toBeHidden();
    await expect(page.locator('#btn-3d')).toBeDisabled();
    const frame = (await status(page)).frame;
    await page.waitForFunction((f) => window.__relevo.status().frame > f + 20, frame); // o jogo continua, em 2D

    // o contexto volta: a maqueta é refeita
    await page.evaluate(() => (window as unknown as { __lose: WEBGL_lose_context }).__lose.restoreContext());
    await page.waitForFunction(() => window.__relevo.has3d());
    await page.waitForFunction(() => window.__relevo.status().showing3d, null, { timeout: 60_000 });
    await expect(page.locator('#btn-3d')).toBeEnabled();
    await page.waitForTimeout(1500);
    const shot = await page.locator('#screen2d').screenshot();
    expect((await comparePng(page, shot, shot)).colors, 'a maqueta refeita desenha-se').toBeGreaterThan(400);
    expect(errors).toEqual([]);
  });
});
