import { BrowserWindow, safeStorage, session } from 'electron';
import { createHash, randomBytes } from 'node:crypto';

// Keep in sync with librespot-core's desktop SessionConfig and get_creds example.
const clientId = '65b708073fc0480ea92a077233ca87bd';
const redirect = 'http://127.0.0.1:8898/login';
const nonce = () => randomBytes(32).toString('base64url');

export function playbackCode(url: string, state: string): string | null {
  const callback = new URL(url);
  if (callback.origin + callback.pathname !== redirect || callback.username || callback.password ||
      callback.searchParams.has('error') || callback.searchParams.get('state') !== state) return null;
  return callback.searchParams.get('code');
}

async function authorize(cookie: string | undefined, signal: AbortSignal) {
  const state = nonce();
  const verifier = nonce();
  const params = new URLSearchParams({
    client_id: clientId, response_type: 'code', redirect_uri: redirect, scope: 'streaming',
    state, code_challenge_method: 'S256',
    code_challenge: createHash('sha256').update(verifier).digest('base64url'),
  });
  // An ephemeral partition keeps callback interception separate from WebPlayer refresh.
  const isolated = session.fromPartition('spotify-playback-' + nonce(), { cache: false });
  if (cookie) await isolated.cookies.set({
    url: 'https://accounts.spotify.com', name: 'sp_dc', value: cookie,
    domain: '.spotify.com', path: '/', secure: true, httpOnly: true, sameSite: 'no_restriction',
  });
  if (signal.aborted) return null;
  const win = new BrowserWindow({
    title: 'Authorize Spotify playback', width: 540, height: 760,
    autoHideMenuBar: true,
    webPreferences: { session: isolated, nodeIntegration: false, contextIsolation: true, sandbox: true },
  });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  const code = await new Promise<string | null>(resolve => {
    const cancel = () => resolve(null);
    const timer = setTimeout(cancel, 180000);
    signal.addEventListener('abort', cancel);
    win.once('closed', () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', cancel);
      isolated.webRequest.onBeforeRequest(null);
      void isolated.clearStorageData().catch(() => {});
      cancel();
    });
    const onNavigation = (event: Electron.Event, url: string) => {
      if (!url.startsWith('http://127.0.0.1:')) return;
      event.preventDefault();
      resolve(playbackCode(url, state));
    };
    win.webContents.on('will-redirect', onNavigation);
    win.webContents.on('will-navigate', onNavigation);
    // Cancel before Chromium sends a code to any process listening on loopback.
    isolated.webRequest.onBeforeRequest({ urls: ['http://127.0.0.1/*'] }, (details, callback) => {
      callback({ cancel: true });
      if (details.resourceType === 'mainFrame') resolve(playbackCode(details.url, state));
    });
    void win.loadURL('https://accounts.spotify.com/authorize?' + params).catch(cancel);
  });
  if (!win.isDestroyed()) win.destroy();
  return code ? { grant_type: 'authorization_code', redirect_uri: redirect, code, code_verifier: verifier } : null;
}

type Grant = { token: string; expires: number; refresh?: string };
let active: Grant | undefined;
let pending: Promise<Grant | null> | undefined;
let controller = new AbortController();

export function resetPlaybackAuth() {
  controller.abort();
  controller = new AbortController();
  pending = undefined;
  active = undefined;
}

function secureStorage() {
  return safeStorage.isEncryptionAvailable() &&
    (process.platform !== 'linux' || !['unknown', 'basic_text'].includes(safeStorage.getSelectedStorageBackend()));
}

export async function playbackGrant(
  interactive: boolean, cookie: string | undefined, encrypted: string | undefined,
  remember: (value?: string) => void,
): Promise<Grant | null> {
  if (interactive) resetPlaybackAuth();
  else if (active && active.expires > Date.now() + 60000) return active;
  if (pending) return pending;
  const { signal } = controller;
  const obtain = async () => {
    let refresh = active?.refresh;
    if (!interactive && !refresh && encrypted && secureStorage()) {
      refresh = safeStorage.decryptString(Buffer.from(encrypted, 'base64'));
    }
    const fields = interactive ? await authorize(cookie, signal)
      : refresh ? { grant_type: 'refresh_token', refresh_token: refresh } : null;
    if (!fields || signal.aborted) return null;
    const response = await fetch('https://accounts.spotify.com/api/token', {
      method: 'POST', redirect: 'error',
      body: new URLSearchParams({ client_id: clientId, ...fields }),
      signal: AbortSignal.any([signal, AbortSignal.timeout(12000)]),
    });
    const data = await response.json();
    if (signal.aborted) return null;
    if (!response.ok || typeof data.access_token !== 'string' || !data.access_token ||
        !Number.isFinite(data.expires_in) || data.expires_in <= 0 ||
        (data.scope !== undefined && !String(data.scope).split(' ').includes('streaming'))) {
      if (data.error === 'invalid_grant') {
        active = undefined;
        remember();
      }
      return null;
    }
    if (typeof data.refresh_token === 'string') refresh = data.refresh_token;
    active = { token: data.access_token, expires: Date.now() + data.expires_in * 1000, refresh };
    if (interactive || data.refresh_token) {
      let sealed: string | undefined;
      try {
        if (refresh && secureStorage()) sealed = safeStorage.encryptString(refresh).toString('base64');
      } catch { /* Memory only without a working OS keyring. */ }
      remember(sealed);
    }
    return active;
  };
  pending = obtain().catch(() => null).finally(() => {
    if (!signal.aborted) pending = undefined;
  });
  return pending;
}
