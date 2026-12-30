import { expect, test } from '@playwright/test';
import { bootRom, DEMO_ROM, fingerprint, openApp, pause, playAndSaveInGame, runFrames } from './helpers';

test.describe('saves', () => {
  test('guardar, recarregar, importar e comparar', async ({ page }) => {
    await openApp(page);
    await bootRom(page, DEMO_ROM);
    await playAndSaveInGame(page);

    // a análise do ecrã é feita no frame seguinte da página
    await page.waitForFunction(() => window.__relevo.status().recognized, null, { timeout: 10_000 });

    const before = await fingerprint(page);
    expect(before.cart, 'o jogo devia ter gravado na SRAM').not.toBe('none');
    const exported = await page.evaluate(() => window.__relevo.exportSave());
    expect(exported.length).toBeGreaterThan(1000);

    // Referência: o que o jogo faz nos 30 frames seguintes, sem recarregar nada.
    await runFrames(page, 30);
    const reference = await fingerprint(page);

    // Apaga tudo o que ficou no dispositivo e recarrega: só o ficheiro pode repor o jogo.
    await page.evaluate(
      () =>
        new Promise<void>((resolve, reject) => {
          const request = indexedDB.deleteDatabase('relevo');
          request.onsuccess = () => resolve();
          request.onerror = () => reject(request.error);
          request.onblocked = () => resolve();
        }),
    );
    await page.reload();
    await openApp(page);
    await bootRom(page, DEMO_ROM);
    await pause(page);
    await runFrames(page, 20);

    const fresh = await fingerprint(page);
    expect(fresh.ram).not.toBe(before.ram);
    expect(fresh.cart).not.toBe(before.cart);

    const result = await page.evaluate((bytes) => window.__relevo.importSave(bytes), exported);
    expect(result).toBe('imported');

    const after = await fingerprint(page);
    expect(after.cart, 'save do cartucho').toBe(before.cart);
    expect(after.ram, 'RAM de trabalho').toBe(before.ram);
    expect(after.video, 'VRAM, OAM, paleta e registos').toBe(before.video);
    expect(after.frame, 'frame do jogo').toBe(before.frame);
    expect(after.state, 'save state').toBe(before.state);

    // E o jogo continua a partir daí exatamente como continuou sem recarregar.
    await runFrames(page, 30);
    const later = await fingerprint(page);
    expect(later.frame).toBe(reference.frame);
    expect(later.ram, 'RAM 30 frames depois').toBe(reference.ram);
    expect(later.video, 'vídeo 30 frames depois').toBe(reference.video);
    expect(later.cart).toBe(reference.cart);
  });

  test('exportar duas vezes o mesmo instante dá o mesmo conteúdo', async ({ page }) => {
    await openApp(page);
    await bootRom(page, DEMO_ROM);
    await playAndSaveInGame(page);
    const [a, b] = await page.evaluate(async () => {
      const decode = async (bytes: number[]) => {
        const file = Uint8Array.from(bytes);
        const headerLength = new DataView(file.buffer).getUint32(12, true);
        const header = JSON.parse(new TextDecoder().decode(file.subarray(16, 16 + headerLength)));
        return { sections: header.sections, rom: header.rom, frame: header.frame, magic: new TextDecoder().decode(file.subarray(0, 6)) };
      };
      return [await decode(await window.__relevo.exportSave()), await decode(await window.__relevo.exportSave())];
    });
    expect(a!.magic).toBe('RELEVO');
    expect(a!.sections.map((s: { name: string }) => s.name)).toEqual(['state', 'cart']);
    expect(a).toEqual(b);
    const status = await page.evaluate(() => window.__relevo.status());
    expect(a!.rom.sha256).toBe(status.romSha256);
    expect(a!.rom.size).toBe(DEMO_ROM.length);
  });

  test('avisa quando o save é de outra ROM e não o importa sem confirmação', async ({ page }) => {
    await openApp(page);
    await bootRom(page, DEMO_ROM);
    await playAndSaveInGame(page);
    const exported = await page.evaluate(() => window.__relevo.exportSave());

    // Uma variante da mesma demo com um byte de enchimento diferente: outro hash, mesmo jogo.
    const other = Uint8Array.from(DEMO_ROM);
    other[0xbe] = 0x01;
    await bootRom(page, other);
    await pause(page);
    await runFrames(page, 10);
    const before = await fingerprint(page);

    // Pelo caminho normal aparece a pergunta; cancelar não mexe no jogo.
    const pending = page.evaluate((bytes) => window.__relevo.importSave(bytes), exported);
    const dialog = page.locator('#dlg-confirm');
    await expect(dialog).toBeVisible();
    await expect(dialog.locator('#confirm-title')).toHaveText('Este save é de outra ROM');
    await dialog.locator('#confirm-cancel').click();
    expect(await pending).toBe('cancelled');
    expect((await fingerprint(page)).ram).toBe(before.ram);

    // Aceitar o aviso importa mesmo.
    const pending2 = page.evaluate((bytes) => window.__relevo.importSave(bytes), exported);
    await expect(dialog).toBeVisible();
    await dialog.locator('#confirm-ok').click();
    expect(await pending2).toBe('imported');
    expect((await fingerprint(page)).ram).not.toBe(before.ram);
  });

  test('recusa ficheiros danificados e ficheiros que não são saves', async ({ page }) => {
    await openApp(page);
    await bootRom(page, DEMO_ROM);
    await pause(page);
    await runFrames(page, 10);
    const exported = await page.evaluate(() => window.__relevo.exportSave());
    const before = await fingerprint(page);

    const broken = [...exported];
    broken[broken.length - 50] = (broken[broken.length - 50]! + 1) & 255;
    expect(await page.evaluate((bytes) => window.__relevo.importSave(bytes), broken)).toBe('error');
    await expect(page.locator('.toast[data-kind="error"]').last()).toHaveText(/checksum/);

    expect(await page.evaluate((bytes) => window.__relevo.importSave(bytes), Array.from(DEMO_ROM))).toBe('error');
    await expect(page.locator('.toast[data-kind="error"]').last()).toHaveText(/não é um save do Relevo/);
    expect((await fingerprint(page)).ram).toBe(before.ram);
  });

  test('o autosave em IndexedDB retoma o jogo depois de recarregar', async ({ page }) => {
    await openApp(page);
    await page.evaluate(
      () =>
        new Promise<void>((resolve) => {
          const request = indexedDB.deleteDatabase('relevo');
          request.onsuccess = request.onerror = request.onblocked = () => resolve();
        }),
    );
    await page.reload();
    await openApp(page);
    await bootRom(page, DEMO_ROM);
    await playAndSaveInGame(page);
    const before = await fingerprint(page);
    await page.evaluate(() => window.__relevo.app.autosave());

    await page.reload();
    await openApp(page);
    await bootRom(page, DEMO_ROM, true);
    await expect(page.locator('.toast').filter({ hasText: 'Retomámos onde ficaste' })).toBeVisible();
    // o estado retomado é o do mapa do jogo, não o ecrã de título de um arranque a frio
    await page.waitForFunction(() => window.__relevo.status().recognized);
    await pause(page);
    const after = await fingerprint(page);
    // o jogo andou alguns frames entre retomar e a pausa; o cartucho vem do autosave
    expect(after.cart).toBe(before.cart);
    expect(after.frame).toBeGreaterThanOrEqual(before.frame);
  });
});
