/**
 * Leitura dos registos de vídeo a partir do instantâneo.
 * Os valores são os do fim do frame; efeitos que mudam registos a meio do
 * ecrã (por linha) não são visíveis aqui.
 */

export interface BgRegs {
  index: number;
  /** Ligado em DISPCNT e existente no modo de vídeo atual. */
  enabled: boolean;
  /** Fundo com rotação e escala em vez de texto. */
  affine: boolean;
  priority: number;
  /** Deslocamentos em bytes dentro da VRAM. */
  charBase: number;
  screenBase: number;
  bpp8: boolean;
  wrap: boolean;
  /** Tamanho do mapa, em tiles. */
  mapW: number;
  mapH: number;
  hofs: number;
  vofs: number;
  /** Matriz afim em vírgula fixa 8.8 e ponto de referência em 20.8. */
  pa: number;
  pb: number;
  pc: number;
  pd: number;
  refX: number;
  refY: number;
}

export interface WindowRect {
  x1: number;
  x2: number;
  y1: number;
  y2: number;
}

export interface VideoRegs {
  dispcnt: number;
  mode: number;
  forcedBlank: boolean;
  objEnabled: boolean;
  /** Tiles de sprites em sequência (true) ou numa grelha de 32 colunas (false). */
  obj1D: boolean;
  win0On: boolean;
  win1On: boolean;
  winObjOn: boolean;
  win0: WindowRect;
  win1: WindowRect;
  winIn: number;
  winOut: number;
  bgs: [BgRegs, BgRegs, BgRegs, BgRegs];
  /** 0 nenhum, 1 mistura alfa, 2 clarear, 3 escurecer. */
  bldMode: number;
  bldFirst: number;
  bldSecond: number;
  eva: number;
  evb: number;
  evy: number;
}

function newBg(index: number): BgRegs {
  return {
    index, enabled: false, affine: false, priority: 0, charBase: 0, screenBase: 0, bpp8: false, wrap: false,
    mapW: 32, mapH: 32, hofs: 0, vofs: 0, pa: 256, pb: 0, pc: 0, pd: 256, refX: 0, refY: 0,
  };
}

export function newVideoRegs(): VideoRegs {
  return {
    dispcnt: 0, mode: 0, forcedBlank: false, objEnabled: false, obj1D: false,
    win0On: false, win1On: false, winObjOn: false,
    win0: { x1: 0, x2: 0, y1: 0, y2: 0 }, win1: { x1: 0, x2: 0, y1: 0, y2: 0 }, winIn: 0, winOut: 0,
    bgs: [newBg(0), newBg(1), newBg(2), newBg(3)],
    bldMode: 0, bldFirst: 0, bldSecond: 0, eva: 0, evb: 0, evy: 0,
  };
}

const s16 = (v: number) => (v << 16) >> 16;
const s28 = (lo: number, hi: number) => (((hi & 0x0fff) << 16) | lo) << 4 >> 4;

function windowRect(h: number, v: number, out: WindowRect): void {
  out.x1 = h >> 8;
  out.x2 = h & 0xff;
  out.y1 = v >> 8;
  out.y2 = v & 0xff;
  // Como no hardware: limites inválidos estendem-se até à margem.
  if (out.x2 > 240 || out.x1 > out.x2) out.x2 = 240;
  if (out.y2 > 160 || out.y1 > out.y2) out.y2 = 160;
}

export function decodeRegs(io: ArrayLike<number>, out: VideoRegs): VideoRegs {
  const dispcnt = io[0]!;
  const mode = dispcnt & 7;
  out.dispcnt = dispcnt;
  out.mode = mode;
  out.forcedBlank = (dispcnt & 0x80) !== 0;
  out.obj1D = (dispcnt & 0x40) !== 0;
  out.objEnabled = (dispcnt & 0x1000) !== 0;
  out.win0On = (dispcnt & 0x2000) !== 0;
  out.win1On = (dispcnt & 0x4000) !== 0;
  out.winObjOn = (dispcnt & 0x8000) !== 0;
  windowRect(io[0x40 >> 1]!, io[0x44 >> 1]!, out.win0);
  windowRect(io[0x42 >> 1]!, io[0x46 >> 1]!, out.win1);
  out.winIn = io[0x48 >> 1]!;
  out.winOut = io[0x4a >> 1]!;

  for (let i = 0; i < 4; i++) {
    const bg = out.bgs[i]!;
    const cnt = io[(0x08 + i * 2) >> 1]!;
    const affine = (mode === 1 && i === 2) || (mode === 2 && i >= 2);
    const exists = mode === 0 || (mode === 1 && i <= 2) || (mode === 2 && i >= 2);
    bg.enabled = exists && (dispcnt & (0x100 << i)) !== 0;
    bg.affine = affine;
    bg.priority = cnt & 3;
    bg.charBase = ((cnt >> 2) & 3) * 0x4000;
    bg.screenBase = ((cnt >> 8) & 31) * 0x800;
    bg.bpp8 = affine || (cnt & 0x80) !== 0;
    bg.wrap = (cnt & 0x2000) !== 0;
    const size = cnt >> 14;
    if (affine) {
      bg.mapW = bg.mapH = 16 << size;
    } else {
      bg.mapW = size & 1 ? 64 : 32;
      bg.mapH = size & 2 ? 64 : 32;
    }
    bg.hofs = io[(0x10 + i * 4) >> 1]! & 0x1ff;
    bg.vofs = io[(0x12 + i * 4) >> 1]! & 0x1ff;
    if (i >= 2) {
      const base = (i === 2 ? 0x20 : 0x30) >> 1;
      bg.pa = s16(io[base]!);
      bg.pb = s16(io[base + 1]!);
      bg.pc = s16(io[base + 2]!);
      bg.pd = s16(io[base + 3]!);
      bg.refX = s28(io[base + 4]!, io[base + 5]!);
      bg.refY = s28(io[base + 6]!, io[base + 7]!);
    }
  }

  const bldcnt = io[0x50 >> 1]!;
  const bldalpha = io[0x52 >> 1]!;
  out.bldMode = (bldcnt >> 6) & 3;
  out.bldFirst = bldcnt & 0x3f;
  out.bldSecond = (bldcnt >> 8) & 0x3f;
  out.eva = Math.min(16, bldalpha & 0x1f);
  out.evb = Math.min(16, (bldalpha >> 8) & 0x1f);
  out.evy = Math.min(16, io[0x54 >> 1]! & 0x1f);
  return out;
}

/** Modos em que o ecrã é feito de tiles e pode ser reconstruído. */
export function isTileMode(regs: VideoRegs): boolean {
  return regs.mode <= 2 && !regs.forcedBlank;
}
