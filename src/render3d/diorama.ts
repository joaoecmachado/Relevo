/**
 * O diorama: a cena 3D reconstruída a partir do frame descodificado.
 *
 * Cada camada do mundo é uma grelha de blocos cuja altura vem de uma textura
 * de dados (uma célula por tile) e cuja cor vem da própria camada do jogo,
 * descodificada da VRAM. Os sprites são planos verticais.
 *
 * Há duas câmaras sobre a mesma cena:
 *  - "maqueta": o ecrã do jogo como uma maqueta em cima de uma mesa, vista de
 *    cima e à volta;
 *  - "perto": baixa, atrás da personagem, a olhar para o horizonte. Aqui o
 *    mundo não acaba no ecrã (se o perfil disser que o jogo tem o mapa todo em
 *    memória), há céu, relva em lâminas e névoa ao longe.
 *
 * Quatro passagens por frame: mapa de sombras, reflexo para a água, cena, e
 * profundidade de campo.
 */
import * as THREE from 'three';
import type { FrameDecoder, LayerPick } from '../ppu/frame';
import { GRID_H, GRID_W, TEX_H, TEX_W } from '../ppu/layers';
import type { LayerGrid } from '../ppu/layers';
import { SCREEN_H, SCREEN_W } from '../ppu/snapshot';
import type { VideoSnapshot } from '../ppu/snapshot';
import { CELL_BASE, CELL_FIELDS, CELL_MATERIAL, CELL_PRESENT, CELL_TOP } from '../scene/analysis';
import type { SceneAnalysis } from '../scene/analysis';
import { PlayerTracker } from '../scene/player';
import { MATERIAL_ID } from '../scene/profile';
import type { Effects } from '../settings';
import { PerimeterWalls } from './perimeter';
import {
  APRON_FRAGMENT, BLOB_FRAGMENT, BLOB_VERTEX, DECAL_FRAGMENT, DECAL_VERTEX, DEPTH_ONLY_FRAGMENT, GRASS_FRAGMENT, GRASS_VERTEX,
  POST_FRAGMENT, POST_VERTEX, PROP_FRAGMENT, PROP_VERTEX, SKY_FRAGMENT, SKY_VERTEX, SPRITE_DEPTH_FRAGMENT, SPRITE_FRAGMENT,
  SPRITE_VERTEX, TERRAIN_DEPTH_FRAGMENT, TERRAIN_FRAGMENT, TERRAIN_VERTEX, WALL_VERTEX,
} from './shaders';
import { ATLAS_SIZE, SpriteBatch } from './spritebatch';

export type CameraMode = 'model' | 'follow';

/** Cota do fundo da camada de terra e da mesa onde a maqueta assenta. */
const FLOOR = -8;
const TABLE_Y = -22;
const CENTER = new THREE.Vector3(SCREEN_W / 2, 4, SCREEN_H / 2 + 4);
const DEFAULT_PITCH = 0.9;
/** Maqueta: cor da névoa e do fundo para lá da mesa, um verde-acinzentado claro. */
const FOG_COLOR = 0x4a7570;
const FOV = 24;

/** Câmara de perto: medidas em píxeis do jogo, que são as unidades do mundo. */
const NEAR_FOV = 50;
/** A andar para norte ou parada: baixa, atrás da personagem. */
const NEAR_BACK = 100;
const NEAR_HEIGHT = 38;
const NEAR_AHEAD = 90;
/** A andar para a câmara: sobe e afasta-se, para se ver para onde a personagem vai. */
const FAR_BACK = 150;
const FAR_HEIGHT = 86;
const FAR_AHEAD = 4;
const NEAR_LOOK = 20;
const FAR_LOOK = 12;
/** Quanto a câmara se desvia para o lado para onde a personagem anda. */
const LEAD = 24;
/** Céu limpo: azul no alto, quase branco junto ao horizonte; a névoa é a cor do horizonte. */
const SKY_ZENITH = 0x2d6bd0;
const SKY_HORIZON = 0xb9d6ef;
const HAZE = 0xbcd6ea;
/** Células de lado do bloco de relva que acompanha a câmara. */
const GRASS_BLOCK = 31;

type QualityLevel = 'high' | 'medium' | 'low';

interface QualityPreset {
  maxPixelRatio: number;
  maxWidth: number;
  shadowSize: number;
  shadowTaps: number;
  dofTaps: number;
  reflectionScale: number;
  samples: number;
  /** Lâminas de relva por tile, na câmara de perto. */
  blades: number;
  anisotropy: number;
}

const QUALITY: Record<QualityLevel, QualityPreset> = {
  high: { maxPixelRatio: 2, maxWidth: 1920, shadowSize: 2048, shadowTaps: 16, dofTaps: 20, reflectionScale: 0.5, samples: 4, blades: 44, anisotropy: 8 },
  medium: { maxPixelRatio: 1.5, maxWidth: 1280, shadowSize: 1024, shadowTaps: 9, dofTaps: 12, reflectionScale: 0.4, samples: 0, blades: 24, anisotropy: 4 },
  low: { maxPixelRatio: 1, maxWidth: 960, shadowSize: 1024, shadowTaps: 4, dofTaps: 0, reflectionScale: 0, samples: 0, blades: 0, anisotropy: 1 },
};

type Uniform<T> = { value: T };

interface TerrainLayer {
  /** Os topos das células. */
  mesh: THREE.Mesh;
  /** As paredes pela grelha de tiles: só na camada do chão. */
  sideMesh: THREE.Mesh;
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
  /** O que já foi enviado para a placa: só se volta a enviar quando muda. */
  seenGrid: number;
  seenCells: number;
  seenBase: boolean;
  filterDirty: boolean;
}

/**
 * A grelha do terreno: os topos de todas as células numa geometria e as
 * quatro paredes de cada uma noutra, linha a linha, para se poder desenhar só
 * um intervalo de linhas.
 */
function buildTerrainGeometry(): { tops: THREE.BufferGeometry; sides: THREE.BufferGeometry } {
  const cells = GRID_W * GRID_H;
  const inset = 0.01;
  const make = (vertsPerCell: number) => ({
    position: new Float32Array(cells * vertsPerCell * 3),
    normal: new Float32Array(cells * vertsPerCell * 3),
    uv: new Float32Array(cells * vertsPerCell * 2),
    cell: new Float32Array(cells * vertsPerCell * 2),
    index: new Uint32Array(cells * (vertsPerCell / 4) * 6),
    v: 0,
    i: 0,
  });
  type Buffers = ReturnType<typeof make>;
  const top = make(4);
  const side = make(16);
  const push = (b: Buffers, x: number, y: number, z: number, nx: number, ny: number, nz: number, u: number, w: number, cx: number, cy: number) => {
    b.position.set([x, y, z], b.v * 3);
    b.normal.set([nx, ny, nz], b.v * 3);
    b.uv.set([u, w], b.v * 2);
    b.cell.set([cx, cy], b.v * 2);
    b.v++;
  };
  const quad = (b: Buffers) => {
    const a = b.v - 4;
    b.index.set([a, a + 1, a + 2, a, a + 2, a + 3], b.i);
    b.i += 6;
  };
  for (let cy = 0; cy < GRID_H; cy++) {
    for (let cx = 0; cx < GRID_W; cx++) {
      const x0 = cx * 8;
      const x1 = x0 + 8;
      const z0 = cy * 8;
      const z1 = z0 + 8;
      // topo (visto de cima, sentido anti-horário)
      push(top, x0, 1, z0, 0, 1, 0, x0 + inset, z0 + inset, cx, cy);
      push(top, x0, 1, z1, 0, 1, 0, x0 + inset, z1 - inset, cx, cy);
      push(top, x1, 1, z1, 0, 1, 0, x1 - inset, z1 - inset, cx, cy);
      push(top, x1, 1, z0, 0, 1, 0, x1 - inset, z0 + inset, cx, cy);
      quad(top);
      // parede sul: a cor vem da última linha de píxeis do tile
      push(side, x0, 0, z1, 0, 0, 1, x0 + inset, z1 - 0.5, cx, cy);
      push(side, x1, 0, z1, 0, 0, 1, x1 - inset, z1 - 0.5, cx, cy);
      push(side, x1, 1, z1, 0, 0, 1, x1 - inset, z1 - 0.5, cx, cy);
      push(side, x0, 1, z1, 0, 0, 1, x0 + inset, z1 - 0.5, cx, cy);
      quad(side);
      // parede norte
      push(side, x1, 0, z0, 0, 0, -1, x1 - inset, z0 + 0.5, cx, cy);
      push(side, x0, 0, z0, 0, 0, -1, x0 + inset, z0 + 0.5, cx, cy);
      push(side, x0, 1, z0, 0, 0, -1, x0 + inset, z0 + 0.5, cx, cy);
      push(side, x1, 1, z0, 0, 0, -1, x1 - inset, z0 + 0.5, cx, cy);
      quad(side);
      // parede este
      push(side, x1, 0, z1, 1, 0, 0, x1 - 0.5, z1 - inset, cx, cy);
      push(side, x1, 0, z0, 1, 0, 0, x1 - 0.5, z0 + inset, cx, cy);
      push(side, x1, 1, z0, 1, 0, 0, x1 - 0.5, z0 + inset, cx, cy);
      push(side, x1, 1, z1, 1, 0, 0, x1 - 0.5, z1 - inset, cx, cy);
      quad(side);
      // parede oeste
      push(side, x0, 0, z0, -1, 0, 0, x0 + 0.5, z0 + inset, cx, cy);
      push(side, x0, 0, z1, -1, 0, 0, x0 + 0.5, z1 - inset, cx, cy);
      push(side, x0, 1, z1, -1, 0, 0, x0 + 0.5, z1 - inset, cx, cy);
      push(side, x0, 1, z0, -1, 0, 0, x0 + 0.5, z0 + inset, cx, cy);
      quad(side);
    }
  }
  const finish = (b: Buffers) => {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(b.position, 3));
    geometry.setAttribute('normal', new THREE.BufferAttribute(b.normal, 3));
    geometry.setAttribute('uv', new THREE.BufferAttribute(b.uv, 2));
    geometry.setAttribute('aCell', new THREE.BufferAttribute(b.cell, 2));
    geometry.setIndex(new THREE.BufferAttribute(b.index, 1));
    return geometry;
  };
  return { tops: finish(top), sides: finish(side) };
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

const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
/** Fração do caminho a andar num passo de `dt` segundos, para um alisamento com a rapidez dada. */
const ease = (dt: number, rate: number) => 1 - Math.exp(-dt * rate);
const srgbToLinear = (c: number) => (c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4));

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
  private readonly topsGeometry: THREE.BufferGeometry;
  private readonly sidesGeometry: THREE.BufferGeometry;
  private readonly sprites = new SpriteBatch();
  private readonly spriteMesh: THREE.Mesh;
  private readonly spriteMaterial: THREE.ShaderMaterial;
  private readonly spriteDepthMaterial: THREE.ShaderMaterial;
  private readonly spriteUniforms: Record<string, Uniform<unknown>>;
  private readonly blobMesh: THREE.Mesh;
  private readonly decalMesh: THREE.Mesh;
  private readonly table: THREE.Mesh;
  private readonly pedestal: THREE.Mesh;
  private readonly pedestalMaterial: THREE.ShaderMaterial;
  private readonly propDepthMaterial: THREE.ShaderMaterial;
  private readonly sky: THREE.Mesh;
  private readonly skyUniforms: Record<string, Uniform<unknown>>;
  private readonly apron: THREE.Mesh;
  private readonly grass: THREE.Mesh;
  private readonly grassGeometry: THREE.InstancedBufferGeometry;
  private readonly grassUniforms: Record<string, Uniform<unknown>>;

  private readonly blankTexture = dataTexture(new Uint32Array([0xff000000]), 1, 1);
  /** Oclusão entre camadas: um texel por tile da camada do chão (ver layeredAo no shader). */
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
  private occluderKey = '';
  private readonly underPixels = new Uint32Array(SCREEN_W * SCREEN_H);
  private readonly betweenPixels = new Uint32Array(SCREEN_W * SCREEN_H);
  private readonly underTex = dataTexture(this.underPixels, SCREEN_W, SCREEN_H);
  private readonly betweenTex = dataTexture(this.betweenPixels, SCREEN_W, SCREEN_H);

  private fx: Effects = { shadows: true, ao: true, reflections: true, wind: true, fog: true, dof: true, modern: true };
  private quality: QualityLevel = 'high';
  private mode: CameraMode = 'model';
  private cssWidth = 480;
  private cssHeight = 320;
  private dpr = 1;
  private sunAzimuth = 315;
  private sunElevation = 52;
  private hasWater = false;
  private hasScene = false;
  private lastFrame: FrameDecoder | null = null;
  private lastAnalysis: SceneAnalysis | null = null;
  private disposed = false;
  private maxAnisotropy = 1;

  // maqueta
  private azimuth = 0;
  private pitch = DEFAULT_PITCH;
  private zoomFactor = 1;
  private distance = 700;

  // câmara de perto
  private readonly tracker = new PlayerTracker();
  /** Onde a personagem está (pés), no mundo; e onde a câmara acha que está, alisado. */
  private readonly playerGoal = new THREE.Vector3(SCREEN_W / 2, 0, SCREEN_H / 2 + 6);
  private readonly player = new THREE.Vector3(SCREEN_W / 2, 0, SCREEN_H / 2 + 6);
  private playerHeight = 16;
  private readonly lookAt = new THREE.Vector3();
  private nearAzimuth = 0;
  private nearTilt = 1;
  private nearZoom = 1;
  /** 0 = baixa, atrás; 1 = afastada e alta. O alvo muda com o andar da personagem. */
  private craneGoal = 0;
  private crane = 0;
  private leadGoal = 0;
  private lead = 0;
  private lastScrollX = -1;
  private lastScrollY = -1;
  private lastScrollLayer = -1;
  private lastRenderMs = 0;
  /** O mundo desenhado vai para lá do ecrã do jogo. */
  private wide = false;
  private groundKey = '';
  private fogFar = 420;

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
    this.maxAnisotropy = this.renderer.capabilities.getMaxAnisotropy();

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
      uBounds: { value: new THREE.Vector4(0, 0, SCREEN_W, SCREEN_H) },
      uReveal: { value: new THREE.Vector4(0, 0, 1, 0) },
      uRevealPlane: { value: new THREE.Vector3(0, 1, 0) },
      uRevealY: { value: 0 },
      uGroundColor: { value: new THREE.Color(0.16, 0.3, 0.1) },
    };

    this.shadowTarget = this.makeShadowTarget(2048);
    this.sceneTarget = this.makeSceneTarget(480, 320, 4);
    this.reflectionTarget = this.makeColorTarget(240, 160);
    this.shared.uShadowMap!.value = this.shadowTarget.depthTexture;
    this.shared.uReflection!.value = this.reflectionTarget.texture;

    // camadas do mundo
    const { tops, sides } = buildTerrainGeometry();
    this.topsGeometry = tops;
    this.sidesGeometry = sides;
    for (let i = 0; i < 4; i++) {
      const uniforms: Record<string, Uniform<unknown>> = {
        ...this.shared,
        uColor: { value: null },
        uCells: { value: null },
        uUnder: { value: this.underTex },
        uOccluders: { value: this.occluderTex },
        uOccOrigin: { value: new THREE.Vector2() },
        uColorSize: { value: new THREE.Vector2(TEX_W, TEX_H) },
        uGrid: { value: new THREE.Vector2(GRID_W, GRID_H) },
        uOffset: { value: new THREE.Vector2() },
        uScroll: { value: new THREE.Vector2() },
        uLift: { value: 0 },
        uFloor: { value: 0 },
        uIsBase: { value: 0 },
        uTileWalls: { value: 1 },
        uAo: { value: 1 },
        uReflections: { value: 1 },
        uSoft: { value: 0 },
      };
      const depthOptions = { side: THREE.DoubleSide, colorWrite: false, polygonOffset: true, polygonOffsetFactor: 1.5, polygonOffsetUnits: 2 };
      const material = new THREE.ShaderMaterial({ uniforms, vertexShader: TERRAIN_VERTEX, fragmentShader: TERRAIN_FRAGMENT, side: THREE.DoubleSide });
      const depthMaterial = new THREE.ShaderMaterial({ uniforms, vertexShader: TERRAIN_VERTEX, fragmentShader: TERRAIN_DEPTH_FRAGMENT, ...depthOptions });
      const mesh = new THREE.Mesh(tops, material);
      const sideMesh = new THREE.Mesh(sides, material);
      const walls = new PerimeterWalls();
      const wallMaterial = new THREE.ShaderMaterial({ uniforms, vertexShader: WALL_VERTEX, fragmentShader: TERRAIN_FRAGMENT, side: THREE.DoubleSide });
      const wallDepthMaterial = new THREE.ShaderMaterial({ uniforms, vertexShader: WALL_VERTEX, fragmentShader: TERRAIN_DEPTH_FRAGMENT, ...depthOptions });
      const wallMesh = new THREE.Mesh(walls.geometry, wallMaterial);
      for (const m of [mesh, sideMesh, wallMesh]) {
        m.frustumCulled = false;
        m.visible = false;
        this.scene.add(m);
      }
      this.layers.push({
        mesh, sideMesh, material, depthMaterial, walls, wallMesh, wallMaterial, wallDepthMaterial,
        colorTex: null, cellTex: null, cells: new Float32Array(GRID_W * GRID_H * CELL_FIELDS), uniforms,
        seenGrid: -1, seenCells: -1, seenBase: false, filterDirty: true,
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
        uniforms: { uStrength: { value: 0.42 }, uPass: this.shared.uPass!, uWaterLevel: this.shared.uWaterLevel!, uBounds: this.shared.uBounds! },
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
    this.spriteUniforms = {
      ...this.shared,
      uAtlas: { value: this.sprites.atlas },
      uAtlasSize: { value: new THREE.Vector2(ATLAS_SIZE, ATLAS_SIZE) },
      uSpriteScale: { value: 1.22 },
      uOutline: { value: 1 },
      uOutlineColor: { value: new THREE.Color(0x0e0d12) },
    };
    this.spriteMaterial = new THREE.ShaderMaterial({ uniforms: this.spriteUniforms, vertexShader: SPRITE_VERTEX, fragmentShader: SPRITE_FRAGMENT, side: THREE.DoubleSide });
    this.spriteDepthMaterial = new THREE.ShaderMaterial({
      uniforms: this.spriteUniforms,
      vertexShader: SPRITE_VERTEX,
      fragmentShader: SPRITE_DEPTH_FRAGMENT,
      side: THREE.DoubleSide,
      colorWrite: false,
    });
    this.spriteMesh = new THREE.Mesh(this.sprites.geometry, this.spriteMaterial);
    this.spriteMesh.frustumCulled = false;
    this.spriteMesh.renderOrder = 2;
    this.scene.add(this.spriteMesh);

    // a base de cartão e a mesa de corte (só na maqueta)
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

    // o céu, o chão para lá do mundo e a relva (só na câmara de perto)
    this.skyUniforms = {
      ...this.shared,
      uZenith: { value: new THREE.Color(SKY_ZENITH) },
      uHorizon: { value: new THREE.Color(SKY_HORIZON) },
      uClouds: { value: 1 },
    };
    this.sky = new THREE.Mesh(
      new THREE.IcosahedronGeometry(1, 3),
      new THREE.ShaderMaterial({ uniforms: this.skyUniforms, vertexShader: SKY_VERTEX, fragmentShader: SKY_FRAGMENT, side: THREE.BackSide, depthTest: false, depthWrite: false }),
    );
    this.sky.frustumCulled = false;
    this.sky.renderOrder = -100;
    this.sky.visible = false;
    this.scene.add(this.sky);

    const apronGeometry = new THREE.PlaneGeometry(16000, 16000);
    apronGeometry.rotateX(-Math.PI / 2);
    this.apron = new THREE.Mesh(
      apronGeometry,
      new THREE.ShaderMaterial({ uniforms: { ...this.shared, uScroll: { value: new THREE.Vector2() } }, vertexShader: PROP_VERTEX, fragmentShader: APRON_FRAGMENT }),
    );
    this.apron.position.set(SCREEN_W / 2, -0.06, SCREEN_H / 2);
    this.apron.frustumCulled = false;
    this.apron.renderOrder = -6;
    this.apron.visible = false;
    this.scene.add(this.apron);

    // uma lâmina: dois troços que estreitam até à ponta
    this.grassGeometry = new THREE.InstancedBufferGeometry();
    this.grassGeometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, 0, 0, 1, 0, 0, -1, 0.5, 0, 1, 0.5, 0, 0, 1, 0]), 3));
    this.grassGeometry.setIndex([0, 1, 2, 1, 3, 2, 2, 3, 4]);
    this.grassGeometry.instanceCount = 0;
    this.grassUniforms = {
      ...this.shared,
      uCells: { value: null },
      uColor: { value: null },
      uOccluders: { value: this.occluderTex },
      uOffset: { value: new THREE.Vector2() },
      uGrid: { value: new THREE.Vector2(GRID_W, GRID_H) },
      uPerCell: { value: 1 },
      uBladeHeight: { value: 3.6 },
      uBladeFar: { value: 230 },
      uBlockOrigin: { value: new THREE.Vector2() },
      uBlockSide: { value: GRASS_BLOCK },
      uMapOrigin: { value: new THREE.Vector2() },
    };
    this.grass = new THREE.Mesh(
      this.grassGeometry,
      new THREE.ShaderMaterial({ uniforms: this.grassUniforms, vertexShader: GRASS_VERTEX, fragmentShader: GRASS_FRAGMENT, side: THREE.DoubleSide }),
    );
    this.grass.frustumCulled = false;
    this.grass.visible = false;
    this.scene.add(this.grass);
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
    this.applyMode();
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
    for (const layer of this.layers) layer.filterDirty = true;
    this.applySize();
  }

  setEffects(fx: Effects): void {
    this.fx = { ...fx };
    this.applyEffects();
  }

  private applyEffects(): void {
    const preset = QUALITY[this.quality];
    const { fx } = this;
    const near = this.mode === 'follow';
    this.shared.uShadowOn!.value = fx.shadows ? 1 : 0;
    this.shared.uWind!.value = fx.wind ? 1 : 0;
    for (const layer of this.layers) {
      layer.uniforms.uAo!.value = fx.ao ? 1 : 0;
      layer.uniforms.uReflections!.value = fx.reflections && preset.reflectionScale > 0 ? 1 : 0;
    }
    this.blobMesh.visible = fx.ao || fx.shadows;
    const dof = fx.dof && preset.dofTaps > 0;
    this.postUniforms.uTaps!.value = dof ? preset.dofTaps : 1;
    // de perto o desfoque é leve: só amacia o primeiro plano e o fundo
    this.postUniforms.uMaxBlur!.value = dof ? Math.max(2, this.sceneTarget.height * (near ? 0.0042 : 0.0085)) : 0;
    this.grassGeometry.instanceCount = GRASS_BLOCK * GRASS_BLOCK * preset.blades;
    this.grassUniforms.uPerCell!.value = Math.max(1, preset.blades);
    this.applyFog();
  }

  /** Câmara: 'model' é a maqueta vista de cima; 'follow' fica baixa, atrás da personagem. */
  setCamera(mode: CameraMode): void {
    if (mode === this.mode) return;
    this.mode = mode;
    this.applyMode();
  }

  get cameraMode(): CameraMode {
    return this.mode;
  }

  private applyMode(): void {
    const near = this.mode === 'follow';
    this.pedestal.visible = !near;
    this.table.visible = !near;
    this.sky.visible = near;
    this.apron.visible = near;
    for (const layer of this.layers) {
      layer.uniforms.uSoft!.value = near ? 1 : 0;
      layer.filterDirty = true;
    }
    // na maqueta os sprites são esticados para compensar a vista de cima
    this.spriteUniforms.uSpriteScale!.value = near ? 1.08 : 1.22;
    // e o contorno, que de perto ficaria uma risca grossa, afina
    this.spriteUniforms.uOutline!.value = near ? 0.4 : 1;
    (this.shared.uFogColor!.value as THREE.Color).set(near ? HAZE : FOG_COLOR);
    this.postUniforms.uVignette!.value = near ? 0.16 : 0.34;
    this.camera.fov = this.mirrorCamera.fov = near ? NEAR_FOV : FOV;
    // a câmara salta logo para o sítio: não atravessa a cena a voar
    this.player.copy(this.playerGoal);
    this.crane = this.craneGoal;
    this.lead = this.leadGoal;
    if (!near) {
      (this.shared.uBounds!.value as THREE.Vector4).set(0, 0, SCREEN_W, SCREEN_H);
      (this.shared.uReveal!.value as THREE.Vector4).w = 0;
      this.wide = false;
    }
    this.applyEffects();
    this.setSun(this.sunAzimuth, this.sunElevation);
    this.updateCamera();
  }

  /** Direção do sol: azimute em graus (0 = norte, 90 = este) e altura acima do horizonte. */
  setSun(azimuthDeg: number, elevationDeg: number): void {
    this.sunAzimuth = azimuthDeg;
    this.sunElevation = Math.min(85, Math.max(15, elevationDeg));
    const az = (azimuthDeg * Math.PI) / 180;
    const el = (this.sunElevation * Math.PI) / 180;
    const dir = this.shared.uSunDir!.value as THREE.Vector3;
    dir.set(Math.cos(el) * Math.sin(az), Math.sin(el), -Math.cos(el) * Math.cos(az)).normalize();
    this.fitLight();
  }

  private readonly lightBox = { min: new THREE.Vector3(), max: new THREE.Vector3() };
  private readonly lightCenter = new THREE.Vector3();
  private readonly lightMin = new THREE.Vector3();
  private readonly lightMax = new THREE.Vector3();
  private readonly lightPoint = new THREE.Vector3();
  /** De coordenadas de recorte (-1..1) para coordenadas de textura (0..1). */
  private readonly biasMatrix = new THREE.Matrix4().set(0.5, 0, 0, 0.5, 0, 0.5, 0, 0.5, 0, 0, 0.5, 0.5, 0, 0, 0, 1);

  /**
   * Câmara de luz ortográfica ajustada ao que se vê: na maqueta, a maqueta e
   * a sombra que projeta na mesa; de perto, uma caixa à volta da personagem
   * que chega até onde a névoa ainda deixa ver sombras.
   */
  private fitLight(): void {
    const dir = this.shared.uSunDir!.value as THREE.Vector3;
    const el = (this.sunElevation * Math.PI) / 180;
    const { min: boxMin, max: boxMax } = this.lightBox;
    const center = this.lightCenter;
    if (this.mode === 'follow') {
      // presa a passos de 16 px para as sombras não tremerem com a câmara
      const px = Math.round(this.player.x / 16) * 16;
      const pz = Math.round(this.player.z / 16) * 16;
      const sin = Math.sin(this.nearAzimuth);
      const cos = Math.cos(this.nearAzimuth);
      center.set(px - sin * 60, 8, pz - cos * 60);
      boxMin.set(center.x - 215, FLOOR, center.z - 215);
      boxMax.set(center.x + 215, 72, center.z + 215);
    } else {
      const reach = Math.min(220, 90 / Math.tan(el)) + 12;
      center.copy(CENTER);
      boxMin.set(-reach, TABLE_Y, -reach);
      boxMax.set(SCREEN_W + reach, 70, SCREEN_H + reach);
    }
    const light = this.lightCamera;
    light.position.copy(center).addScaledVector(dir, 900);
    light.up.set(0, 1, 0);
    light.lookAt(center);
    light.updateMatrixWorld(true);
    const inverse = light.matrixWorldInverse.copy(light.matrixWorld).invert();
    const min = this.lightMin.set(Infinity, Infinity, Infinity);
    const max = this.lightMax.set(-Infinity, -Infinity, -Infinity);
    const p = this.lightPoint;
    for (let corner = 0; corner < 8; corner++) {
      p.set(corner & 1 ? boxMax.x : boxMin.x, corner & 2 ? boxMax.y : boxMin.y, corner & 4 ? boxMax.z : boxMin.z).applyMatrix4(inverse);
      min.min(p);
      max.max(p);
    }
    light.left = min.x;
    light.right = max.x;
    light.bottom = min.y;
    light.top = max.y;
    light.near = -max.z - 5;
    light.far = -min.z + 5;
    light.updateProjectionMatrix();
    (this.shared.uShadowMatrix!.value as THREE.Matrix4).copy(this.biasMatrix).multiply(light.projectionMatrix).multiply(light.matrixWorldInverse);
  }

  // ----------------------------------------------------------------- câmara

  orbit(deltaAzimuth: number, deltaPitch: number): void {
    if (this.mode === 'follow') {
      this.nearAzimuth = clamp(this.nearAzimuth - deltaAzimuth, -0.75, 0.75);
      this.nearTilt = clamp(this.nearTilt * Math.exp(deltaPitch * 1.6), 0.45, 3.2);
    } else {
      this.azimuth = Math.min(1.25, Math.max(-1.25, this.azimuth - deltaAzimuth));
      this.pitch = Math.min(1.45, Math.max(0.38, this.pitch + deltaPitch));
    }
    this.updateCamera();
  }

  zoom(factor: number): void {
    if (this.mode === 'follow') this.nearZoom = clamp(this.nearZoom * factor, 0.6, 2.2);
    else this.zoomFactor = Math.min(1.9, Math.max(0.55, this.zoomFactor * factor));
    this.updateCamera();
  }

  resetCamera(): void {
    if (this.mode === 'follow') {
      this.nearAzimuth = 0;
      this.nearTilt = 1;
      this.nearZoom = 1;
    } else {
      this.azimuth = 0;
      this.pitch = DEFAULT_PITCH;
      this.zoomFactor = 1;
    }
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
    if (this.mode === 'follow') this.updateNearCamera();
    else this.updateModelCamera();
  }

  private updateModelCamera(): void {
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
    this.lookAt.copy(CENTER);
    (this.shared.uCamPos!.value as THREE.Vector3).copy(camera.position);
    this.postUniforms.uNear!.value = camera.near;
    this.postUniforms.uFar!.value = camera.far;
    this.postUniforms.uFocus!.value = this.distance;
    this.postUniforms.uFocusBand!.value = 24;
    this.postUniforms.uFocusRange!.value = 150;
    this.applyFog();
  }

  /**
   * A câmara de perto olha sempre para o mesmo lado (norte, salvo o que se
   * rodar à mão): os sprites são desenhos de frente, de costas e de lado, e só
   * batem certo vistos de sul. O que muda com o andar da personagem é a
   * distância e a altura, e um desvio para o lado para onde ela vai.
   */
  private updateNearCamera(): void {
    const camera = this.camera;
    const c = this.crane;
    const back = lerp(NEAR_BACK, FAR_BACK, c) * this.nearZoom;
    const height = Math.max(7, lerp(NEAR_HEIGHT, FAR_HEIGHT, c) * this.nearZoom * this.nearTilt);
    const ahead = lerp(NEAR_AHEAD, FAR_AHEAD, c);
    const sin = Math.sin(this.nearAzimuth);
    const cos = Math.cos(this.nearAzimuth);
    const p = this.player;
    // direita da câmara no chão: (cos, -sin); para a frente: (-sin, -cos)
    const cx = p.x + cos * this.lead;
    const cz = p.z - sin * this.lead;
    camera.near = 3;
    camera.far = 7000;
    camera.updateProjectionMatrix();
    camera.position.set(cx + sin * back, p.y + height, cz + cos * back);
    camera.up.set(0, 1, 0);
    this.lookAt.set(cx - sin * ahead, p.y + lerp(NEAR_LOOK, FAR_LOOK, c), cz - cos * ahead);
    camera.lookAt(this.lookAt);
    camera.updateMatrixWorld(true);
    (this.shared.uCamPos!.value as THREE.Vector3).copy(camera.position);
    this.postUniforms.uNear!.value = camera.near;
    this.postUniforms.uFar!.value = camera.far;
    this.postUniforms.uFocus!.value = camera.position.distanceTo(p);
    this.postUniforms.uFocusBand!.value = 70;
    this.postUniforms.uFocusRange!.value = 420;
    this.applyFog();
  }

  /**
   * Névoa. Na maqueta começa a meio dela: a frente fica nítida e o fundo
   * ganha ar. De perto mede-se até onde o mundo conhecido chega à frente da
   * câmara e a névoa fecha aí: onde o jogo deixa de dizer o que há, há bruma.
   */
  private applyFog(): void {
    if (this.mode !== 'follow') {
      this.shared.uFogStart!.value = this.distance - 30;
      this.shared.uFogDensity!.value = this.fx.fog ? 0.0026 : 0.0002;
      return;
    }
    const start = this.fogFar * 0.45;
    this.shared.uFogStart!.value = start;
    this.shared.uFogDensity!.value = (this.fx.fog ? 0.85 : 0.1) / (this.fogFar - start);
  }

  /** Distância, ao longo do chão e para a frente da câmara, até à borda do mundo desenhado. */
  private measureFogFar(): number {
    const b = this.shared.uBounds!.value as THREE.Vector4;
    const origin = this.camera.position;
    const dx = -Math.sin(this.nearAzimuth);
    const dz = -Math.cos(this.nearAzimuth);
    let t = Infinity;
    if (dx > 1e-4) t = Math.min(t, (b.z - origin.x) / dx);
    else if (dx < -1e-4) t = Math.min(t, (b.x - origin.x) / dx);
    if (dz > 1e-4) t = Math.min(t, (b.w - origin.z) / dz);
    else if (dz < -1e-4) t = Math.min(t, (b.y - origin.z) / dz);
    return clamp(t, 150, 440);
  }

  // ------------------------------------------------------------------ cena

  /** Atualiza a cena a partir de um frame reconhecido. */
  update(frame: FrameDecoder, analysis: SceneAnalysis, snapshot: VideoSnapshot): void {
    this.lastFrame = frame;
    this.lastAnalysis = analysis;
    const near = this.mode === 'follow';
    const order = analysis.worldOrder;
    for (const layer of this.layers) {
      layer.mesh.visible = false;
      layer.sideMesh.visible = false;
      layer.wallMesh.visible = false;
    }

    let rowsFrom = GRID_H;
    let rowsTo = 0;
    order.forEach((bg, k) => {
      const layer = this.layers[bg]!;
      const grid = frame.grids[bg]!;
      const cells = layer.cells;
      const isBase = k === 0;
      const cellsChanged = layer.seenCells !== analysis.cellsVersion[bg] || layer.seenBase !== isBase;
      const gridChanged = layer.seenGrid !== grid.version;
      if (cellsChanged) {
        cells.set(analysis.cells[bg]!);
        if (isBase) {
          // a camada de trás é o chão: não tem buracos. Onde o jogo não desenha
          // nada (ou desenha texto) fica plano, com o que está por trás pintado.
          const ui = analysis.uiCells[bg]!;
          for (let cy = grid.y0; cy < grid.y1; cy++) {
            for (let cx = grid.x0; cx < grid.x1; cx++) {
              const c = cy * GRID_W + cx;
              const o = c * CELL_FIELDS;
              if (cells[o + CELL_PRESENT]) continue;
              cells[o + CELL_PRESENT] = ui[c] ? 2 : 1;
              cells[o + CELL_TOP] = 0;
              cells[o + CELL_BASE] = 0;
              cells[o + CELL_MATERIAL] = 0;
            }
          }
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
        layer.filterDirty = true;
      }
      // só mudaram algumas células desde o que já está na placa (tiles animados)?
      const partial = gridChanged && grid.dirtyCount >= 0 && layer.seenGrid === grid.version - 1 && !layer.filterDirty;
      if (layer.filterDirty) this.applyFilter(layer);
      if (gridChanged || layer.filterDirty) layer.colorTex.needsUpdate = true;
      if (cellsChanged) layer.cellTex!.needsUpdate = true;
      if (!isBase && (cellsChanged || (gridChanged && (!partial || this.anyDirtyRaised(grid, cells))))) {
        // camadas por cima do chão têm transparência: as paredes seguem o desenho
        layer.walls.build(grid, cells);
      }
      layer.seenCells = analysis.cellsVersion[bg]!;
      layer.seenGrid = grid.version;
      layer.seenBase = isBase;
      layer.filterDirty = false;

      const bgRegs = frame.regs.bgs[bg]!;
      (layer.uniforms.uOffset!.value as THREE.Vector2).set(-grid.offX, -grid.offY);
      (layer.uniforms.uScroll!.value as THREE.Vector2).set(bgRegs.hofs, bgRegs.vofs);
      layer.uniforms.uLift!.value = k * 0.05;
      layer.uniforms.uIsBase!.value = isBase ? 1 : 0;
      layer.uniforms.uFloor!.value = isBase ? FLOOR : 0;
      layer.uniforms.uTileWalls!.value = isBase ? 1 : 0;
      layer.mesh.renderOrder = -4 + k;
      layer.mesh.visible = true;
      layer.sideMesh.renderOrder = -4 + k;
      layer.sideMesh.visible = isBase;
      layer.wallMesh.renderOrder = -4 + k;
      layer.wallMesh.visible = !isBase && layer.walls.quads > 0;
      // linhas da grelha que vale a pena desenhar: de perto todas as que há, na maqueta as do ecrã
      rowsFrom = Math.min(rowsFrom, near ? grid.y0 : grid.sy0);
      rowsTo = Math.max(rowsTo, near ? grid.y1 : grid.sy1);
    });
    if (rowsTo > rowsFrom) {
      this.topsGeometry.setDrawRange(rowsFrom * GRID_W * 6, (rowsTo - rowsFrom) * GRID_W * 6);
      this.sidesGeometry.setDrawRange(rowsFrom * GRID_W * 24, (rowsTo - rowsFrom) * GRID_W * 24);
    }

    const baseBg = order[0];
    const baseGrid = baseBg === undefined ? null : frame.grids[baseBg]!;
    this.updateBounds(baseGrid);
    this.updateOccluders(frame, analysis);
    if (baseBg !== undefined && baseGrid) {
      const baseLayer = this.layers[baseBg]!;
      for (const bg of order) (this.layers[bg]!.uniforms.uOccOrigin!.value as THREE.Vector2).set(baseGrid.offX, baseGrid.offY);
      this.updateGroundColor(baseGrid, baseLayer);
      // a relva nasce da camada do chão
      const g = this.grassUniforms;
      g.uCells!.value = baseLayer.cellTex;
      g.uColor!.value = baseLayer.colorTex;
      (g.uOffset!.value as THREE.Vector2).set(-baseGrid.offX, -baseGrid.offY);
      (g.uMapOrigin!.value as THREE.Vector2).set(baseGrid.tx0, baseGrid.ty0);
      const scroll = frame.regs.bgs[baseBg]!;
      ((this.apron.material as THREE.ShaderMaterial).uniforms.uScroll!.value as THREE.Vector2).set(scroll.hofs, scroll.vofs);
    }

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
    this.trackPlayer(frame, baseBg);
    // de perto conta a água de todo o mundo desenhado, não só a do ecrã
    const water = near && this.wide ? analysis.hasWaterAround : analysis.hasWater;
    this.hasWater = water;
    this.shared.uWaterLevel!.value = water ? (near && this.wide ? analysis.waterLevelAround : analysis.waterLevel) : -1000;
    this.hasScene = true;
  }

  /** Alguma das células alteradas tem volume (e por isso paredes que podem ter mudado de forma)? */
  private anyDirtyRaised(grid: LayerGrid, cells: Float32Array): boolean {
    for (let d = 0; d < grid.dirtyCount; d++) {
      const o = grid.dirty[d]! * CELL_FIELDS;
      if (cells[o + CELL_PRESENT] === 1 && cells[o + CELL_TOP]! - Math.max(0, cells[o + CELL_BASE]!) > 0.01) return true;
    }
    return false;
  }

  /** Como a textura de uma camada é filtrada: píxeis nítidos na maqueta, suave e com mipmaps de perto. */
  private applyFilter(layer: TerrainLayer): void {
    const texture = layer.colorTex;
    if (!texture) return;
    const soft = this.mode === 'follow';
    texture.generateMipmaps = soft;
    texture.minFilter = soft ? THREE.LinearMipmapLinearFilter : THREE.NearestFilter;
    texture.magFilter = soft ? THREE.LinearFilter : THREE.NearestFilter;
    texture.anisotropy = soft ? Math.min(QUALITY[this.quality].anisotropy, this.maxAnisotropy) : 1;
  }

  /**
   * Até onde vai o mundo que se desenha. Na maqueta é sempre o ecrã do jogo.
   * De perto é tudo o que a camada do chão tem descodificado — o mapa inteiro,
   * se o perfil o permitir; se não, o ecrã.
   */
  private updateBounds(base: LayerGrid | null): void {
    const bounds = this.shared.uBounds!.value as THREE.Vector4;
    const wide = this.mode === 'follow' && base !== null && base.anchored;
    if (wide && base) bounds.set(base.x0 * 8 - base.offX, base.y0 * 8 - base.offY, base.x1 * 8 - base.offX, base.y1 * 8 - base.offY);
    else bounds.set(0, 0, SCREEN_W, SCREEN_H);
    this.wide = wide;
  }

  /** Cor média do chão plano, para o terreno que continua para lá do mundo conhecido. */
  private updateGroundColor(grid: LayerGrid, layer: TerrainLayer): void {
    // as animações de tiles não mexem na média: só o perfil ou uma camada nova
    const key = `${grid.fullVersion}/${layer.seenCells}`;
    if (key === this.groundKey) return;
    this.groundKey = key;
    const { cells } = layer;
    // [relva, qualquer chão plano que não seja água]
    const sum = [0, 0, 0, 0, 0, 0, 0, 0];
    for (let cy = grid.y0; cy < grid.y1; cy++) {
      for (let cx = grid.x0; cx < grid.x1; cx++) {
        const o = (cy * GRID_W + cx) * CELL_FIELDS;
        const material = cells[o + CELL_MATERIAL];
        if (cells[o + CELL_PRESENT] !== 1 || material === MATERIAL_ID.water || Math.abs(cells[o + CELL_TOP]!) > 2) continue;
        // dois píxeis por célula chegam para uma média
        for (const at of [(cy * 8 + 2) * TEX_W + cx * 8 + 2, (cy * 8 + 5) * TEX_W + cx * 8 + 5]) {
          const c = grid.color[at]!;
          if (c === 0) continue;
          const r = srgbToLinear((c & 0xff) / 255);
          const g = srgbToLinear(((c >> 8) & 0xff) / 255);
          const b = srgbToLinear(((c >> 16) & 0xff) / 255);
          for (const k of material === MATERIAL_ID.grass ? [0, 4] : [4]) {
            sum[k]! += r;
            sum[k + 1]! += g;
            sum[k + 2]! += b;
            sum[k + 3]!++;
          }
        }
      }
    }
    const color = this.shared.uGroundColor!.value as THREE.Color;
    const k = sum[3]! >= 16 ? 0 : 4;
    if (sum[k + 3]! > 0) color.setRGB(sum[k]! / sum[k + 3]!, sum[k + 1]! / sum[k + 3]!, sum[k + 2]! / sum[k + 3]!);
    else color.setRGB(0.16, 0.3, 0.1);
  }

  /**
   * Segue a personagem: de onde ela está nasce o alvo da câmara de perto, e
   * de para onde anda, a distância e o desvio da câmara.
   */
  private trackPlayer(frame: FrameDecoder, baseBg: number | undefined): void {
    let scrollX = 0;
    let scrollY = 0;
    if (baseBg !== undefined) {
      const bg = frame.regs.bgs[baseBg]!;
      if (this.lastScrollLayer === baseBg) {
        // os registos de scroll têm 9 bits: a diferença é sempre a mais curta
        scrollX = ((bg.hofs - this.lastScrollX + 256) & 511) - 256;
        scrollY = ((bg.vofs - this.lastScrollY + 256) & 511) - 256;
      }
      this.lastScrollLayer = baseBg;
      this.lastScrollX = bg.hofs;
      this.lastScrollY = bg.vofs;
    }
    const tracker = this.tracker;
    tracker.update(this.sprites.figures, scrollX, scrollY);
    this.playerGoal.set(tracker.x, tracker.ground, tracker.y);
    this.playerHeight = tracker.height;
    if (!tracker.found) return;
    // movimento visto pela câmara: para ela (positivo) e para a direita dela
    const sin = Math.sin(this.nearAzimuth);
    const cos = Math.cos(this.nearAzimuth);
    const toward = tracker.vx * sin + tracker.vy * cos;
    const sideways = tracker.vx * cos - tracker.vy * sin;
    if (toward > 0.3) this.craneGoal = 1;
    else if (toward < -0.2 || Math.abs(sideways) > 0.3) this.craneGoal = 0;
    if (Math.abs(sideways) > 0.3) this.leadGoal = Math.sign(sideways) * LEAD;
    else if (Math.abs(toward) > 0.3) this.leadGoal = 0;
  }

  /**
   * Mapa de oclusão entre camadas. Cada célula das camadas de cima deixa uma
   * marca no chão por baixo de si, com um peso proporcional ao que realmente
   * tem desenhado (um poste pesa menos do que uma pedra). O mapa está preso à
   * grelha da camada do chão; as outras camadas podem ter scroll diferente,
   * por isso as marcas são distribuídas pelos quatro texels vizinhos.
   */
  private updateOccluders(frame: FrameDecoder, analysis: SceneAnalysis): void {
    const order = analysis.worldOrder;
    const base = order.length > 0 ? frame.grids[order[0]!]! : null;
    // só muda quando mudam as camadas de cima ou a posição delas em relação ao chão
    let key = '';
    if (base) {
      for (let k = 1; k < order.length; k++) {
        const bg = order[k]!;
        const grid = frame.grids[bg]!;
        key += `${bg}:${grid.version}:${analysis.cellsVersion[bg]}:${grid.tx0 * 8 + grid.offX - base.tx0 * 8 - base.offX}:${grid.ty0 * 8 + grid.offY - base.ty0 * 8 - base.offY}:${grid.tx0 - base.tx0}:${grid.ty0 - base.ty0};`;
      }
    }
    if (key === this.occluderKey) return;
    this.occluderKey = key;
    const data = this.occluders;
    const weights = this.occluderWeights;
    data.fill(0);
    weights.fill(0);
    for (let k = 1; base && k < order.length; k++) {
      const bg = order[k]!;
      const grid = frame.grids[bg]!;
      const cells = analysis.cells[bg]!;
      for (let cy = grid.y0; cy < grid.y1; cy++) {
        for (let cx = grid.x0; cx < grid.x1; cx++) {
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
          const slabBase = cells[o + CELL_BASE]!;
          const slab = slabBase > 0;
          // uma copa alta tapa menos céu do que uma baixa
          // (um objeto fino já tapa a luz ao chão mesmo ao pé de si: o peso satura cedo)
          const weight = slab ? Math.min(1, filled / 40) * Math.max(0.35, 1 - slabBase / 48) : Math.min(1, filled / 18);
          const level = Math.min(255, Math.round((slab ? slabBase : top) * 4));
          // centro da célula, em células da grelha do chão
          const u = (cx * 8 - grid.offX + 4 + base.offX) / 8 - 0.5;
          const v = (cy * 8 - grid.offY + 4 + base.offY) / 8 - 0.5;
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

  /** Avança a câmara de perto: alisa a posição da personagem e os movimentos da câmara. */
  private stepNearCamera(dt: number): void {
    this.player.lerp(this.playerGoal, ease(dt, 11));
    this.crane += (this.craneGoal - this.crane) * ease(dt, 1.7);
    this.lead += (this.leadGoal - this.lead) * ease(dt, 1.4);
    this.updateNearCamera();
    this.fogFar += (this.measureFogFar() - this.fogFar) * ease(dt, 3);
    this.applyFog();
    this.fitLight();

    // a janela que se abre no que tapa a personagem
    const reveal = this.shared.uReveal!.value as THREE.Vector4;
    const { width, height } = this.sceneTarget;
    const tall = this.playerHeight * (this.spriteUniforms.uSpriteScale!.value as number);
    const feet = this.revealA.set(this.playerGoal.x, this.playerGoal.y, this.playerGoal.z).project(this.camera);
    const head = this.revealB.set(this.playerGoal.x, this.playerGoal.y + tall, this.playerGoal.z).project(this.camera);
    if (this.tracker.found && feet.z < 1 && head.z < 1) {
      const span = Math.abs(head.y - feet.y) * 0.5 * height;
      reveal.set(((feet.x + head.x) * 0.25 + 0.5) * width, ((feet.y + head.y) * 0.25 + 0.5) * height, Math.max(height * 0.035, span * 1.15), 1);
      // o plano vertical onde a personagem está de pé, virado para a câmara
      const nx = this.camera.position.x - this.playerGoal.x;
      const nz = this.camera.position.z - this.playerGoal.z;
      const length = Math.hypot(nx, nz) || 1;
      (this.shared.uRevealPlane!.value as THREE.Vector3).set(nx / length, nz / length, (nx * this.playerGoal.x + nz * this.playerGoal.z) / length);
      this.shared.uRevealY!.value = this.playerGoal.y;
    } else {
      reveal.w = 0;
    }

    // o bloco de relva anda com a câmara, de célula em célula, centrado a
    // meio do que ela vê de relva à sua frente
    const g = this.grassUniforms;
    const far = Math.min(230, this.fogFar * 0.8);
    const offset = g.uOffset!.value as THREE.Vector2;
    const half = (GRASS_BLOCK - 1) / 2;
    const reach = far * 0.5 + 10;
    (g.uBlockOrigin!.value as THREE.Vector2).set(
      Math.floor((this.camera.position.x - Math.sin(this.nearAzimuth) * reach - offset.x) / 8) - half,
      Math.floor((this.camera.position.z - Math.cos(this.nearAzimuth) * reach - offset.y) / 8) - half,
    );
    g.uBladeFar!.value = far;
  }

  private readonly revealA = new THREE.Vector3();
  private readonly revealB = new THREE.Vector3();

  render(nowMs: number): void {
    if (this.disposed || !this.hasScene) return;
    const { renderer, shared, camera } = this;
    renderer.info.reset();
    shared.uTime!.value = (nowMs / 1000) % 3600;
    const dt = this.lastRenderMs ? clamp((nowMs - this.lastRenderMs) / 1000, 0, 0.1) : 0.016;
    this.lastRenderMs = nowMs;
    const near = this.mode === 'follow';
    if (near) this.stepNearCamera(dt);
    const right = shared.uRight!.value as THREE.Vector3;
    const sun = shared.uSunDir!.value as THREE.Vector3;
    const preset = QUALITY[this.quality];
    const blades = near && preset.blades > 0 && (this.grassUniforms.uCells!.value as unknown) !== null;
    this.grass.visible = false;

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
      mirror.lookAt(this.lookAt.x, 2 * level - this.lookAt.y, this.lookAt.z);
      mirror.updateMatrixWorld(true);
      (shared.uReflMatrix!.value as THREE.Matrix4).copy(this.biasMatrix).multiply(mirror.projectionMatrix).multiply(mirror.matrixWorldInverse);
      shared.uPass!.value = 1;
      (shared.uCamPos!.value as THREE.Vector3).copy(mirror.position);
      // enquanto se desenha para o alvo do reflexo, nenhum material o pode ter como textura
      shared.uReflection!.value = this.blankTexture;
      renderer.setRenderTarget(this.reflectionTarget);
      renderer.setClearColor(near ? HAZE : 0x6f93ae, 1);
      renderer.clear(true, true, false);
      renderer.render(this.scene, mirror);
      shared.uReflection!.value = this.reflectionTarget.texture;
      shared.uPass!.value = 0;
      (shared.uCamPos!.value as THREE.Vector3).copy(camera.position);
    }

    // 3. cena
    this.grass.visible = blades;
    renderer.setRenderTarget(this.sceneTarget);
    renderer.setClearColor(near ? HAZE : FOG_COLOR, 1);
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

  /** Para testes e diagnóstico: o que a câmara de perto está a seguir e até onde vai o mundo. */
  get view(): { camera: CameraMode; wide: boolean; bounds: number[]; player: { found: boolean; x: number; y: number; vx: number; vy: number }; eye: number[]; crane: number; lead: number } {
    const b = this.shared.uBounds!.value as THREE.Vector4;
    const { tracker } = this;
    return {
      camera: this.mode,
      wide: this.wide,
      bounds: [b.x, b.y, b.z, b.w],
      player: { found: tracker.found, x: tracker.x, y: tracker.y, vx: tracker.vx, vy: tracker.vy },
      eye: this.camera.position.toArray(),
      crane: this.crane,
      lead: this.lead,
    };
  }

  private swapMaterials(depth: boolean): void {
    const near = this.mode === 'follow';
    for (const layer of this.layers) {
      layer.mesh.material = depth ? layer.depthMaterial : layer.material;
      layer.sideMesh.material = depth ? layer.depthMaterial : layer.material;
      layer.wallMesh.material = depth ? layer.wallDepthMaterial : layer.wallMaterial;
    }
    this.spriteMesh.material = depth ? this.spriteDepthMaterial : this.spriteMaterial;
    this.pedestal.material = depth ? this.propDepthMaterial : this.pedestalMaterial;
    this.table.visible = !depth && !near;
    this.sky.visible = !depth && near;
    this.apron.visible = !depth && near;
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
   * por baixo de uma posição da imagem 3D (nx, ny em -1..1), ou null. De
   * perto, o ponto pode ficar para lá do ecrã (coordenadas fora de 240x160).
   */
  pickScreenPoint(nx: number, ny: number): { x: number; y: number; layer: number } | null {
    const frame = this.lastFrame;
    const analysis = this.lastAnalysis;
    if (!frame || !analysis || !this.hasScene) return null;
    const origin = this.camera.position.clone();
    const dir = new THREE.Vector3(nx, ny, 0.5).unproject(this.camera).sub(origin).normalize();
    if (dir.y >= -1e-4) return null;
    const bounds = this.shared.uBounds!.value as THREE.Vector4;
    const tStart = Math.max(0, (72 - origin.y) / dir.y);
    const tEnd = Math.min((FLOOR - origin.y) / dir.y, tStart + 1400);
    const order = analysis.worldOrder;
    for (let t = tStart; t <= tEnd; t += 0.5) {
      const x = origin.x + dir.x * t;
      const y = origin.y + dir.y * t;
      const z = origin.z + dir.z * t;
      if (x < bounds.x || z < bounds.y || x >= bounds.z || z >= bounds.w) continue;
      for (let k = order.length - 1; k >= 0; k--) {
        const bg = order[k]!;
        const grid = frame.grids[bg]!;
        const cx = Math.floor((x + grid.offX) / 8);
        const cy = Math.floor((z + grid.offY) / 8);
        if (cx < 0 || cy < 0 || cx >= GRID_W || cy >= GRID_H) continue;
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
    this.topsGeometry.dispose();
    this.sidesGeometry.dispose();
    this.grassGeometry.dispose();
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
