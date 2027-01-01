/**
 * Saber se a app aberta é a que está publicada, e trocar de versão.
 *
 * A compilação escreve um `version.json` no site e põe a mesma marca na página
 * (ver vite.config.ts). Ao abrir, e sempre que se volta à app, compara-se uma
 * com a outra: o iPhone guarda a app em memória durante dias, e sem isto ninguém
 * sabe que está a ver a versão antiga. É um pedido GET ao próprio site, sem
 * nada do utilizador.
 */
export interface Published {
  version: string;
  build: string;
}
/** 'unknown' antes da primeira resposta; 'offline' se não a houve. */
export type UpdateState = 'unknown' | 'current' | 'offline' | Published;

/** Não vale a pena perguntar outra vez antes disto. */
const MIN_GAP_MS = 60_000;
const EVERY_MS = 30 * 60_000;
const KEY = 'relevo-updating';

export function judge(own: string, published: unknown): UpdateState {
  const p = published as Partial<Published> | null;
  if (typeof p?.version !== 'string' || typeof p.build !== 'string') return 'offline';
  return p.build === own ? 'current' : { version: p.version, build: p.build };
}

export class UpdateWatch {
  state: UpdateState = 'unknown';
  /** A marca desta página; 'dev' quando não vem de uma compilação. */
  readonly own = document.querySelector<HTMLMetaElement>('meta[name="relevo-build"]')?.content ?? 'dev';
  private askedAt = -Infinity;

  constructor(private readonly changed: (state: UpdateState) => void) {}

  start(): void {
    if (this.own === 'dev') return;
    void this.ask();
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) void this.ask();
    });
    window.addEventListener('online', () => void this.ask(true));
    window.setInterval(() => {
      if (!document.hidden) void this.ask();
    }, EVERY_MS);
  }

  async ask(now = false): Promise<UpdateState> {
    if (!now && performance.now() - this.askedAt < MIN_GAP_MS) return this.state;
    this.askedAt = performance.now();
    let state: UpdateState = 'offline';
    try {
      const response = await fetch('./version.json', { cache: 'no-store', signal: AbortSignal.timeout(8000) });
      if (response.ok) state = judge(this.own, await response.json());
    } catch {
      // sem rede: fica por saber
    }
    // perder a rede não faz esquecer que há uma versão nova
    if (state === 'offline') {
      this.askedAt = -Infinity;
      if (typeof this.state === 'object') return this.state;
    }
    this.state = state;
    this.changed(state);
    return state;
  }

  /**
   * Traz a versão nova para o dispositivo. Espera que o service worker tenha os
   * ficheiros todos, para não ficar meia app de cada versão. Lança um erro se
   * não houver rede; a app aberta continua como estava.
   */
  async install(): Promise<void> {
    const registration = await navigator.serviceWorker?.getRegistration();
    if (registration) {
      await registration.update();
      const worker = registration.installing ?? registration.waiting;
      if (worker) {
        await Promise.race([
          new Promise<void>((resolve, reject) => {
            const look = () => {
              if (worker.state === 'activated') resolve();
              else if (worker.state === 'redundant') reject(new Error('a instalação falhou'));
            };
            worker.addEventListener('statechange', look);
            look();
          }),
          new Promise<void>((_, reject) => setTimeout(() => reject(new Error('demorou demais')), 45_000)),
        ]);
      }
    }
  }

  reload(): void {
    sessionStorage.setItem(KEY, this.own);
    location.reload();
  }

  /** Depois de recarregar: 'done' se mudou de versão, 'same' se o site ainda entregou a antiga. */
  outcome(): 'done' | 'same' | null {
    const from = sessionStorage.getItem(KEY);
    if (!from) return null;
    sessionStorage.removeItem(KEY);
    return from === this.own ? 'same' : 'done';
  }
}
