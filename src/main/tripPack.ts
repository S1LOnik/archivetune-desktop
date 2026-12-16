export interface TripCandidate {
  id: string;
  duration: number;
  bytes?: number;
  priority?: number;
  excluded?: boolean;
  quality?: string;
}

export interface TripRequest {
  tracks: TripCandidate[];
  targetMinutes: number;
  byteCap: number;
}

export interface TripCopy {
  kind: 'manual' | 'temporary';
  bytes: number;
  quality?: string;
}

// The cap covers temporary storage, including selected copies already on disk.
// Manual downloads count toward ready time and are never owned by the pack.
export function previewTripPack(request: TripRequest, copies = new Map<string, TripCopy>()) {
  const { targetMinutes, byteCap } = request;
  if (!Number.isFinite(targetMinutes) || targetMinutes < 0 || !Number.isSafeInteger(byteCap) || byteCap < 0)
    throw new RangeError('Invalid trip budget');
  let seconds = 0, ready = 0, bytes = 0;
  const seen = new Set<string>();
  const downloads: string[] = [];
  const rows = [...request.tracks].sort((a, b) =>
    (b.priority ?? 0) - (a.priority ?? 0) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
  ).map(track => {
    const { id, duration } = track;
    const skip = (reason: string) => ({ id, included: false, reason });
    if (track.excluded) return skip('excluded');
    if (!id || !Number.isFinite(duration) || duration <= 0) return skip('invalid-track');
    if (seen.has(id)) return skip('duplicate');
    seen.add(id);
    if (seconds >= targetMinutes * 60) return skip('target-reached');
    const copy = copies.get(id);
    if (copy && track.quality && track.quality !== copy.quality) return skip('quality-mismatch');
    const size = copy?.bytes ?? track.bytes ?? 0;
    if (!Number.isSafeInteger(size) || size <= 0) return skip('unknown-size');
    const cost = copy?.kind === 'manual' ? 0 : size;
    if (cost > byteCap - bytes) return skip('byte-cap');
    seconds += duration;
    bytes += cost;
    if (copy) ready += duration;
    else downloads.push(id);
    return { id, included: true, reason: copy?.kind ?? 'download', bytes: cost };
  });
  return { version: 1, minutes: seconds / 60, readyMinutes: ready / 60, bytes, downloads, rows };
}
