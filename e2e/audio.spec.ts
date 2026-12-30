import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { bootRom, DEMO_ROM, openApp, openMenu } from './helpers';

/**
 * O som: não há colunas nos testes, mas dá para confirmar que as amostras do
 * jogo chegam ao grafo de áudio do browser e que o volume lhes mexe. Liga-se
 * um analisador ao nó de áudio do core e mede-se o pico do sinal.
 */
async function tapRealTime(page: Page, button: string, hold = 90, after = 220): Promise<void> {
  await page.evaluate((b) => window.__relevo.press(b), button);
  await page.waitForTimeout(hold);
  await page.evaluate((b) => window.__relevo.release(b), button);
  await page.waitForTimeout(after);
}

/** Pico do sinal durante `ms` milissegundos. */
async function peak(page: Page, ms: number): Promise<number> {
  return page.evaluate(async (duration) => {
    const analyser = (window as unknown as { __analyser: AnalyserNode }).__analyser;
    const data = new Float32Array(analyser.fftSize);
    let max = 0;
    const end = performance.now() + duration;
    while (performance.now() < end) {
      analyser.getFloatTimeDomainData(data);
      for (const v of data) max = Math.max(max, Math.abs(v));
      await new Promise((r) => setTimeout(r, 15));
    }
    return max;
  }, ms);
}

test('o som do jogo chega ao browser e obedece ao volume', async ({ page }) => {
  await openApp(page);
  await bootRom(page, DEMO_ROM);
  const state = await page.evaluate(() => {
    type Sdl = { audioContext?: AudioContext; audio?: { scriptProcessorNode?: AudioNode } };
    const sdl = (window.__relevo.app.debug.emulator as unknown as { mod: { SDL2?: Sdl } }).mod.SDL2;
    const ctx = sdl?.audioContext;
    const node = sdl?.audio?.scriptProcessorNode;
    if (!ctx || !node) return { ok: false, state: ctx?.state ?? 'sem contexto', rate: 0 };
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 2048;
    node.connect(analyser);
    (window as unknown as { __analyser: AnalyserNode }).__analyser = analyser;
    return { ok: true, state: ctx.state, rate: ctx.sampleRate };
  });
  expect(state.ok, `o core devia ter criado um nó de áudio (${state.state})`).toBe(true);
  await page.waitForFunction(() => {
    type Sdl = { audioContext?: AudioContext };
    return (window.__relevo.app.debug.emulator as unknown as { mod: { SDL2?: Sdl } }).mod.SDL2?.audioContext?.state === 'running';
  });

  // do título para o jogo: ainda nada tocou
  await page.waitForTimeout(600);
  await tapRealTime(page, 'start', 90, 1400);
  expect(await page.evaluate(() => window.__relevo.status().recognized)).toBe(true);
  expect(await peak(page, 300), 'silêncio antes de o jogo tocar alguma coisa').toBeLessThan(0.002);

  // gravar pelo menu de pausa toca um aviso sonoro
  const saveBeep = async () => {
    await tapRealTime(page, 'start'); // menu de pausa
    await tapRealTime(page, 'down'); // "GUARDAR"
    await page.evaluate(() => window.__relevo.press('a'));
    const loud = await peak(page, 500);
    await page.evaluate(() => window.__relevo.release('a'));
    await page.waitForTimeout(500);
    await tapRealTime(page, 'a'); // fecha o aviso
    await page.waitForTimeout(400);
    return loud;
  };
  const loud = await saveBeep();
  expect(loud, 'o aviso sonoro devia ouvir-se').toBeGreaterThan(0.02);

  // com o volume a zero, o mesmo aviso não produz sinal
  await openMenu(page, 'game');
  await page.locator('#set-volume').fill('0');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(300);
  const muted = await saveBeep();
  expect(muted, 'com o volume a zero não há sinal').toBeLessThan(0.002);
});
