export type CaptureSourceType = 'monitor' | 'window' | 'browser' | 'region';

export type RegionPreset = 'center' | 'full';
export type WorkflowStepIndex = 1 | 2 | 3;

export interface RecorderWorkflowGuidance {
  step: WorkflowStepIndex;
  stepLabel: string;
  headline: string;
  nextActionHint: string;
}

export interface RegionRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface RecorderOptions {
  sourceType: CaptureSourceType;
  systemAudio: boolean;
  micAudio: boolean;
  micDeviceId?: string;
  includeCursor: boolean;
}

/**
 * Normalizes arbitrary drag start/end coordinates into an even-dimensioned
 * clamped RegionRect, returning null if smaller than minSize (default 16px).
 */
export function normalizeRegionRect(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  boundsW: number,
  boundsH: number,
  minSize: number = 16
): RegionRect | null {
  if (
    !Number.isFinite(x1) ||
    !Number.isFinite(y1) ||
    !Number.isFinite(x2) ||
    !Number.isFinite(y2) ||
    !Number.isFinite(boundsW) ||
    !Number.isFinite(boundsH) ||
    !Number.isFinite(minSize)
  ) {
    return null;
  }

  const effectiveMin = Math.max(2, Math.floor(minSize));
  if (boundsW < effectiveMin || boundsH < effectiveMin) {
    return null;
  }

  const left = Math.max(0, Math.min(boundsW, Math.min(x1, x2)));
  const right = Math.max(0, Math.min(boundsW, Math.max(x1, x2)));
  const top = Math.max(0, Math.min(boundsH, Math.min(y1, y2)));
  const bottom = Math.max(0, Math.min(boundsH, Math.max(y1, y2)));

  const rawW = right - left;
  const rawH = bottom - top;
  if (rawW < effectiveMin || rawH < effectiveMin) {
    return null;
  }

  const x = Math.floor(left);
  const y = Math.floor(top);
  const maxAvailW = Math.max(0, Math.floor(boundsW) - x);
  const maxAvailH = Math.max(0, Math.floor(boundsH) - y);
  const width = Math.min(maxAvailW, Math.floor(rawW / 2) * 2);
  const height = Math.min(maxAvailH, Math.floor(rawH / 2) * 2);

  if (width < effectiveMin || height < effectiveMin) {
    return null;
  }

  return { x, y, width, height };
}

/**
 * Scales a preview-stage RegionRect into the underlying video source pixel space,
 * clamping to bounds and rounding width/height to even H.264-compatible dimensions.
 */
export function scaleRegionToSource(
  region: RegionRect,
  stageW: number,
  stageH: number,
  sourceW: number,
  sourceH: number
): RegionRect {
  const safeSrcW = Math.max(2, Math.floor(sourceW));
  const safeSrcH = Math.max(2, Math.floor(sourceH));

  if (stageW <= 0 || stageH <= 0) {
    return {
      x: 0,
      y: 0,
      width: Math.floor(safeSrcW / 2) * 2,
      height: Math.floor(safeSrcH / 2) * 2,
    };
  }

  const sx = safeSrcW / stageW;
  const sy = safeSrcH / stageH;

  const x = Math.max(0, Math.min(safeSrcW - 2, Math.round(region.x * sx)));
  const y = Math.max(0, Math.min(safeSrcH - 2, Math.round(region.y * sy)));
  const availW = safeSrcW - x;
  const availH = safeSrcH - y;
  const width = Math.max(2, Math.min(availW, Math.floor((region.width * sx) / 2) * 2));
  const height = Math.max(2, Math.min(availH, Math.floor((region.height * sy) / 2) * 2));

  return {
    x,
    y,
    width: Math.max(2, Math.floor(width / 2) * 2),
    height: Math.max(2, Math.floor(height / 2) * 2),
  };
}

/**
 * Builds standard DisplayMediaStreamOptions with cursor and surface hints
 * supported by Chromium, Firefox, and Electron on Linux (X11 & Wayland PipeWire).
 */
export function buildDisplayMediaConstraints(options: RecorderOptions): DisplayMediaStreamOptions & Record<string, unknown> {
  const surface = options.sourceType === 'region' ? 'monitor' : options.sourceType;
  const videoConstraints: MediaTrackConstraints & Record<string, unknown> = {
    displaySurface: surface,
    cursor: options.includeCursor ? 'always' : 'never',
    frameRate: { ideal: 30, max: 60 },
  };

  const audioConstraints: boolean | MediaTrackConstraints = options.systemAudio
    ? {
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false,
      }
    : false;

  return {
    video: videoConstraints,
    audio: audioConstraints,
    selfBrowserSurface: options.sourceType === 'browser' ? 'include' : 'exclude',
    surfaceSwitching: 'include',
    systemAudio: options.systemAudio ? 'include' : 'exclude',
  };
}

/**
 * Formats elapsed seconds into MM:SS or HH:MM:SS with zero padding.
 */
export function formatDuration(totalSeconds: number): string {
  const safeSeconds = Math.max(0, Math.floor(totalSeconds));
  const hours = Math.floor(safeSeconds / 3600);
  const minutes = Math.floor((safeSeconds % 3600) / 60);
  const seconds = safeSeconds % 60;

  const mm = String(minutes).padStart(2, '0');
  const ss = String(seconds).padStart(2, '0');

  if (hours > 0) {
    const hh = String(hours).padStart(2, '0');
    return `${hh}:${mm}:${ss}`;
  }
  return `${mm}:${ss}`;
}

/**
 * Formats file byte size into human-readable KB / MB / GB.
 */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

/**
 * Generates a clean timestamped .mp4 filename for a saved screencast.
 */
export function createMp4Filename(sourceType: CaptureSourceType, now: Date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  const yyyy = now.getFullYear();
  const mm = pad(now.getMonth() + 1);
  const dd = pad(now.getDate());
  const hh = pad(now.getHours());
  const min = pad(now.getMinutes());
  const sec = pad(now.getSeconds());
  const label =
    sourceType === 'monitor'
      ? 'screen'
      : sourceType === 'window'
        ? 'window'
        : sourceType === 'region'
          ? 'region'
          : 'tab';
  return `screenrec-${label}-${yyyy}-${mm}-${dd}-${hh}${min}${sec}.mp4`;
}

/**
 * Picks the best supported MediaRecorder MIME type in the current runtime.
 * Prefers native MP4 H.264/AAC when supported, falling back to WebM VP9/VP8
 * prior to FFmpeg H.264/AAC MP4 muxing.
 */
export function selectSupportedRecorderMimeType(
  isTypeSupported: (mime: string) => boolean
): string {
  const candidates = [
    'video/mp4;codecs=avc1.42E01E,mp4a.40.2',
    'video/mp4;codecs=avc1,mp4a.40.2',
    'video/mp4',
    'video/webm;codecs=vp9,opus',
    'video/webm;codecs=vp8,opus',
    'video/webm',
  ];

  for (const candidate of candidates) {
    if (isTypeSupported(candidate)) {
      return candidate;
    }
  }
  return '';
}

/**
 * Computes a normalized even-dimensioned RegionRect for 1-click area presets
 * ('center' 75% or 'full' frame) within the given stage bounds.
 */
export function computePresetRegionRect(
  preset: RegionPreset,
  boundsW: number,
  boundsH: number
): RegionRect | null {
  if (!Number.isFinite(boundsW) || !Number.isFinite(boundsH)) {
    return null;
  }
  if (preset === 'full') {
    return normalizeRegionRect(0, 0, boundsW, boundsH, boundsW, boundsH, 16);
  }
  const marginX = boundsW * 0.125;
  const marginY = boundsH * 0.125;
  return normalizeRegionRect(
    marginX,
    marginY,
    boundsW - marginX,
    boundsH - marginY,
    boundsW,
    boundsH,
    16
  );
}

/**
 * Returns the current 3-step workflow phase and plain-language guidance
 * for the active studio state and capture source.
 */
export function getRecorderWorkflowGuidance(params: {
  state: 'idle' | 'requesting' | 'countdown' | 'recording' | 'paused' | 'converting' | 'completed';
  sourceType: CaptureSourceType;
  hasRegion: boolean;
  region?: RegionRect | null;
  countdownRemaining?: number;
  recordCombo?: string;
  sourceReady?: boolean;
  preparedLabel?: string | null;
}): RecorderWorkflowGuidance {
  const combo = params.recordCombo?.trim() || 'F9';
  const preparedName = params.preparedLabel?.trim() || '';

  switch (params.state) {
    case 'requesting':
      return {
        step: 2,
        stepLabel: 'Recording',
        headline: 'Choose your capture source',
        nextActionHint: 'Confirm the screen, window, or browser tab in the picker dialog to begin.',
      };
    case 'countdown': {
      const rem = Math.max(0, Math.ceil(params.countdownRemaining ?? 0));
      return {
        step: 2,
        stepLabel: 'Recording',
        headline: rem > 0 ? `Starting in ${rem}s...` : 'Starting recording...',
        nextActionHint: 'Switch to the content you want to capture, or click Cancel to abort.',
      };
    }
    case 'recording':
      return {
        step: 2,
        stepLabel: 'Recording',
        headline: 'Recording in progress',
        nextActionHint: `Click Stop & Save MP4 or press ${combo} when you finish.`,
      };
    case 'paused':
      return {
        step: 2,
        stepLabel: 'Recording',
        headline: 'Recording paused',
        nextActionHint: `Resume when ready, or press ${combo} to save your MP4.`,
      };
    case 'converting':
      return {
        step: 3,
        stepLabel: 'Review & Save',
        headline: 'Finalizing MP4 video',
        nextActionHint: 'Encoding H.264 + AAC into a fast-start MP4 file...',
      };
    case 'completed':
      return {
        step: 3,
        stepLabel: 'Review & Save',
        headline: 'MP4 recording ready',
        nextActionHint: 'Preview below, download your MP4, or open Recordings to manage clips.',
      };
    case 'idle':
    default:
      if (params.sourceType === 'region') {
        if (!params.hasRegion) {
          return {
            step: 1,
            stepLabel: 'Target & Audio',
            headline: 'Select a recording area',
            nextActionHint: params.sourceReady
              ? 'Live preview ready — drag a rectangle on the preview stage or click Center 75% before starting.'
              : 'Drag a rectangle on the preview stage or click Center 75% before starting.',
          };
        }
        const dims = params.region ? ` (${params.region.width}×${params.region.height})` : '';
        return {
          step: 1,
          stepLabel: 'Target & Audio',
          headline: `Area ready${dims}`,
          nextActionHint: params.sourceReady
            ? `Source ready${preparedName ? ` (${preparedName})` : ''} — click Start Recording (${combo}) to begin immediately with no second prompt.`
            : `Click Start Recording (${combo}) to capture the selected area.`,
        };
      }
      if (params.sourceReady) {
        return {
          step: 1,
          stepLabel: 'Target & Audio',
          headline: preparedName ? `Source ready: ${preparedName}` : 'Capture source ready',
          nextActionHint: `Click Start Recording (${combo}) to begin immediately with no second prompt.`,
        };
      }
      if (params.sourceType === 'window') {
        return {
          step: 1,
          stepLabel: 'Target & Audio',
          headline: 'Ready to record an app window',
          nextActionHint: `Click Start Recording (${combo}) and choose the window to capture.`,
        };
      }
      if (params.sourceType === 'browser') {
        return {
          step: 1,
          stepLabel: 'Target & Audio',
          headline: 'Ready to record a browser tab',
          nextActionHint: `Click Start Recording (${combo}) and pick a tab from your browser.`,
        };
      }
      return {
        step: 1,
        stepLabel: 'Target & Audio',
        headline: 'Ready to record your screen',
        nextActionHint: `Configure audio or countdown if needed, then click Start Recording (${combo}).`,
      };
  }
}
