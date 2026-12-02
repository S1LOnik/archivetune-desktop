import type { AudioSettings, AudioTrack, PlayerEnded, PlayerStatus } from '../../player-api';
import { nextQueueIndex, usePlaybackProgress, usePlayerStore, type Track } from '../store';

type DesktopAPI = Pick<Window['electronAPI'], 'player' | 'scrobble'>;
type Session = {
  requestId: number;
  phase: PlayerStatus['phase'];
  startedAt?: number;
};

let lastId = 0;
let active: Session | undefined;
let prepared: { track: Track; requestId: number } | undefined;
let pendingSeek: { session: Session; position: number } | undefined;
let seeking = false;
let settingsQueue = Promise.resolve();
const store = usePlayerStore;
const progress = usePlaybackProgress;

function updateProgress(position: number, duration: number) {
  progress.setState((state) => state.position === position && state.duration === duration ? state : { position, duration });
}

function audioTrack({ id, title, artist, source, path, duration }: Track): AudioTrack {
  return { id, title, artist, source, path, duration };
}

function selectTrack(track: Track, queueIndex: number, position: number, requestId: number) {
  active = { requestId, phase: 'loading' };
  prepared = undefined;
  store.setState({
    currentTrack: track,
    queueIndex,
    queueDetached: queueIndex === -1,
    isPlaying: false,
    loading: true,
    playbackError: null,
  });
  updateProgress(position, 0);
  return active;
}

async function startTrack(track: Track, queueIndex: number, position = 0) {
  const api = window.electronAPI;
  if (!api) return;
  const session = selectTrack(track, queueIndex, position, ++lastId);
  try {
    const result = await api.player.play(audioTrack(track), session.requestId, position);
    if (!result.ok) throw new Error(result.error);
  } catch (error) {
    if (active !== session || session.phase !== 'loading') return;
    session.phase = 'error';
    store.setState({ loading: false, playbackError: error instanceof Error ? error.message : 'Playback failed' });
  }
}

async function playTrack(track: Track) {
  const state = store.getState();
  const entry = state.queue[state.queueIndex];
  const index = !state.queueDetached && entry?.id === track.id && entry.source === track.source ? state.queueIndex : -1;
  await startTrack(track, index);
}

async function skipNext() {
  const state = store.getState();
  const index = nextQueueIndex(state, false);
  if (state.queue[index]) await startTrack(state.queue[index], index);
}

async function skipPrev() {
  const state = store.getState();
  if (progress.getState().position > 3 && (active?.phase === 'playing' || active?.phase === 'paused')) {
    await seek(0);
    return;
  }
  const index = Math.max(0, state.queueIndex - (state.queueDetached ? 0 : 1));
  if (state.queue[index]) await startTrack(state.queue[index], index);
}

async function pause() {
  const session = active;
  if (session?.phase === 'playing') {
    await window.electronAPI?.player.pause(session.requestId).catch(() => {});
  }
}

async function resume() {
  const session = active;
  if (session?.phase === 'paused') {
    await window.electronAPI?.player.resume(session.requestId).catch(() => {});
  } else if (session?.phase !== 'loading' && session?.phase !== 'playing') {
    const state = store.getState();
    if (state.currentTrack) {
      await startTrack(state.currentTrack, state.queueDetached ? -1 : state.queueIndex,
        session?.phase === 'error' ? progress.getState().position : 0);
    }
  }
}

async function seek(position: number) {
  if (active?.phase !== 'playing' && active?.phase !== 'paused') return;
  pendingSeek = { session: active, position };
  if (seeking) return;

  seeking = true;
  try {
    while (pendingSeek) {
      const { session, position } = pendingSeek;
      pendingSeek = undefined;
      if (session === active && (session.phase === 'playing' || session.phase === 'paused')) {
        await window.electronAPI?.player.seek(session.requestId, position).catch(() => {});
      }
    }
  } finally {
    seeking = false;
  }
}

function configure(getSettings: () => Partial<AudioSettings>) {
  settingsQueue = settingsQueue.then(async () => {
    const settings = getSettings();
    const result = await window.electronAPI?.player.configure(settings);
    if (result?.ok) store.setState(settings);
  }).catch(() => {});
  return settingsQueue;
}

async function downloadCurrentTrack(track = store.getState().currentTrack) {
  if (!track) return { ok: false, error: 'No track selected' };
  try {
    return await window.electronAPI?.player.downloadTrack({ id: track.id, artist: track.artist, title: track.title });
  } catch {
    return { ok: false, error: 'Download failed' };
  }
}

export const playerActions = {
  playTrack, pause, resume, seek, skipNext, skipPrev, downloadCurrentTrack,
  changeVolume: (volume: number) => configure(() => ({ volume })),
  changeSpeed: (speed: number) => configure(() => ({ speed })),
  toggleNormalization: () => configure(() => ({ normalization: !store.getState().normalization })),
};

export function registerPlayerEvents(api: DesktopAPI) {
  const { volume, speed, normalization } = store.getState();
  void api.player.configure({ volume, speed, normalization }).catch(() => {});

  function updateNext() {
    if (active?.phase !== 'playing' && active?.phase !== 'paused') return;
    const state = store.getState();
    const track = state.sleepTimer === 'track' ? undefined : state.queue[nextQueueIndex(state, true)];
    if (track === prepared?.track) return;
    prepared = track ? { track, requestId: ++lastId } : undefined;
    void api.player.prepare(active.requestId, prepared
      ? { requestId: prepared.requestId, track: audioTrack(prepared.track) }
      : null).catch(() => {});
  }

  const unsubscribe = store.subscribe((state, previous) => {
    if (state.queue !== previous.queue || state.queueIndex !== previous.queueIndex ||
      state.queueDetached !== previous.queueDetached || state.repeat !== previous.repeat ||
      (state.sleepTimer === 'track') !== (previous.sleepTimer === 'track')) {
      // Queue selection and manual playback can happen in the same click.
      queueMicrotask(() => { if (!disposed) updateNext(); });
    }
  });

  function onProgress(status: PlayerStatus) {
    const session = active;
    if (!session || status.requestId !== session.requestId) return;
    const previousPhase = session.phase;
    session.phase = status.phase;
    if (status.phase === 'loading' && previousPhase !== 'loading') prepared = undefined;
    const track = store.getState().currentTrack;
    updateProgress(status.position, status.duration);
    const isPlaying = status.phase === 'playing';
    const loading = status.phase === 'loading';
    const playbackError = status.error ?? null;
    store.setState((state) =>
      state.isPlaying === isPlaying && state.loading === loading && state.playbackError === playbackError
        ? state
        : { isPlaying, loading, playbackError });
    if (status.phase === 'playing' && !session.startedAt && track) {
      session.startedAt = Math.floor(Date.now() / 1000);
      store.setState((state) => ({
        history: [track, ...state.history.filter((entry) => entry.id !== track.id || entry.source !== track.source)].slice(0, 30),
      }));
      void api.scrobble.updateNowPlaying({
        artist: track.artist, track: track.title, album: track.album, duration: track.duration,
      }).catch(() => {});
    }
    if (status.phase !== previousPhase) updateNext();
  }

  function onEnded(event: PlayerEnded) {
    const session = active;
    if (session?.requestId !== event.requestId) return;
    const state = store.getState();
    const track = state.currentTrack;
    const duration = progress.getState().duration || track?.duration || 0;
    if (track && session.startedAt && duration > 30) {
      void api.scrobble.scrobble({
        artist: track.artist, track: track.title, album: track.album,
        timestamp: session.startedAt, duration,
      }).catch(() => {});
    }

    const index = nextQueueIndex(state, true);
    const next = state.queue[index];
    if (state.sleepTimer === 'track' || !next) {
      if (state.sleepTimer === 'track') state.setSleepTimer(null);
      if (event.nextRequestId !== undefined) void api.player.stop(event.nextRequestId).catch(() => {});
      prepared = undefined;
    } else if (prepared && next === prepared.track && event.nextRequestId === prepared.requestId) {
      selectTrack(next, index, 0, prepared.requestId);
    } else {
      void startTrack(next, index);
    }
  }

  let disposed = false;
  const unsubscribeProgress = api.player.onProgress(onProgress);
  const unsubscribeEnded = api.player.onEnded(onEnded);
  const timer = setInterval(() => {
    const { sleepDeadline, sleepTimer, setSleepTimer } = store.getState();
    if (sleepDeadline === null) return;
    const remaining = Math.ceil((sleepDeadline - Date.now()) / 60000);
    if (remaining <= 0) {
      setSleepTimer(null);
      const session = active;
      if (session?.phase === 'loading') void api.player.stop(session.requestId).catch(() => {});
      else void pause();
    } else if (remaining !== sleepTimer) {
      store.setState({ sleepTimer: remaining });
    }
  }, 1000);

  return () => {
    disposed = true;
    clearInterval(timer);
    unsubscribe();
    unsubscribeProgress();
    unsubscribeEnded();
  };
}
