import { invoke } from "@tauri-apps/api/core";
import {
  AppSettings,
  AudioDeviceInfo,
  AudioLevels,
  CapturableWindow,
  ExportRequest,
  MonitorInfo,
  PerformanceMetrics,
  RecordingItem,
  RecordingStatus,
  RegionRect,
  StartRecordingConfig,
  SystemOverview,
} from "./types";

export const isTauriDesktop = (): boolean =>
  typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

function tauriInvoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  if (!isTauriDesktop()) {
    return Promise.reject(
      "Recora is a native Windows desktop app. Please use the Recora desktop window instead of a web browser (localhost:1420)."
    );
  }
  return invoke<T>(cmd, args);
}

export const api = {
  getSystemOverview: () => tauriInvoke<SystemOverview>("get_system_overview"),
  getPerformanceMetrics: () => tauriInvoke<PerformanceMetrics>("get_performance_metrics"),
  refreshCaptureSources: () =>
    tauriInvoke<[MonitorInfo[], CapturableWindow[]]>("refresh_capture_sources"),
  getAudioDevices: () => tauriInvoke<AudioDeviceInfo[]>("get_audio_devices"),
  getSourcePreview: (
    mode: string,
    monitorHandle: number | null,
    windowHwnd: number | null,
    region: RegionRect | null
  ) =>
    tauriInvoke<string>("get_source_preview", {
      mode,
      monitorHandle,
      windowHwnd,
      region,
    }),
  takeScreenshot: (
    mode: string,
    monitorHandle: number | null,
    windowHwnd: number | null,
    region: RegionRect | null
  ) =>
    tauriInvoke<[string, number]>("take_screenshot", {
      mode,
      monitorHandle,
      windowHwnd,
      region,
    }),
  sampleAudioLevels: (
    micDeviceId: string | null,
    sysDeviceId: string | null,
    micVol: number,
    sysVol: number
  ) =>
    tauriInvoke<AudioLevels>("sample_audio_levels", {
      micDeviceId,
      sysDeviceId,
      micVol,
      sysVol,
    }),
  startRecording: (config: StartRecordingConfig) =>
    tauriInvoke<RecordingStatus>("start_recording", { config }),
  pauseRecording: () => tauriInvoke<RecordingStatus>("pause_recording"),
  resumeRecording: () => tauriInvoke<RecordingStatus>("resume_recording"),
  stopRecording: () => tauriInvoke<RecordingItem>("stop_recording"),
  getRecordingStatus: () => tauriInvoke<RecordingStatus>("get_recording_status"),
  updateLiveAudioVolumes: (systemVolume: number, micVolume: number) =>
    tauriInvoke<void>("update_live_audio_volumes", { systemVolume, micVolume }),
  getRecordings: () => tauriInvoke<RecordingItem[]>("get_recordings"),
  renameRecording: (id: string, newName: string) =>
    tauriInvoke<RecordingItem>("rename_recording", { id, newName }),
  deleteRecording: (id: string) => tauriInvoke<void>("delete_recording", { id }),
  trimRecording: (id: string, startSeconds: number, endSeconds: number) =>
    tauriInvoke<RecordingItem>("trim_recording", {
      id,
      startSeconds,
      endSeconds,
    }),
  extractAudio: (id: string, trackIndex: number, format: "mp3" | "wav") =>
    tauriInvoke<[string, number]>("extract_audio", {
      id,
      trackIndex,
      format,
    }),
  exportGif: (id: string, fps: number, width: number) =>
    tauriInvoke<[string, number]>("export_gif", {
      id,
      fps,
      width,
    }),
  exportZoomFocus: (id: string, focusX: number, focusY: number, zoomFactor: number) =>
    tauriInvoke<RecordingItem>("export_zoom_focus", {
      id,
      focusX,
      focusY,
      zoomFactor,
    }),
  generateSubtitles: (id: string, trackIndex: number) =>
    tauriInvoke<[string, number]>("generate_subtitles", {
      id,
      trackIndex,
    }),
  exportSpeed: (id: string, speed: number) =>
    tauriInvoke<RecordingItem>("export_speed", { id, speed }),
  exportVertical: (id: string) =>
    tauriInvoke<RecordingItem>("export_vertical", { id }),
  exportWatermark: (id: string, text: string, corner: string) =>
    tauriInvoke<RecordingItem>("export_watermark", { id, text, corner }),
  exportSilenceCut: (id: string) =>
    tauriInvoke<RecordingItem>("export_silence_cut", { id }),
  mergeRecordings: (ids: string[]) =>
    tauriInvoke<RecordingItem>("merge_recordings", { ids }),
  pickMediaFile: (filterKind: "audio" | "srt" | "image" | "lut") =>
    tauriInvoke<string | null>("pick_media_file", { filterKind }),
  generateTtsVoiceover: (text: string, rate = 0) =>
    tauriInvoke<string>("generate_tts_voiceover", { text, rate }),
  openRecordingFile: (id: string) => tauriInvoke<void>("open_recording_file", { id }),
  revealRecordingInFolder: (id: string) =>
    tauriInvoke<void>("reveal_recording_in_folder", { id }),
  openOutputFolder: (path: string) => tauriInvoke<void>("open_output_folder", { path }),
  pickOutputFolder: (currentDir: string | null) =>
    tauriInvoke<string | null>("pick_output_folder", { currentDir }),
  saveSettings: (settings: AppSettings) =>
    tauriInvoke<AppSettings>("save_settings", { settings }),
  cleanTempFiles: () => tauriInvoke<number>("clean_temp_files"),
  checkRecoverableRecordings: () =>
    tauriInvoke<string[]>("check_recoverable_recordings"),
  recoverRecording: (sessionId: string) =>
    tauriInvoke<RecordingItem>("recover_recording", { sessionId }),
  discardRecoverableRecording: (sessionId: string) =>
    tauriInvoke<void>("discard_recoverable_recording", { sessionId }),
  startExport: (request: ExportRequest) =>
    tauriInvoke<string>("start_export", { request }),
  cancelExport: () => tauriInvoke<void>("cancel_export"),
  openRegionSelectorOverlay: (monitorHandle: number | null) =>
    tauriInvoke<void>("open_region_selector_overlay", { monitorHandle }),
  confirmRegionSelection: (region: RegionRect) =>
    tauriInvoke<RegionRect>("confirm_region_selection", { region }),
  closeRegionSelectorOverlay: () => tauriInvoke<void>("close_region_selector_overlay"),
  toggleWebcamOverlay: (open: boolean) =>
    tauriInvoke<boolean>("toggle_webcam_overlay", { open }),
  toggleDrawOverlay: (open: boolean) =>
    tauriInvoke<boolean>("toggle_draw_overlay", { open }),
  toggleKeystrokeOverlay: (open: boolean) =>
    tauriInvoke<boolean>("toggle_keystroke_overlay", { open }),
};
