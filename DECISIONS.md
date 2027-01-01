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
disponível. `core/build.sh` refaz tudo a partir do código (commit fixo mais o
patch); corrido numa pasta limpa neste ambiente deu os três ficheiros iguais,
byte a byte, aos que estão em `public/core/`. No GitHub Actions, com a imagem
oficial `emscripten/emsdk:3.1.52`, o resultado **não é igual byte a byte** (o
LLVM é outro), mas passa todos os testes de ponta a ponta. O binário
publicado é o do repositório. Diferenças em relação ao pacote publicado:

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

- O save state reimportado é igual byte a byte **exceto 6 bytes de
  contabilidade de tempo dos canais de som 1 e 2**, que o core recalcula ao
  carregar. Estão todos na zona 0x130–0x153 (36 bytes); o teste mascara essa
  zona, compara o resto e confirma que 30 frames depois o jogo está igual.
- Um save state é a memória da consola: traz inevitavelmente o que o jogo
  tinha carregado em RAM e VRAM nesse instante (como em qualquer emulador).
  O que nunca traz é a ROM; `e2e/privacy.spec.ts` procura bocados do código
  da ROM no ficheiro exportado e em tudo o que fica no dispositivo.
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
- **A tecla que alterna 2D/3D é o `V`** (de "vista"). A primeira escolha foi
  o Tab, mas isso tirava o Tab a quem navega pelos controlos com o teclado.
  Os botões 2D/3D da barra fazem o mesmo, e num comando é o botão de cima.
- **Tirar o som é um botão à vista**, e não só uma barra no menu: ao lado do menu
  nos botões do ecrã, na barra de cima no computador, e a tecla `M`. Fica
  guardado e não mexe no volume escolhido; mexer no volume volta a ligar o som.
- **A versão está à vista, por baixo do nome da app**, e diz se é a mais recente
  (ver "Saber que há uma versão nova", na secção 9).
- Em ecrãs pequenos a base fica por baixo do ecrã do jogo: cruzeta e L à
  esquerda, A, B e R à direita, Select e Start ao centro. Deitado, os botões
  ficam por cima das margens. Sem jogo aberto não há botões de jogo.

## 5. Etapa 2 — reconstruir a cena e dar-lhe relevo

### Descodificar o que o jogo desenhou (`src/ppu/`)

- A cena não sai dos píxeis finais: sai dos **tilemaps, camadas e sprites**
  lidos da memória de vídeo, como pedido. Para cada fundo de texto
  descodifica-se uma janela de 32 por 22 células à volta do ecrã (cor de cada
  pixel e identidade de cada tile); os sprites vêm da OAM.
- **Prova de que a leitura está certa:** o mesmo descodificador compõe a
  imagem 2D por software e `e2e/ppu.spec.ts` compara-a com os píxeis do core
  em todos os ecrãs de tiles da demo (título com scroll, fade, mapa com
  quatro camadas, sprites normais e com rotação, menu, diálogo): zero píxeis
  de diferença. Um controlo negativo estraga a paleta de propósito e confirma
  que a comparação dá por isso.
- **Identidade de um tile:** hash de 53 bits dos 32 ou 64 bytes do padrão na
  VRAM mais o banco de paleta, escrito com 14 dígitos hexadecimais. Não
  depende da posição no mapa nem do número do tile, por isso o perfil
  sobrevive a jogos que carregam os mesmos gráficos em sítios diferentes.
  Consequências assumidas: o mesmo desenho com outra paleta é outro tile; um
  tile animado tem um hash por imagem da animação (a demo tem a água assim e
  o perfil conhece as imagens todas).

### Reconhecer o ecrã (`src/scene/analysis.ts`)

- Uma camada é **mundo** quando o perfil conhece pelo menos 12 das suas
  células visíveis e 35 % das preenchidas (sem contar as marcadas como
  texto). Um ecrã é **reconhecido** quando tem pelo menos uma camada assim.
- Tudo o resto fica em 2D: camadas à frente do mundo são desenhadas numa
  sobreposição 2D nítida (menus, texto, HUD); camadas atrás são pintadas no
  chão; camadas no meio ficam como decalque. Fundos com rotação e escala
  nunca são mundo.
- Modos bitmap, ecrã desligado e ecrãs sem nenhuma camada conhecida mostram
  **o 2D original do core**, que está sempre a ser desenhado por baixo:
  voltar atrás é só esconder o canvas 3D, sem recarregar nada. Para não
  piscar numa transição, a troca só acontece ao segundo frame seguido com o
  mesmo veredicto. Se o WebGL 2 falhar ou o 3D lançar um erro, a vista 3D é
  desligada e o jogo continua em 2D.
- **Sprites de menu:** um sprite à frente de uma camada 2D e pousado sobre
  píxeis opacos dela (o cursor do menu de pausa da demo) é desenhado com o
  menu; os outros são personagens e objetos do mundo.
- Tiles do mundo que o perfil ainda não conhece entram planos (altura 0). O
  material pode ser adivinhado pela cor média (opção do menu); a altura nunca
  é adivinhada.

### A maqueta (`src/render3d/`)

- **Relevo:** cada camada do mundo é uma grelha de blocos de 8 por 8 píxeis.
  A altura vem de uma textura de dados (uma célula por tile) e a cor é a da
  própria camada do jogo. A camada de trás é o chão, com paredes de terra
  entre blocos de alturas diferentes e um pedestal.
- **Camadas com transparência** (troncos, copas, cercas) não podem ser
  caixas: as paredes seguem o contorno dos píxeis opacos
  (`perimeter.ts`), com troços seguidos fundidos. Um tile pode ser uma laje
  suspensa (`b` no perfil): é assim que as copas ficam no ar por cima dos
  troncos e as personagens passam por baixo.
- **Decisão sobre a demo:** os troncos, pedras, cercas e corrimões passaram
  para uma camada própria recortada. Num só fundo opaco saíam como blocos
  maciços com o chão pintado nas faces; é também assim que muitos jogos
  separam o chão dos objetos.
- **Sprites:** planos verticais virados para a câmara, assentes na cota do
  chão por baixo dos seus pés (ignorando lajes suspensas). Peças empilhadas
  da mesma personagem são agrupadas. Cada grupo é desenhado para um atlas
  com um pixel de margem onde o shader traça um contorno escuro; no mapa de
  sombras o plano vira-se para o sol, e há uma sombra de contacto por baixo.
- **Luz:** iluminação própria em vez dos materiais do Three.js — sol com
  mapa de sombras filtrado (sombras suaves), luz do céu e do chão. A direção
  e a altura do sol são do perfil.
- **Oclusão**, em três partes: junto a vizinhos mais altos na mesma camada
  (calculada no mapa de alturas); na base das paredes; e **entre camadas** —
  o que está pousado no chão (troncos, pedras, cercas) e as copas suspensas
  por cima dele escurecem o chão por baixo. Esta última usa um mapa com um
  texel por tile, lido com interpolação para a mancha sair suave. A primeira
  versão só tinha as duas primeiras e quase não se via: um teste que liga e
  desliga cada efeito mostrou que a oclusão mudava 0,05 % dos píxeis.
- **Nevoeiro:** névoa por distância, clara e ligeiramente fria, que só começa
  a meio da maqueta — a frente fica nítida e o fundo ganha ar. A primeira
  versão desvanecia para a cor escura da mesa e lia-se como sombra, não como
  névoa.
- **Materiais:** relva (ondula com o vento), água (plano mais baixo, reflexo
  planar da cena, brilho do sol, ondulação), pedra e madeira (faces laterais
  com textura própria).
- **Profundidade de campo e vinheta** numa passagem final, com foco no
  centro da maqueta: é o que lhe dá o ar de miniatura.
- **Câmara:** em perspetiva, inclinada, com rotação limitada (arrastar) e
  zoom. A maqueta assenta numa base de corte desenhada em 3D que continua a
  da página.
- Three.js é usado como camada de WebGL (geometria, alvos de desenho,
  matrizes); os shaders são todos do Relevo.

## 6. Etapa 3 — materiais, água e editor de perfis

- **Editar é sempre por tile, nunca por posição:** clica-se num tile do ecrã
  e os valores ficam associados ao hash. Todos os tiles iguais mudam logo,
  neste ecrã e nos outros.
- Funciona nas duas vistas. Em 2D escolhe-se a camada da frente que tem um
  pixel opaco no ponto clicado (com um botão para passar à de trás). Em 3D
  lança-se um raio contra o relevo; os menus, que continuam em 2D por cima,
  escolhem-se como em 2D.
- **Escolher e Pintar são coisas diferentes.** Em "Escolher" os controlos
  mostram e alteram o tile escolhido. Em "Pintar" definem um pincel que só é
  aplicado por onde se arrasta. Na primeira versão mexer no pincel alterava
  também o último tile escolhido; um teste apanhou-o.
- "Reconhecer esta camada" junta ao perfil, planos, os tiles visíveis que
  faltam. É por camada (a do tile escolhido ou a maior) e não pelo ecrã
  inteiro, para não transformar o HUD em chão.
- Abrir o editor pausa o jogo e fechar devolve-o. Com o jogo em pausa o
  resultado de cada alteração vê-se logo, sem esperar pelos dois frames de
  confirmação.
- **O perfil é um JSON só com hashes e parâmetros.** A importação aceita
  apenas os campos conhecidos (`h`, `b`, `m`, `r`, sol, nome) e descarta tudo
  o resto, por isso um perfil não consegue transportar gráficos nem outra
  coisa. A amostra do tile que o editor mostra é desenhada a partir da
  memória do jogo e não é guardada. Os perfis ficam no IndexedDB do
  dispositivo e exportam-se para ficheiro.
- Não há perfis de jogos comerciais no repositório: só o da demo.

## 7. Etapa 4 — toque, comando e 60 fps

- **Toque:** botões no ecrã com eventos de ponteiro e captura, vários dedos
  ao mesmo tempo; a cruzeta lê a posição do dedo, com oito direções e
  deslize entre elas sem levantar. Aparecem sozinhos em dispositivos de
  toque e podem ligar-se no menu.
- **Comando:** Gamepad API, lida uma vez por frame, disposição standard. O
  manípulo direito roda a maqueta.
- Teclado, toque e comando somam-se (`InputMixer`): um botão está premido
  enquanto alguma origem o tiver premido.
- Quem pede menos movimento ao sistema (`prefers-reduced-motion`) começa com
  o vento desligado.
- **60 fps — o que foi feito:**
  - o core corre na sua própria thread; a do browser só lê o instantâneo e
    desenha;
  - o trabalho por frame no processador (ler, descodificar, analisar,
    atualizar a cena) mediu 1,0 ms na máquina de desenvolvimento, e um teste
    falha se passar de 5 ms;
  - a cena são 26 chamadas de desenho e cerca de 65 mil triângulos por
    frame, somando as quatro passagens;
  - três níveis de qualidade (resolução, tamanho e filtragem das sombras,
    reflexos, profundidade de campo) e um modo automático que desce depressa
    quando os frames atrasam e sobe devagar; em ecrãs de toque começa no
    nível médio;
  - cada efeito pode ser desligado no menu, e "Mostrar fps" mostra os fps e
    o nível em uso.
- **60 fps — o que não foi medido:** ver o fim deste documento. O ambiente
  de desenvolvimento não tem placa gráfica; o WebGL correu em software.

## 8. O 2D em pausa

Com o jogo em pausa o core não redesenha o seu canvas. Quando o estado muda
nessa altura (importar um save, avançar frame a frame nos testes), o 2D
ficaria a mostrar o frame antigo. Nesse caso o Relevo desenha por cima o
frame atual, composto a partir da memória de vídeo. Só o faz em ecrãs de
tiles, onde um teste confirma que a imagem é igual, pixel a pixel, à do core.

## 9. Publicação e verificações automáticas

- GitHub Pages por GitHub Actions (`.github/workflows/pages.yml`): tipos,
  testes unitários, build, verificação de conteúdo de terceiros, testes de
  ponta a ponta e só depois a publicação. Versões das ações escolhidas por
  correrem em Node 24 (o Node 20 deixou de existir nos runners em 2026).
- **Isolamento entre origens:** o Pages não envia os cabeçalhos COOP/COEP de
  que a memória partilhada precisa; o service worker acrescenta-os (primeiro o
  `coi-serviceworker`, depois um próprio: ver a secção 12).
  `e2e/pages.spec.ts` serve `dist/` num subcaminho, sem cabeçalhos, e
  confirma que o site arranca assim.
- **Um segundo fluxo** (`rebuild.yml`) recompila o core e a demo a partir do
  código e corre os testes com o core acabado de compilar. Não publica.
- **Resultados no GitHub** (30 de dezembro de 2026): os dois fluxos passaram.
  A demo recompilada no runner saiu igual, byte a byte, à do repositório. O
  core recompilado com a imagem oficial do emsdk saiu diferente do do
  repositório (mas igual entre duas execuções) e passou os 24 testes de ponta
  a ponta; fica guardado como artefacto dessa execução. O arquivo do código do
  mGBA descarregado no runner não tinha o SHA-256 registado, por isso o guião
  passou a obter o código por `git`, pelo hash do commit.
- Alterações só a documentação (`*.md`, `docs/`) não voltam a publicar o site.
- **Saber que há uma versão nova** (`src/pwa/update.ts`). Instalada no ecrã
  principal, a app fica em memória dias seguidos e não volta a pedir a página.
  Por isso pergunta ela: ao abrir, quando volta ao primeiro plano, quando a rede
  regressa e de meia em meia hora. É um GET a `version.json`, no próprio site, sem
  levar nada. A comparação é pela marca da build, e não pelo número, para apanhar
  também uma publicação em que o número não mudou.
  - Nunca atualiza sozinha: avisa uma vez durante o jogo e deixa um botão no menu
    e na lista de jogos.
  - A ordem do botão é instalar, guardar o jogo e só então recarregar. Se não
    conseguir instalar ou guardar, não recarrega e diz porquê.
  - De caminho apareceu um erro antigo: o Pages deixa o browser reutilizar a
    página durante 10 minutos, e uma página de há minutos pede ficheiros que a
    publicação seguinte já apagou. O service worker passou a pedir sempre a página
    ao servidor. O teste que o mostra falha com o service worker anterior.
- **Testes de ponta a ponta** (`e2e/`), todos contra a build de produção e só
  com a demo de primeira parte: saves (guardar, recarregar, importar,
  comparar; ROM errada; ficheiros danificados; autosave), descodificação
  pixel a pixel, vista 3D e regresso ao 2D, cada efeito visual (ligar,
  desligar e medir a diferença na imagem), editor e formato do perfil, toque,
  comando, som, orçamento de tempo por frame, lógica do jogo intacta,
  privacidade da ROM, alojamento estático, browser sem WebGL e contexto
  gráfico perdido.
- **"Não alteres a lógica do jogo" é um teste** (`e2e/logic.spec.ts`): a
  mesma sequência de botões, frame a frame, é jogada só em 2D e depois com
  3D, câmara, editor, troca de vista e de qualidade pelo meio. RAM, memória
  de vídeo, save do cartucho, save state e número do frame têm de acabar
  iguais.
- **"A ROM nunca é enviada" é um teste** (`e2e/privacy.spec.ts`): todos os
  pedidos de rede de uma sessão completa têm de ser GET, sem corpo, à própria
  origem; nenhum bocado do código da ROM pode aparecer no save exportado, no
  IndexedDB, no localStorage ou em caches.

## 10. Licenças e a regra "nada de terceiros"

- O Relevo é MIT. O core é MPL-2.0: distribui-se o binário, o patch (também
  MPL-2.0) e o guião que o reconstrói; `THIRD_PARTY_NOTICES.md` e
  `licenses/README.txt` (publicado com o site e ligado no menu) dizem onde
  está o código-fonte. Os textos das licenças dos componentes compilados
  dentro do core (inih, zlib, libpng, SDL 2, Emscripten, musl) vão com o
  site.
- `scripts/check-no-third-party.ts` corre em cada build e falha com: ficheiros
  binários fora de uma lista curta (a demo, o core, as capturas da demo, o
  tipo de letra); uma demo que não seja o homebrew do repositório (cabeçalho,
  zona do logótipo a zeros, hash); nomes de marcas de consolas, editoras e
  séries de jogos no texto do repositório ou do site. A lista de nomes
  proibidos guarda só hashes, para nem ela os trazer para o repositório.
- **Limite assumido:** o binário do core é código de terceiros e contém, como
  texto interno, o nome da consola e uma base de dados de comandos com nomes
  de fabricantes (vem do SDL). Não foi retirado: exigiria manter um fork
  maior do SDL e do mGBA. Não aparece na interface, nas capturas nem no
  código do Relevo.
- As capturas em `docs/` foram feitas só com a demo.

## 11. Quando não há gráficos

Descoberto ao abrir o site publicado num browser sem placa gráfica:

- **Sem WebGL 2 nada corre, nem em 2D**, porque o core desenha o seu próprio
  ecrã com WebGL. A primeira versão falhava ao abrir a ROM e dizia que o
  ficheiro não era uma ROM. Agora o Relevo verifica o WebGL 2 ao arrancar,
  explica o que falta e não deixa abrir ROMs (`e2e/nowebgl.spec.ts`).
- **Contexto gráfico perdido** (pouca memória, separador esquecido): a vista
  3D cai para o 2D e é refeita quando o contexto volta
  (`e2e/view3d.spec.ts`). No canvas do core não há recuperação: o jogo é
  guardado e pede-se para recarregar a página.
- Ficou por fazer: um 2D desenhado pela app a partir dos píxeis do core, que
  funcionaria sem WebGL e sobreviveria à perda de contexto. Exige mais
  alterações ao core (correr sem contexto gráfico).

## 12. Mudança de rumo: um leitor de jogos com vista em voxels

A meio do projeto o pedido mudou: em vez de uma maqueta para qualquer jogo
com perfil feito à mão, um **leitor de GBA para a web e para o iPhone**, para
jogar deitado com a imagem o maior possível, com tudo o que um emulador
costuma ter, e uma vista em voxels automática para uma família de jogos de
aventura. O que segue decide-se a partir daí; onde contradiz o que está atrás,
vale isto.

### O leitor

- **Biblioteca em vez de "Abrir ROM".** Os jogos ficam guardados na IndexedDB
  deste dispositivo. A regra original ("fica só no dispositivo e nunca é
  enviada") mantém-se: o que mudou foi deixar de a pedir a cada visita, que
  num telemóvel é insuportável. Pede-se ao browser que não apague os dados.
- **No telemóvel deitado a imagem ocupa a altura toda** e os botões ficam nas
  margens laterais. A barra desaparece; o menu é um botão pequeno.
- **iPhone.** O Safari não deixa uma página ficar em ecrã inteiro nem fixar a
  orientação. A solução é "Adicionar ao ecrã principal", que a app explica.
  O seletor de ficheiros não filtra extensões no iOS (o filtro escondia os
  `.gba`). O som usa a categoria "playback" para não depender do botão de
  silêncio. Os ficheiros saem pela folha de partilha.
- **Service worker próprio** em vez do `coi-serviceworker` pedido no início.
  Só pode haver um por página e este tem de fazer as duas coisas: juntar os
  cabeçalhos de isolamento e guardar o site para funcionar sem rede. O
  `coi-serviceworker` saiu do repositório.
- **Funções de emulador**: seis estados por jogo com miniatura e anular o
  último carregamento, `.sav` dos outros emuladores, avanço rápido com
  velocidade à escolha, voltar atrás (um estado a cada 4 frames, cerca de
  40 s), batotas, remendos IPS, UPS e BPS (criam um jogo novo e deixam o
  original como estava), filtros de imagem, teclas e comando configuráveis,
  botões do ecrã que se mudam de sítio e de tamanho.
- **As batotas e o voltar atrás alteram o estado do jogo** porque o jogador o
  pediu. A regra de não mexer na lógica continua a valer para tudo o que o
  Relevo faz por iniciativa própria.
- **Nomes de jogos nunca aparecem.** Título de fábrica: o do cabeçalho do
  ficheiro do utilizador ou o nome do ficheiro. No código usam-se os códigos
  de cartucho de quatro letras.

### A vista em voxels (`src/voxel/`)

- **Lê-se a RAM do jogo, não o ecrã.** A maqueta das secções 5 e 6 reconstrói o
  que está na VRAM e precisa de um perfil feito à mão. Os jogos de aventura
  desta família guardam em memória tudo o que faz falta: o mapa em células
  com colisão e elevação, os tilesets, os mapas ligados, a câmara e as
  personagens. `field.ts` lê esses dados no fim de cada frame e só os aceita
  se forem coerentes entre si; senão o ecrã fica em 2D.
- **Os endereços são factos sobre a memória.** Vêm dos símbolos e estruturas
  públicos dos projetos de descompilação. Não se copiou código deles nem se
  descarregou nenhum gráfico, e os jogos aparecem só pelo código de cartucho.
- **Nada é escrito na memória do jogo.** Um teste joga a mesma sequência em 2D
  e em voxels e compara RAM, vídeo, save e save state byte a byte.
- **As formas deduzem-se da arte** (`shapes.ts`): um objeto é um grupo de
  células sólidas cujos píxeis continuam uns nos outros. Contornos irregulares
  viram sólidos de revolução feitos de cubos; os que têm porta ou são
  retangulares, casas com fachada e telhado; os recortados, cercas e placas;
  a rocha repetida, relevo. As florestas separam-se pelo período com que os
  mesmos metatiles se repetem, e a árvore completa junta o topo da primeira
  com a base da última.
- **A geometria aponta para um atlas pintado em cada mudança** a partir dos
  tiles e das paletas que o jogo tem agora. Água animada, fades e mudanças de
  cor aparecem sem refazer malhas.
- **O que tapa a personagem fica rendilhado** à volta dela, em vez de mover a
  câmara.
- **A escuridão das grutas lê-se do nível que o jogo guarda**, com o raio de
  cada nível. A primeira versão deduzia-a dos registos de janela, que estes
  jogos têm sempre ligados: no primeiro teste com um cartucho a sério, a vila
  apareceu às escuras. O homebrew da vila passou a ligar a mesma janela, para
  os testes apanharem este tipo de engano.
- **O mundo construído não acaba num corte**: há chão até ao horizonte, da cor
  média da moldura do mapa, e a névoa fecha antes do fim.
- **Combates, menus e título ficam em 2D.** As caixas de texto do mundo
  desenham-se nítidas por cima.
- **Entre dois mapas não se volta ao 2D** (`curtain.ts`). Ao carregar, o jogo sai
  da rotina do mundo durante uns quadros, com o ecrã de uma só cor. A app lia
  isso como "não é o mundo", mostrava o original e só construía o mapa novo
  quando o jogo já o tinha à vista: num telemóvel via-se o 2D por um instante.
  Agora os voxels ficam dessa cor e esse tempo serve para construir o mapa que aí
  vem e os vizinhos. Vindo do 2D, só o preto demorado conta: um clarão num
  combate enchia o palco todo. A vila de teste passou a carregar os mapas da
  mesma maneira.

### Móveis e tudo o que está dentro de casa (`furniture.ts`, `walls.ts`)

Um laboratório a sério mostrou uma mesa posta ao alto e máquinas espalmadas na
parede. Em vez de afinar o que havia, foi-se ver como sete projetos existentes
tratam cada tipo de objeto. O que se aproveitou, em código próprio:

- **Tudo está desenhado a 45 graus.** Um ponto (x, y, z) cai na linha z − y da
  imagem. Uma coisa com H píxeis de altura vê-se H linhas mais a norte: as H
  linhas de baixo são a frente e as outras são o tampo. Só falta um número por
  peça. A versão anterior procurava a mudança de cor sem limites e, numa mesa
  lisa, encontrava a errada.
- **De onde vem H, por ordem**: do que o desenho passa para lá do chão que
  ocupa; do tipo que o jogo dá à célula (estante, ecrã, balcão, jarra); do
  costume (uma mesa tem oito a doze píxeis). A cor só escolhe dentro desse
  intervalo, por isso errar são dois ou três píxeis.
- **Lê-se coluna a coluna.** Um balcão em L mantém o canto, uma mesa redonda
  fica redonda, e um ecrã em cima de uma secretária é mais alto do que ela.
- **Móveis desenhados dentro da parede.** Os jogos fazem a parede com três filas
  de células e metem lá os armários, muitas vezes na mesma camada do papel de
  parede. O papel é o que se alcança a partir do cimo sem mudar de cor; o que
  sobra e assenta no chão é móvel. A parede recua doze píxeis para lhes dar
  fundo, o que não muda o sítio de nada, porque ali ninguém anda. Quadros e
  janelas não chegam ao chão e continuam pintados.
- **O que está em cima de uma mesa sobe para o tampo**, se for pequeno. Uma
  pessoa numa célula com móvel está sentada: fica no chão, como no jogo.
- **Não se copiaram as listas.** A mais completa (peça a peça, sala a sala) não
  tem licença que a cubra, e só servia um dos jogos. As regras gerais servem
  todos. O preço é errarem onde uma lista feita à mão acertaria.
- **Os tipos de célula são factos numéricos** (`formOf` em `games.ts`), como os
  endereços.
- O homebrew ganhou uma oficina com um exemplar de cada feitio, incluindo
  móveis nas duas camadas da parede e da mesma cor que ela.

### Como saber se todos os mapas ficam bem (`check.ts`, `survey.ts`)

Não se sabia. O autor só tem o homebrew e as capturas que o dono do jogo envia, e
cada captura nova mostrou um caso que faltava. Entregar a ROM a quem desenvolve
resolvia, mas quebrava a primeira regra do projeto: ela não sai do aparelho.
Em vez disso, a verificação foi ter com a ROM.

- **«Verificar todos os mapas»** (menu, Sobre) percorre os cabeçalhos da ROM,
  constrói cada desenho em 3D e mede: objetos sólidos em cima de chão por onde
  se anda, coisas sólidas que ficaram deitadas, falhas na parede, colunas altas
  demais, móveis que a 45 graus não dão o desenho, alturas adivinhadas e erros.
- **Junta os casos iguais.** O mesmo metatile mal lido em trinta casas é uma
  linha, com o número de sítios. As piores primeiro.
- **Cada linha abre o sítio em 3D**, sem lá ir a pé, e também se pode passear
  por todos os mapas. O jogo fica em pausa; um teste compara RAM, vídeo, save e
  save state antes e depois.
- **O relatório é só números**: chaves de mapa, números de metatile, medidas.
  Descreve cada objeto diferente do jogo uma vez (tamanho, tipo dado pelo jogo,
  altura e fundo com que foi lido), para se afinarem as regras sem ver nada.
  Não tem desenhos, silhuetas, texto nem a grelha dos mapas. Só sai do aparelho
  se a pessoa o guardar e o enviar.
- **O que a verificação não vê**: se uma coisa é bonita, ou se um H plausível é
  o certo. Qualquer H respeita a vista a 45 graus, por isso essa medida apanha
  erros de construção e não de altura. Zero problemas não quer dizer perfeito.

### O que a primeira verificação de um jogo inteiro mostrou (`scenery.ts`)

309 mapas diferentes em 5,3 s, sem erros; 171 sem nada a apontar e 138 com
alguma coisa. Quase tudo vinha de meia dúzia de causas, e cada uma teve uma regra
geral. Todas se repetem em pequeno em `tests/scenery.test.ts`, com desenhos
feitos numa bancada (`tests/scene.ts`).

- **Matas com colisão zero.** Ninguém lá chega e o mapa não as marca como
  sólidas. Os troncos passavam a contar como chão e as árvores do mapa todo
  perdiam a base. Fecham-se as colunas com três ou mais filas de folhas cujos
  metatiles noutros sítios são sólidos.
- **A mesma árvore com vizinhas diferentes** tem metatiles diferentes, por causa
  das folhas que entram pelo lado. Juntam-se os que só mudam em folhagem (numa
  borda irregular) e usa-se o mais limpo. Os de casas ficam de fora.
- **Montanhas feitas casa.** Uma porta de gruta pegada a uma montanha dava uma
  «casa» de 180 píxeis de altura. A rocha reconhece-se primeiro: é o que enche
  blocos com o mesmo desenho, mais os rebordos que só tocam nela. Numa gruta não
  há casas.
- **Muros vistos de topo.** Uma tira de oito píxeis de largura e dez células de
  comprimento é um muro a correr para norte, não uma coluna ao alto.
- **Estantes que desapareciam.** A mesma estante estava na parede e solta na
  sala. Aprendia-se a parede inteira como fundo e a solta ia com ela. Um desenho
  que também aparece solto é móvel, não papel de parede.
- **Alarmes falsos da verificação**: margens de lagos e a moldura à volta das
  salas. E um silêncio pior: as casas estavam isentas da regra do «alto demais».
- O relatório passou a dizer em que deu cada célula sólida de cada mapa, em
  contagens, e como se leu a parede. Foi o que faltou para perceber a sala das
  estantes à primeira.

### O segundo relatório

Menos objetos no caminho (651 para 329) e menos casas gigantes (29 para 5), mas 46
mapas piores e uma causa grande que a verificação não apontava:

- **137 das 146 salas tinham móveis feitos rocha** (6920 células). O vazio à volta
  de uma sala é preto opaco e colava-se a tudo o que toca na borda. No homebrew
  esse vazio é transparente, por isso nunca se viu. O preto deixou de contar
  como objeto, e «móveis fundidos num bloco» passou a ser um problema da lista.
- **Patamares por onde se anda.** Só o rebordo é sólido, e cada lado dava uma
  torre. Reconhecem-se por separarem duas elevações, ou por as nove peças
  estarem no mapa pela ordem em que estão na folha do tileset. A rocha é
  marcada como terreno antes de se separarem os objetos.
- **Folhas da cor da relva.** Uma sombra pintada é a cor do chão mais escura, e
  uma folha pode ter essa cor. A diferença: uma folha também aparece na camada
  de cima.
- **Árvores misturadas com edifícios** tiram-se do grupo depois de se conhecerem
  as do resto do mapa.
- **O que se repete por mais de metade da parede é papel**, mesmo que um móvel
  solto tenha o mesmo tile por trás.

### O terceiro relatório

As salas ficaram muito melhor (rocha dentro de casa de 6920 para 4661 células, a
sala com que se começou sem nenhuma; torres de 145 para 19; o que se vê a 45 graus
diferente do desenho de 156 para 0). Mas também mostrou um erro novo e duas
coisas que ninguém tinha visto:

- **Um erro meu: peças que se perdiam.** Os grupos misturados passaram a ser
  tratados no fim, e o que eles voltavam a adiar já ninguém ia buscar. Em três
  mapas eram blocos de 200 a 300 células, uma mata inteira, deitados no chão.
  Agora volta-se a passar por essa fila.
- **Uma mata cortada pelo limite do mapa** nunca mostra uma copa inteira, e
  acabava como sebe. Se as filas se repetem e deixam ver chão entre elas, cada
  árvore é o que há entre dois pés.
- **Divisórias.** Gabinetes, labirintos e corredores são uma rede de paredes
  finas, e saía dali um monte de alturas diferentes, plantas, ou um bloco de
  terreno. Reconhecem-se pelas que correm para norte: uma faixa estreita sempre
  da mesma largura. A altura vem daí: numa que corre para o lado vê-se o cimo e
  a frente, e o cimo tem a mesma grossura. Fica a rede toda com uma altura só.
- **Paredes com as cores do chão.** Pelas medidas, a frente de muitas dessas
  divisórias está pintada com as cores do piso, e por isso era tomada por piso:
  ficava só o cimo, rente ao chão. O que as distingue é faltar-lhes o desenho do piso (juntas,
  riscas) no sítio onde ele devia estar. Uma sombra também muda essas cores, mas
  só para mais escuro.
- **O enchimento à volta de uma sala nem sempre é preto.** Um metatile quase liso,
  que nunca se pisa e que chega à borda do mapa, conta como vazio.
- **O pé de uma árvore é dela** mesmo que noutros sítios do mapa essa árvore tenha
  outra por baixo.
- **Uma casa acaba onde deixa de ocupar chão**, mesmo que uma copa lhe toque.
- **A verificação era dura demais num ponto**: contava como estorvo o que o
  próprio jogo desenha por cima de quem passa (a ponta de uma árvore, um beiral)
  e a porta de uma casa. Deixou de contar. Os números do próximo relatório não
  se comparam por isso com os deste nessa linha.
- O relatório passou a dizer por que razão uma coluna não se leu como parede, e
  que metatiles sólidos ficaram sem explicação (contagens de cores e de píxeis).

O homebrew ganhou uma quinta sala, os escritórios, com divisórias da cor do chão e
um enchimento que não é preto. Não tem porta: abre-se pela verificação.

### O quarto relatório

As regras da terceira volta funcionaram num jogo a sério: terreno dentro de casa de
4661 para 198 células, nada sólido deitado no chão (eram 39 casos), 204 mapas sem nada
a apontar (eram 169). O que faltava, por ordem de importância:

- **Outro erro meu, da volta anterior: divisórias iguais à parede do fundo.** Os
  metatiles da parede lisa passam a contar como fundo, e se uma divisória usa os
  mesmos ficava pintada no chão. Agora o que uma divisória usa não passa a ser
  papel, e é a célula da parede que se marca como parede.
- **Alturas diferentes na mesma sala** (de 8 a 36 píxeis). Cada grupo media a sua.
  Agora decide a sala toda, pela altura que se vê em mais largura, e uma peça a que
  só se vê o cimo não vota.
- **Buracos na parede atrás do que lhe está encostado.** Uma coluna com um armário
  ou uma divisória que continua para baixo era alta demais para ser parede. Fica
  com a altura das do lado, e o resto é o móvel.
- **Paredes feitas dos tiles do chão** não eram paredes. É por isto que sete
  andares iguais não a tinham; a explicação que aqui estava antes (o enchimento) não
  era a certa.
- **Terreno dentro de casa nunca**: só lá chegava por uma saída esquecida, a das
  peças compridas e estreitas.
- **Pedras iguais pegadas umas às outras** davam um bloco com quatro células de
  altura, e peças de rocha muito largas davam uma bola. As primeiras separam-se
  quando cada uma se fecha em si; as segundas, se ocupam todo o chão que têm
  desenhado, são baixas.
- **Árvores partidas em três** (copa e dois pedaços do pé) em cidades onde o tronco
  tem a cor do caminho. Voltaram a ser uma, mas o tronco continua a faltar no
  desenho.

### O que veio do superdream

O [superdream](https://github.com/achimala/superdream) é um emulador para iOS que
dá gráficos modernos a um jogo (Emerald em inglês, por agora). Tem três partes com
licenças diferentes, e isso decidiu o que se pôde aproveitar:

| Parte | Licença | Aqui |
| --- | --- | --- |
| Motor de imagem "Meadow" (Metal) | MIT | adaptado para GLSL em `src/voxel/meadow.ts` |
| Batalhas, menus, animações e cenários do jogo (Swift) | PolyForm Noncommercial | não entrou: o Relevo é MIT, e misturar as duas obrigava quem o usasse às condições da outra |
| Modelos e texturas | CC BY-NC | não entrou, pela mesma razão e pela regra de não ter arte de terceiros |

- **Água**: cor pela profundidade, rede de luz no fundo, linha de espuma que sobe e
  recua, brilhos e céu refletido. No original a distância à margem vem de uma malha
  feita à mão; aqui calcula-se do mapa, em meias células, e vai nos vértices. A cor
  que o jogo dá à sua água continua a pesar 30%.
- **Luz de dois tons** (dourada ao sol, fria à sombra), menos à noite: dourar a lua
  dava um cinzento.
- **Céu com nuvens.** Só se vê com a câmara baixa, por isso a inclinação passou a
  ir até 10 graus (era 18 no menu e 16 com o dedo).
- **Relva que se dobra** à volta de quem passa. As lâminas passaram a ter quatro
  troços por célula.
- **Foco que segue quem está em jogo**: mede-se no chão, e não pela distância à
  câmara, e ninguém que se veja fica desfocado.
- **Abertura em folhas** no que tapa a personagem, em vez do rendilhado.
- A água e o céu não usam cores do jogo, por isso escurecem e clareiam à mão quando
  ele o faz (portas, mudanças de mapa).
- Liga-se e desliga-se em "Luz e água modernas"; está ligado por omissão. Custa entre
  5 e 18% a mais a desenhar, medido sem placa gráfica: serve para comparar, não
  diz quanto dá num telemóvel.
- Experimentou-se prender a água à grelha de píxeis do jogo, para condizer com o
  resto. De perto a espuma e os brilhos partiam-se, e ficou a lisa.

### Portas que abrem e a travessia da água (`doors.ts`, `mount.ts`)

- **A porta só existe no ecrã.** O jogo desenha a animação nos últimos tiles da
  memória de vídeo e aponta para eles as células da porta, mas o mapa em RAM fica
  igual. Como a maqueta se faz do mapa, a porta nunca abria. Agora comparam-se os
  dois: uma célula que no ecrã usa esses tiles, e no mapa não, é uma porta em
  movimento. Serve para portas de uma, duas ou quatro células.
- **Só se desenha o que mudou.** O vão são os píxeis diferentes da porta fechada;
  desenham-se encostados à fachada, e o resto da casa não se toca.
- **Quem entra vê-se através do vão.** A personagem é desenhada à profundidade da
  fachada e recortada pelo vão, em vez de se abrir um buraco na casa: desaparece
  atrás da ombreira e do lintel, sem refazer a malha.
- **A montada lê-se como um móvel**, coluna a coluna: as linhas de baixo são a
  frente e as outras o dorso, deitado. De pé, como os outros sprites, era uma
  placa espetada na água. Reconhece-se pela posição (um sprite de 32x32, oito
  píxeis abaixo de quem leva), e não por uma lista de gráficos.
- **Quem vai montado nunca é tapado pela montada**, porque no jogo está sempre à
  frente dela.
- **A vila de teste** ganhou portas que abrem da mesma maneira e uma tartaruga que
  atravessa o lago (o A, virado para a água).

### Porque não se usou um dos projetos que já existem

Pesquisado a meio do trabalho (devia ter sido no início). Há vários:

- Quase todos são modificações de versões nativas dos jogos (recompilações para
  PC, 3DS ou PS Vita), escritas para esses motores. Não encaixam num emulador
  nem correm numa página no iPhone.
- O mais parecido, também para o browser e a ler a RAM de um emulador, não tem
  licença: não se pode copiar.
- Dois têm partes com licença MIT e dados preciosos conferidos à mão: alturas
  célula a célula de um dos jogos e descrições de edifícios de outro. Ficou
  decidido manter o motor próprio e usar esses dados, com atribuição, para
  corrigir o que a dedução automática errar. **Ainda não foram integrados.** O
  que já se aproveitou foi conhecimento: as notas de um deles explicam que a
  base das árvores partilha o tile com a relva e com uma sombra pintada, e por
  isso o chão se separa dos objetos também pela cor (`art.ts`).

## 13. O que falhou e o que não foi testado

Sem rodeios.

### Falhou ou ficou aquém

1. **Um jogo sem perfil fica em 2D.** Não há reconhecimento automático: a
   altura de cada tile tem de ser dada à mão no editor (o material é
   adivinhado pela cor). "Reconhecer esta camada" dá um chão plano num
   clique; o relevo a sério é trabalho tile a tile. No repositório só há o
   perfil da demo.
2. **Sem WebGL 2 não há sequer 2D** (secção 11). Ver um jogo a correr no
   endereço público também não foi possível por isso: o browser usado para o
   abrir não tinha WebGL.
3. **Camadas que o perfil não conhece ficam desalinhadas.** São desenhadas em
   2D por cima, no espaço do ecrã; sobre uma maqueta inclinada, árvores ou
   telhados ainda não reconhecidos ficam a flutuar fora do sítio até serem
   postos no perfil.
4. **No 3D faltam efeitos do ecrã original:** janelas, mistura alfa entre
   camadas, mosaico e tudo o que muda registos a meio do ecrã (por linha).
   Os fades de brilho e os sprites semitransparentes são respeitados.
5. **O core foi compilado com o Emscripten 3.1.52**, não com o 7.0.5 que o
   fork usa. Funciona e os testes passam, mas é uma combinação que o autor
   do fork não testa.
6. **O binário do core tem nomes de terceiros lá dentro** (o nome da consola,
   fabricantes de comandos na base de dados do SDL). Não aparecem na
   interface nem no código do Relevo, mas estão no ficheiro.
7. **O som usa uma API antiga do browser** (ScriptProcessorNode, através do
   SDL do core). O Chrome avisa que está obsoleta.

8. **Ainda por tratar na vista em voxels**, apesar de os outros projetos já
   mostrarem como: portas a abrir, montadas na água (ficam de pé em vez de
   deitadas), telhados sobre a planta inteira das casas e falésias a 45 graus
   por degrau. Combates e tempo (chuva, neve) continuam em 2D.

### Não foi testado

- **O efeito das regras de `scenery.ts` num jogo a sério.** Vieram do relatório
  de um, mas só foram postas à prova na bancada e na vila. As da terceira volta
  foram confirmadas por números, não por imagens; as da quarta esperam pelo
  relatório seguinte. Só se verificou um dos cinco jogos.
- **As portas, a montada e a chegada a um mapa novo num jogo a sério.** Foram
  feitas a partir do que se sabe da memória destes jogos e postas à prova só na
  vila, que imita essa disposição. A altura da montada (oito píxeis) é uma
  escolha: a figura de um jogo pode pedir outra.
- **Os móveis num jogo a sério**, depois da mudança. A oficina do homebrew
  copia os casos vistos numa captura, mas foi desenhada por quem escreveu as
  regras.
- **A vista em voxels num jogo comercial**, a não ser por capturas de quem pediu
  o projeto: a primeira, num iPhone, mostrou o mapa, as casas e a personagem
  nos sítios certos (e a escuridão a mais, já corrigida). Os testes automáticos
  usam só o homebrew da vila, que imita a disposição de memória. O leitor 2D foi usado
  por quem pediu o projeto, num iPhone, com um cartucho seu, e funcionou.
- **Nenhum outro jogo além das demos**, por regra do projeto. O descodificador tem
  código para tiles de 8 bits por pixel, fundos com rotação e escala, janelas,
  mistura alfa e sprites em mapeamento 2D, mas só os caminhos que a demo usa
  foram comparados com o core. É de esperar que jogos reais revelem erros.
- **Desempenho em hardware real.** Não há uma única medição de fps numa placa
  gráfica: tudo correu em WebGL por software, a 1–9 fps. Mediu-se o trabalho
  no processador (cerca de 1 ms por frame) e contaram-se as chamadas de
  desenho. Os 60 fps em telemóveis são uma expectativa, não um resultado.
- **Firefox e Safari** (incluindo iOS). Só Chrome/Chromium. Inclui a atualização
  da app instalada no ecrã principal de um iPhone.
- **Toque num telemóvel a sério e um comando físico.** O toque foi testado
  com a emulação do Chrome e o comando com uma Gamepad API simulada.
- **O som com ouvidos.** Um teste confirma que as amostras chegam ao browser
  e que o volume lhes mexe; ninguém ouviu se há estalidos ou atraso.
- **Sessões longas**: horas de jogo, memória, bateria, aquecimento.
- **A perda de contexto gráfico do canvas do core** (só a mensagem foi
  escrita; o caso não foi provocado num teste).
- **Saves entre versões**: importar um save feito com outra versão do core.
- **A demo compilada com `arm-none-eabi-gcc`** (`TOOLCHAIN=gcc`).
- **Leitores de ecrã.** A navegação por teclado foi verificada; a leitura da
  interface por tecnologias de apoio não.
