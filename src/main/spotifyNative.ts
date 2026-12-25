import { app, ipcMain } from 'electron';
import { ChildProcess } from 'child_process';
import fs from 'fs';
import path from 'path';
import readline from 'readline';
import { resetPlaybackAuth } from './spotifyPlaybackAuth';
import { getDb, updateSettings } from './db';
import { spawnWithParentDeathSig } from './processCleanup';

let child: ChildProcess | null = null;
let requestId = 0;
let cooldownUntil = 0;
let lastError = '';
let connected = false;
let warmedUp = false;
let bridgeRevision = 0;
const NATIVE_URL_CACHE_TTL_MS = 4 * 60 * 1000;
const NATIVE_ERROR_CACHE_TTL_MS = 60 * 1000;
const nativeUrlCache = new Map<string, { url: string; expiresAt: number }>();
const nativeTrackErrorCache = new Map<string, { code: string; expiresAt: number }>();
type SpotifyCredentials = { token: string };
type BridgeResponse = { protocol: number; ok: boolean; code?: string; url?: string; codec?: string; bitrate?: number };
let nativeQueue: Promise<void> = Promise.resolve();
const pending = new Map<number, { signal?: AbortSignal; resolve: (value: BridgeResponse | null) => void; timer: ReturnType<typeof setTimeout> }>();
const executable = process.platform === 'win32' ? 'archivetune-spotify.exe' : 'archivetune-spotify';
const candidates = () => [
  ...(process.resourcesPath ? [path.join(process.resourcesPath, 'spotify-native', executable)] : []),
  path.join(__dirname, '../../native/.spotify-resources', executable),
];
export function isNativeSpotifyBundled(): boolean {
  return candidates().some(candidate => fs.existsSync(candidate));
}

const errors: Record<string, string> = {
  SignIn: 'Select Verify and Enable to authorize Spotify playback.',
  SessionRejected: 'Spotify rejected the playback grant. Select Verify and Enable to authorize playback again.',
  TokenUnavailable: 'Could not obtain a Spotify audio token. Try again later.',
  TrackUnavailable: 'Spotify could not open this recording.',
  VorbisUnavailable: 'Spotify has no 320 kbps Vorbis stream for this recording.',
  AudioKeyDenied: 'Spotify denied audio access. This account or recording may be ineligible for native playback.',
  Timeout: 'The Spotify audio request timed out.',
};

export function shutdownNativeSpotify(): void {
  ++bridgeRevision;
  const current = child;
  child = null;
  connected = false;
  warmedUp = false;
  nativeUrlCache.clear();
  nativeTrackErrorCache.clear();
  current?.kill('SIGKILL');
  for (const request of pending.values()) {
    clearTimeout(request.timer);
    request.resolve(null);
  }
  pending.clear();
}

function start(): ChildProcess | null {
  if (child && !child.killed) return child;
  const binary = candidates().find(candidate => fs.existsSync(candidate));
  if (!binary) {
    lastError = 'The Rust Spotify audio engine is missing from this build.';
    return null;
  }
  const proc = spawnWithParentDeathSig(binary, [], {
    stdio: ['pipe', 'pipe', 'ignore'],
    windowsHide: true,
    detached: false,
  });
  child = proc;
  const ended = () => {
    if (child !== proc) return;
    lastError = 'The Spotify audio engine stopped.';
    cooldownUntil = Date.now() + 10000;
    shutdownNativeSpotify();
  };
  proc.stdin?.on('error', ended);
  readline.createInterface({ input: proc.stdout! }).on('line', line => {
    if (child !== proc) return;
    try {
      const result = JSON.parse(line);
      const request = pending.get(result.requestId);
      if (result.protocol !== 1 || typeof result.ok !== 'boolean' || !request) return;
      pending.delete(result.requestId);
      clearTimeout(request.timer);
      // Drain the serialized request, but ignore status from superseded playback.
      if (request.signal?.aborted) {
        request.resolve(null);
        return;
      }
      if (result.ok) {
        lastError = '';
      } else {
        lastError = errors[result.code] || 'Spotify could not open this audio stream.';
        if (result.code === 'SessionRejected') {
          connected = false;
          cooldownUntil = Date.now() + 10000;
        }
      }
      request.resolve(result);
    } catch { /* Discard malformed protocol output. */ }
  });
  proc.on('error', ended);
  proc.on('exit', ended);
  return proc;
}

export function resetNativeSpotifyAccount(): void {
  resetPlaybackAuth();
  shutdownNativeSpotify();
  cooldownUntil = 0;
  lastError = getDb().settings.nativeSpotifyEnabled ? errors.SignIn : '';
}

export function playbackAuthorizationMissing(): void {
  connected = false;
  warmedUp = false;
  lastError = errors.SignIn;
}

export function nativeSpotifyNeedsLogin(): boolean {
  return lastError === errors.SessionRejected || lastError === errors.SignIn;
}

export function isNativeSpotifyConnected(): boolean {
  return connected;
}

export function getNativeSpotifyLastError(): string {
  return lastError;
}

export function spotifyTrackId(value?: string): string | undefined {
  return value?.trim().match(
    /^(?:spotify:(?:track:|\/\/(?:track\/)?)?|https:\/\/open\.spotify\.com\/(?:intl-[a-z-]+\/)?track\/)?([A-Za-z0-9]{22})(?:[?#][^\s]*)?$/,
  )?.[1];
}

function requestNative(
  payload: { uri: string } | { warmup: true },
  credentials: SpotifyCredentials,
  options: { manual?: boolean; signal?: AbortSignal } = {},
): Promise<BridgeResponse | null> {
  if (options.signal?.aborted) return Promise.resolve(null);
  const revision = bridgeRevision;
  const execute = async () => {
    if (revision !== bridgeRevision || options.signal?.aborted) return null;
    if (!options.manual && Date.now() < cooldownUntil) return null;
    const proc = start();
    if (!proc?.stdin) return null;
    const number = ++requestId;
    return new Promise<BridgeResponse | null>((resolve) => {
      const timer = setTimeout(() => {
        lastError = errors.Timeout;
        cooldownUntil = Date.now() + 10000;
        shutdownNativeSpotify();
      }, 4500);
      pending.set(number, { resolve, timer, signal: options.signal });
      proc.stdin!.write(JSON.stringify({ ...payload, requestId: number, token: credentials.token }) + '\n', (error) => {
        if (error && child === proc) shutdownNativeSpotify();
      });
    });
  };
  const queued = nativeQueue.then(execute, execute);
  nativeQueue = queued.then(() => {}, () => {});
  if (!options.signal) return queued;
  return new Promise<BridgeResponse | null>((resolve) => {
    let settled = false;
    const onAbort = () => {
      if (settled) return;
      settled = true;
      resolve(null);
    };
    if (options.signal!.aborted) {
      onAbort();
      return;
    }
    options.signal!.addEventListener('abort', onAbort, { once: true });
    queued.then(
      (res) => {
        if (settled) return;
        settled = true;
        options.signal!.removeEventListener('abort', onAbort);
        resolve(res);
      },
      () => {
        if (settled) return;
        settled = true;
        options.signal!.removeEventListener('abort', onAbort);
        resolve(null);
      }
    );
  });
}

export async function resolveNativeSpotify(
  id: string,
  credentials: SpotifyCredentials | null,
  manual = false,
  signal?: AbortSignal,
): Promise<{ url: string; codec: 'vorbis'; qualityLabel: string; lossless: false; actualSource: 'spotify' } | null> {
  const clean = spotifyTrackId(id);
  if (!clean || !credentials) return null;
  if (!credentials.token) return null;
  const now = Date.now();
  if (!manual) {
    const cachedErr = nativeTrackErrorCache.get(clean);
    if (cachedErr && cachedErr.expiresAt > now) {
      lastError = errors[cachedErr.code] || lastError;
      return null;
    }
    const cachedUrl = nativeUrlCache.get(clean);
    if (cachedUrl && cachedUrl.expiresAt > now) {
      connected = true;
      return { url: cachedUrl.url, codec: 'vorbis', qualityLabel: 'Spotify Vorbis 320 kbps', lossless: false, actualSource: 'spotify' };
    }
  } else {
    nativeTrackErrorCache.delete(clean);
  }
  const revision = bridgeRevision;
  const result = await requestNative({ uri: `spotify:track:${clean}` }, credentials, { manual, signal });
  if (revision !== bridgeRevision || signal?.aborted) return null;
  if (!result?.ok) {
    if (result?.code === 'TrackUnavailable' || result?.code === 'VorbisUnavailable' || result?.code === 'AudioKeyDenied') {
      if (nativeTrackErrorCache.size >= 64) nativeTrackErrorCache.delete(nativeTrackErrorCache.keys().next().value!);
      nativeTrackErrorCache.set(clean, { code: result.code, expiresAt: Date.now() + NATIVE_ERROR_CACHE_TTL_MS });
    }
    return null;
  }
  if (result.codec !== 'vorbis' || result.bitrate !== 320 ||
      !result.url || !/^http:\/\/127\.0\.0\.1:\d{1,5}\/[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(result.url)) {
    lastError = 'The Spotify audio engine returned an invalid Vorbis stream.';
    return null;
  }
  connected = true;
  warmedUp = true;
  nativeTrackErrorCache.delete(clean);
  if (nativeUrlCache.size >= 64) nativeUrlCache.delete(nativeUrlCache.keys().next().value!);
  nativeUrlCache.set(clean, { url: result.url, expiresAt: Date.now() + NATIVE_URL_CACHE_TTL_MS });
  return { url: result.url, codec: 'vorbis', qualityLabel: 'Spotify Vorbis 320 kbps', lossless: false, actualSource: 'spotify' };
}

export function setupNativeSpotifyIPC(credentials: (interactive?: boolean) => Promise<SpotifyCredentials | null>): void {
  if (isNativeSpotifyBundled() && getDb().settings.nativeSpotifyEnabled && getDb().settings.enabledSources.spotify !== false) {
    const revision = bridgeRevision;
    void credentials().then(async auth => {
      if (revision !== bridgeRevision || !getDb().settings.nativeSpotifyEnabled) return;
      if (!auth) {
        lastError = errors.SignIn;
        return;
      }
      // A warmup checks Login5. Only opening a verified track sets connected.
      const res = await requestNative({ warmup: true }, auth);
      if (res?.ok && revision === bridgeRevision) warmedUp = true;
    }).catch(() => {});
  }
  ipcMain.handle('spotify:nativeStatus', () => ({
    enabled: getDb().settings.nativeSpotifyEnabled ?? false,
    connected,
    warmedUp,
    needsLogin: nativeSpotifyNeedsLogin(),
    lastError,
    bundled: isNativeSpotifyBundled(),
  }));
  ipcMain.handle('spotify:nativeConnect', async () => {
    cooldownUntil = 0;
    shutdownNativeSpotify();
    const revision = bridgeRevision;
    if (!isNativeSpotifyBundled()) return { ok: false, error: 'The Rust Spotify audio engine is missing from this build.' };
    const track = getDb().likedSongs.find((t) => /^spotify:(track:)?[A-Za-z0-9]{22}$/.test(t.id));
    const auth = await credentials(true);
    if (revision !== bridgeRevision) return { ok: false, error: 'Spotify verification was cancelled.' };
    if (!auth) {
      lastError = errors.SignIn;
      return { ok: false, error: 'Playback authorization was cancelled or failed. Connect Spotify, then approve playback in the Spotify window.' };
    }
    const reference = 'spotify:track:35SRuRfp5BvD1yArmXKNHO';
    let result = await resolveNativeSpotify(track?.id || reference, auth, true);
    if (!result && track && revision === bridgeRevision &&
        (lastError === errors.TrackUnavailable || lastError === errors.VorbisUnavailable)) {
      result = await resolveNativeSpotify(reference, auth, true);
    }
    if (result) {
      updateSettings({ nativeSpotifyEnabled: true });
      connected = true;
      lastError = '';
      return { ok: true };
    }
    return { ok: false, error: lastError || 'Spotify did not provide a native audio stream' };
  });
  ipcMain.handle('spotify:nativeDisable', () => {
    updateSettings({ nativeSpotifyEnabled: false });
    resetNativeSpotifyAccount();
    return { ok: true };
  });
  app.on('before-quit', () => { resetPlaybackAuth(); shutdownNativeSpotify(); });
}
