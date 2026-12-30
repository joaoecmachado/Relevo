/**
 * Onde fica cada coisa no leitor: o palco (tudo o que o 3D pode ocupar), o
 * retângulo 3:2 do jogo dentro dele, e os botões do ecrã.
 */
import type { Orientation } from '../settings';
import { byId } from './dom';

export interface StageLayout {
  /** Palco, em píxeis de CSS. */
  stageW: number;
  stageH: number;
  /** Retângulo do jogo dentro do palco. */
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface LayoutOptions {
  padVisible: boolean;
  integer: boolean;
  /** A vista atual enche o palco (voxels). */
  fill: boolean;
}

export const isCoarse = (): boolean => window.matchMedia('(pointer: coarse)').matches;
export const orientation = (): Orientation => (window.innerWidth >= window.innerHeight ? 'landscape' : 'portrait');
export const isStandalone = (): boolean =>
  window.matchMedia('(display-mode: standalone), (display-mode: fullscreen)').matches || (navigator as { standalone?: boolean }).standalone === true;
export const isIos = (): boolean => /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);


/**
 * Aberta do ecrã principal do iPhone, a página fica mais baixa do que o ecrã
 * (falta-lhe a altura da barra de estado) e sobra uma faixa em baixo.
 */
export function fitToScreen(): void {
  if (!isIos() || !isStandalone()) return;
  const sides = [window.screen.width, window.screen.height];
  const full = orientation() === 'portrait' ? Math.max(...sides) : Math.min(...sides);
  const missing = full - window.innerHeight;
  document.documentElement.style.setProperty('--app-h', missing > 0 && missing <= 80 ? `${full}px` : '100%');
}

export function layoutPlayer(options: LayoutOptions): StageLayout {
  const app = byId('app');
  const player = byId('player');
  const stage = byId('stage');
  const mat = byId('mat');
  const portrait = orientation() === 'portrait';
  // telemóvel deitado ou ecrã inteiro: sem barra, o jogo fica com tudo
  const immersive = document.fullscreenElement !== null || (!portrait && options.padVisible) || (!portrait && window.innerHeight < 480);
  app.dataset.immersive = immersive ? 'true' : 'false';

  const matRect = mat.getBoundingClientRect();
  const dpr = window.devicePixelRatio || 1;
  const stacked = portrait && options.padVisible;
  let stageH = matRect.height;
  if (stacked) {
    const flat = Math.min(matRect.width / 1.5, matRect.height * 0.62);
    stageH = Math.round(options.fill ? Math.min(matRect.height * 0.56, matRect.width * 1.15) : flat + 8);
  }
  stage.style.flex = stacked ? '0 0 auto' : '';
  stage.style.height = stacked ? `${stageH}px` : '';
  stage.style.width = stacked ? '100%' : '';
  const stageW = stage.getBoundingClientRect().width || matRect.width;

  let w = Math.min(stageW, stageH * 1.5);
  const devicePixels = w * dpr;
  // escala inteira em píxeis do dispositivo: sempre, se pedida; senão, só quando custa quase nada
  const whole = Math.floor(devicePixels / 240) * 240;
  if (whole > 0 && (options.integer || whole >= devicePixels * 0.955)) w = whole / dpr;
  const h = w / 1.5;
  const x = Math.round(((stageW - w) / 2) * dpr) / dpr;
  const inset = stacked && !options.fill ? 0 : (stageH - h) / 2;
  const y = Math.round(inset * dpr) / dpr;
  stage.style.setProperty('--gx', `${x}px`);
  stage.style.setProperty('--gy', `${y}px`);
  stage.style.setProperty('--gw', `${w}px`);
  stage.style.setProperty('--gh', `${h}px`);
  stage.dataset.fill = options.fill ? 'true' : 'false';
  const top = stage.getBoundingClientRect().top - player.getBoundingClientRect().top;
  player.style.setProperty('--stage-bottom', `${top + stageH}px`);
  return { stageW, stageH, x, y, w, h };
}


/** Arrumar os botões do ecrã: arrastar cada um para onde der jeito. */
export function installPadEditor(pad: HTMLElement, onMove: (id: string, dx: number, dy: number) => void, editing: () => boolean): void {
  let drag: { id: string; el: HTMLElement; pointer: number; x: number; y: number; dx: number; dy: number } | null = null;
  pad.addEventListener('pointerdown', (ev) => {
    if (!editing()) return;
    const el = (ev.target as HTMLElement).closest<HTMLElement>('[data-ctl]');
    if (!el) return;
    ev.preventDefault();
    pad.setPointerCapture(ev.pointerId);
    drag = {
      id: el.dataset.ctl!, el, pointer: ev.pointerId, x: ev.clientX, y: ev.clientY,
      dx: parseFloat(el.dataset.dx ?? '0'), dy: parseFloat(el.dataset.dy ?? '0'),
    };
  });
  pad.addEventListener('pointermove', (ev) => {
    if (!drag || ev.pointerId !== drag.pointer) return;
    const dx = drag.dx + ((ev.clientX - drag.x) / window.innerWidth) * 100;
    const dy = drag.dy + ((ev.clientY - drag.y) / window.innerHeight) * 100;
    placeControl(drag.el, dx, dy);
  });
  const end = (ev: PointerEvent) => {
    if (!drag || ev.pointerId !== drag.pointer) return;
    onMove(drag.id, parseFloat(drag.el.dataset.dx ?? '0'), parseFloat(drag.el.dataset.dy ?? '0'));
    drag = null;
  };
  pad.addEventListener('pointerup', end);
  pad.addEventListener('pointercancel', end);
}

export function placeControl(el: HTMLElement, dx: number, dy: number): void {
  el.dataset.dx = String(dx);
  el.dataset.dy = String(dy);
  el.style.setProperty('--dx', `${dx.toFixed(2)}vw`);
  el.style.setProperty('--dy', `${dy.toFixed(2)}vh`);
}
