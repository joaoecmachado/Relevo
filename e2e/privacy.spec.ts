import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { openApp, playAndSaveInGame, resume, UNKNOWN_ROM, openMenu } from './helpers';

/** Procura uma sequência de bytes dentro de outra. */
function contains(haystack: Uint8Array, needle: Uint8Array): boolean {
  return Buffer.from(haystack.buffer, haystack.byteOffset, haystack.byteLength).includes(Buffer.from(needle));
}

/**
 * Bocados de código da ROM. O código corre diretamente do cartucho e nunca é
 * copiado para a RAM, por isso não pode aparecer num save state — se aparecer
 * em algum sítio, é porque a ROM lá foi parar. O único sítio onde pode estar
 * é a biblioteca de jogos deste dispositivo.
 */
const ROM_CODE = [0xc0, 0x400, 0x1000].map((at) => UNKNOWN_ROM.subarray(at, at + 64));

test('a ROM não é enviada para lado nenhum e só fica guardada na biblioteca do dispositivo', async ({ page, baseURL }) => {
  const origin = new URL(baseURL!).origin;
  const requests: { url: string; method: string; hasBody: boolean }[] = [];
  const sockets: string[] = [];
  page.on('request', (r) => requests.push({ url: r.url(), method: r.method(), hasBody: r.postDataBuffer() !== null }));
  page.on('websocket', (ws) => sockets.push(ws.url()));

  await openApp(page);
  // pela via de quem usa a app: o botão e o seletor de ficheiros
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.click('#btn-open')]);
  await chooser.setFiles({ name: 'o-meu-jogo.gba', mimeType: 'application/octet-stream', buffer: Buffer.from(UNKNOWN_ROM) });
  await page.waitForFunction(() => window.__relevo.status().game && window.__relevo.status().frame > 2);
  await playAndSaveInGame(page);

  // perfil, autosave e exportação: tudo o que a app escreve
  await page.keyboard.press('KeyE');
  await page.click('#btn-mark-screen');
  await page.keyboard.press('Escape');
  await page.evaluate(() => window.__relevo.app.autosave());
  await openMenu(page, 'files');
  const [download] = await Promise.all([page.waitForEvent('download'), page.click('#m-export')]);
  const exported = new Uint8Array(readFileSync((await download.path())!));
  expect(download.suggestedFilename()).toMatch(/\.relevo$/);
  expect(download.suggestedFilename()).not.toContain('o-meu-jogo');
  await page.keyboard.press('Escape');
  await resume(page);
  await page.waitForTimeout(1200);
  await page.evaluate(() => window.__relevo.app.autosave());

  // 1. rede: só pedidos GET, sem corpo, à própria origem (os ficheiros estáticos do site)
  expect(sockets).toEqual([]);
  expect(requests.length).toBeGreaterThan(3);
  for (const r of requests) {
    if (r.url.startsWith('blob:') || r.url.startsWith('data:')) continue; // ficheiros criados e lidos no próprio dispositivo
    expect(new URL(r.url).origin, r.url).toBe(origin);
    expect(r.method, r.url).toBe('GET');
    expect(r.hasBody, r.url).toBe(false);
    expect(r.url).not.toContain('o-meu-jogo');
  }

  // 2. ficheiro exportado: estado, save do cartucho e cabeçalho; nada do código da ROM
  for (const code of ROM_CODE) expect(contains(exported, code), 'o save exportado não pode trazer a ROM').toBe(false);

  // 3. tudo o que ficou no dispositivo (IndexedDB, localStorage, caches)
  const stored = await page.evaluate(async () => {
    const out: { where: string; bytes: number[] }[] = [];
    const collect = (where: string, value: unknown): void => {
      if (value instanceof Uint8Array) out.push({ where, bytes: Array.from(value) });
      else if (value instanceof ArrayBuffer) out.push({ where, bytes: Array.from(new Uint8Array(value)) });
      else if (typeof value === 'string') out.push({ where, bytes: Array.from(new TextEncoder().encode(value)) });
      else if (Array.isArray(value)) value.forEach((v, i) => collect(`${where}[${i}]`, v));
      else if (value && typeof value === 'object') for (const [k, v] of Object.entries(value)) collect(`${where}.${k}`, v);
    };
    for (const info of await indexedDB.databases()) {
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open(info.name!);
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      for (const name of Array.from(db.objectStoreNames)) {
        const rows = await new Promise<unknown[]>((resolve, reject) => {
          const request = db.transaction(name).objectStore(name).getAll();
          request.onsuccess = () => resolve(request.result);
          request.onerror = () => reject(request.error);
        });
        rows.forEach((row, i) => collect(`indexeddb:${info.name}/${name}[${i}]`, row));
      }
      db.close();
    }
    for (let i = 0; i < localStorage.length; i++) collect(`localStorage:${localStorage.key(i)}`, localStorage.getItem(localStorage.key(i)!));
    for (let i = 0; i < sessionStorage.length; i++) collect(`sessionStorage:${sessionStorage.key(i)}`, sessionStorage.getItem(sessionStorage.key(i)!));
    const cacheNames = await caches.keys();
    return { out, cacheNames };
  });
  expect(stored.cacheNames, 'o Relevo não usa a Cache API').toEqual([]);
  expect(stored.out.some((entry) => entry.where.startsWith('indexeddb:relevo/autosave')), 'o autosave devia existir').toBe(true);
  for (const entry of stored.out) {
    const bytes = Uint8Array.from(entry.bytes);
    if (entry.where.startsWith('indexeddb:relevo/roms')) continue;
    for (const code of ROM_CODE) expect(contains(bytes, code), `${entry.where} não pode ter a ROM`).toBe(false);
  }
  expect(stored.out.some((entry) => entry.where.startsWith('indexeddb:relevo/roms')), 'o jogo fica na biblioteca').toBe(true);

  // 4. tirar o jogo da biblioteca apaga-o mesmo
  await page.evaluate(() => window.__relevo.leave());
  await page.click('.game-more');
  await page.click('#g-delete');
  await page.click('#confirm-ok');
  await expect(page.locator('.game')).toHaveCount(0);
  const left = await page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve) => {
      const request = indexedDB.open('relevo');
      request.onsuccess = () => resolve(request.result);
    });
    const count = (name: string) =>
      new Promise<number>((resolve) => {
        const request = db.transaction(name).objectStore(name).count();
        request.onsuccess = () => resolve(request.result);
      });
    const out = { roms: await count('roms'), games: await count('games'), autosave: await count('autosave') };
    db.close();
    return out;
  });
  expect(left).toEqual({ roms: 0, games: 0, autosave: 0 });
});
