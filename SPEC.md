<!-- spec-baseline-commit: 98e1ca37c072b0f86f9e8ef710e39a2a78b592c8 -->
# ScreenRec — Exhaustive System Specification

- **Baseline Commit**: `98e1ca37c072b0f86f9e8ef710e39a2a78b592c8` (`main`)
- **Application Version**: `2.2.1` (`v2.2.1`)
- **Repository**: `https://github.com/ddastoor/ScreenRec`

## Table of Contents

1. [System Overview & Purpose](#1-system-overview--purpose)
2. [Tech Stack, Runtime & Dependencies](#2-tech-stack-runtime--dependencies)
3. [Repository Structure & Module Inventory](#3-repository-structure--module-inventory)
4. [System Architecture & Execution Lifecycle](#4-system-architecture--execution-lifecycle)
5. [Data Architecture, Schemas & State Management](#5-data-architecture-schemas--state-management)
6. [Interfaces, APIs, Routes, CLI & UI Surface](#6-interfaces-apis-routes-cli--ui-surface)
7. [Core Domain Logic, Algorithms & Workflows](#7-core-domain-logic-algorithms--workflows)
8. [Authentication, Authorization & Security Controls](#8-authentication-authorization--security-controls)
9. [External Integrations & Third-Party Services](#9-external-integrations--third-party-services)
10. [Configuration, Environment Variables & Feature Flags](#10-configuration-environment-variables--feature-flags)
11. [Error Handling, Resilience & Observability](#11-error-handling-resilience--observability)
12. [Build, Tooling, Testing & CI/CD Pipeline](#12-build-tooling-testing--cicd-pipeline)
13. [Known Constraints, Quirk Behaviors & Technical Debt](#13-known-constraints-quirk-behaviors--technical-debt)

---

## 1. System Overview & Purpose

ScreenRec is a dual-surface Linux screen recording and Debian packaging project targeting Debian-based desktop distributions (Debian 12 Bookworm, Debian 13 Trixie, Ubuntu 22.04 and 24.04+ LTS, Linux Mint 21/22 and LMDE 6, MX Linux 23, Pop!_OS, KDE neon, Zorin OS, Elementary OS, Devuan, and Kali). It solves two operational problems:

1. **Zero-Runtime-Wrapper Native Desktop Recording**: Provides a natively compiled C11 + GTK3 x86-64 ELF binary (`/usr/bin/screenrec`) packaged as a 1-click GUI-installable `.deb` (`screenrec_2.2.1_amd64.deb`) that automatically detects Wayland (`xdg-desktop-portal` + PipeWire via GStreamer + FFmpeg) versus X11 (`x11grab`) at GUI startup—including when launched from desktop application menus or root GUI package installers with stripped session environment variables—and supports capturing Entire Screen, Application Window, Browser Tab/Window, or Mouse-Selected Rectangular Area (`Select Area`) with System Audio, Microphone mixing, Mouse Cursor toggle, global shortcuts, and direct H.264/AAC `.mp4` export.
2. **Companion Browser Studio & Packaging Server**: Provides a Node.js/Express + React 19 web application (`server.ts` + `src/`) supporting browser `getDisplayMedia` recording (and a synthetic HTML5 Canvas + Web Audio test stream generator), interactive area crop selection, in-session clip management, server-side WebM-to-MP4 transcoding/cropping via FFmpeg (`POST /api/convert-mp4`), live Linux display/capability probing (`GET /api/system-info`), and on-demand `.deb` generation and download (`scripts/build-deb.mjs`, `GET /api/package/deb-info`, `GET /api/package/deb`).

### System Boundaries & Execution Model

- **Native Desktop App (`native/`)**: Standalone compiled C11 + GTK3 single-window GUI process spawning short-lived child processes (`gst-launch-1.0`, `ffmpeg`, `pacat`, `pactl`, `xwininfo`, `systemctl`, `loginctl`) and talking synchronously/asynchronously over local GIO D-Bus (`org.freedesktop.portal.ScreenCast`). Zero HTTP/Electron/WebView dependencies.
- **Web & Packaging Server (`server.ts`, `src/server/`)**: Single-process Express HTTP server (`0.0.0.0:3000` default) serving Vite dev middleware (`NODE_ENV !== 'production'`) or static `dist/` SPA assets (`NODE_ENV === 'production'`) alongside 5 `/api/*` endpoints.
- **Unimplemented Host Bridge Hook**: `src/types.ts` declares an optional `window.screenRecDesktop?: DesktopBridge` interface intended for a desktop shell wrapper, and `src/App.tsx` / `src/components/RecorderStudio.tsx` check for its presence (`getStartupDisplayInfo`, `setCapturePrefs`, `syncShortcuts`, `onShortcutTriggered`). No Electron main/preload runtime or `saveMp4WithDialog` UI call site exists in the repository; the native desktop deliverable is purely the C11 + GTK3 binary.

---

## 2. Tech Stack, Runtime & Dependencies

### Core Languages, Runtimes & Toolchains

| Component | Technology / Version | Role |
|---|---|---|
| Native Desktop Binary | C11 (`-std=c11 -O2 -Wall -Wextra -Wno-deprecated-declarations`), GTK+ 3.0, GDK 3, Cairo, GIO/GIO-Unix 2.0, libX11 | Compiled ELF 64-bit LSB PIE executable (`native/bin/screenrec`) |
| Compiler & Feature Macros | `gcc` (local `cc` 13.3.0; CI `ubuntu-22.04` for GLIBC `<= 2.34` ABI), `_DEFAULT_SOURCE`, `_POSIX_C_SOURCE 200809L` | Multi-distro POSIX/BSD compliance without `_GNU_SOURCE` |
| Backend Runtime | Node.js `v22` (CI `node-version: 22`, local `v22.23.5`, npm `10.9.9`) | Runs Express server, TypeScript (`tsx`), `.deb` packager, and `node:test` runner |
| Language & Build Tooling | TypeScript `^5.8.3` (resolved `5.9.3`), Vite `^6.3.5` (resolved `6.4.6`) | Strict TS typechecking (`tsc --noEmit`) and production SPA bundling |
| Styling | Tailwind CSS `^4.1.8` (resolved `4.3.5`), `@tailwindcss/vite` `^4.1.8` (resolved `4.3.5`) | Utility CSS and `@layer base` font variables (`Plus Jakarta Sans`, `JetBrains Mono`) |
| Native Packager | `dpkg-deb` (`1.22.6` local) via `scripts/build-deb.mjs` | Assembles `dist-deb/screenrec_<version>_amd64.deb` |

### NPM Production Dependencies (`package.json` & `package-lock.json`)

| Package | Manifest Constraint | Lockfile Resolved | Concrete Role in Codebase |
|---|---|---|---|
| `express` | `^4.21.2` | `4.22.3` | HTTP router, static asset host, `express.raw` media upload parser (`server.ts`, `src/server/createApp.ts`) |
| `lucide-react` | `^0.511.0` | `0.511.0` | Vector UI icons across `TopBar`, `RecorderStudio`, `RecordingsList`, `ShortcutsPanel`, and `DebianReleasePanel` |
| `react` | `^19.0.0` | `19.3.1` | Component rendering, hooks, and React 19 ref-as-prop handle (`src/App.tsx`, `src/components/*`) |
| `react-dom` | `^19.0.0` | `19.3.1` | DOM mount (`createRoot` in `src/main.tsx`) and SSR markup tests (`renderToStaticMarkup` in `tests/web-ui.test.ts`) |

### NPM Development & Build Dependencies (`package.json` & `package-lock.json`)

| Package | Manifest Constraint | Lockfile Resolved | Concrete Role in Codebase |
|---|---|---|---|
| `@tailwindcss/vite` | `^4.1.8` | `4.3.5` | Vite plugin integrating Tailwind CSS v4 (`vite.config.ts`) |
| `@types/express` | `^5.0.0` | `5.0.6` | Express TypeScript definitions for `createApp.ts` and `server.ts` |
| `@types/node` | `^22.15.0` | `22.20.7` | Node.js built-in module type definitions (`fs`, `child_process`, `os`, `http`, `node:test`) |
| `@types/react` | `^19.0.10` | `19.3.3` | React 19 TypeScript definitions |
| `@types/react-dom` | `^19.0.4` | `19.3.0` | ReactDOM client and `react-dom/server` type definitions |
| `@vitejs/plugin-react` | `^4.5.0` | `4.7.0` | JSX transform and React Fast Refresh plugin (`vite.config.ts`) |
| `tailwindcss` | `^4.1.8` | `4.3.5` | Core CSS utility compiler imported by `src/index.css` |
| `tsx` | `^4.19.4` | `4.23.15` | TypeScript execution runtime for `npm run dev` (`server.ts`) and `npm test` (`tsx --test`) |
| `typescript` | `^5.8.3` | `5.9.3` | Typechecker invoked by `npm run lint` (`tsc --noEmit`) |
| `vite` | `^6.3.5` | `6.4.6` | Dev middleware server (`server.ts`) and production bundler (`npm run build`) |

### Debian `.deb` Package & Native Host Runtime Dependencies (`scripts/build-deb.mjs`)

| Category | Packages / Binaries | Purpose |
|---|---|---|
| `DEBIAN/control` `Depends` (all 11) | `libc6`, `libgtk-3-bin`, `libx11-6`, `ffmpeg`, `x11-utils`, `pulseaudio-utils`, `gstreamer1.0-tools`, `gstreamer1.0-pipewire`, `gstreamer1.0-plugins-base`, `gstreamer1.0-plugins-good`, `xdg-desktop-portal` | Shared C/GTK/X11 libs (`libgtk-3-bin` avoids pre-`t64` vs `t64` library name splits), X11 window picker (`xwininfo`), Pulse/PipeWire CLI (`pactl`, `pacat`), GStreamer Wayland capture pipeline (`gst-launch-1.0`, `pipewiresrc`, `videorate`, `videoconvert`, `matroskamux`), and ScreenCast portal |
| `DEBIAN/control` `Recommends` (all 2) | `xdg-desktop-portal-gtk`, `pipewire` | Recommended GTK Wayland portal backend and PipeWire audio/video daemon |
| Build & Test Toolchain Binaries | `build-essential` (`gcc`, `make`, `strip`), `pkg-config`, `libgtk-3-dev`, `libx11-dev`, `xvfb`, `dpkg` (`dpkg-deb`), `file`, `binutils` (`ldd`, `objdump`), `ffmpeg`, `gstreamer1.0-tools` | Native C11 compilation, ELF/GLIBC verification, headless Xvfb GTK rendering, X11grab & Matroska pipeline testing |

---

## 3. Repository Structure & Module Inventory

### Non-Ignored Repository Tree (47 Tracked Files)

```text
ScreenRec/
├── .env.example
├── .github/
│   └── workflows/
│       ├── ci.yml
│       └── release.yml
├── .gitignore
├── GEMINI.md
├── README.md
├── index.html
├── metadata.json
├── native/
│   ├── Makefile
│   ├── bin/
│   │   └── screenrec
│   ├── src/
│   │   ├── core.c
│   │   ├── core.h
│   │   ├── main.c
│   │   ├── wayland_portal.c
│   │   └── wayland_portal.h
│   └── tests/
│       └── test_native_core.c
├── package-lock.json
├── package.json
├── public/
│   └── assets/
│       └── aistudio/
│           └── image_5c8e4152.png
├── scripts/
│   └── build-deb.mjs
├── server.ts
├── src/
│   ├── App.tsx
│   ├── components/
│   │   ├── DebianReleasePanel.tsx
│   │   ├── RecorderStudio.tsx
│   │   ├── RecordingsList.tsx
│   │   ├── ShortcutsPanel.tsx
│   │   └── TopBar.tsx
│   ├── index.css
│   ├── main.tsx
│   ├── server/
│   │   ├── createApp.ts
│   │   ├── mp4Converter.ts
│   │   └── systemProbe.ts
│   ├── types.ts
│   ├── utils/
│   │   ├── audioMixer.ts
│   │   ├── demoStream.ts
│   │   ├── displayServer.test.ts
│   │   ├── displayServer.ts
│   │   ├── recorderConfig.test.ts
│   │   ├── recorderConfig.ts
│   │   ├── shortcuts.test.ts
│   │   └── shortcuts.ts
│   └── version.ts
├── tests/
│   ├── debian-package.test.ts
│   ├── server-and-mp4.test.ts
│   └── web-ui.test.ts
├── tsconfig.json
└── vite.config.ts
```

*(Gitignored generated/local artifacts excluded from tracking per `.gitignore`: `node_modules/`, `dist/`, `dist-deb/`, `.playwright-cli/`, `native/bin/test_native_core`, `native/bin/*.png`, `.env`, `.env.local`, `*.log`, `.DS_Store`.)*

### Exhaustive File-by-File Module Inventory

| Path | Size / Lines | Responsibility |
|---|---|---|
| `.env.example` | 7 lines | Documents optional `PORT`, `NODE_ENV`, and display override variables (`XDG_SESSION_TYPE`, `WAYLAND_DISPLAY`, `DISPLAY`) |
| `.github/workflows/ci.yml` | 50 lines | GitHub Actions CI (`ubuntu-22.04`) running native C11/GTK3 tests, `tsc --noEmit`, `vite build`, `build:deb`, and `npm test` |
| `.github/workflows/release.yml` | 130 lines | GitHub Actions release workflow publishing `ScreenRec v<ver>` `.deb` + `SHA256SUMS.txt` on `main`/`master`/`v*.*.*` pushes or manual dispatch |
| `.gitignore` | 10 lines | Excludes build artifacts (`dist`, `dist-deb`, `native/bin/test_native_core`, `native/bin/*.png`), dependencies, logs, and `.env*` |
| `GEMINI.md` | 35 lines | Project-scoped Antigravity rule instructing post-change version sync, full verification, commit, tag, push, and GitHub Release checks |
| `README.md` | 37 lines | End-user project documentation, feature summary, GUI installation steps (`screenrec_2.2.1_amd64.deb`), and local test commands |
| `index.html` | 28 lines | HTML5 SPA shell loading Google Fonts (`Plus Jakarta Sans`, `JetBrains Mono`) and mounting `/src/main.tsx` |
| `metadata.json` | 7 lines | Application metadata manifest requesting `"microphone"` frame permission |
| `package.json` | 33 lines | NPM manifest (`screenrec` v`2.2.1`), npm scripts (`dev`, `build`, `start`, `lint`, `test`, `build:deb`), and runtime/dev dependencies |
| `package-lock.json` | 3996 lines | npm v3 lockfile pinning exact dependency tree |
| `tsconfig.json` | 23 lines | Strict ES2022 TypeScript configuration covering `src`, `server.ts`, `tests` with `@/*` path alias |
| `vite.config.ts` | 27 lines | Vite 6 config injecting `__APP_VERSION__` from `package.json`, Tailwind plugin, relative `./` base, `0.0.0.0:3000` dev server |
| `native/Makefile` | 35 lines | Compiles `native/bin/screenrec` and `native/bin/test_native_core`, strips and `chmod 755`s binary, runs C unit + Xvfb GUI self-test |
| `native/bin/screenrec` | 108,760 bytes | Tracked prebuilt stripped ELF 64-bit LSB PIE native GTK3 C11 executable (`0755`) |
| `native/src/core.h` | 143 lines | C11 shared constants, enums, structs, and 16 core API function prototypes |
| `native/src/core.c` | 1042 lines | Display server/OS bootstrap, root privilege drop, Pulse/PipeWire probing, X11 `_NET_CLIENT_LIST` window scan, FFmpeg argv builders, region parsing/normalization, `shortcuts.conf` I/O, GStreamer preflight |
| `native/src/wayland_portal.h` | 31 lines | `SrWaylandPortalStream` struct and portal open/close prototypes |
| `native/src/wayland_portal.c` | 471 lines | GIO D-Bus client implementing `org.freedesktop.portal.ScreenCast` (`CreateSession`, `SelectSources`, `Start`, `OpenPipeWireRemote`) |
| `native/src/main.c` | 2708 lines | GTK3 window, custom Cairo HeaderBar window controls, X11/Wayland capture orchestration, Cairo fullscreen drag selector, `pacat` keepalive, non-blocking stderr reader, 4.0s watchdog, `GtkFileChooserNative` export, `--gui-self-test` harness |
| `native/tests/test_native_core.c` | 685 lines | C11 unit test binary testing display detection, region clamping/parsing, FFmpeg argv builders, audio probing, GStreamer preflight, shortcuts persistence, and filename/duration formatters |
| `public/assets/aistudio/image_5c8e4152.png` | 31,629 bytes | Static 1050×852 RGBA PNG screenshot asset served under `public/` |
| `scripts/build-deb.mjs` | 459 lines | Builds native binary if stale, stages Freedesktop `.desktop`, AppStream XML, SVG/PNG icons, `DEBIAN/control`/`postinst`/`md5sums`, and invokes `dpkg-deb` |
| `server.ts` | 42 lines | Executable server entrypoint attaching Vite middleware or static `dist/` SPA handler to `createApiApp()` on `0.0.0.0:PORT` |
| `src/main.tsx` | 10 lines | React 19 `StrictMode` root mount |
| `src/index.css` | 23 lines | Tailwind CSS v4 import and typography CSS custom properties |
| `src/types.ts` | 90 lines | Shared UI/API contracts (`ActiveView`, `SystemInfo`, `RecordedClip`, `DebPackageInfo`, `DesktopBridge`) |
| `src/version.ts` | 18 lines | Version synchronization (`__APP_VERSION__` / `FALLBACK_APP_VERSION = '2.2.1'`), GitHub repo constant, tag & release URL helpers |
| `src/App.tsx` | 313 lines | Top-level SPA container managing navigation, `/api/system-info` probe, `localStorage` shortcuts, global hotkeys, and clip session list |
| `src/components/TopBar.tsx` | 104 lines | Sticky 3-zone header bar with version release pill, desktop navigation tabs, and `.deb` download / studio button |
| `src/components/RecorderStudio.tsx` | 1206 lines | Main browser recording studio: source selector, interactive drag region stage, mic/cursor toggles, `MediaRecorder` capture, synthetic preview, MP4 upload/preview, backend CLI inspector |
| `src/components/RecordingsList.tsx` | 176 lines | Session MP4 library with search filter, inline `<video>` player, region badge, MP4 download, and Object URL revocation on delete |
| `src/components/ShortcutsPanel.tsx` | 188 lines | Shortcut enable toggle, capture-phase key rebinding modal row controls, duplicate validation, and defaults reset |
| `src/components/DebianReleasePanel.tsx` | 319 lines | `.deb` release info viewer (`/api/package/deb-info`), multi-distro compatibility table, GUI install guide, and terminal command copy widget |
| `src/server/createApp.ts` | 202 lines | Express app factory exposing 5 `/api/*` endpoints and caching `buildDebianPackage()` across source mtimes |
| `src/server/mp4Converter.ts` | 123 lines | Validates media buffers/crop bounds, spawns `ffmpeg` (`libx264` + `aac` + dynamic crop clamp + `+faststart`) in isolated temp dir |
| `src/server/systemProbe.ts` | 191 lines | Probes `/etc/os-release`, Wayland/X11 sockets, `systemctl`/`loginctl`, `ffmpeg`, `dpkg-deb`, `pactl`, and `uname` |
| `src/utils/audioMixer.ts` | 82 lines | Web Audio `AudioContext` + `GainNode` + `AnalyserNode` mixer combining system and mic audio with RMS level metering |
| `src/utils/demoStream.ts` | 224 lines | 1280×720 30 fps HTML5 Canvas + 330/440 Hz Web Audio oscillator synthetic stream generator with live cursor visibility toggle |
| `src/utils/displayServer.ts` | 268 lines | Pure Wayland/X11/headless classification, `/etc/os-release` parser, and CLI pipeline preview string generator |
| `src/utils/displayServer.test.ts` | 207 lines | 9 unit tests covering display protocol priority, `/etc/os-release` parsing, and capture command generation |
| `src/utils/recorderConfig.ts` | 218 lines | Region normalization & source scaling math, `getDisplayMedia` constraints builder, MIME type negotiation, filename/duration/byte formatters |
| `src/utils/recorderConfig.test.ts` | 184 lines | 6 unit tests covering constraints, formatters, MIME selection, region normalization, and source coordinate scaling |
| `src/utils/shortcuts.ts` | 221 lines | Default shortcut bindings, keyboard event normalization, input suppression logic, conflict checking, `localStorage` JSON serialization, Electron accelerator formatting |
| `src/utils/shortcuts.test.ts` | 104 lines | 5 unit tests covering shortcut matching, suppression, rebind conflict rejection, JSON recovery, and accelerator formatting |
| `tests/debian-package.test.ts` | 748 lines | 7 integration tests covering C11 tests, POSIX macros, `.deb` structure/GLIBC symbols, Wayland/X11 probes, Xvfb GUI self-test, X11grab & GStreamer pipe E2E MP4 capture, CI workflow checks, and version sync |
| `tests/server-and-mp4.test.ts` | 330 lines | 7 backend unit/HTTP integration tests for probing, health/system-info endpoints, WebM-to-MP4 conversion, silent/odd scaling, crop clamping, and `400` validation |
| `tests/web-ui.test.ts` | 302 lines | 5 UI & E2E tests covering React SSR contract markup, `dist/` bundle hooks, and reversed-drag region -> `/api/convert-mp4` crop accuracy |

---

## 4. System Architecture & Execution Lifecycle

### High-Level Component Topology

```mermaid
flowchart TD
    subgraph NativeDesktop["Native C11 + GTK3 Desktop App (/usr/bin/screenrec)"]
        MainC["native/src/main.c (GTK3 UI, Cairo Overlay, Watchdog)"]
        CoreC["native/src/core.c (Bootstrap, Audio, X11 Scan, Argv)"]
        PortalC["native/src/wayland_portal.c (GIO D-Bus ScreenCast)"]
        GstProc["gst-launch-1.0 (pipewiresrc, videorate, I420, matroskamux)"]
        FfProc["ffmpeg (x11grab or pipe:0 matroska + pulse -> MP4)"]
        PacatProc["pacat (/dev/zero sink keepalive)"]
        MainC --> CoreC
        MainC --> PortalC
        MainC --> GstProc
        MainC --> FfProc
        MainC --> PacatProc
        GstProc -->|"stdout pipe -> pipe:0"| FfProc
    end

    subgraph WebServer["Companion Node.js Server & React SPA (server.ts)"]
        ServerEntry["server.ts (Port 3000 HTTP Listener)"]
        CreateApp["src/server/createApp.ts (5 /api Routes)"]
        SysProbe["src/server/systemProbe.ts (Host Capability Probe)"]
        Mp4Conv["src/server/mp4Converter.ts (FFmpeg H.264 + AAC Crop)"]
        DebBuild["scripts/build-deb.mjs (dpkg-deb Packager)"]
        ReactUI["src/App.tsx + RecorderStudio.tsx (Browser MediaRecorder UI)"]
        ServerEntry --> CreateApp
        ServerEntry --> ReactUI
        CreateApp --> SysProbe
        CreateApp --> Mp4Conv
        CreateApp --> DebBuild
        ReactUI -->|"GET /api/system-info & /api/package/deb-info"| CreateApp
        ReactUI -->|"POST /api/convert-mp4 (WebM/MP4 bytes)"| CreateApp
    end
```

### Native GTK3 Execution & Subprocess Lifecycle

1. **CLI Pre-Parse & Environment Bootstrap (`native/src/main.c:2588`, `native/src/core.c:317`)**:
   - Installs `signal(SIGPIPE, SIG_IGN)` so closed pipes to `ffmpeg` never abort the GUI process.
   - Handles immediate exit flags `--version`/`-v` before any environment mutation or GTK initialization.
   - Calls `sr_bootstrap_gui_environment(allow_privilege_drop, &app.display_info)`: drops root privileges when launched via GUI package installers (`PKEXEC_UID`, `SUDO_UID`, `/run/user/<uid>/bus`), sets `HOME`, `XDG_RUNTIME_DIR`, `DBUS_SESSION_BUS_ADDRESS`, scans sockets and `systemd`/`loginctl`, and exports `WAYLAND_DISPLAY`, `DISPLAY`, and `XDG_SESSION_TYPE` before GDK initializes.
   - If `--probe-json` was passed, prints JSON and exits `0`.
2. **GTK3 Initialization & UI Construction (`native/src/main.c:2647`)**:
   - Calls `gtk_init_check(&argc, &argv)`. On failure, prints protocol/display diagnostic line to `stderr` and exits `1`.
   - Refines `SrDisplayInfo` via `refine_display_with_gdk`, probes audio devices via `sr_probe_audio_devices`, parses `--test-region` or `SCREENREC_TEST_REGION` if provided, loads `~/.config/screenrec/shortcuts.conf` via `sr_shortcuts_load`, and builds all widgets in `build_gtk_ui`.
   - On X11 GDK displays (`GDK_IS_X11_DISPLAY`), installs `register_x11_global_hotkeys` (`XGrabKey`) and root event filter `x11_root_event_filter`.
   - Enters `gtk_main()` (or `run_gui_self_test` if `--gui-self-test` was supplied).
3. **Recording Concurrency Model (`native/src/main.c:1190,1336`)**:
   - Single GLib main loop (`gtk_main()`) drives UI events, `g_timeout_add(1000, on_recording_tick, app)` timer ticks, non-blocking `g_unix_fd_add` stderr watches (`gst_stderr_watch_id`, `ff_stderr_watch_id`), child exit watches (`g_child_watch_add`), and the `g_timeout_add(800, on_finalize_watchdog_tick, app)` finalize escalation timer.
   - Child processes run OS-natively:
     - **Wayland**: Synchronous D-Bus portal handshake (nested `GMainLoop` during Start) -> spawns `pacat` (if `system_audio` monitor active) -> spawns `gst-launch-1.0` inheriting non-`FD_CLOEXEC` PipeWire FD -> spawns `ffmpeg` reading `gst-launch-1.0` `stdout` on `pipe:0` (`stdin`).
     - **X11**: Optional interactive `open_region_selection_overlay` (nested `GMainLoop`) or `_NET_CLIENT_LIST`/`xwininfo` window target resolution -> spawns `pacat` (if `system_audio` monitor active) -> spawns `ffmpeg` capturing `-f x11grab` directly.
4. **Pause, Stop & Graceful Shutdown (`native/src/main.c:990-1152,1413-1541,2696-2708`)**:
   - Pause/Resume signals `SIGSTOP`/`SIGCONT` directly to `gst_pid` and `ffmpeg_pid`.
   - Stop sends `SIGCONT` if paused, switches to `APP_STATE_FINALIZING`, starts the 800 ms watchdog, and signals EOS (`SIGINT` to `gst-launch-1.0 -e` on Wayland, `"q\n"` over `ffmpeg_stdin_fd` on X11).
   - Main window destruction quits `gtk_main()`, cancels timers/watches, sends `SIGTERM` to live `ffmpeg_pid`/`gst_pid`, kills `audio_keepalive_pid`, closes any open portal session, and closes stderr descriptors.

### Wayland ScreenCast & Finalize Sequence

```mermaid
sequenceDiagram
    participant UI as "GTK3 Main Loop (main.c)"
    participant Portal as "xdg-desktop-portal (ScreenCast)"
    participant Keepalive as "pacat (/dev/zero)"
    participant Gst as "gst-launch-1.0 (-e pipewiresrc)"
    participant Ff as "ffmpeg (matroska pipe:0)"

    UI->>Portal: "1. CreateSession (10s DBus / 15s Signal)"
    Portal-->>UI: "Response 0 + session_handle"
    UI->>Portal: "2. SelectSources (types=1|2, cursor_mode=1|2)"
    Portal-->>UI: "Response 0"
    UI->>Portal: "3. Start (90s OS picker timeout)"
    Portal-->>UI: "Response 0 + PipeWire node_id"
    UI->>Portal: "4. OpenPipeWireRemote"
    Portal-->>UI: "pipewire_fd (unix FD)"

    opt system_audio monitor active
        UI->>Keepalive: "Spawn pacat silent playback on sink"
    end
    UI->>Gst: "Spawn with pipewire_fd -> stdout Matroska I420"
    UI->>Ff: "Spawn reading pipe:0 + pulse inputs + -shortest -> temp MP4"

    Note over UI,Ff: "Recording Active (APP_STATE_RECORDING)"

    UI->>Gst: "SIGINT (EOS flush) + Start 800ms Watchdog"
    Gst-->>UI: "on_gst_child_exited + Schedule 450ms Nudge"
    Gst->>Ff: "Close stdout pipe EOF"
    Ff-->>UI: "Finalize moov (+faststart) & Exit"
    UI->>Keepalive: "SIGTERM pacat + Session.Close"
    UI->>UI: "Validate st_size >= 64 -> GtkFileChooserNative Save"
```

### Recording State Machines (`AppRecordingState` & `StudioState`)

```mermaid
stateDiagram-v2
    state "Native GTK3 (AppRecordingState)" as Native {
        [*] --> APP_STATE_IDLE
        APP_STATE_IDLE --> APP_STATE_RECORDING: "Portal/X11 + ffmpeg spawned"
        APP_STATE_RECORDING --> APP_STATE_PAUSED: "F10 / Pause (SIGSTOP)"
        APP_STATE_PAUSED --> APP_STATE_RECORDING: "F10 / Resume (SIGCONT)"
        APP_STATE_RECORDING --> APP_STATE_FINALIZING: "F9 / Stop (SIGINT or q)"
        APP_STATE_PAUSED --> APP_STATE_FINALIZING: "F9 / Stop (SIGCONT + EOS)"
        APP_STATE_FINALIZING --> APP_STATE_IDLE: "Child exited or 4.0s watchdog"
    }

    state "Web Companion (StudioState)" as Web {
        [*] --> idle
        idle --> requesting: "Start Display Capture or Test Screen"
        requesting --> idle: "getDisplayMedia denied / error"
        requesting --> recording: "MediaRecorder.start(250ms)"
        recording --> paused: "Pause (F10)"
        paused --> recording: "Resume (F10)"
        recording --> converting: "Stop (F9) or vTrack.onended"
        paused --> converting: "Stop (F9)"
        converting --> completed: "POST /api/convert-mp4 200 OK"
        converting --> idle: "Convert HTTP error / timeout"
        completed --> requesting: "Start new capture"
    }
```

### Companion Express & React SPA Lifecycle (`server.ts`, `src/server/createApp.ts`, `src/App.tsx`)

1. `startServer()` calls `createApiApp()`, which synchronously evaluates `probeLinuxEnvironment()` into `startupProbe` and mounts the 5 `/api/*` routes.
2. `server.ts` invokes `probeLinuxEnvironment()` a second time solely for startup stdout logging, then mounts Vite middleware (`NODE_ENV !== 'production'`) or `express.static('dist')` + HTML fallback (`NODE_ENV === 'production'`), and listens on `0.0.0.0:PORT` (`3000` default). No `SIGINT` or `SIGTERM` shutdown handlers are registered.
3. In the browser, `App.tsx` loads shortcuts from `localStorage['screenrec.shortcuts.v1']`, queries `GET /api/system-info` whenever `simulationMode` changes, keeps `<RecorderStudio>` permanently mounted in the DOM (toggling CSS `block`/`hidden` so active `MediaRecorder` captures continue uninterrupted across tab navigation), and manages session-only `RecordedClip[]` Object URLs.

---

## 5. Data Architecture, Schemas & State Management

Relational and NoSQL databases and database schema migrations are **Not Applicable** for this project: ScreenRec operates without a database server, persisting only local user keyboard shortcut preferences and ephemeral media/packaging artifacts on disk or in browser memory.

### Persistent & Ephemeral Storage Formats

1. **Native Shortcuts File (`~/.config/screenrec/shortcuts.conf`)**:
   - UTF-8 key-value INI text file resolved via `g_get_user_config_dir()/screenrec/shortcuts.conf` (fallback `/tmp/screenrec/shortcuts.conf`).
   - Line 1 header: `# ScreenRec Native GTK3 Keyboard Shortcuts`.
   - 5 keys: `toggle_record`, `toggle_pause`, `toggle_sys_audio`, `toggle_mic`, `toggle_cursor`.
   - Constraints: Every key non-empty; all 5 values pairwise distinct case-insensitively (`strcasecmp`). Corrupted/duplicate/missing files silently retain compiled defaults (`F9`, `F10`, `<Alt>s`, `<Alt>m`, `<Alt>c`).
2. **Browser Preferences (`window.localStorage['screenrec.shortcuts.v1']`)**:
   - JSON object mapping `ShortcutActionId` (`toggleRecord`, `togglePause`, `toggleDemoRecord`, `toggleSystemAudio`, `toggleMic`, `toggleCursor`) to trimmed key combo strings.
   - Parsed by `parseStoredShortcuts()`: duplicate combos (case-insensitive) or invalid JSON revert individual conflicting actions or the whole map back to `DEFAULT_SHORTCUTS`.
3. **Temporary Recording & Transcode Artifacts**:
   - Native active capture file: `${g_get_tmp_dir()}/screenrec-active-${getpid()}.mp4` (moved on Save via `rename()` or 64 KB chunked copy + `unlink()`; unlinked immediately if Save dialog is canceled).
   - Server `/api/convert-mp4` workspace: isolated `fs.mkdtemp(os.tmpdir() + '/screenrec-mp4-')` holding `recording.input` and `recording.mp4`, unconditionally removed in `finally`.
4. **In-Memory Server Caches & Browser Clip State**:
   - `startupProbe` (`createApp.ts`): computed once at `createApiApp()` construction for `GET /api/health`.
   - `cachedDebBuild` (`createApp.ts`): cached `.deb` artifact metadata (`builtAtMs` compared against max `mtimeMs` of 7 `process.cwd()`-relative watch files: `package.json`, `scripts/build-deb.mjs`, `native/src/main.c`, `native/src/core.c`, `native/src/core.h`, `native/src/wayland_portal.c`, `native/src/wayland_portal.h`).
   - `recordings` (`App.tsx`): session-scoped React state array of `RecordedClip` entries holding `URL.createObjectURL(mp4Blob)` pointers; revoked on individual clip deletion via `URL.revokeObjectURL`.

### Native C11 Domain Types & State Structs (`native/src/*.h`, `native/src/*.c`)

- **Enums**:
  - `SrDisplayProtocol`: `SR_PROTO_HEADLESS = 0`, `SR_PROTO_X11 = 1`, `SR_PROTO_WAYLAND = 2`
  - `SrCaptureSource`: `SR_SOURCE_SCREEN = 0`, `SR_SOURCE_WINDOW = 1`, `SR_SOURCE_BROWSER = 2`, `SR_SOURCE_REGION = 3`
  - `AppRecordingState` (`main.c`): `APP_STATE_IDLE = 0`, `APP_STATE_RECORDING = 1`, `APP_STATE_PAUSED = 2`, `APP_STATE_FINALIZING = 3`
  - `WinCtrlIcon` (`main.c`): `WIN_ICON_MINIMIZE = 0`, `WIN_ICON_RESTORE = 1`, `WIN_ICON_MAXIMIZE = 2`, `WIN_ICON_CLOSE = 3`
- **Public & Internal Structs**:
  - `SrRegionRect`: `{ int x; int y; int width; int height; bool valid; }`
  - `SrDisplayInfo`: `{ SrDisplayProtocol protocol; bool has_xwayland; char label[96]; char backend[96]; char detected_via[160]; char wayland_display[64]; char x11_display[64]; char desktop_env[64]; char distro_name[96]; }`
  - `SrWindowEntry`: `{ unsigned long window_id; char title[192]; char wm_class[96]; int x; int y; int width; int height; bool is_browser; }`
  - `SrAudioDevices`: `{ bool pulse_available; bool has_sink_monitor; bool has_mic_source; char default_sink_monitor[192]; char default_mic_source[192]; char audio_server_label[96]; char mic_sources[16][192]; char mic_labels[16][192]; int mic_count; }`
  - `SrCaptureConfig`: `{ SrCaptureSource source; bool system_audio; bool mic_audio; bool include_cursor; const char *sink_monitor; const char *mic_source; const char *x11_display; int capture_x; int capture_y; int capture_width; int capture_height; const char *output_mp4_path; }`
  - `SrShortcutConfig`: `{ char toggle_record[32]; char toggle_pause[32]; char toggle_sys_audio[32]; char toggle_mic[32]; char toggle_cursor[32]; }`
  - `SrWaylandPortalStream`: `{ int pipewire_fd; uint32_t node_id; char session_handle[256]; char error_message[256]; }`
  - `PortalCallWaiter` (`wayland_portal.c`): `{ GMainLoop *loop; uint32_t response_code; GVariant *results; bool completed; }`
  - `ArgvBuilder` (`core.c`): `{ char **items; size_t count; size_t cap; }`
  - `ScreenRecApp` (`main.c`): aggregates `display_info`, `audio_info`, `shortcuts`, `shortcuts_path[512]`, `state`, `source`, `system_audio`, `mic_audio`, `include_cursor`, `selected_region`, `cli_test_region`, `windows[64]`, `window_count`, `filtered_indices[64]`, `filtered_count`, process IDs (`ffmpeg_pid`, `gst_pid`, `audio_keepalive_pid`), file descriptors (`ffmpeg_stdin_fd`, `ff_stderr_fd`, `gst_stderr_fd`), GLib source IDs (`ff_stderr_watch_id`, `ff_watch_id`, `gst_stderr_watch_id`, `gst_watch_id`, `finalize_watchdog_id`, `finalize_nudge_id`, `timer_source_id`), `finalize_ticks`, `active_portal`, `last_capture_error[512]`, `elapsed_seconds`, `temp_mp4_path[512]`, `last_saved_mp4_path[512]`, all GTK widget handles, `is_maximized`, and optional X11 hotkey fields (`x11_keycode_record`, `x11_mods_record`, `x11_keycode_pause`, `x11_mods_pause`).
  - `RegionOverlayCtx` (`main.c`): `{ GtkWidget *win; GtkWidget *drawing; GMainLoop *loop; GdkPixbuf *snapshot; int mon_x; int mon_y; int mon_w; int mon_h; int scale; bool dragging; bool finished; bool canceled; int start_x; int start_y; int cur_x; int cur_y; char hint_msg[128]; SrRegionRect result; }`

### TypeScript Data Models & Interfaces (`src/types.ts`, `src/server/*.ts`, `src/utils/*.ts`)

- **UI / Navigation & Clips (`src/types.ts`)**:
  - `ActiveView`: `'recorder' | 'recordings' | 'shortcuts' | 'debian'`
  - `StudioState` (`RecorderStudio.tsx`): `'idle' | 'requesting' | 'recording' | 'paused' | 'converting' | 'completed'`
  - `RecordedClip`: `{ id: string; filename: string; url: string; sizeBytes: number; durationSeconds: number; createdAt: string; sourceType: CaptureSourceType; region?: RegionRect; systemAudio: boolean; micAudio: boolean; includeCursor: boolean; displayProtocol: string }`
  - `SystemInfo` / `SystemInfoPayload` (`systemProbe.ts`): `{ appVersion: string; releaseTag: string; detectedAt: string; isInstalledDesktop?: boolean; os: { prettyName: string; id: string; idLike: string; versionId: string; isDebianBased: boolean; arch: string; kernel: string }; displayServer: DisplayDetectionResult; capabilities: { ffmpegAvailable: boolean; ffmpegVersion: string | null; mp4H264Supported: boolean; aacAudioSupported: boolean; dpkgDebAvailable: boolean; audioServer: string } }`
  - `DebPackageInfo`: `{ fileName: string; version: string; releaseTag: string; releaseUrl: string; arch: string; binaryFormat?: string; sizeBytes: number; sha256: string; installedOnSystem?: boolean; dpkgInfo: string; installCommand: string; dpkgCommand: string }`
  - `DesktopBridge`: `{ isDesktopApp: boolean; getStartupDisplayInfo: () => Promise<{ protocol: 'wayland' | 'x11' | 'headless'; label: string; waylandDisplay: string | null; x11Display: string | null }>; setCapturePrefs: (prefs: { sourceType: CaptureSourceType; systemAudio: boolean; includeCursor: boolean }) => Promise<{ ok: boolean }>; saveMp4WithDialog: (payload: { defaultFilename: string; rawBytes: ArrayBuffer }) => Promise<{ saved: boolean; filePath?: string }>; syncShortcuts?: (bindings: { action: ShortcutActionId; accelerator: string }[]) => Promise<{ registered: ShortcutActionId[] }>; onShortcutTriggered?: (listener: (action: ShortcutActionId) => void) => () => void }`
- **Display & Capture Config (`src/utils/displayServer.ts`, `src/utils/recorderConfig.ts`)**:
  - `DisplayProtocol`: `'wayland' | 'x11' | 'headless'`
  - `DisplayEnvInput`: `{ xdgSessionType?: string; waylandDisplay?: string; display?: string; xdgCurrentDesktop?: string; desktopSession?: string; waylandSockets?: string[]; x11Sockets?: string[]; loginctlType?: string }`
  - `DisplayDetectionResult`: `{ protocol: DisplayProtocol; label: string; isXWaylandAvailable: boolean; captureBackend: string; cursorMechanism: string; desktopEnvironment: string; detectedVia: string; details: { xdgSessionType: string | null; waylandDisplay: string | null; x11Display: string | null } }`
  - `LinuxCaptureCommandOptions`: `{ protocol: DisplayProtocol; sourceType: 'monitor' | 'window' | 'browser' | 'region'; region?: RegionRect; systemAudio: boolean; micAudio: boolean; includeCursor: boolean; outputFile: string; x11Display?: string; defaultSinkMonitor?: string; defaultMicSource?: string }`
  - `CaptureSourceType`: `'monitor' | 'window' | 'browser' | 'region'`
  - `RegionRect`: `{ x: number; y: number; width: number; height: number }`
  - `RecorderOptions`: `{ sourceType: CaptureSourceType; systemAudio: boolean; micAudio: boolean; micDeviceId?: string; includeCursor: boolean }`
- **Shortcuts & Streaming (`src/utils/shortcuts.ts`, `src/utils/audioMixer.ts`, `src/utils/demoStream.ts`)**:
  - `ShortcutActionId`: `'toggleRecord' | 'togglePause' | 'toggleDemoRecord' | 'toggleSystemAudio' | 'toggleMic' | 'toggleCursor'`
  - `ShortcutBinding`: `{ action: ShortcutActionId; label: string; description: string; combo: string }`
  - `KeyEventLike`: `{ key: string; code?: string; ctrlKey?: boolean; altKey?: boolean; shiftKey?: boolean; metaKey?: boolean; repeat?: boolean }`
  - `AudioMixerHandle`: `{ combinedStream: MediaStream; getAudioLevel: () => number; cleanup: () => void }`
  - `DemoStreamHandle`: `{ stream: MediaStream; setCursorVisible: (visible: boolean) => void; stop: () => void }`
- **Backend Packaging & Conversion (`src/server/mp4Converter.ts`, `src/server/createApp.ts`)**:
  - `Mp4ConvertOptions`: `{ crop?: { x: number; y: number; width: number; height: number } }`
  - `Mp4ConvertResult`: `{ mp4Buffer: Buffer; byteLength: number }`
  - `DebBuildArtifact` (returned by `buildDebianPackage()` and cached in `createApp.ts`): `{ filePath: string; fileName: string; version: string; releaseTag: string; releaseUrl: string; arch: string; binaryFormat: string; sizeBytes: number; sha256: string; dpkgInfo: string; builtAtMs?: number }`

---

## 6. Interfaces, APIs, Routes, CLI & UI Surface

### Backend HTTP Endpoints (`src/server/createApp.ts` & `server.ts`)

| Method & Path | Middleware & Request Contract | Success Response (`200 OK`) | Error Responses & Fallback |
|---|---|---|---|
| `GET /api/health` | No query/body parsing. Reads cached `startupProbe`. | `application/json`: `{ status: "ok", version: string, releaseTag: string, startupDisplayProtocol: "wayland" \| "x11" \| "headless" }` | None |
| `GET /api/system-info` | Optional single-string query `simulate`: `"wayland"` or `"x11"` overrides host display detection; any other/missing/array value runs live host detection. | `application/json`: `SystemInfoPayload` (`appVersion`, `releaseTag`, `detectedAt`, `os`, `displayServer`, `capabilities`). | None (`probeLinuxEnvironment` swallows file/exec errors) |
| `POST /api/convert-mp4` | Route middleware `express.raw({ type: '*/*', limit: '250mb' })`. Body must be binary `Buffer >= 32` bytes. Optional query params `cropX`, `cropY`, `cropW`, `cropH` (all 4 required together if any present; each must match `/^-?\d+$/`, pass `Number.isSafeInteger`, with `cropX >= 0`, `cropY >= 0`, `cropW >= 2`, `cropH >= 2`). | `Content-Type: video/mp4`, `Content-Length: <bytes>`, `Cache-Control: no-store`, raw MP4 `Buffer` body. | `400` `{ error: "Invalid or empty media payload provided for MP4 conversion." }`; `400` `{ error: "All four integer crop parameters (cropX, cropY, cropW, cropH) are required when cropping." }`; `400` `{ error: "Invalid crop bounds: cropX/cropY must be >= 0 and cropW/cropH must be >= 2." }`; `413` from `express.raw` (`> 250mb`); `500` `{ error: "<ffmpeg error>" }` |
| `GET /api/package/deb-info` | No query/body parameters. Calls `ensureDebArtifact()`. | `application/json`: `DebPackageInfo` (`fileName`, `version`, `releaseTag`, `releaseUrl`, `arch`, `binaryFormat`, `sizeBytes`, `sha256`, `dpkgInfo`, `installCommand`, `dpkgCommand`). | `500` `{ error: "<err.message \|\| 'Failed to inspect .deb package.'>" }` |
| `GET /api/package/deb` | No query/body parameters. Calls `ensureDebArtifact()`. | `Content-Type: application/vnd.debian.binary-package`, `Content-Disposition: attachment; filename="screenrec_<ver>_amd64.deb"`, `Content-Length: <sizeBytes>`, raw `.deb` stream. | `500` `{ error: "<err.message \|\| 'Failed to build .deb package.'>" }` |
| Unmatched Paths | No authentication middleware, CORS, or global JSON parser. | Standalone `createApiApp()` returns Express `404 Not Found`; full `server.ts` in `NODE_ENV=production` serves `dist/index.html` (`200 OK`) for all unmatched routes. | Standard Express `404` / `413` |

### CLI Binaries & NPM / Make Scripts

- **`native/bin/screenrec`** (GTK3 ELF desktop executable):
  - `--version` or `-v`: Prints `ScreenRec <SCREENREC_VERSION> (Native GTK3 C11)\n` to `stdout`, exits `0` immediately.
  - `--probe-json`: Bootstraps display environment (`allow_privilege_drop = false`), prints single-line JSON `{version, nativeGtk, distro, protocol, hasXWayland, label, backend, detectedVia, waylandDisplay, x11Display}`, exits `0` without GTK initialization.
  - `--gui-self-test <out.png>`: Runs non-interactive verification suite against GTK3 UI, header buttons, watchdog, overlay drag, and X11grab full + region MP4 capture, writes PNG to `<out.png>`, exits `0` on pass or `1` on failure.
  - `--test-region <spec>`: Accepts `"x,y,w,h"` or `"WxH+X+Y"` (overriding `SCREENREC_TEST_REGION`) to pre-populate region bounds.
  - Unrecognized flags pass through to `gtk_init_check(&argc, &argv)` (`--help`/`-h` is not implemented).
  - Exit codes: `0` on clean exit/probe/pass; `1` on `gtk_init_check` failure or self-test failure.
- **`native/bin/test_native_core`**: Takes no arguments; runs all 6 C11 unit test suites, prints `[OK] All native C11 core unit tests passed.\n`, exits `0` (or aborts via `assert()`).
- **`node scripts/build-deb.mjs`**: Takes no CLI arguments or env vars; builds `native/bin/screenrec` if stale (via `gcc` + `pkg-config`), builds `dist-deb/screenrec_<ver>_amd64.deb`, prints filename, byte size, ELF summary, and SHA-256 checksum.
- **`package.json` scripts**: `dev` (`tsx server.ts`), `build` (`vite build`), `start` (`node server.ts`), `lint` (`tsc --noEmit`), `test` (`npx --yes tsx --test src/utils/*.test.ts tests/*.test.ts`), `build:deb` (`node scripts/build-deb.mjs`).
- **`native/Makefile` targets**: `all` (builds stripped `bin/screenrec` mode `0755`), `test` (runs `bin/test_native_core` plus Xvfb `:96` `bin/screenrec --gui-self-test bin/gtk-selftest.png`), `clean` (`rm -rf bin`).

### Native GTK3 & React UI Hierarchy and Contracts

1. **Native GTK3 Window (`native/src/main.c`)**:
   - `GtkWindow` (`"ScreenRec"`, default `660x560`, resizable, centered).
   - `GtkHeaderBar` (`show-close-button = FALSE`): Left `timer_label` (`00:00`) + `lbl_ver` (`v2.2.1`); Right `Shortcuts` button + 4 Cairo-drawn `28x28` window control buttons (`Minimize`, `Restore`, `Maximize`, `Close`).
   - Banner: `"Auto-Detected Display Server: <label>"` + backend/detection detail.
   - Card 1 (`1. Capture Target`): `2x2` radio grid (`Entire Screen`, `App Window`, `Browser Tab / Window`, `Select Area`) + dynamic Window Combo/Refresh or Region Summary/Select/Reset controls.
   - Card 2 (`2. Audio & Mouse Pointer Options`): Checkboxes for System Audio (`<Alt>s`), Microphone (`<Alt>m`) + device dropdown, Mouse Cursor (`<Alt>c`).
   - Card 3: Primary Red/Stop Record button (`F9`) + Pause/Resume button (`F10`), status label, and post-save `saved_box` (`Open Folder`).
   - Modals: Native `GtkDialog` Shortcuts editor (`420x260`, duplicate validation, `Reset Defaults`) and `GtkFileChooserNative` Save MP4 dialog (default `~/Videos`, `*.mp4` filter).
2. **React Web UI (`src/App.tsx` -> Components) & Complete `data-testid` Contract**:
   - View tabs: `'recorder'` (`RecorderStudio`, always mounted for background recording), `'recordings'` (`RecordingsList`), `'shortcuts'` (`ShortcutsPanel`), `'debian'` (`DebianReleasePanel`).

| Component | `data-testid` Selector | Element & Behavior |
|---|---|---|
| `TopBar.tsx` | `app-version-badge` | Header release version pill linking to GitHub Release URL |
| `App.tsx` | `global-recording-banner` | Shown above non-recorder tabs when `studioState` is `'recording'`, `'paused'`, or `'converting'` |
| `App.tsx` | `footer-app-version` | Footer `ScreenRec v<ver>` text |
| `RecorderStudio.tsx` | `detected-display-label` | Auto-detected display server label (`systemInfo.displayServer.label`) |
| `RecorderStudio.tsx` | `source-monitor-btn` | Source button: Entire Screen (`monitor`) |
| `RecorderStudio.tsx` | `source-window-btn` | Source button: Window (`window`) |
| `RecorderStudio.tsx` | `source-browser-btn` | Source button: Browser Tab (`browser`) |
| `RecorderStudio.tsx` | `source-region-btn` | Source button: Select Area (`region`) |
| `RecorderStudio.tsx` | `recording-timer` | `MM:SS` / `HH:MM:SS` recording duration readout |
| `RecorderStudio.tsx` | `mp4-preview-video` | `<video controls>` preview of latest completed MP4 clip |
| `RecorderStudio.tsx` | `region-selector-stage` | Interactive 2×2 quadrant drag stage when `sourceType === 'region'` |
| `RecorderStudio.tsx` | `region-selection-box` | Highlighted selected rectangular crop box inside stage |
| `RecorderStudio.tsx` | `region-dimensions-badge` | Shows `<W>x<H> at (<X>, <Y>)` or area drag instructions |
| `RecorderStudio.tsx` | `region-reset-btn` | Clears `selectedRegion` back to `null` |
| `ShortcutsPanel.tsx` | `shortcut-combo-${action}` | Displays bound `<kbd>` text for each of the 6 `ShortcutActionId` entries |
| `DebianReleasePanel.tsx` | `deb-release-version` | Header badge `Release v<ver>` |
| `DebianReleasePanel.tsx` | `deb-filename` | Filename returned by `GET /api/package/deb-info` |

### Public Function & Constant Exports

- **C11 Public Functions (`native/src/core.h`, `native/src/wayland_portal.h`)**:
  - `sr_detect_display_from_inputs(xdg_session_type, wayland_display, x11_display, xdg_current_desktop, first_wayland_socket, first_x11_socket, logind_type, out_info) -> void`
  - `sr_bootstrap_gui_environment(bool allow_privilege_drop, SrDisplayInfo *out_info) -> void`
  - `sr_probe_audio_devices(SrAudioDevices *out_audio) -> void`
  - `sr_list_x11_windows(const char *display_name, SrWindowEntry *out_list, int max_entries) -> int`
  - `sr_build_x11_ffmpeg_argv(const SrCaptureConfig *cfg) -> char **`
  - `sr_build_wayland_ffmpeg_argv(const SrCaptureConfig *cfg) -> char **`
  - `sr_free_argv(char **argv) -> void`
  - `sr_make_default_mp4_filename(SrCaptureSource source, char *buf, size_t buf_size) -> void`
  - `sr_format_duration(int total_seconds, char *buf, size_t buf_size) -> void`
  - `sr_shortcuts_init_defaults(SrShortcutConfig *cfg) -> void`
  - `sr_shortcuts_validate_no_duplicates(const SrShortcutConfig *cfg) -> bool`
  - `sr_shortcuts_load(const char *path, SrShortcutConfig *cfg) -> bool`
  - `sr_shortcuts_save(const char *path, const SrShortcutConfig *cfg) -> bool`
  - `sr_normalize_region_rect(int x1, int y1, int x2, int y2, int max_w, int max_h) -> SrRegionRect`
  - `sr_parse_region_string(const char *spec, int max_w, int max_h, SrRegionRect *out_rect) -> bool`
  - `sr_check_wayland_gstreamer_ready(char *err_buf, size_t err_sz) -> bool`
  - `sr_wayland_portal_open_screencast(SrCaptureSource source, bool include_cursor, SrWaylandPortalStream *out_stream) -> bool`
  - `sr_wayland_portal_close_screencast(SrWaylandPortalStream *stream) -> void`
- **TypeScript / ESM Exports (`src/`, `scripts/`)**:
  - `src/version.ts`: `FALLBACK_APP_VERSION`, `APP_VERSION`, `GITHUB_REPO`, `toReleaseTag(version?)`, `getGitHubReleaseUrl(version?)`
  - `src/server/createApp.ts`: `createApiApp(): express.Express`
  - `src/server/mp4Converter.ts`: `convertBufferToMp4(inputBuffer: Buffer, options?: Mp4ConvertOptions): Promise<Mp4ConvertResult>`
  - `src/server/systemProbe.ts`: `SERVER_APP_VERSION`, `SERVER_RELEASE_TAG`, `probeLinuxEnvironment(envOverride?: DisplayEnvInput): SystemInfoPayload`
  - `scripts/build-deb.mjs`: `buildDebianPackage(): DebBuildArtifact`
  - `src/utils/displayServer.ts`: `detectDisplayServer(input: DisplayEnvInput): DisplayDetectionResult`, `parseOsRelease(osReleaseContent: string)`, `buildLinuxCapturePipelineSummary(opts: LinuxCaptureCommandOptions): string`
  - `src/utils/recorderConfig.ts`: `normalizeRegionRect(x1, y1, x2, y2, boundsW, boundsH, minSize = 16): RegionRect | null`, `scaleRegionToSource(region, stageW, stageH, sourceW, sourceH): RegionRect`, `buildDisplayMediaConstraints(options)`, `formatDuration(totalSeconds)`, `formatBytes(bytes)`, `createMp4Filename(sourceType, now?)`, `selectSupportedRecorderMimeType(isTypeSupported)`
  - `src/utils/shortcuts.ts`: `DEFAULT_SHORTCUTS`, `SHORTCUTS_STORAGE_KEY`, `normalizeKeyboardEvent(event)`, `shouldIgnoreShortcutEvent(event, targetTagName?, isContentEditable?)`, `matchShortcutAction(event, bindings, opts?)`, `updateShortcutBinding(bindings, action, newCombo)`, `parseStoredShortcuts(rawJson)`, `serializeShortcuts(bindings)`, `toElectronAccelerator(combo)`
  - `src/utils/audioMixer.ts`: `createRecordingStreamMixer(displayStream, micStream, enableSystemAudio): AudioMixerHandle`
  - `src/utils/demoStream.ts`: `createDemoCaptureStream(opts): DemoStreamHandle`

---

## 7. Core Domain Logic, Algorithms & Workflows

### Display Server & OS Auto-Detection Algorithms

- **Native C11 Priority (`sr_bootstrap_gui_environment` + `sr_detect_display_from_inputs`)**:
  1. If `allow_privilege_drop` and `geteuid() == 0`, resolves non-root UID `>= 1000` from `PKEXEC_UID`, `SUDO_UID`, or `/run/user/<uid>/bus`, exports `HOME`, `USER`, `LOGNAME`, `XDG_RUNTIME_DIR`, and drops privileges via `initgroups` + `setgid` + `setuid`.
  2. Backfills `HOME` (`getpwuid`), `XDG_RUNTIME_DIR` (`/run/user/<uid>` or non-systemd `/tmp/runtime-$USER`), and `DBUS_SESSION_BUS_ADDRESS` (`unix:path=<runtime>/bus`).
  3. Scans `<runtime>/wayland-*` (ignoring `*.lock`) and `/tmp/.X11-unix/X<digit>` (ignoring `*.lock`).
  4. When `XDG_SESSION_TYPE`, `WAYLAND_DISPLAY`, `DISPLAY`, and `wl_sock` are all empty, queries `systemctl --user show-environment`, falling back to `loginctl list-sessions` + `loginctl show-session <sid> -p Type --value`.
  5. Evaluates `has_wayland = sess_wayland || has_wl_disp || (!sess_x11 && (has_wl_sock || log_wayland))`. Explicitly prevents a host Wayland socket from overriding an explicit `XDG_SESSION_TYPE=x11` + blank `WAYLAND_DISPLAY` (required for Xvfb testing on Wayland hosts).
  6. Exports resolved `WAYLAND_DISPLAY`, `DISPLAY`, and `XDG_SESSION_TYPE` via `setenv(name, value, 1)`.
  7. After `gtk_init_check`, `refine_display_with_gdk()` preserves `SR_PROTO_WAYLAND` even when GDK opens an XWayland `GDK_IS_X11_DISPLAY` connection.
- **Node/TS Priority (`probeLinuxEnvironment` + `detectDisplayServer`)**:
  - Identical Wayland -> X11 -> Headless ordering using `XDG_SESSION_TYPE` (or `SCREENREC_DETECTED_SESSION`), `WAYLAND_DISPLAY`, `DISPLAY`, runtime sockets, `systemctl --user show-environment`, and `loginctl`, without mutating `process.env` and treating any Wayland signal as priority over X11.
  - `parseOsRelease()` treats `ID` in `{debian, ubuntu, linuxmint, pop, kali}` or `ID_LIKE` containing `debian` or `ubuntu` as `isDebianBased = true`.

### Wayland Portal & GStreamer -> FFmpeg Recording Pipeline

1. **D-Bus Portal Pre-Subscription (`wayland_portal.c`)**: Before each `CreateSession`, `SelectSources`, and `Start` RPC, computes `/org/freedesktop/portal/desktop/request/<sanitized_unique_name>/<handle_token>` (removing leading `:` and replacing `.` with `_`) and subscribes to `org.freedesktop.portal.Request::Response` so fast responses never race ahead of signal registration.
2. **Portal Source & Cursor Mapping**:
   - `SR_SOURCE_SCREEN` / `SR_SOURCE_REGION` -> `types = 1u` (Monitor); `SR_SOURCE_WINDOW` / `SR_SOURCE_BROWSER` -> `types = 2u` (Window).
   - `include_cursor == true` -> `cursor_mode = 2u` (Embedded); `false` -> `1u` (Hidden). `multiple = FALSE`. No restore token is stored.
   - Timeouts: `CreateSession` / `SelectSources` wait up to `15s` (`10s` D-Bus call timeout); `Start` waits up to `90s` (`15s` D-Bus call timeout) for user consent; `OpenPipeWireRemote` uses `10s` call timeout; failure rolls back via `Session.Close` (`2s` timeout).
3. **GStreamer Pipeline (`main.c:1221`)**:
   - Exact command: `gst-launch-1.0 -q -e pipewiresrc fd=<fd> path=<node_id> do-timestamp=true always-copy=true ! videorate ! video/x-raw,framerate=30/1 ! videoconvert ! video/x-raw,format=I420 ! queue ! matroskamux streamable=true ! fdsink fd=1`.
   - Converts PipeWire desktop buffers into constant-rate `30/1` `I420` Matroska (avoiding compositor `BGRx` caps mismatch and frame stalls on static screens so `-e` flushes EOS cleanly).
4. **Audio Keepalive & FFmpeg Finalize Deadlock Avoidance**:
   - When `system_audio` uses a `.monitor` source, spawns `pacat --playback --device=<sink_without_monitor> --raw --format=s16le --rate=48000 --channels=2 --latency-msec=100 /dev/zero` so Pulse/PipeWire never suspends an idle monitor source.
   - `sr_build_wayland_ffmpeg_argv` passes `duration=first` on `amix` (when both system and mic audio are active) and appends `-shortest` whenever any audio input is present, guaranteeing `ffmpeg` terminates on video pipe EOF rather than blocking indefinitely on infinite Pulse audio inputs.
   - `on_gst_exited_nudge_ffmpeg` sends `SIGINT` to `ffmpeg` `450ms` after GStreamer exits if still finalizing, backed by the `800ms x 5` (`4.0s`) watchdog (`SIGTERM` -> `SIGKILL` -> cleanup).

### X11 Window Scanning, Hotkeys & Interactive Region Selection

- **Window Scanning (`sr_list_x11_windows`)**: Reads `_NET_CLIENT_LIST`, skips unmapped windows or windows smaller than `80x60`, skips empty titles or titles prefixed `"ScreenRec"`, extracts UTF-8 `_NET_WM_NAME` (fallback `XFetchName`) and `WM_CLASS`, maps `(0,0)` to root coordinates clamped `>= 0`, truncates size to even pixels, and flags `is_browser` on Chrome/Chromium/Firefox/Brave/Edge matches. When the X11 combo list is empty on Start, falls back to `xwininfo 2>/dev/null`.
- **Global Hotkeys (`register_x11_global_hotkeys`)**: Grabs `toggle_record` and `toggle_pause` across all 4 Lock/NumLock combinations (`0`, `LockMask`, `Mod2Mask`, `LockMask | Mod2Mask`) with a non-fatal `ignore_x11_grab_error` handler.
- **Cairo Region Selector (`open_region_selection_overlay`)**: Captures root window snapshot on non-composited displays (`use_snapshot = !gdk_screen_is_composited`), scales pointer events by `GdkMonitor` scale factor, normalizes drag orientation via `sr_normalize_region_rect` (clamped `[0, max_w] x [0, max_h]`, min `16x16`, even width/height), draws translucent dim overlay with `CAIRO_OPERATOR_CLEAR` cutout + live coordinate HUD, and cancels on `Escape` or Right-Click.

### Web Capture, Region Math & FFmpeg Cropping Workflows

1. **Web DisplayMedia & Audio Mixing (`recorderConfig.ts`, `audioMixer.ts`)**:
   - `buildDisplayMediaConstraints` maps `'region'` to `displaySurface: 'monitor'`, toggles `cursor: 'always' | 'never'`, disables DSP flags (`echoCancellation: false`, `noiseSuppression: false`, `autoGainControl: false`) for system audio, and sets `selfBrowserSurface` (`'include'` for `'browser'`, `'exclude'` otherwise).
   - `createRecordingStreamMixer` skips instantiating `AudioContext` when no audio tracks are present; otherwise routes each audio track through its own `GainNode` (`1.0`) into both `MediaStreamAudioDestinationNode` and an `AnalyserNode` (`fftSize = 256`) computing `Math.min(100, Math.round(rms * 280))`.
   - `MediaRecorder` prefers MP4 (`avc1.42E01E,mp4a.40.2` -> `avc1,mp4a.40.2` -> `video/mp4`) then WebM (`vp9,opus` -> `vp8,opus` -> `video/webm`), sampling every `250 ms`.
2. **Region Coordinate Normalization & Server Cropping (`recorderConfig.ts`, `mp4Converter.ts`)**:
   - `normalizeRegionRect` rejects non-finite numbers and drags `< minSize` (default `16`), orders bounds regardless of drag direction, clamps to stage dimensions, floors origin, and rounds width/height down to even multiples of `2`.
   - `scaleRegionToSource` scales preview-stage rectangles to recorded video track pixel bounds (even width/height `>= 2`, clamped `<= sourceW`/`sourceH`; zero/non-positive stage falls back to full even source frame).
   - `convertBufferToMp4` validates buffer length `>= 32`, constructs expression-clamped `crop=w='max(2,trunc(min(cw,iw-min(cx,max(0,iw-2)))/2)*2)':h='max(2,trunc(min(ch,ih-min(cy,max(0,ih-2)))/2)*2)':x='min(cx,max(0,iw-2))':y='min(cy,max(0,ih-2))',scale=trunc(iw/2)*2:trunc(ih/2)*2` (or `scale=trunc(iw/2)*2:trunc(ih/2)*2` uncropped), and transcodes via `ffmpeg` (`libx264`, `-preset veryfast`, `-crf 23`, `-pix_fmt yuv420p`, `-c:a aac -b:a 128k`, `-movflags +faststart`).

### Debian `.deb` Assembly (`scripts/build-deb.mjs`)

- Builds `native/bin/screenrec` when missing or older than `native/src/*` (if `gcc` + GTK3/X11/GIO dev packages exist), verifies `0x7F 'E' 'L' 'F'` magic and sets `0755`.
- Generates 48/128/256 px RGBA PNGs deterministically in pure JS using `node:zlib` (`deflateSync` level 9) + IEEE 802.3 CRC32 alongside a `128x128` SVG icon, Freedesktop `.desktop` file, AppStream `.metainfo.xml`, `DEBIAN/control` (`Installed-Size` computed pre-metadata, min `32` KB), executable `DEBIAN/postinst` (`update-desktop-database` + `gtk-update-icon-cache`), and `DEBIAN/md5sums`, then executes `dpkg-deb --build --root-owner-group`.

---

## 8. Authentication, Authorization & Security Controls

User accounts, authentication sessions (JWT, OAuth/OIDC, session cookies), RBAC/ABAC authorization, TLS termination, CORS, and CSRF protections are **Not Applicable**: the native GTK3 application runs strictly under the local desktop user session, and the companion Express server is designed as a local/companion workstation service with no login or multi-tenant user model.

### Implemented Security & Isolation Controls

1. **Least-Privilege Execution Drop (`native/src/core.c:266`)**: When `.deb` GUI installers launch `/usr/bin/screenrec` as `euid == 0`, `maybe_drop_root_from_gui_installer()` drops supplementary groups (`initgroups`), GID (`setgid`), and UID (`setuid`) down to the real desktop user (`>= 1000`) before initializing GTK3 or opening X11/D-Bus/filesystem resources.
2. **Command-Line Argument Arrays (`shell: false`)**: All Node subprocess invocations (`mp4Converter.ts`, `systemProbe.ts`, `build-deb.mjs`) and GTK subprocess spawns (`g_spawn_async` / `g_spawn_async_with_fds` in `main.c`) pass explicit argv arrays with zero shell interpolation. *(Audit of C `popen()` calls in `core.c`: all command strings are static literals except numeric `uid` formatting and `loginctl show-session '<sid>'` single-quoted session IDs from `loginctl list-sessions`.)*
3. **Strict Query & Buffer Input Validation (`createApp.ts`, `mp4Converter.ts`)**: `POST /api/convert-mp4` enforces a `250mb` upload limit via `express.raw`, requires `>= 32` payload bytes, validates crop parameters against `/^-?\d+$/` + `Number.isSafeInteger` + `x,y >= 0, w,h >= 2` before generating FFmpeg `-vf` filter strings, and writes into isolated `mkdtemp` directories (`screenrec-mp4-`) using hardcoded filenames (`recording.input`, `recording.mp4`) removed in `finally`.
4. **Descriptor Hygiene & Package Ownership**: Non-essential file descriptors use `FD_CLOEXEC` when spawning child processes (only PipeWire FD and GStreamer/FFmpeg pipes are intentionally inherited), and `.deb` archives are packed with `dpkg-deb --build --root-owner-group`.
5. **Absence of HTTP Edge Protections**: Express leaves `X-Powered-By` enabled and implements no CORS headers, Content-Security-Policy middleware on `/api/*`, TLS, or request rate limiting.

---

## 9. External Integrations & Third-Party Services

The runtime applications make zero outbound cloud API, analytics, telemetry, license-check, or remote storage calls. All runtime integrations are local Linux OS subsystem bridges plus static build/hyperlink references:

| Integration / Target | Protocol / Mechanism | Purpose & Contract | Timeout / Fallback Behavior |
|---|---|---|---|
| `org.freedesktop.portal.Desktop` (`/org/freedesktop/portal/desktop`) | GIO Session `GDBusConnection` (`ScreenCast`, `Request`, `Session`) | Wayland screen/window consent picker and PipeWire FD acquisition | `10s`/`15s` D-Bus call timeout; `15s` Create/Select & `90s` Start signal timeouts; `2s` `Session.Close` rollback |
| PipeWire & PulseAudio (`pipewiresrc`, `pactl`, `pacat`) | Unix FD stream & CLI IPC | Video frames (`fd=<pw_fd> path=<node_id>`), sink/mic enumeration, `.monitor` keepalive | Gracefully degrades to silent video or `"No Microphone Detected"` if missing |
| X.Org / XWayland (`libX11`, `xwininfo`) | Xlib C calls & subprocess | `_NET_CLIENT_LIST` window scan, `XGrabKey` global `F9`/`F10`, X11 window picker fallback | `ignore_x11_grab_error` handler; `xwininfo` fallback if list empty |
| `systemd` / `elogind` (`systemctl --user`, `loginctl`) | Subprocess `stdout` parse | Display session discovery when GUI launch omits env vars | Optional fallback; `2500ms` timeout in Node `safeExec` |
| Desktop URI Launcher (`gtk_show_uri_on_window`) | GLib / Freedesktop (`file://<dir>`) | Opens saved MP4 parent folder from `Open Folder` button | Standard GTK error suppression (`NULL` `GError`) |
| Google Fonts (`fonts.googleapis.com`, `fonts.gstatic.com`) | HTML `<link rel="stylesheet">` (`index.html`) | Loads `Plus Jakarta Sans` and `JetBrains Mono` in web companion UI | Falls back to system UI/monospace stacks offline |
| GitHub Releases (`https://github.com/ddastoor/ScreenRec/releases/tag/v<ver>`) | Static outbound `<a>` hyperlinks (`TopBar`, `App`, `DebianReleasePanel`) | Links user to `.deb` download release page (no runtime API calls) | Informational hyperlink only |
| AI Studio Frame Manifest (`metadata.json`) | Static JSON (`requestFramePermissions`) | Declares `"microphone"` host permission hint | Passive metadata file |
| GitHub Actions CI & Release | `actions/checkout@v4`, `actions/setup-node@v4`, `actions/upload-artifact@v4`, `softprops/action-gh-release@v2` | Compiles C11/GTK3 binary on `ubuntu-22.04`, runs tests, publishes `.deb` + `SHA256SUMS.txt` | Triggered on `main`/`master`/`v*.*.*` pushes or manual dispatch |

---

## 10. Configuration, Environment Variables & Feature Flags

| Name | Source / File | Type | Required | Default Value | Exact Effect |
|---|---|---|---|---|---|
| `PORT` | `server.ts`, `.env.example` | Integer string | No | `3000` | HTTP port bound on `0.0.0.0` by `server.ts` |
| `NODE_ENV` | `server.ts`, `.env.example` | `'production'` or other string | No | `'development'` (via Vite branch when unset) | Serves `dist/` static SPA when `'production'`; otherwise attaches Vite dev middleware |
| `DISABLE_HMR` | `vite.config.ts` | `'true'` or other string | No | Unset (HMR enabled) | Disables Vite HMR when `'true'` |
| `XDG_SESSION_TYPE` | `native/src/core.c`, `native/src/main.c`, `src/server/systemProbe.ts` | String (`'wayland'`, `'x11'`) | No | Auto-probed | Forces or seeds Wayland vs X11 protocol detection; exported via `setenv` in native bootstrap |
| `WAYLAND_DISPLAY` | `native/src/core.c`, `native/src/main.c`, `src/server/systemProbe.ts` | String (e.g. `'wayland-0'`) | No | Scanned from `<XDG_RUNTIME_DIR>/wayland-*` | Identifies active Wayland compositor display; exported in native bootstrap |
| `DISPLAY` | `native/src/core.c`, `native/src/main.c`, `src/server/systemProbe.ts` | String (e.g. `':0'`) | No | Scanned from `/tmp/.X11-unix/X*` | Identifies X11 / XWayland display; exported in native bootstrap |
| `XDG_CURRENT_DESKTOP` | `native/src/core.c`, `src/server/systemProbe.ts` | String | No | `systemctl --user` value or `'Standard Linux Desktop'` | Populates `desktop_env` / `desktopEnvironment` label |
| `DESKTOP_SESSION` | `native/src/core.c`, `src/server/systemProbe.ts` | String | No | Empty / fallback | Secondary desktop environment label fallback |
| `SCREENREC_DETECTED_SESSION` | `src/server/systemProbe.ts` | String | No | Unset | Secondary override checked when `XDG_SESSION_TYPE` is unset in `systemProbe.ts` |
| `XDG_RUNTIME_DIR` | `native/src/core.c`, `src/server/systemProbe.ts` | Directory path | No | `/run/user/<uid>` or `/tmp/runtime-$USER` | Socket discovery root for `wayland-*`, `bus`, and `pulse/native` |
| `DBUS_SESSION_BUS_ADDRESS` | `native/src/core.c` | D-Bus address URI | No | `unix:path=<XDG_RUNTIME_DIR>/bus` | Ensures Portal D-Bus session connectivity when launched from GUI installers |
| `XDG_SESSION_ID` | `src/server/systemProbe.ts` | String | No | Unset | Avoids `loginctl list-sessions` scan if set during systemd session lookup |
| `PKEXEC_UID` / `SUDO_UID` | `native/src/core.c` | Numeric UID `>= 1000` | No | Unset | Target desktop user UID when dropping root privileges on launch |
| `HOME` / `USER` / `LOGNAME` | `native/src/core.c` | String | No | Resolved via `getpwuid()` | Restored/exported when dropping root or launching from minimal GUI environment |
| `SCREENREC_TEST_REGION` | `native/src/main.c` | String (`"x,y,w,h"` or `"WxH+X+Y"`) | No | Unset | Fallback region specification for `--gui-self-test` when `--test-region` is omitted |
| `XDG_CONFIG_HOME` / `TMPDIR` | GLib (`g_get_user_config_dir`, `g_get_tmp_dir`) | Directory path | No | `~/.config`, `/tmp` | Storage roots for `screenrec/shortcuts.conf` and `screenrec-active-<pid>.mp4` |
| `CC` / `PKG_CFG` | `native/Makefile` | Command string | No | `gcc` / `pkg-config` | Overridable C compiler and pkg-config tool in `make -C native` |
| `SCREENREC_VERSION` | `native/Makefile`, `native/src/core.h` | C string macro | No | `"2.2.1"` (via `package.json`) | Embedded native app version reported by `--version`, `--probe-json`, HeaderBar |
| `HAVE_X11` | `native/Makefile`, `native/src/core.c` | C preprocessor define | Yes (in build) | Defined (`-DHAVE_X11`) | Enables X11 `_NET_CLIENT_LIST` window scanning in `core.c` |
| `__APP_VERSION__` | `vite.config.ts`, `src/version.ts` | Compile-time JSON string | Yes (in Vite build) | `package.json` `version` (runtime fallback `'2.2.1'`) | Synchronized web UI version in `TopBar` badge and `App` footer |
| `--version` / `-v`, `--probe-json`, `--gui-self-test`, `--test-region` | `native/src/main.c` CLI | CLI flags | No | Normal GUI launch | Native CLI inspection and headless self-test modes |
| `toggle_record`, `toggle_pause`, `toggle_sys_audio`, `toggle_mic`, `toggle_cursor` | `~/.config/screenrec/shortcuts.conf` | GTK accelerator string | No | `F9`, `F10`, `<Alt>s`, `<Alt>m`, `<Alt>c` | Persistent native keyboard shortcut bindings |
| `screenrec.shortcuts.v1` | `window.localStorage` (`src/utils/shortcuts.ts`) | JSON object | No | `F9`, `F10`, `Shift+F9`, `Alt+S`, `Alt+M`, `Alt+C` | Persistent browser UI keyboard shortcut bindings |

---

## 11. Error Handling, Resilience & Observability

### Native C11 & GTK3 Resilience

- **Signal & Descriptor Safety**: `signal(SIGPIPE, SIG_IGN)` prevents write errors on `ffmpeg_stdin_fd` from crashing the UI. `O_NONBLOCK` `g_unix_fd_add` watchers continuously drain `gst_stderr_fd` and `ff_stderr_fd` (4096-byte buffer, last non-empty line stored in `last_capture_error`), avoiding pipe deadlock while recording.
- **Preflight & Rollback**: `sr_check_wayland_gstreamer_ready` verifies `gst-launch-1.0` and all 4 GStreamer elements (`pipewiresrc`, `videorate`, `videoconvert`, `matroskamux`) up front and displays an exact `sudo apt install` remediation hint in `status_label` if missing. Portal step failures automatically invoke `close_portal_session_sync`.
- **Finalize Watchdog Circuit Breaker (`main.c:1006`)**: Escalates every `800ms`: Tick 1 (`0.8s`) closes Portal session, `SIGTERM` GStreamer, `SIGINT` FFmpeg; Tick 3 (`2.4s`) `SIGKILL` GStreamer, `SIGTERM` FFmpeg; Tick 5 (`4.0s`) `SIGKILL` + `waitpid(pid, NULL, WNOHANG)`, closes pipes, stops `pacat`, resets `APP_STATE_IDLE`, and salvages `/tmp/screenrec-active-<pid>.mp4` if `st_size >= 64` bytes (otherwise displays error/timeout status).
- **Cross-Device Save & Diagnostic Telemetry**: `prompt_save_mp4_dialog` falls back from `rename()` to 64 KB chunked `copy_file_bytes()` + `unlink()` across mountpoints (`/tmp` tmpfs to `/home`). Startup GTK failure logs display/protocol env context to `stderr`; `--probe-json` emits machine-readable JSON diagnostics.

### Companion Node.js Server & React UI Resilience

- **Health & Subprocess Guards**: `GET /api/health` exposes cached startup protocol and version. `safeExec` in `systemProbe.ts` isolates every OS probe command with a `2500ms` timeout and returns `null` cleanly on error. `mp4Converter.ts` tears down temporary directories in `finally` regardless of FFmpeg success/failure and surfaces the last `400` characters of FFmpeg `stderr` inside HTTP `500` JSON responses (`{ error }`).
- **Frontend Recovery & Limits**:
  - `RecorderStudio` gracefully downgrades microphone failure during recording startup (shows warning `errorMessage` and records video without mic track).
  - Friendly actionable error explanation when `getDisplayMedia` rejects due to permissions/iframe cancellation, directing the user to **"Record Test Screen (Simulated Preview)"**.
  - `/api/convert-mp4` uploads use a `60000ms` `AbortController` timeout; on HTTP/timeout failure, state resets cleanly to `'idle'` without saving broken blobs.
  - `server.ts` logs startup OS, display label, and bound URL (`http://0.0.0.0:<port>`), and exits with code `1` on top-level `startServer()` promise rejection.

---

## 12. Build, Tooling, Testing & CI/CD Pipeline

### Exact Verification & Build Commands

```bash
# 1. Clean compile & test native C11 + GTK3 ELF binary + headless Xvfb self-test
make -C native clean && make -C native test

# 2. Typecheck TypeScript across src/, server.ts, tests/
npm run lint

# 3. Build production Vite React companion bundle (outputs to dist/)
npm run build

# 4. Build Debian multi-distro .deb package (outputs to dist-deb/screenrec_<ver>_amd64.deb)
npm run build:deb

# 5. Execute all 39 TypeScript/Node unit, HTTP/FFmpeg integration, UI SSR, and .deb E2E tests
npm test
```

### Automated Test Architecture & Suite Inventory

1. **Native C11 Unit Test Binary (`native/tests/test_native_core.c` — 6 test functions via `<assert.h>`)**:
   - `test_display_detection`: 7 synthetic scenarios verifying Wayland+XWayland priority, empty-env socket detection, explicit `XDG_SESSION_TYPE=x11` non-override rule on Wayland hosts, X11 sockets, `logind` fallbacks, and headless/`NULL` safety.
   - `test_region_normalization_and_parsing`: Drag orientation normalization, odd-to-even clamping, negative/screen-edge clamping, `16x16` min size, `"x,y,w,h"` & `"WxH+X+Y"` parsing, and invalid spec rejection.
   - `test_ffmpeg_argv_builders`: Validates X11 `x11grab` and Wayland `pipe:0` argv arrays across audio mixes, cursor flags, crop filters, `-shortest` placement, and `NULL` handling.
   - `test_audio_probing_and_fallbacks`: Isolated temp `PATH` and `XDG_RUNTIME_DIR` sandboxes with mocked `pactl` / sockets validating `.monitor` exclusion from mic lists and empty fallbacks.
   - `test_wayland_gstreamer_preflight`: Mock `PATH` scripts checking missing `gst-launch-1.0`, missing plugins (`pipewiresrc`, `matroskamux`), and real host readiness.
   - `test_shortcuts_and_formatting`: Validates `sr_format_duration`, all 4 `sr_make_default_mp4_filename` prefixes (`screen`, `window`, `tab`, `region`), `shortcuts.conf` round-trip persistence, and duplicate/empty key rejection.
2. **Native Headless GUI & X11grab Self-Test (`native/src/main.c --gui-self-test`, run under `Xvfb :96` and `:97`)**:
   - Verifies visibility, mapped state, and `>= 24x24` allocation for all 4 header window control buttons (`Minimize`, `Restore`, `Maximize`, `Close`), resizability, and programmatic maximize/restore/minimize state cycling.
   - Spawns dummy `sleep 30` child and drives 5 ticks of `on_finalize_watchdog_tick` to verify circuit-breaker reap and `APP_STATE_IDLE` reset.
   - Exercises all 4 target radios and mic toggle, captures GTK `GdkWindow` PNG (`verify_pixbuf_non_black` asserts bright pixel variety), injects synthetic reversed GDK pointer drag on `RegionOverlayCtx`, and records + inspects 2 live `x11grab` MP4 files (full `640x480` + region).
3. **Node Test Suite (`npm test` -> `npx --yes tsx --test src/utils/*.test.ts tests/*.test.ts` — 39 passing tests total across 6 files)**:
   - `src/utils/displayServer.test.ts` (9 tests): Wayland/X11/headless classification priority, `/etc/os-release` parsing, and capture pipeline string builders.
   - `src/utils/recorderConfig.test.ts` (6 tests): `getDisplayMedia` constraints, formatters, MP4/WebM MIME priority, region normalization, and source coordinate scaling.
   - `src/utils/shortcuts.test.ts` (5 tests): Key normalization, form-input suppression vs F1–F12 exemption, conflict rejection, JSON recovery, and Electron accelerator formatting.
   - `tests/server-and-mp4.test.ts` (7 tests): Host probe, `/api/health` & `/api/system-info` simulations, WebM+Opus -> H.264/AAC MP4, odd-dimension silent clip rounding, 4 rectangular crop & out-of-bounds cases, invalid payload/crop `400` rejections, and direct `convertBufferToMp4` validation.
   - `tests/web-ui.test.ts` (5 tests): React `renderToStaticMarkup` checks across all components (`App`, `RecorderStudio`, `RecordingsList`, `TopBar`, `ShortcutsPanel`, `DebianReleasePanel`), `dist/` bundle contract verification, and full E2E reversed-drag -> `normalizeRegionRect` -> `scaleRegionToSource` -> `POST /api/convert-mp4` exact `320x240` H.264 MP4 output.
   - `tests/debian-package.test.ts` (7 tests): Native C tests, POSIX macro audit (`_DEFAULT_SOURCE`, `_POSIX_C_SOURCE 200809L`, zero `_GNU_SOURCE`), HTTP `.deb` download & extraction verification (ELF 64-bit, `ldd`, `objdump -T` confirming `GLIBC <= 2.36`, zero `|` alternates or `libgtk-3-0t64`, MD5 sums, `postinst`, `--version`, Wayland `.lock` socket ignore, `--gui-self-test` + `--test-region` / `SCREENREC_TEST_REGION` with custom PNG IDAT inflater & Paeth unfilter), 4-target Xvfb `x11grab` MP4 capture (`screen`, `window`, `browser`, `region`), Wayland `I420`/`matroskamux` pipe regression (asserting `BGRx` fails + live infinite `lavfi` dual-sine `amix duration=first -shortest` terminates `< 6000ms`), CI workflow checks, and 4-way version synchronization audit.

### CI/CD Workflows & Workspace Release Automation

- **`.github/workflows/ci.yml` (`CI Test Suite`)**: Runs on `push` and `pull_request` for `main` and `master` on `ubuntu-22.04`; installs native C11/GTK3/X11/GStreamer/FFmpeg/Xvfb packages, Node.js 22 (`npm ci`), and runs `make -C native clean && make -C native test`, `npm run lint`, `npm run build`, `npm run build:deb` + `dpkg-deb` inspect, and `npm test`.
- **`.github/workflows/release.yml` (`Build & Publish Native GTK3 Debian (.deb) Release`)**: Uses `concurrency: { group: release-deb, cancel-in-progress: false }` and `permissions: contents: write` on `ubuntu-22.04` for `push` (`main`, `master`, tags `v*.*.*`) and `workflow_dispatch(release_tag)`. Enforces `package.json` `version === native/src/core.h` `SCREENREC_VERSION` and `TAG_NAME === v${PKG_VER}`, executes full native + JS + `.deb` verification suites, generates `SHA256SUMS.txt`, uploads workflow artifacts (`screenrec-debian-amd64-deb`), and publishes/updates GitHub Release `ScreenRec v<ver>` via `softprops/action-gh-release@v2` (`GITHUB_TOKEN`).
- **`GEMINI.md` Project Rule**: Workspace-local release discipline instructing agents completing code/project changes in `/home/dastoor/Projects/ScreenRec` to sync versions across `package.json`, `package-lock.json`, `src/version.ts`, `native/src/core.h`, and `README.md`, pass all native and npm verification checks, commit to `main`, push tag `v<ver>`, and verify GitHub Release `v<ver>`.

---

## 13. Known Constraints, Quirk Behaviors & Technical Debt

### Hardcoded Limits & Operational Thresholds

| Location | Limit / Constant | Exact Value |
|---|---|---|
| `native/src/core.h`, `core.c` | `SrAudioDevices.mic_sources`, `monitor_sources` array capacity | `16` entries (192 chars each) |
| `native/src/main.c` | `ScreenRecApp.windows` / `filtered_indices` capacity | `64` X11 windows |
| `native/src/core.c` | `_NET_CLIENT_LIST` max property length | `1024` longs (`XA_WINDOW`) |
| `native/src/core.c`, `main.c` | Minimum trackable X11 window / interactive region size | `80x60` px windows; `16x16` px interactive drag region (`>= 2x2` even FFmpeg output) |
| `native/src/wayland_portal.c` | Portal D-Bus call / response wait timeouts | `10s`/`15s` D-Bus calls; `15s` Create/Select signal; `90s` Start UI wait; `2s` `Session.Close` |
| `native/src/main.c` | Wayland finalize nudge & watchdog breaker | `450ms` post-GStreamer nudge; `5 x 800ms = 4.0s` watchdog |
| `native/src/main.c` | Minimum valid native MP4 file size for Save prompt | `64` bytes (`st.st_size >= 64`) |
| `src/server/createApp.ts` | `POST /api/convert-mp4` body upload limit & minimum bytes | `250mb` max; `32` bytes minimum |
| `src/server/mp4Converter.ts` | FFmpeg error `stderr` tail slice | Last `400` characters |
| `src/server/systemProbe.ts` | `safeExec` per-command execution timeout | `2500` ms |
| `src/components/RecorderStudio.tsx` | MediaRecorder timeslice, audio meter poll, upload timeout | `250` ms chunk interval; `120` ms meter poll; `60000` ms fetch abort timeout |
| `src/App.tsx` | Keyboard shortcut duplicate trigger debounce window | `140` ms |
| `scripts/build-deb.mjs` | Minimum `Installed-Size` fallback | `32` KB |
| `tests/debian-package.test.ts` | Maximum allowed ELF GLIBC version requirement | `GLIBC_2.36` |

### Verified Quirk Behaviors & Technical Debt

1. **Documentation Binary Size Skew (`README.md` vs `native/bin/screenrec`)**: `README.md` line 7 states `"~72 KB"`, whereas the compiled stripped x86-64 ELF binary `native/bin/screenrec` is `108,760` bytes (`~106.2 KB`).
2. **Double Startup Probe & Per-Request Sync Blocking (`server.ts`, `systemProbe.ts`, `createApp.ts`)**: `server.ts` calls `probeLinuxEnvironment()` twice on boot (once inside `createApiApp()` and once for logging). Every `GET /api/system-info` call—even with `?simulate=wayland|x11`—synchronously executes 4 to 6 `execFileSync` subprocesses on the Node event loop, and cache misses on `/api/package/deb*` run synchronous `gcc` and `dpkg-deb` calls.
3. **`process.cwd()`-Relative Watch Paths (`src/server/createApp.ts`)**: `ensureDebArtifact()` evaluates `watchFiles` relative to `process.cwd()` rather than repository `__dirname`, causing stale cache mtimes if `server.ts` is launched from outside the repository root.
4. **Production SPA Catch-All Shadows Unknown API Routes (`server.ts`)**: Under `NODE_ENV=production`, `app.use((_req, res) => res.sendFile(index.html))` matches unknown `/api/*` paths with `200 OK` HTML instead of `404` JSON.
5. **Unbounded `ffmpeg` Transcode Runtime & Missing Stream Error Listener**: `runFfmpeg` in `src/server/mp4Converter.ts` has no subprocess timeout and accumulates unrestricted `stderr` text in memory; `GET /api/package/deb` calls `fs.createReadStream(info.filePath).pipe(res)` without an `'error'` handler on the read stream.
6. **Hardcoded AppStream Release Date (`scripts/build-deb.mjs`)**: `screenrec.metainfo.xml` embeds static `<release version="<version>" date="2026-11-29"/>` regardless of actual build date.
7. **Web Pipeline Preview String Divergence (`src/utils/displayServer.ts`)**: `buildLinuxCapturePipelineSummary` renders informational CLI commands differing in minor flags from `native/src/core.c` and `native/src/main.c` (`amix=inputs=2:duration=longest` vs native `duration=first`, and omits native `videorate ! video/x-raw,framerate=30/1 ! queue` plus `-thread_queue_size 512`).
8. **Test Suite Build Ordering Constraint (`tests/web-ui.test.ts`)**: Running `npm test` fails on a clean checkout unless `npm run build` has already generated `dist/index.html` and `dist/assets/*.js`.
9. **Wayland Pause Semantics (`native/src/main.c`)**: Pressing Pause (`F10`) sends `SIGSTOP` to `gst-launch-1.0` and `ffmpeg` rather than dropping PipeWire frames cleanly, which stops frame polling while leaving OS audio/video sources running externally until `SIGCONT`.
10. **Partial/Missing Surfaces**: `window.screenRecDesktop` (`DesktopBridge`) has no runtime provider implementation inside this repo, and `native/bin/screenrec` ignores `--help` / `-h` (passing them to GTK instead of printing CLI usage).

### Active In-Code Task / Fixme / Hack Comment Markers

- **None observed in source tree** *(verified across all tracked files via recursive search excluding `node_modules`, `.git`, `dist`, `dist-deb`, and `package-lock.json`; `XXXXXX` strings in `native/tests/test_native_core.c:435,565` are `mkdtemp()` filename templates rather than marker comments)*.
