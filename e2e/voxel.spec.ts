import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { bootRom, fingerprint, nextTick, openApp, openMenu, restartPaused, runFrames, tap } from './helpers';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const rom = (path: string) => readFileSync(join(root, path));
/** O homebrew da vila nas três disposições de memória que a vista conhece. */
const VILA = { F: rom('public/demo/relevo-vila.gba'), E: rom('tests/roms/vila-e.gba'), S: rom('tests/roms/vila-s.gba') };

interface Probe {
  game: string | null;
  field: string | { mapNum: number; playerX: number; playerY: number; camX: number; camY: number; sprites: { player: boolean; object: boolean }[] };
  summary: { map: string; objects: Record<string, number>; neighbours: number; figures: number } | null;
  stats: { triangles: number; calls: number } | null;
}
const probe = (page: Page) => page.evaluate(() => (window.__relevo as unknown as { voxels(): unknown }).voxels() as never) as Promise<Probe>;
const showing = (page: Page) => page.evaluate(() => window.__relevo.status().showing3d);

/** Anda `cells` células com o jogo em pausa, a contar pela posição que a vista lê da RAM. */
async function walk(page: Page, direction: 'up' | 'down' | 'left' | 'right', cells: number): Promise<{ x: number; y: number; map: number }> {
  return page.evaluate(
    ([dir, n]) => {
      const { app, press, release } = window.__relevo;
      const emulator = app.debug.emulator!;
      const view = (app as unknown as { voxels: { bus: { u32(a: number): number; s16(a: number): number; u8(a: number): number }; game: { save: number; saveIsPointer: boolean } } }).voxels;
      const where = () => {
        emulator.takeSnapshotNow();
        const at = view.game.saveIsPointer ? view.bus.u32(view.game.save) : view.game.save;
        return { x: view.bus.s16(at), y: view.bus.s16(at + 2), map: view.bus.u8(at + 5) };
      };
      const from = where();
      let now = from;
      press(dir as string);
      for (let i = 0; i < (n as number) * 20 && Math.abs(now.x - from.x) + Math.abs(now.y - from.y) < (n as number) && now.map === from.map; i++) {
        emulator.runFrames(2);
        now = where();
      }
      release(dir as string);
      emulator.runFrames(40);
      return where();
    },
    [direction, cells] as const,
  );
}

/** Dois frames vistos um a um: a troca de vista espera por confirmação. */
async function frameByFrame(page: Page): Promise<void> {
  for (let i = 0; i < 3; i++) {
    await runFrames(page, 1);
    await nextTick(page);
  }
}

/** Espera que a vista mostre o mundo deste mapa. */
async function settled(page: Page, map: number): Promise<Probe> {
  await expect.poll(async () => {
    const p = await probe(page);
    return typeof p.field === 'string' ? p.field : p.field.mapNum;
  }, { timeout: 30_000 }).toBe(map);
  return probe(page);
}

test.describe('voxels', () => {
  test('a vila abre em voxels: mapa, vizinho, personagens e texto por cima', async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
    await openApp(page, '&view=3d');
    await bootRom(page, VILA.F);
    await expect.poll(() => showing(page), { timeout: 30_000 }).toBe(true);
    await expect(page.locator('#voxels')).toBeVisible();
    await expect(page.locator('#screen3d')).toBeHidden();
    await expect.poll(async () => (await probe(page)).summary?.neighbours, { timeout: 30_000 }).toBe(1);

    const p = await probe(page);
    expect(p.game).toBe('RLVF r0');
    expect(p.summary!.map).toBe('0.0');
    expect(p.summary!.objects.box).toBe(2);
    expect(p.stats!.triangles).toBeGreaterThan(5000);
    if (typeof p.field === 'string') throw new Error(p.field);
    expect(p.field.sprites.filter((s) => s.player)).toHaveLength(1);
    expect(p.field.sprites.filter((s) => s.object)).toHaveLength(4);
    // à luz do dia vê-se até às bordas (os jogos têm sempre uma janela de ecrã ligada; não é uma gruta)
    const shot = (await page.locator('#voxels').screenshot()).toString('base64');
    const corners = await page.evaluate(async (png) => {
      const image = new Image();
      image.src = `data:image/png;base64,${png}`;
      await image.decode();
      const canvas = new OffscreenCanvas(image.width, image.height);
      const ctx = canvas.getContext('2d')!;
      ctx.drawImage(image, 0, 0);
      return [[0.04, 0.5], [0.96, 0.5], [0.5, 0.96], [0.2, 0.3]].map(([x, y]) => {
        const d = ctx.getImageData(Math.round(image.width * x!), Math.round(image.height * y!), 12, 12).data;
        return d.reduce((n, v, i) => n + (i % 4 === 3 ? 0 : v), 0) / (12 * 12 * 3);
      });
    }, shot);
    for (const light of corners) expect(light).toBeGreaterThan(50);
    // enche o palco todo, e não só o retângulo 3:2
    const box = await page.evaluate(() => [document.getElementById('voxels')!.clientWidth, document.getElementById('stage')!.clientWidth]);
    expect(box[0]).toBe(box[1]);

    // a caixa de texto do jogo aparece nítida na camada de cima
    const inked = () => page.evaluate(() => {
      const c = document.getElementById('hud') as HTMLCanvasElement;
      return c.getContext('2d')!.getImageData(0, 0, 240, 160).data.filter((_, i) => i % 4 === 3).reduce((n, a) => n + (a ? 1 : 0), 0);
    });
    expect(await inked()).toBe(0);
    await page.evaluate(() => window.__relevo.app.debug.emulator!.pause());
    await walk(page, 'right', 4);
    await walk(page, 'up', 2);
    await tap(page, 'a', 4, 12);
    await expect.poll(inked).toBeGreaterThan(5000);
    expect(errors).toEqual([]);
  });

  test('passa de mapa a pé, entra numa casa e volta ao 2D nos ecrãs que não são o mundo', async ({ page }) => {
    await openApp(page, '&view=3d');
    await bootRom(page, VILA.F);
    await expect.poll(() => showing(page), { timeout: 30_000 }).toBe(true);
    await page.evaluate(() => window.__relevo.app.debug.emulator!.pause());

    // a norte da vila começa a estrada: a posição muda de referencial sem sair do 3D
    expect(await walk(page, 'up', 16)).toMatchObject({ map: 1, x: 19 });
    const road = await settled(page, 1);
    expect(road.summary!.neighbours).toBe(1);
    expect(await showing(page)).toBe(true);
    await walk(page, 'down', 3);
    await walk(page, 'down', 12);
    await settled(page, 0);

    // a porta da casa azul
    const at = await walk(page, 'down', 1);
    await walk(page, at.y > 14 ? 'up' : 'down', Math.abs(at.y - 14) || 1);
    const now = await walk(page, 'right', 27 - at.x);
    expect(now.x).toBe(27);
    await walk(page, 'up', 2);
    // a porta abre, passa-se, a porta fecha e o mapa carrega
    await tap(page, 'up', 3, 260);
    // a oficina, com um móvel de cada feitio
    const room = await settled(page, 3);
    expect(room.summary!.neighbours).toBe(0);
    expect(room.summary!.objects.furniture).toBeGreaterThan(9);
    // as bolas em cima da mesa assentam no tampo, não no chão
    const balls = await page.evaluate(() => {
      const view = (window.__relevo.app as unknown as { voxels: unknown }).voxels as { figures: { pos: { array: Float32Array }; geometry: { instanceCount: number } }; focus: { y: number } };
      return Array.from({ length: view.figures.geometry.instanceCount }, (_, i) => view.figures.pos.array[i * 4 + 1]! + view.focus.y).filter((y) => y > 4).length;
    });
    expect(balls).toBe(3);

    // o ecrã de ajuda não é o mundo; só abre com a sala já toda à vista
    await runFrames(page, 60);
    await tap(page, 'select', 4, 12);
    await frameByFrame(page);
    await expect.poll(() => showing(page)).toBe(false);
    expect((await probe(page)).field).toBe('not-overworld');
    await expect(page.locator('#voxels')).toBeHidden();
    await tap(page, 'select', 4, 12);
    await frameByFrame(page);
    await expect.poll(() => showing(page)).toBe(true);
  });

  test('ao passar uma porta nunca se vê o 2D, e o mapa novo constrói-se às escuras', async ({ page }) => {
    await page.setViewportSize({ width: 480, height: 270 });
    await openApp(page, '&view=3d');
    await bootRom(page, VILA.F);
    await expect.poll(() => showing(page), { timeout: 30_000 }).toBe(true);
    await page.evaluate(() => window.__relevo.app.debug.emulator!.pause());
    await runFrames(page, 30);
    expect(await walk(page, 'up', 1)).toMatchObject({ x: 19, y: 14 });
    expect(await walk(page, 'right', 8)).toMatchObject({ x: 27, y: 14 });
    await nextTick(page);
    const seen = await page.evaluate(async () => {
      const { app, press, release } = window.__relevo;
      const emulator = app.debug.emulator!;
      const inside = app as unknown as { field: string | { mapNum: number }; voxels: { maps: Map<string, unknown> } };
      const frames: { view: string; canvas: boolean; place: string; built: boolean }[] = [];
      press('up');
      for (let i = 0; i < 260; i++) {
        emulator.runFrames(1);
        await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
        const { field } = inside;
        const place = typeof field === 'string' ? field : `mapa ${field.mapNum}`;
        frames.push({ view: window.__relevo.status().showing3d ? '3D' : '2D', canvas: !document.getElementById('voxels')!.hidden, place, built: inside.voxels.maps.has('0.3') });
        if (place === 'mapa 3' && frames.filter((f) => f.place === 'mapa 3').length > 10) break;
      }
      release('up');
      return frames;
    });
    const loading = seen.filter((f) => f.place === 'not-overworld');
    expect(loading.length).toBeGreaterThan(15);
    expect(seen.filter((f) => f.view === '2D' || !f.canvas)).toEqual([]);
    expect(loading[loading.length - 1]!.built).toBe(true);
    expect(seen[seen.length - 1]!.place).toBe('mapa 3');
  });

  for (const variant of ['F', 'E'] as const) {
    test(`a porta abre e a montada flutua, na disposição ${variant}`, async ({ page }) => {
      const errors: string[] = [];
      page.on('pageerror', (e) => errors.push(e.message));
      page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
      await page.setViewportSize({ width: 480, height: 270 });
      await openApp(page, '&view=3d');
      await bootRom(page, VILA[variant]);
      await expect.poll(() => showing(page), { timeout: 30_000 }).toBe(true);
      await page.evaluate(() => window.__relevo.app.debug.emulator!.pause());
      await runFrames(page, 30);
      /** A porta, a montada e por onde se vê a personagem, no frame atual. */
      const look = async () => {
        await nextTick(page);
        return page.evaluate(() => {
          const view = (window.__relevo.app as unknown as { voxels: unknown }).voxels as {
            door: { x: number; y: number; cells: unknown[] } | null;
            doorMesh: { visible: boolean };
            openingBytes: Uint8Array;
            mountMeshes: { visible: boolean }[];
            figures: { front: { array: Float32Array }; geometry: { instanceCount: number } };
            focus: { z: number };
          };
          const fronts = Array.from({ length: view.figures.geometry.instanceCount }, (_, i) => [view.figures.front.array[i * 2]!, view.figures.front.array[i * 2 + 1]!] as const).filter(([z]) => z > -1e5);
          return {
            door: view.door && view.doorMesh.visible ? { x: view.door.x, y: view.door.y, cells: view.door.cells.length } : null,
            hole: view.openingBytes.reduce((n, v) => n + (v ? 1 : 0), 0),
            mount: view.mountMeshes.every((m) => m.visible),
            through: fronts.filter(([, mask]) => mask === 1).length,
            riding: fronts.filter(([, mask]) => mask === 0).length,
          };
        });
      };
      const steps = async (n: number) => {
        const seen = [];
        for (let i = 0; i < n; i++) {
          await runFrames(page, 4);
          seen.push(await look());
        }
        return seen;
      };

      await walk(page, 'up', 1);
      await walk(page, 'right', 8);
      expect(await walk(page, 'up', 2)).toMatchObject({ x: 27, y: 12, map: 0 });
      expect((await look()).door).toBeNull();
      await tap(page, 'up', 3, 1);
      const entering = await steps(30);
      // uma célula na disposição F, duas nas outras; abre-se aos poucos
      const open = entering.filter((v) => v.door);
      expect(open.length).toBeGreaterThan(8);
      for (const v of open) expect(v.door).toEqual({ x: 27, y: 11, cells: variant === 'F' ? 1 : 2 });
      expect(Math.max(...open.map((v) => v.hole))).toBeGreaterThan(open[0]!.hole);
      // ao passar, a personagem vê-se só através do vão
      expect(open.some((v) => v.through > 0)).toBe(true);
      expect(entering[entering.length - 1]!.door).toBeNull();

      // à saída a porta já está aberta, e fecha-se
      await runFrames(page, 160);
      await settled(page, 3);
      await tap(page, 'down', 12, 1);
      const leaving = await steps(70);
      expect(leaving.some((v) => v.door && v.through > 0)).toBe(true);
      expect(leaving[leaving.length - 1]!.door).toBeNull();
      await settled(page, 0);

      // do lado de baixo do caminho está o lago
      await walk(page, 'down', 5);
      expect((await look()).mount).toBe(false);
      await tap(page, 'down', 3, 20);
      await tap(page, 'a', 3, 70);
      const riding = await look();
      expect(riding.mount).toBe(true);
      expect(riding.riding).toBe(1);
      await walk(page, 'down', 2);
      expect((await look()).mount).toBe(true);
      await walk(page, 'up', 3);
      expect((await look()).mount).toBe(false);
      expect(errors).toEqual([]);
    });
  }

  for (const variant of ['E', 'S'] as const) {
    test(`a mesma vila na disposição ${variant}`, async ({ page }) => {
      await openApp(page, '&view=3d');
      await bootRom(page, VILA[variant]);
      await expect.poll(() => showing(page), { timeout: 30_000 }).toBe(true);
      const p = await probe(page);
      expect(p.game).toBe(`RLV${variant} r0`);
      expect(p.summary!.objects.box).toBe(2);
      if (typeof p.field === 'string') throw new Error(p.field);
      expect([p.field.playerX, p.field.playerY]).toEqual([19, 15]);
      expect(p.field.sprites.filter((s) => s.object)).toHaveLength(4);
    });
  }

  test('a vista em voxels não muda um único byte do jogo', async ({ page }) => {
    const play = async (between: () => Promise<void>) => {
      await restartPaused(page);
      await runFrames(page, 60);
      for (const [dir, frames] of [['up', 60], ['left', 90], ['down', 40], ['right', 70]] as const) {
        await page.evaluate((d) => window.__relevo.press(d), dir);
        await runFrames(page, frames);
        await page.evaluate((d) => window.__relevo.release(d), dir);
        await runFrames(page, 8);
        await between();
      }
      return fingerprint(page);
    };
    await openApp(page, '&view=2d');
    await bootRom(page, VILA.F);
    const plain = await play(async () => undefined);
    await page.click('#btn-3d');
    const voxels = await play(async () => {
      await page.waitForTimeout(300);
      expect((await probe(page)).summary).not.toBeNull();
    });
    expect(voxels).toEqual(plain);
  });

  test('verifica todos os mapas e visita-os sem tocar no jogo', async ({ page }) => {
    await openApp(page, '&view=3d');
    await bootRom(page, VILA.F);
    await expect.poll(() => showing(page), { timeout: 30_000 }).toBe(true);
    await restartPaused(page);
    await runFrames(page, 60);
    const before = await fingerprint(page);

    await openMenu(page, 'about');
    await page.click('#survey-run');
    await expect(page.locator('#survey-line')).toContainText('5 ', { timeout: 60_000 });
    await expect(page.locator('#survey-save')).toBeVisible();
    await expect(page.locator('#survey-list li')).toHaveCount(0);

    const place = () => page.evaluate(() => {
      const view = (window.__relevo.app as unknown as { voxels: { focus: { x: number; z: number }; summary: { map: string } | null } }).voxels;
      const f = view.focus;
      return { map: view.summary?.map, x: Math.round(f.x), z: Math.round(f.z) };
    });
    await page.click('#survey-browse');
    await expect(page.locator('#visit')).toBeVisible();
    await expect(page.locator('#voxels')).toBeVisible();
    expect((await place()).map).toBe('0.0');
    for (const map of ['0.1', '0.2', '0.3']) {
      await page.click('#visit-next');
      expect((await place()).map).toBe(map);
    }
    // os direcionais passeiam a câmara
    const from = await place();
    await page.evaluate(() => window.__relevo.app.debug && window.dispatchEvent(new KeyboardEvent('keydown', { code: 'ArrowRight', key: 'ArrowRight' })));
    await expect.poll(async () => (await place()).x).toBeGreaterThan(from.x + 8);
    await page.evaluate(() => window.dispatchEvent(new KeyboardEvent('keyup', { code: 'ArrowRight', key: 'ArrowRight' })));

    await page.click('#visit-close');
    await expect(page.locator('#visit')).toBeHidden();
    await expect.poll(async () => (await place()).map).toBe('0.0');
    expect(await fingerprint(page)).toEqual(before);

    // um problema na lista leva ao sítio
    await openMenu(page, 'about');
    await page.evaluate(() => {
      const panel = (window.__relevo.app as unknown as { surveyPanel: { show(r: unknown): void } }).surveyPanel;
      panel.show({ game: 'X', seconds: 1, maps: [{ findings: [1] }], issues: [{ fault: 'flat', ids: [1], weight: 1, places: [{ key: '0.3', x: 3, y: 4 }, { key: '0.2', x: 2, y: 2 }] }] });
    });
    await page.locator('#survey-list button').first().click();
    await expect(page.locator('#visit-text')).toHaveText('Ficou deitado no chão. Mapa 0.3 (1 de 2)');
    expect(await place()).toMatchObject({ map: '0.3', x: 56, z: 72 });
  });

  test('visitar um mapa com o jogo a meio de um escurecer mostra-o às claras', async ({ page }) => {
    await page.setViewportSize({ width: 480, height: 270 });
    await openApp(page, '&view=3d');
    await bootRom(page, VILA.F);
    await expect.poll(() => showing(page), { timeout: 30_000 }).toBe(true);
    await restartPaused(page);
    const fade = () => page.evaluate(() => (window.__relevo.app as unknown as { voxels: { shared: { uFadeMul: { value: { x: number } } } } }).voxels.shared.uFadeMul.value.x);
    // no arranque a vila clareia do preto
    await expect.poll(async () => {
      await runFrames(page, 1);
      await nextTick(page);
      return fade();
    }, { intervals: [10] }).toBeLessThan(0.5);
    await page.evaluate(() => (window.__relevo.app as unknown as { startVisit(s: object): unknown }).startVisit({ key: '0.0', x: 28, y: 21, label: '0.0' }));
    await nextTick(page);
    expect(await fade()).toBe(1);
  });

  test('a luz e a água modernas ligam-se e desligam-se, sem erros gráficos', async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
    await openApp(page, '&view=3d');
    await bootRom(page, VILA.F);
    await expect.poll(() => showing(page), { timeout: 30_000 }).toBe(true);
    /** Cor média de um quadrado no meio da vista, com o lago à frente. */
    const pond = async () => {
      await page.evaluate(() => (window as any).__relevo.app.startVisit({ key: '0.0', x: 28, y: 21, label: '0.0' }));
      await page.waitForTimeout(600);
      const png = (await page.locator('#voxels').screenshot()).toString('base64');
      return page.evaluate(async (data) => {
        const image = new Image();
        image.src = `data:image/png;base64,${data}`;
        await image.decode();
        const canvas = new OffscreenCanvas(image.width, image.height);
        const ctx = canvas.getContext('2d')!;
        ctx.drawImage(image, 0, 0);
        const d = ctx.getImageData(image.width * 0.42, image.height * 0.45, 80, 30).data;
        const sum = [0, 0, 0];
        for (let i = 0; i < d.length; i += 4) for (let k = 0; k < 3; k++) sum[k]! += d[i + k]!;
        return sum.map((v) => v / (d.length / 4)) as [number, number, number];
      }, png);
    };
    const set = (on: boolean) => page.evaluate((v) => {
      const box = document.getElementById('fx-modern') as HTMLInputElement;
      box.checked = v;
      box.dispatchEvent(new Event('change', { bubbles: true }));
    }, on);
    await expect(page.locator('#fx-modern')).toBeChecked();
    const modern = await pond();
    await set(false);
    const before = await pond();
    // as duas são azuis; a moderna puxa ao verde-água
    for (const c of [modern, before]) expect(c[2]).toBeGreaterThan(c[0] + 30);
    expect(modern[1] / modern[2]).toBeGreaterThan(before[1] / before[2] + 0.05);
    await set(true);
    expect(errors).toEqual([]);
  });
});
