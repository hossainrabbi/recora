use serde::{Deserialize, Serialize};
use std::fs;
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc,
};
use std::time::Instant;

#[cfg(windows)]
use std::os::windows::process::CommandExt;

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x08000000;

#[cfg(not(windows))]
trait CommandNoWindowExt {
    fn creation_flags(&mut self, _flags: u32) -> &mut Self;
}

#[cfg(not(windows))]
impl CommandNoWindowExt for Command {
    fn creation_flags(&mut self, _flags: u32) -> &mut Self {
        self
    }
}

#[cfg(not(windows))]
const CREATE_NO_WINDOW: u32 = 0;

static CACHED_CAPABILITIES: parking_lot::Mutex<Option<EncoderCapabilities>> =
    parking_lot::Mutex::new(None);

/// Broadcast loudness. `loudnorm` upsamples to 192 kHz internally, so bring the rate back down.
const LOUDNORM: &str = "loudnorm=I=-16:TP=-1.5:LRA=11,aresample=48000";

/// Always encode AAC in stereo: the encoder in FFmpeg 9.1 loops forever on a mono 192 kbps track
/// when sound starts after a couple of seconds of silence.
const AAC_CHANNELS: &str = "2";

/// Peak limiter for summed tracks; `level=0` keeps it from re-amplifying quiet audio.
const MIX_LIMITER: &str = "alimiter=limit=0.95:level=0";

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EncoderInfo {
    pub id: String,
    pub name: String,
    pub codec: String, // "h264" or "h265"
    pub is_hardware: bool,
    pub vendor: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EncoderCapabilities {
    pub ffmpeg_available: bool,
    pub ffmpeg_path: String,
    pub ffmpeg_version: String,
    pub available_h264_encoders: Vec<EncoderInfo>,
    pub available_h265_encoders: Vec<EncoderInfo>,
    pub recommended_h264: String,
    pub recommended_h265: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ExportRequest {
    pub source_recording_id: String,
    pub source_path: String,
    pub export_mode: String, // "original", "compressed", "custom"
    pub preset: Option<String>, // "smaller", "balanced", "high", "lossless"
    pub container: String, // "mp4" or "mkv"
    pub video_codec: String, // "h264", "h265", "copy"
    pub prefer_hardware: bool,
    pub resolution: String, // "source", "2160p", "1440p", "1080p", "720p", "480p"
    pub fps: u32, // 0 = source, or 15/24/30/60
    pub video_bitrate_kbps: Option<u32>,
    pub crf: Option<u32>,
    pub audio_codec: String, // "aac", "opus", "mp3", "copy", "none"
    pub audio_bitrate_kbps: u32,
    pub custom_output_path: Option<String>,
    pub duration_seconds: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ExportProgressEvent {
    pub job_id: String,
    pub status: String, // "running", "completed", "cancelled", "error"
    pub progress_percent: f64,
    pub elapsed_seconds: f64,
    pub output_path: Option<String>,
    pub output_size_bytes: Option<u64>,
    pub message: String,
}

pub fn locate_ffmpeg() -> Option<PathBuf> {
    #[cfg(windows)]
    use std::os::windows::process::CommandExt;

    let bin_name = if cfg!(windows) { "ffmpeg.exe" } else { "ffmpeg" };

    // 1. Check alongside current executable or in binaries/ subdir
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            let sidecar = dir.join(bin_name);
            if sidecar.is_file() {
                return Some(sidecar);
            }
            let bin_sub = dir.join("binaries").join(bin_name);
            if bin_sub.is_file() {
                return Some(bin_sub);
            }
        }
    }

    // 2. Check PATH via where.exe (Windows) or which (macOS/Linux)
    let lookup_cmd = if cfg!(windows) { "where.exe" } else { "which" };
    if let Ok(out) = Command::new(lookup_cmd)
        .arg("ffmpeg")
        .creation_flags(CREATE_NO_WINDOW)
        .output()
    {
        if out.status.success() {
            let s = String::from_utf8_lossy(&out.stdout);
            for line in s.lines() {
                let p = PathBuf::from(line.trim());
                if p.is_file() {
                    return Some(p);
                }
            }
        }
    }

    // 3. Check WinGet Links and Packages directory (Windows)
    #[cfg(windows)]
    if let Ok(local_app_data) = std::env::var("LOCALAPPDATA") {
        let base = PathBuf::from(&local_app_data)
            .join("Microsoft")
            .join("WinGet");
        let link = base.join("Links").join("ffmpeg.exe");
        if link.is_file() {
            return Some(link);
        }
        let pkgs = base.join("Packages");
        if let Ok(entries) = fs::read_dir(pkgs) {
            for entry in entries.flatten() {
                let name = entry.file_name().to_string_lossy().to_string();
                if name.starts_with("Gyan.FFmpeg") || name.to_lowercase().contains("ffmpeg") {
                    if let Some(found) = find_file_recursive(&entry.path(), "ffmpeg.exe", 4) {
                        return Some(found);
                    }
                }
            }
        }
    }

    // 4. Common static locations (Windows, macOS Homebrew, Linux)
    for candidate in [
        r"C:\ffmpeg\bin\ffmpeg.exe",
        r"C:\Program Files\ffmpeg\bin\ffmpeg.exe",
        "/opt/homebrew/bin/ffmpeg",
        "/usr/local/bin/ffmpeg",
        "/usr/bin/ffmpeg",
        "/snap/bin/ffmpeg",
    ] {
        let p = PathBuf::from(candidate);
        if p.is_file() {
            return Some(p);
        }
    }

    None
}

fn find_file_recursive(dir: &Path, target_name: &str, max_depth: u32) -> Option<PathBuf> {
    if max_depth == 0 {
        return None;
    }
    let entries = fs::read_dir(dir).ok()?;
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_file() {
            if let Some(name) = path.file_name().and_then(|n| n.to_str()) {
                if name.eq_ignore_ascii_case(target_name) {
                    return Some(path);
                }
            }
        } else if path.is_dir() {
            if let Some(found) = find_file_recursive(&path, target_name, max_depth - 1) {
                return Some(found);
            }
        }
    }
    None
}

pub fn get_encoder_capabilities(force_refresh: bool) -> EncoderCapabilities {
    if !force_refresh {
        if let Some(cached) = CACHED_CAPABILITIES.lock().as_ref() {
            return cached.clone();
        }
    }
    let caps = probe_encoder_capabilities();
    // Do not remember a missing FFmpeg, so installing it is noticed without a restart.
    if caps.ffmpeg_available {
        *CACHED_CAPABILITIES.lock() = Some(caps.clone());
    }
    caps
}

fn probe_encoder_capabilities() -> EncoderCapabilities {
    let Some(ffmpeg_path) = locate_ffmpeg() else {
        return EncoderCapabilities {
            ffmpeg_available: false,
            ffmpeg_path: String::new(),
            ffmpeg_version: "FFmpeg not found".to_string(),
            available_h264_encoders: Vec::new(),
            available_h265_encoders: Vec::new(),
            recommended_h264: "libx264".to_string(),
            recommended_h265: None,
        };
    };

    let version_out = Command::new(&ffmpeg_path)
        .arg("-version")
        .creation_flags(CREATE_NO_WINDOW)
        .output();

    let ffmpeg_version = match version_out {
        Ok(o) if o.status.success() => String::from_utf8_lossy(&o.stdout)
            .lines()
            .next()
            .unwrap_or("FFmpeg")
            .to_string(),
        _ => "FFmpeg".to_string(),
    };

    let mut h264_list = Vec::new();
    let mut h265_list = Vec::new();

    let h264_candidates = [
        ("h264_nvenc", "NVIDIA NVENC H.264 (Hardware)", true, "NVIDIA"),
        ("h264_qsv", "Intel QuickSync H.264 (Hardware)", true, "Intel"),
        ("h264_amf", "AMD AMF H.264 (Hardware)", true, "AMD"),
        ("h264_mf", "Windows MediaFoundation H.264", true, "Microsoft"),
        ("h264_videotoolbox", "Apple VideoToolbox H.264 (Hardware)", true, "Apple"),
        ("libx264", "x264 CPU Software Encoder", false, "CPU"),
    ];

    for (id, name, is_hw, vendor) in h264_candidates {
        if test_encoder_works(&ffmpeg_path, id) {
            h264_list.push(EncoderInfo {
                id: id.to_string(),
                name: name.to_string(),
                codec: "h264".to_string(),
                is_hardware: is_hw,
                vendor: vendor.to_string(),
            });
        }
    }

    let h265_candidates = [
        ("hevc_nvenc", "NVIDIA NVENC HEVC/H.265 (Hardware)", true, "NVIDIA"),
        ("hevc_qsv", "Intel QuickSync HEVC/H.265 (Hardware)", true, "Intel"),
        ("hevc_amf", "AMD AMF HEVC/H.265 (Hardware)", true, "AMD"),
        ("hevc_mf", "Windows MediaFoundation HEVC/H.265", true, "Microsoft"),
        ("hevc_videotoolbox", "Apple VideoToolbox HEVC/H.265 (Hardware)", true, "Apple"),
        ("libx265", "x265 CPU Software Encoder", false, "CPU"),
    ];

    for (id, name, is_hw, vendor) in h265_candidates {
        if test_encoder_works(&ffmpeg_path, id) {
            h265_list.push(EncoderInfo {
                id: id.to_string(),
                name: name.to_string(),
                codec: "h265".to_string(),
                is_hardware: is_hw,
                vendor: vendor.to_string(),
            });
        }
    }

    let recommended_h264 = h264_list
        .first()
        .map(|e| e.id.clone())
        .unwrap_or_else(|| "libx264".to_string());
    let recommended_h265 = h265_list.first().map(|e| e.id.clone());

    EncoderCapabilities {
        ffmpeg_available: true,
        ffmpeg_path: ffmpeg_path.to_string_lossy().to_string(),
        ffmpeg_version,
        available_h264_encoders: h264_list,
        available_h265_encoders: h265_list,
        recommended_h264,
        recommended_h265,
    }
}

fn test_encoder_works(ffmpeg_path: &Path, encoder_id: &str) -> bool {
    let res = Command::new(ffmpeg_path)
        .args([
            "-hide_banner",
            "-loglevel",
            "error",
            "-f",
            "lavfi",
            "-i",
            // Larger than every hardware minimum (NVENC rejects frames under ~145 px wide).
            "color=c=black:s=640x360:r=30",
            "-frames:v",
            "1",
            "-c:v",
            encoder_id,
            "-pix_fmt",
            "yuv420p",
            "-f",
            "null",
            "-",
        ])
        .creation_flags(CREATE_NO_WINDOW)
        .output();

    matches!(res, Ok(out) if out.status.success())
}

pub fn choose_video_encoder(codec: &str, prefer_hardware: bool, is_lossless: bool) -> String {
    let caps = get_encoder_capabilities(false);
    if is_lossless {
        return if codec == "h265" {
            "libx265".to_string()
        } else {
            "libx264".to_string()
        };
    }

    let list = if codec == "h265" {
        &caps.available_h265_encoders
    } else {
        &caps.available_h264_encoders
    };

    if prefer_hardware {
        if let Some(hw) = list.iter().find(|e| e.is_hardware) {
            return hw.id.clone();
        }
    }

    if let Some(sw) = list.iter().find(|e| !e.is_hardware) {
        return sw.id.clone();
    }

    if codec == "h265" {
        "libx265".to_string()
    } else {
        "libx264".to_string()
    }
}

pub fn compute_scaled_dimensions(src_w: u32, src_h: u32, target_res: &str) -> (u32, u32) {
    let target_h = match target_res {
        "2160p" | "4k" => 2160,
        "1440p" | "2k" => 1440,
        "1080p" => 1080,
        "720p" => 720,
        "480p" => 480,
        _ => return ((src_w & !1).max(2), (src_h & !1).max(2)),
    };

    if src_h <= target_h {
        return ((src_w & !1).max(2), (src_h & !1).max(2));
    }

    let ratio = src_w as f64 / src_h as f64;
    let new_h = (target_h & !1).max(2);
    let new_w = (((new_h as f64 * ratio).round() as u32) & !1).max(2);
    (new_w, new_h)
}

pub struct RealtimeVideoEncoder {
    child: Option<Child>,
    stdin: Option<ChildStdin>,
    pub encoder_name: String,
    pub output_width: u32,
    pub output_height: u32,
    pub temp_video_path: PathBuf,
    ffmpeg_path: PathBuf,
    src_width: u32,
    src_height: u32,
    target_res: String,
    fps: u32,
    codec: String,
    quality_preset: String,
    frames_written: u64,
}

impl RealtimeVideoEncoder {
    pub fn start(
        temp_video_path: PathBuf,
        src_width: u32,
        src_height: u32,
        target_res: &str,
        fps: u32,
        codec: &str,
        prefer_hardware: bool,
        quality_preset: &str,
    ) -> Result<Self, String> {
        let ffmpeg_path = locate_ffmpeg().ok_or_else(|| {
            "FFmpeg binary was not found. Please ensure FFmpeg is installed via WinGet or placed in the application folder.".to_string()
        })?;

        let is_lossless = quality_preset == "lossless";
        let chosen_encoder = choose_video_encoder(codec, prefer_hardware, is_lossless);

        match Self::spawn_encoder_process(
            &ffmpeg_path,
            &temp_video_path,
            src_width,
            src_height,
            target_res,
            fps,
            codec,
            &chosen_encoder,
            quality_preset,
        ) {
            Ok(enc) => Ok(enc),
            Err(primary_err) => {
                let fallback_encoder = if codec == "h265" { "libx265" } else { "libx264" };
                if chosen_encoder != fallback_encoder {
                    Self::spawn_encoder_process(
                        &ffmpeg_path,
                        &temp_video_path,
                        src_width,
                        src_height,
                        target_res,
                        fps,
                        codec,
                        fallback_encoder,
                        quality_preset,
                    )
                } else {
                    Err(primary_err)
                }
            }
        }
    }

    #[allow(clippy::too_many_arguments)]
    fn spawn_encoder_process(
        ffmpeg_path: &Path,
        temp_video_path: &Path,
        src_width: u32,
        src_height: u32,
        target_res: &str,
        fps: u32,
        codec: &str,
        encoder_name: &str,
        quality_preset: &str,
    ) -> Result<Self, String> {
        let (out_w, out_h) = compute_scaled_dimensions(src_width, src_height, target_res);

        let mut args: Vec<String> = vec![
            "-y".into(),
            "-hide_banner".into(),
            "-loglevel".into(),
            "error".into(),
            "-f".into(),
            "rawvideo".into(),
            "-pixel_format".into(),
            "bgra".into(),
            "-video_size".into(),
            format!("{}x{}", src_width, src_height),
            "-framerate".into(),
            fps.to_string(),
            "-i".into(),
            "pipe:0".into(),
        ];

        if out_w != src_width || out_h != src_height {
            args.push("-vf".into());
            args.push(format!("scale={}:{}:flags=fast_bilinear", out_w, out_h));
        }

        args.push("-c:v".into());
        args.push(encoder_name.to_string());

        let (crf_val, bitrate_mbps) = match quality_preset {
            "lossless" => (0, 45),
            "high" => (18, 16),
            "compact" => (28, 4),
            _ => (22, 9),
        };

        if encoder_name == "libx264" {
            args.extend([
                "-preset".into(),
                "ultrafast".into(),
                "-tune".into(),
                "zerolatency".into(),
                "-crf".into(),
                crf_val.to_string(),
                "-pix_fmt".into(),
                if crf_val == 0 {
                    "yuv444p".into()
                } else {
                    "yuv420p".into()
                },
            ]);
        } else if encoder_name == "libx265" {
            args.extend([
                "-preset".into(),
                "ultrafast".into(),
                "-x265-params".into(),
                if crf_val == 0 {
                    "lossless=1".into()
                } else {
                    format!("crf={}", crf_val)
                },
                "-pix_fmt".into(),
                "yuv420p".into(),
            ]);
        } else if encoder_name.contains("nvenc") {
            args.extend([
                "-preset".into(),
                "p3".into(),
                "-rc".into(),
                "vbr".into(),
                "-cq".into(),
                crf_val.max(14).to_string(),
                "-b:v".into(),
                format!("{}M", bitrate_mbps),
                "-pix_fmt".into(),
                "yuv420p".into(),
            ]);
        } else {
            args.extend([
                "-b:v".into(),
                format!("{}M", bitrate_mbps),
                "-pix_fmt".into(),
                "yuv420p".into(),
            ]);
        }

        // Fragmented MP4 with a keyframe every 2 s: a plain MP4 is unreadable until its index is
        // written at the very end, so a crash or power cut would lose the whole recording.
        args.extend([
            "-g".into(),
            (fps * 2).max(1).to_string(),
            "-movflags".into(),
            "+frag_keyframe+empty_moov+default_base_moof".into(),
            "-flush_packets".into(),
            "1".into(),
            "-f".into(),
            "mp4".into(),
        ]);
        args.push(temp_video_path.to_string_lossy().to_string());

        let mut child = Command::new(ffmpeg_path)
            .args(&args)
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(Stdio::piped())
            .creation_flags(CREATE_NO_WINDOW)
            .spawn()
            .map_err(|e| format!("Failed to spawn FFmpeg encoder ({}): {}", encoder_name, e))?;

        let stdin = child
            .stdin
            .take()
            .ok_or_else(|| "Failed to open FFmpeg stdin pipe.".to_string())?;

        Ok(Self {
            child: Some(child),
            stdin: Some(stdin),
            encoder_name: encoder_name.to_string(),
            output_width: out_w,
            output_height: out_h,
            temp_video_path: temp_video_path.to_path_buf(),
            ffmpeg_path: ffmpeg_path.to_path_buf(),
            src_width,
            src_height,
            target_res: target_res.to_string(),
            fps,
            codec: codec.to_string(),
            quality_preset: quality_preset.to_string(),
            frames_written: 0,
        })
    }

    pub fn write_raw_bgra_frame(&mut self, bgra_bytes: &[u8]) -> Result<(), String> {
        let write_res = if let Some(stdin) = self.stdin.as_mut() {
            stdin.write_all(bgra_bytes)
        } else {
            return Err("Encoder stdin pipe is already closed.".to_string());
        };

        if let Err(e) = write_res {
            // If a hardware encoder failed on the initial frames (e.g., driver rejected resolution),
            // automatically switch to CPU software encoding (libx264/libx265) so recording succeeds!
            let fallback = if self.codec == "h265" {
                "libx265"
            } else {
                "libx264"
            };
            if self.frames_written < 5 && self.encoder_name != fallback {
                let _ = self.stdin.take();
                if let Some(mut c) = self.child.take() {
                    let _ = c.kill();
                    let _ = c.wait();
                }
                let mut sw_enc = Self::spawn_encoder_process(
                    &self.ffmpeg_path,
                    &self.temp_video_path,
                    self.src_width,
                    self.src_height,
                    &self.target_res,
                    self.fps,
                    &self.codec,
                    fallback,
                    &self.quality_preset,
                )?;
                sw_enc.write_raw_bgra_frame(bgra_bytes)?;
                *self = sw_enc;
                return Ok(());
            }
            return Err(format!("Failed writing video frame to FFmpeg pipe: {}", e));
        }

        self.frames_written += 1;
        Ok(())
    }

    pub fn finish(&mut self) -> Result<PathBuf, String> {
        if let Some(mut stdin) = self.stdin.take() {
            let _ = stdin.flush();
        }
        let Some(child) = self.child.take() else {
            return Ok(self.temp_video_path.clone());
        };
        let output = child
            .wait_with_output()
            .map_err(|e| format!("Failed waiting for FFmpeg encoder to finalize: {}", e))?;

        if !output.status.success() {
            let stderr = String::from_utf8_lossy(&output.stderr);
            return Err(format!(
                "FFmpeg video encoder exited with error: {}",
                stderr.trim()
            ));
        }

        Ok(self.temp_video_path.clone())
    }
}

/// Muxes the encoded video stream and one or more synchronized WAV audio tracks into the final
/// MP4/MKV file using stream-copy (`-c:v copy`) for instantaneous finalization without re-encoding video.
pub fn finalize_recording_mux_tracks(
    temp_video_path: &Path,
    audio_tracks: &[(PathBuf, String)],
    final_output_path: &Path,
    audio_bitrate_kbps: u32,
) -> Result<u64, String> {
    finalize_recording_mux_tracks_ext(
        temp_video_path,
        audio_tracks,
        final_output_path,
        audio_bitrate_kbps,
        false,
        false,
    )
}

/// Muxes the encoded video stream and one or more synchronized WAV audio tracks into the final
/// MP4/MKV file, optionally applying FFmpeg voice noise suppression (`highpass + afftdn`) to the
/// Microphone track and/or broadcast loudness normalization (`loudnorm`).
pub fn finalize_recording_mux_tracks_ext(
    temp_video_path: &Path,
    audio_tracks: &[(PathBuf, String)],
    final_output_path: &Path,
    audio_bitrate_kbps: u32,
    mic_noise_suppression: bool,
    normalize_audio: bool,
) -> Result<u64, String> {
    let ffmpeg_path = locate_ffmpeg().ok_or("FFmpeg binary not found during finalization.")?;

    let valid_tracks: Vec<&(PathBuf, String)> = audio_tracks
        .iter()
        .filter(|(p, _)| fs::metadata(p).map(|m| m.len() > 128).unwrap_or(false))
        .collect();

    let mut args: Vec<String> = vec![
        "-y".into(),
        "-hide_banner".into(),
        "-loglevel".into(),
        "error".into(),
        "-i".into(),
        temp_video_path.to_string_lossy().to_string(),
    ];

    for (track_path, _) in &valid_tracks {
        args.push("-i".into());
        args.push(track_path.to_string_lossy().to_string());
    }

    if !valid_tracks.is_empty() {
        args.extend(["-map".into(), "0:v:0".into()]);
        for idx in 0..valid_tracks.len() {
            args.extend(["-map".into(), format!("{}:a:0", idx + 1)]);
        }

        args.extend(["-c:v".into(), "copy".into()]);

        let clamped_bitrate = format!("{}k", audio_bitrate_kbps.clamp(64, 320));
        let pad = probe_media(temp_video_path)
            .ok()
            .filter(|m| m.duration > 0.0)
            .map(|m| pad_to(m.duration));
        for (idx, (_, title)) in valid_tracks.iter().enumerate() {
            args.extend([
                format!("-c:a:{}", idx),
                "aac".into(),
                format!("-ac:a:{}", idx),
                AAC_CHANNELS.into(),
                format!("-b:a:{}", idx),
                clamped_bitrate.clone(),
                format!("-metadata:s:a:{}", idx),
                format!("title={}", title),
                format!("-metadata:s:a:{}", idx),
                format!("handler_name={}", title),
                format!("-disposition:a:{}", idx),
                if idx == 0 { "default".into() } else { "0".into() },
            ]);
            let mut filters: Vec<&str> = Vec::new();
            if mic_noise_suppression && title.eq_ignore_ascii_case("Microphone") {
                filters.push("highpass=f=80,afftdn=nf=-25");
            }
            if normalize_audio {
                filters.push(LOUDNORM);
            }
            // Give audio exactly the picture's length: a shorter track must not cut video off.
            if let Some(pad) = &pad {
                filters.push(pad);
            }
            if !filters.is_empty() {
                args.extend([format!("-filter:a:{}", idx), filters.join(",")]);
            }
        }
    } else {
        args.extend(["-c:v".into(), "copy".into()]);
    }

    if final_output_path
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.eq_ignore_ascii_case("mp4"))
        .unwrap_or(true)
    {
        args.extend(["-movflags".into(), "+faststart".into()]);
    }

    args.push(final_output_path.to_string_lossy().to_string());

    let out = Command::new(&ffmpeg_path)
        .args(&args)
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .map_err(|e| format!("Failed running FFmpeg finalizer mux: {}", e))?;

    if !out.status.success() {
        let stderr = String::from_utf8_lossy(&out.stderr);
        return Err(format!("Failed to finalize video container: {}", stderr.trim()));
    }

    validate_video_file(final_output_path)
}

/// Muxes the encoded video stream and a single synchronized WAV audio stream into the final MP4/MKV file.
pub fn finalize_recording_mux(
    temp_video_path: &Path,
    temp_audio_path: Option<&Path>,
    final_output_path: &Path,
    audio_bitrate_kbps: u32,
) -> Result<u64, String> {
    let tracks: Vec<(PathBuf, String)> = temp_audio_path
        .map(|p| vec![(p.to_path_buf(), "Audio".to_string())])
        .unwrap_or_default();
    finalize_recording_mux_tracks(temp_video_path, &tracks, final_output_path, audio_bitrate_kbps)
}

/// Validates that an exported or recorded media file exists, is non-empty, and has a valid container header.
pub fn validate_video_file(path: &Path) -> Result<u64, String> {
    let meta = fs::metadata(path)
        .map_err(|e| format!("Output file '{}' was not created: {}", path.display(), e))?;
    if !meta.is_file() || meta.len() < 256 {
        return Err(format!(
            "Output file '{}' is empty or incomplete ({} bytes).",
            path.display(),
            meta.len()
        ));
    }

    let mut header = [0u8; 16];
    let mut f = fs::File::open(path)
        .map_err(|e| format!("Cannot read output file for validation: {}", e))?;
    use std::io::Read;
    let n = f
        .read(&mut header)
        .map_err(|e| format!("Cannot read header from output file: {}", e))?;
    if n < 12 {
        return Err("Output video file header is truncated.".to_string());
    }

    let is_mp4 = &header[4..8] == b"ftyp" || &header[4..8] == b"moov" || &header[4..8] == b"mdat";
    let is_mkv = header[0..4] == [0x1A, 0x45, 0xDF, 0xA3]; // EBML header for MKV/WebM

    if !is_mp4 && !is_mkv {
        return Err("Output file does not contain a valid MP4 or MKV container header.".to_string());
    }

    Ok(meta.len())
}

/// Runs an asynchronous Export / Compression job with real-time progress reporting and safe cancellation.
pub fn run_export_job<F>(
    req: ExportRequest,
    cancel_flag: Arc<AtomicBool>,
    mut on_progress: F,
) -> Result<(PathBuf, u64), String>
where
    F: FnMut(ExportProgressEvent),
{
    let ffmpeg_path = locate_ffmpeg().ok_or("FFmpeg is not available for export.")?;
    let src_path = PathBuf::from(&req.source_path);
    if !src_path.is_file() {
        return Err(format!(
            "Source recording file '{}' does not exist.",
            src_path.display()
        ));
    }

    let ext = if req.container.eq_ignore_ascii_case("mkv") {
        "mkv"
    } else {
        "mp4"
    };

    let out_path = if let Some(ref custom) = req.custom_output_path {
        let p = PathBuf::from(custom);
        if p == src_path {
            return Err("Export destination cannot overwrite the original recording.".to_string());
        }
        crate::storage::unique_path(&p)
    } else {
        let stem = src_path
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("recording");
        let suffix = match req.export_mode.as_str() {
            "original" => "source_copy",
            "compressed" => req.preset.as_deref().unwrap_or("compressed"),
            _ => "custom_export",
        };
        let parent = src_path
            .parent()
            .ok_or("Invalid source parent directory.")?;
        let timestamp = chrono::Local::now().format("%H%M%S");
        parent.join(format!("{}_{}_{}.{}", stem, suffix, timestamp, ext))
    };

    if out_path == src_path {
        return Err("Export output path must be different from the original file.".to_string());
    }

    let job_id = uuid::Uuid::new_v4().to_string();
    let start_inst = Instant::now();

    let mut args: Vec<String> = vec![
        "-y".into(),
        "-hide_banner".into(),
        "-loglevel".into(),
        "error".into(),
        "-i".into(),
        src_path.to_string_lossy().to_string(),
        "-progress".into(),
        "pipe:1".into(),
        "-nostats".into(),
    ];

    if req.export_mode == "original" && req.preset.as_deref() != Some("lossless") {
        // OPTION 1: Stream copy / remux without re-encoding (preserve all audio tracks)
        args.extend(["-map".into(), "0".into(), "-c".into(), "copy".into()]);
    } else {
        // Preserve all audio tracks unless audio is explicitly stripped
        if req.audio_codec == "none" {
            args.extend(["-map".into(), "0:v:0".into()]);
        } else {
            args.extend(["-map".into(), "0:v:0".into(), "-map".into(), "0:a?".into()]);
        }

        // Video Filters (Resolution & FPS)
        let mut vf_parts = Vec::new();
        match req.resolution.as_str() {
            "2160p" => vf_parts.push("scale=-2:2160".to_string()),
            "1440p" => vf_parts.push("scale=-2:1440".to_string()),
            "1080p" => vf_parts.push("scale=-2:1080".to_string()),
            "720p" => vf_parts.push("scale=-2:720".to_string()),
            "480p" => vf_parts.push("scale=-2:480".to_string()),
            _ => {}
        }
        if !vf_parts.is_empty() {
            args.push("-vf".into());
            args.push(vf_parts.join(","));
        }
        if req.fps > 0 {
            args.push("-r".into());
            args.push(req.fps.to_string());
        }

        // Video Codec
        let is_lossless = req.preset.as_deref() == Some("lossless");
        if req.video_codec == "copy" {
            args.extend(["-c:v".into(), "copy".into()]);
        } else {
            let codec_key = if req.video_codec == "h265" || req.video_codec == "hevc" {
                "h265"
            } else {
                "h264"
            };
            let encoder = choose_video_encoder(codec_key, req.prefer_hardware, is_lossless);
            args.extend(["-c:v".into(), encoder.clone()]);

            if is_lossless {
                if encoder == "libx265" {
                    args.extend(["-preset".into(), "fast".into(), "-x265-params".into(), "lossless=1".into()]);
                } else {
                    args.extend(["-preset".into(), "fast".into(), "-crf".into(), "0".into()]);
                }
            } else if let Some(kbps) = req.video_bitrate_kbps {
                let k = kbps.clamp(300, 80_000);
                args.extend([
                    "-b:v".into(),
                    format!("{}k", k),
                    "-maxrate".into(),
                    format!("{}k", (k as f64 * 1.25) as u32),
                    "-bufsize".into(),
                    format!("{}k", k * 2),
                ]);
                if encoder == "libx264" || encoder == "libx265" {
                    args.extend(["-preset".into(), "medium".into()]);
                }
            } else {
                let crf = req.crf.unwrap_or_else(|| match req.preset.as_deref() {
                    Some("smaller") => 28,
                    Some("high") => 18,
                    _ => 23,
                });
                if encoder == "libx264" {
                    args.extend(["-preset".into(), "medium".into(), "-crf".into(), crf.to_string()]);
                } else if encoder == "libx265" {
                    args.extend([
                        "-preset".into(),
                        "medium".into(),
                        "-crf".into(),
                        (crf + 2).to_string(),
                    ]);
                } else {
                    // Hardware encoder bitrate derived from preset
                    let kbps = match req.preset.as_deref() {
                        Some("smaller") => 2500,
                        Some("high") => 10000,
                        _ => 5000,
                    };
                    args.extend(["-b:v".into(), format!("{}k", kbps)]);
                }
            }

            if !is_lossless {
                args.extend(["-pix_fmt".into(), "yuv420p".into()]);
            }
        }

        // Audio Codec
        match req.audio_codec.as_str() {
            "none" => args.push("-an".into()),
            "copy" => args.extend(["-c:a".into(), "copy".into()]),
            "opus" => args.extend([
                "-c:a".into(),
                "libopus".into(),
                "-b:a".into(),
                format!("{}k", req.audio_bitrate_kbps.clamp(48, 320)),
            ]),
            "mp3" => args.extend([
                "-c:a".into(),
                "libmp3lame".into(),
                "-b:a".into(),
                format!("{}k", req.audio_bitrate_kbps.clamp(64, 320)),
            ]),
            _ => args.extend([
                "-c:a".into(),
                "aac".into(),
                "-ac".into(),
                AAC_CHANNELS.into(),
                "-b:a".into(),
                format!("{}k", req.audio_bitrate_kbps.clamp(64, 320)),
            ]),
        }
    }

    if ext == "mp4" {
        args.extend(["-movflags".into(), "+faststart".into()]);
    }
    args.push(out_path.to_string_lossy().to_string());

    let mut child = Command::new(&ffmpeg_path)
        .args(&args)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .creation_flags(CREATE_NO_WINDOW)
        .spawn()
        .map_err(|e| format!("Failed to start FFmpeg export process: {}", e))?;

    on_progress(ExportProgressEvent {
        job_id: job_id.clone(),
        status: "running".to_string(),
        progress_percent: 1.0,
        elapsed_seconds: 0.0,
        output_path: None,
        output_size_bytes: None,
        message: "Export started...".to_string(),
    });

    let total_us = (req.duration_seconds.max(0.5) * 1_000_000.0) as u64;

    if let Some(stdout) = child.stdout.take() {
        let reader = BufReader::new(stdout);
        for line in reader.lines().flatten() {
            if cancel_flag.load(Ordering::Relaxed) {
                let _ = child.kill();
                let _ = child.wait();
                let _ = fs::remove_file(&out_path);
                on_progress(ExportProgressEvent {
                    job_id: job_id.clone(),
                    status: "cancelled".to_string(),
                    progress_percent: 0.0,
                    elapsed_seconds: start_inst.elapsed().as_secs_f64(),
                    output_path: None,
                    output_size_bytes: None,
                    message: "Export cancelled by user. Original recording is untouched.".to_string(),
                });
                return Err("Export cancelled by user.".to_string());
            }

            if let Some(val_str) = line.strip_prefix("out_time_us=") {
                if let Ok(us) = val_str.trim().parse::<u64>() {
                    let pct = ((us as f64 / total_us as f64) * 100.0).clamp(1.0, 99.0);
                    on_progress(ExportProgressEvent {
                        job_id: job_id.clone(),
                        status: "running".to_string(),
                        progress_percent: (pct * 10.0).round() / 10.0,
                        elapsed_seconds: start_inst.elapsed().as_secs_f64(),
                        output_path: None,
                        output_size_bytes: None,
                        message: format!("Encoding video ({:.0}%)...", pct),
                    });
                }
            }
        }
    }

    let output = child
        .wait_with_output()
        .map_err(|e| format!("Failed waiting for export completion: {}", e))?;

    if cancel_flag.load(Ordering::Relaxed) {
        let _ = fs::remove_file(&out_path);
        return Err("Export cancelled by user.".to_string());
    }

    if !output.status.success() {
        let _ = fs::remove_file(&out_path);
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(format!("FFmpeg export failed: {}", stderr.trim()));
    }

    let final_size = validate_video_file(&out_path)?;

    on_progress(ExportProgressEvent {
        job_id,
        status: "completed".to_string(),
        progress_percent: 100.0,
        elapsed_seconds: start_inst.elapsed().as_secs_f64(),
        output_path: Some(out_path.to_string_lossy().to_string()),
        output_size_bytes: Some(final_size),
        message: "Export completed and verified.".to_string(),
    });

    Ok((out_path, final_size))
}

/// Performs an instantaneous lossless trim using stream copy (`-map 0 -c copy`),
/// preserving original video quality and all separate audio tracks.
pub fn trim_recording_lossless(
    source_path: &Path,
    start_seconds: f64,
    end_seconds: f64,
    output_path: &Path,
) -> Result<u64, String> {
    let ffmpeg_path = locate_ffmpeg().ok_or("FFmpeg binary not found for trimming.")?;
    if !source_path.is_file() {
        return Err(format!("Source file '{}' does not exist.", source_path.display()));
    }
    if end_seconds <= start_seconds + 0.1 {
        return Err("End time must be at least 0.1s after start time.".to_string());
    }

    let mut args: Vec<String> = vec![
        "-y".into(),
        "-hide_banner".into(),
        "-loglevel".into(),
        "error".into(),
        "-ss".into(),
        format!("{:.2}", start_seconds.max(0.0)),
        "-to".into(),
        format!("{:.2}", end_seconds),
        "-i".into(),
        source_path.to_string_lossy().to_string(),
        "-map".into(),
        "0".into(),
        "-c".into(),
        "copy".into(),
        "-avoid_negative_ts".into(),
        "make_zero".into(),
    ];

    if output_path
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.eq_ignore_ascii_case("mp4"))
        .unwrap_or(true)
    {
        args.extend(["-movflags".into(), "+faststart".into()]);
    }

    args.push(output_path.to_string_lossy().to_string());

    let out = Command::new(&ffmpeg_path)
        .args(&args)
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .map_err(|e| format!("Failed running FFmpeg trim: {}", e))?;

    if !out.status.success() {
        let _ = fs::remove_file(output_path);
        let stderr = String::from_utf8_lossy(&out.stderr);
        return Err(format!("Failed to trim video: {}", stderr.trim()));
    }

    validate_video_file(output_path)
}

/// Extracts a specific audio track (`0` = System/Main, `1` = Microphone) as MP3 or WAV.
pub fn extract_audio_track(
    source_path: &Path,
    track_index: usize,
    format: &str,
    output_path: &Path,
) -> Result<u64, String> {
    let ffmpeg_path = locate_ffmpeg().ok_or("FFmpeg binary not found for audio extraction.")?;
    if !source_path.is_file() {
        return Err(format!("Source file '{}' does not exist.", source_path.display()));
    }

    let mut args: Vec<String> = vec![
        "-y".into(),
        "-hide_banner".into(),
        "-loglevel".into(),
        "error".into(),
        "-i".into(),
        source_path.to_string_lossy().to_string(),
        "-vn".into(),
        "-map".into(),
        format!("0:a:{}", track_index),
    ];

    if format.eq_ignore_ascii_case("wav") {
        args.extend(["-c:a".into(), "pcm_s16le".into(), "-ar".into(), "48000".into()]);
    } else {
        args.extend(["-c:a".into(), "libmp3lame".into(), "-b:a".into(), "192k".into()]);
    }

    args.push(output_path.to_string_lossy().to_string());

    let out = Command::new(&ffmpeg_path)
        .args(&args)
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .map_err(|e| format!("Failed running FFmpeg audio extract: {}", e))?;

    if !out.status.success() {
        let _ = fs::remove_file(output_path);
        let stderr = String::from_utf8_lossy(&out.stderr);
        return Err(format!("Failed to extract audio track: {}", stderr.trim()));
    }

    let meta = fs::metadata(output_path)
        .map_err(|e| format!("Extracted audio file missing: {}", e))?;
    if meta.len() < 128 {
        let _ = fs::remove_file(output_path);
        return Err("Extracted audio file is empty.".to_string());
    }
    Ok(meta.len())
}

/// Converts a recording into a crisp animated GIF using a two-pass palette filtergraph.
pub fn export_recording_gif(
    source_path: &Path,
    fps: u32,
    width: u32,
    output_path: &Path,
) -> Result<u64, String> {
    let ffmpeg_path = locate_ffmpeg().ok_or("FFmpeg binary not found for GIF export.")?;
    if !source_path.is_file() {
        return Err(format!("Source file '{}' does not exist.", source_path.display()));
    }

    let safe_fps = fps.clamp(5, 24);
    let safe_width = width.clamp(320, 1280);
    let vf = format!(
        "fps={},scale={}:-1:flags=lanczos,split[s0][s1];[s0]palettegen[p];[s1][p]paletteuse",
        safe_fps, safe_width
    );

    let out = Command::new(&ffmpeg_path)
        .args([
            "-y",
            "-hide_banner",
            "-loglevel",
            "error",
            "-i",
            &source_path.to_string_lossy(),
            "-vf",
            &vf,
            &output_path.to_string_lossy(),
        ])
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .map_err(|e| format!("Failed running FFmpeg GIF export: {}", e))?;

    if !out.status.success() {
        let _ = fs::remove_file(output_path);
        let stderr = String::from_utf8_lossy(&out.stderr);
        return Err(format!("Failed to export GIF: {}", stderr.trim()));
    }

    let meta = fs::metadata(output_path)
        .map_err(|e| format!("GIF output file missing: {}", e))?;
    if meta.len() < 128 {
        let _ = fs::remove_file(output_path);
        return Err("Exported GIF file is empty.".to_string());
    }
    Ok(meta.len())
}

/// Applies a smooth center/region Smart Zoom Focus effect to a recording using FFmpeg,
/// preserving output dimensions and all separate audio tracks.
pub fn export_zoom_focus_video(
    source_path: &Path,
    focus_x_pct: f64,
    focus_y_pct: f64,
    zoom_factor: f64,
    src_width: u32,
    src_height: u32,
    output_path: &Path,
) -> Result<u64, String> {
    let ffmpeg_path = locate_ffmpeg().ok_or("FFmpeg binary not found for Zoom Focus export.")?;
    if !source_path.is_file() {
        return Err(format!("Source file '{}' does not exist.", source_path.display()));
    }

    let z = zoom_factor.clamp(1.1, 2.5);
    let fx = focus_x_pct.clamp(0.0, 1.0);
    let fy = focus_y_pct.clamp(0.0, 1.0);
    let out_w = (src_width & !1).max(2);
    let out_h = (src_height & !1).max(2);
    let scaled_w = (((out_w as f64) * z).round() as u32 & !1).max(out_w);
    let scaled_h = (((out_h as f64) * z).round() as u32 & !1).max(out_h);
    let max_x = scaled_w.saturating_sub(out_w);
    let max_y = scaled_h.saturating_sub(out_h);
    let crop_x = ((max_x as f64) * fx).round() as u32;
    let crop_y = ((max_y as f64) * fy).round() as u32;

    let vf = format!(
        "scale={}:{}:flags=lanczos,crop={}:{}:{}:{}",
        scaled_w, scaled_h, out_w, out_h, crop_x, crop_y
    );

    let out = Command::new(&ffmpeg_path)
        .args([
            "-y",
            "-hide_banner",
            "-loglevel",
            "error",
            "-i",
            &source_path.to_string_lossy(),
            "-map",
            "0:v:0",
            "-map",
            "0:a?",
            "-vf",
            &vf,
            "-c:v",
            "libx264",
            "-preset",
            "fast",
            "-crf",
            "20",
            "-pix_fmt",
            "yuv420p",
            "-c:a",
            "copy",
            "-movflags",
            "+faststart",
            &output_path.to_string_lossy(),
        ])
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .map_err(|e| format!("Failed running FFmpeg Zoom Focus export: {}", e))?;

    if !out.status.success() {
        let _ = fs::remove_file(output_path);
        let stderr = String::from_utf8_lossy(&out.stderr);
        return Err(format!("Failed to export Zoom Focus video: {}", stderr.trim()));
    }

    validate_video_file(output_path)
}

/// Locates an offline Whisper CLI binary (`whisper-cli.exe`, `whisper.exe`, or `whisper`) on the system.
pub fn locate_whisper() -> Option<PathBuf> {
    let bin_names: &[&str] = if cfg!(windows) {
        &["whisper-cli.exe", "whisper.exe", "whisper-cpp.exe"]
    } else {
        &["whisper-cli", "whisper"]
    };

    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            for name in bin_names {
                let candidate = dir.join(name);
                if candidate.is_file() {
                    return Some(candidate);
                }
                let sub = dir.join("whisper").join(name);
                if sub.is_file() {
                    return Some(sub);
                }
            }
        }
    }

    #[cfg(windows)]
    if let Ok(local_app_data) = std::env::var("LOCALAPPDATA") {
        let wdir = PathBuf::from(local_app_data).join("Recora").join("whisper");
        for name in bin_names {
            let p = wdir.join(name);
            if p.is_file() {
                return Some(p);
            }
        }
    }

    let lookup_cmd = if cfg!(windows) { "where.exe" } else { "which" };
    for name in ["whisper-cli", "whisper"] {
        if let Ok(out) = Command::new(lookup_cmd)
            .arg(name)
            .creation_flags(CREATE_NO_WINDOW)
            .output()
        {
            if out.status.success() {
                let s = String::from_utf8_lossy(&out.stdout);
                for line in s.lines() {
                    let p = PathBuf::from(line.trim());
                    if p.is_file() {
                        return Some(p);
                    }
                }
            }
        }
    }

    None
}

/// Generates an offline `.srt` subtitle file from a recording's audio track using a local Whisper CLI.
pub fn generate_subtitles_srt(
    source_path: &Path,
    track_index: usize,
    output_srt_path: &Path,
) -> Result<u64, String> {
    let whisper_path = locate_whisper().ok_or_else(|| {
        "Local Whisper CLI was not found. Install OpenAI Whisper (`pip install openai-whisper`) or place `whisper-cli.exe` in %LOCALAPPDATA%\\Recora\\whisper to generate offline .srt subtitles.".to_string()
    })?;
    let ffmpeg_path = locate_ffmpeg().ok_or("FFmpeg binary not found for subtitle audio prep.")?;

    let temp_wav = crate::storage::temp_work_dir()
        .join(format!("sub_{}.wav", uuid::Uuid::new_v4()));

    let prep = Command::new(&ffmpeg_path)
        .args([
            "-y",
            "-hide_banner",
            "-loglevel",
            "error",
            "-i",
            &source_path.to_string_lossy(),
            "-vn",
            "-map",
            &format!("0:a:{}", track_index),
            "-ac",
            "1",
            "-ar",
            "16000",
            "-c:a",
            "pcm_s16le",
            &temp_wav.to_string_lossy(),
        ])
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .map_err(|e| format!("Failed preparing audio for subtitles: {}", e))?;

    if !prep.status.success() {
        let _ = fs::remove_file(&temp_wav);
        let stderr = String::from_utf8_lossy(&prep.stderr);
        return Err(format!("Could not extract audio track for subtitles: {}", stderr.trim()));
    }

    let out_dir = output_srt_path
        .parent()
        .ok_or("Invalid subtitle output directory.")?;
    let bin_lower = whisper_path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("")
        .to_lowercase();

    let res = if bin_lower.contains("whisper-cli") || bin_lower.contains("whisper-cpp") {
        let stem = output_srt_path
            .with_extension("")
            .to_string_lossy()
            .to_string();
        let mut cmd = Command::new(&whisper_path);
        cmd.args(["-f", &temp_wav.to_string_lossy(), "-osrt", "-of", &stem]);
        if let Some(model_dir) = whisper_path.parent() {
            for m in ["ggml-base.bin", "ggml-small.bin", "ggml-tiny.bin"] {
                let mp = model_dir.join(m);
                if mp.is_file() {
                    cmd.args(["-m", &mp.to_string_lossy()]);
                    break;
                }
            }
        }
        cmd.creation_flags(CREATE_NO_WINDOW).output()
    } else {
        Command::new(&whisper_path)
            .args([
                &temp_wav.to_string_lossy(),
                "--model",
                "base",
                "--output_format",
                "srt",
                "--output_dir",
                &out_dir.to_string_lossy(),
            ])
            .creation_flags(CREATE_NO_WINDOW)
            .output()
    };

    let produced_from_temp = out_dir.join(
        temp_wav
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("sub")
            .to_string()
            + ".srt",
    );
    let _ = fs::remove_file(&temp_wav);

    let out = res.map_err(|e| format!("Failed running Whisper CLI: {}", e))?;
    if !out.status.success() {
        let stderr = String::from_utf8_lossy(&out.stderr);
        return Err(format!("Whisper transcription failed: {}", stderr.trim()));
    }

    if produced_from_temp.is_file() && produced_from_temp != output_srt_path {
        let _ = fs::rename(&produced_from_temp, output_srt_path);
    }

    let meta = fs::metadata(output_srt_path)
        .map_err(|e| format!("Subtitle .srt file was not generated: {}", e))?;
    Ok(meta.len())
}

/// Changes video playback speed (`0.5x` - `2.0x`) while keeping audio pitch natural via `atempo`.
pub fn export_speed_video(
    source_path: &Path,
    speed: f64,
    has_audio: bool,
    output_path: &Path,
) -> Result<u64, String> {
    let ffmpeg_path = locate_ffmpeg().ok_or("FFmpeg binary not found for speed export.")?;
    if !source_path.is_file() {
        return Err(format!("Source file '{}' does not exist.", source_path.display()));
    }
    let s = speed.clamp(0.5, 2.0);
    let vf = format!("setpts={:.4}*PTS", 1.0 / s);

    let mut args: Vec<String> = vec![
        "-y".into(),
        "-hide_banner".into(),
        "-loglevel".into(),
        "error".into(),
        "-i".into(),
        source_path.to_string_lossy().to_string(),
        "-map".into(),
        "0:v:0".into(),
        "-vf".into(),
        vf,
        "-c:v".into(),
        "libx264".into(),
        "-preset".into(),
        "fast".into(),
        "-crf".into(),
        "20".into(),
        "-pix_fmt".into(),
        "yuv420p".into(),
    ];

    if has_audio {
        args.extend([
            "-map".into(),
            "0:a?".into(),
            "-af".into(),
            format!("atempo={:.3}", s),
            "-c:a".into(),
            "aac".into(),
            "-ac".into(),
            AAC_CHANNELS.into(),
            "-b:a".into(),
            "192k".into(),
        ]);
    }

    args.extend(["-movflags".into(), "+faststart".into(), output_path.to_string_lossy().to_string()]);

    let out = Command::new(&ffmpeg_path)
        .args(&args)
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .map_err(|e| format!("Failed running FFmpeg speed export: {}", e))?;

    if !out.status.success() {
        let _ = fs::remove_file(output_path);
        let stderr = String::from_utf8_lossy(&out.stderr);
        return Err(format!("Failed exporting speed-adjusted video: {}", stderr.trim()));
    }

    validate_video_file(output_path)
}

/// Converts a landscape recording into a vertical 9:16 (1080x1920) Shorts/Reels clip
/// with a smooth blurred background and sharp centered foreground.
pub fn export_vertical_shorts(source_path: &Path, output_path: &Path) -> Result<u64, String> {
    let ffmpeg_path = locate_ffmpeg().ok_or("FFmpeg binary not found for 9:16 export.")?;
    if !source_path.is_file() {
        return Err(format!("Source file '{}' does not exist.", source_path.display()));
    }

    let fc = "[0:v]scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,boxblur=25:5[bg];\
              [0:v]scale=1080:1920:force_original_aspect_ratio=decrease:force_divisible_by=2[fg];\
              [bg][fg]overlay=(W-w)/2:(H-h)/2[v]";

    let out = Command::new(&ffmpeg_path)
        .args([
            "-y",
            "-hide_banner",
            "-loglevel",
            "error",
            "-i",
            &source_path.to_string_lossy(),
            "-filter_complex",
            fc,
            "-map",
            "[v]",
            "-map",
            "0:a?",
            "-c:v",
            "libx264",
            "-preset",
            "fast",
            "-crf",
            "21",
            "-pix_fmt",
            "yuv420p",
            "-c:a",
            "copy",
            "-movflags",
            "+faststart",
            &output_path.to_string_lossy(),
        ])
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .map_err(|e| format!("Failed running FFmpeg 9:16 export: {}", e))?;

    if !out.status.success() {
        let _ = fs::remove_file(output_path);
        let stderr = String::from_utf8_lossy(&out.stderr);
        return Err(format!("Failed exporting 9:16 vertical video: {}", stderr.trim()));
    }

    validate_video_file(output_path)
}

/// Escapes a value for use, unquoted, as a filter option inside a filtergraph: once for the
/// filter's option parser (`\\ ' :`), then once for the graph parser (`\\ ' [ ] , ;`).
fn escape_filter_value(value: &str) -> String {
    let escape = |s: &str, special: &str| -> String {
        let mut out = String::with_capacity(s.len() + 8);
        for c in s.chars() {
            if special.contains(c) {
                out.push('\\');
            }
            out.push(c);
        }
        out
    };
    escape(&escape(value, "\\':"), "\\'[],;")
}

/// Escapes a file path for a filter option (forward slashes work on Windows too).
fn escape_filter_path(path: &str) -> String {
    if cfg!(windows) {
        escape_filter_value(&path.replace('\\', "/"))
    } else {
        escape_filter_value(path)
    }
}

/// Start of a `drawtext` filter for literal user text, with a font that can display it.
/// `drawtext` has no font fallback, so Bangla/Hindi etc. would otherwise render as empty boxes.
fn drawtext_base(text: &str) -> String {
    let indic = text.chars().any(|c| ('\u{0900}'..='\u{0DFF}').contains(&c));
    let candidates: &[&str] = if indic {
        &[
            "C:/Windows/Fonts/Nirmala.ttc",
            "C:/Windows/Fonts/Nirmala.ttf",
            "C:/Windows/Fonts/vrinda.ttf",
        ]
    } else {
        &["C:/Windows/Fonts/segoeui.ttf", "C:/Windows/Fonts/arial.ttf"]
    };
    let font = candidates
        .iter()
        .find(|p| Path::new(p).is_file())
        .map(|p| format!(":fontfile={}", escape_filter_path(p)))
        .unwrap_or_default();
    format!("drawtext=text={}:expansion=none{}", escape_filter_value(text), font)
}

/// Burns a crisp text watermark badge into the selected corner of a recording.
pub fn export_watermarked_video(
    source_path: &Path,
    text: &str,
    corner: &str,
    output_path: &Path,
) -> Result<u64, String> {
    let ffmpeg_path = locate_ffmpeg().ok_or("FFmpeg binary not found for watermark export.")?;
    if !source_path.is_file() {
        return Err(format!("Source file '{}' does not exist.", source_path.display()));
    }

    let text = text.trim();
    if text.is_empty() {
        return Err("Watermark text cannot be empty.".to_string());
    }

    let (x, y) = match corner {
        "tl" => ("24", "24"),
        "tr" => ("w-tw-24", "24"),
        "bl" => ("24", "h-th-24"),
        _ => ("w-tw-24", "h-th-24"),
    };

    let vf = format!(
        "{}:x={}:y={}:fontsize=26:fontcolor=white:box=1:boxcolor=black@0.48:boxborderw=10",
        drawtext_base(text), x, y
    );

    let out = Command::new(&ffmpeg_path)
        .args([
            "-y",
            "-hide_banner",
            "-loglevel",
            "error",
            "-i",
            &source_path.to_string_lossy(),
            "-map",
            "0:v:0",
            "-map",
            "0:a?",
            "-vf",
            &vf,
            "-c:v",
            "libx264",
            "-preset",
            "fast",
            "-crf",
            "20",
            "-pix_fmt",
            "yuv420p",
            "-c:a",
            "copy",
            "-movflags",
            "+faststart",
            &output_path.to_string_lossy(),
        ])
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .map_err(|e| format!("Failed running FFmpeg watermark export: {}", e))?;

    if !out.status.success() {
        let _ = fs::remove_file(output_path);
        let stderr = String::from_utf8_lossy(&out.stderr);
        return Err(format!("Failed applying watermark: {}", stderr.trim()));
    }

    validate_video_file(output_path)
}

/// Parses `silencedetect` log output into `(start, end)` pairs.
fn parse_silences(log: &str, duration: f64) -> Vec<(f64, f64)> {
    let number_after = |line: &str, key: &str| -> Option<f64> {
        line.split_once(key)?.1.split_whitespace().next()?.parse().ok()
    };
    let mut silences = Vec::new();
    let mut open: Option<f64> = None;
    for line in log.lines() {
        if let Some(start) = number_after(line, "silence_start:") {
            open = Some(start.max(0.0));
        } else if let Some(end) = number_after(line, "silence_end:") {
            if let Some(start) = open.take() {
                silences.push((start, end));
            }
        }
    }
    if let Some(start) = open {
        silences.push((start, duration));
    }
    silences
}

/// Video frame ranges `[from, to)` to keep once the silences are cut out, leaving a short pause
/// around speech so words are not clipped.
fn frames_to_keep(silences: &[(f64, f64)], duration: f64, fps: f64) -> Vec<(u64, u64)> {
    const PADDING: f64 = 0.15;
    // Bounds the filter length well below the Windows command-line limit.
    const MAX_CUTS: usize = 200;

    let mut cuts: Vec<(f64, f64)> = silences
        .iter()
        .map(|&(s, e)| {
            let s = if s <= 0.05 { 0.0 } else { s + PADDING };
            let e = if e >= duration - 0.05 { duration } else { e - PADDING };
            (s, e)
        })
        .filter(|(s, e)| e - s > 0.1)
        .collect();
    if cuts.len() > MAX_CUTS {
        cuts.sort_by(|a, b| (b.1 - b.0).total_cmp(&(a.1 - a.0)));
        cuts.truncate(MAX_CUTS);
        cuts.sort_by(|a, b| a.0.total_cmp(&b.0));
    }

    let frame = |t: f64| (t * fps).round() as u64;
    let mut keep = Vec::new();
    let mut from = 0u64;
    for (s, e) in cuts {
        if frame(s) > from {
            keep.push((from, frame(s)));
        }
        from = frame(e);
    }
    if frame(duration) > from {
        keep.push((from, frame(duration)));
    }
    keep
}

/// Cuts long silent pauses out of the picture and every audio track together, so they stay in sync.
/// A pause only counts if all audio tracks are silent.
pub fn export_remove_silence(source_path: &Path, output_path: &Path) -> Result<u64, String> {
    let ffmpeg_path = locate_ffmpeg().ok_or("FFmpeg binary not found for silence removal.")?;
    if !source_path.is_file() {
        return Err(format!("Source file '{}' does not exist.", source_path.display()));
    }
    let media = probe_media(source_path)?;
    if media.audio_streams == 0 {
        return Err("This recording has no audio, so there are no silent pauses to cut.".to_string());
    }

    let labels: Vec<String> = (0..media.audio_streams).map(|i| format!("0:a:{}", i)).collect();
    let label_refs: Vec<&str> = labels.iter().map(|s| s.as_str()).collect();
    let detect = Command::new(&ffmpeg_path)
        .args(["-hide_banner", "-nostats", "-i"])
        .arg(source_path)
        .args([
            "-filter_complex",
            &format!("{},silencedetect=noise=-40dB:d=0.8[a]", amix_filter(&label_refs)),
            "-map",
            "[a]",
            "-f",
            "null",
            "-",
        ])
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .map_err(|e| format!("Failed running FFmpeg silence detection: {}", e))?;
    let log = String::from_utf8_lossy(&detect.stderr);
    if !detect.status.success() {
        return Err(format!("Silence detection failed: {}", log.trim()));
    }

    let silences = parse_silences(&log, media.duration);
    let keep = frames_to_keep(&silences, media.duration, media.fps);
    let total_frames = (media.duration * media.fps).round() as u64;
    if keep.is_empty() {
        return Err("The whole recording is silent, so nothing would be left.".to_string());
    }
    if keep == [(0, total_frames)] {
        return Err("No silent pauses longer than 0.8 seconds were found.".to_string());
    }

    let fps = media.fps;
    let video_expr: Vec<String> = keep
        .iter()
        .map(|&(a, b)| format!("between(n,{},{})", a, b - 1))
        .collect();
    let audio_expr: Vec<String> = keep
        .iter()
        .map(|&(a, b)| format!("between(t,{:.3},{:.3})", a as f64 / fps, b as f64 / fps - 0.003))
        .collect();
    let mut graph = format!(
        "[0:v:0]fps={fps},select='{}',setpts=N/({fps}*TB)[v]",
        video_expr.join("+")
    );
    let mut maps: Vec<String> = vec!["-map".into(), "[v]".into()];
    for i in 0..media.audio_streams {
        // `aselect` keeps or drops whole audio frames; 5 ms ones make the cuts precise.
        graph.push_str(&format!(
            ";[0:a:{i}]aresample=48000,asetnsamples=n=240,aselect='{}',asetpts=N/SR/TB[a{i}]",
            audio_expr.join("+")
        ));
        maps.extend(["-map".into(), format!("[a{}]", i)]);
    }

    let out = Command::new(&ffmpeg_path)
        .args(["-y", "-hide_banner", "-loglevel", "error", "-i"])
        .arg(source_path)
        .args(["-filter_complex", &graph])
        .args(&maps)
        .args([
            "-c:v", "libx264", "-preset", "fast", "-crf", "20", "-pix_fmt", "yuv420p", "-c:a",
            "aac", "-ac", AAC_CHANNELS, "-b:a", "192k", "-movflags", "+faststart",
        ])
        .arg(output_path)
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .map_err(|e| format!("Failed running FFmpeg silence removal: {}", e))?;

    if !out.status.success() {
        let _ = fs::remove_file(output_path);
        let stderr = String::from_utf8_lossy(&out.stderr);
        return Err(format!("Failed removing silence: {}", stderr.trim()));
    }

    validate_video_file(output_path)
}

// ---------------------------------------------------------------------------
// Offline Multi-Track Video & Audio Timeline Editor Engine
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EditorAudioStreamInfo {
    pub stream_index: usize,
    pub title: String,
    pub codec: String,
    pub channels: u16,
    pub sample_rate: u32,
    pub waveform: Vec<f32>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VideoEditorInfo {
    pub duration_seconds: f64,
    pub width: u32,
    pub height: u32,
    pub fps: f64,
    pub audio_streams: Vec<EditorAudioStreamInfo>,
    pub filmstrip: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EditorVideoClip {
    pub start: f64,
    pub end: f64,
    pub speed: f64,
    pub deleted: bool,
    #[serde(default)]
    pub reverse: bool,
    #[serde(default)]
    pub freeze_duration: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EditorBlurRegion {
    pub x_pct: f64,
    pub y_pct: f64,
    pub w_pct: f64,
    pub h_pct: f64,
    pub start: f64,
    pub end: f64,
    #[serde(default = "default_blur_strength")]
    pub strength: u32,
}

fn default_blur_strength() -> u32 {
    16
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EditorTimedText {
    pub text: String,
    pub x_pct: f64,
    pub y_pct: f64,
    pub start: f64,
    pub end: f64,
    #[serde(default = "default_font_size")]
    pub font_size: u32,
}

fn default_font_size() -> u32 {
    28
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EditorZoomKeyframe {
    pub start: f64,
    pub end: f64,
    pub scale: f64,
    pub x_pct: f64,
    pub y_pct: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EditorAudioTrackConfig {
    pub stream_index: usize,
    pub title: String,
    pub muted: bool,
    pub volume: f32,
    pub noise_remove: bool,
    pub normalize: bool,
    pub remove_silence: bool,
    pub fade_in: f64,
    pub fade_out: f64,
    pub trim_start: f64,
    pub trim_end: f64,
    pub linked: bool,
    #[serde(default)]
    pub voice_fx: String, // "none" | "deep" | "chipmunk" | "echo" | "bass"
    #[serde(default)]
    pub eq_low_db: f32,
    #[serde(default)]
    pub eq_mid_db: f32,
    #[serde(default)]
    pub eq_high_db: f32,
    #[serde(default)]
    pub limiter_enabled: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TimelineEditProject {
    pub video_clips: Vec<EditorVideoClip>,
    pub audio_tracks: Vec<EditorAudioTrackConfig>,
    pub keep_separate_tracks: bool,
    pub crop_aspect: String,
    pub rotation: u32,
    pub flip_h: bool,
    pub flip_v: bool,
    pub brightness: f32,
    pub contrast: f32,
    pub saturation: f32,
    pub watermark_text: Option<String>,
    pub watermark_position: Option<String>,
    pub global_speed: f64,
    #[serde(default)]
    pub blur_regions: Vec<EditorBlurRegion>,
    #[serde(default)]
    pub timed_texts: Vec<EditorTimedText>,
    #[serde(default)]
    pub zoom_keyframes: Vec<EditorZoomKeyframe>,
    #[serde(default)]
    pub srt_path: Option<String>,
    #[serde(default)]
    pub extra_audio_path: Option<String>,
    #[serde(default = "default_music_vol")]
    pub extra_audio_volume: f32,
    #[serde(default)]
    pub auto_ducking: bool,
    #[serde(default)]
    pub video_fade_in: f64,
    #[serde(default)]
    pub video_fade_out: f64,
    #[serde(default)]
    pub vignette: bool,
    #[serde(default)]
    pub sharpen: bool,
    #[serde(default)]
    pub film_grain: bool,
    #[serde(default)]
    pub chroma_key_enabled: bool,
    #[serde(default)]
    pub chroma_key_color: String,
    #[serde(default)]
    pub chroma_key_similarity: f32,
    #[serde(default)]
    pub transition_style: String, // "none" | "fade" | "dissolve" | "wipeleft" | "slideleft"
    #[serde(default)]
    pub overlay_image_path: Option<String>,
    #[serde(default)]
    pub overlay_image_pos: Option<String>,
    #[serde(default)]
    pub overlay_image_scale: f32,
    #[serde(default)]
    pub gamma: f32, // 0.5 .. 2.0 (default 1.0)
    #[serde(default)]
    pub temperature: f32, // -1.0 (cool) .. 1.0 (warm)
    #[serde(default)]
    pub export_crf: u32, // 14 (Master), 18 (High), 20 (Standard), 26 (Small)
    #[serde(default)]
    pub tint: f32, // -1.0 (green) .. 1.0 (magenta)
    #[serde(default)]
    pub hue_deg: f32, // -180 .. 180
    #[serde(default)]
    pub shadows_warm: f32, // -1.0 .. 1.0
    #[serde(default)]
    pub highlights_warm: f32, // -1.0 .. 1.0
    #[serde(default)]
    pub lut_cube_path: Option<String>,
}

fn default_music_vol() -> f32 {
    0.35
}

fn locate_ffprobe_for(ffmpeg_path: &Path) -> Option<PathBuf> {
    let exe_name = if cfg!(windows) { "ffprobe.exe" } else { "ffprobe" };
    if let Some(parent) = ffmpeg_path.parent() {
        let candidate = parent.join(exe_name);
        if candidate.is_file() {
            return Some(candidate);
        }
    }
    if Command::new(exe_name)
        .arg("-version")
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .creation_flags(CREATE_NO_WINDOW)
        .status()
        .map(|s| s.success())
        .unwrap_or(false)
    {
        return Some(PathBuf::from(exe_name));
    }
    None
}

#[derive(Debug, Clone)]
pub struct MediaInfo {
    pub duration: f64,
    pub width: u32,
    pub height: u32,
    pub fps: f64,
    pub audio_streams: usize,
}

/// Reads real duration, dimensions, frame rate and audio stream count with ffprobe.
pub fn probe_media(path: &Path) -> Result<MediaInfo, String> {
    let ffmpeg_path = locate_ffmpeg().ok_or("FFmpeg binary not found.")?;
    let ffprobe_path = locate_ffprobe_for(&ffmpeg_path)
        .ok_or("ffprobe was not found. It ships with FFmpeg; please reinstall FFmpeg.")?;
    let out = Command::new(&ffprobe_path)
        .args(["-v", "error", "-print_format", "json", "-show_format", "-show_streams"])
        .arg(path)
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .map_err(|e| format!("Failed running ffprobe: {}", e))?;
    if !out.status.success() {
        return Err(format!(
            "'{}' could not be read: {}",
            path.display(),
            String::from_utf8_lossy(&out.stderr).trim()
        ));
    }
    let json: serde_json::Value = serde_json::from_slice(&out.stdout)
        .map_err(|e| format!("Unexpected ffprobe output: {}", e))?;
    let streams = json["streams"].as_array().cloned().unwrap_or_default();
    let video = streams
        .iter()
        .find(|s| s["codec_type"] == "video")
        .ok_or_else(|| format!("'{}' has no video stream.", path.display()))?;
    let fps = video["r_frame_rate"]
        .as_str()
        .and_then(|r| r.split_once('/'))
        .and_then(|(n, d)| Some(n.parse::<f64>().ok()? / d.parse::<f64>().ok()?))
        .filter(|f| f.is_finite() && *f >= 1.0)
        .unwrap_or(30.0);
    Ok(MediaInfo {
        duration: json["format"]["duration"]
            .as_str()
            .and_then(|d| d.parse().ok())
            .unwrap_or(0.0),
        width: video["width"].as_u64().unwrap_or(0) as u32,
        height: video["height"].as_u64().unwrap_or(0) as u32,
        fps,
        audio_streams: streams.iter().filter(|s| s["codec_type"] == "audio").count(),
    })
}

fn extract_audio_waveform(
    ffmpeg_path: &Path,
    source_path: &Path,
    audio_idx: usize,
    bins: usize,
) -> Vec<f32> {
    let bins = bins.clamp(16, 240);
    let out = Command::new(ffmpeg_path)
        .args([
            "-hide_banner",
            "-loglevel",
            "error",
            "-i",
            &source_path.to_string_lossy(),
            "-map",
            &format!("0:a:{}", audio_idx),
            "-ac",
            "1",
            "-ar",
            "400",
            "-f",
            "s16le",
            "pipe:1",
        ])
        .creation_flags(CREATE_NO_WINDOW)
        .output();

    let Ok(output) = out else {
        return vec![0.1; bins];
    };
    if !output.status.success() || output.stdout.len() < 4 {
        return vec![0.1; bins];
    }

    let sample_count = output.stdout.len() / 2;
    let mut samples = Vec::with_capacity(sample_count);
    for chunk in output.stdout.chunks_exact(2) {
        let v = i16::from_le_bytes([chunk[0], chunk[1]]) as f32 / 32768.0;
        samples.push(v.abs());
    }

    let mut peaks = Vec::with_capacity(bins);
    let step = (sample_count as f32 / bins as f32).max(1.0);
    let mut max_peak = 0.01f32;
    for b in 0..bins {
        let start = ((b as f32) * step) as usize;
        let end = (((b + 1) as f32) * step).ceil() as usize;
        let slice_end = end.min(samples.len());
        let mut p = 0.0f32;
        if start < slice_end {
            for &s in &samples[start..slice_end] {
                if s > p {
                    p = s;
                }
            }
        }
        if p > max_peak {
            max_peak = p;
        }
        peaks.push(p);
    }

    for p in &mut peaks {
        *p = (*p / max_peak).clamp(0.03, 1.0);
    }
    peaks
}

fn extract_filmstrip_data_urls(
    ffmpeg_path: &Path,
    source_path: &Path,
    duration: f64,
    count: usize,
) -> Vec<String> {
    use base64::Engine;
    let count = count.clamp(4, 8);
    let dur = duration.max(0.5);
    let temp_dir = std::env::temp_dir().join(format!("recora_strip_{}", uuid::Uuid::new_v4()));
    if fs::create_dir_all(&temp_dir).is_err() {
        return Vec::new();
    }

    let fps = (count as f64 / dur).max(0.05);
    let out_pattern = temp_dir.join("f_%02d.jpg");
    let vf = format!("fps={:.4},scale=96:-2", fps);

    let status = Command::new(ffmpeg_path)
        .args([
            "-y",
            "-hide_banner",
            "-loglevel",
            "error",
            "-threads",
            "2",
            "-i",
            &source_path.to_string_lossy(),
            "-vf",
            &vf,
            "-frames:v",
            &count.to_string(),
            "-q:v",
            "10",
            &out_pattern.to_string_lossy(),
        ])
        .creation_flags(CREATE_NO_WINDOW)
        .status();

    let mut frames = Vec::new();
    if status.map(|s| s.success()).unwrap_or(false) {
        let mut paths: Vec<PathBuf> = fs::read_dir(&temp_dir)
            .ok()
            .into_iter()
            .flatten()
            .flatten()
            .map(|e| e.path())
            .filter(|p| p.extension().and_then(|e| e.to_str()) == Some("jpg"))
            .collect();
        paths.sort();
        for p in paths {
            if let Ok(bytes) = fs::read(&p) {
                let encoded = base64::engine::general_purpose::STANDARD.encode(bytes);
                frames.push(format!("data:image/jpeg;base64,{}", encoded));
            }
        }
    }

    let _ = fs::remove_dir_all(&temp_dir);
    frames
}

pub fn probe_video_editor_info(source_path: &Path) -> Result<VideoEditorInfo, String> {
    let ffmpeg_path = locate_ffmpeg().ok_or("FFmpeg binary not found.")?;
    if !source_path.is_file() {
        return Err(format!("Source file '{}' does not exist.", source_path.display()));
    }

    let mut duration = 0.0f64;
    let mut width = 0u32;
    let mut height = 0u32;
    let mut fps = 30.0f64;
    let mut audio_streams = Vec::new();

    if let Some(ffprobe_path) = locate_ffprobe_for(&ffmpeg_path) {
        if let Ok(out) = Command::new(&ffprobe_path)
            .args([
                "-v",
                "quiet",
                "-print_format",
                "json",
                "-show_format",
                "-show_streams",
                &source_path.to_string_lossy(),
            ])
            .creation_flags(CREATE_NO_WINDOW)
            .output()
        {
            if out.status.success() {
                if let Ok(json) = serde_json::from_slice::<serde_json::Value>(&out.stdout) {
                    if let Some(d_str) = json["format"]["duration"].as_str() {
                        duration = d_str.parse::<f64>().unwrap_or(0.0);
                    }
                    if let Some(streams) = json["streams"].as_array() {
                        let mut a_idx = 0usize;
                        for s in streams {
                            match s["codec_type"].as_str() {
                                Some("video") if width == 0 => {
                                    width = s["width"].as_u64().unwrap_or(0) as u32;
                                    height = s["height"].as_u64().unwrap_or(0) as u32;
                                    if let Some(r_str) = s["r_frame_rate"].as_str() {
                                        let parts: Vec<&str> = r_str.split('/').collect();
                                        if parts.len() == 2 {
                                            let num = parts[0].parse::<f64>().unwrap_or(30.0);
                                            let den = parts[1].parse::<f64>().unwrap_or(1.0);
                                            if den > 0.0 {
                                                fps = ((num / den) * 100.0).round() / 100.0;
                                            }
                                        }
                                    }
                                    if duration <= 0.0 {
                                        if let Some(sd) = s["duration"].as_str() {
                                            duration = sd.parse::<f64>().unwrap_or(0.0);
                                        }
                                    }
                                }
                                Some("audio") => {
                                    let title = s["tags"]["title"]
                                        .as_str()
                                        .or_else(|| s["tags"]["handler_name"].as_str())
                                        .filter(|t| !t.trim().is_empty())
                                        .map(|t| t.trim().to_string())
                                        .unwrap_or_else(|| {
                                            if a_idx == 0 {
                                                "System Audio".to_string()
                                            } else if a_idx == 1 {
                                                "Microphone".to_string()
                                            } else {
                                                format!("Audio Track {}", a_idx + 1)
                                            }
                                        });
                                    let codec = s["codec_name"]
                                        .as_str()
                                        .unwrap_or("aac")
                                        .to_uppercase();
                                    let channels = s["channels"].as_u64().unwrap_or(2) as u16;
                                    let sample_rate = s["sample_rate"]
                                        .as_str()
                                        .and_then(|v| v.parse::<u32>().ok())
                                        .unwrap_or(48_000);
                                    let waveform = extract_audio_waveform(
                                        &ffmpeg_path,
                                        source_path,
                                        a_idx,
                                        64,
                                    );
                                    audio_streams.push(EditorAudioStreamInfo {
                                        stream_index: a_idx,
                                        title,
                                        codec,
                                        channels,
                                        sample_rate,
                                        waveform,
                                    });
                                    a_idx += 1;
                                }
                                _ => {}
                            }
                        }
                    }
                }
            }
        }
    }

    let filmstrip = extract_filmstrip_data_urls(&ffmpeg_path, source_path, duration.max(1.0), 8);

    Ok(VideoEditorInfo {
        duration_seconds: duration.max(0.1),
        width,
        height,
        fps,
        audio_streams,
        filmstrip,
    })
}

pub fn export_frame_image(
    source_path: &Path,
    timestamp_seconds: f64,
    output_path: &Path,
) -> Result<u64, String> {
    let ffmpeg_path = locate_ffmpeg().ok_or("FFmpeg binary not found.")?;
    if !source_path.is_file() {
        return Err(format!("Source file '{}' does not exist.", source_path.display()));
    }
    let ts = format!("{:.3}", timestamp_seconds.max(0.0));
    let out = Command::new(&ffmpeg_path)
        .args([
            "-y",
            "-hide_banner",
            "-loglevel",
            "error",
            "-ss",
            &ts,
            "-i",
            &source_path.to_string_lossy(),
            "-frames:v",
            "1",
            "-q:v",
            "2",
            &output_path.to_string_lossy(),
        ])
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .map_err(|e| format!("Failed exporting frame: {}", e))?;

    if !out.status.success() {
        let stderr = String::from_utf8_lossy(&out.stderr);
        return Err(format!("FFmpeg frame export failed: {}", stderr.trim()));
    }
    let size = fs::metadata(output_path).map(|m| m.len()).unwrap_or(0);
    if size < 64 {
        return Err("Exported image file is empty.".to_string());
    }
    Ok(size)
}

/// Sums labelled audio streams at their original loudness (plain `amix` divides each by the number
/// of inputs, which made every mixed export quieter).
fn amix_filter(labels: &[&str]) -> String {
    let inputs: String = labels.iter().map(|l| format!("[{}]", l)).collect();
    format!(
        "{}amix=inputs={}:duration=longest:normalize=0,{}",
        inputs,
        labels.len(),
        MIX_LIMITER
    )
}

/// Makes an audio stream exactly `seconds` long, padding with silence or cutting as needed.
fn pad_to(seconds: f64) -> String {
    format!("apad=whole_dur={0:.3},atrim=end={0:.3}", seconds)
}

fn clip_output_speed(clip: &EditorVideoClip, global_speed: f64) -> f64 {
    (clip.speed.clamp(0.5, 2.0) * global_speed).clamp(0.5, 4.0)
}

fn clip_play_seconds(clip: &EditorVideoClip, global_speed: f64) -> f64 {
    (clip.end - clip.start).max(0.05) / clip_output_speed(clip, global_speed)
}

fn clip_freeze_seconds(clip: &EditorVideoClip) -> f64 {
    if clip.freeze_duration > 0.05 {
        clip.freeze_duration.min(10.0)
    } else {
        0.0
    }
}

/// Text, blur and zoom items are placed on the *source* recording's timeline, but filters run after
/// clips were cut, reordered in time and sped up. Returns where `[start, end]` ends up in the output.
fn source_range_to_output(
    kept_clips: &[EditorVideoClip],
    global_speed: f64,
    start: f64,
    end: f64,
) -> Vec<(f64, f64)> {
    let mut ranges: Vec<(f64, f64)> = Vec::new();
    let mut offset = 0.0f64;
    for clip in kept_clips {
        let speed = clip_output_speed(clip, global_speed);
        let play = clip_play_seconds(clip, global_speed);
        let freeze = clip_freeze_seconds(clip);
        let from = start.max(clip.start);
        let to = end.min(clip.end);
        if to > from {
            let (a, mut b) = if clip.reverse {
                ((clip.end - to) / speed, (clip.end - from) / speed)
            } else {
                ((from - clip.start) / speed, (to - clip.start) / speed)
            };
            // Whatever covers the clip's last frame also covers its freeze frame.
            if b >= play - 0.05 {
                b = play + freeze;
            }
            let (a, b) = (offset + a, offset + b);
            match ranges.last_mut() {
                Some(last) if a - last.1 < 0.001 => last.1 = b,
                _ => ranges.push((a, b)),
            }
        }
        offset += play + freeze;
    }
    ranges
}

/// `enable=` expression for a source-time range, or `None` if all of it was cut away.
fn enable_on_output(
    kept_clips: &[EditorVideoClip],
    global_speed: f64,
    start: f64,
    end: f64,
) -> Option<String> {
    let ranges = source_range_to_output(kept_clips, global_speed, start, end);
    if ranges.is_empty() {
        return None;
    }
    let parts: Vec<String> = ranges
        .iter()
        .map(|(a, b)| format!("between(t,{:.3},{:.3})", a, b))
        .collect();
    Some(parts.join("+"))
}

fn atempo_chain(speed: f64) -> String {
    let mut s = speed.clamp(0.25, 4.0);
    let mut parts = Vec::new();
    while s > 2.0 {
        parts.push("atempo=2.0".to_string());
        s /= 2.0;
    }
    while s < 0.5 {
        parts.push("atempo=0.5".to_string());
        s /= 0.5;
    }
    parts.push(format!("atempo={:.3}", s));
    parts.join(",")
}

pub fn export_timeline_edit(
    source_path: &Path,
    output_path: &Path,
    project: &TimelineEditProject,
) -> Result<(u64, f64), String> {
    let ffmpeg_path = locate_ffmpeg().ok_or("FFmpeg binary not found.")?;
    if !source_path.is_file() {
        return Err(format!("Source file '{}' does not exist.", source_path.display()));
    }

    let kept_clips: Vec<EditorVideoClip> = project
        .video_clips
        .iter()
        .filter(|c| !c.deleted && c.end > c.start + 0.05)
        .cloned()
        .collect();
    if kept_clips.is_empty() {
        return Err(
            "No video clips remaining on the timeline. Restore at least one clip.".to_string(),
        );
    }

    let global_speed = project.global_speed.clamp(0.5, 2.0);
    let mut filters: Vec<String> = Vec::new();
    let mut v_concat_inputs = String::new();
    let mut total_out_duration = 0.0f64;

    for (i, clip) in kept_clips.iter().enumerate() {
        let clip_speed = clip_output_speed(clip, global_speed);
        let freeze = clip_freeze_seconds(clip);
        total_out_duration += clip_play_seconds(clip, global_speed) + freeze;
        let mut c_fx = format!(
            "trim=start={:.3}:end={:.3},setpts=(PTS-STARTPTS)/{:.4}",
            clip.start.max(0.0),
            clip.end,
            clip_speed
        );
        if clip.reverse {
            c_fx.push_str(",reverse");
        }
        if freeze > 0.0 {
            c_fx.push_str(&format!(
                ",tpad=stop_mode=clone:stop_duration={:.3}",
                freeze
            ));
        }
        filters.push(format!("[0:v:0]{}[v{}]", c_fx, i));
        v_concat_inputs.push_str(&format!("[v{}]", i));
    }

    if kept_clips.len() > 1 {
        filters.push(format!(
            "{}concat=n={}:v=1:a=0[vbase]",
            v_concat_inputs,
            kept_clips.len()
        ));
    } else {
        filters.push("[v0]null[vbase]".to_string());
    }

    let mut v_fx: Vec<String> = Vec::new();
    match project.crop_aspect.as_str() {
        "16:9" => v_fx.push("crop=min(iw\\,ih*16/9):min(ih\\,iw*9/16)".to_string()),
        "9:16" => v_fx.push("crop=min(iw\\,ih*9/16):min(ih\\,iw*16/9)".to_string()),
        "1:1" => v_fx.push("crop=min(iw\\,ih):min(iw\\,ih)".to_string()),
        "4:3" => v_fx.push("crop=min(iw\\,ih*4/3):min(ih\\,iw*3/4)".to_string()),
        _ => {}
    }
    match project.rotation {
        90 => v_fx.push("transpose=1".to_string()),
        180 => v_fx.push("transpose=1,transpose=1".to_string()),
        270 => v_fx.push("transpose=2".to_string()),
        _ => {}
    }
    if project.flip_h {
        v_fx.push("hflip".to_string());
    }
    if project.flip_v {
        v_fx.push("vflip".to_string());
    }
    let br = project.brightness.clamp(-0.5, 0.5);
    let ct = project.contrast.clamp(0.5, 2.0);
    let sat = project.saturation.clamp(0.0, 2.5);
    let gm = if project.gamma > 0.1 { project.gamma.clamp(0.5, 2.0) } else { 1.0 };
    if br.abs() > 0.01 || (ct - 1.0).abs() > 0.01 || (sat - 1.0).abs() > 0.01 || (gm - 1.0).abs() > 0.01 {
        v_fx.push(format!(
            "eq=brightness={:.3}:contrast={:.3}:saturation={:.3}:gamma={:.3}",
            br, ct, sat, gm
        ));
    }
    let temp = project.temperature.clamp(-1.0, 1.0);
    let tint = project.tint.clamp(-1.0, 1.0);
    let sh_w = project.shadows_warm.clamp(-1.0, 1.0);
    let hi_w = project.highlights_warm.clamp(-1.0, 1.0);
    if temp.abs() > 0.04 || tint.abs() > 0.04 || sh_w.abs() > 0.04 || hi_w.abs() > 0.04 {
        let rs = (sh_w * 0.18).clamp(-0.3, 0.3);
        let bs = (-sh_w * 0.18).clamp(-0.3, 0.3);
        let rm = (temp * 0.16 + tint * 0.08).clamp(-0.3, 0.3);
        let gm = (-tint * 0.14).clamp(-0.3, 0.3);
        let bm = (-temp * 0.16 + tint * 0.08).clamp(-0.3, 0.3);
        let rh = (hi_w * 0.18).clamp(-0.3, 0.3);
        let bh = (-hi_w * 0.18).clamp(-0.3, 0.3);
        v_fx.push(format!(
            "colorbalance=rs={:.2}:bs={:.2}:rm={:.2}:gm={:.2}:bm={:.2}:rh={:.2}:bh={:.2}",
            rs, bs, rm, gm, bm, rh, bh
        ));
    }
    if project.hue_deg.abs() > 1.0 {
        v_fx.push(format!("hue=h={:.1}", project.hue_deg.clamp(-180.0, 180.0)));
    }
    if let Some(ref lut_p) = project.lut_cube_path {
        let trimmed = lut_p.trim();
        if !trimmed.is_empty() && Path::new(trimmed).is_file() {
            v_fx.push(format!("lut3d=file={}", escape_filter_path(trimmed)));
        }
    }

    // Zooms: overlay an enlarged crop over the frame while each keyframe is active. (Resizing the
    // frame itself does not work: `crop` fixes its size and offset from the first frame.) The
    // enlarged copy is a few pixels oversized so rounding can never leave an uncovered edge.
    if v_fx.is_empty() {
        v_fx.push("null".to_string());
    }
    let mut zoom_lbl = "vz".to_string();
    filters.push(format!("[vbase]{}[{}]", v_fx.join(","), zoom_lbl));
    v_fx.clear();
    for (z_idx, zk) in project.zoom_keyframes.iter().enumerate() {
        let sc = zk.scale.clamp(1.0, 3.0);
        let Some(enable) = enable_on_output(&kept_clips, global_speed, zk.start, zk.end) else {
            continue;
        };
        if sc < 1.05 {
            continue;
        }
        let next_lbl = format!("vz{}", z_idx);
        filters.push(format!("[{}]split=2[{next_lbl}a][{next_lbl}b]", zoom_lbl));
        filters.push(format!(
            "[{next_lbl}b]crop=w=iw/{sc:.3}:h=ih/{sc:.3}:x=(iw-ow)*{:.3}:y=(ih-oh)*{:.3},scale=w=ceil(iw*{sc:.3})+8:h=ceil(ih*{sc:.3})+8[{next_lbl}c]",
            zk.x_pct.clamp(0.0, 1.0),
            zk.y_pct.clamp(0.0, 1.0),
        ));
        filters.push(format!(
            "[{next_lbl}a][{next_lbl}c]overlay=0:0:enable='{}'[{next_lbl}]",
            enable
        ));
        zoom_lbl = next_lbl;
    }

    if let Some(ref text) = project.watermark_text {
        let cleaned = text.trim();
        if !cleaned.is_empty() {
            let (x_pos, y_pos) = match project.watermark_position.as_deref().unwrap_or("bottom-right")
            {
                "top-left" => ("24", "24"),
                "top-right" => ("w-tw-24", "24"),
                "bottom-left" => ("24", "h-th-24"),
                _ => ("w-tw-24", "h-th-24"),
            };
            v_fx.push(format!(
                "{}:fontsize=24:fontcolor=white@0.9:x={}:y={}:box=1:boxcolor=black@0.45:boxborderw=8",
                drawtext_base(cleaned), x_pos, y_pos
            ));
        }
    }
    // Timed text overlays
    for tt in &project.timed_texts {
        let cleaned = tt.text.trim();
        if cleaned.is_empty() {
            continue;
        }
        let Some(enable) = enable_on_output(&kept_clips, global_speed, tt.start, tt.end) else {
            continue;
        };
        let x_ratio = tt.x_pct.clamp(0.0, 1.0);
        let y_ratio = tt.y_pct.clamp(0.0, 1.0);
        let fs_sz = tt.font_size.clamp(12, 96);
        v_fx.push(format!(
            "{}:fontsize={}:fontcolor=white:x=(w-tw)*{:.3}:y=(h-th)*{:.3}:box=1:boxcolor=black@0.55:boxborderw=10:enable='{}'",
            drawtext_base(cleaned), fs_sz, x_ratio, y_ratio, enable
        ));
    }

    // Optional SRT subtitle burn-in
    if let Some(ref srt) = project.srt_path {
        let trimmed = srt.trim();
        if !trimmed.is_empty() && Path::new(trimmed).is_file() {
            v_fx.push(format!("subtitles=filename={}", escape_filter_path(trimmed)));
        }
    }

    // Visual effects: Vignette, Sharpen, Film Grain, Chroma Key, Fade In/Out
    if project.vignette {
        v_fx.push("vignette=PI/4".to_string());
    }
    if project.sharpen {
        v_fx.push("unsharp=5:5:1.0:5:5:0.0".to_string());
    }
    if project.film_grain {
        v_fx.push("noise=alls=12:allf=t+u".to_string());
    }
    if project.chroma_key_enabled {
        let col = project.chroma_key_color.trim().trim_start_matches('#');
        let hex = if col.len() == 6 { col } else { "00ff00" };
        let sim = project.chroma_key_similarity.clamp(0.05, 0.5);
        v_fx.push(format!("chromakey=0x{}:{:.2}:0.10", hex, sim));
    }
    if project.video_fade_in > 0.05 {
        v_fx.push(format!("fade=t=in:st=0:d={:.2}", project.video_fade_in.min(5.0)));
    }
    if project.video_fade_out > 0.05 && total_out_duration > project.video_fade_out + 0.1 {
        let st = (total_out_duration - project.video_fade_out).max(0.0);
        v_fx.push(format!("fade=t=out:st={:.2}:d={:.2}", st, project.video_fade_out.min(5.0)));
    }
    // Transition style micro-fade polish when multiple clips exist
    if kept_clips.len() > 1 && project.transition_style != "none" && !project.transition_style.is_empty() && project.video_fade_in < 0.05 {
        v_fx.push("fade=t=in:st=0:d=0.35".to_string());
    }

    v_fx.push("scale=trunc(iw/2)*2:trunc(ih/2)*2".to_string());
    let mut cur_v_lbl = "vpre".to_string();
    filters.push(format!("[{}]{}[{}]", zoom_lbl, v_fx.join(","), cur_v_lbl));

    // Blur / Privacy Box Regions (timed overlay with boxblur)
    let valid_blurs: Vec<&EditorBlurRegion> = project
        .blur_regions
        .iter()
        .filter(|b| b.w_pct > 0.01 && b.h_pct > 0.01)
        .collect();
    for (b_idx, b) in valid_blurs.iter().enumerate() {
        // Privacy blur errs on the side of one extra frame at either end, never one too few.
        let Some(enable) =
            enable_on_output(&kept_clips, global_speed, b.start - 0.05, b.end + 0.05)
        else {
            continue;
        };
        let strength = b.strength.clamp(4, 32);
        let base_lbl = format!("vb{}base", b_idx);
        let crop_lbl = format!("vb{}crop", b_idx);
        let blur_lbl = format!("vb{}blur", b_idx);
        let next_lbl = format!("vb{}out", b_idx);
        let x_p = b.x_pct.clamp(0.0, 0.95);
        let y_p = b.y_pct.clamp(0.0, 0.95);
        let w_p = b.w_pct.clamp(0.02, 1.0 - x_p);
        let h_p = b.h_pct.clamp(0.02, 1.0 - y_p);
        filters.push(format!("[{}]split=2[{}][{}]", cur_v_lbl, base_lbl, crop_lbl));
        filters.push(format!(
            "[{}]crop=iw*{:.3}:ih*{:.3}:iw*{:.3}:ih*{:.3},boxblur=lr=min({s}\\,min(w\\,h)/2-1):lp=2:cr=min({s}\\,min(cw\\,ch)/2-1):cp=2[{}]",
            crop_lbl, w_p, h_p, x_p, y_p, blur_lbl, s = strength
        ));
        filters.push(format!(
            "[{}][{}]overlay=W*{:.3}:H*{:.3}:enable='{}'[{}]",
            base_lbl, blur_lbl, x_p, y_p, enable, next_lbl
        ));
        cur_v_lbl = next_lbl;
    }
    filters.push(format!("[{}]null[vout]", cur_v_lbl));

    let active_tracks: Vec<&EditorAudioTrackConfig> =
        project.audio_tracks.iter().filter(|t| !t.muted).collect();

    let mut out_audio_labels: Vec<(String, String)> = Vec::new();
    for (t_idx, track) in active_tracks.iter().enumerate() {
        let label_base = format!("a{}base", t_idx);
        if track.linked {
            let mut a_concat_inputs = String::new();
            for (i, clip) in kept_clips.iter().enumerate() {
                let clip_speed = clip_output_speed(clip, global_speed);
                let seg_label = format!("a{}c{}", t_idx, i);
                let mut seg_fx = String::new();
                if clip.reverse {
                    seg_fx.push_str(",areverse");
                }
                if (clip_speed - 1.0).abs() > 0.001 {
                    seg_fx.push_str(&format!(",{}", atempo_chain(clip_speed)));
                }
                // Match the picture's length exactly (including a freeze frame), otherwise every
                // later clip's audio would play early.
                let seg_len =
                    clip_play_seconds(clip, global_speed) + clip_freeze_seconds(clip);
                seg_fx.push_str(&format!(",{}", pad_to(seg_len)));
                filters.push(format!(
                    "[0:a:{}]atrim=start={:.3}:end={:.3},asetpts=PTS-STARTPTS{}[{}]",
                    track.stream_index,
                    clip.start.max(0.0),
                    clip.end,
                    seg_fx,
                    seg_label
                ));
                a_concat_inputs.push_str(&format!("[{}]", seg_label));
            }
            if kept_clips.len() > 1 {
                filters.push(format!(
                    "{}concat=n={}:v=0:a=1[{}]",
                    a_concat_inputs,
                    kept_clips.len(),
                    label_base
                ));
            } else {
                filters.push(format!("[a{}c0]anull[{}]", t_idx, label_base));
            }
        } else {
            let ts = track.trim_start.max(0.0);
            let te = track.trim_end.max(ts + 0.1);
            let speed_f = if (global_speed - 1.0).abs() > 0.01 {
                format!(",{}", atempo_chain(global_speed))
            } else {
                String::new()
            };
            filters.push(format!(
                "[0:a:{}]atrim=start={:.3}:end={:.3},asetpts=PTS-STARTPTS{}[{}]",
                track.stream_index, ts, te, speed_f, label_base
            ));
        }

        let mut a_fx: Vec<String> = Vec::new();
        if track.noise_remove {
            a_fx.push("highpass=f=80,afftdn=nf=-25".to_string());
        }
        if track.remove_silence {
            a_fx.push("silenceremove=start_periods=1:start_duration=0.4:start_threshold=-40dB:stop_periods=-1:stop_duration=0.8:stop_threshold=-40dB".to_string());
        }
        if (track.volume - 1.0).abs() > 0.01 {
            a_fx.push(format!("volume={:.2}", track.volume.clamp(0.0, 2.5)));
        }
        if track.normalize {
            a_fx.push(LOUDNORM.to_string());
        }
        match track.voice_fx.as_str() {
            "deep" => a_fx.push("aresample=48000,asetrate=48000*0.80,aresample=48000,atempo=1.25".to_string()),
            "chipmunk" => a_fx.push("aresample=48000,asetrate=48000*1.32,aresample=48000,atempo=0.76".to_string()),
            "echo" => a_fx.push("aecho=0.8:0.88:220:0.4".to_string()),
            "bass" => a_fx.push("bass=g=8:f=110".to_string()),
            _ => {}
        }
        if track.eq_low_db.abs() > 0.2 {
            a_fx.push(format!("equalizer=f=120:width_type=o:width=1.5:g={:.1}", track.eq_low_db.clamp(-12.0, 12.0)));
        }
        if track.eq_mid_db.abs() > 0.2 {
            a_fx.push(format!("equalizer=f=1000:width_type=o:width=1.5:g={:.1}", track.eq_mid_db.clamp(-12.0, 12.0)));
        }
        if track.eq_high_db.abs() > 0.2 {
            a_fx.push(format!("equalizer=f=8000:width_type=o:width=1.5:g={:.1}", track.eq_high_db.clamp(-12.0, 12.0)));
        }
        if track.limiter_enabled {
            a_fx.push(MIX_LIMITER.to_string());
        }
        if track.fade_in > 0.05 {
            a_fx.push(format!("afade=t=in:st=0:d={:.2}", track.fade_in.min(10.0)));
        }
        if track.fade_out > 0.05 && total_out_duration > track.fade_out + 0.1 {
            let st = (total_out_duration - track.fade_out).max(0.0);
            a_fx.push(format!(
                "afade=t=out:st={:.2}:d={:.2}",
                st,
                track.fade_out.min(10.0)
            ));
        }

        let out_lbl = format!("a{}out", t_idx);
        if a_fx.is_empty() {
            filters.push(format!("[{}]anull[{}]", label_base, out_lbl));
        } else {
            filters.push(format!("[{}]{}[{}]", label_base, a_fx.join(","), out_lbl));
        }
        out_audio_labels.push((out_lbl, track.title.clone()));
    }

    let has_extra_music = project
        .extra_audio_path
        .as_deref()
        .map(|p| !p.trim().is_empty() && Path::new(p.trim()).is_file())
        .unwrap_or(false);

    if has_extra_music {
        let music_vol = project.extra_audio_volume.clamp(0.0, 2.0);
        let music_dur = total_out_duration.max(0.5);
        filters.push(format!(
            "[1:a:0]atrim=start=0:end={:.2},asetpts=PTS-STARTPTS,volume={:.2},afade=t=out:st={:.2}:d=1.5[amusic]",
            music_dur,
            music_vol,
            (music_dur - 1.5).max(0.0)
        ));
        out_audio_labels.push(("amusic".to_string(), "Background Music".to_string()));
    }

    let has_overlay_img = project
        .overlay_image_path
        .as_deref()
        .map(|p| !p.trim().is_empty() && Path::new(p.trim()).is_file())
        .unwrap_or(false);

    if has_overlay_img {
        let img_idx = if has_extra_music { 2 } else { 1 };
        let img_scale = project.overlay_image_scale.clamp(0.05, 0.5);
        let (ox, oy) = match project.overlay_image_pos.as_deref().unwrap_or("top-right") {
            "top-left" => ("24", "24"),
            "bottom-left" => ("24", "H-h-24"),
            "bottom-right" => ("W-w-24", "H-h-24"),
            _ => ("W-w-24", "24"),
        };
        filters.push(format!(
            "[{}:v][vout]scale2ref=w=iw*{:.2}:h=ow/mdar[logo][vref];[vref][logo]overlay={}:{}[vfinal]",
            img_idx, img_scale, ox, oy
        ));
    }

    let mut args: Vec<String> = vec![
        "-y".to_string(),
        "-hide_banner".to_string(),
        "-loglevel".to_string(),
        "error".to_string(),
        "-i".to_string(),
        source_path.to_string_lossy().to_string(),
    ];

    if let Some(ref music_p) = project.extra_audio_path {
        if has_extra_music {
            args.push("-stream_loop".to_string());
            args.push("-1".to_string());
            args.push("-i".to_string());
            args.push(music_p.trim().to_string());
        }
    }

    if let Some(ref img_p) = project.overlay_image_path {
        if has_overlay_img {
            args.push("-i".to_string());
            args.push(img_p.trim().to_string());
        }
    }

    let final_v_lbl = if has_overlay_img { "[vfinal]" } else { "[vout]" };
    args.extend([
        "-filter_complex".to_string(),
        filters.join(";"),
        "-map".to_string(),
        final_v_lbl.to_string(),
    ]);

    let graph_idx = args.iter().position(|a| a == "-filter_complex").unwrap() + 1;
    if out_audio_labels.len() > 1 && project.auto_ducking {
        // Lower the background while someone speaks: added music under everything else, or
        // without music the first track (system audio) under the remaining ones (microphone).
        let bg = if has_extra_music { out_audio_labels.len() - 1 } else { 0 };
        let voices: Vec<&str> = out_audio_labels
            .iter()
            .enumerate()
            .filter(|(i, _)| *i != bg)
            .map(|(_, (l, _))| l.as_str())
            .collect();
        args[graph_idx].push_str(&format!(
            ";{},asplit=2[voicekey][voicemix];[{}][voicekey]sidechaincompress=threshold=0.04:ratio=6:attack=50:release=350[bgduck];{}[amixed]",
            amix_filter(&voices),
            out_audio_labels[bg].0,
            amix_filter(&["bgduck", "voicemix"]),
        ));
        args.push("-map".to_string());
        args.push("[amixed]".to_string());
    } else if out_audio_labels.len() > 1 && !project.keep_separate_tracks {
        let labels: Vec<&str> = out_audio_labels.iter().map(|(l, _)| l.as_str()).collect();
        args[graph_idx].push_str(&format!(";{}[amixed]", amix_filter(&labels)));
        args.push("-map".to_string());
        args.push("[amixed]".to_string());
    } else {
        for (i, (lbl, title)) in out_audio_labels.iter().enumerate() {
            args.push("-map".to_string());
            args.push(format!("[{}]", lbl));
            args.push(format!("-metadata:s:a:{}", i));
            args.push(format!("title={}", title));
        }
    }

    let crf_val = if project.export_crf >= 12 && project.export_crf <= 32 {
        project.export_crf.to_string()
    } else {
        "20".to_string()
    };
    args.extend([
        "-c:v".to_string(),
        "libx264".to_string(),
        "-preset".to_string(),
        "fast".to_string(),
        "-crf".to_string(),
        crf_val,
        "-pix_fmt".to_string(),
        "yuv420p".to_string(),
    ]);

    if !out_audio_labels.is_empty() {
        args.extend([
            "-c:a".to_string(),
            "aac".to_string(),
            "-ac".to_string(),
            AAC_CHANNELS.to_string(),
            "-b:a".to_string(),
            "192k".to_string(),
        ]);
    }

    args.extend([
        "-movflags".to_string(),
        "+faststart".to_string(),
        output_path.to_string_lossy().to_string(),
    ]);

    let out = Command::new(&ffmpeg_path)
        .args(&args)
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .map_err(|e| format!("Failed running FFmpeg timeline export: {}", e))?;

    if !out.status.success() {
        let _ = fs::remove_file(output_path);
        let stderr = String::from_utf8_lossy(&out.stderr);
        return Err(format!("Timeline export failed: {}", stderr.trim()));
    }

    let size = validate_video_file(output_path)?;
    Ok((size, (total_out_duration * 10.0).round() / 10.0))
}

/// Joins two or more recordings into a single MP4. Clips may differ in resolution, frame rate and
/// audio tracks: each is fitted into the first clip's frame, and all of its tracks are mixed.
pub fn merge_video_recordings(paths: &[PathBuf], output_path: &Path) -> Result<u64, String> {
    if paths.len() < 2 {
        return Err("Select at least 2 recordings to merge.".to_string());
    }
    let ffmpeg_path = locate_ffmpeg().ok_or("FFmpeg binary not found.")?;
    let mut clips = Vec::with_capacity(paths.len());
    for p in paths {
        if !p.is_file() {
            return Err(format!("Recording file missing: {}", p.display()));
        }
        clips.push(probe_media(p)?);
    }

    let (w, h) = ((clips[0].width & !1).max(2), (clips[0].height & !1).max(2));
    let fps = clips[0].fps.clamp(1.0, 120.0);
    let any_audio = clips.iter().any(|c| c.audio_streams > 0);

    let mut graph: Vec<String> = Vec::new();
    let mut concat_inputs = String::new();
    for (i, clip) in clips.iter().enumerate() {
        graph.push(format!(
            "[{i}:v:0]scale={w}:{h}:force_original_aspect_ratio=decrease,pad={w}:{h}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps={fps},format=yuv420p,setpts=PTS-STARTPTS[v{i}]"
        ));
        concat_inputs.push_str(&format!("[v{i}]"));
        if any_audio {
            let source = if clip.audio_streams == 0 {
                "anullsrc=r=48000:cl=stereo".to_string()
            } else {
                let labels: Vec<String> =
                    (0..clip.audio_streams).map(|a| format!("{}:a:{}", i, a)).collect();
                let refs: Vec<&str> = labels.iter().map(|s| s.as_str()).collect();
                amix_filter(&refs)
            };
            graph.push(format!(
                "{source},aresample=48000,aformat=channel_layouts=stereo,asetpts=PTS-STARTPTS,{}[a{i}]",
                pad_to(clip.duration)
            ));
            concat_inputs.push_str(&format!("[a{i}]"));
        }
    }
    graph.push(format!(
        "{}concat=n={}:v=1:a={}[v]{}",
        concat_inputs,
        clips.len(),
        any_audio as u8,
        if any_audio { "[a]" } else { "" }
    ));

    let mut cmd = Command::new(&ffmpeg_path);
    cmd.args(["-y", "-hide_banner", "-loglevel", "error"]);
    for p in paths {
        cmd.arg("-i").arg(p);
    }
    cmd.args(["-filter_complex", &graph.join(";"), "-map", "[v]"]);
    if any_audio {
        cmd.args(["-map", "[a]", "-c:a", "aac", "-b:a", "192k"]);
    }
    let out = cmd
        .args([
            "-c:v", "libx264", "-preset", "fast", "-crf", "20", "-pix_fmt", "yuv420p", "-movflags",
            "+faststart",
        ])
        .arg(output_path)
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .map_err(|e| format!("Failed running FFmpeg merge: {}", e))?;

    if !out.status.success() {
        let _ = fs::remove_file(output_path);
        let stderr = String::from_utf8_lossy(&out.stderr);
        return Err(format!("Merge failed: {}", stderr.trim()));
    }

    validate_video_file(output_path)
}

#[cfg(test)]
mod tests;
