export type RecordingMode = "display" | "window" | "region";
export type AudioMode = "system_and_mic" | "system_only" | "mic_only" | "none";
export type VideoCodec = "h264" | "h265";
export type QualityPreset = "lossless" | "high" | "balanced" | "compact";

export interface MonitorInfo {
  id: string;
  handle: number;
  name: string;
  device_name: string;
  x: number;
  y: number;
  width: number;
  height: number;
  refresh_rate: number;
  scale_factor: number;
  is_primary: boolean;
}

export interface CapturableWindow {
  hwnd: number;
  title: string;
  process_name: string;
  process_id: number;
  x: number;
  y: number;
  width: number;
  height: number;
  is_minimized: boolean;
  is_protected: boolean;
  status_note: string | null;
}

export interface RegionRect {
  x: number;
  y: number;
  width: number;
  height: number;
  monitor_id: number | null;
}

export interface AudioDeviceInfo {
  id: string;
  name: string;
  kind: "system" | "microphone";
  is_default: boolean;
}

export interface AudioLevels {
  mic_level: number;
  system_level: number;
  mic_active: boolean;
  system_active: boolean;
  warning: string | null;
}

export interface EncoderInfo {
  id: string;
  name: string;
  codec: string;
  is_hardware: boolean;
  vendor: string;
}

export interface EncoderCapabilities {
  ffmpeg_available: boolean;
  ffmpeg_path: string;
  ffmpeg_version: string;
  available_h264_encoders: EncoderInfo[];
  available_h265_encoders: EncoderInfo[];
  recommended_h264: string;
  recommended_h265: string | null;
}

export interface ShortcutSettings {
  start_stop: string;
  pause_resume: string;
  cancel_region: string;
  push_to_talk_enabled?: boolean;
  push_to_talk_key?: string;
}

export interface AppSettings {
  output_directory: string;
  filename_pattern?: string;
  default_recording_mode: RecordingMode;
  default_fps: number;
  default_resolution: string;
  default_audio_mode: AudioMode;
  separate_audio_tracks: boolean;
  mic_noise_suppression?: boolean;
  normalize_audio?: boolean;
  countdown_seconds?: number;
  auto_stop_minutes?: number;
  preferred_mic_device_id: string | null;
  preferred_system_device_id: string | null;
  mic_volume: number;
  system_volume: number;
  audio_bitrate_kbps: number;
  default_codec: VideoCodec;
  prefer_hardware_encoder: boolean;
  default_quality_preset: QualityPreset;
  default_export_preset: string;
  show_recording_indicator: boolean;
  capture_cursor: boolean;
  exclude_indicator_from_capture: boolean;
  auto_clean_temp_files: boolean;
  minimize_on_record: boolean;
  language: string;
  shortcuts: ShortcutSettings;
}

export interface RecordingItem {
  id: string;
  filename: string;
  file_path: string;
  thumbnail_data_url: string | null;
  created_at: string;
  duration_seconds: number;
  width: number;
  height: number;
  fps: number;
  file_size_bytes: number;
  codec: string;
  encoder_used: string;
  container: string;
  audio_mode: string;
  has_system_audio: boolean;
  has_mic_audio: boolean;
  has_separate_audio_tracks?: boolean;
  capture_mode: string;
  source_name: string;
  is_lossless: boolean;
}

export interface RecordingStatus {
  state: "idle" | "recording" | "paused" | "finalizing" | "auto_stopping";
  elapsed_seconds: number;
  frames_encoded: number;
  target_fps: number;
  width: number;
  height: number;
  capture_mode: string;
  source_name: string;
  capture_backend: string;
  encoder_used: string;
  has_system_audio: boolean;
  has_mic_audio: boolean;
  system_level: number;
  mic_level: number;
  system_volume: number;
  mic_volume: number;
  warning: string | null;
}

export interface StartRecordingConfig {
  mode: RecordingMode;
  monitor_handle: number | null;
  window_hwnd: number | null;
  window_title: string | null;
  region: RegionRect | null;
  fps: number;
  resolution: string;
  codec: VideoCodec;
  quality_preset: QualityPreset;
  prefer_hardware: boolean;
  audio_mode: AudioMode;
  separate_audio_tracks: boolean;
  mic_noise_suppression?: boolean;
  normalize_audio?: boolean;
  filename_pattern?: string | null;
  mic_device_id: string | null;
  system_device_id: string | null;
  mic_volume: number;
  system_volume: number;
  audio_bitrate_kbps: number;
  capture_cursor: boolean;
  output_directory: string;
}

export interface ExportRequest {
  source_recording_id: string;
  source_path: string;
  export_mode: "original" | "compressed" | "custom";
  preset: string | null;
  container: "mp4" | "mkv";
  video_codec: "h264" | "h265" | "copy";
  prefer_hardware: boolean;
  resolution: string;
  fps: number;
  video_bitrate_kbps: number | null;
  crf: number | null;
  audio_codec: "aac" | "opus" | "mp3" | "copy" | "none";
  audio_bitrate_kbps: number;
  custom_output_path: string | null;
  duration_seconds: number;
}

export interface ExportProgressEvent {
  job_id: string;
  status: "running" | "completed" | "cancelled" | "error";
  progress_percent: number;
  elapsed_seconds: number;
  output_path: string | null;
  output_size_bytes: number | null;
  message: string;
}

export interface PerformanceMetrics {
  memory_usage_mb: number;
  free_disk_gb: number;
  is_recording: boolean;
  is_exporting: boolean;
}

export interface SystemOverview {
  monitors: MonitorInfo[];
  windows: CapturableWindow[];
  audio_devices: AudioDeviceInfo[];
  encoder_capabilities: EncoderCapabilities;
  settings: AppSettings;
  recordings: RecordingItem[];
  performance: PerformanceMetrics;
}

export const UI_LABELS: Record<
  string,
  {
    dashboard: string;
    sources: string;
    library: string;
    export: string;
    settings: string;
    startRecording: string;
    stopRecording: string;
    pause: string;
    resume: string;
    fullDisplay: string;
    appWindow: string;
    customRegion: string;
  }
> = {
  en: {
    dashboard: "Recorder Studio",
    sources: "Capture Sources",
    library: "Recordings Library",
    export: "Export & Compress",
    settings: "Settings",
    startRecording: "Start Recording",
    stopRecording: "Stop & Save",
    pause: "Pause",
    resume: "Resume",
    fullDisplay: "Full Display",
    appWindow: "App Window",
    customRegion: "Custom Region",
  },
  es: {
    dashboard: "Estudio de Grabación",
    sources: "Fuentes de Captura",
    library: "Biblioteca de Videos",
    export: "Exportar y Comprimir",
    settings: "Configuración",
    startRecording: "Iniciar Grabación",
    stopRecording: "Detener y Guardar",
    pause: "Pausar",
    resume: "Reanudar",
    fullDisplay: "Pantalla Completa",
    appWindow: "Ventana de App",
    customRegion: "Región Personalizada",
  },
  de: {
    dashboard: "Aufnahme-Studio",
    sources: "Aufnahmequellen",
    library: "Aufnahmen-Bibliothek",
    export: "Export & Kompression",
    settings: "Einstellungen",
    startRecording: "Aufnahme starten",
    stopRecording: "Stoppen & Speichern",
    pause: "Pause",
    resume: "Fortsetzen",
    fullDisplay: "Ganzer Bildschirm",
    appWindow: "Programmfenster",
    customRegion: "Auswahlbereich",
  },
};

declare const __APP_VERSION__: string | undefined;

export const APP_VERSION: string =
  typeof __APP_VERSION__ !== "undefined" ? __APP_VERSION__ : "2.0.0";

export function isNewerVersion(latestTag: string, currentVersion: string): boolean {
  const clean = (v: string) =>
    v
      .trim()
      .replace(/^v/i, "")
      .split(".")
      .map((n) => parseInt(n, 10) || 0);
  const a = clean(latestTag);
  const b = clean(currentVersion);
  const len = Math.max(a.length, b.length, 3);
  for (let i = 0; i < len; i++) {
    const av = a[i] ?? 0;
    const bv = b[i] ?? 0;
    if (av > bv) return true;
    if (av < bv) return false;
  }
  return false;
}

export function formatYouTubeChapters(markerSeconds: number[]): string {
  const uniqueSorted = Array.from(
    new Set(markerSeconds.map((s) => Math.max(0, Math.floor(s))))
  ).sort((a, b) => a - b);

  if (uniqueSorted.length === 0) return "";

  const fmt = (total: number) => {
    const hrs = Math.floor(total / 3600);
    const mins = Math.floor((total % 3600) / 60);
    const secs = total % 60;
    if (hrs > 0) {
      return `${String(hrs).padStart(2, "0")}:${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
    }
    return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
  };

  const lines: string[] = [];
  if (uniqueSorted[0] !== 0) {
    lines.push("00:00 Start");
  }
  uniqueSorted.forEach((sec, idx) => {
    lines.push(`${fmt(sec)} Chapter ${idx + 1}`);
  });
  return lines.join("\n");
}

export function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB"];
  let i = 0;
  let val = bytes;
  while (val >= 1024 && i < units.length - 1) {
    val /= 1024;
    i++;
  }
  return `${val.toFixed(i === 0 ? 0 : 1)} ${units[i]}`;
}

export function formatDuration(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds));
  const hrs = Math.floor(total / 3600);
  const mins = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  const tenths = Math.floor((seconds - Math.floor(seconds)) * 10);
  if (hrs > 0) {
    return `${String(hrs).padStart(2, "0")}:${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
  }
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}.${tenths}`;
}
