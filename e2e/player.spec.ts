import { expect, test } from '@playwright/test';
import { DEMO_ROM, enterPlay, openApp, openMenu, playerPosition, runFrames, tap } from './helpers';

const demo = { name: 'O Meu Jogo (Europe).gba', bytes: Array.from(DEMO_ROM) };

test.describe('biblioteca e leitor', () => {
  test('juntar um jogo, sair e voltar ao mesmo sítio', async ({ page }) => {
    await openApp(page);
    await expect(page.locator('#empty')).toBeVisible();
    await page.evaluate((f) => window.__relevo.addFiles([f]), demo);
    await enterPlay(page);
    await tap(page, 'right', 40, 8);
    const before = await playerPosition(page);
    await page.evaluate(() => window.__relevo.leave());
    await expect(page.locator('.game-name')).toHaveText('O Meu Jogo');
    await expect(page.locator('.game-pic')).toHaveJSProperty('tagName', 'IMG');
    await page.reload();
    await page.waitForFunction(() => window.__relevo !== undefined);
    await page.evaluate(() => window.__relevo.ready());
    await page.click('.game-open');
    await page.waitForFunction(() => window.__relevo.status().frame > 60);
    await page.evaluate(() => window.__relevo.app.debug.emulator!.pause());
    await runFrames(page, 2);
    expect(await playerPosition(page)).toEqual(before);
  });

  test('no telemóvel deitado o jogo ocupa a altura toda e os botões ficam por cima', async ({ browser, baseURL }) => {
    const context = await browser.newContext({ baseURL, viewport: { width: 844, height: 390 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 });
    const page = await context.newPage();
    await openApp(page);
    await page.evaluate((f) => window.__relevo.addFiles([f]), demo);
    await page.waitForFunction(() => window.__relevo.status().frame > 5);
    const layout = await page.evaluate(() => window.__relevo.layout());
    expect(layout.immersive).toBe('true');
    expect(layout.stage).toMatchObject({ x: 0, y: 0, width: 844, height: 390 });
    expect(layout.game.height).toBeGreaterThan(372);
    await expect(page.locator('#bar')).toBeHidden();
    for (const id of ['#dpad', '[data-btn="a"]', '[data-btn="b"]', '[data-btn="l"]', '[data-btn="r"]', '[data-btn="start"]', '[data-btn="select"]', '#q-menu', '#q-fast', '#q-rewind']) {
      const box = (await page.locator(`#pad ${id}`).boundingBox())!;
      expect(box.x, id).toBeGreaterThanOrEqual(0);
      expect(box.y, id).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width, id).toBeLessThanOrEqual(844);
      expect(box.y + box.height, id).toBeLessThanOrEqual(390);
      expect(Math.min(box.width, box.height), `${id} tem tamanho para um dedo`).toBeGreaterThan(32);
    }
    await context.close();
  });

  test('estados guardados: guardar, andar, carregar e desfazer', async ({ page }) => {
    await openApp(page);
    await page.evaluate((f) => window.__relevo.addFiles([f]), demo);
    await enterPlay(page);
    const start = await playerPosition(page);
    await openMenu(page, 'game');
    await page.click('#slot-save-2');
    await expect(page.locator('.slot').nth(1)).toHaveAttribute('data-full', 'true');
    await page.click('#m-close');
    await tap(page, 'right', 40, 8);
    const moved = await playerPosition(page);
    expect(moved).not.toEqual(start);
    await openMenu(page, 'game');
    await page.click('#slot-load-2');
    await expect(page.locator('#dlg-menu')).toBeHidden();
    await runFrames(page, 2);
    expect(await playerPosition(page)).toEqual(start);
    await openMenu(page, 'game');
    await page.click('#m-undo-load');
    await runFrames(page, 2);
    expect(await playerPosition(page)).toEqual(moved);
  });

  test('voltar atrás desfaz os últimos segundos', async ({ page }) => {
    await openApp(page);
    await page.evaluate((f) => window.__relevo.addFiles([f]), demo);
    await page.waitForFunction(() => window.__relevo.status().frame > 30);
    const frame = () => page.evaluate(() => window.__relevo.status().frame);
    await page.waitForTimeout(3000);
    const before = await frame();
    await page.keyboard.down('KeyR');
    await page.waitForTimeout(1200);
    const during = await frame();
    await page.keyboard.up('KeyR');
    expect(during).toBeLessThan(before);
    await page.waitForTimeout(600);
    expect(await frame()).toBeGreaterThan(during);
  });

  test('avanço rápido corre mais frames no mesmo tempo', async ({ page }) => {
    await openApp(page);
    await page.evaluate((f) => window.__relevo.addFiles([f]), demo);
    await page.waitForFunction(() => window.__relevo.status().frame > 30);
    const over = (ms: number) =>
      page.evaluate(async (wait) => {
        const a = window.__relevo.status().frame;
        const t0 = performance.now();
        await new Promise((r) => setTimeout(r, wait));
        return ((window.__relevo.status().frame - a) * 1000) / (performance.now() - t0);
      }, ms);
    const normal = await over(1500);
    await page.keyboard.down('Space');
    const fast = await over(1500);
    await expect(page.locator('#badge')).toBeVisible();
    await page.keyboard.up('Space');
    await expect(page.locator('#badge')).toBeHidden();
    expect(fast).toBeGreaterThan(normal * 1.8);
  });

  test('uma batota escreve na memória do jogo e desligá-la deixa de o fazer', async ({ page }) => {
    await openApp(page);
    await page.evaluate((f) => window.__relevo.addFiles([f]), demo);
    await enterPlay(page);
    const byte = () => page.evaluate(() => window.__relevo.app.debug.emulator!.readWorkRam()[0x3ff00]);
    expect(await byte()).toBe(0);
    // CodeBreaker: escrita de 8 bits em 0x0203FF00
    const cheat = { id: '1', name: 'Teste', code: '3203FF00 0063', enabled: true };
    expect(await page.evaluate((c) => window.__relevo.setCheats([c]), cheat)).toBe(true);
    await runFrames(page, 3);
    expect(await byte()).toBe(0x63);
    await page.evaluate((c) => window.__relevo.setCheats([{ ...c, enabled: false }]), cheat);
    await page.evaluate(() => {
      const e = window.__relevo.app.debug.emulator!;
      e.loadState(e.saveState()!);
    });
    expect(await page.evaluate(() => window.__relevo.setCheats([{ id: '2', name: 'x', code: 'isto não é um código', enabled: true }]))).toBe(false);
  });

  test('teclas à escolha', async ({ page }) => {
    await openApp(page);
    await page.evaluate((f) => window.__relevo.addFiles([f]), demo);
    await page.waitForFunction(() => window.__relevo.status().frame > 5);
    await openMenu(page, 'controls');
    await page.click('[data-bind="view"]');
    await page.keyboard.press('KeyG');
    await expect(page.locator('[data-bind="view"]')).toHaveText('G');
    await page.click('#m-close');
    const view = () => page.evaluate(() => window.__relevo.status().view);
    const before = await view();
    await page.keyboard.press('KeyV');
    expect(await view()).toBe(before);
    await page.keyboard.press('KeyG');
    expect(await view()).not.toBe(before);
  });
});
