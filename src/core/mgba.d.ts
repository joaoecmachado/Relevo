/**
 * Tipos mínimos do módulo mGBA-wasm que o Relevo usa.
 * A API vem do fork thenick775/mgba (MPL-2.0); as funções `_relevo*` são as
 * que o nosso patch acrescenta (ver core/patches).
 */
export interface MgbaVersion {
  projectName: string;
  projectVersion: string;
  gitCommit: string;
  gitShort: string;
  buildVariant: string;
}

export interface MgbaFs {
  mkdir(path: string): void;
  writeFile(path: string, data: Uint8Array): void;
  unlink(path: string): void;
  analyzePath(path: string): { exists: boolean };
}

export interface MgbaCoreCallbacks {
  alarmCallback?: (() => void) | null;
  coreCrashedCallback?: (() => void) | null;
  keysReadCallback?: (() => void) | null;
  saveDataUpdatedCallback?: (() => void) | null;
  videoFrameEndedCallback?: (() => void) | null;
  videoFrameStartedCallback?: (() => void) | null;
}

export interface MgbaCoreSettings {
  frameSkip?: number;
  rewindEnable?: boolean;
  rewindBufferCapacity?: number;
  rewindBufferInterval?: number;
  autoSaveStateEnable?: boolean;
  restoreAutoSaveStateOnLoad?: boolean;
  videoSync?: boolean;
  audioSync?: boolean;
  timestepSync?: boolean;
  threadedVideo?: boolean;
  showFpsCounter?: boolean;
  audioSampleRate?: number;
  audioBufferSize?: number;
}

export interface MgbaModule {
  HEAPU8: Uint8Array<ArrayBufferLike>;
  FS: MgbaFs;
  version: MgbaVersion;
  SDL2?: { audioContext?: AudioContext };

  loadGame(romPath: string, savePathOverride?: string): boolean;
  quitGame(): void;
  quickReload(): void;
  pauseGame(): void;
  resumeGame(): void;
  buttonPress(name: string): void;
  buttonUnpress(name: string): void;
  toggleInput(enabled: boolean): void;
  setVolume(percent: number): void;
  setFastForwardMultiplier(multiplier: number): void;
  toggleRewind(enabled: boolean): void;
  setCoreSettings(settings: MgbaCoreSettings): void;
  addCoreCallbacks(callbacks: MgbaCoreCallbacks): void;

  _malloc(size: number): number;
  _free(ptr: number): void;

  _relevoSnapshot(): number;
  _relevoSnapshotNow(): number;
  _relevoSetCapturePixels(enabled: number): void;
  _relevoSetCaptureRam(enabled: number): void;
  _relevoSetCheats(ptr: number, size: number): number;
  _relevoPointer(what: number): number;
  _relevoSize(what: number): number;
  _relevoIsGBA(): number;
  _relevoSaveState(flags: number): number;
  _relevoLoadState(ptr: number, size: number, flags: number): number;
  _relevoSavedataClone(): number;
  _relevoSavedataRestore(ptr: number, size: number): number;
  _relevoMemoryBlock(id: number, sizePtr: number): number;
  _relevoRunFrames(count: number): number;
  _relevoFrameCounter(): number;
}

export type MgbaFactory = (options: { canvas: HTMLCanvasElement }) => Promise<MgbaModule>;
