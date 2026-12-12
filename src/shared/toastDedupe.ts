/**
 * Toast deduplication helper shared between the UI store and unit tests.
 */

export interface DedupeToastItem {
  id: string;
  message: string;
  kind: string;
  timestamp: number;
}

export interface ToastDedupeOptions {
  dedupeWindowMs?: number;
  maxToasts?: number;
}

/**
 * Insert a toast or refresh an identical active toast within `dedupeWindowMs`
 * so stacked identical errors/notices collapse into a single toast.
 */
export function upsertToast<T extends DedupeToastItem>(
  existing: T[],
  next: T,
  options: ToastDedupeOptions = {}
): { toasts: T[]; replacedId?: string; activeId: string } {
  const dedupeWindowMs = options.dedupeWindowMs ?? 5000;
  const maxToasts = options.maxToasts ?? 5;
  const match = existing.find(
    (t) =>
      t.kind === next.kind &&
      t.message === next.message &&
      next.timestamp - t.timestamp <= dedupeWindowMs
  );
  if (match) {
    return {
      toasts: existing.map((t) =>
        t.id === match.id ? { ...t, timestamp: next.timestamp } : t
      ),
      replacedId: match.id,
      activeId: match.id,
    };
  }
  return {
    toasts: [...existing.slice(-(maxToasts - 1)), next],
    activeId: next.id,
  };
}
