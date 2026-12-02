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

function processExited(pid) {
  try {
    process.kill(pid, 0);
    return false;
  } catch (error) {
    if (error.code !== 'ESRCH') throw error;
    return true;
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
  let libraryAvailable = true;
  mock('dialog:openDirectory', () => process.env.E2E_TMP);
  mock('library:scan', () => libraryAvailable ? { ok: true, data: local } : { ok: false });
  mock('lyrics:get', async (_event, title) => {
    if (title === local[0].title) await new Promise((resolve) => { releaseFirstLyrics = resolve; });
    return { synced: [{ time: 0, text: `Lyrics for ${title}` }], plain: '', source: 'Test' };
  });
  let spotifyAvailable = false;
  mock('spotify:getStatus', () => ({ connected: true }));
  mock('spotify:getLikedSongs', () => ({ ok: true, data: [] }));
  mock('spotify:getPlaylists', () => ({ ok: true, data: [
    { id: 'empty', name: 'Empty fixture playlist', trackCount: 0 },
    { id: 'recoverable', name: 'Recoverable fixture playlist', trackCount: 1 },
  ] }));
  mock('spotify:getPlaylistTracks', (_event, id) => {
    if (id === 'empty') return { ok: true, data: [] };
    if (!spotifyAvailable) return { ok: false };
    return { ok: true, data: [{ id: 'spotify:fixture', title: 'Recovered playlist track', artist: 'Fixture artist', source: 'spotify', duration: 8 }] };
  });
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
  const search = async (value, submit = false) => {
    await evaluate(() => {
      const input = document.querySelector('main input[type="search"]');
      input.focus();
      input.select();
    });
    if (value) {
      await win.webContents.insertText(value);
    } else {
      win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Backspace' });
      win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Backspace' });
    }
    if (submit) await evaluate(() => document.querySelector('main form').requestSubmit());
  };
  const clickTrackControl = (title, control) => evaluate((title, control) => {
    const track = [...document.querySelectorAll('p')].find((item) =>
      item.textContent === title && item.closest('.group')?.querySelector(`button[title="${control}"]`));
    const button = track?.closest('.group').querySelector(`button[title="${control}"]`);
    if (!button || button.disabled) throw new Error(`Missing ${control} for ${title}`);
    button.click();
  }, title, control);
  const monitor = () => evaluate(() => {
    window.testProgress = [];
    window.testEnds = [];
    window.electronAPI.player.onProgress((status) => window.testProgress.push(status));
    window.electronAPI.player.onEnded((event) => window.testEnds.push(event));
  });

  await until('library button', () => hasText('Library'));
  await click('Chill Lo-Fi');
  await until('uncached chart failure is visible', () => hasText('Could not load live songs'));
  fs.writeFileSync(path.join(process.env.E2E_TMP, 'charts-online'), '');
  await click('Try Again');
  await until('chart retry recovers', () => hasText('Recovered chart fixture'));
  fs.unlinkSync(path.join(process.env.E2E_TMP, 'charts-online'));
  await click('Refresh Live');
  await until('cached chart survives an offline refresh', async () => await hasText('Recovered chart fixture') &&
    await evaluate(() => [...document.querySelectorAll('main button')].some((button) => button.textContent.trim() === 'Refresh Live' && !button.disabled)));
  console.log('PASS live chart outage, retry and stale cache fallback');

  await click('Library');
  await click('Choose Music Folder');
  await until('library fixtures', () => hasText(local[0].title));
  libraryAvailable = false;
  await click('Rescan');
  await until('library error without data loss', () => hasText('Could not scan the music folder'));
  assert.equal(await hasText(local[0].title), true);
  libraryAvailable = true;
  await click('Rescan');
  await until('library rescans without duplicates', async () =>
    await hasText('3 songs from 1 folder') && !await hasText('Scanning library…') && !await hasText('Could not scan'));
  console.log('PASS failed library rescan preserves tracks and recovers without duplicates');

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
  await click('Queue (3)');
  await evaluate(() => {
    // React records fresh host props when the owning row or control renders.
    const select = (selector) => document.querySelector(selector);
    const nodes = [
      select('main .group'),
      select('aside button'),
      select('[aria-label="Minimize"]'),
      select('[aria-label="Open now playing"]'),
      select('[aria-label="Close now playing"]'),
      select('[title="Remove from queue"]'),
    ];
    window.renderSnapshots = nodes.map((node) => {
      const key = Object.keys(node).find((key) => key.startsWith('__reactProps$'));
      if (!key || !node[key]) throw new Error('Missing React host props');
      return { node, key, props: node[key] };
    });
  });
  const queueProgress = await position();
  await until('playback ticks advance with the queue open', async () => await position() > queueProgress + 0.5);
  assert.deepEqual(await evaluate(() => {
    const changed = window.renderSnapshots.map(({ node, key, props }) => !node.isConnected || node[key] !== props);
    delete window.renderSnapshots;
    return changed;
  }), [false, false, false, false, false, false]);
  await clickTrackControl(local[2].title, 'Move up');
  await until('queue reorders while audio plays', () => evaluate((title) =>
    document.querySelectorAll('[title="Remove from queue"]')[1]?.closest('.group').textContent.includes(title), local[2].title));
  await clickTrackControl(local[2].title, 'Remove from queue');
  await until('edited queue has two items', () => hasText('Queue (2)'));
  await click('Close now playing');
  await clickTrackControl(local[2].title, 'Add to queue');
  await click('Open now playing');
  assert.equal(await hasText('Queue (3)'), true);
  console.log('PASS playback ticks leave track rows, sidebar, header and queue controls stable during queue edits');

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
  app.emit('second-instance');
  assert.equal(win.isVisible(), true);
  assert.ok(await position() > prior);
  console.log('PASS stale lyrics, artwork and queue reload, mpv cleanup and hidden-window reactivation');

  await click('Spotify');
  await until('Spotify fixtures are ready', () => hasText('No liked songs found'));
  await click('Playlists');
  await until('playlist list loads', () => hasText('Recoverable fixture playlist'));
  const openPlaylist = (name) => evaluate((name) =>
    [...document.querySelectorAll('main p')].find((node) => node.textContent === name).click(), name);
  await openPlaylist('Empty fixture playlist');
  await until('empty playlist has a message', () => hasText('This playlist has no playable tracks.'));
  await click('Back to playlists');
  await openPlaylist('Recoverable fixture playlist');
  await until('playlist outage is visible', () => hasText('Could not load playlist tracks'));
  assert.equal(await hasText('This playlist has no playable tracks.'), false);
  spotifyAvailable = true;
  await click('Try Again');
  await until('playlist retry recovers', () => hasText('Recovered playlist track'));
  console.log('PASS Spotify playlist empty state, outage and retry');

  await monitor();
  await click('Search');
  await search('slow');
  const pidFile = path.join(process.env.E2E_TMP, 'slow-search.pid');
  await until('debounced search starts yt-dlp', () => fs.existsSync(pidFile));
  const searchPid = Number(fs.readFileSync(pidFile, 'utf8'));
  assert.ok(Number.isInteger(searchPid) && searchPid > 0);
  process.kill(searchPid, 0);
  await search('net');
  await search('network');
  await until('network fixture search result', () => hasText('Network fixture'));
  const queries = fs.readFileSync(path.join(process.env.E2E_TMP, 'searches'), 'utf8').trim().split('\n');
  assert.equal(queries.includes('net'), false);
  assert.equal(queries.filter((query) => query === 'network').length, 1);
  await until('obsolete yt-dlp process exits', () => processExited(searchPid));
  fs.unlinkSync(pidFile);
  await search('slow');
  await until('a new search starts before leaving the route', () => fs.existsSync(pidFile));
  const departedSearchPid = Number(fs.readFileSync(pidFile, 'utf8'));
  await click('Home');
  await until('leaving search terminates yt-dlp without a replacement request', () => processExited(departedSearchPid));
  await click('Search');

  await search('recover', true);
  await until('offline search error', () => hasText('Could not search YouTube Music'));
  assert.equal(await hasText('No results for "recover"'), false);
  fs.writeFileSync(path.join(process.env.E2E_TMP, 'search-online'), '');
  await click('Retry Search');
  await until('search retry results', () => hasText('Recovered search fixture'));
  await search('empty', true);
  await until('successful empty search', () => hasText('No results for "empty"'));
  await search('');
  await until('clearing search returns to the prompt', () =>
    evaluate(() => !document.querySelector('main input[type="search"]').value && !document.querySelector('main [role="alert"]')));
  assert.equal(await hasText('No results for "empty"'), false);
  await search('network', true);
  await until('cached network search result', () => hasText('Network fixture'));
  console.log('PASS search debounce, yt-dlp cancellation, offline retry and empty state');

  await playRow('Network fixture');
  await until('replacement stream requested', () => fullRequests > 0, 15000);
  await until('recovered stream is playing', async () => await button('Pause') && await position() > 3);
  assert.equal(dropped, true);
  assert.equal(await evaluate(() => window.testEnds.length), 0);
  assert.equal(await evaluate(() => window.testProgress.some(({ phase, position }) => phase === 'loading' && position > 0)), true);
  console.log('PASS dropped HTTP stream refresh and position recovery');

  let finishLateSearch;
  mock('ytmusic:search', async (_event, query) => {
    if (query === 'late') await new Promise((resolve) => { finishLateSearch = resolve; });
    return { ok: true, data: [{ id: query, title: `Result for ${query}`, artist: 'Fixture artist', duration: 10 }] };
  });
  await search('late', true);
  await until('late search has started', () => Boolean(finishLateSearch));
  await search('latest', true);
  await until('latest search is showing', () => hasText('Result for latest'));
  finishLateSearch();
  await delay(250);
  assert.equal(await hasText('Result for latest'), true);
  assert.equal(await evaluate(() => [...document.querySelectorAll('main p')].some((item) => item.textContent === 'Result for late')), false);
  console.log('PASS an out-of-order IPC search reply cannot overwrite the latest result');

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
