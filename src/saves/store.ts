/**
 * Armazenamento local (IndexedDB): autosave por ROM, perfis e definições.
 * Tudo fica neste dispositivo. As chaves são o SHA-256 da ROM; a ROM em si
 * nunca é guardada.
 */

const DB_NAME = 'relevo';
const DB_VERSION = 1;
const STORES = ['autosave', 'profiles', 'settings'] as const;
type StoreName = (typeof STORES)[number];

export interface AutosaveRecord {
  romSha256: string;
  savedAt: number;
  frame: number;
  state: Uint8Array | null;
  cart: Uint8Array | null;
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
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('IndexedDB indisponível'));
    request.onblocked = () => reject(new Error('IndexedDB bloqueada por outro separador'));
  });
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
  /** Apaga tudo o que o Relevo guardou neste dispositivo. */
  async clearAll(): Promise<void> {
    for (const name of STORES) await run(name, 'readwrite', (s) => s.clear());
  },
};
