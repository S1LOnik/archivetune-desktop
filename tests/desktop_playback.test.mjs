import test from 'node:test';
import assert from 'node:assert/strict';
import Module, { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';

const require = createRequire(import.meta.url);

test('EOF during MIX commits the incoming clock once, even with a late outgoing EOF', t => {
  const load = Module._load;
  t.mock.method(Module, '_load', function (name, ...args) {
    if (name === 'electron') return { app: { on() {}, getPath: () => process.cwd() }, ipcMain: { handle() {} } };
    return load.call(this, name, ...args);
  });
  t.mock.method(require('../dist/main/db.js'), 'getDb', () => ({ settings: {} }));
  const { playerInstance: player } = require('../dist/main/player.js');
  const events = [];
  player.setWindow({ isDestroyed: () => false, webContents: { send: (...args) => events.push(args) } });
  player.sendDeckCommand = player.loadSponsorBlockSegments = player.applyFiltersToDeck = async () => {};
  const outgoing = player.getActiveDeck(), incoming = player.getStandbyDeck();
  Object.assign(outgoing, { currentTrackId: 'weezer', paused: false });
  Object.assign(incoming, { currentTrackId: 'monster', prepared: true, paused: false });
  player.activeMeta = { id: 'weezer', generation: 7 };
  player.nextPrepared = { meta: { id: 'monster', title: 'Monster', duration: 162, source: 'youtube', originalSource: 'spotify' } };
  player.isAutomixing = true;
  player.ramps.set(incoming, {});
  player.observation(incoming).values.set('time-pos', 4.93).set('duration', 160.05);
  player.handleNaturalEnd(outgoing);
  player.handleNaturalEnd(outgoing);
  assert.equal(events.length, 1);
  const [[name, info]] = events;
  assert.equal(name, 'player:automixTransition');
  assert.equal(info.generation, 7);
  assert.equal(info.track.title, 'Monster');
  assert.equal(info.track.source, 'spotify');
  assert.equal(info.source, 'youtube');
  assert.equal(info.nextTrackId, player.getActiveDeck().currentTrackId);
  assert.equal(info.position, 4.93);
  assert.equal(info.duration, 160.05);
  assert.equal(player.isAutomixing, false);
});

test('same-track retry interrupts Starting and a later click wins over both stale requests', async () => {
  const pending = [], plays = [], toasts = [];
  let pauses = 0;
  let stops = 0;
  const api = {
    player: {
      pause: async () => { pauses++; },
      stop: async () => { stops++; },
      play: async (_, meta) => { plays.push(meta); return { ok: true }; },
    },
    providers: { resolveUniversal: () => new Promise(resolve => pending.push(resolve)) },
  };
  const state = {
    playbackError: 'old error',
    addToHistory() {},
    setResolvedStreamMeta: (_, id) => { state.resolvedSourceId = id; },
  };
  for (const key of ['currentTrack', 'loading', 'loadingStage', 'playbackError', 'isPlaying', 'position', 'duration', 'trackStartTimeSec']) {
    state['set' + key[0].toUpperCase() + key.slice(1)] = value => { state[key] = value; };
  }
  const store = {
    usePlayerStore: { getState: () => state },
    useUIStore: { getState: () => ({ pushToast: msg => toasts.push(msg) }) },
    useAccountsStore: { getState: () => ({ together: {} }) },
  };
  const { outputText } = ts.transpileModule(readFileSync('src/renderer/lib/usePlayer.ts', 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const exports = {};
  runInNewContext(outputText, {
    exports, window: { electronAPI: api }, setTimeout: () => 1, clearTimeout() {},
    require: name => name === 'react' ? { useCallback: fn => fn } : store,
  });
  const { playTrack } = exports.usePlayer();
  const first = playTrack({ id: 'old' }, undefined, false);
  const retry = playTrack({ id: 'old' }, undefined, false);
  const clicked = playTrack({ id: 'nirvana' }, 'spotify', false);
  assert.equal(pauses, 3);
  assert.equal(stops, 0);
  assert.equal(state.currentTrack.id, 'nirvana');
  assert.equal(state.playbackError, null);
  assert.equal(state.loading, true);
  assert.deepEqual(toasts, []);
  const message = 'Sign in again for Spotify audio. Playing YouTube Audio.';
  pending[2]({ streamUrl: 'new', actualSource: 'youtube', qualityLabel: 'YouTube Audio', switchedReason: message });
  await clicked;
  pending[1]({ error: 'superseded' });
  pending[0]({ streamUrl: 'stale', actualSource: 'youtube' });
  await Promise.all([first, retry]);
  assert.deepEqual(plays.map(p => [p.id, p.generation]), [['nirvana', 3]]);
  assert.equal(state.isPlaying, true);
  assert.equal(state.loading, false);
  assert.equal(state.loadingStage, 'idle');
  assert.equal(state.playbackError, null);
  assert.deepEqual(toasts, [message]);
});
