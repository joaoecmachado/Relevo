/** Saber se a app aberta é a publicada: a comparação. O resto está em e2e/pages.spec.ts. */
import { describe, expect, it } from 'vitest';
import { judge } from '../src/pwa/update';

describe('versão publicada', () => {
  it('compara a marca, e não o número: uma correção sem número novo também conta', () => {
    expect(judge('aaa', { version: '1.0.0', build: 'aaa' })).toBe('current');
    expect(judge('aaa', { version: '1.0.0', build: 'bbb' })).toEqual({ version: '1.0.0', build: 'bbb' });
  });
  it('uma resposta estranha não é uma versão nova', () => {
    for (const odd of [null, {}, 'olá', { version: '1.0.0' }, { version: 1, build: 'b' }]) expect(judge('aaa', odd)).toBe('offline');
  });
});
