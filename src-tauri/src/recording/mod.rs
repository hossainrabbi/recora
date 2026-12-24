use crate::audio::{AudioSessionHandle, PauseAwareClock};
use crate::capture::{
    capture_screen_rect_gdi, capture_window_frame_by_handle, encode_bgra_preview_jpeg,
    enumerate_monitors, is_window_alive, CaptureError, RegionRect, WgcD3D11Capturer,
};
use crate::encoding::{finalize_recording_mux_tracks_ext, probe_media, RealtimeVideoEncoder};
use crate::storage::{
    get_available_disk_space, temp_work_dir, unique_path, AudioMode, QualityPreset, RecordingItem,
    RecordingMode, StorageManager, VideoCodec,
};
use chrono::{Local, Utc};
use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::PathBuf;
use std::sync::{
    atomic::{AtomicBool, AtomicU64, Ordering},
    Arc,
};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StartRecordingConfig {
    pub mode: RecordingMode,
    pub monitor_handle: Option<isize>,
    pub window_hwnd: Option<isize>,
    pub window_title: Option<String>,
    pub region: Option<RegionRect>,
    pub fps: u32,
    pub resolution: String, // "source", "2160p", "1440p", "1080p", "720p"
    pub codec: VideoCodec,
    pub quality_preset: QualityPreset,
    pub prefer_hardware: bool,
    pub audio_mode: AudioMode,
    #[serde(default = "default_true")]
    pub separate_audio_tracks: bool,
    #[serde(default)]
    pub mic_noise_suppression: bool,
    #[serde(default)]
    pub normalize_audio: bool,
    #[serde(default)]
    pub filename_pattern: Option<String>,
    pub mic_device_id: Option<String>,
    pub system_device_id: Option<String>,
    pub mic_volume: f32,
    pub system_volume: f32,
    pub audio_bitrate_kbps: u32,
    pub capture_cursor: bool,
    pub output_directory: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RecordingStatus {
    pub state: String, // "idle", "recording", "paused", "finalizing"
    pub elapsed_seconds: f64,
    pub frames_encoded: u64,
    pub target_fps: u32,
    pub width: u32,
    pub height: u32,
    pub capture_mode: String,
    pub source_name: String,
    pub capture_backend: String,
    pub encoder_used: String,
    pub has_system_audio: bool,
    pub has_mic_audio: bool,
    pub system_level: f32,
    pub mic_level: f32,
    pub system_volume: f32,
    pub mic_volume: f32,
    pub warning: Option<String>,
}

impl Default for RecordingStatus {
    fn default() -> Self {
        Self {
            state: "idle".to_string(),
            elapsed_seconds: 0.0,
            frames_encoded: 0,
            target_fps: 30,
            width: 0,
            height: 0,
            capture_mode: "display".to_string(),
            source_name: String::new(),
            capture_backend: String::new(),
            encoder_used: String::new(),
            has_system_audio: false,
            has_mic_audio: false,
            system_level: 0.0,
            mic_level: 0.0,
            system_volume: 1.0,
            mic_volume: 1.0,
            warning: None,
        }
    }
}

struct ActiveSession {
    session_id: String,
    config: StartRecordingConfig,
    clock: Arc<PauseAwareClock>,
    stop_flag: Arc<AtomicBool>,
    auto_stopped: Arc<AtomicBool>,
    frames_encoded: Arc<AtomicU64>,
    capture_backend: String,
    encoder_used: String,
    output_width: u32,
    output_height: u32,
    source_name: String,
    temp_video_path: PathBuf,
    temp_audio_paths: Vec<PathBuf>,
    final_output_path: PathBuf,
    thumbnail_data: Arc<Mutex<Option<String>>>,
    session_warning: Arc<Mutex<Option<String>>>,
    audio_handle: Option<AudioSessionHandle>,
    video_thread: Option<JoinHandle<Result<(), String>>>,
}

pub const NO_ACTIVE_SESSION: &str = "No active recording session to stop.";

pub struct RecordingCoordinator {
    active: Mutex<Option<ActiveSession>>,
    starting: AtomicBool,
    finalizing: AtomicBool,
}

/// Clears a flag when dropped, so every return path (including `?`) releases it.
struct FlagGuard<'a>(&'a AtomicBool);

impl Drop for FlagGuard<'_> {
    fn drop(&mut self) {
        self.0.store(false, Ordering::SeqCst);
    }
}

impl RecordingCoordinator {
    pub fn new() -> Self {
        Self {
            active: Mutex::new(None),
            starting: AtomicBool::new(false),
            finalizing: AtomicBool::new(false),
        }
    }

    pub fn is_active(&self) -> bool {
        self.active.lock().is_some()
            || self.starting.load(Ordering::SeqCst)
            || self.finalizing.load(Ordering::SeqCst)
    }

    pub fn get_status(&self) -> RecordingStatus {
        if self.finalizing.load(Ordering::Relaxed) {
            return RecordingStatus {
                state: "finalizing".to_string(),
                ..Default::default()
            };
        }

        let guard = self.active.lock();
        let Some(sess) = guard.as_ref() else {
            return RecordingStatus::default();
        };

        // Check if background capture auto-stopped (e.g. target window closed or low disk space)
        let is_auto_stopped = sess.auto_stopped.load(Ordering::Relaxed);

        let (sys_lvl, mic_lvl) = sess
            .audio_handle
            .as_ref()
            .map(|a| a.current_levels())
            .unwrap_or((0.0, 0.0));

        let (sys_vol, mic_vol) = sess
            .audio_handle
            .as_ref()
            .map(|a| a.volumes())
            .unwrap_or((1.0, 1.0));

        let mut warnings = Vec::new();
        if let Some(w) = sess.session_warning.lock().clone() {
            warnings.push(w);
        }
        if let Some(ref aud) = sess.audio_handle {
            if let Some(aw) = aud.warning.lock().clone() {
                warnings.push(aw);
            }
        }

        let state_str = if is_auto_stopped {
            "auto_stopping"
        } else if sess.clock.is_paused() {
            "paused"
        } else {
            "recording"
        };

        let mode_str = match sess.config.mode {
            RecordingMode::Display => "display",
            RecordingMode::Window => "window",
            RecordingMode::Region => "region",
        };

        let status = RecordingStatus {
            state: state_str.to_string(),
            elapsed_seconds: sess.clock.elapsed_active().as_secs_f64(),
            frames_encoded: sess.frames_encoded.load(Ordering::Relaxed),
            target_fps: sess.config.fps,
            width: sess.output_width,
            height: sess.output_height,
            capture_mode: mode_str.to_string(),
            source_name: sess.source_name.clone(),
            capture_backend: sess.capture_backend.clone(),
            encoder_used: sess.encoder_used.clone(),
            has_system_audio: sess
                .audio_handle
                .as_ref()
                .map(|a| a.has_system_audio)
                .unwrap_or(false),
            has_mic_audio: sess
                .audio_handle
                .as_ref()
                .map(|a| a.has_mic_audio)
                .unwrap_or(false),
            system_level: sys_lvl,
            mic_level: mic_lvl,
            system_volume: sys_vol,
            mic_volume: mic_vol,
            warning: if warnings.is_empty() {
                None
            } else {
                Some(warnings.join(" | "))
            },
        };

        drop(guard);
        status
    }

    pub fn start_recording(&self, config: StartRecordingConfig) -> Result<RecordingStatus, String> {
        // Opening devices takes up to a few seconds; hold a flag meanwhile so a second click or
        // hotkey press cannot start a parallel session that nothing would ever stop.
        if self.starting.swap(true, Ordering::SeqCst) {
            return Err("A recording session is already starting.".to_string());
        }
        let _starting = FlagGuard(&self.starting);
        if self.active.lock().is_some() || self.finalizing.load(Ordering::SeqCst) {
            return Err("A recording session is already active.".to_string());
        }

        // Validate FPS
        if ![15, 24, 30, 60].contains(&config.fps) {
            return Err(format!(
                "Unsupported frame rate: {} FPS. Supported values are 15, 24, 30, and 60 FPS.",
                config.fps
            ));
        }

        // Validate output folder & disk space
        let out_dir = PathBuf::from(&config.output_directory);
        fs::create_dir_all(&out_dir).map_err(|e| {
            format!(
                "Output folder '{}' cannot be created or accessed: {}",
                out_dir.display(),
                e
            )
        })?;

        let free_bytes = get_available_disk_space(&out_dir);
        if free_bytes < 150 * 1024 * 1024 {
            return Err(format!(
                "Insufficient disk space in '{}' ({} MB available, minimum 150 MB required).",
                out_dir.display(),
                free_bytes / (1024 * 1024)
            ));
        }

        // Determine capture source dimensions and initialize test capture
        let (src_w, src_h, source_name, monitor_h, crop_box, win_hwnd, win_pid, gdi_rect) =
            resolve_capture_target(&config)?;

        let session_id = uuid::Uuid::new_v4().to_string();
        let now = Local::now();
        let date_str = now.format("%Y-%m-%d").to_string();
        let time_str = now.format("%H-%M-%S").to_string();
        let mode_slug = match config.mode {
            RecordingMode::Display => "display",
            RecordingMode::Window => "window",
            RecordingMode::Region => "region",
        };
        let raw_pattern = config
            .filename_pattern
            .as_deref()
            .map(|s| s.trim())
            .filter(|s| !s.is_empty())
            .unwrap_or("Recora_{date}_{time}");
        let expanded = raw_pattern
            .replace("{date}", &date_str)
            .replace("{time}", &time_str)
            .replace("{mode}", mode_slug)
            .replace("{fps}", &config.fps.to_string())
            .replace("{res}", &config.resolution);
        let sanitized: String = expanded
            .chars()
            .map(|c| {
                if ['<', '>', ':', '"', '/', '\\', '|', '?', '*'].contains(&c) || c.is_control() {
                    '_'
                } else {
                    c
                }
            })
            .collect();
        let base_name = sanitized.trim().trim_end_matches(".mp4");
        let final_filename = if base_name.is_empty() {
            format!("Recora_{}_{}.mp4", date_str, time_str)
        } else {
            format!("{}.mp4", base_name)
        };
        let final_output_path = unique_path(&out_dir.join(&final_filename));

        let work_dir = temp_work_dir();
        let temp_video_path = work_dir.join(format!("rec_{}_video.mp4", session_id));
        let temp_audio_path = work_dir.join(format!("rec_{}_audio.wav", session_id));
        let temp_sys_audio_path = work_dir.join(format!("rec_{}_sys.wav", session_id));
        let temp_mic_audio_path = work_dir.join(format!("rec_{}_mic.wav", session_id));

        let codec_str = match config.codec {
            VideoCodec::H264 => "h264",
            VideoCodec::H265 => "h265",
        };
        let preset_str = match config.quality_preset {
            QualityPreset::Lossless => "lossless",
            QualityPreset::High => "high",
            QualityPreset::Balanced => "balanced",
            QualityPreset::Compact => "compact",
        };

        let (init_tx, init_rx) =
            crossbeam_channel::bounded::<Result<(String, String, u32, u32), String>>(1);

        let clock = Arc::new(PauseAwareClock::new());
        let stop_flag = Arc::new(AtomicBool::new(false));
        let auto_stopped = Arc::new(AtomicBool::new(false));
        let frames_encoded = Arc::new(AtomicU64::new(0));
        let thumbnail_data = Arc::new(Mutex::new(None));
        let session_warning = Arc::new(Mutex::new(None));

        // Start Audio Session if enabled
        let (want_sys, want_mic) = match config.audio_mode {
            AudioMode::SystemAndMic => (true, true),
            AudioMode::SystemOnly => (true, false),
            AudioMode::MicOnly => (false, true),
            AudioMode::None => (false, false),
        };

        let mut audio_handle = None;
        if want_sys || want_mic {
            let separate_requested = config.separate_audio_tracks && want_sys && want_mic;
            match AudioSessionHandle::start(
                temp_audio_path.clone(),
                if separate_requested {
                    Some(temp_sys_audio_path.clone())
                } else {
                    None
                },
                if separate_requested {
                    Some(temp_mic_audio_path.clone())
                } else {
                    None
                },
                separate_requested,
                clock.clone(),
                want_sys,
                want_mic,
                config.system_device_id.clone(),
                config.mic_device_id.clone(),
                win_pid,
                config.system_volume,
                config.mic_volume,
            ) {
                Ok(handle) => {
                    audio_handle = Some(handle);
                }
                Err(audio_err) => {
                    // Do not claim audio is recording if initialization failed; surface warning clearly
                    *session_warning.lock() = Some(format!(
                        "Audio capture unavailable ({}). Recording video without audio.",
                        audio_err
                    ));
                }
            }
        }

        let stop_v = stop_flag.clone();
        let auto_v = auto_stopped.clone();
        let clock_v = clock.clone();
        let frames_v = frames_encoded.clone();
        let thumb_v = thumbnail_data.clone();
        let warn_v = session_warning.clone();
        let temp_vid_v = temp_video_path.clone();
        let out_dir_v = out_dir.clone();
        let target_res = config.resolution.clone();
        let fps = config.fps;
        let prefer_hw = config.prefer_hardware;
        let capture_cursor = config.capture_cursor;
        let codec_owned = codec_str.to_string();
        let preset_owned = preset_str.to_string();

        let auto_on_error = auto_stopped.clone();
        let warn_on_error = session_warning.clone();
        let video_thread = thread::spawn(move || {
            let result = run_video_capture_and_encode_loop(
                init_tx,
                stop_v,
                auto_v,
                clock_v,
                frames_v,
                thumb_v,
                warn_v,
                temp_vid_v,
                out_dir_v,
                src_w,
                src_h,
                monitor_h,
                crop_box,
                win_hwnd,
                gdi_rect,
                &target_res,
                fps,
                &codec_owned,
                prefer_hw,
                &preset_owned,
                capture_cursor,
            );
            if let Err(e) = &result {
                // Without this the UI would keep counting while nothing is being recorded.
                *warn_on_error.lock() = Some(format!(
                    "Video encoder stopped unexpectedly ({}). Recording was stopped.",
                    e
                ));
                auto_on_error.store(true, Ordering::SeqCst);
            }
            result
        });

        let (capture_backend, encoder_used, output_width, output_height) = match init_rx
            .recv_timeout(Duration::from_secs(6))
        {
            Ok(Ok(info)) => info,
            Ok(Err(e)) => {
                stop_flag.store(true, Ordering::SeqCst);
                if let Some(mut ah) = audio_handle {
                    let _ = ah.stop_and_finalize();
                }
                let _ = video_thread.join();
                let _ = fs::remove_file(&temp_video_path);
                let _ = fs::remove_file(&temp_audio_path);
                let _ = fs::remove_file(&temp_sys_audio_path);
                let _ = fs::remove_file(&temp_mic_audio_path);
                return Err(e);
            }
            Err(_) => {
                stop_flag.store(true, Ordering::SeqCst);
                if let Some(mut ah) = audio_handle {
                    let _ = ah.stop_and_finalize();
                }
                return Err("Timed out initializing video capture & encoder pipeline.".to_string());
            }
        };

        let temp_audio_paths = if let Some(ref ah) = audio_handle {
            if ah.separate_tracks {
                vec![temp_sys_audio_path, temp_mic_audio_path]
            } else {
                vec![temp_audio_path]
            }
        } else {
            Vec::new()
        };

        let session = ActiveSession {
            session_id,
            config,
            clock,
            stop_flag,
            auto_stopped,
            frames_encoded,
            capture_backend,
            encoder_used,
            output_width,
            output_height,
            source_name,
            temp_video_path,
            temp_audio_paths,
            final_output_path,
            thumbnail_data,
            session_warning,
            audio_handle,
            video_thread: Some(video_thread),
        };

        *self.active.lock() = Some(session);
        Ok(self.get_status())
    }

    pub fn pause_recording(&self) -> Result<RecordingStatus, String> {
        let guard = self.active.lock();
        let sess = guard
            .as_ref()
            .ok_or_else(|| "No active recording to pause.".to_string())?;
        sess.clock.pause();
        drop(guard);
        Ok(self.get_status())
    }

    pub fn resume_recording(&self) -> Result<RecordingStatus, String> {
        let guard = self.active.lock();
        let sess = guard
            .as_ref()
            .ok_or_else(|| "No active recording to resume.".to_string())?;
        sess.clock.resume();
        drop(guard);
        Ok(self.get_status())
    }

    pub fn update_live_volumes(&self, system_volume: f32, mic_volume: f32) -> Result<(), String> {
        let guard = self.active.lock();
        if let Some(sess) = guard.as_ref() {
            if let Some(ref aud) = sess.audio_handle {
                aud.set_volumes(system_volume, mic_volume);
            }
        }
        Ok(())
    }

    pub fn stop_recording(&self, storage: &StorageManager) -> Result<RecordingItem, String> {
        let mut sess = {
            let mut active = self.active.lock();
            let sess = active
                .take()
                .ok_or_else(|| NO_ACTIVE_SESSION.to_string())?;
            self.finalizing.store(true, Ordering::SeqCst);
            sess
        };
        let _finalizing = FlagGuard(&self.finalizing);
        self.finalize_session(&mut sess, storage)
    }

    fn finalize_session(
        &self,
        sess: &mut ActiveSession,
        storage: &StorageManager,
    ) -> Result<RecordingItem, String> {
        // Ensure clock is unpaused before stopping threads
        sess.clock.resume();
        let mut duration_secs = sess.clock.elapsed_active().as_secs_f64().max(0.2);

        sess.stop_flag.store(true, Ordering::SeqCst);

        // Wait for video capture & encoder thread. If it failed mid-recording, carry on: everything
        // up to the failure is on disk and usually still muxes into a playable file.
        let video_error = sess.video_thread.take().and_then(|vt| match vt.join() {
            Ok(Ok(())) => None,
            Ok(Err(e)) => Some(e),
            Err(_) => Some("Video encoding worker panicked.".to_string()),
        });

        // Wait for audio capture & mixer thread
        let mut confirmed_sys = false;
        let mut confirmed_mic = false;
        let mut has_separate_tracks = false;
        let mut finalized_audio_tracks: Vec<(PathBuf, String)> = Vec::new();
        if let Some(mut ah) = sess.audio_handle.take() {
            confirmed_sys = ah.has_system_audio;
            confirmed_mic = ah.has_mic_audio;
            has_separate_tracks = ah.separate_tracks;
            if let Ok(tracks) = ah.stop_and_finalize() {
                finalized_audio_tracks = tracks
                    .into_iter()
                    .map(|t| (t.path, t.title))
                    .collect();
            }
        }

        // Mux video and audio track(s) into final MP4 container and verify
        let mux_result = finalize_recording_mux_tracks_ext(
            &sess.temp_video_path,
            &finalized_audio_tracks,
            &sess.final_output_path,
            sess.config.audio_bitrate_kbps,
            sess.config.mic_noise_suppression,
            sess.config.normalize_audio,
        );

        // On failure keep the temporary streams: they are the only copy of the recording, and the
        // crash-recovery prompt can retry them (e.g. after freeing disk space).
        let final_size = match mux_result {
            Ok(size) => size,
            Err(mux_err) => {
                let _ = fs::remove_file(&sess.final_output_path);
                let cause = video_error.unwrap_or(mux_err);
                return Err(format!(
                    "Could not save the recording: {}. The captured data was kept and can be restored with Recover.",
                    cause.trim_end_matches('.')
                ));
            }
        };
        let _ = fs::remove_file(&sess.temp_video_path);
        for ap in &sess.temp_audio_paths {
            let _ = fs::remove_file(ap);
        }
        if video_error.is_some() {
            if let Ok(media) = probe_media(&sess.final_output_path) {
                duration_secs = media.duration;
            }
        }

        let filename = sess
            .final_output_path
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("recording.mp4")
            .to_string();

        let codec_str = match sess.config.codec {
            VideoCodec::H264 => "H.264",
            VideoCodec::H265 => "H.265/HEVC",
        };

        let audio_mode_str = if confirmed_sys && confirmed_mic {
            if has_separate_tracks {
                "System + Mic (Separate Tracks)"
            } else {
                "System + Mic"
            }
        } else if confirmed_sys {
            "System Audio"
        } else if confirmed_mic {
            "Microphone"
        } else {
            "No Audio"
        };

        let capture_mode_str = match sess.config.mode {
            RecordingMode::Display => "Full Display",
            RecordingMode::Window => "Application Window",
            RecordingMode::Region => "Custom Region",
        };

        let item = RecordingItem {
            id: sess.session_id.clone(),
            filename,
            file_path: sess.final_output_path.to_string_lossy().to_string(),
            thumbnail_data_url: sess.thumbnail_data.lock().clone(),
            created_at: Utc::now(),
            duration_seconds: (duration_secs * 10.0).round() / 10.0,
            width: sess.output_width,
            height: sess.output_height,
            fps: sess.config.fps,
            file_size_bytes: final_size,
            codec: codec_str.to_string(),
            encoder_used: sess.encoder_used.clone(),
            container: "MP4".to_string(),
            audio_mode: audio_mode_str.to_string(),
            has_system_audio: confirmed_sys,
            has_mic_audio: confirmed_mic,
            has_separate_audio_tracks: has_separate_tracks,
            capture_mode: capture_mode_str.to_string(),
            source_name: sess.source_name.clone(),
            is_lossless: sess.config.quality_preset == QualityPreset::Lossless,
        };

        storage.add_recording(item.clone())?;
        Ok(item)
    }

    pub fn shutdown_and_save(&self, storage: &StorageManager) {
        let _ = self.stop_recording(storage);
        // Another thread may be mid-save; exiting now would throw that recording away.
        let deadline = Instant::now() + Duration::from_secs(120);
        while self.finalizing.load(Ordering::SeqCst) && Instant::now() < deadline {
            thread::sleep(Duration::from_millis(50));
        }
    }
}

type CaptureTargetSpec = (
    u32,
    u32,
    String,
    Option<isize>,
    Option<(u32, u32, u32, u32)>,
    Option<isize>,
    Option<u32>,
    Option<(i32, i32, u32, u32)>,
);

fn resolve_capture_target(config: &StartRecordingConfig) -> Result<CaptureTargetSpec, String> {
    let monitors = enumerate_monitors();
    if monitors.is_empty() {
        return Err("No active display monitors were detected.".to_string());
    }

    match config.mode {
        RecordingMode::Display => {
            let mon = if let Some(h) = config.monitor_handle {
                monitors
                    .iter()
                    .find(|m| m.handle == h)
                    .cloned()
                    .ok_or_else(|| "Selected display monitor is no longer connected.".to_string())?
            } else {
                monitors[0].clone()
            };
            let w = (mon.width & !1).max(2);
            let h = (mon.height & !1).max(2);
            Ok((
                w,
                h,
                mon.name,
                Some(mon.handle),
                None,
                None,
                None,
                Some((mon.x, mon.y, w, h)),
            ))
        }
        RecordingMode::Region => {
            let reg = config
                .region
                .ok_or_else(|| "Please select a custom recording region first.".to_string())?;
            if reg.width < 32 || reg.height < 32 {
                return Err(
                    "Selected region is too small (minimum 32×32 pixels required).".to_string(),
                );
            }
            let w = (reg.width & !1).max(2);
            let h = (reg.height & !1).max(2);

            // Check if region fits inside a single monitor for D3D11 GPU cropping
            let containing_mon = monitors.iter().find(|m| {
                reg.x >= m.x
                    && reg.y >= m.y
                    && (reg.x + w as i32) <= (m.x + m.width as i32)
                    && (reg.y + h as i32) <= (m.y + m.height as i32)
            });

            let source_name = format!("Custom Region ({}×{} at {},{})", w, h, reg.x, reg.y);
            if let Some(m) = containing_mon {
                let rel_x = (reg.x - m.x).max(0) as u32;
                let rel_y = (reg.y - m.y).max(0) as u32;
                Ok((
                    w,
                    h,
                    source_name,
                    Some(m.handle),
                    Some((rel_x, rel_y, w, h)),
                    None,
                    None,
                    Some((reg.x, reg.y, w, h)),
                ))
            } else {
                // Multi-monitor spanning region
                Ok((
                    w,
                    h,
                    source_name,
                    None,
                    None,
                    None,
                    None,
                    Some((reg.x, reg.y, w, h)),
                ))
            }
        }
        RecordingMode::Window => {
            let hwnd_val = config
                .window_hwnd
                .ok_or_else(|| "Please select an application window to record.".to_string())?;
            let windows = crate::capture::enumerate_windows();
            let win = windows
                .into_iter()
                .find(|w| w.hwnd == hwnd_val)
                .ok_or_else(|| {
                    "Selected application window is no longer available or was closed.".to_string()
                })?;

            if win.is_protected {
                return Err(win.status_note.unwrap_or_else(|| {
                    "Selected window contains protected content and cannot be recorded."
                        .to_string()
                }));
            }
            if win.is_minimized {
                return Err(
                    "Selected application window is currently minimized. Please restore the window on screen before starting recording."
                        .to_string(),
                );
            }

            let w = (win.width & !1).max(2);
            let h = (win.height & !1).max(2);
            let source_name = format!("{} ({})", win.title, win.process_name);
            let target_pid = if win.process_id > 0 {
                Some(win.process_id)
            } else {
                None
            };
            Ok((
                w,
                h,
                source_name,
                None,
                None,
                Some(hwnd_val),
                target_pid,
                None,
            ))
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn run_video_capture_and_encode_loop(
    init_tx: crossbeam_channel::Sender<Result<(String, String, u32, u32), String>>,
    stop_flag: Arc<AtomicBool>,
    auto_stopped: Arc<AtomicBool>,
    clock: Arc<PauseAwareClock>,
    frames_encoded: Arc<AtomicU64>,
    thumbnail_data: Arc<Mutex<Option<String>>>,
    session_warning: Arc<Mutex<Option<String>>>,
    temp_video_path: PathBuf,
    out_dir: PathBuf,
    initial_w: u32,
    initial_h: u32,
    monitor_handle: Option<isize>,
    crop_box: Option<(u32, u32, u32, u32)>,
    window_hwnd: Option<isize>,
    gdi_rect: Option<(i32, i32, u32, u32)>,
    target_res: &str,
    fps: u32,
    codec: &str,
    prefer_hardware: bool,
    quality_preset: &str,
    capture_cursor: bool,
) -> Result<(), String> {
    let mut wgc_capturer: Option<WgcD3D11Capturer> = None;
    #[cfg(windows)]
    let mut capture_backend = String::from("Windows Graphics Capture (D3D11)");
    #[cfg(target_os = "macos")]
    let mut capture_backend = String::from("macOS AVFoundation / CoreGraphics");
    #[cfg(all(not(windows), not(target_os = "macos")))]
    let mut capture_backend = String::from("Linux X11 / PipeWire Capture");

    if let Some(hwnd_val) = window_hwnd {
        match WgcD3D11Capturer::new_for_window(hwnd_val, capture_cursor) {
            Ok(c) => wgc_capturer = Some(c),
            Err(wgc_err) => {
                // Verify fallback window capture works before falling back
                match capture_window_frame_by_handle(hwnd_val, capture_cursor) {
                    Ok(_) => {
                        #[cfg(windows)]
                        {
                            capture_backend = "Win32 PrintWindow (Hardware Content)".to_string();
                        }
                        #[cfg(target_os = "macos")]
                        {
                            capture_backend = "macOS CoreGraphics Window Capture".to_string();
                        }
                        #[cfg(all(not(windows), not(target_os = "macos")))]
                        {
                            capture_backend = "Linux X11 Window Capture".to_string();
                        }
                    }
                    Err(_) => {
                        let _ = init_tx.send(Err(wgc_err));
                        return Err("Window capture initialization failed.".to_string());
                    }
                }
            }
        }
    } else if let Some(mon_h) = monitor_handle {
        match WgcD3D11Capturer::new_for_monitor(mon_h, crop_box, capture_cursor) {
            Ok(c) => wgc_capturer = Some(c),
            Err(_) => {
                #[cfg(windows)]
                {
                    capture_backend = "Win32 Desktop GDI Capture".to_string();
                }
            }
        }
    } else {
        #[cfg(windows)]
        {
            capture_backend = "Win32 Virtual Desktop Region Capture".to_string();
        }
    }

    let (cap_w, cap_h) = wgc_capturer
        .as_ref()
        .map(|c| c.dimensions())
        .unwrap_or((initial_w, initial_h));

    let mut encoder = match RealtimeVideoEncoder::start(
        temp_video_path,
        cap_w,
        cap_h,
        target_res,
        fps,
        codec,
        prefer_hardware,
        quality_preset,
    ) {
        Ok(enc) => enc,
        Err(e) => {
            let _ = init_tx.send(Err(e.clone()));
            return Err(e);
        }
    };

    let _ = init_tx.send(Ok((
        capture_backend,
        encoder.encoder_name.clone(),
        encoder.output_width,
        encoder.output_height,
    )));

    let frame_interval = Duration::from_nanos(1_000_000_000 / (fps as u64).max(1));
    let mut cached_frame: Arc<Vec<u8>> = Arc::new(vec![0u8; (cap_w * cap_h * 4) as usize]);
    let mut encoded_count = 0u64;
    let mut last_disk_check = Instant::now();

    while !stop_flag.load(Ordering::Relaxed) {
        if clock.is_paused() {
            thread::sleep(Duration::from_millis(15));
            continue;
        }

        let elapsed = clock.elapsed_active();
        let target_frames = ((elapsed.as_secs_f64() * (fps as f64)).floor() as u64).max(1);

        if encoded_count >= target_frames {
            thread::sleep(Duration::from_millis(2));
            continue;
        }

        // Periodic disk space safeguard every 3 seconds
        if last_disk_check.elapsed() > Duration::from_secs(3) {
            last_disk_check = Instant::now();
            if get_available_disk_space(&out_dir) < 50 * 1024 * 1024 {
                *session_warning.lock() = Some(
                    "Low disk space (<50 MB remaining). Recording automatically finalized to prevent data loss."
                        .to_string(),
                );
                auto_stopped.store(true, Ordering::SeqCst);
                break;
            }
        }

        // Capture newest frame
        if let Some(ref mut wgc) = wgc_capturer {
            match wgc.next_frame() {
                Ok(Some(frame_arc)) => {
                    cached_frame = frame_arc;
                }
                Ok(None) => {
                    // Use previous cached_frame if WGC hasn't delivered a new frame yet
                    // or try GDI once for frame 0 so the first frame is never black!
                    if encoded_count == 0 {
                        if let Some((gx, gy, gw, gh)) = gdi_rect {
                            if let Ok((buf, _, _)) =
                                capture_screen_rect_gdi(gx, gy, gw, gh, capture_cursor)
                            {
                                if buf.len() == (cap_w * cap_h * 4) as usize {
                                    cached_frame = Arc::new(buf);
                                }
                            }
                        } else if let Some(hwnd_val) = window_hwnd {
                            if let Ok((buf, _, _)) =
                                capture_window_frame_by_handle(hwnd_val, capture_cursor)
                            {
                                if buf.len() == (cap_w * cap_h * 4) as usize {
                                    cached_frame = Arc::new(buf);
                                }
                            }
                        }
                    }
                }
                Err(CaptureError::WindowClosed) => {
                    *session_warning.lock() = Some(
                        "Target application window was closed. Recording was automatically stopped and saved."
                            .to_string(),
                    );
                    auto_stopped.store(true, Ordering::SeqCst);
                    break;
                }
                Err(CaptureError::Fatal(err_msg)) => {
                    *session_warning.lock() = Some(format!("Capture warning: {}", err_msg));
                }
            }
        } else if let Some(hwnd_val) = window_hwnd {
            if !is_window_alive(hwnd_val) {
                *session_warning.lock() = Some(
                    "Target application window was closed. Recording was automatically stopped and saved."
                        .to_string(),
                );
                auto_stopped.store(true, Ordering::SeqCst);
                break;
            }
            if let Ok((buf, bw, bh)) = capture_window_frame_by_handle(hwnd_val, capture_cursor) {
                if bw == cap_w && bh == cap_h {
                    cached_frame = Arc::new(buf);
                } else {
                    cached_frame = Arc::new(fit_bgra_frame(&buf, bw, bh, cap_w, cap_h));
                }
            }
        } else if let Some((gx, gy, gw, gh)) = gdi_rect {
            if let Ok((buf, bw, bh)) = capture_screen_rect_gdi(gx, gy, gw, gh, capture_cursor) {
                if bw == cap_w && bh == cap_h {
                    cached_frame = Arc::new(buf);
                }
            }
        }

        // Generate thumbnail JPEG once on frame 1 or 5
        if (encoded_count == 0 || encoded_count == 5) && thumbnail_data.lock().is_none() {
            if let Ok(jpeg_url) = encode_bgra_preview_jpeg(&cached_frame, cap_w, cap_h, 480) {
                *thumbnail_data.lock() = Some(jpeg_url);
            }
        }

        // Write frame(s) to pace accurately with wall-clock time
        let catchup = (target_frames - encoded_count).min(3);
        for _ in 0..catchup {
            encoder.write_raw_bgra_frame(&cached_frame)?;
            encoded_count += 1;
            frames_encoded.store(encoded_count, Ordering::Relaxed);
        }

        let next_tick = frame_interval.checked_div(2).unwrap_or(Duration::from_millis(4));
        thread::sleep(next_tick);
    }

    // Ensure at least 1 frame was written so FFmpeg doesn't fail on an immediate stop
    if encoded_count == 0 {
        let _ = encoder.write_raw_bgra_frame(&cached_frame);
        frames_encoded.store(1, Ordering::Relaxed);
    }

    if let Some(mut wgc) = wgc_capturer {
        wgc.close();
    }

    encoder.finish()?;
    Ok(())
}

fn fit_bgra_frame(src: &[u8], src_w: u32, src_h: u32, dst_w: u32, dst_h: u32) -> Vec<u8> {
    let mut dst = vec![0u8; (dst_w * dst_h * 4) as usize];
    let copy_w = src_w.min(dst_w) as usize;
    let copy_h = src_h.min(dst_h) as usize;
    for y in 0..copy_h {
        let s_off = y * (src_w as usize) * 4;
        let d_off = y * (dst_w as usize) * 4;
        let bytes = copy_w * 4;
        if s_off + bytes <= src.len() && d_off + bytes <= dst.len() {
            dst[d_off..d_off + bytes].copy_from_slice(&src[s_off..s_off + bytes]);
        }
    }
    dst
}
