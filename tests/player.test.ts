import { describe, expect, it } from 'vitest';
import { PlayerTracker } from '../src/scene/player';
import type { Figure } from '../src/scene/player';

const fig = (x: number, y: number): Figure => ({ x, y, ground: 0, w: 14, h: 16 });

describe('quem é a personagem', () => {
  it('começa pela figura mais próxima do centro', () => {
    const tracker = new PlayerTracker();
    tracker.update([fig(30, 40), fig(122, 90), fig(200, 120)], 0, 0);
    expect(tracker.found).toBe(true);
    expect([tracker.x, tracker.y]).toEqual([122, 90]);
  });

  it('sem figuras perto do centro não segue ninguém', () => {
    const tracker = new PlayerTracker();
    tracker.update([fig(8, 8)], 0, 0);
    expect(tracker.found).toBe(false);
    expect([tracker.x, tracker.y]).toEqual([120, 86]);
  });

  it('segue a mesma figura quando ela se afasta do centro e outra fica mais perto', () => {
    const tracker = new PlayerTracker();
    let x = 120;
    tracker.update([fig(x, 88), fig(150, 88)], 0, 0);
    for (let i = 0; i < 80; i++) {
      x -= 1; // junto à borda do mapa o cenário não anda: é a personagem que anda no ecrã
      tracker.update([fig(x, 88), fig(150, 88)], 0, 0);
    }
    expect(tracker.x).toBe(40);
    expect(tracker.vx).toBeLessThan(-0.8);
    expect(Math.abs(tracker.vy)).toBeLessThan(0.05);
  });

  it('com scroll, a personagem é a que fica parada no ecrã', () => {
    const tracker = new PlayerTracker();
    // começa mal: a figura do mundo está mais perto do centro do que a personagem
    let npc = 124;
    tracker.update([fig(npc, 86), fig(70, 86)], 0, 0);
    expect(tracker.x).toBe(124);
    for (let i = 0; i < 40; i++) {
      npc -= 1; // o cenário anda 1 px por frame e leva a figura do mundo
      tracker.update([fig(npc, 86), fig(70, 86)], 1, 0);
    }
    expect(tracker.x).toBe(70);
    // e a personagem está a andar para a direita no mapa
    for (let i = 0; i < 40; i++) {
      npc -= 1;
      tracker.update([fig(npc, 86), fig(70, 86)], 1, 0);
    }
    expect(tracker.vx).toBeGreaterThan(0.8);
  });

  it('não troca quando a figura seguida fica parada no ecrã', () => {
    const tracker = new PlayerTracker();
    let npc = 160;
    tracker.update([fig(120, 86), fig(npc, 86)], 0, 0);
    for (let i = 0; i < 60; i++) {
      npc -= 2;
      // os pés oscilam um pixel com a animação
      tracker.update([fig(120 + (i & 1), 86), fig(npc, 86)], 2, 0);
    }
    expect(Math.abs(tracker.x - 120)).toBeLessThanOrEqual(1);
    expect(tracker.vx).toBeGreaterThan(1.5);
  });

  it('aguenta uns frames sem ver a personagem', () => {
    const tracker = new PlayerTracker();
    tracker.update([fig(120, 86), fig(30, 30)], 0, 0);
    for (let i = 0; i < 10; i++) tracker.update([fig(30, 30)], 0, 0);
    expect(tracker.found).toBe(true);
    expect([tracker.x, tracker.y]).toEqual([120, 86]);
    tracker.update([fig(121, 86), fig(30, 30)], 0, 0);
    expect(tracker.x).toBe(121);
  });

  it('um salto de cena recomeça a procura', () => {
    const tracker = new PlayerTracker();
    tracker.update([fig(120, 86)], 0, 0);
    tracker.update([fig(100, 70)], 200, 0);
    expect([tracker.x, tracker.y]).toEqual([100, 70]);
    expect(tracker.vx).toBe(0);
  });
});
