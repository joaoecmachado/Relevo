# Decisões

Registo das decisões tomadas ao construir o Relevo, pela ordem em que apareceram.
Cada entrada diz o que foi decidido, porquê e o que ficou de fora. No fim está
a lista do que falhou e do que não foi testado.

## 0. Princípios que valem para tudo

- **A ROM é do utilizador e não sai do dispositivo.** É lida para memória e
  escrita no sistema de ficheiros virtual do core (RAM). Não é guardada em
  IndexedDB nem enviada. A página tem uma Content-Security-Policy com
  `connect-src 'self'`: mesmo um erro de programação não conseguiria ligar-se
  a outro servidor.
- **Nem o hash da ROM sai do dispositivo.** Os perfis embutidos fazem parte do
  JavaScript e a procura é local; nunca se pede um ficheiro cujo nome dependa
  da ROM.
- **Nada de terceiros no repositório, no site ou nas capturas**: nenhuma ROM,
  sprite, música ou marca. A única ROM do repositório é a demo de primeira
  parte (`homebrew/`), com código e arte escritos para este projeto.
  `scripts/check-no-third-party.ts` verifica isto em cada build.
- **A lógica do jogo não é alterada.** O core emula; o Relevo só lê memória
  de vídeo depois de cada frame terminar.
- **O que não se reconhece fica como era.** Em caso de dúvida mostra-se o 2D
  original do core, que continua sempre a ser desenhado por baixo.

## 1. Primeiro passo: ler VRAM, OAM, paletas e registos a cada frame

**Verificado:** `@thenick775/mgba-wasm@2.7.1` (o pacote publicado) não expõe
nenhuma destas leituras. Exporta 76 símbolos; nenhum dá acesso à memória de
vídeo nem aos registos, e sem um ponteiro para as estruturas do core não há
forma suportada de as encontrar no heap.

**Decisão:** recompilar o core com as funções expostas, como pedido.

- Fonte: `thenick775/mgba`, ramo `feature/wasm`, commit
  `44873cf3b4451677d74ecf295512ca8ffb764009` (MPL-2.0). É o mesmo código do
  pacote npm; o Relevo acrescenta-lhe um patch pequeno
  (`core/patches/0001-relevo-video-state-exports.patch`).
- O patch acrescenta, em `src/platform/wasm/main.c`:
  - uma captura no fim de cada frame (callback `videoFrameEnded`, na thread
    que corre o core) de VRAM (96 KiB), OAM (1 KiB), paleta (1 KiB) e dos
    registos de E/S de vídeo, para um buffer protegido por um *seqlock*;
  - `relevoSnapshot()` para a thread do browser copiar a última captura
    completa, sem nunca ler um frame a meio;
  - save state para memória (`relevoSaveState`/`relevoLoadState`), acesso
    direto ao save do cartucho, avanço de frames com o jogo em pausa
    (`relevoRunFrames`) e leitura de blocos de memória para os testes.
- O momento da captura é o início do VBlank, antes de a rotina de VBlank do
  jogo correr: é exatamente o estado com que a última linha do frame foi
  desenhada.
- **Registos só de escrita** (scroll, matrizes afins) leem-se bem porque o
  core guarda o último valor escrito em `memory.io`.
- **Limite conhecido:** só se vê o valor dos registos no fim do frame.
  Efeitos que mudam registos a meio do ecrã (por linha, em HBlank) não são
  reproduzidos no 3D.

**Correção incluída no patch:** `anonymousMemoryMap` do porto WebAssembly
devolvia memória por inicializar (nas outras plataformas é um `mmap`, que vem
a zeros). Os campos reservados dos save states ficavam com restos do heap:
mudavam de sessão para sessão e podiam, em teoria, levar para o ficheiro
bytes de outras zonas de memória. Agora a memória é posta a zeros.

**Como foi compilado** (ver `core/README.md`): o ambiente de trabalho não
tinha acesso aos binários do emsdk nem a Docker, por isso o Emscripten 3.1.52
foi montado a partir do código-fonte, com o LLVM 18.1.3 do sistema e o
Binaryen 116 compilado localmente. O fork usa o Emscripten 7.0.5 no seu
Dockerfile; a versão mais antiga foi a mais recente compatível com o LLVM 18
disponível. Diferenças em relação ao pacote publicado:

- sem `--preload-file shaders` (o Relevo não usa os shaders do mGBA; menos um
  ficheiro para servir);
- sem mapa de código-fonte;
- `PTHREAD_POOL_SIZE=2` em vez de 5 (uma thread para o core e uma de reserva);
- `_malloc` e `_free` exportados;
- com o Emscripten 3.1.52 os workers têm ficheiro próprio
  (`mgba.worker.mjs`).

Mantém-se a variante com threads, que é a que justifica o
`coi-serviceworker` pedido: o core corre na sua própria thread e a thread do
browser fica livre para o 3D.

## 2. Homebrew de desenvolvimento e teste

**Decisão:** escrever um homebrew próprio em vez de usar um de terceiros.
Assim "desenvolver e testar só com homebrew de licença livre" e "nenhuma ROM
de terceiros no repositório" cumprem-se as duas sem exceções: a ROM de teste
pode estar no repositório porque é de primeira parte (MIT, código e arte).

- `homebrew/` tem C autónomo (sem SDK nem bibliotecas), um arranque em
  assembly e um gerador (`gen-assets.ts`) que cria tiles, tipo de letra,
  sprites, mapa e o perfil correspondente.
- O jogo foi desenhado para exercitar o renderizador: chão com relva, água
  animada, pedra e madeira; um planalto e muros com altura; copas de árvores
  numa camada à frente dos sprites; texto e menus noutra; sprites normais,
  com rotação e de menu; um ecrã em modo bitmap que nenhum perfil reconhece;
  save em SRAM.
- **A área do logótipo do cabeçalho fica a zeros.** Esse bitmap é de
  terceiros. A consequência é que a demo arranca em emuladores com BIOS de
  substituição (como este core) mas não em hardware real. `finalize.ts`
  falha a compilação se a área não estiver vazia.
- Compila com clang + lld (LLVM), também com `arm-none-eabi-gcc`
  (`TOOLCHAIN=gcc`, não testado).
- A demo também serve de porta de entrada: o botão "Experimentar a demo"
  carrega-a do próprio site, para quem não tem uma ROM à mão.

## 3. Etapa 1 — emulador 2D com saves

### Estrutura

- TypeScript, Vite, 100 % estático. O core fica em `public/core/` e é
  carregado em runtime com `import()`; o Vite não o processa, para não mexer
  na forma como o Emscripten localiza o `.wasm` e o worker.
- O canvas do core (2D) está sempre presente. A vista 3D e a sobreposição de
  menus são camadas por cima; voltar ao 2D é só escondê-las.
- O teclado do SDL fica desligado (`toggleInput(false)`): a app trata das
  teclas e passa botões ao core. Assim Tab, Espaço e Enter não são engolidos
  e teclado, toque e comando somam-se sem conflitos (`InputMixer`).
- O autosave e o rewind do próprio core ficam desligados: o autosave é o do
  Relevo (formato próprio, com hash da ROM) e o rewind custa CPU em cada
  frame.

### Ficheiro de save (`.relevo`)

Um contentor binário simples (`src/saves/bundle.ts`):

```
assinatura "RELEVO" 0x1A 0x0A · versão (u32) · tamanho do cabeçalho (u32)
cabeçalho JSON · secções "state" e "cart" · SHA-256 de tudo o que está antes
```

- O cabeçalho tem a versão da app e do core, a data, o SHA-256 e o tamanho
  da ROM, o frame, e o tamanho e SHA-256 de cada secção. **Nunca a ROM**, nem
  o título do cabeçalho da ROM.
- O save state é o do core **sem captura de ecrã embutida** e sem
  metadados de data: o ficheiro não leva gráficos do jogo além do que um
  estado de memória inevitavelmente contém, e o conteúdo é determinístico.
- O save do cartucho vai numa secção à parte (não dentro do estado), para se
  poder importar só o cartucho.
- Ao importar: assinatura, versão, checksum global e checksum de cada secção
  são verificados antes de tocar no jogo. Se o hash da ROM não corresponder,
  aparece um aviso e só se importa com confirmação explícita.
- Se o ficheiro não tiver save de cartucho (foi exportado antes de o jogo
  gravar), o cartucho atual é posto em branco, para o resultado ser o estado
  exato do momento da exportação.

### Autosave

- IndexedDB, base `relevo`, uma entrada por SHA-256 de ROM com o estado e o
  save do cartucho. Grava de 15 em 15 segundos, quando o jogo grava no
  cartucho, e quando a página vai para segundo plano.
- Ao abrir a mesma ROM, o save do cartucho é reposto sempre (como um
  cartucho real) e o estado é retomado automaticamente, com um aviso e um
  botão "Começar do início". Pode desligar-se no menu.

### Teste automático

`e2e/saves.spec.ts` (Playwright, contra a build de produção): joga a demo
com entradas em frames exatos, grava no cartucho pelo menu do jogo, exporta,
apaga o IndexedDB, recarrega a página, arranca a ROM a frio, importa e
compara RAM de trabalho, VRAM/OAM/paleta/registos, save do cartucho, número
do frame e o save state. Depois corre mais 30 frames e compara com o que o
jogo fez na sessão original.

- O save state reimportado é igual byte a byte **exceto 36 bytes de
  contabilidade de tempo dos canais de som 1 e 2** (0x130–0x153), que o core
  recalcula ao carregar; o teste mascara essa zona e compara o resto.
- Há também testes para: save de outra ROM (aviso, cancelar, aceitar),
  ficheiro danificado, ficheiro que não é um save, e autosave a retomar
  depois de recarregar.

## 4. Interface

- A página é uma base de corte de modelismo: verde, com grelha e réguas em
  unidades de tile. Os controlos são marcações impressas na base e só ganham
  cor quando estão ativos. A ideia vem do assunto (maquetas), e as réguas são
  informação a sério: 30 por 20 tiles.
- Um só tipo de letra, Archivo (OFL), servido do próprio site.
- Português por omissão; inglês quando o browser não pede português.
- Nomes de marcas: a interface e o site não usam o nome comercial da consola
  nem do fabricante, nem logótipos. Usa-se só a extensão `.gba` e a sigla
  como designação técnica do formato. Os nomes de projetos de terceiros
  (mGBA, Three.js, etc.) aparecem só onde as licenças o exigem.
