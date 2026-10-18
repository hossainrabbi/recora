# GitHub Release Checklist, Versioning Strategy & Publishing Guide

This document defines the release engineering workflow for publishing **Recora** on GitHub Releases.

---

## 1. Versioning Strategy (Semantic Versioning 2.0.0)

Recora follows **Semantic Versioning (`MAJOR.MINOR.PATCH`)** with `v`-prefixed Git tags (e.g., `v1.0.0`, `v1.1.0`, `v1.0.1`):

- **`MAJOR` (`X.0.0`)**: Breaking changes to saved settings schema (`settings.json`), minimum supported Windows build, or major architectural changes.
- **`MINOR` (`1.X.0`)**: New backward-compatible features (e.g., webcam overlay, annotation tools, new export formats, macOS/Linux backends).
- **`PATCH` (`1.0.X`)**: Bug fixes, audio/capture stability improvements, UI polish, and dependency updates.

### Files Where Version Must Stay Synchronized
Before tagging a release, update the version string in all three files:
1. `package.json` â†’ `"version": "X.Y.Z"`
2. `src-tauri/Cargo.toml` â†’ `version = "X.Y.Z"`
3. `src-tauri/tauri.conf.json` â†’ `"version": "X.Y.Z"`

---

## 2. Pre-Release Verification Checklist

Run through every item below before creating a release tag:

- [ ] **1. Version Sync**: `package.json`, `src-tauri/Cargo.toml`, and `src-tauri/tauri.conf.json` have the exact same version number.
- [ ] **2. Changelog Updated**: `CHANGELOG.md` has an entry for `[X.Y.Z] - YYYY-MM-DD` listing Added, Changed, Fixed, and Security items.
- [ ] **3. Secret & PII Scan**: No `.env`, `.pfx`, `.pem`, API keys, or hardcoded local usernames (`C:\Users\<name>`) are staged in `git status` / `git diff`.
- [ ] **4. Frontend Tests Pass**:
  ```powershell
  npm.cmd test
  npm.cmd run build
  ```
- [ ] **5. Backend Rust Tests Pass**:
  ```powershell
  cargo test --manifest-path src-tauri/Cargo.toml -- --nocapture --test-threads=1
  ```
- [ ] **6. Production Installer Build Succeeds**:
  ```powershell
  npm.cmd run tauri build
  ```
- [ ] **7. Smoke-Test Installed Binary on Windows**:
  - Install `src-tauri/target/release/bundle/nsis/Recora_X.Y.Z_x64-setup.exe`.
  - Launch `Recora` and verify:
    - Full Screen, App Window, and Custom Area previews load cleanly.
    - System Sound + Microphone recording starts (`F9`), pauses (`F10`), stops (`F9`), and produces a playable `.mp4` with synchronized audio.
    - Export / Compress creates a valid output file.

---

## 3. Publishing Windows Installers to GitHub Releases

### Option A: Automated Publishing via GitHub Actions (`.github/workflows/release.yml`)
1. Commit the version bump and `CHANGELOG.md`:
   ```powershell
   git add package.json src-tauri/Cargo.toml src-tauri/tauri.conf.json CHANGELOG.md
   git commit -m "chore(release): v1.0.0"
   ```
2. Create and push the annotated Git tag:
   ```powershell
   git tag -a v1.0.0 -m "Release v1.0.0"
   git push origin main --tags
   ```
3. The **Release Windows Installers** GitHub Actions workflow (`.github/workflows/release.yml`) will automatically:
   - Run frontend & Rust tests on `windows-latest`.
   - Build the NSIS setup installer (`.exe`), WiX installer (`.msi`), and standalone `Recora.exe`.
   - Generate `SHA256SUMS.txt` for all artifacts.
   - Create a **Draft GitHub Release** with all files attached.
4. Review the draft release on GitHub, paste the release notes from the template below, and click **Publish release**.

### Option B: Manual Upload from Local Build
If building locally on your Windows workstation:
1. Run `npm.cmd run tauri build`.
2. Generate SHA-256 checksums in PowerShell:
   ```powershell
   Get-FileHash `
     "src-tauri\target\release\bundle\nsis\Recora_1.0.0_x64-setup.exe", `
     "src-tauri\target\release\bundle\msi\Recora_1.0.0_x64_en-US.msi", `
     "src-tauri\target\release\Recora.exe" `
     -Algorithm SHA256 | ForEach-Object { "$($_.Hash.ToLower())  $(Split-Path $_.Path -Leaf)" } | Set-Content -Path "SHA256SUMS.txt"
   ```
3. Upload the `.exe` setup installer, `.msi` installer, `Recora.exe`, and `SHA256SUMS.txt` to a new GitHub Release.

### Note on Windows SmartScreen & Code Signing
- Unsigned Windows `.exe` and `.msi` installers will display a *"Windows protected your PC (Microsoft Defender SmartScreen)"* prompt (`More info` â†’ `Run anyway`) until signed with an Authenticode certificate.
- When budget/sponsorships allow, you can sign releases using **Azure Trusted Signing**, **SignPath.io (Free for qualifying Open-Source projects)**, or an OV/EV Code Signing Certificate via Tauri's `TAURI_SIGNING_PRIVATE_KEY` / Windows `signtool.exe` in CI Secrets (never commit certificates to Git).

---

## 4. Release Notes Template

Copy and customize the template below when publishing a GitHub Release:

```markdown
## Recora v1.0.0

A lightweight, native Windows 10/11 screen recorder built with Tauri 2, Rust, Windows Graphics Capture, Direct3D 11, WASAPI, and FFmpeg.

### Highlights
- **Full Screen, App Window & Custom Area Capture**: Native `Windows.Graphics.Capture` + D3D11 GPU cropping with self-excluding overlays.
- **Synchronized WASAPI Audio Engine**: Captures System Sound (Loopback) + Microphone simultaneously with automatic Bluetooth/USB headset hotplug detection and live level meters.
- **Hardware-Accelerated Encoding & 3-Mode Export**: Supports NVIDIA NVENC, AMD AMF, Intel QuickSync, Windows MediaFoundation, and CPU (`libx264`/`libx265`) with Original Remux, Compressed Presets, and Custom Export.
- **100% Free & Open-Source (MIT)**: Zero watermarks, zero time limits, zero telemetry.

### Downloads (Windows 10 1903+ & Windows 11 64-bit)
| File | Description |
| :--- | :--- |
| **`Recora_1.0.0_x64-setup.exe`** | **Recommended** Windows Setup Installer (NSIS) |
| **`Recora_1.0.0_x64_en-US.msi`** | Windows MSI Installer for system/enterprise deployment |
| **`Recora.exe`** | Standalone portable executable |
| **`SHA256SUMS.txt`** | SHA-256 checksums for verifying downloaded files |

> **Prerequisite:** Install FFmpeg once via PowerShell (`winget install Gyan.FFmpeg`) so Recora can encode and compress MP4/MKV videos.

### Support the Project
Recora is free and open-source software under the MIT License. If you find it useful, consider [sponsoring the project or hiring us for custom features/support](docs/SPONSORSHIP_AND_SUPPORT.md).
```
