<p align="center">
  <img src="docs/logo.png" alt="Recora Logo" width="112" height="112" />
</p>

<h1 align="center">Recora</h1>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-blue.svg" alt="License: MIT" /></a>
  <a href="#supported-platforms"><img src="https://img.shields.io/badge/Platform-Windows%2010%20%7C%2011%20(64--bit)-0078D6.svg" alt="Platform: Windows 10 / 11" /></a>
  <a href="#development-setup--build-commands"><img src="https://img.shields.io/badge/Built%20With-Tauri%202%20%2B%20Rust%20%2B%20React-orange.svg" alt="Framework: Tauri 2 + Rust + React" /></a>
</p>

**Recora** is a fast, lightweight, genuinely open-source Windows desktop screen recorder built with **Tauri 2**, **Rust**, **React + TypeScript**, **Tailwind CSS**, **Windows Graphics Capture (`Windows.Graphics.Capture`)**, **Direct3D 11**, **WASAPI Loopback & Microphone Capture**, and **FFmpeg**.

> **100% Free & Open-Source Forever:** Recora contains **no watermarks**, **no recording time limits**, **no paywalls**, **no license keys**, and **zero telemetry**. Every core feature is freely available under the [MIT License](LICENSE). Anyone can inspect, build, use, modify, and redistribute it under the MIT License terms. The project is sustained ethically through [voluntary sponsorships, donations, paid technical support, and custom development](#sponsorship-donations--paid-support).

---

## Screenshots

**Video Edit**: multi-track editor for any video, picture or sound

![Video editor](docs/screenshots/video-editor.png)

| Colour, Transitions & Animation | Editor Export |
| :---: | :---: |
| ![Colour looks](docs/screenshots/video-editor-colour.png) | ![Editor export](docs/screenshots/video-editor-export.png) |

| Projects (`Video Edit` Tab) | Recording Dashboard (`Record` Tab) |
| :---: | :---: |
| ![Projects](docs/screenshots/video-edit-tab.png) | ![Recording Dashboard](docs/screenshots/dashboard-record.png) |

| Audio & Video Quality Options | Saved Videos Library (`Videos` Tab) |
| :---: | :---: |
| ![Audio & Quality Options](docs/screenshots/region-and-audio-options.png) | ![Videos Library](docs/screenshots/videos-library.png) |

| 3-Mode Export & Compression |
| :---: |
| ![Export & Compression](docs/screenshots/export-compress.png) |

---

## Main Features (Verified in Code)

### 1. Native Screen, Window & Custom Region Capture (`src-tauri/src/capture/mod.rs`)
- **Full Screen Recording**: Multi-monitor aware with exact physical resolution, refresh rate, and Per-Monitor V2 DPI scaling support.
- **Application Window Recording**: Captures specific application windows using `IGraphicsCaptureItemInterop::CreateForWindow` with `PrintWindow(PW_RENDERFULLCONTENT)` fallback. Automatically detects DRM/protected windows (`GetWindowDisplayAffinity`) and gracefully handles minimized or closed windows without silently switching to full-screen capture.
- **Custom Area Recording**: Interactive region selection overlay with 8 resize handles, drag-to-move, pixel dimension badge, aspect-ratio presets (`1080p`, `720p`, `Square`, `16:9`, `16:10`, `4:3`, `9:16`), and hardware-accelerated cropping (`ID3D11DeviceContext::CopySubresourceRegion`).
- **Self-Excluding Overlays (`WDA_EXCLUDEFROMCAPTURE`)**: Region selectors and recording indicators are excluded from the captured video stream at the Windows DWM level.
- **Configurable Frame Rates & Resolutions**: `15`, `24`, `30`, and `60 FPS` at `Original Quality`, `4K (2160p)`, `2K (1440p)`, `1080p`, or `720p`.

### 2. Synchronized WASAPI Audio Engine (`src-tauri/src/audio/mod.rs`)
- **Four Audio Modes**:
  1. **System Sound + Microphone** (separate labeled MP4 audio tracks for video editors by default — `Track 1: System Audio`, `Track 2: Microphone` — so you can mute or remove either track independently in Premiere Pro, DaVinci Resolve, CapCut, etc.)
  2. **System Sound Only** (`WASAPI Loopback`)
  3. **Microphone Only**
  4. **No Audio**
- **Automatic Mid-Recording Disconnect Recovery**: If a microphone or Bluetooth headset disconnects and reconnects during a recording, Recora automatically re-initializes and reconnects every 350ms (falling back to the active default device when needed) so audio never dies mid-session.
- **Live Taskbar Recording Badge**: Shows a live circular count badge directly on the Windows taskbar app icon (`0`–`59s`, `1m+`, red while recording, amber when paused) plus a live window title timer.
- **Automatic Headphone & Headset Hotplug Detection**: Detects newly connected or disconnected Bluetooth/USB headsets and speakers automatically every 2.5 seconds without restarting the app.
- **Bluetooth Headset (`eCommunications`) & Multi-Endpoint Support**: Automatically resolves Bluetooth headset microphones alongside built-in laptop microphone arrays, with independent `0%–200%` volume sliders, a clean pre-amp boost for quiet Bluetooth HFP mics, and live audio level meters.
- **Sample-Accurate A/V Sync**: Uses a shared pause-aware clock and a silent WASAPI keep-alive renderer so system sound and voice stay synchronized across silent gaps and pause/resume cycles.

### 3. Hardware-Accelerated Encoding & 3-Mode Export Center (`src-tauri/src/encoding/mod.rs`)
- **Hardware & CPU Encoders**: Runtime 1-frame verification for **H.264** (default) and **H.265/HEVC** across:
  - **NVIDIA NVENC** (`h264_nvenc`, `hevc_nvenc`)
  - **AMD AMF** (`h264_amf`, `hevc_amf`)
  - **Intel QuickSync** (`h264_qsv`, `hevc_qsv`)
  - **Windows MediaFoundation** (`h264_mf`, `hevc_mf`)
  - **CPU Fallback** (`libx264`, `libx265`)
- **Three Post-Recording Export Modes**:
  1. **Original / Source Quality**: Instant stream-copy remux (`-c copy`) with zero re-encoding quality loss, or true `CRF 0` lossless export.
  2. **Compressed Video**: One-click `Smaller File`, `Balanced`, and `High Quality` presets with estimated output file size, live progress bar, elapsed time, and safe cancellation.
  3. **Custom Export**: Choose `MP4` or `MKV` container, video codec (`H.264` / `H.265`), resolution, FPS, bitrate/CRF, and audio codec (`AAC`, `Opus`, `MP3`, `Copy`, `Mute`).

### 4. Multi-Track Video Editor: `Video Edit` Tab (`src/editor`, `src-tauri/src/editor`)
- **Edits any file**: import or drag in videos, pictures, GIFs and audio from anywhere on the PC, not only Recora recordings.
- **Timeline**: unlimited video and audio tracks, split, razor, trim, ripple, snapping, markers, undo/redo, and separate cutting of picture and sound.
- **Animation**: keyframes with easing, transitions, in/out animations, speed, reverse and freeze frame.
- **Picture**: colour grading, `.cube` LUTs, green screen, masks, blend modes, adjustment layers, and blur/pixelate/spotlight areas.
- **Text and captions**: styled titles (Bangla and other scripts included), SRT import/export, automatic captions, offline text to speech.
- **Sound**: waveforms, fades, EQ, noise reduction, ducking and silence removal.
- **Export**: `MP4`, `MKV`, `GIF`, `MP3` and `WAV`. All work happens on your PC.

---

## Supported Platforms & Platform Limitations

| Operating System | Architecture | Status | Capture & Audio Stack |
| :--- | :--- | :--- | :--- |
| **Windows 11** (All versions) | `x64` (`x86_64`) | **Full Support (Primary)** | `Windows.Graphics.Capture` + `D3D11` + `WASAPI` |
| **Windows 10** (Version 1903 / Build 18362+) | `x64` (`x86_64`) | **Full Support** | `Windows.Graphics.Capture` + `D3D11` + `WASAPI` |
| **macOS** (Intel & Apple Silicon) | `x64` / `ARM64` | **Packaging Ready (Beta Setup)** | `.dmg` workflow & storage paths ready; native `ScreenCaptureKit` / `CoreAudio` capture backend pending |
| **Linux** (Ubuntu / Debian / Arch / etc.) | `x64` (`x86_64`) | **Packaging Ready (Beta Setup)** | `.deb` & `.AppImage` workflow & storage paths ready; native `PipeWire` / `XDG Desktop Portal` capture backend pending |

> **Platform Status Note:** The React/TypeScript frontend, storage paths (`%LOCALAPPDATA%\Recora`, `~/Library/Application Support/Recora`, `~/.local/share/Recora`), and FFmpeg pipeline are cross-platform ready. Native screen and audio capture (`src-tauri/src/capture/mod.rs` and `src-tauri/src/audio/mod.rs`) currently uses Windows APIs (`Win32`, `D3D11`, `Windows.Graphics.Capture`, `WASAPI`). Use **Windows 10/11** for full live screen & audio recording today; macOS and Linux installers are prepared for upcoming native capture backends.

---

## Privacy & Data Handling (Verified Implementation)

Based on the verified source code in `src-tauri/src/` and `src/`:
- **100% Offline & Local-Only**: Recora makes **zero** outbound network requests, includes **no** analytics or telemetry SDKs, and requires **no** user account or login.
- **Local File Storage**:
  - Recorded videos are saved directly to your chosen output folder (default: `%USERPROFILE%\Videos\Recora`).
  - Application settings (`settings.json`), library index (`recordings_library.json`), thumbnails, and temporary encoding buffers are stored strictly on your local machine under `%LOCALAPPDATA%\Recora`.
- **Microphone & Screen Access**: Screen and audio capture only run when explicitly triggered by the user (or during a user-initiated audio level check) and are immediately released when recording stops or the application closes.

---

## Installation (Easy Step-by-Step Guide)

> **Tip:** Always download from the [**GitHub Releases (Latest)**](https://github.com/hossainrabbi/recora/releases/latest) page. If a release was published just a few minutes ago and you only see `Source code (zip)` under **Assets**, wait a few minutes for GitHub Actions to finish attaching the installer files.

---

### Windows 10 / 11 (Full Support — Recommended)

#### Step 1: Install FFmpeg (Required)
Recora uses FFmpeg to save, mux, and export your videos. Open **PowerShell** or **Command Prompt** and run:
```powershell
winget install Gyan.FFmpeg
```
*(After installing, close and reopen Recora if it was already open. Alternatively, place `ffmpeg.exe` in the same folder as `Recora.exe` or in your system `PATH`.)*

#### Step 2: Download & Install Recora
From the [**Releases**](https://github.com/hossainrabbi/recora/releases/latest) page, pick **one** of these options:
- **Recommended Installer (`.exe`)**: Download `Recora_<version>_x64-setup.exe` → double-click → follow the setup steps.
- **Enterprise Installer (`.msi`)**: Download `Recora_<version>_x64_en-US.msi` → double-click to install (ideal for managed/IT devices).
- **Portable (No Install)**: Download `Recora.exe` → put it in any folder → double-click to run directly.

#### First Launch Note (SmartScreen)
If Windows shows **"Windows protected your PC"** (because community builds are unsigned):
1. Click **More info**
2. Click **Run anyway**

#### Where Your Files Are Saved (Windows)
- **Videos**: `%USERPROFILE%\Videos\Recora`
- **Settings & Temp Data**: `%LOCALAPPDATA%\Recora`

---

### macOS (Intel & Apple Silicon — Packaging Ready)

> **Heads up:** macOS installer packaging (`.dmg`) is configured via GitHub Actions, while native live screen/audio capture (`ScreenCaptureKit` / `CoreAudio`) is still being implemented. Full recording works on Windows today.

#### Step 1: Install FFmpeg (via Homebrew)
Open **Terminal** and run:
```bash
brew install ffmpeg
```

#### Step 2: Install the `.dmg`
1. Download `Recora_<version>_*.dmg` from [**Releases**](https://github.com/hossainrabbi/recora/releases/latest).
2. Double-click the `.dmg` file to open it.
3. Drag **Recora** into the **Applications** folder.
4. Launch **Recora** from **Applications** or Spotlight.

#### First Launch Note (macOS Gatekeeper)
Because community builds are not Apple-notarized yet, if macOS says *"Recora cannot be opened because the developer cannot be verified"*:
- **Option A**: Right-click `Recora.app` → click **Open** → click **Open** again.
- **Option B**: Or run in Terminal:
  ```bash
  xattr -cr /Applications/Recora.app
  ```

#### Where Your Files Are Saved (macOS)
- **Videos**: `~/Movies/Recora`
- **Settings & Temp Data**: `~/Library/Application Support/Recora`

---

### Linux (Ubuntu / Debian / Other Distros — Packaging Ready)

> **Heads up:** Linux installer packaging (`.deb` and `.AppImage`) is configured via GitHub Actions, while native live screen/audio capture (`PipeWire` / `XDG Desktop Portal`) is still being implemented. Full recording works on Windows today.

#### Step 1: Install FFmpeg
Open your terminal and install FFmpeg for your distro:
```bash
# Ubuntu / Debian
sudo apt update && sudo apt install -y ffmpeg

# Fedora
sudo dnf install -y ffmpeg

# Arch Linux
sudo pacman -S ffmpeg
```

#### Step 2: Install Recora (Choose One)

**Option A — Debian / Ubuntu (`.deb`):**
```bash
sudo apt install ./Recora_<version>_amd64.deb
```

**Option B — Any Linux Distro (`.AppImage`, No Install):**
```bash
chmod +x Recora_<version>_amd64.AppImage
./Recora_<version>_amd64.AppImage
```

#### Where Your Files Are Saved (Linux)
- **Videos**: `~/Videos/Recora`
- **Settings & Temp Data**: `~/.local/share/Recora` (or `$XDG_DATA_HOME/Recora`)

---

## Keyboard Shortcuts

You can customize shortcuts anytime in **Settings → Keyboard Shortcuts**:

| Shortcut | Action |
| :--- | :--- |
| `F9` | Start / Stop Recording (global) |
| `F10` | Pause / Resume Recording (global) |
| `F11` | Push-to-Talk (hold to unmute mic while enabled) |
| `Esc` | Cancel Area Selection / Close Video Player & Trim Modal |

> **Tip:** To launch Recora with a custom Windows keyboard shortcut, right-click the **Recora** Desktop or Start Menu shortcut → **Properties** → **Shortcut key** (e.g., `Ctrl + Alt + R`) → **OK**.

---

## Development Setup & Build Commands

### Prerequisites
1. **Windows 10 (1903+)** or **Windows 11 (64-bit)**
2. **Node.js** `v18+` / `v20+` / `v24+` with `npm`
3. **Rust Toolchain** (`stable`) — install via [rustup.rs](https://rustup.rs)
   - Supports both `x86_64-pc-windows-msvc` (Visual Studio 2022 C++ Build Tools) and `x86_64-pc-windows-gnu` (LLVM-MinGW)
4. **FFmpeg** installed on `PATH` or via `winget install Gyan.FFmpeg`

### Exact Commands to Run, Test, and Build

```powershell
# 1. Clone the repository
git clone https://github.com/hossainrabbi/recora.git
cd recora

# 2. Install frontend dependencies
npm.cmd install

# 3. Run in development mode (launches native desktop window with hot reload)
npm.cmd run tauri dev

# 4. Run frontend unit tests (Vitest)
npm.cmd test

# 5. Build frontend production assets & verify TypeScript types
npm.cmd run build

# 6. Run Rust backend unit & Windows integration tests
cargo test --manifest-path src-tauri/Cargo.toml -- --nocapture --test-threads=1

# 7. Build production Windows executable & installers (.exe NSIS + .msi WiX)
npm.cmd run tauri build
```

> **Important Note:** Recora is a native Windows desktop application. Always run it via `npm.cmd run tauri dev` or the compiled `Recora.exe` desktop app rather than opening `http://localhost:1420` in a standard web browser.

### Building the Windows Installer & Output Locations
Running `npm.cmd run tauri build` compiles the frontend and Rust backend in release mode and packages both Windows installers automatically:
- **Standalone Executable**: `src-tauri/target/release/Recora.exe`
- **NSIS Setup Installer (`.exe`)**: `src-tauri/target/release/bundle/nsis/Recora_3.0.0_x64-setup.exe`
- **WiX Installer (`.msi`)**: `src-tauri/target/release/bundle/msi/Recora_3.0.0_x64_en-US.msi`

See [`BUILD_AND_INSTALL.md`](BUILD_AND_INSTALL.md) for detailed step-by-step build instructions and [`TEST_REPORT.md`](TEST_REPORT.md) for verified test outputs.

---

## Troubleshooting & Known Limitations

- **External FFmpeg Dependency**:
  - Recora does not bundle `ffmpeg.exe` inside the installer to keep the binary lightweight and avoid GPL/LGPL static bundling complications. If `ffmpeg.exe` is not installed on your system `PATH` or next to `Recora.exe`, recording and export will prompt you to install FFmpeg (`winget install Gyan.FFmpeg`).
- **Windows SmartScreen Warning on Unsigned Builds**:
  - Community builds that are not signed with an Extended Validation (EV) / OV Authenticode certificate may display a Windows Defender SmartScreen prompt (`More info` -> `Run anyway`) on first installation.
- **Bluetooth Headphone / Headset Not Showing or Silent**:
  - Recora automatically scans for newly connected audio devices every 2.5 seconds. You can also click **Options -> Refresh Audio** at any time.
  - Keep **Microphone Device** and **System Speaker / Headphones** set to **Auto / Default** to automatically capture both Bluetooth `eCommunications` headset mics and active stereo output endpoints.
- **"No Active Microphone Input Device Found"**:
  - Check **Windows Settings -> Privacy & security -> Microphone** and ensure **Let desktop apps access your microphone** is enabled.
- **Protected / DRM Window Cannot Be Selected**:
  - Windows blocks screen capture for DRM-protected browser tabs (e.g., streaming services) and security dialogs using `SetWindowDisplayAffinity`. Recora labels these windows `[Protected]`.

For detailed solutions, see [`docs/TROUBLESHOOTING.md`](docs/TROUBLESHOOTING.md).

---

## Reporting Bugs & Contributing

- **Report a Bug**: Open a [Bug Report Issue](https://github.com/hossainrabbi/recora/issues/new?template=bug_report.md) with your Windows version, build number, and steps to reproduce.
- **Request a Feature**: Open a [Feature Request Issue](https://github.com/hossainrabbi/recora/issues/new?template=feature_request.md).
- **Contribute Code or Docs**: Read [`CONTRIBUTING.md`](CONTRIBUTING.md) for development setup, coding standards, and pull request guidelines.

---

## Roadmap

- [x] **v1.0.0**: Full Screen, Application Window, and Custom Region capture with D3D11 + Windows Graphics Capture
- [x] **v1.0.0**: WASAPI Loopback + Microphone audio mixing with Bluetooth headset hotplug detection
- [x] **v1.0.0**: Hardware-accelerated H.264/H.265 encoding (NVENC, AMF, QSV, MediaFoundation) + 3-mode Export Center
- [ ] **v1.1.0**: Optional webcam picture-in-picture (PiP) overlay and keystroke/mouse click highlight visualizer
- [ ] **v1.2.0**: Optional bundled LGPL FFmpeg sidecar downloader in Settings
- [ ] **v2.0.0**: Community-contributed macOS (`ScreenCaptureKit`) and Linux (`PipeWire`) capture backends

---

## Sponsorship, Donations & Paid Support

**Recora** is maintained by [**Hossain Rabbi (@hossainrabbi)**](https://github.com/hossainrabbi) and contributors, and will always remain **100% free and open-source software** under the [MIT License](LICENSE). We never lock features behind license keys, subscriptions, watermarks, or telemetry.

If Recora saves you or your organization time, you can support ongoing development through:

1. **Individual Sponsorships & Donations (Placeholders — Pending Maintainer Activation)**:
   - **GitHub Sponsors**: `[PLACEHOLDER: Enable at https://github.com/sponsors/hossainrabbi after verifying regional payout support]`
   - **Open Collective**: `[PLACEHOLDER: https://opencollective.com/recora]`
   - **Ko-fi / Buy Me a Coffee**: `[PLACEHOLDER: Insert verified donation link]`
2. **Corporate Sponsorships**:
   - Logo placement in this `README.md` and release notes, plus prioritized bug triage.
3. **Paid Technical Support & Custom Development**:
   - Available for organizations needing custom enterprise features, white-label internal builds, Intune/MSI deployment assistance, or dedicated support SLAs.
   - **Contact**: Reach out via GitHub profile [**@hossainrabbi**](https://github.com/hossainrabbi) (`hossainrabbi259@gmail.com`).

See [`docs/SPONSORSHIP_AND_SUPPORT.md`](docs/SPONSORSHIP_AND_SUPPORT.md) for full details and country payout verification guidelines.

---

## Documentation & Governance

- [Build & Install Guide](BUILD_AND_INSTALL.md)
- [Verified Test Report](TEST_REPORT.md)
- [Release Notes (v1.0.0)](RELEASE_NOTES.md)
- [Architecture Overview](docs/ARCHITECTURE.md)
- [Release Checklist & Versioning Strategy](docs/RELEASE_CHECKLIST.md)
- [FFmpeg & Codec Licensing Guide](docs/FFMPEG_LICENSING.md)
- [Sponsorship & Paid Support Plan](docs/SPONSORSHIP_AND_SUPPORT.md)
- [Troubleshooting Guide](docs/TROUBLESHOOTING.md)
- [Contributing Guidelines](CONTRIBUTING.md)
- [Code of Conduct](CODE_OF_CONDUCT.md)
- [Security Policy](SECURITY.md)
- [Third-Party Notices](THIRD_PARTY_NOTICES.md)
- [Changelog](CHANGELOG.md)

---

## License

Licensed under the [MIT License](LICENSE). See [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) for third-party dependency and FFmpeg licensing notices.
