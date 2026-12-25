/** FIFO admission across callers. Hand a released slot directly to the next waiter. */
export function concurrencyLimit(capacity: number) {
  const waiting: Array<() => void> = [];
  return async function run<T>(work: () => Promise<T>): Promise<T> {
    if (capacity > 0) capacity--;
    else await new Promise<void>(resolve => waiting.push(resolve));
    try {
      return await work();
    } finally {
      const next = waiting.shift();
      if (next) next();
      else capacity++;
    }
  };
}

/** Share only active work. A failure or a later request must be able to retry. */
export function sharePending<T>() {
  const pending = new Map<string, Promise<T>>();
  return (key: string, work: () => Promise<T>): Promise<T> => {
    const current = pending.get(key);
    if (current) return current;
    const task = Promise.resolve().then(work).finally(() => pending.delete(key));
    pending.set(key, task);
    return task;
  };
}
