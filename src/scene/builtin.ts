/**
 * Perfis que vêm com a app. Fazem parte do código: procurar um perfil nunca
 * gera um pedido de rede, por isso nem o hash da ROM sai do dispositivo.
 */
import demo from '../profiles/builtin/relevo-demo.json';
import { Profile } from './profile';

const BUILTIN: readonly unknown[] = [demo];

export function builtinProfile(romSha256: string): Profile | null {
  for (const json of BUILTIN) {
    if ((json as { rom?: { sha256?: string } }).rom?.sha256 === romSha256) {
      return Profile.fromJSON(json);
    }
  }
  return null;
}
