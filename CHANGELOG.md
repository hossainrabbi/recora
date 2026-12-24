# Changelog

All notable changes to **Recora** will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

---

## [3.0.0] - 2026-12-24

The Studio Editor is replaced by a new multi-track video editor. It opens any video, picture or sound file, not only Recora recordings.

### Added — video editor
- **Any media**: import or drag in videos, pictures, GIFs, music and voice files from anywhere. Projects save themselves and can be reopened from the new **Video Edit** tab.
- **Real cutting, sound included**: split, razor, trim, ripple delete, move, copy/paste and snapping. Picture and sound can be unlinked, and Alt+click selects just one of them.
- **Tracks**: as many video and audio tracks as needed, with show, mute, solo, lock, volume and ducking per track.
- **Animation**: keyframes with easing for position, scale, rotation, opacity and volume; 12 transitions; animate-in and animate-out presets.
- **Picture**: crop, masks, blend modes, green screen, colour grading, looks, `.cube` LUTs, sharpen, vignette, grain, and an adjustment layer for everything below it.
- **Privacy tools**: blur, pixelate and spotlight areas that can be animated.
- **Text**: styled titles including Bangla, shapes, SRT import/export, automatic captions and offline text to speech.
- **Sound**: waveforms, fades, EQ, noise reduction, loudness levelling and removal of silent parts.
- **Speed**: 0.1x to 10x, reverse and freeze frame.
- **Export**: MP4, MKV, GIF, MP3 or WAV, all or part of the timeline, with a choice of size, frame rate and quality, plus single pictures.

### Changed
- Files the preview cannot play smoothly get a small preview copy in the background. Exports always use the original file.
- Unsaved drafts from the old Studio Editor are not carried over. Recordings and exported videos are untouched.

## [2.3.0] - 2026-12-24

A reliability release: recordings that could be lost no longer are, and Studio Editor exports now match what the editor shows.

### Fixed — recordings
- **Opening Recora a second time no longer kills the first one.** The running window was never recognized, so the second launch force-closed it, even in the middle of a recording. It now comes to the front instead.
- **Crash recovery now works.** The working file is readable up to the last two seconds after a crash or power cut (it used to be unreadable), and recovered videos have sound, the right length and the right size.
- **A failed save keeps your data.** If saving fails (full disk, for example), the captured streams are kept for Recover instead of being deleted, and the error is shown.
- **Existing videos are never overwritten.** A filename pattern without `{time}` used to replace the previous recording; now you get `name (2).mp4`. Names also use local time instead of UTC.
- Video is no longer cut short when an audio track is slightly shorter.
- Quitting while a recording is being saved waits for it to finish, and a quick double start can no longer leave a second recording running unseen.
- If the encoder stops unexpectedly, the recording ends with a message and everything up to that point is saved.
- The live preview no longer makes the Recora window flicker in recordings.

### Fixed — Studio Editor and exports
- **Blur, text and zoom stay on the right moment** after cutting, speeding up, reversing or freezing clips. Privacy blurs could previously slide off what they were hiding.
- **Cut Silence** cuts picture and sound together; it used to shorten only the sound and lose sync.
- **Merge** handles clips with different sizes, frame rates and audio, and includes the microphone track.
- **Zoom** goes to its focus point (it always zoomed to the top left), and every zoom is applied, not just the first.
- **Auto-ducking** exports work, and lower the music under speech.
- Text and watermarks may contain `'`, `:`, `%`, `[ ]` and so on, and Bangla, Hindi and other Indic scripts are displayed properly.
- Sound stays in sync after freeze frames and is reversed with reversed clips. Mixed tracks keep their loudness.
- Exports no longer hang on FFmpeg 9.1 when mono sound starts after a silent stretch.
- Small blur boxes no longer make the export fail. LUT and subtitle files work from any folder.
- Drafts save every setting, including color, effects and audio.

### Fixed — app
- **Screenshots are full-resolution PNG** (they were 640 px wide JPEGs).
- The drawing overlay is transparent instead of covering the screen, and the webcam, drawing and keystroke overlays can be moved and receive events.
- Muting the microphone from the floating bar no longer resets your volume levels.
- NVIDIA encoders are detected on cards that reject very small test frames, and a newly installed FFmpeg is found without a restart.
- Folder and file dialogs handle Bangla and other non-English paths. Voiceover text with curly quotes works.
- Settings and the video list are written atomically. An unreadable file is kept as `.corrupt`, and videos on an unplugged drive return when it is reconnected.

### Added
- 21 automated tests, most of which render real clips and check the resulting picture and sound.

---

## [1.24.0] - 2026-12-24

### Added
- **Bespoke Custom UI Component Library (`src/components/ui.tsx`, `src/index.css`)**:
  - Replaced native checkboxes, selects, and plain range sliders across the **Record**, **Options**, **Export**, and **Settings** screens with custom **`<ToggleSwitch>`**, **`<SegmentedControl>`**, **`<CustomSelect>`** (with upward `placement="up"` support), **`<CustomSlider>`**, **`<SettingRow>`**, **`<Kbd>`** keycaps, and animated 5-bar **`<AudioMeterBars>`**.
- **Auto Live Screen Preview (`src/App.tsx`)**:
  - Automatically updates the Record preview every `750ms` (with `inFlight` overlap protection and visibility pause), plus a **`Live` / `Paused`** toggle pill.
- **Auto-Save Last Used Settings (`src/App.tsx`)**:
  - Remembers last used mode, FPS, resolution, quality preset, audio mode, separate tracks, noise suppression, auto loudness, countdown, auto-stop, and cursor preferences via `localStorage`.

### Fixed
- **Eliminated 22×/sec Shortcut Disk I/O (`src-tauri/src/lib.rs`, `src-tauri/src/commands/mod.rs`)**:
  - Cached `ShortcutSettings` inside `AppState` instead of calling `load_settings()` (and `create_dir_all`) every `45ms` in the global shortcut thread.
- **Reduced Idle Background Polling (`src/App.tsx`)**:
  - Scoped audio device polling (`4s`) and audio level sampling to visible `Record` tab only, and memoized Videos library search & total size calculations with `useMemo`.
- **Bottom Dropdown Clipping, Modal `Escape` Key & Overlay Sync (`src/components/ui.tsx`, `src/App.tsx`, `src-tauri/src/commands/mod.rs`)**:
  - Fixed Options drawer dropdown clipping via `placement="up"`, added `Escape` closing for Video Player and Quick Trim modals, and synced `Cam` / `Draw` / `Keys` toolbar states when closed from inside overlay windows.

---

## [1.23.0] - 2026-12-24

### Added
- **Video Speed Controller (`0.5×` – `2.0×` Export)** (`src-tauri/src/encoding/mod.rs`, `src/components/ExportModal.tsx`): Adjust playback speed with natural audio pitch via FFmpeg `setpts` + `atempo`.
- **Vertical `9:16` Shorts / Reels Export**: One-click `1080×1920` export with blurred background and sharp centered foreground.
- **Silence Remover / Auto Jump-Cut**: Trims long dead-air silent pauses automatically via FFmpeg `silenceremove`.
- **Text Watermark Overlay Export**: Burns a crisp subtle text watermark badge into any corner (`BR`, `BL`, `TR`, `TL`).
- **Custom Accent Color** (`src/App.tsx`, `src/index.css`): Choose between **Rose**, **Blue**, **Emerald**, **Amber**, or **Violet** in **Settings** (persisted via `localStorage`).

---

## [1.22.0] - 2026-12-24

### Added
- **Smart Zoom Focus Export (`src-tauri/src/encoding/mod.rs`, `src-tauri/src/commands/mod.rs`, `src/components/ExportModal.tsx`)**:
  - Zoom into any focal point (**Center**, **Top Left**, **Top Right**, **Bottom Left**, **Bottom Right**) at **1.25× – 2.0×** using Lanczos scaling while keeping original dimensions and all separate PC/Mic audio tracks intact.
- **Offline Auto-Subtitle (`.srt`) Generation (`src-tauri/src/encoding/mod.rs`, `src-tauri/src/commands/mod.rs`, `src/components/ExportModal.tsx`)**:
  - Automatically detects local `whisper-cli.exe` (whisper.cpp) or `whisper` (OpenAI Whisper CLI), extracts the Microphone track as 16kHz mono WAV, and generates a `.srt` subtitle file right beside the recording.

---

## [1.21.0] - 2026-12-23

### Added
- **Live Keystroke & Mouse Click Overlay (`src/components/KeystrokeOverlay.tsx`, `src-tauri/src/commands/mod.rs`, `src/App.tsx`)**:
  - Added a **`Keys`** toggle button in the Record toolbar that displays a draggable floating pill showing pressed shortcuts (`Ctrl + C`, `Enter`, `F1–F12`, etc.) and Left/Right mouse clicks live in your tutorial recordings.
  - Zero extra Rust crates required — uses Windows `GetAsyncKeyState` only while the overlay is open.

---

## [1.20.0] - 2026-12-23

### Added
- **Screen Drawing / Annotation Overlay (`src/components/ScreenDrawOverlay.tsx`, `src-tauri/src/commands/mod.rs`, `src/App.tsx`)**:
  - Added a **`Draw`** toggle button in the Record toolbar that launches a transparent fullscreen annotation canvas directly over your screen.
  - Supports **Pen**, **Highlighter**, **Rectangle**, 5 colors, **Undo**, **Clear All**, and **`Esc`** to close.

---

## [1.19.0] - 2026-12-23

### Added
- **Floating Webcam Overlay (Picture-in-Picture) (`src/components/WebcamOverlay.tsx`, `src-tauri/src/commands/mod.rs`, `src/App.tsx`)**:
  - Added a one-click **`Cam`** toggle button in the Record toolbar that launches a draggable, resizable, always-on-top live webcam bubble (automatically captured on screen recordings just like Loom).
  - Hover over the webcam bubble to switch between **Circle / Rounded Square**, **Flip Horizontally**, or **Close**.

---

## [1.18.0] - 2026-12-23

### Added
- **Floating Mini Control Bar (`src-tauri/src/commands/mod.rs`, `src/components/RecordingIndicatorOverlay.tsx`)**:
  - Automatically displays a sleek, draggable, always-on-top mini control pill during recording (excluded from the captured video via `WDA_EXCLUDEFROMCAPTURE`).
  - Features live elapsed timer, PC audio meter, live **Mic mute/unmute**, **Pause / Resume**, and **Stop & Save**.
  - Added a **Show floating mini control bar while recording** toggle inside **Settings**.

---

## [1.17.0] - 2026-12-23

### Added
- **Built-in Video Player Modal (`src/App.tsx`, `src-tauri/tauri.conf.json`, `src-tauri/Cargo.toml`)**:
  - Enabled Tauri `protocol-asset` so clicking any recording thumbnail or **Play** opens a sleek in-app video player right inside Recora.
  - Includes instant actions right below the player: **Trim**, **Export**, **Folder**, and **Open Externally**.

---

## [1.16.0] - 2026-12-23

### Added
- **YouTube Chapter Marker Export (`src/types.ts`, `src/App.tsx`)**:
  - Added `formatYouTubeChapters()` (with unit tests) and a one-click **`Copy Chapters`** button in the post-recording banner whenever chapter markers were pinned with **Flag**. Automatically prepends `00:00 Start` for YouTube compatibility.
- **Low Disk Space Warning & Free Space Display (`src/App.tsx`)**:
  - Displays a proactive amber warning banner when less than `2.0 GB` of disk space remains in your recordings folder, and shows live free disk space inside **Settings → System Status**.

---

## [1.15.0] - 2026-12-23

### Added
- **Auto-Update Checker (`src/App.tsx`, `src/types.ts`)**:
  - Checks GitHub Releases (`hossainrabbi/recora`) silently on startup and displays a non-intrusive download banner when a newer release is available. Also adds a **Check Updates** button in **Settings**.
- **Push-to-Talk & Global Hotkey Options (`src-tauri/src/lib.rs`, `src-tauri/src/storage/mod.rs`, `src/App.tsx`)**:
  - Optional Push-to-Talk mode (`F11`, `F12`, `F6`, `Ctrl+Shift+M`): hold the key to unmute the microphone live during recording, release to mute.
- **Live Recording Chapter Markers (`src/App.tsx`)**:
  - Drop timestamped chapter marker pins with a **Flag** button during active recording.

---

## [1.14.0] - 2026-12-23

### Added
- **System Tray Icon (`src-tauri/src/lib.rs`, `src-tauri/Cargo.toml`)**:
  - Enabled Tauri `tray-icon` with quick menu actions: **Show Recora**, **Start / Stop Recording (F9)**, **Pause / Resume (F10)**, **Open Videos Folder**, and **Quit Recora**. Left-clicking the tray icon restores and focuses Recora.
- **Instant Screenshot Capture (`src-tauri/src/commands/mod.rs`, `src/App.tsx`)**:
  - Added a one-click **Camera** icon next to Refresh in the source toolbar that captures your active screen/window/area (excluding Recora itself) and saves it straight to your output folder.
- **Audio Auto-Loudness Normalizer (`src-tauri/src/encoding/mod.rs`, `src/App.tsx`)**:
  - Added an **Auto loudness (loudnorm)** toggle that applies FFmpeg `loudnorm=I=-16:TP=-1.5:LRA=11` broadcast loudness normalization (can be combined with Mic noise suppression).
- **One-Click Recording Profiles (`src/App.tsx`)**:
  - Added quick preset buttons inside **Options**: **YouTube 1080p60**, **Tutorial + Voice**, and **Compact 720p**.

---

## [1.13.0] - 2026-12-23

### Added
- **Auto-File Naming Pattern (`src-tauri/src/recording/mod.rs`, `src-tauri/src/storage/mod.rs`, `src/App.tsx`)**:
  - Customize recorded filenames in **Settings** using `{date}`, `{time}`, `{mode}`, `{fps}`, and `{res}` tokens (default: `Recora_{date}_{time}`).
- **Mic Noise Suppression (`src-tauri/src/encoding/mod.rs`, `src/App.tsx`)**:
  - Optional toggle in the **Options** drawer that applies FFmpeg's `highpass=f=80,afftdn=nf=-25` voice cleanup filter exclusively to the Microphone track (reducing fan hum and static hiss without affecting PC audio).

---

## [1.12.0] - 2026-12-23

### Added
- **Crash Recovery (`src-tauri/src/commands/mod.rs`, `src/App.tsx`)**:
  - Startup no longer wipes orphaned `rec_*_video.mp4` temp streams automatically.
  - Detects interrupted recordings on launch and presents a one-click **Recover** / **Discard** banner that remuxes the video and matching audio tracks into a playable MP4 in your recordings library.

---

## [1.11.0] - 2026-12-23

### Added
- **Recording Countdown (`3s` / `5s`) (`src/App.tsx`, `src-tauri/src/storage/mod.rs`)**:
  - Optional countdown overlay with a **Cancel** button before recording begins.
- **Auto-Stop Recording Timer (`5m` / `15m` / `30m` / `1h` / `2h`) (`src/App.tsx`, `src-tauri/src/storage/mod.rs`)**:
  - Automatically stops and saves the recording once the configured duration limit is reached.

---

## [1.10.0] - 2026-12-23

### Added
- **Quick Audio Extraction (MP3 / WAV) (`src-tauri/src/encoding/mod.rs`, `src-tauri/src/commands/mod.rs`, `src/components/ExportModal.tsx`)**:
  - Extract PC/System audio or Microphone audio separately as crisp **192kbps MP3** or **48kHz PCM WAV** directly from the Export panel.
- **Animated GIF Export (`src-tauri/src/encoding/mod.rs`, `src-tauri/src/commands/mod.rs`, `src/components/ExportModal.tsx`)**:
  - One-click **Export as Animated GIF (720p • 12 FPS)** using a two-pass FFmpeg `palettegen`/`paletteuse` filtergraph for sharp, compact GIFs.

---

## [1.9.0] - 2026-12-23

### Added
- **Built-in Quick Trim / Cut Editor (`src-tauri/src/encoding/mod.rs`, `src-tauri/src/commands/mod.rs`, `src/App.tsx`)**:
  - Added a **Trim** (`Scissors`) button on every video card in the **Videos** library.
  - Losslessly cuts start/end timestamps using FFmpeg stream copy (`-map 0 -c copy`) in seconds, keeping the original recording untouched and preserving all separate PC & Mic audio tracks.

---

## [1.8.1] - 2026-12-23

### Fixed
- **Windows Process Loopback COM Handler Compilation (`src-tauri/src/audio/mod.rs`)**:
  - Replaced `#[implement]` macro with a lightweight manual `IActivateAudioInterfaceCompletionHandler_Vtbl` implementation so Window-only audio capture compiles cleanly without extra `windows` crate features.

---

## [1.8.0] - 2026-12-23

### Added
- **Per-Window (Application-Only) Audio Capture (`src-tauri/src/audio/mod.rs`, `src-tauri/src/recording/mod.rs`)**:
  - When recording in **Window** mode on Windows 10 (build 20348+) / Windows 11, Recora now uses native **Windows Process Loopback Capture** (`ActivateAudioInterfaceAsync` with `VIRTUAL_AUDIO_DEVICE_PROCESS_LOOPBACK` and `PROCESS_LOOPBACK_MODE_INCLUDE_TARGET_PROCESS_TREE`).
  - Only the selected window's process tree audio is recorded — audio from other apps, browser tabs, music players, or system notifications is excluded while you continue working in other windows.
  - Because video capture uses `Windows.Graphics.Capture` directly on the target `HWND`, switching focus or covering the window with other apps continues recording the target window cleanly.
  - Includes automatic reconnect on disconnect and graceful fallback to standard system loopback on older Windows versions.

---

## [1.7.0] - 2026-12-23

### Added
- **Live Mid-Recording Mic & PC Sound Mute/Unmute (`src/App.tsx`)**:
  - You can now toggle **Microphone** and **PC Sound** ON/OFF live **during** an active recording without stopping or disconnecting the audio device.
  - Muting sets the live gain to exact digital silence (`0.0`) while keeping the WASAPI capture thread alive and synchronized — unmuting restores full, clear audio instantaneously with zero reconnect delay.
  - Automatically respects mute state when adjusting volume sliders mid-recording.

### Changed
- **Blinking Red Taskbar Recording Dot (`src-tauri/src/lib.rs`)**:
  - Replaced the tiny unreadable text badge on the 16×16 Windows taskbar overlay icon with a crisp, unmistakable **blinking red dot** while recording (alternating every 650ms) and a **solid amber dot** while paused.
  - The exact elapsed timer (`● 01:23 — Recora` / `⏸ 01:23 — Recora`) remains visible in the window title on taskbar hover and Alt+Tab.
- **Complete Neutral Desktop UI Redesign (`src/App.tsx`, `src/index.css`)**:
  - Redesigned Recora with a clean, flat **Linear / Raycast-style neutral charcoal palette** (`#0b0b0d`, `#131316`, `#242429` hairline borders) and a slim **left vertical sidebar** (`Record`, `Videos`, `Settings`, `Open Folder`, live status pill).
  - Removed heavy radial glow smudges and glassmorphic clutter in favor of crisp native desktop polish.

---

## [1.6.1] - 2026-12-23

### Fixed
- **Event Listener Leak & Duplicate Shortcut Trigger (`src/App.tsx`)**: Fixed the Tauri event listener `useEffect` that was missing its `[]` dependency array (causing all 7 listeners to tear down and re-register every 180ms during recording). Listeners now register once using refs and safely unsubscribe on unmount.
- **Temporary File Cleanup on Mux Error (`src-tauri/src/recording/mod.rs`)**: Ensured temporary video and audio WAV files are always removed even if FFmpeg muxing fails.
- **Videos Library Empty Search State (`src/App.tsx`)**: Added a clean empty-state message with a **Clear Search** button when a search query matches no videos.

---

## [1.6.0] - 2026-12-23

### Changed
- **Unified Glassmorphic Design Across All Screens (`src/components/ExportModal.tsx`, `src/App.tsx`)**:
  - Upgraded the Export & Compression view to use `.glass-panel` cards, color-coded active mode tabs (blue / emerald / purple), `tabular-nums` size estimates, and smooth fade-in transitions.
  - Added a subtle ambient rose glow to the app backdrop while recording is active and polished notification toasts with frosted glass blur.

---

## [1.5.0] - 2026-12-23

### Added
- **Live Audio Activity Indicators (`src/App.tsx`)**: Added compact live level bars inside the `PC Sound` and `Mic` buttons while recording so you can confirm both tracks are capturing at a glance.
- **Videos Library Search & Total Size (`src/App.tsx`)**: Added instant filename search and a compact total count + disk usage summary badge.
- **Settings System Status & Maintenance Card (`src/App.tsx`)**: Displays `Recora v1.5.0`, live FFmpeg status, active GPU encoder, and a one-click **Clean Temp Files** button.

### Fixed
- **Release Workflow Name Encoding (`.github/workflows/release.yml`)**: Fixed the UTF-8 em-dash mojibake (`â€”` → `—`) in the GitHub Actions workflow title.

### Changed
- **Documentation (`README.md`)**: Updated feature documentation to cover separate multi-track audio recording, automatic mid-recording reconnect, and the live taskbar recording count badge.

---

## [1.4.0] - 2026-12-23

### Changed
- **Modern Glassmorphic UI & UX Polish (`src/index.css`, `src/App.tsx`)**:
  - Added layered dark ambient canvas lighting, translucent frosted glass panels (`.glass-panel`, `.glass-bar`), subtle inner top highlights, and crisp focus rings.
  - Added a live **glowing recording border** around the preview stage (rose while recording, amber when paused), a **`REC • LIVE`** / **`PAUSED`** corner pill, and a compact resolution/FPS badge.
  - Upgraded the **Start Recording** and **Stop & Save** buttons with a luminous crimson gradient, inline shortcut badge (`F9`), and tactile press animations.
  - Added smooth fade-in transitions, hover card elevation, and subtle thumbnail zoom in the **Videos** library.

---

## [1.3.0] - 2026-12-23

### Changed
- **Simplified, Minimal UI (`src/App.tsx`)**:
  - Streamlined top navigation to just **3 essential tabs**: `Record`, `Videos`, and `Settings` (Export/Compress opens directly from any video card with a `← Back to Videos` button).
  - Replaced the 3 large capture mode cards and separate source bar with a **single compact row** (`Screen | Window | Area` + source picker + refresh icon), giving much more space to the live preview.
  - Simplified the bottom control dock to only the essentials: **PC Sound**, **Mic**, **More**, and the **Record / Stop** button — moving Resolution, FPS, Quality, audio devices, volumes, cursor, and separate tracks toggles neatly into the collapsible **More** drawer.

---

## [1.2.0] - 2026-12-23

### Added
- **Live Taskbar Recording Count Badge (`src-tauri/src/lib.rs`)**:
  - While recording, Recora now renders a live circular badge overlay directly on top of the app icon in the Windows taskbar (red while recording, amber while paused) showing the elapsed recording count (`0`–`59` seconds, `1m`–`59m`, `1h+`).
  - Also updates native badge count (`set_badge_count`) on supported OSes and updates the window title (`● 00:12 — Recora` / `⏸ 00:12 — Recora`) for taskbar hover previews and Alt+Tab.
  - Runs on a lightweight background Rust thread so the count continues updating smoothly even when Recora is minimized to the taskbar.

---

## [1.1.1] - 2026-12-23

### Fixed
- **Automatic WASAPI Audio Reconnect on Mid-Recording Disconnect (`src-tauri/src/audio/mod.rs`)**:
  - Previously, if a microphone or headset/speaker disconnected mid-recording (e.g. Bluetooth headset powered off or USB mic unplugged), `GetNextPacketSize()` returned an error and permanently exited the capture thread — causing both PC and mic audio to stay silent even after reconnecting.
  - Capture workers now automatically recover and reconnect every 350ms, cleanly handling `GetNextPacketSize()`, `GetBuffer()`, and loopback keepalive renderer disconnects.
  - Tracks currently active device IDs per flow (`active_sys_ids`, `active_mic_ids`) so reconnect falls back to the current system default endpoint without double-capturing any device, and seamlessly re-attaches when the original device returns.
  - Clears disconnect warnings automatically once audio resumes.

---

## [1.1.0] - 2026-12-23

### Added
- **Separate Multi-Track Audio Recording (`src-tauri/src/audio/mod.rs`, `src-tauri/src/encoding/mod.rs`, `src-tauri/src/recording/mod.rs`)**:
  - Enabled by default when recording **System Sound + Microphone**: PC/system audio and microphone are now written to separate synchronized 48kHz WAV tracks and muxed as distinct labeled AAC streams inside the MP4 container (`Track 1: System Audio`, `Track 2: Microphone`).
  - Video editors (Premiere Pro, DaVinci Resolve, CapCut, Filmora, Kdenlive, etc.) automatically load system sound and microphone on **separate timelines**, allowing you to mute, remove, or edit either track independently.
  - Added a **Separate PC & Mic tracks (editors)** toggle in the Recorder **Options** drawer and in **Settings** (`separate_audio_tracks`, defaults to `true`, backward-compatible with existing `settings.json`).
  - Added a `2 Audio Tracks` badge on multi-track recordings in the **Videos** library.

### Fixed
- **Export Multi-Track Preservation (`src-tauri/src/encoding/mod.rs`)**:
  - Updated FFmpeg export/remux commands to use `-map 0` (stream copy) and `-map 0:v:0 -map 0:a?` (re-encode) so all separate audio tracks are preserved during export and compression instead of dropping Track 2.

---

## [1.0.0] - 2026-10-18

### Added
- **Native Windows Screen & Window Capture Engine (`src-tauri/src/capture/mod.rs`)**:
  - Full display recording with multi-monitor enumeration, native resolution, refresh rate, and Per-Monitor V2 DPI scaling support.
  - Application-specific window capture via `Windows.Graphics.Capture` (`IGraphicsCaptureItemInterop::CreateForWindow`) with `PrintWindow(PW_RENDERFULLCONTENT)` fallback.
  - Automatic detection of DRM/protected windows (`GetWindowDisplayAffinity`) and graceful handling when target windows are minimized or closed mid-recording.
  - Custom rectangular region recording with GPU-accelerated cropping (`ID3D11DeviceContext::CopySubresourceRegion`) and an interactive region selector overlay (`16:9`, `16:10`, `4:3`, `1:1`, `9:16` presets + 8 resize handles).
  - Self-exclusion from capture (`SetWindowDisplayAffinity(..., WDA_EXCLUDEFROMCAPTURE)`) so region overlays and recording indicators never pollute the output video.
- **Synchronized WASAPI Audio Engine (`src-tauri/src/audio/mod.rs`)**:
  - 4 audio modes: **System + Microphone**, **System Audio Only (WASAPI Loopback)**, **Microphone Only**, and **No Audio**.
  - Automatic hotplug detection every 2.5 seconds for newly connected Bluetooth/USB headsets and speakers without restarting the app.
  - Smart resolution of Windows Bluetooth headset microphones (`eCommunications` role) alongside `eConsole` devices, plus multi-endpoint auto-capture in Default mode.
  - Silent shared-mode keep-alive renderer on loopback endpoints to maintain continuous 48kHz timing across silent intervals.
  - Independent `0%â€“200%` live volume sliders, microphone pre-amp boost for quiet Bluetooth HFP microphones, and real-time audio level meters.
- **Hardware-Accelerated Encoding & 3-Mode Export Center (`src-tauri/src/encoding/mod.rs`)**:
  - Runtime hardware encoder probing and verification for **H.264** and **H.265/HEVC** across NVIDIA NVENC (`h264_nvenc`, `hevc_nvenc`), AMD AMF (`h264_amf`, `hevc_amf`), Intel QuickSync (`h264_qsv`, `hevc_qsv`), Windows MediaFoundation (`h264_mf`, `hevc_mf`), and CPU fallback (`libx264`, `libx265`).
  - **Option 1 â€” Original / Source Quality**: Instant stream-copy remux (`-c copy`) without re-encoding, or true `CRF 0` lossless export.
  - **Option 2 â€” Compressed Video**: `Smaller File`, `Balanced`, and `High Quality` presets with output file size estimation, live progress bar, elapsed time, and safe cancellation.
  - **Option 3 â€” Custom Export**: Full control over container (`MP4` / `MKV`), video codec, resolution (`Source`, `4K`, `1440p`, `1080p`, `720p`, `480p`), frame rate (`15`, `24`, `30`, `60` FPS), bitrate/CRF, and audio codec (`AAC`, `Opus`, `MP3`, `Copy`, `Mute`).
- **Clean, Minimal Dark Desktop UI (`src/App.tsx`)**:
  - Streamlined 4-tab layout (`Record`, `Videos`, `Export / Compress`, `Settings`) with one-click recording, global keyboard shortcuts (`F9` Start/Stop, `F10` Pause/Resume), local video library with thumbnails, inline rename/delete, and persistent local settings (`%LOCALAPPDATA%\Recora`).
- **Windows Packaging & Toolchain Reliability**:
  - Configured `.cargo/config.toml` with `--cfg windows_raw_dylib` to ensure clean COFF import table generation when linking with `llvm-mingw` / `ld.lld`.
  - Automated NSIS (`.exe`) and WiX (`.msi`) Windows installer packaging.
