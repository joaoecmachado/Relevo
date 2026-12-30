/**
 * O diorama: a cena 3D reconstruída a partir do frame descodificado.
 *
 * Cada camada do mundo é uma grelha de 31x21 blocos cuja altura vem de uma
 * textura de dados (uma célula por tile) e cuja cor vem da própria camada do
 * jogo, descodificada da VRAM. Os sprites são planos verticais. Quatro
 * passagens por frame: mapa de sombras, reflexo para a água, cena, e
 * profundidade de campo.
 */
import * as THREE from 'three';
import type { FrameDecoder, LayerPick } from '../ppu/frame';
import { GRID_COLS, GRID_H, GRID_ROWS, GRID_W, TEX_H, TEX_W } from '../ppu/layers';
import { SCREEN_H, SCREEN_W } from '../ppu/snapshot';
import type { VideoSnapshot } from '../ppu/snapshot';
import { CELL_BASE, CELL_FIELDS, CELL_MATERIAL, CELL_PRESENT, CELL_TOP } from '../scene/analysis';
import type { SceneAnalysis } from '../scene/analysis';
import type { Effects } from '../settings';
import { PerimeterWalls } from './perimeter';
import {
  BLOB_FRAGMENT, BLOB_VERTEX, DECAL_FRAGMENT, DECAL_VERTEX, DEPTH_ONLY_FRAGMENT, POST_FRAGMENT, POST_VERTEX,
  PROP_FRAGMENT, PROP_VERTEX, SPRITE_DEPTH_FRAGMENT, SPRITE_FRAGMENT, SPRITE_VERTEX, TERRAIN_DEPTH_FRAGMENT,
  TERRAIN_FRAGMENT, TERRAIN_VERTEX, WALL_VERTEX,
} from './shaders';
import { ATLAS_SIZE, SpriteBatch } from './spritebatch';

/** Cota do fundo da camada de terra e da mesa onde a maqueta assenta. */
const FLOOR = -8;
const TABLE_Y = -22;
const CENTER = new THREE.Vector3(SCREEN_W / 2, 4, SCREEN_H / 2 + 4);
const DEFAULT_PITCH = 0.9;
/** Cor da névoa e do fundo para lá da mesa: um verde-acinzentado claro, para a distância ganhar ar. */
const FOG_COLOR = 0x4a7570;
const FOV = 24;

type QualityLevel = 'high' | 'medium' | 'low';

interface QualityPreset {
  maxPixelRatio: number;
  maxWidth: number;
  shadowSize: number;
  shadowTaps: number;
  dofTaps: number;
  reflectionScale: number;
  samples: number;
}

const QUALITY: Record<QualityLevel, QualityPreset> = {
  high: { maxPixelRatio: 2, maxWidth: 1920, shadowSize: 2048, shadowTaps: 16, dofTaps: 20, reflectionScale: 0.5, samples: 4 },
  medium: { maxPixelRatio: 1.5, maxWidth: 1280, shadowSize: 1024, shadowTaps: 9, dofTaps: 12, reflectionScale: 0.4, samples: 0 },
  low: { maxPixelRatio: 1, maxWidth: 960, shadowSize: 1024, shadowTaps: 4, dofTaps: 0, reflectionScale: 0, samples: 0 },
};

type Uniform<T> = { value: T };

interface TerrainLayer {
  mesh: THREE.Mesh;
  material: THREE.ShaderMaterial;
  depthMaterial: THREE.ShaderMaterial;
  /** Paredes pelo contorno dos píxeis, usadas quando a camada tem transparência. */
  walls: PerimeterWalls;
  wallMesh: THREE.Mesh;
  wallMaterial: THREE.ShaderMaterial;
  wallDepthMaterial: THREE.ShaderMaterial;
  colorTex: THREE.DataTexture | null;
  cellTex: THREE.DataTexture | null;
  cells: Float32Array;
  uniforms: Record<string, Uniform<unknown>>;
}

function buildTerrainGeometry(): THREE.BufferGeometry {
  const cells = GRID_COLS * GRID_ROWS;
  const position = new Float32Array(cells * 20 * 3);
  const normal = new Float32Array(cells * 20 * 3);
  const uv = new Float32Array(cells * 20 * 2);
  const cell = new Float32Array(cells * 20 * 2);
  const index = new Uint16Array(cells * 30);
  let v = 0;
  let ii = 0;
  const inset = 0.01;
  const push = (x: number, top: number, z: number, nx: number, ny: number, nz: number, u: number, w: number, cx: number, cy: number) => {
    position.set([x, top, z], v * 3);
    normal.set([nx, ny, nz], v * 3);
    uv.set([u, w], v * 2);
    cell.set([cx, cy], v * 2);
    v++;
  };
  const quad = () => {
    const a = v - 4;
    index.set([a, a + 1, a + 2, a, a + 2, a + 3], ii);
    ii += 6;
  };
  for (let cy = 0; cy < GRID_ROWS; cy++) {
    for (let cx = 0; cx < GRID_COLS; cx++) {
      const x0 = cx * 8;
      const x1 = x0 + 8;
      const z0 = cy * 8;
      const z1 = z0 + 8;
      // topo (visto de cima, sentido anti-horário)
      push(x0, 1, z0, 0, 1, 0, x0 + inset, z0 + inset, cx, cy);
      push(x0, 1, z1, 0, 1, 0, x0 + inset, z1 - inset, cx, cy);
      push(x1, 1, z1, 0, 1, 0, x1 - inset, z1 - inset, cx, cy);
      push(x1, 1, z0, 0, 1, 0, x1 - inset, z0 + inset, cx, cy);
      quad();
      // parede sul: a cor vem da última linha de píxeis do tile
      push(x0, 0, z1, 0, 0, 1, x0 + inset, z1 - 0.5, cx, cy);
      push(x1, 0, z1, 0, 0, 1, x1 - inset, z1 - 0.5, cx, cy);
      push(x1, 1, z1, 0, 0, 1, x1 - inset, z1 - 0.5, cx, cy);
      push(x0, 1, z1, 0, 0, 1, x0 + inset, z1 - 0.5, cx, cy);
      quad();
      // parede norte
      push(x1, 0, z0, 0, 0, -1, x1 - inset, z0 + 0.5, cx, cy);
      push(x0, 0, z0, 0, 0, -1, x0 + inset, z0 + 0.5, cx, cy);
      push(x0, 1, z0, 0, 0, -1, x0 + inset, z0 + 0.5, cx, cy);
      push(x1, 1, z0, 0, 0, -1, x1 - inset, z0 + 0.5, cx, cy);
      quad();
      // parede este
      push(x1, 0, z1, 1, 0, 0, x1 - 0.5, z1 - inset, cx, cy);
      push(x1, 0, z0, 1, 0, 0, x1 - 0.5, z0 + inset, cx, cy);
      push(x1, 1, z0, 1, 0, 0, x1 - 0.5, z0 + inset, cx, cy);
      push(x1, 1, z1, 1, 0, 0, x1 - 0.5, z1 - inset, cx, cy);
      quad();
      // parede oeste
      push(x0, 0, z0, -1, 0, 0, x0 + 0.5, z0 + inset, cx, cy);
      push(x0, 0, z1, -1, 0, 0, x0 + 0.5, z1 - inset, cx, cy);
      push(x0, 1, z1, -1, 0, 0, x0 + 0.5, z1 - inset, cx, cy);
      push(x0, 1, z0, -1, 0, 0, x0 + 0.5, z0 + inset, cx, cy);
      quad();
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(position, 3));
  geometry.setAttribute('normal', new THREE.BufferAttribute(normal, 3));
  geometry.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  geometry.setAttribute('aCell', new THREE.BufferAttribute(cell, 2));
  geometry.setIndex(new THREE.BufferAttribute(index, 1));
  return geometry;
}

function dataTexture(pixels: Uint32Array, width: number, height: number): THREE.DataTexture {
  const texture = new THREE.DataTexture(new Uint8Array(pixels.buffer, pixels.byteOffset, pixels.byteLength), width, height, THREE.RGBAFormat, THREE.UnsignedByteType);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.magFilter = THREE.NearestFilter;
  texture.minFilter = THREE.NearestFilter;
  texture.generateMipmaps = false;
  texture.needsUpdate = true;
  return texture;
}

export class Diorama {
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.PerspectiveCamera(FOV, 1.5, 50, 6000);
  private readonly mirrorCamera = new THREE.PerspectiveCamera(FOV, 1.5, 50, 6000);
  private readonly lightCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 1, 2000);
  private readonly postScene = new THREE.Scene();
  private readonly postCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);

  private shadowTarget: THREE.WebGLRenderTarget;
  private sceneTarget: THREE.WebGLRenderTarget;
  private reflectionTarget: THREE.WebGLRenderTarget;

  private readonly shared: Record<string, Uniform<unknown>>;
  private readonly postUniforms: Record<string, Uniform<unknown>>;
  private readonly layers: TerrainLayer[] = [];
  private readonly sprites = new SpriteBatch();
  private readonly spriteMesh: THREE.Mesh;
  private readonly spriteMaterial: THREE.ShaderMaterial;
  private readonly spriteDepthMaterial: THREE.ShaderMaterial;
  private readonly blobMesh: THREE.Mesh;
  private readonly decalMesh: THREE.Mesh;
  private readonly table: THREE.Mesh;
  private readonly pedestal: THREE.Mesh;
  private readonly pedestalMaterial: THREE.ShaderMaterial;
  private readonly propDepthMaterial: THREE.ShaderMaterial;

  private readonly blankTexture = dataTexture(new Uint32Array([0xff000000]), 1, 1);
  /** Oclusão entre camadas: um texel por tile, no espaço do mundo (ver layeredAo no shader). */
  private readonly occluders = new Uint8Array(GRID_W * GRID_H * 4);
  private readonly occluderWeights = new Float32Array(GRID_W * GRID_H * 2);
  private readonly occluderTex = (() => {
    const texture = new THREE.DataTexture(this.occluders, GRID_W, GRID_H, THREE.RGBAFormat, THREE.UnsignedByteType);
    texture.magFilter = THREE.LinearFilter;
    texture.minFilter = THREE.LinearFilter;
    texture.wrapS = THREE.ClampToEdgeWrapping;
    texture.wrapT = THREE.ClampToEdgeWrapping;
    texture.generateMipmaps = false;
    texture.needsUpdate = true;
    return texture;
  })();
  private readonly underPixels = new Uint32Array(SCREEN_W * SCREEN_H);
  private readonly betweenPixels = new Uint32Array(SCREEN_W * SCREEN_H);
  private readonly underTex = dataTexture(this.underPixels, SCREEN_W, SCREEN_H);
  private readonly betweenTex = dataTexture(this.betweenPixels, SCREEN_W, SCREEN_H);

  private fx: Effects = { shadows: true, ao: true, reflections: true, wind: true, fog: true, dof: true };
  private quality: QualityLevel = 'high';
  private cssWidth = 480;
  private cssHeight = 320;
  private dpr = 1;
  private azimuth = 0;
  private pitch = DEFAULT_PITCH;
  private zoomFactor = 1;
  private distance = 700;
  private sunAzimuth = 315;
  private sunElevation = 52;
  private hasWater = false;
  private hasScene = false;
  private lastFrame: FrameDecoder | null = null;
  private lastAnalysis: SceneAnalysis | null = null;
  private disposed = false;

  /** Devolve null se o browser não tiver WebGL 2. */
  static create(canvas: HTMLCanvasElement): Diorama | null {
    try {
      const context = canvas.getContext('webgl2', { antialias: false, alpha: false, depth: false, stencil: false, powerPreference: 'high-performance' });
      if (!context) return null;
      return new Diorama(canvas, context);
    } catch (error) {
      console.warn('vista 3D indisponível', error);
      return null;
    }
  }

  private constructor(canvas: HTMLCanvasElement, context: WebGL2RenderingContext) {
    this.renderer = new THREE.WebGLRenderer({ canvas, context });
    this.renderer.autoClear = false;
    // as contagens de chamadas e triângulos somam todas as passagens de um frame
    this.renderer.info.autoReset = false;
    this.renderer.setClearColor(0x0f2e2a, 1);

    const soil = new THREE.Color(0x5b4027);
    this.shared = {
      uSunDir: { value: new THREE.Vector3(0, 1, 0) },
      uSunColor: { value: new THREE.Color(1.0, 0.95, 0.84).multiplyScalar(0.62) },
      uSkyColor: { value: new THREE.Color(0.62, 0.72, 0.86).multiplyScalar(0.66) },
      uBounceColor: { value: new THREE.Color(0.5, 0.47, 0.4).multiplyScalar(0.52) },
      uShadowMap: { value: null },
      uShadowMatrix: { value: new THREE.Matrix4() },
      uShadowTexel: { value: new THREE.Vector2(1 / 2048, 1 / 2048) },
      uShadowOn: { value: 1 },
      uShadowTaps: { value: 16 },
      uShadowSoft: { value: 2.4 },
      uFogColor: { value: new THREE.Color(FOG_COLOR) },
      uFogDensity: { value: 0.0011 },
      uFogStart: { value: 500 },
      uCamPos: { value: new THREE.Vector3() },
      uPass: { value: 0 },
      uWaterLevel: { value: -3 },
      uTime: { value: 0 },
      uReflection: { value: null },
      uReflMatrix: { value: new THREE.Matrix4() },
      uSoil: { value: soil },
      uRight: { value: new THREE.Vector3(1, 0, 0) },
      uWind: { value: 1 },
    };

    this.shadowTarget = this.makeShadowTarget(2048);
    this.sceneTarget = this.makeSceneTarget(480, 320, 4);
    this.reflectionTarget = this.makeColorTarget(240, 160);
    this.shared.uShadowMap!.value = this.shadowTarget.depthTexture;
    this.shared.uReflection!.value = this.reflectionTarget.texture;

    // camadas do mundo
    const geometry = buildTerrainGeometry();
    for (let i = 0; i < 4; i++) {
      const uniforms: Record<string, Uniform<unknown>> = {
        ...this.shared,
        uColor: { value: null },
        uCells: { value: null },
        uUnder: { value: this.underTex },
        uOccluders: { value: this.occluderTex },
        uColorSize: { value: new THREE.Vector2(TEX_W, TEX_H) },
        uGrid: { value: new THREE.Vector2(GRID_W, GRID_H) },
        uOffset: { value: new THREE.Vector2() },
        uLift: { value: 0 },
        uFloor: { value: 0 },
        uIsBase: { value: 0 },
        uTileWalls: { value: 1 },
        uAo: { value: 1 },
        uReflections: { value: 1 },
      };
      const material = new THREE.ShaderMaterial({ uniforms, vertexShader: TERRAIN_VERTEX, fragmentShader: TERRAIN_FRAGMENT, side: THREE.DoubleSide });
      const depthMaterial = new THREE.ShaderMaterial({
        uniforms,
        vertexShader: TERRAIN_VERTEX,
        fragmentShader: TERRAIN_DEPTH_FRAGMENT,
        side: THREE.DoubleSide,
        colorWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: 1.5,
        polygonOffsetUnits: 2,
      });
      const mesh = new THREE.Mesh(geometry, material);
      mesh.frustumCulled = false;
      mesh.visible = false;
      this.scene.add(mesh);
      const walls = new PerimeterWalls();
      const wallMaterial = new THREE.ShaderMaterial({ uniforms, vertexShader: WALL_VERTEX, fragmentShader: TERRAIN_FRAGMENT, side: THREE.DoubleSide });
      const wallDepthMaterial = new THREE.ShaderMaterial({
        uniforms,
        vertexShader: WALL_VERTEX,
        fragmentShader: TERRAIN_DEPTH_FRAGMENT,
        side: THREE.DoubleSide,
        colorWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: 1.5,
        polygonOffsetUnits: 2,
      });
      const wallMesh = new THREE.Mesh(walls.geometry, wallMaterial);
      wallMesh.frustumCulled = false;
      wallMesh.visible = false;
      this.scene.add(wallMesh);
      this.layers.push({
        mesh, material, depthMaterial, walls, wallMesh, wallMaterial, wallDepthMaterial,
        colorTex: null, cellTex: null, cells: new Float32Array(GRID_W * GRID_H * CELL_FIELDS), uniforms,
      });
    }

    // decalque para camadas que o perfil não conhece e ficam entre as do mundo
    const decalGeometry = new THREE.BufferGeometry();
    decalGeometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array([0, 0.09, 0, 0, 0.09, SCREEN_H, SCREEN_W, 0.09, SCREEN_H, SCREEN_W, 0.09, 0]), 3));
    decalGeometry.setAttribute('uv', new THREE.BufferAttribute(new Float32Array([0, 0, 0, 1, 1, 1, 1, 0]), 2));
    decalGeometry.setIndex([0, 1, 2, 0, 2, 3]);
    this.decalMesh = new THREE.Mesh(
      decalGeometry,
      new THREE.ShaderMaterial({ uniforms: { ...this.shared, uDecal: { value: this.betweenTex } }, vertexShader: DECAL_VERTEX, fragmentShader: DECAL_FRAGMENT }),
    );
    this.decalMesh.frustumCulled = false;
    this.decalMesh.visible = false;
    this.scene.add(this.decalMesh);

    // sombras de contacto
    this.blobMesh = new THREE.Mesh(
      this.sprites.blobGeometry,
      new THREE.ShaderMaterial({
        uniforms: { uStrength: { value: 0.42 }, uPass: this.shared.uPass!, uWaterLevel: this.shared.uWaterLevel! },
        vertexShader: BLOB_VERTEX,
        fragmentShader: BLOB_FRAGMENT,
        transparent: true,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -2,
        polygonOffsetUnits: -2,
      }),
    );
    this.blobMesh.frustumCulled = false;
    this.blobMesh.renderOrder = 1;
    this.scene.add(this.blobMesh);

    // sprites
    const spriteUniforms: Record<string, Uniform<unknown>> = {
      ...this.shared,
      uAtlas: { value: this.sprites.atlas },
      uAtlasSize: { value: new THREE.Vector2(ATLAS_SIZE, ATLAS_SIZE) },
      uSpriteScale: { value: 1.22 },
      uOutline: { value: 1 },
      uOutlineColor: { value: new THREE.Color(0x0e0d12) },
    };
    this.spriteMaterial = new THREE.ShaderMaterial({ uniforms: spriteUniforms, vertexShader: SPRITE_VERTEX, fragmentShader: SPRITE_FRAGMENT, side: THREE.DoubleSide });
    this.spriteDepthMaterial = new THREE.ShaderMaterial({
      uniforms: spriteUniforms,
      vertexShader: SPRITE_VERTEX,
      fragmentShader: SPRITE_DEPTH_FRAGMENT,
      side: THREE.DoubleSide,
      colorWrite: false,
    });
    this.spriteMesh = new THREE.Mesh(this.sprites.geometry, this.spriteMaterial);
    this.spriteMesh.frustumCulled = false;
    this.spriteMesh.renderOrder = 2;
    this.scene.add(this.spriteMesh);

    // a base de cartão e a mesa de corte
    const prop = (kind: number, tint: number, line: number) =>
      new THREE.ShaderMaterial({
        uniforms: { ...this.shared, uTint: { value: new THREE.Color(tint) }, uLine: { value: new THREE.Color(line) }, uKind: { value: kind } },
        vertexShader: PROP_VERTEX,
        fragmentShader: PROP_FRAGMENT,
      });
    this.propDepthMaterial = new THREE.ShaderMaterial({ vertexShader: PROP_VERTEX, fragmentShader: DEPTH_ONLY_FRAGMENT, colorWrite: false });
    this.pedestalMaterial = prop(1, 0x8a6a45, 0x000000);
    this.pedestal = new THREE.Mesh(new THREE.BoxGeometry(SCREEN_W, FLOOR - TABLE_Y, SCREEN_H), this.pedestalMaterial);
    this.pedestal.position.set(SCREEN_W / 2, (FLOOR + TABLE_Y) / 2, SCREEN_H / 2);
    this.scene.add(this.pedestal);
    const tableGeometry = new THREE.PlaneGeometry(6000, 6000);
    tableGeometry.rotateX(-Math.PI / 2);
    this.table = new THREE.Mesh(tableGeometry, prop(0, 0x1b4b43, 0xd6f0de));
    this.table.position.set(SCREEN_W / 2, TABLE_Y, SCREEN_H / 2);
    this.scene.add(this.table);
    this.scene.updateMatrixWorld(true);

    // pós-processamento
    this.postUniforms = {
      uScene: { value: this.sceneTarget.texture },
      uDepth: { value: this.sceneTarget.depthTexture },
      uTexel: { value: new THREE.Vector2(1 / 480, 1 / 320) },
      uNear: { value: 50 },
      uFar: { value: 6000 },
      uFocus: { value: 700 },
      uFocusBand: { value: 26 },
      uFocusRange: { value: 150 },
      uMaxBlur: { value: 6 },
      uTaps: { value: 20 },
      uVignette: { value: 0.34 },
    };
    const postGeometry = new THREE.BufferGeometry();
    postGeometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3));
    postGeometry.setAttribute('uv', new THREE.BufferAttribute(new Float32Array([0, 0, 2, 0, 0, 2]), 2));
    const postMesh = new THREE.Mesh(
      postGeometry,
      new THREE.ShaderMaterial({ uniforms: this.postUniforms, vertexShader: POST_VERTEX, fragmentShader: POST_FRAGMENT, depthTest: false, depthWrite: false }),
    );
    postMesh.frustumCulled = false;
    this.postScene.add(postMesh);

    this.setSun(this.sunAzimuth, this.sunElevation);
    this.applyQuality();
    this.updateCamera();
  }

  // ------------------------------------------------------------ alvos

  private makeShadowTarget(size: number): THREE.WebGLRenderTarget {
    const depthTexture = new THREE.DepthTexture(size, size, THREE.UnsignedIntType);
    depthTexture.compareFunction = THREE.LessEqualCompare;
    depthTexture.magFilter = THREE.LinearFilter;
    depthTexture.minFilter = THREE.LinearFilter;
    const target = new THREE.WebGLRenderTarget(size, size, { depthTexture, depthBuffer: true, stencilBuffer: false });
    target.texture.generateMipmaps = false;
    return target;
  }

  private makeSceneTarget(width: number, height: number, samples: number): THREE.WebGLRenderTarget {
    const depthTexture = new THREE.DepthTexture(width, height, THREE.UnsignedIntType);
    depthTexture.magFilter = THREE.NearestFilter;
    depthTexture.minFilter = THREE.NearestFilter;
    const target = new THREE.WebGLRenderTarget(width, height, { depthTexture, depthBuffer: true, stencilBuffer: false, samples });
    target.texture.minFilter = THREE.LinearFilter;
    target.texture.magFilter = THREE.LinearFilter;
    target.texture.generateMipmaps = false;
    return target;
  }

  private makeColorTarget(width: number, height: number): THREE.WebGLRenderTarget {
    const target = new THREE.WebGLRenderTarget(width, height, { depthBuffer: true, stencilBuffer: false });
    target.texture.minFilter = THREE.LinearFilter;
    target.texture.magFilter = THREE.LinearFilter;
    target.texture.generateMipmaps = false;
    return target;
  }

  // ------------------------------------------------------ configuração

  resize(cssWidth: number, cssHeight: number, dpr: number): void {
    this.cssWidth = Math.max(16, Math.round(cssWidth));
    this.cssHeight = Math.max(16, Math.round(cssHeight));
    this.dpr = dpr;
    this.applySize();
  }

  private applySize(): void {
    const preset = QUALITY[this.quality];
    let ratio = Math.min(this.dpr, preset.maxPixelRatio);
    if (this.cssWidth * ratio > preset.maxWidth) ratio = preset.maxWidth / this.cssWidth;
    const width = Math.max(16, Math.round(this.cssWidth * ratio));
    const height = Math.max(16, Math.round(this.cssHeight * ratio));
    this.renderer.setPixelRatio(1);
    this.renderer.setSize(width, height, false);
    if (this.sceneTarget.width !== width || this.sceneTarget.height !== height || this.sceneTarget.samples !== preset.samples) {
      this.sceneTarget.dispose();
      this.sceneTarget.depthTexture?.dispose();
      this.sceneTarget = this.makeSceneTarget(width, height, preset.samples);
      this.postUniforms.uScene!.value = this.sceneTarget.texture;
      this.postUniforms.uDepth!.value = this.sceneTarget.depthTexture;
    }
    (this.postUniforms.uTexel!.value as THREE.Vector2).set(1 / width, 1 / height);
    const scale = preset.reflectionScale || 0.25;
    const rw = Math.max(16, Math.round(width * scale));
    const rh = Math.max(16, Math.round(height * scale));
    if (this.reflectionTarget.width !== rw || this.reflectionTarget.height !== rh) {
      this.reflectionTarget.setSize(rw, rh);
    }
    this.camera.aspect = this.mirrorCamera.aspect = width / height;
    this.updateCamera();
    this.applyEffects();
  }

  setQuality(quality: QualityLevel): void {
    if (quality === this.quality) return;
    this.quality = quality;
    this.applyQuality();
  }

  private applyQuality(): void {
    const preset = QUALITY[this.quality];
    if (this.shadowTarget.width !== preset.shadowSize) {
      this.shadowTarget.dispose();
      this.shadowTarget.depthTexture?.dispose();
      this.shadowTarget = this.makeShadowTarget(preset.shadowSize);
      this.shared.uShadowMap!.value = this.shadowTarget.depthTexture;
    }
    (this.shared.uShadowTexel!.value as THREE.Vector2).set(1 / preset.shadowSize, 1 / preset.shadowSize);
    this.shared.uShadowTaps!.value = preset.shadowTaps;
    this.shared.uShadowSoft!.value = preset.shadowSize >= 2048 ? 2.4 : 1.5;
    this.applySize();
  }

  setEffects(fx: Effects): void {
    this.fx = { ...fx };
    this.applyEffects();
  }

  private applyEffects(): void {
    const preset = QUALITY[this.quality];
    const { fx } = this;
    this.shared.uShadowOn!.value = fx.shadows ? 1 : 0;
    this.shared.uWind!.value = fx.wind ? 1 : 0;
    this.shared.uFogDensity!.value = fx.fog ? 0.0026 : 0.0002;
    for (const layer of this.layers) {
      layer.uniforms.uAo!.value = fx.ao ? 1 : 0;
      layer.uniforms.uReflections!.value = fx.reflections && preset.reflectionScale > 0 ? 1 : 0;
    }
    this.blobMesh.visible = fx.ao || fx.shadows;
    const dof = fx.dof && preset.dofTaps > 0;
    this.postUniforms.uTaps!.value = dof ? preset.dofTaps : 1;
    this.postUniforms.uMaxBlur!.value = dof ? Math.max(2, this.sceneTarget.height * 0.0085) : 0;
  }

  /** Direção do sol: azimute em graus (0 = norte, 90 = este) e altura acima do horizonte. */
  setSun(azimuthDeg: number, elevationDeg: number): void {
    this.sunAzimuth = azimuthDeg;
    this.sunElevation = Math.min(85, Math.max(15, elevationDeg));
    const az = (azimuthDeg * Math.PI) / 180;
    const el = (this.sunElevation * Math.PI) / 180;
    const dir = this.shared.uSunDir!.value as THREE.Vector3;
    dir.set(Math.cos(el) * Math.sin(az), Math.sin(el), -Math.cos(el) * Math.cos(az)).normalize();

    // câmara de luz ortográfica ajustada à maqueta e à sombra que ela projeta na mesa
    const reach = Math.min(220, 90 / Math.tan(el)) + 12;
    const light = this.lightCamera;
    light.position.copy(CENTER).addScaledVector(dir, 600);
    light.up.set(0, 1, 0);
    light.lookAt(CENTER);
    light.updateMatrixWorld(true);
    const inverse = light.matrixWorldInverse.copy(light.matrixWorld).invert();
    const min = new THREE.Vector3(Infinity, Infinity, Infinity);
    const max = new THREE.Vector3(-Infinity, -Infinity, -Infinity);
    const p = new THREE.Vector3();
    for (const x of [-reach, SCREEN_W + reach]) {
      for (const y of [TABLE_Y, 70]) {
        for (const z of [-reach, SCREEN_H + reach]) {
          p.set(x, y, z).applyMatrix4(inverse);
          min.min(p);
          max.max(p);
        }
      }
    }
    light.left = min.x;
    light.right = max.x;
    light.bottom = min.y;
    light.top = max.y;
    light.near = -max.z - 5;
    light.far = -min.z + 5;
    light.updateProjectionMatrix();
    const bias = new THREE.Matrix4().set(0.5, 0, 0, 0.5, 0, 0.5, 0, 0.5, 0, 0, 0.5, 0.5, 0, 0, 0, 1);
    (this.shared.uShadowMatrix!.value as THREE.Matrix4).copy(bias).multiply(light.projectionMatrix).multiply(light.matrixWorldInverse);
  }

  // ----------------------------------------------------------------- câmara

  orbit(deltaAzimuth: number, deltaPitch: number): void {
    this.azimuth = Math.min(1.25, Math.max(-1.25, this.azimuth - deltaAzimuth));
    this.pitch = Math.min(1.45, Math.max(0.38, this.pitch + deltaPitch));
    this.updateCamera();
  }

  zoom(factor: number): void {
    this.zoomFactor = Math.min(1.9, Math.max(0.55, this.zoomFactor * factor));
    this.updateCamera();
  }

  resetCamera(): void {
    this.azimuth = 0;
    this.pitch = DEFAULT_PITCH;
    this.zoomFactor = 1;
    this.updateCamera();
  }

  private readonly fitCorners: THREE.Vector3[] = (() => {
    const corners: THREE.Vector3[] = [];
    for (const x of [-3, SCREEN_W + 3]) for (const y of [TABLE_Y + 6, 30]) for (const z of [-3, SCREEN_H + 3]) corners.push(new THREE.Vector3(x, y, z));
    return corners;
  })();

  private placeCamera(camera: THREE.PerspectiveCamera, distance: number): void {
    const cp = Math.cos(this.pitch);
    camera.position.set(
      CENTER.x + distance * Math.sin(this.azimuth) * cp,
      CENTER.y + distance * Math.sin(this.pitch),
      CENTER.z + distance * Math.cos(this.azimuth) * cp,
    );
    camera.up.set(0, 1, 0);
    camera.lookAt(CENTER);
    camera.updateMatrixWorld(true);
  }

  private updateCamera(): void {
    const camera = this.camera;
    camera.near = 20;
    camera.far = 9000;
    camera.updateProjectionMatrix();
    // distância a que a maqueta cabe inteira na imagem, por bisseção
    let lo = 150;
    let hi = 4000;
    const p = new THREE.Vector3();
    for (let i = 0; i < 22; i++) {
      const mid = (lo + hi) / 2;
      this.placeCamera(camera, mid);
      let worst = 0;
      for (const corner of this.fitCorners) {
        p.copy(corner).project(camera);
        worst = Math.max(worst, Math.abs(p.x), Math.abs(p.y));
      }
      if (worst > 0.95) lo = mid;
      else hi = mid;
    }
    this.distance = hi * this.zoomFactor;
    camera.near = Math.max(15, this.distance - 420);
    camera.far = this.distance + 5200;
    camera.updateProjectionMatrix();
    this.placeCamera(camera, this.distance);
    (this.shared.uCamPos!.value as THREE.Vector3).copy(camera.position);
    // a névoa começa a meio da maqueta: a parte da frente fica nítida e a de trás ganha ar
    this.shared.uFogStart!.value = this.distance - 30;
    this.postUniforms.uNear!.value = camera.near;
    this.postUniforms.uFar!.value = camera.far;
    this.postUniforms.uFocus!.value = this.distance;
    this.postUniforms.uFocusBand!.value = 24;
    this.postUniforms.uFocusRange!.value = 150;
  }

  // ------------------------------------------------------------------ cena

  /** Atualiza a cena a partir de um frame reconhecido. */
  update(frame: FrameDecoder, analysis: SceneAnalysis, snapshot: VideoSnapshot): void {
    this.lastFrame = frame;
    this.lastAnalysis = analysis;
    const order = analysis.worldOrder;
    for (const layer of this.layers) {
      layer.mesh.visible = false;
      layer.wallMesh.visible = false;
    }

    order.forEach((bg, k) => {
      const layer = this.layers[bg]!;
      const grid = frame.grids[bg]!;
      const source = analysis.cells[bg]!;
      const cells = layer.cells;
      cells.set(source);
      if (k === 0) {
        // a camada de trás é o chão: não tem buracos. Onde o jogo não desenha
        // nada (ou desenha texto) fica plano, com o que está por trás pintado.
        const ui = analysis.uiCells[bg]!;
        for (let c = 0; c < GRID_W * GRID_H; c++) {
          const o = c * CELL_FIELDS;
          if (cells[o + CELL_PRESENT]) continue;
          cells[o + CELL_PRESENT] = ui[c] ? 2 : 1;
          cells[o + CELL_TOP] = 0;
          cells[o + CELL_BASE] = 0;
          cells[o + CELL_MATERIAL] = 0;
        }
      }
      if (!layer.colorTex) {
        layer.colorTex = dataTexture(grid.color, TEX_W, TEX_H);
        layer.cellTex = new THREE.DataTexture(cells, GRID_W, GRID_H, THREE.RGBAFormat, THREE.FloatType);
        layer.cellTex.magFilter = THREE.NearestFilter;
        layer.cellTex.minFilter = THREE.NearestFilter;
        layer.cellTex.generateMipmaps = false;
        layer.uniforms.uColor!.value = layer.colorTex;
        layer.uniforms.uCells!.value = layer.cellTex;
      }
      layer.colorTex.needsUpdate = true;
      layer.cellTex!.needsUpdate = true;
      (layer.uniforms.uOffset!.value as THREE.Vector2).set(-grid.offX, -grid.offY);
      layer.uniforms.uLift!.value = k * 0.05;
      layer.uniforms.uIsBase!.value = k === 0 ? 1 : 0;
      layer.uniforms.uFloor!.value = k === 0 ? FLOOR : 0;
      layer.uniforms.uTileWalls!.value = k === 0 ? 1 : 0;
      layer.mesh.renderOrder = -4 + k;
      layer.mesh.visible = true;
      if (k > 0) {
        // camadas por cima do chão têm transparência: as paredes seguem o desenho
        layer.walls.build(grid, cells);
        layer.wallMesh.renderOrder = -4 + k;
        layer.wallMesh.visible = layer.walls.quads > 0;
      }
    });

    this.updateOccluders(frame, analysis);

    // o que está atrás do mundo é pintado no chão; o que está no meio fica como decalque
    const under: [LayerPick, LayerPick, LayerPick, LayerPick] = [0, 0, 0, 0];
    const between: [LayerPick, LayerPick, LayerPick, LayerPick] = [0, 0, 0, 0];
    let hasBetween = false;
    for (let i = 0; i < 4; i++) {
      if (analysis.roles[i] === 'under') under[i] = 1;
      if (analysis.roles[i] === 'between') {
        between[i] = 1;
        hasBetween = true;
      }
    }
    frame.compose(this.underPixels, { backdrop: true, layers: under });
    this.underTex.needsUpdate = true;
    this.decalMesh.visible = hasBetween;
    if (hasBetween) {
      frame.compose(this.betweenPixels, { backdrop: false, layers: between });
      this.betweenTex.needsUpdate = true;
    }

    this.sprites.update(frame, analysis, snapshot);
    this.hasWater = analysis.hasWater;
    this.shared.uWaterLevel!.value = analysis.hasWater ? analysis.waterLevel : -1000;
    this.hasScene = true;
  }

  /**
   * Mapa de oclusão entre camadas. Cada célula das camadas de cima deixa uma
   * marca no chão por baixo de si, com um peso proporcional ao que realmente
   * tem desenhado (um poste pesa menos do que uma pedra). As camadas podem
   * ter scroll diferente, por isso as marcas são distribuídas pelos quatro
   * texels vizinhos no espaço do mundo.
   */
  private updateOccluders(frame: FrameDecoder, analysis: SceneAnalysis): void {
    const data = this.occluders;
    const weights = this.occluderWeights;
    data.fill(0);
    weights.fill(0);
    const order = analysis.worldOrder;
    for (let k = 1; k < order.length; k++) {
      const bg = order[k]!;
      const grid = frame.grids[bg]!;
      const cells = analysis.cells[bg]!;
      for (let cy = 0; cy < GRID_ROWS; cy++) {
        for (let cx = 0; cx < GRID_COLS; cx++) {
          const o = (cy * GRID_W + cx) * CELL_FIELDS;
          if (!cells[o + CELL_PRESENT]) continue;
          const top = cells[o + CELL_TOP]!;
          if (top <= 0.5) continue;
          let filled = 0;
          const row0 = cy * 8 * TEX_W + cx * 8;
          for (let y = 0; y < 8; y++) {
            const row = row0 + y * TEX_W;
            for (let x = 0; x < 8; x++) if (grid.color[row + x] !== 0) filled++;
          }
          if (filled === 0) continue;
          const base = cells[o + CELL_BASE]!;
          const slab = base > 0;
          // uma copa alta tapa menos céu do que uma baixa
          // (um objeto fino já tapa a luz ao chão mesmo ao pé de si: o peso satura cedo)
          const weight = slab ? Math.min(1, filled / 40) * Math.max(0.35, 1 - base / 48) : Math.min(1, filled / 18);
          const level = Math.min(255, Math.round((slab ? base : top) * 4));
          // centro da célula no mundo -> coordenadas contínuas de texel
          const u = (cx * 8 - grid.offX + 4 + 8) / 8 - 0.5;
          const v = (cy * 8 - grid.offY + 4 + 8) / 8 - 0.5;
          const u0 = Math.floor(u);
          const v0 = Math.floor(v);
          const fu = u - u0;
          const fv = v - v0;
          for (let j = 0; j < 2; j++) {
            const ty = v0 + j;
            if (ty < 0 || ty >= GRID_H) continue;
            for (let i = 0; i < 2; i++) {
              const tx = u0 + i;
              if (tx < 0 || tx >= GRID_W) continue;
              const share = (i ? fu : 1 - fu) * (j ? fv : 1 - fv);
              if (share <= 0.01) continue;
              const t = ty * GRID_W + tx;
              weights[t * 2 + (slab ? 1 : 0)]! += weight * share;
              const h = t * 4 + (slab ? 3 : 2);
              if (level > data[h]!) data[h] = level;
            }
          }
        }
      }
    }
    for (let t = 0; t < GRID_W * GRID_H; t++) {
      data[t * 4] = Math.min(255, Math.round(weights[t * 2]! * 255));
      data[t * 4 + 1] = Math.min(255, Math.round(weights[t * 2 + 1]! * 255));
    }
    this.occluderTex.needsUpdate = true;
  }

  render(nowMs: number): void {
    if (this.disposed || !this.hasScene) return;
    const { renderer, shared, camera } = this;
    renderer.info.reset();
    shared.uTime!.value = (nowMs / 1000) % 3600;
    const right = shared.uRight!.value as THREE.Vector3;
    const sun = shared.uSunDir!.value as THREE.Vector3;
    const preset = QUALITY[this.quality];

    // 1. mapa de sombras
    if (this.fx.shadows) {
      const horizontal = Math.hypot(sun.x, sun.z);
      if (horizontal > 0.05) right.set(sun.z / horizontal, 0, -sun.x / horizontal);
      else right.setFromMatrixColumn(camera.matrixWorld, 0).setY(0).normalize();
      this.swapMaterials(true);
      renderer.setRenderTarget(this.shadowTarget);
      renderer.clear(true, true, false);
      renderer.render(this.scene, this.lightCamera);
      this.swapMaterials(false);
    }
    right.setFromMatrixColumn(camera.matrixWorld, 0).setY(0).normalize();

    // 2. reflexo: a cena vista por uma câmara espelhada no plano da água
    if (this.hasWater && this.fx.reflections && preset.reflectionScale > 0) {
      const level = shared.uWaterLevel!.value as number;
      const mirror = this.mirrorCamera;
      mirror.near = camera.near;
      mirror.far = camera.far;
      mirror.updateProjectionMatrix();
      mirror.position.set(camera.position.x, 2 * level - camera.position.y, camera.position.z);
      mirror.up.set(0, -1, 0);
      mirror.lookAt(CENTER.x, 2 * level - CENTER.y, CENTER.z);
      mirror.updateMatrixWorld(true);
      const bias = new THREE.Matrix4().set(0.5, 0, 0, 0.5, 0, 0.5, 0, 0.5, 0, 0, 0.5, 0.5, 0, 0, 0, 1);
      (shared.uReflMatrix!.value as THREE.Matrix4).copy(bias).multiply(mirror.projectionMatrix).multiply(mirror.matrixWorldInverse);
      shared.uPass!.value = 1;
      (shared.uCamPos!.value as THREE.Vector3).copy(mirror.position);
      // enquanto se desenha para o alvo do reflexo, nenhum material o pode ter como textura
      shared.uReflection!.value = this.blankTexture;
      renderer.setRenderTarget(this.reflectionTarget);
      renderer.setClearColor(0x6f93ae, 1);
      renderer.clear(true, true, false);
      renderer.render(this.scene, mirror);
      shared.uReflection!.value = this.reflectionTarget.texture;
      shared.uPass!.value = 0;
      (shared.uCamPos!.value as THREE.Vector3).copy(camera.position);
    }

    // 3. cena
    renderer.setRenderTarget(this.sceneTarget);
    renderer.setClearColor(FOG_COLOR, 1);
    renderer.clear(true, true, false);
    renderer.render(this.scene, camera);

    // 4. profundidade de campo e vinheta, para o ecrã
    renderer.setRenderTarget(null);
    renderer.render(this.postScene, this.postCamera);
  }

  /** Custo do último frame desenhado: chamadas de desenho, triângulos e resolução. */
  get stats(): { calls: number; triangles: number; width: number; height: number; quality: QualityLevel } {
    const { render } = this.renderer.info;
    return { calls: render.calls, triangles: render.triangles, width: this.sceneTarget.width, height: this.sceneTarget.height, quality: this.quality };
  }

  private swapMaterials(depth: boolean): void {
    for (const layer of this.layers) {
      layer.mesh.material = depth ? layer.depthMaterial : layer.material;
      layer.wallMesh.material = depth ? layer.wallDepthMaterial : layer.wallMaterial;
    }
    this.spriteMesh.material = depth ? this.spriteDepthMaterial : this.spriteMaterial;
    this.pedestal.material = depth ? this.propDepthMaterial : this.pedestalMaterial;
    this.table.visible = !depth;
    this.blobMesh.visible = !depth && (this.fx.ao || this.fx.shadows);
    if (depth) {
      this.decalWasVisible = this.decalMesh.visible;
      this.decalMesh.visible = false;
    } else {
      this.decalMesh.visible = this.decalWasVisible;
    }
  }

  private decalWasVisible = false;

  /**
   * Para o editor: o ponto do ecrã do jogo (em píxeis) e a camada que estão
   * por baixo de uma posição da imagem 3D (nx, ny em -1..1), ou null.
   */
  pickScreenPoint(nx: number, ny: number): { x: number; y: number; layer: number } | null {
    const frame = this.lastFrame;
    const analysis = this.lastAnalysis;
    if (!frame || !analysis || !this.hasScene) return null;
    const origin = this.camera.position.clone();
    const dir = new THREE.Vector3(nx, ny, 0.5).unproject(this.camera).sub(origin).normalize();
    if (dir.y >= -1e-4) return null;
    const tStart = Math.max(0, (72 - origin.y) / dir.y);
    const tEnd = (FLOOR - origin.y) / dir.y;
    const order = analysis.worldOrder;
    for (let t = tStart; t <= tEnd; t += 0.5) {
      const x = origin.x + dir.x * t;
      const y = origin.y + dir.y * t;
      const z = origin.z + dir.z * t;
      if (x < 0 || z < 0 || x >= SCREEN_W || z >= SCREEN_H) continue;
      for (let k = order.length - 1; k >= 0; k--) {
        const bg = order[k]!;
        const grid = frame.grids[bg]!;
        const cx = Math.floor((x + grid.offX) / 8);
        const cy = Math.floor((z + grid.offY) / 8);
        const o = (cy * GRID_W + cx) * CELL_FIELDS;
        const cells = this.layers[bg]!.cells;
        if (cells[o + CELL_PRESENT] !== 1) continue;
        const top = cells[o + CELL_TOP]! + k * 0.05;
        const base = cells[o + CELL_BASE]!;
        if (y <= top && (base <= 0 || y >= base)) {
          return { x: Math.floor(x), y: Math.floor(z), layer: bg };
        }
      }
    }
    return null;
  }

  /** Posição na imagem (-1..1) de um ponto do ecrã do jogo a uma dada cota; para o editor. */
  projectScreenPoint(x: number, y: number, height: number): { nx: number; ny: number } {
    const p = new THREE.Vector3(x, height, y).project(this.camera);
    return { nx: p.x, ny: p.y };
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.sprites.dispose();
    this.occluderTex.dispose();
    this.shadowTarget.dispose();
    this.sceneTarget.dispose();
    this.reflectionTarget.dispose();
    for (const layer of this.layers) {
      layer.material.dispose();
      layer.depthMaterial.dispose();
      layer.wallMaterial.dispose();
      layer.wallDepthMaterial.dispose();
      layer.walls.dispose();
      layer.colorTex?.dispose();
      layer.cellTex?.dispose();
    }
    this.renderer.dispose();
  }
}
