import { create } from 'zustand';
import {
  computeEffectivePositionMs,
  type ConnectServerStatus,
  type PlaybackState,
  type StatsSummary,
} from '../../shared/connectProtocol';

export { computeEffectivePositionMs };

interface ConnectStoreState {
  status: ConnectServerStatus | null;
  statsSummary: StatsSummary | null;
  setStatus: (status: ConnectServerStatus) => void;
  setStatsSummary: (summary: StatsSummary) => void;
  fetchStatus: () => Promise<void>;
  fetchStatsSummary: () => Promise<void>;
}

export const useConnectStore = create<ConnectStoreState>((set) => ({
  status: null,
  statsSummary: null,
  setStatus: (status) => set({ status }),
  setStatsSummary: (statsSummary) => set({ statsSummary }),
  fetchStatus: async () => {
    try {
      const status = await window.electronAPI?.connect?.getStatus();
      if (status) set({ status });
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
