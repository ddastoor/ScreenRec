import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildDisplayMediaConstraints,
  formatDuration,
  formatBytes,
  createMp4Filename,
  selectSupportedRecorderMimeType,
  normalizeRegionRect,
  scaleRegionToSource,
} from './recorderConfig';

test('builds DisplayMedia constraints respecting source surface (including region), system audio, and cursor toggle', () => {
  const withCursorAndAudio = buildDisplayMediaConstraints({
    sourceType: 'window',
    systemAudio: true,
    micAudio: false,
    includeCursor: true,
  });
  const videoOn = withCursorAndAudio.video as Record<string, unknown>;
  assert.equal(videoOn.displaySurface, 'window');
  assert.equal(videoOn.cursor, 'always');
  assert.notEqual(withCursorAndAudio.audio, false);

  const withoutCursorNoAudio = buildDisplayMediaConstraints({
    sourceType: 'monitor',
    systemAudio: false,
    micAudio: true,
    includeCursor: false,
  });
  const videoOff = withoutCursorNoAudio.video as Record<string, unknown>;
  assert.equal(videoOff.displaySurface, 'monitor');
  assert.equal(videoOff.cursor, 'never');
  assert.equal(withoutCursorNoAudio.audio, false);

  const regionConstraints = buildDisplayMediaConstraints({
    sourceType: 'region',
    systemAudio: true,
    micAudio: false,
    includeCursor: true,
  });
  const regionVideo = regionConstraints.video as Record<string, unknown>;
  assert.equal(regionVideo.displaySurface, 'monitor');
  assert.equal(regionVideo.cursor, 'always');
  assert.equal(regionConstraints.selfBrowserSurface, 'exclude');

  const browserConstraints = buildDisplayMediaConstraints({
    sourceType: 'browser',
    systemAudio: false,
    micAudio: false,
    includeCursor: false,
  });
  assert.equal(browserConstraints.selfBrowserSurface, 'include');
});

test('formats durations and byte sizes cleanly including edge values', () => {
  assert.equal(formatDuration(-10), '00:00');
  assert.equal(formatDuration(0), '00:00');
  assert.equal(formatDuration(65), '01:05');
  assert.equal(formatDuration(3661), '01:01:01');

  assert.equal(formatBytes(-5), '0 B');
  assert.equal(formatBytes(Number.NaN), '0 B');
  assert.equal(formatBytes(0), '0 B');
  assert.equal(formatBytes(512), '512 B');
  assert.equal(formatBytes(2048), '2.0 KB');
  assert.equal(formatBytes(5 * 1024 * 1024), '5.00 MB');
  assert.equal(formatBytes(2 * 1024 * 1024 * 1024), '2.00 GB');
});

test('creates .mp4 filenames with source type (screen, window, tab, region) and timestamp', () => {
  const date = new Date(2026, 10, 22, 14, 5, 9);
  assert.equal(createMp4Filename('monitor', date), 'screenrec-screen-2026-11-22-140509.mp4');
  assert.equal(createMp4Filename('window', date), 'screenrec-window-2026-11-22-140509.mp4');
  assert.equal(createMp4Filename('browser', date), 'screenrec-tab-2026-11-22-140509.mp4');
  assert.equal(createMp4Filename('region', date), 'screenrec-region-2026-11-22-140509.mp4');
});

test('selects MP4 MIME type when available and falls back to WebM cleanly', () => {
  const mp4Supported = selectSupportedRecorderMimeType((m) => m === 'video/mp4');
  assert.equal(mp4Supported, 'video/mp4');

  const webmFallback = selectSupportedRecorderMimeType((m) => m === 'video/webm;codecs=vp8,opus');
  assert.equal(webmFallback, 'video/webm;codecs=vp8,opus');

  assert.equal(selectSupportedRecorderMimeType(() => false), '');
});

test('normalizeRegionRect handles normal, reversed, odd, out-of-bounds, and tiny drags', () => {
  // Standard top-left -> bottom-right
  assert.deepEqual(normalizeRegionRect(100, 50, 420, 290, 1280, 720), {
    x: 100,
    y: 50,
    width: 320,
    height: 240,
  });

  // Reversed drag from bottom-right -> top-left
  assert.deepEqual(normalizeRegionRect(420, 290, 100, 50, 1280, 720), {
    x: 100,
    y: 50,
    width: 320,
    height: 240,
  });

  // Crossed diagonals
  assert.deepEqual(normalizeRegionRect(420, 50, 100, 290, 1280, 720), {
    x: 100,
    y: 50,
    width: 320,
    height: 240,
  });

  // Odd fractional drag -> floored origin, even dimensions
  const odd = normalizeRegionRect(10.8, 20.4, 214.9, 173.7, 640, 360);
  assert.ok(odd);
  assert.equal(odd.x, 10);
  assert.equal(odd.y, 20);
  assert.equal(odd.width % 2, 0);
  assert.equal(odd.height % 2, 0);
  assert.equal(odd.width, 204);
  assert.equal(odd.height, 152);

  // Out-of-bounds clamping (negative origin & overflow past bounds)
  assert.deepEqual(normalizeRegionRect(-40, -20, 201, 151, 640, 360), {
    x: 0,
    y: 0,
    width: 200,
    height: 150,
  });
  assert.deepEqual(normalizeRegionRect(500, 260, 800, 500, 640, 360), {
    x: 500,
    y: 260,
    width: 140,
    height: 100,
  });

  // Minimum size enforcement & zero / out-of-bounds rejection
  assert.equal(normalizeRegionRect(100, 100, 100, 100, 640, 360), null);
  assert.equal(normalizeRegionRect(100, 100, 115, 130, 640, 360), null);
  assert.deepEqual(normalizeRegionRect(100, 100, 116, 116, 640, 360), {
    x: 100,
    y: 100,
    width: 16,
    height: 16,
  });
  assert.equal(normalizeRegionRect(-100, -100, -10, -10, 640, 360), null);
  assert.equal(normalizeRegionRect(700, 400, 900, 600, 640, 360), null);
  assert.equal(normalizeRegionRect(0, 0, 100, 100, 10, 10), null);
  assert.equal(normalizeRegionRect(Number.NaN, 0, 100, 100, 640, 360), null);
  assert.deepEqual(normalizeRegionRect(0, 0, 3, 3, 640, 360, 1), {
    x: 0,
    y: 0,
    width: 2,
    height: 2,
  });
});

test('scaleRegionToSource maps preview-stage coordinates to even source pixel bounds', () => {
  // Exact 2x scale from 640x360 preview stage to 1280x720 source
  assert.deepEqual(
    scaleRegionToSource({ x: 50, y: 40, width: 160, height: 120 }, 640, 360, 1280, 720),
    { x: 100, y: 80, width: 320, height: 240 }
  );

  // Odd scaling ratio clamped to even width/height and within source bounds
  const scaledOdd = scaleRegionToSource(
    { x: 590, y: 310, width: 60, height: 60 },
    640,
    360,
    1921,
    1081
  );
  assert.equal(scaledOdd.width % 2, 0);
  assert.equal(scaledOdd.height % 2, 0);
  assert.ok(scaledOdd.x >= 0 && scaledOdd.x + scaledOdd.width <= 1921);
  assert.ok(scaledOdd.y >= 0 && scaledOdd.y + scaledOdd.height <= 1081);

  // Zero/invalid stage dimensions fallback safely to full source even dimensions
  assert.deepEqual(
    scaleRegionToSource({ x: 10, y: 10, width: 100, height: 100 }, 0, 0, 1281, 721),
    { x: 0, y: 0, width: 1280, height: 720 }
  );
});
