# Contributing to Recora

Thank you for your interest in contributing to **Recora**! We are building a fast, lightweight, genuinely open-source Windows screen recorder with zero bloat, zero watermarks, and zero telemetry.

---

## 1. Code of Conduct

This project adheres to the [Contributor Covenant Code of Conduct](CODE_OF_CONDUCT.md). By participating, you are expected to uphold this code in all issues, pull requests, and discussions.

---

## 2. Development Environment Setup (Windows 10 / 11)

### Prerequisites
1. **Windows 10 (1903 / Build 18362+)** or **Windows 11 (64-bit)**.
2. **Node.js** `v18+` or `v20+` / `v24+` with `npm`.
3. **Rust Toolchain** (`stable`):
   - Install via [rustup.rs](https://rustup.rs).
   - Supported targets: `x86_64-pc-windows-msvc` (Visual Studio 2022 C++ Build Tools) or `x86_64-pc-windows-gnu` (LLVM-MinGW UCRT).
4. **FFmpeg**:
   - Install via WinGet:
     ```powershell
     winget install Gyan.FFmpeg
     ```
5. **Microsoft Edge WebView2 Runtime** (pre-installed on Windows 11 and modern Windows 10).

### Clone & Run Locally
```powershell
git clone https://github.com/hossainrabbi/recora.git
cd recora

# Install frontend dependencies
npm.cmd install

# Start Tauri development window with hot-reload
npm.cmd run tauri dev
```

---

## 3. Running Tests & Verification

Before opening a Pull Request, please run both the frontend and backend test suites and verify that they pass:

```powershell
# 1. Run TypeScript & Frontend Unit Tests (Vitest)
npm.cmd test

# 2. Verify Frontend Production Bundle & Typecheck
npm.cmd run build

# 3. Run Rust Backend Unit & Windows Integration Tests
cargo test --manifest-path src-tauri/Cargo.toml -- --nocapture --test-threads=1
```

---

## 4. Core Architectural Principles

When contributing features or bug fixes, please follow these core rules:
1. **Keep the Core 100% Free & Open-Source**: Never introduce paywalls, feature locks, watermarks, time limits, or license-key checks.
2. **Zero Telemetry & Local-First Privacy**: Never add analytics SDKs, crash-reporting trackers, or unrequested outbound network calls.
3. **Lightweight Performance**:
   - Do not poll the screen or open `IAudioClient` microphone streams continuously while the app is idle on the dashboard.
   - Always release `ID3D11Texture2D`, `Direct3D11CaptureFramePool`, `GraphicsCaptureSession`, and WASAPI COM interfaces cleanly when a recording stops.
4. **No Fake UI Controls**: Every button, toggle, and dropdown in the UI must be wired to a real Rust backend capability.

---

## 5. Pull Request Process & Licensing

1. Fork the repository and create a descriptive branch (`feat/audio-hotkey`, `fix/dpi-scaling`, etc.).
2. Keep pull requests focused on a single logical change.
3. Describe **how you tested** your changes on Windows 10/11 (e.g., monitor DPI scaling, Bluetooth headset vs. speakers, hardware encoder used).
4. **Inbound = Outbound Licensing**: By submitting a contribution, you agree that your contribution is licensed under the project's [MIT License](LICENSE).
