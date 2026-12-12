export const profiles = {
  Focus: [72, 96],
  'Night Drive': [96, 122],
  Workout: [120, 150],
  'Nightcore Energy': [150, 195],
} as const;
export type Profile = keyof typeof profiles;

interface Analysis {
  bpm: number;
  camelotKey: string | null;
  introPhraseMs?: number;
  outroPhraseMs?: number;
  durationMs: number;
}

export function compatible(a: string | null, b: string | null): boolean {
  const valid = /^(?:[1-9]|1[0-2])[AB]$/;
  if (!a || !b || !valid.test(a) || !valid.test(b)) return false;
  const distance = Math.abs(parseInt(a) - parseInt(b));
  return distance === 0 || (a.at(-1) === b.at(-1) && (distance === 1 || distance === 11));
}

export function autoSet<T extends Analysis>(profile: Profile, tracks: T[]): T[] {
  const [low, high] = profiles[profile];
  const pool = tracks.filter(t => t.bpm >= low && t.bpm <= high);
  const length = Math.min(30, pool.length);
  const queue: T[] = [];
  while (queue.length < length) {
    const prev = queue.at(-1);
    const target = low + (high - low) * queue.length / Math.max(1, length - 1);
    const score = (t: T) => {
      const drift = Math.abs(t.bpm - target);
      if (!prev) return drift;
      const delta = Math.abs(t.bpm - prev.bpm);
      const harmonic = compatible(prev.camelotKey, t.camelotKey) ? 0 : !prev.camelotKey || !t.camelotKey ? 5 : 10;
      // Compare available outgoing and incoming cue lengths in beats.
      let phrase = 4;
      if (prev.outroPhraseMs != null && t.introPhraseMs != null) {
        const outgoing = (prev.durationMs - prev.outroPhraseMs) * prev.bpm / 60000;
        const offset = Math.abs(outgoing - t.introPhraseMs * t.bpm / 60000) % 16;
        phrase = Math.min(offset, 16 - offset) / 2;
      }
      return delta + drift * 0.35 + harmonic + phrase + (delta > prev.bpm * 0.14 ? 20 : 0);
    };
    let best = 0;
    for (let i = 1; i < pool.length; i++) if (score(pool[i]) < score(pool[best])) best = i;
    queue.push(pool.splice(best, 1)[0]);
  }
  return queue;
}
