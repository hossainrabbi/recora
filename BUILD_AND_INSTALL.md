# Build & Installation Guide — Recora v1.0.0

This document provides verified, step-by-step instructions for installing **Recora** as an end user and building the application and Windows installers from source on Windows 10 (1903+) and Windows 11 (64-bit).

---

## 1. End-User Installation (Windows 10 / 11 x64)

### Step 1: Install FFmpeg (Required External Encoder)
Recora uses an external `ffmpeg.exe` process for hardware-accelerated video encoding (`h264_mf`, `h264_nvenc`, `h264_amf`, `h264_qsv`, `libx264`, `libx265`) and post-recording export/compression.

Open **PowerShell** or **Command Prompt** and run:
```powershell
winget install Gyan.FFmpeg
```
*(Alternatively, download an FFmpeg build and place `ffmpeg.exe` either on your system `PATH` or directly in the same folder as `Recora.exe`.)*

### Step 2: Install or Run Recora
Choose one of the verified distribution formats from the [GitHub Releases](https://github.com/hossainrabbi/recora/releases) page or local build output:

1. **NSIS Windows Setup Installer (Recommended)**:
   - File: `Recora_1.0.0_x64-setup.exe`
   - Double-click to launch the setup wizard, or run silently via PowerShell:
     ```powershell
     Start-Process -FilePath .\Recora_1.0.0_x64-setup.exe -ArgumentList "/S" -Wait
     ```
2. **Enterprise WiX MSI Installer**:
   - File: `Recora_1.0.0_x64_en-US.msi`
   - Install interactively or silently via `msiexec`:
     ```powershell
     msiexec /i Recora_1.0.0_x64_en-US.msi /qn
     ```
3. **Standalone Executable**:
   - File: `Recora.exe` (`src-tauri/target/release/Recora.exe`)

---

## 2. Building From Source (Developer Environment)

### Required Tools
1. **Operating System**: Windows 10 (Version 1903 / Build 18362+) or Windows 11 (64-bit).
2. **Node.js & npm**: Node.js `v18+`, `v20+`, or `v24+` (verified with `npm`).
3. **Rust Toolchain**: Stable Rust (`1.80+` / `1.91+`) via [rustup.rs](https://rustup.rs).
   - Supported targets:
     - `x86_64-pc-windows-msvc` (with Visual Studio 2022 C++ Build Tools & Windows 10/11 SDK)
     - `x86_64-pc-windows-gnu` (with LLVM-MinGW UCRT `x86_64-w64-mingw32`)
4. **FFmpeg**: Installed on `PATH` (`winget install Gyan.FFmpeg`).
5. **Microsoft Edge WebView2 Runtime**: Pre-installed on Windows 11 and modern Windows 10 systems.

### Exact Build & Verification Commands

```powershell
# 1. Clone the repository
git clone https://github.com/hossainrabbi/recora.git
cd recora

# 2. Install frontend dependencies
npm.cmd install

# 3. Run frontend unit tests (Vitest)
npm.cmd test

# 4. Typecheck TypeScript and build the Vite production bundle
npm.cmd run build

# 5. Run Rust backend & live Windows capture/audio/export integration tests
cargo test --manifest-path src-tauri/Cargo.toml -- --nocapture --test-threads=1

# 6. Build the release executable and Windows installers (.exe NSIS + .msi WiX)
npm.cmd run tauri build
```

---

## 3. Verified Build Output Paths

After `npm.cmd run tauri build` completes, the following artifacts are generated:

| Artifact Type | Relative Path from Project Root |
| :--- | :--- |
| **Standalone Release Binary** | `src-tauri/target/release/Recora.exe` |
| **Windows NSIS Installer (`.exe`)** | `src-tauri/target/release/bundle/nsis/Recora_1.0.0_x64-setup.exe` |
| **Windows WiX Installer (`.msi`)** | `src-tauri/target/release/bundle/msi/Recora_1.0.0_x64_en-US.msi` |
| **Frontend Static Assets** | `dist/` (embedded automatically into `Recora.exe`) |
