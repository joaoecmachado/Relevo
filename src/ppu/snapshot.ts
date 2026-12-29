/**
 * Estado de vídeo tal como ficou quando um frame terminou.
 * As vistas apontam para memória do core e só são válidas até à cópia
 * seguinte; quem precisar de guardar algo copia-o.
 */
export interface VideoSnapshot {
  /** Registos de E/S (palavras de 16 bits a partir de 0x04000000). */
  io: Uint16Array<ArrayBufferLike>;
  /** Paleta: 256 cores de fundo seguidas de 256 de sprites, em BGR555. */
  pal: Uint16Array<ArrayBufferLike>;
  /** OAM: 128 entradas de 4 palavras. */
  oam: Uint16Array<ArrayBufferLike>;
  /** VRAM em bytes (96 KiB). */
  vram: Uint8Array<ArrayBufferLike>;
  /** A mesma VRAM em palavras de 16 bits. */
  vram16: Uint16Array<ArrayBufferLike>;
}

export const SCREEN_W = 240;
export const SCREEN_H = 160;
export const VRAM_SIZE = 0x18000;

/** Um instantâneo vazio, para testes e para antes de haver jogo. */
export function emptySnapshot(): VideoSnapshot {
  const vram = new Uint8Array(VRAM_SIZE);
  return {
    io: new Uint16Array(0x80),
    pal: new Uint16Array(512),
    oam: new Uint16Array(512),
    vram,
    vram16: new Uint16Array(vram.buffer),
  };
}

/** Cópia independente, para o editor e para comparações. */
export function cloneSnapshot(s: VideoSnapshot): VideoSnapshot {
  const vram = new Uint8Array(s.vram);
  return {
    io: new Uint16Array(s.io),
    pal: new Uint16Array(s.pal),
    oam: new Uint16Array(s.oam),
    vram,
    vram16: new Uint16Array(vram.buffer),
  };
}
