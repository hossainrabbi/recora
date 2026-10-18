# Third-Party Licenses & Notices

**Recora** is licensed under the [MIT License](LICENSE). It incorporates or interacts with the following open-source libraries, crates, packages, and external tools.

---

## 1. Direct Frontend Dependencies (NPM)

| Package | Version | License | Upstream Repository |
| :--- | :--- | :--- | :--- |
| `@tauri-apps/api` | `^2.2.0` | `Apache-2.0 OR MIT` | https://github.com/tauri-apps/tauri |
| `react` | `^18.3.1` | `MIT` | https://github.com/facebook/react |
| `react-dom` | `^18.3.1` | `MIT` | https://github.com/facebook/react |
| `lucide-react` | `^0.468.0` | `ISC` | https://github.com/lucide-icons/lucide |
| `clsx` | `^2.1.1` | `MIT` | https://github.com/lukeed/clsx |
| `tailwindcss` | `^3.4.17` | `MIT` | https://github.com/tailwindlabs/tailwindcss |
| `vite` | `^6.0.3` | `MIT` | https://github.com/vitejs/vite |
| `vitest` | `^2.1.8` | `MIT` | https://github.com/vitest-dev/vitest |
| `typescript` | `^5.6.3` | `Apache-2.0` | https://github.com/microsoft/TypeScript |

All 281 direct and transitive frontend packages in `package-lock.json` are distributed under permissive open-source licenses (`MIT`, `Apache-2.0 OR MIT`, `ISC`, `Apache-2.0`, `BSD-3-Clause`, and `CC-BY-4.0` for build-time browser compatibility data in `caniuse-lite`).

---

## 2. Direct Rust Backend Dependencies (`Cargo.toml`)

| Crate | Version | License | Upstream Repository |
| :--- | :--- | :--- | :--- |
| `tauri` | `2.x` | `Apache-2.0 OR MIT` | https://github.com/tauri-apps/tauri |
| `tauri-build` | `2.x` | `Apache-2.0 OR MIT` | https://github.com/tauri-apps/tauri |
| `windows` | `0.58` | `MIT OR Apache-2.0` | https://github.com/microsoft/windows-rs |
| `tokio` | `1.x` | `MIT` | https://github.com/tokio-rs/tokio |
| `serde` | `1.x` | `MIT OR Apache-2.0` | https://github.com/serde-rs/serde |
| `serde_json` | `1.x` | `MIT OR Apache-2.0` | https://github.com/serde-rs/json |
| `parking_lot` | `0.12` | `MIT OR Apache-2.0` | https://github.com/Amanieu/parking_lot |
| `crossbeam-channel` | `0.5` | `MIT OR Apache-2.0` | https://github.com/crossbeam-rs/crossbeam |
| `chrono` | `0.4` | `MIT OR Apache-2.0` | https://github.com/chronotope/chrono |
| `uuid` | `1.x` | `Apache-2.0 OR MIT` | https://github.com/uuid-rs/uuid |
| `base64` | `0.22` | `MIT OR Apache-2.0` | https://github.com/marshallpierce/rust-base64 |
| `image` | `0.25` | `MIT OR Apache-2.0` | https://github.com/image-rs/image |

### MPL-2.0 Transitive Crate Notice (MPL-2.0 Section 3.3 Compliance)

Through `tauri-utils` (used by Tauri for HTML/CSS asset handling), the build graph includes the following unmodified crates licensed under the **Mozilla Public License 2.0 (`MPL-2.0`)**:
- `cssparser` (`0.37.0`) â€” https://crates.io/crates/cssparser
- `cssparser-macros` (`0.7.1`) â€” https://crates.io/crates/cssparser-macros
- `selectors` (`0.38.0`) â€” https://crates.io/crates/selectors
- `dtoa-short` (`0.3.5`) â€” https://crates.io/crates/dtoa-short
- `option-ext` (`0.2.0`) â€” https://crates.io/crates/option-ext

In accordance with **MPL-2.0 Section 3.3**, these crates are used completely unmodified as part of a Larger Work, and their complete source code is publicly available at [https://crates.io](https://crates.io) under the terms of the Mozilla Public License 2.0 (https://www.mozilla.org/MPL/2.0/).

---

## 3. External FFmpeg Process & Codec Licensing Notice

**Recora does not statically or dynamically link `libavcodec`, `libavformat`, `libavutil`, `libx264`, or `libx265` into its executable (`Recora.exe`), nor does this repository commit any precompiled `ffmpeg.exe` binary.**

Instead, Recora discovers and invokes an external `ffmpeg.exe` process via standard OS command-line pipes (`std::process::Command`).

### Redistribution Guidelines for Packagers & Distributors

1. **Standard Installer Distribution (Recommended Default)**:
   - The standard `Recora` NSIS (`.exe`) and WiX (`.msi`) installers distribute **only** the MIT-licensed `Recora.exe` binary and discover `ffmpeg.exe` installed on the user's system (e.g., via `winget install Gyan.FFmpeg` or system `PATH`).
   - This distribution model is **100% MIT-licensed** and carries no GPL/LGPL binary bundling obligations.

2. **Optional Bundled FFmpeg Sidecar Distribution**:
   - **If you bundle an LGPLv2.1+ FFmpeg build** (compiled without `--enable-gpl` and without `--enable-nonfree`, such as BtbN `ffmpeg-win64-lgpl-shared`):
     - Keep FFmpeg as unmodified shared libraries/executables, include the LGPLv2.1+ license text, and credit the FFmpeg project (https://ffmpeg.org).
     - Hardware encoders (`h264_nvenc`, `h264_qsv`, `h264_amf`, `h264_mf`, `hevc_nvenc`, `hevc_qsv`, `hevc_amf`, `hevc_mf`) work natively with LGPL builds.
   - **If you bundle a GPLv3 FFmpeg build** (compiled with `--enable-gpl --enable-libx264 --enable-libx265`, such as `Gyan.FFmpeg full_build`):
     - You must include the GPLv3 license text alongside the bundled FFmpeg binary and provide a link or written offer for the corresponding FFmpeg source code in compliance with GPLv3.

FFmpeg is a trademark of Fabrice Bellard, originator of the FFmpeg project (https://ffmpeg.org).
