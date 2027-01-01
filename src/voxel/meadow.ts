/**
 * Água, céu, relva e foco adaptados do motor "Meadow" do projeto superdream
 * (https://github.com/achimala/superdream), de Metal para GLSL ES 3.0.
 *
 * Copyright (c) 2026 Anshu Chimala and the superdream contributors. Licença MIT;
 * o texto completo está em public/licenses/superdream-MIT.txt.
 *
 * Só se usou a parte do projeto que está sob MIT (ios/Rendering/Meadow). O que é
 * específico de um jogo tem outra licença e não entrou aqui.
 *
 * O que mudou: a distância à margem vem do mapa do jogo e não de uma malha feita
 * à mão, as cores seguem a hora do dia, não há ondas a rebentar, e a textura de
 * ruído é gerada aqui.
 */

/** Ruído macio, preso ao sítio. */
const NOISE = /* glsl */ `
float softNoise(vec2 xy) {
  vec2 uv = floor(xy);
  vec4 x = uv.x + vec4(0.0, 1.0, 0.0, 1.0);
  vec4 y = uv.y + vec4(0.0, 0.0, 1.0, 1.0);
  vec4 salt = fract(x * 0.03773 + y * 0.1171);
  salt = fract((salt * 17.334 + 2.121) * salt * (salt + 17.61));
  vec2 f = fract(xy);
  f = f * f * (3.0 - 2.0 * f);
  vec2 row = mix(salt.xz, salt.yw, f.x);
  return mix(row.x, row.y, f.y);
}
`;

/** O brilho comprime-se no fim da escala, em vez de queimar. */
export const GRADE = /* glsl */ `
vec3 grade(vec3 c) { return min(c, 0.68) + 0.32 * (1.0 - exp(-max(c - 0.68, 0.0) / 0.32)); }
`;

/**
 * A superfície da água. Distâncias em células: `s` é a que vai até à margem.
 * Precisa de LIGHT (shaders.ts) e de `uNoise`, a textura de noiseTexture().
 */
export const MEADOW_WATER = /* glsl */ `
uniform sampler2D uNoise;
${NOISE}
vec2 scatter(vec2 cell) {
  uvec2 u = uvec2(ivec2(cell) + 65536) * 1664525u + 1013904223u;
  u.x += u.y * 1664525u; u.y += u.x * 1664525u;
  u ^= u >> 16u;
  u.x += u.y * 1664525u; u.y += u.x * 1664525u;
  u ^= u >> 16u;
  return vec2(u & 0xffffffu) / 16777216.0;
}
/** Luz dobrada por uma superfície com ondas: paredes finas entre células lentas. */
float causticNet(vec2 p, float t) {
  p += 0.16 * vec2(sin(p.y * 2.1 + t * 0.8), sin(p.x * 2.6 - t * 0.7));
  vec2 cell = floor(p), f = p - cell;
  float a = 9.0, b = 9.0;
  for (int y = -1; y <= 1; ++y) for (int x = -1; x <= 1; ++x) {
    vec2 o = vec2(x, y), h = scatter(cell + o);
    vec2 d = o + 0.5 + 0.40 * sin(t + 6.2832 * h) - f;
    float e = dot(d, d);
    if (e < a) { b = a; a = e; } else b = min(b, e);
  }
  float wall = sqrt(b) - sqrt(a);
  return exp2(-13.0 * wall) + 0.42 * exp2(-3.6 * wall);
}
/** Espuma em renda; 'cover' é quanta sobra. */
float laceFoam(vec2 q, float cover, float t, out float body) {
  float lace = 0.58 * texture(uNoise, q * 0.30 + t * vec2(0.004, 0.010)).b
             + 0.42 * texture(uNoise, q.yx * 0.86 - t * vec2(0.006, 0.002)).b;
  float k = 1.04 - cover;
  body = clamp((lace + 0.10 - k) * 3.0, 0.0, 1.0);
  return smoothstep(k, k + 0.12, lace + 0.10) * smoothstep(0.04, 0.22, cover);
}
vec3 skyGradient(vec3 ray) { return mix(uFogColor, uZenith, smoothstep(0.0, 0.7, max(ray.y, 0.0))); }

vec3 meadowWater(vec2 q, float s, vec3 V, vec3 painted, vec3 light, float sun, float t, float detail, out float fresnel) {
  // ondulação curta, mais calma junto à margem
  vec4 a = texture(uNoise, q * 0.155 + t * vec2(0.0060, 0.0105));
  vec4 b = texture(uNoise, q.yx * 0.37 + t * vec2(0.0150, -0.0090));
  vec4 fine = texture(uNoise, q * 0.93 + t * vec2(-0.021, 0.027));
  vec2 chop = ((a.rg - 0.5) * 1.2 + (b.gr - 0.5) * 0.95 + (fine.rg - 0.5) * 0.55) * mix(0.45, 1.0, smoothstep(0.0, 1.2, s));
  vec3 N = normalize(vec3(-chop.x * 0.62, 1.0, -chop.y * 0.62));
  float broad = softNoise(q * vec2(0.13, 0.21) + 5.1);

  // o fundo desce a partir da margem
  float depth = min(3.6, 0.16 + 0.66 * s + 0.05 * s * s);
  float path = depth * (1.0 + 0.50 / max(V.y, 0.34));
  vec3 bed = vec3(0.80, 0.68, 0.45) * (1.0 + 0.16 * (softNoise(q * vec2(1.05, 1.5)) - 0.5));
  float gather = smoothstep(0.02, 0.20, depth) * exp2(-0.75 * depth) * sun * detail;
  if (gather > 0.02) {
    vec2 at = q + 0.10 * chop;
    float net = causticNet(at * 1.75, t * 0.9 + 0.7), wide = causticNet(at.yx * 1.05 + 7.0, t * 0.7);
    bed *= 1.0 + gather * (1.15 * net * (0.45 + wide) - 0.20);
  }
  // o vermelho perde-se primeiro e depois o verde: areia, água-marinha, azul
  vec3 clear = exp(-vec3(1.38, 0.200, 0.150) * path);
  float veil = 1.0 - exp(-0.95 * path);
  float dab = depth * (1.0 + 0.55 * (broad - 0.5) + 0.16 * (a.a - 0.5));
  vec3 water = mix(vec3(0.030, 0.62, 0.64), vec3(0.008, 0.38, 0.62), smoothstep(0.35, 1.5, dab));
  water = mix(water, vec3(0.006, 0.190, 0.50), smoothstep(1.3, 3.4, dab));
  // a cor que o jogo dá à sua água continua a mandar um pouco: pântano não é mar
  water = mix(water, painted, 0.30);
  float lit = clamp(1.0 + 1.15 * dot(N.xz, normalize(vec2(0.6, 0.35))), 0.55, 1.7);
  vec3 c = (bed * clear * (1.0 - 0.86 * veil) + water * veil * lit) * light;

  // o céu só se vê onde o olhar é rasante
  vec3 M = normalize(vec3(-chop.x * 0.6, 1.0, -chop.y * 0.6));
  fresnel = 0.02 + 0.62 * pow(1.0 - clamp(dot(M, V), 0.0, 1.0), 5.0);
  vec3 R = reflect(-V, M);
  R.y = abs(R.y);
  c = mix(c, skyGradient(R) * vec3(0.72, 0.92, 1.05), fresnel);

  // sol: facetas pequenas e duras, que piscam quando duas cópias da ondulação se cruzam
  vec3 H = normalize(V + normalize(vec3(-0.30, 0.62, -0.72)));
  vec2 want = H.xz / H.y, miss = want - N.xz / N.y + (fine.gr - 0.5) * 1.5;
  vec2 road = want + chop * 0.5;
  float facet = texture(uNoise, q * 1.27 - t * vec2(0.045, 0.018)).b * texture(uNoise, q.yx * 0.71 + t * vec2(0.022, 0.037)).b;
  float glint = smoothstep(0.62, 0.72, facet) * exp2(-2.8 * dot(miss, miss)) * exp2(-2.6 * dot(road, road)) * smoothstep(0.1, 1.0, s) * sun;
  c += uSunColor * 1.7 * glint;

  // a orla: uma linha de espuma que sobe e recua, e fios que ficam para trás
  float lobe = softNoise(q * 0.42 + 2.7) + 0.35 * softNoise(q * 1.25 + 9.2);
  float beat = fract(t * 0.19 + 0.55 * lobe);
  float rise = smoothstep(0.0, 0.34, beat) * (1.0 - smoothstep(0.34, 1.0, beat));
  float reach = 0.05 + 0.20 * rise + 0.10 * (softNoise(q * 2.1) - 0.5);
  float inside = s - reach;
  float edge = exp2(-1.4427 * pow(inside / 0.055, 2.0)) * (0.62 + 0.30 * rise);
  float trail = smoothstep(0.02, 0.09, inside) * exp2(-5.0 * max(inside, 0.0)) * (0.20 + 0.34 * rise);
  float body;
  float foam = laceFoam(q + 0.5 * chop, max(edge, trail), t, body);
  vec3 white = mix(vec3(0.70, 0.92, 0.97), vec3(1.10, 1.10, 1.05), body) * light;
  return mix(c, white, foam * 0.9);
}
`;

/** Céu pintado: cada nuvem é um monte de bolas macias iluminadas de lado. */
export const MEADOW_SKY = /* glsl */ `
float skyRandom(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.547); }
float skyGrain(vec2 p) {
  vec2 i = floor(p), f = p - i;
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(skyRandom(i), skyRandom(i + vec2(1.0, 0.0)), f.x),
             mix(skyRandom(i + vec2(0.0, 1.0)), skyRandom(i + 1.0), f.x), f.y);
}
vec3 skyHeads(vec2 p) {
  vec2 i = floor(p);
  float sum = 0.0;
  vec3 mean = vec3(0.0);
  for (int y = -1; y < 2; y++) for (int x = -1; x < 2; x++) {
    vec2 c = i + vec2(x, y);
    c += 0.5 + 0.42 * (2.0 * vec2(skyRandom(c), skyRandom(c + 19.7)) - 1.0);
    vec2 d = p - c;
    float r = dot(d, d), w = exp(-9.0 * r);
    sum += w;
    mean += w * vec3(d, r);
  }
  mean /= sum;
  return vec3(mean.xy, 1.0 - min(1.0, mean.z * 1.25));
}
vec4 skyBank(vec2 q, float seed, float cell, float foot, float size, vec3 low3, vec3 bright, vec3 dim) {
  vec2 p = q + (vec2(skyGrain(q * 16.0 / size * 0.3 + seed), skyGrain(q * 16.0 / size * 0.3 + seed + 31.0)) - 0.5) * 0.07 * size;
  float home = floor(p.x / cell), sum = 0.0, body = 0.0, low = 1.0;
  vec3 n = vec3(0.0);
  for (int k = -1; k < 2; k++) {
    vec2 key = vec2(home + float(k), seed);
    if (skyRandom(key + 7.3) < 0.2) continue;
    float grow = 0.42 + 0.75 * skyRandom(key), lean = 0.7 * (skyRandom(key + 5.9) - 0.5);
    vec2 at = vec2((home + float(k) + 0.5 + 0.45 * (skyRandom(key + 3.1) - 0.5)) * cell, foot);
    for (int j = 0; j < 11; j++) {
      float v = float(j) / 10.0, x = (fract(float(j) * 0.618 + skyRandom(key)) - 0.5) * 2.0 * (1.0 - 0.72 * v);
      float r = size * (0.21 - 0.07 * v) * (0.72 + 0.5 * skyRandom(key + float(j) * 3.9)) * (0.6 + 0.45 * grow);
      vec2 c = at + size * vec2(x * 0.62 + lean * v * v, (0.06 + 0.80 * v) * grow);
      vec2 d = (p - c) / r;
      float s = 1.0 - dot(d, d);
      if (s < -0.6) continue;
      float w = exp(5.0 * s);
      sum += w;
      body = max(body, s + 0.6);
      n += w * vec3(d, sqrt(max(s, 0.02)));
      low = min(low, (p.y - foot) / (size * grow));
    }
  }
  if (sum == 0.0) return vec4(0.0);
  n /= sum;
  vec3 a = skyHeads(p * 8.5 / size + seed), b = skyHeads(p * 21.0 / size + seed + 5.0);
  float edge = body - 0.6 + 0.42 * (a.z - 0.55) + 0.20 * (b.z - 0.5);
  float cover = smoothstep(-0.02, 0.07, edge) * smoothstep(0.0, 0.17, (p.y - foot) / size + 0.05 * (a.z - 0.5));
  if (cover <= 0.0) return vec4(0.0);
  n = normalize(n + vec3(a.xy, 0.0) + vec3(b.xy * 0.36, 0.0) + vec3(0.0, 0.0, 0.12));
  float lit = dot(n, normalize(vec3(-0.50, 0.74, 0.38))) + 0.18 * (a.z - 0.5) + 0.05 * (skyGrain(p * 60.0 / size) - 0.5);
  // três tons lisos com bordos macios, como de um pincel largo
  float tone = 0.42 * smoothstep(-0.20, 0.02, lit) + 0.36 * smoothstep(0.20, 0.36, lit) + 0.22 * smoothstep(0.52, 0.66, lit);
  tone *= mix(0.62, 1.0, smoothstep(0.0, 0.55, low));
  return vec4(mix(mix(dim, low3, 0.45 * (1.0 - smoothstep(0.0, 0.45, low))), bright, tone), cover);
}
/** 'up' e 'turn' em radianos; as cores são as da hora do dia. */
vec3 meadowSky(float up, float turn, vec3 low, vec3 high, vec3 bright, vec3 dim) {
  vec3 c = mix(low, high, pow(smoothstep(-0.03, 0.95, up), 0.72));
  if (up < -0.02) return c;
  vec2 q = vec2(turn, up) * 1.5;
  vec4 far = skyBank(q, 3.0, 0.34, 0.0, 0.26, low, bright, dim);
  c = mix(c, mix(far.rgb, low, 0.42), far.a * 0.9);
  vec4 near = skyBank(q, 17.0, 0.80, 0.03, 0.62, low, bright, dim);
  return mix(c, near.rgb, near.a);
}
`;

/** Quantos passos ficam marcados na relva ao mesmo tempo. */
export const TRACKS = 8;

/**
 * A relva dobra-se para longe dos pés e endireita-se depois. Cada marca é
 * (x, z, força, raio), nas coordenadas do mundo; só conta a mais forte.
 */
export const BEND_GRASS = /* glsl */ `
uniform vec4 uTracks[${TRACKS}];
vec3 bendGrass(vec3 p, float base, float flexible) {
  vec2 push = vec2(0.0);
  float pressure = 0.0;
  for (int i = 0; i < ${TRACKS}; i++) {
    vec4 t = uTracks[i];
    if (t.z <= 0.0) continue;
    vec2 v = p.xz - t.xy;
    float r = length(v);
    if (r >= t.w) continue;
    float strength = t.z * (1.0 - smoothstep(0.8, t.w, r));
    push += v * (max(0.0, strength - pressure) / max(1.0, r));
    pressure = max(pressure, strength);
  }
  float tall = p.y - base;
  p.xz += clamp(push, vec2(-1.0), vec2(1.0)) * min(5.0, tall * 0.62) * flexible;
  p.y = base + tall * (1.0 - 0.68 * clamp(pressure, 0.0, 1.0) * flexible);
  return p;
}
`;

/** Recorte irregular, como folhas, em vez de uma janela redonda. */
export const LEAFY_RIM = /* glsl */ `
float rimNoise(vec2 p) {
  vec2 i = floor(p), f = p - i;
  f = f * f * (3.0 - 2.0 * f);
  vec4 h = fract(sin(vec4(0.0, 1.0, 57.0, 58.0) + i.x + 57.0 * i.y) * 43758.55);
  return mix(mix(h.x, h.y, f.x), mix(h.z, h.w, f.x), f.y);
}
/** Raio da abertura neste ponto, à volta de 1. */
float leafyRim(vec3 p) {
  vec2 q = (p.xz + p.y * vec2(0.7, 0.4)) / 16.0;
  return 0.62 + 0.42 * rimNoise(q * 4.3) + 0.18 * rimNoise(q * 13.0 + 5.0);
}
`;

/**
 * A textura que dá a ondulação, a espuma e as facetas: dois ruídos macios nos
 * canais r e g, uma rede de células em b e um ruído largo em a. Repete-se sem costura.
 */
export function noiseTexture(size = 256): Uint8Array {
  const out = new Uint8Array(size * size * 4);
  // gerador simples e sempre igual, para as capturas serem comparáveis
  let state = 0x2545f491;
  const random = () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) / 4294967296;
  };
  const smooth = (f: number) => f * f * (3 - 2 * f);
  const layer = (cells: number): Float32Array => {
    const grid = Float32Array.from({ length: cells * cells }, random);
    const v = new Float32Array(size * size);
    for (let y = 0; y < size; y++) {
      const gy = (y / size) * cells;
      const y0 = Math.floor(gy);
      const fy = smooth(gy - y0);
      for (let x = 0; x < size; x++) {
        const gx = (x / size) * cells;
        const x0 = Math.floor(gx);
        const fx = smooth(gx - x0);
        const at = (i: number, j: number) => grid[((y0 + j) % cells) * cells + ((x0 + i) % cells)]!;
        v[y * size + x] = (at(0, 0) * (1 - fx) + at(1, 0) * fx) * (1 - fy) + (at(0, 1) * (1 - fx) + at(1, 1) * fx) * fy;
      }
    }
    return v;
  };
  const sum = (...cells: number[]): Float32Array => {
    const v = new Float32Array(size * size);
    let weight = 1;
    for (const c of cells) {
      layer(c).forEach((n, i) => (v[i]! += n * weight));
      weight *= 0.5;
    }
    return v;
  };
  const cellular = (cells: number): Float32Array => {
    const px = Float32Array.from({ length: cells * cells }, random);
    const py = Float32Array.from({ length: cells * cells }, random);
    const v = new Float32Array(size * size);
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const gx = (x / size) * cells;
        const gy = (y / size) * cells;
        const cx = Math.floor(gx);
        const cy = Math.floor(gy);
        let a = 9;
        let b = 9;
        for (let j = -1; j <= 1; j++) {
          for (let i = -1; i <= 1; i++) {
            const k = ((cy + j + cells) % cells) * cells + ((cx + i + cells) % cells);
            const d = Math.hypot(cx + i + px[k]! - gx, cy + j + py[k]! - gy);
            if (d < a) [a, b] = [d, a];
            else if (d < b) b = d;
          }
        }
        v[y * size + x] = -(b - a);
      }
    }
    return v;
  };
  const write = (v: Float32Array, channel: number, power = 1) => {
    let low = Infinity;
    let high = -Infinity;
    for (const n of v) {
      low = Math.min(low, n);
      high = Math.max(high, n);
    }
    v.forEach((n, i) => (out[i * 4 + channel] = Math.round(255 * ((n - low) / (high - low)) ** power)));
  };
  write(sum(8, 16, 32, 64), 0);
  write(sum(8, 16, 32, 64), 1);
  write(cellular(14), 2, 1.6);
  write(sum(4, 8, 16), 3);
  return out;
}

/**
 * Distância de cada canto de meia célula à margem mais próxima, em píxeis do
 * mapa. A grelha tem (2w+1) por (2h+1) pontos. O que não se conhece não é margem.
 */
export function shoreDistance(w: number, h: number, water: (x: number, y: number) => boolean | null): Float32Array {
  const gw = w * 2 + 1;
  const gh = h * 2 + 1;
  const far = 1e6;
  const d = new Float32Array(gw * gh).fill(far);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (water(x, y) !== false) continue;
      for (let j = 0; j <= 2; j++) d.fill(0, (y * 2 + j) * gw + x * 2, (y * 2 + j) * gw + x * 2 + 3);
    }
  }
  // distância euclidiana ao quadrado, primeiro por linhas e depois por colunas
  const pass = (count: number, length: number, at: (line: number, i: number) => number) => {
    const f = new Float64Array(length);
    const v = new Int32Array(length);
    const z = new Float64Array(length + 1);
    for (let line = 0; line < count; line++) {
      for (let i = 0; i < length; i++) f[i] = d[at(line, i)]!;
      let k = 0;
      v[0] = 0;
      z[0] = -Infinity;
      z[1] = Infinity;
      for (let q = 1; q < length; q++) {
        let s = 0;
        for (;;) {
          const r = v[k]!;
          s = (f[q]! + q * q - (f[r]! + r * r)) / (2 * q - 2 * r);
          if (s > z[k]! || k === 0) break;
          k--;
        }
        if (s <= z[k]!) v[k] = q;
        else {
          v[++k] = q;
          z[k] = s;
        }
        z[k + 1] = Infinity;
      }
      k = 0;
      for (let q = 0; q < length; q++) {
        while (z[k + 1]! < q) k++;
        d[at(line, q)] = (q - v[k]!) ** 2 + f[v[k]!]!;
      }
    }
  };
  pass(gh, gw, (line, i) => line * gw + i);
  pass(gw, gh, (line, i) => i * gw + line);
  return d.map((v) => Math.min(Math.sqrt(v), 1e3) * 8);
}
