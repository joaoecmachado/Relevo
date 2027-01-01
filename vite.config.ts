import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import type { Plugin } from 'vite';
import { defineConfig } from 'vitest/config';
import { APP_VERSION } from './src/version.ts';

// Em desenvolvimento e em `vite preview` o servidor envia os cabeçalhos de
// isolamento; em produção (GitHub Pages) é o service worker que os acrescenta.
const isolation = {
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'require-corp',
};

/** Escreve dist/sw.js com a lista dos ficheiros da app e uma versão que muda com eles. */
function serviceWorker(): Plugin {
  let out = 'dist';
  return {
    name: 'relevo-service-worker',
    apply: 'build',
    configResolved(config) {
      out = resolve(config.root, config.build.outDir);
    },
    closeBundle() {
      const files: string[] = [];
      const walk = (dir: string) => {
        for (const entry of readdirSync(dir, { withFileTypes: true })) {
          const path = join(dir, entry.name);
          if (entry.isDirectory()) walk(path);
          else files.push(relative(out, path).replaceAll('\\', '/'));
        }
      };
      walk(out);
      // as licenças leem-se com rede; tudo o resto faz falta para jogar sem ela
      const list = files.filter((f) => f !== 'sw.js' && f !== 'index.html' && !f.startsWith('licenses/')).sort();
      const hash = createHash('sha256');
      for (const f of ['index.html', ...list]) hash.update(f).update(readFileSync(join(out, f)));
      const build = hash.digest('hex').slice(0, 12);
      // a mesma marca na página e num ficheiro à parte: é assim que a app sabe que há uma versão nova
      const index = join(out, 'index.html');
      const html = readFileSync(index, 'utf8');
      const marked = html.replace('name="relevo-build" content="dev"', `name="relevo-build" content="${build}"`);
      if (marked === html) throw new Error('index.html sem a marca relevo-build');
      writeFileSync(index, marked);
      writeFileSync(join(out, 'version.json'), `${JSON.stringify({ version: APP_VERSION, build })}\n`);
      const source = readFileSync(resolve('src/pwa/sw.js'), 'utf8')
        .replace('__VERSION__', build)
        .replace('__FILES__', JSON.stringify(['./', ...list.map((f) => `./${f}`)]));
      writeFileSync(join(out, 'sw.js'), source);
    },
  };
}

export default defineConfig({
  base: './',
  plugins: [serviceWorker()],
  server: { headers: isolation, host: '127.0.0.1' },
  preview: { headers: isolation, host: '127.0.0.1' },
  build: { target: 'es2022', chunkSizeWarningLimit: 1200 },
  test: { include: ['tests/**/*.test.ts'], environment: 'node' },
});
