import { ipcMain, type WebContents } from 'electron';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import type { AudioSettings, AudioTrack } from '../player-api';
import { Playback } from './playback';
import { getStreamUrl } from './ytmusic';
import { resolveSpotifyTrackToStream } from './spotify';

const execFileAsync = promisify(execFile);

export function setupPlayerIPC(getRenderer: () => WebContents | undefined) {
  function publish(channel: string, value: object) {
    const renderer = getRenderer();
    if (renderer && !renderer.isDestroyed() && !renderer.isCrashed()) renderer.send(channel, value);
  }

  const playback = new Playback(async (track, signal) => {
    if (track.source === 'local') return track.path!;
    try {
      const url = track.source === 'spotify'
        ? (await resolveSpotifyTrackToStream(track, signal)).url
        : await getStreamUrl(track.id, signal);
      if (!url) throw new Error('Empty stream URL');
      return url;
    } catch (error) {
      signal.throwIfAborted();
      console.warn('Audio stream resolution failed:', error instanceof Error ? error.name : error);
      throw new Error('Could not resolve the audio stream');
    }
  }, (status) => publish('player:progress', status), (event) => publish('player:ended', event));

  function handle<Args extends unknown[], Result>(channel: string, callback: (...args: Args) => Result) {
    ipcMain.handle(channel, (event, ...args: Args) => {
      if (event.sender !== getRenderer() || event.senderFrame !== event.sender.mainFrame) {
        return { ok: false, error: 'The player window is unavailable' };
      }
      return callback(...args);
    });
  }

  handle('player:play', (track: AudioTrack, id: number, position?: number) => playback.play(track, id, position));
  handle('player:prepare', (id: number, next: { track: AudioTrack; requestId: number } | null) => playback.prepare(id, next));
  handle('player:pause', (id: number) => playback.pause(id, true));
  handle('player:resume', (id: number) => playback.pause(id, false));
  handle('player:stop', (id: number) => playback.stop(id));
  handle('player:seek', (id: number, position: number) => playback.seek(id, position));
  handle('player:configure', (settings: Partial<AudioSettings>) => playback.configure(settings));

  // Download track to ~/Music
  handle('player:downloadTrack', async (track: { title: string; artist: string; id: string }) => {
    try {
      const musicDir = path.join(os.homedir(), 'Music');
      if (!fs.existsSync(musicDir)) fs.mkdirSync(musicDir, { recursive: true });

      const safeTitle = `${track.artist} - ${track.title}`.replace(/[\\/:*?"<>|]/g, '_');
      const outPath = path.join(musicDir, `${safeTitle}.%(ext)s`);

      const targetUrl = track.id.startsWith('http')
        ? track.id
        : `https://www.youtube.com/watch?v=${track.id}`;

      await execFileAsync('yt-dlp', [
        '-x',
        '--audio-format', 'mp3',
        '--audio-quality', '0',
        '--embed-thumbnail',
        '--add-metadata',
        '-o', outPath,
        '--no-playlist',
        targetUrl,
      ], { timeout: 120000 });

      return { ok: true, path: musicDir };
    } catch (err: any) {
      console.error('Download error', err);
      return { ok: false, error: err.message || String(err) };
    }
  });
  return () => playback.close();
}
