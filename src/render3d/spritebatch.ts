/**
 * Sprites do mundo como planos verticais.
 *
 * Os sprites de um frame são agrupados (as peças empilhadas de uma mesma
 * personagem formam um grupo), desenhados para um atlas com um pixel de
 * margem — onde o shader traça o contorno — e descritos em atributos por
 * vértice. A orientação do plano é decidida no shader: virado para a câmara
 * na imagem, virado para o sol no mapa de sombras.
 */
import * as THREE from 'three';
import type { FrameDecoder } from '../ppu/frame';
import { LAYER_OBJ } from '../ppu/frame';
import { SCREEN_H, SCREEN_W } from '../ppu/snapshot';
import type { VideoSnapshot } from '../ppu/snapshot';
import { drawSprite } from '../ppu/sprites';
import type { Sprite } from '../ppu/sprites';
import type { SceneAnalysis } from '../scene/analysis';
import { groundHeightAt, isUiSprite } from '../scene/analysis';
import type { Figure } from '../scene/player';

export const ATLAS_SIZE = 512;
const MAX_GROUPS = 128;
const PAD = 1;

interface Group {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  members: Sprite[];
  opacity: number;
}

export interface SpriteGeometry {
  geometry: THREE.BufferGeometry;
  blobGeometry: THREE.BufferGeometry;
  atlas: THREE.DataTexture;
  count: number;
}

export class SpriteBatch {
  readonly geometry = new THREE.BufferGeometry();
  readonly blobGeometry = new THREE.BufferGeometry();
  readonly atlas: THREE.DataTexture;
  count = 0;
  /** As figuras do último frame: onde assentam e que tamanho têm. */
  readonly figures: Figure[] = [];

  private readonly pixels = new Uint32Array(ATLAS_SIZE * ATLAS_SIZE);
  private readonly foot = new Float32Array(MAX_GROUPS * 4 * 3);
  private readonly corner = new Float32Array(MAX_GROUPS * 4 * 2);
  private readonly size = new Float32Array(MAX_GROUPS * 4 * 2);
  private readonly rect = new Float32Array(MAX_GROUPS * 4 * 4);
  private readonly opacity = new Float32Array(MAX_GROUPS * 4);
  private readonly blobPos = new Float32Array(MAX_GROUPS * 4 * 3);
  private readonly blobUv = new Float32Array(MAX_GROUPS * 4 * 2);
  private readonly groups: Group[] = [];
  private readonly world: Sprite[] = [];

  constructor() {
    this.atlas = new THREE.DataTexture(new Uint8Array(this.pixels.buffer), ATLAS_SIZE, ATLAS_SIZE, THREE.RGBAFormat, THREE.UnsignedByteType);
    this.atlas.colorSpace = THREE.SRGBColorSpace;
    this.atlas.magFilter = THREE.NearestFilter;
    this.atlas.minFilter = THREE.NearestFilter;
    this.atlas.generateMipmaps = false;

    const index = new Uint16Array(MAX_GROUPS * 6);
    for (let i = 0; i < MAX_GROUPS; i++) {
      index.set([i * 4, i * 4 + 1, i * 4 + 2, i * 4, i * 4 + 2, i * 4 + 3], i * 6);
      // cantos: baixo-esquerda, baixo-direita, cima-direita, cima-esquerda
      this.corner.set([-0.5, 0, 0.5, 0, 0.5, 1, -0.5, 1], i * 8);
      this.blobUv.set([-1, -1, 1, -1, 1, 1, -1, 1], i * 8);
    }
    const dyn = (array: Float32Array, itemSize: number) => {
      const attribute = new THREE.BufferAttribute(array, itemSize);
      attribute.setUsage(THREE.DynamicDrawUsage);
      return attribute;
    };
    this.geometry.setIndex(new THREE.BufferAttribute(index, 1));
    this.geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(MAX_GROUPS * 4 * 3), 3));
    this.geometry.setAttribute('aFoot', dyn(this.foot, 3));
    this.geometry.setAttribute('aCorner', new THREE.BufferAttribute(this.corner, 2));
    this.geometry.setAttribute('aSize', dyn(this.size, 2));
    this.geometry.setAttribute('aRect', dyn(this.rect, 4));
    this.geometry.setAttribute('aOpacity', dyn(this.opacity, 1));
    this.blobGeometry.setIndex(new THREE.BufferAttribute(index.slice(), 1));
    this.blobGeometry.setAttribute('position', dyn(this.blobPos, 3));
    this.blobGeometry.setAttribute('aBlobUv', new THREE.BufferAttribute(this.blobUv, 2));
    this.geometry.setDrawRange(0, 0);
    this.blobGeometry.setDrawRange(0, 0);
  }

  /**
   * Reconstrói os planos a partir do frame. Devolve o número de grupos.
   * Sprites que pertencem a menus ficam de fora: esses vão para a camada 2D.
   */
  update(frame: FrameDecoder, analysis: SceneAnalysis, snapshot: VideoSnapshot): number {
    const world = this.world;
    world.length = 0;
    for (let i = 0; i < frame.spriteCount; i++) {
      const sp = frame.sprites[i]!;
      if (sp.x >= SCREEN_W || sp.y >= SCREEN_H) continue;
      if (isUiSprite(frame, analysis, sp)) continue;
      world.push(sp);
    }
    const groups = this.group(world, frame.regs.eva);
    const pixels = this.pixels;
    pixels.fill(0);
    const pal = frame.paletteFor(LAYER_OBJ);
    let shelfX = 0;
    let shelfY = 0;
    let shelfH = 0;
    let count = 0;
    this.figures.length = 0;

    for (const g of groups) {
      if (count >= MAX_GROUPS) break;
      const w = g.x1 - g.x0;
      const h = g.y1 - g.y0;
      const cellW = w + PAD * 2;
      const cellH = h + PAD * 2;
      if (shelfX + cellW > ATLAS_SIZE) {
        shelfX = 0;
        shelfY += shelfH;
        shelfH = 0;
      }
      if (shelfY + cellH > ATLAS_SIZE) break; // atlas cheio: os restantes ficam por desenhar
      // desenha de trás para a frente: o índice mais baixo da OAM fica por cima
      for (let m = g.members.length - 1; m >= 0; m--) {
        const sp = g.members[m]!;
        drawSprite(snapshot, sp, frame.regs.obj1D, pal, pixels, ATLAS_SIZE, ATLAS_SIZE, shelfX + PAD + sp.x - g.x0, shelfY + PAD + sp.y - g.y0);
      }

      // limites dos píxeis realmente opacos: é aí que a figura assenta no chão
      let tx0 = w;
      let ty0 = h;
      let tx1 = -1;
      let ty1 = -1;
      for (let y = 0; y < h; y++) {
        const row = (shelfY + PAD + y) * ATLAS_SIZE + shelfX + PAD;
        for (let x = 0; x < w; x++) {
          if (pixels[row + x] === 0) continue;
          if (x < tx0) tx0 = x;
          if (x > tx1) tx1 = x;
          if (y < ty0) ty0 = y;
          if (y > ty1) ty1 = y;
        }
      }
      if (tx1 >= 0) {
        const tw = tx1 - tx0 + 1;
        const th = ty1 - ty0 + 1;
        const footX = g.x0 + tx0 + tw / 2;
        const footZ = g.y0 + ty1 + 1;
        // o chão por baixo dos pés, um pouco para dentro da base da figura
        const ground = groundHeightAt(frame, analysis, footX, footZ - 2);
        this.figures.push({ x: footX, y: footZ, ground, w: tw, h: th });
        const v = count * 4;
        for (let k = 0; k < 4; k++) {
          this.foot.set([footX, ground, footZ], (v + k) * 3);
          this.size.set([tw + PAD * 2, th + PAD * 2], (v + k) * 2);
          this.rect.set([shelfX + tx0, shelfY + ty0, tw + PAD * 2, th + PAD * 2], (v + k) * 4);
          this.opacity[v + k] = g.opacity;
        }
        // sombra de contacto: uma elipse escura rente ao chão, à largura dos pés
        const rx = Math.min(12, Math.max(3.5, tw * 0.46));
        const rz = rx * 0.5;
        const by = ground + 0.12;
        const bz = footZ - 1.5;
        this.blobPos.set(
          [footX - rx, by, bz + rz, footX + rx, by, bz + rz, footX + rx, by, bz - rz, footX - rx, by, bz - rz],
          v * 3,
        );
        count++;
      }

      shelfX += cellW;
      shelfH = Math.max(shelfH, cellH);
    }

    this.count = count;
    this.atlas.needsUpdate = true;
    for (const name of ['aFoot', 'aSize', 'aRect', 'aOpacity']) {
      (this.geometry.getAttribute(name) as THREE.BufferAttribute).needsUpdate = true;
    }
    (this.blobGeometry.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
    this.geometry.setDrawRange(0, count * 6);
    this.blobGeometry.setDrawRange(0, count * 6);
    return count;
  }

  /**
   * Junta as peças que formam uma figura só: sprites que se tocam na
   * vertical e se sobrepõem na horizontal (cabeça em cima do corpo, por
   * exemplo). Sem isto, cada peça ficaria de pé a uma profundidade diferente.
   */
  private group(sprites: Sprite[], eva: number): Group[] {
    const n = sprites.length;
    const parent = new Int16Array(n);
    for (let i = 0; i < n; i++) parent[i] = i;
    const find = (i: number): number => {
      while (parent[i] !== i) {
        parent[i] = parent[parent[i]!]!;
        i = parent[i]!;
      }
      return i;
    };
    for (let i = 0; i < n; i++) {
      const a = sprites[i]!;
      for (let j = i + 1; j < n; j++) {
        const b = sprites[j]!;
        if (a.priority !== b.priority) continue;
        const overlapX = Math.min(a.x + a.bw, b.x + b.bw) - Math.max(a.x, b.x);
        if (overlapX < Math.min(a.bw, b.bw) * 0.5) continue;
        const gapY = Math.max(a.y, b.y) - Math.min(a.y + a.bh, b.y + b.bh);
        if (gapY > 1) continue;
        // sobrepostos quase por inteiro são figuras diferentes a cruzarem-se, não peças
        const overlapY = -gapY;
        if (overlapY > Math.min(a.bh, b.bh) * 0.6) continue;
        parent[find(i)] = find(j);
      }
    }
    const byRoot = new Map<number, Group>();
    const out = this.groups;
    out.length = 0;
    for (let i = 0; i < n; i++) {
      const sp = sprites[i]!;
      const root = find(i);
      let g = byRoot.get(root);
      if (!g) {
        g = { x0: sp.x, y0: sp.y, x1: sp.x + sp.bw, y1: sp.y + sp.bh, members: [], opacity: 1 };
        byRoot.set(root, g);
        out.push(g);
      }
      g.x0 = Math.min(g.x0, sp.x);
      g.y0 = Math.min(g.y0, sp.y);
      g.x1 = Math.max(g.x1, sp.x + sp.bw);
      g.y1 = Math.max(g.y1, sp.y + sp.bh);
      g.members.push(sp);
      if (sp.semiTransparent) g.opacity = Math.min(g.opacity, Math.max(0.25, eva / 16));
    }
    // os de trás primeiro: ajuda o teste de profundidade a rejeitar cedo
    out.sort((a, b) => a.y1 - b.y1);
    return out;
  }

  dispose(): void {
    this.geometry.dispose();
    this.blobGeometry.dispose();
    this.atlas.dispose();
  }
}
