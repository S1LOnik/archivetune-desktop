import type { Tier } from '../shared/streamPolicy';

export function targetTier(mbps: number, rtt: number): Tier {
  if (mbps >= 10 && rtt < 300) return 'hires';
  if (mbps >= 2.4 && rtt < 550) return 'cd';
  if (mbps >= 0.65 && rtt < 950) return 'high';
  return 'saver';
}

export class AdaptiveQuality {
  tier: Tier = 'high';
  mbps: number | null = null;
  rtt: number | null = null;
  private candidate?: Tier;
  private count = 0;
  private changed = -Infinity;
  private sampled = -Infinity;

  sample(bytes: number, transferMs: number, rttMs: number, now = Date.now()) {
    if (![bytes, transferMs, rttMs].every(Number.isFinite) || bytes < 0 || transferMs <= 0 || rttMs < 0) return;
    if (now - this.sampled > 90000) {
      this.tier = 'high';
      this.mbps = this.rtt = null;
      this.count = 0;
    }
    this.sampled = now;
    const smooth = (previous: number | null, value: number) => previous === null ? value : previous * .6 + value * .4;
    this.mbps = smooth(this.mbps, bytes * 8 / transferMs / 1000);
    this.rtt = smooth(this.rtt, rttMs);
    const next = targetTier(this.mbps, this.rtt);
    this.count = next === this.candidate ? this.count + 1 : 1;
    this.candidate = next;
    if (next !== this.tier && this.count >= 2 && now - this.changed >= 30000) {
      this.changed = now;
      this.tier = next;
      this.count = 0;
    }
  }

  status(now = Date.now()) {
    const fresh = now - this.sampled <= 90000;
    return { tier: this.current(now), mbps: fresh ? this.mbps : null, rtt: fresh ? this.rtt : null };
  }

  current(now = Date.now()): Tier {
    return now - this.sampled > 90000 ? 'high' : this.tier;
  }
}

export const network = new AdaptiveQuality();
export function allowAutoUpgrade(tier: Tier, manual = false) {
  return manual || tier === 'hires';
}

// mpv owns the audio socket. Sample a bounded range independently and never
// mistake the Spotify loopback bridge's speed for WAN throughput.
export async function probeStream(url: string, meter = network): Promise<void> {
  const size = 98304;
  const signal = AbortSignal.timeout(4500);
  const started = performance.now();
  let bytes = 0;
  let headersAt = started;
  try {
    const direct = url.startsWith('https://');
    const response = await fetch(direct ? url : 'https://speed.cloudflare.com/__down?bytes=' + size, {
      signal, headers: direct ? { Range: 'bytes=0-' + (size - 1) } : {}, cache: 'no-store',
    });
    headersAt = performance.now();
    if (!response.ok || !response.body) {
      await response.body?.cancel();
      if (direct) return probeStream('', meter);
      return;
    }
    const reader = response.body.getReader();
    try {
      while (bytes < size) {
        const { done, value } = await reader.read();
        if (done) break;
        bytes += value.byteLength;
      }
      if (bytes >= 16384) meter.sample(bytes, Math.max(1, performance.now() - headersAt), headersAt - started);
    } finally { await reader.cancel(); }
  } catch {
    if (signal.aborted) meter.sample(bytes, 4500, headersAt === started ? 4500 : headersAt - started);
  }
}
