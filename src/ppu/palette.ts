/**
 * Conversão da paleta BGR555 para RGBA de 32 bits (R no byte mais baixo),
 * com as mesmas contas do renderizador por software do core, para que a
 * reconstrução coincida pixel a pixel com o 2D original.
 */

export const OPAQUE = 0xff000000;

export function color555(c: number): number {
  const r = c & 31;
  const g = (c >> 5) & 31;
  const b = (c >> 10) & 31;
  return (OPAQUE | ((b << 3) | (b >> 2)) << 16 | ((g << 3) | (g >> 2)) << 8 | ((r << 3) | (r >> 2))) >>> 0;
}

/** Clarear (efeito de brilho 2), evy em 0..16. */
export function brighten(color: number, evy: number): number {
  const r = color & 0xff;
  const g = (color >> 8) & 0xff;
  const b = (color >> 16) & 0xff;
  const r2 = r + (((0xff - r) * evy) >> 4);
  const g2 = g + (((0xff - g) * evy) >> 4);
  const b2 = b + (((0xff - b) * evy) >> 4);
  return (OPAQUE | (b2 << 16) | (g2 << 8) | r2) >>> 0;
}

/** Escurecer (efeito de brilho 3). O arredondamento por canal imita o do core. */
export function darken(color: number, evy: number): number {
  const r = color & 0xff;
  const g = (color >> 8) & 0xff;
  const b = (color >> 16) & 0xff;
  const r2 = r - ((r * evy) >> 4);
  const g2 = (g * (16 - evy)) >> 4;
  const b2 = (b * (16 - evy)) >> 4;
  return (OPAQUE | (b2 << 16) | (g2 << 8) | r2) >>> 0;
}

export interface Palettes {
  /** 512 cores sem efeitos. */
  plain: Uint32Array;
  /** As mesmas com o efeito de brilho em vigor (igual a `plain` se não houver). */
  faded: Uint32Array;
}

export function newPalettes(): Palettes {
  return { plain: new Uint32Array(512), faded: new Uint32Array(512) };
}

export function buildPalettes(pal: ArrayLike<number>, bldMode: number, evy: number, out: Palettes): Palettes {
  const { plain, faded } = out;
  for (let i = 0; i < 512; i++) plain[i] = color555(pal[i]!);
  if (bldMode === 2 && evy > 0) {
    for (let i = 0; i < 512; i++) faded[i] = brighten(plain[i]!, evy);
  } else if (bldMode === 3 && evy > 0) {
    for (let i = 0; i < 512; i++) faded[i] = darken(plain[i]!, evy);
  } else {
    faded.set(plain);
  }
  return out;
}
