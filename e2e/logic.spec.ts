import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { bootRom, DEMO_ROM, fingerprint, openApp, restartPaused, runFrames, tap, openMenu } from './helpers';

/**
 * "Não alteres a lógica do jogo": o Relevo só lê a memória de vídeo. Aqui
 * joga-se a mesma sequência de botões, frame a frame, duas vezes — uma só em
 * 2D e outra com tudo o que o Relevo faz por cima (3D, editor de perfis,
 * câmara, troca de vista) — e a memória do jogo tem de acabar igual.
 */
async function play(page: Page, between: (step: number) => Promise<void>): Promise<Awaited<ReturnType<typeof fingerprint>>> {
  await restartPaused(page);
  await runFrames(page, 50);
  await tap(page, 'start', 4, 60);
  await between(0);
  await page.evaluate(() => window.__relevo.press('right'));
  await runFrames(page, 80);
  await page.evaluate(() => window.__relevo.release('right'));
  await between(1);
  await page.evaluate(() => window.__relevo.press('down'));
  await runFrames(page, 45);
  await page.evaluate(() => window.__relevo.release('down'));
  await between(2);
  await tap(page, 'start', 4, 8); // menu de pausa
  await tap(page, 'down', 4, 8);
  await tap(page, 'a', 4, 20); // grava na SRAM
  await tap(page, 'a', 4, 20);
  await between(3);
  await page.evaluate(() => window.__relevo.press('left'));
  await runFrames(page, 30);
  await page.evaluate(() => window.__relevo.release('left'));
  await runFrames(page, 10);
  return fingerprint(page);
}

/** Apaga tudo o que ficou guardado (incluindo o save do cartucho) e abre a app de novo. */
async function freshApp(page: Page, query?: string): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        const request = indexedDB.deleteDatabase('relevo');
        request.onsuccess = request.onerror = request.onblocked = () => resolve();
      }),
  );
  await page.reload();
  await openApp(page, query);
  await bootRom(page, DEMO_ROM);
}

test('a vista 3D, o editor e a câmara não mudam um único byte do jogo', async ({ page }) => {
  await openApp(page);
  await bootRom(page, DEMO_ROM);
  const plain = await play(page, async () => undefined);
  expect(plain.cart, 'o jogo devia ter gravado').not.toBe('none');

  // repetição sem nada, noutra carga da página: a emulação é reprodutível frame a frame
  await freshApp(page);
  const again = await play(page, async () => undefined);
  expect(again).toEqual(plain);

  await freshApp(page, '&view=3d');
  const stage = page.locator('#screen2d');
  const relief = await play(page, async (step) => {
    const box = (await stage.boundingBox())!;
    if (step === 1) {
      // o diorama está a ser mostrado; roda-se a câmara e faz-se zoom
      await page.waitForFunction(() => window.__relevo.status().showing3d, null, { timeout: 60_000 });
      await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.5);
      await page.mouse.down();
      await page.mouse.move(box.x + box.width * 0.7, box.y + box.height * 0.4, { steps: 4 });
      await page.mouse.up();
      await page.mouse.wheel(0, -240);
      await page.waitForTimeout(300);
    }
    if (step === 2) {
      // editor: escolher um tile, mudar altura e material, reconhecer a camada, mexer no sol
      await page.keyboard.press('KeyE');
      await expect(page.locator('#legend')).toBeVisible();
      const editing = (await stage.boundingBox())!; // o painel do editor muda o tamanho do palco
      await page.mouse.click(editing.x + editing.width * 0.5, editing.y + editing.height * 0.55);
      await expect(page.locator('#tile-name')).toHaveText(/^Tile /);
      await page.click('#height-chips [data-h="16"]');
      await page.click('#materials [data-m="water"]');
      await page.click('#btn-mark-screen');
      await page.locator('#in-sun').fill('120');
      await page.keyboard.press('Escape');
      await page.waitForTimeout(300);
    }
    if (step === 3) {
      // trocar de vista várias vezes e mudar a qualidade e os efeitos
      await page.keyboard.press('KeyV');
      await page.keyboard.press('KeyV');
      await openMenu(page, 'picture');
      await page.selectOption('#set-quality', 'low');
      await page.uncheck('#fx-shadows');
      await page.uncheck('#fx-dof');
      await page.keyboard.press('Escape');
      await page.waitForTimeout(300);
    }
  });
  expect((await page.evaluate(() => window.__relevo.status())).showing3d).toBe(true);
  expect(relief).toEqual(plain);
});
