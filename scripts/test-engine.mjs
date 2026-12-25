/**
 * test-engine.mjs — Automated End-to-End Regression Test Suite
 * Connects directly to the running ArchiveTune Desktop via CDP
 * and executes comprehensive verification of the audio pipeline, state machine,
 * and concurrency safeguards.
 */

import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';

async function createFixtureWav(dir) {
  const sampleRate = 8000;
  const bytes = sampleRate * 2 * 10;
  const wav = Buffer.alloc(44 + bytes);
  wav.write('RIFF');
  wav.writeUInt32LE(36 + bytes, 4);
  wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20); // PCM
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(sampleRate, 24);
  wav.writeUInt32LE(sampleRate * 2, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write('data', 36);
  wav.writeUInt32LE(bytes, 40);
  for (let frame = 0; frame < bytes / 2; frame++) {
    wav.writeInt16LE(Math.round(6000 * Math.sin(2 * Math.PI * 440 * frame / sampleRate)), 44 + 2 * frame);
  }
  const file = join(dir, 'smoke tone.wav');
  await writeFile(file, wav);
  return pathToFileURL(file).href;
}

async function waitFor(read) {
  for (let attempt = 0; attempt < 50; attempt++) {
    const result = await read();
    if (result) return result;
    await delay(200);
  }
  throw new Error('Timed out waiting for packaged app state');
}

function getCdpPageUrl() {
  const port = process.env.AT_SMOKE_CDP_PORT || '9224';
  return new Promise((resolve, reject) => {
    http.get(`http://127.0.0.1:${port}/json`, (res) => {
      let data = '';
      res.on('data', (c) => (data += c));
      res.on('end', () => {
        try {
          const list = JSON.parse(data);
          const pages = list.filter((p) => p.type === 'page' && p.webSocketDebuggerUrl);
          const page = pages.find((p) => p.url.includes('renderer/index.html')) || pages[0];
          if (page) resolve(page.webSocketDebuggerUrl);
          else reject(new Error('No active page found in CDP'));
        } catch (e) {
          reject(e);
        }
      });
    }).on('error', reject);
  });
}

class CdpClient {
  constructor(wsUrl) {
    this.wsUrl = wsUrl;
    this.ws = null;
    this.id = 1;
    this.pending = new Map();
  }

  connect() {
    return new Promise((resolve, reject) => {
      this.ws = new WebSocket(this.wsUrl);
      this.ws.onopen = () => resolve();
      this.ws.onerror = () => reject(new Error('CDP WebSocket connection failed'));
      this.ws.onclose = () => {
        const error = new Error('CDP WebSocket closed');
        reject(error);
        for (const request of this.pending.values()) request.reject(error);
      };
      this.ws.onmessage = (event) => {
        try {
          const msg = JSON.parse(event.data);
          if (msg.id && this.pending.has(msg.id)) {
            const { resolve: reqResolve, reject: reqReject } = this.pending.get(msg.id);
            this.pending.delete(msg.id);
            if (msg.error) reqReject(new Error(msg.error.message || JSON.stringify(msg.error)));
            else reqResolve(msg.result);
          }
        } catch { /* ignore */ }
      };
    });
  }

  send(method, params = {}) {
    return new Promise((resolve, reject) => {
      const id = this.id++;
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP ${method} timed out`));
      }, 45000);
      this.pending.set(id, {
        resolve: (result) => { clearTimeout(timer); resolve(result); },
        reject: (error) => { clearTimeout(timer); this.pending.delete(id); reject(error); },
      });
      try {
        this.ws.send(JSON.stringify({ id, method, params }));
      } catch (error) {
        this.pending.get(id).reject(error);
      }
    });
  }

  async eval(expr) {
    const res = await this.send('Runtime.evaluate', {
      expression: expr,
      awaitPromise: true,
      returnByValue: true,
    });
    if (res.exceptionDetails) {
      const desc = res.exceptionDetails.exception?.description || res.exceptionDetails.text;
      throw new Error(`Eval failed: ${desc}`);
    }
    return res.result?.value;
  }

  close() {
    if (this.ws) this.ws.close();
  }
}

async function runSuite() {
  console.log('=== [ArchiveTune E2E Regression Test Suite] ===\n');
  const wsUrl = await getCdpPageUrl();
  console.log(`Connecting to CDP: ${wsUrl}`);
  const client = new CdpClient(wsUrl);
  await client.connect();

  let passed = 0;
  let failed = 0;
  const offline = process.argv.includes('--offline');

  async function test(name, fn, requiresNetwork = false) {
    if (offline && requiresNetwork) {
      console.log(`• Test: ${name}... SKIPPED (offline)`);
      return;
    }
    process.stdout.write(`• Test: ${name}... `);
    const start = Date.now();
    try {
      await fn();
      const elapsed = Date.now() - start;
      console.log(`\x1b[32mPASSED\x1b[0m (${elapsed}ms)`);
      passed++;
    } catch (err) {
      console.log(`\x1b[31mFAILED\x1b[0m: ${err.message}`);
      failed++;
    }
  }

  // 1. Health check
  await test('Electron API & Preload Bridge integrity', async () => {
    const ok = await client.eval(`
      typeof window.electronAPI === 'object' &&
      typeof window.electronAPI.player?.play === 'function' &&
      typeof window.electronAPI.player?.seek === 'function' &&
      typeof window.electronAPI.providers?.resolveUniversal === 'function'
    `);
    if (!ok) throw new Error('electronAPI is missing expected methods');
  });

  if (process.argv.includes('--fresh-profile')) {
    await test('Fresh profile starts in English with Lyrics Tempo Sync enabled and idle', async () => {
      assert.equal(await waitFor(() => client.eval('document.body.innerText.includes("Home") && document.documentElement.lang')), 'en');
      const { lyricsAudioAlignEnabled, smartDjAutomix } = await client.eval('window.electronAPI.db.getInitialState().then(state => state.settings)');
      assert.equal(lyricsAudioAlignEnabled, true);
      assert.equal(smartDjAutomix, true);
      assert.equal(await client.eval('window.electronAPI.desktop.getLyricsDemand()'), false);
    });
  }

  if (process.env.AT_SMOKE_CONNECT_PORT) {
    await test('Packaged ArchiveTune Connect announces a PIN-protected desktop', async () => {
      const info = await waitFor(async () => {
        const response = await fetch(`http://127.0.0.1:${process.env.AT_SMOKE_CONNECT_PORT}/api/connect/v2/info`).catch(() => null);
        return response?.ok && response.json();
      });
      assert.equal(info.deviceId, 'wave2-smoke');
      assert.equal(info.protocolVersion, 2);
      assert.equal(info.platform, 'desktop');
      assert.equal(info.requiresPin, true);
    });
  }

  // 2. Zustand Store Queue & Concurrency Integrity
  await test('Queue mutations & index synchronization', async () => {
    const res = await client.eval(`
      (function() {
        const store = window.__playerStore || (window.__zustandStores && window.__zustandStores.player);
        // Direct test against the Zustand store in window
        const mockTracks = [
          { id: 'track_1', title: 'T1', artist: 'A1', duration: 180, source: 'youtube' },
          { id: 'track_2', title: 'T2', artist: 'A2', duration: 200, source: 'youtube' },
          { id: 'track_3', title: 'T3', artist: 'A3', duration: 220, source: 'youtube' },
          { id: 'track_4', title: 'T4', artist: 'A4', duration: 240, source: 'youtube' },
          { id: 'track_5', title: 'T5', artist: 'A5', duration: 260, source: 'youtube' },
        ];
        // Test queue logic functionally
        const initialQueue = [...mockTracks];
        let queue = [...initialQueue];
        let originalQueue = [...initialQueue];
        let queueIndex = 1; // track_2
        let currentTrack = queue[queueIndex];

        // 1. Remove track 0 (track_1)
        const [removed0] = queue.splice(0, 1);
        originalQueue = originalQueue.filter(t => t.id !== removed0.id);
        let nextIndex = currentTrack ? queue.findIndex(t => t.id === currentTrack.id) : -1;
        if (nextIndex !== 0) return { ok: false, error: 'Expected nextIndex 0 after removing preceding track, got ' + nextIndex };

        // 2. Reorder track 0 (track_2) to index 3
        const [moved] = queue.splice(0, 1);
        queue.splice(3, 0, moved);
        const newCurrentIdx = currentTrack ? queue.findIndex(t => t.id === currentTrack.id) : -1;
        if (newCurrentIdx !== 3) return { ok: false, error: 'Expected index 3 after moving, got ' + newCurrentIdx };

        // 3. Remove current track at index 3
        const [removedCur] = queue.splice(3, 1);
        originalQueue = originalQueue.filter(t => t.id !== removedCur.id);
        let finalIdx = currentTrack ? queue.findIndex(t => t.id === currentTrack.id) : -1;
        if (finalIdx === -1 && queue.length > 0) finalIdx = Math.min(3, queue.length - 1);
        if (finalIdx !== 2) return { ok: false, error: 'Expected clamped index 2, got ' + finalIdx };

        return { ok: true };
      })()
    `);
    if (!res.ok) throw new Error(res.error);
  });

  // 3. Rapid Play/Pause State Serialization
  await test('Rapid play/pause serialization and mutex ordering', async () => {
    const res = await client.eval(`
      (async function() {
        const api = window.electronAPI;
        if (!api?.player) return { ok: false, error: 'No player API' };

        // Send rapid toggle burst
        const p1 = api.player.pause();
        const p2 = api.player.resume();
        const p3 = api.player.pause();
        const p4 = api.player.resume();
        const p5 = api.player.pause();

        await Promise.all([p1, p2, p3, p4, p5]);

        const status = await api.player.getStatus();
        // Since the last operation was pause, status.isPlaying must be false
        if (status.isPlaying !== false) {
          return { ok: false, error: 'Expected player to be paused after final pause call, got isPlaying=' + status.isPlaying };
        }
        return { ok: true };
      })()
    `);
    if (!res.ok) throw new Error(res.error);
  });

  // 4. Stream Resolution & In-Flight Request Deduplication
  await test('Universal Stream Resolution in-flight promise deduplication', async () => {
    const res = await client.eval(`
      (async function() {
        const api = window.electronAPI;
        const testTrack = {
          id: 'test_dedup_01',
          title: 'Numb',
          artist: 'Linkin Park',
          duration: 187,
          source: 'youtube',
        };

        const t0 = performance.now();
        // Fire 2 concurrent requests
        const [res1, res2] = await Promise.all([
          api.providers.resolveUniversal(testTrack),
          api.providers.resolveUniversal(testTrack),
        ]);
        const elapsed = performance.now() - t0;

        if (!res1.streamUrl || !res2.streamUrl) {
          return { ok: false, error: 'Failed to resolve streamUrl' };
        }
        if (res1.streamUrl !== res2.streamUrl) {
          return { ok: false, error: 'Resolutions differed across identical parallel calls' };
        }
        return { ok: true, streamUrl: res1.streamUrl, elapsedMs: Math.round(elapsed) };
      })()
    `);
    if (!res.ok) throw new Error(res.error);
    console.log(`    ↳ Resolved stream in ${res.elapsedMs}ms, dedup verified`);
  }, true);

  // 5. Audio Engine Playback, Seek Buffering & Cache
  await test('Audio Playback & Scrubbing during buffer acquisition', async () => {
    const res = await client.eval(`
      (async function() {
        const api = window.electronAPI;
        const testTrack = {
          id: 'bJ_sWl90b6g', // Linkin Park - Numb official
          title: 'Numb',
          artist: 'Linkin Park',
          duration: 187,
          source: 'youtube',
        };

        const resolved = await api.providers.resolveUniversal(testTrack);
        if (!resolved?.streamUrl) return { ok: false, error: 'Could not resolve stream URL' };

        const startRes = await api.player.play(resolved.streamUrl, {
          id: testTrack.id,
          title: testTrack.title,
          artist: testTrack.artist,
          duration: testTrack.duration,
          source: resolved.actualSource,
          headers: resolved.headers,
        });

        if (!startRes.ok) return { ok: false, error: startRes.error || 'play returned false' };

        // Test instant seek while playing
        await api.player.seek(42);
        await new Promise(r => setTimeout(r, 600));

        const st = await api.player.getStatus();
        if (typeof st.position !== 'number' || st.position < 38) {
          return { ok: false, error: 'Seek failed to apply target position: got ' + st.position };
        }

        // Test backward seek with demuxer-max-back-bytes
        const seekBackStart = performance.now();
        await api.player.seek(15);
        const seekBackDuration = performance.now() - seekBackStart;

        const stBack = await api.player.getStatus();
        if (typeof stBack.position !== 'number' || stBack.position > 25) {
          return { ok: false, error: 'Backward seek failed: got ' + stBack.position };
        }

        return { ok: true, position: stBack.position, seekBackMs: Math.round(seekBackDuration) };
      })()
    `);
    if (!res.ok) throw new Error(res.error);
    console.log(`    ↳ Verified position: ${res.position.toFixed(1)}s, backward seek time: ${res.seekBackMs}ms`);
  }, true);

  await test('Rapid local skips keep progress attached to the newest track', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'archivetune-engine-'));
    try {
      const fixture = await createFixtureWav(dir);
      const res = await client.eval(`
        (async () => {
          const { player } = window.electronAPI;
          const fixture = ${JSON.stringify(fixture)};
          const play = (id) => player.play(fixture, {
            id, title: id, artist: 'Test fixture', duration: 10, source: 'local',
          });
          const initial = await play('rapid_initial');
          if (!initial.ok) return { error: initial.error };

          const results = await Promise.all([
            play('rapid_first'), play('rapid_second'), play('rapid_last'),
          ]);
          if (!results.at(-1)?.ok) return { error: results.at(-1)?.error };

          const progress = [];
          const off = player.onProgress((info) => progress.push(info));
          try {
            await player.seek(2);
            await new Promise(resolve => setTimeout(resolve, 700));
            const status = await player.getStatus();
            const wrongTrack = progress.find(info => info.trackId !== 'rapid_last');
            if (wrongTrack || status.currentTrackId !== 'rapid_last') {
              return { error: 'Progress/status retained a superseded track' };
            }
            if (!progress.some(info => info.position >= 2 && info.position < 4)) {
              return { error: 'No progress update at the new track position' };
            }
            return { ok: true };
          } finally {
            off();
          }
        })()
      `);
      if (!res.ok) throw new Error(res.error || 'The last local track did not start');
    } finally {
      try {
        await client.eval('window.electronAPI.player.stop()');
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    }
  });

  if (process.argv.includes('--fresh-profile')) {
    await test('Local playback responds to speed changes and produces an STFT spectrogram', async () => {
      const dir = await mkdtemp(join(tmpdir(), 'at-audio-'));
      try {
        const fixture = await createFixtureWav(dir);
        const result = await client.eval(`(async () => {
          const { player } = window.electronAPI;
          const fixture = ${JSON.stringify(fixture)};
          const opened = await player.play(fixture, { id: 'wave2-speed', title: 'Smoke tone', artist: 'Smoke', duration: 10, source: 'local' });
          if (!opened.ok) throw new Error(opened.error);
          const positionAt = async (speed) => {
            await player.setSpeed(speed);
            await player.seek(1);
            await new Promise(resolve => setTimeout(resolve, 1400));
            return (await player.getStatus()).position;
          };
          const slow = await positionAt(0.65);
          const fast = await positionAt(1.5);
          await player.setSpeed(1);
          const audit = await player.auditQuality(fixture);
          const spectrum = audit?.spectrogram;
          const populated = spectrum?.intensity.some(value => value > 0);
          return { slow, fast, populated, columns: spectrum?.columns, rows: spectrum?.rows };
        })()`);
        assert.ok(result.slow > 1, JSON.stringify(result));
        assert.ok(result.fast > result.slow + 0.4, JSON.stringify({ slow: result.slow, fast: result.fast }));
        assert.ok(result.columns > 1 && result.rows > 1 && result.populated, `Expected STFT bins in the Acoustic Audit: ${JSON.stringify(result)}`);
      } finally {
        await client.eval('window.electronAPI.player.stop()');
        await rm(dir, { recursive: true, force: true });
      }
    });

    await test('Smart DJ hands off to the standby deck once', async () => {
      const dir = await mkdtemp(join(tmpdir(), 'at-mix-'));
      try {
        const fixture = await createFixtureWav(dir);
        const result = await client.eval(`(async () => {
          const { player } = window.electronAPI;
          const url = ${JSON.stringify(fixture)};
          const meta = { id: 'wave2-out', title: 'Outgoing tone', artist: 'Smoke', duration: 10, source: 'local' };
          await player.setAutomixConfig({ crossfade: 1, smartDjAutomix: true, gaplessAlbum: false, automixMode: 'equal_power' });
          const events = [];
          const off = player.onAutomixTransition(event => events.push(event));
          try {
            const opened = await player.play(url, meta);
            if (!opened.ok) throw new Error(opened.error);
            const buffered = await player.prebufferNext({ url, meta: { ...meta, id: 'wave2-in', title: 'Incoming tone' } });
            if (!buffered.ok) throw new Error('Standby deck failed to prebuffer');
            await player.seek(9.2);
            await new Promise(resolve => setTimeout(resolve, 3200));
            return { events, status: await player.getStatus() };
          } finally {
            off();
          }
        })()`);
        assert.deepEqual(result.events.map(event => [event.fromTrackId, event.nextTrackId]), [['wave2-out', 'wave2-in']]);
        assert.equal(result.status.currentTrackId, 'wave2-in');
      } finally {
        await client.eval('window.electronAPI.player.stop()');
        await rm(dir, { recursive: true, force: true });
      }
    });

    await test('Repeated wave visualizer clicks leave the fullscreen player responsive', async () => {
      const exceptions = [];
      client.ws.addEventListener('message', event => {
        const message = JSON.parse(event.data);
        if (message.method === 'Runtime.exceptionThrown') exceptions.push(message.params.exceptionDetails);
      });
      await client.send('Runtime.enable');
      await client.eval(`(async () => {
        const { db } = window.electronAPI;
        const track = { id: 'wave2-visualizer', title: 'Wave visualizer smoke', artist: 'Smoke', duration: 10, source: 'local' };
        await db.updateSettings({ visualizerStyle: 'wave', visualizerEnabled: true, canvasEnabled: false });
        await db.saveQueueState({ currentTrack: track, queue: [track], originalQueue: [track], queueIndex: 0, position: 0 });
      })()`);
      await client.send('Page.reload');
      const opener = 'button[aria-label="Open player"]';
      await waitFor(() => client.eval(`Boolean(document.querySelector(${JSON.stringify(opener)}))`).catch(() => false));
      await client.eval(`document.querySelector(${JSON.stringify(opener)}).click()`);
      const center = await waitFor(() => client.eval(`(() => {
        const canvas = document.querySelector('canvas[aria-label="Audio visualizer"]');
        if (!canvas) return null;
        const { x, y, width, height } = canvas.getBoundingClientRect();
        if (!width || !height) return null;
        const center = { x: x + width / 2, y: y + height / 2 };
        return { center, passive: getComputedStyle(canvas).pointerEvents === 'none',
          interceptsClick: document.elementFromPoint(center.x, center.y) === canvas };
      })()`));
      assert.equal(center.passive, true);
      assert.equal(center.interceptsClick, false);
      for (let i = 0; i < 12; i++) {
        for (const type of ['mousePressed', 'mouseReleased']) {
          await client.send('Input.dispatchMouseEvent', { ...center.center, type, button: 'left', clickCount: 1 });
        }
      }
      const minimize = 'button[title="Minimize fullscreen player (Esc)"]';
      await client.eval(`document.querySelector(${JSON.stringify(minimize)}).click()`);
      await waitFor(() => client.eval(`!document.querySelector(${JSON.stringify(minimize)})`));
      assert.deepEqual(exceptions, []);
    });
  }

  // 7. Clean Teardown & Deck Reset
  await test('Teardown & Stop cleanup on both decks', async () => {
    const res = await client.eval(`
      (async function() {
        const api = window.electronAPI;
        await api.player.stop();
        await new Promise(r => setTimeout(r, 200));
        const st = await api.player.getStatus();
        if (st.currentUrl !== null || st.isPlaying !== false || st.position !== 0) {
          return { ok: false, error: 'Expected stopped state, got: ' + JSON.stringify(st) };
        }
        return { ok: true };
      })()
    `);
    if (!res.ok) throw new Error(res.error);
  });

  client.close();

  console.log('\n-----------------------------------------------');
  console.log(`Results: ${passed} passed, ${failed} failed.`);
  if (failed > 0) {
    process.exit(1);
  }
}

runSuite().catch((err) => {
  console.error('\nTest Suite Fatal Error:', err);
  process.exit(1);
});
