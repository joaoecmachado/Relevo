import { defineConfig } from '@playwright/test';

/**
 * Testes de ponta a ponta contra a build de produção (`vite preview`).
 *
 * RELEVO_CHROME aponta para um Chrome já instalado quando não se quer (ou não
 * se pode) descarregar o do Playwright. O WebGL corre em software.
 */
const executablePath = process.env.RELEVO_CHROME || undefined;
const port = Number(process.env.RELEVO_PORT || 4173);

export default defineConfig({
  testDir: 'e2e',
  timeout: 90_000,
  fullyParallel: false,
  workers: 1,
  reporter: [['list']],
  use: {
    baseURL: `http://127.0.0.1:${port}`,
    viewport: { width: 1180, height: 820 },
    launchOptions: {
      executablePath,
      args: [
        '--use-gl=angle',
        '--use-angle=swiftshader',
        '--enable-unsafe-swiftshader',
        '--ignore-gpu-blocklist',
        '--autoplay-policy=no-user-gesture-required',
      ],
    },
  },
  webServer: {
    command: `npx vite preview --port ${port} --strictPort`,
    url: `http://127.0.0.1:${port}`,
    reuseExistingServer: true,
    timeout: 60_000,
  },
});
