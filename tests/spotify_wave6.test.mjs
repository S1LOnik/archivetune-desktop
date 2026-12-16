import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import Module, { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { antiRemixGuard, normalizeIsrc, recordingVersionTokens } from '../dist/shared/recordingVersion.js';

const studio = { title: 'Moonlight', artist: 'Example Artist', duration: 180.25 };
const versions = [
  ['nightcore', 'Nightcore'], ['sped up', 'Sped-Up'], ['sped up', 'Speed Up'],
  ['slowed', 'Slowed'], ['reverb', 'Reverb'], ['remix', 'Remix'], ['edit', 'Edit'],
  ['vip', 'V.I.P.'], ['mashup', 'Mash-up'], ['cover', 'Cover'], ['live', 'Live'],
  ['acoustic', 'Acoustic'], ['instrumental', 'Instrumental'], ['8d', '８Ｄ'],
  ['phonk', 'Phonk'], ['bootleg', 'Bootleg'], ['extended', 'Extended'],
  ['radio edit', 'Radio Edit'], ['pitched', 'Pitched'], ['chopped', 'Chopped'],
  ['screwed', 'Screwed'], ['flip', 'Flip'],
];

for (const [token, label] of versions) {
  test(`version guard distinguishes ${label} from the studio recording in both directions`, () => {
    const altered = { ...studio, title: `${studio.title} (${label})` };
    assert.deepEqual(recordingVersionTokens(altered), [token]);
    assert.ok(antiRemixGuard(altered, { ...altered, title: `${studio.title} - ${label.toUpperCase()}` }));
    assert.equal(antiRemixGuard(studio, altered), false);
    assert.equal(antiRemixGuard(altered, studio), false);
  });
}

test('version guard checks the full marker set and named versions', () => {
  const version = (label) => ({ ...studio, title: `${studio.title} (${label})` });
  assert.ok(antiRemixGuard(version('Slowed + Reverb'), version('Reverb / Slowed')));
  assert.ok(antiRemixGuard(version('Sped Up'), version('Speed-Up')));
  assert.equal(antiRemixGuard(version('Slowed + Reverb'), version('Slowed')), false);
  assert.equal(antiRemixGuard(version('Nightcore'), version('Sped Up')), false);
  assert.equal(antiRemixGuard(version('Remix'), version('Live')), false);
  assert.equal(antiRemixGuard(version('DJ One Remix'), version('DJ Two Remix')), false);
  assert.equal(antiRemixGuard(version('Live at Wembley'), version('Live at Brixton')), false);
  assert.equal(antiRemixGuard(version('Radio Edit'), version('Edit')), false);
});

test('version guard requires known positive duration within exactly two seconds', () => {
  for (const duration of [178.25, 180.25, 182.25]) assert.ok(antiRemixGuard(studio, { ...studio, duration }));
  for (const duration of [178.249, 182.251, undefined, 0, -180, NaN, Infinity]) {
    assert.equal(antiRemixGuard(studio, { ...studio, duration }), false);
    assert.equal(antiRemixGuard({ ...studio, duration }, studio), false);
  }
  assert.equal(normalizeIsrc(' us-a1b-26-12345 '), 'USA1B2612345');
  assert.equal(normalizeIsrc('USA1B261234X'), undefined);
});

const ffmpegAvailable = ['ffmpeg', 'ffprobe'].every(tool => spawnSync(tool, ['-version']).status === 0);
test('download IPC and playback recovery attribute the audio from the successful route', { skip: !ffmpegAvailable }, async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'archivetune-wave6-'));
  const handlers = new Map();
  const require = createRequire(import.meta.url);
  const originalLoad = Module._load;
  Module._load = function (name, ...args) {
    if (name === 'electron') return {
      app: { getPath: () => root, isPackaged: false, on: () => {} },
      ipcMain: { handle: (name, handler) => handlers.set(name, handler) },
      BrowserWindow: { getAllWindows: () => [] },
    };
    return originalLoad.call(this, name, ...args);
  };
  try {
    const { getDb, __resetDbCacheForTests } = require('../dist/main/db.js');
    const providers = require('../dist/main/providers.js');
    const { playerInstance, setupPlayerIPC } = require('../dist/main/player.js');
    playerInstance.prewarm = () => {};
    getDb().settings.downloadPath = root;
    setupPlayerIPC();
    const vorbis = path.join(root, 'fixture.ogg');
    execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1', '-c:a', 'libvorbis', vorbis]);
    const track = { ...studio, id: 'spotify:5WETPr3XdOG4DPEq1mIzsg', source: 'spotify', isrc: 'USA1B2612345' };
    const flac = { streamUrl: path.join(root, 'missing.flac'), actualSource: 'qobuz', qualityLabel: 'Qobuz FLAC', codec: 'flac', lossless: true };
    const spotify = { streamUrl: vorbis, actualSource: 'spotify', qualityLabel: 'Spotify Vorbis 320 kbps', codec: 'vorbis', lossless: false };
    const attempts = [];
    providers.resolveUniversalStream = async (input, _force, excluded, options) => {
      assert.equal(input.isrc, track.isrc);
      assert.equal(options.priority, 'download');
      attempts.push([...excluded]);
      return excluded.includes('qobuz') ? spotify : flac;
    };
    const probe = (file) => execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'a:0', '-show_entries',
      'stream=codec_name', '-of', 'default=nw=1:nk=1', file], { encoding: 'utf8' }).trim();
    const save = handlers.get('player:downloadTrack');
    const original = await save(null, { ...track, format: 'original' });
    assert.equal(original.ok, true, original.error);
    assert.deepEqual(original.attribution, {
      actualSource: 'spotify', qualityLabel: 'Spotify Vorbis 320 kbps', savedFormat: 'OGG (VORBIS)', lossless: false,
    });
    assert.equal(probe(original.filePath), 'vorbis');
    const converted = await save(null, { ...track, format: 'flac' });
    assert.equal(converted.ok, true, converted.error);
    assert.equal(probe(converted.filePath), 'flac');
    assert.deepEqual(converted.attribution, { ...original.attribution, savedFormat: 'FLAC' });
    const offline = await handlers.get('offline:save')(null, track);
    assert.equal(offline.ok, true, offline.error);
    assert.equal(probe(offline.entry.filePath), 'vorbis');
    assert.deepEqual(offline.entry.attribution, { ...original.attribution, savedFormat: 'MKA (VORBIS)' });
    assert.deepEqual(attempts, [[], ['qobuz'], [], ['qobuz'], [], ['qobuz']]);
    const lossless = path.join(root, 'fixture.flac');
    execFileSync('ffmpeg', ['-v', 'error', '-i', vorbis, '-c:a', 'flac', lossless]);
    providers.resolveUniversalStream = async () => ({ ...flac, streamUrl: lossless });
    const savedFlac = await save(null, { ...track, format: 'original' });
    assert.equal(savedFlac.ok, true, savedFlac.error);
    assert.deepEqual(savedFlac.attribution, { actualSource: 'qobuz', qualityLabel: 'Qobuz FLAC', savedFormat: 'FLAC', lossless: true });
    assert.equal(probe(savedFlac.filePath), 'flac');

    const recoveryAttempts = [];
    providers.resolveUniversalStream = async (input, _force, excluded) => {
      assert.equal(input.isrc, track.isrc);
      assert.equal(input.source, 'spotify');
      recoveryAttempts.push([...excluded]);
      return excluded.includes('spotify') ? {
        streamUrl: 'https://example.invalid/audio', actualSource: 'youtube', qualityLabel: 'YouTube Audio', lossless: false,
      } : spotify;
    };
    const originalPlayAttempt = playerInstance.playAttempt;
    const originalNotifyRecovery = playerInstance.notifyRecovery;
    const recoveries = [];
    try {
      playerInstance.playAttempt = async (_url, meta) => {
        playerInstance.activeMeta = meta;
        return { ok: meta.source === 'youtube' };
      };
      playerInstance.notifyRecovery = (_revision, _id, state) => recoveries.push(state);
      assert.deepEqual(await playerInstance.play(lossless, { ...track, originalSource: 'spotify', source: 'qobuz' }), { ok: true });
      assert.deepEqual(recoveryAttempts, [['qobuz'], ['qobuz', 'spotify']]);
      assert.equal(recoveries.at(-1).badge, 'YOUTUBE • YouTube Audio');
      assert.equal(recoveries.at(-1).lossless, false);
    } finally {
      playerInstance.playAttempt = originalPlayAttempt;
      playerInstance.notifyRecovery = originalNotifyRecovery;
    }
    __resetDbCacheForTests();
  } finally {
    Module._load = originalLoad;
    await rm(root, { recursive: true, force: true });
  }
});
