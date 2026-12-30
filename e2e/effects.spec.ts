import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { bootRom, comparePng, DEMO_ROM, openApp, pause, runFrames, tap, openMenu } from './helpers';

/**
 * Sol e sombras, oclusão, reflexos na água, vento, nevoeiro e profundidade
 * de campo: cada efeito tem um interruptor no menu, e aqui confirma-se que
 * cada um muda mesmo a imagem (com o jogo parado no mesmo frame).
 */
async function setEffect(page: Page, id: string, on: boolean): Promise<void> {
  await openMenu(page, 'picture');
  if (on) await page.check(`#${id}`);
  else await page.uncheck(`#${id}`);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(1300); // o 3D corre em software: dá-lhe tempo para redesenhar
}

// um palco pequeno: menos píxeis para o WebGL por software desenhar
test.use({ viewport: { width: 760, height: 560 } });

test('cada efeito da vista 3D liga, desliga e muda a imagem', async ({ page }) => {
  test.slow();
  await openApp(page, '&view=3d');
  await bootRom(page, DEMO_ROM);
  await pause(page);
  await runFrames(page, 30);
  await tap(page, 'start', 4, 60);
  // até à ponte: relva, água, árvores e sombras no mesmo ecrã
  await page.evaluate(() => window.__relevo.press('right'));
  await runFrames(page, 150);
  await page.evaluate(() => window.__relevo.release('right'));
  await runFrames(page, 3);
  await runFrames(page, 1);
  await page.waitForFunction(() => window.__relevo.status().showing3d, null, { timeout: 60_000 });

  // qualidade fixa no máximo: a automática desceria, porque aqui o WebGL é lento
  await openMenu(page, 'picture');
  await page.selectOption('#set-quality', 'high');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(5000); // e o aviso de "ROM aberta" sai de cima do ecrã
  const stage = page.locator('#screen2d');
  // diferenças pequenas contam: a oclusão e a névoa são efeitos subtis
  const changed = async (a: Buffer, b: Buffer) => (await comparePng(page, a, b, 20)).changed;
  const overTime = async () => {
    const a = await stage.screenshot();
    await page.waitForTimeout(1400);
    return changed(a, await stage.screenshot());
  };

  // vento: com o jogo parado, a relva e as copas continuam a mexer
  const windy = await overTime();
  await setEffect(page, 'fx-wind', false);
  const calm = await overTime();
  expect(windy, 'com vento há movimento').toBeGreaterThan(0.01);
  expect(calm, 'sem vento quase tudo fica quieto (só a água ondula)').toBeLessThan(windy / 2);

  // os outros efeitos, um de cada vez, contra a imagem com todos ligados
  const base = await stage.screenshot();
  const expectations: [string, number][] = [
    ['fx-shadows', 0.05],
    ['fx-ao', 0.01],
    ['fx-reflections', 0.02],
    ['fx-fog', 0.03],
    ['fx-dof', 0.05],
  ];
  for (const [id, minimum] of expectations) {
    await setEffect(page, id, false);
    const without = await stage.screenshot();
    const off = await changed(base, without);
    await setEffect(page, id, true);
    const back = await changed(base, await stage.screenshot());
    console.log(`${id}: desligado muda ${(off * 100).toFixed(2)} % dos píxeis; religado, ${(back * 100).toFixed(2)} %`);
    expect(off, `desligar ${id} devia mudar a imagem`).toBeGreaterThan(minimum);
    expect(back, `voltar a ligar ${id} repõe a imagem`).toBeLessThan(off / 3);
  }
});
