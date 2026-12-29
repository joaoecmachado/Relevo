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
