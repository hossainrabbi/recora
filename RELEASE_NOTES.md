# Recora v1.0.0 — Official Release Notes

**Recora v1.0.0** is the first stable open-source release of **Recora**, a fast, lightweight Windows 10/11 desktop screen recorder built with **Tauri 2**, **Rust**, **React + TypeScript**, **Windows Graphics Capture (`Windows.Graphics.Capture`)**, **Direct3D 11**, **WASAPI**, and **FFmpeg**.

> **100% Free & Open-Source (MIT License):** No watermarks, no recording duration limits, no license keys, no subscriptions, and zero telemetry.

---

## Highlights & New Features

- **Native Screen, Window & Custom Area Capture**:
  - Record full displays (`Full Screen`), specific application windows (`Window`), or custom cropped regions (`Custom Area`) with 8-handle interactive resizing and aspect-ratio presets (`1080p`, `720p`, `Square`, `16:9`, `16:10`, `4:3`, `9:16`).
  - Self-excluding capture overlays (`WDA_EXCLUDEFROMCAPTURE`) prevent recording indicators and selection overlays from appearing inside your video.
- **Synchronized WASAPI Audio Engine (Bluetooth & USB Headset Ready)**:
  - Record **System Sound + Microphone**, **System Sound Only**, **Microphone Only**, or **No Audio**.
  - Automatic 2.5-second hotplug detection for newly connected Bluetooth/USB headphones and microphones (`eConsole`, `eMultimedia`, and `eCommunications`).
  - Independent `0%–200%` volume sliders, live audio level meters, and a silent WASAPI keep-alive renderer for drift-free audio/video synchronization across silent gaps and pause/resume cycles.
- **Hardware-Accelerated Encoding & 3-Mode Export Center**:
  - Automatic runtime verification and selection of hardware encoders (**NVIDIA NVENC**, **AMD AMF**, **Intel QuickSync**, **Windows MediaFoundation**) with automatic fallback to `libx264` / `libx265`.
  - Built-in **Export / Compress** workflow with **Original Quality** (`-c copy` lossless stream remux), **Compressed Presets** (`Smaller File`, `Balanced`, `High Quality`), and **Custom Export** (`MP4`/`MKV`, `H.264`/`H.265`, `AAC`/`Opus`/`MP3`).
- **Clean, Minimalist User Interface**:
  - Streamlined 3-tab layout (`Record`, `Videos`, `Export`) with one-click source cards, expandable `Options` panel, global keyboard shortcuts (`Ctrl+Shift+R`, `Ctrl+Shift+P`), and single-instance window focus protection.

---

## System Requirements

- **OS**: Windows 10 (Version 1903 / Build 18362+) or Windows 11 (64-bit `x64`).
  - *Note: macOS and Linux are not currently supported as the capture and audio engines use native Windows D3D11/WGC/WASAPI APIs.*
- **FFmpeg**: Required on system `PATH` or placed next to `Recora.exe`:
  ```powershell
  winget install Gyan.FFmpeg
  ```

---

## Downloads & SHA-256 Checksums (Windows x64)

| Asset | Description | Size | SHA-256 Checksum |
| :--- | :--- | :--- | :--- |
| **`Recora_1.0.0_x64-setup.exe`** | Recommended Windows NSIS Setup Installer | `6.78 MiB` | `22E105FBD5FFC093A22CA815CA0D75CAFBF8F3A37CE1378C33065AF0DE707457` |
| **`Recora_1.0.0_x64_en-US.msi`** | Enterprise Windows WiX MSI Installer | `9.66 MiB` | `38F8A0FE280EEB4D9BF007120C3BC4C40EF8E1B1D94C1A56FD5636C1792BB351` |
| **`Recora.exe`** | Standalone Portable Windows Executable | `30.2 MB` | `AF7E7C57DD4FFB969F390D26316CE5F1E8A188A9E9E168970A4630B21BB532B4` |
