import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { execFileSync } from 'node:child_process';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { App } from '../src/App';
import { RecorderStudio } from '../src/components/RecorderStudio';
import { RecordingsList } from '../src/components/RecordingsList';
import { DEFAULT_SHORTCUTS, updateShortcutBinding } from '../src/utils/shortcuts';
import {
  computePresetRegionRect,
  getRecorderWorkflowGuidance,
  scaleRegionToSource,
} from '../src/utils/recorderConfig';
import { formatPreparedStreamLabel } from '../src/hooks/useDisplaySourceSession';
import { createApiApp } from '../src/server/createApp';
import { probeLinuxEnvironment } from '../src/server/systemProbe';
import type { RecordedClip, SystemInfo } from '../src/types';

function withMockBrowserWindow<T>(fn: () => T): T {
  const g = globalThis as { window?: unknown };
  const hadWindow = Object.prototype.hasOwnProperty.call(g, 'window');
  const prevWindow = g.window;
  if (!hadWindow || !g.window) {
    g.window = {
      localStorage: {
        getItem: () => null,
        setItem: () => undefined,
      },
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    };
  }
  try {
    return fn();
  } finally {
    if (hadWindow) {
      g.window = prevWindow;
    } else {
      delete g.window;
    }
  }
}

test('Compact environment strip hides technical backend jargon across all display protocols until expanded', () => {
  const scenarios: { info: SystemInfo; expectedLabel: string }[] = [
    {
      info: probeLinuxEnvironment({
        xdgSessionType: 'wayland',
        waylandDisplay: 'wayland-0',
        display: ':0',
        xdgCurrentDesktop: 'GNOME',
      }),
      expectedLabel: 'Wayland (with XWayland)',
    },
    {
      info: probeLinuxEnvironment({
        xdgSessionType: 'wayland',
        waylandDisplay: 'wayland-0',
        desktopSession: 'sway',
      }),
      expectedLabel: 'Wayland',
    },
    {
      info: probeLinuxEnvironment({
        xdgSessionType: 'x11',
        display: ':0.0',
        xdgCurrentDesktop: 'XFCE',
      }),
      expectedLabel: 'X11 (X.Org Server)',
    },
    {
      info: probeLinuxEnvironment({}),
      expectedLabel: 'Web DisplayMedia (No local X11/Wayland socket)',
    },
  ];

  for (const { info, expectedLabel } of scenarios) {
    const html = renderToStaticMarkup(
      React.createElement(RecorderStudio, {
        systemInfo: info,
        systemLoading: false,
        simulationMode: 'auto',
        shortcuts: DEFAULT_SHORTCUTS,
        onChangeSimulationMode: () => undefined,
        onClipSaved: () => undefined,
      })
    );
    assert.match(html, /data-testid="detected-display-label"/);
    assert.equal(html.includes(expectedLabel), true, `Expected label ${expectedLabel}`);
    assert.match(html, /Inspect X11 \/ Wayland/);
    assert.match(html, /aria-expanded="false"/);
    assert.equal(html.includes('Linux Display Protocol &amp; Capture Pipeline'), false);
    assert.equal(html.includes('Preview Wayland'), false);
    assert.equal(html.includes('Preview X11'), false);
    assert.equal(html.includes('Detected via'), false);
  }
});

test('Idle studio uses progressive disclosure, 3-step stepper, Instant 0s default, and custom shortcut hints', () => {
  const updated = updateShortcutBinding(DEFAULT_SHORTCUTS, 'toggleRecord', 'Ctrl+Shift+R');
  assert.equal(updated.ok, true);
  if (!updated.ok) return;

  const x11Info = probeLinuxEnvironment({
    xdgSessionType: 'x11',
    display: ':0',
    xdgCurrentDesktop: 'XFCE',
  });

  const html = renderToStaticMarkup(
    React.createElement(RecorderStudio, {
      systemInfo: x11Info,
      systemLoading: false,
      simulationMode: 'auto',
      shortcuts: updated.bindings,
      recordingsCount: 0,
      onChangeSimulationMode: () => undefined,
      onClipSaved: () => undefined,
      onOpenRecordings: () => undefined,
    })
  );

  // 3-step guided stepper with step 1 active
  assert.match(html, /data-testid="workflow-stepper"/);
  assert.match(html, /Target &amp; Audio/);
  assert.match(html, /Recording/);
  assert.match(html, /Review &amp; Save/);
  assert.match(html, /aria-current="step"[^>]*>.*?Target &amp; Audio/);

  // Contextual guidance matches pure helper and reflects custom shortcut
  const expectedGuidance = getRecorderWorkflowGuidance({
    state: 'idle',
    sourceType: 'monitor',
    hasRegion: false,
    recordCombo: 'Ctrl+Shift+R',
  });
  assert.match(html, /data-testid="workflow-guidance-banner"/);
  assert.equal(html.includes(expectedGuidance.headline), true);
  assert.equal(html.includes(expectedGuidance.nextActionHint), true);

  // Countdown defaults to Instant (0s) pressed and 3s unpressed
  assert.match(html, /data-testid="countdown-0s-btn"[^>]*aria-pressed="true"/);
  assert.match(html, /data-testid="countdown-3s-btn"[^>]*aria-pressed="false"/);

  // Primary vs secondary actions visible; active-only and post-record elements hidden in idle
  assert.match(html, /data-testid="start-recording-btn"/);
  assert.match(html, /data-testid="start-demo-btn"/);
  for (const hiddenWhenIdle of [
    'mic-device-select',
    'region-selector-stage',
    'region-preset-center-btn',
    'region-preset-full-btn',
    'countdown-overlay',
    'countdown-cancel-btn',
    'post-record-actions',
    'save-mp4-btn',
    'view-all-clips-btn',
    'new-recording-btn',
    'mp4-preview-video',
    'source-ready-banner',
    'change-source-btn',
    'minimized-studio-notice',
    'recording-tray-bar',
  ]) {
    assert.equal(
      html.includes(hiddenWhenIdle),
      false,
      `Control '${hiddenWhenIdle}' should be progressively hidden in idle monitor state`
    );
  }

  // App initial render hides off-tab banners
  const appHtml = withMockBrowserWindow(() => renderToStaticMarkup(React.createElement(App)));
  assert.equal(appHtml.includes('data-testid="global-recording-banner"'), false);
  assert.equal(appHtml.includes('data-testid="global-banner-restore-btn"'), false);
  assert.equal(appHtml.includes('data-testid="clip-ready-banner"'), false);
});

test('RecordingsList enforces clean empty-to-populated handoff and direct MP4 save attributes', () => {
  const emptyHtml = renderToStaticMarkup(
    React.createElement(RecordingsList, {
      clips: [],
      onDeleteClip: () => undefined,
      onGoToRecorder: () => undefined,
    })
  );
  assert.match(emptyHtml, /Create First Recording/);
  assert.equal(emptyHtml.includes('data-testid="recordings-new-btn"'), false);
  assert.equal(emptyHtml.includes('data-testid="recordings-save-active-btn"'), false);

  const clips: RecordedClip[] = [
    {
      id: 'clip-1',
      filename: 'screenrec-screen-2026-11-29-180000.mp4',
      url: 'blob:http://localhost/clip-1',
      sizeBytes: 204800,
      durationSeconds: 15,
      createdAt: '2026-11-29T18:00:00.000Z',
      sourceType: 'monitor',
      systemAudio: true,
      micAudio: true,
      includeCursor: true,
      displayProtocol: 'X11 (X.Org Server)',
    },
    {
      id: 'clip-2',
      filename: 'screenrec-window-2026-11-29-180500.mp4',
      url: 'blob:http://localhost/clip-2',
      sizeBytes: 102400,
      durationSeconds: 8,
      createdAt: '2026-11-29T18:05:00.000Z',
      sourceType: 'window',
      systemAudio: false,
      micAudio: false,
      includeCursor: false,
      displayProtocol: 'Wayland',
    },
  ];

  const html = renderToStaticMarkup(
    React.createElement(RecordingsList, {
      clips,
      onDeleteClip: () => undefined,
      onGoToRecorder: () => undefined,
    })
  );

  assert.match(html, /data-testid="recordings-new-btn"/);
  assert.match(html, /data-testid="recordings-save-active-btn"/);
  assert.match(html, /href="blob:http:\/\/localhost\/clip-1"/);
  assert.match(html, /download="screenrec-screen-2026-11-29-180000\.mp4"/);
  assert.match(html, /id="search-recordings"/);
  assert.match(html, /<video[^>]*src="blob:http:\/\/localhost\/clip-1"/);
  assert.match(html, /aria-label="Play screenrec-window-2026-11-29-180500\.mp4"/);
  assert.match(html, /aria-label="Download screenrec-window-2026-11-29-180500\.mp4"/);
  assert.match(html, /aria-label="Delete screenrec-window-2026-11-29-180500\.mp4"/);
});

test('RecorderStudio and dist bundle preserve all workflow selectors, area guard, and remove Q1..Q4 clutter', () => {
  const studioSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'src/components/RecorderStudio.tsx'),
    'utf-8'
  );
  assert.equal(/\bQ[1-4]\b/.test(studioSrc), false, 'RecorderStudio.tsx must not retain Q1..Q4 debug blocks');
  assert.equal(
    studioSrc.includes('Select a recording area on the preview stage (drag a rectangle or click Center 75%) first.'),
    true,
    'RecorderStudio.tsx must guard against uncropped Select Area recording'
  );

  const distAssetsDir = path.resolve(process.cwd(), 'dist', 'assets');
  const jsFiles = fs.readdirSync(distAssetsDir).filter((f) => f.endsWith('.js'));
  assert.ok(jsFiles.length >= 1);
  const bundleText = jsFiles
    .map((f) => fs.readFileSync(path.join(distAssetsDir, f), 'utf-8'))
    .join('\n');

  assert.equal(
    bundleText.includes('Select a recording area on the preview stage (drag a rectangle or click Center 75%) first.'),
    true,
    'Built dist/ bundle must include Select Area validation message'
  );

  for (const selector of [
    'app-version-badge',
    'global-recording-banner',
    'clip-ready-banner',
    'footer-app-version',
    'detected-display-label',
    'workflow-stepper',
    'workflow-guidance-banner',
    'countdown-0s-btn',
    'countdown-3s-btn',
    'countdown-overlay',
    'countdown-cancel-btn',
    'start-recording-btn',
    'start-demo-btn',
    'source-monitor-btn',
    'source-window-btn',
    'source-browser-btn',
    'source-region-btn',
    'region-selector-stage',
    'region-selection-box',
    'region-dimensions-badge',
    'region-preset-center-btn',
    'region-preset-full-btn',
    'region-reset-btn',
    'recording-timer',
    'mp4-preview-video',
    'post-record-actions',
    'save-mp4-btn',
    'view-all-clips-btn',
    'new-recording-btn',
    'recordings-new-btn',
    'recordings-save-active-btn',
    'deb-release-version',
    'deb-filename',
  ]) {
    assert.equal(bundleText.includes(selector), true, `Missing '${selector}' in dist/ bundle`);
  }
});

test('End-to-end 1-click area presets (Center 75% and Full Frame) produce exact cropped H.264/AAC MP4s', async () => {
  const centerPreset = computePresetRegionRect('center', 640, 360);
  assert.ok(centerPreset);
  const centerSource = scaleRegionToSource(centerPreset, 640, 360, 640, 480);
  assert.deepEqual(centerSource, { x: 80, y: 60, width: 480, height: 360 });

  const fullOddPreset = computePresetRegionRect('full', 641, 361);
  assert.ok(fullOddPreset);
  const fullSource = scaleRegionToSource(fullOddPreset, 641, 361, 640, 480);
  assert.equal(fullSource.width % 2, 0);
  assert.equal(fullSource.height % 2, 0);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'screenrec-preset-e2e-'));
  const sampleWebmPath = path.join(tmpDir, 'source.webm');
  const outCenterPath = path.join(tmpDir, 'center.mp4');
  const outFullPath = path.join(tmpDir, 'full.mp4');

  const app = createApiApp();
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  if (!addr || typeof addr === 'string') {
    server.close();
    throw new Error('Failed to bind ephemeral port');
  }
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    execFileSync(
      'ffmpeg',
      [
        '-y',
        '-f',
        'lavfi',
        '-i',
        'testsrc=duration=1:size=640x480:rate=15',
        '-f',
        'lavfi',
        '-i',
        'sine=frequency=440:duration=1',
        '-c:v',
        'libvpx',
        '-c:a',
        'libopus',
        sampleWebmPath,
      ],
      { stdio: 'ignore' }
    );
    const webmBuf = fs.readFileSync(sampleWebmPath);

    const convertAndInspect = async (
      region: { x: number; y: number; width: number; height: number },
      outPath: string
    ) => {
      const qs = new URLSearchParams({
        cropX: String(region.x),
        cropY: String(region.y),
        cropW: String(region.width),
        cropH: String(region.height),
      });
      const res = await fetch(`${baseUrl}/api/convert-mp4?${qs.toString()}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/octet-stream' },
        body: new Uint8Array(webmBuf),
      });
      assert.equal(res.status, 200);
      assert.match(res.headers.get('content-type') || '', /video\/mp4/);
      const mp4Buf = Buffer.from(await res.arrayBuffer());
      assert.equal(mp4Buf.subarray(4, 8).toString('ascii'), 'ftyp');
      fs.writeFileSync(outPath, mp4Buf);
      try {
        execFileSync('ffmpeg', ['-i', outPath], { encoding: 'utf-8', stdio: 'pipe' });
        return '';
      } catch (e) {
        return (e as { stderr?: string }).stderr || '';
      }
    };

    const centerInspect = await convertAndInspect(centerSource, outCenterPath);
    assert.match(centerInspect, /Video: h264/);
    assert.match(centerInspect, /Audio: aac/);
    assert.match(centerInspect, /\b480x360\b/);

    const fullInspect = await convertAndInspect(fullSource, outFullPath);
    assert.match(fullInspect, /Video: h264/);
    assert.match(fullInspect, /Audio: aac/);
    assert.match(fullInspect, new RegExp(`\\b${fullSource.width}x${fullSource.height}\\b`));
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Upfront getDisplayMedia source session formatting, reuse contract, track cleanup, and minimized tray workflow', () => {
  assert.equal(
    formatPreparedStreamLabel('monitor', 'screen:0:0', 1920, 1080),
    'screen:0:0 (1920×1080)'
  );
  assert.equal(
    formatPreparedStreamLabel('window', 'Terminal', 1024, 768),
    'Terminal (1024×768)'
  );
  assert.equal(formatPreparedStreamLabel('browser', '', 1280, 720), 'Browser Tab (1280×720)');
  assert.equal(formatPreparedStreamLabel('region', ''), 'Select Area');

  const readyGuidance = getRecorderWorkflowGuidance({
    state: 'idle',
    sourceType: 'window',
    hasRegion: false,
    sourceReady: true,
    preparedLabel: 'Terminal (1024×768)',
    recordCombo: 'F9',
  });
  assert.match(readyGuidance.headline, /Terminal \(1024×768\)/);
  assert.match(readyGuidance.nextActionHint, /no second prompt/i);

  const sessionSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'src/hooks/useDisplaySourceSession.ts'),
    'utf-8'
  );
  assert.match(sessionSrc, /getDisplayMedia/);
  assert.match(sessionSrc, /consumePreparedStream/);
  assert.match(sessionSrc, /stopStreamTracks/);
  assert.match(sessionSrc, /track\.stop\(\)/);

  const pipSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'src/hooks/useRecordingTrayPip.ts'),
    'utf-8'
  );
  assert.match(pipSrc, /documentPictureInPicture/);
  assert.match(pipSrc, /openPipTray/);
  assert.match(pipSrc, /closePipTray/);

  const studioSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'src/components/RecorderStudio.tsx'),
    'utf-8'
  );
  assert.match(studioSrc, /handleSelectSourceAndPrompt/);
  assert.match(studioSrc, /consumePreparedStream\(sourceType\)/);
  assert.match(studioSrc, /setIsMinimizedForRecording\(true\)/);
  assert.match(studioSrc, /data-testid="recording-tray-bar"/);
  assert.match(studioSrc, /data-testid="tray-stop-btn"/);
  assert.match(studioSrc, /data-testid="tray-pause-btn"/);
  assert.match(studioSrc, /data-testid="tray-restore-btn"/);
  assert.match(studioSrc, /data-testid="tray-target-label"/);

  const appSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/App.tsx'), 'utf-8');
  assert.match(appSrc, /data-testid="global-banner-restore-btn"/);
});
