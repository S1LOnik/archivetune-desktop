export function cacheLiveCategories<T>(
  fetch: (category: string) => Promise<T[]>,
  ttl = 8 * 60 * 1000,
  capacity = 24,
) {
  const values = new Map<string, { data: T[]; timestamp: number }>();
  const pending = new Map<string, Promise<T[]>>();

  return function getCategory(category: string, forceRefresh = false): Promise<T[]> {
    const cached = values.get(category);
    if (cached) {
      values.delete(category);
      values.set(category, cached);
      if (!forceRefresh && Date.now() - cached.timestamp < ttl) return Promise.resolve(cached.data);
    }

    const existing = pending.get(category);
    if (existing) return existing;

    const request = fetch(category).then((data) => {
      if (data.length === 0) return cached?.data ?? [];
      values.delete(category);
      values.set(category, { data, timestamp: Date.now() });
      while (values.size > capacity) values.delete(values.keys().next().value!);
      return data;
    }).catch((error: unknown) => {
      if (cached) return cached.data;
      throw error;
    }).finally(() => pending.delete(category));
    pending.set(category, request);
    return request;
  };
}
