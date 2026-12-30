import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { bootRom, DEMO_ROM, enterPlay, nextTick, openApp, pause, playerPosition, runFrames } from './helpers';

const status = (page: Page) => page.evaluate(() => window.__relevo.status());

test.describe('toque', () => {
  test.use({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true });

  test('os botões no ecrã comandam o jogo, com vários dedos ao mesmo tempo', async ({ page }) => {
    await openApp(page);
    // sem jogo aberto não há botões de jogo, e a página cabe no ecrã
    await expect(page.locator('#pad')).toBeHidden();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    await page.tap('#btn-demo');
    await page.waitForFunction(() => window.__relevo.status().game && window.__relevo.status().frame > 2);
    await expect(page.locator('#pad')).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    for (const key of ['a', 'b', 'l', 'r', 'start', 'select']) {
      const box = (await page.locator(`#pad [data-btn="${key}"]`).boundingBox())!;
      expect(box.x, `botão ${key} dentro do ecrã`).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(390);
      expect(box.y + box.height).toBeLessThanOrEqual(844);
      expect(Math.min(box.width, box.height), `botão ${key} com tamanho para um dedo`).toBeGreaterThanOrEqual(32);
    }

    await pause(page);
    await runFrames(page, 30);
    const cdp = await page.context().newCDPSession(page);
    type Point = { x: number; y: number; id: number };
    const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', touchPoints: Point[]) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints });
    const center = async (selector: string) => {
      const box = (await page.locator(selector).boundingBox())!;
      return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    };

    // Start: do título para o jogo
    const start = await center('#pad [data-btn="start"]');
    await touch('touchStart', [{ ...start, id: 1 }]);
    await expect(page.locator('#pad [data-btn="start"]')).toHaveAttribute('data-down', 'true');
    await runFrames(page, 4);
    await touch('touchEnd', []);
    await expect(page.locator('#pad [data-btn="start"]')).toHaveAttribute('data-down', 'false');
    await runFrames(page, 60);
    await nextTick(page);
    expect((await status(page)).recognized, 'o Start devia ter levado ao mapa').toBe(true);

    // cruzeta para a direita com um dedo, B com outro
    const before = await playerPosition(page);
    const dpad = (await page.locator('#dpad').boundingBox())!;
    const right = { x: dpad.x + dpad.width * 0.86, y: dpad.y + dpad.height * 0.5 };
    const down = { x: dpad.x + dpad.width * 0.5, y: dpad.y + dpad.height * 0.86 };
    const b = await center('#pad [data-btn="b"]');
    await touch('touchStart', [{ ...right, id: 1 }]);
    await touch('touchStart', [{ ...right, id: 1 }, { ...b, id: 2 }]);
    await expect(page.locator('#dpad')).toHaveAttribute('data-right', 'true');
    await expect(page.locator('#pad [data-btn="b"]')).toHaveAttribute('data-down', 'true');
    await runFrames(page, 40);
    const middle = await playerPosition(page);
    expect(middle.x, 'andou para a direita').toBeGreaterThan(before.x + 8);
    expect(middle.y).toBe(before.y);

    // o dedo desliza da direita para baixo sem levantar
    await touch('touchMove', [{ ...down, id: 1 }, { ...b, id: 2 }]);
    await expect(page.locator('#dpad')).toHaveAttribute('data-right', 'false');
    await expect(page.locator('#dpad')).toHaveAttribute('data-down', 'true');
    await runFrames(page, 40);
    await touch('touchEnd', []);
    await expect(page.locator('#dpad')).toHaveAttribute('data-down', 'false');
    await expect(page.locator('#pad [data-btn="b"]')).toHaveAttribute('data-down', 'false');
    // (a posição no ecrã anda um frame atrás da do jogo: daí a folga de 1 píxel)
    await runFrames(page, 2);
    const after = await playerPosition(page);
    expect(after.y, 'andou para baixo').toBeGreaterThan(middle.y + 8);
    expect(Math.abs(after.x - middle.x), 'já não andou para a direita').toBeLessThanOrEqual(1);

    // depois de levantar os dedos o jogo já não vê nenhum botão
    await runFrames(page, 20);
    expect(await playerPosition(page)).toEqual(after);
  });
});

test.describe('comando', () => {
  test('um comando de disposição standard comanda o jogo, alterna a vista e pausa', async ({ page }) => {
    // Não há comando físico nos testes: simula-se o que a Gamepad API devolveria.
    await page.addInitScript(() => {
      const pad = {
        connected: true,
        id: 'Comando de teste (STANDARD GAMEPAD)',
        index: 0,
        mapping: 'standard',
        timestamp: 0,
        axes: [0, 0, 0, 0],
        buttons: Array.from({ length: 17 }, () => ({ pressed: false, touched: false, value: 0 })),
      };
      (window as unknown as { __pad: typeof pad }).__pad = pad;
      Object.defineProperty(navigator, 'getGamepads', { value: () => [pad, null, null, null] });
    });
    type FakePad = { axes: number[]; buttons: { pressed: boolean; value: number }[] };
    const button = async (index: number, pressed: boolean) => {
      await page.evaluate(
        ([i, p]) => {
          const pad = (window as unknown as { __pad: FakePad }).__pad;
          pad.buttons[i as number]!.pressed = p as boolean;
          pad.buttons[i as number]!.value = p ? 1 : 0;
        },
        [index, pressed] as const,
      );
      await nextTick(page);
    };
    const axis = async (index: number, value: number) => {
      await page.evaluate(([i, v]) => ((window as unknown as { __pad: FakePad }).__pad.axes[i as number] = v as number), [index, value] as const);
      await nextTick(page);
    };

    await openApp(page);
    await bootRom(page, DEMO_ROM);
    await pause(page);
    await runFrames(page, 30);

    await button(9, true); // Start
    await runFrames(page, 4);
    await button(9, false);
    await runFrames(page, 60);
    await nextTick(page);
    expect((await status(page)).recognized, 'o Start do comando devia ter levado ao mapa').toBe(true);

    const before = await playerPosition(page);
    await axis(0, 0.9); // manípulo esquerdo para a direita
    await runFrames(page, 40);
    await axis(0, 0);
    const middle = await playerPosition(page);
    expect(middle.x).toBeGreaterThan(before.x + 8);
    await button(13, true); // cruzeta para baixo
    await runFrames(page, 40);
    await button(13, false);
    await runFrames(page, 2);
    const after = await playerPosition(page);
    expect(after.y).toBeGreaterThan(middle.y + 8);
    await runFrames(page, 20);
    expect(await playerPosition(page), 'largar tudo pára o jogador').toEqual(after);

    // o botão de cima alterna 2D/3D uma vez por pressão, não a cada frame
    expect((await status(page)).view).toBe('2d');
    await button(3, true);
    expect((await status(page)).view).toBe('3d');
    await nextTick(page);
    expect((await status(page)).view).toBe('3d');
    await button(3, false);
    await button(3, true);
    expect((await status(page)).view).toBe('2d');
    await button(3, false);

    // o botão central pausa e retoma
    expect((await status(page)).paused).toBe(true);
    await button(16, true);
    expect((await status(page)).paused).toBe(false);
    await button(16, false);
    await button(16, true);
    expect((await status(page)).paused).toBe(true);
  });
});

test.describe('desempenho', () => {
  test('o trabalho por frame no processador cabe com folga nos 16,7 ms de um frame a 60 fps', async ({ page }) => {
    await openApp(page, '&view=3d');
    await bootRom(page, DEMO_ROM);
    await enterPlay(page);
    await runFrames(page, 60);
    await runFrames(page, 1);
    await page.waitForFunction(() => window.__relevo.status().showing3d, null, { timeout: 60_000 });

    const ms = await page.evaluate(() => {
      const { app } = window.__relevo;
      const { emulator, frame, analysis, diorama } = app.debug;
      const internals = app as unknown as { reanalyze(): void; drawHud(): void };
      // a melhor de três séries, para não medir o ruído da máquina
      const time = (fn: () => void, n = 120) => {
        let best = Infinity;
        for (let r = 0; r < 3; r++) {
          const t = performance.now();
          for (let i = 0; i < n; i++) fn();
          best = Math.min(best, (performance.now() - t) / n);
        }
        return best;
      };
      return {
        snapshot: time(() => emulator!.takeSnapshotNow()),
        decode: time(() => frame.decode(emulator!.snapshot)),
        analyze: time(() => internals.reanalyze()),
        update: time(() => diorama!.update(frame, analysis, emulator!.snapshot)),
        hud: time(() => internals.drawHud()),
      };
    });
    const total = ms.snapshot + ms.decode + ms.analyze + ms.update + ms.hud;
    console.log(`trabalho por frame no processador: ${total.toFixed(2)} ms`, JSON.stringify(ms, (_, v) => (typeof v === 'number' ? Math.round(v * 1000) / 1000 : v)));
    expect(total, 'leitura, descodificação, análise e atualização da cena').toBeLessThan(5);

    await page.waitForTimeout(1500);
    const perf = await page.evaluate(() => window.__relevo.perf());
    console.log('custo de desenho por frame:', JSON.stringify(perf));
    expect(perf.calls!, 'chamadas de desenho por frame, todas as passagens').toBeLessThan(60);
    expect(perf.triangles!, 'triângulos por frame, todas as passagens').toBeLessThan(250_000);
  });
});
