Relevo — licenças e código-fonte dos componentes
=================================================

O Relevo (a aplicação, o homebrew de demonstração e a sua arte) é software
livre sob a licença MIT. Código-fonte: https://github.com/joaoecmachado/Relevo

O site inclui código de terceiros, todo de licença livre. Os textos das
licenças estão nesta pasta.

Core de emulação (core/mgba.js, core/mgba.wasm, core/mgba.worker.mjs)
---------------------------------------------------------------------
  mGBA, de Jeffrey Pfau e contribuidores, na versão para WebAssembly de
  Nicholas VanCise (thenick775) — Mozilla Public License 2.0
    texto: mGBA-MPL-2.0.txt
    código-fonte original: https://github.com/thenick775/mgba
      commit 44873cf3b4451677d74ecf295512ca8ffb764009 (ramo feature/wasm)
    ESTE BINÁRIO FOI MODIFICADO pelo Relevo. As alterações, em forma de
    código-fonte e sob a mesma licença (MPL-2.0), e o guião que reconstrói
    o binário a partir do código, estão em:
      https://github.com/joaoecmachado/Relevo/tree/main/core

  Compilados dentro do mesmo binário:
    inih, de Ben Hoyt — BSD de 3 cláusulas ........ inih-BSD-3-Clause.txt
    zlib, de Jean-loup Gailly e Mark Adler, com o
      minizip de Gilles Vollant ................... zlib.txt
    libpng ........................................ libpng.txt
    LZMA SDK, de Igor Pavlov ...................... domínio público
    SDL 2, de Sam Lantinga e contribuidores ....... SDL2-zlib.txt
    Emscripten (biblioteca de execução) ........... Emscripten.txt
    musl libc ..................................... musl-MIT.txt
    compiler-rt, libc++ e libc++abi (LLVM) ........ Apache-2.0 com a exceção
        do LLVM, que dispensa a atribuição em código compilado

Outros componentes
------------------
  three.js (dentro do JavaScript da aplicação) — MIT ... three.js-MIT.txt
  Água, céu, relva e foco da vista 3D: adaptados do motor Meadow do
    superdream, de Anshu Chimala e contribuidores — MIT . superdream-MIT.txt
      código-fonte original: https://github.com/achimala/superdream
        (só a parte sob MIT, ios/Rendering/Meadow; passada de Metal para GLSL
        e alterada pelo Relevo em src/voxel/meadow.ts)
  Tipo de letra Archivo, de Omnibus-Type — SIL OFL 1.1 . Archivo-OFL-1.1.txt

Demonstração
------------
  demo/relevo-demo.gba é um homebrew escrito para este projeto (código e
  arte), sob a licença MIT. Código-fonte:
    https://github.com/joaoecmachado/Relevo/tree/main/homebrew

O Relevo não inclui nem distribui jogos. As ROMs que abrires ficam apenas no
teu dispositivo.
