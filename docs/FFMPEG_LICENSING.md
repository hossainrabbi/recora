# FFmpeg Packaging & Codec Licensing Notes

## 1. How Recora Uses FFmpeg

Recora invokes an external `ffmpeg.exe` binary over standard input pipes (`pipe:0`) and command-line arguments rather than statically linking `libavcodec` / `libavformat` into the application binary.

Discovery order at runtime (`src-tauri/src/encoding/mod.rs`):
1. `<app_directory>\ffmpeg.exe` or `<app_directory>\binaries\ffmpeg.exe` (sidecar bundle)
2. System `PATH` (`where.exe ffmpeg`)
3. WinGet package installation (`%LOCALAPPDATA%\Microsoft\WinGet\Packages\Gyan.FFmpeg*`)
4. Standard paths (`C:\ffmpeg\bin\ffmpeg.exe`, `C:\Program Files\ffmpeg\bin\ffmpeg.exe`)

---

## 2. FFmpeg Build Variants & Licensing Implications

### A. LGPL v2.1+ Builds (Recommended for Commercial / Proprietary Distribution)
- If distributing Recora commercially without GPL obligations, bundle an **LGPL-compliant shared build of FFmpeg** compiled **without** `--enable-gpl` and **without** `--enable-nonfree` (e.g., BtbN `ffmpeg-n7.1-latest-win64-lgpl-shared` or custom LGPL build).
- In an LGPL build where `libx264` and `libx265` (which are GPL) are omitted, Recora automatically detects and uses hardware and OS-provided encoders:
  - **Windows MediaFoundation (`h264_mf`, `hevc_mf`)**
  - **NVIDIA NVENC (`h264_nvenc`, `hevc_nvenc`)**
  - **Intel QuickSync (`h264_qsv`, `hevc_qsv`)**
  - **AMD AMF (`h264_amf`, `hevc_amf`)**

### B. GPL v3 Builds (e.g., `Gyan.FFmpeg full_build`)
- The system-installed `Gyan.FFmpeg` build (`9.0.2-full_build`) is compiled with `--enable-gpl --enable-version3 --enable-libx264 --enable-libx265`.
- When present on the user's system, Recora can utilize `libx264` and `libx265` (including `CRF 0` lossless mode) in addition to GPU hardware encoders.
- If you bundle a GPL-enabled `ffmpeg.exe` inside an installer distribution, you must include the FFmpeg GPL license text and provide the corresponding FFmpeg source code offer in accordance with GPLv3.

---

## 3. H.264 / AVC and H.265 / HEVC Patent Considerations

- **H.264 / AVC**: Broadly supported across all Windows 10 and Windows 11 installations. Hardware encoders (`nvenc`, `qsv`, `amf`) are licensed by the respective GPU hardware vendors; commercial software distribution of software encoders (`libx264`) may be subject to Via LA AVC patent pool terms depending on volume.
- **H.265 / HEVC**: Optional in Recora. Only exposed in the UI when the runtime encoder verification test confirms a working HEVC encoder (`hevc_nvenc`, `hevc_qsv`, `hevc_amf`, `hevc_mf`, or `libx265`) on the host machine.
