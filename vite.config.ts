import { defineConfig } from 'vitest/config';

// Em desenvolvimento e em `vite preview` o servidor envia os cabeçalhos de
// isolamento; em produção (GitHub Pages) é o coi-serviceworker que os acrescenta.
const isolation = {
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'require-corp',
};

export default defineConfig({
  base: './',
  server: { headers: isolation, host: '127.0.0.1' },
  preview: { headers: isolation, host: '127.0.0.1' },
  build: { target: 'es2022', chunkSizeWarningLimit: 900 },
  test: { include: ['tests/**/*.test.ts'], environment: 'node' },
});
