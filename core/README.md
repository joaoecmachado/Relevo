# Core de emulação

O Relevo não escreve um emulador: usa o [mGBA](https://mgba.io), de Jeffrey
Pfau e contribuidores, na versão para WebAssembly mantida por Nicholas VanCise
([thenick775/mgba](https://github.com/thenick775/mgba), ramo `feature/wasm`),
sob a Mozilla Public License 2.0.

O pacote publicado (`@thenick775/mgba-wasm`) não dá acesso à memória de
vídeo, por isso o Relevo compila o mesmo código com um patch pequeno.

| | |
| --- | --- |
| Código de origem | `thenick775/mgba`, commit `44873cf3b4451677d74ecf295512ca8ffb764009` |
| Alterações | [`patches/0001-relevo-video-state-exports.patch`](patches/0001-relevo-video-state-exports.patch) (MPL-2.0) |
| Resultado | `public/core/mgba.js`, `mgba.wasm`, `mgba.worker.mjs` |
| Compilador | Emscripten 3.1.52 |

## O que o patch muda

Em `src/platform/wasm/main.c`, funções novas exportadas (todas com o prefixo
`relevo`); nenhuma altera a emulação:

- **Instantâneo de vídeo por frame.** Um callback `videoFrameEnded`, na
  thread do core, copia VRAM (96 KiB), OAM, paleta e os registos de E/S de
  vídeo para um buffer protegido por um *seqlock*. `relevoSnapshot()` copia a
  última captura completa para a thread do browser; `relevoPointer()` e
  `relevoSize()` dizem onde estão os dados. Opcionalmente copia também os
  píxeis que o core desenhou, para os testes compararem.
- **Save state em memória** (`relevoSaveState`, `relevoLoadState`), sem passar
  pelo sistema de ficheiros.
- **Save do cartucho** (`relevoSavedataClone`, `relevoSavedataRestore`).
- **Avanço de frames com o jogo em pausa** (`relevoRunFrames`) e
  `relevoFrameCounter`, para testes frame a frame.
- **Leitura de blocos de memória** (`relevoMemoryBlock`), usada só pelos
  testes para comparar a RAM.
- **Cópia das RAM de trabalho por frame** (`relevoSetCaptureRam`): quando a
  vista em voxels está ligada, a EWRAM e a IWRAM vão no mesmo instantâneo que
  o vídeo. É só leitura.
- **Batotas a partir de texto** (`relevoSetCheats`): substitui as batotas
  ativas pelas que o jogador escreveu, com o leitor de batotas do próprio mGBA.

Em `src/platform/wasm/memory.c`: `anonymousMemoryMap` passa a devolver memória
a zeros (como o `mmap` das outras plataformas). Sem isto, os campos reservados
dos save states levavam restos do heap.

Em `src/platform/wasm/CMakeLists.txt`: sem mapa de código-fonte, sem os
shaders pré-carregados (o Relevo não os usa), `_malloc` e `_free` exportados e
duas threads em reserva em vez de cinco.

## Reconstruir

```sh
docker run --rm -v "$PWD":/src -w /src emscripten/emsdk:3.1.52 bash -c \
  'apt-get update && apt-get install -y make cmake patch curl git && bash core/build.sh'
```

ou, com o Emscripten 3.1.52 já no `PATH`, `bash core/build.sh`. O guião
obtém o código do commit acima (por `git`, pelo hash do commit; ou pelo
arquivo do commit, com verificação do SHA-256, onde não houver acesso por
`git`), aplica o patch, compila e copia o resultado para `public/core/`.

### O que está no repositório e o que se obtém ao reconstruir

O binário guardado no repositório foi compilado com o Emscripten 3.1.52
montado a partir do código-fonte, o LLVM 18.1.3 do Ubuntu 24.04 e o Binaryen
116 (o ambiente onde o Relevo foi desenvolvido não tinha acesso ao emsdk).
Nesse ambiente a compilação é reprodutível: correr o guião numa pasta limpa
dá ficheiros iguais byte a byte.

```
9810750ead5cd92c66d2f1fa24fc2fee9ccb11fc0e8b90b9ad014a8ae767ba3d  mgba.js
d3bf6cc90ad4759af29f4aad775ea98719686dc72056108302a2a75d7f71658b  mgba.wasm
f9d85088300f426840d943ab408effb26c2e7e520c30c1296075f2bf7d99247f  mgba.worker.mjs
```

Com a imagem oficial `emscripten/emsdk:3.1.52` o LLVM é outro e **os bytes
não são os mesmos**: o `mgba.worker.mjs` sai igual, o `mgba.js` e o
`mgba.wasm` saem diferentes. O fluxo `Reconstruir a partir do código` do
GitHub Actions compila com essa imagem a cada alteração nesta pasta, mostra os
dois conjuntos de hashes, corre todos os testes de ponta a ponta com o core
acabado de compilar e guarda-o como artefacto da execução.

O fork usa o Emscripten 7 no seu próprio Dockerfile. A versão 3.1.52 foi
escolhida por ser a que o ambiente onde o Relevo foi desenvolvido conseguia
montar; atualizar para a versão do fork é trabalho por fazer.
