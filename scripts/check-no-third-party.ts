/**
 * Regra do projeto: nenhuma ROM, sprite, música ou marca de terceiros no
 * repositório, no site ou nas capturas. Este script falha quando encontra
 * algo que a quebre:
 *
 *  1. ficheiros binários (ROMs, saves, imagens, áudio, vídeo...) que não
 *     estejam na lista curta de ficheiros de primeira parte ou de terceiros
 *     com licença livre e atribuição;
 *  2. a demo, se não for o homebrew do repositório (título, código, zona do
 *     logótipo a zeros, hash igual ao do perfil embutido);
 *  3. nomes de marcas de consolas, editoras e séries de jogos no texto.
 *
 * As marcas não estão escritas aqui: a lista guarda só o início do SHA-256
 * de cada nome normalizado (minúsculas, sem acentos nem espaços), para que
 * nem a lista de proibições as ponha no repositório. Para acrescentar um
 * nome: npx tsx scripts/check-no-third-party.ts --hash "Nome"
 *
 * Verifica os ficheiros seguidos pelo git e, se existir, o site em dist/.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, extname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/** Início do SHA-256 dos nomes que não podem aparecer. */
const FORBIDDEN = new Set([
  '0fa75cb541c79d23', '243b7cf6f2e67995', '43999461d22f6784', '44cddc3f1be25271', '468f5eb55d3000a2', 
  '579d45e0f5ca37c1', '5839ecdfd43bc746', '592701839ced7b91', '6e649ccc4f5484fa', '719d3350ed9fa920', '765ad9f4c7e62e31',
  '774a9899e2d8d6ae', '7acbe7f71e8d5d51', '7c5232c54cf5dce6', '885ccdcc9119306a', '8baf52d87b10a4f1', '8d01416611a03b7c',
  '8d0c33219b8b4532', 'a2d7cd5aba4611fd', 'abffbe4fe8a67dfd', 'b1244eded975566d', 'c013d16a335e2e40', 'c0a4942143e872cd',
  'c0e687a2d1fc85ee', 'c1e4c2295845340c', 'c29cc5759ba4970a', 'd8c504310622ac30', 'e6cc4839d1506503', 'eaa2bded32cc585d',
  'f2423d071f26082d', 'f49bda4822c33239',
]);

/**
 * Código de terceiros, com licença livre e atribuição em THIRD_PARTY_NOTICES.md.
 * O texto destes ficheiros não é nosso (o core traz, por exemplo, uma base de
 * dados de comandos com os nomes dos fabricantes), por isso não é analisado.
 */
const THIRD_PARTY_CODE = [/^public\/core\//, /^public\/licenses\//, /^package-lock\.json$/, /^core\/\.work\//];
const THIRD_PARTY_IN_SITE = [/^core\//, /^licenses\//];

/** Binários permitidos no repositório: caminho -> o que é. */
const ALLOWED_BINARIES: [RegExp, string][] = [
  [/^public\/demo\/relevo-demo\.gba$/, 'homebrew de primeira parte (verificado abaixo)'],
  [/^public\/demo\/relevo-vila\.gba$/, 'homebrew de primeira parte (verificado abaixo)'],
  [/^tests\/roms\/vila-[es]\.gba$/, 'o mesmo homebrew noutras disposições de memória (verificado abaixo)'],
  [/^public\/icons\/icon-(180|192|512)\.png$/, 'ícone de primeira parte, gerado de public/icon.svg'],
  [/^public\/core\/mgba\.wasm$/, 'core mGBA compilado (MPL-2.0), ver core/'],
  [/^docs\/[a-z0-9-]+\.png$/, 'capturas da demo de primeira parte'],
];
const ALLOWED_IN_SITE: [RegExp, string][] = [
  [/^demo\/relevo-demo\.gba$/, 'homebrew de primeira parte'],
  [/^demo\/relevo-vila\.gba$/, 'homebrew de primeira parte'],
  [/^icons\/icon-(180|192|512)\.png$/, 'ícone de primeira parte'],
  [/^core\/mgba\.wasm$/, 'core mGBA compilado'],
  [/^assets\/archivo-[A-Za-z0-9_-]+\.woff2$/, 'tipo de letra Archivo (OFL-1.1)'],
];

const BINARY_EXTENSIONS = new Set([
  '.gba', '.agb', '.gb', '.gbc', '.nds', '.bin', '.rom', '.sav', '.srm', '.ss0', '.ss1', '.sgm', '.relevo', '.ips', '.ups', '.bps',
  '.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.ico', '.avif', '.psd', '.aseprite', '.ase',
  '.mp3', '.ogg', '.wav', '.flac', '.m4a', '.mid', '.midi', '.mod', '.xm', '.s3m', '.it', '.gsf', '.minigsf', '.sf2',
  '.mp4', '.webm', '.mov', '.zip', '.7z', '.rar', '.gz', '.wasm', '.woff', '.woff2', '.ttf', '.otf', '.pdf',
]);

const normalize = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
const hashOf = (s: string) => createHash('sha256').update(s).digest('hex').slice(0, 16);

if (process.argv[2] === '--hash') {
  const term = normalize(process.argv.slice(3).join(' ')).replace(/[^a-z0-9]+/g, '');
  console.log(`'${hashOf(term)}', // (${term.length} letras)`);
  process.exit(0);
}

const problems: string[] = [];
const cache = new Map<string, boolean>();
const isForbidden = (token: string): boolean => {
  let hit = cache.get(token);
  if (hit === undefined) {
    hit = FORBIDDEN.has(hashOf(token));
    cache.set(token, hit);
  }
  return hit;
};

/** Procura nomes proibidos: palavras soltas e sequências de duas ou três palavras. */
function scanText(file: string, text: string): void {
  const lines = normalize(text).split('\n');
  lines.forEach((line, index) => {
    const words = line.match(/[a-z0-9]+/g);
    if (!words) return;
    for (let i = 0; i < words.length; i++) {
      let joined = '';
      for (let n = 0; n < 3 && i + n < words.length; n++) {
        joined += words[i + n];
        if (joined.length >= 4 && isForbidden(joined)) problems.push(`${file}:${index + 1}: nome de marca de terceiros (${joined.length} letras, a começar em "${joined.slice(0, 2)}…")`);
      }
    }
  });
}

function looksBinary(bytes: Uint8Array): boolean {
  const n = Math.min(bytes.length, 4096);
  for (let i = 0; i < n; i++) if (bytes[i] === 0) return true;
  return false;
}

function checkFile(label: string, path: string, rel: string, allowed: [RegExp, string][], skipText: RegExp[]): void {
  const bytes = readFileSync(path);
  const binary = BINARY_EXTENSIONS.has(extname(rel).toLowerCase()) || looksBinary(bytes);
  if (binary) {
    if (!allowed.some(([pattern]) => pattern.test(rel))) problems.push(`${label}${rel}: ficheiro binário fora da lista de permitidos`);
    return;
  }
  if (skipText.some((pattern) => pattern.test(rel))) return;
  scanText(`${label}${rel}`, bytes.toString('utf8'));
}

// 1 e 3: ficheiros do repositório
const tracked = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], { cwd: root, encoding: 'utf8' })
  .split('\0')
  .filter(Boolean);
for (const rel of tracked) {
  const path = join(root, rel);
  if (!existsSync(path) || !statSync(path).isFile()) continue;
  checkFile('', path, rel, ALLOWED_BINARIES, THIRD_PARTY_CODE);
}

// o site construído
const dist = join(root, 'dist');
let siteFiles = 0;
if (existsSync(dist)) {
  const walk = (dir: string): void => {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) walk(path);
      else {
        siteFiles++;
        checkFile('dist/', path, relative(dist, path).split('\\').join('/'), ALLOWED_IN_SITE, THIRD_PARTY_IN_SITE);
      }
    }
  };
  walk(dist);
}

// 2: as ROMs são mesmo os homebrews do repositório
const ROMS: [string, string, string][] = [
  ['public/demo/relevo-demo.gba', 'RELEVO DEMO', 'RLVD'],
  ['public/demo/relevo-vila.gba', 'RELEVO VILA', 'RLVF'],
  ['tests/roms/vila-e.gba', 'RELEVO VILA', 'RLVE'],
  ['tests/roms/vila-s.gba', 'RELEVO VILA', 'RLVS'],
];
for (const [rel, wantTitle, wantCode] of ROMS) {
  const path = join(root, rel);
  if (!existsSync(path) || !tracked.includes(rel)) {
    problems.push(`${rel}: em falta, ou ignorado pelo git`);
    continue;
  }
  const rom = readFileSync(path);
  const title = rom.subarray(0xa0, 0xac).toString('latin1').replace(/\0+$/, '');
  const code = rom.subarray(0xac, 0xb0).toString('latin1');
  if (title !== wantTitle || code !== wantCode) problems.push(`${rel}: cabeçalho inesperado ("${title}", "${code}")`);
  // a zona onde os jogos comerciais levam o logótipo do fabricante tem de estar a zeros
  if (rom.subarray(0x04, 0xa0).some((b) => b !== 0)) problems.push(`${rel}: a zona do logótipo do cabeçalho não está a zeros`);
  if (rom.length > 262144) problems.push(`${rel}: maior do que o esperado para um homebrew`);
}
const demoSha = createHash('sha256').update(readFileSync(join(root, ROMS[0]![0]))).digest('hex');
const demoProfile = JSON.parse(readFileSync(join(root, 'src/profiles/builtin/relevo-demo.json'), 'utf8')) as { rom?: { sha256?: string } };
if (demoProfile.rom?.sha256 !== demoSha) problems.push('public/demo/relevo-demo.gba: o hash não coincide com o do perfil embutido (corre "npm run homebrew")');

if (problems.length > 0) {
  console.error(`Encontrado conteúdo que não pode estar no repositório ou no site:\n- ${problems.join('\n- ')}`);
  process.exit(1);
}
console.log(`Sem ROMs, gráficos, música ou marcas de terceiros: ${tracked.length} ficheiros do repositório${siteFiles ? ` e ${siteFiles} do site` : ''} verificados.`);
