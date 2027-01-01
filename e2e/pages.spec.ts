import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { extname, join } from 'node:path';
import { expect, test } from '@playwright/test';
import { DEMO_ROM } from './helpers';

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

/**
 * Um site que publica uma versão nova a meio do teste. Como o GitHub Pages, diz
 * ao browser que pode guardar cada ficheiro durante dez minutos.
 */
async function publisher() {
  const dist = join(import.meta.dirname, '..', 'dist');
  const { build, version } = JSON.parse(readFileSync(join(dist, 'version.json'), 'utf8')) as { build: string; version: string };
  const types: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.wasm': 'application/wasm', '.svg': 'image/svg+xml' };
  const site = { next: false, down: false, build, version };
  const server = createServer((req, res) => {
    if (site.down) {
      req.socket.destroy();
      return;
    }
    const path = decodeURIComponent(new URL(req.url!, 'http://x').pathname);
    const name = path === '/' ? 'index.html' : path.slice(1);
    let body: Buffer | string;
    try {
      body = readFileSync(join(dist, name));
    } catch {
      res.writeHead(404).end();
      return;
    }
    if (site.next && ['index.html', 'version.json', 'sw.js'].includes(name)) {
      body = body.toString('utf8').replaceAll(build, 'versaonova01').replace(`"version":"${version}"`, '"version":"99.0.0"');
    }
    res.writeHead(200, { 'Content-Type': types[extname(name)] ?? 'application/octet-stream', 'Cache-Control': 'max-age=600' }).end(body);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { site, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/`, close: () => server.close() };
}

test('diz que versão é, avisa quando há uma nova e atualiza sem perder o jogo', async ({ page }) => {
  const { site, url: home, close } = await publisher();
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const open = async () => {
    await page.waitForFunction(() => window.crossOriginIsolated === true && window.__relevo !== undefined, null, { timeout: 30_000 });
    await page.evaluate(() => window.__relevo.ready());
  };
  const build = () => page.evaluate(() => document.querySelector<HTMLMetaElement>('meta[name="relevo-build"]')!.content);
  const again = () => page.evaluate(() => (window.__relevo.app as any).updates.ask(true));
  try {
    await page.goto(`${home}?hooks=1&lang=pt&view=2d`);
    await open();
    await expect(page.locator('#lib-version')).toHaveText(`Versão ${site.version}, a mais recente`);
    await expect(page.locator('#library .update')).toBeHidden();

    // um jogo da biblioteca, a meio (um só jogo abre logo)
    await page.evaluate((bytes) => window.__relevo.addFiles([{ name: 'jogo.gba', bytes }]), [...DEMO_ROM]);
    await page.waitForFunction(() => window.__relevo.status().game && window.__relevo.status().frame > 60);

    // publica-se outra versão; a app dá por isso ao voltar a ela
    site.next = true;
    await again();
    await expect(page.locator('.toast')).toContainText('Há uma versão nova');
    await page.evaluate(() => (window.__relevo.app as any).menu.open());
    const notice = page.locator('#dlg-menu .update');
    await expect(notice).toContainText(`Há uma versão nova: 99.0.0. Tens a ${site.version}.`);

    // sem rede não atualiza, e o jogo continua aberto
    site.down = true;
    await notice.getByRole('button').click();
    await expect(page.locator('.toast[data-kind=error]')).toContainText('Não foi possível atualizar');
    expect(await page.evaluate(() => window.__relevo.status().game)).toBe(true);
    site.down = false;

    const before = await page.evaluate(() => window.__relevo.status().frame);
    await Promise.all([page.waitForEvent('load'), notice.getByRole('button').click()]);
    await open();
    expect(await build()).toBe('versaonova01');
    await expect(page.locator('.toast')).toContainText('Atualizado.');
    await expect(page.locator('#lib-version')).toContainText('a mais recente');
    await expect(page.locator('#library .update')).toBeHidden();

    // e o jogo retoma onde estava
    await page.locator('.game-open').click();
    await page.waitForFunction(() => window.__relevo.status().game && window.__relevo.status().frame > 0);
    expect(await page.evaluate(() => window.__relevo.status().frame)).toBeGreaterThanOrEqual(before);

    // sem rede, a versão nova abre da cópia e diz que não sabe se há outra
    site.down = true;
    await page.reload();
    await open();
    expect(await build()).toBe('versaonova01');
    await expect(page.locator('#lib-version')).toContainText('Sem rede');
    expect(errors).toEqual([]);
  } finally {
    close();
  }
});

test('abrir a app depois de publicar traz logo a versão nova', async ({ page }) => {
  const { site, url: home, close } = await publisher();
  try {
    await page.goto(`${home}?hooks=1&lang=pt&view=2d`);
    await page.waitForFunction(() => window.crossOriginIsolated === true, null, { timeout: 30_000 });
    await page.waitForFunction(() => window.__relevo !== undefined);
    site.next = true;
    // o browser ainda tem uma cópia da página que lhe disseram ser boa por dez minutos
    await page.goto(`${home}?hooks=1&lang=pt&view=2d`);
    await page.waitForFunction(() => window.__relevo !== undefined);
    expect(await page.evaluate(() => document.querySelector<HTMLMetaElement>('meta[name="relevo-build"]')!.content)).toBe('versaonova01');
    await expect(page.locator('#lib-version')).toContainText('a mais recente');
  } finally {
    close();
  }
});
