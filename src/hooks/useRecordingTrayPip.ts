import { useCallback, useEffect, useRef, useState } from 'react';
import { formatDuration } from '../utils/recorderConfig';

export interface UseRecordingTrayPipOptions {
  active: boolean;
  paused: boolean;
  elapsedSeconds: number;
  sourceLabel: string;
  onTogglePause: () => void;
  onStopAndRestore: () => void;
  onRestoreStudio: () => void;
}

export interface UseRecordingTrayPipReturn {
  isPipOpen: boolean;
  isPipSupported: boolean;
  openPipTray: () => Promise<boolean>;
  closePipTray: () => void;
}

interface DocumentPictureInPictureApi {
  requestWindow?: (options?: { width?: number; height?: number }) => Promise<Window>;
}

function getDocPipApi(): DocumentPictureInPictureApi | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as { documentPictureInPicture?: DocumentPictureInPictureApi };
  return w.documentPictureInPicture?.requestWindow ? w.documentPictureInPicture : null;
}

export function useRecordingTrayPip(opts: UseRecordingTrayPipOptions): UseRecordingTrayPipReturn {
  const isPipSupported = Boolean(getDocPipApi());
  const [isPipOpen, setIsPipOpen] = useState<boolean>(false);
  const pipWinRef = useRef<Window | null>(null);
  const optsRef = useRef<UseRecordingTrayPipOptions>(opts);
  const domRefs = useRef<{
    statusEl: HTMLSpanElement | null;
    timerEl: HTMLSpanElement | null;
    targetEl: HTMLDivElement | null;
    pauseBtn: HTMLButtonElement | null;
  }>({ statusEl: null, timerEl: null, targetEl: null, pauseBtn: null });

  optsRef.current = opts;

  const closePipTray = useCallback(() => {
    const win = pipWinRef.current;
    pipWinRef.current = null;
    domRefs.current = { statusEl: null, timerEl: null, targetEl: null, pauseBtn: null };
    if (win && !win.closed) {
      try {
        win.close();
      } catch {
        // Ignore close errors
      }
    }
    setIsPipOpen(false);
  }, []);

  const openPipTray = useCallback(async (): Promise<boolean> => {
    const api = getDocPipApi();
    if (!api?.requestWindow) return false;
    if (pipWinRef.current && !pipWinRef.current.closed) {
      pipWinRef.current.focus();
      return true;
    }

    try {
      const pipWin = await api.requestWindow({ width: 360, height: 118 });
      pipWinRef.current = pipWin;
      const doc = pipWin.document;
      doc.title = 'ScreenRec Controls';
      doc.body.style.margin = '0';
      doc.body.style.padding = '10px 12px';
      doc.body.style.fontFamily = 'system-ui, -apple-system, sans-serif';
      doc.body.style.background = '#0f172a';
      doc.body.style.color = '#f8fafc';

      const root = doc.createElement('div');
      root.style.display = 'flex';
      root.style.flexDirection = 'column';
      root.style.gap = '8px';

      const topRow = doc.createElement('div');
      topRow.style.display = 'flex';
      topRow.style.alignItems = 'center';
      topRow.style.justifyContent = 'space-between';
      topRow.style.fontSize = '12px';

      const statusEl = doc.createElement('span');
      statusEl.style.fontWeight = '700';
      statusEl.textContent = optsRef.current.paused ? 'Paused' : '● Recording';

      const timerEl = doc.createElement('span');
      timerEl.style.fontFamily = 'monospace';
      timerEl.style.fontWeight = '700';
      timerEl.style.color = '#fecaca';
      timerEl.textContent = formatDuration(optsRef.current.elapsedSeconds);

      topRow.appendChild(statusEl);
      topRow.appendChild(timerEl);

      const targetEl = doc.createElement('div');
      targetEl.style.fontSize = '11px';
      targetEl.style.color = '#94a3b8';
      targetEl.style.whiteSpace = 'nowrap';
      targetEl.style.overflow = 'hidden';
      targetEl.style.textOverflow = 'ellipsis';
      targetEl.textContent = optsRef.current.sourceLabel || 'Active Capture';

      const btnRow = doc.createElement('div');
      btnRow.style.display = 'flex';
      btnRow.style.gap = '6px';

      const makeBtn = (label: string, bg: string) => {
        const b = doc.createElement('button');
        b.type = 'button';
        b.textContent = label;
        b.style.flex = '1';
        b.style.border = 'none';
        b.style.borderRadius = '6px';
        b.style.padding = '6px 8px';
        b.style.fontSize = '11px';
        b.style.fontWeight = '600';
        b.style.cursor = 'pointer';
        b.style.color = '#ffffff';
        b.style.background = bg;
        return b;
      };

      const pauseBtn = makeBtn(optsRef.current.paused ? 'Resume' : 'Pause', '#334155');
      pauseBtn.onclick = () => optsRef.current.onTogglePause();

      const stopBtn = makeBtn('Stop & Save MP4', '#dc2626');
      stopBtn.onclick = () => optsRef.current.onStopAndRestore();

      const restoreBtn = makeBtn('Restore Studio', '#1e293b');
      restoreBtn.onclick = () => optsRef.current.onRestoreStudio();

      btnRow.appendChild(pauseBtn);
      btnRow.appendChild(stopBtn);
      btnRow.appendChild(restoreBtn);

      root.appendChild(topRow);
      root.appendChild(targetEl);
      root.appendChild(btnRow);
      doc.body.appendChild(root);

      domRefs.current = { statusEl, timerEl, targetEl, pauseBtn };
      setIsPipOpen(true);

      pipWin.addEventListener('pagehide', () => {
        pipWinRef.current = null;
        domRefs.current = { statusEl: null, timerEl: null, targetEl: null, pauseBtn: null };
        setIsPipOpen(false);
      });

      return true;
    } catch {
      return false;
    }
  }, []);

  useEffect(() => {
    if (!opts.active) {
      if (pipWinRef.current) closePipTray();
      return;
    }
    const { statusEl, timerEl, targetEl, pauseBtn } = domRefs.current;
    if (statusEl) statusEl.textContent = opts.paused ? '❚❚ Paused' : '● Recording';
    if (timerEl) timerEl.textContent = formatDuration(opts.elapsedSeconds);
    if (targetEl) targetEl.textContent = opts.sourceLabel || 'Active Capture';
    if (pauseBtn) pauseBtn.textContent = opts.paused ? 'Resume' : 'Pause';
  }, [opts.active, opts.paused, opts.elapsedSeconds, opts.sourceLabel, closePipTray]);

  useEffect(() => {
    return () => {
      closePipTray();
    };
  }, [closePipTray]);

  return {
    isPipOpen,
    isPipSupported,
    openPipTray,
    closePipTray,
  };
}
