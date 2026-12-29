/** Provisório: a vista 3D entra na etapa 2. */
import type { FrameDecoder } from '../ppu/frame';
import type { VideoSnapshot } from '../ppu/snapshot';
import type { SceneAnalysis } from '../scene/analysis';
import type { Effects } from '../settings';

export class Diorama {
  static create(_canvas: HTMLCanvasElement): Diorama | null {
    return null;
  }
  resize(_w: number, _h: number, _dpr: number): void {}
  setEffects(_fx: Effects): void {}
  setQuality(_q: 'high' | 'medium' | 'low'): void {}
  setSun(_azimuth: number, _elevation: number): void {}
  orbit(_dx: number, _dy: number): void {}
  zoom(_factor: number): void {}
  resetCamera(): void {}
  update(_frame: FrameDecoder, _analysis: SceneAnalysis, _snapshot: VideoSnapshot): void {}
  render(_now: number): void {}
  pickScreenPoint(_nx: number, _ny: number): { x: number; y: number } | null {
    return null;
  }
  dispose(): void {}
}
