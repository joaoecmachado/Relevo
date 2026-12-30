import { expect, test } from '@playwright/test';

/**
 * O site publicado é 100% estático e vive num subcaminho (GitHub Pages). O
 * servidor destes testes não envia cabeçalhos COOP/COEP: o isolamento entre
 * origens, de que a memória partilhada do core precisa, tem de vir do
 * service worker da app, que também a guarda para abrir sem rede.
 */
const url = process.env.RELEVO_STATIC_URL!;

test('funciona só com ficheiros estáticos num subcaminho, com o service worker, e abre sem rede', async ({ page, context }) => {
  const failed: string[] = [];
  page.on('requestfailed', (r) => failed.push(`${r.url()} ${r.failure()?.errorText ?? ''}`));
  page.on('response', (r) => {
    if (r.status() >= 400) failed.push(`${r.url()} ${r.status()}`);
  });
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));

  const response = await page.goto(`${url}?hooks=1&lang=pt&view=2d`);
  expect(response!.headers()['cross-origin-embedder-policy'], 'o servidor não envia cabeçalhos de isolamento').toBeUndefined();

  // o service worker instala-se e recarrega a página uma vez; depois há isolamento
  await page.waitForFunction(() => window.crossOriginIsolated === true, null, { timeout: 30_000 });
  await page.waitForFunction(() => window.__relevo !== undefined);
  expect(await page.evaluate(() => navigator.serviceWorker.controller?.scriptURL ?? '')).toBe(`${url}sw.js`);
  await page.evaluate(() => window.__relevo.ready());

  // a demo vem do próprio site, por caminho relativo
  await page.click('#btn-demo');
  await page.waitForFunction(() => window.__relevo.status().game && window.__relevo.status().frame > 30);
  await expect(page.locator('#about-line')).toContainText('mGBA');

  // uma segunda visita já arranca isolada, sem recarregar
  await page.reload();
  expect(await page.evaluate(() => window.crossOriginIsolated)).toBe(true);
  await page.waitForFunction(() => window.__relevo !== undefined);
  await page.evaluate(() => window.__relevo.ready());

  expect(errors).toEqual([]);
  const missing = failed.filter((f) => !f.includes('ERR_ABORTED'));

  // sem rede: a app abre e a demo joga-se, tudo a partir da cópia guardada
  await context.setOffline(true);
  await page.goto(`${url}?hooks=1&lang=pt&view=2d`);
  await page.waitForFunction(() => window.__relevo !== undefined);
  expect(await page.evaluate(() => window.crossOriginIsolated)).toBe(true);
  await page.evaluate(() => window.__relevo.ready());
  await page.click('#btn-demo');
  await page.waitForFunction(() => window.__relevo.status().game && window.__relevo.status().frame > 30);
  await context.setOffline(false);
  expect(missing, 'nenhum ficheiro em falta').toEqual([]);
});
