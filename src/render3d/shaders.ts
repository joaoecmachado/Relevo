/**
 * Shaders do diorama.
 *
 * A iluminação é própria (sol com mapa de sombras filtrado, luz ambiente do
 * céu e do chão, nevoeiro por distância) para que terreno, sprites e base
 * fiquem coerentes e para poder desligar cada efeito por qualidade.
 * As cores são calculadas em espaço linear e gravadas já em sRGB.
 */

export const COMMON = /* glsl */ `
precision highp float;
precision highp int;
precision highp sampler2DShadow;

uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform vec3 uSkyColor;
uniform vec3 uBounceColor;
uniform sampler2DShadow uShadowMap;
uniform mat4 uShadowMatrix;
uniform vec2 uShadowTexel;
uniform float uShadowOn;
uniform int uShadowTaps;
uniform float uShadowSoft;
uniform vec3 uFogColor;
uniform float uFogDensity;
uniform float uFogStart;
uniform vec3 uCamPos;
uniform float uPass;
uniform float uWaterLevel;
uniform float uTime;

vec3 toSRGB(vec3 c) {
  c = max(c, vec3(0.0));
  return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(vec3(0.0031308), c));
}

vec3 toLinear(vec3 c) {
  return mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(vec3(0.04045), c));
}

float hash21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

const vec2 DISK[16] = vec2[16](
  vec2(-0.613, 0.354), vec2(0.170, -0.676), vec2(0.534, 0.511), vec2(-0.262, -0.204),
  vec2(0.935, -0.084), vec2(-0.107, 0.905), vec2(-0.830, -0.412), vec2(0.330, 0.126),
  vec2(0.652, -0.611), vec2(-0.469, 0.811), vec2(-0.325, -0.874), vec2(0.086, 0.455),
  vec2(-0.944, 0.107), vec2(0.763, 0.214), vec2(0.283, -0.292), vec2(-0.560, -0.032)
);

/** Fração de sol que chega a um ponto (1 = ao sol, 0 = à sombra). */
float sunVisibility(vec3 world, float ndl) {
  if (uShadowOn < 0.5) return 1.0;
  vec3 p = (uShadowMatrix * vec4(world, 1.0)).xyz;
  if (p.x <= 0.0 || p.x >= 1.0 || p.y <= 0.0 || p.y >= 1.0 || p.z >= 1.0) return 1.0;
  float bias = mix(0.0026, 0.0007, clamp(ndl, 0.0, 1.0));
  float sum = 0.0;
  for (int i = 0; i < 16; i++) {
    if (i >= uShadowTaps) break;
    sum += texture(uShadowMap, vec3(p.xy + DISK[i] * uShadowSoft * uShadowTexel, p.z - bias));
  }
  return sum / float(uShadowTaps);
}

vec3 ambientLight(vec3 n) {
  return mix(uBounceColor, uSkyColor, n.y * 0.5 + 0.5);
}

vec3 applyFog(vec3 color, vec3 world) {
  float d = max(distance(world, uCamPos) - uFogStart, 0.0);
  float f = 1.0 - exp(-d * uFogDensity);
  return mix(color, uFogColor, clamp(f, 0.0, 1.0));
}
`;

// ------------------------------------------------------------------ terreno

/** Vento: o topo dos blocos de folhagem altos (copas) oscila; a base fica presa. */
const SWAY = /* glsl */ `
vec3 swayOffset(vec3 world, float top, float material, float time, float wind) {
  if (material < 0.5 || material > 1.5 || top < 6.0) return vec3(0.0);
  float amount = wind * clamp(top / 26.0, 0.0, 1.0);
  float gust = sin(time * 1.7 + world.x * 0.21 + world.z * 0.17) * 0.55 + sin(time * 0.83 + world.x * 0.05) * 0.45;
  return vec3(gust * amount * 1.1, 0.0, cos(time * 1.3 + world.x * 0.13) * amount * 0.5);
}
`;

export const TERRAIN_VERTEX = /* glsl */ `
precision highp float;
precision highp int;

uniform sampler2D uCells;
uniform vec2 uOffset;
uniform float uLift;
uniform float uFloor;
uniform float uTime;
uniform float uWind;
uniform float uTileWalls;
uniform vec2 uGrid;
${SWAY}

attribute vec2 aCell;

varying vec2 vTexel;
varying vec3 vWorld;
varying vec3 vNormal;
varying float vMaterial;
varying float vWall;
varying float vTopY;
varying float vBottomY;
varying vec2 vCell;
varying vec2 vInCell;
varying float vHole;
varying float vSlab;

void main() {
  ivec2 cell = ivec2(aCell);
  vec4 c = texelFetch(uCells, cell, 0);
  float top = c.r;
  float slabBase = c.g;
  bool wall = abs(normal.y) < 0.5;
  float aBottom = slabBase > 0.0 ? slabBase : uFloor;
  float bottom = top;
  if (wall) {
    ivec2 ncell = cell + ivec2(int(normal.x), int(normal.z));
    if (ncell.x >= 0 && ncell.y >= 0 && ncell.x < int(uGrid.x) && ncell.y < int(uGrid.y)) {
      vec4 n = texelFetch(uCells, ncell, 0);
      bottom = aBottom;
      if (n.a > 0.5) {
        float nBottom = n.g > 0.0 ? n.g : uFloor;
        if (nBottom <= aBottom + 0.001) bottom = clamp(n.r, aBottom, top);
      }
    }
  }
  float y = (position.y > 0.5 ? top : bottom) + uLift;
  vec3 world = vec3(position.x + uOffset.x, y, position.z + uOffset.y);

  if (position.y > 0.5) world += swayOffset(world, top, c.b, uTime, uWind);

  // células vazias ou de menu colapsam num ponto; nas camadas recortadas as
  // paredes vêm do contorno dos píxeis (WALL_VERTEX), não da grelha de tiles
  if (c.a < 0.5 || (wall && uTileWalls < 0.5)) world = vec3(0.0, -1000.0, 0.0);

  vTexel = uv;
  vWorld = world;
  vNormal = normal;
  vMaterial = c.b;
  vWall = wall ? 1.0 : 0.0;
  vTopY = top + uLift;
  vBottomY = bottom + uLift;
  vCell = aCell;
  vInCell = position.xz - aCell * 8.0;
  vHole = c.a > 1.5 ? 1.0 : 0.0;
  vSlab = slabBase > 0.0 ? 1.0 : 0.0;
  gl_Position = projectionMatrix * viewMatrix * vec4(world, 1.0);
}
`;

/**
 * Paredes do contorno dos píxeis, para camadas com transparência: cada troço
 * de fronteira entre um pixel opaco e um vazio ganha uma parede, e a forma
 * desenhada no tile (uma copa redonda, um poste) fica com volume a sério.
 */
export const WALL_VERTEX = /* glsl */ `
precision highp float;
precision highp int;

uniform sampler2D uCells;
uniform vec2 uOffset;
uniform float uLift;
uniform float uTime;
uniform float uWind;
${SWAY}

attribute vec2 aCell;
attribute vec2 aEdge;

varying vec2 vTexel;
varying vec3 vWorld;
varying vec3 vNormal;
varying float vMaterial;
varying float vWall;
varying float vTopY;
varying float vBottomY;
varying vec2 vCell;
varying vec2 vInCell;
varying float vHole;
varying float vSlab;

void main() {
  vec4 c = texelFetch(uCells, ivec2(aCell), 0);
  vec3 world = vec3(position.x + uOffset.x, position.y + uLift, position.z + uOffset.y);
  if (position.y > aEdge.y + 0.001) world += swayOffset(world, aEdge.x, c.b, uTime, uWind);
  vTexel = uv;
  vWorld = world;
  vNormal = normal;
  vMaterial = c.b;
  vWall = 1.0;
  vTopY = aEdge.x + uLift;
  vBottomY = aEdge.y + uLift;
  vCell = aCell;
  vInCell = vec2(4.0);
  vHole = 0.0;
  vSlab = c.g > 0.0 ? 1.0 : 0.0;
  gl_Position = projectionMatrix * viewMatrix * vec4(world, 1.0);
}
`;

export const TERRAIN_FRAGMENT = /* glsl */ `
${COMMON}

uniform sampler2D uColor;
uniform sampler2D uCells;
uniform sampler2D uUnder;
uniform sampler2D uOccluders;
uniform sampler2D uReflection;
uniform mat4 uReflMatrix;
uniform vec2 uColorSize;
uniform vec2 uGrid;
uniform float uIsBase;
uniform float uAo;
uniform float uWind;
uniform float uReflections;
uniform vec3 uSoil;

varying vec2 vTexel;
varying vec3 vWorld;
varying vec3 vNormal;
varying float vMaterial;
varying float vWall;
varying float vTopY;
varying float vBottomY;
varying vec2 vCell;
varying vec2 vInCell;
varying float vHole;
varying float vSlab;

float topAt(ivec2 cell, float own) {
  if (cell.x < 0 || cell.y < 0 || cell.x >= int(uGrid.x) || cell.y >= int(uGrid.y)) return own;
  vec4 n = texelFetch(uCells, cell, 0);
  // lajes suspensas não fazem sombra de contacto no chão
  return (n.a > 0.5 && n.g <= 0.0) ? n.r : own;
}

/** Escurecimento junto a vizinhos mais altos, calculado no próprio mapa de alturas. */
float heightfieldAo(float own) {
  ivec2 cell = ivec2(vCell);
  vec2 f = clamp(vInCell / 8.0, 0.0, 1.0);
  float reach = 5.0;
  float occ = 0.0;
  float dW = f.x * 8.0, dE = (1.0 - f.x) * 8.0, dN = f.y * 8.0, dS = (1.0 - f.y) * 8.0;
  float hW = clamp((topAt(cell + ivec2(-1, 0), own) - own) / 10.0, 0.0, 1.0);
  float hE = clamp((topAt(cell + ivec2(1, 0), own) - own) / 10.0, 0.0, 1.0);
  float hN = clamp((topAt(cell + ivec2(0, -1), own) - own) / 10.0, 0.0, 1.0);
  float hS = clamp((topAt(cell + ivec2(0, 1), own) - own) / 10.0, 0.0, 1.0);
  occ += hW * pow(clamp(1.0 - dW / reach, 0.0, 1.0), 2.0);
  occ += hE * pow(clamp(1.0 - dE / reach, 0.0, 1.0), 2.0);
  occ += hN * pow(clamp(1.0 - dN / reach, 0.0, 1.0), 2.0);
  occ += hS * pow(clamp(1.0 - dS / reach, 0.0, 1.0), 2.0);
  float hNW = clamp((topAt(cell + ivec2(-1, -1), own) - own) / 10.0, 0.0, 1.0);
  float hNE = clamp((topAt(cell + ivec2(1, -1), own) - own) / 10.0, 0.0, 1.0);
  float hSW = clamp((topAt(cell + ivec2(-1, 1), own) - own) / 10.0, 0.0, 1.0);
  float hSE = clamp((topAt(cell + ivec2(1, 1), own) - own) / 10.0, 0.0, 1.0);
  occ += hNW * pow(clamp(1.0 - length(vec2(dW, dN)) / reach, 0.0, 1.0), 2.0) * 0.7;
  occ += hNE * pow(clamp(1.0 - length(vec2(dE, dN)) / reach, 0.0, 1.0), 2.0) * 0.7;
  occ += hSW * pow(clamp(1.0 - length(vec2(dW, dS)) / reach, 0.0, 1.0), 2.0) * 0.7;
  occ += hSE * pow(clamp(1.0 - length(vec2(dE, dS)) / reach, 0.0, 1.0), 2.0) * 0.7;
  return 1.0 - 0.6 * clamp(occ, 0.0, 1.0);
}

/**
 * Oclusão vinda das camadas de cima: o que está pousado no chão (troncos,
 * pedras, cercas) e o que está suspenso por cima dele (copas) tapa-lhe a luz
 * do céu. O mapa tem um texel por tile, no espaço do mundo, e é lido com
 * interpolação para a mancha sair suave. R: objetos pousados; G: lajes
 * suspensas; B e A: as respetivas cotas, para nada se escurecer a si próprio.
 */
float layeredAo(vec3 world, float own) {
  vec4 o = texture2D(uOccluders, (world.xz + 8.0) / vec2(256.0, 176.0));
  float contact = o.r * step(own + 1.5, o.b * 64.0);
  float canopy = o.g * step(own + 1.5, o.a * 64.0);
  return 1.0 - clamp(0.8 * contact + 0.5 * canopy, 0.0, 0.8);
}

void main() {
  // a maqueta acaba onde acaba o ecrã do jogo
  if (vWorld.x < 0.0 || vWorld.x > 240.0 || vWorld.z < 0.0 || vWorld.z > 160.0) discard;
  int material = int(vMaterial + 0.5);
  bool wall = vWall > 0.5;
  if (uPass > 0.5 && (vWorld.y < uWaterLevel + 0.02 || material == 2)) discard;

  vec4 tex = texture2D(uColor, (floor(vTexel) + 0.5) / uColorSize);
  vec3 albedo = tex.rgb;
  if (tex.a < 0.5 || vHole > 0.5) {
    if (uIsBase > 0.5 && !wall) {
      albedo = texture2D(uUnder, vWorld.xz / vec2(240.0, 160.0)).rgb;
    } else if (uIsBase > 0.5) {
      albedo = uSoil;
    } else {
      discard;
    }
  }

  vec3 n = normalize(vNormal);
  vec3 view = normalize(uCamPos - vWorld);

  // por dentro do corte vê-se terra, como numa maqueta cortada à faca
  if (!gl_FrontFacing) {
    vec3 cut = uSoil * (0.55 + 0.25 * hash21(floor(vWorld.xy * 0.5)));
    gl_FragColor = vec4(toSRGB(applyFog(cut, vWorld)), 1.0);
    return;
  }

  float ao = 1.0;
  if (wall) {
    float above = vWorld.y - vBottomY;
    float below = vTopY - vWorld.y;
    vec3 side = albedo * 0.8;
    float along = abs(n.x) > 0.5 ? vWorld.z : vWorld.x;
    if (material == 1 && vSlab > 0.5) {
      // folhagem suspensa (copas): verde até abaixo, mais escuro por baixo
      float leaf = hash21(floor(vec2(along, vWorld.y) * 0.5));
      side = albedo * (0.62 + 0.2 * smoothstep(0.0, 9.0, above)) * (0.9 + 0.2 * leaf);
    } else if (material == 1) {
      // torrão: um rebordo de relva e depois terra
      vec3 soil = uSoil * (0.8 + 0.3 * hash21(floor(vec2(along, vWorld.y) * 0.5)));
      side = mix(soil, albedo * 0.82, smoothstep(2.6, 1.4, below));
    } else if (material == 3) {
      // pedra: fiadas horizontais desencontradas
      float row = floor(vWorld.y / 4.0);
      float joint = step(0.86, fract(vWorld.y / 4.0)) + step(0.9, fract(along / 8.0 + row * 0.5));
      side *= 1.0 - 0.22 * clamp(joint, 0.0, 1.0);
    } else if (material == 4) {
      // madeira: tábuas ao alto
      side *= 0.84 + 0.16 * step(0.14, fract(along / 4.0));
    } else if (material == 0) {
      side *= 0.92 + 0.08 * hash21(floor(vec2(along, vWorld.y)));
    }
    albedo = side;
    ao = mix(1.0, mix(0.58, 1.0, smoothstep(0.0, 7.0, above)), uAo);
  } else if (uAo > 0.5 && material != 2) {
    ao = heightfieldAo(vTopY) * layeredAo(vWorld, vTopY);
  }

  float ndl = max(dot(n, uSunDir), 0.0);
  float sun = ndl * sunVisibility(vWorld + n * 0.35, ndl);
  vec3 color;

  if (material == 2 && !wall) {
    // água: reflexo da cena, brilho do sol e ondulação
    vec2 wp = vWorld.xz;
    vec2 d = vec2(
      sin(wp.x * 0.37 + uTime * 1.3) + sin((wp.x + wp.y) * 0.21 - uTime * 0.9),
      cos(wp.y * 0.33 - uTime * 1.1) + sin((wp.x - wp.y) * 0.27 + uTime * 0.7)
    ) * 0.5;
    vec3 nw = normalize(vec3(d.x * 0.16, 1.0, d.y * 0.16));
    float fresnel = 0.16 + 0.62 * pow(1.0 - max(dot(view, nw), 0.0), 3.0);
    vec3 base = albedo * (ambientLight(nw) * 0.85 + uSunColor * (0.35 + 0.65 * sun));
    vec3 mirrored = uSkyColor * 1.1;
    if (uReflections > 0.5) {
      vec4 rc = uReflMatrix * vec4(vWorld.x, uWaterLevel, vWorld.z, 1.0);
      vec2 ruv = clamp(rc.xy / rc.w + d * 0.01, vec2(0.002), vec2(0.998));
      mirrored = toLinear(texture2D(uReflection, ruv).rgb);
    }
    color = mix(base, mirrored, fresnel);
    vec3 halfway = normalize(uSunDir + view);
    float glint = pow(max(dot(nw, halfway), 0.0), 320.0);
    color += uSunColor * glint * 0.7 * sunVisibility(vWorld, 1.0);
  } else {
    if (material == 1 && !wall && uWind > 0.0) {
      // rajadas a passar pela relva
      float gust = sin(vWorld.x * 0.09 + vWorld.z * 0.05 - uTime * 1.4) * 0.5 + 0.5;
      float ripple = sin(vWorld.x * 0.9 + vWorld.z * 1.3 + uTime * 5.0) * 0.5 + 0.5;
      albedo *= 1.0 + uWind * (0.09 * gust * gust + 0.03 * ripple * gust);
    }
    // a oclusão tira sobretudo luz ambiente, e um pouco da direta para se ler ao sol
    color = albedo * (ambientLight(n) * ao + uSunColor * sun * mix(1.0, ao, 0.5));
  }

  gl_FragColor = vec4(toSRGB(applyFog(color, vWorld)), 1.0);
}
`;

/** Passagem de profundidade (mapa de sombras) do terreno. */
export const TERRAIN_DEPTH_FRAGMENT = /* glsl */ `
precision highp float;
uniform sampler2D uColor;
uniform vec2 uColorSize;
uniform float uIsBase;
varying vec2 vTexel;
varying vec3 vWorld;
varying float vMaterial;

void main() {
  if (vWorld.x < 0.0 || vWorld.x > 240.0 || vWorld.z < 0.0 || vWorld.z > 160.0) discard;
  if (uIsBase < 0.5 && texture2D(uColor, (floor(vTexel) + 0.5) / uColorSize).a < 0.5) discard;
  gl_FragColor = vec4(1.0);
}
`;

// ------------------------------------------------------------------ sprites

export const SPRITE_VERTEX = /* glsl */ `
precision highp float;

uniform vec3 uRight;
uniform float uSpriteScale;

attribute vec3 aFoot;
attribute vec2 aCorner;
attribute vec2 aSize;
attribute vec4 aRect;
attribute float aOpacity;

varying vec2 vAtlas;
varying vec3 vWorld;
varying vec3 vFoot;
varying float vOpacity;

void main() {
  // plano vertical assente no chão: aCorner.x em -0.5..0.5, aCorner.y em 0..1
  vec3 world = aFoot + uRight * (aCorner.x * aSize.x) + vec3(0.0, aCorner.y * aSize.y * uSpriteScale, 0.0);
  vAtlas = aRect.xy + vec2(aCorner.x + 0.5, 1.0 - aCorner.y) * aRect.zw;
  vWorld = world;
  vFoot = aFoot;
  vOpacity = aOpacity;
  gl_Position = projectionMatrix * viewMatrix * vec4(world, 1.0);
}
`;

export const SPRITE_FRAGMENT = /* glsl */ `
${COMMON}

uniform sampler2D uAtlas;
uniform vec2 uAtlasSize;
uniform float uOutline;
uniform vec3 uOutlineColor;

varying vec2 vAtlas;
varying vec3 vWorld;
varying vec3 vFoot;
varying float vOpacity;

float alphaAt(vec2 texel) {
  return texture2D(uAtlas, (floor(texel) + 0.5) / uAtlasSize).a;
}

void main() {
  if (uPass > 0.5 && vWorld.y < uWaterLevel + 0.02) discard;
  vec4 tex = texture2D(uAtlas, (floor(vAtlas) + 0.5) / uAtlasSize);
  vec3 albedo = tex.rgb;
  bool edge = false;
  if (tex.a < 0.5) {
    // contorno limpo: um pixel escuro à volta da silhueta
    float around = alphaAt(vAtlas + vec2(1.0, 0.0)) + alphaAt(vAtlas - vec2(1.0, 0.0)) +
      alphaAt(vAtlas + vec2(0.0, 1.0)) + alphaAt(vAtlas - vec2(0.0, 1.0));
    if (uOutline < 0.5 || around < 0.5) discard;
    edge = true;
  }
  // sprites translúcidos: transparência por trama, que convive bem com a profundidade
  if (vOpacity < 0.999) {
    float threshold = fract(dot(floor(gl_FragCoord.xy), vec2(0.5, 0.25)) + 0.125);
    if (vOpacity <= threshold) discard;
  }
  // a sombra que cai no sprite é a que cai no sítio onde ele assenta, deslocada para o sol
  vec3 probe = vec3(vWorld.x, vWorld.y, vFoot.z) + uSunDir * 2.5;
  float sun = sunVisibility(probe, 1.0);
  vec3 light = ambientLight(vec3(0.0, 0.35, 0.0)) * 1.05 + uSunColor * (0.2 + 0.62 * sun);
  vec3 color = edge ? uOutlineColor : albedo * light;
  gl_FragColor = vec4(toSRGB(applyFog(color, vWorld)), 1.0);
}
`;

export const SPRITE_DEPTH_FRAGMENT = /* glsl */ `
precision highp float;
uniform sampler2D uAtlas;
uniform vec2 uAtlasSize;
varying vec2 vAtlas;
varying float vOpacity;

void main() {
  if (texture2D(uAtlas, (floor(vAtlas) + 0.5) / uAtlasSize).a < 0.5 || vOpacity < 0.5) discard;
  gl_FragColor = vec4(1.0);
}
`;

// -------------------------------------------- sombra de contacto e decalques

export const BLOB_VERTEX = /* glsl */ `
precision highp float;
attribute vec2 aBlobUv;
varying vec2 vBlobUv;
varying vec3 vWorld;
void main() {
  vBlobUv = aBlobUv;
  vWorld = position;
  gl_Position = projectionMatrix * viewMatrix * vec4(position, 1.0);
}
`;

export const BLOB_FRAGMENT = /* glsl */ `
precision highp float;
uniform float uStrength;
uniform float uPass;
uniform float uWaterLevel;
varying vec2 vBlobUv;
varying vec3 vWorld;
void main() {
  if (vWorld.x < 0.0 || vWorld.x > 240.0 || vWorld.z < 0.0 || vWorld.z > 160.0) discard;
  if (uPass > 0.5) discard;
  float d = length(vBlobUv);
  float a = smoothstep(1.0, 0.25, d) * uStrength;
  gl_FragColor = vec4(0.0, 0.0, 0.0, a);
}
`;

export const DECAL_VERTEX = /* glsl */ `
precision highp float;
varying vec2 vUv;
varying vec3 vWorld;
void main() {
  vUv = uv;
  vWorld = position;
  gl_Position = projectionMatrix * viewMatrix * vec4(position, 1.0);
}
`;

export const DECAL_FRAGMENT = /* glsl */ `
${COMMON}
uniform sampler2D uDecal;
varying vec2 vUv;
varying vec3 vWorld;
void main() {
  if (uPass > 0.5 && vWorld.y < uWaterLevel + 0.02) discard;
  vec4 tex = texture2D(uDecal, vUv);
  if (tex.a < 0.5) discard;
  vec3 n = vec3(0.0, 1.0, 0.0);
  float ndl = max(dot(n, uSunDir), 0.0);
  float sun = ndl * sunVisibility(vWorld + n * 0.35, ndl);
  vec3 color = tex.rgb * (ambientLight(n) + uSunColor * sun);
  gl_FragColor = vec4(toSRGB(applyFog(color, vWorld)), 1.0);
}
`;

// ------------------------------------------------------- base e mesa de corte

export const PROP_VERTEX = /* glsl */ `
precision highp float;
varying vec3 vWorld;
varying vec3 vNormal;
void main() {
  vec4 world = modelMatrix * vec4(position, 1.0);
  vWorld = world.xyz;
  vNormal = normalize(mat3(modelMatrix) * normal);
  gl_Position = projectionMatrix * viewMatrix * world;
}
`;

export const PROP_FRAGMENT = /* glsl */ `
${COMMON}
uniform vec3 uTint;
uniform vec3 uLine;
uniform vec3 uSoil;
uniform float uKind;
varying vec3 vWorld;
varying vec3 vNormal;

float gridLine(float coord, float period, float width) {
  float f = abs(fract(coord / period + 0.5) - 0.5) * period;
  return 1.0 - smoothstep(width * 0.5, width * 0.5 + fwidth(coord), f);
}

void main() {
  if (uPass > 0.5 && vWorld.y < uWaterLevel + 0.02) discard;
  vec3 n = normalize(vNormal);
  vec3 albedo = uTint;
  if (uKind < 0.5) {
    // a mesa: a mesma base de corte da página, com grelha por tile
    float fine = max(gridLine(vWorld.x, 8.0, 0.35), gridLine(vWorld.z, 8.0, 0.35));
    float bold = max(gridLine(vWorld.x, 40.0, 0.7), gridLine(vWorld.z, 40.0, 0.7));
    float fade = 1.0 - smoothstep(260.0, 900.0, distance(vWorld.xz, vec2(120.0, 80.0)));
    albedo = mix(albedo, uLine, clamp(fine * 0.16 + bold * 0.3, 0.0, 1.0) * fade);
  } else if (n.y > 0.5) {
    // o topo da base só se vê pelo corte da maqueta: é a mesma terra do interior
    gl_FragColor = vec4(toSRGB(applyFog(uSoil * 0.62, vWorld)), 1.0);
    return;
  } else {
    // os lados da base: cartão com as camadas à vista
    float layers = step(0.5, fract(vWorld.y / 3.0));
    albedo *= 0.88 + 0.12 * layers;
  }
  float ndl = max(dot(n, uSunDir), 0.0);
  float sun = ndl * sunVisibility(vWorld + n * 0.4, ndl);
  vec3 color = albedo * (ambientLight(n) + uSunColor * sun);
  gl_FragColor = vec4(toSRGB(applyFog(color, vWorld)), 1.0);
}
`;

export const DEPTH_ONLY_FRAGMENT = /* glsl */ `
precision highp float;
void main() {
  gl_FragColor = vec4(1.0);
}
`;

// ------------------------------------------------------------ pós-processamento

export const POST_VERTEX = /* glsl */ `
precision highp float;
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;

export const POST_FRAGMENT = /* glsl */ `
precision highp float;
precision highp int;

uniform sampler2D uScene;
uniform sampler2D uDepth;
uniform vec2 uTexel;
uniform float uNear;
uniform float uFar;
uniform float uFocus;
uniform float uFocusBand;
uniform float uFocusRange;
uniform float uMaxBlur;
uniform int uTaps;
uniform float uVignette;

varying vec2 vUv;

const vec2 DISK[20] = vec2[20](
  vec2(0.000, 0.000), vec2(-0.613, 0.354), vec2(0.170, -0.676), vec2(0.534, 0.511), vec2(-0.262, -0.204),
  vec2(0.935, -0.084), vec2(-0.107, 0.905), vec2(-0.830, -0.412), vec2(0.330, 0.126), vec2(0.652, -0.611),
  vec2(-0.469, 0.811), vec2(-0.325, -0.874), vec2(0.086, 0.455), vec2(-0.944, 0.107), vec2(0.763, 0.214),
  vec2(0.283, -0.292), vec2(-0.560, -0.032), vec2(-0.166, -0.519), vec2(0.471, 0.842), vec2(0.842, -0.436)
);

float linearDepth(float d) {
  float z = d * 2.0 - 1.0;
  return (2.0 * uNear * uFar) / (uFar + uNear - z * (uFar - uNear));
}

float blurAt(vec2 uv) {
  float depth = linearDepth(texture2D(uDepth, uv).r);
  return clamp((abs(depth - uFocus) - uFocusBand) / uFocusRange, 0.0, 1.0) * uMaxBlur;
}

void main() {
  vec3 color = texture2D(uScene, vUv).rgb;
  if (uTaps > 1 && uMaxBlur > 0.0) {
    float radius = blurAt(vUv);
    if (radius > 0.35) {
      vec3 sum = vec3(0.0);
      float weight = 0.0;
      for (int i = 0; i < 20; i++) {
        if (i >= uTaps) break;
        vec2 uv = vUv + DISK[i] * radius * uTexel;
        // o que está nítido não se espalha por cima do que está desfocado
        float w = 0.15 + smoothstep(0.0, radius, blurAt(uv) + 0.35);
        sum += texture2D(uScene, uv).rgb * w;
        weight += w;
      }
      color = sum / weight;
    }
  }
  vec2 v = vUv - 0.5;
  color *= 1.0 - uVignette * smoothstep(0.25, 0.85, dot(v, v) * 2.2);
  gl_FragColor = vec4(color, 1.0);
}
`;
