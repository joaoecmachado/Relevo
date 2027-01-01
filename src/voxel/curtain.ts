/**
 * O ecrã está todo da mesma cor? É o que os jogos mostram entre dois mapas,
 * enquanto carregam o seguinte: a rotina ativa não é a do mundo, mas também
 * não há nada para ver em 2D.
 */
import type { VideoSnapshot } from '../ppu/snapshot';

const WHITE = 0x7fff;
/** Cores tão próximas que ninguém as distingue (em 31 níveis). */
const SLACK = 1;

/** A cor (BGR555) de que o ecrã está cheio, ou null se há imagem. */
export function flatColor({ io, pal }: Pick<VideoSnapshot, 'io' | 'pal'>): number | null {
  const control = io[0]!;
  if (control & 0x80) return WHITE; // ecrã desligado
  if (!(control & 0x1f00)) return pal[0]!; // nenhuma camada ligada
  // efeito de brilho no máximo, em todas as camadas
  const blend = io[0x28]!;
  const mode = (blend >> 6) & 3;
  if (mode >= 2 && (blend & 0x3f) === 0x3f && (io[0x2a]! & 31) >= 16) return mode === 2 ? WHITE : 0;
  // a cor do fundo fica de fora: ao carregar, os jogos limpam a paleta toda menos essa
  for (let k = 0; k < 15; k += 5) {
    let low = 31;
    let high = 0;
    for (let i = 1; i < 512; i++) {
      const v = (pal[i]! >> k) & 31;
      if (v < low) low = v;
      if (v > high) high = v;
      if (high - low > SLACK) return null;
    }
  }
  return pal[0]!;
}

export function isBlack(color: number): boolean {
  return (color & 31) <= SLACK && ((color >> 5) & 31) <= SLACK && ((color >> 10) & 31) <= SLACK;
}
