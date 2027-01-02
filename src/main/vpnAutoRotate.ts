import { execFile } from 'child_process';

export interface VpnAutoRotateResult {
  rotated: boolean;
  reason: string;
}

export type VpnAutoRotateRunner = (reason: string) => Promise<VpnAutoRotateResult>;

const DEFAULT_HELPER_PATH = '/home/s1lonik/.local/bin/vpn-auto-rotate';
const COOLDOWN_MS = 60_000;
const EXEC_TIMEOUT_MS = 12_000;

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
    const helperPath = process.env.ARCHIVETUNE_VPN_ROTATE_HELPER || DEFAULT_HELPER_PATH;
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

  let task!: Promise<VpnAutoRotateResult>;
  task = (async (): Promise<VpnAutoRotateResult> => {
    try {
      const result = await runner(reason);
      if (result.rotated) {
        lastRotatedAtMs = nowFn();
      }
      return result;
    } catch {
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
  runner = defaultExecRunner;
  nowFn = () => Date.now();
}
