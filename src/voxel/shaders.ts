/** Shaders da vista em voxels (GLSL ES 3.0). */
import { ATLAS_H, ATLAS_W } from './geometry';
import { BEND_GRASS, GRADE, LEAFY_RIM, MEADOW_SKY, MEADOW_WATER } from './meadow';

const PRECISION = /* glsl */ `
precision highp float;
precision highp int;
precision highp usampler2D;
precision highp sampler2DShadow;
`;

// -------------------------------------------------------------------- atlas

export const FULLSCREEN_VERTEX = /* glsl */ `
precision highp float;
in vec3 position;
out vec2 vUv;
void main() {
  vUv = position.xy * 0.5 + 0.5;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;

/** Desenha todos os metatiles, a partir dos tiles e paletas que o jogo tem agora. */
export const ATLAS_FRAGMENT = /* glsl */ `
${PRECISION}
uniform usampler2D uEntries;
uniform usampler2D uTiles;
uniform usampler2D uGround;
uniform usampler2D uGroundColors;
uniform sampler2D uPalette;
out vec4 outColor;

int lastColor;
vec4 texel(uint entry, ivec2 p) {
  if ((entry & 0x400u) != 0u) p.x = 7 - p.x;
  if ((entry & 0x800u) != 0u) p.y = 7 - p.y;
  int at = int(entry & 0x3ffu) * 32 + p.y * 4 + (p.x >> 1);
  uint two = texelFetch(uTiles, ivec2(at & 255, at >> 8), 0).r;
  int c = int((p.x & 1) == 1 ? two >> 4 : two & 15u);
  lastColor = 0;
  if (c == 0) return vec4(0.0);
  lastColor = int(entry >> 12) * 16 + c;
  return vec4(texelFetch(uPalette, ivec2(lastColor, 0), 0).rgb, 1.0);
}

void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  int part = p.y / 256;
  int row = p.y & 255;
  ivec2 slot = ivec2(p.x >> 4, row >> 4);
  ivec2 px = ivec2(p.x & 15, row & 15);
  int q = (px.y >> 3) * 2 + (px.x >> 3);
  ivec2 inner = px & 7;
  vec4 low = texel(texelFetch(uEntries, ivec2(slot.x * 8 + q, slot.y), 0).r, inner);
  bool floorColor = texelFetch(uGroundColors, ivec2(lastColor, 0), 0).r == 1u;
  vec4 high = texel(texelFetch(uEntries, ivec2(slot.x * 8 + 4 + q, slot.y), 0).r, inner);
  vec4 backdrop = vec4(texelFetch(uPalette, ivec2(0, 0), 0).rgb, 1.0);
  if (part == 0) outColor = low.a > 0.5 ? low : backdrop;
  else if (part == 1) outColor = high.a > 0.5 ? high : low.a > 0.5 ? low : backdrop;
  else {
    uint known = texelFetch(uGround, slot, 0).r;
    bool ground = known < 16u && (((known >> uint(q)) & 1u) == 1u || floorColor);
    outColor = high.a > 0.5 ? high : ground ? vec4(0.0) : low;
  }
}
`;

// --------------------------------------------------------------------- luz

const LIGHT = /* glsl */ `
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform vec3 uSkyColor;
uniform vec3 uBounceColor;
uniform vec3 uLamp;
uniform vec3 uFogColor;
uniform vec3 uZenith;
uniform vec2 uFogRange;
uniform sampler2DShadow uShadowMap;
uniform mat4 uShadowMatrix;
uniform float uShadowOn;
uniform float uShadowTexel;
uniform float uTime;
uniform vec3 cameraPosition;
uniform float uModern; // 1 = luz, água e céu adaptados do Meadow (meadow.ts)
uniform float uGloom; // raio de luz numa gruta às escuras, 0 = sem escuridão

vec3 toLinear(vec3 c) { return c * (c * (c * 0.305306011 + 0.682171111) + 0.012522878); }
vec3 toScreen(vec3 c) { return max(1.055 * pow(max(c, 0.0), vec3(0.416666667)) - 0.055, 0.0); }

/** 1 ao sol, 0 à sombra. */
float sunAt(vec3 world, vec3 n) {
  if (uShadowOn < 0.5) return 1.0;
  vec4 s = uShadowMatrix * vec4(world + n * 0.9, 1.0);
  if (any(lessThan(s.xy, vec2(0.002))) || any(greaterThan(s.xy, vec2(0.998))) || s.z > 0.999) return 1.0;
  float sum = 0.0;
  for (int y = -1; y <= 1; y++)
    for (int x = -1; x <= 1; x++)
      sum += texture(uShadowMap, vec3(s.xy + vec2(x, y) * uShadowTexel * 1.25, s.z));
  return sum / 9.0;
}

vec3 lightAt(vec3 world, vec3 n) {
  float d = max(dot(n, uSunDir), 0.0);
  vec3 ambient = mix(uBounceColor, uSkyColor, n.y * 0.5 + 0.5);
  ambient += uLamp * smoothstep(120.0, 8.0, distance(world, vec3(0.0, 10.0, 8.0)));
  return ambient + (d > 0.0 ? uSunColor * d * sunAt(world, n) : vec3(0.0));
}

${GRADE}
vec3 finish(vec3 color, vec3 world) {
  float far = distance(world, cameraPosition);
  if (uModern > 0.5) {
    // ar limpo: o que está em jogo não se vela; ao longe a cor arrefece antes da névoa
    float away = length(world.xz) / 16.0;
    float wash = uGloom > 0.0 ? 0.0 : 0.20 * smoothstep(14.0, 30.0, away) + 0.32 * smoothstep(34.0, 80.0, away);
    color = mix(grade(color), mix(uFogColor, uZenith, 0.35), uFogRange.x > 1e5 ? 0.0 : wash);
  }
  color = mix(color, uFogColor, smoothstep(uFogRange.x, uFogRange.y, far) * 0.92);
  // grutas sem luz: só se vê à volta da personagem
  if (uGloom > 0.0) color *= smoothstep(uGloom + 26.0, uGloom - 4.0, length(world.xz));
  return toScreen(color);
}
`;

const ATLAS_SAMPLE = /* glsl */ `
uniform sampler2D uAtlas;
/**
 * Amostra do atlas com as fronteiras entre píxeis suavizadas só à largura de
 * um píxel do ecrã, sem apanhar cor do metatile do lado.
 */
vec4 atlasAt(vec2 uv, vec2 cell) {
  vec2 p = uv / 16.0;
  vec2 width = max(fwidth(p), vec2(1e-4));
  vec2 t = p - 0.5;
  vec2 b = floor(t);
  vec2 f = clamp((t - b - 0.5) / width + 0.5, 0.0, 1.0);
  vec2 q = clamp(b + 0.5 + f, cell * 16.0 + 0.5, cell * 16.0 + 15.5);
  return texture(uAtlas, q / vec2(${ATLAS_W.toFixed(1)}, ${ATLAS_H.toFixed(1)}));
}
`;

// ------------------------------------------------------------------- mundo

/** Terreno, objetos (INSTANCED) e os seus reflexos (MIRROR). */
export const WORLD_VERTEX = /* glsl */ `
${PRECISION}
uniform mat4 modelMatrix;
uniform mat4 viewMatrix;
uniform mat4 projectionMatrix;
uniform float uRise;
uniform float uWind;
uniform float uTime;
uniform float uWaterDrop;
${BEND_GRASS}
in vec3 position;
in vec2 aUv;
in vec4 aCell;
in vec4 aNormal;
#ifdef INSTANCED
in vec4 aPlace;
#endif
out vec2 vUv;
flat out vec2 vCell;
out vec3 vWorld;
out vec3 vNormal;
out float vShade;
flat out float vFlag;
out vec2 vMap;

void main() {
  vec3 p = position;
  float shade = aCell.z / 255.0;
  float ground = 0.0;
#ifdef INSTANCED
  float k = p.y / 48.0;
  float phase = uTime * 1.1 + aPlace.w * 6.28 + aPlace.x * 0.013;
  p.x += (sin(phase) * 0.7 + sin(phase * 2.3) * 0.3) * k * k * 1.1 * uWind;
  p += aPlace.xyz;
  ground = aPlace.y;
#else
  if (aCell.w > 0.5 && shade > 0.9) {
    float phase = uTime * 1.7 + p.x * 0.09 + p.z * 0.07;
    p.x += sin(phase) * 1.3 * uWind;
  }
#endif
  p.y *= uRise;
#ifdef MIRROR
  p.y = 2.0 * (ground - uWaterDrop) * uRise - p.y;
#endif
  vec4 world = modelMatrix * vec4(p, 1.0);
#ifndef INSTANCED
  // só as pontas das lâminas se dobram; o pé fica onde está
  if (aCell.w > 0.5 && shade > 0.9) world.xyz = bendGrass(world.xyz, world.y - 11.0 * uRise, 1.0);
#endif
  vUv = aUv;
  vCell = aCell.xy;
  vWorld = world.xyz;
  vNormal = aNormal.xyz;
  vShade = shade;
  vFlag = aCell.w;
  vMap = position.xz;
  gl_Position = projectionMatrix * viewMatrix * world;
}
`;

export const WORLD_FRAGMENT = /* glsl */ `
${PRECISION}
${LIGHT}
${ATLAS_SAMPLE}
${LEAFY_RIM}
uniform vec3 uPeek; // jogador no ecrã (píxeis) e raio
in vec2 vUv;
flat in vec2 vCell;
in vec3 vWorld;
in vec3 vNormal;
in float vShade;
flat in float vFlag;
in vec2 vMap;
out vec4 outColor;

float bayer(ivec2 p) {
  int v = 0;
  ivec2 q = p ^ p.yx;
  for (int i = 0; i < 2; i++) {
    int bx = (p.x >> i) & 1;
    int by = (p.y >> i) & 1;
    v |= ((bx ^ by) << (3 - 2 * i)) | (by << (2 - 2 * i));
  }
  return (float(v) + 0.5) / 16.0;
}

/** Perfil das lâminas de relva: altura de cada uma, em fração do cartão. */
float blades(vec2 px) {
  float id = floor(px.x);
  float h = fract(sin(id * 12.9898 + floor(vMap.y / 8.0) * 78.233) * 43758.5453);
  float pointy = 1.0 - abs(fract(px.x / 4.0 + h * 0.2) - 0.5) * 0.9;
  return 0.45 + 0.55 * h * pointy + 0.12 * pointy;
}

void main() {
  vec4 texel = atlasAt(vUv, vCell);
  if (texel.a < 0.5) discard;
  vec3 n = normalize(vNormal);
  if (vFlag > 0.5) {
    // nas lâminas a "sombra" é a altura: 0 na raiz, 1 na ponta
    if (vShade > blades(vec2(vMap.x, 0.0))) discard;
  }
#ifdef INSTANCED
#ifndef MIRROR
  // o que tapa a personagem fica rendilhado à volta dela
  if (uPeek.z > 0.0 && vWorld.z > 9.0) {
    vec2 d = (gl_FragCoord.xy - uPeek.xy) / (uPeek.z * vec2(0.68, 1.0));
    if (uModern > 0.5) {
      if (length(d) < leafyRim(vec3(vMap.x, vWorld.y, vMap.y)) * 0.92) discard;
    }
    float keep = uModern > 0.5 ? 1.0 : smoothstep(0.35, 1.0, dot(d, d));
    if (keep < 1.0 && bayer(ivec2(gl_FragCoord.xy) & 3) > 0.22 + 0.78 * keep) discard;
  }
#endif
#endif
  vec3 albedo = toLinear(texel.rgb / texel.a);
  float shade = vFlag > 0.5 ? mix(0.62, 1.06, vShade) : vShade;
  vec3 color = albedo * lightAt(vWorld, n) * shade;
#ifdef MIRROR
  color *= 0.8;
#endif
  outColor = vec4(finish(color, vWorld), 1.0);
}
`;

export const WORLD_DEPTH_FRAGMENT = /* glsl */ `
${PRECISION}
${ATLAS_SAMPLE}
in vec2 vUv;
flat in vec2 vCell;
out vec4 outColor;
void main() {
  if (atlasAt(vUv, vCell).a < 0.5) discard;
  outColor = vec4(1.0);
}
`;

export const WATER_FRAGMENT = /* glsl */ `
${PRECISION}
${LIGHT}
${ATLAS_SAMPLE}
${MEADOW_WATER}
uniform float uReflect;
uniform vec2 uOrigin;
uniform vec3 uFadeMul;
uniform vec3 uFadeAdd;
uniform float uDetail; // 0 tira a rede de luz do fundo, que é o que custa mais
in vec2 vUv;
flat in vec2 vCell;
in vec3 vWorld;
in vec2 vMap;
in float vShade;
out vec4 outColor;

float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float noise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x), mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), f.x), f.y);
}

void main() {
  vec3 albedo = toLinear(atlasAt(vUv, vCell).rgb);
  if (uModern > 0.5) {
    vec3 V = normalize(cameraPosition - vWorld);
    vec3 up = vec3(0.0, 1.0, 0.0);
    float sun = sunAt(vWorld, up);
    vec3 light = mix(uBounceColor, uSkyColor, 0.9) + uSunColor * uSunDir.y * sun + uLamp * smoothstep(120.0, 8.0, distance(vWorld, vec3(0.0, 10.0, 8.0)));
    float shine;
    // a distância à margem vem no vértice, em meios píxeis
    vec3 c = meadowWater((vWorld.xz + uOrigin) / 16.0, vShade * 127.5 / 16.0, V, albedo, light, sun, uTime, uDetail, shine);
    c = finish(c, vWorld) * uFadeMul + uFadeAdd;
    outColor = vec4(c, uGloom > 0.0 ? 1.0 : mix(1.0, 0.84 - shine * 0.3, uReflect));
    return;
  }
  vec2 m = vMap;
  float t = uTime;
  float a = noise(m * 0.11 + vec2(t * 0.35, t * 0.21));
  float b = noise(m * 0.23 - vec2(t * 0.27, -t * 0.33));
  vec3 n = normalize(vec3((a - 0.5) * 0.34, 1.0, (b - 0.5) * 0.34));
  vec3 eye = normalize(cameraPosition - vWorld);
  float fresnel = pow(1.0 - max(dot(eye, n), 0.0), 3.0);
  vec3 color = albedo * lightAt(vWorld, n);
  // reflexo do céu e brilho do sol nas cristas
  color = mix(color, uFogColor, fresnel * 0.55);
  float glint = pow(max(dot(reflect(-uSunDir, n), eye), 0.0), 90.0);
  color += uSunColor * glint * 0.5 * smoothstep(0.62, 0.8, a * 0.6 + b * 0.5);
  outColor = vec4(finish(color, vWorld), uGloom > 0.0 ? 1.0 : mix(1.0, 0.7 - fresnel * 0.2, uReflect));
}
`;

// ------------------------------------------------------------- personagens

/**
 * Cada retângulo é uma parte de um sprite do jogo, de pé e virada para a
 * câmara. Os píxeis vêm diretamente da memória de sprites.
 */
export const FIGURE_VERTEX = /* glsl */ `
${PRECISION}
uniform mat4 viewMatrix;
uniform mat4 projectionMatrix;
uniform float uRise;
uniform vec3 uSunDir;
uniform float uWaterDrop;
uniform vec3 cameraPosition;
in vec3 position;
in vec4 aPos;   // centro x, chão, z, altura acima do chão
in vec4 aRect;  // canto (x, y) relativo ao centro e à base, largura, altura
in vec4 aTile;  // tile, paleta, inversão (1 = x, 2 = y), deitado
in vec2 aFront; // plano z à frente do qual se desenha, e 1 se for só através do vão da porta
out vec3 vDoor; // ponto desse plano (x, y em píxeis), e o mesmo 1
out vec2 vPx;
flat out vec4 vTile;
flat out vec2 vSize;
out vec3 vWorld;
flat out vec3 vFeet;
void main() {
  vec2 c = position.xy; // 0..1, y para baixo
  vec3 p;
  if (aTile.w > 0.5) {
#ifdef SHADOW
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    return;
#endif
    p = vec3(aPos.x + aRect.x + c.x * aRect.z, aPos.y * uRise + 0.35, aPos.z - (aRect.y - c.y * aRect.w));
  } else {
    vec2 right = vec2(1.0, 0.0);
#ifdef SHADOW
    // de frente para o sol, para a sombra ter corpo
    right = normalize(vec2(uSunDir.z, -uSunDir.x));
    if (right.x < 0.0) right = -right;
#endif
    float x = aRect.x + c.x * aRect.z;
    float y = (aPos.w + aRect.y - c.y * aRect.w) * uRise;
#ifdef MIRROR
    y = -y - 2.0 * uWaterDrop * uRise;
#endif
    p = vec3(aPos.x + x * right.x, aPos.y * uRise + y, aPos.z + x * right.y);
  }
  vPx = c * aRect.zw;
  vTile = aTile;
  vSize = aRect.zw;
  vWorld = p;
  vFeet = vec3(aPos.x, aPos.y * uRise, aPos.z);
  vec3 seen = p;
  vDoor = vec3(0.0);
#if !defined(SHADOW) && !defined(MIRROR)
  if (aFront.x > p.z && cameraPosition.z > aFront.x + 1.0) {
    // o mesmo sítio no ecrã, mas à profundidade do plano: o que lá está não a tapa
    seen = cameraPosition + (p - cameraPosition) * ((aFront.x - cameraPosition.z) / (p.z - cameraPosition.z));
    vDoor = vec3(seen.x, seen.y / uRise, aFront.y);
  }
#endif
  gl_Position = projectionMatrix * viewMatrix * vec4(seen, 1.0);
#ifndef SHADOW
  if (aTile.w < 0.5) {
    // a perspetiva inclinaria as figuras para fora nas bordas do ecrã: ficam direitas
    vec4 feet = projectionMatrix * viewMatrix * vec4(vFeet, 1.0);
    gl_Position.x = (feet.x + (p.x - aPos.x) * projectionMatrix[0][0]) / feet.w * gl_Position.w;
  }
#endif
}
`;

const FIGURE_TEXEL = /* glsl */ `
uniform usampler2D uSprites;
uniform sampler2D uPalette;
uniform float uMapping1d;
in vec2 vPx;
flat in vec4 vTile;
flat in vec2 vSize;

vec4 pixelAt(ivec2 p) {
  ivec2 size = ivec2(vSize);
  if (p.x < 0 || p.y < 0 || p.x >= size.x || p.y >= size.y) return vec4(0.0);
  int flip = int(vTile.z);
  if ((flip & 1) != 0) p.x = size.x - 1 - p.x;
  if ((flip & 2) != 0) p.y = size.y - 1 - p.y;
  int stride = uMapping1d > 0.5 ? size.x >> 3 : 32;
  int tile = (int(vTile.x) + (p.y >> 3) * stride + (p.x >> 3)) & 1023;
  int at = tile * 32 + (p.y & 7) * 4 + ((p.x & 7) >> 1);
  uint two = texelFetch(uSprites, ivec2(at & 255, at >> 8), 0).r;
  int c = int((p.x & 1) == 1 ? two >> 4 : two & 15u);
  if (c == 0) return vec4(0.0);
  return vec4(texelFetch(uPalette, ivec2(int(vTile.y) * 16 + c, 0), 0).rgb, 1.0);
}
`;

/** O vão da porta que está a abrir (ver doors.ts): origem em píxeis e recorte. */
const OPENING_TEST = /* glsl */ `
uniform sampler2D uOpening;
uniform vec2 uDoor;
bool throughDoor(vec2 at) {
  ivec2 p = ivec2(floor(at - uDoor));
  if (any(lessThan(p, ivec2(0))) || any(greaterThanEqual(p, textureSize(uOpening, 0)))) return false;
  return texelFetch(uOpening, p, 0).r > 0.5;
}
`;

export const FIGURE_FRAGMENT = /* glsl */ `
${PRECISION}
${LIGHT}
${FIGURE_TEXEL}
${OPENING_TEST}
in vec3 vWorld;
in vec3 vDoor;
flat in vec3 vFeet;
out vec4 outColor;
void main() {
  if (vDoor.z > 0.5 && !throughDoor(vDoor.xy)) discard;
  // as mesmas fronteiras suaves do atlas, feitas à mão
  vec2 width = max(fwidth(vPx), vec2(1e-4));
  vec2 t = vPx - 0.5;
  vec2 b = floor(t);
  vec2 f = clamp((t - b - 0.5) / width + 0.5, 0.0, 1.0);
  ivec2 i = ivec2(b);
  vec4 texel = mix(
    mix(pixelAt(i), pixelAt(i + ivec2(1, 0)), f.x),
    mix(pixelAt(i + ivec2(0, 1)), pixelAt(i + ivec2(1, 1)), f.x), f.y);
  if (texel.a < 0.5) discard;
  vec3 albedo = toLinear(texel.rgb / texel.a);
  // a luz é a do sítio onde a personagem tem os pés: assim não faz sombra a si própria
  vec3 n = normalize(vec3(-0.1, 0.75, 0.65));
  vec3 light = mix(uBounceColor, uSkyColor, 0.85) + uLamp * smoothstep(120.0, 8.0, distance(vFeet, vec3(0.0, 0.0, 4.0))) + uSunColor * max(dot(n, uSunDir), 0.0) * (0.25 + 0.75 * sunAt(vFeet + vec3(0.0, 9.0, 4.0), vec3(0.0)));
  vec3 color = albedo * light;
  if (uModern > 0.5) {
    // a silhueta apanha a luz do lado do sol
    ivec2 side = ivec2(uSunDir.x < 0.0 ? -1 : 1, 0);
    bool edge = pixelAt(i + side).a < 0.5 || pixelAt(i + ivec2(0, -1)).a < 0.5;
    if (edge) color += uSunColor * 0.16 * sunAt(vFeet + vec3(0.0, 9.0, 4.0), vec3(0.0)) * (0.35 + albedo);
  }
#ifdef MIRROR
  color *= 0.8;
#endif
  outColor = vec4(finish(color, vWorld), 1.0);
}
`;

export const FIGURE_DEPTH_FRAGMENT = /* glsl */ `
${PRECISION}
${FIGURE_TEXEL}
out vec4 outColor;
void main() {
  if (pixelAt(ivec2(vPx)).a < 0.5) discard;
  outColor = vec4(1.0);
}
`;

/** A porta a abrir: os tiles que o jogo tem no ecrã, encostados à fachada e só onde mudou alguma coisa. */
export const DOOR_VERTEX = /* glsl */ `
${PRECISION}
uniform mat4 viewMatrix;
uniform mat4 projectionMatrix;
uniform float uRise;
in vec3 position;
in vec4 aPos;  // canto inferior esquerdo de um tile, e a sua ordem
in vec4 aTile; // tile, paleta, inversão
out vec2 vPx;
flat out vec4 vTile;
flat out vec2 vSize;
out vec3 vWorld;
out vec2 vAt;
void main() {
  vPx = position.xy * 8.0;
  vTile = aTile;
  vSize = vec2(8.0);
  vAt = aPos.xy + vec2(vPx.x, 8.0 - vPx.y);
  vWorld = vec3(vAt.x, vAt.y * uRise, aPos.z + 0.25 + aPos.w * 0.05);
  gl_Position = projectionMatrix * viewMatrix * vec4(vWorld, 1.0);
}
`;
export const DOOR_FRAGMENT = /* glsl */ `
${PRECISION}
${LIGHT}
${FIGURE_TEXEL}
${OPENING_TEST}
in vec3 vWorld;
in vec2 vAt;
out vec4 outColor;
void main() {
  if (!throughDoor(vAt)) discard;
  vec4 texel = pixelAt(ivec2(floor(vPx)));
  if (texel.a < 0.5) discard;
  outColor = vec4(finish(toLinear(texel.rgb) * lightAt(vWorld, vec3(0.0, 0.0, 1.0)), vWorld), 1.0);
}
`;

/** A montada na água (ver mount.ts). */
export const MOUNT_VERTEX = /* glsl */ `
${PRECISION}
uniform mat4 viewMatrix;
uniform mat4 projectionMatrix;
uniform float uRise;
uniform vec3 uPlace;
uniform vec3 uSprite; // tile, paleta, inversão
in vec3 position;
in vec2 aUv;
in vec3 aNormal;
out vec2 vPx;
flat out vec4 vTile;
flat out vec2 vSize;
out vec3 vWorld;
out vec3 vNormal;
void main() {
  vPx = aUv;
  vTile = vec4(uSprite, 0.0);
  vSize = vec2(32.0);
  vNormal = aNormal;
  vWorld = uPlace + position;
  vWorld.y *= uRise;
  gl_Position = projectionMatrix * viewMatrix * vec4(vWorld, 1.0);
}
`;
export const MOUNT_FRAGMENT = /* glsl */ `
${PRECISION}
${LIGHT}
${FIGURE_TEXEL}
in vec3 vWorld;
in vec3 vNormal;
out vec4 outColor;
void main() {
  vec4 texel = pixelAt(ivec2(floor(vPx)));
  if (texel.a < 0.5) discard;
  outColor = vec4(finish(toLinear(texel.rgb) * lightAt(vWorld, normalize(vNormal)), vWorld), 1.0);
}
`;
export const PLAIN_DEPTH_FRAGMENT = /* glsl */ `
precision highp float;
out vec4 outColor;
void main() { outColor = vec4(1.0); }
`;

/** Mancha escura junto aos pés: prende a personagem ao chão. */
export const BLOB_VERTEX = /* glsl */ `
${PRECISION}
uniform mat4 viewMatrix;
uniform mat4 projectionMatrix;
uniform float uRise;
in vec3 position;
in vec4 aPos;
in vec4 aRect;
in vec4 aTile;
out vec2 vAt;
flat out float vStrength;
void main() {
  vAt = position.xy * 2.0 - 1.0;
  float r = clamp(aRect.z * 0.36, 4.0, 14.0);
  vStrength = aTile.w > 0.5 ? 0.0 : 1.0 / (1.0 + aPos.w * 0.08);
  vec3 p = vec3(aPos.x + vAt.x * r, aPos.y * uRise + 0.3, aPos.z + vAt.y * r * 0.62);
  gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
}
`;
export const BLOB_FRAGMENT = /* glsl */ `
precision highp float;
in vec2 vAt;
flat in float vStrength;
out vec4 outColor;
void main() {
  float d = dot(vAt, vAt);
  if (d > 1.0 || vStrength <= 0.0) discard;
  outColor = vec4(0.03, 0.05, 0.12, 0.42 * vStrength * (1.0 - smoothstep(0.25, 1.0, d)));
}
`;

// ---------------------------------------------------------- fundo e imagem

export const APRON_VERTEX = /* glsl */ `
precision highp float;
uniform mat4 modelMatrix;
uniform mat4 viewMatrix;
uniform mat4 projectionMatrix;
in vec3 position;
out vec3 vWorld;
void main() {
  vec4 world = modelMatrix * vec4(position, 1.0);
  vWorld = world.xyz;
  gl_Position = projectionMatrix * viewMatrix * world;
}
`;
export const APRON_FRAGMENT = /* glsl */ `
${PRECISION}
${LIGHT}
uniform vec3 uColor;
in vec3 vWorld;
out vec4 outColor;
void main() {
  // um pouco mais escuro do que ao sol: é a copa de uma floresta vista de longe
  outColor = vec4(finish(uColor * lightAt(vWorld, vec3(0.0, 1.0, 0.0)) * 0.8, vWorld), 1.0);
}
`;

export const SKY_FRAGMENT = /* glsl */ `
precision highp float;
uniform mat4 uInverse;
uniform vec3 uFogColor;
uniform vec3 uZenith;
uniform vec3 uSunColor;
uniform vec3 uSkyColor;
uniform vec3 uFadeMul;
uniform vec3 uFadeAdd;
uniform float uModern;
uniform float uTurn;
in vec2 vUv;
out vec4 outColor;
${MEADOW_SKY}
vec3 toScreen(vec3 c) { return max(1.055 * pow(max(c, 0.0), vec3(0.416666667)) - 0.055, 0.0); }
void main() {
  vec4 a = uInverse * vec4(vUv * 2.0 - 1.0, -1.0, 1.0);
  vec4 b = uInverse * vec4(vUv * 2.0 - 1.0, 1.0, 1.0);
  vec3 dir = normalize(b.xyz / b.w - a.xyz / a.w);
  if (uModern > 0.5) {
    vec3 bright = min(uSunColor * 0.95 + uSkyColor * 0.45, 1.0);
    vec3 dim = uSkyColor * 1.25;
    vec3 c = meadowSky(asin(clamp(dir.y, -1.0, 1.0)), atan(dir.x, -dir.z) + uTurn, uFogColor, uZenith, bright, dim);
    outColor = vec4(toScreen(c) * uFadeMul + uFadeAdd, 1.0);
    return;
  }
  outColor = vec4(toScreen(mix(uFogColor, uZenith, smoothstep(-0.02, 0.5, dir.y))), 1.0);
}
`;

/** Desfoque de miniatura: nítido à distância da personagem, suave à frente e atrás. */
export const POST_FRAGMENT = /* glsl */ `
precision highp float;
uniform sampler2D uScene;
uniform sampler2D uDepth;
uniform vec2 uTexel;
uniform vec2 uClip;
uniform vec3 uFocus; // distância, faixa nítida, transição
// com quem está em jogo dentro da faixa: linha do chão a sul, a norte, e onde o desfoque começa e acaba
uniform vec4 uBand;
uniform vec3 uRay; // z da câmara, e quanto z se anda por unidade de profundidade
uniform float uModern;
uniform float uMaxBlur;
uniform int uTaps;
uniform float uVignette;
in vec2 vUv;
out vec4 outColor;

const vec2 DISK[16] = vec2[16](
  vec2(-0.613, 0.354), vec2(0.170, -0.676), vec2(0.534, 0.511), vec2(-0.262, -0.204),
  vec2(0.935, -0.084), vec2(-0.107, 0.905), vec2(-0.830, -0.412), vec2(0.330, 0.126),
  vec2(0.652, -0.611), vec2(-0.469, 0.811), vec2(-0.325, -0.874), vec2(0.086, 0.455),
  vec2(-0.944, 0.107), vec2(0.763, 0.214), vec2(0.283, -0.292), vec2(0.471, 0.842)
);

float blurAt(vec2 uv) {
  float z = texture(uDepth, uv).r * 2.0 - 1.0;
  float depth = (2.0 * uClip.x * uClip.y) / (uClip.y + uClip.x - z * (uClip.y - uClip.x));
  if (uModern > 0.5) {
    // mede-se no chão: uma coisa alta ao lado da personagem fica tão nítida como ela
    float z = uRay.x + depth * (uRay.y + uRay.z * uv.y);
    float beyond = smoothstep(uBand.z, uBand.w, uBand.y - z) * (texture(uDepth, uv).r > 0.99999 ? 0.3 : 1.0);
    float close = smoothstep(uBand.z * 1.2, uBand.w * 0.7, z - uBand.x);
    return max(beyond, close * 0.9) * uMaxBlur;
  }
  return clamp((abs(depth - uFocus.x) - uFocus.y) / uFocus.z, 0.0, 1.0) * uMaxBlur;
}

void main() {
  vec3 color = texture(uScene, vUv).rgb;
  if (uTaps > 0 && uMaxBlur > 0.0) {
    float radius = blurAt(vUv);
    if (radius > 0.3) {
      vec3 sum = color;
      float weight = 1.0;
      for (int i = 0; i < 16; i++) {
        if (i >= uTaps) break;
        vec2 uv = vUv + DISK[i] * radius * uTexel;
        float w = 0.12 + smoothstep(0.0, radius, blurAt(uv) + 0.3);
        sum += texture(uScene, uv).rgb * w;
        weight += w;
      }
      color = sum / weight;
    }
  }
  vec2 v = vUv - 0.5;
  color *= 1.0 - uVignette * smoothstep(0.3, 0.95, dot(v, v) * 2.2);
  outColor = vec4(color, 1.0);
}
`;
