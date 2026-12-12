import type { AcousticAuditResult, AcousticAuditVerdict } from '../shared/acousticAudit';
import {
  auditCategory,
  clampAuditConcurrency,
  createEmptyAuditSummary,
  DEFAULT_AUDIT_CONCURRENCY,
  summarizeBatchAudit,
  type AuditFile,
  type DownloadAuditResult,
} from '../shared/downloadAudit';
import type { DownloadAuditStatus, SmartDjBackgroundStatus } from '../shared/localAudioAnalysis';

export interface AuditableOfflineEntry {
  filePath: string;
  acousticVerdict?: AcousticAuditVerdict;
  acousticCutoffHz?: number;
  acousticSampleRate?: number;
  acousticBitDepth?: number;
  acousticIdentity?: string;
}

export interface OfflineAuditDetailUpdate {
  verdict: AcousticAuditVerdict;
  report: AcousticAuditResult;
  identity?: string;
}

export interface BatchAuditRunOptions {
  force?: boolean;
}

function cachedAuditFile<Entry extends AuditableOfflineEntry>(
  entry: Entry,
  currentIdentity: string | undefined,
): AuditFile | null {
  if (!entry.acousticVerdict || !currentIdentity) return null;
  if (entry.acousticIdentity !== undefined && entry.acousticIdentity !== currentIdentity) {
    return null;
  }
  const category = auditCategory({
    verdict: entry.acousticVerdict,
    sampleRate: entry.acousticSampleRate ?? 44100,
    bitDepth: entry.acousticBitDepth,
  });
  return {
    path: entry.filePath,
    verdict: entry.acousticVerdict,
    category,
    cutoffHz: entry.acousticCutoffHz,
    cached: true,
  };
}

export class DownloadAuditBatch<Entry extends AuditableOfflineEntry> {
  private status: DownloadAuditStatus = { phase: 'idle', total: 0, scanned: 0, failed: 0 };
  private controller?: AbortController;

  constructor(private options: {
    list: () => Entry[];
    identity: (path: string) => string | undefined;
    native: (paths: string[], limit: number, signal: AbortSignal) => Promise<(AcousticAuditResult | null)[] | null>;
    audit: (path: string, signal: AbortSignal) => Promise<AcousticAuditResult | null>;
    save: (updates: Map<Entry, AcousticAuditVerdict>) => void;
    saveDetails?: (updates: Map<Entry, OfflineAuditDetailUpdate>) => void;
    pauseOtherAnalysis?: () => () => void;
  }) {}

  getStatus(): DownloadAuditStatus { return { ...this.status }; }

  start(options?: BatchAuditRunOptions): DownloadAuditStatus {
    if (!this.controller) {
      void this.scan(this.options.list(), DEFAULT_AUDIT_CONCURRENCY, options).catch(() => {
        this.status.phase = 'cancelled';
      });
    }
    return this.getStatus();
  }

  auditDownloadsBatch(
    paths: string[],
    maxParallel = DEFAULT_AUDIT_CONCURRENCY,
    options?: BatchAuditRunOptions,
  ): Promise<DownloadAuditResult> {
    if (this.controller) throw new Error('An offline audit is already running');
    if (!Array.isArray(paths)) throw new Error('Expected downloaded file paths');
    const library = new Map(this.options.list().map(entry => [entry.filePath, entry]));
    const entries = paths.map(path => {
      const entry = library.get(path);
      if (!entry) throw new Error('Only saved downloads can be audited');
      return entry;
    });
    const limit = clampAuditConcurrency(maxParallel);
    return this.scan(entries, limit, options);
  }

  cancel(): DownloadAuditStatus {
    if (this.status.phase === 'running') {
      this.status.phase = 'cancelled';
      this.controller?.abort();
    }
    return this.getStatus();
  }

  private async auditGroup(group: Entry[], limit: number, signal: AbortSignal): Promise<AuditFile[]> {
    const paths = group.map(entry => entry.filePath);
    const original = paths.map(path => {
      try { return this.options.identity(path); }
      catch { return undefined; }
    });
    let native: (AcousticAuditResult | null)[] | null = null;
    try { native = await this.options.native(paths, limit, signal); }
    catch { /* Older addons and failed workers can use the per-file decoder. */ }
    if (signal.aborted) return [];
    const errors = new Array<string | undefined>(paths.length);
    const reports = await Promise.all(paths.map(async (path, index) => {
      if (!original[index]) {
        errors[index] = 'Offline audio file missing or unreadable';
        return null;
      }
      if (native?.[index]) return native[index];
      try {
        const report = await this.options.audit(path, signal);
        if (!report) errors[index] = 'Could not decode offline audio';
        return report;
      } catch (err) {
        errors[index] = err instanceof Error ? err.message : 'Acoustic audit failed';
        return null;
      }
    }));
    if (signal.aborted) return [];
    const updates = new Map<Entry, AcousticAuditVerdict>();
    const detailUpdates = new Map<Entry, OfflineAuditDetailUpdate>();
    const files = group.map((entry, index): AuditFile => {
      const path = entry.filePath;
      let latestIdentity: string | undefined;
      try { latestIdentity = this.options.identity(path); }
      catch { latestIdentity = undefined; }
      const sameIdentity = Boolean(original[index]) && original[index] === latestIdentity;
      const report = sameIdentity ? reports[index] : null;
      if (!report) {
        return {
          path,
          category: 'errors',
          verdict: 'ERROR',
          error: sameIdentity ? (errors[index] ?? 'Acoustic audit failed') : 'File changed during audit',
        };
      }
      const category = auditCategory(report);
      if (report.verdict === 'UNKNOWN') {
        return { path, category: 'errors', verdict: 'UNKNOWN', cutoffHz: report.cutoffHz };
      }
      if (category === 'errors') {
        return { path, category: 'errors', verdict: 'ERROR', error: 'Unrecognized audit verdict' };
      }
      updates.set(entry, report.verdict);
      detailUpdates.set(entry, { verdict: report.verdict, report, identity: latestIdentity });
      return { path, category, verdict: report.verdict, cutoffHz: report.cutoffHz, cached: false };
    });
    if (updates.size > 0) {
      try {
        this.options.save(updates);
        this.options.saveDetails?.(detailUpdates);
      } catch {
        for (const file of files) {
          file.category = 'errors';
          file.verdict = 'ERROR';
          file.error = 'Failed to persist audit verdict';
        }
      }
    }
    return files;
  }

  private async scan(
    entries: Entry[],
    limit: number,
    options?: BatchAuditRunOptions,
  ): Promise<DownloadAuditResult> {
    const summary = createEmptyAuditSummary();
    this.status = { phase: entries.length ? 'running' : 'completed', total: entries.length, scanned: 0, failed: 0 };
    if (!entries.length) {
      return { results: [], summary, batchSummary: summarizeBatchAudit([]), cancelled: false };
    }
    this.controller = new AbortController();
    const { signal } = this.controller;
    const resume = this.options.pauseOtherAnalysis?.();
    const resultsByIndex: Array<AuditFile | undefined> = new Array(entries.length);
    try {
      const pending: Array<{ index: number; entry: Entry }> = [];
      for (let i = 0; i < entries.length; i++) {
        const entry = entries[i];
        let identity: string | undefined;
        try { identity = this.options.identity(entry.filePath); }
        catch { identity = undefined; }
        const cached = options?.force ? null : cachedAuditFile(entry, identity);
        if (cached) {
          resultsByIndex[i] = cached;
          summary[cached.category]++;
          this.status.scanned++;
          if (cached.category === 'errors') this.status.failed++;
        } else {
          pending.push({ index: i, entry });
        }
      }

      // Core is blocking and has no progress callback. Bound each worker job to one group.
      for (let i = 0; i < pending.length && !signal.aborted; i += limit) {
        const chunk = pending.slice(i, i + limit);
        const files = await this.auditGroup(chunk.map(item => item.entry), limit, signal);
        if (signal.aborted && files.length === 0) break;
        files.forEach((file, offset) => {
          resultsByIndex[chunk[offset].index] = file;
          summary[file.category]++;
          if (file.category === 'errors') this.status.failed++;
        });
        this.status.scanned = resultsByIndex.filter(Boolean).length;
      }

      const results = resultsByIndex.filter((item): item is AuditFile => item !== undefined);
      if (!signal.aborted) this.status.phase = 'completed';
      return {
        results,
        summary,
        batchSummary: summarizeBatchAudit(results),
        cancelled: signal.aborted,
      };
    } catch (error) {
      this.status.phase = 'cancelled';
      throw error;
    } finally {
      this.controller = undefined;
      resume?.();
    }
  }
}

export interface SmartDjCandidate {
  trackId: string;
  filePath: string;
  duration: number;
  identity: string;
}

export class SmartDjPreAnalyzer {
  private status: SmartDjBackgroundStatus = { phase: 'off', total: 0, analyzed: 0, failed: 0 };
  private running?: AbortController;
  private timer?: ReturnType<typeof setTimeout>;
  private enabled = false;
  private pauses = 0;
  private failures = new Set<string>();

  constructor(private options: {
    list: () => SmartDjCandidate[];
    isAnalyzed: (candidate: SmartDjCandidate) => boolean;
    analyze: (candidate: SmartDjCandidate, signal: AbortSignal) => Promise<boolean>;
    delay: () => number;
    rescanDelay?: number;
  }) {}

  getStatus(): SmartDjBackgroundStatus { return { ...this.status }; }

  setEnabled(enabled: boolean): SmartDjBackgroundStatus {
    if (enabled === this.enabled) return this.getStatus();
    this.enabled = enabled;
    this.clearTimer();
    this.failures.clear();
    if (!enabled) {
      this.running?.abort();
      this.status = { phase: 'off', total: 0, analyzed: 0, failed: 0 };
    } else {
      this.status.phase = this.pauses ? 'paused' : 'waiting';
      this.schedule();
    }
    return this.getStatus();
  }

  pause(): () => void {
    this.pauses++;
    this.clearTimer();
    this.running?.abort();
    if (this.enabled) this.status.phase = 'paused';
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.pauses--;
      if (!this.enabled || this.pauses) return;
      this.status.phase = 'waiting';
      this.schedule();
    };
  }

  private clearTimer(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
  }

  private schedule(delay = this.options.delay()): void {
    if (!this.enabled || this.pauses || this.running || this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      void this.step();
    }, delay);
    this.timer.unref?.();
  }

  private async step(): Promise<void> {
    let entries: SmartDjCandidate[];
    try { entries = this.options.list(); }
    catch {
      this.schedule(this.options.rescanDelay ?? 15000);
      return;
    }
    const identities = new Set(entries.map(entry => entry.identity));
    for (const identity of this.failures) {
      if (!identities.has(identity)) this.failures.delete(identity);
    }
    const remaining = entries.filter(entry => !this.options.isAnalyzed(entry));
    const candidate = remaining.find(entry => !this.failures.has(entry.identity));
    this.status = {
      phase: candidate ? 'analyzing' : 'complete',
      total: entries.length,
      analyzed: entries.length - remaining.length,
      failed: remaining.filter(entry => this.failures.has(entry.identity)).length,
    };
    if (!candidate) {
      this.schedule(this.options.rescanDelay ?? 15000);
      return;
    }
    const controller = new AbortController();
    this.running = controller;
    let analyzed = false;
    try { analyzed = await this.options.analyze(candidate, controller.signal); }
    catch { /* The next file can still be analyzed. */ }
    this.running = undefined;
    if (!controller.signal.aborted) {
      this.status.phase = 'waiting';
      if (analyzed) this.status.analyzed++;
      else {
        this.failures.add(candidate.identity);
        this.status.failed++;
      }
    }
    this.schedule();
  }
}
