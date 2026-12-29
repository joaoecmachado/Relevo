// Sonda rápida de desenvolvimento: abre a build num Chrome sem janela e tira capturas.
import { chromium } from 'playwright-core';
import fs from 'node:fs';

const url = process.argv[2] ?? 'http://127.0.0.1:4173/?hooks=1&lang=pt';
const out = process.argv[3] ?? '/tmp/relevo-probe';
fs.mkdirSync(out, { recursive: true });
const browser = await chromium.launch({
  executablePath: process.env.RELEVO_CHROME ?? '/usr/bin/google-chrome',
  args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--autoplay-policy=no-user-gesture-required'],
});
const page = await browser.newPage({ viewport: { width: 1180, height: 820 } });
page.on('console', (m) => { if (m.type() !== 'log' || process.env.VERBOSE) console.log(`[${m.type()}]`, m.text()); });
page.on('pageerror', (e) => console.log('[pageerror]', e.message));
page.on('requestfailed', (r) => console.log('[requestfailed]', r.url(), r.failure()?.errorText));
await page.goto(url);
await page.waitForFunction(() => window.__relevo !== undefined, null, { timeout: 15000 });
await page.evaluate(() => window.__relevo.ready());
await page.screenshot({ path: `${out}/0-empty.png` });
await page.click('#btn-demo');
await page.waitForFunction(() => window.__relevo.status().serial > 0 && window.__relevo.status().game, null, { timeout: 15000 });
await page.waitForTimeout(700);
console.log('title', JSON.stringify(await page.evaluate(() => window.__relevo.status())));
await page.screenshot({ path: `${out}/1-title.png` });
await page.keyboard.down('Enter');
await page.waitForTimeout(120);
await page.keyboard.up('Enter');
await page.waitForTimeout(1200);
await page.keyboard.down('ArrowRight');
await page.waitForTimeout(1500);
await page.keyboard.up('ArrowRight');
console.log('play', JSON.stringify(await page.evaluate(() => window.__relevo.status())));
await page.screenshot({ path: `${out}/2-play.png` });
await page.click('#btn-menu');
await page.waitForTimeout(200);
await page.screenshot({ path: `${out}/3-menu.png` });
await browser.close();
