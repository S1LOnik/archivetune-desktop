import { setImmediate as yieldToPlayer } from 'node:timers/promises';
import { audioFileStamp } from './audioFileIdentity';
import { downloadVerdict, type AcousticAuditVerdict, type DownloadAudit } from '../shared/acousticAudit';
import { ipcMain } from 'electron';
import { DownloadAuditBatch, SmartDjPreAnalyzer, type SmartDjCandidate } from './backgroundAudioAnalysis';
import { autoSet, profiles, type Profile } from '../shared/autoSet';
import { getAutomixAnalysis, analyzeAudioForAutomix, auditTrackAcousticQuality, hasLocalAutomixAnalysis, localAudioIdentity } from './automix';
import { getDb, updateSettings } from './db';
import { getOfflineLibrary, type OfflineEntry } from './offline';
import { getPlaybackCache } from './playbackCache';

let isPlaying = () => false;

async function listCandidates(signal: AbortSignal): Promise<SmartDjCandidate[]> {
  const candidates = new Map<string, SmartDjCandidate>();
  const files = [
    ...getOfflineLibrary().list(),
    ...getDb().localTracks.map(track => ({ track, filePath: track.path })),
    ...getPlaybackCache().list(),
  ];
  for (const [index, { track, filePath }] of files.entries()) {
    if (index && index % 32 === 0) await yieldToPlayer();
    if (signal.aborted || isPlaying()) break;
    if (!filePath) continue;
    if (candidates.has(track.id)) continue;
    const identity = localAudioIdentity(filePath);
    if (identity) candidates.set(track.id, { trackId: track.id, filePath, duration: track.duration, identity });
  }
  return [...candidates.values()];
}

export const smartDjPreAnalyzer = new SmartDjPreAnalyzer({
  list: listCandidates,
  isAnalyzed: candidate => hasLocalAutomixAnalysis(candidate.trackId, candidate.identity),
  analyze: async (candidate, signal) =>
    !!await analyzeAudioForAutomix(candidate.trackId, candidate.filePath, candidate.duration, signal, true),
  busy: () => isPlaying(),
  delay: () => isPlaying() ? 5000 : 1500,
});

const downloadAudit = new DownloadAuditBatch<OfflineEntry, { verdict: AcousticAuditVerdict; audit: DownloadAudit }>({
  list: () => getOfflineLibrary().list().filter(entry => !entry.audit),
  delay: () => isPlaying() ? 2000 : 250,
  audit: async (entry, signal) => {
    const stamp = audioFileStamp(entry.filePath);
    if (!stamp) return;
    const result = await auditTrackAcousticQuality(entry.filePath, signal);
    if (!result || signal.aborted) return;
    return {
      verdict: result.verdict,
      audit: {
        ...stamp, verdict: downloadVerdict(result), sampleRate: result.sampleRate,
        bitDepth: result.bitDepth || null, cutoffHz: result.cutoffHz, scannedAt: Date.now(),
      },
    };
  },
  save: (entry, verdict) => getOfflineLibrary().recordAcousticVerdict(entry, verdict),
  pauseOtherAnalysis: () => smartDjPreAnalyzer.pause(),
});

export function setupLocalAudioAnalysisIPC(readPlaying: () => boolean): void {
  isPlaying = readPlaying;
  smartDjPreAnalyzer.setEnabled(getDb().settings.smartDjBackgroundAnalysis === true);
  ipcMain.handle('offline:auditStatus', () => downloadAudit.getStatus());
  ipcMain.handle('offline:startAudit', () => downloadAudit.start());
  ipcMain.handle('offline:cancelAudit', () => downloadAudit.cancel());
  ipcMain.handle('smartDjBackground:autoSet', async (_event, profile: Profile) => {
    if (!Object.hasOwn(profiles, profile)) throw new Error('Invalid Auto-Set');
    const files = [...getOfflineLibrary().list(),
      ...getDb().localTracks.map(track => ({ track, filePath: track.path })),
      ...getPlaybackCache().list()];
    const seen = new Set<string>();
    const pool = [];
    for (const [i, { track, filePath }] of files.entries()) {
      if (i % 32 === 0) await yieldToPlayer();
      if (!filePath || seen.has(track.id)) continue;
      const analysis = getAutomixAnalysis(track.id);
      if (!analysis?.isUsable || !analysis.localFileIdentity || analysis.localFileIdentity !== localAudioIdentity(filePath)) continue;
      seen.add(track.id);
      pool.push({ ...analysis, track: { ...track, path: filePath, source: 'local' } });
    }
    return autoSet(profile, pool).map(item => item.track);
  });
  ipcMain.handle('smartDjBackground:status', () => smartDjPreAnalyzer.getStatus());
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
