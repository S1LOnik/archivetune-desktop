import { SonicIndex, compactFeatures, levelEnergy, planInWorker, type SonicTrack } from './sonicIndex';
import { isAbsolute, join } from 'node:path';
import { cachedLyricsLookup } from './lyrics';
import { libraryHealth, uniqueTracks, type AuditedTrack, type HealthTrack } from '../shared/libraryHealth';
import { runAudioDsp } from './audioDspClient';
import { app, ipcMain } from 'electron';
import { DownloadAuditBatch, SmartDjPreAnalyzer, type SmartDjSource } from './backgroundAudioAnalysis';
import { readBackgroundAnalysis, analyzeAudioForAutomix, auditTrackAcousticQuality, hasBackgroundAnalysis, readLocalIdentity, localAudioIdentity } from './automix';
import { type PersistedTrack, getDb, updateSettings } from './db';
import { getOfflineLibrary, type OfflineEntry } from './offline';
import { getPlaybackCache } from './playbackCache';

let isPlaying = () => false;

function* listCandidates() {
  for (const track of getDb().localTracks) {
    if (track.source === 'local' && track.path && isAbsolute(track.path)) {
      yield { track, filePath: track.path };
    }
  }
  for (const library of [getOfflineLibrary(), getPlaybackCache()]) yield* library.analysisEntries();
}

function* analysisSources(): Iterable<SmartDjSource> {
  for (const { track, filePath } of listCandidates()) {
    yield { trackId: track.id, filePath, duration: track.duration, lufs: track.levels?.track?.lufs };
  }
}

function availableSources() {
  const sources = new Map<string, SmartDjSource>();
  for (const entry of analysisSources()) {
    if (!sources.has(entry.trackId)) sources.set(entry.trackId, entry);
  }
  return sources;
}

let indexPromise: Promise<SonicIndex | undefined> | undefined;
function sonicIndex() {
  return indexPromise ??= SonicIndex.open(join(app.getPath('userData'), 'sonic.sqlite'))
    .catch(error => {
      console.warn('Sonic index unavailable', error);
      return undefined;
    });
}

async function sonicLibrary() {
  const index = await sonicIndex();
  const blocked = new Set(getDb().blockedArtists);
  const tracks = new Map<string, PersistedTrack>();
  const pool: SonicTrack[] = [];
  const files = [...listCandidates()];
  for (let i = 0; i < files.length; i += 8) {
    const batch = await Promise.all(files.slice(i, i + 8).map(async ({ track, filePath }) => {
      if (blocked.has(track.artist.toLowerCase())) return;
      const identity = await readLocalIdentity(filePath);
      if (!identity) return;
      let features = index?.get(track.id, identity);
      if (!features) {
        const cached = await readBackgroundAnalysis(track.id);
        if (cached?.localFileIdentity === identity) features = compactFeatures(cached, track.levels?.track?.lufs);
      }
      const duration = features?.duration || track.duration;
      if (duration > 0) return { track: { ...track, duration }, features };
    }));
    for (const row of batch) {
      if (!row || tracks.has(row.track.id)) continue;
      const { track, features } = row;
      tracks.set(track.id, track);
      pool.push({
        ...features, id: track.id, artist: track.artist, duration: track.duration,
        energy: features?.energy ?? levelEnergy(track.levels?.track?.lufs),
      });
    }
  }
  return { tracks, pool };
}

let planning = false;
async function planTransition(start: string, end: string, minutes: number) {
  if (planning) throw new Error('Already planning a transition');
  if (typeof start !== 'string' || typeof end !== 'string' || start === end ||
      !Number.isFinite(minutes) || minutes < 1 || minutes > 180) throw new Error('Invalid transition');
  planning = true;
  try {
    const { tracks, pool } = await sonicLibrary();
    const ids = await planInWorker(start, end, minutes, pool);
    return ids.map(id => tracks.get(id)!);
  } finally {
    planning = false;
  }
}

async function auditLibrary(loaded: HealthTrack[]) {
  const tracks = uniqueTracks([...loaded, ...(await getOfflineLibrary().listAsync()).map(({ track }) => track)]);
  const sources = availableSources();
  const hasLyrics = cachedLyricsLookup();
  const audited: AuditedTrack[] = [];
  for (let i = 0; i < tracks.length; i += 8) {
    audited.push(...await Promise.all(tracks.slice(i, i + 8).map(async track => {
      const file = sources.get(track.id);
      const identity = file && await readLocalIdentity(file.filePath);
      return {
        ...track, available: !!identity, lyricsCached: hasLyrics(track),
        analyzed: await hasBackgroundAnalysis(track.id, identity),
      };
    })));
  }
  return libraryHealth(audited);
}

export const smartDjPreAnalyzer = new SmartDjPreAnalyzer({
  list: analysisSources,
  resolveIdentity: readLocalIdentity,
  isAnalyzed: async candidate => {
    const index = await sonicIndex();
    return (!index || !!index.get(candidate.trackId, candidate.identity))
      && hasBackgroundAnalysis(candidate.trackId, candidate.identity);
  },
  analyze: async (candidate, signal) => {
    const result = await analyzeAudioForAutomix(candidate.trackId, candidate.filePath, candidate.duration, signal, true);
    if (!result || signal.aborted || result.localFileIdentity !== candidate.identity) return false;
    await (await sonicIndex())?.put(candidate.identity, compactFeatures(result, candidate.lufs));
    return true;
  },
  delay: () => isPlaying() ? 5000 : 1500,
});

const downloadAudit = new DownloadAuditBatch<OfflineEntry>({
  list: () => getOfflineLibrary().list(),
  identity: localAudioIdentity,
  native: (paths, maxParallel, signal) => runAudioDsp({ kind: 'audit-batch', paths, maxParallel }, signal),
  audit: auditTrackAcousticQuality,
  save: updates => getOfflineLibrary().recordAcousticVerdicts(updates),
  saveDetails: updates => getOfflineLibrary().recordAcousticReportUpdates(updates),
  pauseOtherAnalysis: () => smartDjPreAnalyzer.pause(),
});

export function setupLocalAudioAnalysisIPC(readPlaying: () => boolean): void {
  isPlaying = readPlaying;
  ipcMain.handle('sonic:list', async () => {
    const { tracks } = await sonicLibrary();
    return Array.from(tracks.values(), ({ id, title, artist }) => ({ id, title, artist }));
  });
  ipcMain.handle('sonic:plan', (_event, start: string, end: string, minutes: number) =>
    planTransition(start, end, minutes));
  smartDjPreAnalyzer.setEnabled(getDb().settings.smartDjBackgroundAnalysis === true);
  ipcMain.handle('offline:auditStatus', () => downloadAudit.getStatus());
  ipcMain.handle(
    'offline:auditDownloadsBatch',
    (_event, paths: string[], maxParallel?: number, options?: { force?: boolean }) =>
      downloadAudit.auditDownloadsBatch(paths, maxParallel, options),
  );
  ipcMain.handle('offline:startAudit', () => downloadAudit.start());
  ipcMain.handle('offline:cancelAudit', () => downloadAudit.cancel());
  ipcMain.handle('library:health', (_event, tracks: HealthTrack[]) => auditLibrary(tracks));
  ipcMain.handle('smartDjBackground:preAnalyze', (_event, ids: string[]) => {
    const wanted = new Set(ids);
    const entries = [...availableSources().values()].filter(entry => wanted.has(entry.trackId));
    return smartDjPreAnalyzer.runOnce(entries);
  });
  ipcMain.handle('smartDjBackground:status', () => smartDjPreAnalyzer.getStatus());
  ipcMain.handle('smartDjBackground:setPaused', (_event, paused: boolean) => {
    if (typeof paused !== 'boolean') throw new Error('Invalid background pause setting');
    return smartDjPreAnalyzer.setPaused(paused);
  });
  ipcMain.handle('smartDjBackground:setEnabled', (_event, enabled: boolean) => {
    if (typeof enabled !== 'boolean') throw new Error('Invalid background analysis setting');
    updateSettings({ smartDjBackgroundAnalysis: enabled });
    return smartDjPreAnalyzer.setEnabled(enabled);
  });
}

export function stopLocalAudioAnalysis(): void {
  smartDjPreAnalyzer.setEnabled(false);
  downloadAudit.cancel();
}
