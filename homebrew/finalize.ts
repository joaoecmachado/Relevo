/**
 * Relevo Demo — passo final da compilação.
 *
 *  1. Preenche o byte de complemento do cabeçalho.
 *  2. Confirma que a área do logótipo continua vazia (nenhum bitmap de terceiros).
 *  3. Copia a ROM para public/demo/ e escreve o perfil embutido com o hash dela.
 *
 * Licença MIT.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');

/** Verifica o cabeçalho, preenche o complemento e alinha a 4 bytes. */
function finish(path: string): Buffer {
  const rom = readFileSync(path);
  if (rom[3] !== 0xea || rom[0xb2] !== 0x96) throw new Error(`${path}: cabeçalho inesperado`);
  for (let i = 0x04; i < 0xa0; i++) {
    if (rom[i] !== 0) throw new Error(`a área do logótipo devia estar vazia (byte 0x${i.toString(16)})`);
  }
  let sum = 0;
  for (let i = 0xa0; i <= 0xbc; i++) sum += rom[i]!;
  rom[0xbd] = -(sum + 0x19) & 0xff;
  // não há enchimento até uma potência de dois porque não é preciso
  const padded = Buffer.concat([rom, Buffer.alloc((4 - (rom.length % 4)) % 4)]);
  writeFileSync(path, padded);
  return padded;
}

const padded = finish(join(here, 'build', 'relevo-demo.gba'));
const sha256 = createHash('sha256').update(padded).digest('hex');
mkdirSync(join(root, 'public', 'demo'), { recursive: true });
writeFileSync(join(root, 'public', 'demo', 'relevo-demo.gba'), padded);

const body = JSON.parse(readFileSync(join(here, 'build', 'profile-body.json'), 'utf8')) as {
  tiles: Record<string, unknown>;
};
const profile = {
  format: 'relevo-profile',
  version: 1,
  name: 'Relevo Demo',
  rom: { sha256, size: padded.length },
  // a demo escreve o mapa inteiro (64x64 tiles) na VRAM: pode ver-se para lá do ecrã
  settings: { fullMap: true },
  tiles: body.tiles,
};
mkdirSync(join(root, 'src', 'profiles', 'builtin'), { recursive: true });
writeFileSync(join(root, 'src', 'profiles', 'builtin', 'relevo-demo.json'), JSON.stringify(profile, null, 1) + '\n');

console.log(`ROM: ${padded.length} bytes, sha256 ${sha256}`);

// A vila na disposição F vai para o site; as outras duas só servem os testes.
for (const [variant, to] of [['F', 'public/demo/relevo-vila.gba'], ['E', 'tests/roms/vila-e.gba'], ['S', 'tests/roms/vila-s.gba']] as const) {
  const from = join(here, 'build', `vila-${variant}`, 'vila.gba');
  if (!existsSync(from)) continue;
  const data = finish(from);
  mkdirSync(dirname(join(root, to)), { recursive: true });
  writeFileSync(join(root, to), data);
  console.log(`${to}: ${data.length} bytes`);
}
