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

export interface SmartDjSource {
  lufs?: number;
  trackId: string;
  filePath: string;
  duration: number;
  identity?: string;
}

export interface SmartDjCandidate extends SmartDjSource {
  identity: string;
}

export class SmartDjPreAnalyzer {
  private status: SmartDjBackgroundStatus = { phase: 'off', total: 0, analyzed: 0, failed: 0 };
  private running?: AbortController;
  private timer?: ReturnType<typeof setTimeout>;
  private enabled = false;
  private continuous = false;
  private requested?: Iterable<SmartDjSource>;
  private pauses = 0;
  private releaseManualPause?: () => void;
  private cursor?: Iterator<SmartDjSource>;
  private current?: SmartDjSource;
  private seen = new Set<string>();
  private failures = new Set<string>();
  private previousFailures = new Set<string>();

  constructor(private options: {
    list: () => Iterable<SmartDjSource>;
    resolveIdentity?: (path: string) => Promise<string | undefined>;
    isAnalyzed: (candidate: SmartDjCandidate) => boolean | Promise<boolean>;
    analyze: (candidate: SmartDjCandidate, signal: AbortSignal) => Promise<boolean>;
    delay: () => number;
    rescanDelay?: number;
  }) {}

  getStatus(): SmartDjBackgroundStatus {
    const status = { ...this.status };
    if (this.releaseManualPause) status.manuallyPaused = true;
    if (this.enabled && !this.continuous) status.oneShot = true;
    return status;
  }

  setPaused(paused: boolean): SmartDjBackgroundStatus {
    if (paused && this.enabled) this.releaseManualPause ??= this.pause();
    if (!paused) {
      this.releaseManualPause?.();
      this.releaseManualPause = undefined;
    }
    return this.getStatus();
  }

  setEnabled(enabled: boolean): SmartDjBackgroundStatus {
    this.continuous = enabled;
    if (!enabled) this.requested = undefined;
    return this.activate(enabled);
  }

  runOnce(sources: Iterable<SmartDjSource>): SmartDjBackgroundStatus {
    this.requested = sources;
    this.activate(true);
    this.clearTimer();
    if (!this.pauses && !this.running) this.status.phase = 'waiting';
    this.schedule(0);
    return this.getStatus();
  }

  private activate(enabled: boolean): SmartDjBackgroundStatus {
    if (enabled === this.enabled) return this.getStatus();
    this.enabled = enabled;
    this.clearTimer();
    this.failures.clear();
    this.previousFailures.clear();
    if (!enabled) {
      this.setPaused(false);
      this.running?.abort();
      this.cursor = this.current = undefined;
      this.seen.clear();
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

  // Pull one job at a time. Even a fully cached library yields after a small slice.
  private async step(): Promise<void> {
    const controller = new AbortController();
    const { signal } = controller;
    this.running = controller;
    let delay: number | undefined;
    try {
      // Switch passes only between jobs, preserving the single-worker limit and audit pauses.
      if (this.requested) {
        this.cursor = this.requested[Symbol.iterator]();
        this.requested = undefined;
        this.current = undefined;
        this.seen.clear();
        this.previousFailures.clear();
        this.failures.clear();
        this.status = { phase: 'waiting', total: 0, analyzed: 0, failed: 0 };
      }
      if (!this.cursor) {
        this.cursor = this.options.list()[Symbol.iterator]();
        this.status = { phase: 'waiting', total: 0, analyzed: 0, failed: 0 };
      }
      for (let i = 0; i < 32; i++) {
        const entry: SmartDjSource | undefined = this.current ?? this.cursor.next().value;
        if (!entry) {
          this.cursor = undefined;
          this.seen.clear();
          // Retire identities that were removed, replaced or fixed since the previous pass.
          this.previousFailures = this.failures;
          this.failures = new Set();
          this.status.phase = 'complete';
          delay = this.options.rescanDelay ?? 15000;
          return;
        }
        if (this.seen.has(entry.trackId)) continue;
        this.current = entry;
        let identity: string | undefined = entry.identity;
        try {
          if (this.options.resolveIdentity) identity = await this.options.resolveIdentity(entry.filePath);
          if (signal.aborted) return;
          if (!identity) {
            this.current = undefined;
            continue;
          }
          const candidate = { ...entry, identity };
          const check = this.options.isAnalyzed(candidate);
          const cached = typeof check === 'boolean' ? check : await check;
          if (signal.aborted) return;
          if (cached) {
            this.status.analyzed++;
          } else if (this.previousFailures.has(identity) || this.failures.has(identity)) {
            this.failures.add(identity);
            this.status.failed++;
          } else {
            this.status.phase = 'analyzing';
            const success = await this.options.analyze(candidate, signal);
            if (signal.aborted) return;
            if (!success) throw new Error('Analysis unavailable');
            this.status.analyzed++;
          }
        } catch {
          if (signal.aborted) return;
          if (identity) this.failures.add(identity);
          this.status.failed++;
        }
        this.seen.add(entry.trackId);
        this.current = undefined;
        this.status.total++;
        if (this.status.phase === 'analyzing') {
          this.status.phase = 'waiting';
          return;
        }
      }
      delay = 25;
    } catch {
      this.cursor = undefined;
      this.seen.clear();
      delay = this.options.rescanDelay ?? 15000;
    } finally {
      this.running = undefined;
      if (!this.cursor && !this.requested && !this.continuous) this.activate(false);
      else this.schedule(this.requested ? 0 : delay);
    }
  }
}
