import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import ts from 'typescript';

const runner = process.env.VITEST ? 'vitest' : 'node:test';
const { test } = await import(runner);
const require = createRequire(import.meta.url);

// Isolate module-scoped playback generations, timers and Zustand stores per case.
// Load actual TypeScript with explicit Electron and React boundaries.
function load(file, mocks = {}, window = {}) {
  const local = createRequire(resolve(file));
  const exports = {};
  const code = ts.transpileModule(readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  }).outputText;
  function dependency(name) {
    if (name in mocks) return mocks[name];
    if (name.includes('/shared/')) return require('../dist/shared/' + name.split('/').pop() + '.js');
    return local(name);
  }
  new Function('exports', 'require', 'window', 'setTimeout', 'clearTimeout', code)(
    exports, dependency, window, () => 0, () => {});
  return exports;
}

function lyrics(db = {}) {
  return load('src/main/lyrics.ts', {
    electron: {}, './db': db, './spotify': {}, './spotifyNative': {}, './archivetuneCore': {},
    './waybar': {}, './lyricsArchive': {}, './automix': {}, './player': {},
  });
}

test('enhanced LRC respects the final word boundary', () => {
  const { lines } = lyrics().parseLRC('[00:01.00]<00:01.00>Hello <00:02.00>you<00:03.00>');
  assert.equal(lines[0].words.at(-1).endTime, 3, 'Karaoke highlight ends before the supplied final timestamp');
});

test('enhanced LRC retains the first syllable', () => {
  const { lines } = lyrics().parseLRC('[00:01.00]Hello <00:02.00>you');
  assert.equal(lines[0].text, 'Hello you', 'Text before the first inline timestamp disappeared');
});

test('shared chorus timestamps produce two lyric lines', () => {
  const { lines } = lyrics().parseLRC('[00:01.00][00:11.00]Chorus');
  assert.deepEqual(lines.map(l => l.time), [1, 11], 'The repeated chorus is missing at 11 seconds');
});

for (const source of ['Lyrics Archive', 'Kugou Word-Sync']) {
  test(source + ' avoids automatic audio alignment', () => {
    assert.equal(lyrics().shouldRunLevel2Alignment({
      lyricsSource: source, hasOverlayOpen: true, isTempoVariant: true, audioAlignEnabled: true,
    }), false, 'Audio alignment can replace existing word timing for ' + source);
  });
}

test('preferred archive wins over earlier karaoke responses', async () => {
  const { chooseLyrics } = require('../dist/shared/lyricsPriority.js');
  const requests = ['LRCLIB', 'Kugou', 'Lyrics Archive'].map(source => [
    source, async () => ({ source, plain: 'song', synced: [{}], hasWordSync: true }),
  ]);
  assert.equal((await chooseLyrics(requests, 'Lyrics Archive', true, 180)).source, 'Lyrics Archive');
});

test('Connect preserves lyric cue time across different global offsets', () => {
  let globalOffset = 500;
  let saved = { trackId: 'a', tempoRatio: 1.25, offsetMs: 250, alignmentSource: 'manual' };
  const api = lyrics({
    getDb: () => ({ settings: { lyricsOffset: globalOffset } }),
    getLyricsAlignment: () => saved,
    saveLyricsAlignment: record => saved = record,
  });
  const { scaleLyricsLines } = require('../dist/shared/lyricsTempoSync.js');
  // NowPlayingOverlay compares position + global offset to the scaled line time.
  const cue = () => scaleLyricsLines([{ time: 10, text: 'song' }], saved.tempoRatio, saved.offsetMs)[0].time - globalOffset / 1000;
  const before = cue();
  const patch = api.readLiveLyricsSync('a');
  globalOffset = 0;
  saved = null;
  api.applyLiveLyricsSync(patch);
  assert.equal(cue(), before, 'The same manual cue moves when playback changes devices');
});

test('late status fetch preserves a pushed reconnect', async () => {
  const old = Promise.withResolvers();
  const window = { electronAPI: { connect: { getStatus: () => old.promise } } };
  const store = load('src/renderer/store/connectStore.ts', {}, window).useConnectStore;
  const pending = store.getState().fetchStatus();
  store.getState().setStatus({ devices: [{ id: 'desktop', isOnline: true }] });
  old.resolve({ devices: [] });
  await pending;
  assert.equal(store.getState().status.devices.length, 1, 'Late status response removes the reconnected desktop');
});

function fixture() {
  const requests = [];
  const events = {};
  const window = {
    addEventListener() {}, removeEventListener() {},
    electronAPI: {
      onMediaShortcut: () => () => {}, onMediaSeek: () => () => {},
      player: new Proxy({ pause: async () => {}, play: async () => ({ ok: true }) }, {
        get: (target, key) => target[key] ?? (callback => { events[key] = callback; return () => {}; }),
      }),
      providers: { resolveUniversal: async track => {
        requests.push(track.id);
        return { streamUrl: 'https://example.test/stream', actualSource: 'youtube', qualityLabel: 'high' };
      } },
    },
  };
  const store = load('src/renderer/store/index.ts', {
    '../lib/color': {}, '../lib/homeSections': require('../dist/shared/homeSections.js'),
  }, window);
  const state = store.usePlayerStore.getState;
  function mount() {
    const player = load('src/renderer/lib/usePlayer.ts', {
      '../store': { ...store, usePlayerStore: Object.assign(selector => selector(state()), store.usePlayerStore) },
      '../store/connectStore': load('src/renderer/store/connectStore.ts', {}, window),
      react: { useRef: current => ({ current }), useCallback: cb => cb, useEffect: cb => cb() },
    }, window);
    player.usePlayerEvents();
    return player.usePlayer();
  }
  return { state, mount, events, requests };
}

const [a, b, c] = ['a', 'b', 'c'].map(id => ({ id, title: id, artist: 'artist', duration: 180, source: 'youtube' }));

for (const edit of ['Play Next', 'drag reorder']) {
  test(edit + ' survives a shuffle round trip', () => {
    const { state } = fixture();
    state().setQueue(edit === 'Play Next' ? [a, c] : [a, c, b]);
    if (edit === 'Play Next') state().insertNextInQueue(b);
    else state().reorderQueue(2, 1);
    assert.deepEqual(state().queue.map(t => t.id), ['a', 'b', 'c']);
    state().toggleShuffle();
    state().toggleShuffle();
    assert.deepEqual(state().queue.map(t => t.id), ['a', 'b', 'c'], 'Disabling shuffle undoes ' + edit);
  });
}

test('AutoMix follows the next duplicate occurrence', () => {
  const { state, mount, events } = fixture();
  state().setQueue([a, b, a, c], 1);
  mount();
  events.onAutomixTransition({ fromTrackId: b.id, nextTrackId: a.id });
  assert.equal(state().queueIndex, 2, 'AutoMix jumps back to the first copy and repeats the queue');
});

test('post-AutoMix retry resolves the audible track', async () => {
  const { state, mount, events, requests } = fixture();
  state().setQueue([a, b, c]);
  const player = mount();
  await player.playTrack(a);
  assert.equal(state().playbackError, null);
  events.onAutomixTransition({ fromTrackId: a.id, nextTrackId: b.id });
  assert.equal(state().currentTrack.id, b.id);
  events.onRecovery({ trackId: b.id, loading: false, error: 'stream failure' });
  await player.retryCurrentTrack();
  assert.equal(requests.at(-1), b.id, 'Stream failure retries the previous deck after AutoMix');
});

test('rewinding into the intro scrolls back to the first lyric', () => {
  // Execute the real overlay effect in isolation with mocked DOM geometry.
  const path = 'src/renderer/components/NowPlayingOverlay.tsx';
  const file = ts.createSourceFile(path, readFileSync(path, 'utf8'), ts.ScriptTarget.Latest, true);
  let effect;
  function visit(node) {
    if (ts.isCallExpression(node) && node.expression.getText(file) === 'useEffect' &&
        node.arguments[0].getText(file).includes('lyricsContainerRef.current')) {
      effect = node.arguments[0].getText(file);
    }
    ts.forEachChild(node, visit);
  }
  visit(file);
  assert.ok(effect, 'Expected overlay scroll effect');
  const container = { clientHeight: 400, scrollTop: 0, scrollTo({ top }) { this.scrollTop = top; } };
  const run = new Function('lyricsContainerRef', 'activeLyricRef', 'reducedMotion', 'activeIndex', '(' + effect + ')()');
  run({ current: container }, { current: { offsetTop: 1000, clientHeight: 40 } }, true, 20);
  assert.equal(container.scrollTop, 820);
  run({ current: container }, { current: null }, true, -1);
  assert.equal(container.scrollTop, 0, 'Rewinding before the first timestamp leaves later lyrics in view');
});

test('repeat all wraps the queue', () => {
  const { state } = fixture();
  state().setQueue([a, b], 1);
  state().setRepeat('all');
  assert.equal(state().nextTrack().id, a.id);
});

test('stale recovery cannot erase the new track fallback source', () => {
  const { state, mount, events } = fixture();
  state().setQueue([a, b], 1);
  mount();
  events.onRecovery({ trackId: b.id, loading: false, badge: 'Spotify', source: 'spotify' });
  events.onRecovery({ trackId: a.id, loading: false, error: 'failed' });
  assert.equal(state().resolvedSourceId, 'spotify');
  assert.equal(state().playbackError, null);
});

test('reconnect seed preserves the pending volume update', () => {
  const { ConnectLiveSync } = require('../dist/main/connectLiveSync.js');
  const sync = new ConnectLiveSync(() => {});
  sync.update('a', { volume: 0.5 });
  sync.flush();
  sync.update('a', { volume: 0.2 });
  sync.seed('b', { volume: 0.7 });
  sync.flush();
  assert.equal(sync.snapshot().patch.volume, 0.2);
});
