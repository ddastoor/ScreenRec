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
import { ShortcutsPanel } from '../src/components/ShortcutsPanel';
import { DebianReleasePanel } from '../src/components/DebianReleasePanel';
import { TopBar } from '../src/components/TopBar';
import { DEFAULT_SHORTCUTS } from '../src/utils/shortcuts';
import { normalizeRegionRect, scaleRegionToSource } from '../src/utils/recorderConfig';
import { createApiApp } from '../src/server/createApp';
import { probeLinuxEnvironment } from '../src/server/systemProbe';
import { FALLBACK_APP_VERSION, toReleaseTag } from '../src/version';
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

test('App and RecorderStudio SSR markup exposes all source buttons and required data-testid selectors', () => {
  const appHtml = withMockBrowserWindow(() => renderToStaticMarkup(React.createElement(App)));
  assert.match(appHtml, /data-testid="app-version-badge"/);
  assert.match(appHtml, /data-testid="footer-app-version"/);
  assert.match(appHtml, /Scanning X11 and Wayland sockets\.\.\./);
  assert.match(appHtml, /data-testid="recording-timer"/);
  assert.match(appHtml, /data-testid="source-monitor-btn"/);
  assert.match(appHtml, /data-testid="source-window-btn"/);
  assert.match(appHtml, /data-testid="source-browser-btn"/);
  assert.match(appHtml, /data-testid="source-region-btn"/);
  assert.match(appHtml, /Select Area/);

  const mockSystemInfo: SystemInfo = probeLinuxEnvironment({
    xdgSessionType: 'wayland',
    waylandDisplay: 'wayland-0',
    display: ':0',
    xdgCurrentDesktop: 'KDE',
  });

  const loadingStudioHtml = renderToStaticMarkup(
    React.createElement(RecorderStudio, {
      systemInfo: null,
      systemLoading: true,
      simulationMode: 'auto',
      shortcuts: DEFAULT_SHORTCUTS,
      onChangeSimulationMode: () => undefined,
      onClipSaved: () => undefined,
    })
  );
  assert.match(loadingStudioHtml, /Scanning X11 and Wayland sockets\.\.\./);
  assert.match(loadingStudioHtml, /Inspect X11 \/ Wayland/);
  assert.match(loadingStudioHtml, /aria-expanded="false"/);
  assert.equal(loadingStudioHtml.includes('data-testid="detected-display-label"'), false);
  assert.equal(loadingStudioHtml.includes('Linux Display Protocol &amp; Capture Pipeline'), false);
  assert.equal(loadingStudioHtml.includes('Preview Wayland'), false);
  assert.equal(loadingStudioHtml.includes('Preview X11'), false);

  const studioWithOptionalPropsHtml = renderToStaticMarkup(
    React.createElement(RecorderStudio, {
      systemInfo: mockSystemInfo,
      systemLoading: false,
      simulationMode: 'auto',
      shortcuts: DEFAULT_SHORTCUTS,
      recordingsCount: 2,
      onChangeSimulationMode: () => undefined,
      onClipSaved: () => undefined,
      onOpenRecordings: () => undefined,
    })
  );
  assert.match(studioWithOptionalPropsHtml, /data-testid="detected-display-label"/);
  assert.match(studioWithOptionalPropsHtml, /data-testid="workflow-stepper"/);

  const studioHtml = renderToStaticMarkup(
    React.createElement(RecorderStudio, {
      systemInfo: mockSystemInfo,
      systemLoading: false,
      simulationMode: 'auto',
      shortcuts: DEFAULT_SHORTCUTS,
      onChangeSimulationMode: () => undefined,
      onClipSaved: () => undefined,
    })
  );
  assert.match(studioHtml, /data-testid="detected-display-label"/);
  assert.match(studioHtml, /Wayland \(with XWayland\)/);
  assert.match(studioHtml, /data-testid="workflow-stepper"/);
  assert.match(studioHtml, /data-testid="workflow-guidance-banner"/);
  assert.match(studioHtml, /data-testid="countdown-0s-btn"/);
  assert.match(studioHtml, /data-testid="countdown-3s-btn"/);
  assert.match(studioHtml, /data-testid="start-recording-btn"/);
  assert.match(studioHtml, /data-testid="start-demo-btn"/);
  assert.match(studioHtml, /data-testid="source-region-btn"/);
  assert.match(studioHtml, /Drag custom rectangle/);
  assert.match(studioHtml, /00:00/);
  assert.equal(/\bQ[1-4]\b/.test(studioHtml), false, 'Quadrant debug clutter must not appear in SSR markup');
});

test('RecordingsList renders Area dimensions for region clips and standard labels for other targets', () => {
  const emptyHtml = renderToStaticMarkup(
    React.createElement(RecordingsList, {
      clips: [],
      onDeleteClip: () => undefined,
      onGoToRecorder: () => undefined,
    })
  );
  assert.match(emptyHtml, /No MP4 recordings saved yet/);

  const clips: RecordedClip[] = [
    {
      id: 'clip-region-dims',
      filename: 'screenrec-region-2026-11-29-120000.mp4',
      url: 'blob:mock-1',
      sizeBytes: 123456,
      durationSeconds: 12,
      createdAt: '2026-11-29T12:00:00.000Z',
      sourceType: 'region',
      region: { x: 100, y: 80, width: 320, height: 240 },
      systemAudio: true,
      micAudio: false,
      includeCursor: true,
      displayProtocol: 'Wayland',
    },
    {
      id: 'clip-region-nodims',
      filename: 'screenrec-region-2026-11-29-120100.mp4',
      url: 'blob:mock-2',
      sizeBytes: 65432,
      durationSeconds: 5,
      createdAt: '2026-11-29T12:01:00.000Z',
      sourceType: 'region',
      systemAudio: false,
      micAudio: false,
      includeCursor: false,
      displayProtocol: 'X11',
    },
    {
      id: 'clip-screen',
      filename: 'screenrec-screen-2026-11-29-120200.mp4',
      url: 'blob:mock-3',
      sizeBytes: 98765,
      durationSeconds: 8,
      createdAt: '2026-11-29T12:02:00.000Z',
      sourceType: 'monitor',
      systemAudio: true,
      micAudio: true,
      includeCursor: true,
      displayProtocol: 'X11',
    },
  ];

  const listHtml = renderToStaticMarkup(
    React.createElement(RecordingsList, {
      clips,
      onDeleteClip: () => undefined,
      onGoToRecorder: () => undefined,
    })
  );
  assert.match(listHtml, /Area \(320x240\)/);
  assert.match(listHtml, /\bArea\b/);
  assert.match(listHtml, /Entire Screen/);
  assert.match(listHtml, /screenrec-region-2026-11-29-120000\.mp4/);
  assert.match(listHtml, /data-testid="recordings-new-btn"/);
  assert.match(listHtml, /data-testid="recordings-save-active-btn"/);
});

test('TopBar, ShortcutsPanel, and DebianReleasePanel render expected contract selectors', () => {
  const expectedTag = toReleaseTag(FALLBACK_APP_VERSION);
  const topHtml = renderToStaticMarkup(
    React.createElement(TopBar, {
      activeView: 'recorder',
      recordingsCount: 2,
      appVersion: FALLBACK_APP_VERSION,
      onSelectView: () => undefined,
    })
  );
  assert.match(topHtml, /data-testid="app-version-badge"/);
  assert.equal(topHtml.includes(expectedTag), true);
  assert.match(topHtml, /Recordings \(2\)/);

  const shortcutsHtml = renderToStaticMarkup(
    React.createElement(ShortcutsPanel, {
      shortcuts: DEFAULT_SHORTCUTS,
      shortcutsEnabled: true,
      rebindingAction: null,
      onSetShortcutsEnabled: () => undefined,
      onSetRebindingAction: () => undefined,
      onUpdateShortcuts: () => undefined,
    })
  );
  for (const s of DEFAULT_SHORTCUTS) {
    assert.match(shortcutsHtml, new RegExp(`data-testid="shortcut-combo-${s.action}"`));
  }

  const debHtml = renderToStaticMarkup(
    React.createElement(DebianReleasePanel, {
      systemInfo: null,
      appVersion: FALLBACK_APP_VERSION,
    })
  );
  assert.match(debHtml, /data-testid="deb-release-version"/);
  assert.equal(debHtml.includes(`Release ${expectedTag}`), true);
});

test('RecorderStudio source and built dist bundle include all region selection and UI contract hooks', () => {
  const studioSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'src/components/RecorderStudio.tsx'),
    'utf-8'
  );
  const requiredSelectors = [
    'source-monitor-btn',
    'source-window-btn',
    'source-browser-btn',
    'source-region-btn',
    'region-selector-stage',
    'region-selection-box',
    'region-dimensions-badge',
    'region-reset-btn',
    'region-preset-center-btn',
    'region-preset-full-btn',
    'detected-display-label',
    'recording-timer',
    'mp4-preview-video',
    'workflow-stepper',
    'workflow-guidance-banner',
    'countdown-0s-btn',
    'countdown-3s-btn',
    'countdown-overlay',
    'countdown-cancel-btn',
    'start-recording-btn',
    'start-demo-btn',
    'post-record-actions',
    'save-mp4-btn',
    'view-all-clips-btn',
    'new-recording-btn',
    'source-ready-banner',
    'prepared-source-label',
    'change-source-btn',
    'minimized-studio-notice',
    'recording-tray-bar',
    'tray-target-label',
    'tray-pause-btn',
    'tray-stop-btn',
    'tray-restore-btn',
  ];
  for (const id of requiredSelectors) {
    assert.ok(studioSrc.includes(`data-testid="${id}"`) || studioSrc.includes(id), `Missing ${id} in RecorderStudio.tsx`);
  }

  const distDir = path.resolve(process.cwd(), 'dist');
  assert.equal(fs.existsSync(path.join(distDir, 'index.html')), true, 'Expected dist/index.html');
  const assetsDir = path.join(distDir, 'assets');
  const jsFiles = fs.readdirSync(assetsDir).filter((f) => f.endsWith('.js'));
  assert.ok(jsFiles.length >= 1, 'Expected built JS bundle in dist/assets');

  const bundleText = jsFiles
    .map((f) => fs.readFileSync(path.join(assetsDir, f), 'utf-8'))
    .join('\n');

  for (const id of [
    ...requiredSelectors,
    'app-version-badge',
    'footer-app-version',
    'global-recording-banner',
    'global-banner-restore-btn',
    'clip-ready-banner',
    'recordings-new-btn',
    'recordings-save-active-btn',
    'deb-release-version',
    'deb-filename',
    'shortcut-combo-',
  ]) {
    assert.ok(bundleText.includes(id), `Missing selector '${id}' in built dist/ bundle`);
  }
});

test('End-to-end Web Region workflow: normalize -> scale -> POST /api/convert-mp4 produces exact cropped H.264 MP4', async () => {
  // Simulate user dragging reversed rectangle on 640x360 preview stage -> (160, 90) .. (480, 270)
  const stageRegion = normalizeRegionRect(480, 270, 160, 90, 640, 360, 16);
  assert.deepEqual(stageRegion, { x: 160, y: 90, width: 320, height: 180 });

  // Scale to a 640x480 video source
  const sourceRegion = scaleRegionToSource(stageRegion, 640, 360, 640, 480);
  assert.deepEqual(sourceRegion, { x: 160, y: 120, width: 320, height: 240 });

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'screenrec-webui-e2e-'));
  const sampleWebmPath = path.join(tmpDir, 'stage.webm');
  const outMp4Path = path.join(tmpDir, 'cropped.mp4');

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
    execFileSync(
      'ffmpeg',
      [
        '-y',
        '-f',
        'lavfi',
        '-i',
        'testsrc=duration=1:size=640x480:rate=15',
        '-c:v',
        'libvpx',
        '-an',
        sampleWebmPath,
      ],
      { stdio: 'ignore' }
    );
    const webmBuf = fs.readFileSync(sampleWebmPath);

    const params = new URLSearchParams({
      cropX: String(sourceRegion.x),
      cropY: String(sourceRegion.y),
      cropW: String(sourceRegion.width),
      cropH: String(sourceRegion.height),
    });
    const res = await fetch(`${baseUrl}/api/convert-mp4?${params.toString()}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream' },
      body: new Uint8Array(webmBuf),
    });
    assert.equal(res.status, 200);
    const mp4Buf = Buffer.from(await res.arrayBuffer());
    assert.equal(mp4Buf.subarray(4, 8).toString('ascii'), 'ftyp');

    fs.writeFileSync(outMp4Path, mp4Buf);
    let ffInspect = '';
    try {
      execFileSync('ffmpeg', ['-i', outMp4Path], { encoding: 'utf-8', stdio: 'pipe' });
    } catch (e) {
      ffInspect = (e as { stderr?: string }).stderr || '';
    }
    assert.match(ffInspect, /Video: h264/);
    assert.match(ffInspect, /\b320x240\b/);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
