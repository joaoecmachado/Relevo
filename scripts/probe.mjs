// Sonda de desenvolvimento: abre a build num Chrome sem janela, joga a demo e tira capturas.
// Uso: node scripts/probe.mjs [pasta-de-saída] [largura] [altura] [escala]
import { chromium } from 'playwright-core';
import fs from 'node:fs';

const out = process.argv[2] ?? '/tmp/relevo-probe';
const width = Number(process.argv[3] ?? 1180);
const height = Number(process.argv[4] ?? 820);
const scale = Number(process.argv[5] ?? 1);
const url = process.env.RELEVO_URL ?? 'http://127.0.0.1:4173/?hooks=1&lang=pt';
fs.mkdirSync(out, { recursive: true });
const browser = await chromium.launch({
  executablePath: process.env.RELEVO_CHROME ?? '/usr/bin/google-chrome',
  args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--autoplay-policy=no-user-gesture-required'],
});
const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: scale, hasTouch: process.env.TOUCH === '1' });
const seen = new Set();
page.on('console', (m) => {
  const text = m.text();
  if (/GL Driver Message|ScriptProcessorNode/.test(text)) return;
  if (seen.has(text)) return;
  seen.add(text);
  if (m.type() !== 'log' || process.env.VERBOSE) console.log(`[${m.type()}]`, text.slice(0, 1500));
});
page.on('pageerror', (e) => console.log('[pageerror]', e.message));
await page.goto(url);
await page.waitForFunction(() => window.__relevo !== undefined, null, { timeout: 15000 });
await page.evaluate(() => window.__relevo.ready());
await page.screenshot({ path: `${out}/0-empty.png` });
await page.click('#btn-demo');
await page.waitForFunction(() => window.__relevo.status().game && window.__relevo.status().frame > 5, null, { timeout: 15000 });
const hold = async (key, ms) => { await page.keyboard.down(key); await page.waitForTimeout(ms); await page.keyboard.up(key); };
await page.waitForTimeout(500);
await page.screenshot({ path: `${out}/1-title.png` });
await hold('Enter', 120);
await page.waitForTimeout(1500);
console.log('play', JSON.stringify(await page.evaluate(() => window.__relevo.status())));
await page.screenshot({ path: `${out}/2-play.png` });
await hold('ArrowRight', 1600);
await hold('ArrowDown', 500);
await page.waitForTimeout(300);
console.log('walk', JSON.stringify(await page.evaluate(() => window.__relevo.status())));
await page.screenshot({ path: `${out}/3-walk.png` });
await hold('Enter', 120);
await page.waitForTimeout(400);
await page.screenshot({ path: `${out}/4-pause.png` });
await hold('KeyZ', 120);
await page.waitForTimeout(300);
if (process.env.EXTRA) await (await import(process.env.EXTRA)).default(page, out, hold);
await browser.close();
