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
  computePresetRegionRect,
  getRecorderWorkflowGuidance,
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

test('computePresetRegionRect returns valid even-dimensioned center 75% and full-frame presets', () => {
  const center = computePresetRegionRect('center', 640, 360);
  assert.deepEqual(center, { x: 80, y: 45, width: 480, height: 270 });

  const center1080 = computePresetRegionRect('center', 1920, 1080);
  assert.deepEqual(center1080, { x: 240, y: 135, width: 1440, height: 810 });

  const oddCenter = computePresetRegionRect('center', 641, 361);
  assert.ok(oddCenter);
  assert.equal(oddCenter.width % 2, 0);
  assert.equal(oddCenter.height % 2, 0);
  assert.ok(oddCenter.x + oddCenter.width <= 641);
  assert.ok(oddCenter.y + oddCenter.height <= 361);

  // Chaining preset center 75% (640x360) to 1920x1080 source preserves exact 75% even dimensions
  assert.deepEqual(
    scaleRegionToSource(center!, 640, 360, 1920, 1080),
    { x: 240, y: 135, width: 1440, height: 810 }
  );

  const full = computePresetRegionRect('full', 641, 361);
  assert.deepEqual(full, { x: 0, y: 0, width: 640, height: 360 });

  const full16 = computePresetRegionRect('full', 16, 16);
  assert.deepEqual(full16, { x: 0, y: 0, width: 16, height: 16 });
  assert.equal(computePresetRegionRect('center', 16, 16), null);
  assert.equal(computePresetRegionRect('center', 20, 20), null);
  assert.deepEqual(computePresetRegionRect('center', 22, 22), {
    x: 2,
    y: 2,
    width: 16,
    height: 16,
  });
  assert.equal(computePresetRegionRect('full', 15, 15), null);
  assert.equal(computePresetRegionRect('center', 10, 10), null);
  assert.equal(computePresetRegionRect('center', -640, 360), null);
  assert.equal(computePresetRegionRect('full', 0, 360), null);
  assert.equal(computePresetRegionRect('full', Number.NaN, 360), null);
  assert.equal(computePresetRegionRect('center', Number.POSITIVE_INFINITY, 360), null);
});

test('getRecorderWorkflowGuidance provides 3-step contextual guidance across all states and edge cases', () => {
  const idleMonitor = getRecorderWorkflowGuidance({
    state: 'idle',
    sourceType: 'monitor',
    hasRegion: false,
  });
  assert.equal(idleMonitor.step, 1);
  assert.equal(idleMonitor.stepLabel, 'Target & Audio');
  assert.match(idleMonitor.nextActionHint, /F9/);

  const idleWindow = getRecorderWorkflowGuidance({
    state: 'idle',
    sourceType: 'window',
    hasRegion: false,
    recordCombo: 'Ctrl+Shift+R',
  });
  assert.equal(idleWindow.step, 1);
  assert.match(idleWindow.headline, /window/i);
  assert.match(idleWindow.nextActionHint, /Ctrl\+Shift\+R/);

  const idleBrowser = getRecorderWorkflowGuidance({
    state: 'idle',
    sourceType: 'browser',
    hasRegion: false,
    recordCombo: '   ',
  });
  assert.equal(idleBrowser.step, 1);
  assert.match(idleBrowser.headline, /browser tab/i);
  assert.match(idleBrowser.nextActionHint, /F9/);

  const idleMissingRegion = getRecorderWorkflowGuidance({
    state: 'idle',
    sourceType: 'region',
    hasRegion: false,
    recordCombo: 'F9',
  });
  assert.equal(idleMissingRegion.step, 1);
  assert.match(idleMissingRegion.nextActionHint, /Center 75%/);

  const idleWithRegion = getRecorderWorkflowGuidance({
    state: 'idle',
    sourceType: 'region',
    hasRegion: true,
    region: { x: 80, y: 45, width: 480, height: 270 },
  });
  assert.equal(idleWithRegion.step, 1);
  assert.match(idleWithRegion.headline, /480×270/);

  const idleRegionNoObj = getRecorderWorkflowGuidance({
    state: 'idle',
    sourceType: 'region',
    hasRegion: true,
    region: null,
  });
  assert.equal(idleRegionNoObj.step, 1);
  assert.match(idleRegionNoObj.headline, /Area ready/);

  const requesting = getRecorderWorkflowGuidance({
    state: 'requesting',
    sourceType: 'monitor',
    hasRegion: false,
  });
  assert.equal(requesting.step, 2);
  assert.equal(requesting.stepLabel, 'Recording');
  assert.ok(requesting.headline.length > 0 && requesting.nextActionHint.length > 0);

  const countdown = getRecorderWorkflowGuidance({
    state: 'countdown',
    sourceType: 'monitor',
    hasRegion: false,
    countdownRemaining: 3,
  });
  assert.equal(countdown.step, 2);
  assert.match(countdown.headline, /3s/);
  assert.match(countdown.nextActionHint, /Cancel/i);

  const countdownFractional = getRecorderWorkflowGuidance({
    state: 'countdown',
    sourceType: 'monitor',
    hasRegion: false,
    countdownRemaining: 1.2,
  });
  assert.equal(countdownFractional.step, 2);
  assert.match(countdownFractional.headline, /2s/);

  const countdownZero = getRecorderWorkflowGuidance({
    state: 'countdown',
    sourceType: 'monitor',
    hasRegion: false,
    countdownRemaining: 0,
  });
  assert.equal(countdownZero.step, 2);
  assert.equal(countdownZero.headline, 'Starting recording...');

  const countdownNeg = getRecorderWorkflowGuidance({
    state: 'countdown',
    sourceType: 'monitor',
    hasRegion: false,
    countdownRemaining: -2,
  });
  assert.equal(countdownNeg.headline, 'Starting recording...');

  const countdownUndef = getRecorderWorkflowGuidance({
    state: 'countdown',
    sourceType: 'monitor',
    hasRegion: false,
  });
  assert.equal(countdownUndef.headline, 'Starting recording...');

  const recording = getRecorderWorkflowGuidance({
    state: 'recording',
    sourceType: 'window',
    hasRegion: false,
    recordCombo: 'F8',
  });
  assert.equal(recording.step, 2);
  assert.match(recording.nextActionHint, /F8/);

  const paused = getRecorderWorkflowGuidance({
    state: 'paused',
    sourceType: 'browser',
    hasRegion: false,
    recordCombo: 'F7',
  });
  assert.equal(paused.step, 2);
  assert.match(paused.headline, /paused/i);
  assert.match(paused.nextActionHint, /F7/);

  const converting = getRecorderWorkflowGuidance({
    state: 'converting',
    sourceType: 'monitor',
    hasRegion: false,
  });
  assert.equal(converting.step, 3);
  assert.equal(converting.stepLabel, 'Review & Save');

  const completed = getRecorderWorkflowGuidance({
    state: 'completed',
    sourceType: 'monitor',
    hasRegion: false,
  });
  assert.equal(completed.step, 3);
  assert.match(completed.headline, /ready/i);

  // Upfront sourceReady guidance (true/false + preparedLabel)
  const readyMonitor = getRecorderWorkflowGuidance({
    state: 'idle',
    sourceType: 'monitor',
    hasRegion: false,
    sourceReady: true,
    preparedLabel: 'Built-in Display (1920×1080)',
    recordCombo: 'F9',
  });
  assert.equal(readyMonitor.step, 1);
  assert.match(readyMonitor.headline, /Built-in Display \(1920×1080\)/);
  assert.match(readyMonitor.nextActionHint, /no second prompt/i);

  const readyWindowNoLabel = getRecorderWorkflowGuidance({
    state: 'idle',
    sourceType: 'window',
    hasRegion: false,
    sourceReady: true,
    preparedLabel: null,
  });
  assert.equal(readyWindowNoLabel.step, 1);
  assert.equal(readyWindowNoLabel.headline, 'Capture source ready');
  assert.match(readyWindowNoLabel.nextActionHint, /no second prompt/i);

  const readyRegionWithArea = getRecorderWorkflowGuidance({
    state: 'idle',
    sourceType: 'region',
    hasRegion: true,
    region: { x: 10, y: 20, width: 400, height: 300 },
    sourceReady: true,
    preparedLabel: 'HDMI-1 (1920×1080)',
  });
  assert.equal(readyRegionWithArea.step, 1);
  assert.match(readyRegionWithArea.headline, /400×300/);
  assert.match(readyRegionWithArea.nextActionHint, /HDMI-1 \(1920×1080\)/);
  assert.match(readyRegionWithArea.nextActionHint, /no second prompt/i);

  const readyRegionNoArea = getRecorderWorkflowGuidance({
    state: 'idle',
    sourceType: 'region',
    hasRegion: false,
    sourceReady: true,
    preparedLabel: 'HDMI-1 (1920×1080)',
  });
  assert.equal(readyRegionNoArea.step, 1);
  assert.match(readyRegionNoArea.nextActionHint, /Live preview ready/i);

  const notReadyMonitor = getRecorderWorkflowGuidance({
    state: 'idle',
    sourceType: 'monitor',
    hasRegion: false,
    sourceReady: false,
    preparedLabel: 'Ignored Label',
  });
  assert.equal(notReadyMonitor.headline, 'Ready to record your screen');

  const readyBrowserBlankLabel = getRecorderWorkflowGuidance({
    state: 'idle',
    sourceType: 'browser',
    hasRegion: false,
    sourceReady: true,
    preparedLabel: '   ',
    recordCombo: 'Ctrl+Alt+R',
  });
  assert.equal(readyBrowserBlankLabel.step, 1);
  assert.equal(readyBrowserBlankLabel.headline, 'Capture source ready');
  assert.match(readyBrowserBlankLabel.nextActionHint, /Ctrl\+Alt\+R/);
  assert.match(readyBrowserBlankLabel.nextActionHint, /no second prompt/i);
});
