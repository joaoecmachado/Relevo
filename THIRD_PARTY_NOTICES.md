# Código de terceiros

O Relevo usa e redistribui os componentes abaixo, todos de licença livre. Os
textos completos das licenças estão em [`public/licenses/`](public/licenses/)
e são publicados com o site (`licenses/README.txt`).

O projeto não inclui nem redistribui jogos, gráficos, música ou marcas de
terceiros. As ROMs do repositório são os homebrews de primeira parte em
[`homebrew/`](homebrew/).

## Redistribuídos no repositório e no site

| Componente | O que é | Licença | Onde está |
| --- | --- | --- | --- |
| [mGBA](https://mgba.io), no fork para WebAssembly [thenick775/mgba](https://github.com/thenick775/mgba) (commit `44873cf3b4451677d74ecf295512ca8ffb764009`), **modificado** | core de emulação | MPL-2.0 | `public/core/` (binário), `core/patches/` (alterações) |
| inih | leitura de ficheiros `.ini`, dentro do core | BSD-3-Clause | dentro de `public/core/mgba.wasm` |
| zlib e minizip | compressão, dentro do core | zlib | idem |
| libpng | imagens PNG, dentro do core | libpng | idem |
| LZMA SDK | compressão, dentro do core | domínio público | idem |
| SDL 2 | áudio, vídeo e entrada do core | zlib | idem |
| Emscripten (runtime), musl, compiler-rt, libc++ | bibliotecas de execução do WebAssembly | MIT / NCSA, MIT, Apache-2.0 com exceção do LLVM | idem e `public/core/mgba.js` |

## Incluídos no site ao construir (vêm do npm)

| Componente | O que é | Licença |
| --- | --- | --- |
| [three.js](https://threejs.org) | motor WebGL da vista 3D | MIT |
| [superdream](https://github.com/achimala/superdream), só o motor Meadow (`ios/Rendering/Meadow`) | água, céu, relva e foco da vista 3D, passados de Metal para GLSL e alterados em `src/voxel/meadow.ts` | MIT |
| [Archivo](https://github.com/Omnibus-Type/Archivo), via `@fontsource-variable/archivo` | tipo de letra da interface | SIL OFL 1.1 |

## mGBA e a MPL-2.0

O core é distribuído em forma executável (`public/core/mgba.wasm` e o código
de arranque `mgba.js` e `mgba.worker.mjs`). Em cumprimento da secção 3.2 da
MPL-2.0:

- o código-fonte original é o commit indicado acima do repositório
  `thenick775/mgba`;
- as alterações do Relevo estão em
  [`core/patches/0001-relevo-video-state-exports.patch`](core/patches/0001-relevo-video-state-exports.patch),
  sob a mesma licença (MPL-2.0);
- [`core/build.sh`](core/build.sh) obtém esse código, aplica o patch e
  reconstrói o binário; [`core/README.md`](core/README.md) descreve as
  alterações e o ambiente de compilação.

O resto do Relevo é um trabalho separado que carrega o core em runtime e fala
com ele pelas funções exportadas; está sob a licença MIT (ver `LICENSE`).

## Ferramentas de desenvolvimento

TypeScript, Vite, Vitest, Playwright e tsx são usados para construir e testar
e não são redistribuídos.
