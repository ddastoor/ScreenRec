import { useCallback, useEffect, useRef, useState } from 'react';
import { buildDisplayMediaConstraints, type CaptureSourceType } from '../utils/recorderConfig';

export interface DisplaySourceSessionState {
  preparedSourceType: CaptureSourceType | null;
  preparedSourceLabel: string | null;
  isRequestingSource: boolean;
  hasLivePreparedStream: boolean;
}

export interface UseDisplaySourceSessionReturn extends DisplaySourceSessionState {
  preparedStreamRef: React.RefObject<MediaStream | null>;
  acquireSource: (opts: {
    sourceType: CaptureSourceType;
    systemAudio: boolean;
    micAudio: boolean;
    includeCursor: boolean;
    onTrackEndedUnexpectedly?: () => void;
  }) => Promise<
    | { ok: true; stream: MediaStream; label: string; width: number; height: number }
    | { ok: false; error: string }
  >;
  consumePreparedStream: (expectedSourceType: CaptureSourceType) => MediaStream | null;
  clearPreparedSource: () => void;
}

function getSourceBaseLabel(sourceType: CaptureSourceType): string {
  switch (sourceType) {
    case 'monitor':
      return 'Entire Screen';
    case 'window':
      return 'Window';
    case 'browser':
      return 'Browser Tab';
    case 'region':
      return 'Select Area';
  }
}

export function formatPreparedStreamLabel(
  sourceType: CaptureSourceType,
  trackLabel: string,
  width?: number,
  height?: number
): string {
  const base = getSourceBaseLabel(sourceType);
  const cleaned = trackLabel?.trim() || '';
  const dims =
    width && height && width > 0 && height > 0 ? ` (${Math.round(width)}×${Math.round(height)})` : '';
  if (cleaned) {
    return `${cleaned}${dims}`;
  }
  return `${base}${dims}`;
}

function stopStreamTracks(stream: MediaStream | null): void {
  if (!stream) return;
  for (const track of stream.getTracks()) {
    track.onended = null;
    try {
      track.stop();
    } catch {
      // Ignore stop errors on already-ended tracks
    }
  }
}

export function useDisplaySourceSession(): UseDisplaySourceSessionReturn {
  const preparedStreamRef = useRef<MediaStream | null>(null);
  const preparedSourceTypeRef = useRef<CaptureSourceType | null>(null);
  const requestSeqRef = useRef<number>(0);

  const [state, setState] = useState<DisplaySourceSessionState>({
    preparedSourceType: null,
    preparedSourceLabel: null,
    isRequestingSource: false,
    hasLivePreparedStream: false,
  });

  const clearPreparedSource = useCallback(() => {
    stopStreamTracks(preparedStreamRef.current);
    preparedStreamRef.current = null;
    preparedSourceTypeRef.current = null;
    setState((prev) => ({
      ...prev,
      preparedSourceType: null,
      preparedSourceLabel: null,
      hasLivePreparedStream: false,
    }));
  }, []);

  useEffect(() => {
    return () => {
      stopStreamTracks(preparedStreamRef.current);
      preparedStreamRef.current = null;
      preparedSourceTypeRef.current = null;
    };
  }, []);

  const acquireSource: UseDisplaySourceSessionReturn['acquireSource'] = useCallback(
    async (opts) => {
      const seq = ++requestSeqRef.current;

      // Clean up any previously prepared stream before acquiring a new one
      stopStreamTracks(preparedStreamRef.current);
      preparedStreamRef.current = null;
      preparedSourceTypeRef.current = null;

      setState({
        preparedSourceType: null,
        preparedSourceLabel: null,
        isRequestingSource: true,
        hasLivePreparedStream: false,
      });

      try {
        if (typeof window !== 'undefined' && window.screenRecDesktop?.setCapturePrefs) {
          await window.screenRecDesktop.setCapturePrefs({
            sourceType: opts.sourceType,
            systemAudio: opts.systemAudio,
            includeCursor: opts.includeCursor,
          });
        }

        if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getDisplayMedia) {
          throw new Error('Screen capture API is not supported in this browser context.');
        }

        const constraints = buildDisplayMediaConstraints({
          sourceType: opts.sourceType,
          systemAudio: opts.systemAudio,
          micAudio: opts.micAudio,
          includeCursor: opts.includeCursor,
        });

        const stream = await navigator.mediaDevices.getDisplayMedia(constraints);

        // If a newer request or clear occurred while picker was open, stop superseded stream
        if (seq !== requestSeqRef.current) {
          stopStreamTracks(stream);
          return { ok: false, error: 'Source selection superseded.' };
        }

        const vTrack = stream.getVideoTracks()[0] || null;
        const settings = vTrack && typeof vTrack.getSettings === 'function' ? vTrack.getSettings() : {};
        const width = settings.width && settings.width > 0 ? settings.width : 1280;
        const height = settings.height && settings.height > 0 ? settings.height : 720;
        const label = formatPreparedStreamLabel(opts.sourceType, vTrack?.label || '', width, height);

        if (vTrack) {
          vTrack.onended = () => {
            if (preparedStreamRef.current === stream) {
              stopStreamTracks(stream);
              preparedStreamRef.current = null;
              preparedSourceTypeRef.current = null;
              setState({
                preparedSourceType: null,
                preparedSourceLabel: null,
                isRequestingSource: false,
                hasLivePreparedStream: false,
              });
              opts.onTrackEndedUnexpectedly?.();
            }
          };
        }

        preparedStreamRef.current = stream;
        preparedSourceTypeRef.current = opts.sourceType;
        setState({
          preparedSourceType: opts.sourceType,
          preparedSourceLabel: label,
          isRequestingSource: false,
          hasLivePreparedStream: true,
        });

        return { ok: true, stream, label, width, height };
      } catch (err) {
        if (seq === requestSeqRef.current) {
          setState({
            preparedSourceType: null,
            preparedSourceLabel: null,
            isRequestingSource: false,
            hasLivePreparedStream: false,
          });
        }
        const message = err instanceof Error ? err.message : 'Screen capture could not start.';
        return { ok: false, error: message };
      }
    },
    []
  );

  const consumePreparedStream = useCallback((expectedSourceType: CaptureSourceType): MediaStream | null => {
    const stream = preparedStreamRef.current;
    if (!stream || preparedSourceTypeRef.current !== expectedSourceType) {
      return null;
    }

    const vTracks = stream.getVideoTracks();
    const hasLiveTrack = vTracks.some((t) => t.readyState === 'live');
    if (!hasLiveTrack) {
      stopStreamTracks(stream);
      preparedStreamRef.current = null;
      preparedSourceTypeRef.current = null;
      setState({
        preparedSourceType: null,
        preparedSourceLabel: null,
        isRequestingSource: false,
        hasLivePreparedStream: false,
      });
      return null;
    }

    // Hand ownership of stream to active recording without stopping tracks
    for (const track of vTracks) {
      track.onended = null;
    }
    preparedStreamRef.current = null;
    preparedSourceTypeRef.current = null;
    setState((prev) => ({
      ...prev,
      hasLivePreparedStream: false,
    }));
    return stream;
  }, []);

  return {
    ...state,
    preparedStreamRef,
    acquireSource,
    consumePreparedStream,
    clearPreparedSource,
  };
}
