import type { AcousticAuditResult, AcousticAuditVerdict } from '../shared/acousticAudit';
import { auditCategory, type AuditFile, type DownloadAuditResult } from '../shared/downloadAudit';
import type { DownloadAuditStatus, SmartDjBackgroundStatus } from '../shared/localAudioAnalysis';

export class DownloadAuditBatch<Entry extends { filePath: string }> {
  private status: DownloadAuditStatus = { phase: 'idle', total: 0, scanned: 0, failed: 0 };
  private controller?: AbortController;

  constructor(private options: {
    list: () => Entry[];
    identity: (path: string) => string | undefined;
    native: (paths: string[], limit: number, signal: AbortSignal) => Promise<(AcousticAuditResult | null)[] | null>;
    audit: (path: string, signal: AbortSignal) => Promise<AcousticAuditResult | null>;
    save: (updates: Map<Entry, AcousticAuditVerdict>) => void;
    pauseOtherAnalysis?: () => () => void;
  }) {}

  getStatus(): DownloadAuditStatus { return { ...this.status }; }

  start(): DownloadAuditStatus {
    if (!this.controller) {
      void this.scan(this.options.list(), 2).catch(() => { this.status.phase = 'cancelled'; });
    }
    return this.getStatus();
  }

  auditDownloadsBatch(paths: string[], maxParallel = 2): Promise<DownloadAuditResult> {
    if (this.controller) throw new Error('An offline audit is already running');
    if (!Array.isArray(paths)) throw new Error('Expected downloaded file paths');
    const library = new Map(this.options.list().map(entry => [entry.filePath, entry]));
    const entries = paths.map(path => {
      const entry = library.get(path);
      if (!entry) throw new Error('Only saved downloads can be audited');
      return entry;
    });
    const limit = Number.isFinite(maxParallel) ? Math.min(4, Math.max(1, Math.trunc(maxParallel))) : 2;
    return this.scan(entries, limit);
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
    const original = paths.map(path => this.options.identity(path));
    let native: (AcousticAuditResult | null)[] | null = null;
    try { native = await this.options.native(paths, limit, signal); }
    catch { /* Older addons and failed workers can use the per-file decoder. */ }
    if (signal.aborted) return [];
    const reports = await Promise.all(paths.map(async (path, index) => {
      if (!original[index]) return null;
      if (native?.[index]) return native[index];
      try { return await this.options.audit(path, signal); }
      catch { return null; }
    }));
    if (signal.aborted) return [];
    const updates = new Map<Entry, AcousticAuditVerdict>();
    const files = group.map((entry, index): AuditFile => {
      const path = entry.filePath;
      const report = original[index] === this.options.identity(path) ? reports[index] : null;
      const category = auditCategory(report);
      if (!report || category === 'errors') return { path, category: 'errors', verdict: 'ERROR' };
      updates.set(entry, report.verdict);
      return { path, category, verdict: report.verdict };
    });
    try { this.options.save(updates); }
    catch {
      for (const file of files) {
        file.category = 'errors';
        file.verdict = 'ERROR';
      }
    }
    return files;
  }

  private async scan(entries: Entry[], limit: number): Promise<DownloadAuditResult> {
    const result: DownloadAuditResult = {
      results: [], cancelled: false,
      summary: { genuineHiRes: 0, genuineCd: 0, upscaledLossy: 0, transcoded: 0, highQualityLossy: 0, errors: 0 },
    };
    this.status = { phase: entries.length ? 'running' : 'completed', total: entries.length, scanned: 0, failed: 0 };
    if (!entries.length) return result;
    this.controller = new AbortController();
    const { signal } = this.controller;
    const resume = this.options.pauseOtherAnalysis?.();
    try {
      // Core is blocking and has no progress callback. Bound each worker job to one group.
      for (let i = 0; i < entries.length && !signal.aborted; i += limit) {
        const files = await this.auditGroup(entries.slice(i, i + limit), limit, signal);
        for (const file of files) {
          result.results.push(file);
          result.summary[file.category]++;
        }
        this.status.scanned = result.results.length;
        this.status.failed = result.summary.errors;
      }
      result.cancelled = signal.aborted;
      if (!signal.aborted) this.status.phase = 'completed';
      return result;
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
