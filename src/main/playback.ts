import path from 'node:path';
import type { AudioSettings, AudioTrack, PlayerEnded, PlayerResult, PlayerStatus } from '../player-api';
import { startMpv, type MpvConnection, type MpvEvent } from './mpv';

const OK = { ok: true } as const;
const failure = (error: unknown): Extract<PlayerResult, { ok: false }> => ({
  ok: false,
  error: error instanceof Error ? error.message : String(error),
});

interface Session {
  track: AudioTrack;
  status: PlayerStatus;
  abort: AbortController;
  entry?: number;
  recovery: boolean;
  restoring: boolean;
  paused: boolean;
}

interface PlaylistEntry {
  id: number;
}

const NORMALIZER = '@archivetune-normalize';
const NORMALIZER_FILTER = `${NORMALIZER}:lavfi=[dynaudnorm=f=500:g=31:p=0.95:m=10.0:r=0.9]`;

function makeSession(track: AudioTrack, requestId: number, position = 0): Session {
  return {
    track,
    status: { requestId, phase: 'loading', position, duration: 0 },
    abort: new AbortController(),
    recovery: false,
    restoring: false,
    paused: false,
  };
}

function validTrack(track: AudioTrack): boolean {
  if (!track || typeof track.id !== 'string' || typeof track.title !== 'string' || typeof track.artist !== 'string') {
    return false;
  }
  if (track.source === 'local') return typeof track.path === 'string' && path.isAbsolute(track.path);
  return track.source === 'youtube' || track.source === 'spotify';
}

export class Playback {
  private connection?: MpvConnection;
  private active?: Session;
  private next?: Session;
  private startedEntry?: number;
  private bufferedEvents?: MpvEvent[];
  private commands = Promise.resolve<unknown>(undefined);
  private settings: AudioSettings = { volume: 0.8, speed: 1, normalization: false };

  constructor(
    private resolveTrack: (track: AudioTrack, signal: AbortSignal) => Promise<string>,
    private progress: (status: PlayerStatus) => void,
    private ended: (event: PlayerEnded) => void,
    private connect = startMpv,
  ) {}

  async play(track: AudioTrack, requestId: number, position = 0): Promise<PlayerResult> {
    if (!validTrack(track) || !Number.isSafeInteger(requestId) || !Number.isFinite(position) || position < 0) {
      return failure('Invalid playback request');
    }
    this.active?.abort.abort();
    this.cancelNext();
    const session = makeSession(track, requestId, position);
    this.active = session;
    this.startedEntry = undefined;
    this.report(session);
    return this.load(session);
  }

  private async load(session: Session): Promise<PlayerResult> {
    const stopped = this.run(async () => {
      if (session === this.active) await this.connection?.command(['stop']);
    });

    try {
      const [url] = await Promise.all([this.resolveTrack(session.track, session.abort.signal), stopped]);
      await this.run(async () => {
        if (session !== this.active) throw new Error('Playback request superseded');
        const client = await this.getConnection();
        if (session !== this.active) throw new Error('Playback request superseded');
        session.restoring = session.status.position > 0;
        await client.command(['set_property', 'pause', session.restoring || session.paused]);
        if (session !== this.active) throw new Error('Playback request superseded');
        await this.loadEntry(client, session, url, 'replace');
      });
      return OK;
    } catch (error) {
      if (session === this.active && session.status.phase === 'loading') {
        return this.fail(session, error);
      }
      return failure(error);
    }
  }

  async prepare(requestId: number, next: { track: AudioTrack; requestId: number } | null): Promise<PlayerResult> {
    const current = this.active;
    if (!current || current.status.requestId !== requestId ||
      (next && (!validTrack(next.track) || !Number.isSafeInteger(next.requestId) || next.requestId === requestId))) {
      return failure('Invalid next track request');
    }

    this.cancelNext();
    const session = next ? makeSession(next.track, next.requestId) : undefined;
    this.next = session;
    try {
      const cleared = this.run(async () => {
        if (current === this.active && this.next === session) await this.connection?.command(['playlist-clear']);
      });
      if (!session) {
        await cleared;
        return OK;
      }

      const [url] = await Promise.all([this.resolveTrack(session.track, session.abort.signal), cleared]);
      await this.run(async () => {
        if (this.next !== session || this.active !== current || !this.connection ||
          (current.status.phase !== 'playing' && current.status.phase !== 'paused')) {
          throw new Error('Next track request superseded');
        }
        await this.loadEntry(this.connection, session, url, 'append');
      });
      return OK;
    } catch (error) {
      if (this.next === session) this.cancelNext();
      return failure(error);
    }
  }

  private async loadEntry(client: MpvConnection, session: Session, url: string, mode: 'append' | 'replace') {
    // Older mpv releases require a playlist query to obtain the entry ID.
    // Hold events until even an immediately failing file can be associated with its request.
    const events: MpvEvent[] = [];
    this.bufferedEvents = events;
    try {
      const result = await client.command(['loadfile', url, mode]) as { playlist_entry_id?: number } | undefined;
      let id = result?.playlist_entry_id;
      if (id === undefined) {
        const playlist = await client.command(['get_property', 'playlist']) as PlaylistEntry[];
        id = playlist.at(-1)?.id;
      }
      if (id === undefined) throw new Error('mpv did not register the track');
      session.entry = id;
    } finally {
      this.bufferedEvents = undefined;
      if (this.connection === client) {
        for (const event of events) this.onEvent(event);
      }
    }
  }

  private run<T>(command: () => Promise<T>): Promise<T> {
    const result = this.commands.then(command);
    this.commands = result.catch(() => {});
    return result;
  }

  private async getConnection(): Promise<MpvConnection> {
    if (this.connection) return this.connection;
    const client = this.connect((event) => {
      if (this.connection !== client) return;
      if (this.bufferedEvents) this.bufferedEvents.push(event);
      else this.onEvent(event);
    }, (error) => {
      if (this.connection !== client) return;
      this.connection = undefined;
      const session = this.active;
      if (session?.entry !== undefined && session.status.phase !== 'ended') {
        void this.fail(session, error);
      }
    });
    this.connection = client;
    try {
      await client.ready;
      await client.command(['set_property', 'volume', Math.round(this.settings.volume * 100)]);
      await client.command(['set_property', 'speed', this.settings.speed]);
      if (this.settings.normalization) await client.command(['af', 'add', NORMALIZER_FILTER]);
      return client;
    } catch (error) {
      if (this.connection === client) this.connection = undefined;
      client.close();
      throw error;
    }
  }

  private cancelNext() {
    this.next?.abort.abort();
    this.next = undefined;
  }

  private report(session: Session, change?: Partial<PlayerStatus>) {
    if (session !== this.active) return;
    if (change) Object.assign(session.status, change);
    this.progress({ ...session.status });
  }

  private async fail(session: Session, error: unknown): Promise<PlayerResult> {
    if (session !== this.active) return failure('Playback request superseded');
    this.cancelNext();
    session.entry = undefined;
    this.startedEntry = undefined;
    if (session.track.source !== 'local' && !session.recovery) {
      session.recovery = true;
      this.report(session, { phase: 'loading' });
      return this.load(session);
    }
    const result = failure(error);
    this.report(session, { phase: 'error', error: result.error });
    await this.run(async () => {
      if (session === this.active) await this.connection?.command(['stop']);
    }).catch(() => {});
    return result;
  }

  private onEvent(event: MpvEvent) {
    const session = this.active;
    if (!session || session.entry === undefined) return;
    if (session.status.phase === 'ended') {
      // The core can start a previously appended entry before a queue edit reaches it.
      if (event.event === 'start-file') {
        void this.run(async () => {
          if (this.active === session) await this.connection?.command(['stop']);
        }).catch(() => {});
      }
      return;
    }

    if (event.event === 'start-file') {
      this.startedEntry = event.playlist_entry_id;
      return;
    }
    if (event.event === 'end-file') {
      if (event.playlist_entry_id !== session.entry) return;
      this.startedEntry = undefined;
      // mpv can report a truncated network stream as EOF.
      const duration = session.status.duration || session.track.duration;
      const truncated = session.track.source !== 'local' && duration > 2 && session.status.position < duration - 2;
      if (event.reason === 'eof' && !truncated && session.status.phase !== 'loading') {
        const next = this.next;
        this.report(session, { phase: 'ended', position: Math.max(session.status.position, session.status.duration) });
        this.ended({
          requestId: session.status.requestId,
          nextRequestId: next?.entry !== undefined ? next.status.requestId : undefined,
        });
        if (next?.entry !== undefined) {
          this.active = next;
          this.next = undefined;
          this.report(next);
        } else {
          this.cancelNext();
        }
      } else {
        const error = event.reason === 'eof' || event.reason === 'error'
          ? 'The audio stream was interrupted or could not be opened'
          : 'Playback stopped unexpectedly';
        void this.fail(session, error);
      }
      return;
    }
    if (this.startedEntry !== session.entry) return;

    if (event.event === 'file-loaded') {
      if (session.restoring) void this.restorePosition(session);
      else this.report(session, { phase: session.paused ? 'paused' : 'playing' });
      return;
    }
    if (event.event !== 'property-change') return;
    if (event.name === 'duration' && typeof event.data === 'number' && Number.isFinite(event.data)) {
      this.report(session, { duration: Math.max(0, event.data) });
      return;
    }
    if (session.status.phase === 'loading') return;
    if (event.name === 'pause' && typeof event.data === 'boolean') {
      session.paused = event.data;
      this.report(session, { phase: event.data ? 'paused' : 'playing' });
    } else if (event.name === 'time-pos' && typeof event.data === 'number' && Number.isFinite(event.data)) {
      this.report(session, { position: Math.max(0, event.data) });
    }
  }

  private async restorePosition(session: Session) {
    const entry = session.entry;
    try {
      await this.run(async () => {
        if (this.active !== session || this.startedEntry !== entry || !this.connection) return;
        const client = this.connection;
        await client.command(['seek', session.status.position, 'absolute+exact']);
        if (this.active !== session || this.startedEntry !== entry || this.connection !== client) return;
        await client.command(['set_property', 'pause', session.paused]);
        if (this.active === session && this.startedEntry === entry && this.connection === client) {
          session.restoring = false;
          this.report(session, { phase: session.paused ? 'paused' : 'playing' });
        }
      });
    } catch (error) {
      if (session === this.active && session.entry === entry) await this.fail(session, error);
    }
  }

  async pause(requestId: number, paused: boolean): Promise<PlayerResult> {
    return this.control(requestId, async (client, session) => {
      await client.command(['set_property', 'pause', paused]);
      if (this.startedEntry === session.entry) {
        session.paused = paused;
        this.report(session, { phase: paused ? 'paused' : 'playing' });
      }
    });
  }

  async seek(requestId: number, position: number): Promise<PlayerResult> {
    if (!Number.isFinite(position)) return failure('Invalid seek position');
    return this.control(requestId, async (client, session) => {
      const target = Math.max(0, Math.min(position, session.status.duration || Infinity));
      await client.command(['seek', target, 'absolute+exact']);
    });
  }

  private async control(requestId: number, update: (client: MpvConnection, session: Session) => Promise<void>): Promise<PlayerResult> {
    try {
      await this.run(async () => {
        const session = this.active;
        if (!this.connection || session?.status.requestId !== requestId || session.entry === undefined ||
          this.startedEntry !== session.entry || (session.status.phase !== 'playing' && session.status.phase !== 'paused')) {
          throw new Error('The requested track is no longer ready');
        }
        await update(this.connection, session);
      });
      return OK;
    } catch (error) {
      return failure(error);
    }
  }

  async stop(requestId: number): Promise<PlayerResult> {
    const session = this.active;
    if (!session || session.status.requestId !== requestId) return failure('Playback request superseded');
    this.cancelNext();
    session.abort.abort();
    this.report(session, { phase: 'stopped', position: 0, duration: 0 });
    this.active = undefined;
    try {
      await this.run(async () => { await this.connection?.command(['stop']); });
      return OK;
    } catch (error) {
      return failure(error);
    }
  }

  async configure(settings: Partial<AudioSettings>): Promise<PlayerResult> {
    if (!settings || (settings.volume !== undefined && (!Number.isFinite(settings.volume) || settings.volume < 0 || settings.volume > 1)) ||
      (settings.speed !== undefined && (!Number.isFinite(settings.speed) || settings.speed < 0.5 || settings.speed > 2)) ||
      (settings.normalization !== undefined && typeof settings.normalization !== 'boolean')) {
      return failure('Invalid audio settings');
    }
    try {
      await this.run(async () => {
        const client = this.connection;
        if (settings.volume !== undefined && settings.volume !== this.settings.volume) {
          await client?.command(['set_property', 'volume', Math.round(settings.volume * 100)]);
          this.settings.volume = settings.volume;
        }
        if (settings.speed !== undefined && settings.speed !== this.settings.speed) {
          await client?.command(['set_property', 'speed', settings.speed]);
          this.settings.speed = settings.speed;
        }
        if (settings.normalization !== undefined && settings.normalization !== this.settings.normalization) {
          await client?.command(['af', settings.normalization ? 'add' : 'remove', settings.normalization ? NORMALIZER_FILTER : NORMALIZER]);
          this.settings.normalization = settings.normalization;
        }
      });
      return OK;
    } catch (error) {
      return failure(error);
    }
  }

  close() {
    this.active?.abort.abort();
    this.active = undefined;
    this.cancelNext();
    const client = this.connection;
    this.connection = undefined;
    this.startedEntry = undefined;
    client?.close();
  }
}
