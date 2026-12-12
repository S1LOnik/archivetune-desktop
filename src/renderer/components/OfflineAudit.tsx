import React, { useEffect, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { auditLabels, flaggedCategories, formatAuditSummary, type DownloadAuditResult } from '../../shared/downloadAudit';

type Entry = { filePath: string; track: { title: string; artist: string } };
type Flag = typeof flaggedCategories[number];
const pageSize = 10;

function AuditSummary({ report, entries }: { report: DownloadAuditResult; entries: Entry[] }) {
  const [filter, setFilter] = useState<Flag | 'all'>('all');
  const [page, setPage] = useState(0);
  const titles = useMemo(() => new Map(entries.map(({ filePath, track }) =>
    [filePath, `${track.title} — ${track.artist}`])), [entries]);
  const files = useMemo(() => report.results.filter(file => filter === 'all'
    ? flaggedCategories.some(category => category === file.category)
    : file.category === filter), [report, filter]);
  const flagged = flaggedCategories.reduce((n, key) => n + report.summary[key], 0);
  return <div className="space-y-2 text-xs">
    <p role="status" className="inline-block rounded-2xl bg-surface-container px-4 py-2">
      {report.cancelled && 'Partial results · '}{formatAuditSummary(report.summary)}
    </p>
    {flagged > 0 && <details>
      <summary className="cursor-pointer text-primary font-semibold">Flagged files ({flagged})</summary>
      <div className="flex flex-wrap gap-2 my-2" role="group" aria-label="Filter flagged files">
        {(['all', ...flaggedCategories] as const).map(key =>
          <button key={key} aria-pressed={filter === key} onClick={() => { setFilter(key); setPage(0); }}
            className="rounded-full px-3 py-1 bg-surface-container aria-pressed:bg-primary/15 aria-pressed:text-primary">
            {key === 'all' ? 'All flagged' : auditLabels[key]}
          </button>)}
      </div>
      {!files.length && <p>No matching files</p>}
      <ul>{files.slice(page * pageSize, (page + 1) * pageSize).map(file =>
        <li key={file.path} className="flex justify-between gap-3 py-1.5">
          <span className="truncate" title={file.path}>{titles.get(file.path) ?? file.path}</span>
          <span className="shrink-0 text-on-surface-variant">{auditLabels[file.category]}</span>
        </li>)}</ul>
      {files.length > pageSize && <div className="flex items-center gap-3 mt-2">
        <button disabled={!page} className="text-primary disabled:opacity-40" onClick={() => setPage(page - 1)}>Previous</button>
        {page + 1} of {Math.ceil(files.length / pageSize)}
        <button disabled={(page + 1) * pageSize >= files.length} className="text-primary disabled:opacity-40" onClick={() => setPage(page + 1)}>Next</button>
      </div>}
    </details>}
  </div>;
}

export default function OfflineAudit({ entries, reload }: { entries: Entry[]; reload: () => Promise<void> }) {
  const offline = window.electronAPI.offline;
  // Keep the in-flight request and last report across Library tab changes.
  const audit = useQuery({
    queryKey: ['offline', 'batchAudit'],
    networkMode: 'always',
    queryFn: () => offline.auditDownloadsBatch(entries.map(entry => entry.filePath), 2),
    enabled: false,
    retry: false,
  });
  const progress = useQuery({
    queryKey: ['offline', 'auditStatus'],
    networkMode: 'always',
    queryFn: () => offline.auditStatus(),
    staleTime: 0,
    refetchInterval: query => audit.isFetching || query.state.data?.phase === 'running' ? 500 : false,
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

  const update = async () => {
    setCancelError(false);
    if (!scanning) {
      await audit.refetch({ cancelRefetch: false });
      return;
    }
    try {
      await offline.cancelAudit();
      await refresh();
    } catch { setCancelError(true); }
  };

  return <div className="space-y-2">
    <div className="flex flex-wrap items-center gap-3">
      <button onClick={() => void update()} disabled={!status || (!scanning && (audit.isFetching || !entries.length))}
        className="rounded-full bg-primary px-4 py-2 text-sm font-semibold text-on-primary disabled:opacity-40">
        {scanning ? 'Cancel Audit' : 'Audit Offline Library'}
      </button>
      {status && status.phase !== 'idle' && <p role="status" className="text-sm text-on-surface-variant">
        {status.phase === 'cancelled' && 'Audit cancelled · '}{status.scanned} of {status.total} scanned
        {status.failed > 0 && ` · ${status.failed} failed`}
      </p>}
    </div>
    {(cancelError || audit.isError || progress.isError) &&
      <p role="alert" className="text-sm text-error">Could not update the offline audit</p>}
    {audit.isSuccess && !audit.isFetching && <AuditSummary report={audit.data} entries={entries} />}
  </div>;
}
