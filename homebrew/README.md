# Relevo Demo

Um homebrew pequeno, escrito de raiz para o Relevo: um passeio visto de cima
com relva, água, pedra, madeira, árvores, um planalto, uma cabana, gemas para
apanhar, um menu de pausa e save no cartucho. Código e arte são deste projeto
e estão sob a licença MIT. É a única ROM do repositório e a única usada nos
testes.

Foi desenhado para dar ao renderizador o que reconstruir:

| Camada | Conteúdo |
| --- | --- |
| Fundo 2 (atrás) | chão: relva, água animada, caminhos, pedra, madeira, relevo |
| Fundo 3 | objetos recortados: troncos, pedras, cercas, corrimões |
| Fundo 1 | copas das árvores, à frente dos sprites |
| Fundo 0 (à frente) | texto e menus |
| Sprites | jogador, personagem, gemas com rotação, borboletas, cursor do menu |
| Modo bitmap | o ecrã "Sobre", que nenhum perfil reconhece |

## Compilar

```sh
npm run homebrew
```

Gera a arte, o mapa e o perfil (`gen-assets.ts`), compila com clang + lld
(`build.sh`) e fecha a ROM (`finalize.ts`): complemento do cabeçalho, cópia
para `public/demo/relevo-demo.gba` e perfil embutido em
`src/profiles/builtin/relevo-demo.json` com o SHA-256 da ROM.

Precisa de `clang` com o alvo ARM, `ld.lld` e `llvm-objcopy` (LLVM 18 foi o
usado). `TOOLCHAIN=gcc npm run homebrew` usa `arm-none-eabi-gcc`; esse caminho
não foi testado.

## Sem nada de terceiros

- Não usa SDK nem bibliotecas: C autónomo, um arranque em assembly
  (`src/crt0.s`) e meia dúzia de rotinas de apoio (`src/rt.c`).
- Os tiles são funções ou grelhas de texto em `gen-assets.ts`; o tipo de
  letra é uma matriz 5×7 desenhada nesse ficheiro; o mapa é gerado por regras.
- **A zona do cabeçalho onde os jogos comerciais levam o logótipo do
  fabricante fica a zeros.** Esse bitmap não é nosso. Por isso a demo arranca
  em emuladores com BIOS de substituição (como o core do Relevo) mas não numa
  consola real. `finalize.ts` e `scripts/check-no-third-party.ts` falham se a
  zona não estiver vazia.

## Relevo Vila (`vila/`)

Uma vila, uma estrada, uma sala, uma oficina e uns escritórios, para testar a vista em voxels sem nenhum
jogo comercial. Guarda os mapas, os tilesets e as personagens em memória com
a mesma disposição que os jogos de aventura que o leitor reconhece. O mesmo
código compila em três variantes (`F`, `E` e `S`), uma por disposição: a `F`
vai para `public/demo/`, as outras duas para `tests/roms/`. Gráficos, mapas e
código são originais (MIT).
