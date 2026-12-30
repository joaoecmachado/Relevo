import { defineConfig } from '@playwright/test';

/**
 * Testes de ponta a ponta contra a build de produção (`vite preview`).
 *
 * RELEVO_CHROME aponta para um Chrome já instalado quando não se quer (ou não
 * se pode) descarregar o do Playwright. O WebGL corre em software.
 */
const executablePath = process.env.RELEVO_CHROME || undefined;
const port = Number(process.env.RELEVO_PORT || 4173);
/** Segundo servidor: só ficheiros estáticos num subcaminho, como o GitHub Pages. */
const staticPort = port + 1;
process.env.RELEVO_STATIC_URL = `http://127.0.0.1:${staticPort}/Relevo/`;

export default defineConfig({
  testDir: 'e2e',
  // o WebGL corre em software: os testes com 3D são lentos em máquinas pequenas
  timeout: process.env.CI ? 240_000 : 120_000,
  retries: process.env.CI ? 1 : 0,
  fullyParallel: false,
  workers: 1,
  reporter: [['list']],
  use: {
    baseURL: `http://127.0.0.1:${port}`,
    viewport: { width: 1180, height: 820 },
  },
  projects: [
    {
      // o browser normal dos testes: WebGL por software
      name: 'chrome',
      testIgnore: /nowebgl\.spec\.ts/,
      use: {
        launchOptions: {
          executablePath,
          args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--autoplay-policy=no-user-gesture-required'],
        },
      },
    },
    {
      // um browser sem WebGL nenhum, como uma máquina sem placa gráfica
      name: 'sem-webgl',
      testMatch: /nowebgl\.spec\.ts/,
      use: { launchOptions: { executablePath, args: ['--disable-gpu', '--disable-software-rasterizer'] } },
    },
  ],
  webServer: [
    {
      command: `npx vite preview --port ${port} --strictPort`,
      url: `http://127.0.0.1:${port}`,
      reuseExistingServer: true,
      timeout: 60_000,
    },
    {
      command: `node scripts/static-server.mjs ${staticPort} Relevo`,
      url: `http://127.0.0.1:${staticPort}/Relevo/`,
      reuseExistingServer: true,
      timeout: 60_000,
    },
  ],
});
