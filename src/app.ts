/**
 * A aplicação: biblioteca, emulador, vistas 2D e 3D, saves, menu e controlos.
 */
import { Emulator } from './core/emulator';
import type { Button } from './core/emulator';
import { Editor } from './editor/editor';
import { language, localizeDocument, t } from './i18n';
import { isButton } from './input/actions';
import type { Action } from './input/actions';
import { GamepadInput } from './input/gamepad';
import { installKeyboard } from './input/keyboard';
import { InputMixer } from './input/mixer';
import { installHoldButton, installTouchPad } from './input/touch';
import { addGame, addPatched, extractPatch, extractRom, MAX_ROM_BYTES, readHeader } from './library/library';
import { PatchError } from './library/patch';
import { FrameDecoder } from './ppu/frame';
import type { LayerPick } from './ppu/frame';
import { SCREEN_H, SCREEN_W } from './ppu/snapshot';
import { Diorama } from './render3d/diorama';
import { BundleError, bundleFileName, decodeBundle, encodeBundle } from './saves/bundle';
import { askToPersist, store } from './saves/store';
import type { Cheat, GameRecord, SlotRecord } from './saves/store';
import { analyzeFrame, isUiSprite, newAnalysis } from './scene/analysis';
import { builtinProfile } from './scene/builtin';
import { Profile, ProfileError } from './scene/profile';
import { defaultSettings, loadSettings, saveSettings } from './settings';
import type { CameraChoice, Daylight, Filter, Quality, Settings } from './settings';
import { sha256Hex } from './shared/hash';
import { confirmDialog } from './ui/confirm';
import { byId, fileStem, pickFile, pickFiles, readFileBytes, saveFile, setPressed } from './ui/dom';
import { fitToScreen, installPadEditor, isCoarse, isIos, isStandalone, layoutPlayer, orientation, placeControl } from './ui/layout';
import { LibraryView } from './ui/library-view';
import { Menu } from './ui/menu';
import { SurveyPanel } from './ui/survey-panel';
import type { Stop } from './ui/survey-panel';
import { toast } from './ui/toast';
import { Bus } from './voxel/bus';
import { flatColor, isBlack } from './voxel/curtain';
import { detectGame } from './voxel/games';
import type { GameLayout } from './voxel/games';
import type { FieldState } from './voxel/field';
import { mapHeaderAddress, readMap } from './voxel/maps';
import { listMaps, survey } from './voxel/survey';
import type { SurveyResult } from './voxel/survey';
import { VoxelView } from './voxel/view';
import { UpdateWatch } from './pwa/update';
import type { UpdateState } from './pwa/update';
import { APP_VERSION } from './version';

const AUTOSAVE_MS = 15_000;
const DEMO_URL = './demo/relevo-vila.gba';

interface Session {
  romSha256: string;
  romSize: number;
  title: string;
  profile: Profile;
  /** Número de série do instantâneo que existia antes de o jogo arrancar. */
  staleSerial: number;
  pendingState: Uint8Array | null;
  profileSavedRevision: number;
  /** Ficha na biblioteca; null nos jogos abertos sem lá entrarem. */
  game: GameRecord | null;
  cheats: Cheat[];
  /** Estado de antes do último carregamento, para o poder desfazer. */
  undo: Uint8Array | null;
  countedAt: number;
  /** O jogo é dos que a vista em voxels sabe ler (código e revisão), ou null. */
  voxelGame: string | null;
}

type FixedQuality = Exclude<Quality, 'auto'>;

/** Há WebGL 2 neste browser? (O contexto de teste é largado logo a seguir.) */
function hasWebgl2(): boolean {
  try {
    const gl = document.createElement('canvas').getContext('webgl2');
    if (!gl) return false;
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return true;
  } catch {
    return false;
  }
}

export class App {
  private readonly root = byId('app');
  private readonly stage = byId('stage');
  private readonly screen2d = byId<HTMLCanvasElement>('screen2d');
  private readonly screen3d = byId<HTMLCanvasElement>('screen3d');
  private readonly voxelCanvas = byId<HTMLCanvasElement>('voxels');
  private readonly hudCanvas = byId<HTMLCanvasElement>('hud');
  private readonly statusEl = byId('status');
  private readonly badge = byId('badge');

  private emulator: Emulator | null = null;
  private emulatorPromise: Promise<Emulator> | null = null;
  private session: Session | null = null;
  private settings: Settings = defaultSettings();
  private readonly frame = new FrameDecoder();
  private readonly analysis = newAnalysis();
  private diorama: Diorama | null = null;
  private voxels: VoxelView | null = null;
  private surveyPanel!: SurveyPanel;
  /** A ver um mapa sem lá estar: o jogo fica em pausa. */
  private visit: { keys: Set<Button> } | null = null;
  /** O mundo do último frame em voxels, ou porque é que não há. */
  private field: FieldState | string = '';
  private editor!: Editor;
  private menu!: Menu;
  private library!: LibraryView;
  private mixer!: InputMixer;
  private gamepad!: GamepadInput;

  private webgl2 = true;
  private readonly hudCtx = this.hudCanvas.getContext('2d')!;
  private readonly hudImage = this.hudCtx.createImageData(SCREEN_W, SCREEN_H);
  private readonly hudPixels = new Uint32Array(this.hudImage.data.buffer);

  private lastSerial = 0;
  private recognizedStreak = 0;
  private unrecognizedStreak = 0;
  /** Entre dois mapas: a cor de que o ecrã do jogo está cheio, e há quantos frames está preto. */
  private curtain: number | null = null;
  private blackStreak = 0;
  private showing3d = false;
  private fast = false;
  private rewinding = false;
  private padEditing = false;
  private syncFastButton: (on: boolean) => void = () => undefined;
  private syncRewindButton: (on: boolean) => void = () => undefined;
  /** O jogo foi posto em pausa pela app (menu aberto, página escondida) e volta sozinho. */
  private autoPaused = false;
  /** Em ecrãs de toque começa-se por baixo: sobe sozinha se houver folga. */
  private autoQuality: FixedQuality = isCoarse() ? 'medium' : 'high';
  /** Médias móveis do trabalho por frame no processador, em milissegundos. */
  private readonly perf = { decode: 0, scene: 0, draw: 0 };
  private slowFrames = 0;
  private fastFrames = 0;
  private fpsFrames = 0;
  private fpsSince = 0;
  private fps = 0;
  private lastTick = 0;
  private statusKey = '';
  private cartSaveTimer = 0;
  private autosaveBusy = false;
  private wakeLock: { release(): Promise<void> } | null = null;

  async start(): Promise<void> {
    localizeDocument();
    this.settings = await loadSettings();
    // ?view=2d|3d fixa a vista inicial desta visita sem mexer no que está guardado
    const query = new URLSearchParams(location.search);
    const forcedView = query.get('view');
    if (forcedView === '2d' || forcedView === '3d') this.settings.view = forcedView;
    // e ?camera=follow|model, a câmara
    const forcedCamera = query.get('camera');
    if (forcedCamera === 'follow' || forcedCamera === 'model') this.settings.camera = forcedCamera;
    try {
      // no iPhone, sem isto o som do jogo cala-se com o botão de silêncio
      const audio = (navigator as { audioSession?: { type: string } }).audioSession;
      if (audio) audio.type = 'playback';
    } catch {
      /* browser sem audioSession */
    }
    this.mixer = new InputMixer({
      // numa visita os direcionais mexem a câmara, e o jogo não ouve nada
      press: (b) => (this.visit ? this.visit.keys.add(b) : this.emulator?.press(b)),
      release: (b) => (this.visit?.keys.delete(b) ? undefined : this.emulator?.release(b)),
    });
    this.editor = new Editor({
      frame: this.frame,
      analysis: this.analysis,
      profile: () => this.session?.profile ?? null,
      snapshot: () => this.emulator?.snapshot ?? null,
      onChange: () => this.onProfileChanged(),
      onOpenChange: (open) => this.onEditorToggled(open),
      reanalyze: () => this.reanalyze(),
      exportProfile: () => void this.exportProfile(),
      importProfile: () => void this.importProfile(),
      diorama: () => (this.showing3d ? this.diorama : null),
      pause: () => {
        const emulator = this.emulator;
        if (!emulator?.hasGame || emulator.paused) return false;
        emulator.pause();
        this.refreshButtons();
        return true;
      },
      resume: () => {
        this.emulator?.resume();
        this.refreshButtons();
      },
    });
    this.webgl2 = hasWebgl2();
    this.diorama = this.webgl2 ? Diorama.create(this.screen3d) : null;
    this.diorama?.setCamera(this.settings.camera);
    this.library = new LibraryView({
      open: (game) => void this.openGame(game),
      changed: () => undefined,
    });
    this.menu = new Menu({
      settings: () => this.settings,
      saveSettings: () => saveSettings(this.settings),
      hasGame: () => this.emulator?.hasGame ?? false,
      slots: () => store.getSlots(this.session!.romSha256),
      saveSlot: (slot) => this.saveSlot(slot, true),
      loadSlot: (slot) => this.loadSlot(slot),
      cheats: () => this.session?.cheats ?? [],
      setCheats: (cheats) => this.setCheats(cheats),
      report: () => this.report(),
      onAbout: () => this.surveyPanel.refresh(),
      storageLine: () => this.storageLine(),
      onOpen: () => this.autoPause(),
      onClose: () => this.autoResume(),
    });
    this.surveyPanel = new SurveyPanel({
      available: () => !!this.session?.voxelGame && !this.voxelLost,
      run: (onProgress, stopped) => this.withRom((bus, game) => survey(bus, game, onProgress, stopped)),
      places: () => this.withRom((bus, game) => listMaps(bus, game).map(({ map }) => ({ key: map.key, x: map.w >> 1, y: map.h >> 1, label: '' }))),
      visit: (stop) => this.startVisit(stop),
      leave: () => this.endVisit(),
      save: (result) => this.saveSurvey(result),
    });
    this.wireUi();
    this.watchGraphicsContexts();
    this.applySettingsToUi();
    this.applyEffects();
    this.layoutStage();
    if (!this.webgl2) {
      // Sem WebGL 2 nem o core consegue desenhar o seu 2D: diz-se logo, em vez de falhar ao abrir uma ROM.
      byId('empty-body').textContent = t('empty.noWebgl');
      for (const id of ['btn-open', 'btn-demo']) byId<HTMLButtonElement>(id).disabled = true;
    }
    byId('install-hint').hidden = !(isIos() && !isStandalone());
    new ResizeObserver(() => this.layoutStage()).observe(byId('player'));
    window.addEventListener('resize', () => this.layoutStage());

    this.installTestHooks();
    void this.library.refresh();
    this.showUpdate('unknown');
    const updated = this.updates.outcome();
    if (updated) toast(t(updated === 'done' ? 'update.done' : 'update.same', { v: APP_VERSION }), { duration: 7000 });
    this.updates.start();
    requestAnimationFrame((now) => this.tick(now));
    if (!this.webgl2) {
      // nada para preparar: sem WebGL 2 o emulador não chega a arrancar
      this.setStatus('status.noWebgl');
      return;
    }
    this.setStatus('status.preparing');
    try {
      await this.ensureEmulator();
      this.setStatus('status.ready');
    } catch (error) {
      this.reportCoreFailure(error);
    }
  }

  // ------------------------------------------------------------- emulador

  private ensureEmulator(): Promise<Emulator> {
    this.emulatorPromise ??= Emulator.create(this.screen2d).then((emulator) => {
      this.emulator = emulator;
      emulator.onSaveDataUpdated = () => this.scheduleCartSave();
      emulator.onCrash = () => toast(t('toast.crash'), { kind: 'error' });
      // os píxeis de cada frame servem as miniaturas e as capturas em 2D
      emulator.setCapturePixels(true);
      byId('about-line').textContent = t('about.line', {
        core: `${emulator.info.name} ${emulator.info.version}`,
      });
      return emulator;
    });
    return this.emulatorPromise;
  }

  private reportCoreFailure(error: unknown): void {
    this.emulatorPromise = null;
    if (error instanceof Error && error.message === 'not-isolated') {
      // O service worker recarrega a página logo que fica ativo; se nem
      // service workers houver, não há como ter memória partilhada.
      const canIsolate = 'serviceWorker' in navigator && window.isSecureContext;
      toast(t(canIsolate ? 'toast.isolation' : 'toast.noIsolation'), { kind: canIsolate ? 'info' : 'error', duration: 15000 });
      return;
    }
    console.error(error);
    toast(t('toast.coreFailed'), { kind: 'error' });
  }

  /** Arranca uma ROM. `game` é a sua ficha na biblioteca, se lá estiver. */
  async openRom(rom: Uint8Array, options: { resume?: boolean; game?: GameRecord } = {}): Promise<boolean> {
    if (rom.length < 0xc0 || rom.length > MAX_ROM_BYTES) {
      toast(t(rom.length > MAX_ROM_BYTES ? 'toast.romTooBig' : 'toast.romInvalid'), { kind: 'error' });
      return false;
    }
    if (!this.webgl2) {
      toast(t('empty.noWebgl'), { kind: 'error' });
      return false;
    }
    let emulator: Emulator;
    try {
      emulator = await this.ensureEmulator();
    } catch (error) {
      this.reportCoreFailure(error);
      return false;
    }
    await this.autosave();
    this.editor.close();
    this.menu.close();
    this.mixer.releaseAll();

    const sha = await sha256Hex(rom);
    const saved = await store.getAutosave(sha).catch(() => undefined);
    const cheats = await store.getCheats(sha).catch(() => []);
    const staleSerial = emulator.takeSnapshot();
    emulator.setRewindEnabled(this.settings.rewind);
    if (!emulator.loadRom(rom, saved?.cart ?? null)) {
      this.session = null;
      this.root.dataset.game = 'none';
      this.showScreen('library');
      toast(t('toast.romInvalid'), { kind: 'error' });
      return false;
    }
    const voxelGame = this.prepareVoxels(rom, emulator);
    const profile = await this.loadProfile(sha);
    const resume = (options.resume ?? this.settings.autoResume) && saved?.state ? saved.state : null;
    this.session = {
      romSha256: sha,
      romSize: rom.length,
      title: options.game?.title ?? readHeader(rom)?.title ?? '',
      profile,
      staleSerial,
      pendingState: resume,
      profileSavedRevision: profile.revision,
      game: options.game ?? null,
      cheats,
      undo: null,
      countedAt: Date.now(),
      voxelGame,
    };
    this.root.dataset.engine = voxelGame ? 'voxels' : 'tiles';
    this.lastSerial = staleSerial;
    this.recognizedStreak = 0;
    this.unrecognizedStreak = 0;
    this.blackStreak = 0;
    this.curtain = null;
    this.frame.wholeMap = profile.settings.fullMap ?? false;
    this.root.dataset.game = 'running';
    byId('game-title').textContent = this.session.title;
    byId('m-undo-load').hidden = true;
    this.autoPaused = false;
    this.setFast(false);
    this.applyCheats();
    this.applySound();
    emulator.resumeAudio();
    this.applySun();
    this.showScreen('play');
    this.refreshButtons();
    this.editor.onSessionChanged();
    return true;
  }

  /** Se o jogo for dos conhecidos, prepara a vista em voxels e pede ao core a cópia das RAM. */
  private prepareVoxels(rom: Uint8Array, emulator: Emulator): string | null {
    const layout = detectGame(rom);
    if (layout && !this.voxels) {
      this.voxels = VoxelView.create(this.voxelCanvas);
      if (this.voxels) this.applyEffects();
    }
    const usable = layout !== null && this.voxels !== null;
    this.voxels?.setGame(usable ? new Bus(rom, emulator.ram.ewram, emulator.ram.iwram) : null, usable ? layout : null);
    this.field = '';
    this.surveyPanel.reset();
    emulator.setCaptureRam(usable);
    return usable ? `${layout!.code} r${layout!.revision}` : null;
  }

  private async loadProfile(sha: string): Promise<Profile> {
    try {
      const stored = await store.getProfile(sha);
      if (stored) {
        const profile = Profile.fromJSON(stored);
        profile.romSha256 = sha;
        // um perfil guardado antes de haver esta definição herda-a do perfil que vem com a app
        profile.settings.fullMap ??= builtinProfile(sha)?.settings.fullMap;
        profile.revision = 0;
        return profile;
      }
    } catch {
      /* perfil guardado ilegível: recomeça do embutido ou do zero */
    }
    return builtinProfile(sha) ?? new Profile(sha);
  }

  // ----------------------------------------------------------- biblioteca

  private showScreen(screen: 'library' | 'play'): void {
    this.root.dataset.screen = screen;
    if (screen === 'play') {
      this.layoutStage();
      void this.keepAwake();
    } else {
      void this.wakeLock?.release().catch(() => undefined);
      this.wakeLock = null;
    }
  }

  private async openGame(game: GameRecord): Promise<void> {
    // o som só pode arrancar dentro do toque que abriu o jogo
    this.emulator?.resumeAudio();
    const rom = await store.getRom(game.sha256).catch(() => undefined);
    if (!rom) {
      toast(t('toast.romMissing'), { kind: 'error' });
      return;
    }
    await this.openRom(rom, { game });
  }

  private async openDemo(): Promise<void> {
    this.emulator?.resumeAudio();
    try {
      const response = await fetch(DEMO_URL);
      if (!response.ok) throw new Error(String(response.status));
      await this.openRom(new Uint8Array(await response.arrayBuffer()));
    } catch (error) {
      console.error(error);
      toast(t('toast.romInvalid'), { kind: 'error' });
    }
  }

  /** Junta ficheiros à biblioteca. Um só ficheiro abre logo a seguir. */
  private async addFiles(files: File[]): Promise<void> {
    let last: GameRecord | null = null;
    let added = 0;
    for (const file of files) {
      try {
        if (file.size > MAX_ROM_BYTES * 2) throw new Error('demasiado grande');
        const picked = await extractRom(file.name, await readFileBytes(file));
        if (!picked) throw new Error('não é um jogo');
        last = await addGame(picked);
        added++;
      } catch (error) {
        const full = (error as DOMException).name === 'QuotaExceededError';
        toast(full ? t('toast.storageFull') : t('toast.notAdded', { name: file.name }), { kind: 'error' });
        if (full) break;
      }
    }
    if (added === 0) return;
    void askToPersist();
    await this.library.refresh();
    if (added === 1 && files.length === 1 && last) await this.openGame(last);
    else toast(t('toast.added', { n: this.library.games.length }));
  }

  /** Sai do jogo: guarda, desliga o core e mostra a biblioteca. */
  private async leaveGame(): Promise<void> {
    this.endVisit();
    this.menu.close();
    this.editor.close();
    this.setPadEditing(false);
    await this.autosave();
    this.mixer.releaseAll();
    this.setFast(false);
    this.setRewinding(false);
    this.show3d(false);
    this.emulator?.unload();
    this.voxels?.setGame(null, null);
    this.session = null;
    this.root.dataset.game = 'none';
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => undefined);
    this.showScreen('library');
    this.refreshButtons();
    await this.library.refresh();
  }

  private async applyPatchFile(): Promise<void> {
    const game = this.session?.game;
    if (!game) return;
    const file = await pickFile(byId<HTMLInputElement>('file-patch'));
    if (!file) return;
    try {
      const patch = await extractPatch(file.name, await readFileBytes(file));
      if (!patch) throw new PatchError('format');
      const made = await addPatched(game, patch);
      await this.leaveGame();
      toast(t('toast.addedOne', { name: made.title }));
    } catch (error) {
      const code = error instanceof PatchError ? error.code : 'corrupt';
      toast(t(code === 'format' ? 'toast.patchBad' : code === 'wrong-rom' ? 'toast.patchWrongRom' : 'toast.patchCorrupt'), { kind: 'error' });
    }
  }

  private async storageLine(): Promise<string> {
    const games = await store.listGames().catch(() => []);
    let usage = games.reduce((n, g) => n + g.size, 0);
    let safe = false;
    try {
      usage = (await navigator.storage?.estimate?.())?.usage ?? usage;
      safe = (await navigator.storage?.persisted?.()) ?? false;
    } catch {
      /* sem StorageManager */
    }
    return `${t('menu.storage', { n: games.length, mb: (usage / 1048576).toFixed(0) })} ${t(safe ? 'menu.storageSafe' : 'menu.storageUnsafe')}`;
  }

  // ------------------------------------------------------- pausa e ritmo

  private togglePause(): void {
    const emulator = this.emulator;
    if (!emulator?.hasGame) return;
    if (emulator.paused) emulator.resume();
    else emulator.pause();
    this.autoPaused = false;
    this.refreshButtons();
  }

  private autoPause(): void {
    this.mixer.releaseAll();
    this.setRewinding(false);
    const emulator = this.emulator;
    if (!emulator?.hasGame || emulator.paused) return;
    emulator.pause();
    this.autoPaused = true;
    this.refreshButtons();
  }

  private autoResume(): void {
    if (!this.autoPaused || document.hidden || this.menu.isOpen || this.visit) return;
    this.autoPaused = false;
    this.emulator?.resume();
    this.emulator?.resumeAudio();
    this.refreshButtons();
  }

  private get silent(): boolean {
    return this.settings.muted || this.settings.volume === 0;
  }

  /** Põe o volume no emulador e o mesmo estado nos três sítios onde se pode mudar. */
  private applySound(): void {
    this.emulator?.setVolume(this.silent ? 0 : this.settings.volume);
    for (const id of ['q-mute', 'btn-mute']) setPressed(byId(id), this.silent);
    byId<HTMLInputElement>('set-muted').checked = this.silent;
  }

  private setMuted(muted: boolean): void {
    this.settings.muted = muted;
    // ligar o som com o volume no zero não ligava nada
    if (!muted && this.settings.volume === 0) this.settings.volume = defaultSettings().volume;
    byId<HTMLInputElement>('set-volume').value = String(Math.round(this.settings.volume * 100));
    byId('out-volume').textContent = String(Math.round(this.settings.volume * 100));
    this.applySound();
    saveSettings(this.settings);
  }

  private setFast(on: boolean): void {
    this.fast = on;
    this.emulator?.setSpeed(on ? this.settings.speed : 1);
    this.syncFastButton(on);
    this.updateBadge();
  }

  private setRewinding(on: boolean): void {
    if (this.rewinding === on) return;
    if (on && !this.settings.rewind) {
      toast(t('toast.rewindOff'));
      this.syncRewindButton(false);
      return;
    }
    this.rewinding = on;
    this.emulator?.rewind(on);
    this.syncRewindButton(on);
    this.updateBadge();
  }

  private updateBadge(): void {
    const text = this.rewinding ? t('badge.rewind') : this.fast ? t('badge.fast', { n: this.settings.speed }) : '';
    this.badge.hidden = text === '';
    this.badge.textContent = text;
  }

  /** O ecrã do telemóvel não se apaga a meio do jogo (há jogos que se ficam a ler). */
  private async keepAwake(): Promise<void> {
    try {
      const lock = (navigator as { wakeLock?: { request(type: 'screen'): Promise<{ release(): Promise<void> }> } }).wakeLock;
      this.wakeLock = lock ? await lock.request('screen') : null;
    } catch {
      this.wakeLock = null;
    }
  }

  private toggleFullscreen(): void {
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => undefined);
    else void document.documentElement.requestFullscreen?.({ navigationUI: 'hide' }).catch(() => undefined);
  }

  // ---------------------------------------------------------------- saves

  /** Estado atual como ficheiro de save. */
  async exportSaveBytes(): Promise<Uint8Array | null> {
    const { emulator, session } = this;
    if (!emulator?.hasGame || !session) return null;
    return encodeBundle({
      app: `Relevo ${APP_VERSION}`,
      core: `${emulator.info.name} ${emulator.info.version} (${emulator.info.variant})`,
      createdAt: new Date().toISOString(),
      rom: { sha256: session.romSha256, size: session.romSize },
      frame: emulator.frameCounter(),
      state: emulator.saveState(),
      cart: emulator.getCartSave(),
    });
  }

  private async exportSave(): Promise<void> {
    const bytes = await this.exportSaveBytes();
    if (!bytes || !this.session) return;
    await saveFile(bytes, bundleFileName(this.session.romSha256), 'application/octet-stream');
    toast(t('toast.saveExported'));
  }

  /**
   * Importa um ficheiro de save. `confirmMismatch` decide o que fazer quando
   * o hash da ROM não corresponde (por omissão pergunta ao utilizador).
   */
  async importSaveBytes(
    file: Uint8Array,
    confirmMismatch: () => Promise<boolean> = () =>
      confirmDialog(t('confirm.mismatch.title'), t('confirm.mismatch.body'), t('confirm.mismatch.ok')),
  ): Promise<'imported' | 'imported-cart' | 'cancelled' | 'error'> {
    const { emulator, session } = this;
    if (!emulator?.hasGame || !session) {
      toast(t('toast.needRom'), { kind: 'error' });
      return 'error';
    }
    let bundle;
    try {
      bundle = await decodeBundle(file);
    } catch (error) {
      const code = error instanceof BundleError ? error.code : 'corrupt';
      const key = code === 'not-a-bundle' ? 'toast.saveNotBundle' : code === 'unsupported-version' ? 'toast.saveVersion' : 'toast.saveCorrupt';
      toast(t(key), { kind: 'error' });
      return 'error';
    }
    if (bundle.rom.sha256 !== session.romSha256 && !(await confirmMismatch())) {
      return 'cancelled';
    }
    if (bundle.cart) {
      emulator.setCartSave(bundle.cart);
    } else {
      // O save foi tirado antes de o jogo gravar no cartucho: repõe o cartucho em branco.
      const current = emulator.getCartSave();
      if (current) emulator.setCartSave(new Uint8Array(current.length).fill(0xff));
    }
    if (bundle.state) {
      if (!emulator.loadState(bundle.state)) {
        toast(t('toast.saveFailed'), { kind: 'error' });
        return 'error';
      }
      if (emulator.paused) emulator.takeSnapshotNow();
      toast(t('toast.saveImported'));
      void this.autosave();
      return 'imported';
    }
    emulator.reset();
    toast(t('toast.saveImportedCart'));
    void this.autosave();
    return 'imported-cart';
  }

  private async importSave(): Promise<void> {
    const file = await pickFile(byId<HTMLInputElement>('file-save'));
    if (file) await this.importSaveBytes(await readFileBytes(file));
  }

  /** O save do cartucho, tal como os outros emuladores o guardam. */
  private async exportSav(): Promise<void> {
    const cart = this.emulator?.getCartSave();
    if (!cart) {
      toast(t('toast.savNone'));
      return;
    }
    await saveFile(cart, `${fileStem(this.session!.title)}.sav`, 'application/octet-stream');
    toast(t('toast.savExported'));
  }

  private async importSav(): Promise<void> {
    const file = await pickFile(byId<HTMLInputElement>('file-save'));
    if (!file) return;
    const ok = await confirmDialog(t('confirm.sav.title'), t('confirm.sav.body'), t('confirm.sav.ok'));
    if (ok) this.importSavBytes(await readFileBytes(file));
  }

  importSavBytes(bytes: Uint8Array): boolean {
    const { emulator } = this;
    if (!emulator?.hasGame) return false;
    // tamanhos de EEPROM, SRAM e Flash; alguns programas juntam uns bytes de relógio no fim
    const size = [0x20000, 0x10000, 0x8000, 0x2000, 0x200].find((n) => bytes.length >= n && bytes.length <= n + 64);
    if (!size || !emulator.setCartSave(bytes.subarray(0, size))) {
      toast(t('toast.savBad'), { kind: 'error' });
      return false;
    }
    emulator.reset();
    toast(t('toast.savImported'));
    void this.autosave();
    return true;
  }

  // --------------------------------------------------------------- estados

  private async saveSlot(slot: number, ask: boolean): Promise<void> {
    const { emulator, session } = this;
    if (!emulator?.hasGame || !session) return;
    const state = emulator.saveState();
    if (!state) return;
    if (ask) {
      const slots = await store.getSlots(session.romSha256).catch(() => []);
      if (slots[slot] && !(await confirmDialog(t('confirm.overwrite.title', { n: slot + 1 }), t('confirm.overwrite.body'), t('confirm.overwrite.ok')))) return;
    }
    const record: SlotRecord = { romSha256: session.romSha256, slot, savedAt: Date.now(), state, thumb: await this.picture2d() };
    try {
      await store.putSlot(record);
      toast(t('toast.saved', { n: slot + 1 }));
    } catch {
      toast(t('toast.slotFailed'), { kind: 'error' });
    }
  }

  private async loadSlot(slot: number): Promise<void> {
    const { emulator, session } = this;
    if (!emulator?.hasGame || !session) return;
    const record = (await store.getSlots(session.romSha256).catch(() => []))[slot];
    if (!record) {
      toast(t('toast.slotEmpty', { n: slot + 1 }));
      return;
    }
    const before = emulator.saveState();
    if (!emulator.loadState(record.state)) {
      toast(t('toast.saveFailed'), { kind: 'error' });
      return;
    }
    session.undo = before;
    byId('m-undo-load').hidden = !before;
    if (emulator.paused) emulator.takeSnapshotNow();
    this.menu.close();
    toast(t('toast.loaded', { n: slot + 1 }));
  }

  private undoLoad(): void {
    const { emulator, session } = this;
    if (!emulator?.hasGame || !session?.undo) return;
    emulator.loadState(session.undo);
    session.undo = null;
    byId('m-undo-load').hidden = true;
    if (emulator.paused) emulator.takeSnapshotNow();
    this.menu.close();
  }

  /** A imagem 2D do último frame, como PNG. */
  private picture2d(): Promise<Blob | null> {
    const { emulator } = this;
    if (!emulator) return Promise.resolve(null);
    const canvas = document.createElement('canvas');
    canvas.width = SCREEN_W;
    canvas.height = SCREEN_H;
    const ctx = canvas.getContext('2d')!;
    const image = ctx.createImageData(SCREEN_W, SCREEN_H);
    const from = emulator.pixels;
    for (let i = 0; i < image.data.length; i += 4) {
      image.data[i] = from[i]!;
      image.data[i + 1] = from[i + 1]!;
      image.data[i + 2] = from[i + 2]!;
      image.data[i + 3] = 255;
    }
    ctx.putImageData(image, 0, 0);
    return new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
  }

  /** Uma captura do que se está a ver: em 3D, a cena com os menus por cima. */
  private async screenshot(): Promise<void> {
    const { session } = this;
    if (!session) return;
    let blob: Blob | null;
    if (this.showing3d) {
      const voxels = session.voxelGame !== null;
      (voxels ? this.voxels : this.diorama)?.render(performance.now());
      const source = voxels ? this.voxelCanvas : this.screen3d;
      const canvas = document.createElement('canvas');
      canvas.width = source.width;
      canvas.height = source.height;
      const ctx = canvas.getContext('2d')!;
      ctx.drawImage(source, 0, 0);
      const w = Math.min(canvas.width, canvas.height * 1.5);
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(this.hudCanvas, (canvas.width - w) / 2, (canvas.height - w / 1.5) / 2, w, w / 1.5);
      blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
    } else {
      blob = await this.picture2d();
    }
    if (blob) await saveFile(blob, `${fileStem(session.title)} ${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.png`, 'image/png');
  }

  /** Grava em IndexedDB o estado e o save do cartucho da ROM aberta. */
  /** Devolve false se havia o que guardar e não se conseguiu. */
  async autosave(): Promise<boolean> {
    const { emulator, session } = this;
    if (!emulator?.hasGame || !session || this.autosaveBusy) return true;
    // antes do primeiro frame o core ainda não tem estado que valha a pena guardar
    if (this.lastSerial === session.staleSerial) return true;
    this.autosaveBusy = true;
    let saved = false;
    try {
      await store.putAutosave({
        romSha256: session.romSha256,
        savedAt: Date.now(),
        frame: emulator.frameCounter(),
        state: emulator.saveState(),
        cart: emulator.getCartSave(),
      });
      saved = true;
      if (session.game) {
        const now = Date.now();
        // só conta tempo recente: a página pode ter estado suspensa
        if (!emulator.paused) session.game.seconds += Math.min(60, (now - session.countedAt) / 1000);
        session.countedAt = now;
        session.game.playedAt = now;
        session.game.thumb = await this.picture2d();
        await store.putGame(session.game);
      }
    } catch (error) {
      console.warn('autosave falhou', error);
    } finally {
      this.autosaveBusy = false;
    }
    return saved;
  }

  // ------------------------------------------------------------ versão nova

  private readonly updates = new UpdateWatch((state) => this.showUpdate(state));
  /** A última versão de que já se avisou a meio de um jogo: uma vez chega. */
  private announced = '';

  private showUpdate(state: UpdateState): void {
    const fresh = typeof state === 'object' ? state : null;
    const line = t(state === 'current' ? 'update.current' : state === 'offline' ? 'update.offline' : 'update.version', { v: APP_VERSION });
    byId('lib-version').textContent = line;
    byId('about-version').textContent = line;
    for (const box of document.querySelectorAll<HTMLElement>('[data-update]')) {
      box.hidden = !fresh;
      if (fresh) box.querySelector('p')!.textContent = t(fresh.version === APP_VERSION ? 'update.rebuilt' : 'update.available', { v: APP_VERSION, new: fresh.version });
    }
    if (fresh && fresh.build !== this.announced && this.root.dataset.screen === 'play') {
      this.announced = fresh.build;
      toast(t('update.inGame'), { duration: 7000 });
    }
  }

  /** Instala a versão nova, guarda o jogo e recarrega. Se não der para guardar, não recarrega. */
  private async applyUpdate(): Promise<void> {
    const buttons = [...document.querySelectorAll<HTMLButtonElement>('[data-update] button')];
    const label = (key: 'update.apply' | 'update.applying', busy: boolean) => {
      for (const b of buttons) {
        b.textContent = t(key);
        b.disabled = busy;
      }
    };
    label('update.applying', true);
    try {
      await this.updates.install();
      // pode haver um autosave a meio; o que conta é o que se faz depois dele
      for (let i = 0; this.autosaveBusy && i < 100; i++) await new Promise((resolve) => setTimeout(resolve, 50));
      if (this.autosaveBusy || !(await this.autosave())) {
        toast(t('update.notSaved'), { kind: 'error' });
        return;
      }
      this.updates.reload();
    } catch (error) {
      console.warn('atualização', error);
      toast(t('update.failed'), { kind: 'error' });
    } finally {
      label('update.apply', false);
    }
  }

  private scheduleCartSave(): void {
    clearTimeout(this.cartSaveTimer);
    this.cartSaveTimer = window.setTimeout(() => void this.autosave(), 700);
  }

  // --------------------------------------------------------------- batotas

  /** Troca as batotas do jogo. Devolve false se alguma tiver um formato desconhecido. */
  private setCheats(cheats: Cheat[]): boolean {
    const { session } = this;
    if (!session) return false;
    if (cheats.some((c) => c.code.split('\n').some((line) => !/^[0-9A-F]{8} ?[0-9A-F]{4}(?:[0-9A-F]{4})?$/.test(line)))) {
      toast(t('cheats.bad'), { kind: 'error' });
      return false;
    }
    session.cheats = cheats;
    void store.putCheats(session.romSha256, cheats).catch(() => undefined);
    this.applyCheats();
    return true;
  }

  private applyCheats(): void {
    const text = (this.session?.cheats ?? [])
      .filter((c) => c.enabled)
      .map((c) => `# ${c.name.replace(/\s+/g, ' ')}\n${c.code}\n`)
      .join('');
    if (!this.emulator?.setCheats(text) && text) toast(t('cheats.bad'), { kind: 'error' });
  }

  // --------------------------------------------------------------- perfis

  private onProfileChanged(): void {
    const session = this.session;
    if (!session) return;
    // se mudou a forma de ler o mapa, o frame é descodificado outra vez
    if (this.frame.wholeMap !== (session.profile.settings.fullMap ?? false)) this.redecode();
    else this.reanalyze();
    this.applySun();
    if (session.profile.revision !== session.profileSavedRevision) {
      session.profileSavedRevision = session.profile.revision;
      void store.putProfile(session.romSha256, session.profile.toJSON()).catch(() => undefined);
    }
  }

  private async exportProfile(): Promise<void> {
    const session = this.session;
    if (!session) return;
    const json = JSON.stringify(session.profile.toJSON(), null, 1);
    await saveFile(json, `relevo-perfil-${session.romSha256.slice(0, 8)}.json`, 'application/json');
    toast(t('toast.profileExported'));
  }

  private async importProfile(): Promise<void> {
    const session = this.session;
    if (!session) return;
    const file = await pickFile(byId<HTMLInputElement>('file-profile'));
    if (!file) return;
    let profile: Profile;
    try {
      if (file.size > 4 * 1024 * 1024) throw new ProfileError('demasiado grande');
      profile = Profile.fromJSON(JSON.parse(await file.text()));
    } catch {
      toast(t('toast.profileInvalid'), { kind: 'error' });
      return;
    }
    if (profile.romSha256 !== session.romSha256) {
      const ok = await confirmDialog(t('confirm.profileMismatch.title'), t('confirm.profileMismatch.body'), t('confirm.profileMismatch.ok'));
      if (!ok) return;
      profile.romSha256 = session.romSha256;
    }
    session.profile = profile;
    profile.revision++;
    this.onProfileChanged();
    this.editor.onSessionChanged();
    toast(t('toast.profileImported', { n: profile.size }));
  }

  /**
   * Os browsers podem tirar o contexto gráfico a uma página (pouca memória,
   * mudança de placa, separador muito tempo em segundo plano).
   *  - Na vista 3D: volta-se ao 2D e, quando o contexto regressa, refaz-se a maqueta.
   *  - No canvas do core: o mGBA não recupera sozinho. O jogo é guardado e
   *    pede-se para recarregar a página.
   */
  private watchGraphicsContexts(): void {
    this.screen3d.addEventListener('webglcontextlost', (ev) => {
      ev.preventDefault(); // sem isto o browser nunca devolve o contexto
      this.diorama?.dispose();
      this.diorama = null;
      this.refreshButtons();
    });
    this.screen3d.addEventListener('webglcontextrestored', () => {
      this.diorama?.dispose();
      this.diorama = Diorama.create(this.screen3d);
      this.diorama?.setCamera(this.settings.camera);
      this.applyEffects();
      this.applySun();
      this.layoutStage();
      this.settleRecognition();
      this.refreshButtons();
    });
    this.voxelCanvas.addEventListener('webglcontextlost', (ev) => {
      ev.preventDefault();
      this.show3d(false);
      this.voxelLost = true;
    });
    this.voxelCanvas.addEventListener('webglcontextrestored', () => {
      this.voxelLost = false;
      this.rebuildVoxels();
    });
    this.screen2d.addEventListener('webglcontextlost', () => {
      void this.autosave();
      toast(t('toast.contextLost'), { kind: 'error', duration: 60_000 });
    });
  }

  private voxelLost = false;
  /** Depois de o browser devolver o contexto gráfico, refaz a vista do jogo aberto. */
  private rebuildVoxels(): void {
    this.voxels = null;
    const { session, emulator } = this;
    if (!session?.voxelGame || !emulator) return;
    void (session.game ? store.getRom(session.game.sha256) : Promise.resolve(undefined)).then((rom) => {
      if (rom && this.session === session) {
        this.prepareVoxels(rom, emulator);
        this.layoutStage();
      }
    });
  }

  private applySun(): void {
    const s = this.session?.profile.settings;
    this.diorama?.setSun(s?.sunAzimuth ?? 315, s?.sunElevation ?? 52);
  }

  // ---------------------------------------------------------------- vistas

  private setView(view: '2d' | '3d'): void {
    if (view === '3d' && !this.has3d) {
      toast(t('status.no3d'), { kind: 'error' });
      return;
    }
    this.settings.view = view;
    saveSettings(this.settings);
    this.layoutStage();
    this.settleRecognition();
    this.refreshButtons();
  }

  /** Há uma vista 3D para o jogo aberto (ou para qualquer um, sem jogo). */
  private get has3d(): boolean {
    return this.session?.voxelGame ? this.voxels !== null && !this.voxelLost : this.diorama !== null;
  }

  private toggleView(): void {
    this.setView(this.settings.view === '3d' ? '2d' : '3d');
  }

  /** Câmara da vista 3D. A cena é refeita logo, mesmo com o jogo em pausa. */
  private setCamera(camera: CameraChoice): void {
    this.settings.camera = camera;
    saveSettings(this.settings);
    this.diorama?.setCamera(camera);
    byId<HTMLSelectElement>('set-camera').value = camera;
    this.sceneDirty = true;
    this.editor.onResize();
  }

  private toggleCamera(): void {
    if (this.session?.voxelGame) {
      // três inclinações: de perto do chão, a habitual e quase a pique
      const steps = [28, 42, 60];
      const at = steps.findIndex((t2) => this.settings.tilt <= t2 + 4);
      this.settings.tilt = steps[(at + 1) % steps.length]!;
      saveSettings(this.settings);
      this.applySettingsToUi();
      this.applyVoxelCamera();
      return;
    }
    this.setCamera(this.settings.camera === 'follow' ? 'model' : 'follow');
  }

  private applyVoxelCamera(): void {
    this.voxels?.resetCamera();
    this.voxels?.setCamera(this.settings.tilt, 100 / this.settings.zoom);
    this.voxels?.setLight(this.settings.light);
  }

  private show3d(show: boolean): void {
    if (this.showing3d === show) return;
    this.showing3d = show;
    const voxels = !!this.session?.voxelGame;
    this.screen3d.hidden = !show || voxels;
    this.voxelCanvas.hidden = !show || !voxels;
    this.hudCanvas.hidden = !show;
    this.stillShown = false;
    this.root.dataset.view = show ? '3d' : '2d';
    this.applyFilter();
  }

  private applyFilter(): void {
    const { filter, colors } = this.settings;
    this.stage.dataset.filter = filter;
    this.stage.dataset.colors = String(colors);
    byId('lcd').hidden = filter !== 'lcd' || this.showing3d;
  }

  /**
   * Com o jogo em pausa o core não redesenha o seu canvas. Se entretanto o
   * estado mudou (um save importado, um avanço frame a frame), o 2D ficaria a
   * mostrar o frame antigo. Nesse caso desenha-se por cima o frame atual,
   * composto a partir da mesma memória de vídeo — só em ecrãs de tiles, que
   * são os que o descodificador reproduz pixel a pixel.
   */
  private drawStill(fresh: boolean): void {
    const paused = this.emulator?.paused ?? false;
    if (!paused) this.steppedWhilePaused = false;
    else if (fresh) this.steppedWhilePaused = true;
    const want = !this.showing3d && paused && this.steppedWhilePaused && this.frame.tileMode && !this.frame.regs.forcedBlank;
    if (want && (fresh || !this.stillShown)) {
      this.frame.compose(this.hudPixels, { backdrop: true, layers: [1, 1, 1, 1], sprite: () => true });
      this.hudCtx.putImageData(this.hudImage, 0, 0);
    }
    if (want !== this.stillShown) {
      this.stillShown = want;
      if (!this.showing3d) this.hudCanvas.hidden = !want;
      // ao voltar ao 3D, a camada de menus tem de ser redesenhada
      if (!want) this.sceneDirty = true;
    }
  }

  private steppedWhilePaused = false;
  private stillShown = false;

  private reanalyze(): void {
    if (!this.hasDecodedFrame()) return;
    analyzeFrame(this.frame, this.session!.profile, this.settings.autoGuess, this.analysis);
    this.settleRecognition();
  }

  /**
   * Volta a descodificar o frame atual e a analisá-lo: o perfil passou a
   * dizer (ou deixou de dizer) que o jogo tem o mapa inteiro em memória.
   */
  private redecode(): void {
    this.frame.wholeMap = this.session?.profile.settings.fullMap ?? false;
    if (!this.hasDecodedFrame() || !this.emulator) return;
    this.frame.decode(this.emulator.snapshot);
    this.reanalyze();
  }

  /** Há um frame deste jogo já descodificado (e não um resto do jogo anterior). */
  private hasDecodedFrame(): boolean {
    return !!this.session && !!this.emulator?.hasGame && this.lastSerial !== 0 && this.lastSerial !== this.session.staleSerial;
  }

  /**
   * Depois de uma decisão de quem usa a app (mudar de vista, editar o perfil)
   * a vista acerta-se logo com a análise atual, sem esperar pelos dois frames
   * de confirmação. É o que permite ver o resultado com o jogo em pausa.
   */
  private settleRecognition(): void {
    if (!this.hasDecodedFrame()) {
      this.recognizedStreak = 0;
      this.unrecognizedStreak = 0;
      return;
    }
    this.recognizedStreak = this.analysis.recognized ? 2 : 0;
    this.unrecognizedStreak = this.analysis.recognized ? 0 : 2;
    this.sceneDirty = true;
  }

  private sceneDirty = false;

  /**
   * O 2D por cima dos voxels: a camada de texto do jogo (a BG0, nestes jogos)
   * e os sprites que não estão presos ao mundo, como as setas dos menus.
   */
  private drawVoxelHud(field: FieldState): void {
    const world: { x: number; y: number; tile: number; bank: number }[] = [];
    for (const s of field.sprites) {
      for (const p of s.parts ?? [{ x: 0, y: 0, tile: s.tile }]) world.push({ x: s.x + p.x - field.camX, y: s.y - s.lift + p.y - field.camY, tile: p.tile, bank: s.palette });
    }
    this.frame.compose(this.hudPixels, {
      backdrop: false,
      overlay: true,
      layers: [1, 0, 0, 0],
      // a OAM é a do frame anterior: daí a folga na posição, e no desenho quando a figura acabou de mudar de pose
      sprite: (sp) =>
        sp.bank !== field.weatherPalette &&
        !world.some((w) => {
          const away = Math.max(Math.abs(w.x - sp.x), Math.abs(w.y - sp.y));
          return away <= 8 && (w.tile === sp.tile || (away <= 2 && w.bank === sp.bank));
        }),
    });
    this.hudCtx.putImageData(this.hudImage, 0, 0);
  }

  private drawHud(): void {
    const { frame, analysis } = this;
    const layers: [LayerPick, LayerPick, LayerPick, LayerPick] = [0, 0, 0, 0];
    for (let i = 0; i < 4; i++) {
      const role = analysis.roles[i];
      layers[i] = role === 'overlay' ? 1 : role === 'world' && analysis.hasUiCells[i] ? 2 : 0;
    }
    let uiSprites = 0;
    frame.compose(this.hudPixels, {
      backdrop: false,
      overlay: true,
      layers,
      cells: analysis.uiCells,
      sprite: (sp) => {
        const ui = isUiSprite(frame, analysis, sp);
        if (ui) uiSprites++;
        return ui;
      },
    });
    analysis.uiSprites = uiSprites;
    this.hudCtx.putImageData(this.hudImage, 0, 0);
  }

  private layoutStage(): void {
    fitToScreen();
    if (this.root.dataset.screen !== 'play') return;
    const padVisible = !byId('pad').hidden;
    const fill = !!this.session?.voxelGame && this.settings.view === '3d';
    const layout = layoutPlayer({ padVisible, integer: this.settings.integer, fill });
    const dpr = window.devicePixelRatio || 1;
    this.diorama?.resize(layout.w, layout.h, dpr);
    if (fill) this.voxels?.resize(layout.stageW, layout.stageH, dpr);
    this.applyPadLayout();
    this.editor?.onResize();
  }

  private applyPadLayout(): void {
    const pad = byId('pad');
    const { padSize, padOpacity, padLayout } = this.settings;
    pad.style.setProperty('--pad-scale', String(padSize / 100));
    pad.style.setProperty('--pad-opacity', String(padOpacity / 100));
    const places = padLayout[orientation()] ?? {};
    for (const el of pad.querySelectorAll<HTMLElement>('[data-ctl]')) {
      const [dx, dy] = places[el.dataset.ctl!] ?? [0, 0];
      placeControl(el, dx, dy);
    }
  }

  private setPadEditing(on: boolean): void {
    if (this.padEditing === on) return;
    this.padEditing = on;
    this.root.dataset.padEditing = String(on);
    byId('pad-edit').hidden = !on;
    if (on) this.autoPause();
    else this.autoResume();
  }

  // ------------------------------------------------------------------ ciclo

  private tick(now: number): void {
    requestAnimationFrame((next) => this.tick(next));
    const dt = this.lastTick ? now - this.lastTick : 16.7;
    this.lastTick = now;
    this.gamepad?.poll();
    if (this.visit) return this.drawVisit(now, dt);

    const { emulator, session } = this;
    let fresh = false;
    if (emulator?.hasGame && session) {
      const serial = emulator.takeSnapshot();
      if (serial !== 0 && serial !== this.lastSerial) {
        this.lastSerial = serial;
        if (session.pendingState) {
          // o core só aceita estados depois de arrancar o primeiro frame
          const state = session.pendingState;
          session.pendingState = null;
          if (emulator.loadState(state)) {
            toast(t('toast.resumed'), {
              action: { label: t('toast.startOver'), run: () => emulator.reset() },
            });
          }
        } else {
          const t0 = performance.now();
          this.frame.decode(emulator.snapshot);
          let recognized: boolean;
          if (session.voxelGame) {
            recognized = this.readVoxelFrame(emulator);
          } else {
            analyzeFrame(this.frame, session.profile, this.settings.autoGuess, this.analysis);
            recognized = this.analysis.recognized;
          }
          this.perf.decode += (performance.now() - t0 - this.perf.decode) * 0.05;
          fresh = true;
          if (recognized) {
            this.recognizedStreak++;
            this.unrecognizedStreak = 0;
          } else {
            this.unrecognizedStreak++;
            this.recognizedStreak = 0;
          }
        }
      }
    }

    const wants3d = this.settings.view === '3d' && this.has3d && session !== null && (emulator?.hasGame ?? false);
    let show = this.showing3d;
    if (!wants3d) show = false;
    else if (this.curtain !== null) show = true;
    else if (!show && this.recognizedStreak >= 2) show = true;
    else if (show && this.unrecognizedStreak >= 2) show = false;

    if (show && session?.voxelGame && this.voxels) {
      if (this.curtain !== null) this.drawCurtain(this.curtain);
      else this.drawVoxels(now, fresh);
      show = this.has3d;
    } else if (show && this.diorama && emulator) {
      try {
        const t0 = performance.now();
        if (fresh || this.sceneDirty) {
          if (this.analysis.recognized) {
            this.diorama.update(this.frame, this.analysis, emulator.snapshot);
            this.drawHud();
          }
          this.sceneDirty = false;
          this.perf.scene += (performance.now() - t0 - this.perf.scene) * 0.05;
        }
        const t1 = performance.now();
        this.diorama.render(now);
        this.perf.draw += (performance.now() - t1 - this.perf.draw) * 0.05;
      } catch (error) {
        // Qualquer falha do 3D devolve o 2D original, sem interromper o jogo.
        console.error('3D desativado depois de um erro', error);
        this.diorama.dispose();
        this.diorama = null;
        show = false;
        this.refreshButtons();
      }
    }
    this.show3d(show);
    this.drawStill(fresh);
    this.editor.tick(fresh);
    this.measure(now, dt, show && this.curtain === null);
    this.updateStatus();
  }

  // -------------------------------------------------- verificar e visitar

  /** Só leitura, e da ROM: as RAM vazias garantem que não se depende do jogo a correr. */
  private withRom<T>(use: (bus: Bus, game: GameLayout) => T): T {
    const { game, bus } = this.voxels!.source!;
    return use(new Bus(bus.rom, new Uint8Array(0x40000), new Uint8Array(0x8000)), game);
  }

  private startVisit(stop: Stop): boolean {
    const map = this.withRom((bus, game) => {
      const [group, num] = stop.key.split('.').map(Number) as [number, number];
      return readMap(bus, game, mapHeaderAddress(bus, game, group, num), stop.key);
    });
    if (!map || !this.voxels) return false;
    try {
      if (!this.voxels.visit(map, stop.x, stop.y)) return false;
    } catch (error) {
      this.endVisit();
      this.dropVoxels(error);
      return false;
    }
    if (!this.visit) {
      this.autoPause();
      this.visit = { keys: new Set() };
      this.root.dataset.visiting = 'true';
      this.surveyPanel.showBar(true);
      this.hudCtx.clearRect(0, 0, 240, 160);
      this.menu.close();
      this.layoutStage();
    }
    return true;
  }

  private endVisit(): void {
    if (!this.visit) return;
    this.visit = null;
    delete this.root.dataset.visiting;
    this.surveyPanel.showBar(false);
    this.voxels?.endVisit();
    // o frame parado volta a ler-se, para se ver logo onde se estava
    this.lastSerial = 0;
    this.sceneDirty = true;
    this.layoutStage();
    this.autoResume();
  }

  private drawVisit(now: number, dt: number): void {
    const { keys } = this.visit!;
    const step = Math.min(dt, 50) * (keys.has('b') ? 0.3 : 0.12);
    const axis = (less: Button, more: Button) => (keys.has(more) ? step : 0) - (keys.has(less) ? step : 0);
    try {
      this.voxels!.moveVisit(axis('left', 'right'), axis('up', 'down'));
      this.voxels!.render(now);
      this.show3d(true);
    } catch (error) {
      this.endVisit();
      this.dropVoxels(error);
    }
  }

  /** O relatório leva números de mapa e de metatile e medidas. Nada do jogo se pode reconstruir a partir dele. */
  private saveSurvey(result: SurveyResult): void {
    const body = JSON.stringify({ app: `Relevo ${APP_VERSION}`, rom: this.session!.romSha256.slice(0, 16), ...result }, (_, v: unknown) => (typeof v === 'number' ? Math.round(v * 1000) / 1000 : v));
    void saveFile(body, `relevo-mapas-${result.game.slice(0, 4)}.json`, 'application/json');
  }

  /** Lê o mundo deste frame. Falso se o ecrã não for o do mapa (menus, combates, título). */
  private readVoxelFrame(emulator: Emulator): boolean {
    this.curtain = null;
    if (this.settings.view !== '3d' || !this.voxels || this.voxelLost) {
      this.field = '';
      return false;
    }
    try {
      this.field = this.voxels.update(emulator.snapshot);
      if (typeof this.field === 'string') this.lowerCurtain(emulator);
      else this.blackStreak = 0;
    } catch (error) {
      this.dropVoxels(error);
    }
    return typeof this.field !== 'string';
  }

  /**
   * Entre dois mapas o jogo fica uns frames de uma cor só. Voltar ao 2D aí
   * mostrava o original por um instante, à chegada: em vez disso os voxels
   * ficam dessa cor, e aproveita-se para construir o mapa que aí vem.
   */
  private lowerCurtain(emulator: Emulator): void {
    const color = flatColor(emulator.snapshot);
    this.blackStreak = color !== null && isBlack(color) ? this.blackStreak + 1 : 0;
    // vindo do 2D (um combate, o título) só o preto demorado serve: um clarão enchia o palco
    if (color === null || (!this.showing3d && this.blackStreak < 3)) return;
    this.curtain = color;
    this.voxels!.prepare();
  }

  private drawCurtain(color: number): void {
    this.hudCtx.clearRect(0, 0, SCREEN_W, SCREEN_H);
    try {
      this.voxels!.renderFlat(color);
    } catch (error) {
      this.dropVoxels(error);
    }
  }

  private drawVoxels(now: number, fresh: boolean): void {
    const t0 = performance.now();
    try {
      if ((fresh || this.sceneDirty) && typeof this.field !== 'string') this.drawVoxelHud(this.field);
      this.sceneDirty = false;
      this.voxels!.render(now);
    } catch (error) {
      this.dropVoxels(error);
    }
    this.perf.draw += (performance.now() - t0 - this.perf.draw) * 0.05;
  }

  /** Qualquer falha dos voxels devolve o 2D original, sem interromper o jogo. */
  private dropVoxels(error: unknown): void {
    console.error('voxels desativados depois de um erro', error);
    this.curtain = null;
    this.field = 'error';
    this.voxelLost = true;
    this.refreshButtons();
  }

  private measure(now: number, dt: number, rendering3d: boolean): void {
    this.fpsFrames++;
    if (now - this.fpsSince >= 1000) {
      this.fps = Math.round((this.fpsFrames * 1000) / (now - this.fpsSince));
      this.fpsFrames = 0;
      this.fpsSince = now;
    }
    if (!rendering3d || this.settings.quality !== 'auto' || document.hidden) return;
    // Qualidade automática: desce depressa quando os frames atrasam, sobe devagar.
    if (dt > 22) {
      this.slowFrames++;
      this.fastFrames = 0;
    } else if (dt < 17.5) {
      this.fastFrames++;
      this.slowFrames = Math.max(0, this.slowFrames - 1);
    }
    if (this.slowFrames > 45 && this.autoQuality !== 'low') {
      this.autoQuality = this.autoQuality === 'high' ? 'medium' : 'low';
      this.slowFrames = 0;
      this.diorama?.setQuality(this.autoQuality);
      this.voxels?.setQuality(this.autoQuality);
    } else if (this.fastFrames > 900 && this.autoQuality !== 'high') {
      this.autoQuality = this.autoQuality === 'low' ? 'medium' : 'high';
      this.fastFrames = 0;
      this.diorama?.setQuality(this.autoQuality);
      this.voxels?.setQuality(this.autoQuality);
    }
  }

  // ----------------------------------------------------------------- estado

  private setStatus(key: 'status.preparing' | 'status.ready' | 'status.noWebgl'): void {
    byId('lib-status').textContent = t(key);
  }

  private updateStatus(): void {
    const { emulator, session } = this;
    if (!emulator?.hasGame || !session) return;
    const parts: string[] = [this.showing3d ? '3D' : '2D'];
    if (emulator.paused) parts.push('paused');
    if (this.fast) parts.push('fast');
    let note = '';
    if (this.settings.view === '3d' && !session.voxelGame && !this.showing3d && this.unrecognizedStreak >= 2) {
      note = this.analysis.reason === 'bitmap-mode' || this.analysis.reason === 'blank' ? 'bitmap' : 'unrecognized';
    }
    const fpsText = this.settings.showFps ? String(this.fps) : '';
    const quality = this.settings.showFps && this.settings.quality === 'auto' && this.showing3d ? this.autoQuality : '';
    const camera = this.showing3d && !session.voxelGame ? this.settings.camera : '';
    const key = `${parts.join('|')}|${note}|${fpsText}|${quality}|${camera}`;
    if (key === this.statusKey) return;
    this.statusKey = key;

    const el = this.statusEl;
    el.textContent = '';
    const strong = document.createElement('strong');
    strong.textContent = this.showing3d ? '3D' : '2D';
    el.append(strong);
    const add = (text: string, className?: string) => {
      const span = document.createElement('span');
      span.textContent = text;
      if (className) span.className = className;
      el.append(span);
    };
    if (camera) {
      // a câmara muda-se aqui mesmo, sem abrir o menu (em ecrãs de toque não há tecla C)
      const button = document.createElement('button');
      button.type = 'button';
      button.id = 'btn-camera';
      button.textContent = t('status.camera', { name: t(`camera.${camera}.short`) });
      button.title = t('status.cameraSwitch');
      button.addEventListener('click', () => this.toggleCamera());
      el.append(button);
    }
    if (emulator.paused) add(t('status.paused'));
    if (this.fast) add(t('status.fast'));
    if (fpsText) add(t('status.fps', { n: fpsText }));
    if (quality) add(t('status.quality', { q: t(`quality.${quality}`).toLowerCase() }));
    if (note) {
      add(t(note === 'bitmap' ? 'status.bitmap' : 'status.unrecognized'), 'warn');
      if (note === 'unrecognized') {
        const button = document.createElement('button');
        button.type = 'button';
        button.textContent = t('status.edit');
        button.addEventListener('click', () => this.editor.open());
        el.append(button);
      }
    }
  }

  private refreshButtons(): void {
    const hasGame = this.emulator?.hasGame ?? false;
    const is3d = this.settings.view === '3d';
    for (const id of ['btn-2d', 'm-2d']) setPressed(byId(id), !is3d);
    for (const id of ['btn-3d', 'm-3d']) {
      setPressed(byId(id), is3d);
      byId<HTMLButtonElement>(id).disabled = !this.has3d;
    }
    const pause = byId<HTMLButtonElement>('btn-pause');
    pause.disabled = !hasGame;
    pause.textContent = t(this.emulator?.paused && !this.autoPaused ? 'action.resume' : 'action.pause');
    byId<HTMLButtonElement>('m-patch').disabled = !this.session?.game;
    byId('btn-fullscreen').hidden = !document.documentElement.requestFullscreen;
  }

  private onEditorToggled(open: boolean): void {
    this.root.dataset.editing = open ? 'true' : 'false';
    this.layoutStage();
  }

  /** O que a app reconheceu, para quem quiser dar conta de um problema. Só números. */
  report(): string {
    const lines: string[] = [`Relevo ${APP_VERSION}`, navigator.userAgent];
    const { session } = this;
    lines.push(`${window.innerWidth}x${window.innerHeight} @${window.devicePixelRatio}, webgl2 ${this.webgl2}, 3d ${this.showing3d}`);
    if (session) {
      lines.push(`rom ${session.romSha256.slice(0, 16)} (${session.romSize} bytes) ${session.game ? `${session.game.code} r${session.game.revision}` : ''}`);
      lines.push(`${this.analysis.recognized ? 'reconhecido' : this.analysis.reason}, camadas ${this.analysis.roles.join(' ')}, perfil ${session.profile.size}`);
    }
    if (session?.voxelGame) {
      lines.push(`voxels ${session.voxelGame}: ${typeof this.field === 'string' ? this.field : 'ok'}`);
      lines.push(JSON.stringify(this.voxels?.summary ?? null));
      lines.push(JSON.stringify(this.voxels?.stats ?? null, (_, v: unknown) => (typeof v === 'number' ? Math.round(v * 10) / 10 : v)));
    }
    const perf = { ...this.perf, fps: this.fps, quality: this.settings.quality, auto: this.autoQuality };
    lines.push(JSON.stringify(perf, (_, v: unknown) => (typeof v === 'number' ? Math.round(v * 100) / 100 : v)));
    return lines.join('\n');
  }

  // --------------------------------------------------------------- interface

  private applyEffects(): void {
    const quality = this.settings.quality === 'auto' ? this.autoQuality : this.settings.quality;
    for (const view of [this.diorama, this.voxels]) {
      view?.setEffects(this.settings.fx);
      view?.setQuality(quality);
    }
    this.applyVoxelCamera();
  }

  private applySettingsToUi(): void {
    const s = this.settings;
    const check = (id: string, on: boolean) => (byId<HTMLInputElement>(id).checked = on);
    const value = (id: string, v: string | number) => (byId<HTMLInputElement>(id).value = String(v));
    check('set-resume', s.autoResume);
    check('set-guess', s.autoGuess);
    check('set-rewind', s.rewind);
    check('set-colors', s.colors);
    check('set-integer', s.integer);
    check('set-fps', s.showFps);
    for (const fx of ['shadows', 'ao', 'reflections', 'wind', 'fog', 'modern', 'dof'] as const) check(`fx-${fx}`, s.fx[fx]);
    value('set-quality', s.quality);
    value('set-camera', s.camera);
    value('set-speed', s.speed);
    value('set-filter', s.filter);
    value('set-volume', Math.round(s.volume * 100));
    byId('out-volume').textContent = String(Math.round(s.volume * 100));
    this.applySound();
    value('set-tilt', s.tilt);
    byId('out-tilt').textContent = `${s.tilt}°`;
    value('set-light', s.light);
    value('set-zoom', s.zoom);
    byId('out-zoom').textContent = `${s.zoom}%`;
    value('set-pad-size', s.padSize);
    byId('out-pad-size').textContent = `${s.padSize}%`;
    value('set-pad-opacity', s.padOpacity);
    byId('out-pad-opacity').textContent = `${s.padOpacity}%`;
    const showPad = s.showPad ?? isCoarse();
    check('set-pad', showPad);
    byId('pad').hidden = !showPad;
    this.applyFilter();
    this.refreshButtons();
  }

  /** Um atalho ou botão da app, venha de onde vier. */
  private act(action: Action, down: boolean): void {
    if (action === 'fast') {
      this.setFast(down);
      return;
    }
    if (action === 'rewind') {
      this.setRewinding(down);
      return;
    }
    if (!down) return;
    switch (action) {
      case 'view': return this.toggleView();
      case 'camera': return this.toggleCamera();
      case 'pause': return this.togglePause();
      case 'mute': return this.setMuted(!this.silent);
      case 'menu': return this.menu.open();
      case 'fullscreen': return this.toggleFullscreen();
      case 'editor': return this.session?.voxelGame ? undefined : this.editor.toggle();
      case 'save': return void this.saveSlot(0, false);
      case 'load': return void this.loadSlot(0);
      default:
    }
  }

  private wireUi(): void {
    const on = (id: string, fn: () => void) => byId(id).addEventListener('click', fn);
    const romInput = byId<HTMLInputElement>('file-rom');
    // o iPhone não conhece a extensão .gba e deixaria os ficheiros por escolher
    if (!isIos()) romInput.accept = '.gba,.agb,.bin,.zip';

    on('btn-open', () => void pickFiles(romInput).then((files) => this.addFiles(files)));
    on('btn-demo', () => void this.openDemo());
    on('btn-settings', () => this.menu.open());
    for (const b of document.querySelectorAll('[data-update] button')) b.addEventListener('click', () => void this.applyUpdate());
    on('btn-library', () => void this.leaveGame());
    on('btn-2d', () => this.setView('2d'));
    on('btn-3d', () => this.setView('3d'));
    on('btn-pause', () => this.togglePause());
    on('btn-fullscreen', () => this.toggleFullscreen());
    on('btn-menu', () => this.menu.open());
    on('q-menu', () => {
      if (!this.padEditing) this.menu.open();
    });
    on('btn-mute', () => this.setMuted(!this.silent));
    on('q-mute', () => {
      if (!this.padEditing) this.setMuted(!this.silent);
    });
    byId<HTMLInputElement>('set-muted').addEventListener('change', (ev) => this.setMuted((ev.target as HTMLInputElement).checked));
    on('m-2d', () => this.setView('2d'));
    on('m-3d', () => this.setView('3d'));
    on('m-library', () => void this.leaveGame());
    on('m-reset', () => {
      this.menu.close();
      this.emulator?.reset();
    });
    on('m-shot', () => void this.screenshot());
    on('m-undo-load', () => this.undoLoad());
    on('m-export', () => void this.exportSave());
    on('m-import', () => void this.importSave());
    on('m-sav-export', () => void this.exportSav());
    on('m-sav-import', () => void this.importSav());
    on('m-patch', () => void this.applyPatchFile());
    on('m-editor', () => {
      this.menu.close();
      this.editor.open();
    });
    on('m-pad-edit', () => {
      this.menu.close();
      if (!this.emulator?.hasGame) return;
      byId<HTMLInputElement>('set-pad').checked = true;
      this.settings.showPad = true;
      byId('pad').hidden = false;
      this.layoutStage();
      this.setPadEditing(true);
    });
    on('pad-done', () => this.setPadEditing(false));
    on('pad-reset', () => {
      this.settings.padLayout[orientation()] = {};
      saveSettings(this.settings);
      this.applyPadLayout();
    });
    on('m-copy-report', () => void navigator.clipboard?.writeText(this.report()).then(() => toast(t('toast.copied'))).catch(() => undefined));
    on('m-clear', () => {
      void (async () => {
        const ok = await confirmDialog(t('confirm.clear.title'), t('confirm.clear.body'), t('confirm.clear.ok'));
        if (!ok) return;
        if (this.session) this.session.game = null;
        await store.clearAll().catch(() => undefined);
        saveSettings(this.settings);
        await this.library.refresh();
        this.menu.close();
        toast(t('toast.dataCleared'));
      })();
    });

    const bindCheck = (id: string, apply: (checked: boolean) => void) => {
      const input = byId<HTMLInputElement>(id);
      input.addEventListener('change', () => {
        apply(input.checked);
        saveSettings(this.settings);
      });
    };
    const bindRange = (id: string, out: string, unit: string, apply: (value: number) => void) => {
      const input = byId<HTMLInputElement>(id);
      input.addEventListener('input', () => {
        byId(out).textContent = `${input.value}${unit}`;
        apply(Number(input.value));
        saveSettings(this.settings);
      });
    };
    const bindSelect = (id: string, apply: (value: string) => void) => {
      const input = byId<HTMLSelectElement>(id);
      input.addEventListener('change', () => {
        apply(input.value);
        saveSettings(this.settings);
      });
    };
    bindCheck('set-resume', (v) => (this.settings.autoResume = v));
    bindCheck('set-rewind', (v) => {
      this.settings.rewind = v;
      this.emulator?.setRewindEnabled(v);
    });
    bindCheck('set-guess', (v) => {
      this.settings.autoGuess = v;
      this.reanalyze();
    });
    bindCheck('set-fps', (v) => (this.settings.showFps = v));
    bindCheck('set-colors', (v) => {
      this.settings.colors = v;
      this.applyFilter();
    });
    bindCheck('set-integer', (v) => {
      this.settings.integer = v;
      this.layoutStage();
    });
    bindCheck('set-pad', (v) => {
      this.settings.showPad = v;
      byId('pad').hidden = !v;
      this.layoutStage();
    });
    for (const fx of ['shadows', 'ao', 'reflections', 'wind', 'fog', 'modern', 'dof'] as const) {
      bindCheck(`fx-${fx}`, (v) => {
        this.settings.fx[fx] = v;
        this.applyEffects();
      });
    }
    bindSelect('set-quality', (v) => {
      this.settings.quality = v as Quality;
      this.applyEffects();
    });
    bindSelect('set-light', (v) => {
      this.settings.light = v as Daylight;
      this.applyVoxelCamera();
    });
    bindSelect('set-camera', (v) => this.setCamera(v === 'model' ? 'model' : 'follow'));
    bindSelect('set-filter', (v) => {
      this.settings.filter = v as Filter;
      this.applyFilter();
    });
    bindSelect('set-speed', (v) => {
      this.settings.speed = Number(v);
      if (this.fast) this.setFast(true);
    });
    bindRange('set-volume', 'out-volume', '', (v) => {
      this.settings.volume = v / 100;
      this.settings.muted = false; // mexer no volume é querer ouvir
      this.applySound();
    });
    bindRange('set-tilt', 'out-tilt', '°', (v) => {
      this.settings.tilt = v;
      this.applyVoxelCamera();
    });
    bindRange('set-zoom', 'out-zoom', '%', (v) => {
      this.settings.zoom = v;
      this.applyVoxelCamera();
    });
    bindRange('set-pad-size', 'out-pad-size', '%', (v) => {
      this.settings.padSize = v;
      this.applyPadLayout();
    });
    bindRange('set-pad-opacity', 'out-pad-opacity', '%', (v) => {
      this.settings.padOpacity = v;
      this.applyPadLayout();
    });

    // largar ficheiros em cima da página
    const dropHint = byId('drop-hint');
    let dragDepth = 0;
    window.addEventListener('dragenter', (ev) => {
      if (!ev.dataTransfer?.types.includes('Files')) return;
      dragDepth++;
      dropHint.hidden = false;
    });
    window.addEventListener('dragleave', () => {
      dragDepth = Math.max(0, dragDepth - 1);
      if (dragDepth === 0) dropHint.hidden = true;
    });
    window.addEventListener('dragover', (ev) => {
      if (ev.dataTransfer?.types.includes('Files')) ev.preventDefault();
    });
    window.addEventListener('drop', (ev) => {
      ev.preventDefault();
      dragDepth = 0;
      dropHint.hidden = true;
      const files = [...(ev.dataTransfer?.files ?? [])];
      const save = files.find((f) => f.name.toLowerCase().endsWith('.relevo'));
      if (save) void readFileBytes(save).then((b) => this.importSaveBytes(b));
      else if (files.length > 0) void this.addFiles(files);
    });

    // controlos
    const from = (source: 'keyboard' | 'gamepad') => ({
      down: (action: Action) => {
        this.emulator?.resumeAudio();
        if (isButton(action)) this.mixer.set(source, action, true);
        else this.act(action, true);
      },
      up: (action: Action) => {
        if (isButton(action)) this.mixer.set(source, action, false);
        else this.act(action, false);
      },
    });
    installKeyboard({
      ...from('keyboard'),
      binds: () => this.settings.keys,
      active: () => this.emulator?.hasGame ?? false,
    });
    const editing = () => this.padEditing;
    installTouchPad(byId('pad'), {
      press: (b: Button) => {
        this.emulator?.resumeAudio();
        this.mixer.set('touch', b, true);
      },
      release: (b: Button) => this.mixer.set('touch', b, false),
      editing,
    });
    this.syncFastButton = installHoldButton(byId('q-fast'), true, (v) => this.setFast(v), editing);
    this.syncRewindButton = installHoldButton(byId('q-rewind'), false, (v) => this.setRewinding(v), editing);
    installPadEditor(
      byId('pad'),
      (id, dx, dy) => {
        const side = orientation();
        this.settings.padLayout[side] = { ...this.settings.padLayout[side], [id]: [dx, dy] };
        saveSettings(this.settings);
      },
      editing,
    );
    this.gamepad = new GamepadInput({
      ...from('gamepad'),
      binds: () => this.settings.pad,
      orbit: (dx, dy) => (this.session?.voxelGame ? this.voxels?.orbit(dy * 1.2) : this.diorama?.orbit(dx * 0.03, dy * 0.02)),
    });
    this.menu.gamepad = this.gamepad;

    // rodar e aproximar a câmara
    let drag: { id: number; x: number; y: number } | null = null;
    this.stage.addEventListener('pointerdown', (ev) => {
      this.emulator?.resumeAudio();
      if (!this.showing3d || this.editor.isOpen || ev.button !== 0) return;
      drag = { id: ev.pointerId, x: ev.clientX, y: ev.clientY };
      this.stage.setPointerCapture(ev.pointerId);
    });
    this.stage.addEventListener('pointermove', (ev) => {
      if (!drag || ev.pointerId !== drag.id) return;
      if (this.session?.voxelGame) this.voxels?.orbit((ev.clientY - drag.y) * 0.25);
      else this.diorama?.orbit((ev.clientX - drag.x) * 0.006, (ev.clientY - drag.y) * 0.004);
      drag.x = ev.clientX;
      drag.y = ev.clientY;
    });
    const endDrag = (ev: PointerEvent) => {
      if (drag && ev.pointerId === drag.id) drag = null;
    };
    this.stage.addEventListener('pointerup', endDrag);
    this.stage.addEventListener('pointercancel', endDrag);
    this.stage.addEventListener('dblclick', () => {
      if (!this.showing3d || this.editor.isOpen) return;
      this.diorama?.resetCamera();
      this.voxels?.resetCamera();
    });
    this.stage.addEventListener(
      'wheel',
      (ev) => {
        if (!this.showing3d || this.editor.isOpen) return;
        ev.preventDefault();
        if (this.session?.voxelGame) this.voxels?.zoomBy(Math.exp(-ev.deltaY * 0.0012));
        else this.diorama?.zoom(Math.exp(ev.deltaY * 0.0012));
      },
      { passive: false },
    );
    document.addEventListener('fullscreenchange', () => this.layoutStage());

    // autosave: periódico e quando a página vai para segundo plano
    window.setInterval(() => {
      if (!document.hidden && !this.emulator?.paused) void this.autosave();
    }, AUTOSAVE_MS);
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) {
        void this.autosave();
        this.autoPause();
      } else {
        this.autoResume();
        if (this.root.dataset.screen === 'play') void this.keepAwake();
      }
    });
    window.addEventListener('pagehide', () => void this.autosave());
  }

  /** Ganchos para os testes automáticos (só com ?hooks=1 ou em desenvolvimento). */
  private installTestHooks(): void {
    const enabled = import.meta.env.DEV || new URLSearchParams(location.search).has('hooks');
    if (!enabled) return;
    const hooks = {
      app: this,
      version: APP_VERSION,
      language,
      ready: () => (this.webgl2 ? this.ensureEmulator().then(() => true) : Promise.resolve(false)),
      openRom: (bytes: ArrayLike<number>, resume?: boolean) => this.openRom(Uint8Array.from(bytes), { resume }),
      addFiles: (files: { name: string; bytes: ArrayLike<number> }[]) =>
        this.addFiles(files.map((f) => new File([Uint8Array.from(f.bytes)], f.name))),
      leave: () => this.leaveGame(),
      setCheats: (cheats: Cheat[]) => this.setCheats(cheats),
      importSav: (bytes: ArrayLike<number>) => this.importSavBytes(Uint8Array.from(bytes)),
      report: () => this.report(),
      layout: () => ({ immersive: this.root.dataset.immersive, stage: this.stage.getBoundingClientRect().toJSON() as DOMRect, game: this.screen2d.getBoundingClientRect().toJSON() as DOMRect }),
      exportSave: async () => Array.from((await this.exportSaveBytes()) ?? []),
      importSave: async (bytes: ArrayLike<number>, acceptMismatch?: boolean) =>
        this.importSaveBytes(Uint8Array.from(bytes), acceptMismatch === undefined ? undefined : async () => acceptMismatch),
      profileJson: () => this.session?.profile.toJSON() ?? null,
      webgl2: () => this.webgl2,
      has3d: () => this.has3d,
      voxels: () => ({ game: this.session?.voxelGame ?? null, field: this.field, summary: this.voxels?.summary ?? null, stats: this.voxels?.stats ?? null }),
      perf: () => ({ ...this.perf, autoQuality: this.autoQuality, ...(this.diorama?.stats ?? null) }),
      view3d: () => this.diorama?.view ?? null,
      setCamera: (camera: CameraChoice) => this.setCamera(camera),
      press: (b: Button) => this.mixer.set('script', b, true),
      release: (b: Button) => this.mixer.set('script', b, false),
      status: () => ({
        game: this.emulator?.hasGame ?? false,
        paused: this.emulator?.paused ?? false,
        view: this.settings.view,
        camera: this.settings.camera,
        showing3d: this.showing3d,
        recognized: this.analysis.recognized,
        reason: this.analysis.reason,
        roles: [...this.analysis.roles],
        coverage: this.analysis.coverage,
        uiSprites: this.analysis.uiSprites,
        frame: this.emulator?.frameCounter() ?? 0,
        serial: this.lastSerial,
        romSha256: this.session?.romSha256 ?? null,
        profileTiles: this.session?.profile.size ?? 0,
        fps: this.fps,
        mode: this.frame.regs.mode,
      }),
    };
    (window as unknown as { __relevo: typeof hooks }).__relevo = hooks;
  }

  /** Acesso para testes e para o editor. */
  get debug() {
    return { emulator: this.emulator, frame: this.frame, analysis: this.analysis, diorama: this.diorama, session: this.session };
  }
}
