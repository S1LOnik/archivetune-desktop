import type { RequestResult } from '../../request-result';

export function readResult<T>(result: RequestResult<T> | undefined): T {
  if (!result?.ok) throw new Error('Request failed');
  return result.data;
}
