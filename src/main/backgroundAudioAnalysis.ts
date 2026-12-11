import type { AcousticAuditVerdict } from '../shared/acousticAudit';
import type { DownloadAuditStatus, SmartDjBackgroundStatus } from '../shared/localAudioAnalysis';

export class DownloadAuditBatch<Entry> {
  private status: DownloadAuditStatus = { phase: 'idle', total: 0, scanned: 0, failed: 0 };
  private controller?: AbortController;

  constructor(private options: {
    list: () => Entry[];
    audit: (entry: Entry, signal: AbortSignal) => Promise<AcousticAuditVerdict | undefined>;
    save: (entry: Entry, verdict: AcousticAuditVerdict) => boolean;
    pauseOtherAnalysis?: () => () => void;
  }) {}

  getStatus(): DownloadAuditStatus { return { ...this.status }; }

  start(): DownloadAuditStatus {
    if (this.controller) return this.getStatus();
    const entries = this.options.list();
    this.status = { phase: entries.length ? 'running' : 'completed', total: entries.length, scanned: 0, failed: 0 };
    if (entries.length) {
      const controller = new AbortController();
      this.controller = controller;
      void this.scan(entries, controller.signal);
    }
    return this.getStatus();
  }

  cancel(): DownloadAuditStatus {
    if (this.status.phase === 'running') {
      this.status.phase = 'cancelled';
      this.controller?.abort();
    }
    return this.getStatus();
  }

  private async scan(entries: Entry[], signal: AbortSignal): Promise<void> {
    const resume = this.options.pauseOtherAnalysis?.();
    try {
      for (const entry of entries) {
        let saved = false;
        try {
          const verdict = await this.options.audit(entry, signal);
          if (verdict && !signal.aborted) saved = this.options.save(entry, verdict);
        } catch { /* Leave the existing verdict in place if this scan fails. */ }
        if (signal.aborted) break;
        this.status.scanned++;
        if (!saved) this.status.failed++;
      }
      if (!signal.aborted) this.status.phase = 'completed';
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
