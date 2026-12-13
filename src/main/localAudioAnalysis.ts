import { isAbsolute } from 'node:path';
import { cachedLyricsLookup } from './lyrics';
import { libraryHealth, uniqueTracks, type AuditedTrack, type HealthTrack } from '../shared/libraryHealth';
import { runAudioDsp } from './audioDspClient';
import { ipcMain } from 'electron';
import { DownloadAuditBatch, SmartDjPreAnalyzer, type SmartDjSource } from './backgroundAudioAnalysis';
import { analyzeAudioForAutomix, auditTrackAcousticQuality, hasBackgroundAnalysis, readLocalIdentity, localAudioIdentity } from './automix';
import { getDb, updateSettings } from './db';
import { getOfflineLibrary, type OfflineEntry } from './offline';
import { getPlaybackCache } from './playbackCache';

let isPlaying = () => false;

function* listCandidates(): Iterable<SmartDjSource> {
  for (const library of [getOfflineLibrary(), getPlaybackCache()]) {
    for (const { track, filePath } of library.analysisEntries()) {
      yield { trackId: track.id, filePath, duration: track.duration };
    }
  }
}

function availableSources() {
  const sources = new Map<string, SmartDjSource>();
  // Folder imports use paths as IDs, individually added files use hashed IDs.
  for (const track of getDb().localTracks) {
    if (track.source === 'local' && track.path && isAbsolute(track.path)) {
      sources.set(track.id, { trackId: track.id, filePath: track.path, duration: track.duration });
    }
  }
  for (const entry of listCandidates()) {
    if (!sources.has(entry.trackId)) sources.set(entry.trackId, entry);
  }
  return sources;
}

async function auditLibrary(loaded: HealthTrack[]) {
  const tracks = uniqueTracks([...loaded, ...getOfflineLibrary().list().map(({ track }) => track)]);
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
  list: listCandidates,
  resolveIdentity: readLocalIdentity,
  isAnalyzed: candidate => hasBackgroundAnalysis(candidate.trackId, candidate.identity),
  analyze: async (candidate, signal) =>
    !!await analyzeAudioForAutomix(candidate.trackId, candidate.filePath, candidate.duration, signal, true),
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
