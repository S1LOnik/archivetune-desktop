import type { RequestResult } from '../request-result';

export async function captureResult<T>(run: () => Promise<T>): Promise<RequestResult<T>> {
  try {
    return { ok: true, data: await run() };
  } catch {
    return { ok: false };
  }
}
