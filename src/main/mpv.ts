import { spawn } from 'node:child_process';
import { rmSync } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

export type MpvCommand = [string, ...(string | number | boolean)[]];
export interface MpvEvent {
  event: string;
  playlist_entry_id?: number;
  reason?: string;
  name?: string;
  data?: unknown;
}

export interface MpvConnection {
  ready: Promise<void>;
  command(command: MpvCommand): Promise<unknown>;
  close(): void;
}

interface Reply {
  request_id?: number;
  error?: string;
  data?: unknown;
  event?: string;
}

let pipeId = 0;
const MAX_LINE = 1024 * 1024;
const COMMAND_TIMEOUT = 5000;

function connect(endpoint: string, signal: AbortSignal): Promise<net.Socket> {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection({ path: endpoint, signal });
    socket.once('error', reject);
    socket.once('connect', () => resolve(socket));
  });
}

export function startMpv(onEvent: (message: MpvEvent) => void, onDisconnect: (error: Error) => void): MpvConnection {
  const name = `archivetune-mpv-${process.pid}-${++pipeId}`;
  const windows = process.platform === 'win32';
  const endpoint = windows ? path.win32.join('\\\\.\\pipe', name) : path.join(os.tmpdir(), name + '.sock');
  const abort = new AbortController();
  const child = spawn('mpv', [
    '--idle=yes',
    '--no-video',
    '--no-terminal',
    `--input-ipc-server=${endpoint}`,
    '--audio-display=no',
    '--gapless-audio=yes',
    '--prefetch-playlist=yes',
    '--demuxer-max-bytes=10M',
    '--demuxer-max-back-bytes=5M',
    '--network-timeout=8',
    '--stream-lavf-o-append=reconnect=1,reconnect_streamed=1,reconnect_on_network_error=1,reconnect_delay_max=2',
  ], { stdio: 'ignore', windowsHide: true });

  let socket: net.Socket | undefined;
  let requestId = 0;
  let buffer = '';
  let closed = false;
  let terminalError: Error | undefined;
  const pending = new Map<number, (error?: Error, data?: unknown) => void>();

  function removeEndpoint() {
    if (!windows) {
      try { rmSync(endpoint, { force: true }); } catch { /* The socket may already be gone. */ }
    }
  }

  function close(error?: Error) {
    if (closed) return;
    closed = true;
    terminalError = error ?? new Error('mpv connection closed');
    abort.abort();
    socket?.destroy();
    child.kill();
    removeEndpoint();
    for (const settle of pending.values()) settle(terminalError);
    if (error) onDisconnect(error);
  }

  child.once('error', (error: NodeJS.ErrnoException) => {
    close(new Error(error.code === 'ENOENT' ? 'mpv was not found on PATH' : error.message));
  });
  child.once('close', () => {
    removeEndpoint();
    close(new Error('mpv exited'));
  });

  function command(args: MpvCommand): Promise<unknown> {
    return new Promise((resolve, reject) => {
      if (closed || !socket || socket.destroyed) {
        reject(new Error('mpv is not connected'));
        return;
      }

      const id = ++requestId;
      const timer = setTimeout(() => close(new Error(`mpv timed out responding to ${args[0]}`)), COMMAND_TIMEOUT);
      const settle = (error?: Error, data?: unknown) => {
        clearTimeout(timer);
        pending.delete(id);
        if (error) reject(error);
        else resolve(data);
      };

      pending.set(id, settle);
      socket.write(JSON.stringify({ command: args, request_id: id }) + '\n', (error) => {
        if (error) close(error);
      });
    });
  }

  const ready = (async () => {
    for (let attempt = 0; ; attempt++) {
      abort.signal.throwIfAborted();
      try {
        socket = await connect(endpoint, abort.signal);
        break;
      } catch (error) {
        if (attempt === 24) throw error;
        await delay(100, undefined, { signal: abort.signal });
      }
    }

    if (closed) {
      socket.destroy();
      throw new Error('mpv connection closed');
    }
    socket.on('error', close);
    socket.once('close', () => close(new Error('mpv disconnected')));
    socket.setEncoding('utf8');
    socket.on('data', (data: string) => {
      buffer += data;
      let newline: number;
      while (!closed && (newline = buffer.indexOf('\n')) !== -1) {
        if (newline > MAX_LINE) {
          close(new Error('mpv returned an oversized IPC message'));
          return;
        }
        const line = buffer.slice(0, newline);
        buffer = buffer.slice(newline + 1);
        let message: Reply | null;
        try { message = JSON.parse(line); } catch { continue; }
        if (!message) continue;
        if (message.request_id !== undefined) {
          const error = message.error === 'success' ? undefined : new Error(message.error || 'mpv rejected command');
          pending.get(message.request_id)?.(error, message.data);
        } else if (message.event) {
          onEvent(message as MpvEvent);
        }
      }
      if (buffer.length > MAX_LINE) close(new Error('mpv returned an oversized IPC message'));
    });
    await Promise.all(['time-pos', 'duration', 'pause'].map((property, index) =>
      command(['observe_property', index + 1, property])
    ));
  })().catch((error: Error) => {
    close(error);
    throw terminalError;
  });
  return { ready, command, close: () => close() };
}
