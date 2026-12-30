/**
 * Armazenamento local (IndexedDB): biblioteca de jogos, autosave, estados
 * guardados, batotas, perfis e definições. Tudo fica neste dispositivo e nada
 * daqui é enviado. As chaves são o SHA-256 da ROM.
 */

const DB_NAME = 'relevo';
const DB_VERSION = 2;
const STORES = ['autosave', 'profiles', 'settings', 'games', 'roms', 'slots', 'cheats'] as const;
type StoreName = (typeof STORES)[number];

export interface AutosaveRecord {
  romSha256: string;
  savedAt: number;
  frame: number;
  state: Uint8Array | null;
  cart: Uint8Array | null;
}

/** Ficha de um jogo da biblioteca; a ROM está à parte, para a lista abrir depressa. */
export interface GameRecord {
  sha256: string;
  title: string;
  /** Código de 4 letras do cabeçalho e revisão. */
  code: string;
  revision: number;
  size: number;
  addedAt: number;
  playedAt: number;
  /** Tempo de jogo acumulado, em segundos. */
  seconds: number;
  /** Última imagem do jogo (JPEG ou PNG), só neste dispositivo. */
  thumb: Blob | null;
  /** Nome do patch aplicado, se este jogo nasceu de outro. */
  patch?: string;
}

export const SLOT_COUNT = 6;

export interface SlotRecord {
  romSha256: string;
  slot: number;
  savedAt: number;
  state: Uint8Array;
  thumb: Blob | null;
}

export interface Cheat {
  id: string;
  name: string;
  code: string;
  enabled: boolean;
}

let dbPromise: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
  dbPromise ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      for (const name of STORES) {
        if (!db.objectStoreNames.contains(name)) db.createObjectStore(name);
      }
    };
    request.onsuccess = () => {
      const db = request.result;
      // outro separador com uma versão mais nova: larga a base de dados em vez de a bloquear
      db.onversionchange = () => {
        db.close();
        dbPromise = null;
      };
      resolve(db);
    };
    request.onerror = () => reject(request.error ?? new Error('IndexedDB indisponível'));
    request.onblocked = () => reject(new Error('IndexedDB bloqueada por outro separador'));
  });
  dbPromise.catch(() => (dbPromise = null));
  return dbPromise;
}

function run<T>(store: StoreName, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return openDb().then(
    (db) =>
      new Promise<T>((resolve, reject) => {
        const tx = db.transaction(store, mode);
        const request = fn(tx.objectStore(store));
        let result: T;
        request.onsuccess = () => {
          result = request.result;
        };
        tx.oncomplete = () => resolve(result);
        tx.onerror = () => reject(tx.error ?? request.error ?? new Error('falha na transação'));
        tx.onabort = () => reject(tx.error ?? new Error('transação abortada'));
      }),
  );
}

const slotKey = (sha: string, slot: number) => `${sha}:${slot}`;

export const store = {
  getAutosave(romSha256: string): Promise<AutosaveRecord | undefined> {
    return run<AutosaveRecord | undefined>('autosave', 'readonly', (s) => s.get(romSha256));
  },
  putAutosave(record: AutosaveRecord): Promise<IDBValidKey> {
    return run('autosave', 'readwrite', (s) => s.put(record, record.romSha256));
  },
  deleteAutosave(romSha256: string): Promise<undefined> {
    return run('autosave', 'readwrite', (s) => s.delete(romSha256));
  },
  getProfile(romSha256: string): Promise<unknown> {
    return run<unknown>('profiles', 'readonly', (s) => s.get(romSha256));
  },
  putProfile(romSha256: string, profile: unknown): Promise<IDBValidKey> {
    return run('profiles', 'readwrite', (s) => s.put(profile, romSha256));
  },
  deleteProfile(romSha256: string): Promise<undefined> {
    return run('profiles', 'readwrite', (s) => s.delete(romSha256));
  },
  getSetting<T>(key: string): Promise<T | undefined> {
    return run<T | undefined>('settings', 'readonly', (s) => s.get(key));
  },
  putSetting(key: string, value: unknown): Promise<IDBValidKey> {
    return run('settings', 'readwrite', (s) => s.put(value, key));
  },

  listGames(): Promise<GameRecord[]> {
    return run<GameRecord[]>('games', 'readonly', (s) => s.getAll());
  },
  getGame(sha: string): Promise<GameRecord | undefined> {
    return run<GameRecord | undefined>('games', 'readonly', (s) => s.get(sha));
  },
  putGame(game: GameRecord): Promise<IDBValidKey> {
    return run('games', 'readwrite', (s) => s.put(game, game.sha256));
  },
  getRom(sha: string): Promise<Uint8Array | undefined> {
    return run<Uint8Array | undefined>('roms', 'readonly', (s) => s.get(sha));
  },
  putRom(sha: string, rom: Uint8Array): Promise<IDBValidKey> {
    return run('roms', 'readwrite', (s) => s.put(rom, sha));
  },
  /** Tira o jogo da biblioteca; com `everything`, também o que se jogou dele. */
  async deleteGame(sha: string, everything: boolean): Promise<void> {
    await run('roms', 'readwrite', (s) => s.delete(sha));
    await run('games', 'readwrite', (s) => s.delete(sha));
    if (!everything) return;
    await run('autosave', 'readwrite', (s) => s.delete(sha));
    await run('cheats', 'readwrite', (s) => s.delete(sha));
    for (let i = 0; i < SLOT_COUNT; i++) await run('slots', 'readwrite', (s) => s.delete(slotKey(sha, i)));
  },

  async getSlots(sha: string): Promise<(SlotRecord | undefined)[]> {
    const out: (SlotRecord | undefined)[] = [];
    for (let i = 0; i < SLOT_COUNT; i++) out.push(await run<SlotRecord | undefined>('slots', 'readonly', (s) => s.get(slotKey(sha, i))));
    return out;
  },
  putSlot(record: SlotRecord): Promise<IDBValidKey> {
    return run('slots', 'readwrite', (s) => s.put(record, slotKey(record.romSha256, record.slot)));
  },
  deleteSlot(sha: string, slot: number): Promise<undefined> {
    return run('slots', 'readwrite', (s) => s.delete(slotKey(sha, slot)));
  },

  async getCheats(sha: string): Promise<Cheat[]> {
    return (await run<Cheat[] | undefined>('cheats', 'readonly', (s) => s.get(sha))) ?? [];
  },
  putCheats(sha: string, cheats: Cheat[]): Promise<IDBValidKey> {
    return run('cheats', 'readwrite', (s) => s.put(cheats, sha));
  },

  /** Apaga tudo o que o Relevo guardou neste dispositivo. */
  async clearAll(): Promise<void> {
    for (const name of STORES) await run(name, 'readwrite', (s) => s.clear());
  },
};

/** Pede ao browser para não apagar estes dados quando precisar de espaço. */
export async function askToPersist(): Promise<boolean> {
  try {
    if (await navigator.storage?.persisted?.()) return true;
    return (await navigator.storage?.persist?.()) ?? false;
  } catch {
    return false;
  }
}
