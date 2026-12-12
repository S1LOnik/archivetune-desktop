import { setImmediate as yieldToPlayer, setTimeout as wait } from 'node:timers/promises';
import type { DownloadAuditStatus, SmartDjBackgroundStatus } from '../shared/localAudioAnalysis';

export class DownloadAuditBatch<Entry, Result> {
  private status: DownloadAuditStatus = { phase: 'idle', total: 0, scanned: 0, failed: 0 };
  private controller?: AbortController;

  constructor(private options: {
    list: () => Entry[];
    audit: (entry: Entry, signal: AbortSignal) => Promise<Result | undefined>;
    save: (entry: Entry, verdict: Result) => boolean;
    delay?: () => number;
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
        if (this.status.scanned && this.options.delay) {
          await wait(this.options.delay(), undefined, { signal }).catch(() => {});
        }
        if (signal.aborted) break;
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
  private pending: SmartDjCandidate[] = [];

  constructor(private options: {
    list: (signal: AbortSignal) => SmartDjCandidate[] | Promise<SmartDjCandidate[]>;
    busy?: () => boolean;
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
    this.pending = [];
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
    if (this.options.busy?.()) {
      this.status.phase = 'paused';
      this.schedule();
      return;
    }
    const controller = new AbortController();
    const { signal } = controller;
    this.running = controller;
    let nextDelay: number | undefined;
    try {
      // Take one snapshot per pass. Avoid re-reading the entire library for each track.
      if (!this.pending.length) {
        const list = this.options.list(signal);
        const entries = Array.isArray(list) ? list : await list;
        if (signal.aborted) return;
        const pending: SmartDjCandidate[] = [];
        for (const [index, entry] of entries.entries()) {
          if (index && index % 32 === 0) await yieldToPlayer();
          if (signal.aborted || this.options.busy?.()) return;
          if (!this.options.isAnalyzed(entry)) pending.push(entry);
        }
        this.pending = pending.reverse();
        this.status = { phase: 'waiting', total: entries.length, analyzed: entries.length - this.pending.length, failed: 0 };
      }
      while (this.pending.length) {
        if (this.options.busy?.()) {
          this.status.phase = 'paused';
          return;
        }
        const candidate = this.pending[this.pending.length - 1];
        if (this.options.isAnalyzed(candidate)) {
          this.pending.pop();
          this.status.analyzed++;
          continue;
        }
        this.status.phase = 'analyzing';
        let analyzed = false;
        try { analyzed = await this.options.analyze(candidate, signal); }
        catch { /* Retry failed files on a later pass. */ }
        if (signal.aborted) return;
        this.pending.pop();
        if (analyzed) this.status.analyzed++;
        else this.status.failed++;
        this.status.phase = 'waiting';
        if (this.pending.length) return;
      }
      this.status.phase = 'complete';
      nextDelay = this.options.rescanDelay ?? 15000;
    } catch {
      nextDelay = this.options.rescanDelay ?? 15000;
    } finally {
      this.running = undefined;
      this.schedule(nextDelay);
    }
  }
}
