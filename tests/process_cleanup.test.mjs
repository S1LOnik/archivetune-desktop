import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const processCleanupPath = require.resolve('../dist/main/processCleanup.js');
const {
  defaultIsPidAlive,
  isChildProcessAlive,
  killChildProcessesSync,
  unlinkPidSockets,
  cleanupStaleMpvSockets,
  resolveSpawnWithParentDeathSig,
} = require(processCleanupPath);

function waitForExit(proc, timeoutMs = 3000) {
  return new Promise((resolve, reject) => {
    if (proc.exitCode !== null || proc.signalCode !== null) {
      resolve({ code: proc.exitCode, signal: proc.signalCode });
      return;
    }
    const timer = setTimeout(() => {
      reject(new Error(`Timed out waiting for child PID ${proc.pid} to exit`));
    }, timeoutMs);
    proc.once('exit', (code, signal) => {
      clearTimeout(timer);
      resolve({ code, signal });
    });
  });
}

test('cleanupStaleMpvSockets removes dead PID sockets and preserves live PID sockets and unrelated files', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'at-cleanup-test-'));
  try {
    const deadPid = 999991;
    const livePid = 999992;
    const currentPid = 999993;

    const deadA = path.join(tmpDir, `at-${deadPid}-A.sock`);
    const deadB = path.join(tmpDir, `at-${deadPid}-B.sock`);
    const liveA = path.join(tmpDir, `at-${livePid}-A.sock`);
    const ownB = path.join(tmpDir, `at-${currentPid}-B.sock`);
    const unrelated = path.join(tmpDir, 'at-build');
    const badName = path.join(tmpDir, 'at-abc-A.sock');

    for (const file of [deadA, deadB, liveA, ownB, unrelated, badName]) {
      fs.writeFileSync(file, '');
    }

    const result = cleanupStaleMpvSockets({
      tmpDir,
      currentPid,
      platform: 'linux',
      isPidAlive: (pid) => pid === livePid,
    });

    assert.equal(result.scanned, 4);
    assert.deepEqual(result.removed.sort(), [deadA, deadB].sort());
    assert.deepEqual(result.skippedLive.sort(), [liveA, ownB].sort());
    assert.deepEqual(result.errors, []);

    assert.equal(fs.existsSync(deadA), false);
    assert.equal(fs.existsSync(deadB), false);
    assert.equal(fs.existsSync(liveA), true);
    assert.equal(fs.existsSync(ownB), true);
    assert.equal(fs.existsSync(unrelated), true);
    assert.equal(fs.existsSync(badName), true);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('cleanupStaleMpvSockets handles missing directory and win32 gracefully', () => {
  const missingResult = cleanupStaleMpvSockets({
    tmpDir: path.join(os.tmpdir(), `does-not-exist-${Date.now()}-${Math.random()}`),
    platform: 'linux',
  });
  assert.equal(missingResult.scanned, 0);
  assert.equal(missingResult.removed.length, 0);
  assert.equal(missingResult.errors.length, 1);

  const winResult = cleanupStaleMpvSockets({
    tmpDir: os.tmpdir(),
    platform: 'win32',
  });
  assert.equal(winResult.scanned, 0);
  assert.equal(winResult.removed.length, 0);
  assert.equal(winResult.errors.length, 0);
});

test('unlinkPidSockets only removes sockets belonging to the specified PID', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'at-unlink-test-'));
  try {
    const targetPid = 12345;
    const otherPid = 54321;
    const targetA = path.join(tmpDir, `at-${targetPid}-A.sock`);
    const targetB = path.join(tmpDir, `at-${targetPid}-B.sock`);
    const otherA = path.join(tmpDir, `at-${otherPid}-A.sock`);

    for (const file of [targetA, targetB, otherA]) {
      fs.writeFileSync(file, '');
    }

    const removed = unlinkPidSockets(targetPid, tmpDir, 'linux');
    assert.deepEqual(removed.sort(), [targetA, targetB].sort());
    assert.equal(fs.existsSync(targetA), false);
    assert.equal(fs.existsSync(targetB), false);
    assert.equal(fs.existsSync(otherA), true);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('defaultIsPidAlive detects live process and invalid PIDs', () => {
  assert.equal(defaultIsPidAlive(process.pid), true);
  assert.equal(defaultIsPidAlive(0), false);
  assert.equal(defaultIsPidAlive(-42), false);
  assert.equal(defaultIsPidAlive(12.5), false);
});

test('killChildProcessesSync signals only alive processes', () => {
  const signals = [];
  const alive = {
    pid: 101,
    exitCode: null,
    signalCode: null,
    kill(sig) {
      signals.push({ pid: 101, sig });
      return true;
    },
  };
  const exited = {
    pid: 102,
    exitCode: 0,
    signalCode: null,
    kill(sig) {
      signals.push({ pid: 102, sig });
      return true;
    },
  };
  const signaled = {
    pid: 103,
    exitCode: null,
    signalCode: 'SIGTERM',
    kill(sig) {
      signals.push({ pid: 103, sig });
      return true;
    },
  };

  assert.equal(isChildProcessAlive(alive), true);
  assert.equal(isChildProcessAlive(exited), false);
  assert.equal(isChildProcessAlive(signaled), false);
  assert.equal(isChildProcessAlive(null), false);

  const count = killChildProcessesSync([alive, exited, signaled, null, undefined], 'SIGTERM');
  assert.equal(count, 1);
  assert.deepEqual(signals, [{ pid: 101, sig: 'SIGTERM' }]);
});

test('real child process is terminated by SIGTERM and SIGKILL fallback, and stale socket is cleaned', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'at-real-proc-test-'));
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000);'], {
    stdio: 'ignore',
    detached: false,
  });

  try {
    assert.ok(child.pid && child.pid > 0);
    assert.equal(defaultIsPidAlive(child.pid), true);

    const sockPath = path.join(tmpDir, `at-${child.pid}-A.sock`);
    fs.writeFileSync(sockPath, '');

    // While child is alive, cleanupStaleMpvSockets must NOT touch its socket
    const beforeKill = cleanupStaleMpvSockets({ tmpDir, currentPid: process.pid, platform: 'linux' });
    assert.deepEqual(beforeKill.removed, []);
    assert.deepEqual(beforeKill.skippedLive, [sockPath]);
    assert.equal(fs.existsSync(sockPath), true);

    // Send SIGTERM and wait for exit
    const signaled = killChildProcessesSync([child], 'SIGTERM');
    assert.equal(signaled, 1);
    const exitInfo = await waitForExit(child);
    assert.equal(exitInfo.signal, 'SIGTERM');
    assert.equal(defaultIsPidAlive(child.pid), false);

    // Now that child is dead, cleanupStaleMpvSockets must unlink its stale socket
    const afterKill = cleanupStaleMpvSockets({ tmpDir, currentPid: process.pid, platform: 'linux' });
    assert.deepEqual(afterKill.removed, [sockPath]);
    assert.equal(fs.existsSync(sockPath), false);
  } finally {
    if (isChildProcessAlive(child)) {
      child.kill('SIGKILL');
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('resolveSpawnWithParentDeathSig wraps on Linux when setpriv is available and falls back otherwise', () => {
  const originalArgs = ['--idle', '--no-video'];

  const linuxWrapped = resolveSpawnWithParentDeathSig('mpv', originalArgs, {
    platform: 'linux',
    setprivPath: '/usr/bin/setpriv',
  });
  assert.deepEqual(linuxWrapped, {
    command: '/usr/bin/setpriv',
    args: ['--pdeathsig', 'KILL', '--', 'mpv', '--idle', '--no-video'],
  });
  assert.deepEqual(originalArgs, ['--idle', '--no-video']);

  const missingSetpriv = resolveSpawnWithParentDeathSig('mpv', originalArgs, {
    platform: 'linux',
    setprivPath: null,
  });
  assert.deepEqual(missingSetpriv, {
    command: 'mpv',
    args: ['--idle', '--no-video'],
  });

  const macFallback = resolveSpawnWithParentDeathSig('mpv', originalArgs, {
    platform: 'darwin',
    setprivPath: '/usr/bin/setpriv',
  });
  assert.deepEqual(macFallback, {
    command: 'mpv',
    args: ['--idle', '--no-video'],
  });

  const winFallback = resolveSpawnWithParentDeathSig('mpv', originalArgs, {
    platform: 'win32',
    setprivPath: '/usr/bin/setpriv',
  });
  assert.deepEqual(winFallback, {
    command: 'mpv',
    args: ['--idle', '--no-video'],
  });
});

test(
  'Linux PR_SET_PDEATHSIG kills child sleep process immediately when intermediate parent receives SIGKILL',
  { skip: process.platform !== 'linux' || !fs.existsSync('/usr/bin/setpriv') },
  async () => {
    const parentScript = `
      const { spawn } = require('node:child_process');
      const { resolveSpawnWithParentDeathSig } = require(process.argv[1]);
      const resolved = resolveSpawnWithParentDeathSig('sleep', ['30']);
      const child = spawn(resolved.command, resolved.args, { stdio: 'ignore', detached: false });
      process.stdout.write(String(child.pid) + '\\n');
      setInterval(() => {}, 1000);
    `;

    const parent = spawn(process.execPath, ['-e', parentScript, processCleanupPath], {
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: false,
    });

    let childPid = 0;
    try {
      childPid = await new Promise((resolve, reject) => {
        let stdout = '';
        let stderr = '';
        const timer = setTimeout(() => {
          reject(new Error(`Timed out waiting for child PID from parent (stderr: ${stderr})`));
        }, 3000);

        parent.stdout.on('data', (chunk) => {
          stdout += chunk.toString('utf8');
          const newlineIdx = stdout.indexOf('\n');
          if (newlineIdx !== -1) {
            const parsed = Number.parseInt(stdout.slice(0, newlineIdx).trim(), 10);
            if (Number.isInteger(parsed) && parsed > 0) {
              clearTimeout(timer);
              resolve(parsed);
            }
          }
        });

        parent.stderr.on('data', (chunk) => {
          stderr += chunk.toString('utf8');
        });

        parent.once('exit', (code, signal) => {
          clearTimeout(timer);
          reject(
            new Error(
              `Intermediate parent exited prematurely (code=${code}, signal=${signal}, stderr=${stderr})`,
            ),
          );
        });
      });

      assert.equal(defaultIsPidAlive(childPid), true);

      // Kill intermediate parent with SIGKILL; kernel must kill child via PR_SET_PDEATHSIG
      parent.kill('SIGKILL');
      const parentExit = await waitForExit(parent);
      assert.equal(parentExit.signal, 'SIGKILL');

      const deadline = Date.now() + 1000;
      while (defaultIsPidAlive(childPid) && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 25));
      }
      assert.equal(
        defaultIsPidAlive(childPid),
        false,
        `Expected child sleep PID ${childPid} to die automatically after parent SIGKILL`,
      );
    } finally {
      if (isChildProcessAlive(parent)) {
        parent.kill('SIGKILL');
      }
      if (childPid > 0 && defaultIsPidAlive(childPid)) {
        try {
          process.kill(childPid, 'SIGKILL');
        } catch {
          /* Ignore ESRCH. */
        }
      }
    }
  },
);
