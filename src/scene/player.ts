/**
 * Qual das figuras do ecrã é a personagem que o jogador controla.
 *
 * O jogo não o diz, por isso deduz-se do que se vê, sem ler a sua memória:
 *  - a personagem começa por ser a figura mais próxima do centro do ecrã;
 *  - segue-se de frame para frame pela posição;
 *  - quando o cenário faz scroll, a personagem é a figura que fica no mesmo
 *    sítio do ecrã, e tudo o que pertence ao mundo desliza com ele. De cada
 *    vez que o cenário anda uns tiles, compara-se quanto cada figura andou:
 *    se a figura seguida foi com o mundo e há outra que ficou, troca-se.
 *
 * Daqui sai também para onde a personagem anda (movimento no ecrã mais
 * scroll), que a câmara de perto usa para se afastar ou desviar.
 */
import { SCREEN_H, SCREEN_W } from '../ppu/snapshot';

/** Uma figura do mundo: os pés (no ecrã, em píxeis), a cota do chão e o tamanho. */
export interface Figure {
  x: number;
  y: number;
  ground: number;
  w: number;
  h: number;
}

interface Track {
  x: number;
  y: number;
  ground: number;
  h: number;
  /** O último passo no ecrã: a figura procura-se onde esse passo a levaria outra vez. */
  stepX: number;
  stepY: number;
  /** Quanto andou no ecrã desde o início da janela de scroll. */
  movedX: number;
  movedY: number;
  /** Existe desde o início da janela. */
  whole: boolean;
  seen: boolean;
}

const CENTER_X = SCREEN_W / 2;
const CENTER_Y = SCREEN_H / 2 + 6;
/** Distância máxima ao centro para uma figura ser tomada como a personagem. */
const ACQUIRE_RADIUS = 72;
/** Quanto pode uma figura andar no ecrã de um frame para o outro. */
const STEP_RADIUS = 10;
/** Scroll acumulado (em píxeis) ao fim do qual se compara quem andou com o mundo. */
const WINDOW_PX = 16;
/** Folga na comparação: a animação faz os pés oscilarem um ou dois píxeis. */
const SLACK = 5;
/** Frames sem ver a personagem antes de a dar por perdida. */
const LOST_AFTER = 45;

export class PlayerTracker {
  /** Há uma figura a ser seguida. */
  found = false;
  x = CENTER_X;
  y = CENTER_Y;
  ground = 0;
  height = 16;
  /** Movimento da personagem no mapa, em píxeis por frame, alisado. */
  vx = 0;
  vy = 0;

  private tracks: Track[] = [];
  private current: Track | null = null;
  private missing = 0;
  private scrolledX = 0;
  private scrolledY = 0;

  reset(): void {
    this.found = false;
    this.x = CENTER_X;
    this.y = CENTER_Y;
    this.ground = 0;
    this.height = 16;
    this.vx = 0;
    this.vy = 0;
    this.tracks = [];
    this.current = null;
    this.missing = 0;
    this.scrolledX = 0;
    this.scrolledY = 0;
  }

  /**
   * @param figures figuras do mundo neste frame
   * @param scrollX quanto o cenário andou desde o frame anterior (positivo = o mundo foi para a esquerda)
   */
  update(figures: readonly Figure[], scrollX: number, scrollY: number): void {
    // um salto grande é uma mudança de cena, não um passo: recomeça-se
    if (Math.abs(scrollX) > 24 || Math.abs(scrollY) > 24) {
      const { x, y, ground, height } = this;
      this.reset();
      Object.assign(this, { x, y, ground, height });
      scrollX = 0;
      scrollY = 0;
    }

    // 1. cada pista procura a sua figura deste frame onde o seu último passo
    //    a levaria (a personagem fica, o que é do mundo desliza com ele); a
    //    pista seguida escolhe primeiro
    const taken = new Uint8Array(figures.length);
    const next: Track[] = [];
    const fresh = this.scrolledX === 0 && this.scrolledY === 0;
    const ordered = this.current ? [this.current, ...this.tracks.filter((t) => t !== this.current)] : this.tracks;
    let stepX = 0;
    let stepY = 0;
    for (const track of ordered) {
      track.seen = false;
      let index = nearest(figures, taken, track.x + track.stepX, track.y + track.stepY, STEP_RADIUS);
      if (index < 0) index = nearest(figures, taken, track.x, track.y, STEP_RADIUS);
      if (index < 0) {
        // a figura seguida pode faltar uns frames (a piscar): a pista espera por ela
        if (track === this.current) next.push(track);
        continue;
      }
      taken[index] = 1;
      const f = figures[index]!;
      track.stepX = f.x - track.x;
      track.stepY = f.y - track.y;
      if (track === this.current) {
        stepX = track.stepX;
        stepY = track.stepY;
      }
      track.movedX += track.stepX;
      track.movedY += track.stepY;
      track.x = f.x;
      track.y = f.y;
      track.ground = f.ground;
      track.h = f.h;
      track.seen = true;
      next.push(track);
    }
    for (let i = 0; i < figures.length; i++) {
      if (taken[i]) continue;
      const f = figures[i]!;
      next.push({ x: f.x, y: f.y, ground: f.ground, h: f.h, stepX: 0, stepY: 0, movedX: 0, movedY: 0, whole: fresh, seen: true });
    }
    this.tracks = next;

    // 2. de cada vez que o cenário andou o suficiente, vê-se quem foi com ele
    this.scrolledX += scrollX;
    this.scrolledY += scrollY;
    if (Math.hypot(this.scrolledX, this.scrolledY) >= WINDOW_PX) {
      const current = this.current?.seen ? this.current : null;
      if (current?.whole && this.wentWithWorld(current)) {
        let best: Track | null = null;
        let bestDistance = Infinity;
        for (const track of next) {
          if (track === current || !track.whole || Math.hypot(track.movedX, track.movedY) > SLACK) continue;
          const d = Math.hypot(track.x - CENTER_X, track.y - CENTER_Y);
          if (d < bestDistance) {
            best = track;
            bestDistance = d;
          }
        }
        if (best) {
          this.current = best;
          stepX = 0;
          stepY = 0;
          this.vx = 0;
          this.vy = 0;
        }
      }
      for (const track of next) {
        track.movedX = 0;
        track.movedY = 0;
        track.whole = true;
      }
      this.scrolledX = 0;
      this.scrolledY = 0;
    }

    // 3. a pista seguida
    if (this.current && !this.current.seen) {
      if (++this.missing < LOST_AFTER) {
        // uns frames sem a ver (a piscar, tapada por um menu): fica onde estava
        this.vx *= 0.9;
        this.vy *= 0.9;
        return;
      }
      this.current = null;
    }
    if (!this.current) {
      let best: Track | null = null;
      let bestDistance = ACQUIRE_RADIUS;
      for (const track of next) {
        const d = Math.hypot(track.x - CENTER_X, track.y - CENTER_Y);
        if (d <= bestDistance) {
          best = track;
          bestDistance = d;
        }
      }
      this.current = best;
      this.vx = 0;
      this.vy = 0;
      stepX = -scrollX;
      stepY = -scrollY;
    }
    this.missing = 0;
    const current = this.current;
    this.found = current !== null;
    if (!current) return;
    // movimento no mapa = movimento no ecrã + scroll; alisado, porque a
    // animação faz os pés oscilarem um pixel
    this.vx += (clamp(stepX + scrollX, -6, 6) - this.vx) * 0.12;
    this.vy += (clamp(stepY + scrollY, -6, 6) - this.vy) * 0.12;
    this.x = current.x;
    this.y = current.y;
    this.ground = current.ground;
    this.height = current.h;
  }

  /** A pista andou no ecrã tanto quanto o cenário, e na mesma direção? */
  private wentWithWorld(track: Track): boolean {
    return Math.hypot(track.movedX + this.scrolledX, track.movedY + this.scrolledY) <= SLACK;
  }
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

function nearest(figures: readonly Figure[], taken: Uint8Array, x: number, y: number, radius: number): number {
  let best = -1;
  let bestDistance = radius;
  for (let i = 0; i < figures.length; i++) {
    if (taken[i]) continue;
    const f = figures[i]!;
    const d = Math.hypot(f.x - x, f.y - y);
    if (d <= bestDistance) {
      best = i;
      bestDistance = d;
    }
  }
  return best;
}
