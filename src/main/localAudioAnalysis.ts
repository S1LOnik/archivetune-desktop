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
