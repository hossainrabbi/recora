# Recora â€” Architecture & Multimedia Pipeline

## 1. System Overview

**Recora** is a native, lightweight Windows 10/11 desktop screen recorder engineered with **Tauri 2**, **Rust**, **React + TypeScript**, **Windows Graphics Capture (`Windows.Graphics.Capture`)**, **Direct3D 11 (`ID3D11Device` / `ID3D11DeviceContext`)**, **Windows WASAPI Loopback & Capture**, and **FFmpeg**.

```mermaid
flowchart LR
    UI["React + TypeScript UI\n(Tauri 2 WebView2)"] <-->|Typed IPC Commands & Events| CMD["Tauri Commands\n(src-tauri/src/commands)"]
    CMD --> COORD["RecordingCoordinator\n(src-tauri/src/recording)"]
    CMD --> STORE["StorageManager\n(src-tauri/src/storage)"]
    CMD --> EXP["Export & Compression Engine\n(src-tauri/src/encoding)"]

    subgraph Native Capture & Audio Pipeline
        COORD --> WGC["WgcD3D11Capturer\n(Windows.Graphics.Capture + D3D11)"]
        WGC -->|CopySubresourceRegion GPU Crop| STAGING["ID3D11Texture2D\nCPU Read Staging"]
        COORD --> WASAPI_SYS["WASAPI Loopback Worker\n(eRender System Audio)"]
        COORD --> WASAPI_MIC["WASAPI Capture Worker\n(eCapture Microphone)"]
        CLOCK["PauseAwareClock\n(Monotonic Shared Clock)"] --> STAGING
        CLOCK --> MIXER["Synchronized 48kHz Stereo Mixer\n(.part_audio.wav)"]
        WASAPI_SYS --> MIXER
        WASAPI_MIC --> MIXER
    end

    STAGING -->|Raw BGRA Pipe| FFMPEG_LIVE["RealtimeVideoEncoder\n(NVENC / QSV / AMF / MF / libx264)"]
    FFMPEG_LIVE --> FINAL_MUX["Stream-Copy Faststart Finalizer\n(-c:v copy -c:a aac +faststart)"]
    MIXER --> FINAL_MUX
    FINAL_MUX --> MP4["Validated .mp4 / .mkv Output"]
```

---

## 2. Directory Structure

```text
â”œâ”€â”€ src/                                  # React + TypeScript Frontend
â”‚   â”œâ”€â”€ App.tsx                           # Main Studio Dashboard, Sources, Library & Settings
â”‚   â”œâ”€â”€ api.ts                            # Strongly-typed Tauri 2 IPC client
â”‚   â”œâ”€â”€ types.ts                          # Shared data contracts & i18n strings
â”‚   â”œâ”€â”€ index.css                         # Tailwind CSS dark productivity theme
â”‚   â””â”€â”€ components/
â”‚       â”œâ”€â”€ RegionSelectorOverlay.tsx     # Fullscreen DPI-aware Region Selector Overlay
â”‚       â”œâ”€â”€ RecordingIndicatorOverlay.tsx # Floating Recording Control Pill (WDA_EXCLUDEFROMCAPTURE)
â”‚       â””â”€â”€ ExportModal.tsx               # 3-Mode Export & Compression Engine UI
â”œâ”€â”€ src-tauri/                            # Rust Native Desktop Backend
â”‚   â”œâ”€â”€ Cargo.toml                        # Rust dependencies & Windows API features
â”‚   â”œâ”€â”€ tauri.conf.json                   # Tauri 2 window & bundler configuration
â”‚   â”œâ”€â”€ capabilities/default.json         # Minimal least-privilege Tauri 2 capabilities
â”‚   â””â”€â”€ src/
â”‚       â”œâ”€â”€ lib.rs                        # App builder, global hotkey listener, integration tests
â”‚       â”œâ”€â”€ main.rs                       # Windows subsystem entry point
â”‚       â”œâ”€â”€ capture/mod.rs                # WGC + Direct3D 11 + GDI screen/window/region capture
â”‚       â”œâ”€â”€ audio/mod.rs                  # WASAPI loopback, microphone capture, live level meters
â”‚       â”œâ”€â”€ encoding/mod.rs               # Hardware encoder probing, real-time pipe, 3-mode export
â”‚       â”œâ”€â”€ recording/mod.rs              # Session coordinator, frame pacing, disk space guard
â”‚       â”œâ”€â”€ storage/mod.rs                # Persistent settings.json and recordings.json
â”‚       â””â”€â”€ commands/mod.rs               # Validated Tauri IPC command handlers
â””â”€â”€ docs/                                 # Project Documentation
    â”œâ”€â”€ ARCHITECTURE.md                   # Multimedia pipeline & module design
    â”œâ”€â”€ BUILD_AND_PACKAGING.md            # Development & production build instructions
    â”œâ”€â”€ FFMPEG_LICENSING.md               # FFmpeg build & codec licensing documentation
    â””â”€â”€ TROUBLESHOOTING.md                # Common Windows capture, audio, and GPU solutions
```

---

## 3. Core Technical Subsystems

### A. Screen, Window, and Region Capture (`src-tauri/src/capture/mod.rs`)
1. **Per-Monitor DPI Awareness V2**: Calls `SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2)` on startup so all monitor coordinates, window rectangles, and custom region selections operate in exact physical pixels across mixed-DPI multi-monitor setups.
2. **Windows Graphics Capture (`IGraphicsCaptureItemInterop`) + Direct3D 11**:
   - Uses `CreateForMonitor(HMONITOR)` for display and single-monitor region capture, and `CreateForWindow(HWND)` for application-specific window capture.
   - Creates a hardware `ID3D11Device` (`D3D11_CREATE_DEVICE_BGRA_SUPPORT`) and `Direct3D11CaptureFramePool::CreateFreeThreaded`.
3. **GPU-Accelerated Region Cropping**:
   - When recording a custom rectangular region `(x, y, width, height)`, `ID3D11DeviceContext::CopySubresourceRegion` copies only the selected `D3D11_BOX` directly on the GPU into a staging texture of size `(width, height)` before mapping to CPU memory.
4. **Capture Exclusion (`WDA_EXCLUDEFROMCAPTURE`)**:
   - Both the fullscreen `region-selector` overlay window and the floating `recording-indicator` control bar invoke `SetWindowDisplayAffinity(hwnd, WDA_EXCLUDEFROMCAPTURE)` so they never appear in recorded output unless explicitly desired.

### B. Synchronized WASAPI Audio Pipeline (`src-tauri/src/audio/mod.rs`)
1. **System Audio Loopback**: Uses `IMMDeviceEnumerator` (`eRender`) initialized with `AUDCLNT_STREAMFLAGS_LOOPBACK | AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM | AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY` at 48,000 Hz stereo IEEE float.
2. **Microphone Capture**: Uses `IMMDeviceEnumerator` (`eCapture`) at 48,000 Hz stereo IEEE float with independent gain (`0%â€“200%`).
3. **Wall-Clock Silence Injection & Synchronization**:
   - WASAPI loopback stops emitting packets when Windows audio output is completely silent.
   - Our `run_synchronized_wav_mixer` thread is driven by the shared `PauseAwareClock` (the exact same monotonic clock driving video frame pacing) and automatically fills zero-valued PCM samples during silent intervals so audio and video never drift out of sync.

### C. Hardware Encoder Probing & Real-Time Encoding (`src-tauri/src/encoding/mod.rs`)
1. **Runtime Hardware Verification**: Probes `h264_nvenc`, `h264_qsv`, `h264_amf`, `h264_mf`, `libx264`, `hevc_nvenc`, `hevc_qsv`, `hevc_amf`, `hevc_mf`, and `libx265` by executing a 1-frame 128Ã—128 test encode at startup, caching only encoders that genuinely succeed on the current machine's GPU/CPU.
2. **Automatic Software Fallback**: If a hardware encoder fails during session startup, `RealtimeVideoEncoder` transparently falls back to `libx264` / `libx265`.
3. **Instant Stream-Copy Finalization**: When recording stops, video (`.part_video.mp4`) and synchronized audio (`.part_audio.wav`) are muxed via `-c:v copy -c:a aac -movflags +faststart`, completing finalization in `< 0.5s` without re-encoding video.

---

## 4. Video Editor (`src/editor`, `src-tauri/src/editor`)
- A project (media, tracks, items, keyframes) is defined in `src/editor/model.ts` and mirrored in `src-tauri/src/editor/model.rs`. **Timing and position formulas must stay identical in both**, otherwise the preview and the export differ.
- **Preview**: canvas 2D and WebGL2 (`engine.ts`, `fx.ts`) over HTML media elements. Files that cannot be played or searched quickly use a preview copy from `%LOCALAPPDATA%\Recora\editor-cache`.
- **Export**: one FFmpeg decoder per clip, a Rust compositor (`compositor.rs`), and one FFmpeg encoder (`render.rs`). Sound is mixed in `audio.rs`.
- Text is drawn by the frontend and colour grades are baked into lookup tables there, so both paths use the same pixels.
