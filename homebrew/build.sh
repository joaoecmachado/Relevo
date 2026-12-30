#!/usr/bin/env bash
# Relevo Demo — compila a ROM de demonstração. Licença MIT.
#
# Usa clang + lld (LLVM) por omissão; com TOOLCHAIN=gcc usa arm-none-eabi-gcc.
# Antes de correr: npx tsx homebrew/gen-assets.ts
set -euo pipefail
cd "$(dirname "$0")"
mkdir -p build

OUT=build/relevo-demo
CFLAGS="-mcpu=arm7tdmi -mthumb -O2 -ffreestanding -fno-builtin -fno-unwind-tables -fno-asynchronous-unwind-tables -fno-pic -Wall -Wextra -std=c11"

if [ "${TOOLCHAIN:-llvm}" = "gcc" ]; then
  CC="arm-none-eabi-gcc"
  $CC $CFLAGS -c src/main.c -o build/main.o
  $CC $CFLAGS -c src/rt.c -o build/rt.o
  $CC -mcpu=arm7tdmi -c src/crt0.s -o build/crt0.o
  arm-none-eabi-ld -T link.ld build/crt0.o build/main.o build/rt.o -o $OUT.elf
  arm-none-eabi-objcopy -O binary $OUT.elf $OUT.gba
else
  CC="${CLANG:-clang} --target=armv4t-none-eabi"
  $CC $CFLAGS -c src/main.c -o build/main.o
  $CC $CFLAGS -c src/rt.c -o build/rt.o
  $CC -mcpu=arm7tdmi -c src/crt0.s -o build/crt0.o
  ${LLD:-ld.lld} -T link.ld build/crt0.o build/main.o build/rt.o -o $OUT.elf
  ${OBJCOPY:-llvm-objcopy} -O binary $OUT.elf $OUT.gba
fi

# Relevo Vila: o mesmo jogo nas três disposições de memória que o leitor conhece.
if [ "${TOOLCHAIN:-llvm}" != "gcc" ]; then
  for V in F E S; do
    D=build/vila-$V
    N=$(printf '%d' "'$V")
    npx tsx vila/gen.ts $V
    $CC $CFLAGS -DVARIANT=$N -Isrc -Ivila -I$D -c vila/main.c -o $D/main.o
    $CC $CFLAGS -DVARIANT=$N -Isrc -Ivila -I$D -c $D/assets.c -o $D/assets.o
    $CC -mcpu=arm7tdmi -Wa,-defsym,VILA=$N -c src/crt0.s -o $D/crt0.o
    ${LLD:-ld.lld} -T link.ld $D/crt0.o $D/main.o $D/assets.o build/rt.o -o $D/vila.elf
    ${OBJCOPY:-llvm-objcopy} -O binary $D/vila.elf $D/vila.gba
  done
fi

# Complemento do cabeçalho, perfil com o hash da ROM e cópia para a app.
npx tsx finalize.ts
