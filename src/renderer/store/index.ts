import { create } from 'zustand';
import type { AudioTrack } from '../../player-api';
import { readPlayerSession, writePlayerSession, type PlayerSession } from './player-session';

export interface Track extends AudioTrack {
  album?: string;
  thumbnail?: string;
}

interface PlayerState extends PlayerSession {
  isPlaying: boolean;
  loading: boolean;
  playbackError: string | null;
  crossfade: number;
  sleepTimer: number | 'track' | null;
  sleepDeadline: number | null;
  history: Track[];
  lyricsOffset: number;
  lyricsFontSize: 'small' | 'medium' | 'large';

  setQueue: (tracks: Track[], startIndex?: number) => void;
  selectQueueIndex: (index: number) => void;
  addToQueue: (track: Track) => void;
  removeFromQueue: (index: number) => void;
  reorderQueue: (fromIndex: number, toIndex: number) => void;
  clearQueue: () => void;
  setRepeat: (mode: PlayerSession['repeat']) => void;
  toggleShuffle: () => void;
  setCrossfade: (seconds: number) => void;
  setSleepTimer: (minutes: number | 'track' | null) => void;
  setLyricsOffset: (offset: number) => void;
  setLyricsFontSize: (size: 'small' | 'medium' | 'large') => void;
}

function shuffledQueue(queue: Track[], index: number) {
  const current = queue[index];
  const rest = queue.filter((_, offset) => offset !== index);
  for (let i = rest.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [rest[i], rest[j]] = [rest[j], rest[i]];
  }
  return current ? [current, ...rest] : rest;
}

function getStorage() {
  if (typeof window === 'undefined') return undefined;
  try { return window.localStorage; } catch { return undefined; }
}

const storage = getStorage();

export const usePlayerStore = create<PlayerState>((set) => ({
  currentTrack: null,
  queue: [],
  originalQueue: [],
  queueIndex: -1,
  queueDetached: true,
  isPlaying: false,
  volume: 0.8,
  repeat: 'none',
  shuffle: false,
  loading: false,
  playbackError: null,
  speed: 1.0,
  normalization: false,
  crossfade: 0,
  sleepTimer: null,
  sleepDeadline: null,
  history: [],
  lyricsOffset: 0,
  lyricsFontSize: 'medium',
  ...(storage ? readPlayerSession(storage) : {}),

  setQueue: (tracks, startIndex = 0) => set((state) => {
    // Each queue occurrence has its own identity, even when a song appears twice.
    const originalQueue = tracks.map((track) => ({ ...track }));
    const last = originalQueue.length - 1;
    const index = Math.min(last, Math.max(0, startIndex));
    const queue = state.shuffle ? shuffledQueue(originalQueue, index) : [...originalQueue];
    return { queue, originalQueue, queueIndex: state.shuffle && index >= 0 ? 0 : index, queueDetached: index < 0 };
  }),
  selectQueueIndex: (index) => set((state) => state.queue[index]
    ? { queueIndex: index, queueDetached: false }
    : state),
  addToQueue: (track) => set((state) => {
    const entry = { ...track };
    return { queue: [...state.queue, entry], originalQueue: [...state.originalQueue, entry] };
  }),
  removeFromQueue: (index) => set((state) => {
    const removed = state.queue[index];
    if (!removed) return state;
    return {
      queue: state.queue.filter((track) => track !== removed),
      originalQueue: state.originalQueue.filter((track) => track !== removed),
      queueIndex: index <= state.queueIndex ? state.queueIndex - 1 : state.queueIndex,
      queueDetached: state.queueDetached || index === state.queueIndex,
    };
  }),
  reorderQueue: (fromIndex, toIndex) => set((state) => {
    if (!state.queue[fromIndex] || !state.queue[toIndex] || fromIndex === toIndex) return state;
    const anchor = state.queue[state.queueIndex];
    const queue = [...state.queue];
    const [moved] = queue.splice(fromIndex, 1);
    queue.splice(toIndex, 0, moved);
    return {
      queue,
      queueIndex: anchor ? queue.indexOf(anchor) : -1,
      originalQueue: state.shuffle ? state.originalQueue : [...queue],
    };
  }),
  clearQueue: () => set({ queue: [], originalQueue: [], queueIndex: -1, queueDetached: true }),
  setRepeat: (repeat) => set({ repeat }),
  toggleShuffle: () => set((state) => {
    const current = state.queueDetached ? undefined : state.queue[state.queueIndex];
    const queue = state.shuffle
      ? [...state.originalQueue]
      : shuffledQueue(state.queue, current ? state.queueIndex : -1);
    return { shuffle: !state.shuffle, queue, queueIndex: current ? queue.indexOf(current) : -1 };
  }),
  setCrossfade: (crossfade) => set({ crossfade }),
  setSleepTimer: (sleepTimer) => set({
    sleepTimer,
    sleepDeadline: typeof sleepTimer === 'number' ? Date.now() + sleepTimer * 60000 : null,
  }),
  setLyricsOffset: (lyricsOffset) => set({ lyricsOffset }),
  setLyricsFontSize: (lyricsFontSize) => set({ lyricsFontSize }),
}));

export const usePlaybackProgress = create<{ position: number; duration: number }>(() => ({
  position: 0,
  duration: 0,
}));

if (storage) {
  let pending = false;
  usePlayerStore.subscribe((state, previous) => {
    if (!pending && (state.queue !== previous.queue || state.currentTrack !== previous.currentTrack ||
      state.queueIndex !== previous.queueIndex || state.queueDetached !== previous.queueDetached ||
      state.repeat !== previous.repeat || state.shuffle !== previous.shuffle ||
      state.volume !== previous.volume || state.speed !== previous.speed || state.normalization !== previous.normalization)) {
      pending = true;
      queueMicrotask(() => {
        pending = false;
        writePlayerSession(storage, usePlayerStore.getState());
      });
    }
  });
}

export function nextQueueIndex(state: PlayerSession, automatic: boolean) {
  if (automatic && state.repeat === 'one' && !state.queueDetached) return state.queueIndex;
  if (state.queueIndex + 1 < state.queue.length) return state.queueIndex + 1;
  return state.repeat === 'all' && state.queue.length ? 0 : -1;
}

interface UIState {
  page: string;
  showNowPlaying: boolean;
  showLyrics: boolean;
  theme: 'dark' | 'light' | 'amoled';
  seedColor: string;

  setPage: (page: string) => void;
  setShowNowPlaying: (show: boolean) => void;
  setShowLyrics: (show: boolean) => void;
  setTheme: (theme: 'dark' | 'light' | 'amoled') => void;
  setSeedColor: (color: string) => void;
}

export const useUIStore = create<UIState>((set) => ({
  page: 'home',
  showNowPlaying: false,
  showLyrics: false,
  theme: 'dark',
  seedColor: '#cbb9f5',

  setPage: (page) => set({ page }),
  setShowNowPlaying: (showNowPlaying) => set({ showNowPlaying }),
  setShowLyrics: (showLyrics) => set({ showLyrics }),
  setTheme: (theme) => {
    set({ theme });
    if (theme === 'amoled') {
      document.documentElement.style.setProperty('--md-surface', '#000000');
      document.documentElement.style.setProperty('--md-surface-container', '#0a0a0c');
      document.documentElement.style.setProperty('--md-surface-container-high', '#141418');
      document.documentElement.style.setProperty('--md-surface-container-highest', '#1e1e24');
    } else if (theme === 'light') {
      document.documentElement.style.setProperty('--md-surface', '#fdf7ff');
      document.documentElement.style.setProperty('--md-surface-container', '#f3ecf6');
      document.documentElement.style.setProperty('--md-surface-container-high', '#eee6f0');
      document.documentElement.style.setProperty('--md-surface-container-highest', '#e8e0ea');
      document.documentElement.style.setProperty('--md-on-surface', '#1d1a20');
      document.documentElement.style.setProperty('--md-on-surface-variant', '#49454e');
    } else {
      document.documentElement.style.setProperty('--md-surface', '#141218');
      document.documentElement.style.setProperty('--md-surface-container', '#1e1b22');
      document.documentElement.style.setProperty('--md-surface-container-high', '#2b2831');
      document.documentElement.style.setProperty('--md-surface-container-highest', '#36343b');
      document.documentElement.style.setProperty('--md-on-surface', '#e6e1e5');
      document.documentElement.style.setProperty('--md-on-surface-variant', '#cac4d0');
    }
  },
  setSeedColor: (seedColor) => {
    set({ seedColor });
    document.documentElement.style.setProperty('--md-primary', seedColor);
  },
}));

interface LibraryState {
  tracks: Track[];
  directories: string[];
  isScanning: boolean;
  scanError: string | null;

  setTracks: (tracks: Track[]) => void;
  addDirectory: (dir: string) => void;
}

export const useLibraryStore = create<LibraryState>((set) => ({
  tracks: [],
  directories: [],
  isScanning: false,
  scanError: null,

  setTracks: (tracks) => set({ tracks }),
  addDirectory: (dir) => set((s) => ({ directories: [...new Set([...s.directories, dir])] })),
}));
