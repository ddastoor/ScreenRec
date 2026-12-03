import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';

function compilePortalTestHarness(outBin: string): void {
  const cflags = execFileSync('pkg-config', ['--cflags', 'gio-unix-2.0', 'x11'], {
    encoding: 'utf-8',
  })
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  const libs = execFileSync('pkg-config', ['--libs', 'gio-unix-2.0', 'x11'], {
    encoding: 'utf-8',
  })
    .trim()
    .split(/\s+/)
    .filter(Boolean);

  const root = process.cwd();
  execFileSync(
    'gcc',
    [
      '-std=c11',
      '-O2',
      '-Wall',
      '-Wextra',
      '-Werror',
      '-DHAVE_X11',
      ...cflags,
      '-o',
      outBin,
      path.join(root, 'native/tests/test_wayland_portal.c'),
      path.join(root, 'native/src/wayland_portal.c'),
      path.join(root, 'native/src/core.c'),
      ...libs,
    ],
    { stdio: 'pipe' }
  );
}

async function waitForStdoutLine(proc: ChildProcess, expectedSubstr: string, timeoutMs = 4000): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    let buf = '';
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error(`Timed out waiting for '${expectedSubstr}' (got: ${buf})`));
    }, timeoutMs);

    const onData = (chunk: Buffer) => {
      buf += chunk.toString('utf-8');
      const lines = buf.split('\n');
      for (const line of lines) {
        if (line.includes(expectedSubstr)) {
          cleanup();
          resolve(line.trim());
          return;
        }
      }
    };
    const onExit = (code: number | null) => {
      cleanup();
      reject(new Error(`Process exited early (${code}) before emitting '${expectedSubstr}': ${buf}`));
    };
    const cleanup = () => {
      clearTimeout(timer);
      proc.stdout?.off('data', onData);
      proc.off('exit', onExit);
    };
    proc.stdout?.on('data', onData);
    proc.on('exit', onExit);
  });
}

async function withIsolatedDbus<T>(fn: (busAddress: string) => Promise<T>): Promise<T> {
  const dbus = spawn('dbus-daemon', ['--session', '--nofork', '--print-address=1', '--nopidfile'], {
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  try {
    const addr = await waitForStdoutLine(dbus, 'unix:', 4000);
    return await fn(addr);
  } finally {
    dbus.kill('SIGTERM');
    await new Promise((r) => setTimeout(r, 120));
  }
}

async function withXvfb<T>(displayNum: number, fn: (disp: string) => Promise<T>): Promise<T> {
  const disp = `:${displayNum}`;
  const sock = `/tmp/.X11-unix/X${displayNum}`;
  const xvfb = spawn('Xvfb', [disp, '-screen', '0', '1280x800x24', '-nolisten', 'tcp', '-ac'], {
    stdio: 'ignore',
  });
  try {
    const deadline = Date.now() + 4000;
    while (!fs.existsSync(sock) && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 80));
    }
    await new Promise((r) => setTimeout(r, 200));
    return await fn(disp);
  } finally {
    xvfb.kill('SIGTERM');
    await new Promise((r) => setTimeout(r, 120));
  }
}

test('Wayland ScreenCast portal D-Bus integration: upfront open, source types, cursor modes, fd close, and cancel cleanup', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sr-wl-portal-test-'));
  const harnessBin = path.join(tmpDir, 'test_wayland_portal');
  compilePortalTestHarness(harnessBin);

  try {
    // 1. Success flow across Screen, Window, Browser, Region + Session.Close cleanup
    await withIsolatedDbus(async (busAddress) => {
      const logPath = path.join(tmpDir, 'portal-ok.log');
      const mockProc = spawn(harnessBin, ['--mock-portal', logPath], {
        env: { ...process.env, DBUS_SESSION_BUS_ADDRESS: busAddress },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      try {
        await waitForStdoutLine(mockProc, 'READY', 4000);
        const out = execFileSync(harnessBin, ['--run-tests'], {
          env: { ...process.env, DBUS_SESSION_BUS_ADDRESS: busAddress },
          encoding: 'utf-8',
          timeout: 15000,
        });
        assert.match(out, /Wayland ScreenCast portal open\/reuse\/close D-Bus integration tests passed/);
      } finally {
        mockProc.kill('SIGTERM');
        await new Promise((r) => setTimeout(r, 100));
      }

      const logLines = fs.readFileSync(logPath, 'utf-8').trim().split('\n').filter(Boolean);
      assert.equal(logLines.filter((l) => l === 'CreateSession').length, 4);
      assert.equal(logLines.filter((l) => l === 'OpenPipeWireRemote').length, 4);
      assert.equal(logLines.filter((l) => l === 'Session.Close').length, 4);
      assert.equal(logLines.filter((l) => l === 'SelectSources types=1 cursor_mode=2').length, 2);
      assert.equal(logLines.filter((l) => l === 'SelectSources types=2 cursor_mode=1').length, 1);
      assert.equal(logLines.filter((l) => l === 'SelectSources types=2 cursor_mode=2').length, 1);
    });

    // 2. Portal cancelation cleans up created session via Session.Close
    await withIsolatedDbus(async (busAddress) => {
      const cancelLog = path.join(tmpDir, 'portal-cancel.log');
      const mockProc = spawn(harnessBin, ['--mock-portal', cancelLog, '--cancel-start'], {
        env: { ...process.env, DBUS_SESSION_BUS_ADDRESS: busAddress },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      try {
        await waitForStdoutLine(mockProc, 'READY', 4000);
        const out = execFileSync(harnessBin, ['--run-cancel-test'], {
          env: { ...process.env, DBUS_SESSION_BUS_ADDRESS: busAddress },
          encoding: 'utf-8',
          timeout: 15000,
        });
        assert.match(out, /Wayland ScreenCast portal cancelation test passed/);
      } finally {
        mockProc.kill('SIGTERM');
        await new Promise((r) => setTimeout(r, 100));
      }

      const cancelLines = fs.readFileSync(cancelLog, 'utf-8').trim().split('\n').filter(Boolean);
      assert.ok(cancelLines.includes('Start canceled'));
      assert.ok(cancelLines.includes('Session.Close'), 'Canceled portal session must still invoke Session.Close');
    });

    // 3. Missing D-Bus bus returns clean error without crash
    const noBusOut = execFileSync(harnessBin, ['--run-no-dbus-test'], {
      encoding: 'utf-8',
      timeout: 5000,
    });
    assert.match(noBusOut, /Wayland ScreenCast missing-D-Bus error test passed/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Native X11 window probe, non-blocking --gui-self-test with SNI D-Bus watcher under Xvfb, and zero extra shared libs', async () => {
  const root = process.cwd();
  const appBin = path.join(root, 'native/bin/screenrec');
  if (!fs.existsSync(appBin)) {
    execFileSync('make', ['-C', 'native', 'all'], { cwd: root, stdio: 'pipe' });
  }

  const mode = fs.statSync(appBin).mode & 0o777;
  assert.equal(mode, 0o755, `Expected native/bin/screenrec mode 0755, got 0${mode.toString(8)}`);

  const lddOut = execFileSync('ldd', [appBin], { encoding: 'utf-8' });
  assert.match(lddOut, /libgtk-3\.so\.0/);
  assert.match(lddOut, /libgio-2\.0\.so\.0/);
  assert.match(lddOut, /libX11\.so\.6/);
  assert.equal(/appindicator/i.test(lddOut), false, 'Must not link external appindicator shared libraries');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sr-native-wf-'));
  const harnessBin = path.join(tmpDir, 'test_wayland_portal');
  compilePortalTestHarness(harnessBin);

  try {
    await withXvfb(95, async (disp) => {
      // 1. Real X11 window enumeration + xwininfo parsing on Xvfb
      const probeOut = execFileSync(harnessBin, ['--run-x11-window-probe', disp, 'Mozilla Firefox'], {
        encoding: 'utf-8',
        timeout: 10000,
      });
      assert.match(probeOut, /Real X11 window listing \+ xwininfo parsing probe passed/);

      // 2. --gui-self-test under Xvfb + isolated D-Bus with mock org.kde.StatusNotifierWatcher
      await withIsolatedDbus(async (busAddress) => {
        const sniLog = path.join(tmpDir, 'sni.log');
        const watcher = spawn(harnessBin, ['--mock-sni-watcher', sniLog], {
          env: { ...process.env, DBUS_SESSION_BUS_ADDRESS: busAddress },
          stdio: ['ignore', 'pipe', 'pipe'],
        });
        try {
          await waitForStdoutLine(watcher, 'READY', 4000);
          const pngOut = path.join(tmpDir, 'selftest-sni.png');
          execFileSync(appBin, ['--gui-self-test', pngOut], {
            env: {
              ...process.env,
              HOME: tmpDir,
              XDG_CONFIG_HOME: path.join(tmpDir, '.config'),
              XDG_RUNTIME_DIR: tmpDir,
              DISPLAY: disp,
              WAYLAND_DISPLAY: '',
              XDG_SESSION_TYPE: 'x11',
              DBUS_SESSION_BUS_ADDRESS: busAddress,
            },
            stdio: 'pipe',
            timeout: 25000,
          });
          assert.equal(fs.existsSync(pngOut), true);
          assert.ok(fs.statSync(pngOut).size > 1000);
        } finally {
          watcher.kill('SIGTERM');
          await new Promise((r) => setTimeout(r, 100));
        }

        const sniLines = fs.readFileSync(sniLog, 'utf-8').trim().split('\n').filter(Boolean);
        assert.ok(
          sniLines.some((l) => l.includes('RegisterStatusNotifierItem /StatusNotifierItem')),
          `Expected RegisterStatusNotifierItem call on mock watcher, got: ${JSON.stringify(sniLines)}`
        );
      });
    });
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
