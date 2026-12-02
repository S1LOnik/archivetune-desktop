const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { once } = require('node:events');
const { setTimeout: delay } = require('node:timers/promises');
const { app, BrowserWindow, ipcMain, session, shell } = require('electron');

app.setPath('userData', process.env.E2E_PROFILE);
const sampleRate = 16000;
function audio(seconds) {
  const size = seconds * sampleRate * 2;
  const wave = Buffer.alloc(44 + size);
  wave.write('RIFF', 0);
  wave.writeUInt32LE(36 + size, 4);
  wave.write('WAVEfmt ', 8);
  wave.writeUInt32LE(16, 16);
  wave.writeUInt16LE(1, 20);
  wave.writeUInt16LE(1, 22);
  wave.writeUInt32LE(sampleRate, 24);
  wave.writeUInt32LE(sampleRate * 2, 28);
  wave.writeUInt16LE(2, 32);
  wave.writeUInt16LE(16, 34);
  wave.write('data', 36);
  wave.writeUInt32LE(size, 40);
  for (let frame = 0; frame < size / 2; frame++) {
    wave.writeInt16LE(Math.round(1000 * Math.sin(frame * 2 * Math.PI * 220 / sampleRate)), 44 + frame * 2);
  }
  return wave;
}

const artwork = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
const local = ['First fixture', 'Second fixture', 'Third fixture'].map((title, index) => {
  const file = path.join(process.env.E2E_TMP, `${title} Café # 100%.wav`);
  fs.writeFileSync(file, audio(8));
  return {
    path: file, title, artist: 'Fixture artist', duration: 8,
    thumbnail: index === 0 ? 'data:image/png;base64,invalid' : artwork,
  };
});
const stream = audio(10);
let dropped = false;
let fullRequests = 0;
const server = http.createServer((request, response) => {
  if (request.url === '/drop') {
    if (dropped) {
      response.writeHead(416).end();
      return;
    }
    dropped = true;
    response.writeHead(200, {
      'Content-Length': stream.length,
      'Content-Type': 'audio/wav',
      'Accept-Ranges': 'bytes',
    });
    response.write(stream.subarray(0, 3 * sampleRate * 2 + 44));
    setTimeout(() => response.destroy(), 100);
    return;
  }
  fullRequests++;
  const offset = Number(request.headers.range?.match(/^bytes=(\d+)-/)?.[1] ?? 0);
  response.writeHead(offset ? 206 : 200, {
    'Content-Length': stream.length - offset,
    'Content-Type': 'audio/wav',
    'Accept-Ranges': 'bytes',
    ...(offset ? { 'Content-Range': `bytes ${offset}-${stream.length - 1}/${stream.length}` } : {}),
  }).end(stream.subarray(offset));
});

async function until(description, check, timeout = 10000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (await check()) return;
    await delay(50);
  }
  throw new Error(`Timed out waiting for ${description}`);
}

async function beforeTimeout(description, promise, timeout = 10000) {
  let timer;
  try {
    return await Promise.race([promise, new Promise((_resolve, reject) => {
      timer = setTimeout(() => reject(new Error(`Timed out waiting for ${description}`)), timeout);
    })]);
  } finally {
    clearTimeout(timer);
  }
}

require('../../dist/main/index');
let releaseFirstLyrics;

async function run() {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  process.env.E2E_STREAM_BASE = `http://127.0.0.1:${server.address().port}`;
  await app.whenReady();
  session.defaultSession.webRequest.onBeforeRequest({ urls: ['https://*/*'] }, (_details, callback) => callback({ cancel: true }));

  function mock(channel, handler) {
    ipcMain.removeHandler(channel);
    ipcMain.handle(channel, handler);
  }
  mock('dialog:openDirectory', () => process.env.E2E_TMP);
  mock('library:scan', () => local);
  mock('lyrics:get', async (_event, title) => {
    if (title === local[0].title) await new Promise((resolve) => { releaseFirstLyrics = resolve; });
    return { synced: [{ time: 0, text: `Lyrics for ${title}` }], plain: '', source: 'Test' };
  });
  mock('ytmusic:search', () => [{ id: 'fixture-network', title: 'Network fixture', artist: 'Fixture artist', duration: 10 }]);
  mock('scrobble:updateNowPlaying', () => ({ ok: true }));
  mock('scrobble:scrobble', () => ({ ok: true }));

  const win = BrowserWindow.getAllWindows()[0];
  const evaluate = (func, ...args) => win.webContents.executeJavaScript(`(${func})(...${JSON.stringify(args)})`);
  const button = (label) => evaluate((label) => Boolean(document.querySelector(`button[aria-label="${label}"]:not(:disabled)`)), label);
  const click = (label) => evaluate((label) => {
    const element = document.querySelector(`button[aria-label="${label}"]`) ||
      [...document.querySelectorAll('button')].find((item) => item.textContent.trim() === label);
    if (!element || element.disabled) throw new Error(`Missing button ${label}`);
    element.click();
  }, label);
  const playRow = (title) => evaluate((title) => {
    const label = [...document.querySelectorAll('main p')].find((item) => item.textContent === title);
    if (!label) throw new Error(`Missing track ${title}`);
    label.closest('.group').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
  }, title);
  const hasText = (text) => evaluate((text) => document.body.textContent.includes(text), text);
  const selected = (title) => evaluate((title) =>
    document.querySelector('[aria-label="Open now playing"]')?.textContent.includes(title) ?? false, title);
  const seek = async (value) => {
    await until('seek slider is enabled', () => evaluate(() =>
      Boolean(document.querySelector('input[aria-label="Seek"]:not(:disabled)'))));
    const point = await evaluate((target) => {
      const range = document.querySelector('input[aria-label="Seek"]');
      const bounds = range.getBoundingClientRect();
      return {
        x: Math.round(bounds.left + bounds.width * (target / Number(range.max))),
        y: Math.round(bounds.top + bounds.height / 2),
      };
    }, value);
    win.webContents.sendInputEvent({ type: 'mouseDown', button: 'left', clickCount: 1, ...point });
    win.webContents.sendInputEvent({ type: 'mouseUp', button: 'left', clickCount: 1, ...point });
  };
  const position = () => evaluate(() => Number(document.querySelector('input[aria-label="Seek"]').value));
  const monitor = () => evaluate(() => {
    window.testProgress = [];
    window.testEnds = [];
    window.electronAPI.player.onProgress((status) => window.testProgress.push(status));
    window.electronAPI.player.onEnded((event) => window.testEnds.push(event));
  });

  await until('library button', () => hasText('Library'));
  await click('Library');
  await click('Choose Music Folder');
  await until('library fixtures', () => hasText(local[0].title));
  await monitor();
  await playRow(local[0].title);
  await until('real mpv playback', () => button('Pause'));
  await until('broken artwork fallback', () => evaluate(() => {
    const mini = document.querySelector('[aria-label="Open now playing"]');
    return !mini.querySelector('img') && mini.textContent.includes('♪');
  }));
  await click('Pause');
  await until('paused player', () => button('Play'));
  await seek(5);
  await until('acknowledged paused seek', async () => Math.abs(await position() - 5) <= 0.6);
  assert.equal(await button('Play'), true);
  console.log('PASS local paths, pause, exact seek and artwork fallback');

  await click('Play');
  await until('native gapless promotion', async () => await selected(local[1].title) && await button('Pause'));
  assert.equal(await evaluate(() => window.testEnds.length), 1);
  assert.equal(await evaluate(() => Number.isInteger(window.testEnds[0].nextRequestId)), true);
  await evaluate(() => {
    document.querySelector('[aria-label="Previous track"]').click();
    document.querySelector('[aria-label="Next track"]').click();
    document.querySelector('[aria-label="Next track"]').click();
  });
  await until('last rapid selection wins', async () => await selected(local[2].title) && await button('Pause'));
  assert.equal(await evaluate(() => window.testEnds.length), 1);
  console.log('PASS native gapless transition and rapid skips');

  await playRow(local[0].title);
  await until('first track starts', () => button('Pause'));
  await click('Open now playing');
  await until('deferred lyrics lookup', () => Boolean(releaseFirstLyrics));
  await click('Next track');
  await until('new lyrics are visible', () => hasText('Lyrics for Second fixture'));
  releaseFirstLyrics();
  await delay(250);
  assert.equal(await hasText('Lyrics for First fixture'), false);
  assert.equal(await evaluate((src) => [...document.images].some((image) => image.src === src && image.naturalWidth === 1), artwork), true);
  const finishedReload = once(win.webContents, 'did-finish-load');
  win.reload();
  await finishedReload;
  await until('persisted current track reappears paused', async () => await selected(local[1].title) && await button('Play'));
  assert.equal(await evaluate(() => JSON.parse(localStorage.getItem('archivetune.player.v1')).queue.length), 3);
  assert.equal(await evaluate((src) => document.querySelector('[aria-label="Open now playing"] img')?.src === src, artwork), true);
  await until('old mpv socket cleaned up after renderer reload', () =>
    !fs.readdirSync(process.env.E2E_TMP).some((name) => name.endsWith('.sock')));
  await click('Play');
  await until('restored track can be played', () => button('Pause'));
  win.hide();
  const prior = await position();
  await delay(750);
  win.show();
  assert.ok(await position() > prior);
  console.log('PASS stale lyrics, artwork and queue reload, mpv cleanup and hidden-window playback');

  await monitor();
  await click('Search');
  await evaluate(() => document.querySelector('main input').focus());
  await win.webContents.insertText('network');
  await evaluate(() => document.querySelector('main form').requestSubmit());
  await until('network fixture search result', () => hasText('Network fixture'));
  await playRow('Network fixture');
  await until('replacement stream requested', () => fullRequests > 0, 15000);
  await until('recovered stream is playing', async () => await button('Pause') && await position() > 3);
  assert.equal(dropped, true);
  assert.equal(await evaluate(() => window.testEnds.length), 0);
  assert.equal(await evaluate(() => window.testProgress.some(({ phase, position }) => phase === 'loading' && position > 0)), true);
  console.log('PASS dropped HTTP stream refresh and position recovery');

  const invalid = await evaluate(() => window.electronAPI.player.configure({ speed: 9 }));
  assert.equal(invalid.ok, false);
  const settings = await evaluate(() => window.electronAPI.player.configure({ volume: 0.37, speed: 1.25, normalization: true }));
  assert.equal(settings.ok, true, JSON.stringify(settings));
  const disabled = await evaluate(() => window.electronAPI.player.configure({ normalization: false }));
  assert.equal(disabled.ok, true, JSON.stringify(disabled));
  console.log('PASS native DSP settings and IPC validation');

  const auxiliaryPage = path.join(process.env.E2E_TMP, 'auxiliary.html');
  fs.writeFileSync(auxiliaryPage, '<!doctype html><title>Auxiliary window</title>');
  const auxiliary = new BrowserWindow({
    webPreferences: { preload: path.resolve(__dirname, '../../dist/main/preload.js') },
  });
  try {
    await beforeTimeout('auxiliary window to load', auxiliary.loadFile(auxiliaryPage));
    const config = await beforeTimeout('auxiliary IPC response',
      auxiliary.webContents.executeJavaScript('window.electronAPI.player.configure({ volume: 0 })'));
    assert.deepEqual(config, { ok: false, error: 'The player window is unavailable' });
  } finally {
    auxiliary.close();
  }
  const opened = [];
  shell.openExternal = async (url) => { opened.push(url); };
  await evaluate(() => {
    window.electronAPI.openExternal('file:///unused');
    window.electronAPI.openExternal('https://example.test/music');
  });
  await until('authorized link is forwarded', () => opened.length > 0);
  assert.deepEqual(opened, ['https://example.test/music']);
  const crashed = once(win.webContents, 'render-process-gone');
  const rendererPid = win.webContents.getOSProcessId();
  assert.ok(rendererPid > 0 && rendererPid !== process.pid);
  process.kill(rendererPid, 'SIGKILL');
  await beforeTimeout('forced renderer crash', crashed);
  await until('mpv socket removed after renderer crash', () =>
    !fs.readdirSync(process.env.E2E_TMP).some((name) => name.endsWith('.sock')));
  const recoveredWindow = once(win.webContents, 'did-finish-load');
  win.reload();
  await beforeTimeout('renderer reload after crash', recoveredWindow);
  await until('selection restored after crash', async () => await selected('Network fixture') && await button('Play'));
  console.log('PASS auxiliary IPC rejection, external links and renderer crash cleanup');

  win.close();
}

beforeTimeout('Electron scenarios to complete', run(), 50000).then(() => {
  server.closeAllConnections();
  server.close();
  app.quit();
}, (error) => {
  console.error(error);
  server.closeAllConnections();
  server.close();
  process.exitCode = 1;
  app.on('will-quit', (event) => {
    event.preventDefault();
    app.exit(1);
  });
  app.quit();
});
