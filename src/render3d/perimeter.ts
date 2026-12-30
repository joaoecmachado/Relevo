/**
 * Paredes pelo contorno dos píxeis de uma camada com transparência.
 *
 * Para cada pixel opaco cujo vizinho é vazio (ou pertence a um bloco mais
 * baixo) nasce uma parede da largura desse pixel. Troços seguidos na mesma
 * célula são fundidos num só retângulo, por isso uma copa de árvore dá umas
 * dezenas de retângulos e não centenas.
 */
import * as THREE from 'three';
import type { LayerGrid } from '../ppu/layers';
import { GRID_W, TEX_W } from '../ppu/layers';
import { CELL_BASE, CELL_FIELDS, CELL_PRESENT, CELL_TOP } from '../scene/analysis';

/** Retângulos de parede por camada; chega para uma janela inteira de floresta. */
const MAX_QUADS = 32768;

export class PerimeterWalls {
  readonly geometry = new THREE.BufferGeometry();
  quads = 0;

  // Reservados só quando a camada precisa mesmo de paredes (são uns megabytes).
  private position!: Float32Array;
  private normal!: Float32Array;
  private uv!: Float32Array;
  private cell!: Float32Array;
  private edge!: Float32Array;
  private allocated = false;
  /** Limites, em píxeis da janela, do que foi descodificado. */
  private minX = 0;
  private minY = 0;
  private maxX = 0;
  private maxY = 0;

  constructor() {
    this.geometry.setDrawRange(0, 0);
  }

  private allocate(): void {
    if (this.allocated) return;
    this.allocated = true;
    this.position = new Float32Array(MAX_QUADS * 4 * 3);
    this.normal = new Float32Array(MAX_QUADS * 4 * 3);
    this.uv = new Float32Array(MAX_QUADS * 4 * 2);
    this.cell = new Float32Array(MAX_QUADS * 4 * 2);
    this.edge = new Float32Array(MAX_QUADS * 4 * 2);
    const index = new Uint32Array(MAX_QUADS * 6);
    for (let i = 0; i < MAX_QUADS; i++) index.set([i * 4, i * 4 + 1, i * 4 + 2, i * 4, i * 4 + 2, i * 4 + 3], i * 6);
    const dyn = (array: Float32Array, size: number) => {
      const attribute = new THREE.BufferAttribute(array, size);
      attribute.setUsage(THREE.DynamicDrawUsage);
      return attribute;
    };
    this.geometry.setIndex(new THREE.BufferAttribute(index, 1));
    this.geometry.setAttribute('position', dyn(this.position, 3));
    this.geometry.setAttribute('normal', dyn(this.normal, 3));
    this.geometry.setAttribute('uv', dyn(this.uv, 2));
    this.geometry.setAttribute('aCell', dyn(this.cell, 2));
    this.geometry.setAttribute('aEdge', dyn(this.edge, 2));
  }

  /**
   * Altura a que a parede de um pixel opaco deve descer do lado do vizinho
   * (qx, qy): devolve o fundo da parede, ou `top` se não houver parede.
   */
  private bottomToward(grid: LayerGrid, cells: Float32Array, qx: number, qy: number, top: number, aBottom: number): number {
    if (qx < this.minX || qy < this.minY || qx >= this.maxX || qy >= this.maxY) return aBottom; // a borda do que se conhece do mapa
    if (grid.color[qy * TEX_W + qx] === 0) return aBottom;
    const o = ((qy >> 3) * GRID_W + (qx >> 3)) * CELL_FIELDS;
    if (cells[o + CELL_PRESENT] !== 1) return aBottom;
    const nBase = cells[o + CELL_BASE]!;
    const nBottom = nBase > 0 ? nBase : 0;
    if (nBottom > aBottom + 0.001) return aBottom;
    const nTop = cells[o + CELL_TOP]!;
    return Math.min(top, Math.max(aBottom, nTop));
  }

  build(grid: LayerGrid, cells: Float32Array): number {
    this.allocate();
    this.minX = grid.x0 * 8;
    this.minY = grid.y0 * 8;
    this.maxX = grid.x1 * 8;
    this.maxY = grid.y1 * 8;
    const { position, normal, uv, cell, edge } = this;
    const color = grid.color;
    let q = 0;

    const emit = (
      x0: number, z0: number, x1: number, z1: number, top: number, bottom: number,
      nx: number, nz: number, u0: number, v0: number, u1: number, v1: number, cx: number, cy: number,
    ) => {
      if (q >= MAX_QUADS) return;
      const p = q * 12;
      // base-início, base-fim, topo-fim, topo-início (anti-horário visto de fora)
      position.set([x0, bottom, z0, x1, bottom, z1, x1, top, z1, x0, top, z0], p);
      for (let k = 0; k < 4; k++) {
        normal.set([nx, 0, nz], p + k * 3);
        cell.set([cx, cy], q * 8 + k * 2);
        edge.set([top, bottom], q * 8 + k * 2);
      }
      uv.set([u0, v0, u1, v1, u1, v1, u0, v0], q * 8);
      q++;
    };

    for (let cy = grid.y0; cy < grid.y1; cy++) {
      for (let cx = grid.x0; cx < grid.x1; cx++) {
        const o = (cy * GRID_W + cx) * CELL_FIELDS;
        if (cells[o + CELL_PRESENT] !== 1) continue;
        const top = cells[o + CELL_TOP]!;
        const base = cells[o + CELL_BASE]!;
        const aBottom = base > 0 ? base : 0;
        if (top - aBottom < 0.01) continue;
        const px0 = cx * 8;
        const py0 = cy * 8;

        // faces sul (+z) e norte (-z): percorre cada linha de píxeis da célula
        for (let y = 0; y < 8; y++) {
          const py = py0 + y;
          for (const south of [true, false]) {
            const qy = south ? py + 1 : py - 1;
            let runStart = -1;
            let runBottom = 0;
            for (let x = 0; x <= 8; x++) {
              let bottom = top;
              if (x < 8 && color[py * TEX_W + px0 + x] !== 0) {
                bottom = this.bottomToward(grid, cells, px0 + x, qy, top, aBottom);
              }
              const has = top - bottom > 0.01;
              if (runStart >= 0 && (!has || bottom !== runBottom)) {
                const xa = px0 + runStart;
                const xb = px0 + x;
                const z = south ? py + 1 : py;
                if (south) emit(xa, z, xb, z, top, runBottom, 0, 1, xa + 0.01, py + 0.5, xb - 0.01, py + 0.5, cx, cy);
                else emit(xb, z, xa, z, top, runBottom, 0, -1, xb - 0.01, py + 0.5, xa + 0.01, py + 0.5, cx, cy);
                runStart = -1;
              }
              if (has && runStart < 0) {
                runStart = x;
                runBottom = bottom;
              }
            }
          }
        }
        // faces este (+x) e oeste (-x): percorre cada coluna
        for (let x = 0; x < 8; x++) {
          const px = px0 + x;
          for (const east of [true, false]) {
            const qx = east ? px + 1 : px - 1;
            let runStart = -1;
            let runBottom = 0;
            for (let y = 0; y <= 8; y++) {
              let bottom = top;
              if (y < 8 && color[(py0 + y) * TEX_W + px] !== 0) {
                bottom = this.bottomToward(grid, cells, qx, py0 + y, top, aBottom);
              }
              const has = top - bottom > 0.01;
              if (runStart >= 0 && (!has || bottom !== runBottom)) {
                const za = py0 + runStart;
                const zb = py0 + y;
                const xx = east ? px + 1 : px;
                if (east) emit(xx, zb, xx, za, top, runBottom, 1, 0, px + 0.5, zb - 0.01, px + 0.5, za + 0.01, cx, cy);
                else emit(xx, za, xx, zb, top, runBottom, -1, 0, px + 0.5, za + 0.01, px + 0.5, zb - 0.01, cx, cy);
                runStart = -1;
              }
              if (has && runStart < 0) {
                runStart = y;
                runBottom = bottom;
              }
            }
          }
        }
      }
    }

    this.quads = q;
    for (const name of ['position', 'normal', 'uv', 'aCell', 'aEdge']) {
      const attribute = this.geometry.getAttribute(name) as THREE.BufferAttribute;
      attribute.clearUpdateRanges();
      attribute.addUpdateRange(0, q * 4 * attribute.itemSize);
      attribute.needsUpdate = true;
    }
    this.geometry.setDrawRange(0, q * 6);
    return q;
  }

  dispose(): void {
    this.geometry.dispose();
  }
}
