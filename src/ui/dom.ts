/** Pequenos utilitários de DOM. */

export function byId<T extends HTMLElement = HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) throw new Error(`falta o elemento #${id}`);
  return el as T;
}

export function setPressed(el: HTMLElement, pressed: boolean): void {
  el.setAttribute('aria-pressed', pressed ? 'true' : 'false');
}

/** Descarrega bytes como ficheiro, sem passar por servidor nenhum. */
export function downloadBytes(bytes: Uint8Array | string, fileName: string, type: string): void {
  const blob = new Blob([bytes as BlobPart], { type });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

export async function readFileBytes(file: Blob): Promise<Uint8Array> {
  return new Uint8Array(await file.arrayBuffer());
}

/** Abre o seletor de ficheiros de um <input type=file> e devolve o escolhido. */
export function pickFile(input: HTMLInputElement): Promise<File | null> {
  return new Promise((resolve) => {
    input.value = '';
    const done = () => {
      input.removeEventListener('change', done);
      input.removeEventListener('cancel', cancel);
      resolve(input.files?.[0] ?? null);
    };
    const cancel = () => {
      input.removeEventListener('change', done);
      input.removeEventListener('cancel', cancel);
      resolve(null);
    };
    input.addEventListener('change', done);
    input.addEventListener('cancel', cancel);
    input.click();
  });
}

/** O mesmo que `pickFile`, para vários ficheiros. */
export function pickFiles(input: HTMLInputElement): Promise<File[]> {
  return pickFile(input).then((first) => (first ? [...(input.files ?? [])] : []));
}

/**
 * Entrega um ficheiro ao utilizador. No iPhone, uma app do ecrã principal não
 * tem descargas: usa-se a folha de partilha, que deixa guardar em Ficheiros.
 */
export async function saveFile(bytes: Uint8Array | string | Blob, name: string, type: string): Promise<void> {
  const file = new File([bytes as BlobPart], name, { type });
  const touch = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  if (touch && navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file] });
      return;
    } catch (error) {
      if ((error as DOMException).name === 'AbortError') return; // fechou a folha
    }
  }
  const url = URL.createObjectURL(file);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/** Nome de ficheiro seguro a partir de um título. */
export function fileStem(title: string): string {
  return title.replace(/[^\p{L}\p{N}._ -]+/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, 60) || 'jogo';
}
