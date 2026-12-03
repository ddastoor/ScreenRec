import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { createRoot } from 'react-dom/client';
import { App } from '../src/App';
import { RecorderStudio } from '../src/components/RecorderStudio';
import {
  useDisplaySourceSession,
  type UseDisplaySourceSessionReturn,
} from '../src/hooks/useDisplaySourceSession';
import {
  useRecordingTrayPip,
  type UseRecordingTrayPipOptions,
  type UseRecordingTrayPipReturn,
} from '../src/hooks/useRecordingTrayPip';
import { probeLinuxEnvironment } from '../src/server/systemProbe';
import { DEFAULT_SHORTCUTS } from '../src/utils/shortcuts';
import type { RecordedClip, SystemInfo } from '../src/types';

class MockNode {
  nodeType: number;
  childNodes: MockNode[] = [];
  parentNode: MockNode | null = null;
  _text = '';
  listeners = new Map<string, Set<(...args: unknown[]) => void>>();
  ownerDocument: MockDocument | null = null;

  constructor(nodeType: number) {
    this.nodeType = nodeType;
  }

  get textContent(): string {
    if (this.nodeType === 3 || this.nodeType === 8) return this._text;
    return this.childNodes.map((c) => c.textContent).join('');
  }

  set textContent(v: string) {
    const str = v === null || v === undefined ? '' : String(v);
    if (this.nodeType === 3 || this.nodeType === 8) {
      this._text = str;
      return;
    }
    this.childNodes = [];
    if (str !== '') {
      const tn = new MockNode(3);
      tn._text = str;
      tn.parentNode = this;
      tn.ownerDocument = this.ownerDocument;
      this.childNodes.push(tn);
    }
  }

  get nodeValue(): string {
    return this._text;
  }

  set nodeValue(v: string) {
    this._text = v === null || v === undefined ? '' : String(v);
  }

  addEventListener(type: string, fn: (...args: unknown[]) => void): void {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set());
    this.listeners.get(type)!.add(fn);
  }

  removeEventListener(type: string, fn: (...args: unknown[]) => void): void {
    this.listeners.get(type)?.delete(fn);
  }

  dispatchEvent(ev: Record<string, unknown>): boolean {
    if (!ev.target) ev.target = this;
    ev.currentTarget = this;
    const type = String(ev.type || '');
    for (const fn of this.listeners.get(type) || []) {
      fn(ev);
    }
    if (type === 'click' && typeof (this as unknown as { onclick?: (e: unknown) => void }).onclick === 'function') {
      (this as unknown as { onclick: (e: unknown) => void }).onclick(ev);
    }
    if (ev.bubbles && !ev._stopped) {
      if (this.parentNode) {
        this.parentNode.dispatchEvent(ev);
      } else if (this.ownerDocument && (this as unknown) !== this.ownerDocument) {
        this.ownerDocument.dispatchEvent(ev);
      }
    }
    return true;
  }

  appendChild(child: MockNode): MockNode {
    if (child.parentNode) child.parentNode.removeChild(child);
    child.parentNode = this;
    this.childNodes.push(child);
    return child;
  }

  insertBefore(child: MockNode, ref: MockNode | null): MockNode {
    if (!ref) return this.appendChild(child);
    if (child.parentNode) child.parentNode.removeChild(child);
    const idx = this.childNodes.indexOf(ref);
    child.parentNode = this;
    if (idx === -1) this.childNodes.push(child);
    else this.childNodes.splice(idx, 0, child);
    return child;
  }

  removeChild(child: MockNode): MockNode {
    const idx = this.childNodes.indexOf(child);
    if (idx !== -1) this.childNodes.splice(idx, 1);
    child.parentNode = null;
    return child;
  }

  get firstChild(): MockNode | null {
    return this.childNodes[0] || null;
  }

  get nextSibling(): MockNode | null {
    if (!this.parentNode) return null;
    const i = this.parentNode.childNodes.indexOf(this);
    return i >= 0 ? this.parentNode.childNodes[i + 1] || null : null;
  }

  contains(other: MockNode | null): boolean {
    if (!other) return false;
    if (other === this) return true;
    return this.childNodes.some((c) => c.contains(other));
  }
}

class MockElement extends MockNode {
  tagName: string;
  nodeName: string;
  namespaceURI = 'http://www.w3.org/1999/xhtml';
  attrs = new Map<string, string>();
  style: Record<string, string> = {};
  className = '';
  type = '';
  disabled = false;
  checked = false;
  value = '';
  srcObject: unknown = null;
  onclick: ((ev: unknown) => void) | null = null;
  focused = false;

  constructor(tag: string, doc: MockDocument) {
    super(1);
    this.tagName = tag.toUpperCase();
    this.nodeName = this.tagName;
    this.ownerDocument = doc;
  }

  setAttribute(k: string, v: string): void {
    const str = String(v);
    this.attrs.set(k, str);
    if (k === 'class') this.className = str;
    if (k === 'disabled') this.disabled = true;
  }

  getAttribute(k: string): string | null {
    if (k === 'class') return this.className || this.attrs.get('class') || null;
    return this.attrs.get(k) ?? null;
  }

  removeAttribute(k: string): void {
    this.attrs.delete(k);
    if (k === 'disabled') this.disabled = false;
  }

  focus(): void {
    this.focused = true;
    if (this.ownerDocument) {
      this.ownerDocument.activeElement = this;
    }
  }

  play(): Promise<void> {
    return Promise.resolve();
  }

  getBoundingClientRect(): { left: number; top: number; width: number; height: number; right: number; bottom: number } {
    return { left: 0, top: 0, width: 640, height: 360, right: 640, bottom: 360 };
  }
}

class MockDocument extends MockNode {
  documentElement: MockElement;
  body: MockElement;
  activeElement: MockElement;
  defaultView: unknown = null;
  title = '';

  constructor() {
    super(9);
    this.documentElement = new MockElement('html', this);
    this.body = new MockElement('body', this);
    this.activeElement = this.body;
    this.appendChild(this.documentElement);
    this.documentElement.appendChild(this.body);
  }

  createElement(tag: string): MockElement {
    return new MockElement(tag, this);
  }

  createElementNS(_ns: string, tag: string): MockElement {
    return new MockElement(tag, this);
  }

  createTextNode(text: string): MockNode {
    const n = new MockNode(3);
    n._text = text;
    n.ownerDocument = this;
    return n;
  }

  createComment(text: string): MockNode {
    const n = new MockNode(8);
    n._text = text;
    n.ownerDocument = this;
    return n;
  }
}

class MockHTMLIFrameElement {}

class MockTrack {
  kind: 'video' | 'audio';
  label: string;
  readyState: 'live' | 'ended' = 'live';
  stopCalls = 0;
  onended: (() => void) | null = null;
  private width: number;
  private height: number;

  constructor(kind: 'video' | 'audio', label: string, width = 1920, height = 1080) {
    this.kind = kind;
    this.label = label;
    this.width = width;
    this.height = height;
  }

  getSettings(): { width?: number; height?: number } {
    return this.kind === 'video' ? { width: this.width, height: this.height } : {};
  }

  applyConstraints(): Promise<void> {
    return Promise.resolve();
  }

  stop(): void {
    this.stopCalls += 1;
    this.readyState = 'ended';
  }

  triggerEnded(): void {
    this.readyState = 'ended';
    this.onended?.();
  }
}

class MockMediaStream {
  private tracks: MockTrack[];

  constructor(tracks: MockTrack[]) {
    this.tracks = tracks;
  }

  getTracks(): MockTrack[] {
    return [...this.tracks];
  }

  getVideoTracks(): MockTrack[] {
    return this.tracks.filter((t) => t.kind === 'video');
  }

  getAudioTracks(): MockTrack[] {
    return this.tracks.filter((t) => t.kind === 'audio');
  }
}

interface EnvOptions {
  getDisplayMediaImpl?: (constraints: unknown) => Promise<MockMediaStream>;
  fetchImpl?: (input: unknown, init?: unknown) => Promise<Response>;
  pipSupported?: boolean;
  setCapturePrefsSpy?: (prefs: unknown) => Promise<void>;
}

function walkElements(node: MockNode, out: MockElement[]): void {
  if (node instanceof MockElement) out.push(node);
  for (const c of node.childNodes) {
    walkElements(c, out);
  }
}

function findByTestId(root: MockNode, id: string): MockElement | null {
  const all: MockElement[] = [];
  walkElements(root, all);
  return all.find((el) => el.getAttribute('data-testid') === id) || null;
}

function findButtonByText(root: MockNode, textSubstr: string): MockElement | null {
  const all: MockElement[] = [];
  walkElements(root, all);
  return all.find((el) => el.tagName === 'BUTTON' && el.textContent.includes(textSubstr)) || null;
}

async function clickEl(el: MockElement): Promise<void> {
  await React.act(async () => {
    el.dispatchEvent({
      type: 'click',
      bubbles: true,
      cancelable: true,
      button: 0,
      preventDefault() {},
      stopPropagation() {},
    });
  });
}

async function withMockBrowserEnv<T>(
  opts: EnvOptions,
  fn: (ctx: {
    doc: MockDocument;
    rootEl: MockElement;
    recorderInstances: Array<{
      state: 'inactive' | 'recording' | 'paused';
      startCalls: number;
      pauseCalls: number;
      resumeCalls: number;
      stopCalls: number;
    }>;
    tickIntervals: (ms: number) => Promise<void>;
    pipWindows: Array<{
      doc: MockDocument;
      closed: boolean;
      focused: boolean;
      dispatchPageHide: () => Promise<void>;
    }>;
    revokedUrls: string[];
  }) => Promise<T>
): Promise<T> {
  const g = globalThis as Record<string, unknown>;
  const savedKeys = [
    'IS_REACT_ACT_ENVIRONMENT',
    'document',
    'window',
    'navigator',
    'HTMLElement',
    'HTMLIFrameElement',
    'Element',
    'Node',
    'MediaStream',
    'MediaRecorder',
    'fetch',
  ] as const;
  const prevDescriptors = new Map<string, PropertyDescriptor | undefined>();
  for (const k of savedKeys) {
    prevDescriptors.set(k, Object.getOwnPropertyDescriptor(g, k));
  }
  const prevCreateObjUrl = URL.createObjectURL;
  const prevRevokeObjUrl = URL.revokeObjectURL;

  const doc = new MockDocument();
  const rootEl = doc.createElement('div');
  doc.body.appendChild(rootEl);

  let nextTimerId = 1;
  const intervals = new Map<number, { fn: () => void; ms: number }>();
  const pipWindows: Array<{
    doc: MockDocument;
    closed: boolean;
    focused: boolean;
    dispatchPageHide: () => Promise<void>;
  }> = [];

  const win: Record<string, unknown> = {
    document: doc,
    HTMLIFrameElement: MockHTMLIFrameElement,
    localStorage: {
      getItem: () => null,
      setItem: () => undefined,
    },
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    setInterval: (cb: () => void, ms: number) => {
      const id = nextTimerId++;
      intervals.set(id, { fn: cb, ms });
      return id;
    },
    clearInterval: (id: number) => {
      intervals.delete(id);
    },
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
  };

  if (opts.setCapturePrefsSpy) {
    win.screenRecDesktop = {
      isDesktopApp: false,
      setCapturePrefs: opts.setCapturePrefsSpy,
    };
  }

  if (opts.pipSupported) {
    win.documentPictureInPicture = {
      requestWindow: async () => {
        const pipDoc = new MockDocument();
        const listeners = new Map<string, Set<() => void>>();
        const pipWinState = {
          doc: pipDoc,
          closed: false,
          focused: false,
          dispatchPageHide: async () => {
            await React.act(async () => {
              for (const cb of listeners.get('pagehide') || []) cb();
            });
          },
        };
        pipWindows.push(pipWinState);
        return {
          document: pipDoc,
          get closed() {
            return pipWinState.closed;
          },
          focus: () => {
            pipWinState.focused = true;
          },
          close: () => {
            pipWinState.closed = true;
          },
          addEventListener: (ev: string, cb: () => void) => {
            if (!listeners.has(ev)) listeners.set(ev, new Set());
            listeners.get(ev)!.add(cb);
          },
        };
      },
    };
  }

  doc.defaultView = win;

  const recorderInstances: Array<{
    state: 'inactive' | 'recording' | 'paused';
    startCalls: number;
    pauseCalls: number;
    resumeCalls: number;
    stopCalls: number;
  }> = [];

  class MockMediaRecorder {
    static isTypeSupported(mime: string): boolean {
      return mime === 'video/webm;codecs=vp9,opus' || mime === 'video/webm';
    }
    state: 'inactive' | 'recording' | 'paused' = 'inactive';
    mimeType = 'video/webm';
    ondataavailable: ((e: { data: Blob }) => void) | null = null;
    onstop: (() => void) | null = null;
    startCalls = 0;
    pauseCalls = 0;
    resumeCalls = 0;
    stopCalls = 0;

    constructor(_stream: unknown, optsArg?: { mimeType?: string }) {
      if (optsArg?.mimeType) this.mimeType = optsArg.mimeType;
      recorderInstances.push(this);
    }

    start(): void {
      this.state = 'recording';
      this.startCalls += 1;
    }

    pause(): void {
      this.state = 'paused';
      this.pauseCalls += 1;
    }

    resume(): void {
      this.state = 'recording';
      this.resumeCalls += 1;
    }

    stop(): void {
      if (this.state === 'inactive') return;
      this.state = 'inactive';
      this.stopCalls += 1;
      const chunk = new Blob([new Uint8Array([0x1a, 0x45, 0xdf, 0xa3])], { type: this.mimeType });
      this.ondataavailable?.({ data: chunk });
      this.onstop?.();
    }
  }

  const revokedUrls: string[] = [];
  let blobSeq = 1;
  URL.createObjectURL = () => `blob:mock-mp4-${blobSeq++}`;
  URL.revokeObjectURL = (url: string) => {
    revokedUrls.push(url);
  };

  const setGlobalProp = (key: string, val: unknown) => {
    Object.defineProperty(g, key, {
      value: val,
      configurable: true,
      writable: true,
      enumerable: true,
    });
  };

  setGlobalProp('IS_REACT_ACT_ENVIRONMENT', true);
  setGlobalProp('document', doc);
  setGlobalProp('window', win);
  setGlobalProp('navigator', {
    userAgent: 'node-test',
    mediaDevices: {
      getDisplayMedia: opts.getDisplayMediaImpl,
      enumerateDevices: async () => [],
    },
  });
  setGlobalProp('HTMLElement', MockElement);
  setGlobalProp('HTMLIFrameElement', MockHTMLIFrameElement);
  setGlobalProp('Element', MockElement);
  setGlobalProp('Node', MockNode);
  setGlobalProp('MediaStream', MockMediaStream);
  setGlobalProp('MediaRecorder', MockMediaRecorder);
  if (opts.fetchImpl) {
    setGlobalProp('fetch', opts.fetchImpl);
  }

  const tickIntervals = async (ms: number) => {
    await React.act(async () => {
      for (const entry of Array.from(intervals.values())) {
        if (entry.ms === ms) entry.fn();
      }
    });
  };

  try {
    return await fn({
      doc,
      rootEl,
      recorderInstances,
      tickIntervals,
      pipWindows,
      revokedUrls,
    });
  } finally {
    intervals.clear();
    URL.createObjectURL = prevCreateObjUrl;
    URL.revokeObjectURL = prevRevokeObjUrl;
    for (const [k, desc] of prevDescriptors.entries()) {
      if (desc) {
        Object.defineProperty(g, k, desc);
      } else {
        delete g[k];
      }
    }
  }
}

test('useDisplaySourceSession acquires upfront, stops superseded tracks on switch/race/ended/unmount, and hands off without stopping', async () => {
  const createdTracks: MockTrack[] = [];
  const requestedConstraints: unknown[] = [];
  const prefsCalls: unknown[] = [];
  let pendingResolvers: Array<(s: MockMediaStream) => void> = [];
  let rejectNext = false;

  await withMockBrowserEnv(
    {
      setCapturePrefsSpy: async (p) => {
        prefsCalls.push(p);
      },
      getDisplayMediaImpl: (constraints) => {
        requestedConstraints.push(constraints);
        if (rejectNext) {
          rejectNext = false;
          return Promise.reject(new Error('Permission denied by user'));
        }
        return new Promise<MockMediaStream>((resolve) => {
          pendingResolvers.push(resolve);
        });
      },
    },
    async ({ rootEl }) => {
      let latestHook: UseDisplaySourceSessionReturn | null = null;
      function Harness() {
        latestHook = useDisplaySourceSession();
        return React.createElement('div');
      }

      const root = createRoot(rootEl as unknown as Element);
      await React.act(async () => {
        root.render(React.createElement(Harness));
      });

      assert.equal(latestHook!.preparedSourceType, null);
      assert.equal(latestHook!.hasLivePreparedStream, false);

      // 1. Acquire monitor upfront
      let p1: ReturnType<UseDisplaySourceSessionReturn['acquireSource']>;
      await React.act(async () => {
        p1 = latestHook!.acquireSource({
          sourceType: 'monitor',
          systemAudio: true,
          micAudio: false,
          includeCursor: true,
        });
      });
      assert.equal(latestHook!.isRequestingSource, true);
      const tMon = new MockTrack('video', 'DP-1', 1920, 1080);
      createdTracks.push(tMon);
      await React.act(async () => {
        pendingResolvers.shift()!(new MockMediaStream([tMon]));
        const r1 = await p1!;
        assert.equal(r1.ok, true);
      });
      assert.equal(latestHook!.preparedSourceType, 'monitor');
      assert.equal(latestHook!.preparedSourceLabel, 'DP-1 (1920×1080)');
      assert.equal(latestHook!.hasLivePreparedStream, true);
      assert.equal(prefsCalls.length, 1);

      // 2. Switch to window -> stops old monitor track immediately
      let p2: ReturnType<UseDisplaySourceSessionReturn['acquireSource']>;
      await React.act(async () => {
        p2 = latestHook!.acquireSource({
          sourceType: 'window',
          systemAudio: false,
          micAudio: false,
          includeCursor: false,
        });
      });
      assert.equal(tMon.stopCalls, 1, 'Old monitor track must be stopped on target switch');
      const tWin = new MockTrack('video', 'Firefox', 1280, 720);
      createdTracks.push(tWin);
      await React.act(async () => {
        pendingResolvers.shift()!(new MockMediaStream([tWin]));
        const r2 = await p2!;
        assert.equal(r2.ok, true);
      });
      assert.equal(latestHook!.preparedSourceType, 'window');
      assert.equal(latestHook!.hasLivePreparedStream, true);

      // 3. Mismatched consume returns null without killing current window stream
      assert.equal(latestHook!.consumePreparedStream('monitor'), null);
      assert.equal(tWin.stopCalls, 0);

      // 4. Race superseding: slow request 1 resolves AFTER request 2 starts -> superseded tracks stopped
      let slowPromise: ReturnType<UseDisplaySourceSessionReturn['acquireSource']>;
      let fastPromise: ReturnType<UseDisplaySourceSessionReturn['acquireSource']>;
      await React.act(async () => {
        slowPromise = latestHook!.acquireSource({
          sourceType: 'browser',
          systemAudio: true,
          micAudio: false,
          includeCursor: true,
        });
        fastPromise = latestHook!.acquireSource({
          sourceType: 'region',
          systemAudio: true,
          micAudio: false,
          includeCursor: true,
        });
      });
      assert.equal(tWin.stopCalls, 1);
      const tSlow = new MockTrack('video', 'Slow Tab', 800, 600);
      const tFast = new MockTrack('video', 'HDMI-1', 2560, 1440);
      await React.act(async () => {
        pendingResolvers.shift()!(new MockMediaStream([tSlow]));
        pendingResolvers.shift()!(new MockMediaStream([tFast]));
        const [rSlow, rFast] = await Promise.all([slowPromise!, fastPromise!]);
        assert.equal(rSlow.ok, false);
        assert.equal(rFast.ok, true);
      });
      assert.equal(tSlow.stopCalls, 1, 'Superseded race stream must be stopped immediately');
      assert.equal(tFast.stopCalls, 0);
      assert.equal(latestHook!.preparedSourceType, 'region');

      // 5. Browser native Stop Sharing (track.onended) clears prepared state & triggers callback
      let endedCallbackFired = false;
      let pEnd: ReturnType<UseDisplaySourceSessionReturn['acquireSource']>;
      await React.act(async () => {
        pEnd = latestHook!.acquireSource({
          sourceType: 'monitor',
          systemAudio: true,
          micAudio: false,
          includeCursor: true,
          onTrackEndedUnexpectedly: () => {
            endedCallbackFired = true;
          },
        });
      });
      assert.equal(tFast.stopCalls, 1);
      const tEnded = new MockTrack('video', 'Screen 2', 1280, 720);
      await React.act(async () => {
        pendingResolvers.shift()!(new MockMediaStream([tEnded]));
        await pEnd!;
      });
      await React.act(async () => {
        tEnded.triggerEnded();
      });
      assert.equal(endedCallbackFired, true);
      assert.equal(latestHook!.hasLivePreparedStream, false);
      assert.equal(latestHook!.preparedSourceType, null);

      // 6. User cancel / permission error resets requesting flag
      rejectNext = true;
      await React.act(async () => {
        const rErr = await latestHook!.acquireSource({
          sourceType: 'monitor',
          systemAudio: true,
          micAudio: false,
          includeCursor: true,
        });
        assert.equal(rErr.ok, false);
      });
      assert.equal(latestHook!.isRequestingSource, false);

      // 7. Successful consume hands over ownership WITHOUT stopping track, and unmount leaves it running
      let pOwn: ReturnType<UseDisplaySourceSessionReturn['acquireSource']>;
      await React.act(async () => {
        pOwn = latestHook!.acquireSource({
          sourceType: 'window',
          systemAudio: false,
          micAudio: false,
          includeCursor: true,
        });
      });
      const tOwned = new MockTrack('video', 'Terminal', 1000, 700);
      await React.act(async () => {
        pendingResolvers.shift()!(new MockMediaStream([tOwned]));
        await pOwn!;
      });
      let handedStream: MediaStream | null = null;
      await React.act(async () => {
        handedStream = latestHook!.consumePreparedStream('window');
      });
      assert.ok(handedStream !== null);
      assert.equal(tOwned.stopCalls, 0, 'consumePreparedStream must NOT stop the track');
      assert.equal(latestHook!.hasLivePreparedStream, false);

      // 8. Unmount cleans up an unconsumed prepared stream
      let pUnmount: ReturnType<UseDisplaySourceSessionReturn['acquireSource']>;
      await React.act(async () => {
        pUnmount = latestHook!.acquireSource({
          sourceType: 'monitor',
          systemAudio: false,
          micAudio: false,
          includeCursor: true,
        });
      });
      const tLingering = new MockTrack('video', 'Lingering', 1280, 720);
      await React.act(async () => {
        pendingResolvers.shift()!(new MockMediaStream([tLingering]));
        await pUnmount!;
      });
      await React.act(async () => {
        root.unmount();
      });
      assert.equal(tLingering.stopCalls, 1, 'Unmount must stop lingering prepared stream tracks');
      assert.ok(requestedConstraints.length >= 7);
    }
  );
});

test('useRecordingTrayPip manages Document Picture-in-Picture mini-tray controls and lifecycle', async () => {
  await withMockBrowserEnv({ pipSupported: false }, async ({ rootEl }) => {
    let pip: UseRecordingTrayPipReturn | null = null;
    function Harness() {
      pip = useRecordingTrayPip({
        active: false,
        paused: false,
        elapsedSeconds: 0,
        sourceLabel: 'Entire Screen',
        onTogglePause: () => undefined,
        onStopAndRestore: () => undefined,
        onRestoreStudio: () => undefined,
      });
      return React.createElement('div');
    }
    const root = createRoot(rootEl as unknown as Element);
    await React.act(async () => {
      root.render(React.createElement(Harness));
    });
    assert.equal(pip!.isPipSupported, false);
    assert.equal(await pip!.openPipTray(), false);
    await React.act(async () => {
      root.unmount();
    });
  });

  await withMockBrowserEnv({ pipSupported: true }, async ({ rootEl, pipWindows }) => {
    let pip: UseRecordingTrayPipReturn | null = null;
    let pauseCount = 0;
    let stopCount = 0;
    let restoreCount = 0;

    function Harness(props: UseRecordingTrayPipOptions) {
      pip = useRecordingTrayPip(props);
      return React.createElement('div');
    }

    const root = createRoot(rootEl as unknown as Element);
    await React.act(async () => {
      root.render(
        React.createElement(Harness, {
          active: true,
          paused: false,
          elapsedSeconds: 5,
          sourceLabel: 'Firefox (1280×720)',
          onTogglePause: () => {
            pauseCount += 1;
          },
          onStopAndRestore: () => {
            stopCount += 1;
          },
          onRestoreStudio: () => {
            restoreCount += 1;
          },
        })
      );
    });
    assert.equal(pip!.isPipSupported, true);

    await React.act(async () => {
      const opened = await pip!.openPipTray();
      assert.equal(opened, true);
    });
    assert.equal(pip!.isPipOpen, true);
    assert.equal(pipWindows.length, 1);

    const pipDoc = pipWindows[0]!.doc;
    assert.match(pipDoc.body.textContent, /Recording/);
    assert.match(pipDoc.body.textContent, /00:05/);
    assert.match(pipDoc.body.textContent, /Firefox \(1280×720\)/);

    const pauseBtn = findButtonByText(pipDoc.body, 'Pause')!;
    const stopBtn = findButtonByText(pipDoc.body, 'Stop & Save MP4')!;
    const restoreBtn = findButtonByText(pipDoc.body, 'Restore Studio')!;
    await clickEl(pauseBtn);
    await clickEl(stopBtn);
    await clickEl(restoreBtn);
    assert.equal(pauseCount, 1);
    assert.equal(stopCount, 1);
    assert.equal(restoreCount, 1);

    await React.act(async () => {
      root.render(
        React.createElement(Harness, {
          active: true,
          paused: true,
          elapsedSeconds: 12,
          sourceLabel: 'Firefox (1280×720)',
          onTogglePause: () => undefined,
          onStopAndRestore: () => undefined,
          onRestoreStudio: () => undefined,
        })
      );
    });
    assert.match(pipDoc.body.textContent, /Paused/);
    assert.match(pipDoc.body.textContent, /00:12/);
    assert.equal(pauseBtn.textContent, 'Resume');

    // Re-opening focuses existing open PiP window
    await React.act(async () => {
      await pip!.openPipTray();
    });
    assert.equal(pipWindows[0]!.focused, true);

    // Deactivating closes PiP window
    await React.act(async () => {
      root.render(
        React.createElement(Harness, {
          active: false,
          paused: false,
          elapsedSeconds: 12,
          sourceLabel: 'Firefox (1280×720)',
          onTogglePause: () => undefined,
          onStopAndRestore: () => undefined,
          onRestoreStudio: () => undefined,
        })
      );
    });
    assert.equal(pipWindows[0]!.closed, true);
    assert.equal(pip!.isPipOpen, false);

    await React.act(async () => {
      root.unmount();
    });
  });
});

test('RecorderStudio interactive Card-1 upfront source selection, zero second prompt, minimize to tray, Pause/Restore, and Stop & Save MP4', async () => {
  const getDisplayCalls: Array<{ surface: string; stream: MockMediaStream; tracks: MockTrack[] }> = [];
  const convertUrls: string[] = [];
  const savedClips: RecordedClip[] = [];
  let nextSourceName = 'Screen 1';

  const systemInfo: SystemInfo = probeLinuxEnvironment({
    xdgSessionType: 'wayland',
    waylandDisplay: 'wayland-0',
    display: ':0',
    xdgCurrentDesktop: 'GNOME',
  });

  await withMockBrowserEnv(
    {
      getDisplayMediaImpl: async (constraints) => {
        const video = (constraints as { video?: { displaySurface?: string } }).video;
        const surface = video?.displaySurface || 'unknown';
        const vTrack = new MockTrack('video', nextSourceName, 1920, 1080);
        const stream = new MockMediaStream([vTrack]);
        getDisplayCalls.push({ surface, stream, tracks: [vTrack] });
        return stream;
      },
      fetchImpl: async (url) => {
        convertUrls.push(String(url));
        return {
          ok: true,
          status: 200,
          arrayBuffer: async () => new Uint8Array([0, 0, 0, 20, 0x66, 0x74, 0x79, 0x70]).buffer,
          json: async () => ({}),
        } as unknown as Response;
      },
    },
    async ({ rootEl, recorderInstances }) => {
      const root = createRoot(rootEl as unknown as Element);
      await React.act(async () => {
        root.render(
          React.createElement(RecorderStudio, {
            systemInfo,
            systemLoading: false,
            simulationMode: 'auto',
            shortcuts: DEFAULT_SHORTCUTS,
            onChangeSimulationMode: () => undefined,
            onClipSaved: (clip) => {
              savedClips.push(clip);
            },
          })
        );
      });

      assert.equal(getDisplayCalls.length, 0);
      assert.equal(findByTestId(rootEl, 'source-ready-banner'), null);

      // 1. Click Entire Screen in Card 1 -> upfront getDisplayMedia once
      nextSourceName = 'HDMI-1';
      await clickEl(findByTestId(rootEl, 'source-monitor-btn')!);
      assert.equal(getDisplayCalls.length, 1);
      assert.equal(getDisplayCalls[0]!.surface, 'monitor');
      assert.ok(findByTestId(rootEl, 'source-ready-banner'));
      assert.match(findByTestId(rootEl, 'prepared-source-label')!.textContent, /HDMI-1 \(1920×1080\)/);
      assert.ok(findByTestId(rootEl, 'change-source-btn'));

      // Re-clicking already-ready Entire Screen does NOT trigger a second picker
      await clickEl(findByTestId(rootEl, 'source-monitor-btn')!);
      assert.equal(getDisplayCalls.length, 1);

      // 2. Click Window in Card 1 -> stops HDMI-1 track and prompts for window upfront
      nextSourceName = 'Terminal';
      await clickEl(findByTestId(rootEl, 'source-window-btn')!);
      assert.equal(getDisplayCalls.length, 2);
      assert.equal(getDisplayCalls[0]!.tracks[0]!.stopCalls, 1);
      assert.equal(getDisplayCalls[1]!.surface, 'window');
      assert.match(findByTestId(rootEl, 'prepared-source-label')!.textContent, /Terminal \(1920×1080\)/);

      // 3. Click Change Source -> stops Terminal track and prompts again
      nextSourceName = 'VS Code';
      await clickEl(findByTestId(rootEl, 'change-source-btn')!);
      assert.equal(getDisplayCalls.length, 3);
      assert.equal(getDisplayCalls[1]!.tracks[0]!.stopCalls, 1);
      assert.match(findByTestId(rootEl, 'prepared-source-label')!.textContent, /VS Code \(1920×1080\)/);

      // 4. Click Start Recording -> ZERO duplicate getDisplayMedia prompt; minimizes to tray bar!
      await clickEl(findByTestId(rootEl, 'start-recording-btn')!);
      assert.equal(getDisplayCalls.length, 3, 'Start Recording must NOT prompt getDisplayMedia a second time');
      assert.equal(recorderInstances.length, 1);
      assert.equal(recorderInstances[0]!.startCalls, 1);

      const trayBar = findByTestId(rootEl, 'recording-tray-bar');
      const notice = findByTestId(rootEl, 'minimized-studio-notice');
      assert.ok(trayBar, 'Floating tray bar must be visible when minimized during recording');
      assert.ok(notice, 'Minimized studio notice must appear');
      assert.match(findByTestId(rootEl, 'tray-target-label')!.textContent, /VS Code/);

      // 5. Pause & Resume via tray bar
      const trayPause = findByTestId(rootEl, 'tray-pause-btn')!;
      assert.equal(trayPause.textContent, 'Pause');
      await clickEl(trayPause);
      assert.equal(recorderInstances[0]!.pauseCalls, 1);
      assert.equal(trayPause.textContent, 'Resume');
      await clickEl(trayPause);
      assert.equal(recorderInstances[0]!.resumeCalls, 1);
      assert.equal(trayPause.textContent, 'Pause');

      // 6. Restore Studio -> un-minimizes while recording stays active, then Stop & Save MP4 in-app
      await clickEl(findByTestId(rootEl, 'tray-restore-btn')!);
      assert.equal(findByTestId(rootEl, 'recording-tray-bar'), null);
      assert.equal(findByTestId(rootEl, 'minimized-studio-notice'), null);
      assert.equal(recorderInstances[0]!.stopCalls, 0);

      const inAppStop = findButtonByText(rootEl, 'Stop & Save MP4')!;
      assert.ok(inAppStop);
      await clickEl(inAppStop);
      assert.equal(recorderInstances[0]!.stopCalls, 1);
      assert.equal(convertUrls.length, 1);
      assert.equal(convertUrls[0], '/api/convert-mp4');
      assert.equal(savedClips.length, 1);
      assert.equal(savedClips[0]!.sourceType, 'window');
      assert.ok(findByTestId(rootEl, 'mp4-preview-video'));
      assert.ok(findByTestId(rootEl, 'save-mp4-btn'));

      // 7. Prepare Another Recording -> Select Area upfront + validation preserves stream + Tray Stop directly
      await clickEl(findButtonByText(rootEl, 'Prepare Another Recording')!);
      nextSourceName = 'Built-in Screen';
      await clickEl(findByTestId(rootEl, 'source-region-btn')!);
      assert.equal(getDisplayCalls.length, 4);
      assert.equal(getDisplayCalls[3]!.surface, 'monitor');
      assert.ok(findByTestId(rootEl, 'region-selector-stage'));

      // Start Recording without region selected shows error & preserves prepared stream
      await clickEl(findByTestId(rootEl, 'start-recording-btn')!);
      assert.equal(getDisplayCalls.length, 4);
      assert.ok(findByTestId(rootEl, 'source-ready-banner'), 'Prepared stream must remain ready after area guard');

      // Pick Center 75% preset, then Start Recording -> zero second prompt -> stop directly from tray-stop-btn
      await clickEl(findByTestId(rootEl, 'region-preset-center-btn')!);
      await clickEl(findByTestId(rootEl, 'start-recording-btn')!);
      assert.equal(getDisplayCalls.length, 4, 'Select Area Start Recording must reuse upfront stream');
      assert.equal(recorderInstances.length, 2);
      assert.ok(findByTestId(rootEl, 'recording-tray-bar'));

      await clickEl(findByTestId(rootEl, 'tray-stop-btn')!);
      assert.equal(recorderInstances[1]!.stopCalls, 1);
      assert.equal(findByTestId(rootEl, 'recording-tray-bar'), null);
      assert.equal(convertUrls.length, 2);
      assert.match(convertUrls[1]!, /^\/api\/convert-mp4\?cropX=.*cropW=.*cropH=/);
      assert.equal(savedClips.length, 2);
      assert.equal(savedClips[1]!.sourceType, 'region');

      await React.act(async () => {
        root.unmount();
      });
    }
  );
});

test('RecorderStudio 3s Countdown, direct Start fallback, error alert on cancel, and App global banner restore', async () => {
  let getDisplayCount = 0;
  let shouldReject = false;

  const x11Info: SystemInfo = probeLinuxEnvironment({
    xdgSessionType: 'x11',
    display: ':0',
    xdgCurrentDesktop: 'XFCE',
  });

  await withMockBrowserEnv(
    {
      getDisplayMediaImpl: async () => {
        getDisplayCount += 1;
        if (shouldReject) {
          shouldReject = false;
          throw new Error('Permission denied');
        }
        return new MockMediaStream([new MockTrack('video', 'eDP-1', 1280, 720)]);
      },
      fetchImpl: async (url) => {
        const u = String(url);
        if (u.startsWith('/api/system-info')) {
          return {
            ok: true,
            status: 200,
            json: async () => x11Info,
          } as unknown as Response;
        }
        return {
          ok: true,
          status: 200,
          arrayBuffer: async () => new Uint8Array([0, 0, 0, 20, 0x66, 0x74, 0x79, 0x70]).buffer,
          json: async () => ({}),
        } as unknown as Response;
      },
    },
    async ({ rootEl, tickIntervals }) => {
      // A. Studio 3s Countdown + cancel error + fallback
      const root = createRoot(rootEl as unknown as Element);
      await React.act(async () => {
        root.render(
          React.createElement(RecorderStudio, {
            systemInfo: x11Info,
            systemLoading: false,
            simulationMode: 'auto',
            shortcuts: DEFAULT_SHORTCUTS,
            onChangeSimulationMode: () => undefined,
            onClipSaved: () => undefined,
          })
        );
      });

      // Rejected Card 1 click shows alert and resets busy state
      shouldReject = true;
      await clickEl(findByTestId(rootEl, 'source-browser-btn')!);
      assert.equal(getDisplayCount, 1);
      assert.equal(findByTestId(rootEl, 'source-ready-banner'), null);

      // Acquire upfront + enable 3s countdown -> Start Recording does not re-prompt and minimizes only after countdown finishes
      await clickEl(findByTestId(rootEl, 'source-browser-btn')!);
      assert.equal(getDisplayCount, 2);
      await clickEl(findByTestId(rootEl, 'countdown-3s-btn')!);
      await clickEl(findByTestId(rootEl, 'start-recording-btn')!);
      assert.equal(getDisplayCount, 2, '3s Countdown must reuse prepared stream with zero second prompt');
      assert.ok(findByTestId(rootEl, 'countdown-overlay'));
      assert.equal(findByTestId(rootEl, 'recording-tray-bar'), null);

      await tickIntervals(1000);
      await tickIntervals(1000);
      await tickIntervals(1000);
      assert.equal(findByTestId(rootEl, 'countdown-overlay'), null);
      assert.ok(findByTestId(rootEl, 'recording-tray-bar'), 'Studio must minimize to tray once countdown reaches 0');
      assert.match(findByTestId(rootEl, 'tray-target-label')!.textContent, /eDP-1/);

      await clickEl(findByTestId(rootEl, 'tray-stop-btn')!);
      await clickEl(findButtonByText(rootEl, 'Prepare Another Recording')!);
      await clickEl(findByTestId(rootEl, 'countdown-0s-btn')!);

      // Direct Start Recording without prior Card 1 click falls back to 1 prompt
      await clickEl(findByTestId(rootEl, 'start-recording-btn')!);
      assert.equal(getDisplayCount, 3);
      assert.ok(findByTestId(rootEl, 'recording-tray-bar'));
      await clickEl(findByTestId(rootEl, 'tray-stop-btn')!);
      await React.act(async () => {
        root.unmount();
      });

      // B. App global-recording-banner Return to Recorder flow
      const appRoot = createRoot(rootEl as unknown as Element);
      await React.act(async () => {
        appRoot.render(React.createElement(App));
      });
      await clickEl(findByTestId(rootEl, 'source-monitor-btn')!);
      await clickEl(findByTestId(rootEl, 'start-recording-btn')!);
      assert.ok(findByTestId(rootEl, 'recording-tray-bar'));

      // Navigate away to Recordings tab -> global-recording-banner + global-banner-restore-btn appear
      const recordingsNavBtn = findButtonByText(rootEl, 'Recordings')!;
      assert.ok(recordingsNavBtn);
      await clickEl(recordingsNavBtn);
      assert.ok(findByTestId(rootEl, 'global-recording-banner'));
      const returnBtn = findByTestId(rootEl, 'global-banner-restore-btn')!;
      assert.ok(returnBtn);
      await clickEl(returnBtn);
      assert.equal(findByTestId(rootEl, 'global-recording-banner'), null);
      assert.ok(findByTestId(rootEl, 'recording-tray-bar'));

      await clickEl(findByTestId(rootEl, 'tray-stop-btn')!);
      await React.act(async () => {
        appRoot.unmount();
      });
    }
  );
});
