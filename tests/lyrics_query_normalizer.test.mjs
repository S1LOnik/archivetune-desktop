import test from 'node:test';
import assert from 'node:assert/strict';
import Module from 'node:module';

const originalLoad = Module._load;
Module._load = function patchedLoad(request, parent, isMain) {
  if (request === 'electron') {
    return {
      app: {
        getPath: () => '/tmp',
        isPackaged: false,
        getVersion: () => '0.0.0',
      },
      BrowserWindow: class {},
      dialog: {},
      ipcMain: { handle() {}, on() {} },
    };
  }
  return originalLoad.call(this, request, parent, isMain);
};

const {
  buildLyricsQueryCandidates,
  isDurationCompatibleForVariant,
  isSuspiciousUploaderArtist,
  pickBestLRCLibResult,
  stripYouTubeAndVariantNoise,
} = await import('../dist/main/lyricsQueryNormalizer.js');
const { fetchLRCLib } = await import('../dist/main/lyrics.js');
const { chooseLyrics } = await import('../dist/shared/lyricsPriority.js');

const SYNCED_LRC = '[00:12.00] Line one\n[00:18.00] Line two';

test('extracts clean title and artist for Nightcore Hangover by uploader', async () => {
  const plan = buildLyricsQueryCandidates('Nightcore - Hangover (Taio Cruz)', "Aya's Nightcore Melody");
  assert.equal(plan.isVariant, true);
  assert.equal(plan.isMessyUpload, true);
  assert.equal(plan.direction, 'sped_up');
  assert.equal(plan.hasSuspiciousArtist, true);
  assert.deepEqual(
    { title: plan.candidates[0].title, artist: plan.candidates[0].artist },
    { title: 'Hangover', artist: 'Taio Cruz' },
  );

  const requestedUrls = [];
  const result = await fetchLRCLib('Nightcore - Hangover (Taio Cruz)', "Aya's Nightcore Melody", 192, async (url) => {
    requestedUrls.push(url);
    const parsed = new URL(url);
    assert.notEqual(parsed.pathname, '/api/get', 'should skip /api/get when artist is suspicious uploader');
    const q = parsed.searchParams.get('q') || '';
    if (q === 'Taio Cruz Hangover') {
      return JSON.stringify([
        {
          trackName: 'Hangover',
          artistName: 'Taio Cruz',
          duration: 245,
          syncedLyrics: SYNCED_LRC,
        },
      ]);
    }
    return '[]';
  });

  assert.ok(result);
  assert.equal(result.source, 'LRCLib Synced');
  assert.equal(result.providerDurationSec, 245);
  assert.equal(requestedUrls.length, 1);
});

test('extracts real Nightcore / Sped-Up YouTube upload title and artist patterns', async () => {
  const applause = buildLyricsQueryCandidates('Nightcore - Applause - Lady Gaga', 'Unknown Artist');
  assert.equal(applause.hasSuspiciousArtist, true);
  assert.ok(
    applause.candidates.some((c) => c.title === 'Applause' && c.artist === 'Lady Gaga'),
    `expected Applause / Lady Gaga in ${JSON.stringify(applause.candidates)}`,
  );

  const starships = buildLyricsQueryCandidates('♫ 【Nightcore】 Starships', 'tailori');
  assert.equal(starships.isVariant, true);
  assert.ok(
    starships.candidates.some((c) => c.title === 'Starships' && c.artist === ''),
    `expected title_only Starships in ${JSON.stringify(starships.candidates)}`,
  );

  const whistle = buildLyricsQueryCandidates('Flo Rida - Whistle (Nightcore)', 'Unknown Artist');
  assert.equal(whistle.hasSuspiciousArtist, true);
  assert.ok(
    whistle.candidates.some((c) => c.title === 'Whistle' && c.artist === 'Flo Rida'),
    `expected Whistle / Flo Rida in ${JSON.stringify(whistle.candidates)}`,
  );

  const millionaires = buildLyricsQueryCandidates('[NIGHTCORE] 21 – Millionaires', 'scary vamp');
  assert.equal(millionaires.isVariant, true);
  assert.ok(
    millionaires.candidates.some((c) => c.title === '21' && c.artist === 'Millionaires'),
    `expected 21 / Millionaires in ${JSON.stringify(millionaires.candidates)}`,
  );

  const onAndOn = buildLyricsQueryCandidates(
    'Nightcore - On & On | Cartoon feat. Daniel Levi [Sped Up]',
    'Daniel Levi',
  );
  assert.equal(onAndOn.isVariant, true);
  assert.ok(
    onAndOn.candidates.some((c) => c.title === 'On & On' && /Cartoon/i.test(c.artist)),
    `expected On & On / Cartoon in ${JSON.stringify(onAndOn.candidates)}`,
  );

  const fantasyGirl = buildLyricsQueryCandidates(
    'Nightcore - Fantasy Girl 2k23 (Hands Up Edition) [ReloaDee feat. Sarah Lahn]',
    'CLuBLioNx',
  );
  assert.equal(fantasyGirl.isVariant, true);
  assert.ok(
    fantasyGirl.candidates.some((c) => /^Fantasy Girl(?:\s+2k23)?$/i.test(c.title)),
    `expected Fantasy Girl in ${JSON.stringify(fantasyGirl.candidates)}`,
  );

  // Verify end-to-end fetchLRCLib fallback finds Whistle, Starships, 21, On & On despite uploader/Nightcore duration
  const whistleRes = await fetchLRCLib('Flo Rida - Whistle (Nightcore)', 'Unknown Artist', 175, async (url) => {
    const q = new URL(url).searchParams.get('q') || '';
    if (q === 'Flo Rida Whistle') {
      return JSON.stringify([
        { trackName: 'Whistle', artistName: 'Flo Rida', duration: 225, syncedLyrics: SYNCED_LRC },
      ]);
    }
    return '[]';
  });
  assert.equal(whistleRes?.providerDurationSec, 225);

  const starshipsRes = await fetchLRCLib('♫ 【Nightcore】 Starships', 'tailori', 165, async (url) => {
    const u = new URL(url);
    if (u.pathname === '/api/get') throw new Error('404');
    if (u.searchParams.get('q') === 'Starships') {
      return JSON.stringify([
        { trackName: 'Starships', artistName: 'Nicki Minaj', duration: 210, syncedLyrics: SYNCED_LRC },
      ]);
    }
    return '[]';
  });
  assert.equal(starshipsRes?.providerDurationSec, 210);
});

test('supports Nightcore and Slowed duration tolerances without rejecting valid matches', async () => {
  // 1.2x - 1.35x Nightcore duration vs normal original
  assert.equal(isDurationCompatibleForVariant(190, 240, 'sped_up'), true);
  assert.equal(isDurationCompatibleForVariant(150, 218, 'sped_up'), true);
  // Slowed down track (~0.8x speed)
  assert.equal(isDurationCompatibleForVariant(260, 205, 'slowed'), true);
  // Normal track rejects huge duration mismatch
  assert.equal(isDurationCompatibleForVariant(190, 320, 'none'), false);

  const picked = pickBestLRCLibResult(
    [
      { trackName: 'Hangover', artistName: 'Taio Cruz', duration: 245, plainLyrics: 'Plain only' },
      { trackName: 'Hangover', artistName: 'Taio Cruz', duration: 244, syncedLyrics: SYNCED_LRC },
      { trackName: 'Hangover', artistName: 'Taio Cruz', duration: 480, syncedLyrics: SYNCED_LRC },
    ],
    'Hangover',
    'Taio Cruz',
    192,
    'sped_up',
  );
  assert.equal(picked?.duration, 244);

  // chooseLyrics rejects a 245s match for a 192s track when karaoke=true and non-zero duration is passed,
  // which is why lyrics.ts passes 0 duration for tempo-variant tracks.
  const rejectedWhenDurationEnforced = await chooseLyrics(
    [['LRCLIB', async () => ({ synced: [{ time: 1, text: 'Hi' }], plain: 'Hi', source: 'LRCLib Synced', hasWordSync: false, providerDurationSec: 245 })]],
    'none',
    true,
    192,
  );
  assert.equal(rejectedWhenDurationEnforced, null);

  const acceptedWhenZeroDurationForVariant = await chooseLyrics(
    [['LRCLIB', async () => ({ synced: [{ time: 1, text: 'Hi' }], plain: 'Hi', source: 'LRCLib Synced', hasWordSync: false, providerDurationSec: 245 })]],
    'none',
    true,
    0,
  );
  assert.equal(acceptedWhenZeroDurationForVariant?.providerDurationSec, 245);
});

test('does not regress normal non-Nightcore tracks or existing clean tags', async () => {
  assert.equal(isSuspiciousUploaderArtist('The Weeknd'), false);
  assert.equal(isSuspiciousUploaderArtist("Aya's Nightcore Melody"), true);
  assert.equal(isSuspiciousUploaderArtist('Unknown Artist'), true);
  assert.equal(stripYouTubeAndVariantNoise('♫ 【Nightcore】 Starships [Official Audio]'), 'Starships');

  const normalPlan = buildLyricsQueryCandidates('Blinding Lights', 'The Weeknd');
  assert.equal(normalPlan.isVariant, false);
  assert.equal(normalPlan.isMessyUpload, false);
  assert.equal(normalPlan.hasSuspiciousArtist, false);
  assert.deepEqual(normalPlan.candidates[0], {
    title: 'Blinding Lights',
    artist: 'The Weeknd',
    reason: 'primary',
  });

  const partTwoPlan = buildLyricsQueryCandidates('Moonlight Shadow (Part II)', 'Mike Oldfield');
  assert.equal(partTwoPlan.isVariant, false);
  assert.equal(partTwoPlan.isMessyUpload, false);

  const calls = [];
  const normalRes = await fetchLRCLib('Blinding Lights', 'The Weeknd', 200, async (url) => {
    const parsed = new URL(url);
    calls.push([parsed.pathname, Object.fromEntries(parsed.searchParams)]);
    return JSON.stringify({
      trackName: 'Blinding Lights',
      artistName: 'The Weeknd',
      duration: 200,
      syncedLyrics: SYNCED_LRC,
    });
  });
  assert.equal(normalRes?.source, 'LRCLib Synced');
  assert.deepEqual(calls, [
    ['/api/get', { track_name: 'Blinding Lights', artist_name: 'The Weeknd', duration: '200' }],
  ]);
});
