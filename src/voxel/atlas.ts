/**
 * O atlas de um par de tilesets: todos os metatiles, pintados pela placa
 * gráfica a partir dos tiles e das paletas. Volta a pintar-se só quando algum
 * deles muda: é assim que a água animada, os fades e as cores da noite
 * aparecem na maqueta sem se mexer na geometria.
 */
import * as THREE from 'three';
import type { MetatileArt } from './art';
import { ATLAS_H, ATLAS_W } from './geometry';
import { ATLAS_FRAGMENT, FULLSCREEN_VERTEX } from './shaders';

/** BGR555 para RGBA de 8 bits. */
export function toRgba(colors: ArrayLike<number>, out: Uint8Array, count = 256, from = 0): void {
  for (let i = 0; i < count; i++) {
    const c = colors[from + i]!;
    const r = c & 31;
    const g = (c >> 5) & 31;
    const b = (c >> 10) & 31;
    out[i * 4] = (r << 3) | (r >> 2);
    out[i * 4 + 1] = (g << 3) | (g >> 2);
    out[i * 4 + 2] = (b << 3) | (b >> 2);
    out[i * 4 + 3] = 255;
  }
}

function integerTexture(data: Uint8Array | Uint16Array, w: number, h: number): THREE.DataTexture {
  const wide = data instanceof Uint16Array;
  const tex = new THREE.DataTexture(data as Uint8Array<ArrayBuffer>, w, h, THREE.RedIntegerFormat, wide ? THREE.UnsignedShortType : THREE.UnsignedByteType);
  tex.internalFormat = wide ? 'R16UI' : 'R8UI';
  tex.unpackAlignment = 1;
  tex.needsUpdate = true;
  return tex;
}

export class AtlasPainter {
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.Camera();
  private readonly material = new THREE.RawShaderMaterial({
    glslVersion: THREE.GLSL3,
    vertexShader: FULLSCREEN_VERTEX,
    fragmentShader: ATLAS_FRAGMENT,
    uniforms: { uEntries: { value: null }, uTiles: { value: null }, uGround: { value: null }, uGroundColors: { value: null }, uPalette: { value: null } },
    depthTest: false,
    depthWrite: false,
  });

  constructor(private readonly renderer: THREE.WebGLRenderer) {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3));
    const mesh = new THREE.Mesh(geometry, this.material);
    mesh.frustumCulled = false;
    this.scene.add(mesh);
  }

  paint(atlas: PairAtlas): void {
    const u = this.material.uniforms;
    u.uEntries!.value = atlas.entries;
    u.uTiles!.value = atlas.tiles;
    u.uGround!.value = atlas.ground;
    u.uGroundColors!.value = atlas.groundColors;
    u.uPalette!.value = atlas.palette;
    this.renderer.setRenderTarget(atlas.target);
    this.renderer.render(this.scene, this.camera);
  }
}

export class PairAtlas {
  readonly target: THREE.WebGLRenderTarget;
  readonly entries: THREE.DataTexture;
  readonly tiles: THREE.DataTexture;
  readonly ground: THREE.DataTexture;
  readonly groundColors: THREE.DataTexture;
  readonly palette: THREE.DataTexture;
  private readonly tileBytes: Uint8Array;
  private readonly paletteBytes = new Uint8Array(256 * 4);
  private readonly groundBytes = new Uint8Array(1024);
  private readonly frozen = new Uint8Array(1024);
  private readonly lastPalette = new Uint16Array(256);
  private dirty = true;

  constructor(
    readonly art: MetatileArt,
    romTiles: Uint8Array,
    /** Paletas do par tal como estão na ROM. */
    readonly romPalette: Uint16Array,
  ) {
    this.tileBytes = Uint8Array.from(romTiles);
    this.entries = integerTexture(art.table.entries, 512, 16);
    this.tiles = integerTexture(this.tileBytes, 256, 128);
    this.ground = integerTexture(this.groundBytes, 64, 16);
    this.groundColors = integerTexture(art.groundColors, 256, 1);
    this.palette = new THREE.DataTexture(this.paletteBytes, 256, 1, THREE.RGBAFormat);
    this.setPalette(romPalette, true);
    this.target = new THREE.WebGLRenderTarget(ATLAS_W, ATLAS_H, { depthBuffer: false, stencilBuffer: false });
    this.target.texture.minFilter = THREE.LinearFilter;
    this.target.texture.magFilter = THREE.LinearFilter;
    this.target.texture.generateMipmaps = false;
    this.refreshGround();
  }

  /** Volta aos tiles e às cores da ROM. */
  restore(): void {
    this.setTiles(this.art.romTiles, 1024);
    this.setPalette(this.romPalette);
  }

  /**
   * O que conta como chão cresce quando se junta outro mapa do mesmo par, mas
   * não nos metatiles que já fazem parte de um objeto: ficava com buracos.
   */
  refreshGround(): void {
    for (let id = 0; id < 1024; id++) {
      if (this.frozen[id]) continue;
      if (this.art.decided(id)) this.frozen[id] = 1;
      let bits = 0;
      for (let q = 0; q < 4; q++) if (this.art.isGround(id, q)) bits |= 1 << q;
      if (this.frozen[id] && this.art.isOpaque(id)) bits = 16;
      this.groundBytes[id] = bits;
    }
    this.ground.needsUpdate = true;
    this.groundColors.needsUpdate = true;
    this.dirty = true;
  }

  /** Copia os tiles da VRAM (ou só os primeiros `count`), se mudaram. */
  setTiles(vram: Uint8Array<ArrayBufferLike>, count: number): void {
    const size = count * 32;
    const mine = this.tileBytes;
    let i = 0;
    while (i < size && mine[i] === vram[i]) i++;
    if (i === size) return;
    mine.set(vram.subarray(i, size), i);
    this.tiles.needsUpdate = true;
    this.dirty = true;
  }

  setPalette(colors: ArrayLike<number>, force = false): void {
    let same = !force;
    for (let i = 0; i < 256 && same; i++) if (this.lastPalette[i] !== colors[i]) same = false;
    if (same) return;
    for (let i = 0; i < 256; i++) this.lastPalette[i] = colors[i]!;
    toRgba(colors, this.paletteBytes);
    this.palette.needsUpdate = true;
    this.dirty = true;
  }

  paintIfNeeded(painter: AtlasPainter): boolean {
    if (!this.dirty) return false;
    this.dirty = false;
    painter.paint(this);
    return true;
  }

  dispose(): void {
    this.target.dispose();
    for (const t of [this.entries, this.tiles, this.ground, this.groundColors, this.palette]) t.dispose();
  }
}

/**
 * As paletas de um par que não está carregado no jogo, com o mesmo efeito
 * (fade, noite, tempo) que se vê nas do par atual: em cada canal procura-se a
 * reta que leva as cores da ROM às que o jogo tem agora.
 */
export function carryFade(romCurrent: Uint16Array, live: ArrayLike<number>, count: number, rom: Uint16Array, out: Uint16Array): void {
  const { slope, offset } = fitFade(romCurrent, live, count);
  for (let i = 0; i < 256; i++) {
    let c = 0;
    for (let k = 0; k < 3; k++) {
      const v = ((rom[i]! >> (k * 5)) & 31) * slope[k]! + offset[k]!;
      c |= Math.max(0, Math.min(31, Math.round(v))) << (k * 5);
    }
    out[i] = c;
  }
}

/** A reta que, em cada canal, leva as cores da ROM às que o jogo tem agora. */
export function fitFade(romCurrent: Uint16Array, live: ArrayLike<number>, count: number): { slope: number[]; offset: number[] } {
  const slope = [1, 1, 1];
  const offset = [0, 0, 0];
  for (let k = 0; k < 3; k++) {
    let n = 0;
    let sx = 0;
    let sy = 0;
    let sxx = 0;
    let sxy = 0;
    for (let i = 0; i < count; i++) {
      if ((i & 15) === 0) continue;
      const x = (romCurrent[i]! >> (k * 5)) & 31;
      const y = (live[i]! >> (k * 5)) & 31;
      n++;
      sx += x;
      sy += y;
      sxx += x * x;
      sxy += x * y;
    }
    const d = n * sxx - sx * sx;
    if (d > 0) {
      slope[k] = (n * sxy - sx * sy) / d;
      offset[k] = (sy - slope[k]! * sx) / n;
    }
  }
  return { slope, offset };
}
