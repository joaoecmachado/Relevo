/** Avisos curtos, com uma ação opcional. */
import { byId } from './dom';

export interface ToastOptions {
  kind?: 'info' | 'error';
  action?: { label: string; run: () => void };
  /** Milissegundos até desaparecer; os erros ficam mais tempo. */
  duration?: number;
}

export function toast(message: string, options: ToastOptions = {}): void {
  const host = byId('toasts');
  const el = document.createElement('div');
  el.className = 'toast';
  el.dataset.kind = options.kind ?? 'info';
  const text = document.createElement('span');
  text.textContent = message;
  el.append(text);
  const remove = () => el.remove();
  if (options.action) {
    const { label, run } = options.action;
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = label;
    button.addEventListener('click', () => {
      remove();
      run();
    });
    el.append(button);
  }
  host.append(el);
  while (host.children.length > 3) host.firstElementChild?.remove();
  setTimeout(remove, options.duration ?? (options.kind === 'error' ? 9000 : options.action ? 8000 : 4000));
}
