# Verified Test & Build Report — Recora v1.0.0

**Date Executed**: `2026-10-18`  
**Operating System**: Windows 10 / 11 (`x86_64`)  
**Project Root**: `f:\Softwares\Screen Recoder`  
**Application Version**: `1.0.0`

---

## 1. Summary of Executed Checks

| Check / Test Suite | Command Executed | Status | Duration |
| :--- | :--- | :--- | :--- |
| **Frontend Unit Tests (Vitest)** | `npm.cmd test` | **PASSED** (`3 passed`) | `1.54s` |
| **TypeScript Typecheck & Vite Build** | `npm.cmd run build` | **PASSED** (`0 errors`, `1,588 modules`) | `4.11s` |
| **Rust Hardware, Capture, Audio & Export Integration Tests** | `cargo test --manifest-path src-tauri/Cargo.toml -- --nocapture --test-threads=1` | **PASSED** (`2 passed, 0 failed`) | `12.42s` |
| **Tauri Production Desktop & Installer Build** | `npm.cmd run tauri build` | **PASSED** (`.exe`, NSIS `-setup.exe`, WiX `.msi`) | `1m 11s` |
| **Desktop Single-Instance & Clean Exit Verification** | Launch `Recora.exe` -> `CloseMainWindow()` -> Re-launch | **PASSED** (`0` lingering background processes) | `8.0s` |

---

## 2. Recorded Command Outputs

### 2.1 Frontend Unit Tests (`npm.cmd test`)
```text
> recora@1.0.0 test
> vitest run --dir src

 RUN  v2.1.9 F:/Softwares/Screen Recoder

 ✓ src/types.test.ts (3 tests) 4ms

 Test Files  1 passed (1)
      Tests  3 passed (3)
   Duration  1.54s
```

### 2.2 TypeScript Check & Production Bundle (`npm.cmd run build`)
```text
> recora@1.0.0 build
> tsc && vite build

vite v6.4.4 building for production...
transforming...
✓ 1588 modules transformed.
rendering chunks...
computing gzip size...
dist/index.html                   0.55 kB │ gzip:  0.36 kB
dist/assets/index-CqxYP0Cq.css   23.86 kB │ gzip:  5.23 kB
dist/assets/index-D_FF-AGa.js   248.02 kB │ gzip: 69.88 kB
✓ built in 4.11s
```

### 2.3 Rust Backend & Live Windows Capture/Audio/Export Pipeline (`cargo test`)
```text
running 2 tests
test tests::test_full_display_and_region_recording_and_export_pipeline ...
Full display recording verified: %LOCALAPPDATA%\Recora\temp\integration_tests\Recora_2026-10-18_04-33-39.mp4 (1336582 bytes, 1280x720 @ 30fps, encoder=h264_amf)
Application window recording verified: %LOCALAPPDATA%\Recora\temp\integration_tests\Recora_2026-10-18_04-33-46.mp4 (18677 bytes, 624x392)
Custom region recording verified: %LOCALAPPDATA%\Recora\temp\integration_tests\Recora_2026-10-18_04-33-47.mp4 (54805 bytes, exact 640x360)
Export verified: original=1336582 bytes, compressed=152245 bytes at "%LOCALAPPDATA%\\Recora\\temp\\integration_tests\\Recora_2026-10-18_04-33-39_smaller_043349.mp4"
ok

test tests::test_windows_hardware_and_ffmpeg_discovery ...
Detected monitors: [MonitorInfo { id: "65537", handle: 65537, name: "Display 1 (Primary) — 1920×1080", device_name: "\\\\.\\DISPLAY1", x: 0, y: 0, width: 1920, height: 1080, refresh_rate: 60, scale_factor: 1.25, is_primary: true }]
Detected 4 WASAPI audio endpoints
Verified encoder capabilities: EncoderCapabilities {
  ffmpeg_available: true,
  available_h264_encoders: ["h264_amf", "h264_mf", "libx264"],
  available_h265_encoders: ["hevc_amf", "libx265"],
  recommended_h264: "h264_amf",
  recommended_h265: Some("hevc_amf")
}
ok

test result: ok. 2 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 12.42s
```

---

## 3. Verified Functional Capabilities

- **Full Display Recording (`RecordingMode::Display`) + Pause/Resume + Audio (`AudioMode::SystemAndMic`)**:
  - Verified live in `test_full_display_and_region_recording_and_export_pipeline`: recorded 900ms, paused for 400ms, resumed for 900ms, muxed and validated playable MP4 (`1,336,582 bytes`, `1280x720 @ 30fps`, hardware encoder `h264_amf`).
- **Application Window Recording (`RecordingMode::Window`)**:
  - Verified live by spawning a Win32 `WS_OVERLAPPEDWINDOW` target window, discovering its `HWND` via `enumerate_windows()`, recording for 1,000ms, and validating the resulting MP4 (`18,677 bytes`, `624x392`).
- **Custom Area / Region Recording (`RecordingMode::Region`)**:
  - Verified live at `x=60, y=60, width=640, height=360` with exact cropped output resolution (`640x360`, `54,805 bytes`).
- **Post-Recording Compressed Export (`run_export_job`)**:
  - Verified live: compressed `1,336,582 bytes` original MP4 down to `152,245 bytes` (`88.6%` reduction) while preserving the original source file untouched on disk.
- **WASAPI Audio & Bluetooth Headset Discovery**:
  - Verified live discovery of WASAPI render/capture endpoints (`eMultimedia`, `eConsole`, and `eCommunications`) and 2.5-second hotplug polling.

---

## 4. Built Release Artifacts & SHA-256 Checksums

| File | Size | SHA-256 Checksum |
| :--- | :--- | :--- |
| `src-tauri/target/release/Recora.exe` | `30.2 MB` | `AF7E7C57DD4FFB969F390D26316CE5F1E8A188A9E9E168970A4630B21BB532B4` |
| `src-tauri/target/release/bundle/nsis/Recora_1.0.0_x64-setup.exe` | `6.78 MiB` | `22E105FBD5FFC093A22CA815CA0D75CAFBF8F3A37CE1378C33065AF0DE707457` |
| `src-tauri/target/release/bundle/msi/Recora_1.0.0_x64_en-US.msi` | `9.66 MiB` | `38F8A0FE280EEB4D9BF007120C3BC4C40EF8E1B1D94C1A56FD5636C1792BB351` |
