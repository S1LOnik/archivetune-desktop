import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  auditLabels,
  DEFAULT_AUDIT_CONCURRENCY,
  flaggedCategories,
  formatAuditSummary,
  type BatchAuditSummary,
  type DownloadAuditResult,
} from '../../shared/downloadAudit';

type Entry = {
  filePath: string;
  track: { title: string; artist: string };
  acousticVerdict?: string;
  acousticCutoffHz?: number;
};
type Flag = typeof flaggedCategories[number];
const pageSize = 10;

function formatCutoffKhz(hz: number | null | undefined): string {
  if (typeof hz !== 'number' || !Number.isFinite(hz) || hz <= 0) return '—';
  return `${(hz / 1000).toFixed(1)} kHz`;
}

function formatCutoffRange(summary: BatchAuditSummary): string {
  if (summary.minCutoffHz === null || summary.maxCutoffHz === null) return '—';
  return `${formatCutoffKhz(summary.minCutoffHz)} – ${formatCutoffKhz(summary.maxCutoffHz)}`;
}

function VerdictChips({ summary }: { summary: BatchAuditSummary }) {
  const chips: Array<{ label: string; count: number; tone: string }> = [
    {
      label: 'Authentic Lossless',
      count: summary.authenticLossless,
      tone: 'bg-emerald-500/15 text-emerald-200 border border-emerald-400/20',
    },
    {
      label: 'Upsampled / Transcoded',
      count: summary.upsampledOrTranscoded,
      tone: 'bg-amber-500/15 text-amber-200 border border-amber-400/20',
    },
    {
      label: 'Lossy / Downgraded',
      count: summary.lossyOrDowngraded,
      tone: 'bg-sky-500/15 text-sky-200 border border-sky-400/20',
    },
    {
      label: 'Inconclusive',
      count: summary.inconclusive,
      tone: 'bg-surface-container-high text-on-surface-variant border border-white/10',
    },
    {
      label: 'Failed',
      count: summary.failedCount,
      tone: summary.failedCount > 0
        ? 'bg-error/15 text-error border border-error/25'
        : 'bg-surface-container-high text-on-surface-variant border border-white/10',
    },
  ];

  return (
    <div className="flex flex-wrap gap-2" role="list" aria-label="Audit verdict breakdown">
      {chips.map(chip => (
        <span
          key={chip.label}
          role="listitem"
          className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-medium ${chip.tone}`}
        >
          <span>{chip.label}</span>
          <span className="font-semibold tabular-nums">{chip.count}</span>
        </span>
      ))}
    </div>
  );
}

function FlaggedFilesList({ report, entries }: { report: DownloadAuditResult; entries: Entry[] }) {
  const [filter, setFilter] = useState<Flag | 'all'>('all');
  const [page, setPage] = useState(0);
  const titles = useMemo(
    () => new Map(entries.map(({ filePath, track }) => [filePath, `${track.title} — ${track.artist}`])),
    [entries],
  );
  const files = useMemo(
    () =>
      report.results.filter(file =>
        filter === 'all'
          ? flaggedCategories.some(category => category === file.category)
          : file.category === filter,
      ),
    [report, filter],
  );

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap gap-2" role="group" aria-label="Filter flagged files">
        {(['all', ...flaggedCategories] as const).map(key => (
          <button
            key={key}
            type="button"
            aria-pressed={filter === key}
            onClick={() => { setFilter(key); setPage(0); }}
            className="rounded-full px-3 py-1 text-xs bg-surface-container-high text-on-surface-variant aria-pressed:bg-primary/15 aria-pressed:text-primary"
          >
            {key === 'all' ? 'All flagged' : auditLabels[key]}
          </button>
        ))}
      </div>
      {!files.length && <p className="text-xs text-on-surface-variant">No matching files</p>}
      <ul className="divide-y divide-white/5">
        {files.slice(page * pageSize, (page + 1) * pageSize).map(file => (
          <li key={file.path} className="flex items-center justify-between gap-3 py-1.5 text-xs">
            <span className="truncate text-on-surface" title={file.path}>
              {titles.get(file.path) ?? file.path}
            </span>
            <span className="shrink-0 text-on-surface-variant tabular-nums">
              {auditLabels[file.category]}
              {typeof file.cutoffHz === 'number' && file.cutoffHz > 0 ? ` · ${formatCutoffKhz(file.cutoffHz)}` : ''}
            </span>
          </li>
        ))}
      </ul>
      {files.length > pageSize && (
        <div className="flex items-center gap-3 text-xs text-on-surface-variant">
          <button
            type="button"
            disabled={!page}
            className="text-primary disabled:opacity-40"
            onClick={() => setPage(page - 1)}
          >
            Previous
          </button>
          <span>{page + 1} of {Math.ceil(files.length / pageSize)}</span>
          <button
            type="button"
            disabled={(page + 1) * pageSize >= files.length}
            className="text-primary disabled:opacity-40"
            onClick={() => setPage(page + 1)}
          >
            Next
          </button>
        </div>
      )}
    </div>
  );
}

function BatchAuditDialog({
  report,
  entries,
  onClose,
}: {
  report: DownloadAuditResult;
  entries: Entry[];
  onClose: () => void;
}) {
  const { batchSummary } = report;
  const losslessPct = `${Math.round(batchSummary.genuineLosslessRatio * 100)}%`;
  const cachedCount = report.results.filter(file => file.cached).length;
  const flagged = flaggedCategories.reduce((n, key) => n + report.summary[key], 0);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Offline Acoustic Audit Summary"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-md p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-2xl rounded-3xl bg-surface-container p-6 shadow-2xl border border-white/10 space-y-5 max-h-[85vh] overflow-y-auto"
        onClick={event => event.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-4">
          <div>
            <h2 className="text-lg font-bold text-on-surface">Offline Acoustic Audit Summary</h2>
            <p className="text-xs text-on-surface-variant mt-0.5">
              {report.cancelled ? 'Partial batch results' : 'Batch scan complete'} · {batchSummary.totalTracks} tracks analyzed
              {cachedCount > 0 ? ` (${cachedCount} cached)` : ''}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-full bg-surface-container-high px-3 py-1.5 text-xs font-medium text-on-surface hover:bg-white/10"
          >
            Close
          </button>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
          <div className="rounded-2xl bg-surface-container-high p-3">
            <div className="text-[11px] text-on-surface-variant">Genuine Lossless</div>
            <div className="text-lg font-bold text-emerald-200 tabular-nums mt-0.5">{losslessPct}</div>
          </div>
          <div className="rounded-2xl bg-surface-container-high p-3">
            <div className="text-[11px] text-on-surface-variant">Median Cutoff</div>
            <div className="text-lg font-bold text-on-surface tabular-nums mt-0.5">
              {formatCutoffKhz(batchSummary.medianCutoffHz)}
            </div>
          </div>
          <div className="rounded-2xl bg-surface-container-high p-3">
            <div className="text-[11px] text-on-surface-variant">Cutoff Range</div>
            <div className="text-sm font-semibold text-on-surface tabular-nums mt-1">
              {formatCutoffRange(batchSummary)}
            </div>
          </div>
          <div className="rounded-2xl bg-surface-container-high p-3">
            <div className="text-[11px] text-on-surface-variant">Flagged / Failed</div>
            <div className="text-lg font-bold text-amber-200 tabular-nums mt-0.5">
              {batchSummary.upsampledOrTranscoded + batchSummary.failedCount}
            </div>
          </div>
        </div>

        <VerdictChips summary={batchSummary} />

        {flagged > 0 ? (
          <div className="rounded-2xl bg-surface-container-high p-4 space-y-3">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-on-surface-variant">
              Flagged Tracks ({flagged})
            </h3>
            <FlaggedFilesList report={report} entries={entries} />
          </div>
        ) : (
          <p className="rounded-2xl bg-emerald-500/10 text-emerald-200 px-4 py-3 text-xs font-medium">
            No upsampled, transcoded, or failed offline tracks detected.
          </p>
        )}
      </div>
    </div>
  );
}

function AuditSummary({
  report,
  entries,
  onOpenDialog,
}: {
  report: DownloadAuditResult;
  entries: Entry[];
  onOpenDialog: () => void;
}) {
  const { batchSummary } = report;
  const flagged = flaggedCategories.reduce((n, key) => n + report.summary[key], 0);
  const losslessPct = Math.round(batchSummary.genuineLosslessRatio * 100);
  const cachedCount = report.results.filter(file => file.cached).length;

  return (
    <div className="rounded-2xl bg-surface-container p-4 space-y-3 text-xs border border-white/5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="space-y-0.5">
          <p role="status" className="text-sm font-semibold text-on-surface">
            {report.cancelled && 'Partial results · '}
            {batchSummary.totalTracks} tracks · {losslessPct}% genuine lossless
            {batchSummary.medianCutoffHz !== null ? ` · Median cutoff ${formatCutoffKhz(batchSummary.medianCutoffHz)}` : ''}
          </p>
          <p className="text-xs text-on-surface-variant">
            {formatAuditSummary(report.summary)}
            {cachedCount > 0 ? ` · ${cachedCount} cached` : ''}
          </p>
        </div>
        <button
          type="button"
          onClick={onOpenDialog}
          className="rounded-full bg-surface-container-high px-3 py-1.5 text-xs font-semibold text-primary hover:bg-white/10"
        >
          View Summary Dialog
        </button>
      </div>

      <VerdictChips summary={batchSummary} />

      {flagged > 0 && (
        <details>
          <summary className="cursor-pointer text-primary font-semibold">
            Flagged files ({flagged})
          </summary>
          <div className="mt-2">
            <FlaggedFilesList report={report} entries={entries} />
          </div>
        </details>
      )}
    </div>
  );
}

export default function OfflineAudit({ entries, reload }: { entries: Entry[]; reload: () => Promise<void> }) {
  const offline = window.electronAPI.offline;
  const queryClient = useQueryClient();
  const forceNextRef = useRef(false);
  const [dialogOpen, setDialogOpen] = useState(false);

  // Keep the in-flight request and last report across Library tab changes.
  const audit = useQuery({
    queryKey: ['offline', 'batchAudit'],
    networkMode: 'always',
    queryFn: () => {
      const force = forceNextRef.current;
      forceNextRef.current = false;
      return offline.auditDownloadsBatch(
        entries.map(entry => entry.filePath),
        DEFAULT_AUDIT_CONCURRENCY,
        force ? { force: true } : undefined,
      );
    },
    enabled: false,
    retry: false,
  });
  const progress = useQuery({
    queryKey: ['offline', 'auditStatus'],
    networkMode: 'always',
    queryFn: () => offline.auditStatus(),
    staleTime: 0,
    refetchInterval: query => (audit.isFetching || query.state.data?.phase === 'running' ? 500 : false),
  });
  const [cancelError, setCancelError] = useState(false);
  const status = progress.data;
  const scanning = status?.phase === 'running' || (audit.isFetching && status?.phase !== 'cancelled');
  const { refetch: refresh } = progress;
  useEffect(() => {
    if (audit.isFetching) void refresh();
    else if (audit.data) {
      void refresh();
      void reload();
    }
  }, [audit.isFetching, audit.data, refresh, reload]);

  const startBatch = async (force: boolean) => {
    setCancelError(false);
    forceNextRef.current = force;
    await queryClient.resetQueries({ queryKey: ['offline', 'batchAudit'], exact: true }).catch(() => {});
    await audit.refetch({ cancelRefetch: false });
  };

  const update = async () => {
    setCancelError(false);
    if (!scanning) {
      await startBatch(false);
      return;
    }
    try {
      await offline.cancelAudit();
      await refresh();
    } catch {
      setCancelError(true);
    }
  };

  const progressRatio = status && status.total > 0
    ? Math.min(100, Math.round((status.scanned / status.total) * 100))
    : 0;

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-3">
        <button
          type="button"
          onClick={() => void update()}
          disabled={!status || (!scanning && (audit.isFetching || !entries.length))}
          className="rounded-full bg-primary px-4 py-2 text-sm font-semibold text-on-primary disabled:opacity-40"
        >
          {scanning ? 'Cancel Audit' : 'Audit Offline Library'}
        </button>
        {!scanning && entries.length > 0 && (
          <button
            type="button"
            onClick={() => void startBatch(true)}
            disabled={!status || audit.isFetching}
            className="rounded-full bg-surface-container-high px-3.5 py-2 text-xs font-medium text-on-surface hover:bg-white/10 disabled:opacity-40"
          >
            Re-audit All
          </button>
        )}
        {status && status.phase !== 'idle' && (
          <p role="status" className="text-sm text-on-surface-variant tabular-nums">
            {status.phase === 'cancelled' && 'Audit cancelled · '}
            {status.scanned} of {status.total} scanned
            {status.failed > 0 && ` · ${status.failed} failed`}
          </p>
        )}
      </div>

      {scanning && status && status.total > 0 && (
        <div
          className="h-1.5 w-full max-w-md overflow-hidden rounded-full bg-surface-container-high"
          role="progressbar"
          aria-valuemin={0}
          aria-valuemax={status.total}
          aria-valuenow={status.scanned}
          aria-label="Offline audit progress"
        >
          <div
            className="h-full rounded-full bg-primary transition-[width] duration-200"
            style={{ width: `${progressRatio}%` }}
          />
        </div>
      )}

      {(cancelError || audit.isError || progress.isError) && (
        <p role="alert" className="text-sm text-error">Could not update the offline audit</p>
      )}

      {audit.isSuccess && !audit.isFetching && audit.data && (
        <>
          <AuditSummary
            report={audit.data}
            entries={entries}
            onOpenDialog={() => setDialogOpen(true)}
          />
          {dialogOpen && (
            <BatchAuditDialog
              report={audit.data}
              entries={entries}
              onClose={() => setDialogOpen(false)}
            />
          )}
        </>
      )}
    </div>
  );
}
