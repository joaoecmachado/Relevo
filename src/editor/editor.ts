/**
 * Editor de perfis: clicar num tile do ecrã para lhe dar altura e material.
 *
 * Funciona nas duas vistas. Em 2D escolhe a camada da frente que tem um pixel
 * opaco no ponto clicado; em 3D lança um raio contra o relevo. O que se edita
 * é sempre o tile (pelo seu hash), por isso todos os tiles iguais mudam ao
 * mesmo tempo, neste ecrã e nos outros.
 */
import { t } from '../i18n';
import type { FrameDecoder } from '../ppu/frame';
import { cellIndexAt, GRID_W, pixelIndexAt, TEX_W } from '../ppu/layers';
import { SCREEN_H, SCREEN_W } from '../ppu/snapshot';
import type { VideoSnapshot } from '../ppu/snapshot';
import type { Diorama } from '../render3d/diorama';
import { guessMaterial } from '../scene/analysis';
import type { SceneAnalysis } from '../scene/analysis';
import { MATERIALS } from '../scene/profile';
import type { Material, Profile, TileParams } from '../scene/profile';
import { keyToHex } from '../shared/tilehash';
import { byId, setPressed } from '../ui/dom';
import { toast } from '../ui/toast';

export interface EditorDeps {
  frame: FrameDecoder;
  analysis: SceneAnalysis;
  profile: () => Profile | null;
  snapshot: () => VideoSnapshot | null;
  /** O perfil mudou: reanalisar, redesenhar e gravar. */
  onChange: () => void;
  onOpenChange: (open: boolean) => void;
  reanalyze: () => void;
  exportProfile: () => void;
  importProfile: () => void;
  /** A vista 3D, se for a que está a ser mostrada. */
  diorama: () => Diorama | null;
  pause: () => boolean;
  resume: () => void;
}

interface Selection {
  layer: number;
  key: number;
  /** Ponto do ecrã do jogo que foi clicado. */
  x: number;
  y: number;
}

type Tool = 'select' | 'paint';

interface Brush {
  h: number;
  b: number;
  m: Material;
  ui: boolean;
}

const BLANK_BRUSH: Readonly<Brush> = { h: 0, b: 0, m: 'none', ui: false };

export class Editor {
  isOpen = false;

  private readonly panel = byId('legend');
  private readonly pick = byId<HTMLCanvasElement>('pick');
  private readonly ctx = this.pick.getContext('2d')!;
  private readonly swatch = byId<HTMLCanvasElement>('tile-swatch');
  private readonly swatchCtx = this.swatch.getContext('2d')!;
  private readonly heightInput = byId<HTMLInputElement>('in-height');
  private readonly baseInput = byId<HTMLInputElement>('in-base');
  private readonly uiInput = byId<HTMLInputElement>('in-ui');
  private readonly sunInput = byId<HTMLInputElement>('in-sun');
  private readonly sunElInput = byId<HTMLInputElement>('in-sun-el');
  private readonly fullMapInput = byId<HTMLInputElement>('in-full-map');

  private selection: Selection | null = null;
  private tool: Tool = 'select';
  private brush: Brush = { ...BLANK_BRUSH };
  private pausedByEditor = false;
  private painting = false;
  private dirty = true;
  private lastPainted = 0;

  constructor(private readonly deps: EditorDeps) {
    byId('btn-editor-close').addEventListener('click', () => this.close());
    byId('tool-select').addEventListener('click', () => this.setTool('select'));
    byId('tool-paint').addEventListener('click', () => this.setTool('paint'));
    byId('btn-layer').addEventListener('click', () => this.cycleLayer());
    byId('btn-mark-screen').addEventListener('click', () => this.markScreen());
    byId('btn-forget').addEventListener('click', () => this.forget());
    byId('btn-profile-export').addEventListener('click', () => this.deps.exportProfile());
    byId('btn-profile-import').addEventListener('click', () => this.deps.importProfile());

    this.heightInput.addEventListener('input', () => {
      this.brush.h = Number(this.heightInput.value);
      if (this.brush.b > Math.max(0, this.brush.h)) this.brush.b = Math.max(0, this.brush.h);
      this.applyBrushToSelection();
    });
    this.baseInput.addEventListener('input', () => {
      this.brush.b = Math.min(Number(this.baseInput.value), Math.max(0, this.brush.h));
      this.applyBrushToSelection();
    });
    for (const chip of byId('height-chips').querySelectorAll<HTMLButtonElement>('[data-h]')) {
      chip.addEventListener('click', () => {
        this.brush.h = Number(chip.dataset.h);
        if (this.brush.b > Math.max(0, this.brush.h)) this.brush.b = 0;
        this.applyBrushToSelection();
      });
    }
    for (const button of byId('materials').querySelectorAll<HTMLButtonElement>('[data-m]')) {
      button.addEventListener('click', () => {
        this.brush.m = button.dataset.m as Material;
        this.applyBrushToSelection();
      });
    }
    this.uiInput.addEventListener('change', () => {
      this.brush.ui = this.uiInput.checked;
      this.applyBrushToSelection();
    });
    const sunChanged = () => {
      const profile = this.deps.profile();
      if (!profile) return;
      profile.settings.sunAzimuth = Number(this.sunInput.value);
      profile.settings.sunElevation = Number(this.sunElInput.value);
      profile.revision++;
      this.syncForm();
      this.deps.onChange();
    };
    this.sunInput.addEventListener('input', sunChanged);
    this.sunElInput.addEventListener('input', sunChanged);
    this.fullMapInput.addEventListener('change', () => {
      const profile = this.deps.profile();
      if (!profile) return;
      profile.settings.fullMap = this.fullMapInput.checked;
      profile.revision++;
      this.deps.onChange();
    });

    this.pick.addEventListener('pointerdown', (ev) => {
      if (!this.isOpen || ev.button !== 0) return;
      ev.preventDefault();
      this.pick.setPointerCapture(ev.pointerId);
      this.painting = this.tool === 'paint';
      this.lastPainted = 0;
      this.handlePointer(ev);
    });
    this.pick.addEventListener('pointermove', (ev) => {
      if (this.isOpen && this.painting) this.handlePointer(ev);
    });
    const stop = () => {
      this.painting = false;
    };
    this.pick.addEventListener('pointerup', stop);
    this.pick.addEventListener('pointercancel', stop);
    window.addEventListener('keydown', (ev) => {
      if (ev.key !== 'Escape' || !this.isOpen || document.querySelector('dialog[open]')) return;
      ev.stopImmediatePropagation(); // senão a mesma tecla abria o menu
      this.close();
    });
  }

  open(): void {
    if (this.isOpen || !this.deps.profile()) return;
    this.isOpen = true;
    this.pausedByEditor = this.deps.pause();
    this.panel.hidden = false;
    this.pick.hidden = false;
    this.selection = null;
    this.brush = { ...BLANK_BRUSH };
    this.syncForm();
    this.deps.onOpenChange(true);
    this.dirty = true;
  }

  close(): void {
    if (!this.isOpen) return;
    this.isOpen = false;
    this.panel.hidden = true;
    this.pick.hidden = true;
    this.painting = false;
    if (this.pausedByEditor) this.deps.resume();
    this.pausedByEditor = false;
    this.deps.onOpenChange(false);
  }

  toggle(): void {
    if (this.isOpen) this.close();
    else this.open();
  }

  onResize(): void {
    const rect = this.pick.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    const w = Math.max(1, Math.round(rect.width * dpr));
    const h = Math.max(1, Math.round(rect.height * dpr));
    if (this.pick.width !== w || this.pick.height !== h) {
      this.pick.width = w;
      this.pick.height = h;
    }
    this.dirty = true;
  }

  onSessionChanged(): void {
    this.selection = null;
    this.brush = { ...BLANK_BRUSH };
    if (this.isOpen) this.syncForm();
    this.dirty = true;
  }

  /** Chamado em cada frame da página; `fresh` quando há um frame novo do jogo. */
  tick(fresh: boolean): void {
    if (!this.isOpen) return;
    if (fresh || this.dirty || this.deps.diorama()) {
      this.draw();
      this.dirty = false;
    }
  }

  // --------------------------------------------------------------- escolha

  /**
   * "Escolher": os controlos mostram e alteram o tile escolhido. "Pintar": os
   * controlos definem um pincel, que só é aplicado aos tiles por onde se
   * arrasta — por isso deixa de haver tile escolhido ao mudar para o pincel.
   */
  private setTool(tool: Tool): void {
    this.tool = tool;
    setPressed(byId('tool-select'), tool === 'select');
    setPressed(byId('tool-paint'), tool === 'paint');
    if (tool === 'paint') this.selection = null;
    this.syncForm();
    this.dirty = true;
  }

  /** Camadas de texto com um pixel opaco em (x, y), da frente para trás. */
  private layersAt(x: number, y: number): number[] {
    const { frame } = this.deps;
    if (!frame.tileMode) return [];
    const found: { layer: number; depth: number }[] = [];
    for (let i = 0; i < 4; i++) {
      const bg = frame.regs.bgs[i]!;
      if (!bg.enabled || bg.affine) continue;
      const grid = frame.grids[i]!;
      // na câmara de perto o ponto pode ficar para lá do ecrã, ou mesmo fora da janela
      const pixel = pixelIndexAt(grid, x, y);
      if (pixel < 0 || grid.color[pixel] === 0) continue;
      found.push({ layer: i, depth: bg.priority * 4 + i });
    }
    found.sort((a, b) => a.depth - b.depth);
    return found.map((f) => f.layer);
  }

  /** A camada da frente que, neste ponto, está a ser mostrada em 2D por cima do diorama. */
  private overlayLayerAt(x: number, y: number): number | undefined {
    const { analysis, frame } = this.deps;
    for (const layer of this.layersAt(x, y)) {
      const role = analysis.roles[layer];
      if (role === 'overlay') return layer;
      if (role === 'world' && analysis.hasUiCells[layer]) {
        const cell = cellIndexAt(frame.grids[layer]!, x, y);
        if (cell >= 0 && analysis.uiCells[layer]![cell]) return layer;
      }
    }
    return undefined;
  }

  private keyAt(layer: number, x: number, y: number): number {
    const grid = this.deps.frame.grids[layer]!;
    const cell = cellIndexAt(grid, x, y);
    return cell < 0 ? 0 : grid.key[cell]!;
  }

  private handlePointer(ev: PointerEvent): void {
    const rect = this.pick.getBoundingClientRect();
    const fx = (ev.clientX - rect.left) / rect.width;
    const fy = (ev.clientY - rect.top) / rect.height;
    if (fx < 0 || fy < 0 || fx >= 1 || fy >= 1) return;
    let x: number;
    let y: number;
    let layer: number | undefined;
    const diorama = this.deps.diorama();
    const flatX = Math.floor(fx * SCREEN_W);
    const flatY = Math.floor(fy * SCREEN_H);
    const flatLayer = diorama ? this.overlayLayerAt(flatX, flatY) : undefined;
    if (diorama && flatLayer !== undefined) {
      // menus e texto ficam em 2D por cima do diorama: escolhem-se como em 2D
      x = flatX;
      y = flatY;
      layer = flatLayer;
    } else if (diorama) {
      const hit = diorama.pickScreenPoint(fx * 2 - 1, 1 - fy * 2);
      if (!hit) return;
      ({ x, y, layer } = hit);
    } else {
      x = flatX;
      y = flatY;
      layer = this.layersAt(x, y)[0];
    }
    if (layer === undefined) {
      if (!this.deps.frame.tileMode && this.tool === 'select') toast(t('editor.needTileMode'));
      return;
    }
    const key = this.keyAt(layer, x, y);
    if (!key) return;
    if (this.tool === 'paint') {
      if (key === this.lastPainted) return;
      this.lastPainted = key;
      this.writeBrush(key);
    } else {
      this.select({ layer, key, x, y });
    }
  }

  private select(selection: Selection): void {
    this.selection = selection;
    const profile = this.deps.profile();
    const entry = profile?.get(selection.key);
    if (entry) {
      this.brush = { h: entry.h, b: entry.b, m: MATERIALS[entry.material] ?? 'none', ui: entry.ui };
    } else {
      // ponto de partida para um tile novo: plano, com o material que a cor sugere
      const grid = this.deps.frame.grids[selection.layer]!;
      const cx = (selection.x + grid.offX) >> 3;
      const cy = (selection.y + grid.offY) >> 3;
      this.brush = { h: 0, b: 0, m: MATERIALS[guessMaterial(grid.color, cx, cy)] ?? 'none', ui: false };
    }
    this.syncForm();
    this.dirty = true;
  }

  private cycleLayer(): void {
    const sel = this.selection;
    if (!sel) return;
    const layers = this.layersAt(sel.x, sel.y);
    if (layers.length < 2) return;
    const next = layers[(layers.indexOf(sel.layer) + 1) % layers.length]!;
    const key = this.keyAt(next, sel.x, sel.y);
    if (key) this.select({ layer: next, key, x: sel.x, y: sel.y });
  }

  // ----------------------------------------------------------------- escrita

  private brushParams(): TileParams {
    if (this.brush.ui) return { r: 'ui' };
    const params: TileParams = { h: this.brush.h, m: this.brush.m };
    if (this.brush.b > 0) params.b = this.brush.b;
    return params;
  }

  private writeBrush(key: number): void {
    const profile = this.deps.profile();
    if (!profile) return;
    profile.set(key, this.brushParams());
    this.syncForm();
    this.deps.onChange();
    this.dirty = true;
  }

  private applyBrushToSelection(): void {
    if (this.tool === 'select' && this.selection) this.writeBrush(this.selection.key);
    else this.syncForm();
  }

  private forget(): void {
    const profile = this.deps.profile();
    if (!profile || !this.selection) return;
    profile.delete(this.selection.key);
    this.syncForm();
    this.deps.onChange();
    this.dirty = true;
  }

  /**
   * Acrescenta ao perfil todos os tiles visíveis de uma camada que ainda lá
   * não estão, planos e com o material que a cor sugere. É o atalho para uma
   * camada passar a fazer parte do diorama; depois afinam-se as alturas tile
   * a tile. Vale para a camada do tile escolhido ou, sem escolha, para a que
   * tem mais tiles no ecrã (quase sempre o chão).
   */
  private markScreen(): void {
    const profile = this.deps.profile();
    const { frame } = this.deps;
    if (!profile) return;
    if (!frame.tileMode) {
      toast(t('editor.needTileMode'));
      return;
    }
    let layer = this.selection?.layer;
    if (layer === undefined) {
      // sem escolha feita: a camada de texto com mais células preenchidas
      let best = 0;
      for (let i = 0; i < 4; i++) {
        const bg = frame.regs.bgs[i]!;
        if (!bg.enabled || bg.affine) continue;
        if (frame.grids[i]!.filled > best) {
          best = frame.grids[i]!.filled;
          layer = i;
        }
      }
    }
    if (layer === undefined) return;
    const grid = frame.grids[layer]!;
    let added = 0;
    for (let cy = grid.sy0; cy < grid.sy1; cy++) {
      for (let cx = grid.sx0; cx < grid.sx1; cx++) {
        const key = grid.key[cy * GRID_W + cx]!;
        if (!key || profile.get(key)) continue;
        profile.set(key, { h: 0, m: MATERIALS[guessMaterial(grid.color, cx, cy)] ?? 'none' });
        added++;
      }
    }
    toast(t(added > 0 ? 'editor.marked' : 'editor.nothingToMark', { n: added, layer }));
    if (added > 0) {
      this.syncForm();
      this.deps.onChange();
      this.dirty = true;
    }
  }

  // ---------------------------------------------------------------- desenho

  private syncForm(): void {
    const profile = this.deps.profile();
    const sel = this.selection;
    const { brush } = this;
    this.heightInput.value = String(brush.h);
    byId('out-height').textContent = String(brush.h);
    this.baseInput.max = String(Math.max(0, brush.h));
    this.baseInput.value = String(brush.b);
    this.baseInput.disabled = brush.h <= 0 || brush.ui;
    byId('out-base').textContent = brush.b > 0 ? String(brush.b) : '0';
    this.heightInput.disabled = brush.ui;
    this.uiInput.checked = brush.ui;
    for (const chip of byId('height-chips').querySelectorAll<HTMLButtonElement>('[data-h]')) {
      setPressed(chip, Number(chip.dataset.h) === brush.h && !brush.ui);
      chip.disabled = brush.ui;
    }
    for (const button of byId('materials').querySelectorAll<HTMLButtonElement>('[data-m]')) {
      setPressed(button, button.dataset.m === brush.m && !brush.ui);
      button.disabled = brush.ui;
    }

    const name = byId('tile-name');
    const info = byId('tile-info');
    const layerButton = byId('btn-layer');
    if (sel) {
      name.textContent = `Tile ${keyToHex(sel.key).slice(-6)}`;
      const known = profile?.get(sel.key) !== undefined;
      info.textContent = `${t('editor.layer', { n: sel.layer })} · ${t(known ? 'editor.tileKnown' : 'editor.tileUnknown')}`;
      layerButton.hidden = this.layersAt(sel.x, sel.y).length < 2;
      this.drawSwatch(sel);
    } else {
      name.textContent = t(this.tool === 'paint' ? 'editor.brush' : 'editor.noTile');
      info.textContent = this.tool === 'paint' ? t('editor.brushInfo') : '';
      layerButton.hidden = true;
      this.swatchCtx.clearRect(0, 0, 8, 8);
    }
    byId<HTMLButtonElement>('btn-forget').disabled = !sel || profile?.get(sel.key) === undefined;

    const sun = profile?.settings.sunAzimuth ?? 315;
    const sunEl = profile?.settings.sunElevation ?? 52;
    this.sunInput.value = String(Math.round(sun) % 360);
    this.sunElInput.value = String(Math.round(sunEl));
    byId('out-sun').textContent = `${Math.round(sun) % 360}°`;
    byId('out-sun-el').textContent = `${Math.round(sunEl)}°`;
    this.fullMapInput.checked = profile?.settings.fullMap ?? false;
    byId('profile-stats').textContent = t('editor.stats', { n: profile?.size ?? 0 });
  }

  /** Amostra do tile escolhido, desenhada a partir da memória do jogo (não é guardada). */
  private drawSwatch(sel: Selection): void {
    const grid = this.deps.frame.grids[sel.layer]!;
    const cx = (sel.x + grid.offX) >> 3;
    const cy = (sel.y + grid.offY) >> 3;
    const image = this.swatchCtx.createImageData(8, 8);
    const out = new Uint32Array(image.data.buffer);
    for (let y = 0; y < 8; y++) {
      for (let x = 0; x < 8; x++) out[y * 8 + x] = grid.color[(cy * 8 + y) * TEX_W + cx * 8 + x]!;
    }
    this.swatchCtx.putImageData(image, 0, 0);
  }

  private draw(): void {
    const { ctx, pick } = this;
    const w = pick.width;
    const h = pick.height;
    ctx.clearRect(0, 0, w, h);
    const { frame } = this.deps;
    const profile = this.deps.profile();
    if (!frame.tileMode || !profile) return;
    const diorama = this.deps.diorama();
    const sel = this.selection;
    const line = Math.max(1, Math.round((window.devicePixelRatio || 1) * 1.5));

    if (diorama) {
      // em 3D: contorno do topo do bloco escolhido (os menus não têm bloco)
      if (!sel || this.deps.analysis.roles[sel.layer] !== 'world' || profile.get(sel.key)?.ui) return;
      const grid = frame.grids[sel.layer]!;
      const cx = (sel.x + grid.offX) >> 3;
      const cy = (sel.y + grid.offY) >> 3;
      const x0 = cx * 8 - grid.offX;
      const y0 = cy * 8 - grid.offY;
      const top = profile.get(sel.key)?.h ?? 0;
      const corners = [[x0, y0], [x0 + 8, y0], [x0 + 8, y0 + 8], [x0, y0 + 8]] as const;
      ctx.beginPath();
      corners.forEach(([px, py], i) => {
        const p = diorama.projectScreenPoint(px, py, top + 0.2);
        const sx = (p.nx * 0.5 + 0.5) * w;
        const sy = (0.5 - p.ny * 0.5) * h;
        if (i === 0) ctx.moveTo(sx, sy);
        else ctx.lineTo(sx, sy);
      });
      ctx.closePath();
      ctx.lineWidth = line * 1.5;
      ctx.strokeStyle = '#f4c84a';
      ctx.stroke();
      return;
    }

    // em 2D: grelha da camada em foco, tiles ainda fora do perfil e a escolha
    const scale = w / SCREEN_W;
    let focus = sel?.layer;
    if (focus === undefined) {
      let best = 0;
      for (let i = 0; i < 4; i++) {
        const bg = frame.regs.bgs[i]!;
        if (bg.enabled && !bg.affine && frame.grids[i]!.filled > best) {
          best = frame.grids[i]!.filled;
          focus = i;
        }
      }
    }
    if (focus === undefined) return;
    const grid = frame.grids[focus]!;
    ctx.lineWidth = 1;
    ctx.strokeStyle = 'rgba(239, 231, 196, 0.22)';
    ctx.beginPath();
    for (let cx = grid.sx0; cx <= grid.sx1; cx++) {
      const x = Math.round((cx * 8 - grid.offX) * scale) + 0.5;
      ctx.moveTo(x, 0);
      ctx.lineTo(x, h);
    }
    for (let cy = grid.sy0; cy <= grid.sy1; cy++) {
      const y = Math.round((cy * 8 - grid.offY) * scale) + 0.5;
      ctx.moveTo(0, y);
      ctx.lineTo(w, y);
    }
    ctx.stroke();

    // marca discreta nos tiles que o perfil ainda não conhece
    ctx.fillStyle = 'rgba(255, 155, 106, 0.85)';
    const dot = Math.max(2, Math.round(scale * 1.2));
    for (let cy = grid.sy0; cy < grid.sy1; cy++) {
      for (let cx = grid.sx0; cx < grid.sx1; cx++) {
        const key = grid.key[cy * GRID_W + cx]!;
        if (!key || profile.get(key)) continue;
        ctx.fillRect(Math.round((cx * 8 - grid.offX + 1) * scale), Math.round((cy * 8 - grid.offY + 1) * scale), dot, dot);
      }
    }

    if (sel) {
      // todos os tiles iguais ao escolhido ficam assinalados; o clicado, mais forte
      const selCx = (sel.x + grid.offX) >> 3;
      const selCy = (sel.y + grid.offY) >> 3;
      for (let cy = grid.sy0; cy < grid.sy1; cy++) {
        for (let cx = grid.sx0; cx < grid.sx1; cx++) {
          if (grid.key[cy * GRID_W + cx] !== sel.key) continue;
          const strong = cx === selCx && cy === selCy;
          ctx.lineWidth = strong ? line * 1.5 : 1;
          ctx.strokeStyle = strong ? '#f4c84a' : 'rgba(244, 200, 74, 0.55)';
          ctx.strokeRect(
            Math.round((cx * 8 - grid.offX) * scale) + 0.5,
            Math.round((cy * 8 - grid.offY) * scale) + 0.5,
            Math.round(8 * scale) - 1,
            Math.round(8 * scale) - 1,
          );
        }
      }
    }
  }
}
