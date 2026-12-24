use crate::audio::{enumerate_audio_devices, probe_audio_levels, AudioDeviceInfo, AudioLevels};
use crate::capture::{
    capture_source_frame, capture_source_preview, encode_bgra_png, enumerate_monitors, enumerate_windows,
    set_window_excluded_from_capture, CapturableWindow, MonitorInfo, RegionRect,
};
use crate::encoding::{
    export_frame_image, export_recording_gif, export_remove_silence, export_speed_video,
    export_timeline_edit, export_vertical_shorts, export_watermarked_video, export_zoom_focus_video,
    extract_audio_track, generate_subtitles_srt, get_encoder_capabilities, merge_video_recordings,
    probe_media, probe_video_editor_info, run_export_job, trim_recording_lossless, EncoderCapabilities,
    ExportProgressEvent, ExportRequest, TimelineEditProject, VideoEditorInfo,
};
use crate::recording::{
    RecordingCoordinator, RecordingStatus, StartRecordingConfig, NO_ACTIVE_SESSION,
};
use crate::storage::{
    get_available_disk_space, unique_path, AppSettings, RecordingItem, ShortcutSettings, StorageManager,
};
use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
#[cfg(windows)]
use std::os::windows::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc,
};
use tauri::{AppHandle, Emitter, Manager, State};

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x08000000;

/// Runs a PowerShell script. User text goes in through environment variables, never into the
/// script itself (PowerShell also treats curly quotes as string delimiters), and output is read as
/// UTF-8 so Bangla and other non-English paths survive.
#[cfg(windows)]
fn run_powershell(script: &str, env: &[(&str, &str)]) -> std::io::Result<std::process::Output> {
    let script = format!(
        "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; {}",
        script
    );
    Command::new("powershell.exe")
        .args(["-NoProfile", "-STA", "-Command", &script])
        .envs(env.iter().copied())
        .creation_flags(CREATE_NO_WINDOW)
        .output()
}

pub struct AppState {
    pub storage: StorageManager,
    pub coordinator: RecordingCoordinator,
    pub export_cancel_flag: Arc<AtomicBool>,
    pub export_running: Arc<AtomicBool>,
    pub selected_region: Mutex<Option<RegionRect>>,
    pub cached_shortcuts: Mutex<ShortcutSettings>,
}

impl AppState {
    pub fn new() -> Self {
        let storage = StorageManager::new();
        let settings = storage.load_settings();
        let cached_shortcuts = Mutex::new(settings.shortcuts.clone());
        Self {
            storage,
            coordinator: RecordingCoordinator::new(),
            export_cancel_flag: Arc::new(AtomicBool::new(false)),
            export_running: Arc::new(AtomicBool::new(false)),
            selected_region: Mutex::new(Some(RegionRect {
                x: 100,
                y: 100,
                width: 1280,
                height: 720,
                monitor_id: None,
            })),
            cached_shortcuts,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PerformanceMetrics {
    pub memory_usage_mb: f64,
    pub free_disk_gb: f64,
    pub is_recording: bool,
    pub is_exporting: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SystemOverview {
    pub monitors: Vec<MonitorInfo>,
    pub windows: Vec<CapturableWindow>,
    pub audio_devices: Vec<AudioDeviceInfo>,
    pub encoder_capabilities: EncoderCapabilities,
    pub settings: AppSettings,
    pub recordings: Vec<RecordingItem>,
    pub performance: PerformanceMetrics,
}

pub fn measure_process_memory_mb() -> f64 {
    #[cfg(windows)]
    unsafe {
        use windows::Win32::System::ProcessStatus::{
            K32GetProcessMemoryInfo, PROCESS_MEMORY_COUNTERS,
        };
        use windows::Win32::System::Threading::GetCurrentProcess;

        let mut pmc = PROCESS_MEMORY_COUNTERS::default();
        pmc.cb = std::mem::size_of::<PROCESS_MEMORY_COUNTERS>() as u32;
        if K32GetProcessMemoryInfo(
            GetCurrentProcess(),
            &mut pmc,
            std::mem::size_of::<PROCESS_MEMORY_COUNTERS>() as u32,
        )
        .as_bool()
        {
            let mb = (pmc.WorkingSetSize as f64) / (1024.0 * 1024.0);
            return (mb * 10.0).round() / 10.0;
        }
    }
    0.0
}

#[tauri::command]
pub async fn get_system_overview(state: State<'_, AppState>) -> Result<SystemOverview, String> {
    let settings = state.storage.load_settings();
    let monitors = enumerate_monitors();
    let windows = enumerate_windows();
    let audio_devices = enumerate_audio_devices();
    let encoder_capabilities = get_encoder_capabilities(false);
    let recordings = state.storage.load_recordings();
    let free_bytes = get_available_disk_space(Path::new(&settings.output_directory));
    let free_disk_gb = ((free_bytes as f64) / (1024.0 * 1024.0 * 1024.0) * 10.0).round() / 10.0;

    let performance = PerformanceMetrics {
        memory_usage_mb: measure_process_memory_mb(),
        free_disk_gb,
        is_recording: state.coordinator.is_active(),
        is_exporting: state.export_running.load(Ordering::Relaxed),
    };

    Ok(SystemOverview {
        monitors,
        windows,
        audio_devices,
        encoder_capabilities,
        settings,
        recordings,
        performance,
    })
}

#[tauri::command]
pub async fn get_performance_metrics(
    state: State<'_, AppState>,
) -> Result<PerformanceMetrics, String> {
    let settings = state.storage.load_settings();
    let free_bytes = get_available_disk_space(Path::new(&settings.output_directory));
    let free_disk_gb = ((free_bytes as f64) / (1024.0 * 1024.0 * 1024.0) * 10.0).round() / 10.0;

    Ok(PerformanceMetrics {
        memory_usage_mb: measure_process_memory_mb(),
        free_disk_gb,
        is_recording: state.coordinator.is_active(),
        is_exporting: state.export_running.load(Ordering::Relaxed),
    })
}

#[tauri::command]
pub async fn refresh_capture_sources() -> Result<(Vec<MonitorInfo>, Vec<CapturableWindow>), String>
{
    Ok((enumerate_monitors(), enumerate_windows()))
}

#[tauri::command]
pub async fn get_audio_devices() -> Result<Vec<AudioDeviceInfo>, String> {
    Ok(enumerate_audio_devices())
}

#[tauri::command]
pub async fn get_source_preview(
    app: AppHandle,
    state: State<'_, AppState>,
    mode: String,
    monitor_handle: Option<isize>,
    window_hwnd: Option<isize>,
    region: Option<RegionRect>,
) -> Result<String, String> {
    // Temporarily exclude our own main window from capture during display/region preview
    // so the user sees their actual desktop behind Recora instead of a hall-of-mirrors!
    // Never during a recording: the preview refreshes every 750 ms, and hiding the window each
    // time would make it flicker in the recorded video.
    let recording = state.coordinator.is_active();
    let mut main_hwnd_val: Option<isize> = None;
    #[cfg(windows)]
    if mode != "window" && !recording {
        if let Some(main_win) = app.get_webview_window("main") {
            if let Ok(hwnd) = main_win.hwnd() {
                main_hwnd_val = Some(hwnd.0 as isize);
                let _ = set_window_excluded_from_capture(hwnd.0 as isize, true);
                std::thread::sleep(std::time::Duration::from_millis(25));
            }
        }
    }
    #[cfg(not(windows))]
    let _ = (&app, recording);

    let res = capture_source_preview(&mode, monitor_handle, window_hwnd, region);

    if let Some(h) = main_hwnd_val {
        let _ = set_window_excluded_from_capture(h, false);
    }

    res
}

#[tauri::command]
pub async fn take_screenshot(
    app: AppHandle,
    state: State<'_, AppState>,
    mode: String,
    monitor_handle: Option<isize>,
    window_hwnd: Option<isize>,
    region: Option<RegionRect>,
) -> Result<(String, u64), String> {
    let mut main_hwnd_val: Option<isize> = None;
    #[cfg(windows)]
    if mode != "window" {
        if let Some(main_win) = app.get_webview_window("main") {
            if let Ok(hwnd) = main_win.hwnd() {
                main_hwnd_val = Some(hwnd.0 as isize);
                let _ = set_window_excluded_from_capture(hwnd.0 as isize, true);
                std::thread::sleep(std::time::Duration::from_millis(35));
            }
        }
    }
    #[cfg(not(windows))]
    let _ = &app;

    let frame = capture_source_frame(&mode, monitor_handle, window_hwnd, region);

    if let Some(h) = main_hwnd_val {
        let _ = set_window_excluded_from_capture(h, false);
    }

    let (bgra, width, height) = frame?;
    let png_bytes = encode_bgra_png(&bgra, width, height)?;

    let settings = state.storage.load_settings();
    let out_dir = PathBuf::from(&settings.output_directory);
    std::fs::create_dir_all(&out_dir)
        .map_err(|e| format!("Cannot create output directory: {}", e))?;
    let stamp = chrono::Local::now().format("%Y-%m-%d_%H-%M-%S");
    let out_path = unique_path(&out_dir.join(format!("Recora_Shot_{}.png", stamp)));
    std::fs::write(&out_path, &png_bytes)
        .map_err(|e| format!("Failed saving screenshot: {}", e))?;

    Ok((out_path.to_string_lossy().to_string(), png_bytes.len() as u64))
}

#[tauri::command]
pub async fn sample_audio_levels(
    mic_device_id: Option<String>,
    sys_device_id: Option<String>,
    mic_vol: f32,
    sys_vol: f32,
) -> Result<AudioLevels, String> {
    Ok(probe_audio_levels(
        mic_device_id.as_deref(),
        sys_device_id.as_deref(),
        mic_vol,
        sys_vol,
    ))
}

#[tauri::command]
pub async fn start_recording(
    app: AppHandle,
    state: State<'_, AppState>,
    config: StartRecordingConfig,
) -> Result<RecordingStatus, String> {
    let settings = state.storage.load_settings();

    // Start the native capture & encoding coordinator on this async worker thread
    // (never blocking the Win32 UI thread or spawning a deadlocking second WebView2 window!)
    let status = state.coordinator.start_recording(config)?;

    if let Some(main_win) = app.get_webview_window("main") {
        if settings.minimize_on_record {
            let _ = main_win.minimize();
        }
    }

    if settings.show_recording_indicator {
        let app_clone = app.clone();
        let exclude = settings.exclude_indicator_from_capture;
        std::thread::spawn(move || {
            std::thread::sleep(std::time::Duration::from_millis(250));
            spawn_indicator_window(&app_clone, exclude);
        });
    }

    let _ = app.emit("recording-state-changed", &status);
    Ok(status)
}

#[tauri::command]
pub async fn pause_recording(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<RecordingStatus, String> {
    let status = state.coordinator.pause_recording()?;
    let _ = app.emit("recording-state-changed", &status);
    Ok(status)
}

#[tauri::command]
pub async fn resume_recording(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<RecordingStatus, String> {
    let status = state.coordinator.resume_recording()?;
    let _ = app.emit("recording-state-changed", &status);
    Ok(status)
}

/// Tells the main window that a recording could not be saved, whichever window or timer stopped it.
fn emit_recording_error(app: &AppHandle, message: &str) {
    // Two windows may stop the same session at once; the loser has nothing to report.
    if message != NO_ACTIVE_SESSION {
        let _ = app.emit("recording-error", message);
    }
}

#[tauri::command]
pub async fn stop_recording(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<RecordingItem, String> {
    close_indicator_window(&app);
    if let Some(main_win) = app.get_webview_window("main") {
        #[cfg(windows)]
        if let Ok(hwnd) = main_win.hwnd() {
            let _ = set_window_excluded_from_capture(hwnd.0 as isize, false);
        }
        let _ = main_win.unminimize();
        let _ = main_win.set_focus();
    }

    let result = state.coordinator.stop_recording(&state.storage);
    let idle_status = state.coordinator.get_status();
    let _ = app.emit("recording-state-changed", &idle_status);
    if let Err(e) = &result {
        emit_recording_error(&app, e);
    }
    let item = result?;
    let _ = app.emit("recording-finished", &item);
    Ok(item)
}

#[tauri::command]
pub async fn get_recording_status(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<RecordingStatus, String> {
    let status = state.coordinator.get_status();
    if status.state == "auto_stopping" {
        let warn_msg = status.warning.clone();
        close_indicator_window(&app);
        match state.coordinator.stop_recording(&state.storage) {
            Ok(item) => {
                let _ = app.emit(
                    "recording-auto-stopped",
                    serde_json::json!({
                        "recording": item,
                        "reason": warn_msg.unwrap_or_else(|| "Recording automatically finalized.".to_string())
                    }),
                );
            }
            Err(e) => emit_recording_error(&app, &e),
        }
        return Ok(state.coordinator.get_status());
    }
    Ok(status)
}

#[tauri::command]
pub async fn update_live_audio_volumes(
    state: State<'_, AppState>,
    system_volume: f32,
    mic_volume: f32,
) -> Result<(), String> {
    state
        .coordinator
        .update_live_volumes(system_volume, mic_volume)
}

#[tauri::command]
pub async fn get_recordings(state: State<'_, AppState>) -> Result<Vec<RecordingItem>, String> {
    Ok(state.storage.load_recordings())
}

#[tauri::command]
pub async fn rename_recording(
    state: State<'_, AppState>,
    id: String,
    new_name: String,
) -> Result<RecordingItem, String> {
    state.storage.rename_recording(&id, &new_name)
}

#[tauri::command]
pub async fn delete_recording(state: State<'_, AppState>, id: String) -> Result<(), String> {
    state.storage.delete_recording(&id)
}

#[tauri::command]
pub async fn trim_recording(
    state: State<'_, AppState>,
    id: String,
    start_seconds: f64,
    end_seconds: f64,
) -> Result<RecordingItem, String> {
    let items = state.storage.load_recordings();
    let src = items
        .into_iter()
        .find(|r| r.id == id)
        .ok_or_else(|| "Recording not found.".to_string())?;
    let src_path = PathBuf::from(&src.file_path);
    if !src_path.is_file() {
        return Err("Source recording file no longer exists on disk.".to_string());
    }

    let safe_start = start_seconds.max(0.0);
    let safe_end = end_seconds.min(src.duration_seconds.max(safe_start + 0.2));
    if safe_end <= safe_start + 0.1 {
        return Err("Trim range is too short.".to_string());
    }

    let parent = src_path
        .parent()
        .ok_or_else(|| "Invalid source directory.".to_string())?;
    let stem = src_path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("recording");
    let ext = src_path
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("mp4");
    let stamp = chrono::Local::now().format("%H%M%S");
    let new_filename = format!("{}_trimmed_{}.{}", stem, stamp, ext);
    let out_path = parent.join(&new_filename);

    let new_size = trim_recording_lossless(&src_path, safe_start, safe_end, &out_path)?;
    let trimmed_dur = ((safe_end - safe_start) * 10.0).round() / 10.0;

    let new_item = RecordingItem {
        id: uuid::Uuid::new_v4().to_string(),
        filename: new_filename,
        file_path: out_path.to_string_lossy().to_string(),
        created_at: chrono::Utc::now(),
        duration_seconds: trimmed_dur,
        file_size_bytes: new_size,
        ..src
    };

    state.storage.add_recording(new_item.clone())?;
    Ok(new_item)
}

#[tauri::command]
pub async fn pick_media_file(filter_kind: String) -> Result<Option<String>, String> {
    #[cfg(windows)]
    {
        let (title, filter) = if filter_kind.eq_ignore_ascii_case("srt") {
            ("Select Subtitle File (.srt)", "Subtitle Files (*.srt)|*.srt|All Files (*.*)|*.*")
        } else if filter_kind.eq_ignore_ascii_case("lut") {
            ("Select 3D LUT File (.cube)", "3D LUT Files (*.cube;*.3dl)|*.cube;*.3dl|All Files (*.*)|*.*")
        } else if filter_kind.eq_ignore_ascii_case("image") {
            ("Select Image / Logo Overlay", "Image Files (*.png;*.jpg;*.jpeg;*.webp)|*.png;*.jpg;*.jpeg;*.webp|All Files (*.*)|*.*")
        } else {
            (
                "Select Background Audio File",
                "Audio Files (*.mp3;*.wav;*.m4a;*.aac;*.ogg)|*.mp3;*.wav;*.m4a;*.aac;*.ogg|All Files (*.*)|*.*",
            )
        };
        let ps_script = format!(
            "Add-Type -AssemblyName System.Windows.Forms; \
             $dlg = New-Object System.Windows.Forms.OpenFileDialog; \
             $dlg.Title = '{}'; \
             $dlg.Filter = '{}'; \
             if ($dlg.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) {{ Write-Output $dlg.FileName }}",
            title, filter
        );
        let out = run_powershell(&ps_script, &[])
            .map_err(|e| format!("Failed opening file dialog: {}", e))?;
        let text = String::from_utf8_lossy(&out.stdout).trim().to_string();
        if text.is_empty() {
            Ok(None)
        } else {
            Ok(Some(text))
        }
    }
    #[cfg(not(windows))]
    {
        let _ = filter_kind;
        Err("Native file picker dialog is currently supported on Windows only; paste the file path directly.".to_string())
    }
}

#[tauri::command]
pub async fn generate_tts_voiceover(
    state: State<'_, AppState>,
    text: String,
    rate: i32,
) -> Result<String, String> {
    let cleaned = text.trim();
    if cleaned.is_empty() {
        return Err("Enter some text to generate voiceover audio.".to_string());
    }
    #[cfg(windows)]
    {
        let settings = state.storage.load_settings();
        let out_dir = PathBuf::from(&settings.output_directory);
        std::fs::create_dir_all(&out_dir)
            .map_err(|e| format!("Cannot access output folder: {}", e))?;
        let stamp = chrono::Local::now().format("%Y%m%d_%H%M%S");
        let out_path = out_dir.join(format!("Recora_Voiceover_{}.wav", stamp));
        let ps_script = format!(
            "$ErrorActionPreference = 'Stop'; \
             Add-Type -AssemblyName System.Speech; \
             $s = New-Object System.Speech.Synthesis.SpeechSynthesizer; \
             $s.Rate = {}; \
             $s.SetOutputToWaveFile($env:RECORA_TTS_OUT); \
             $s.Speak($env:RECORA_TTS_TEXT); \
             $s.Dispose()",
            rate.clamp(-6, 6)
        );
        let out = run_powershell(
            &ps_script,
            &[
                ("RECORA_TTS_TEXT", cleaned),
                ("RECORA_TTS_OUT", &out_path.to_string_lossy()),
            ],
        )
        .map_err(|e| format!("Failed generating voiceover: {}", e))?;
        if !out.status.success() || !out_path.is_file() {
            let stderr = String::from_utf8_lossy(&out.stderr);
            return Err(format!("TTS failed: {}", stderr.trim()));
        }
        Ok(out_path.to_string_lossy().to_string())
    }
    #[cfg(not(windows))]
    {
        let _ = (state, rate);
        Err("Offline System.Speech TTS is currently available on Windows only.".to_string())
    }
}

#[tauri::command]
pub async fn probe_editor_video(
    state: State<'_, AppState>,
    id: String,
) -> Result<VideoEditorInfo, String> {
    let items = state.storage.load_recordings();
    let src = items
        .into_iter()
        .find(|r| r.id == id)
        .ok_or_else(|| "Recording not found.".to_string())?;
    let src_path = PathBuf::from(&src.file_path);
    if !src_path.is_file() {
        return Err("Source recording file no longer exists on disk.".to_string());
    }
    tokio::task::spawn_blocking(move || probe_video_editor_info(&src_path))
        .await
        .map_err(|e| format!("Probe task failed: {}", e))?
}

#[tauri::command]
pub async fn export_editor_frame(
    state: State<'_, AppState>,
    id: String,
    timestamp_seconds: f64,
    format: String,
) -> Result<String, String> {
    let items = state.storage.load_recordings();
    let src = items
        .into_iter()
        .find(|r| r.id == id)
        .ok_or_else(|| "Recording not found.".to_string())?;
    let src_path = PathBuf::from(&src.file_path);
    if !src_path.is_file() {
        return Err("Source recording file no longer exists on disk.".to_string());
    }
    let parent = src_path
        .parent()
        .ok_or_else(|| "Invalid source directory.".to_string())?;
    let stem = src_path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("recording");
    let ext = if format.eq_ignore_ascii_case("jpg") || format.eq_ignore_ascii_case("jpeg") {
        "jpg"
    } else {
        "png"
    };
    let stamp = chrono::Local::now().format("%H%M%S");
    let out_path = parent.join(format!("{}_frame_{}.{}", stem, stamp, ext));
    let out_clone = out_path.clone();

    tokio::task::spawn_blocking(move || export_frame_image(&src_path, timestamp_seconds, &out_clone))
        .await
        .map_err(|e| format!("Frame export task failed: {}", e))??;

    Ok(out_path.to_string_lossy().to_string())
}

#[tauri::command]
pub async fn export_edited_video(
    state: State<'_, AppState>,
    id: String,
    project: TimelineEditProject,
) -> Result<RecordingItem, String> {
    let items = state.storage.load_recordings();
    let src = items
        .into_iter()
        .find(|r| r.id == id)
        .ok_or_else(|| "Recording not found.".to_string())?;
    let src_path = PathBuf::from(&src.file_path);
    if !src_path.is_file() {
        return Err("Source recording file no longer exists on disk.".to_string());
    }
    let parent = src_path
        .parent()
        .ok_or_else(|| "Invalid source directory.".to_string())?;
    let stem = src_path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("recording");
    let stamp = chrono::Local::now().format("%H%M%S");
    let new_filename = format!("{}_edited_{}.mp4", stem, stamp);
    let out_path = parent.join(&new_filename);
    let out_clone = out_path.clone();

    let active_audio_count = project.audio_tracks.iter().filter(|t| !t.muted).count();
    let keep_sep = project.keep_separate_tracks && active_audio_count > 1;

    let (new_size, out_dur) = tokio::task::spawn_blocking(move || {
        export_timeline_edit(&src_path, &out_clone, &project)
    })
    .await
    .map_err(|e| format!("Timeline export task failed: {}", e))??;
    // Cropping and rotating change the dimensions, so read them back.
    let (width, height) = probe_media(&out_path)
        .map(|m| (m.width, m.height))
        .unwrap_or((src.width, src.height));

    let new_item = RecordingItem {
        id: uuid::Uuid::new_v4().to_string(),
        filename: new_filename,
        file_path: out_path.to_string_lossy().to_string(),
        created_at: chrono::Utc::now(),
        duration_seconds: out_dur.max(0.1),
        width,
        height,
        file_size_bytes: new_size,
        container: "MP4".to_string(),
        codec: "H.264".to_string(),
        has_separate_audio_tracks: keep_sep,
        has_system_audio: active_audio_count > 0,
        has_mic_audio: active_audio_count > 1,
        ..src
    };

    state.storage.add_recording(new_item.clone())?;
    Ok(new_item)
}


#[tauri::command]
pub async fn merge_recordings(
    state: State<'_, AppState>,
    ids: Vec<String>,
) -> Result<RecordingItem, String> {
    if ids.len() < 2 {
        return Err("Select at least 2 recordings to merge.".to_string());
    }
    let items = state.storage.load_recordings();
    let mut selected: Vec<RecordingItem> = Vec::new();
    for id in &ids {
        if let Some(item) = items.iter().find(|r| &r.id == id) {
            selected.push(item.clone());
        }
    }
    if selected.len() < 2 {
        return Err("Could not find at least 2 selected recordings.".to_string());
    }

    let first = &selected[0];
    let first_path = PathBuf::from(&first.file_path);
    let parent = first_path
        .parent()
        .ok_or_else(|| "Invalid output directory.".to_string())?;
    let stamp = chrono::Local::now().format("%Y%m%d_%H%M%S");
    let new_filename = format!("Recora_Merged_{}.mp4", stamp);
    let out_path = parent.join(&new_filename);
    let out_clone = out_path.clone();
    let paths: Vec<PathBuf> = selected.iter().map(|r| PathBuf::from(&r.file_path)).collect();
    let has_audio = selected.iter().any(|r| r.has_system_audio || r.has_mic_audio);

    let new_size = tokio::task::spawn_blocking(move || merge_video_recordings(&paths, &out_clone))
        .await
        .map_err(|e| format!("Merge task failed: {}", e))??;
    let media = probe_media(&out_path)?;

    let new_item = RecordingItem {
        id: uuid::Uuid::new_v4().to_string(),
        filename: new_filename,
        file_path: out_path.to_string_lossy().to_string(),
        created_at: chrono::Utc::now(),
        duration_seconds: (media.duration * 10.0).round() / 10.0,
        width: media.width,
        height: media.height,
        file_size_bytes: new_size,
        container: "MP4".to_string(),
        codec: "H.264".to_string(),
        audio_mode: if has_audio { "Mixed Audio" } else { "No Audio" }.to_string(),
        has_system_audio: has_audio,
        has_mic_audio: false,
        has_separate_audio_tracks: false,
        is_lossless: false,
        source_name: format!("Merged ({} clips)", selected.len()),
        ..first.clone()
    };

    state.storage.add_recording(new_item.clone())?;
    Ok(new_item)
}


#[tauri::command]
pub async fn extract_audio(
    state: State<'_, AppState>,
    id: String,
    track_index: usize,
    format: String,
) -> Result<(String, u64), String> {
    let items = state.storage.load_recordings();
    let src = items
        .into_iter()
        .find(|r| r.id == id)
        .ok_or_else(|| "Recording not found.".to_string())?;
    let src_path = PathBuf::from(&src.file_path);
    let parent = src_path
        .parent()
        .ok_or_else(|| "Invalid source directory.".to_string())?;
    let stem = src_path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("recording");
    let ext = if format.eq_ignore_ascii_case("wav") {
        "wav"
    } else {
        "mp3"
    };
    let label = if track_index == 1 { "mic" } else { "system" };
    let out_path = parent.join(format!("{}_{}_{}.{}", stem, label, chrono::Local::now().format("%H%M%S"), ext));
    let size = extract_audio_track(&src_path, track_index, ext, &out_path)?;
    Ok((out_path.to_string_lossy().to_string(), size))
}

#[tauri::command]
pub async fn export_gif(
    state: State<'_, AppState>,
    id: String,
    fps: u32,
    width: u32,
) -> Result<(String, u64), String> {
    let items = state.storage.load_recordings();
    let src = items
        .into_iter()
        .find(|r| r.id == id)
        .ok_or_else(|| "Recording not found.".to_string())?;
    let src_path = PathBuf::from(&src.file_path);
    let parent = src_path
        .parent()
        .ok_or_else(|| "Invalid source directory.".to_string())?;
    let stem = src_path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("recording");
    let out_path = parent.join(format!("{}_{}.gif", stem, chrono::Local::now().format("%H%M%S")));
    let size = export_recording_gif(&src_path, fps, width, &out_path)?;
    Ok((out_path.to_string_lossy().to_string(), size))
}

#[tauri::command]
pub async fn export_zoom_focus(
    state: State<'_, AppState>,
    id: String,
    focus_x: f64,
    focus_y: f64,
    zoom_factor: f64,
) -> Result<RecordingItem, String> {
    let items = state.storage.load_recordings();
    let src = items
        .into_iter()
        .find(|r| r.id == id)
        .ok_or_else(|| "Recording not found.".to_string())?;
    let src_path = PathBuf::from(&src.file_path);
    let parent = src_path
        .parent()
        .ok_or_else(|| "Invalid source directory.".to_string())?;
    let stem = src_path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("recording");
    let new_filename = format!("{}_zoom_{}.mp4", stem, chrono::Local::now().format("%H%M%S"));
    let out_path = parent.join(&new_filename);

    let media = probe_media(&src_path)?;
    let new_size = export_zoom_focus_video(
        &src_path,
        focus_x,
        focus_y,
        zoom_factor,
        media.width,
        media.height,
        &out_path,
    )?;

    let new_item = RecordingItem {
        id: uuid::Uuid::new_v4().to_string(),
        filename: new_filename,
        file_path: out_path.to_string_lossy().to_string(),
        created_at: chrono::Utc::now(),
        file_size_bytes: new_size,
        ..src
    };
    state.storage.add_recording(new_item.clone())?;
    Ok(new_item)
}


#[tauri::command]
pub async fn generate_subtitles(
    state: State<'_, AppState>,
    id: String,
    track_index: usize,
) -> Result<(String, u64), String> {
    let items = state.storage.load_recordings();
    let src = items
        .into_iter()
        .find(|r| r.id == id)
        .ok_or_else(|| "Recording not found.".to_string())?;
    let src_path = PathBuf::from(&src.file_path);
    let parent = src_path
        .parent()
        .ok_or_else(|| "Invalid source directory.".to_string())?;
    let stem = src_path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("recording");
    let out_path = parent.join(format!("{}.srt", stem));
    let size = generate_subtitles_srt(&src_path, track_index, &out_path)?;
    Ok((out_path.to_string_lossy().to_string(), size))
}

#[tauri::command]
pub async fn export_speed(
    state: State<'_, AppState>,
    id: String,
    speed: f64,
) -> Result<RecordingItem, String> {
    let items = state.storage.load_recordings();
    let src = items
        .into_iter()
        .find(|r| r.id == id)
        .ok_or_else(|| "Recording not found.".to_string())?;
    let src_path = PathBuf::from(&src.file_path);
    let parent = src_path.parent().ok_or("Invalid source directory.")?;
    let stem = src_path.file_stem().and_then(|s| s.to_str()).unwrap_or("recording");
    let tag = format!("{}x", (speed * 10.0).round() / 10.0).replace('.', "p");
    let new_filename = format!("{}_{}_{}.mp4", stem, tag, chrono::Local::now().format("%H%M%S"));
    let out_path = parent.join(&new_filename);
    let has_audio = src.has_system_audio || src.has_mic_audio;
    let new_size = export_speed_video(&src_path, speed, has_audio, &out_path)?;
    let new_dur = ((src.duration_seconds / speed.clamp(0.5, 2.0)) * 10.0).round() / 10.0;
    let item = RecordingItem {
        id: uuid::Uuid::new_v4().to_string(),
        filename: new_filename,
        file_path: out_path.to_string_lossy().to_string(),
        created_at: chrono::Utc::now(),
        duration_seconds: new_dur,
        file_size_bytes: new_size,
        ..src
    };
    state.storage.add_recording(item.clone())?;
    Ok(item)
}

#[tauri::command]
pub async fn export_vertical(state: State<'_, AppState>, id: String) -> Result<RecordingItem, String> {
    let items = state.storage.load_recordings();
    let src = items
        .into_iter()
        .find(|r| r.id == id)
        .ok_or_else(|| "Recording not found.".to_string())?;
    let src_path = PathBuf::from(&src.file_path);
    let parent = src_path.parent().ok_or("Invalid source directory.")?;
    let stem = src_path.file_stem().and_then(|s| s.to_str()).unwrap_or("recording");
    let new_filename = format!("{}_9x16_{}.mp4", stem, chrono::Local::now().format("%H%M%S"));
    let out_path = parent.join(&new_filename);
    let new_size = export_vertical_shorts(&src_path, &out_path)?;
    let item = RecordingItem {
        id: uuid::Uuid::new_v4().to_string(),
        filename: new_filename,
        file_path: out_path.to_string_lossy().to_string(),
        created_at: chrono::Utc::now(),
        width: 1080,
        height: 1920,
        file_size_bytes: new_size,
        ..src
    };
    state.storage.add_recording(item.clone())?;
    Ok(item)
}

#[tauri::command]
pub async fn export_watermark(
    state: State<'_, AppState>,
    id: String,
    text: String,
    corner: String,
) -> Result<RecordingItem, String> {
    let items = state.storage.load_recordings();
    let src = items
        .into_iter()
        .find(|r| r.id == id)
        .ok_or_else(|| "Recording not found.".to_string())?;
    let src_path = PathBuf::from(&src.file_path);
    let parent = src_path.parent().ok_or("Invalid source directory.")?;
    let stem = src_path.file_stem().and_then(|s| s.to_str()).unwrap_or("recording");
    let new_filename = format!("{}_wm_{}.mp4", stem, chrono::Local::now().format("%H%M%S"));
    let out_path = parent.join(&new_filename);
    let new_size = export_watermarked_video(&src_path, &text, &corner, &out_path)?;
    let item = RecordingItem {
        id: uuid::Uuid::new_v4().to_string(),
        filename: new_filename,
        file_path: out_path.to_string_lossy().to_string(),
        created_at: chrono::Utc::now(),
        file_size_bytes: new_size,
        ..src
    };
    state.storage.add_recording(item.clone())?;
    Ok(item)
}

#[tauri::command]
pub async fn export_silence_cut(
    state: State<'_, AppState>,
    id: String,
) -> Result<RecordingItem, String> {
    let items = state.storage.load_recordings();
    let src = items
        .into_iter()
        .find(|r| r.id == id)
        .ok_or_else(|| "Recording not found.".to_string())?;
    let src_path = PathBuf::from(&src.file_path);
    let parent = src_path.parent().ok_or("Invalid source directory.")?;
    let stem = src_path.file_stem().and_then(|s| s.to_str()).unwrap_or("recording");
    let new_filename = format!("{}_nosilence_{}.mp4", stem, chrono::Local::now().format("%H%M%S"));
    let out_path = parent.join(&new_filename);
    let new_size = export_remove_silence(&src_path, &out_path)?;
    let media = probe_media(&out_path)?;
    let item = RecordingItem {
        id: uuid::Uuid::new_v4().to_string(),
        filename: new_filename,
        file_path: out_path.to_string_lossy().to_string(),
        created_at: chrono::Utc::now(),
        duration_seconds: (media.duration * 10.0).round() / 10.0,
        file_size_bytes: new_size,
        ..src
    };
    state.storage.add_recording(item.clone())?;
    Ok(item)
}

#[tauri::command]
pub async fn open_recording_file(state: State<'_, AppState>, id: String) -> Result<(), String> {
    let items = state.storage.load_recordings();
    let rec = items
        .into_iter()
        .find(|r| r.id == id)
        .ok_or_else(|| "Recording not found.".to_string())?;
    let path = PathBuf::from(&rec.file_path);
    if !path.is_file() {
        return Err("Recording file no longer exists on disk.".to_string());
    }

    #[cfg(windows)]
    {
        Command::new("explorer.exe")
            .arg(path.to_string_lossy().to_string())
            .creation_flags(CREATE_NO_WINDOW)
            .spawn()
            .map_err(|e| format!("Failed to open media player: {}", e))?;
    }
    #[cfg(target_os = "macos")]
    {
        Command::new("open")
            .arg(&path)
            .spawn()
            .map_err(|e| format!("Failed to open media player: {}", e))?;
    }
    #[cfg(all(not(windows), not(target_os = "macos")))]
    {
        Command::new("xdg-open")
            .arg(&path)
            .spawn()
            .map_err(|e| format!("Failed to open media player: {}", e))?;
    }
    Ok(())
}

#[tauri::command]
pub async fn reveal_recording_in_folder(
    state: State<'_, AppState>,
    id: String,
) -> Result<(), String> {
    let items = state.storage.load_recordings();
    let rec = items
        .into_iter()
        .find(|r| r.id == id)
        .ok_or_else(|| "Recording not found.".to_string())?;
    let path = PathBuf::from(&rec.file_path);
    if !path.exists() {
        return Err("Recording file does not exist on disk.".to_string());
    }

    #[cfg(windows)]
    {
        Command::new("explorer.exe")
            // Explorer only accepts quotes around the path itself, not around the whole argument.
            .raw_arg(format!("/select,\"{}\"", path.to_string_lossy()))
            .creation_flags(CREATE_NO_WINDOW)
            .spawn()
            .map_err(|e| format!("Failed to open file location in Explorer: {}", e))?;
    }
    #[cfg(target_os = "macos")]
    {
        Command::new("open")
            .arg("-R")
            .arg(&path)
            .spawn()
            .map_err(|e| format!("Failed to reveal file in Finder: {}", e))?;
    }
    #[cfg(all(not(windows), not(target_os = "macos")))]
    {
        let dir = path.parent().unwrap_or(&path);
        Command::new("xdg-open")
            .arg(dir)
            .spawn()
            .map_err(|e| format!("Failed to open folder: {}", e))?;
    }
    Ok(())
}

#[tauri::command]
pub async fn open_output_folder(path: String) -> Result<(), String> {
    let p = PathBuf::from(&path);
    if !p.exists() {
        std::fs::create_dir_all(&p)
            .map_err(|e| format!("Directory '{}' does not exist: {}", path, e))?;
    }
    #[cfg(windows)]
    {
        Command::new("explorer.exe")
            .arg(p.to_string_lossy().to_string())
            .creation_flags(CREATE_NO_WINDOW)
            .spawn()
            .map_err(|e| format!("Failed to open folder in Explorer: {}", e))?;
    }
    #[cfg(target_os = "macos")]
    {
        Command::new("open")
            .arg(&p)
            .spawn()
            .map_err(|e| format!("Failed to open folder in Finder: {}", e))?;
    }
    #[cfg(all(not(windows), not(target_os = "macos")))]
    {
        Command::new("xdg-open")
            .arg(&p)
            .spawn()
            .map_err(|e| format!("Failed to open folder: {}", e))?;
    }
    Ok(())
}

#[tauri::command]
pub async fn pick_output_folder(current_dir: Option<String>) -> Result<Option<String>, String> {
    #[cfg(windows)]
    {
        let ps_script = "Add-Type -AssemblyName System.Windows.Forms; \
             $dlg = New-Object System.Windows.Forms.FolderBrowserDialog; \
             $dlg.Description = 'Select Recora Output Folder'; \
             $dlg.ShowNewFolderButton = $true; \
             if ($env:RECORA_INITIAL_DIR -and (Test-Path -LiteralPath $env:RECORA_INITIAL_DIR)) { $dlg.SelectedPath = $env:RECORA_INITIAL_DIR }; \
             if ($dlg.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) { Write-Output $dlg.SelectedPath }";
        let out = run_powershell(
            ps_script,
            &[("RECORA_INITIAL_DIR", &current_dir.unwrap_or_default())],
        )
        .map_err(|e| format!("Failed to open folder dialog: {}", e))?;

        let selected = String::from_utf8_lossy(&out.stdout).trim().to_string();
        if selected.is_empty() {
            Ok(None)
        } else {
            Ok(Some(selected))
        }
    }
    #[cfg(target_os = "macos")]
    {
        let _ = current_dir;
        let out = Command::new("osascript")
            .args([
                "-e",
                "POSIX path of (choose folder with prompt \"Select Recora Output Folder\")",
            ])
            .output()
            .map_err(|e| format!("Failed to open macOS folder dialog: {}", e))?;
        let selected = String::from_utf8_lossy(&out.stdout).trim().to_string();
        if selected.is_empty() || !out.status.success() {
            Ok(None)
        } else {
            Ok(Some(selected))
        }
    }
    #[cfg(all(not(windows), not(target_os = "macos")))]
    {
        let _ = current_dir;
        let out = Command::new("zenity")
            .args([
                "--file-selection",
                "--directory",
                "--title=Select Recora Output Folder",
            ])
            .output()
            .map_err(|e| format!("Failed to open folder dialog: {}", e))?;
        let selected = String::from_utf8_lossy(&out.stdout).trim().to_string();
        if selected.is_empty() || !out.status.success() {
            Ok(None)
        } else {
            Ok(Some(selected))
        }
    }
}

#[tauri::command]
pub async fn save_settings(
    state: State<'_, AppState>,
    settings: AppSettings,
) -> Result<AppSettings, String> {
    state.storage.save_settings(&settings)?;
    let saved = state.storage.load_settings();
    *state.cached_shortcuts.lock() = saved.shortcuts.clone();
    Ok(saved)
}

#[tauri::command]
pub async fn clean_temp_files(state: State<'_, AppState>) -> Result<u64, String> {
    if state.coordinator.is_active() || state.export_running.load(Ordering::Relaxed) {
        return Err(
            "Cannot clean temporary files while a recording or export is active.".to_string(),
        );
    }
    state.storage.clean_temp_files()
}

#[tauri::command]
pub async fn check_recoverable_recordings(
    state: State<'_, AppState>,
) -> Result<Vec<String>, String> {
    // The temp files of a running session look exactly like those of a crashed one.
    if state.coordinator.is_active() {
        return Ok(Vec::new());
    }
    let dir = crate::storage::temp_work_dir();
    let mut ids = Vec::new();
    if let Ok(entries) = std::fs::read_dir(&dir) {
        for entry in entries.flatten() {
            let path = entry.path();
            if let Some(name) = path.file_name().and_then(|n| n.to_str()) {
                if let Some(rest) = name.strip_prefix("rec_") {
                    if let Some(id) = rest.strip_suffix("_video.mp4") {
                        if let Ok(meta) = std::fs::metadata(&path) {
                            if meta.is_file() && meta.len() > 64 * 1024 {
                                ids.push(id.to_string());
                            }
                        }
                    }
                }
            }
        }
    }
    Ok(ids)
}

/// Session ids become file names, so accept nothing but the UUIDs Recora generates.
fn validate_session_id(session_id: &str) -> Result<(), String> {
    uuid::Uuid::parse_str(session_id)
        .map(|_| ())
        .map_err(|_| "Invalid recovery session.".to_string())
}

#[tauri::command]
pub async fn recover_recording(
    state: State<'_, AppState>,
    session_id: String,
) -> Result<RecordingItem, String> {
    if state.coordinator.is_active() {
        return Err("Stop the active recording before recovering an old session.".to_string());
    }
    validate_session_id(&session_id)?;
    let dir = crate::storage::temp_work_dir();
    let vid_path = dir.join(format!("rec_{}_video.mp4", session_id));
    if !vid_path.is_file() {
        return Err("Recoverable video file was not found.".to_string());
    }
    let sys_path = dir.join(format!("rec_{}_sys.wav", session_id));
    let mic_path = dir.join(format!("rec_{}_mic.wav", session_id));
    let mixed_path = dir.join(format!("rec_{}_audio.wav", session_id));

    let mut tracks: Vec<(PathBuf, String)> = Vec::new();
    let has_sys = sys_path.is_file();
    let has_mic = mic_path.is_file();
    let has_separate = has_sys && has_mic;
    if has_separate {
        tracks.push((sys_path.clone(), "System Audio".to_string()));
        tracks.push((mic_path.clone(), "Microphone".to_string()));
    } else if mixed_path.is_file() {
        tracks.push((mixed_path.clone(), "Audio".to_string()));
    }

    for (path, _) in &tracks {
        let _ = crate::audio::repair_wav_header(path);
    }

    let settings = state.storage.load_settings();
    let out_dir = PathBuf::from(&settings.output_directory);
    std::fs::create_dir_all(&out_dir)
        .map_err(|e| format!("Cannot access output folder: {}", e))?;
    let stamp = chrono::Local::now().format("%Y-%m-%d_%H-%M-%S");
    let filename = format!("Recora_Recovered_{}.mp4", stamp);
    let out_path = out_dir.join(&filename);

    let size = crate::encoding::finalize_recording_mux_tracks(
        &vid_path,
        &tracks,
        &out_path,
        settings.audio_bitrate_kbps,
    )?;
    let media = probe_media(&out_path)?;

    let _ = std::fs::remove_file(&vid_path);
    let _ = std::fs::remove_file(&sys_path);
    let _ = std::fs::remove_file(&mic_path);
    let _ = std::fs::remove_file(&mixed_path);

    let item = RecordingItem {
        id: uuid::Uuid::new_v4().to_string(),
        filename,
        file_path: out_path.to_string_lossy().to_string(),
        thumbnail_data_url: None,
        created_at: chrono::Utc::now(),
        duration_seconds: (media.duration * 10.0).round() / 10.0,
        width: media.width,
        height: media.height,
        fps: media.fps.round() as u32,
        file_size_bytes: size,
        codec: "H.264".to_string(),
        encoder_used: "Recovered".to_string(),
        container: "MP4".to_string(),
        audio_mode: if has_separate {
            "System + Mic (Separate Tracks)".to_string()
        } else if !tracks.is_empty() {
            "Recovered Audio".to_string()
        } else {
            "No Audio".to_string()
        },
        has_system_audio: has_sys || !tracks.is_empty(),
        has_mic_audio: has_mic,
        has_separate_audio_tracks: has_separate,
        capture_mode: "Recovered".to_string(),
        source_name: "Crash Recovery".to_string(),
        is_lossless: false,
    };

    state.storage.add_recording(item.clone())?;
    Ok(item)
}

#[tauri::command]
pub async fn discard_recoverable_recording(
    state: State<'_, AppState>,
    session_id: String,
) -> Result<(), String> {
    validate_session_id(&session_id)?;
    if state.coordinator.is_active() {
        return Err("Stop the active recording first.".to_string());
    }
    let dir = crate::storage::temp_work_dir();
    for suffix in ["_video.mp4", "_sys.wav", "_mic.wav", "_audio.wav"] {
        let _ = std::fs::remove_file(dir.join(format!("rec_{}{}", session_id, suffix)));
    }
    Ok(())
}

#[tauri::command]
pub async fn start_export(
    app: AppHandle,
    state: State<'_, AppState>,
    request: ExportRequest,
) -> Result<String, String> {
    if state.export_running.swap(true, Ordering::SeqCst) {
        return Err("An export operation is already in progress.".to_string());
    }
    state.export_cancel_flag.store(false, Ordering::SeqCst);

    let cancel_flag = state.export_cancel_flag.clone();
    let running_flag = state.export_running.clone();
    let app_handle = app.clone();

    std::thread::spawn(move || {
        let app_prog = app_handle.clone();
        let res = run_export_job(request, cancel_flag, move |ev: ExportProgressEvent| {
            let _ = app_prog.emit("export-progress", &ev);
        });

        running_flag.store(false, Ordering::SeqCst);

        if let Err(err_msg) = res {
            let _ = app_handle.emit(
                "export-progress",
                ExportProgressEvent {
                    job_id: "error".to_string(),
                    status: if err_msg.contains("cancelled") {
                        "cancelled".to_string()
                    } else {
                        "error".to_string()
                    },
                    progress_percent: 0.0,
                    elapsed_seconds: 0.0,
                    output_path: None,
                    output_size_bytes: None,
                    message: err_msg,
                },
            );
        }
    });

    Ok("Export started".to_string())
}

#[tauri::command]
pub async fn cancel_export(state: State<'_, AppState>) -> Result<(), String> {
    state.export_cancel_flag.store(true, Ordering::SeqCst);
    Ok(())
}

#[tauri::command]
pub async fn open_region_selector_overlay(
    app: AppHandle,
    _monitor_handle: Option<isize>,
) -> Result<(), String> {
    // Emit event to open the instant in-app interactive region selector modal
    // (which captures the clean desktop behind Recora using WDA_EXCLUDEFROMCAPTURE,
    // avoiding any multi-WebView2 window creation freeze!)
    let _ = app.emit("open-inapp-region-selector", true);
    Ok(())
}

#[tauri::command]
pub async fn confirm_region_selection(
    app: AppHandle,
    state: State<'_, AppState>,
    region: RegionRect,
) -> Result<RegionRect, String> {
    let clean = RegionRect {
        x: region.x,
        y: region.y,
        width: (region.width & !1).max(32),
        height: (region.height & !1).max(32),
        monitor_id: region.monitor_id,
    };
    *state.selected_region.lock() = Some(clean);

    if let Some(overlay) = app.get_webview_window("region-selector") {
        let _ = overlay.close();
    }
    if let Some(main_win) = app.get_webview_window("main") {
        let _ = main_win.set_focus();
    }

    let _ = app.emit("region-selected", &clean);
    Ok(clean)
}

#[tauri::command]
pub async fn close_region_selector_overlay(app: AppHandle) -> Result<(), String> {
    if let Some(overlay) = app.get_webview_window("region-selector") {
        let _ = overlay.close();
    }
    let _ = app.emit("open-inapp-region-selector", false);
    if let Some(main_win) = app.get_webview_window("main") {
        let _ = main_win.set_focus();
    }
    Ok(())
}

pub fn spawn_indicator_window(app: &AppHandle, exclude_from_capture: bool) {
    if app.get_webview_window("recording-indicator").is_some() {
        return;
    }
    let url = tauri::WebviewUrl::App("index.html?window=recording-indicator".into());
    if let Ok(win) = tauri::WebviewWindowBuilder::new(app, "recording-indicator", url)
        .title("Recora Controls")
        .inner_size(340.0, 44.0)
        .resizable(false)
        .decorations(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .focused(false)
        .position(24.0, 24.0)
        .build()
    {
        #[cfg(windows)]
        if exclude_from_capture {
            if let Ok(hwnd) = win.hwnd() {
                let _ = set_window_excluded_from_capture(hwnd.0 as isize, true);
            }
        }
        #[cfg(not(windows))]
        let _ = exclude_from_capture;
    }
}

pub fn close_indicator_window(app: &AppHandle) {
    if let Some(win) = app.get_webview_window("recording-indicator") {
        let _ = win.close();
    }
}

#[tauri::command]
pub async fn toggle_webcam_overlay(app: AppHandle, open: bool) -> Result<bool, String> {
    if !open {
        if let Some(win) = app.get_webview_window("webcam-overlay") {
            let _ = win.close();
        }
        let _ = app.emit(
            "overlay-state-changed",
            serde_json::json!({ "kind": "webcam", "open": false }),
        );
        return Ok(false);
    }
    if app.get_webview_window("webcam-overlay").is_some() {
        return Ok(true);
    }
    let url = tauri::WebviewUrl::App("index.html?window=webcam-overlay".into());
    tauri::WebviewWindowBuilder::new(&app, "webcam-overlay", url)
        .title("Recora Webcam")
        .inner_size(220.0, 220.0)
        .resizable(true)
        .decorations(false)
        .transparent(true)
        .always_on_top(true)
        .skip_taskbar(true)
        .position(40.0, 500.0)
        .build()
        .map_err(|e| format!("Failed to open webcam overlay: {}", e))?;
    Ok(true)
}

#[tauri::command]
pub async fn toggle_draw_overlay(app: AppHandle, open: bool) -> Result<bool, String> {
    if !open {
        if let Some(win) = app.get_webview_window("screen-draw") {
            let _ = win.close();
        }
        let _ = app.emit(
            "overlay-state-changed",
            serde_json::json!({ "kind": "draw", "open": false }),
        );
        return Ok(false);
    }
    if app.get_webview_window("screen-draw").is_some() {
        return Ok(true);
    }
    let url = tauri::WebviewUrl::App("index.html?window=screen-draw".into());
    tauri::WebviewWindowBuilder::new(&app, "screen-draw", url)
        .title("Recora Draw")
        .fullscreen(true)
        .resizable(false)
        .decorations(false)
        .transparent(true)
        .always_on_top(true)
        .skip_taskbar(true)
        .build()
        .map_err(|e| format!("Failed to open drawing overlay: {}", e))?;
    Ok(true)
}

#[tauri::command]
pub async fn toggle_keystroke_overlay(app: AppHandle, open: bool) -> Result<bool, String> {
    if !open {
        if let Some(win) = app.get_webview_window("keystroke-overlay") {
            let _ = win.close();
        }
        let _ = app.emit(
            "overlay-state-changed",
            serde_json::json!({ "kind": "keys", "open": false }),
        );
        return Ok(false);
    }
    if app.get_webview_window("keystroke-overlay").is_some() {
        return Ok(true);
    }
    let url = tauri::WebviewUrl::App("index.html?window=keystroke-overlay".into());
    tauri::WebviewWindowBuilder::new(&app, "keystroke-overlay", url)
        .title("Recora Keystrokes")
        .inner_size(220.0, 48.0)
        .resizable(false)
        .decorations(false)
        .transparent(true)
        .always_on_top(true)
        .skip_taskbar(true)
        .focused(false)
        .position(480.0, 680.0)
        .build()
        .map_err(|e| format!("Failed to open keystroke overlay: {}", e))?;

    #[cfg(windows)]
    {
        let app_clone = app.clone();
        std::thread::spawn(move || {
            use std::collections::HashSet;
            use windows::Win32::UI::Input::KeyboardAndMouse::{
                GetAsyncKeyState, VK_BACK, VK_CONTROL, VK_ESCAPE, VK_LBUTTON, VK_MENU,
                VK_RBUTTON, VK_RETURN, VK_SHIFT, VK_SPACE, VK_TAB,
            };

            let mut prev_keys: HashSet<i32> = HashSet::new();
            let mut prev_lbtn = false;
            let mut prev_rbtn = false;

            while app_clone.get_webview_window("keystroke-overlay").is_some() {
                std::thread::sleep(std::time::Duration::from_millis(30));

                unsafe {
                    let lbtn = (GetAsyncKeyState(VK_LBUTTON.0 as i32) as u16 & 0x8000) != 0;
                    let rbtn = (GetAsyncKeyState(VK_RBUTTON.0 as i32) as u16 & 0x8000) != 0;
                    if lbtn && !prev_lbtn {
                        let _ = app_clone.emit(
                            "mouse-click-event",
                            serde_json::json!({ "button": "left" }),
                        );
                    }
                    if rbtn && !prev_rbtn {
                        let _ = app_clone.emit(
                            "mouse-click-event",
                            serde_json::json!({ "button": "right" }),
                        );
                    }
                    prev_lbtn = lbtn;
                    prev_rbtn = rbtn;

                    let ctrl = (GetAsyncKeyState(VK_CONTROL.0 as i32) as u16 & 0x8000) != 0;
                    let shift = (GetAsyncKeyState(VK_SHIFT.0 as i32) as u16 & 0x8000) != 0;
                    let alt = (GetAsyncKeyState(VK_MENU.0 as i32) as u16 & 0x8000) != 0;

                    let mut candidates: Vec<(i32, &'static str)> = vec![
                        (VK_RETURN.0 as i32, "Enter"),
                        (VK_SPACE.0 as i32, "Space"),
                        (VK_TAB.0 as i32, "Tab"),
                        (VK_BACK.0 as i32, "Backspace"),
                        (VK_ESCAPE.0 as i32, "Esc"),
                    ];
                    let alpha = [
                        (0x41, "A"), (0x42, "B"), (0x43, "C"), (0x44, "D"), (0x45, "E"),
                        (0x46, "F"), (0x47, "G"), (0x48, "H"), (0x49, "I"), (0x4A, "J"),
                        (0x4B, "K"), (0x4C, "L"), (0x4D, "M"), (0x4E, "N"), (0x4F, "O"),
                        (0x50, "P"), (0x51, "Q"), (0x52, "R"), (0x53, "S"), (0x54, "T"),
                        (0x55, "U"), (0x56, "V"), (0x57, "W"), (0x58, "X"), (0x59, "Y"),
                        (0x5A, "Z"), (0x70, "F1"), (0x71, "F2"), (0x72, "F3"), (0x73, "F4"),
                        (0x74, "F5"), (0x75, "F6"), (0x76, "F7"), (0x77, "F8"), (0x78, "F9"),
                        (0x79, "F10"), (0x7A, "F11"), (0x7B, "F12"),
                    ];
                    candidates.extend(alpha);

                    let mut current_keys: HashSet<i32> = HashSet::new();
                    for (vk, name) in candidates {
                        let down = (GetAsyncKeyState(vk) as u16 & 0x8000) != 0;
                        if down {
                            current_keys.insert(vk);
                            if !prev_keys.contains(&vk) {
                                let mut parts: Vec<&str> = Vec::new();
                                if ctrl {
                                    parts.push("Ctrl");
                                }
                                if alt {
                                    parts.push("Alt");
                                }
                                if shift {
                                    parts.push("Shift");
                                }
                                parts.push(name);
                                let _ = app_clone.emit("keystroke-event", parts.join(" + "));
                            }
                        }
                    }
                    prev_keys = current_keys;
                }
            }
        });
    }

    Ok(true)
}
