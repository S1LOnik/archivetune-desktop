import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const MPV_SOCKET_FILE_RE = /^at-(\d+)-.+\.sock$/;

export interface KillableChildProcess {
  pid?: number;
  killed?: boolean;
  exitCode?: number | null;
  signalCode?: NodeJS.Signals | null;
  kill: (signal?: NodeJS.Signals | number) => boolean;
}

export interface StaleSocketCleanupOptions {
  tmpDir?: string;
  currentPid?: number;
  platform?: NodeJS.Platform;
  isPidAlive?: (pid: number) => boolean;
}

export interface StaleSocketCleanupResult {
  scanned: number;
  removed: string[];
  skippedLive: string[];
  errors: string[];
}

/**
 * Checks whether a PID is currently alive using signal 0.
 * Only ESRCH indicates the process does not exist; EPERM means it is alive.
 */
export function defaultIsPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err: unknown) {
    const code = (err as NodeJS.ErrnoException | null)?.code;
    if (code === 'ESRCH') return false;
    return true;
  }
}

export function isChildProcessAlive(proc: KillableChildProcess | null | undefined): boolean {
  if (!proc) return false;
  return proc.exitCode === null && proc.signalCode === null;
}

/**
 * Synchronously sends a signal to all still-running child processes.
 * Returns the number of processes signaled.
 */
export function killChildProcessesSync(
  targets: ReadonlyArray<KillableChildProcess | null | undefined>,
  signal: NodeJS.Signals = 'SIGTERM',
): number {
  let signaled = 0;
  for (const proc of targets) {
    if (!proc || !isChildProcessAlive(proc)) continue;
    try {
      proc.kill(signal);
      signaled += 1;
    } catch {
      /* Process may have already exited between check and kill. */
    }
  }
  return signaled;
}

/**
 * Removes all `/tmp/at-<pid>-*.sock` files belonging to the given PID.
 */
export function unlinkPidSockets(
  pid: number = process.pid,
  tmpDir: string = os.tmpdir(),
  platform: NodeJS.Platform = process.platform,
): string[] {
  if (platform === 'win32' || !Number.isInteger(pid) || pid <= 0) return [];
  const removed: string[] = [];
  let entries: string[];
  try {
    entries = fs.readdirSync(tmpDir);
  } catch {
    return removed;
  }

  for (const entry of entries) {
    const match = MPV_SOCKET_FILE_RE.exec(entry);
    if (!match) continue;
    const filePid = Number(match[1]);
    if (filePid !== pid) continue;
    const fullPath = path.join(tmpDir, entry);
    try {
      fs.unlinkSync(fullPath);
      removed.push(fullPath);
    } catch {
      /* Ignore ENOENT/permission errors during cleanup. */
    }
  }
  return removed;
}

/**
 * Scans `tmpDir` for `at-<pid>-*.sock` files and unlinks those whose owning
 * PID is no longer alive (`process.kill(pid, 0)` throws `ESRCH`).
 * Never removes sockets belonging to live PIDs or `currentPid`.
 */
export function cleanupStaleMpvSockets(
  options: StaleSocketCleanupOptions = {},
): StaleSocketCleanupResult {
  const tmpDir = options.tmpDir ?? os.tmpdir();
  const currentPid = options.currentPid ?? process.pid;
  const platform = options.platform ?? process.platform;
  const isPidAlive = options.isPidAlive ?? defaultIsPidAlive;

  const result: StaleSocketCleanupResult = {
    scanned: 0,
    removed: [],
    skippedLive: [],
    errors: [],
  };

  if (platform === 'win32') return result;

  let entries: string[];
  try {
    entries = fs.readdirSync(tmpDir);
  } catch (err: unknown) {
    result.errors.push(err instanceof Error ? err.message : String(err));
    return result;
  }

  for (const entry of entries) {
    const match = MPV_SOCKET_FILE_RE.exec(entry);
    if (!match) continue;
    result.scanned += 1;

    const pid = Number(match[1]);
    const fullPath = path.join(tmpDir, entry);

    if (!Number.isSafeInteger(pid) || pid <= 0 || pid === currentPid || isPidAlive(pid)) {
      result.skippedLive.push(fullPath);
      continue;
    }

    try {
      fs.unlinkSync(fullPath);
      result.removed.push(fullPath);
    } catch (err: unknown) {
      result.errors.push(`${fullPath}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  return result;
}
