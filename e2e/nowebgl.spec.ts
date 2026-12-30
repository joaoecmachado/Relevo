import { expect, test } from '@playwright/test';
import { DEMO_ROM, openApp } from './helpers';

/**
 * Num browser sem WebGL (máquinas sem placa gráfica, aceleração desligada)
 * nem o core consegue desenhar. O Relevo tem de o dizer logo, em vez de
 * falhar ao abrir a ROM com uma mensagem enganadora.
 */
// Corre no projeto "sem-webgl" do Playwright, que lança o browser sem GPU nem WebGL por software.

test('sem WebGL 2 o Relevo explica o que falta em vez de culpar a ROM', async ({ page }) => {
  await openApp(page, '');
  expect(await page.evaluate(() => !!document.createElement('canvas').getContext('webgl2')), 'este teste precisa de um browser sem WebGL').toBe(false);
  expect(await page.evaluate(() => window.__relevo.webgl2())).toBe(false);
  await expect(page.locator('#empty-body')).toContainText('WebGL 2');
  await expect(page.locator('#lib-status')).toContainText('Sem WebGL 2');
  await expect(page.locator('#btn-open')).toBeDisabled();
  await expect(page.locator('#btn-demo')).toBeDisabled();
  await expect(page.locator('#btn-3d')).toBeDisabled();

  // mesmo por outra via (largar um ficheiro, por exemplo) a mensagem é a certa
  const ok = await page.evaluate((bytes) => window.__relevo.openRom(bytes, false), Array.from(DEMO_ROM));
  expect(ok).toBe(false);
  await expect(page.locator('.toast').last()).toContainText('WebGL 2');
});
