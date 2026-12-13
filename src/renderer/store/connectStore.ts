import { create } from 'zustand';
import type {
  ConnectServerStatus,
  PlaybackState,
  StatsSummary,
} from '../../shared/connectProtocol';

export function computeEffectivePositionMs(
  state: PlaybackState | null | undefined,
  nowLocalMs = Date.now(),
  clockOffsetMs = 0
): number {
  if (!state) return 0;
  if (!state.isPlaying) return Math.max(0, state.positionMs);
  const nowInSenderClock = nowLocalMs + clockOffsetMs;
  const elapsed = Math.max(0, nowInSenderClock - state.updatedAtMs);
  const maxDur = state.currentTrack?.durationMs || Number.MAX_SAFE_INTEGER;
  return Math.min(maxDur, Math.max(0, state.positionMs + elapsed));
}

interface ConnectStoreState {
  status: ConnectServerStatus | null;
  statsSummary: StatsSummary | null;
  setStatus: (status: ConnectServerStatus) => void;
  setStatsSummary: (summary: StatsSummary) => void;
  fetchStatus: () => Promise<void>;
  fetchStatsSummary: () => Promise<void>;
}

let statusRevision = 0;

export const useConnectStore = create<ConnectStoreState>((set) => ({
  status: null,
  statsSummary: null,
  setStatus: (status) => {
    statusRevision++;
    set({ status });
  },
  setStatsSummary: (statsSummary) => set({ statsSummary }),
  fetchStatus: async () => {
    try {
      const revision = ++statusRevision;
      const status = await window.electronAPI?.connect?.getStatus();
      if (status && revision === statusRevision) set({ status });
    } catch {
      /* ignore */
    }
  },
  fetchStatsSummary: async () => {
    try {
      const summary = await window.electronAPI?.stats?.getSummary();
      if (summary) set({ statsSummary: summary });
    } catch {
      /* ignore */
    }
  },
}));
