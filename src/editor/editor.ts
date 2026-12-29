/** Provisório: o editor de perfis entra na etapa 3. */
import type { FrameDecoder } from '../ppu/frame';
import type { VideoSnapshot } from '../ppu/snapshot';
import type { Diorama } from '../render3d/diorama';
import type { SceneAnalysis } from '../scene/analysis';
import type { Profile } from '../scene/profile';

export interface EditorDeps {
  frame: FrameDecoder;
  analysis: SceneAnalysis;
  profile: () => Profile | null;
  snapshot: () => VideoSnapshot | null;
  onChange: () => void;
  onOpenChange: (open: boolean) => void;
  reanalyze: () => void;
  exportProfile: () => void;
  importProfile: () => void;
  diorama: () => Diorama | null;
}

export class Editor {
  isOpen = false;
  constructor(private readonly deps: EditorDeps) {}
  open(): void {}
  close(): void {}
  toggle(): void {}
  tick(_fresh: boolean): void {}
  onResize(): void {}
  onSessionChanged(): void {
    void this.deps;
  }
}
