import { safeStorage } from 'electron';
import { getDb, updateSettings } from '../db';
import { isMusicSource, type MusicSource, type MusicStatus } from '../../shared/musicSources';

const session = new Map<MusicSource, string>();
export let accountRevision = 0;

function canPersist() {
  return Boolean(safeStorage?.isEncryptionAvailable()) &&
    (process.platform !== 'linux' || safeStorage.getSelectedStorageBackend() !== 'basic_text');
}

export function credential(source: MusicSource): string {
  const saved = getDb().settings.musicCredentials?.[source];
  if (session.has(source)) return session.get(source)!;
  if (!saved || !canPersist()) return '';
  try {
    const value = safeStorage.decryptString(Buffer.from(saved, 'base64'));
    session.set(source, value);
    return value;
  } catch {
    return '';
  }
}

export function storefront() {
  const code = getDb().settings.appleStorefront;
  return code && /^[a-z]{2}$/i.test(code) ? code.toLowerCase() : 'us';
}

export function musicStatus(): MusicStatus {
  return {
    storefront: storefront(), persistent: canPersist(),
    configured: {
      apple: !!credential('apple'), yandex: !!credential('yandex'),
      vk: !!credential('vk'), zvuk: !!credential('zvuk'),
    },
  };
}

export function configureMusic(id: string, token?: string, country?: string) {
  if (!isMusicSource(id) || (country !== undefined && (id !== 'apple' || !/^[a-z]{2}$/i.test(country)))) {
    throw new Error('Invalid music source settings');
  }
  const musicCredentials = { ...getDb().settings.musicCredentials };
  if (token !== undefined) {
    if (typeof token !== 'string' || token.length > 16384 || /[\r\n]/.test(token)) throw new Error('Invalid token');
    const value = token.trim();
    if (value && canPersist()) musicCredentials[id] = safeStorage.encryptString(value).toString('base64');
    else delete musicCredentials[id];
    session.set(id, value);
  }
  updateSettings({ musicCredentials, ...(country && { appleStorefront: country.toLowerCase() }) });
  accountRevision++;
  return musicStatus();
}
