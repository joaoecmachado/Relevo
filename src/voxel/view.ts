/**
 * A vista em voxels: junta o estado do jogo (field.ts), os mapas construídos
 * (world.ts) e as personagens, e desenha tudo com sol, sombras, reflexos e
 * desfoque. Lê a memória do jogo e nunca escreve nela.
 */
import * as THREE from 'three';
import type { VideoSnapshot } from '../ppu/snapshot';
import type { Daylight, Effects } from '../settings';
import { CELL, MetatileArt } from './art';
import { AtlasPainter, carryFade, fitFade, PairAtlas, toRgba } from './atlas';
import type { Bus } from './bus';
import { CAVE, INDOOR, lightAt, modernLight } from './daylight';
import { OPENING, openingOf, readDoors } from './doors';
import type { DoorCell } from './doors';
import { readField, readPlace } from './field';
import type { FieldSprite, FieldState, Place } from './field';
import type { GameLayout } from './games';
import { WATER_DROP } from './geometry';
import { borderCell, connectionOrigin, isIndoor, liveCells, mapHeaderAddress, readMap, romCells } from './maps';
import type { MapInfo } from './maps';
import { noiseTexture, TRACKS } from './meadow';
import { MOUNT_SIZE, mountModel } from './mount';
import type { MountModel } from './mount';
import { buildRegion } from './region';
import { APRON_FRAGMENT, APRON_VERTEX, BLOB_FRAGMENT, BLOB_VERTEX, DOOR_FRAGMENT, DOOR_VERTEX, FIGURE_DEPTH_FRAGMENT, FIGURE_FRAGMENT, FIGURE_VERTEX, FULLSCREEN_VERTEX, MOUNT_FRAGMENT, MOUNT_VERTEX, PLAIN_DEPTH_FRAGMENT, POST_FRAGMENT, SKY_FRAGMENT } from './shaders';
import { decodePalettes, decodeTiles, MetatileTable } from './tileset';
import { BuiltMap, LAYER_MAIN, LAYER_MIRROR, LAYER_SHADOW, LAYER_WATER, Pair } from './world';

export type VoxelQuality = 'high' | 'medium' | 'low';

const QUALITY: Record<VoxelQuality, { ratio: number; maxWidth: number; samples: number; shadow: number; taps: number; reflect: boolean; detail: number }> = {
  high: { ratio: 2.5, maxWidth: 2560, samples: 4, shadow: 2048, taps: 16, reflect: true, detail: 1 },
  medium: { ratio: 2, maxWidth: 1700, samples: 4, shadow: 1024, taps: 8, reflect: true, detail: 1 },
  low: { ratio: 1.25, maxWidth: 1100, samples: 0, shadow: 1024, taps: 0, reflect: false, detail: 0 },
};

const FOV = 28;
const NEAR = 40;
const FAR = 2600;
/** Células de moldura à volta do mapa atual. */
const MARGIN = 20;
const MAX_FIGURES = 256;
const MAX_MAPS = 7;

const rad = THREE.MathUtils.degToRad;

export class VoxelView {
  private readonly renderer: THREE.WebGLRenderer;
  private readonly painter: AtlasPainter;
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.PerspectiveCamera(FOV, 1.5, NEAR, FAR);
  private readonly light = new THREE.OrthographicCamera(-1, 1, 1, -1, 1, 1600);
  private readonly shared: Record<string, THREE.IUniform>;
  private shadowTarget: THREE.WebGLRenderTarget;
  private sceneTarget: THREE.WebGLRenderTarget;
  private readonly screen = { scene: new THREE.Scene(), camera: new THREE.Camera(), mesh: null as unknown as THREE.Mesh };
  private readonly sky: THREE.RawShaderMaterial;
  private readonly post: THREE.RawShaderMaterial;

  private readonly spriteBytes = new Uint8Array(0x8000);
  private readonly spriteTex: THREE.DataTexture;
  private readonly spritePalette = new Uint8Array(256 * 4);
  private readonly spritePaletteTex: THREE.DataTexture;
  private readonly figures: { geometry: THREE.InstancedBufferGeometry; pos: THREE.InstancedBufferAttribute; rect: THREE.InstancedBufferAttribute; tile: THREE.InstancedBufferAttribute; front: THREE.InstancedBufferAttribute };
  private readonly mirrored: VoxelView['figures'];
  private readonly apron: THREE.Mesh;
  private readonly apronColor = new THREE.Color();

  private bus: Bus | null = null;
  private game: GameLayout | null = null;
  private readonly pairs = new Map<string, Pair>();
  private readonly maps = new Map<string, BuiltMap>();
  private current: BuiltMap | null = null;
  private placed: { built: BuiltMap; x: number; z: number }[] = [];
  private neighbours: { map: MapInfo; x: number; z: number }[] = [];
  private live = new Uint16Array(0);
  private readonly fadedPalette = new Uint16Array(256);

  private quality: VoxelQuality = 'high';
  private fx: Effects = { shadows: true, ao: true, reflections: true, wind: true, fog: true, dof: true, modern: true };
  private css = { w: 480, h: 320, dpr: 1 };
  private daylight: Daylight = 'day';
  private tilt = 42;
  private zoom = 1;
  /** Desvio dado com o dedo ou o rato; volta a zero sozinho. */
  private nudge = { tilt: 0, zoom: 1 };
  private readonly focus = { x: 0, y: 0, z: 0, ready: false };
  private culledAt = { x: NaN, z: NaN, tilt: NaN, zoom: NaN, count: -1 };
  private instances = 0;
  private buildMs = 0;
  private clock = 0;
  private lastRender = 0;
  private lastUpdate = 0;
  private gloom = 0;

  static create(canvas: HTMLCanvasElement): VoxelView | null {
    try {
      const context = canvas.getContext('webgl2', { antialias: false, alpha: false, depth: false, stencil: false, powerPreference: 'high-performance' });
      return context ? new VoxelView(canvas, context) : null;
    } catch (error) {
      console.error('vista em voxels indisponível', error);
      return null;
    }
  }

  private constructor(canvas: HTMLCanvasElement, context: WebGL2RenderingContext) {
    this.renderer = new THREE.WebGLRenderer({ canvas, context });
    this.renderer.autoClear = false;
    this.renderer.info.autoReset = false;
    this.renderer.setPixelRatio(1);
    this.painter = new AtlasPainter(this.renderer);
    this.shadowTarget = makeShadowTarget(QUALITY.high.shadow);
    this.sceneTarget = makeSceneTarget(480, 320, 4);
    this.shared = {
      uSunDir: { value: new THREE.Vector3(0, 1, 0) },
      uSunColor: { value: new THREE.Color() },
      uSkyColor: { value: new THREE.Color() },
      uBounceColor: { value: new THREE.Color() },
      uFogColor: { value: new THREE.Color() },
      uZenith: { value: new THREE.Color() },
      uLamp: { value: new THREE.Color() },
      uFogRange: { value: new THREE.Vector2(520, 1300) },
      uShadowMap: { value: this.shadowTarget.depthTexture },
      uShadowMatrix: { value: new THREE.Matrix4() },
      uShadowOn: { value: 1 },
      uShadowTexel: { value: 1 / QUALITY.high.shadow },
      uTime: { value: 0 },
      uWind: { value: 1 },
      uRise: { value: 1.2 },
      uWaterDrop: { value: WATER_DROP },
      uPeek: { value: new THREE.Vector3() },
      uReflect: { value: 1 },
      uGloom: { value: 0 },
      uModern: { value: 1 },
      uDetail: { value: 1 },
      uOrigin: { value: new THREE.Vector2() },
      uFadeMul: { value: new THREE.Vector3(1, 1, 1) },
      uFadeAdd: { value: new THREE.Vector3() },
      uTracks: { value: Array.from({ length: TRACKS }, () => new THREE.Vector4()) },
      uNoise: { value: makeNoise() },
    };

    this.spriteTex = new THREE.DataTexture(this.spriteBytes, 256, 128, THREE.RedIntegerFormat, THREE.UnsignedByteType);
    this.spriteTex.internalFormat = 'R8UI';
    this.spriteTex.unpackAlignment = 1;
    this.spritePaletteTex = new THREE.DataTexture(this.spritePalette, 256, 1, THREE.RGBAFormat);
    this.figures = this.makeFigures();
    this.mirrored = this.makeFigures();
    this.addFigureMeshes();
    this.addDoor();
    this.addMount();

    const triangle = new THREE.BufferGeometry();
    triangle.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3));
    const flat = { glslVersion: THREE.GLSL3, vertexShader: FULLSCREEN_VERTEX, depthTest: false, depthWrite: false } as const;
    this.sky = new THREE.RawShaderMaterial({ ...flat, fragmentShader: SKY_FRAGMENT, uniforms: { uInverse: { value: new THREE.Matrix4() }, uTurn: { value: 0 }, ...pick(this.shared, ['uFogColor', 'uZenith', 'uSunColor', 'uSkyColor', 'uFadeMul', 'uFadeAdd', 'uModern']) } });
    this.post = new THREE.RawShaderMaterial({
      ...flat,
      fragmentShader: POST_FRAGMENT,
      uniforms: {
        uScene: { value: this.sceneTarget.texture },
        uDepth: { value: this.sceneTarget.depthTexture },
        uTexel: { value: new THREE.Vector2(1 / 480, 1 / 320) },
        uClip: { value: new THREE.Vector2(NEAR, FAR) },
        uFocus: { value: new THREE.Vector3(300, 40, 200) },
        uBand: { value: new THREE.Vector4(0, 0, 40, 220) },
        uRay: { value: new THREE.Vector3() },
        uModern: this.shared.uModern!,
        uMaxBlur: { value: 0 },
        uTaps: { value: 16 },
        uVignette: { value: 0.2 },
      },
    });
    // chão para lá do que está construído, da cor média da moldura do mapa
    const plane = new THREE.BufferGeometry();
    plane.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-6000, 0, -6000, -6000, 0, 6000, 6000, 0, 6000, 6000, 0, -6000]), 3));
    plane.setIndex([0, 1, 2, 0, 2, 3]);
    this.apron = new THREE.Mesh(plane, new THREE.RawShaderMaterial({ glslVersion: THREE.GLSL3, vertexShader: APRON_VERTEX, fragmentShader: APRON_FRAGMENT, uniforms: { ...this.shared, uColor: { value: this.apronColor } } }));
    this.apron.frustumCulled = false;
    this.scene.add(this.apron);

    this.screen.mesh = new THREE.Mesh(triangle, this.sky);
    this.screen.mesh.frustumCulled = false;
    this.screen.scene.add(this.screen.mesh);
  }

  private makeFigures(): VoxelView['figures'] {
    const geometry = new THREE.InstancedBufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array([0, 0, 0, 0, 1, 0, 1, 1, 0, 1, 0, 0]), 3));
    geometry.setIndex([0, 1, 2, 0, 2, 3]);
    const make = (size = 4) => new THREE.InstancedBufferAttribute(new Float32Array(MAX_FIGURES * size), size).setUsage(THREE.DynamicDrawUsage) as THREE.InstancedBufferAttribute;
    const pos = make();
    const rect = make();
    const tile = make();
    const front = make(2);
    geometry.setAttribute('aPos', pos);
    geometry.setAttribute('aRect', rect);
    geometry.setAttribute('aTile', tile);
    geometry.setAttribute('aFront', front);
    geometry.instanceCount = 0;
    return { geometry, pos, rect, tile, front };
  }

  private addFigureMeshes(): void {
    const uniforms = { ...this.shared, ...this.opening, uSprites: { value: this.spriteTex }, uPalette: { value: this.spritePaletteTex }, uMapping1d: { value: 1 } };
    const add = (geometry: THREE.BufferGeometry, layer: number, vertexShader: string, fragmentShader: string, defines: Record<string, string>, extra: Partial<THREE.ShaderMaterialParameters>, order = 0) => {
      const material = new THREE.RawShaderMaterial({ glslVersion: THREE.GLSL3, uniforms, vertexShader, fragmentShader, defines, side: THREE.DoubleSide, ...extra });
      const mesh = new THREE.Mesh(geometry, material);
      mesh.frustumCulled = false;
      mesh.layers.set(layer);
      mesh.renderOrder = order;
      this.scene.add(mesh);
    };
    add(this.figures.geometry, LAYER_MAIN, BLOB_VERTEX, BLOB_FRAGMENT, {}, { transparent: true, depthWrite: false }, 5);
    add(this.figures.geometry, LAYER_MAIN, FIGURE_VERTEX, FIGURE_FRAGMENT, {}, {}, 6);
    add(this.mirrored.geometry, LAYER_MIRROR, FIGURE_VERTEX, FIGURE_FRAGMENT, { MIRROR: '' }, {});
    add(this.figures.geometry, LAYER_SHADOW, FIGURE_VERTEX, FIGURE_DEPTH_FRAGMENT, { SHADOW: '' }, { colorWrite: false });
  }

  // ------------------------------------------------------------- portas

  private readonly openingBytes = new Uint8Array(OPENING * OPENING);
  private readonly opening = { uOpening: { value: new THREE.DataTexture(this.openingBytes, OPENING, OPENING, THREE.RedFormat) }, uDoor: { value: new THREE.Vector2() } };
  private doorMesh!: THREE.Mesh<THREE.InstancedBufferGeometry, THREE.RawShaderMaterial>;
  /** A porta que está a abrir ou aberta: célula do canto inferior esquerdo, largura, e onde fica a fachada. */
  private door: { key: string; x: number; y: number; w: number; front: { z: number; ground: number; y: number }; cells: DoorCell[] } | null = null;

  private addDoor(): void {
    const { geometry } = this.makeFigures();
    const uniforms = { ...this.shared, ...this.opening, uSprites: { value: null }, uPalette: { value: null }, uMapping1d: { value: 1 } };
    this.doorMesh = new THREE.Mesh(geometry, new THREE.RawShaderMaterial({ glslVersion: THREE.GLSL3, uniforms, vertexShader: DOOR_VERTEX, fragmentShader: DOOR_FRAGMENT, side: THREE.DoubleSide }));
    this.doorMesh.frustumCulled = false;
    this.doorMesh.visible = false;
    this.doorMesh.layers.set(LAYER_MAIN);
    this.scene.add(this.doorMesh);
  }

  /** Procura uma porta em movimento e, se mudou, refaz o vão. */
  private followDoor(snapshot: VideoSnapshot, field: FieldState): void {
    const { bus, game, current } = this;
    const { art } = current!.pair.atlas;
    const entriesOf = (x: number, y: number) => {
      const id = current!.idAt(x, y);
      return id < 0 ? null : art.table.entries.subarray(id * 8, id * 8 + 8);
    };
    const all = readDoors(snapshot, bus!, game!, field.playerX, field.playerY, entriesOf);
    if (!all.length) {
      this.door = null;
      this.doorMesh.visible = false;
      return;
    }
    // a mais perto do jogador, e as células pegadas a ela
    const far = (c: DoorCell) => Math.hypot(c.x - field.playerX, c.y - field.playerY);
    const first = all.reduce((a, b) => (far(b) < far(a) ? b : a));
    const cells = all.filter((c) => Math.abs(c.x - first.x) <= 1 && Math.abs(c.y - first.y) <= 2);
    const x = Math.min(...cells.map((c) => c.x));
    const y = Math.max(...cells.map((c) => c.y));
    // os tiles de trabalho são os últimos 16
    let sum = 0;
    for (let i = (1024 - 16) * 32; i < 0x8000; i++) sum = (Math.imul(sum, 31) + snapshot.vram[i]!) | 0;
    const key = `${current!.map.key}/${x}/${y}/${cells.map((c) => c.entries.join()).join('/')}/${sum}`;
    if (this.door?.key !== key) {
      const { romPalette } = current!.pair.atlas;
      const shown = (cell: DoorCell, i: number): number => {
        const q = ((i >> 7) & 1) * 2 + ((i >> 3) & 1);
        for (let layer = 2; layer >= 0; layer--) {
          const entry = cell.entries[layer * 4 + q]!;
          const px = entry & 0x400 ? 7 - (i & 7) : i & 7;
          const py = entry & 0x800 ? 7 - ((i >> 4) & 7) : (i >> 4) & 7;
          const c = (snapshot.vram[(entry & 0x3ff) * 32 + py * 4 + (px >> 1)]! >> ((px & 1) * 4)) & 15;
          if (c) return romPalette[((entry >> 12) << 4) | c]!;
        }
        return -1;
      };
      this.openingBytes.set(openingOf(cells, x, y, shown, (cell, i) => romPalette[art.color(current!.idAt(cell.x, cell.y), i)]!));
      this.opening.uOpening.value.needsUpdate = true;
      const w = Math.max(...cells.map((c) => c.x)) - x + 1;
      this.door = { key, x, y, w, front: current!.frontAt(x, y), cells };
    }
    this.placeDoor();
  }

  private placeDoor(): void {
    const { door, focus, doorMesh } = this;
    if (!door) return;
    const { atlas } = this.current!.pair;
    const left = door.x * CELL - focus.x;
    const bottom = door.front.ground + door.front.y - focus.y;
    this.opening.uDoor.value.set(left, bottom);
    doorMesh.material.uniforms.uSprites!.value = atlas.tiles;
    doorMesh.material.uniforms.uPalette!.value = atlas.palette;
    const pos = doorMesh.geometry.getAttribute('aPos') as THREE.InstancedBufferAttribute;
    const tile = doorMesh.geometry.getAttribute('aTile') as THREE.InstancedBufferAttribute;
    let n = 0;
    for (const cell of door.cells) {
      cell.entries.forEach((entry, k) => {
        if (n >= MAX_FIGURES) return;
        const q = k & 3;
        pos.setXYZW(n, left + (cell.x - door.x) * CELL + (q & 1) * 8, bottom + (door.y - cell.y) * CELL + (q < 2 ? 8 : 0), door.front.z - focus.z, k >> 2);
        tile.setXYZW(n, entry & 0x3ff, entry >> 12, (entry >> 10) & 3, 0);
        n++;
      });
    }
    pos.needsUpdate = tile.needsUpdate = true;
    doorMesh.geometry.instanceCount = n;
    doorMesh.visible = true;
  }

  /** Quem está no vão de uma porta aberta vê-se só através dele. */
  private inDoorway(x: number, z: number): [number, number] | undefined {
    const { door } = this;
    if (!door || Math.abs(x - (door.x + door.w / 2) * CELL) > (door.w * CELL) / 2 + 2) return undefined;
    const deep = door.front.z - z;
    return deep > -0.5 && deep < 28 ? [door.front.z + 0.6, 1] : undefined;
  }

  // ------------------------------------------------------------ montada

  private readonly mounts = new Map<number, { model: MountModel; geometry: THREE.BufferGeometry } | null>();
  private readonly mountUniforms = { uPlace: { value: new THREE.Vector3() }, uSprite: { value: new THREE.Vector3() } };
  private readonly mountMeshes: THREE.Mesh[] = [];

  private addMount(): void {
    const uniforms = { ...this.shared, ...this.mountUniforms, uSprites: { value: this.spriteTex }, uPalette: { value: this.spritePaletteTex }, uMapping1d: { value: 1 } };
    const add = (layer: number, fragmentShader: string, extra: Partial<THREE.ShaderMaterialParameters>) => {
      const mesh = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.RawShaderMaterial({ glslVersion: THREE.GLSL3, uniforms, vertexShader: MOUNT_VERTEX, fragmentShader, side: THREE.DoubleSide, ...extra }));
      mesh.frustumCulled = false;
      mesh.visible = false;
      mesh.layers.set(layer);
      this.scene.add(mesh);
      this.mountMeshes.push(mesh);
    };
    add(LAYER_MAIN, MOUNT_FRAGMENT, {});
    add(LAYER_SHADOW, PLAIN_DEPTH_FRAGMENT, { colorWrite: false });
  }

  /** Há um píxel neste ponto de um sprite, já com as inversões? */
  private spriteHas(s: FieldSprite, x: number, y: number): boolean {
    return (s.parts ?? [{ x: 0, y: 0, w: s.w, h: s.h, tile: s.tile }]).some((p) => {
      let px = x - p.x;
      let py = y - p.y;
      if (px < 0 || py < 0 || px >= p.w || py >= p.h) return false;
      if (s.flipX) px = p.w - 1 - px;
      if (s.flipY) py = p.h - 1 - py;
      const tile = (p.tile + (py >> 3) * (p.w >> 3) + (px >> 3)) & 1023;
      return ((this.spriteBytes[tile * 32 + (py & 7) * 4 + ((px & 7) >> 1)]! >> ((px & 1) * 4)) & 15) !== 0;
    });
  }

  /**
   * O sprite em que a personagem vai montada: não é dela nem de ninguém, tem
   * 32x32, e está exatamente 8 píxeis abaixo de quem leva, ou em cima de água
   * ali ao lado, enquanto se salta para ele.
   */
  private findMount(field: FieldState): { s: FieldSprite; model: MountModel } | null {
    const player = field.sprites.find((s) => s.player);
    if (!player) return null;
    for (const s of field.sprites) {
      if (s.object || s.parts || s.blend || s.w !== MOUNT_SIZE || s.h !== MOUNT_SIZE) continue;
      const dx = player.x + player.w / 2 - s.x - 16;
      const dy = player.y + player.h + 8 - s.y - s.h;
      if (s.order <= player.order) continue;
      if (Math.max(Math.abs(dx), Math.abs(dy)) > 1 && !(Math.abs(dx) + Math.abs(dy) <= 20 && this.isWater(s.x + 16, s.y + 16))) continue;
      let key = (s.flipX ? 1 : 0) | (s.flipY ? 2 : 0);
      for (let i = s.tile * 32; i < (s.tile + 16) * 32; i++) key = (Math.imul(key, 16777619) ^ this.spriteBytes[i & 0x7fff]!) | 0;
      let known = this.mounts.get(key);
      if (known === undefined) {
        if (this.mounts.size > 24) this.forgetMounts();
        const model = mountModel((x, y) => this.spriteHas(s, x, y));
        known = model && { model, geometry: toMountGeometry(model) };
        this.mounts.set(key, known);
      }
      if (!known) continue;
      for (const mesh of this.mountMeshes) mesh.geometry = known.geometry;
      this.mountUniforms.uSprite.value.set(s.tile, s.palette, (s.flipX ? 1 : 0) | (s.flipY ? 2 : 0));
      return { s, model: known.model };
    }
    return null;
  }

  private forgetMounts(): void {
    for (const m of this.mounts.values()) m?.geometry.dispose();
    this.mounts.clear();
  }

  // ------------------------------------------------------ configuração

  /** Liga a vista a um jogo que se saiba ler; null desliga-a e liberta tudo. */
  setGame(bus: Bus | null, game: GameLayout | null): void {
    for (const m of this.maps.values()) m.dispose();
    for (const p of this.pairs.values()) p.dispose();
    this.maps.clear();
    this.pairs.clear();
    this.current = null;
    this.placed = [];
    this.neighbours = [];
    this.focus.ready = false;
    this.culledAt.count = -1;
    this.door = null;
    this.forgetMounts();
    for (const mesh of [this.doorMesh, ...this.mountMeshes]) mesh.visible = false;
    this.bus = bus;
    this.game = game;
  }

  resize(cssWidth: number, cssHeight: number, dpr: number): void {
    this.css = { w: Math.max(16, Math.round(cssWidth)), h: Math.max(16, Math.round(cssHeight)), dpr };
    const preset = QUALITY[this.quality];
    let ratio = Math.min(dpr, preset.ratio);
    if (this.css.w * ratio > preset.maxWidth) ratio = preset.maxWidth / this.css.w;
    const w = Math.round(this.css.w * ratio);
    const h = Math.round(this.css.h * ratio);
    this.renderer.setSize(w, h, false);
    if (this.sceneTarget.width !== w || this.sceneTarget.height !== h || this.sceneTarget.samples !== preset.samples) {
      this.sceneTarget.depthTexture?.dispose();
      this.sceneTarget.dispose();
      this.sceneTarget = makeSceneTarget(w, h, preset.samples);
      this.post.uniforms.uScene!.value = this.sceneTarget.texture;
      this.post.uniforms.uDepth!.value = this.sceneTarget.depthTexture;
    }
    (this.post.uniforms.uTexel!.value as THREE.Vector2).set(1 / w, 1 / h);
    this.camera.aspect = w / h;
    this.culledAt.count = -1;
  }

  setQuality(quality: VoxelQuality): void {
    this.quality = quality;
    const { shadow } = QUALITY[quality];
    if (this.shadowTarget.width !== shadow) {
      this.shadowTarget.depthTexture?.dispose();
      this.shadowTarget.dispose();
      this.shadowTarget = makeShadowTarget(shadow);
      this.shared.uShadowMap!.value = this.shadowTarget.depthTexture;
      this.shared.uShadowTexel!.value = 1 / shadow;
    }
    this.resize(this.css.w, this.css.h, this.css.dpr);
    this.setEffects(this.fx);
  }

  setEffects(fx: Effects): void {
    this.fx = fx;
    const preset = QUALITY[this.quality];
    this.shared.uShadowOn!.value = fx.shadows ? 1 : 0;
    this.shared.uWind!.value = fx.wind ? 1 : 0;
    this.shared.uReflect!.value = fx.reflections && preset.reflect ? 1 : 0;
    this.shared.uModern!.value = fx.modern ? 1 : 0;
    this.shared.uDetail!.value = preset.detail;
    this.post.uniforms.uTaps!.value = fx.dof ? preset.taps : 0;
  }

  setLight(light: Daylight): void {
    this.daylight = light;
  }

  /** `tilt`: graus acima do chão; `zoom`: 1 = a escala do ecrã original. */
  setCamera(tilt: number, zoom: number): void {
    this.tilt = tilt;
    this.zoom = zoom;
    this.culledAt.count = -1;
  }
  orbit(delta: number): void {
    this.nudge.tilt = THREE.MathUtils.clamp(this.tilt + this.nudge.tilt + delta, 10, 80) - this.tilt;
  }
  zoomBy(factor: number): void {
    this.nudge.zoom = THREE.MathUtils.clamp(this.zoom * this.nudge.zoom * factor, 0.5, 2.5) / this.zoom;
  }
  resetCamera(): void {
    this.nudge = { tilt: 0, zoom: 1 };
  }

  // ---------------------------------------------------------- por frame

  /**
   * Lê o frame. Devolve o estado do mundo, ou o motivo por que este ecrã não
   * é para mostrar em voxels.
   */
  update(snapshot: VideoSnapshot): FieldState | string {
    const { bus, game } = this;
    if (!bus || !game) return 'game';
    const field = readField(bus, game);
    if (typeof field === 'string') return field;
    const key = `${field.mapGroup}.${field.mapNum}`;
    if (!this.selectMap(bus, game, field, key)) return 'map';
    this.refreshColours(snapshot);
    this.placeCamera(field);
    this.followDoor(snapshot, field);
    this.fillFigures(field);
    this.followPeople(field);
    this.gloom = field.darkness;
    return field;
  }

  /** As células do mapa que está a ser carregado, tal como estavam no frame anterior. */
  private arriving: { key: string; cells: Uint16Array } | null = null;

  /**
   * Com o ecrã tapado, adianta o que aí vem: o mapa que o jogo está a carregar
   * e os vizinhos dele, um por frame. Assim a imagem volta já em voxels.
   */
  prepare(): void {
    const { bus, game } = this;
    const place = bus && game && readPlace(bus, game);
    if (!place) return;
    const key = `${place.mapGroup}.${place.mapNum}`;
    // o número do mapa e o cabeçalho não mudam no mesmo instante
    if (bus.u32(mapHeaderAddress(bus, game, place.mapGroup, place.mapNum)) !== place.layout) return;
    if (this.current?.map.key !== key || this.current.map.layout !== place.layout) {
      const map = readMap(bus, game, place.header, key);
      const cells = map && new Uint16Array(map.w * map.h);
      if (!cells || !liveCells(bus, game, map, cells)) return;
      // a grelha pode estar a meio: espera-se que fique igual dois frames seguidos
      const ready = this.arriving?.key === key && same(this.arriving.cells, cells);
      this.arriving = { key, cells };
      if (!ready) return;
    }
    this.selectMap(bus, game, place, key);
  }

  /** Enche a vista de uma só cor (BGR555), enquanto o jogo também só mostra essa. */
  renderFlat(color: number): void {
    const { renderer } = this;
    renderer.setRenderTarget(null);
    renderer.setClearColor(new THREE.Color().setRGB((color & 31) / 31, ((color >> 5) & 31) / 31, ((color >> 10) & 31) / 31, THREE.SRGBColorSpace));
    renderer.clear();
    renderer.setClearColor(0x000000);
  }

  private pairOf(bus: Bus, game: GameLayout, map: MapInfo): Pair {
    const key = `${map.primary.address}:${map.secondary.address}`;
    let pair = this.pairs.get(key);
    if (!pair) {
      const tiles = decodeTiles(bus, game, map.primary, map.secondary);
      const palette = decodePalettes(bus, game, map.primary, map.secondary);
      const art = new MetatileArt(new MetatileTable(bus, game, map.primary, map.secondary), tiles, palette);
      pair = new Pair(new PairAtlas(art, tiles, palette), this.shared);
      this.pairs.set(key, pair);
    }
    return pair;
  }

  private build(bus: Bus, game: GameLayout, map: MapInfo, cells: Uint16Array): BuiltMap {
    const t0 = performance.now();
    const old = this.maps.get(map.key);
    const built = new BuiltMap(map, cells, buildRegion(bus, game, map, cells, MARGIN), this.pairOf(bus, game, map), this.borderOf(bus, game, map));
    old?.dispose();
    this.maps.set(map.key, built);
    this.buildMs = performance.now() - t0;
    this.culledAt.count = -1;
    return built;
  }

  private borderOf(bus: Bus, game: GameLayout, map: MapInfo): number[] {
    const ids: number[] = [];
    for (let y = 0; y < map.border.h; y++) for (let x = 0; x < map.border.w; x++) ids.push(borderCell(bus, game, map, x, y) & 0x3ff);
    return ids;
  }

  private selectMap(bus: Bus, game: GameLayout, field: Pick<Place, 'header' | 'layout'>, key: string): boolean {
    let built = this.current;
    if (!built || built.map.key !== key || built.map.layout !== field.layout) {
      const map = readMap(bus, game, field.header, key);
      if (!map) return false;
      const cells = new Uint16Array(map.w * map.h);
      if (!liveCells(bus, game, map, cells)) return false;
      const known = this.maps.get(key);
      built = known && known.map.layout === map.layout && same(known.cells, cells) ? known : this.build(bus, game, map, cells);
      this.live = new Uint16Array(cells.length);
      this.setCurrent(bus, game, built);
    } else {
      // o jogo troca células enquanto se joga: árvores cortadas, pedras, portas
      if (!liveCells(bus, game, built.map, this.live)) return false;
      if (!same(built.cells, this.live)) {
        built = this.build(bus, game, built.map, Uint16Array.from(this.live));
        this.setCurrent(bus, game, built);
      }
    }
    // um vizinho por frame, para não engasgar à entrada de um mapa
    const next = this.neighbours.find((n) => !this.maps.has(n.map.key));
    if (next) this.build(bus, game, next.map, romCells(bus, next.map));
    this.layout();
    return true;
  }

  private setCurrent(bus: Bus, game: GameLayout, built: BuiltMap): void {
    this.current = built;
    this.neighbours = [];
    for (const link of built.map.connections) {
      const other = readMap(bus, game, link.header, link.key);
      if (!other) continue;
      const [x, y] = connectionOrigin(built.map, other, link.direction, link.offset);
      this.neighbours.push({ map: other, x: x * 16, z: y * 16 });
    }
    this.culledAt.count = -1;
    this.forgetOldMaps();
  }

  private forgetOldMaps(): void {
    this.current!.usedAt = ++this.clock;
    const keep = new Set([this.current!.map.key, ...this.neighbours.map((n) => n.map.key)]);
    const old = [...this.maps.values()].filter((m) => !keep.has(m.map.key)).sort((a, b) => a.usedAt - b.usedAt);
    while (this.maps.size > MAX_MAPS && old.length) {
      const m = old.shift()!;
      this.maps.delete(m.map.key);
      m.dispose();
    }
    const used = new Set([...this.maps.values()].map((m) => m.pair));
    for (const [key, pair] of this.pairs) {
      if (used.has(pair)) continue;
      pair.dispose();
      this.pairs.delete(key);
    }
  }

  /** Que mapas estão na cena e onde. */
  private layout(): void {
    const want = [{ built: this.current!, x: 0, z: 0 }];
    for (const n of this.neighbours) {
      const built = this.maps.get(n.map.key);
      if (built) want.push({ built, x: n.x, z: n.z });
    }
    if (want.length === this.placed.length && want.every((p, i) => p.built === this.placed[i]!.built)) return;
    for (const p of this.placed) p.built.group.removeFromParent();
    for (const p of want) this.scene.add(p.built.group);
    this.placed = want;
    this.culledAt.count = -1;
  }

  /** De onde se lê o jogo, para quem o queira percorrer. */
  get source(): { bus: Bus; game: GameLayout } | null {
    return this.bus && this.game ? { bus: this.bus, game: this.game } : null;
  }

  // --------------------------------------------------------------- visita

  private visiting = false;

  /**
   * Mostra um sítio de um mapa qualquer do jogo, tal como está na ROM e sem
   * personagens. Não toca no jogo, que entretanto deve estar em pausa.
   */
  visit(map: MapInfo, x: number, y: number): boolean {
    const { bus, game } = this;
    if (!bus || !game) return false;
    this.visiting = true;
    const cells = romCells(bus, map);
    const known = this.maps.get(map.key);
    this.setCurrent(bus, game, known && known.map.layout === map.layout && same(known.cells, cells) ? known : this.build(bus, game, map, cells));
    this.layout();
    this.gloom = 0;
    // o jogo pode ter ficado parado a meio de um escurecer
    this.fade({ slope: [1, 1, 1], offset: [0, 0, 0] });
    this.figures.geometry.instanceCount = 0;
    this.mirrored.geometry.instanceCount = 0;
    this.door = null;
    for (const mesh of [this.doorMesh, ...this.mountMeshes]) mesh.visible = false;
    this.focus.ready = false;
    this.moveVisit(x * 16 + 8, y * 16 + 8, true);
    return true;
  }

  /** Desloca a visita, em píxeis do mapa. */
  moveVisit(x: number, z: number, absolute = false): void {
    if (!this.visiting || !this.current) return;
    const f = this.focus;
    const { w, h } = this.current.map;
    f.x = THREE.MathUtils.clamp(absolute ? x : f.x + x, 0, w * 16);
    f.z = THREE.MathUtils.clamp(absolute ? z : f.z + z, 0, h * 16);
    const y = this.heightAt(f.x, f.z + 4);
    f.y = f.ready ? f.y + (y - f.y) * 0.15 : y;
    f.ready = true;
    // sem o jogo a correr, as cores são as da ROM
    const next = this.neighbours.find((n) => !this.maps.has(n.map.key));
    if (next && this.bus && this.game) this.build(this.bus, this.game, next.map, romCells(this.bus, next.map));
    this.layout();
    for (const p of this.placed) p.built.pair.atlas.restore();
    this.current.averageBorder(this.current.pair.atlas.romPalette, this.apronColor);
  }

  endVisit(): void {
    if (!this.visiting) return;
    this.visiting = false;
    // o mapa em que se está volta a ser escolhido no próximo frame
    this.current = null;
    this.placed = [];
    this.neighbours = [];
    this.focus.ready = false;
    this.culledAt.count = -1;
  }

  private refreshColours(snapshot: VideoSnapshot): void {
    const { game, current } = this;
    const live = current!.pair.atlas;
    live.setTiles(snapshot.vram, 1024);
    live.setPalette(snapshot.pal);
    current!.averageBorder(snapshot.pal, this.apronColor);
    this.fade(fitFade(live.romPalette, snapshot.pal, game!.primaryPalettes * 16));
    const used = new Set(this.placed.map((p) => p.built.pair.atlas));
    for (const atlas of used) {
      if (atlas === live) continue;
      const { primary } = atlas.art.table;
      if (primary.address === current!.map.primary.address) atlas.setTiles(snapshot.vram, game!.primaryTiles);
      carryFade(live.romPalette, snapshot.pal, game!.primaryPalettes * 16, atlas.romPalette, this.fadedPalette);
      atlas.setPalette(this.fadedPalette);
    }
    const objects = snapshot.vram.subarray(0x10000, 0x18000);
    this.spriteBytes.set(objects);
    this.spriteTex.needsUpdate = true;
    toRgba(snapshot.pal, this.spritePalette, 256, 256);
    this.spritePaletteTex.needsUpdate = true;
  }

  /** A água e o céu não têm cores do jogo: seguem à mão quando ele escurece ou clareia o ecrã. */
  private fade({ slope, offset }: { slope: number[]; offset: number[] }): void {
    const still = slope.every((s) => Math.abs(s - 1) < 0.08) && offset.every((o) => Math.abs(o) < 2);
    (this.shared.uFadeMul!.value as THREE.Vector3).fromArray(still ? [1, 1, 1] : slope.map((s) => THREE.MathUtils.clamp(s, 0, 1)));
    (this.shared.uFadeAdd!.value as THREE.Vector3).fromArray(still ? [0, 0, 0] : offset.map((o) => THREE.MathUtils.clamp(o / 31, 0, 1)));
  }

  /** Marcas na relva, em píxeis do mapa: onde estão as pessoas, e por onde o jogador passou. */
  private tracks: { x: number; z: number; force: number }[] = [];
  /** Linhas do chão entre as quais está toda a gente que se vê: nada aí se desfoca. */
  private readonly band = { south: 0, north: 0, ready: false };

  private followPeople(field: FieldState): void {
    const { focus, band } = this;
    const people = field.sprites.filter((s) => s.object).map((s) => ({ x: s.x + s.w / 2, z: s.y + s.h - 5 }));
    people.sort((a, b) => Math.hypot(a.x - focus.x, a.z - focus.z) - Math.hypot(b.x - focus.x, b.z - focus.z));
    // o rasto fica mais um bocado do que os pés
    for (const t of this.tracks) t.force -= 0.022;
    this.tracks = this.tracks.filter((t) => t.force > 0.02);
    const hero = people[0];
    const last = this.tracks[this.tracks.length - 1];
    if (hero && (!last || Math.hypot(hero.x - last.x, hero.z - last.z) > 7)) this.tracks.push({ ...hero, force: 0.85 });
    if (this.tracks.length > 4) this.tracks.shift();
    const marks = [...people.slice(0, TRACKS - 4).map((p) => ({ ...p, force: 1 })), ...this.tracks];
    (this.shared.uTracks!.value as THREE.Vector4[]).forEach((v, i) => {
      const m = marks[i];
      if (m) v.set(m.x - focus.x, m.z - focus.z, m.force, 13);
      else v.set(0, 0, 0, 0);
    });
    // só quem cabe no ecrã conta para o foco
    const near = people.filter((p) => Math.abs(p.x - focus.x) < 150 && p.z - focus.z < 80 && focus.z - p.z < 130).map((p) => p.z - focus.z);
    const south = Math.max(0, ...near);
    const north = Math.min(0, ...near);
    const ease = band.ready ? 0.12 : 1;
    band.south = Math.max(band.south + (south - band.south) * ease, south - 32);
    band.north = Math.min(band.north + (north - band.north) * ease, north + 32);
    band.ready = true;
  }

  private heightAt(px: number, pz: number): number {
    for (const p of this.placed) {
      const { map } = p.built;
      const x = px - p.x;
      const z = pz - p.z;
      if (p.built !== this.current && (x < 0 || z < 0 || x >= map.w * 16 || z >= map.h * 16)) continue;
      const h = p.built.heightAt(x, z);
      if (h !== null) return h;
    }
    return 0;
  }
  private isWater(px: number, pz: number): boolean {
    return this.current!.isWater(px, pz);
  }

  private placeCamera(field: FieldState): void {
    const x = field.camX + 120;
    const z = field.camY + 80;
    const y = this.heightAt(x, z + 4);
    const f = this.focus;
    // ao mudar de mapa ou entrar numa porta, a câmara vai direita ao sítio
    if (!f.ready || Math.abs(x - f.x) > 48 || Math.abs(z - f.z) > 48) f.y = y;
    else {
      const now = performance.now();
      f.y += (y - f.y) * (1 - Math.exp(-(now - this.lastUpdate) / 90));
    }
    this.lastUpdate = performance.now();
    f.x = x;
    f.z = z;
    f.ready = true;
  }

  private fillFigures(field: FieldState): void {
    interface Item { s: FieldSprite; x: number; z: number; ground: number; lift: number; flat: boolean; front?: [number, number] | undefined }
    const items: Item[] = [];
    const people = field.sprites.filter((s) => s.object);
    const mount = this.findMount(field);
    for (const mesh of this.mountMeshes) mesh.visible = mount !== null;
    let water = 0;
    if (mount) {
      const { s } = mount;
      water = this.heightAt(s.x + 16, s.y + 16) - 1 + s.lift;
      this.mountUniforms.uPlace.value.set(s.x + 16 - this.focus.x, water - this.focus.y, s.y + s.h - this.focus.z);
    }
    for (const s of field.sprites) {
      if (s === mount?.s) continue;
      const x = s.x + s.w / 2;
      const bottom = s.y + s.h;
      let z = bottom - 5;
      let lift = s.lift;
      let flat = false;
      if (!s.object) {
        const owner = people.find((p) => Math.abs(p.x + p.w / 2 - x) < 10 && bottom <= p.y + p.h + 14 && bottom >= p.y - 14);
        if (owner) {
          const feet = owner.y + owner.h;
          const front = s.order <= owner.order;
          z = feet - 5 + (front ? 0.6 : -0.6);
          // balões por cima da cabeça: sobem com a personagem em vez de irem para norte
          if (bottom < feet - 10) lift += feet - bottom;
        }
        flat = s.h <= 8 && s.w >= s.h && !(owner && bottom < owner.y + owner.h - 10);
        if (flat) z = bottom - s.h / 2;
      }
      let ground = this.heightAt(x, Math.min(z, bottom - 8));
      // uma coisa pequena numa célula com um móvel está em cima dele. Uma
      // pessoa não: está sentada, e o jogo desenha-a a partir do chão.
      const table = s.object && s.h <= 16 ? this.current!.tableAt(x, bottom - 8) : null;
      if (table && table.front - table.back >= 4) {
        ground += table.height;
        z = Math.max(table.back + 3, Math.min(table.front - 2, z + table.height));
      }
      let front = s.object ? this.inDoorway(x, z) : undefined;
      if (mount && s.player) {
        // sentada no dorso, e nunca tapada por ele: no jogo está sempre à frente
        const near = Math.max(0, 1 - Math.hypot(x - mount.s.x - 16, bottom + 8 - mount.s.y - mount.s.h) / 14);
        if (near > 0) {
          const { seat } = mount.model;
          const end = mount.s.y + mount.s.h;
          let blank = 0;
          while (blank < s.h - 1 && !this.rowDrawn(s, s.h - 1 - blank)) blank++;
          const row = bottom - blank;
          const at = THREE.MathUtils.clamp(row + seat.height, end + seat.back + 4, end + seat.front - 4);
          const height = Math.max(at - row, seat.height - 2) - blank;
          z += (at - z) * near;
          ground += (water - mount.s.lift + height - ground) * near;
          front = [end + seat.front + 0.5, 0];
        }
      }
      items.push({ s, x, z, ground, lift, flat, front });
    }
    const fill = (target: VoxelView['figures'], list: Item[]) => {
      const pos = target.pos.array as Float32Array;
      const rect = target.rect.array as Float32Array;
      const tile = target.tile.array as Float32Array;
      const front = target.front.array as Float32Array;
      let n = 0;
      for (const it of list) {
        const { s } = it;
        const parts = s.parts ?? [{ x: 0, y: 0, w: s.w, h: s.h, tile: s.tile }];
        for (const p of parts) {
          if (n >= MAX_FIGURES) break;
          pos.set([it.x - this.focus.x, it.ground - this.focus.y, it.z - this.focus.z, it.lift], n * 4);
          rect.set([p.x - s.w / 2, it.flat ? s.h / 2 - p.y : s.h - p.y, p.w, p.h], n * 4);
          tile.set([p.tile, s.palette, (s.flipX ? 1 : 0) | (s.flipY ? 2 : 0), it.flat ? 1 : 0], n * 4);
          front.set(it.front ? [it.front[0] - this.focus.z, it.front[1]] : [-1e6, 0], n * 2);
          n++;
        }
      }
      target.geometry.instanceCount = n;
      for (const a of [target.pos, target.rect, target.tile, target.front]) a.needsUpdate = true;
    };
    // de trás para a frente, para os sprites do mesmo sítio ficarem na ordem do jogo
    items.sort((a, b) => a.z - b.z);
    fill(this.figures, items);
    fill(this.mirrored, items.filter((it) => !it.flat && (this.isWater(it.x, it.z + 14) || this.isWater(it.x, it.z + 28)) && !this.isWater(it.x, it.z)));
  }

  private rowDrawn(s: FieldSprite, y: number): boolean {
    for (let x = 0; x < s.w; x++) if (this.spriteHas(s, x, y)) return true;
    return false;
  }

  // ------------------------------------------------------------- desenho

  render(now: number): void {
    const { shared, camera, focus, renderer } = this;
    if (!this.current || !focus.ready) return;
    const dt = this.lastRender ? Math.min(0.1, (now - this.lastRender) / 1000) : 0;
    this.lastRender = now;
    shared.uTime!.value = ((shared.uTime!.value as number) + dt) % 3600;
    renderer.info.reset();

    const indoor = isIndoor(this.current.map.type);
    const dark = indoor || this.current.map.type === 4;
    const tilt = THREE.MathUtils.clamp(this.tilt + this.nudge.tilt, 10, 80);
    const zoom = this.zoom * this.nudge.zoom;
    const rise = THREE.MathUtils.clamp(0.92 / Math.cos(rad(tilt)), 1, 1.45);
    shared.uRise!.value = rise;

    // à distância certa, um píxel do jogo tem o tamanho que teria no ecrã 2D
    const half = Math.tan(rad(FOV / 2));
    const distance = Math.max(80 / half, 118 / (half * camera.aspect)) / zoom;
    camera.position.set(0, Math.sin(rad(tilt)) * distance, Math.cos(rad(tilt)) * distance);
    camera.near = Math.max(8, distance * 0.25);
    camera.far = distance + 2200;
    camera.lookAt(0, 4 * rise, 0);
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld();

    for (const p of this.placed) p.built.place(p.x - focus.x, -focus.y * rise, p.z - focus.z, p.built === this.current);
    this.scene.updateMatrixWorld();
    this.cull(tilt, zoom, distance);
    const clock = new Date();
    const preset = indoor ? INDOOR : dark ? CAVE : lightAt(this.daylight, clock.getHours() + clock.getMinutes() / 60);
    this.paintLight(this.fx.modern && !dark ? modernLight(preset) : preset);
    (shared.uOrigin!.value as THREE.Vector2).set(focus.x, focus.z);
    this.sky.uniforms.uTurn!.value = focus.x * 0.0004 + (this.fx.wind ? (shared.uTime!.value as number) * 0.0015 : 0);
    this.lightSetup(tilt);

    const fog = this.fx.fog && !dark;
    // o mundo construído acaba umas dezenas de células para lá da personagem: a névoa fecha antes
    (shared.uFogRange!.value as THREE.Vector2).set(fog ? distance + 230 : 1e6, fog ? distance + 700 : 2e6);
    this.apron.visible = !dark;
    this.apron.position.y = -focus.y * rise - (WATER_DROP + 2) * rise;
    shared.uGloom!.value = this.gloom;
    this.peek(rise);

    for (const p of this.placed) p.built.pair.atlas.paintIfNeeded(this.painter);

    if (this.fx.shadows) {
      renderer.setRenderTarget(this.shadowTarget);
      renderer.clear();
      this.light.layers.set(LAYER_SHADOW);
      renderer.render(this.scene, this.light);
    }

    renderer.setRenderTarget(this.sceneTarget);
    renderer.clear();
    (this.sky.uniforms.uInverse!.value as THREE.Matrix4).multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse).invert();
    this.fullscreen(this.sky);
    if (shared.uReflect!.value) {
      camera.layers.set(LAYER_MIRROR);
      renderer.render(this.scene, camera);
    }
    camera.layers.set(LAYER_MAIN);
    renderer.render(this.scene, camera);
    camera.layers.set(LAYER_WATER);
    renderer.render(this.scene, camera);

    const post = this.post.uniforms;
    (post.uClip!.value as THREE.Vector2).set(camera.near, camera.far);
    (post.uFocus!.value as THREE.Vector3).set(distance, distance * 0.1, distance * 0.42);
    const [sin, cos] = [Math.sin(rad(tilt)), Math.cos(rad(tilt))];
    (post.uRay!.value as THREE.Vector3).set(camera.position.z, -cos + sin * half, -2 * sin * half);
    (post.uBand!.value as THREE.Vector4).set(this.visiting ? 0 : this.band.south, this.visiting ? 0 : this.band.north, 44 / zoom, 210 / zoom);
    post.uMaxBlur!.value = this.fx.dof ? this.sceneTarget.height / 150 : 0;
    renderer.setRenderTarget(null);
    this.fullscreen(this.post);
  }

  private fullscreen(material: THREE.Material): void {
    this.screen.mesh.material = material;
    this.renderer.render(this.screen.scene, this.screen.camera);
  }

  /** Fica só com os objetos que a câmara pode apanhar (e os que lhe fazem sombra). */
  private cull(tilt: number, zoom: number, distance: number): void {
    const { focus, culledAt } = this;
    if (culledAt.count === this.placed.length && Math.abs(culledAt.x - focus.x) < 16 && Math.abs(culledAt.z - focus.z) < 16 && culledAt.tilt === tilt && culledAt.zoom === zoom) return;
    Object.assign(culledAt, { x: focus.x, z: focus.z, tilt, zoom, count: this.placed.length });
    const half = rad(FOV / 2);
    const eye = Math.sin(rad(tilt)) * distance;
    const back = Math.cos(rad(tilt)) * distance;
    const upper = rad(tilt) - half;
    const north = Math.min(1100, upper > 0.03 ? eye / Math.tan(upper) - back : 1100);
    const south = back - eye / Math.tan(Math.min(1.55, rad(tilt) + half));
    const reach = Math.hypot(eye, north + back);
    const side = Math.min(1100, reach * Math.tan(half) * this.camera.aspect);
    this.instances = 0;
    for (const p of this.placed) {
      const x = focus.x - p.x;
      const z = focus.z - p.z;
      this.instances += p.built.cull({ x0: x - side - 96, x1: x + side + 32, z0: z - north - 48, z1: z + south + 96 }, p.built === this.current);
    }
  }

  private paintLight(light: ReturnType<typeof lightAt>): void {
    const { shared } = this;
    (shared.uSunDir!.value as THREE.Vector3).set(...light.sun).normalize();
    const paint = (name: string, rgb: [number, number, number]) => (shared[name]!.value as THREE.Color).setRGB(...rgb);
    paint('uSunColor', light.sunColor);
    paint('uSkyColor', light.sky);
    paint('uBounceColor', light.bounce);
    paint('uFogColor', light.fog);
    paint('uZenith', light.zenith);
    paint('uLamp', light.lamp);
  }

  private lightSetup(tilt: number): void {
    const { light, shared } = this;
    const sun = shared.uSunDir!.value as THREE.Vector3;
    const span = THREE.MathUtils.clamp(330 / (this.zoom * this.nudge.zoom), 200, 520) * (tilt < 34 ? 1.25 : 1);
    light.left = -span;
    light.right = span;
    light.top = span * 0.8;
    light.bottom = -span * 0.8;
    light.near = 1;
    light.far = 1700;
    light.position.copy(sun).multiplyScalar(800);
    light.lookAt(0, 0, 0);
    // mais mapa de sombras para norte, que é para onde se vê mais longe
    light.position.z -= span * 0.3;
    light.updateProjectionMatrix();
    light.updateMatrixWorld();
    const bias = new THREE.Matrix4().set(0.5, 0, 0, 0.5, 0, 0.5, 0, 0.5, 0, 0, 0.5, 0.5, 0, 0, 0, 1);
    (shared.uShadowMatrix!.value as THREE.Matrix4).copy(bias).multiply(light.projectionMatrix).multiply(light.matrixWorldInverse);
  }

  /** Onde está a personagem no ecrã, para abrir o que a tapa. */
  private peek(rise: number): void {
    if (this.visiting) {
      (this.shared.uPeek!.value as THREE.Vector3).set(0, 0, 0);
      return;
    }
    const p = new THREE.Vector3(0, 12 * rise, 3).project(this.camera);
    const { width, height } = this.sceneTarget;
    (this.shared.uPeek!.value as THREE.Vector3).set((p.x * 0.5 + 0.5) * width, (p.y * 0.5 + 0.5) * height, (height / 160) * 25 * this.zoom * this.nudge.zoom);
  }

  get stats() {
    const { calls, triangles } = this.renderer.info.render;
    return { calls, triangles, width: this.sceneTarget.width, height: this.sceneTarget.height, quality: this.quality, instances: this.instances, maps: this.placed.length, buildMs: this.buildMs };
  }

  /** O que a vista percebeu do mapa atual, para o relatório e os testes. */
  get summary() {
    const { current } = this;
    if (!current) return null;
    const kinds: Record<string, number> = {};
    for (const p of current.shapes.placements) kinds[p.stamp.kind] = (kinds[p.stamp.kind] ?? 0) + 1;
    const cells = [0, 0, 0, 0, 0, 0];
    for (const k of current.shapes.kind) cells[k]!++;
    return { map: current.map.key, w: current.map.w, h: current.map.h, type: current.map.type, objects: kinds, cells, level: Math.round(current.shapes.levelHeight), neighbours: this.placed.length - 1, figures: this.figures.geometry.instanceCount };
  }

  dispose(): void {
    this.setGame(null, null);
    this.shadowTarget.dispose();
    this.sceneTarget.dispose();
    this.renderer.dispose();
  }
}

function toMountGeometry(model: MountModel): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(model.position, 3));
  g.setAttribute('aUv', new THREE.BufferAttribute(model.uv, 2));
  g.setAttribute('aNormal', new THREE.BufferAttribute(model.normal, 3));
  g.setIndex(new THREE.BufferAttribute(model.index, 1));
  return g;
}

function same(a: Uint16Array, b: Uint16Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

function makeNoise(): THREE.DataTexture {
  const size = 256;
  const texture = new THREE.DataTexture(noiseTexture(size), size, size, THREE.RGBAFormat);
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.generateMipmaps = true;
  texture.needsUpdate = true;
  return texture;
}

function pick(from: Record<string, THREE.IUniform>, names: string[]): Record<string, THREE.IUniform> {
  return Object.fromEntries(names.map((n) => [n, from[n]!]));
}

function makeShadowTarget(size: number): THREE.WebGLRenderTarget {
  const depthTexture = new THREE.DepthTexture(size, size, THREE.UnsignedIntType);
  depthTexture.compareFunction = THREE.LessEqualCompare;
  depthTexture.magFilter = THREE.LinearFilter;
  depthTexture.minFilter = THREE.LinearFilter;
  const target = new THREE.WebGLRenderTarget(size, size, { depthTexture, depthBuffer: true, stencilBuffer: false });
  target.texture.generateMipmaps = false;
  return target;
}

function makeSceneTarget(w: number, h: number, samples: number): THREE.WebGLRenderTarget {
  const depthTexture = new THREE.DepthTexture(w, h, THREE.UnsignedIntType);
  depthTexture.magFilter = THREE.NearestFilter;
  depthTexture.minFilter = THREE.NearestFilter;
  const target = new THREE.WebGLRenderTarget(w, h, { depthTexture, depthBuffer: true, stencilBuffer: false, samples });
  target.texture.minFilter = THREE.LinearFilter;
  target.texture.magFilter = THREE.LinearFilter;
  target.texture.generateMipmaps = false;
  return target;
}
