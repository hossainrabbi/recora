# Troubleshooting Guide

## 1. Screen & Window Capture Issues

### Protected / DRM Window Shows Black or Cannot Be Selected
- **Cause**: Applications playing DRM-protected media (such as Netflix in Edge, banking security browsers, or apps using `SetWindowDisplayAffinity(WDA_MONITOR / WDA_EXCLUDEFROMCAPTURE)`) instruct the Windows Desktop Window Manager (DWM) to block screen capture.
- **Solution**: Recora automatically detects `GetWindowDisplayAffinity` and marks protected windows with a `[Protected]` badge in the Window Selector instead of silently recording a black box.

### Target Application Window Is Minimized
- **Cause**: Windows stops rendering new DWM surfaces for minimized (`IsIconic`) windows.
- **Solution**: Restore the window on your desktop before starting window capture. If a window is minimized mid-recording, Recora holds the last captured frame and resumes live capture as soon as the window is restored. If the window is closed mid-recording, Recora automatically finalizes and saves the video.

### Laptop Hybrid GPU (NVIDIA Optimus / AMD Switchable Graphics)
- **Cause**: On dual-GPU laptops, if the app runs on the discrete GPU while the desktop runs on the integrated GPU, legacy DXGI duplication can fail.
- **Solution**: Recora uses `Windows.Graphics.Capture` (`IGraphicsCaptureItemInterop`), which natively supports cross-adapter capture on Windows 10 (1903+) and Windows 11, and automatically falls back to Win32 GDI if a driver error occurs.

---

## 2. Audio Recording Issues

### "No Active Microphone Input Device Found"
- **Cause**: Either no physical microphone is plugged in, or Windows Microphone Privacy permissions are disabled for desktop apps.
- **Solution**:
  1. Open **Windows Settings â†’ Privacy & security â†’ Microphone**.
  2. Enable **Microphone access** and **Let desktop apps access your microphone**.
  3. Click **Refresh** in Recora or select **System Audio Only** / **No Audio** if you do not wish to record a microphone.

### System Audio Is Quiet or Silent
- **Cause**: System audio loopback captures the active Windows render endpoint. If your headphones or speakers are muted in Windows or a different playback device is active, loopback receives silence.
- **Solution**: Ensure the active playback device is selected under **System Audio (WASAPI Loopback)** on the dashboard and adjust the **System Audio Volume** slider (`0%â€“200%`).

---

## 3. Encoding & Export Issues

### "FFmpeg Binary Was Not Found"
- **Solution**: Install FFmpeg via WinGet in PowerShell:
  ```powershell
  winget install Gyan.FFmpeg
  ```
  Or place `ffmpeg.exe` in the same folder as `Recora.exe`.

### Hardware Encoder (`nvenc` / `qsv` / `amf`) Not Listed
- **Cause**: Recora runs a real 1-frame hardware verification test at startup. If your GPU driver is outdated or does not include a hardware video encoder (e.g., certain entry-level mobile GPUs), unsupported encoders are automatically filtered out and `libx264` CPU encoding is used reliably.
