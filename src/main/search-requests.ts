import type { RequestResult } from '../request-result';

export function createSearchRequests<T>(search: (query: string, signal: AbortSignal) => Promise<T[]>) {
  let active: { id: number; controller: AbortController } | undefined;

  function cancel(id = active?.id) {
    if (!active || active.id !== id) return;
    const { controller } = active;
    active = undefined;
    controller.abort();
  }

  return {
    cancel,
    async run(query: string, id: number): Promise<RequestResult<T[]>> {
      cancel();
      const request = { id, controller: new AbortController() };
      active = request;
      try {
        const results = await search(query, request.controller.signal);
        return { ok: true, data: active === request ? results : [] };
      } catch {
        return request.controller.signal.aborted ? { ok: true, data: [] } : { ok: false };
      } finally {
        if (active === request) active = undefined;
      }
    },
  };
}
