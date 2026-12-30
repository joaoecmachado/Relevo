/**
 * Leitura da memória do jogo: a ROM que o utilizador abriu e as cópias das
 * duas RAM no fim do frame. Só lê, e um endereço fora destas zonas dá zero
 * (os ponteiros vêm do jogo e podem ser lixo a meio de uma transição).
 */
export class Bus {
  constructor(
    readonly rom: Uint8Array,
    readonly ewram: Uint8Array<ArrayBufferLike>,
    readonly iwram: Uint8Array<ArrayBufferLike>,
  ) {}

  /** Zona e deslocamento de um endereço, se lá couberem `size` bytes. */
  private at(address: number, size: number): [Uint8Array<ArrayBufferLike>, number] | null {
    const region = address >>> 24;
    const [memory, offset] =
      region === 8 || region === 9
        ? [this.rom, address & 0x1ffffff]
        : region === 2
          ? [this.ewram, address & 0x3ffff]
          : region === 3
            ? [this.iwram, address & 0x7fff]
            : [null, 0];
    return memory && offset + size <= memory.length ? [memory, offset] : null;
  }

  u8(address: number): number {
    const m = this.at(address, 1);
    return m ? m[0][m[1]]! : 0;
  }
  s8(address: number): number {
    return (this.u8(address) << 24) >> 24;
  }
  u16(address: number): number {
    const m = this.at(address, 2);
    return m ? m[0][m[1]]! | (m[0][m[1] + 1]! << 8) : 0;
  }
  s16(address: number): number {
    return (this.u16(address) << 16) >> 16;
  }
  s32(address: number): number {
    const m = this.at(address, 4);
    return m ? m[0][m[1]]! | (m[0][m[1] + 1]! << 8) | (m[0][m[1] + 2]! << 16) | (m[0][m[1] + 3]! << 24) : 0;
  }
  u32(address: number): number {
    return this.s32(address) >>> 0;
  }
  /** Vista (sem cópia) sobre `size` bytes, ou null se não couberem. */
  bytes(address: number, size: number): Uint8Array<ArrayBufferLike> | null {
    const m = this.at(address, size);
    return m ? m[0].subarray(m[1], m[1] + size) : null;
  }
  inRom(address: number, size = 4): boolean {
    return address >>> 25 === 4 && (address & 0x1ffffff) + size <= this.rom.length;
  }
  inEwram(address: number, size = 2): boolean {
    return address >>> 24 === 2 && (address & 0x3ffff) + size <= this.ewram.length;
  }
}

/** Descomprime o formato LZ77 da BIOS deste sistema. Null se os dados não forem válidos. */
export function lz77(bus: Bus, address: number, max = 0x20000): Uint8Array | null {
  const header = bus.u32(address);
  const size = header >>> 8;
  if ((header & 0xff) !== 0x10 || size === 0 || size > max) return null;
  const out = new Uint8Array(size);
  let from = address + 4;
  let to = 0;
  while (to < size) {
    const flags = bus.u8(from++);
    for (let bit = 7; bit >= 0 && to < size; bit--) {
      if ((flags >> bit) & 1) {
        const a = bus.u8(from++);
        const b = bus.u8(from++);
        const back = (((a & 15) << 8) | b) + 1;
        if (back > to) return null;
        for (let n = (a >> 4) + 3; n > 0 && to < size; n--, to++) out[to] = out[to - back]!;
      } else out[to++] = bus.u8(from++);
    }
  }
  return out;
}
