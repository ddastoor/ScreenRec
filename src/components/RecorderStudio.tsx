import React, { useEffect, useImperativeHandle, useRef, useState } from 'react';
import {
  AppWindow,
  Check,
  ChevronDown,
  ChevronUp,
  Circle,
  Clock,
  Crop,
  Download,
  FolderOpen,
  Globe,
  Maximize2,
  Mic,
  Monitor,
  MousePointer,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  Square,
  Volume2,
  X,
} from 'lucide-react';
import type { RecordedClip, SystemInfo } from '../types';
import { useDisplaySourceSession } from '../hooks/useDisplaySourceSession';
import { useRecordingTrayPip } from '../hooks/useRecordingTrayPip';
import { buildLinuxCapturePipelineSummary } from '../utils/displayServer';
import {
  buildDisplayMediaConstraints,
  computePresetRegionRect,
  createMp4Filename,
  formatBytes,
  formatDuration,
  getRecorderWorkflowGuidance,
  normalizeRegionRect,
  scaleRegionToSource,
  selectSupportedRecorderMimeType,
  type CaptureSourceType,
  type RegionPreset,
  type RegionRect,
} from '../utils/recorderConfig';
import { createRecordingStreamMixer, type AudioMixerHandle } from '../utils/audioMixer';
import { createDemoCaptureStream, type DemoStreamHandle } from '../utils/demoStream';
import type { ShortcutActionId, ShortcutBinding } from '../utils/shortcuts';

export type StudioState =
  | 'idle'
  | 'requesting'
  | 'countdown'
  | 'recording'
  | 'paused'
  | 'converting'
  | 'completed';

export interface RecorderStudioHandle {
  dispatchShortcut: (action: ShortcutActionId) => void;
}

interface RecorderStudioProps {
  ref?: React.Ref<RecorderStudioHandle>;
  systemInfo: SystemInfo | null;
  systemLoading: boolean;
  simulationMode: 'auto' | 'wayland' | 'x11';
  shortcuts: ShortcutBinding[];
  recordingsCount?: number;
  onChangeSimulationMode: (mode: 'auto' | 'wayland' | 'x11') => void;
  onClipSaved: (clip: RecordedClip) => void;
  onStateChange?: (state: StudioState, elapsedSeconds: number) => void;
  onOpenRecordings?: () => void;
}

export const RecorderStudio: React.FC<RecorderStudioProps> = ({
  ref,
  systemInfo,
  systemLoading,
  simulationMode,
  shortcuts,
  recordingsCount = 0,
  onChangeSimulationMode,
  onClipSaved,
  onStateChange,
  onOpenRecordings,
}) => {
  const [sourceType, setSourceType] = useState<CaptureSourceType>('monitor');
  const [systemAudio, setSystemAudio] = useState<boolean>(true);
  const [micAudio, setMicAudio] = useState<boolean>(false);
  const [micDevices, setMicDevices] = useState<MediaDeviceInfo[]>([]);
  const [selectedMicId, setSelectedMicId] = useState<string>('default');
  const [includeCursor, setIncludeCursor] = useState<boolean>(true);

  const [studioState, setStudioState] = useState<StudioState>('idle');
  const [elapsedSeconds, setElapsedSeconds] = useState<number>(0);
  const [audioLevel, setAudioLevel] = useState<number>(0);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [latestClip, setLatestClip] = useState<RecordedClip | null>(null);
  const [showBackendInspector, setShowBackendInspector] = useState<boolean>(false);
  const [countdownDuration, setCountdownDuration] = useState<0 | 3>(0);
  const [countdownRemaining, setCountdownRemaining] = useState<number>(0);

  const [selectedRegion, setSelectedRegion] = useState<RegionRect | null>(null);
  const [dragOrigin, setDragOrigin] = useState<{ x: number; y: number } | null>(null);
  const [dragCurrent, setDragCurrent] = useState<{ x: number; y: number } | null>(null);
  const [isMinimizedForRecording, setIsMinimizedForRecording] = useState<boolean>(false);
  const [activeTargetLabel, setActiveTargetLabel] = useState<string>('');

  const displaySession = useDisplaySourceSession();

  const liveVideoRef = useRef<HTMLVideoElement | null>(null);
  const stagePreviewVideoRef = useRef<HTMLVideoElement | null>(null);
  const idlePreviewVideoRef = useRef<HTMLVideoElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const stageDimsRef = useRef<{ width: number; height: number }>({ width: 640, height: 360 });
  const sourceDimsRef = useRef<{ width: number; height: number }>({ width: 1280, height: 720 });
  const selectedRegionRef = useRef<RegionRect | null>(null);
  const sourceTypeRef = useRef<CaptureSourceType>('monitor');
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const mixerRef = useRef<AudioMixerHandle | null>(null);
  const demoHandleRef = useRef<DemoStreamHandle | null>(null);
  const displayTrackRef = useRef<MediaStreamTrack | null>(null);
  const timerIntervalRef = useRef<number | null>(null);
  const meterIntervalRef = useRef<number | null>(null);
  const countdownIntervalRef = useRef<number | null>(null);
  const pendingStreamRef = useRef<MediaStream | null>(null);
  const pendingDemoHandleRef = useRef<DemoStreamHandle | null>(null);
  const elapsedRef = useRef<number>(0);

  // Keep refs synchronized for async MediaRecorder.onstop callbacks
  useEffect(() => {
    selectedRegionRef.current = selectedRegion;
  }, [selectedRegion]);

  useEffect(() => {
    sourceTypeRef.current = sourceType;
  }, [sourceType]);

  // Enumerate microphone devices when user toggles Microphone on
  useEffect(() => {
    if (!micAudio || !navigator.mediaDevices?.enumerateDevices) return;
    let active = true;
    navigator.mediaDevices
      .enumerateDevices()
      .then((devices) => {
        if (!active) return;
        const inputs = devices.filter((d) => d.kind === 'audioinput');
        setMicDevices(inputs);
        if (inputs.length > 0 && selectedMicId === 'default') {
          setSelectedMicId(inputs[0].deviceId || 'default');
        }
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [micAudio, selectedMicId]);

  // Update cursor visibility live during recording if toggled
  useEffect(() => {
    demoHandleRef.current?.setCursorVisible(includeCursor);
    const track = displayTrackRef.current;
    if (track && typeof track.applyConstraints === 'function') {
      const constraintPatch = { cursor: includeCursor ? 'always' : 'never' } as MediaTrackConstraints;
      track.applyConstraints(constraintPatch).catch(() => undefined);
    }
  }, [includeCursor]);

  const stopPendingCountdownResources = () => {
    if (countdownIntervalRef.current !== null) {
      window.clearInterval(countdownIntervalRef.current);
      countdownIntervalRef.current = null;
    }
    if (pendingDemoHandleRef.current) {
      pendingDemoHandleRef.current.stop();
      pendingDemoHandleRef.current = null;
    }
    if (pendingStreamRef.current) {
      pendingStreamRef.current.getTracks().forEach((track) => {
        track.onended = null;
        track.stop();
      });
      pendingStreamRef.current = null;
    }
  };

  // Sync upfront prepared stream to preview video elements (including behind Select Area stage)
  useEffect(() => {
    const stream = displaySession.hasLivePreparedStream
      ? displaySession.preparedStreamRef.current
      : null;

    if (stagePreviewVideoRef.current) {
      stagePreviewVideoRef.current.srcObject = sourceType === 'region' ? stream : null;
      if (sourceType === 'region' && stream) {
        stagePreviewVideoRef.current.play().catch(() => undefined);
      }
    }
    if (idlePreviewVideoRef.current) {
      idlePreviewVideoRef.current.srcObject = sourceType !== 'region' ? stream : null;
      if (sourceType !== 'region' && stream) {
        idlePreviewVideoRef.current.play().catch(() => undefined);
      }
    }
  }, [displaySession.hasLivePreparedStream, displaySession.preparedStreamRef, sourceType]);

  // Cleanup active streams on unmount
  useEffect(() => {
    return () => {
      if (timerIntervalRef.current !== null) window.clearInterval(timerIntervalRef.current);
      if (meterIntervalRef.current !== null) window.clearInterval(meterIntervalRef.current);
      stopPendingCountdownResources();
      demoHandleRef.current?.stop();
      mixerRef.current?.cleanup();
    };
  }, []);

  const clearTimers = () => {
    if (timerIntervalRef.current !== null) {
      window.clearInterval(timerIntervalRef.current);
      timerIntervalRef.current = null;
    }
    if (meterIntervalRef.current !== null) {
      window.clearInterval(meterIntervalRef.current);
      meterIntervalRef.current = null;
    }
  };

  const startTimers = () => {
    clearTimers();
    timerIntervalRef.current = window.setInterval(() => {
      elapsedRef.current += 1;
      setElapsedSeconds(elapsedRef.current);
    }, 1000);
    meterIntervalRef.current = window.setInterval(() => {
      if (mixerRef.current) {
        setAudioLevel(mixerRef.current.getAudioLevel());
      }
    }, 120);
  };

  const finalizeRecordingToMp4 = async (rawBlob: Blob, durationSec: number) => {
    setIsMinimizedForRecording(false);
    setStudioState('converting');
    setAudioLevel(0);

    try {
      const rawArrayBuffer = await rawBlob.arrayBuffer();
      const activeSource = sourceTypeRef.current;
      const filename = createMp4Filename(activeSource);

      let convertUrl = '/api/convert-mp4';
      let appliedRegion: RegionRect | undefined;
      if (activeSource === 'region' && selectedRegionRef.current) {
        const stW = stageDimsRef.current.width > 0 ? stageDimsRef.current.width : 640;
        const stH = stageDimsRef.current.height > 0 ? stageDimsRef.current.height : 360;
        const srcW = sourceDimsRef.current.width > 0 ? sourceDimsRef.current.width : 1280;
        const srcH = sourceDimsRef.current.height > 0 ? sourceDimsRef.current.height : 720;
        appliedRegion = scaleRegionToSource(selectedRegionRef.current, stW, stH, srcW, srcH);
        const params = new URLSearchParams({
          cropX: String(appliedRegion.x),
          cropY: String(appliedRegion.y),
          cropW: String(appliedRegion.width),
          cropH: String(appliedRegion.height),
        });
        convertUrl = `/api/convert-mp4?${params.toString()}`;
      }

      const abortController = new AbortController();
      const timeoutId = window.setTimeout(() => abortController.abort(), 60000);
      let response: Response;
      try {
        response = await fetch(convertUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/octet-stream' },
          body: rawArrayBuffer,
          signal: abortController.signal,
        });
      } catch (fetchErr) {
        if (fetchErr instanceof DOMException && fetchErr.name === 'AbortError') {
          throw new Error('MP4 conversion timed out after 60 seconds.');
        }
        throw fetchErr;
      } finally {
        window.clearTimeout(timeoutId);
      }

      if (!response.ok) {
        const errPayload = await response.json().catch(() => ({}));
        throw new Error(errPayload.error || `MP4 conversion failed (${response.status})`);
      }

      const mp4Buffer = await response.arrayBuffer();
      const mp4Blob = new Blob([mp4Buffer], { type: 'video/mp4' });
      const mp4Url = URL.createObjectURL(mp4Blob);

      const clip: RecordedClip = {
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        filename,
        url: mp4Url,
        sizeBytes: mp4Blob.size,
        durationSeconds: Math.max(1, durationSec),
        createdAt: new Date().toISOString(),
        sourceType: activeSource,
        region: appliedRegion,
        systemAudio,
        micAudio,
        includeCursor,
        displayProtocol: systemInfo?.displayServer.label || 'Linux Display',
      };

      setLatestClip(clip);
      onClipSaved(clip);
      setStudioState('completed');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to convert recording to MP4.';
      setErrorMessage(msg);
      setStudioState('idle');
    }
  };

  const beginRecordingWithStream = async (displayStream: MediaStream, labelOverride?: string) => {
    let micStream: MediaStream | null = null;
    if (micAudio && navigator.mediaDevices?.getUserMedia) {
      try {
        const audioConstraint: MediaTrackConstraints =
          selectedMicId && selectedMicId !== 'default'
            ? { deviceId: { exact: selectedMicId }, echoCancellation: true, noiseSuppression: true }
            : { echoCancellation: true, noiseSuppression: true };
        micStream = await navigator.mediaDevices.getUserMedia({ audio: audioConstraint, video: false });
      } catch {
        // Proceed with recording if mic permission is unavailable, noting it subtly
        setErrorMessage('Microphone access was unavailable; recording video without mic voiceover.');
      }
    }

    const vTrack = displayStream.getVideoTracks()[0] || null;
    displayTrackRef.current = vTrack;
    if (vTrack && typeof vTrack.getSettings === 'function') {
      const settings = vTrack.getSettings();
      if (settings.width && settings.height) {
        sourceDimsRef.current = { width: settings.width, height: settings.height };
      } else {
        sourceDimsRef.current = { width: 1280, height: 720 };
      }
    } else {
      sourceDimsRef.current = { width: 1280, height: 720 };
    }
    if (stageRef.current) {
      const rect = stageRef.current.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        stageDimsRef.current = { width: rect.width, height: rect.height };
      }
    }

    if (vTrack) {
      vTrack.onended = () => {
        if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
          mediaRecorderRef.current.stop();
        }
      };
    }

    const fallbackSourceLabel =
      sourceTypeRef.current === 'monitor'
        ? 'Entire Screen'
        : sourceTypeRef.current === 'window'
          ? 'Window'
          : sourceTypeRef.current === 'region'
            ? 'Select Area'
            : 'Browser Tab';
    setActiveTargetLabel(labelOverride || vTrack?.label?.trim() || fallbackSourceLabel);

    const mixer = createRecordingStreamMixer(displayStream, micStream, systemAudio);
    mixerRef.current = mixer;

    if (liveVideoRef.current) {
      liveVideoRef.current.srcObject = displayStream;
      liveVideoRef.current.play().catch(() => undefined);
    }

    const mimeType = selectSupportedRecorderMimeType((m) =>
      typeof MediaRecorder !== 'undefined' && typeof MediaRecorder.isTypeSupported === 'function'
        ? MediaRecorder.isTypeSupported(m)
        : false
    );

    chunksRef.current = [];
    const recorder = mimeType
      ? new MediaRecorder(mixer.combinedStream, { mimeType })
      : new MediaRecorder(mixer.combinedStream);

    mediaRecorderRef.current = recorder;

    recorder.ondataavailable = (event: BlobEvent) => {
      if (event.data && event.data.size > 0) {
        chunksRef.current.push(event.data);
      }
    };

    recorder.onstop = () => {
      clearTimers();
      setIsMinimizedForRecording(false);
      const recordedDuration = Math.max(1, elapsedRef.current);
      const finalBlob = new Blob(chunksRef.current, {
        type: recorder.mimeType || 'video/webm',
      });

      if (liveVideoRef.current) {
        liveVideoRef.current.srcObject = null;
      }

      demoHandleRef.current?.stop();
      demoHandleRef.current = null;
      mixerRef.current?.cleanup();
      mixerRef.current = null;
      displayTrackRef.current = null;

      void finalizeRecordingToMp4(finalBlob, recordedDuration);
    };

    elapsedRef.current = 0;
    setElapsedSeconds(0);
    setLatestClip(null);
    recorder.start(250);
    setStudioState('recording');
    setIsMinimizedForRecording(true);
    startTimers();
  };

  const cancelCountdown = () => {
    stopPendingCountdownResources();
    setCountdownRemaining(0);
    setStudioState('idle');
  };

  const validateRegionBeforeStart = (): boolean => {
    if (sourceType === 'region' && !selectedRegion) {
      setErrorMessage(
        'Select a recording area on the preview stage (drag a rectangle or click Center 75%) first.'
      );
      stageRef.current?.focus();
      return false;
    }
    return true;
  };

  const startCountdownWithStream = (
    stream: MediaStream,
    demoHandle: DemoStreamHandle | null
  ) => {
    stopPendingCountdownResources();
    pendingStreamRef.current = stream;
    pendingDemoHandleRef.current = demoHandle;

    const vTrack = stream.getVideoTracks()[0] || null;
    if (vTrack) {
      vTrack.onended = () => {
        cancelCountdown();
      };
    }

    let remaining: number = countdownDuration;
    setCountdownRemaining(remaining);
    setStudioState('countdown');

    countdownIntervalRef.current = window.setInterval(() => {
      remaining -= 1;
      if (remaining > 0) {
        setCountdownRemaining(remaining);
        return;
      }

      if (countdownIntervalRef.current !== null) {
        window.clearInterval(countdownIntervalRef.current);
        countdownIntervalRef.current = null;
      }
      if (vTrack) {
        vTrack.onended = null;
      }
      const readyStream = pendingStreamRef.current;
      const readyDemo = pendingDemoHandleRef.current;
      pendingStreamRef.current = null;
      pendingDemoHandleRef.current = null;
      setCountdownRemaining(0);

      if (!readyStream) {
        setStudioState('idle');
        return;
      }
      if (readyDemo) {
        demoHandleRef.current = readyDemo;
      }
      void beginRecordingWithStream(readyStream);
    }, 1000);
  };

  const handleSelectSourceAndPrompt = async (
    target: CaptureSourceType,
    forcePrompt: boolean = false
  ) => {
    if (isBusy) return;
    setSourceType(target);
    setErrorMessage(null);

    if (
      !forcePrompt &&
      displaySession.hasLivePreparedStream &&
      displaySession.preparedSourceType === target
    ) {
      return;
    }

    const res = await displaySession.acquireSource({
      sourceType: target,
      systemAudio,
      micAudio,
      includeCursor,
    });

    if (res.ok) {
      sourceDimsRef.current = { width: res.width, height: res.height };
      return;
    }

    if (res.error === 'Source selection superseded.') return;

    const rawMsg = res.error;
    if (
      rawMsg.toLowerCase().includes('permission') ||
      rawMsg.toLowerCase().includes('disallowed') ||
      rawMsg.toLowerCase().includes('not allowed') ||
      rawMsg.toLowerCase().includes('denied')
    ) {
      setErrorMessage(
        'Screen selection was canceled or restricted by browser iframe permissions. On Debian desktop (.deb) or a standalone browser tab, native screen picking opens directly—or click "Try Simulated Test Screen" to test MP4 recording right here.'
      );
    } else {
      setErrorMessage(rawMsg);
    }
  };

  const handleStartDisplayCapture = async () => {
    if (!validateRegionBeforeStart()) return;
    setErrorMessage(null);

    const preparedLabel = displaySession.preparedSourceLabel || undefined;
    const preparedStream = displaySession.consumePreparedStream(sourceType);
    if (preparedStream) {
      if (countdownDuration > 0) {
        startCountdownWithStream(preparedStream, null);
      } else {
        await beginRecordingWithStream(preparedStream, preparedLabel);
      }
      return;
    }

    setStudioState('requesting');

    try {
      if (window.screenRecDesktop?.setCapturePrefs) {
        await window.screenRecDesktop.setCapturePrefs({
          sourceType,
          systemAudio,
          includeCursor,
        });
      }

      if (!navigator.mediaDevices?.getDisplayMedia) {
        throw new Error('Screen capture API is not supported in this browser context.');
      }

      const constraints = buildDisplayMediaConstraints({
        sourceType,
        systemAudio,
        micAudio,
        includeCursor,
      });

      const stream = await navigator.mediaDevices.getDisplayMedia(constraints);
      if (countdownDuration > 0) {
        startCountdownWithStream(stream, null);
      } else {
        await beginRecordingWithStream(stream);
      }
    } catch (err) {
      setStudioState('idle');
      const rawMsg = err instanceof Error ? err.message : 'Screen capture could not start.';
      if (
        rawMsg.toLowerCase().includes('permission') ||
        rawMsg.toLowerCase().includes('disallowed') ||
        rawMsg.toLowerCase().includes('not allowed') ||
        rawMsg.toLowerCase().includes('denied')
      ) {
        setErrorMessage(
          'Screen selection was canceled or restricted by browser iframe permissions. On Debian desktop (.deb) or a standalone browser tab, native screen picking opens directly—or click "Try Simulated Test Screen" to test MP4 recording right here.'
        );
      } else {
        setErrorMessage(rawMsg);
      }
    }
  };

  const handleStartDemoCapture = async () => {
    if (!validateRegionBeforeStart()) return;
    setErrorMessage(null);
    setStudioState('requesting');
    try {
      const demo = createDemoCaptureStream({
        sourceType,
        systemAudio,
        includeCursor,
        displayLabel: systemInfo?.displayServer.label || 'Debian Linux',
      });
      if (countdownDuration > 0) {
        startCountdownWithStream(demo.stream, demo);
      } else {
        demoHandleRef.current = demo;
        await beginRecordingWithStream(demo.stream);
      }
    } catch (err) {
      setStudioState('idle');
      setErrorMessage(err instanceof Error ? err.message : 'Could not start test screen capture.');
    }
  };

  const handlePauseResume = () => {
    const rec = mediaRecorderRef.current;
    if (!rec) return;
    if (rec.state === 'recording') {
      rec.pause();
      clearTimers();
      setStudioState('paused');
    } else if (rec.state === 'paused') {
      rec.resume();
      startTimers();
      setStudioState('recording');
    }
  };

  const handleStopRecording = () => {
    const rec = mediaRecorderRef.current;
    if (rec && rec.state !== 'inactive') {
      rec.stop();
    }
  };

  const handleRestoreStudio = () => {
    setIsMinimizedForRecording(false);
    trayPip.closePipTray();
  };

  const handleStopAndRestore = () => {
    setIsMinimizedForRecording(false);
    trayPip.closePipTray();
    handleStopRecording();
  };

  const trayPip = useRecordingTrayPip({
    active: studioState === 'recording' || studioState === 'paused',
    paused: studioState === 'paused',
    elapsedSeconds,
    sourceLabel: activeTargetLabel,
    onTogglePause: handlePauseResume,
    onStopAndRestore: handleStopAndRestore,
    onRestoreStudio: handleRestoreStudio,
  });

  const isBusy =
    displaySession.isRequestingSource ||
    studioState === 'requesting' ||
    studioState === 'countdown' ||
    studioState === 'recording' ||
    studioState === 'paused' ||
    studioState === 'converting';

  useEffect(() => {
    onStateChange?.(studioState, elapsedSeconds);
  }, [studioState, elapsedSeconds, onStateChange]);

  useImperativeHandle(ref, () => ({
    dispatchShortcut: (action: ShortcutActionId) => {
      if (studioState === 'requesting' || studioState === 'converting') {
        return;
      }
      switch (action) {
        case 'toggleRecord':
          if (studioState === 'countdown') {
            cancelCountdown();
          } else if (studioState === 'recording' || studioState === 'paused') {
            handleStopRecording();
          } else {
            void handleStartDisplayCapture();
          }
          break;
        case 'toggleDemoRecord':
          if (studioState === 'countdown') {
            cancelCountdown();
          } else if (studioState === 'recording' || studioState === 'paused') {
            handleStopRecording();
          } else {
            void handleStartDemoCapture();
          }
          break;
        case 'togglePause':
          if (studioState === 'recording' || studioState === 'paused') {
            handlePauseResume();
          }
          break;
        case 'toggleSystemAudio':
          if (!isBusy) {
            setSystemAudio((prev) => !prev);
          }
          break;
        case 'toggleMic':
          if (!isBusy) {
            setMicAudio((prev) => !prev);
          }
          break;
        case 'toggleCursor':
          setIncludeCursor((prev) => !prev);
          break;
      }
    },
  }));

  const comboFor = (action: ShortcutActionId): string =>
    shortcuts.find((s) => s.action === action)?.combo || '';

  const sourceOptions: {
    id: CaptureSourceType;
    testId: string;
    label: string;
    subtitle: string;
    icon: React.FC<{ className?: string }>;
  }[] = [
    {
      id: 'monitor',
      testId: 'source-monitor-btn',
      label: 'Entire Screen',
      subtitle: 'Full desktop workspace',
      icon: Monitor,
    },
    {
      id: 'window',
      testId: 'source-window-btn',
      label: 'Window',
      subtitle: 'Single Linux app window',
      icon: AppWindow,
    },
    {
      id: 'browser',
      testId: 'source-browser-btn',
      label: 'Browser Tab',
      subtitle: 'Single web tab',
      icon: Globe,
    },
    {
      id: 'region',
      testId: 'source-region-btn',
      label: 'Select Area',
      subtitle: 'Drag custom rectangle',
      icon: Crop,
    },
  ];

  const getRelativeStagePoint = (e: React.MouseEvent<HTMLDivElement>): { x: number; y: number; w: number; h: number } => {
    const el = stageRef.current || e.currentTarget;
    const rect = el.getBoundingClientRect();
    const w = rect.width > 0 ? rect.width : 640;
    const h = rect.height > 0 ? rect.height : 360;
    stageDimsRef.current = { width: w, height: h };
    return {
      x: Math.max(0, Math.min(w, e.clientX - rect.left)),
      y: Math.max(0, Math.min(h, e.clientY - rect.top)),
      w,
      h,
    };
  };

  const handleStageMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
    if (isBusy || e.button !== 0) return;
    const pt = getRelativeStagePoint(e);
    setDragOrigin({ x: pt.x, y: pt.y });
    setDragCurrent({ x: pt.x, y: pt.y });
  };

  const handleStageMouseMove = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!dragOrigin) return;
    const pt = getRelativeStagePoint(e);
    setDragCurrent({ x: pt.x, y: pt.y });
  };

  const handleStageMouseUp = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!dragOrigin) return;
    const pt = getRelativeStagePoint(e);
    const normalized = normalizeRegionRect(dragOrigin.x, dragOrigin.y, pt.x, pt.y, pt.w, pt.h, 16);
    if (normalized) {
      setSelectedRegion(normalized);
      setErrorMessage(null);
    }
    setDragOrigin(null);
    setDragCurrent(null);
  };

  const applyRegionPreset = (preset: RegionPreset) => {
    const rect = stageRef.current?.getBoundingClientRect();
    const w = rect && rect.width > 0 ? rect.width : stageDimsRef.current.width || 640;
    const h = rect && rect.height > 0 ? rect.height : stageDimsRef.current.height || 360;
    stageDimsRef.current = { width: w, height: h };
    const presetRect = computePresetRegionRect(preset, w, h);
    if (presetRect) {
      setSelectedRegion(presetRect);
      setErrorMessage(null);
    }
  };

  const resetToIdle = () => {
    setLatestClip(null);
    setErrorMessage(null);
    setIsMinimizedForRecording(false);
    trayPip.closePipTray();
    setStudioState('idle');
  };

  const sourceReadyForTarget =
    displaySession.hasLivePreparedStream && displaySession.preparedSourceType === sourceType;

  const guidance = getRecorderWorkflowGuidance({
    state: studioState,
    sourceType,
    hasRegion: Boolean(selectedRegion),
    region: selectedRegion,
    countdownRemaining,
    recordCombo: comboFor('toggleRecord'),
    sourceReady: sourceReadyForTarget,
    preparedLabel: sourceReadyForTarget ? displaySession.preparedSourceLabel : null,
  });

  const workflowSteps: { step: 1 | 2 | 3; label: string }[] = [
    { step: 1, label: 'Target & Audio' },
    { step: 2, label: 'Recording' },
    { step: 3, label: 'Review & Save' },
  ];

  const activeSelectionBox: RegionRect | null =
    dragOrigin && dragCurrent
      ? {
          x: Math.round(Math.min(dragOrigin.x, dragCurrent.x)),
          y: Math.round(Math.min(dragOrigin.y, dragCurrent.y)),
          width: Math.round(Math.abs(dragCurrent.x - dragOrigin.x)),
          height: Math.round(Math.abs(dragCurrent.y - dragOrigin.y)),
        }
      : selectedRegion;

  const scaledPreviewRegion = selectedRegion
    ? scaleRegionToSource(
        selectedRegion,
        stageDimsRef.current.width || 640,
        stageDimsRef.current.height || 360,
        sourceDimsRef.current.width || 1280,
        sourceDimsRef.current.height || 720
      )
    : undefined;

  const detectedProtocol = systemInfo?.displayServer.protocol ?? 'headless';
  const pipelinePreview = buildLinuxCapturePipelineSummary({
    protocol: detectedProtocol,
    sourceType,
    region: sourceType === 'region' ? scaledPreviewRegion : undefined,
    systemAudio,
    micAudio,
    includeCursor,
    outputFile: createMp4Filename(sourceType),
    x11Display: systemInfo?.displayServer.details.x11Display || ':0.0',
  });

  return (
    <section aria-labelledby="recorder-heading" className="space-y-5">
      {/* Compact Environment Strip */}
      <div className="bg-white border border-slate-200 rounded-xl px-4 py-2.5 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2 text-xs text-slate-600">
          <span className="font-semibold text-slate-900">Environment</span>
          <span aria-hidden="true">·</span>
          {systemLoading ? (
            <span>Scanning X11 and Wayland sockets...</span>
          ) : (
            <span className="font-mono text-slate-900 font-medium" data-testid="detected-display-label">
              {systemInfo?.displayServer.label || 'Unknown'}
            </span>
          )}
          {systemInfo && (
            <>
              <span aria-hidden="true">·</span>
              <span>{systemInfo.os.prettyName}</span>
              <span aria-hidden="true">·</span>
              <span>MP4 (H.264 + AAC)</span>
            </>
          )}
        </div>

        <button
          type="button"
          onClick={() => setShowBackendInspector((prev) => !prev)}
          aria-expanded={showBackendInspector}
          className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg transition-colors whitespace-nowrap shrink-0"
        >
          <span>Inspect X11 / Wayland</span>
          {showBackendInspector ? (
            <ChevronUp className="w-3.5 h-3.5" aria-hidden="true" />
          ) : (
            <ChevronDown className="w-3.5 h-3.5" aria-hidden="true" />
          )}
        </button>
      </div>

      {/* Collapsible Display Protocol Inspector & Pipeline View */}
      {showBackendInspector && (
        <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div className="space-y-1">
              <h2 className="text-sm font-semibold text-slate-900">
                Linux Display Protocol & Capture Pipeline
              </h2>
              {systemInfo && (
                <p className="text-xs text-slate-600">
                  Backend: <span className="font-medium text-slate-800">{systemInfo.displayServer.captureBackend}</span> · Detected via{' '}
                  <span className="font-mono">{systemInfo.displayServer.detectedVia}</span>
                </p>
              )}
              <p className="text-xs text-slate-500">
                ScreenRec probes Wayland/X11 compositor sockets (
                <code className="font-mono">/run/user/$UID/wayland-*</code>,{' '}
                <code className="font-mono">/tmp/.X11-unix/X*</code>),{' '}
                <code className="font-mono">systemd-logind</code>, and session metadata on GUI
                startup—selecting PipeWire Portal or X11Grab automatically with no command line needed.
              </p>
            </div>

            <div
              role="group"
              aria-label="Display detection mode"
              className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg"
            >
              {(
                [
                  { id: 'auto', label: 'Auto (System)' },
                  { id: 'wayland', label: 'Preview Wayland' },
                  { id: 'x11', label: 'Preview X11' },
                ] as const
              ).map((mode) => (
                <button
                  key={mode.id}
                  type="button"
                  onClick={() => onChangeSimulationMode(mode.id)}
                  aria-pressed={simulationMode === mode.id}
                  className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                    simulationMode === mode.id
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {mode.label}
                </button>
              ))}
            </div>
          </div>

          <div className="bg-slate-900 text-slate-200 rounded-lg p-3.5 font-mono text-xs overflow-x-auto">
            {pipelinePreview}
          </div>
        </div>
      )}

      {/* 3-Step Workflow Stepper & Contextual Guidance */}
      <div className="bg-white border border-slate-200 rounded-xl px-5 py-3.5 flex flex-col md:flex-row md:items-center justify-between gap-3">
        <ol
          data-testid="workflow-stepper"
          aria-label="Recording workflow steps"
          className="flex flex-wrap items-center gap-2 text-xs"
        >
          {workflowSteps.map((ws, idx) => {
            const isDone = ws.step < guidance.step || (studioState === 'completed' && ws.step === 3);
            const isCurrent = ws.step === guidance.step && !(studioState === 'completed' && ws.step === 3);
            return (
              <li key={ws.step} className="flex items-center gap-2">
                <span
                  aria-current={isCurrent ? 'step' : undefined}
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full font-semibold transition-colors ${
                    isCurrent
                      ? 'bg-slate-900 text-white'
                      : isDone
                        ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                        : 'bg-slate-100 text-slate-500'
                  }`}
                >
                  {isDone ? (
                    <Check className="w-3 h-3" aria-hidden="true" />
                  ) : (
                    <span className="font-mono">{ws.step}</span>
                  )}
                  <span>{ws.label}</span>
                </span>
                {idx < workflowSteps.length - 1 && (
                  <span aria-hidden="true" className="text-slate-300">
                    /
                  </span>
                )}
              </li>
            );
          })}
        </ol>

        <div data-testid="workflow-guidance-banner" className="text-xs text-slate-600 md:text-right">
          <span className="font-semibold text-slate-900">{guidance.headline}:</span>{' '}
          <span>{guidance.nextActionHint}</span>
        </div>
      </div>

      {/* Minimized Studio Notice while actively recording in floating tray mode */}
      {isMinimizedForRecording && (studioState === 'recording' || studioState === 'paused') && (
        <div
          data-testid="minimized-studio-notice"
          className="bg-white border border-slate-200 rounded-xl p-6 flex flex-wrap items-center justify-between gap-4"
        >
          <div className="space-y-1">
            <h2 className="text-sm font-semibold text-slate-900">
              Studio Minimized During {studioState === 'paused' ? 'Paused ' : ''}Capture
            </h2>
            <p className="text-xs text-slate-600">
              Capturing <span className="font-medium text-slate-800">{activeTargetLabel || 'screen'}</span> · Use
              the floating tray bar below or press <kbd className="font-mono">{comboFor('toggleRecord')}</kbd> to
              Stop &amp; Save MP4.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {trayPip.isPipSupported && !trayPip.isPipOpen && (
              <button
                type="button"
                onClick={() => void trayPip.openPipTray()}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg transition-colors"
              >
                <span>Pop Out Mini-Tray</span>
              </button>
            )}
            <button
              type="button"
              onClick={handleRestoreStudio}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-slate-900 bg-slate-100 hover:bg-slate-200 rounded-lg transition-colors"
            >
              <Maximize2 className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Restore Studio</span>
            </button>
          </div>
        </div>
      )}

      {/* Main 2-Column Simple Recorder Layout (kept mounted so liveVideoRef stays intact while minimized) */}
      <div
        className={
          isMinimizedForRecording && (studioState === 'recording' || studioState === 'paused')
            ? 'hidden'
            : 'grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch'
        }
      >
        {/* Left Column: Capture Settings */}
        <div className="lg:col-span-5 bg-white border border-slate-200 rounded-xl p-6 flex flex-col justify-between space-y-5">
          <div className="space-y-5">
            <div>
              <h1 id="recorder-heading" className="text-xl font-bold text-slate-900">
                New Screen Recording
              </h1>
              <p className="text-xs text-slate-600 mt-1">
                Pick a target, toggle audio or countdown, and export straight to MP4.
              </p>
            </div>

            {/* 1. Source Target Selector */}
            <div className="space-y-2">
              <span className="block text-xs font-semibold text-slate-700">
                1. Capture Source
              </span>
              <div
                role="group"
                aria-label="Capture source"
                className="grid grid-cols-1 sm:grid-cols-2 gap-2"
              >
                {sourceOptions.map((opt) => {
                  const Icon = opt.icon;
                  const selected = sourceType === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      data-testid={opt.testId}
                      disabled={isBusy}
                      aria-pressed={selected}
                      onClick={() => {
                        void handleSelectSourceAndPrompt(opt.id, false);
                      }}
                      className={`flex flex-col items-start p-2.5 rounded-lg border text-left transition-colors disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-red-600 ${
                        selected
                          ? 'border-slate-900 bg-slate-900 text-white'
                          : 'border-slate-200 bg-white text-slate-800 hover:bg-slate-50'
                      }`}
                    >
                      <Icon
                        className={`w-4 h-4 mb-1.5 ${selected ? 'text-red-400' : 'text-slate-600'}`}
                      />
                      <span className="text-xs font-semibold whitespace-nowrap">{opt.label}</span>
                      <span
                        className={`text-[11px] mt-0.5 leading-tight ${
                          selected ? 'text-slate-300' : 'text-slate-500'
                        }`}
                      >
                        {opt.subtitle}
                      </span>
                    </button>
                  );
                })}
              </div>

              {sourceReadyForTarget && (
                <div
                  data-testid="source-ready-banner"
                  className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-lg bg-emerald-50 border border-emerald-200 text-xs"
                >
                  <div className="flex items-center gap-1.5 min-w-0 text-emerald-900">
                    <Check className="w-3.5 h-3.5 text-emerald-600 shrink-0" aria-hidden="true" />
                    <span data-testid="prepared-source-label" className="font-medium truncate">
                      {displaySession.preparedSourceLabel || 'Capture source ready'}
                    </span>
                  </div>
                  <button
                    type="button"
                    data-testid="change-source-btn"
                    disabled={isBusy}
                    onClick={() => void handleSelectSourceAndPrompt(sourceType, true)}
                    className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-semibold text-emerald-900 bg-white border border-emerald-300 hover:bg-emerald-100 rounded-md transition-colors whitespace-nowrap shrink-0 disabled:opacity-50"
                  >
                    <RefreshCw className="w-3 h-3" aria-hidden="true" />
                    <span>Change Source</span>
                  </button>
                </div>
              )}
            </div>

            {/* 2. Audio & Mouse Cursor Options */}
            <div className="space-y-2">
              <span className="block text-xs font-semibold text-slate-700">
                2. Audio, Pointer & Countdown
              </span>

              <div className="divide-y divide-slate-200 border border-slate-200 rounded-lg">
                {/* System Audio */}
                <label className="flex items-center justify-between gap-4 px-3.5 py-2.5 cursor-pointer hover:bg-slate-50 transition-colors">
                  <div className="flex items-start gap-2.5">
                    <Volume2 className="w-4 h-4 text-slate-600 mt-0.5 shrink-0" aria-hidden="true" />
                    <div>
                      <span className="block text-sm font-medium text-slate-900">
                        System Audio{' '}
                        <kbd
                          aria-hidden="true"
                          className="ml-1 font-mono text-[11px] font-normal text-slate-500"
                        >
                          {comboFor('toggleSystemAudio')}
                        </kbd>
                      </span>
                      <span className="block text-xs text-slate-500">
                        Desktop output or browser tab sound
                      </span>
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    checked={systemAudio}
                    disabled={isBusy}
                    aria-keyshortcuts={comboFor('toggleSystemAudio')}
                    onChange={(e) => setSystemAudio(e.target.checked)}
                    className="w-4 h-4 accent-slate-900 rounded cursor-pointer disabled:opacity-50"
                  />
                </label>

                {/* Microphone Audio */}
                <div className="px-3.5 py-2.5 space-y-2 hover:bg-slate-50 transition-colors">
                  <label className="flex items-center justify-between gap-4 cursor-pointer">
                    <div className="flex items-start gap-2.5">
                      <Mic className="w-4 h-4 text-slate-600 mt-0.5 shrink-0" aria-hidden="true" />
                      <div>
                        <span className="block text-sm font-medium text-slate-900">
                          Microphone{' '}
                          <kbd
                            aria-hidden="true"
                            className="ml-1 font-mono text-[11px] font-normal text-slate-500"
                          >
                            {comboFor('toggleMic')}
                          </kbd>
                        </span>
                        <span className="block text-xs text-slate-500">
                          Mix voiceover into recording
                        </span>
                      </div>
                    </div>
                    <input
                      type="checkbox"
                      checked={micAudio}
                      disabled={isBusy}
                      aria-keyshortcuts={comboFor('toggleMic')}
                      onChange={(e) => setMicAudio(e.target.checked)}
                      className="w-4 h-4 accent-slate-900 rounded cursor-pointer disabled:opacity-50"
                    />
                  </label>

                  {micAudio && (
                    <div className="pl-6">
                      <label htmlFor="mic-device-select" className="sr-only">
                        Microphone input device
                      </label>
                      <select
                        id="mic-device-select"
                        value={selectedMicId}
                        disabled={isBusy}
                        onChange={(e) => setSelectedMicId(e.target.value)}
                        className="w-full text-xs border border-slate-300 rounded-md px-2.5 py-1.5 bg-white text-slate-800 focus:outline-2 focus:outline-slate-900"
                      >
                        {micDevices.length === 0 ? (
                          <option value="default">Default System Microphone</option>
                        ) : (
                          micDevices.map((d, idx) => (
                            <option key={d.deviceId || idx} value={d.deviceId || 'default'}>
                              {d.label || `Microphone ${idx + 1}`}
                            </option>
                          ))
                        )}
                      </select>
                    </div>
                  )}
                </div>

                {/* Mouse Cursor Visibility (Can also be toggled live!) */}
                <label className="flex items-center justify-between gap-4 px-3.5 py-2.5 cursor-pointer hover:bg-slate-50 transition-colors">
                  <div className="flex items-start gap-2.5">
                    <MousePointer
                      className="w-4 h-4 text-slate-600 mt-0.5 shrink-0"
                      aria-hidden="true"
                    />
                    <div>
                      <span className="block text-sm font-medium text-slate-900">
                        Include Mouse Cursor{' '}
                        <kbd
                          aria-hidden="true"
                          className="ml-1 font-mono text-[11px] font-normal text-slate-500"
                        >
                          {comboFor('toggleCursor')}
                        </kbd>
                      </span>
                      <span className="block text-xs text-slate-500">
                        Show mouse pointer in screencast
                      </span>
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    checked={includeCursor}
                    disabled={studioState === 'converting'}
                    aria-keyshortcuts={comboFor('toggleCursor')}
                    onChange={(e) => setIncludeCursor(e.target.checked)}
                    className="w-4 h-4 accent-slate-900 rounded cursor-pointer disabled:opacity-50"
                  />
                </label>

                {/* Pre-Record Countdown Selector */}
                <div className="flex items-center justify-between gap-3 px-3.5 py-2.5">
                  <div className="flex items-center gap-2.5">
                    <Clock className="w-4 h-4 text-slate-600 shrink-0" aria-hidden="true" />
                    <span className="text-sm font-medium text-slate-900">Start Delay</span>
                  </div>
                  <div
                    role="group"
                    aria-label="Pre-record countdown"
                    className="inline-flex items-center gap-1 p-0.5 bg-slate-100 rounded-md"
                  >
                    <button
                      type="button"
                      data-testid="countdown-0s-btn"
                      disabled={isBusy}
                      aria-pressed={countdownDuration === 0}
                      onClick={() => setCountdownDuration(0)}
                      className={`px-2.5 py-1 text-xs font-semibold rounded transition-colors disabled:opacity-50 ${
                        countdownDuration === 0
                          ? 'bg-white text-slate-900 shadow-xs'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      Instant (0s)
                    </button>
                    <button
                      type="button"
                      data-testid="countdown-3s-btn"
                      disabled={isBusy}
                      aria-pressed={countdownDuration === 3}
                      onClick={() => setCountdownDuration(3)}
                      className={`px-2.5 py-1 text-xs font-semibold rounded transition-colors disabled:opacity-50 ${
                        countdownDuration === 3
                          ? 'bg-white text-slate-900 shadow-xs'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      3s Countdown
                    </button>
                  </div>
                </div>
              </div>
            </div>
          </div>

          {/* Primary Action Controls */}
          <div className="space-y-3 pt-2 border-t border-slate-100">
            {errorMessage && (
              <div
                role="alert"
                className="p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-800 space-y-2"
              >
                <p>{errorMessage}</p>
              </div>
            )}

            {studioState === 'recording' || studioState === 'paused' ? (
              <div className="grid grid-cols-2 gap-3">
                <button
                  type="button"
                  aria-keyshortcuts={comboFor('togglePause')}
                  onClick={handlePauseResume}
                  className="inline-flex items-center justify-center gap-2 px-3 py-2.5 text-sm font-semibold text-slate-900 bg-slate-100 hover:bg-slate-200 rounded-lg transition-colors whitespace-nowrap"
                >
                  {studioState === 'paused' ? (
                    <>
                      <Play className="w-4 h-4" aria-hidden="true" />
                      <span>Resume</span>
                    </>
                  ) : (
                    <>
                      <Pause className="w-4 h-4" aria-hidden="true" />
                      <span>Pause</span>
                    </>
                  )}
                  <kbd
                    aria-hidden="true"
                    className="font-mono text-[11px] font-medium text-slate-500"
                  >
                    {comboFor('togglePause')}
                  </kbd>
                </button>

                <button
                  type="button"
                  aria-keyshortcuts={comboFor('toggleRecord')}
                  onClick={handleStopRecording}
                  className="inline-flex items-center justify-center gap-2 px-3 py-2.5 text-sm font-semibold text-white bg-red-600 hover:bg-red-700 rounded-lg transition-colors whitespace-nowrap"
                >
                  <Square className="w-4 h-4 fill-current" aria-hidden="true" />
                  <span>Stop & Save MP4</span>
                  <kbd
                    aria-hidden="true"
                    className="font-mono text-[11px] font-medium text-red-100"
                  >
                    {comboFor('toggleRecord')}
                  </kbd>
                </button>
              </div>
            ) : studioState === 'countdown' ? (
              <button
                type="button"
                aria-keyshortcuts={comboFor('toggleRecord')}
                onClick={cancelCountdown}
                className="w-full inline-flex items-center justify-center gap-2 px-4 py-3 text-sm font-semibold text-slate-900 bg-amber-100 hover:bg-amber-200 border border-amber-300 rounded-lg transition-colors whitespace-nowrap"
              >
                <X className="w-4 h-4" aria-hidden="true" />
                <span>Cancel Countdown ({countdownRemaining}s)</span>
              </button>
            ) : studioState === 'completed' ? (
              <div className="p-3.5 rounded-lg bg-emerald-50 border border-emerald-200 space-y-2.5">
                <p className="text-xs font-semibold text-emerald-900">
                  Clip saved to your session list. Preview or download on the right.
                </p>
                <button
                  type="button"
                  onClick={resetToIdle}
                  className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 rounded-lg transition-colors"
                >
                  <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Prepare Another Recording</span>
                </button>
              </div>
            ) : (
              <div className="space-y-2">
                <button
                  type="button"
                  data-testid="start-recording-btn"
                  disabled={studioState === 'requesting' || studioState === 'converting'}
                  aria-keyshortcuts={comboFor('toggleRecord')}
                  onClick={handleStartDisplayCapture}
                  className="w-full inline-flex items-center justify-center gap-2 px-4 py-3 text-sm font-semibold text-white bg-red-600 hover:bg-red-700 disabled:opacity-60 rounded-lg transition-colors whitespace-nowrap shadow-xs"
                >
                  <Circle className="w-4 h-4 fill-current" aria-hidden="true" />
                  <span>
                    {studioState === 'requesting'
                      ? 'Waiting for Source Selection...'
                      : studioState === 'converting'
                        ? 'Encoding MP4 (H.264 / AAC)...'
                        : 'Start Recording'}
                  </span>
                  {studioState !== 'requesting' && studioState !== 'converting' && (
                    <kbd
                      aria-hidden="true"
                      className="ml-1 font-mono text-[11px] font-medium text-red-100"
                    >
                      {comboFor('toggleRecord')}
                    </kbd>
                  )}
                </button>

                <div className="flex justify-center">
                  <button
                    type="button"
                    data-testid="start-demo-btn"
                    disabled={studioState === 'requesting' || studioState === 'converting'}
                    aria-keyshortcuts={comboFor('toggleDemoRecord')}
                    onClick={handleStartDemoCapture}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-600 hover:text-slate-900 hover:bg-slate-100 disabled:opacity-50 rounded-md transition-colors whitespace-nowrap"
                  >
                    <span>Try Simulated Test Screen</span>
                    <kbd
                      aria-hidden="true"
                      className="font-mono text-[11px] text-slate-400"
                    >
                      {comboFor('toggleDemoRecord')}
                    </kbd>
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Right Column: Live Monitor & Saved MP4 Preview */}
        <div className="lg:col-span-7 bg-white border border-slate-200 rounded-xl p-6 flex flex-col justify-between space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2 text-xs text-slate-600">
              <span className="font-semibold text-slate-900">
                {studioState === 'completed'
                  ? 'MP4 Recording Ready'
                  : studioState === 'converting'
                    ? 'Finalizing MP4 File'
                    : studioState === 'countdown'
                      ? 'Starting Soon'
                      : studioState === 'recording'
                        ? 'Recording Active'
                        : studioState === 'paused'
                          ? 'Recording Paused'
                          : 'Preview Stage'}
              </span>
              <span aria-hidden="true">·</span>
              <span>
                {sourceType === 'monitor'
                  ? 'Entire Screen'
                  : sourceType === 'window'
                    ? 'Window'
                    : sourceType === 'region'
                      ? 'Select Area'
                      : 'Browser Tab'}
              </span>
              <span aria-hidden="true">·</span>
              <span>{includeCursor ? 'Cursor Included' : 'Cursor Hidden'}</span>
            </div>

            <div className="font-mono text-sm font-semibold text-slate-900 tabular-nums" data-testid="recording-timer">
              {formatDuration(
                studioState === 'completed' && latestClip
                  ? latestClip.durationSeconds
                  : elapsedSeconds
              )}
            </div>
          </div>

          {/* Viewport Container */}
          <div className="relative flex-1 min-h-[320px] bg-slate-950 rounded-lg overflow-hidden flex items-center justify-center">
            {/* Live Video Monitor while recording */}
            <video
              ref={liveVideoRef}
              muted
              playsInline
              className={`w-full h-full object-contain ${
                studioState === 'recording' || studioState === 'paused' ? 'block' : 'hidden'
              }`}
            />

            {/* Completed MP4 Playback */}
            {studioState === 'completed' && latestClip && (
              <video
                key={latestClip.url}
                src={latestClip.url}
                controls
                playsInline
                data-testid="mp4-preview-video"
                className="w-full h-full object-contain"
              />
            )}

            {/* Pre-Record Countdown Overlay */}
            {studioState === 'countdown' && (
              <div
                data-testid="countdown-overlay"
                role="status"
                aria-live="assertive"
                className="absolute inset-0 z-10 bg-slate-950/90 flex flex-col items-center justify-center text-center px-6 space-y-4"
              >
                <span className="text-xs font-semibold uppercase tracking-wider text-slate-400">
                  Recording starts in
                </span>
                <span className="font-mono text-6xl font-bold text-white tabular-nums">
                  {countdownRemaining}
                </span>
                <button
                  type="button"
                  data-testid="countdown-cancel-btn"
                  onClick={cancelCountdown}
                  className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-slate-900 bg-white hover:bg-slate-200 rounded-lg transition-colors"
                >
                  <X className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Cancel</span>
                </button>
              </div>
            )}

            {/* Converting State */}
            {studioState === 'converting' && (
              <div className="text-center px-6 space-y-2">
                <p className="text-sm font-semibold text-white">Muxing H.264 + AAC into MP4...</p>
                <p className="text-xs text-slate-400">
                  Applying fast-start MP4 container headers via FFmpeg
                </p>
              </div>
            )}

            {/* Idle / Requesting State */}
            {(studioState === 'idle' || studioState === 'requesting') &&
              (sourceType === 'region' ? (
                <div
                  ref={stageRef}
                  tabIndex={-1}
                  data-testid="region-selector-stage"
                  onMouseDown={handleStageMouseDown}
                  onMouseMove={handleStageMouseMove}
                  onMouseUp={handleStageMouseUp}
                  onMouseLeave={handleStageMouseUp}
                  className="relative w-full h-full min-h-[320px] select-none cursor-crosshair bg-slate-900 focus:outline-2 focus:outline-red-500"
                >
                  {sourceReadyForTarget && (
                    <video
                      ref={stagePreviewVideoRef}
                      muted
                      playsInline
                      className="pointer-events-none absolute inset-0 w-full h-full object-contain opacity-85"
                    />
                  )}
                  {/* Clean subtle rule-of-thirds framing guides */}
                  <div className="pointer-events-none absolute inset-0 grid grid-cols-3 grid-rows-3 opacity-35">
                    <div className="border-r border-b border-dashed border-slate-600" />
                    <div className="border-r border-b border-dashed border-slate-600" />
                    <div className="border-b border-dashed border-slate-600" />
                    <div className="border-r border-b border-dashed border-slate-600" />
                    <div className="border-r border-b border-dashed border-slate-600" />
                    <div className="border-b border-dashed border-slate-600" />
                    <div className="border-r border-dashed border-slate-600" />
                    <div className="border-r border-dashed border-slate-600" />
                    <div />
                  </div>

                  {!activeSelectionBox && (
                    <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center text-center px-6 space-y-2">
                      <Crop className="w-8 h-8 text-red-400" aria-hidden="true" />
                      <p className="text-sm font-medium text-slate-100">
                        Drag inside this canvas to frame your recording area
                      </p>
                      <p className="text-xs text-slate-400">
                        Or choose <span className="text-slate-200 font-medium">Center 75%</span> or{' '}
                        <span className="text-slate-200 font-medium">Full Frame</span> below
                      </p>
                    </div>
                  )}

                  {activeSelectionBox && (
                    <div
                      data-testid="region-selection-box"
                      className="pointer-events-none absolute border-2 border-red-500 bg-red-500/15 shadow-xs"
                      style={{
                        left: `${activeSelectionBox.x}px`,
                        top: `${activeSelectionBox.y}px`,
                        width: `${activeSelectionBox.width}px`,
                        height: `${activeSelectionBox.height}px`,
                      }}
                    />
                  )}
                </div>
              ) : sourceReadyForTarget ? (
                <video
                  ref={idlePreviewVideoRef}
                  muted
                  playsInline
                  className="w-full h-full object-contain"
                />
              ) : (
                <div className="text-center px-8 max-w-md space-y-3">
                  <Monitor className="w-10 h-10 text-slate-500 mx-auto" aria-hidden="true" />
                  <p className="text-sm font-medium text-slate-200">
                    Ready to record{' '}
                    {sourceType === 'monitor'
                      ? 'your entire screen'
                      : sourceType === 'window'
                        ? 'an application window'
                        : 'a browser tab'}
                  </p>
                  <p className="text-xs text-slate-400 leading-relaxed">
                    {systemAudio ? 'System audio on' : 'System audio muted'} ·{' '}
                    {micAudio ? 'Microphone on' : 'Microphone off'} ·{' '}
                    {includeCursor ? 'Mouse cursor visible' : 'Mouse cursor hidden'} · Exports as{' '}
                    <span className="font-mono text-slate-300">.mp4</span>
                  </p>
                </div>
              ))}
          </div>

          {sourceType === 'region' &&
            (studioState === 'idle' || studioState === 'requesting' || studioState === 'countdown') && (
              <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                <span
                  data-testid="region-dimensions-badge"
                  className="font-mono text-xs text-slate-700 bg-slate-100 px-2.5 py-1 rounded-md"
                >
                  {activeSelectionBox
                    ? `${activeSelectionBox.width}x${activeSelectionBox.height} at (${activeSelectionBox.x}, ${activeSelectionBox.y})`
                    : 'No area selected (drag or pick a preset)'}
                </span>

                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    data-testid="region-preset-center-btn"
                    disabled={isBusy}
                    onClick={() => applyRegionPreset('center')}
                    className="px-2.5 py-1 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 disabled:opacity-50 rounded-md transition-colors"
                  >
                    Center 75%
                  </button>
                  <button
                    type="button"
                    data-testid="region-preset-full-btn"
                    disabled={isBusy}
                    onClick={() => applyRegionPreset('full')}
                    className="px-2.5 py-1 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 disabled:opacity-50 rounded-md transition-colors"
                  >
                    Full Frame
                  </button>
                  <button
                    type="button"
                    data-testid="region-reset-btn"
                    disabled={isBusy || !selectedRegion}
                    onClick={() => setSelectedRegion(null)}
                    className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 disabled:opacity-50 rounded-md transition-colors"
                  >
                    <RotateCcw className="w-3 h-3" aria-hidden="true" />
                    <span>Reset Area</span>
                  </button>
                </div>
              </div>
            )}

          {/* Bottom Bar: Audio Level Meter during recording OR Save MP4 actions when completed */}
          {(studioState === 'recording' || studioState === 'paused') && (
            <div className="flex items-center justify-between gap-4 pt-1">
              <div className="flex items-center gap-3 flex-1">
                <span className="text-xs font-medium text-slate-600 whitespace-nowrap">
                  Audio Input
                </span>
                <div className="h-2 flex-1 bg-slate-100 rounded-full overflow-hidden">
                  <div
                    className="h-full bg-slate-900 transition-transform duration-100 origin-left"
                    style={{ transform: `scaleX(${Math.max(0.03, audioLevel / 100)})` }}
                  />
                </div>
              </div>
              <span className="text-xs text-slate-500 font-mono tabular-nums">
                {systemAudio || micAudio ? `${audioLevel}%` : 'Muted'}
              </span>
            </div>
          )}

          {studioState === 'completed' && latestClip && (
            <div className="flex flex-wrap items-center justify-between gap-4 pt-2 border-t border-slate-100">
              <div className="text-xs text-slate-600 font-mono tabular-nums">
                <span>{latestClip.filename}</span>
                <span aria-hidden="true"> · </span>
                <span>{formatBytes(latestClip.sizeBytes)}</span>
                <span aria-hidden="true"> · </span>
                <span>MP4</span>
              </div>

              <div data-testid="post-record-actions" className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  data-testid="new-recording-btn"
                  onClick={resetToIdle}
                  className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg transition-colors whitespace-nowrap"
                >
                  <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Record Again</span>
                </button>

                {onOpenRecordings && (
                  <button
                    type="button"
                    data-testid="view-all-clips-btn"
                    onClick={onOpenRecordings}
                    className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-800 bg-slate-100 hover:bg-slate-200 rounded-lg transition-colors whitespace-nowrap"
                  >
                    <FolderOpen className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>
                      View in Recordings{recordingsCount > 0 ? ` (${recordingsCount})` : ''}
                    </span>
                  </button>
                )}

                <a
                  data-testid="save-mp4-btn"
                  href={latestClip.url}
                  download={latestClip.filename}
                  className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 rounded-lg transition-colors whitespace-nowrap"
                >
                  <Download className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Save MP4</span>
                </a>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Compact Floating Tray Controller Bar while minimized during recording */}
      {isMinimizedForRecording && (studioState === 'recording' || studioState === 'paused') && (
        <div
          role="region"
          aria-label="Recording tray controls"
          data-testid="recording-tray-bar"
          className="fixed bottom-5 right-5 z-50 bg-slate-900 text-white border border-slate-700 rounded-xl shadow-xl px-4 py-2.5 flex flex-wrap items-center gap-3 max-w-[calc(100vw-2rem)]"
        >
          <div className="flex items-center gap-2 text-xs">
            <span
              className={`w-2.5 h-2.5 rounded-full shrink-0 ${
                studioState === 'paused' ? 'bg-amber-400' : 'bg-red-500 animate-pulse'
              }`}
              aria-hidden="true"
            />
            <span className="font-semibold whitespace-nowrap">
              {studioState === 'paused' ? 'Paused' : 'Recording'}
            </span>
            <span className="font-mono font-bold tabular-nums text-red-200">
              {formatDuration(elapsedSeconds)}
            </span>
            <span aria-hidden="true" className="text-slate-500">
              ·
            </span>
            <span
              data-testid="tray-target-label"
              className="text-slate-300 truncate max-w-[160px]"
            >
              {activeTargetLabel || 'Screen'}
            </span>
          </div>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              data-testid="tray-pause-btn"
              onClick={handlePauseResume}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-semibold text-white bg-slate-800 hover:bg-slate-700 border border-slate-600 rounded-lg transition-colors whitespace-nowrap"
            >
              {studioState === 'paused' ? (
                <>
                  <Play className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Resume</span>
                </>
              ) : (
                <>
                  <Pause className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Pause</span>
                </>
              )}
            </button>

            <button
              type="button"
              data-testid="tray-stop-btn"
              onClick={handleStopAndRestore}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-semibold text-white bg-red-600 hover:bg-red-700 rounded-lg transition-colors whitespace-nowrap"
            >
              <Square className="w-3 h-3 fill-current" aria-hidden="true" />
              <span>Stop &amp; Save MP4</span>
            </button>

            <button
              type="button"
              data-testid="tray-restore-btn"
              onClick={handleRestoreStudio}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-semibold text-slate-200 bg-slate-800 hover:bg-slate-700 border border-slate-600 rounded-lg transition-colors whitespace-nowrap"
            >
              <Maximize2 className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Restore Studio</span>
            </button>
          </div>
        </div>
      )}
    </section>
  );
};
