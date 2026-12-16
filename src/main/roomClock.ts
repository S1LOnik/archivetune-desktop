// Minimum-delay clock filter. Age out old samples to follow oscillator drift.
export class RoomClock {
  private samples: { delay: number; offset: number }[] = [];
  get synchronized() { return this.samples.length > 0; }
  offset = 0;
  bufferMs = 100;
  observe(sent: number, host: number, received: number): boolean {
    const delay = received - sent;
    if (![sent, host, received].every(Number.isFinite) || delay < 0 || delay > 1000) return false;
    this.samples.push({ delay, offset: host - received + delay / 2 });
    if (this.samples.length > 12) this.samples.shift();
    const sorted = [...this.samples].sort((a, b) => a.delay - b.delay);
    this.offset = sorted[0].offset;
    this.bufferMs = Math.min(500, 80 + sorted[Math.floor(sorted.length * 0.9)].delay);
    return delay <= sorted[0].delay + 35;
  }

  schedule(now: number, state: { playAtMs?: number; positionSec: number; updatedAtMs: number; isPlaying: boolean }) {
    const deadline = (state.playAtMs ?? 0) - this.offset;
    const at = state.isPlaying ? Math.max(now + this.bufferMs, deadline <= now + 2000 ? deadline : 0) : now;
    const elapsed = state.isPlaying ? Math.max(0, at + this.offset - state.updatedAtMs) : 0;
    return { at, position: state.positionSec + elapsed / 1000 };
  }
}

export function driftCorrection(errorSec: number) {
  const magnitude = Math.abs(errorSec);
  if (magnitude > 0.25) return { seek: true, rate: 1 };
  return { seek: false, rate: magnitude < 0.004 ? 1 : 1 + Math.max(-0.02, Math.min(0.02, errorSec * 0.65)) };
}
