/** Mapas já transformados em malhas, prontos a pôr na cena. */
import * as THREE from 'three';
import { CELL } from './art';
import type { PairAtlas } from './atlas';
import { furnitureModel, topAt } from './furniture';
import type { FurnitureModel } from './furniture';
import { buildStamp, buildTerrain, WATER_DROP } from './geometry';
import type { MeshData } from './geometry';
import type { MapInfo } from './maps';
import type { PaddedRegion } from './region';
import { analyze, StampImage, SUB, WATER } from './shapes';
import type { Placement, Shapes, Stamp } from './shapes';
import { WATER_FRAGMENT, WORLD_DEPTH_FRAGMENT, WORLD_FRAGMENT, WORLD_VERTEX } from './shaders';

type Uniforms = Record<string, THREE.IUniform>;

/** Camadas de desenho: cada passagem mostra só as suas. */
export const LAYER_MAIN = 0;
export const LAYER_SHADOW = 1;
export const LAYER_MIRROR = 2;
export const LAYER_WATER = 3;

/** O que é comum a todos os mapas com o mesmo par de tilesets. */
export class Pair {
  readonly ground: THREE.RawShaderMaterial;
  readonly object: THREE.RawShaderMaterial;
  readonly mirror: THREE.RawShaderMaterial;
  readonly water: THREE.RawShaderMaterial;
  readonly groundDepth: THREE.RawShaderMaterial;
  readonly objectDepth: THREE.RawShaderMaterial;
  private readonly stamps = new Map<string, THREE.BufferGeometry>();

  constructor(readonly atlas: PairAtlas, shared: Uniforms) {
    const uniforms = { ...shared, uAtlas: { value: atlas.target.texture } };
    const make = (fragmentShader: string, defines: Record<string, string>, extra: Partial<THREE.ShaderMaterialParameters> = {}) =>
      new THREE.RawShaderMaterial({ glslVersion: THREE.GLSL3, uniforms, vertexShader: WORLD_VERTEX, fragmentShader, defines, ...extra });
    this.ground = make(WORLD_FRAGMENT, {}, { side: THREE.DoubleSide });
    this.object = make(WORLD_FRAGMENT, { INSTANCED: '' });
    // ao espelhar, as faces trocam de sentido
    this.mirror = make(WORLD_FRAGMENT, { INSTANCED: '', MIRROR: '' }, { side: THREE.BackSide });
    this.water = make(WATER_FRAGMENT, {}, { transparent: true });
    const depth = { side: THREE.DoubleSide, colorWrite: false, polygonOffset: true, polygonOffsetFactor: 2, polygonOffsetUnits: 3 };
    this.groundDepth = make(WORLD_DEPTH_FRAGMENT, {}, depth);
    this.objectDepth = make(WORLD_DEPTH_FRAGMENT, { INSTANCED: '' }, depth);
  }

  geometryOf(stamp: Stamp): THREE.BufferGeometry {
    const key = `${stamp.kind}|${stamp.key}`;
    let g = this.stamps.get(key);
    if (!g) this.stamps.set(key, (g = toGeometry(buildStamp(stamp, this.atlas.art, this.atlas.romPalette))));
    return g;
  }

  private readonly models = new Map<Stamp, FurnitureModel>();
  modelOf(stamp: Stamp): FurnitureModel {
    let m = this.models.get(stamp);
    if (!m) this.models.set(stamp, (m = furnitureModel(new StampImage(stamp, this.atlas.art), this.atlas.art, this.atlas.romPalette)));
    return m;
  }

  dispose(): void {
    for (const g of this.stamps.values()) g.dispose();
    for (const m of [this.ground, this.object, this.mirror, this.water, this.groundDepth, this.objectDepth]) m.dispose();
    this.atlas.dispose();
  }
}

function toGeometry(data: MeshData): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(data.position, 3));
  g.setAttribute('aUv', new THREE.BufferAttribute(data.uv, 2));
  g.setAttribute('aCell', new THREE.BufferAttribute(data.cell, 4));
  g.setAttribute('aNormal', new THREE.BufferAttribute(data.normal, 4, true));
  g.setIndex(new THREE.BufferAttribute(data.index.length < 65536 && data.position.length / 3 < 65536 ? Uint16Array.from(data.index) : data.index, 1));
  return g;
}

/** Retângulo do chão que interessa desenhar, em píxeis do mapa. */
export interface GroundRect {
  x0: number;
  z0: number;
  x1: number;
  z1: number;
}

/** Todas as cópias de um objeto num mapa. */
class Batch {
  private readonly all: Float32Array;
  private readonly near: Uint8Array;
  private readonly meshes: { geometry: THREE.InstancedBufferGeometry; attribute: THREE.InstancedBufferAttribute; mirror: boolean }[] = [];

  constructor(pair: Pair, stamp: Stamp, places: { x: number; y: number; z: number; water: boolean }[], group: THREE.Group) {
    this.all = new Float32Array(places.length * 4);
    this.near = new Uint8Array(places.length);
    places.forEach((p, i) => {
      this.all.set([p.x, p.y, p.z, ((p.x * 7 + p.z * 13) % 101) / 101], i * 4);
      this.near[i] = p.water ? 1 : 0;
    });
    const base = pair.geometryOf(stamp);
    const add = (material: THREE.Material, layer: number, mirror: boolean, size: number) => {
      const geometry = new THREE.InstancedBufferGeometry();
      geometry.index = base.index;
      for (const name of Object.keys(base.attributes)) geometry.setAttribute(name, base.attributes[name]!);
      const attribute = new THREE.InstancedBufferAttribute(new Float32Array(size * 4), 4);
      attribute.setUsage(THREE.DynamicDrawUsage);
      geometry.setAttribute('aPlace', attribute);
      geometry.instanceCount = 0;
      const mesh = new THREE.Mesh(geometry, material);
      mesh.frustumCulled = false;
      mesh.layers.set(layer);
      group.add(mesh);
      return { geometry, attribute, mirror };
    };
    const main = add(pair.object, LAYER_MAIN, false, places.length);
    this.meshes.push(main);
    // a sombra usa as mesmas cópias
    const shadow = new THREE.Mesh(main.geometry, pair.objectDepth);
    shadow.frustumCulled = false;
    shadow.layers.set(LAYER_SHADOW);
    group.add(shadow);
    const wet = places.filter((p) => p.water).length;
    if (wet) this.meshes.push(add(pair.mirror, LAYER_MIRROR, true, wet));
  }

  /** Fica só com as cópias dentro do retângulo. */
  cull(rect: GroundRect): number {
    let drawn = 0;
    for (const m of this.meshes) {
      const out = m.attribute.array as Float32Array;
      let n = 0;
      for (let i = 0; i < this.near.length; i++) {
        if (m.mirror && !this.near[i]) continue;
        const x = this.all[i * 4]!;
        const z = this.all[i * 4 + 2]!;
        if (x < rect.x0 || x > rect.x1 || z < rect.z0 || z > rect.z1) continue;
        out.set(this.all.subarray(i * 4, i * 4 + 4), n * 4);
        n++;
      }
      m.geometry.instanceCount = n;
      m.attribute.needsUpdate = true;
      drawn += n;
    }
    return drawn;
  }

  dispose(): void {
    // os atributos de forma são do par; daqui só vai o das posições
    for (const m of this.meshes) {
      m.geometry.deleteAttribute('position');
      m.geometry.dispose();
    }
  }
}

/** Uma parte de um mapa: o próprio mapa, ou a moldura à sua volta. */
class Section {
  readonly group = new THREE.Group();
  private readonly batches: Batch[] = [];
  private readonly geometries: THREE.BufferGeometry[] = [];

  constructor(pair: Pair, region: PaddedRegion, shapes: Shapes, only: (x: number, y: number) => boolean) {
    const terrain = buildTerrain(region, shapes, only);
    const add = (data: MeshData | null, material: THREE.Material, layer: number) => {
      if (!data) return null;
      const g = toGeometry(data);
      this.geometries.push(g);
      const mesh = new THREE.Mesh(g, material);
      mesh.frustumCulled = false;
      mesh.layers.set(layer);
      this.group.add(mesh);
      return g;
    };
    const ground = add(terrain.ground, pair.ground, LAYER_MAIN);
    if (ground) {
      const shadow = new THREE.Mesh(ground, pair.groundDepth);
      shadow.frustumCulled = false;
      shadow.layers.set(LAYER_SHADOW);
      this.group.add(shadow);
    }
    add(terrain.grass, pair.ground, LAYER_MAIN);
    add(terrain.water, pair.water, LAYER_WATER);

    const byStamp = new Map<Stamp, Placement[]>();
    for (const p of shapes.placements) {
      const i = p.y * region.w + p.x;
      if (!region.own[i] || !only(p.x + region.x0, p.y + region.y0)) continue;
      const list = byStamp.get(p.stamp);
      if (list) list.push(p);
      else byStamp.set(p.stamp, [p]);
    }
    for (const [stamp, list] of byStamp) {
      this.batches.push(
        new Batch(
          pair,
          stamp,
          list.map((p) => ({
            x: (p.x + region.x0) * CELL,
            y: baseHeight(region, shapes, p),
            z: (p.y + region.y0 + 1) * CELL,
            water: nearWater(region, shapes, p),
          })),
          this.group,
        ),
      );
    }
  }

  cull(rect: GroundRect): number {
    return this.batches.reduce((n, b) => n + b.cull(rect), 0);
  }

  dispose(): void {
    for (const b of this.batches) b.dispose();
    for (const g of this.geometries) g.dispose();
  }
}

/** Altura do chão onde assenta um objeto: a da célula mais baixa da sua base. */
function baseHeight(region: PaddedRegion, shapes: Shapes, p: Placement): number {
  let low = Infinity;
  const W = region.w * SUB;
  for (let x = p.x; x < p.x + p.stamp.w && x < region.w; x++) {
    low = Math.min(low, shapes.heights[(p.y * SUB + SUB - 1) * W + x * SUB + 1]!);
  }
  return Number.isFinite(low) ? low : 0;
}

function nearWater(region: PaddedRegion, shapes: Shapes, p: Placement): boolean {
  for (let y = p.y + 1; y <= p.y + 4 && y < region.h; y++) {
    for (let x = p.x; x < p.x + p.stamp.w && x < region.w; x++) if (shapes.kind[y * region.w + x] === WATER) return true;
  }
  return false;
}

export class BuiltMap {
  readonly shapes: Shapes;
  private readonly inside: Section;
  /** Só o mapa atual mostra a sua moldura: os vizinhos têm o próprio sítio dela ocupado. */
  private readonly border: Section;
  readonly group = new THREE.Group();
  usedAt = 0;

  constructor(
    readonly map: MapInfo,
    readonly cells: Uint16Array,
    readonly region: PaddedRegion,
    readonly pair: Pair,
    private readonly borderIds: number[],
  ) {
    this.shapes = analyze(region, pair.atlas.art);
    pair.atlas.refreshGround();
    const within = (x: number, y: number) => x >= 0 && y >= 0 && x < map.w && y < map.h;
    this.inside = new Section(pair, region, this.shapes, within);
    this.border = new Section(pair, region, this.shapes, (x, y) => !within(x, y));
    this.group.add(this.inside.group, this.border.group);
  }

  /** Põe o mapa na cena: `x`, `z` são o seu canto em relação ao foco da câmara. */
  place(x: number, y: number, z: number, current: boolean): void {
    this.group.position.set(x, y, z);
    this.border.group.visible = current;
  }

  cull(rect: GroundRect, current: boolean): number {
    const local = { x0: rect.x0, z0: rect.z0, x1: rect.x1, z1: rect.z1 };
    return this.inside.cull(local) + (current ? this.border.cull(local) : 0);
  }

  private borderMix: Map<number, number> | null = null;
  /** Cor média, em luz linear, do bloco que se repete fora do mapa. */
  averageBorder(palette: ArrayLike<number>, out: THREE.Color): void {
    if (!this.borderMix) {
      this.borderMix = new Map();
      for (const id of this.borderIds) {
        for (let i = 0; i < CELL * CELL; i++) {
          const c = this.pair.atlas.art.color(id, i);
          this.borderMix.set(c, (this.borderMix.get(c) ?? 0) + 1);
        }
      }
    }
    let r = 0;
    let g = 0;
    let b = 0;
    let n = 0;
    for (const [index, count] of this.borderMix) {
      const c = palette[index]!;
      r += (((c & 31) / 31) ** 2.2) * count;
      g += ((((c >> 5) & 31) / 31) ** 2.2) * count;
      b += ((((c >> 10) & 31) / 31) ** 2.2) * count;
      n += count;
    }
    if (n) out.setRGB(r / n, g / n, b / n);
  }

  private readonly fronts = new Map<Stamp, StampImage>();
  /**
   * Onde está a frente do que está desenhado numa célula: o plano z, a altura
   * do chão em que assenta e a do fundo da célula acima dele. É onde se abre
   * uma porta.
   */
  frontAt(cx: number, cy: number): { z: number; ground: number; y: number } {
    const { region, shapes } = this;
    const x = cx - region.x0;
    const y = cy - region.y0;
    for (const p of shapes.placements) {
      const { stamp } = p;
      const row = y - (p.y - stamp.h + 1);
      if (x < p.x || x >= p.x + stamp.w || row < 0 || row >= stamp.h || stamp.ids[row * stamp.w + x - p.x]! < 0) continue;
      let image = this.fronts.get(stamp);
      if (!image) this.fronts.set(stamp, (image = new StampImage(stamp, this.pair.atlas.art)));
      const empty = image.h - image.bottom;
      return { z: (p.y + region.y0 + 1) * CELL - empty, ground: baseHeight(region, shapes, p), y: (stamp.h - 1 - row) * CELL - empty };
    }
    const wall = shapes.walls.find((w) => w.x === x && y >= w.from && y < w.to);
    if (wall) return { z: (wall.to + region.y0) * CELL - shapes.inset, ground: 0, y: (wall.to - y - 1) * CELL };
    const z = (cy + 1) * CELL;
    return { z, ground: this.heightAt(cx * CELL + 8, z + 4) ?? 0, y: 0 };
  }

  /** Metatile de uma célula do mapa, ou -1 fora dele. */
  idAt(x: number, y: number): number {
    return x >= 0 && y >= 0 && x < this.map.w && y < this.map.h ? this.cells[y * this.map.w + x]! & 0x3ff : -1;
  }

  private furniture: Map<number, Placement> | null = null;

  /**
   * O tampo do móvel que está desenhado num ponto do mapa: a que altura, e
   * entre que linhas do chão. Serve para pousar nele o que o jogo lá pôs.
   */
  tableAt(px: number, pz: number): { height: number; back: number; front: number } | null {
    const { region, shapes } = this;
    if (!this.furniture) {
      this.furniture = new Map();
      for (const p of shapes.placements) {
        if (p.stamp.kind !== 'furniture') continue;
        for (let y = 0; y < p.stamp.h; y++) {
          for (let x = 0; x < p.stamp.w; x++) if (p.stamp.ids[y * p.stamp.w + x]! >= 0) this.furniture.set((p.y - p.stamp.h + 1 + y) * region.w + p.x + x, p);
        }
      }
    }
    const cx = Math.floor(px / CELL) - region.x0;
    const cy = Math.floor(pz / CELL) - region.y0;
    const p = cx >= 0 && cx < region.w ? this.furniture.get(cy * region.w + cx) : undefined;
    if (!p) return null;
    const x0 = (p.x + region.x0) * CELL;
    const y0 = (p.y + region.y0 + 1 - p.stamp.h) * CELL;
    const top = topAt(this.pair.modelOf(p.stamp), px - x0, pz - y0);
    return top && { height: top.height, back: top.back + y0, front: top.foot + y0 };
  }

  /** Altura do terreno (ou da água) num ponto do mapa, em píxeis; null fora dele. */
  heightAt(px: number, pz: number): number | null {
    const { region, shapes } = this;
    const sx = Math.floor((px / CELL - region.x0) * SUB);
    const sy = Math.floor((pz / CELL - region.y0) * SUB);
    if (sx < 0 || sy < 0 || sx >= region.w * SUB || sy >= region.h * SUB) return null;
    const i = Math.floor(sy / SUB) * region.w + Math.floor(sx / SUB);
    const v = shapes.heights[sy * region.w * SUB + sx]!;
    return shapes.kind[i] === WATER ? v - WATER_DROP : v;
  }

  isWater(px: number, pz: number): boolean {
    const { region, shapes } = this;
    const x = Math.floor(px / CELL) - region.x0;
    const y = Math.floor(pz / CELL) - region.y0;
    return x >= 0 && y >= 0 && x < region.w && y < region.h && shapes.kind[y * region.w + x] === WATER;
  }

  dispose(): void {
    this.inside.dispose();
    this.border.dispose();
    this.group.removeFromParent();
  }
}
