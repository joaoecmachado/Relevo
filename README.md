# Relevo

Um leitor de jogos GBA para o browser e para o ecrã principal do iPhone, com
uma vista 3D em voxels. O jogo corre tal como é, num emulador; o Relevo lê a
memória dele a cada frame e volta a construir o mundo em três dimensões, com
sol, sombras, água e as personagens do próprio jogo.

**Experimentar:** <https://joaoecmachado.github.io/Relevo/> — o botão
"Experimentar a demo" abre um homebrew livre feito para este projeto.

![A demo em voxels](docs/relevo-voxels.png)

- **Vista em voxels automática** para uma família de jogos de aventura,
  reconhecidos pelo código de cartucho. Sem perfis para fazer.
- **Vista em maqueta para outros jogos de tiles**, com um perfil feito no
  editor (mais abaixo).
- **Tudo o que um emulador costuma ter**: biblioteca, estados, `.sav`,
  avanço rápido, voltar atrás, batotas, remendos, comandos e uso sem rede.

*In English: Relevo is a GBA player for the web and the iPhone home screen. It
runs your own game unmodified in an emulator and, for a family of adventure
games, rebuilds the overworld live as a lit 3D voxel scene by reading the
game's memory. Your games stay on your device.*

## Regras do projeto

- **A ROM é tua e fica no teu dispositivo.** A biblioteca guarda os jogos na
  memória do browser deste dispositivo; nunca são enviados. O site é 100 %
  estático e a sua política de segurança impede ligações a outros servidores.
- **Nada de terceiros no repositório, no site ou nas capturas**: nenhuma ROM,
  sprite, música ou marca. A única ROM aqui é a [demo](homebrew/), de primeira
  parte, e é só com ela que se desenvolve e testa.
- **A lógica do jogo não é alterada.** O Relevo só lê; um teste joga a mesma
  sequência com e sem 3D e compara a memória do jogo byte a byte.

## Como se usa

1. Abre o site e escolhe **Adicionar jogos** (ficheiros `.gba` ou `.zip` teus)
   ou **Experimentar a demo**. No iPhone, junta-o primeiro ao ecrã principal
   (Partilhar, Adicionar ao ecrã principal) para jogar em ecrã inteiro.
2. **2D / 3D** alterna a vista (tecla `V`). Se o Relevo não reconhecer o ecrã,
   mostra o 2D original.
3. No **Menu** (`Esc`): seis estados por jogo, saves `.sav` e `.relevo`,
   filtros de imagem, velocidade, batotas, remendos IPS, UPS e BPS, teclas,
   comando e a posição dos botões do ecrã.

| | Teclado | Comando (disposição standard) |
| --- | --- | --- |
| Direções | setas | cruzeta ou manípulo esquerdo |
| A, B | `X`, `Z` | botão da direita, botão de baixo |
| L, R | `A`, `S` | botões de ombro |
| Start, Select | `Enter`, `Backspace` | Start, Select |
| Ligar e desligar o som | `M` | altifalante, ao lado do menu |
| Alternar 2D e 3D | `V` | botão de cima |
| Inclinação da câmara | `C`, ou arrastar no ecrã | manípulo direito |
| Pausa | `P` | botão central |
| Avanço rápido, voltar atrás | `Espaço`, `R` (manter) | configurável |
| Guardar e carregar o estado 1 | `F2`, `F4` | configurável |
| Editar o perfil | `E` | |
| Rodar a maqueta | arrastar no ecrã; roda do rato para aproximar | manípulo direito |

Em ecrãs de toque aparecem botões no ecrã.

## Outros jogos: perfis de altura e materiais

Um jogo 2D não diz que um tile é uma parede ou um lago. Essa informação vem de
um **perfil**: para cada tile, identificado pelo hash dos seus píxeis, a
altura e o material (relva, água, pedra, madeira). A demo traz o seu perfil;
para outros jogos faz-se no **editor** (`E`):

![O editor de perfis](docs/relevo-editor.png)

- clica num tile, em 2D ou na maqueta, e dá-lhe altura e material — todos os
  tiles iguais mudam ao mesmo tempo;
- **Pintar** aplica os mesmos valores a todos os tiles por onde arrastares;
- **É texto ou menu** deixa o tile em 2D nítido por cima da cena;
- **Reconhecer esta camada** junta ao perfil, planos, os tiles que faltam.

Um ecrã só passa a 3D quando o perfil conhece boa parte de uma das suas
camadas. Tudo o que o perfil não conhece fica em 2D.

O perfil é um JSON pequeno, só com hashes e parâmetros — nunca gráficos:

```json
{
  "format": "relevo-profile",
  "version": 1,
  "name": "Relevo Demo",
  "rom": { "sha256": "f964bd47af4941e416c388b47b0811dab5a877aa86f9207052a81ee124401d6e" },
  "settings": { "sunAzimuth": 315, "sunElevation": 52 },
  "tiles": {
    "065988edcf4e07": { "h": 2, "m": "grass" },
    "1981df11592165": { "h": -3, "m": "water" },
    "0a3288f1973051": { "h": 16, "m": "stone" },
    "17ed683e29e058": { "h": 26, "b": 12, "m": "grass" },
    "035399366e38cc": { "r": "ui" }
  }
}
```

`h` é a altura do topo em píxeis do jogo, `b` a base de uma laje suspensa
(copas, pontes), `m` o material e `r: "ui"` marca texto e menus.

## Saves

**Exportar save** cria um ficheiro `.relevo` com o estado do jogo, o save do
cartucho, a versão, o hash e o tamanho da ROM e um checksum SHA-256 — nunca a
ROM. Ao importar, o ficheiro é verificado e, se for de outra ROM, o Relevo
avisa e só continua se confirmares. O jogo também é guardado sozinho no
dispositivo (IndexedDB) e retomado ao abrir a mesma ROM.

## Como funciona

```
core mGBA (WebAssembly, na sua própria thread)
   │  no fim de cada frame: VRAM, OAM, paletas e registos de vídeo
   ▼
src/voxel    vista em voxels: lê mapa, câmara e personagens da RAM e deduz as formas
src/ppu      descodifica camadas, tiles e sprites (igual ao core, pixel a pixel)
src/scene    perfil + análise: o que é mundo, o que é menu, se o ecrã é reconhecido
src/render3d maqueta em Three.js: relevo, paredes, sprites em planos verticais,
             sombras, oclusão, reflexos na água, vento, nevoeiro, profundidade de campo
```

O core é o [mGBA](https://mgba.io) compilado para WebAssembly com um patch
pequeno que expõe a memória de vídeo (ver [`core/`](core/)). As decisões, com
as razões e os limites, estão em [DECISIONS.md](DECISIONS.md).

## Desenvolver

```sh
npm ci
npm run dev          # servidor de desenvolvimento
npm run build        # verifica os tipos e constrói dist/
npm test             # testes unitários
npm run test:e2e     # testes de ponta a ponta (Playwright) contra a build
npm run check:assets # confirma que não há ROMs, gráficos, música ou marcas de terceiros
npm run homebrew     # regenera e recompila a demo (precisa de clang e lld)
bash core/build.sh   # recompila o core (precisa do Emscripten 3.1.52)
```

Os testes de ponta a ponta usam o Chromium do Playwright ou, com
`RELEVO_CHROME=/caminho/para/chrome`, um Chrome já instalado.

O site é publicado no GitHub Pages pelo GitHub Actions a cada alteração em
`main`, depois de passarem os testes. Como o Pages não envia os cabeçalhos de
isolamento entre origens de que a memória partilhada precisa, um service
worker próprio (`src/pwa/sw.js`) acrescenta-os e guarda o site para uso sem
rede.

## Limites conhecidos

- **Para saber como fica o teu jogo**, abre o menu, Sobre, «Verificar todos os mapas».
  Corre no teu aparelho e o relatório só tem números.
- **A vista em voxels só foi testada com o homebrew do repositório.** Nos jogos
  a sério, as formas são deduzidas da arte e é de esperar que algumas saiam mal.
- Combates, menus e ecrãs de título ficam sempre em 2D.
- **Os outros jogos sem perfil ficam em 2D** até alguém fazer o perfil no editor. Não
  há perfis para jogos comerciais no repositório.
- Precisa de WebGL 2 (mesmo para o 2D) e de um browser recente; só foi
  testado em Chrome.
- Só ecrãs de tiles com fundos de texto vão para 3D. Fundos com rotação e
  escala e os modos bitmap ficam em 2D.
- Efeitos que mudam registos de vídeo a meio do ecrã (por linha) não são
  reproduzidos no 3D; o mosaico também não.
- Tiles animados têm um hash por cada imagem da animação: é preciso que o
  perfil as conheça todas.
- O desempenho em telemóveis e em placas gráficas reais não foi medido; ver a
  lista franca no fim de [DECISIONS.md](DECISIONS.md).

## Licenças

O Relevo e a sua demo: [MIT](LICENSE). O core de emulação: MPL-2.0. Os
restantes componentes e os textos das licenças:
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
