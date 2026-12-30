#!/usr/bin/env bash
# Reconstrói o core de emulação (public/core) a partir do código-fonte:
#   mGBA, fork para WebAssembly de thenick775, num commit fixo (MPL-2.0)
#   + core/patches/0001-relevo-video-state-exports.patch (as alterações do Relevo)
#
# Precisa de: Emscripten 3.1.52 no PATH (emcmake, emcc), cmake, make, patch e
# git (ou curl). A forma mais simples é a imagem emscripten/emsdk:3.1.52.
# O código é obtido por git, pelo hash do commit; se já houver um arquivo em
# $WORK/src.tar.gz, ou se não houver acesso por git, usa-se o arquivo.
#
#   bash core/build.sh            # compila e copia para public/core
#   WORK=/tmp/x bash core/build.sh  # noutra pasta de trabalho
set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
REPO="thenick775/mgba"
COMMIT="44873cf3b4451677d74ecf295512ca8ffb764009"
TARBALL_SHA256="80d3cff7d7e6be2a5f57d137ce316c9b742837aa5b65ef46e576b3ef5406f204"
work="${WORK:-$here/.work}"
out="${OUT:-$here/../public/core}"

mkdir -p "$work"
rm -rf "$work/src" "$work/build"
mkdir -p "$work/src" "$work/build"

fetch_git() {
  # o hash do commit garante o conteúdo
  git -C "$work/src" init -q
  git -C "$work/src" fetch -q --depth 1 "https://github.com/$REPO" "$COMMIT"
  git -C "$work/src" -c advice.detachedHead=false checkout -q FETCH_HEAD
  [ "$(git -C "$work/src" rev-parse HEAD)" = "$COMMIT" ]
  rm -rf "$work/src/.git"
}

fetch_tarball() {
  # Para ambientes que só chegam a codeload.github.com. O SHA-256 é o do
  # arquivo tal como foi descarregado ao desenvolver o Relevo; o GitHub pode
  # gerar o mesmo conteúdo com outros bytes, e nesse caso este caminho falha.
  [ -f "$work/src.tar.gz" ] || curl -fsSL -o "$work/src.tar.gz" "https://codeload.github.com/$REPO/tar.gz/$COMMIT"
  echo "$TARBALL_SHA256  $work/src.tar.gz" | sha256sum -c - >/dev/null
  tar -xzf "$work/src.tar.gz" -C "$work/src" --strip-components=1
}

if [ -f "$work/src.tar.gz" ]; then
  fetch_tarball
elif ! (command -v git >/dev/null && fetch_git) 2>/dev/null; then
  echo "sem acesso por git; a usar o arquivo do commit" >&2
  rm -rf "$work/src"
  mkdir -p "$work/src"
  fetch_tarball
fi

patch -d "$work/src" -p1 < "$here/patches/0001-relevo-video-state-exports.patch"

cd "$work/build"
# Makefiles e não Ninja: com Ninja o CMake do mGBA falha ("multiple rules generate zlib/libz.a").
emcmake cmake ../src -G "Unix Makefiles" \
  -DWASM_THREADS=ON \
  -DSKIP_GIT=ON \
  -DGIT_COMMIT="$COMMIT" \
  -DGIT_COMMIT_SHORT="${COMMIT:0:7}" \
  -DGIT_BRANCH=relevo \
  -DGIT_REV=1 \
  -DCMAKE_INSTALL_MESSAGE=NEVER
make -j"${JOBS:-$(nproc)}"

mkdir -p "$out"
cp wasm/mgba.js wasm/mgba.wasm wasm/mgba.worker.mjs "$out/"
chmod 644 "$out"/mgba.*
echo "core compilado para $out:"
(cd "$out" && sha256sum mgba.js mgba.wasm mgba.worker.mjs)
