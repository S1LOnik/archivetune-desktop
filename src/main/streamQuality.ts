import { initialQuality, qualityStatus, SmartAutoQuality, type QualityMode } from '../shared/smartAutoQuality';

let state = initialQuality;

export function observeStream(stream: string, buffering: boolean, bytesPerSecond?: number) {
  state = SmartAutoQuality(state, { now: performance.now(), stream, buffering, bytesPerSecond });
}

export function streamQuality(mode: QualityMode = 'manual') {
  const status = qualityStatus(state, mode);
  if (performance.now() - state.lastSample > 30000) status.kbps = null;
  return status;
}
