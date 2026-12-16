import { execFile } from 'node:child_process';
import { Worker, parentPort, workerData } from 'node:worker_threads';
import type { AutoMixAnalysis } from './automix';

export interface SonicTrack {
  id: string;
  duration: number; // seconds
  artist?: string;
  bpm?: number;
  camelotKey?: string | null;
  energy?: number;
  lufs?: number;
  rmsDbfs?: number;
}

export function levelEnergy(level?: number) {
  return level == null || !Number.isFinite(level) ? undefined : Math.max(0, Math.min(1, (level + 45) / 45));
}

export function compactFeatures(analysis: AutoMixAnalysis, lufs?: number): SonicTrack {
  const curve = analysis.energyCurve.filter(Number.isFinite);
  const power = curve.reduce((sum, rms) => sum + rms * rms, 0) / Math.max(1, curve.length);
  // Segment RMS is a loudness proxy, never label it as integrated LUFS.
  const rmsDbfs = curve.length ? 10 * Math.log10(Math.max(1e-10, power)) : undefined;
  const level = rmsDbfs ?? lufs;
  return {
    id: analysis.trackId, duration: analysis.durationMs / 1000,
    bpm: analysis.bpm > 0 ? analysis.bpm : undefined, camelotKey: analysis.camelotKey,
    energy: levelEnergy(level),
    rmsDbfs, lufs,
  };
}

// Use the same sqlite3 CLI as dbWriter, asynchronously. Hex literals keep file
// names and arbitrary track IDs out of the CLI's SQL and dot-command syntax.
function sqlText(value: string) {
  return `CAST(X'${Buffer.from(value).toString('hex')}' AS TEXT)`;
}

function query(file: string, sql: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = execFile('sqlite3', ['-batch', '-bail', '-json', file], {
      timeout: 10000, maxBuffer: 64 * 1024 * 1024,
    }, (error, output) => error ? reject(error) : resolve(output));
    child.stdin!.on('error', reject).end('.timeout 3000\n' + sql);
  });
}

const version = 1;
export class SonicIndex {
  private rows = new Map<string, { identity: string; features: SonicTrack }>();
  private constructor(private file: string) {}

  static async open(file: string) {
    const index = new SonicIndex(file);
    const data = await query(file, `
      CREATE TABLE IF NOT EXISTS sonic (
        id TEXT PRIMARY KEY, identity TEXT NOT NULL, version INTEGER NOT NULL, features TEXT NOT NULL
      );
      SELECT identity, features FROM sonic WHERE version = ${version};`);
    for (const row of JSON.parse(data || '[]')) {
      const features: SonicTrack = JSON.parse(row.features);
      index.rows.set(features.id, { identity: row.identity, features });
    }
    return index;
  }

  get(id: string, identity: string) {
    const row = this.rows.get(id);
    return row?.identity === identity ? row.features : undefined;
  }

  async put(identity: string, features: SonicTrack) {
    await query(this.file, `INSERT OR REPLACE INTO sonic VALUES (
      ${sqlText(features.id)}, ${sqlText(identity)}, ${version}, ${sqlText(JSON.stringify(features))}
    );`);
    this.rows.set(features.id, { identity, features });
  }
}

function wheel(key?: string | null) {
  return key && /^(?:[1-9]|1[0-2])[AB]$/i.test(key)
    ? Number.parseInt(key, 10) + (key.toUpperCase().endsWith('B') ? 12 : 0) : 0;
}

function distance(a: number, b: number) {
  if (!a || !b) return 2;
  const delta = Math.abs(a % 12 - b % 12);
  return Math.min(delta, 12 - delta) + Number((a > 12) !== (b > 12));
}

export function camelotDistance(a?: string | null, b?: string | null) {
  return distance(wheel(a), wheel(b));
}

function deviation(a: number | undefined, b: number | undefined, scale: number) {
  return a == null || b == null ? 1 : Math.abs(a - b) / scale;
}

function interpolate(a: number | undefined, b: number | undefined, t: number) {
  return a == null || b == null ? a ?? b : a + (b - a) * t;
}

export function buildSonicTransitionRoute(
  startTrackId: string, targetTrackId: string, targetDurationMin: number, pool: SonicTrack[],
): string[] {
  if (!Number.isFinite(targetDurationMin) || targetDurationMin <= 0) throw new Error('Invalid duration');
  const tracks = new Map(pool.filter(t => t.duration > 0 && Number.isFinite(t.duration))
    .map(t => [t.id, { ...t, key: wheel(t.camelotKey), artist: t.artist?.trim().toLowerCase() }]));
  const start = tracks.get(startTrackId), end = tracks.get(targetTrackId);
  if (!start || !end) throw new Error('Choose two available tracks');
  if (start === end) return [start.id];
  tracks.delete(start.id);
  tracks.delete(end.id);
  const budget = targetDurationMin * 60 - start.duration - end.duration;
  let best = [start.id, end.id];
  if (budget <= 0) return best;
  // Within ten seconds of the target, trade a few seconds for smoother
  // transitions. Outside that window prefer the closest available duration.
  const tolerance = 10;
  let miss = budget, cost = edge(start, end) + budget / 3;
  type Node = NonNullable<typeof start>;
  function edge(a: Node, b: Node) {
    return distance(a.key, b.key) + deviation(a.bpm, b.bpm, 10)
      + deviation(a.energy, b.energy, 0.15) + (a.artist && a.artist === b.artist ? 4 : 0);
  }
  type State = { path: Node[]; seconds: number; score: number };
  let beam: State[] = [{ path: [start], seconds: 0, score: 0 }];
  // Keep alternative durations alive even if the nearest harmonic neighbours
  // all have the same length. Always score the final edge to the fixed target.
  for (let depth = 0; beam.length && depth < 60; depth++) {
    const buckets = new Map<number, State>();
    for (const state of beam) {
      const last = state.path[state.path.length - 1];
      for (const next of tracks.values()) {
        const seconds = state.seconds + next.duration;
        if (seconds > budget + Math.max(miss, tolerance) || state.path.includes(next)) continue;
        const t = Math.min(1, (state.seconds + next.duration / 2) / budget);
        const score = state.score + edge(last, next)
          + deviation(next.bpm, interpolate(start.bpm, end.bpm, t), 10)
          + deviation(next.energy, interpolate(start.energy, end.energy, t), 0.15);
        const error = Math.abs(seconds - budget);
        const total = (score + edge(next, end)) / (state.path.length + 1) + error / 3;
        const comparable = error === miss || Math.max(error, miss) <= tolerance;
        if (comparable ? total < cost : error < miss) {
          best = [...state.path.map(track => track.id), next.id, end.id];
          miss = error;
          cost = total;
        }
        if (seconds >= budget) continue;
        const bucket = Math.round(seconds / 5) * 25 + next.key;
        const previous = buckets.get(bucket);
        if (!previous || score < previous.score) {
          buckets.set(bucket, { path: [...state.path, next], seconds, score });
        }
      }
    }
    beam = [...buckets.values()].sort((a, b) => a.score - b.score).slice(0, 24);
  }
  return best;
}

type Plan = Parameters<typeof buildSonicTransitionRoute>;
if (parentPort && workerData?.kind === 'sonic-route') {
  parentPort.postMessage(buildSonicTransitionRoute(...workerData.args as Plan));
}

export function planInWorker(...args: Plan): Promise<string[]> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(__filename, { workerData: { kind: 'sonic-route', args } });
    worker.once('message', resolve);
    worker.once('error', reject);
    worker.once('exit', code => { if (code) reject(new Error('Route planner stopped')); });
  });
}
