import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { bootRom, DEMO_ROM, enterPlay, openApp, resume, tilePoint, UNKNOWN_ROM } from './helpers';

const status = (page: Page) => page.evaluate(() => window.__relevo.status());
const profile = (page: Page) => page.evaluate(() => window.__relevo.profileJson());

/** Um perfil só pode ter hashes e parâmetros: nada de gráficos, nomes de ficheiros ou dados do jogo. */
function expectOnlyHashesAndParameters(json: NonNullable<Awaited<ReturnType<typeof profile>>>): void {
  const { name, ...rest } = json as typeof json & { name?: unknown };
  if (name !== undefined) expect(typeof name === 'string' && name.length <= 80).toBe(true);
  expect(Object.keys(rest).sort()).toEqual(['format', 'rom', 'settings', 'tiles', 'version']);
  expect(json.format).toBe('relevo-profile');
  expect(Object.keys(json.rom)).toEqual(['sha256']);
  expect(json.rom.sha256).toMatch(/^[0-9a-f]{64}$/);
  for (const [key, value] of Object.entries(json.settings ?? {})) {
    expect(['sunAzimuth', 'sunElevation', 'fullMap']).toContain(key);
    expect(typeof value).toBe(key === 'fullMap' ? 'boolean' : 'number');
  }
  for (const [hash, params] of Object.entries(json.tiles)) {
    expect(hash).toMatch(/^[0-9a-f]{14}$/);
    for (const [key, value] of Object.entries(params)) {
      expect(['h', 'b', 'm', 'r']).toContain(key);
      if (key === 'h' || key === 'b') expect(typeof value).toBe('number');
      if (key === 'm') expect(['none', 'grass', 'water', 'stone', 'wood']).toContain(value);
      if (key === 'r') expect(value).toBe('ui');
    }
  }
}

test.describe('editor de perfis', () => {
  test('clicar num tile define altura e material; o perfil fica guardado e só tem hashes e parâmetros', async ({ page }) => {
    await openApp(page);
    await bootRom(page, UNKNOWN_ROM);
    await enterPlay(page);
    expect((await status(page)).profileTiles, 'esta ROM não devia ter perfil').toBe(0);
    expect((await status(page)).recognized).toBe(false);

    // com o jogo a correr, abrir o editor põe-no em pausa (e fechar devolve-o)
    await resume(page);
    await page.keyboard.press('KeyE');
    await expect(page.locator('#legend')).toBeVisible();
    await expect(page.locator('#tile-name')).toHaveText('Nenhum tile escolhido');
    expect((await status(page)).paused, 'abrir o editor pausa o jogo').toBe(true);
    await expect(page.locator('#btn-pause')).toHaveText('Continuar');

    // escolher um tile do chão e dar-lhe altura e material
    const ground = await tilePoint(page, 14, 12);
    await page.mouse.click(ground.x, ground.y);
    await expect(page.locator('#tile-name')).toHaveText(/^Tile [0-9a-f]{6}$/);
    await expect(page.locator('#tile-info')).toContainText('Ainda não está no perfil');
    await page.click('#height-chips [data-h="16"]');
    await page.click('#materials [data-m="stone"]');
    await expect(page.locator('#tile-info')).toContainText('No perfil');
    let json = (await profile(page))!;
    expect(Object.values(json.tiles)).toEqual([{ h: 16, m: 'stone' }]);

    // o cursor da altura e a laje suspensa
    await page.locator('#in-height').fill('24');
    await page.locator('#in-base').fill('10');
    json = (await profile(page))!;
    expect(Object.values(json.tiles)).toEqual([{ h: 24, b: 10, m: 'stone' }]);

    // reconhecer a camada inteira: o ecrã passa a ser reconhecido
    await page.click('#btn-mark-screen');
    await page.waitForFunction(() => window.__relevo.status().recognized);
    const afterMark = (await status(page)).profileTiles;
    expect(afterMark).toBeGreaterThan(8);

    // pintar a barra do topo como texto
    await page.click('#tool-paint');
    await expect(page.locator('#tile-name')).toHaveText('Pincel');
    await page.check('#in-ui');
    expect((await status(page)).profileTiles, 'mexer no pincel não altera nenhum tile').toBe(afterMark);
    const from = await tilePoint(page, 0, 0);
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    for (let tx = 0; tx < 30; tx++) {
      const p = await tilePoint(page, tx, 0);
      await page.mouse.move(p.x, p.y);
    }
    await page.mouse.up();
    json = (await profile(page))!;
    const uiTiles = Object.values(json.tiles).filter((p) => p.r === 'ui').length;
    expect(uiTiles).toBeGreaterThan(5);
    expectOnlyHashesAndParameters(json);
    expect(json.rom.sha256).toBe((await status(page)).romSha256);

    // esquecer um tile
    await page.click('#tool-select');
    await page.mouse.click(ground.x, ground.y);
    await expect(page.locator('#in-ui')).not.toBeChecked();
    await expect(page.locator('#out-height')).toHaveText('24');
    const before = (await status(page)).profileTiles;
    await page.click('#btn-forget');
    expect((await status(page)).profileTiles).toBe(before - 1);
    await page.click('#height-chips [data-h="8"]');
    expect((await status(page)).profileTiles).toBe(before);

    // o ficheiro exportado é o mesmo JSON, e é pequeno
    const [download] = await Promise.all([page.waitForEvent('download'), page.click('#btn-profile-export')]);
    expect(download.suggestedFilename()).toMatch(/^relevo-perfil-[0-9a-f]{8}\.json$/);
    const text = readFileSync((await download.path())!, 'utf8');
    const exported = JSON.parse(text);
    expect(exported).toEqual(await profile(page));
    expectOnlyHashesAndParameters(exported);
    expect(text.length).toBeLessThan(8000);

    // fecha, recarrega: o perfil vem do IndexedDB e o ecrã é reconhecido de imediato
    await page.keyboard.press('Escape');
    await expect(page.locator('#legend')).toBeHidden();
    expect((await status(page)).paused, 'fechar o editor devolve o jogo').toBe(false);
    await page.waitForTimeout(300);
    await page.reload();
    await openApp(page);
    await bootRom(page, UNKNOWN_ROM);
    await enterPlay(page);
    expect(await profile(page)).toEqual(exported);
    await page.waitForFunction(() => window.__relevo.status().recognized);
  });

  test('importar um perfil descarta tudo o que não seja hash ou parâmetro', async ({ page }) => {
    await openApp(page);
    await bootRom(page, UNKNOWN_ROM);
    await enterPlay(page);
    const sha = (await status(page)).romSha256!;
    const hostile = {
      format: 'relevo-profile',
      version: 1,
      name: 'teste',
      rom: { sha256: sha, size: 123, file: 'jogo.gba', data: 'AAAA' },
      settings: { sunAzimuth: 90, sunElevation: 40, script: 'alert(1)' },
      pixels: [1, 2, 3],
      tiles: {
        '00000000000abc': { h: 12, m: 'wood', pixels: [0, 1, 2, 3], name: 'porta' },
        '00000000000abd': { h: 1e9, b: -5, m: 'lava' },
        'not-a-hash': { h: 3 },
        '00000000000abe': 'cadeia de texto',
      },
    };
    await page.keyboard.press('KeyE');
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.click('#btn-profile-import')]);
    await chooser.setFiles({ name: 'perfil.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(hostile)) });
    await page.waitForFunction(() => window.__relevo.status().profileTiles === 2);
    expect(await profile(page)).toEqual({
      format: 'relevo-profile',
      version: 1,
      name: 'teste',
      rom: { sha256: sha },
      settings: { sunAzimuth: 90, sunElevation: 40 },
      tiles: { '00000000000abc': { h: 12, m: 'wood' }, '00000000000abd': { h: 64, m: 'none' } },
    });

    // um ficheiro que não é um perfil não muda nada
    const [again] = await Promise.all([page.waitForEvent('filechooser'), page.click('#btn-profile-import')]);
    await again.setFiles({ name: 'outro.json', mimeType: 'application/json', buffer: Buffer.from('{"format":"outra-coisa"}') });
    await expect(page.locator('.toast[data-kind="error"]').last()).toContainText('não é um perfil');
    expect((await status(page)).profileTiles).toBe(2);
  });

  test('em 3D: o resultado vê-se com o jogo em pausa e os tiles escolhem-se no diorama', async ({ page }) => {
    await openApp(page, '&view=3d');
    await bootRom(page, UNKNOWN_ROM);
    await enterPlay(page);
    await page.keyboard.press('KeyE');
    expect((await status(page)).showing3d).toBe(false);

    await page.click('#btn-mark-screen');
    await page.waitForFunction(() => window.__relevo.status().showing3d, null, { timeout: 30_000 });
    expect((await status(page)).paused).toBe(true);

    // no diorama, um clique no meio do chão escolhe o tile que lá está
    const box = (await page.locator('#screen2d').boundingBox())!;
    await page.mouse.click(box.x + box.width * 0.5, box.y + box.height * 0.55);
    await expect(page.locator('#tile-name')).toHaveText(/^Tile [0-9a-f]{6}$/);
    await expect(page.locator('#tile-info')).toContainText('Camada 2');
    await page.click('#height-chips [data-h="8"]');
    const json = (await profile(page))!;
    expect(Object.values(json.tiles).filter((p) => p.h === 8).length).toBe(1);

    // o texto do topo continua em 2D por cima e também se pode escolher
    await page.mouse.click(box.x + box.width * 0.1, box.y + box.height * 0.02);
    await expect(page.locator('#tile-info')).toContainText('Camada 0');
  });

  test('a demo traz um perfil embutido que só tem hashes e parâmetros', async ({ page }) => {
    await openApp(page);
    await bootRom(page, DEMO_ROM);
    await enterPlay(page);
    const json = (await profile(page))!;
    expect(Object.keys(json.tiles).length).toBeGreaterThan(80);
    expectOnlyHashesAndParameters(json);
    await page.waitForFunction(() => window.__relevo.status().recognized);
  });
});
