import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createApiApp } from '../src/server/createApp';
import { convertBufferToMp4 } from '../src/server/mp4Converter';
import { probeLinuxEnvironment, SERVER_APP_VERSION, SERVER_RELEASE_TAG } from '../src/server/systemProbe';

async function withTestServer<T>(fn: (baseUrl: string) => Promise<T>): Promise<T> {
  const app = createApiApp();
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') {
    server.close();
    throw new Error('Failed to bind ephemeral test port');
  }
  const baseUrl = `http://127.0.0.1:${address.port}`;
  try {
    return await fn(baseUrl);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

async function generateWebmSample(opts: {
  withAudio: boolean;
  width?: number;
  height?: number;
}): Promise<Buffer> {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'screenrec-test-sample-'));
  const samplePath = path.join(tmpDir, 'sample.webm');
  const w = opts.width ?? 640;
  const h = opts.height ?? 360;

  try {
    const args = opts.withAudio
      ? [
          '-y',
          '-f',
          'lavfi',
          '-i',
          `testsrc=duration=1:size=${w}x${h}:rate=15`,
          '-f',
          'lavfi',
          '-i',
          'sine=frequency=440:duration=1',
          '-c:v',
          'libvpx',
          '-c:a',
          'libopus',
          samplePath,
        ]
      : [
          '-y',
          '-f',
          'lavfi',
          '-i',
          `testsrc=duration=1:size=${w}x${h}:rate=15`,
          '-c:v',
          'libvpx',
          '-an',
          samplePath,
        ];

    execFileSync('ffmpeg', args, { stdio: 'ignore' });
    return await fs.readFile(samplePath);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => undefined);
  }
}

async function inspectMp4WithFfmpeg(mp4Bytes: Buffer): Promise<string> {
  assert.equal(mp4Bytes.subarray(4, 8).toString('ascii'), 'ftyp', 'Expected ISO BMFF ftyp header');
  const tmpOut = path.join(
    os.tmpdir(),
    `verify-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.mp4`
  );
  await fs.writeFile(tmpOut, mp4Bytes);
  try {
    try {
      execFileSync('ffmpeg', ['-i', tmpOut], { encoding: 'utf-8', stdio: 'pipe' });
      return '';
    } catch (e) {
      return (e as { stderr?: string }).stderr || '';
    }
  } finally {
    await fs.rm(tmpOut, { force: true });
  }
}

test('startup probe detects X11, Wayland, XWayland, and host OS capabilities', () => {
  const hostProbe = probeLinuxEnvironment();
  assert.equal(typeof hostProbe.os.prettyName, 'string');
  assert.equal(hostProbe.capabilities.ffmpegAvailable, true);
  assert.equal(hostProbe.capabilities.mp4H264Supported, true);
  assert.equal(hostProbe.capabilities.aacAudioSupported, true);

  const waylandProbe = probeLinuxEnvironment({
    xdgSessionType: 'wayland',
    waylandDisplay: 'wayland-0',
    display: ':0',
    xdgCurrentDesktop: 'GNOME',
  });
  assert.equal(waylandProbe.displayServer.protocol, 'wayland');
  assert.equal(waylandProbe.displayServer.isXWaylandAvailable, true);

  const x11Probe = probeLinuxEnvironment({
    xdgSessionType: 'x11',
    display: ':0.0',
    xdgCurrentDesktop: 'KDE',
  });
  assert.equal(x11Probe.displayServer.protocol, 'x11');

  const socketOnlyWayland = probeLinuxEnvironment({
    waylandSockets: ['/run/user/1000/wayland-1'],
  });
  assert.equal(socketOnlyWayland.displayServer.protocol, 'wayland');
  assert.equal(socketOnlyWayland.displayServer.details.waylandDisplay, '/run/user/1000/wayland-1');

  const loginctlX11 = probeLinuxEnvironment({
    loginctlType: 'x11',
  });
  assert.equal(loginctlX11.displayServer.protocol, 'x11');
});

test('GET /api/health and /api/system-info expose startup X11/Wayland detection', async () => {
  await withTestServer(async (baseUrl) => {
    const healthRes = await fetch(`${baseUrl}/api/health`);
    assert.equal(healthRes.status, 200);
    const health = (await healthRes.json()) as {
      status: string;
      version: string;
      releaseTag: string;
      startupDisplayProtocol: string;
    };
    assert.equal(health.status, 'ok');
    assert.equal(health.version, SERVER_APP_VERSION);
    assert.equal(health.releaseTag, SERVER_RELEASE_TAG);
    assert.ok(['wayland', 'x11', 'headless'].includes(health.startupDisplayProtocol));

    const waylandRes = await fetch(`${baseUrl}/api/system-info?simulate=wayland`);
    assert.equal(waylandRes.status, 200);
    const waylandJson = (await waylandRes.json()) as {
      appVersion: string;
      releaseTag: string;
      displayServer: { protocol: string; label: string };
    };
    assert.equal(waylandJson.appVersion, SERVER_APP_VERSION);
    assert.equal(waylandJson.releaseTag, SERVER_RELEASE_TAG);
    assert.equal(waylandJson.displayServer.protocol, 'wayland');

    const x11Res = await fetch(`${baseUrl}/api/system-info?simulate=x11`);
    assert.equal(x11Res.status, 200);
    const x11Json = (await x11Res.json()) as {
      displayServer: { protocol: string; label: string };
    };
    assert.equal(x11Json.displayServer.protocol, 'x11');
  });
});

test('POST /api/convert-mp4 converts WebM video+audio into valid H.264/AAC MP4', async () => {
  const webmWithAudio = await generateWebmSample({ withAudio: true });

  await withTestServer(async (baseUrl) => {
    const res = await fetch(`${baseUrl}/api/convert-mp4`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream' },
      body: new Uint8Array(webmWithAudio),
    });

    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type') || '', /video\/mp4/);

    const mp4Bytes = Buffer.from(await res.arrayBuffer());
    assert.ok(mp4Bytes.byteLength > 500, 'Expected non-trivial MP4 byte size');

    const ffmpegInspect = await inspectMp4WithFfmpeg(mp4Bytes);
    assert.match(ffmpegInspect, /Video: h264/);
    assert.match(ffmpegInspect, /Audio: aac/);
  });
});

test('POST /api/convert-mp4 handles silent video-only recordings and odd window dimensions', async () => {
  // 321x241 tests odd-width/odd-height window capture scaling for yuv420p H.264 compatibility
  const silentOddWebm = await generateWebmSample({
    withAudio: false,
    width: 321,
    height: 241,
  });

  await withTestServer(async (baseUrl) => {
    const res = await fetch(`${baseUrl}/api/convert-mp4`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream' },
      body: new Uint8Array(silentOddWebm),
    });

    assert.equal(res.status, 200);
    const mp4Bytes = Buffer.from(await res.arrayBuffer());
    const ffmpegInspect = await inspectMp4WithFfmpeg(mp4Bytes);
    assert.match(ffmpegInspect, /Video: h264/);
    assert.match(ffmpegInspect, /320x240/);
  });
});

test('POST /api/convert-mp4 crops rectangular area with audio, odd dimensions, and out-of-bounds clamping', async () => {
  const webmWithAudio = await generateWebmSample({ withAudio: true, width: 640, height: 360 });
  const silentSmallWebm = await generateWebmSample({ withAudio: false, width: 320, height: 240 });

  await withTestServer(async (baseUrl) => {
    // 1. Even region crop with audio track
    const evenRes = await fetch(
      `${baseUrl}/api/convert-mp4?cropX=120&cropY=60&cropW=320&cropH=200`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/octet-stream' },
        body: new Uint8Array(webmWithAudio),
      }
    );
    assert.equal(evenRes.status, 200);
    assert.match(evenRes.headers.get('content-type') || '', /video\/mp4/);
    const evenInspect = await inspectMp4WithFfmpeg(Buffer.from(await evenRes.arrayBuffer()));
    assert.match(evenInspect, /Video: h264/);
    assert.match(evenInspect, /yuv420p/);
    assert.match(evenInspect, /320x200/);
    assert.match(evenInspect, /Audio: aac/);

    // 2. Odd crop dimensions -> safely truncated to even H.264 dimensions (200x150)
    const oddRes = await fetch(
      `${baseUrl}/api/convert-mp4?cropX=40&cropY=30&cropW=201&cropH=151`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/octet-stream' },
        body: new Uint8Array(webmWithAudio),
      }
    );
    assert.equal(oddRes.status, 200);
    const oddInspect = await inspectMp4WithFfmpeg(Buffer.from(await oddRes.arrayBuffer()));
    assert.match(oddInspect, /Video: h264/);
    assert.match(oddInspect, /200x150/);

    // 3. Out-of-bounds crop width/height on 320x240 input -> clamped to 120x100
    const clampedRes = await fetch(
      `${baseUrl}/api/convert-mp4?cropX=200&cropY=140&cropW=400&cropH=300`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/octet-stream' },
        body: new Uint8Array(silentSmallWebm),
      }
    );
    assert.equal(clampedRes.status, 200);
    const clampedInspect = await inspectMp4WithFfmpeg(Buffer.from(await clampedRes.arrayBuffer()));
    assert.match(clampedInspect, /Video: h264/);
    assert.match(clampedInspect, /120x100/);

    // 4. Extreme out-of-bounds origin (500, 500) on 320x240 input -> clamped safely to 2x2 without crashing
    const extremeRes = await fetch(
      `${baseUrl}/api/convert-mp4?cropX=500&cropY=500&cropW=100&cropH=100`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/octet-stream' },
        body: new Uint8Array(silentSmallWebm),
      }
    );
    assert.equal(extremeRes.status, 200);
    const extremeInspect = await inspectMp4WithFfmpeg(Buffer.from(await extremeRes.arrayBuffer()));
    assert.match(extremeInspect, /Video: h264/);
    assert.match(extremeInspect, /2x2/);
  });
});

test('POST /api/convert-mp4 rejects empty payloads and invalid crop parameters with 400 Bad Request', async () => {
  const validSample = await generateWebmSample({ withAudio: false, width: 160, height: 120 });

  await withTestServer(async (baseUrl) => {
    const emptyRes = await fetch(`${baseUrl}/api/convert-mp4`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream' },
      body: new Uint8Array(0),
    });
    assert.equal(emptyRes.status, 400);

    const invalidQueries = [
      '?cropX=10&cropY=10',
      '?cropX=10&cropY=10&cropW=100',
      '?cropX=abc&cropY=0&cropW=100&cropH=100',
      '?cropX=10.5&cropY=0&cropW=100&cropH=100',
      '?cropX=-1&cropY=0&cropW=100&cropH=100',
      '?cropX=0&cropY=-5&cropW=100&cropH=100',
      '?cropX=0&cropY=0&cropW=1&cropH=100',
      '?cropX=0&cropY=0&cropW=100&cropH=0',
    ];

    for (const q of invalidQueries) {
      const res = await fetch(`${baseUrl}/api/convert-mp4${q}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/octet-stream' },
        body: new Uint8Array(validSample),
      });
      assert.equal(res.status, 400, `Expected 400 Bad Request for query ${q}`);
      const payload = (await res.json()) as { error?: string };
      assert.ok(payload.error && payload.error.length > 0);
    }
  });
});

test('convertBufferToMp4 validates input buffer size and crop rectangle parameters directly', async () => {
  await assert.rejects(
    () => convertBufferToMp4(Buffer.alloc(8)),
    /empty or too small/i
  );
  await assert.rejects(
    () =>
      convertBufferToMp4(Buffer.alloc(64, 0x41), {
        crop: { x: -1, y: 0, width: 100, height: 100 },
      }),
    /Invalid crop rectangle/i
  );
  await assert.rejects(
    () =>
      convertBufferToMp4(Buffer.alloc(64, 0x41), {
        crop: { x: 0, y: 0, width: 1, height: 100 },
      }),
    /Invalid crop rectangle/i
  );
});
