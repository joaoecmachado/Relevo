/**
 * Invólucro do core mGBA (WebAssembly) com o que o Relevo precisa:
 * carregar uma ROM a partir de bytes em memória, botões, save states e save
 * do cartucho como bytes, e o instantâneo de vídeo de cada frame.
 *
 * A ROM vai para o sistema de ficheiros virtual do core (RAM). Quem a guarda
 * na biblioteca deste dispositivo é a app; daqui nunca sai para lado nenhum.
 */
import type { MgbaFactory, MgbaModule } from './mgba';
import type { VideoSnapshot } from '../ppu/snapshot';
import { VRAM_SIZE } from '../ppu/snapshot';

export type Button = 'a' | 'b' | 'l' | 'r' | 'start' | 'select' | 'up' | 'down' | 'left' | 'right';
export const BUTTONS: readonly Button[] = ['a', 'b', 'l', 'r', 'start', 'select', 'up', 'down', 'left', 'right'];

const ROM_PATH = '/data/games/rom.gba';
const SAVE_PATH = '/data/saves/rom.sav';
const DIRS = ['/data', '/data/games', '/data/saves', '/data/states', '/data/cheats', '/data/screenshots', '/data/patches', '/autosave'];

/** Flags de save state do mGBA: só o relógio de tempo real acompanha o estado. */
const STATE_FLAGS = 8;

/** Regiões de memória (ids do mGBA) usadas no resumo para testes. */
const REGION_EWRAM = 2;
const REGION_IWRAM = 3;

const PTR_IO = 1;
const PTR_PALETTE = 2;
const PTR_OAM = 3;
const PTR_VRAM = 4;
const PTR_PIXELS = 5;
const PTR_STATE = 6;
const PTR_SAVEDATA = 7;
const PTR_EWRAM = 8;
const PTR_IWRAM = 9;

export const EWRAM_SIZE = 0x40000;
export const IWRAM_SIZE = 0x8000;

/** Estados guardados para voltar atrás: um a cada 4 frames, o bastante para cerca de 40 s. */
const REWIND_STATES = 600;
const REWIND_EVERY = 4;

export interface CoreInfo {
  name: string;
  version: string;
  variant: string;
}

export class Emulator {
  readonly snapshot: VideoSnapshot;
  /** Píxeis RGBA do frame 2D que corresponde ao instantâneo (só com capturePixels). */
  readonly pixels: Uint8Array<ArrayBufferLike>;
  /** As duas RAM de trabalho no fim do frame do instantâneo (só com captureRam). */
  readonly ram: { ewram: Uint8Array<ArrayBufferLike>; iwram: Uint8Array<ArrayBufferLike> };
  readonly info: CoreInfo;

  onSaveDataUpdated: (() => void) | null = null;
  onCrash: (() => void) | null = null;

  private loaded = false;
  private isPaused = false;
  private held = new Set<Button>();
  private scratchPtr: number;

  private constructor(private readonly mod: MgbaModule) {
    const buffer = mod.HEAPU8.buffer;
    const vramPtr = mod._relevoPointer(PTR_VRAM);
    this.snapshot = {
      io: new Uint16Array(buffer, mod._relevoPointer(PTR_IO), 0x80),
      pal: new Uint16Array(buffer, mod._relevoPointer(PTR_PALETTE), 512),
      oam: new Uint16Array(buffer, mod._relevoPointer(PTR_OAM), 512),
      vram: new Uint8Array(buffer, vramPtr, VRAM_SIZE),
      vram16: new Uint16Array(buffer, vramPtr, VRAM_SIZE / 2),
    };
    this.pixels = new Uint8Array(buffer, mod._relevoPointer(PTR_PIXELS), 240 * 160 * 4);
    this.ram = {
      ewram: new Uint8Array(buffer, mod._relevoPointer(PTR_EWRAM), EWRAM_SIZE),
      iwram: new Uint8Array(buffer, mod._relevoPointer(PTR_IWRAM), IWRAM_SIZE),
    };
    this.scratchPtr = mod._malloc(8);
    this.info = {
      name: mod.version.projectName,
      version: mod.version.projectVersion,
      variant: mod.version.buildVariant,
    };
  }

  /** Carrega o módulo de `core/mgba.js`, ao lado da página. */
  static async create(canvas: HTMLCanvasElement): Promise<Emulator> {
    if (!globalThis.crossOriginIsolated) {
      throw new Error('not-isolated');
    }
    const url = new URL('core/mgba.js', document.baseURI).href;
    const factory = ((await import(/* @vite-ignore */ url)) as { default: MgbaFactory }).default;
    const mod = await factory({ canvas });
    for (const dir of DIRS) {
      try {
        mod.FS.mkdir(dir);
      } catch {
        /* já existe */
      }
    }
    // O Relevo trata do autosave e do teclado; o core fica só com a emulação.
    mod.setCoreSettings({
      autoSaveStateEnable: false,
      restoreAutoSaveStateOnLoad: false,
      rewindEnable: false,
      rewindBufferCapacity: REWIND_STATES,
      rewindBufferInterval: REWIND_EVERY,
      videoSync: false,
      audioSync: false,
      threadedVideo: false,
      showFpsCounter: false,
    });
    mod.toggleInput(false);
    return new Emulator(mod);
  }

  get hasGame(): boolean {
    return this.loaded;
  }

  get paused(): boolean {
    return this.isPaused;
  }

  /**
   * Arranca uma ROM. `cartSave`, se existir, é o save do cartucho com que o
   * jogo arranca. Devolve false se o core não reconhecer a ROM.
   */
  loadRom(rom: Uint8Array, cartSave: Uint8Array | null): boolean {
    this.unload();
    const { FS } = this.mod;
    FS.writeFile(ROM_PATH, rom);
    if (cartSave && cartSave.length > 0) {
      FS.writeFile(SAVE_PATH, cartSave);
    } else if (FS.analyzePath(SAVE_PATH).exists) {
      FS.unlink(SAVE_PATH);
    }
    const ok = this.mod.loadGame(ROM_PATH);
    if (!ok || !this.mod._relevoIsGBA()) {
      // O core também corre outros sistemas; o Relevo só reconstrói este.
      if (ok) this.mod.quitGame();
      this.unload();
      return false;
    }
    this.mod.toggleInput(false);
    this.mod.addCoreCallbacks({
      saveDataUpdatedCallback: () => this.onSaveDataUpdated?.(),
      coreCrashedCallback: () => this.onCrash?.(),
    });
    this.loaded = true;
    this.isPaused = false;
    return true;
  }

  unload(): void {
    if (this.loaded) {
      this.releaseAll();
      this.mod.quitGame();
    }
    this.loaded = false;
    this.isPaused = false;
    const { FS } = this.mod;
    for (const path of [ROM_PATH, SAVE_PATH]) {
      if (FS.analyzePath(path).exists) FS.unlink(path);
    }
  }

  reset(): void {
    if (this.loaded) this.mod.quickReload();
  }

  pause(): void {
    if (!this.loaded || this.isPaused) return;
    this.mod.pauseGame();
    this.isPaused = true;
  }

  resume(): void {
    if (!this.loaded || !this.isPaused) return;
    this.mod.resumeGame();
    this.isPaused = false;
  }

  press(button: Button): void {
    if (!this.loaded || this.held.has(button)) return;
    this.held.add(button);
    this.mod.buttonPress(button);
  }

  release(button: Button): void {
    if (!this.held.delete(button) || !this.loaded) return;
    this.mod.buttonUnpress(button);
  }

  releaseAll(): void {
    for (const b of [...this.held]) this.release(b);
  }

  setVolume(volume: number): void {
    this.mod.setVolume(Math.max(0, Math.min(1, volume)));
  }

  /** Guarda estados à medida que se joga, para se poder voltar atrás. */
  setRewindEnabled(enabled: boolean): void {
    this.mod.setCoreSettings({ rewindEnable: enabled });
  }

  /** Enquanto estiver ligado, o jogo anda para trás. */
  rewind(on: boolean): void {
    if (this.loaded) this.mod.toggleRewind(on);
  }

  /**
   * Batotas ativas, no formato de texto do mGBA. Substitui as anteriores.
   * Devolve false se o core não as conseguir ler.
   */
  setCheats(text: string): boolean {
    if (!this.loaded) return false;
    if (text === '') return this.mod._relevoSetCheats(0, 0) >= 0;
    return this.withBytes(new TextEncoder().encode(text), (ptr, size) => this.mod._relevoSetCheats(ptr, size) > 0);
  }

  setSpeed(multiplier: number): void {
    this.mod.setFastForwardMultiplier(Math.max(1, Math.round(multiplier)));
  }

  /** Os browsers só deixam o som começar depois de um gesto do utilizador. */
  resumeAudio(): void {
    const ctx = this.mod.SDL2?.audioContext;
    if (ctx && ctx.state === 'suspended') void ctx.resume().catch(() => undefined);
  }

  /**
   * Copia o último frame terminado para `snapshot`. Devolve o número de série
   * do frame, ou 0 se não houver nada de novo que se possa ler.
   */
  takeSnapshot(): number {
    return this.loaded ? this.mod._relevoSnapshot() >>> 0 : 0;
  }

  /** Captura o estado atual de um jogo parado (depois de carregar um estado em pausa). */
  takeSnapshotNow(): number {
    return this.loaded ? this.mod._relevoSnapshotNow() >>> 0 : 0;
  }

  setCapturePixels(enabled: boolean): void {
    this.mod._relevoSetCapturePixels(enabled ? 1 : 0);
  }

  setCaptureRam(enabled: boolean): void {
    this.mod._relevoSetCaptureRam(enabled ? 1 : 0);
  }

  /** O instantâneo atual traz uma cópia da RAM? */
  get hasRam(): boolean {
    return this.mod._relevoSize(PTR_EWRAM) > 0;
  }

  frameCounter(): number {
    return this.loaded ? this.mod._relevoFrameCounter() >>> 0 : 0;
  }

  /** Corre frames inteiros com o jogo em pausa: avanço de frame e testes. */
  runFrames(count: number): void {
    if (this.loaded) this.mod._relevoRunFrames(count);
  }

  saveState(): Uint8Array | null {
    if (!this.loaded) return null;
    const size = this.mod._relevoSaveState(STATE_FLAGS) >>> 0;
    const ptr = this.mod._relevoPointer(PTR_STATE);
    if (!size || !ptr) return null;
    return this.mod.HEAPU8.slice(ptr, ptr + size);
  }

  loadState(state: Uint8Array): boolean {
    if (!this.loaded || state.length === 0) return false;
    return this.withBytes(state, (ptr, size) => this.mod._relevoLoadState(ptr, size, STATE_FLAGS) !== 0);
  }

  /** Save do cartucho (SRAM, Flash ou EEPROM), ou null se o jogo ainda não o usou. */
  getCartSave(): Uint8Array | null {
    if (!this.loaded) return null;
    const size = this.mod._relevoSavedataClone() >>> 0;
    const ptr = this.mod._relevoPointer(PTR_SAVEDATA);
    if (!size || !ptr) return null;
    return this.mod.HEAPU8.slice(ptr, ptr + size);
  }

  setCartSave(save: Uint8Array): boolean {
    if (!this.loaded || save.length === 0) return false;
    return this.withBytes(save, (ptr, size) => this.mod._relevoSavedataRestore(ptr, size) !== 0);
  }

  /** Bytes das RAM principais, para comparar estados em testes. */
  readWorkRam(): Uint8Array {
    const parts: Uint8Array[] = [];
    for (const id of [REGION_EWRAM, REGION_IWRAM]) {
      const ptr = this.mod._relevoMemoryBlock(id, this.scratchPtr);
      const size = new Uint32Array(this.mod.HEAPU8.buffer, this.scratchPtr, 1)[0] ?? 0;
      if (ptr && size) parts.push(this.mod.HEAPU8.slice(ptr, ptr + size));
    }
    const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
    let offset = 0;
    for (const p of parts) {
      out.set(p, offset);
      offset += p.length;
    }
    return out;
  }

  private withBytes<T>(bytes: Uint8Array, fn: (ptr: number, size: number) => T): T {
    const ptr = this.mod._malloc(bytes.length);
    try {
      this.mod.HEAPU8.set(bytes, ptr);
      return fn(ptr, bytes.length);
    } finally {
      this.mod._free(ptr);
    }
  }
}
