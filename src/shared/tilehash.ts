/**
 * Identidade de um tile para os perfis do Relevo.
 *
 * Um tile é identificado por um hash de 53 bits do seu padrão de índices
 * (os 32 ou 64 bytes tal como estão na VRAM) mais o banco de paleta com que
 * é desenhado. Não entram cores resolvidas: assim o hash sobrevive a fades
 * e a ciclos dia/noite, e o perfil nunca contém nem permite reconstruir
 * gráficos (um hash de 53 bits não é invertível para 256 bits de padrão).
 *
 * Este módulo não depende do DOM: é usado pela app, pelos testes e pelo
 * gerador do homebrew de demonstração.
 */

/** Hash de 53 bits (duas metades de 32 bits misturadas), devolvido como inteiro seguro. */
export function hashBytes53(data: ArrayLike<number>, start: number, length: number, seed = 0): number {
  let h1 = 0xdeadbeef ^ seed;
  let h2 = 0x41c6ce57 ^ seed;
  const end = start + length;
  for (let i = start; i < end; i++) {
    const b = data[i]!;
    h1 = Math.imul(h1 ^ b, 2654435761);
    h2 = Math.imul(h2 ^ b, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return 4294967296 * (2097151 & h2) + (h1 >>> 0);
}

/** Semente que distingue profundidade de cor e banco de paleta. */
export function tileSeed(bpp8: boolean, paletteBank: number): number {
  return bpp8 ? 0x100 : paletteBank & 15;
}

/** Chave numérica de um tile a partir da VRAM. */
export function tileKey(vram: ArrayLike<number>, addr: number, bpp8: boolean, paletteBank: number): number {
  return hashBytes53(vram, addr, bpp8 ? 64 : 32, tileSeed(bpp8, paletteBank));
}

/** Um tile sem nenhum pixel visível (todos os índices a zero). */
export function tileIsBlank(vram: ArrayLike<number>, addr: number, bpp8: boolean): boolean {
  const end = addr + (bpp8 ? 64 : 32);
  for (let i = addr; i < end; i++) if (vram[i] !== 0) return false;
  return true;
}

export function keyToHex(key: number): string {
  return key.toString(16).padStart(14, '0');
}

export function hexToKey(hex: string): number {
  if (!/^[0-9a-f]{1,14}$/i.test(hex)) return NaN;
  return parseInt(hex, 16);
}
