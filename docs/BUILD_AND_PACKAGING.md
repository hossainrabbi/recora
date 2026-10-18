# Build, Packaging, and Distribution Guide

## 1. Prerequisites on Windows 10 / Windows 11

- **Operating System**: Windows 10 (version 1903 / build 18362 or newer) or Windows 11 (64-bit).
- **Node.js**: v18+ or v24+ with `npm`.
- **Rust Toolchain**: `stable` (`rustc` + `cargo`).
  - Either `x86_64-pc-windows-msvc` (with Visual Studio C++ Build Tools) or `x86_64-pc-windows-gnu` (with LLVM-MinGW / MinGW-w64).
- **WebView2 Runtime**: Pre-installed on Windows 11 and modern Windows 10 systems.
- **FFmpeg**: Installed via WinGet (`winget install Gyan.FFmpeg`), available in system `PATH`, or bundled next to `Recora.exe` (or in `binaries/ffmpeg.exe`).

---

## 2. Development Workflow

### Install Frontend Dependencies
```powershell
npm.cmd install
```

### Run in Development Mode
```powershell
$env:Path = "$env:USERPROFILE\.cargo\bin;$env:USERPROFILE\.llvm-mingw\llvm-mingw-20261006-ucrt-x86_64\bin;" + $env:Path
npm.cmd run tauri dev
```

### Run Automated Windows Integration Tests
```powershell
$env:Path = "$env:USERPROFILE\.cargo\bin;$env:USERPROFILE\.llvm-mingw\llvm-mingw-20261006-ucrt-x86_64\bin;" + $env:Path
cargo test --manifest-path src-tauri/Cargo.toml -- --nocapture --test-threads=1
```

---

## 3. Production Build & Windows Installer Packaging

### Build Optimized Release Executable & Windows Installer (`.exe` NSIS / `.msi`)
```powershell
$env:Path = "$env:USERPROFILE\.cargo\bin;$env:USERPROFILE\.llvm-mingw\llvm-mingw-20261006-ucrt-x86_64\bin;" + $env:Path
npm.cmd run tauri build
```

### Output Locations
- **Standalone Release Executable**:
  `src-tauri/target/release/Recora.exe`
- **NSIS Windows Setup Installer (`.exe`)**:
  `src-tauri/target/release/bundle/nsis/Recora_1.0.0_x64-setup.exe`
- **Portable Distribution Package**:
  Place `Recora.exe` alongside `ffmpeg.exe` (or in `binaries/ffmpeg.exe`) in any folder. All settings and library metadata are stored locally in `%LOCALAPPDATA%\Recora`.
