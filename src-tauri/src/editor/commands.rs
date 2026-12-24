//! What the editor window can ask for.

use super::media;
use super::model::{Media, Project};
use super::render::{render, render_still, Assets, RenderOptions, CANCELLED};
use crate::commands::AppState;
use crate::storage::{app_data_dir, sanitize_filename, unique_path, write_atomic, RecordingItem};
use base64::Engine;
use serde::Serialize;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Instant;
use tauri::{AppHandle, Emitter, Manager, State};

static CANCEL: AtomicBool = AtomicBool::new(false);
static RUNNING: AtomicBool = AtomicBool::new(false);

async fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    tokio::task::spawn_blocking(work).await.map_err(|e| format!("Task failed: {}", e))?
}

fn text(path: PathBuf) -> String {
    path.to_string_lossy().to_string()
}

#[derive(Serialize)]
pub struct Imported {
    media: Option<Media>,
    error: Option<String>,
}

#[tauri::command]
pub async fn editor_import(paths: Vec<String>) -> Result<Vec<Imported>, String> {
    blocking(move || {
        Ok(paths
            .iter()
            .map(|p| match media::probe(Path::new(p)) {
                Ok(m) => Imported { media: Some(m), error: None },
                Err(e) => Imported { media: None, error: Some(e) },
            })
            .collect())
    })
    .await
}

/// Opens the system's file dialog. `kind` is "media", "srt" or "lut".
#[tauri::command]
pub async fn editor_pick_files(kind: String) -> Result<Vec<String>, String> {
    blocking(move || pick_files(&kind)).await
}

#[cfg(windows)]
fn pick_files(kind: &str) -> Result<Vec<String>, String> {
    let (title, filter, many) = match kind {
        "srt" => ("Import subtitles", "Subtitles (*.srt)|*.srt", false),
        "lut" => ("Import LUT", "3D LUT (*.cube)|*.cube", false),
        _ => (
            "Import media",
            "Media files|*.mp4;*.mkv;*.mov;*.avi;*.webm;*.m4v;*.wmv;*.flv;*.ts;*.mts;*.m2ts;*.mpg;*.mpeg;*.3gp;*.gif;\
             *.mp3;*.wav;*.m4a;*.aac;*.ogg;*.opus;*.flac;*.wma;*.png;*.jpg;*.jpeg;*.webp;*.bmp;*.tif;*.tiff|All files|*.*",
            true,
        ),
    };
    let script = format!(
        "Add-Type -AssemblyName System.Windows.Forms; \
         $o = New-Object System.Windows.Forms.Form -Property @{{TopMost=$true}}; \
         $d = New-Object System.Windows.Forms.OpenFileDialog; \
         $d.Title = '{}'; $d.Filter = '{}'; $d.Multiselect = ${}; \
         if ($d.ShowDialog($o) -eq 'OK') {{ $d.FileNames | ForEach-Object {{ [Console]::WriteLine($_) }} }}",
        title, filter, many
    );
    let out = crate::commands::run_powershell(&script, &[])
        .map_err(|e| format!("The file dialog could not open: {}", e))?;
    Ok(String::from_utf8_lossy(&out.stdout)
        .lines()
        .map(|l| l.trim().trim_start_matches('\u{feff}').to_string())
        .filter(|l| !l.is_empty())
        .collect())
}

#[cfg(not(windows))]
fn pick_files(_kind: &str) -> Result<Vec<String>, String> {
    Err("The file dialog is only available on Windows. Drag files into the window instead.".to_string())
}

/// A file the webview can play: the picture when `stream` is empty, else that audio stream.
#[tauri::command]
pub async fn editor_preview_copy(path: String, stream: Option<usize>) -> Result<String, String> {
    blocking(move || {
        let path = Path::new(&path);
        match stream {
            Some(s) => media::preview_audio(path, s),
            None => media::preview_video(path),
        }
        .map(text)
    })
    .await
}

#[tauri::command]
pub async fn editor_waveform(path: String, stream: usize) -> Result<String, String> {
    blocking(move || {
        media::waveform(Path::new(&path), stream)
            .map(|p| base64::engine::general_purpose::STANDARD.encode(p))
    })
    .await
}

#[tauri::command]
pub async fn editor_filmstrip(path: String, duration: f64, count: usize) -> Result<String, String> {
    blocking(move || media::filmstrip(Path::new(&path), duration, count).map(text)).await
}

#[tauri::command]
pub async fn editor_silences(
    path: String,
    stream: usize,
    from: f64,
    length: f64,
    threshold_db: f64,
    min_seconds: f64,
) -> Result<Vec<(f64, f64)>, String> {
    blocking(move || media::silences(Path::new(&path), stream, from, length, threshold_db, min_seconds)).await
}

#[tauri::command]
pub async fn editor_loudness(path: String, stream: usize, from: f64, length: f64) -> Result<f64, String> {
    blocking(move || media::loudness(Path::new(&path), stream, from, length)).await
}

/// Speech to text with the local Whisper installation; returns SRT.
#[tauri::command]
pub async fn editor_transcribe(path: String, stream: usize) -> Result<String, String> {
    blocking(move || {
        let srt = crate::storage::temp_work_dir().join(format!("captions_{}.srt", uuid::Uuid::new_v4()));
        let result = crate::encoding::generate_subtitles_srt(Path::new(&path), stream, &srt)
            .and_then(|_| fs::read_to_string(&srt).map_err(|e| e.to_string()));
        let _ = fs::remove_file(&srt);
        result
    })
    .await
}

#[tauri::command]
pub async fn editor_read_text(path: String) -> Result<String, String> {
    let ext = Path::new(&path).extension().and_then(|e| e.to_str()).unwrap_or("").to_lowercase();
    if ext != "srt" && ext != "cube" {
        return Err("Only .srt and .cube files can be read.".to_string());
    }
    let bytes = fs::read(&path).map_err(|e| format!("'{}' could not be read: {}", path, e))?;
    // Windows tools often save subtitles as UTF-16.
    let utf16 = |swap: bool| {
        let units = bytes[2..].chunks_exact(2).map(|c| {
            if swap { u16::from_be_bytes([c[0], c[1]]) } else { u16::from_le_bytes([c[0], c[1]]) }
        });
        String::from_utf16_lossy(&units.collect::<Vec<_>>())
    };
    Ok(match bytes.as_slice() {
        [0xFF, 0xFE, ..] => utf16(false),
        [0xFE, 0xFF, ..] => utf16(true),
        _ => String::from_utf8_lossy(&bytes).trim_start_matches('\u{feff}').to_string(),
    })
}

/// Saves subtitles into the output folder.
#[tauri::command]
pub async fn editor_save_srt(state: State<'_, AppState>, name: String, content: String) -> Result<String, String> {
    let folder = PathBuf::from(state.storage.load_settings().output_directory);
    fs::create_dir_all(&folder).map_err(|e| format!("Cannot access output folder: {}", e))?;
    let path = unique_path(&folder.join(format!("{}.srt", sanitize_filename(&name)?)));
    fs::write(&path, content).map_err(|e| e.to_string())?;
    Ok(text(path))
}

/// Stores a text picture (png) or colour table (lut) that the renderer will read.
#[tauri::command]
pub async fn editor_save_asset(data: String, ext: String) -> Result<String, String> {
    if ext != "png" && ext != "lut" {
        return Err("Unknown asset type.".to_string());
    }
    blocking(move || {
        let bytes = base64::engine::general_purpose::STANDARD.decode(data).map_err(|e| e.to_string())?;
        let path = crate::storage::temp_work_dir().join(format!("asset_{}.{}", uuid::Uuid::new_v4(), ext));
        fs::write(&path, bytes).map_err(|e| format!("Could not prepare the export: {}", e))?;
        Ok(text(path))
    })
    .await
}

fn remove_assets(assets: &Assets) {
    let temp = crate::storage::temp_work_dir();
    for path in assets.values().flat_map(|a| [&a.raster_path, &a.lut_path]).flatten() {
        let path = Path::new(path);
        if path.parent() == Some(temp.as_path()) {
            let _ = fs::remove_file(path);
        }
    }
}

fn projects_dir() -> PathBuf {
    let dir = app_data_dir().join("projects");
    let _ = fs::create_dir_all(&dir);
    dir
}

fn project_path(id: &str) -> Result<PathBuf, String> {
    uuid::Uuid::parse_str(id).map_err(|_| "Invalid project id.".to_string())?;
    Ok(projects_dir().join(format!("{}.json", id)))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectSummary {
    id: String,
    name: String,
    modified: u64,
    duration: f64,
    width: u32,
    height: u32,
    clips: usize,
}

#[tauri::command]
pub async fn editor_list_projects() -> Result<Vec<ProjectSummary>, String> {
    blocking(|| {
        media::prune_cache();
        let mut list = Vec::new();
        for entry in fs::read_dir(projects_dir()).into_iter().flatten().flatten() {
            let path = entry.path();
            if path.extension().and_then(|e| e.to_str()) != Some("json") {
                continue;
            }
            let Some(p) = fs::read_to_string(&path).ok().and_then(|s| serde_json::from_str::<Project>(&s).ok()) else {
                continue;
            };
            let modified = entry
                .metadata()
                .and_then(|m| m.modified())
                .ok()
                .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                .map(|d| d.as_millis() as u64)
                .unwrap_or(0);
            list.push(ProjectSummary {
                duration: p.duration(),
                id: p.id,
                name: p.name,
                modified,
                width: p.width,
                height: p.height,
                clips: p.items.len(),
            });
        }
        list.sort_by(|a, b| b.modified.cmp(&a.modified));
        Ok(list)
    })
    .await
}

/// The frontend owns the format, so the project is stored exactly as it was sent.
#[tauri::command]
pub async fn editor_save_project(id: String, project: serde_json::Value) -> Result<(), String> {
    let path = project_path(&id)?;
    let content = serde_json::to_string(&project).map_err(|e| e.to_string())?;
    blocking(move || write_atomic(&path, &content).map_err(|e| format!("Could not save the project: {}", e))).await
}

/// Returns the project and the ids of files that are no longer where they were.
#[tauri::command]
pub async fn editor_load_project(id: String) -> Result<(serde_json::Value, Vec<String>), String> {
    let content = fs::read_to_string(project_path(&id)?).map_err(|e| format!("Could not open the project: {}", e))?;
    let value: serde_json::Value = serde_json::from_str(&content).map_err(|e| format!("The project is damaged: {}", e))?;
    let parsed: Project = serde_json::from_value(value.clone()).map_err(|e| format!("The project is damaged: {}", e))?;
    let missing = parsed.media.iter().filter(|m| !Path::new(&m.path).is_file()).map(|m| m.id.clone()).collect();
    Ok((value, missing))
}

#[tauri::command]
pub async fn editor_delete_project(id: String) -> Result<(), String> {
    fs::remove_file(project_path(&id)?).map_err(|e| format!("Could not delete the project: {}", e))
}

/// Saves the picture at `time` as PNG in the output folder.
#[tauri::command]
pub async fn editor_save_frame(
    state: State<'_, AppState>,
    project: Project,
    assets: Assets,
    time: f64,
) -> Result<String, String> {
    let folder = PathBuf::from(state.storage.load_settings().output_directory);
    blocking(move || {
        fs::create_dir_all(&folder).map_err(|e| format!("Cannot access output folder: {}", e))?;
        let name = sanitize_filename(&project.name).unwrap_or_else(|_| "Frame".into());
        let path = unique_path(&folder.join(format!("{} frame.png", name)));
        let result = render_still(&project, &assets, time, &path);
        remove_assets(&assets);
        result.map(|_| text(path))
    })
    .await
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct Progress {
    status: &'static str,
    fraction: f64,
    elapsed: f64,
    message: String,
    recording: Option<RecordingItem>,
}

/// Starts an export; the result arrives through "editor-export" events.
#[tauri::command]
pub async fn editor_export(
    app: AppHandle,
    state: State<'_, AppState>,
    project: Project,
    assets: Assets,
    options: RenderOptions,
    name: String,
) -> Result<(), String> {
    let ext = match options.format.as_str() {
        f @ ("mp4" | "mkv" | "gif" | "mp3" | "wav") => f.to_string(),
        other => return Err(format!("Unknown export format '{}'.", other)),
    };
    let name = sanitize_filename(&name)?;
    let folder = PathBuf::from(state.storage.load_settings().output_directory);
    fs::create_dir_all(&folder).map_err(|e| format!("Cannot access output folder: {}", e))?;
    if RUNNING.swap(true, Ordering::SeqCst) {
        return Err("An export is already running.".to_string());
    }
    CANCEL.store(false, Ordering::SeqCst);
    let output = unique_path(&folder.join(format!("{}.{}", name, ext)));
    std::thread::spawn(move || {
        let started = Instant::now();
        let send = |status, fraction, message: String, recording| {
            let elapsed = started.elapsed().as_secs_f64();
            let _ = app.emit("editor-export", Progress { status, fraction, elapsed, message, recording });
        };
        // A panic must not leave the export marked as running forever.
        let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            render(&project, &assets, &options, &output, &CANCEL, |p, message| {
                send("running", p, message.to_string(), None)
            })
        }))
        .unwrap_or_else(|_| Err("The export stopped because of an internal error.".to_string()));
        remove_assets(&assets);
        RUNNING.store(false, Ordering::SeqCst);
        match result {
            Ok(()) => {
                let recording = library_entry(&output, &options);
                if let Some(item) = &recording {
                    let _ = app.state::<AppState>().storage.add_recording(item.clone());
                }
                send("completed", 1.0, text(output), recording);
            }
            Err(e) if e == CANCELLED => send("cancelled", 0.0, e, None),
            Err(e) => send("error", 0.0, e, None),
        }
    });
    Ok(())
}

/// Only videos belong in the recordings library.
fn library_entry(output: &Path, options: &RenderOptions) -> Option<RecordingItem> {
    if !matches!(options.format.as_str(), "mp4" | "mkv") {
        return None;
    }
    let info = crate::encoding::probe_media(output).ok()?;
    Some(RecordingItem {
        id: uuid::Uuid::new_v4().to_string(),
        filename: output.file_name()?.to_string_lossy().to_string(),
        file_path: output.to_string_lossy().to_string(),
        thumbnail_data_url: thumbnail(output, info.duration),
        created_at: chrono::Utc::now(),
        duration_seconds: info.duration,
        width: info.width,
        height: info.height,
        fps: info.fps.round() as u32,
        file_size_bytes: fs::metadata(output).map(|m| m.len()).unwrap_or(0),
        codec: if options.codec == "h265" { "H.265" } else { "H.264" }.to_string(),
        encoder_used: "Recora Editor".to_string(),
        container: options.format.to_uppercase(),
        audio_mode: if info.audio_streams > 0 { "Mixed Audio" } else { "No Audio" }.to_string(),
        has_system_audio: info.audio_streams > 0,
        has_mic_audio: false,
        has_separate_audio_tracks: false,
        capture_mode: "Edited".to_string(),
        source_name: "Video Editor".to_string(),
        is_lossless: false,
    })
}

fn thumbnail(video: &Path, duration: f64) -> Option<String> {
    let mut cmd = super::command(&super::ffmpeg_path().ok()?);
    cmd.args(["-loglevel", "error", "-ss", &format!("{:.3}", (duration * 0.1).min(3.0)), "-i"])
        .arg(video)
        .args(["-frames:v", "1", "-vf", "scale=320:-2", "-f", "image2pipe", "-c:v", "mjpeg", "pipe:1"]);
    let jpeg = super::run(cmd).ok().filter(|b| !b.is_empty())?;
    Some(format!("data:image/jpeg;base64,{}", base64::engine::general_purpose::STANDARD.encode(jpeg)))
}

#[tauri::command]
pub async fn editor_cancel_export() -> Result<(), String> {
    CANCEL.store(true, Ordering::SeqCst);
    Ok(())
}
