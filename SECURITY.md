# Security Policy

## 1. Supported Versions

We actively maintain and provide security updates for the latest minor release line of **Recora**:

| Version | Supported |
| :--- | :--- |
| `1.0.x` | :white_check_mark: Supported |
| `< 1.0.0` | :x: Unsupported |

---

## 2. Privacy & Security Architecture Guarantees

Recora is designed from the ground up as a **100% local, offline-capable desktop application**:

- **Zero Telemetry or Analytics**: The application makes **no** outbound network connections, collects no usage metrics, and includes no third-party tracking scripts.
- **Local Storage Only**: All recordings, temporary muxing files, thumbnails, and configuration files (`settings.json`, `recordings.json`) are stored strictly on the user's local disk (`%USERPROFILE%\Videos\Recora` and `%LOCALAPPDATA%\Recora`).
- **Explicit Capture Indicators & OS Respect**:
  - Respects Windows Desktop Window Manager (`GetWindowDisplayAffinity`) content protection flags and refuses to capture DRM-protected windows.
  - Uses explicit user actions or configured global shortcuts to start/stop screen and audio capture.
  - Releases microphone and system audio capture handles immediately when recording stops.

---

## 3. Reporting a Vulnerability

**Please do not report security vulnerabilities through public GitHub issues.**

If you discover a security vulnerability (such as command injection in path handling, privilege escalation, unsafe memory handling in Win32/D3D11/WASAPI FFI blocks, or installer script issues):

1. **Preferred Method**: Use **GitHub Private Vulnerability Reporting** (`Security` tab -> `Report a vulnerability` at `https://github.com/hossainrabbi/recora/security/advisories/new`).
2. **Alternative Method**: Contact the maintainer ([@hossainrabbi](https://github.com/hossainrabbi)) directly with:
   - A clear description of the vulnerability and affected component (`src-tauri/src/...` or `src/...`).
   - Steps to reproduce or a proof-of-concept.
   - Windows version and build number.

### Response Timeline
- **Initial Acknowledgment**: Within **72 hours**.
- **Triage & Fix Plan**: Within **7 days**.
- **Coordinated Disclosure**: Once a patched release is published, we will credit you in the security advisory and `CHANGELOG.md` (unless you prefer to remain anonymous).
