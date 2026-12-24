use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum RecordingMode {
    Display,
    Window,
    Region,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum AudioMode {
    SystemAndMic,
    SystemOnly,
    MicOnly,
    None,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum VideoCodec {
    H264,
    H265,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum QualityPreset {
    Lossless,
    High,
    Balanced,
    Compact,
}

fn default_ptt_key() -> String {
    "F11".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ShortcutSettings {
    pub start_stop: String,
    pub pause_resume: String,
    pub cancel_region: String,
    #[serde(default)]
    pub push_to_talk_enabled: bool,
    #[serde(default = "default_ptt_key")]
    pub push_to_talk_key: String,
}

impl Default for ShortcutSettings {
    fn default() -> Self {
        Self {
            start_stop: "F9".to_string(),
            pause_resume: "F10".to_string(),
            cancel_region: "Escape".to_string(),
            push_to_talk_enabled: false,
            push_to_talk_key: default_ptt_key(),
        }
    }
}

fn default_true() -> bool {
    true
}

fn default_filename_pattern() -> String {
    "Recora_{date}_{time}".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AppSettings {
    pub output_directory: String,
    #[serde(default = "default_filename_pattern")]
    pub filename_pattern: String,
    pub default_recording_mode: RecordingMode,
    pub default_fps: u32,
    pub default_resolution: String, // "source", "2160p", "1440p", "1080p", "720p"
    pub default_audio_mode: AudioMode,
    #[serde(default = "default_true")]
    pub separate_audio_tracks: bool,
    #[serde(default)]
    pub mic_noise_suppression: bool,
    #[serde(default)]
    pub normalize_audio: bool,
    #[serde(default)]
    pub countdown_seconds: u32,
    #[serde(default)]
    pub auto_stop_minutes: u32,
    pub preferred_mic_device_id: Option<String>,
    pub preferred_system_device_id: Option<String>,
    pub mic_volume: f32,
    pub system_volume: f32,
    pub audio_bitrate_kbps: u32,
    pub default_codec: VideoCodec,
    pub prefer_hardware_encoder: bool,
    pub default_quality_preset: QualityPreset,
    pub default_export_preset: String, // "original", "balanced", "smaller", "high"
    pub show_recording_indicator: bool,
    pub capture_cursor: bool,
    pub exclude_indicator_from_capture: bool,
    pub auto_clean_temp_files: bool,
    pub minimize_on_record: bool,
    pub language: String,
    pub shortcuts: ShortcutSettings,
}

impl Default for AppSettings {
    fn default() -> Self {
        let default_dir = default_recordings_dir();
        Self {
            output_directory: default_dir.to_string_lossy().to_string(),
            filename_pattern: default_filename_pattern(),
            default_recording_mode: RecordingMode::Display,
            default_fps: 30,
            default_resolution: "source".to_string(),
            default_audio_mode: AudioMode::SystemAndMic,
            separate_audio_tracks: true,
            mic_noise_suppression: false,
            normalize_audio: false,
            countdown_seconds: 0,
            auto_stop_minutes: 0,
            preferred_mic_device_id: None,
            preferred_system_device_id: None,
            mic_volume: 1.0,
            system_volume: 1.0,
            audio_bitrate_kbps: 192,
            default_codec: VideoCodec::H264,
            prefer_hardware_encoder: true,
            default_quality_preset: QualityPreset::High,
            default_export_preset: "balanced".to_string(),
            show_recording_indicator: true,
            capture_cursor: true,
            exclude_indicator_from_capture: true,
            auto_clean_temp_files: true,
            minimize_on_record: false,
            language: "en".to_string(),
            shortcuts: ShortcutSettings::default(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RecordingItem {
    pub id: String,
    pub filename: String,
    pub file_path: String,
    pub thumbnail_data_url: Option<String>,
    pub created_at: DateTime<Utc>,
    pub duration_seconds: f64,
    pub width: u32,
    pub height: u32,
    pub fps: u32,
    pub file_size_bytes: u64,
    pub codec: String,
    pub encoder_used: String,
    pub container: String,
    pub audio_mode: String,
    pub has_system_audio: bool,
    pub has_mic_audio: bool,
    #[serde(default)]
    pub has_separate_audio_tracks: bool,
    pub capture_mode: String,
    pub source_name: String,
    pub is_lossless: bool,
}

pub fn app_data_dir() -> PathBuf {
    #[cfg(windows)]
    let base = std::env::var("LOCALAPPDATA")
        .map(PathBuf::from)
        .unwrap_or_else(|_| std::env::temp_dir());
    #[cfg(target_os = "macos")]
    let base = std::env::var("HOME")
        .map(|h| PathBuf::from(h).join("Library").join("Application Support"))
        .unwrap_or_else(|_| std::env::temp_dir());
    #[cfg(all(not(windows), not(target_os = "macos")))]
    let base = std::env::var("XDG_DATA_HOME")
        .map(PathBuf::from)
        .or_else(|_| std::env::var("HOME").map(|h| PathBuf::from(h).join(".local").join("share")))
        .unwrap_or_else(|_| std::env::temp_dir());
    let dir = base.join("Recora");
    let _ = fs::create_dir_all(&dir);
    dir
}

pub fn default_recordings_dir() -> PathBuf {
    #[cfg(windows)]
    let videos_dir = std::env::var("USERPROFILE")
        .map(|h| PathBuf::from(h).join("Videos").join("Recora"))
        .unwrap_or_else(|_| std::env::temp_dir().join("Recora"));
    #[cfg(target_os = "macos")]
    let videos_dir = std::env::var("HOME")
        .map(|h| PathBuf::from(h).join("Movies").join("Recora"))
        .unwrap_or_else(|_| std::env::temp_dir().join("Recora"));
    #[cfg(all(not(windows), not(target_os = "macos")))]
    let videos_dir = std::env::var("HOME")
        .map(|h| PathBuf::from(h).join("Videos").join("Recora"))
        .unwrap_or_else(|_| std::env::temp_dir().join("Recora"));
    if fs::create_dir_all(&videos_dir).is_ok() {
        videos_dir
    } else {
        let fallback = app_data_dir().join("Recordings");
        let _ = fs::create_dir_all(&fallback);
        fallback
    }
}

pub fn temp_work_dir() -> PathBuf {
    let dir = app_data_dir().join("temp");
    let _ = fs::create_dir_all(&dir);
    dir
}

pub struct StorageManager {
    settings_path: PathBuf,
    recordings_path: PathBuf,
}

impl StorageManager {
    pub fn new() -> Self {
        let base = app_data_dir();
        let settings_path = base.join("settings.json");
        let recordings_path = base.join("recordings.json");
        Self {
            settings_path,
            recordings_path,
        }
    }

    pub fn load_settings(&self) -> AppSettings {
        if let Ok(content) = fs::read_to_string(&self.settings_path) {
            if let Ok(mut settings) = serde_json::from_str::<AppSettings>(&content) {
                if settings.output_directory.trim().is_empty() {
                    settings.output_directory =
                        default_recordings_dir().to_string_lossy().to_string();
                }
                let _ = fs::create_dir_all(&settings.output_directory);
                return settings;
            }
        }
        let default = AppSettings::default();
        let _ = self.save_settings(&default);
        default
    }

    pub fn save_settings(&self, settings: &AppSettings) -> Result<(), String> {
        let out_path = Path::new(&settings.output_directory);
        fs::create_dir_all(out_path).map_err(|e| {
            format!(
                "Cannot create or access output directory '{}': {}",
                settings.output_directory, e
            )
        })?;

        // Test write permissions on output directory
        let probe_file = out_path.join(".recora_write_test");
        fs::write(&probe_file, b"ok").map_err(|e| {
            format!(
                "Output directory '{}' is not writable: {}",
                settings.output_directory, e
            )
        })?;
        let _ = fs::remove_file(&probe_file);

        let json = serde_json::to_string_pretty(settings)
            .map_err(|e| format!("Failed to serialize settings: {}", e))?;
        fs::write(&self.settings_path, json)
            .map_err(|e| format!("Failed to write settings file: {}", e))?;
        Ok(())
    }

    pub fn load_recordings(&self) -> Vec<RecordingItem> {
        let mut items: Vec<RecordingItem> = if let Ok(content) = fs::read_to_string(&self.recordings_path) {
            serde_json::from_str(&content).unwrap_or_default()
        } else {
            Vec::new()
        };

        // Filter out recordings whose files no longer exist on disk, and refresh file size
        items.retain_mut(|item| {
            let p = Path::new(&item.file_path);
            if let Ok(meta) = fs::metadata(p) {
                if meta.is_file() && meta.len() > 0 {
                    item.file_size_bytes = meta.len();
                    if let Some(name) = p.file_name().and_then(|n| n.to_str()) {
                        item.filename = name.to_string();
                    }
                    return true;
                }
            }
            false
        });

        items.sort_by(|a, b| b.created_at.cmp(&a.created_at));
        items
    }

    pub fn save_recordings(&self, items: &[RecordingItem]) -> Result<(), String> {
        let json = serde_json::to_string_pretty(items)
            .map_err(|e| format!("Failed to serialize recordings metadata: {}", e))?;
        fs::write(&self.recordings_path, json)
            .map_err(|e| format!("Failed to save recordings metadata: {}", e))?;
        Ok(())
    }

    pub fn add_recording(&self, item: RecordingItem) -> Result<Vec<RecordingItem>, String> {
        let mut items = self.load_recordings();
        items.retain(|r| r.id != item.id && r.file_path != item.file_path);
        items.insert(0, item);
        self.save_recordings(&items)?;
        Ok(items)
    }

    pub fn rename_recording(&self, id: &str, new_name: &str) -> Result<RecordingItem, String> {
        let sanitized = sanitize_filename(new_name)?;
        let mut items = self.load_recordings();
        let idx = items
            .iter()
            .position(|r| r.id == id)
            .ok_or_else(|| "Recording not found in library.".to_string())?;

        let old_path = PathBuf::from(&items[idx].file_path);
        if !old_path.exists() {
            return Err("The recording file no longer exists on disk.".to_string());
        }

        let ext = old_path
            .extension()
            .and_then(|e| e.to_str())
            .unwrap_or("mp4");

        let final_filename = if sanitized.to_lowercase().ends_with(&format!(".{}", ext.to_lowercase())) {
            sanitized
        } else {
            format!("{}.{}", sanitized, ext)
        };

        let parent = old_path
            .parent()
            .ok_or_else(|| "Invalid parent directory.".to_string())?;
        let new_path = parent.join(&final_filename);

        if new_path != old_path && new_path.exists() {
            return Err(format!(
                "A file named '{}' already exists in the output directory.",
                final_filename
            ));
        }

        if new_path != old_path {
            fs::rename(&old_path, &new_path)
                .map_err(|e| format!("Failed to rename file on disk: {}", e))?;
        }

        items[idx].filename = final_filename;
        items[idx].file_path = new_path.to_string_lossy().to_string();
        let updated = items[idx].clone();
        self.save_recordings(&items)?;
        Ok(updated)
    }

    pub fn delete_recording(&self, id: &str) -> Result<(), String> {
        let mut items = self.load_recordings();
        let idx = items
            .iter()
            .position(|r| r.id == id)
            .ok_or_else(|| "Recording not found.".to_string())?;

        let path = PathBuf::from(&items[idx].file_path);
        if path.exists() {
            fs::remove_file(&path)
                .map_err(|e| format!("Failed to delete file '{}': {}", path.display(), e))?;
        }
        items.remove(idx);
        self.save_recordings(&items)?;
        Ok(())
    }

    pub fn clean_temp_files(&self) -> Result<u64, String> {
        let dir = temp_work_dir();
        let mut freed = 0u64;
        if let Ok(entries) = fs::read_dir(&dir) {
            for entry in entries.flatten() {
                if let Ok(meta) = entry.metadata() {
                    if meta.is_file() {
                        let len = meta.len();
                        if fs::remove_file(entry.path()).is_ok() {
                            freed += len;
                        }
                    }
                }
            }
        }
        Ok(freed)
    }
}

pub fn sanitize_filename(name: &str) -> Result<String, String> {
    let trimmed = name.trim();
    if trimmed.is_empty() {
        return Err("Filename cannot be empty.".to_string());
    }
    let invalid_chars = ['<', '>', ':', '"', '/', '\\', '|', '?', '*'];
    if trimmed.chars().any(|c| invalid_chars.contains(&c) || c.is_control()) {
        return Err("Filename contains invalid Windows path characters.".to_string());
    }
    if trimmed == "." || trimmed == ".." {
        return Err("Invalid filename.".to_string());
    }
    Ok(trimmed.to_string())
}

pub fn get_available_disk_space(path: &Path) -> u64 {
    #[cfg(windows)]
    {
        use std::os::windows::ffi::OsStrExt;
        use windows::core::PCWSTR;
        use windows::Win32::Storage::FileSystem::GetDiskFreeSpaceExW;

        let check_path = if path.exists() {
            path.to_path_buf()
        } else if let Some(parent) = path.parent() {
            if parent.exists() {
                parent.to_path_buf()
            } else {
                std::env::current_dir().unwrap_or_else(|_| PathBuf::from("C:\\"))
            }
        } else {
            PathBuf::from("C:\\")
        };

        let wide: Vec<u16> = check_path
            .as_os_str()
            .encode_wide()
            .chain(std::iter::once(0))
            .collect();
        let mut free_bytes_available = 0u64;
        unsafe {
            if GetDiskFreeSpaceExW(
                PCWSTR(wide.as_ptr()),
                Some(&mut free_bytes_available),
                None,
                None,
            )
            .is_ok()
            {
                return free_bytes_available;
            }
        }
    }
    u64::MAX
}
