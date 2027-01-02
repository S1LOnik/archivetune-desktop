import { execFile } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';

export interface VpnAutoRotateResult {
  rotated: boolean;
  reason: string;
}

export type VpnAutoRotateRunner = (reason: string) => Promise<VpnAutoRotateResult>;

const COOLDOWN_MS = 60_000;
const FAILURE_COOLDOWN_MS = 30_000;
const EXEC_TIMEOUT_MS = 12_000;

export function resolveVpnAutoRotateHelperPath(): string | null {
  const envPath = process.env.ARCHIVETUNE_VPN_ROTATE_HELPER;
  if (envPath && envPath.trim()) {
    return envPath.trim();
  }
  const candidates = [
    process.resourcesPath ? path.join(process.resourcesPath, 'scripts', 'vpn-auto-rotate.sh') : '',
    path.resolve(__dirname, '../../scripts/vpn-auto-rotate.sh'),
    path.join(os.homedir(), '.local', 'bin', 'vpn-auto-rotate'),
  ].filter(Boolean);
  for (const candidate of candidates) {
    try {
      if (fs.existsSync(candidate)) return candidate;
    } catch {
      // Ignore unreadable candidate path.
    }
  }
  return null;
}

function parseHelperOutput(stdout: string): VpnAutoRotateResult | null {
  const trimmed = stdout.trim();
  if (!trimmed) return null;
  try {
    const parsed = JSON.parse(trimmed) as { rotated?: unknown; reason?: unknown };
    if (typeof parsed.rotated === 'boolean' && typeof parsed.reason === 'string') {
      return { rotated: parsed.rotated, reason: parsed.reason };
    }
  } catch {
    // Ignore malformed stdout and fall back to error classification.
  }
  return null;
}

const defaultExecRunner: VpnAutoRotateRunner = (reason: string) =>
  new Promise<VpnAutoRotateResult>((resolve) => {
    const helperPath = resolveVpnAutoRotateHelperPath();
    if (!helperPath) {
      resolve({ rotated: false, reason: 'helper_missing' });
      return;
    }
    execFile(
      helperPath,
      [reason],
      { timeout: EXEC_TIMEOUT_MS, maxBuffer: 64 * 1024, windowsHide: true },
      (err, stdout) => {
        const parsed = parseHelperOutput(typeof stdout === 'string' ? stdout : '');
        if (parsed) {
          resolve(parsed);
          return;
        }
        if (err) {
          const code = (err as NodeJS.ErrnoException).code;
          if (code === 'ENOENT') {
            resolve({ rotated: false, reason: 'helper_missing' });
            return;
          }
          if (err.killed || code === 'ETIMEDOUT') {
            resolve({ rotated: false, reason: 'timeout' });
            return;
          }
          resolve({ rotated: false, reason: 'helper_error' });
          return;
        }
        resolve({ rotated: false, reason: 'invalid_output' });
      },
    );
  });

let inFlight: Promise<VpnAutoRotateResult> | null = null;
let lastRotatedAtMs = 0;
let lastFailedAtMs = 0;
let nowFn: () => number = () => Date.now();
let runner: VpnAutoRotateRunner = defaultExecRunner;

export async function tryAutoRotateVpnForBotCheck(reason: string): Promise<VpnAutoRotateResult> {
  if (inFlight) {
    return inFlight;
  }

  const now = nowFn();
  if (lastRotatedAtMs > 0 && now - lastRotatedAtMs < COOLDOWN_MS) {
    return { rotated: false, reason: 'cooldown' };
  }
  if (lastFailedAtMs > 0 && now - lastFailedAtMs < FAILURE_COOLDOWN_MS) {
    return { rotated: false, reason: 'cooldown' };
  }

  let task!: Promise<VpnAutoRotateResult>;
  task = (async (): Promise<VpnAutoRotateResult> => {
    try {
      const result = await runner(reason);
      if (result.rotated) {
        lastRotatedAtMs = nowFn();
        lastFailedAtMs = 0;
      } else {
        lastFailedAtMs = nowFn();
      }
      return result;
    } catch {
      lastFailedAtMs = nowFn();
      return { rotated: false, reason: 'runner_error' };
    } finally {
      if (inFlight === task) {
        inFlight = null;
      }
    }
  })();

  inFlight = task;
  return task;
}

export function setVpnAutoRotateRunnerForTest(
  customRunner?: VpnAutoRotateRunner,
  customNow?: () => number,
): void {
  runner = customRunner ?? defaultExecRunner;
  nowFn = customNow ?? (() => Date.now());
}

export function resetVpnAutoRotateForTest(): void {
  inFlight = null;
  lastRotatedAtMs = 0;
  lastFailedAtMs = 0;
  runner = defaultExecRunner;
  nowFn = () => Date.now();
}
