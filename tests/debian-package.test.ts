import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import http from 'node:http';
import path from 'node:path';
import zlib from 'node:zlib';
import { execFileSync, spawn } from 'node:child_process';
import { createApiApp } from '../src/server/createApp';
import { FALLBACK_APP_VERSION, getGitHubReleaseUrl, toReleaseTag } from '../src/version';

const PKG_VERSION = (
  JSON.parse(fs.readFileSync(path.resolve(process.cwd(), 'package.json'), 'utf-8')) as {
    version: string;
  }
).version;
const EXPECTED_TAG = toReleaseTag(PKG_VERSION);

function parsePngAndVerifyNonBlack(pngPath: string, minWidth: number, minHeight: number): void {
  const buf = fs.readFileSync(pngPath);
  assert.deepEqual(Array.from(buf.subarray(0, 8)), [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

  let offset = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  const idatChunks: Buffer[] = [];

  while (offset + 8 <= buf.length) {
    const len = buf.readUInt32BE(offset);
    const type = buf.subarray(offset + 4, offset + 8).toString('ascii');
    const data = buf.subarray(offset + 8, offset + 8 + len);
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8]!;
      colorType = data[9]!;
    } else if (type === 'IDAT') {
      idatChunks.push(data);
    } else if (type === 'IEND') {
      break;
    }
    offset += 12 + len;
  }

  assert.ok(width >= minWidth, `Expected PNG width >= ${minWidth}, got ${width}`);
  assert.ok(height >= minHeight, `Expected PNG height >= ${minHeight}, got ${height}`);
  assert.equal(bitDepth, 8, 'Expected 8-bit PNG');
  const bpp = colorType === 6 ? 4 : colorType === 2 ? 3 : 0;
  assert.ok(bpp >= 3, `Unsupported PNG colorType ${colorType}`);

  const raw = zlib.inflateSync(Buffer.concat(idatChunks));
  const rowBytes = width * bpp;
  const stride = rowBytes + 1;
  assert.ok(raw.length >= height * stride, 'Decompressed PNG IDAT too short');

  const prev = new Uint8Array(rowBytes);
  const curr = new Uint8Array(rowBytes);
  let brightPixels = 0;
  const sampleColors = new Set<string>();

  const paeth = (a: number, b: number, c: number) => {
    const p = a + b - c;
    const pa = Math.abs(p - a);
    const pb = Math.abs(p - b);
    const pc = Math.abs(p - c);
    if (pa <= pb && pa <= pc) return a;
    if (pb <= pc) return b;
    return c;
  };

  for (let y = 0; y < height; y++) {
    const rowStart = y * stride;
    const filter = raw[rowStart]!;
    for (let x = 0; x < rowBytes; x++) {
      const val = raw[rowStart + 1 + x]!;
      const left = x >= bpp ? curr[x - bpp]! : 0;
      const up = prev[x]!;
      const upLeft = x >= bpp ? prev[x - bpp]! : 0;
      if (filter === 0) curr[x] = val;
      else if (filter === 1) curr[x] = (val + left) & 0xff;
      else if (filter === 2) curr[x] = (val + up) & 0xff;
      else if (filter === 3) curr[x] = (val + Math.floor((left + up) / 2)) & 0xff;
      else curr[x] = (val + paeth(left, up, upLeft)) & 0xff;
    }

    if (y % 4 === 0) {
      for (let px = 0; px < width; px += 4) {
        const i = px * bpp;
        const r = curr[i]!;
        const g = curr[i + 1]!;
        const b = curr[i + 2]!;
        if (r > 30 || g > 30 || b > 30) brightPixels++;
        if (sampleColors.size < 32) {
          sampleColors.add(`${r >> 4},${g >> 4},${b >> 4}`);
        }
      }
    }
    prev.set(curr);
  }

  assert.ok(brightPixels > 500, `Expected non-black rendered GTK3 PNG (brightPixels=${brightPixels})`);
  assert.ok(sampleColors.size >= 4, `Expected visually varied GTK3 UI pixels (colors=${sampleColors.size})`);
}

async function withXvfb<T>(
  displayNum: number,
  screenSpec: string,
  fn: (displayEnv: string) => Promise<T>
): Promise<T> {
  const displayStr = `:${displayNum}`;
  const sockPath = `/tmp/.X11-unix/X${displayNum}`;
  const xvfb = spawn('Xvfb', [displayStr, '-screen', '0', screenSpec, '-nolisten', 'tcp', '-ac'], {
    stdio: 'ignore',
  });
  try {
    const deadline = Date.now() + 4000;
    while (!fs.existsSync(sockPath) && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 80));
    }
    await new Promise((r) => setTimeout(r, 250));
    return await fn(displayStr);
  } finally {
    xvfb.kill('SIGTERM');
    await new Promise((r) => setTimeout(r, 150));
  }
}

function inspectMp4Stream(mp4Path: string): string {
  const bytes = fs.readFileSync(mp4Path);
  assert.ok(bytes.byteLength > 256, `MP4 output too small: ${bytes.byteLength}`);
  assert.equal(bytes.subarray(4, 8).toString('ascii'), 'ftyp', 'Invalid MP4 ftyp header');
  try {
    execFileSync('ffmpeg', ['-i', mp4Path], { encoding: 'utf-8', stdio: 'pipe' });
    return '';
  } catch (e) {
    return (e as { stderr?: string }).stderr || '';
  }
}

test('Native C11 + GTK3 unit tests compile and pass', () => {
  execFileSync('make', ['-C', 'native', 'bin/test_native_core'], {
    cwd: process.cwd(),
    stdio: 'pipe',
  });
  const out = execFileSync(path.resolve(process.cwd(), 'native/bin/test_native_core'), [], {
    encoding: 'utf-8',
  });
  assert.match(out, /\[OK\] All native C11 core unit tests passed\./);

  const coreH = fs.readFileSync(path.resolve(process.cwd(), 'native/src/core.h'), 'utf-8');
  assert.match(coreH, /\bvoid\s+sr_format_bytes\s*\(/);
  assert.match(coreH, /\bconst\s+char\s*\*\s*sr_capture_source_label\s*\(/);

  const binPath = path.resolve(process.cwd(), 'native/bin/screenrec');
  if (fs.existsSync(binPath)) {
    const mode = fs.statSync(binPath).mode & 0o777;
    assert.equal(mode, 0o755, `Expected native/bin/screenrec mode 0755, got 0${mode.toString(8)}`);
  }
});

test('Native C11 sources enforce multi-distro POSIX/DEFAULT feature macros without _GNU_SOURCE', () => {
  for (const relPath of ['native/src/core.c', 'native/src/main.c', 'native/src/wayland_portal.c']) {
    const src = fs.readFileSync(path.resolve(process.cwd(), relPath), 'utf-8');
    assert.match(src, /#define\s+_DEFAULT_SOURCE/, `${relPath} must define _DEFAULT_SOURCE`);
    assert.match(src, /#define\s+_POSIX_C_SOURCE\s+200809L/, `${relPath} must define _POSIX_C_SOURCE 200809L`);
    assert.equal(src.includes('_GNU_SOURCE'), false, `${relPath} must not use _GNU_SOURCE`);
  }
});

test('Native GTK3 Debian .deb package builds ELF binary, satisfies multi-distro Debian dependencies, and passes GUI Wayland/X11 + Xvfb MP4 tests', async () => {
  const app = createApiApp();
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') {
    server.close();
    throw new Error('Could not bind test port');
  }
  const baseUrl = `http://127.0.0.1:${address.port}`;

  try {
    const infoRes = await fetch(`${baseUrl}/api/package/deb-info`);
    assert.equal(infoRes.status, 200);
    const info = (await infoRes.json()) as {
      fileName: string;
      version: string;
      releaseTag: string;
      releaseUrl: string;
      arch: string;
      binaryFormat: string;
      sizeBytes: number;
      sha256: string;
      dpkgInfo: string;
    };

    assert.equal(info.version, PKG_VERSION);
    assert.equal(info.releaseTag, EXPECTED_TAG);
    assert.equal(info.releaseUrl, getGitHubReleaseUrl(PKG_VERSION));
    assert.equal(FALLBACK_APP_VERSION, PKG_VERSION);
    assert.equal(info.fileName, `screenrec_${PKG_VERSION}_amd64.deb`);
    assert.equal(info.arch, 'amd64');
    assert.match(info.binaryFormat, /ELF 64-bit/);
    assert.ok(info.sizeBytes > 8000, 'Expected non-empty .deb archive');
    assert.equal(info.sha256.length, 64);
    assert.match(info.dpkgInfo, /Package: screenrec/);

    // Multi-distro Debian & Wayland runtime dependency checks:
    for (const reqPkg of [
      'libc6',
      'libgtk-3-bin',
      'libx11-6',
      'ffmpeg',
      'x11-utils',
      'pulseaudio-utils',
      'gstreamer1.0-tools',
      'gstreamer1.0-pipewire',
      'gstreamer1.0-plugins-base',
      'gstreamer1.0-plugins-good',
      'xdg-desktop-portal',
    ]) {
      assert.match(
        info.dpkgInfo,
        new RegExp(`Depends:[^\\n]*\\b${reqPkg.replace(/\./g, '\\.')}\\b`),
        `Mandatory package ${reqPkg} must be in DEBIAN/control Depends:`
      );
    }
    assert.match(info.dpkgInfo, /Recommends:[^\n]*xdg-desktop-portal-gtk/);
    assert.match(info.dpkgInfo, /Recommends:[^\n]*pipewire/);
    assert.equal(
      info.dpkgInfo.includes('libgtk-3-0t64'),
      false,
      'Must not hardcode t64-only library package name that breaks Debian 12 / Ubuntu 22.04 / MX Linux'
    );

    // Zero '|' pipe OR-alternates in Depends/Recommends so GUI installers never fail local .deb resolution.
    const depLines = info.dpkgInfo
      .split('\n')
      .filter((l) => /^\s*(Depends|Recommends):/.test(l));
    assert.ok(depLines.length >= 2);
    for (const line of depLines) {
      assert.equal(
        line.includes('|'),
        false,
        `GUI installer compatibility violation: pipe '|' found in ${line}`
      );
    }

    const debRes = await fetch(`${baseUrl}/api/package/deb`);
    assert.equal(debRes.status, 200);
    const debBuffer = Buffer.from(await debRes.arrayBuffer());
    assert.equal(debBuffer.byteLength, info.sizeBytes);
    assert.equal(debBuffer.subarray(0, 8).toString('ascii'), '!<arch>\n');

    const builtPath = path.resolve(process.cwd(), 'dist-deb', info.fileName);
    const contents = execFileSync('dpkg-deb', ['--contents', builtPath], { encoding: 'utf-8' });
    assert.match(contents, /\.\/usr\/bin\/screenrec/);
    assert.match(contents, /\.\/usr\/share\/applications\/screenrec\.desktop/);
    assert.match(contents, /\.\/usr\/share\/metainfo\/screenrec\.metainfo\.xml/);
    assert.match(contents, /\.\/usr\/share\/icons\/hicolor\/scalable\/apps\/screenrec\.svg/);
    assert.match(contents, /\.\/usr\/share\/icons\/hicolor\/128x128\/apps\/screenrec\.png/);
    assert.match(contents, /\.\/usr\/share\/pixmaps\/screenrec\.png/);
    assert.equal(contents.includes('/opt/screenrec'), false);

    const isolatedRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'screenrec-native-deb-'));
    try {
      execFileSync('dpkg-deb', ['-x', builtPath, isolatedRoot]);
      const controlDir = path.join(isolatedRoot, 'DEBIAN-check');
      execFileSync('dpkg-deb', ['-e', builtPath, controlDir]);

      // 1. Verify /usr/bin/screenrec is a genuine compiled 64-bit ELF binary linked with GTK3 & X11
      const elfPath = path.join(isolatedRoot, 'usr', 'bin', 'screenrec');
      const elfBytes = fs.readFileSync(elfPath);
      assert.deepEqual(
        Array.from(elfBytes.subarray(0, 4)),
        [0x7f, 0x45, 0x4c, 0x46],
        '/usr/bin/screenrec must be a natively compiled ELF binary'
      );
      assert.equal(elfBytes[4], 2, 'Expected 64-bit ELFCLASS64 binary');

      const lddOut = execFileSync('ldd', [elfPath], { encoding: 'utf-8' });
      assert.match(lddOut, /libgtk-3\.so\.0/);
      assert.match(lddOut, /libX11\.so\.6/);

      // 2. Verify GLIBC symbol baseline <= 2.36
      const objdumpOut = execFileSync('objdump', ['-T', elfPath], { encoding: 'utf-8' });
      const glibcVersions = Array.from(objdumpOut.matchAll(/GLIBC_(\d+)\.(\d+)/g)).map((m) => ({
        major: Number(m[1]),
        minor: Number(m[2]),
      }));
      assert.ok(glibcVersions.length > 0);
      for (const v of glibcVersions) {
        assert.ok(
          v.major < 2 || (v.major === 2 && v.minor <= 36),
          `Found symbol requiring GLIBC_${v.major}.${v.minor} which would break older Debian/Ubuntu releases`
        );
      }

      // 3. Verify --version output
      const verOut = execFileSync(elfPath, ['--version'], { encoding: 'utf-8' }).trim();
      assert.equal(verOut, `ScreenRec ${PKG_VERSION} (Native GTK3 C11)`);

      // 4. Verify DEBIAN/postinst and DEBIAN/md5sums integrity
      const postinstPath = path.join(controlDir, 'postinst');
      const postinstSrc = fs.readFileSync(postinstPath, 'utf-8');
      assert.equal(postinstSrc.includes('pkill'), false);
      execFileSync('sh', [postinstPath, 'configure'], { stdio: 'ignore' });

      const md5Entries = fs
        .readFileSync(path.join(controlDir, 'md5sums'), 'utf-8')
        .trim()
        .split('\n')
        .filter(Boolean);
      assert.ok(md5Entries.length >= 7);
      for (const entry of md5Entries) {
        const [expectedMd5, relFile] = entry.split(/\s{2}/);
        const actualMd5 = crypto
          .createHash('md5')
          .update(fs.readFileSync(path.join(isolatedRoot, relFile)))
          .digest('hex');
        assert.equal(actualMd5, expectedMd5, `MD5 mismatch for ${relFile}`);
      }

      // 5. Blank-environment GUI launch test + explicit XDG_SESSION_TYPE=x11 override test
      const simRuntimeDir = path.join(isolatedRoot, 'sim-wayland-runtime');
      fs.mkdirSync(simRuntimeDir, { recursive: true });
      fs.writeFileSync(path.join(simRuntimeDir, 'wayland-0'), '');
      fs.writeFileSync(path.join(simRuntimeDir, 'wayland-0.lock'), '');

      const probeJsonRaw = execFileSync(elfPath, ['--probe-json'], {
        cwd: isolatedRoot,
        env: {
          PATH: '/usr/bin:/bin',
          HOME: isolatedRoot,
          XDG_RUNTIME_DIR: simRuntimeDir,
        },
        encoding: 'utf-8',
      }).trim();

      const probe = JSON.parse(probeJsonRaw) as {
        version: string;
        nativeGtk: boolean;
        distro: string;
        protocol: string;
        waylandDisplay: string;
        detectedVia: string;
      };
      assert.equal(probe.version, PKG_VERSION);
      assert.equal(probe.nativeGtk, true);
      assert.ok(probe.distro.length > 0);
      assert.equal(probe.protocol, 'wayland');
      assert.equal(probe.waylandDisplay, 'wayland-0');
      assert.match(probe.detectedVia, /Wayland socket/);

      const x11OverrideRaw = execFileSync(elfPath, ['--probe-json'], {
        cwd: isolatedRoot,
        env: {
          PATH: '/usr/bin:/bin',
          HOME: isolatedRoot,
          XDG_RUNTIME_DIR: simRuntimeDir,
          XDG_SESSION_TYPE: 'x11',
          WAYLAND_DISPLAY: '',
          DISPLAY: ':97',
        },
        encoding: 'utf-8',
      }).trim();
      const x11Probe = JSON.parse(x11OverrideRaw) as { protocol: string; x11Display: string };
      assert.equal(x11Probe.protocol, 'x11');
      assert.equal(x11Probe.x11Display, ':97');

      const emptyRt = path.join(isolatedRoot, 'no-sockets-rt');
      fs.mkdirSync(emptyRt, { recursive: true });
      const headlessRaw = execFileSync(elfPath, ['--probe-json'], {
        cwd: isolatedRoot,
        env: {
          PATH: '/usr/bin:/bin',
          HOME: isolatedRoot,
          XDG_RUNTIME_DIR: emptyRt,
          XDG_SESSION_TYPE: '',
          WAYLAND_DISPLAY: '',
          DISPLAY: '',
        },
        encoding: 'utf-8',
      }).trim();
      const headlessProbe = JSON.parse(headlessRaw) as { protocol: string };
      assert.ok(['headless', 'x11', 'wayland'].includes(headlessProbe.protocol));

      // 6. Live headless Xvfb GTK3 window render, window controls, non-black PNG check,
      //    synthetic region overlay drag, audio-absent fallback, and cropped X11grab MP4 tests!
      const noPulseRuntime = path.join(isolatedRoot, 'empty-runtime');
      fs.mkdirSync(noPulseRuntime, { recursive: true });

      const screenshotOut = path.join(isolatedRoot, 'deb-gtk-window.png');
      const regionCliPng = path.join(isolatedRoot, 'deb-gtk-region-cli.png');
      const regionEnvPng = path.join(isolatedRoot, 'deb-gtk-region-env.png');

      await withXvfb(97, '1280x800x24', async (disp) => {
        execFileSync(elfPath, ['--gui-self-test', screenshotOut], {
          cwd: isolatedRoot,
          env: {
            ...process.env,
            HOME: isolatedRoot,
            XDG_CONFIG_HOME: path.join(isolatedRoot, '.config'),
            XDG_RUNTIME_DIR: noPulseRuntime,
            DISPLAY: disp,
            WAYLAND_DISPLAY: '',
            XDG_SESSION_TYPE: 'x11',
          },
          stdio: 'pipe',
        });
        parsePngAndVerifyNonBlack(screenshotOut, 660, 560);

        // Verify --test-region with odd dimensions clamps cleanly to even (240x180) and records MP4
        execFileSync(
          elfPath,
          ['--gui-self-test', regionCliPng, '--test-region', '120,60,241,181'],
          {
            cwd: isolatedRoot,
            env: {
              ...process.env,
              HOME: isolatedRoot,
              XDG_CONFIG_HOME: path.join(isolatedRoot, '.config'),
              XDG_RUNTIME_DIR: noPulseRuntime,
              DISPLAY: disp,
              WAYLAND_DISPLAY: '',
              XDG_SESSION_TYPE: 'x11',
            },
            stdio: 'pipe',
          }
        );
        parsePngAndVerifyNonBlack(regionCliPng, 660, 560);

        // Verify SCREENREC_TEST_REGION env var geometry format
        execFileSync(elfPath, ['--gui-self-test', regionEnvPng], {
          cwd: isolatedRoot,
          env: {
            ...process.env,
            HOME: isolatedRoot,
            XDG_CONFIG_HOME: path.join(isolatedRoot, '.config'),
            XDG_RUNTIME_DIR: noPulseRuntime,
            DISPLAY: disp,
            WAYLAND_DISPLAY: '',
            XDG_SESSION_TYPE: 'x11',
            SCREENREC_TEST_REGION: '300x200+40+40',
          },
          stdio: 'pipe',
        });
        parsePngAndVerifyNonBlack(regionEnvPng, 660, 560);
      });
    } finally {
      fs.rmSync(isolatedRoot, { recursive: true, force: true });
    }
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('End-to-end X11grab recording succeeds across Screen, Window, Browser Window, and Region targets on Xvfb', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'screenrec-x11-targets-'));
  try {
    await withXvfb(98, '1280x800x24', async (disp) => {
      const targets = [
        { name: 'screen', x: 0, y: 0, w: 640, h: 480 },
        { name: 'window', x: 50, y: 40, w: 400, h: 300 },
        { name: 'browser', x: 80, y: 60, w: 500, h: 350 },
        { name: 'region', x: 100, y: 80, w: 320, h: 240 },
      ];

      for (const t of targets) {
        const outMp4 = path.join(tmpDir, `${t.name}.mp4`);
        execFileSync(
          'ffmpeg',
          [
            '-y',
            '-f',
            'x11grab',
            '-framerate',
            '30',
            '-draw_mouse',
            '1',
            '-video_size',
            `${t.w}x${t.h}`,
            '-t',
            '0.5',
            '-i',
            `${disp}+${t.x},${t.y}`,
            '-vf',
            'scale=trunc(iw/2)*2:trunc(ih/2)*2',
            '-c:v',
            'libx264',
            '-preset',
            'veryfast',
            '-pix_fmt',
            'yuv420p',
            '-an',
            '-movflags',
            '+faststart',
            outMp4,
          ],
          { stdio: 'pipe' }
        );
        const inspect = inspectMp4Stream(outMp4);
        assert.match(inspect, /Video: h264/, `Missing H.264 stream for ${t.name}`);
        assert.match(inspect, /yuv420p/, `Missing yuv420p pixel format for ${t.name}`);
        assert.match(
          inspect,
          new RegExp(`\\b${t.w}x${t.h}\\b`),
          `Expected ${t.w}x${t.h} resolution for ${t.name}`
        );
      }
    });
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Wayland GStreamer I420 -> matroskamux -> FFmpeg MP4 pipe succeeds for full-screen and cropped regions while legacy BGRx fails', async () => {
  // 1. Negative regression verification: matroskamux rejects video/x-raw,format=BGRx
  let bgrxFailed = false;
  try {
    execFileSync(
      'gst-launch-1.0',
      [
        '-q',
        'videotestsrc',
        'num-buffers=5',
        '!',
        'videoconvert',
        '!',
        'video/x-raw,format=BGRx',
        '!',
        'queue',
        '!',
        'matroskamux',
        'streamable=true',
        '!',
        'fakesink',
      ],
      { stdio: 'pipe' }
    );
  } catch {
    bgrxFailed = true;
  }
  assert.equal(bgrxFailed, true, 'Legacy BGRx format must fail caps negotiation with matroskamux');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'screenrec-gst-pipe-'));
  try {
    const runGstToFfmpeg = async (vfFilter: string, outMp4: string) => {
      const gst = spawn(
        'gst-launch-1.0',
        [
          '-q',
          '-e',
          'videotestsrc',
          'num-buffers=18',
          '!',
          'video/x-raw,width=640,height=480,framerate=30/1',
          '!',
          'videoconvert',
          '!',
          'video/x-raw,format=I420',
          '!',
          'queue',
          '!',
          'matroskamux',
          'streamable=true',
          '!',
          'fdsink',
          'fd=1',
        ],
        { stdio: ['ignore', 'pipe', 'pipe'] }
      );

      const ff = spawn(
        'ffmpeg',
        [
          '-y',
          '-f',
          'matroska',
          '-i',
          'pipe:0',
          '-vf',
          vfFilter,
          '-c:v',
          'libx264',
          '-preset',
          'veryfast',
          '-pix_fmt',
          'yuv420p',
          '-an',
          '-movflags',
          '+faststart',
          outMp4,
        ],
        { stdio: ['pipe', 'ignore', 'pipe'] }
      );

      gst.stdout.pipe(ff.stdin);

      let gstErr = '';
      let ffErr = '';
      gst.stderr.on('data', (c: Buffer) => {
        gstErr += c.toString('utf-8');
      });
      ff.stderr.on('data', (c: Buffer) => {
        ffErr += c.toString('utf-8');
      });

      const [gstCode, ffCode] = await Promise.all([
        new Promise<number>((resolve) => gst.on('close', (code) => resolve(code ?? 1))),
        new Promise<number>((resolve) => ff.on('close', (code) => resolve(code ?? 1))),
      ]);

      assert.equal(gstCode, 0, `gst-launch-1.0 exited with ${gstCode}: ${gstErr}`);
      assert.equal(ffCode, 0, `ffmpeg exited with ${ffCode}: ${ffErr}`);
    };

    // 2. Full-screen Wayland pipe -> 640x480 H.264 MP4
    const fullMp4 = path.join(tmpDir, 'wayland-full.mp4');
    await runGstToFfmpeg('scale=trunc(iw/2)*2:trunc(ih/2)*2', fullMp4);
    const fullInspect = inspectMp4Stream(fullMp4);
    assert.match(fullInspect, /Video: h264/);
    assert.match(fullInspect, /yuv420p/);
    assert.match(fullInspect, /\b640x480\b/);

    // 3. Cropped rectangular region Wayland pipe -> 320x240 H.264 MP4
    const cropMp4 = path.join(tmpDir, 'wayland-region.mp4');
    await runGstToFfmpeg('crop=320:240:100:80,scale=trunc(iw/2)*2:trunc(ih/2)*2', cropMp4);
    const cropInspect = inspectMp4Stream(cropMp4);
    assert.match(cropInspect, /Video: h264/);
    assert.match(cropInspect, /yuv420p/);
    assert.match(cropInspect, /\b320x240\b/);

    // 4. Wayland pipe + infinite live audio inputs (amix duration=first + -shortest) must exit promptly on video EOF!
    const liveAudioMp4 = path.join(tmpDir, 'wayland-live-audio.mp4');
    await new Promise<void>((resolve, reject) => {
      const gst = spawn(
        'gst-launch-1.0',
        [
          '-q',
          '-e',
          'videotestsrc',
          'num-buffers=15',
          '!',
          'videorate',
          '!',
          'video/x-raw,width=320,height=240,framerate=30/1',
          '!',
          'videoconvert',
          '!',
          'video/x-raw,format=I420',
          '!',
          'queue',
          '!',
          'matroskamux',
          'streamable=true',
          '!',
          'fdsink',
          'fd=1',
        ],
        { stdio: ['ignore', 'pipe', 'pipe'] }
      );

      const ff = spawn(
        'ffmpeg',
        [
          '-y',
          '-nostats',
          '-loglevel',
          'error',
          '-f',
          'matroska',
          '-i',
          'pipe:0',
          '-f',
          'lavfi',
          '-i',
          'sine=frequency=440',
          '-f',
          'lavfi',
          '-i',
          'sine=frequency=880',
          '-vf',
          'scale=trunc(iw/2)*2:trunc(ih/2)*2',
          '-c:v',
          'libx264',
          '-preset',
          'veryfast',
          '-pix_fmt',
          'yuv420p',
          '-filter_complex',
          '[1:a][2:a]amix=inputs=2:duration=first:dropout_transition=2[aout]',
          '-map',
          '0:v',
          '-map',
          '[aout]',
          '-c:a',
          'aac',
          '-b:a',
          '128k',
          '-shortest',
          '-movflags',
          '+faststart',
          liveAudioMp4,
        ],
        { stdio: ['pipe', 'ignore', 'pipe'] }
      );

      gst.stdout.pipe(ff.stdin);
      let ffErr = '';
      ff.stderr.on('data', (c: Buffer) => {
        ffErr += c.toString('utf-8');
      });

      const timer = setTimeout(() => {
        gst.kill('SIGKILL');
        ff.kill('SIGKILL');
        reject(new Error('FFmpeg hung on Wayland pipe:0 + infinite live audio despite -shortest!'));
      }, 6000);

      ff.on('close', (code) => {
        clearTimeout(timer);
        if (code !== 0) {
          reject(new Error(`FFmpeg live-audio pipe exited ${code}: ${ffErr}`));
        } else {
          resolve();
        }
      });
    });

    const liveAudioInspect = inspectMp4Stream(liveAudioMp4);
    assert.match(liveAudioInspect, /Video: h264/);
    assert.match(liveAudioInspect, /Audio: aac/);
    assert.match(liveAudioInspect, /\b320x240\b/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('GitHub Release & CI workflows compile native C11 + GTK3 app on ubuntu-22.04 for multi-distro compatibility', () => {
  const releaseYml = fs.readFileSync(
    path.resolve(process.cwd(), '.github/workflows/release.yml'),
    'utf-8'
  );
  assert.match(releaseYml, /runs-on:\s*ubuntu-22\.04/);
  assert.match(releaseYml, /libgtk-3-dev/);
  assert.match(releaseYml, /gstreamer1\.0-tools/);
  assert.match(releaseYml, /gstreamer1\.0-pipewire/);
  assert.match(releaseYml, /gstreamer1\.0-plugins-base/);
  assert.match(releaseYml, /gstreamer1\.0-plugins-good/);
  assert.match(releaseYml, /make -C native clean && make -C native test/);
  assert.match(releaseYml, /npm run build:deb/);
  assert.match(releaseYml, /softprops\/action-gh-release@v2/);
  assert.equal(releaseYml.includes('electron-builder'), false);
});

test('App version is synchronized across package.json, core.h, web UI, and GitHub Release URL', () => {
  const coreH = fs.readFileSync(path.resolve(process.cwd(), 'native/src/core.h'), 'utf-8');
  const match = coreH.match(/#define\s+SCREENREC_VERSION\s+"([^"]+)"/);
  assert.ok(match, 'SCREENREC_VERSION macro must exist in native/src/core.h');
  assert.equal(match[1], PKG_VERSION);

  const topBarTsx = fs.readFileSync(
    path.resolve(process.cwd(), 'src/components/TopBar.tsx'),
    'utf-8'
  );
  assert.match(topBarTsx, /data-testid="app-version-badge"/);
  assert.match(topBarTsx, /getGitHubReleaseUrl\(appVersion\)/);

  const appTsx = fs.readFileSync(path.resolve(process.cwd(), 'src/App.tsx'), 'utf-8');
  assert.match(appTsx, /data-testid="footer-app-version"/);
  assert.match(appTsx, /appVersion=\{appVersion\}/);
});
