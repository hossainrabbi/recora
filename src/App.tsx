import React, { useEffect, useState, useCallback, useRef, useMemo } from "react";
import { listen } from "@tauri-apps/api/event";
import { convertFileSrc } from "@tauri-apps/api/core";
import {
  Video,
  Monitor,
  AppWindow,
  Crop,
  Mic,
  MicOff,
  Volume2,
  VolumeX,
  Play,
  Pause,
  Square,
  FolderOpen,
  Settings as SettingsIcon,
  Clapperboard,
  Film,
  Sparkles,
  RefreshCw,
  Trash2,
  Edit3,
  ExternalLink,
  CheckCircle2,
  AlertTriangle,
  Crosshair,
  SlidersHorizontal,
  ChevronDown,
  ChevronUp,
  Scissors,
  Camera,
  Flag,
  PenTool,
  Keyboard,
} from "lucide-react";
import { api } from "./api";
import {
  APP_VERSION,
  AppSettings,
  AudioDeviceInfo,
  AudioLevels,
  AudioMode,
  CapturableWindow,
  EncoderCapabilities,
  ExportProgressEvent,
  formatBytes,
  formatDuration,
  formatYouTubeChapters,
  isNewerVersion,
  MonitorInfo,
  PerformanceMetrics,
  QualityPreset,
  RecordingItem,
  RecordingMode,
  RecordingStatus,
  RegionRect,
  VideoCodec,
} from "./types";
import { ExportView } from "./components/ExportModal";
import { RegionSelectorOverlay } from "./components/RegionSelectorOverlay";
import { Editor } from "./editor/Editor";
import {
  AudioMeterBars,
  CustomSelect,
  CustomSlider,
  Kbd,
  SegmentedControl,
  SettingRow,
  ToggleSwitch,
} from "./components/ui";

type ActiveTab = "record" | "videos" | "export" | "edit" | "settings";

export const App: React.FC = () => {
  const [activeTab, setActiveTab] = useState<ActiveTab>("record");
  const [showRegionOverlay, setShowRegionOverlay] = useState<boolean>(false);
  const [showAdvancedOptions, setShowAdvancedOptions] = useState<boolean>(false);
  const [isStarting, setIsStarting] = useState<boolean>(false);
  const [isStopping, setIsStopping] = useState<boolean>(false);

  // System & Hardware state
  const [monitors, setMonitors] = useState<MonitorInfo[]>([]);
  const [windows, setWindows] = useState<CapturableWindow[]>([]);
  const [audioDevices, setAudioDevices] = useState<AudioDeviceInfo[]>([]);
  const [capabilities, setCapabilities] = useState<EncoderCapabilities>({
    ffmpeg_available: true,
    ffmpeg_path: "",
    ffmpeg_version: "",
    available_h264_encoders: [],
    available_h265_encoders: [],
    recommended_h264: "libx264",
    recommended_h265: null,
  });
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [recordings, setRecordings] = useState<RecordingItem[]>([]);
  const [performance, setPerformance] = useState<PerformanceMetrics>({
    memory_usage_mb: 0,
    free_disk_gb: 0,
    is_recording: false,
    is_exporting: false,
  });

  // Active Recording Session Configuration
  const [mode, setMode] = useState<RecordingMode>("display");
  const [selectedMonitorHandle, setSelectedMonitorHandle] = useState<number | null>(null);
  const [selectedWindowHwnd, setSelectedWindowHwnd] = useState<number | null>(null);
  const [region, setRegion] = useState<RegionRect>({
    x: 120,
    y: 100,
    width: 1280,
    height: 720,
    monitor_id: null,
  });
  const [fps, setFps] = useState<number>(30);
  const [resolution, setResolution] = useState<string>("source");
  const [codec, setCodec] = useState<VideoCodec>("h264");
  const [qualityPreset, setQualityPreset] = useState<QualityPreset>("high");
  const [preferHardware, setPreferHardware] = useState<boolean>(true);
  const [audioMode, setAudioMode] = useState<AudioMode>("system_and_mic");
  const [separateAudioTracks, setSeparateAudioTracks] = useState<boolean>(true);
  const [micDeviceId, setMicDeviceId] = useState<string | null>(null);
  const [sysDeviceId, setSysDeviceId] = useState<string | null>(null);
  const [micVolume, setMicVolume] = useState<number>(1.0);
  const [sysVolume, setSysVolume] = useState<number>(1.0);
  const [micMutedLive, setMicMutedLive] = useState<boolean>(false);
  const [sysMutedLive, setSysMutedLive] = useState<boolean>(false);
  const [captureCursor, setCaptureCursor] = useState<boolean>(true);
  const [outputDir, setOutputDir] = useState<string>("");

  // Live Recording & Preview State
  const [recStatus, setRecStatus] = useState<RecordingStatus>({
    state: "idle",
    elapsed_seconds: 0,
    frames_encoded: 0,
    target_fps: 30,
    width: 1920,
    height: 1080,
    capture_mode: "display",
    source_name: "",
    capture_backend: "",
    encoder_used: "",
    has_system_audio: false,
    has_mic_audio: false,
    system_level: 0,
    mic_level: 0,
    system_volume: 1,
    mic_volume: 1,
    warning: null,
  });
  const [previewDataUrl, setPreviewDataUrl] = useState<string | null>(null);
  const [idleAudioLevels, setIdleAudioLevels] = useState<AudioLevels>({
    mic_level: 0,
    system_level: 0,
    mic_active: false,
    system_active: false,
    warning: null,
  });

  // Library & Export UI State
  const [selectedForExport, setSelectedForExport] = useState<RecordingItem | null>(null);
  const [exportProgress, setExportProgress] = useState<ExportProgressEvent | null>(null);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState<string>("");
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState<string>("");
  const [isCleaningTemp, setIsCleaningTemp] = useState<boolean>(false);
  /** The open video editor; `recording` starts a new project with that file. */
  /** Recording to edit, if any. A new `key` gives the editor a fresh start. */
  const [editor, setEditor] = useState<{ key: number; recording: RecordingItem | null }>({ key: 0, recording: null });
  /** An open project fills the window and stays, whatever happens to the tabs underneath. */
  const [editing, setEditing] = useState(false);
  const editVideo = (recording: RecordingItem | null) => {
    setEditor((e) => ({ key: e.key + 1, recording }));
    setActiveTab("edit");
  };
  const [previewVideo, setPreviewVideo] = useState<RecordingItem | null>(null);
  const [isMerging, setIsMerging] = useState<boolean>(false);
  const [selectedMergeIds, setSelectedMergeIds] = useState<string[]>([]);
  const [filenamePattern, setFilenamePattern] = useState<string>(() => {
    try {
      return localStorage.getItem("recora_filename_pattern") || "Recora_{date}_{time}_{mode}";
    } catch {
      return "Recora_{date}_{time}_{mode}";
    }
  });
  const [scheduledStartAt, setScheduledStartAt] = useState<number | null>(null);
  const [customPresets, setCustomPresets] = useState<
    Array<{
      id: string;
      name: string;
      fps: number;
      resolution: string;
      audioMode: AudioMode;
      qualityPreset: QualityPreset;
    }>
  >(() => {
    try {
      const raw = localStorage.getItem("recora_custom_presets");
      return raw ? JSON.parse(raw) : [];
    } catch {
      return [];
    }
  });
  const [presetNameInput, setPresetNameInput] = useState<string>("");
  const [countdownSeconds, setCountdownSeconds] = useState<number>(0);
  const [autoStopMinutes, setAutoStopMinutes] = useState<number>(0);
  const [micNoiseSuppression, setMicNoiseSuppression] = useState<boolean>(false);
  const [normalizeAudio, setNormalizeAudio] = useState<boolean>(false);
  const [isTakingShot, setIsTakingShot] = useState<boolean>(false);
  const [webcamOpen, setWebcamOpen] = useState<boolean>(false);
  const [drawOpen, setDrawOpen] = useState<boolean>(false);
  const [keysOpen, setKeysOpen] = useState<boolean>(false);
  const [livePreviewEnabled, setLivePreviewEnabled] = useState<boolean>(() => {
    try {
      const saved = localStorage.getItem("recora_live_preview");
      return saved === null ? true : saved === "true";
    } catch {
      return true;
    }
  });
  const [updateInfo, setUpdateInfo] = useState<{ tag: string; url: string } | null>(null);
  const [accentColor, setAccentColor] = useState<string>(
    () => (typeof window !== "undefined" ? localStorage.getItem("recora_accent") || "#e11d48" : "#e11d48")
  );
  const [isCheckingUpdate, setIsCheckingUpdate] = useState<boolean>(false);
  const [markers, setMarkers] = useState<number[]>([]);
  const [countdownRemaining, setCountdownRemaining] = useState<number | null>(null);
  const [recoverableIds, setRecoverableIds] = useState<string[]>([]);
  const [isRecovering, setIsRecovering] = useState<boolean>(false);
  const countdownTimerRef = useRef<number | null>(null);
  const autoStopTriggeredRef = useRef<boolean>(false);

  // Notification banner
  const [banner, setBanner] = useState<{
    type: "error" | "success" | "info";
    text: string;
  } | null>(null);

  const loadInitialOverview = useCallback(async () => {
    try {
      const ov = await api.getSystemOverview();
      setMonitors(ov.monitors);
      setWindows(ov.windows);
      setAudioDevices(ov.audio_devices);
      setCapabilities(ov.encoder_capabilities);
      setSettings(ov.settings);
      setRecordings(ov.recordings);
      setPerformance(ov.performance);

      setMode(ov.settings.default_recording_mode);
      setFps(ov.settings.default_fps);
      setResolution(ov.settings.default_resolution);
      setCodec(ov.settings.default_codec);
      setQualityPreset(ov.settings.default_quality_preset);
      setPreferHardware(ov.settings.prefer_hardware_encoder);
      setAudioMode(ov.settings.default_audio_mode);
      setSeparateAudioTracks(ov.settings.separate_audio_tracks ?? true);
      setMicNoiseSuppression(ov.settings.mic_noise_suppression ?? false);
      setNormalizeAudio(ov.settings.normalize_audio ?? false);
      setCountdownSeconds(ov.settings.countdown_seconds ?? 0);
      setAutoStopMinutes(ov.settings.auto_stop_minutes ?? 0);
      setMicDeviceId(ov.settings.preferred_mic_device_id);
      setSysDeviceId(ov.settings.preferred_system_device_id);
      setMicVolume(ov.settings.mic_volume);
      setSysVolume(ov.settings.system_volume);
      setCaptureCursor(ov.settings.capture_cursor);
      setOutputDir(ov.settings.output_directory);

      // Restore last used quick session preferences if saved
      try {
        const raw = localStorage.getItem("recora_last_session");
        if (raw) {
          const last = JSON.parse(raw);
          if (last.mode) setMode(last.mode);
          if (last.fps) setFps(Number(last.fps));
          if (last.resolution) setResolution(String(last.resolution));
          if (last.qualityPreset) setQualityPreset(last.qualityPreset);
          if (last.audioMode) setAudioMode(last.audioMode);
          if (typeof last.separateAudioTracks === "boolean")
            setSeparateAudioTracks(last.separateAudioTracks);
          if (typeof last.micNoiseSuppression === "boolean")
            setMicNoiseSuppression(last.micNoiseSuppression);
          if (typeof last.normalizeAudio === "boolean")
            setNormalizeAudio(last.normalizeAudio);
          if (typeof last.countdownSeconds === "number")
            setCountdownSeconds(last.countdownSeconds);
          if (typeof last.autoStopMinutes === "number")
            setAutoStopMinutes(last.autoStopMinutes);
          if (typeof last.captureCursor === "boolean")
            setCaptureCursor(last.captureCursor);
        }
      } catch (_) {}

      if (ov.monitors.length > 0) {
        setSelectedMonitorHandle(ov.monitors[0].handle);
      }
      if (ov.windows.length > 0) {
        const firstValid =
          ov.windows.find((w) => !w.is_protected && !w.is_minimized) || ov.windows[0];
        setSelectedWindowHwnd(firstValid.hwnd);
      }
      if (ov.recordings.length > 0) {
        setSelectedForExport(ov.recordings[0]);
      }

      if (ov.monitors.length > 0) {
        const snap = await api.getSourcePreview(
          "display",
          ov.monitors[0].handle,
          null,
          null
        );
        setPreviewDataUrl(snap);
      }
      api
        .checkRecoverableRecordings()
        .then(setRecoverableIds)
        .catch(() => {});
    } catch (err: any) {
      setBanner({ type: "error", text: String(err) });
    }
  }, []);

  useEffect(() => {
    loadInitialOverview();
  }, [loadInitialOverview]);

  const refreshPreviewSnapshot = useCallback(async () => {
    try {
      const snap = await api.getSourcePreview(
        mode,
        selectedMonitorHandle,
        selectedWindowHwnd,
        region
      );
      setPreviewDataUrl(snap);
    } catch (err: any) {
      setBanner({ type: "error", text: String(err) });
    }
  }, [mode, selectedMonitorHandle, selectedWindowHwnd, region]);

  const refreshAudioDeviceList = useCallback(async () => {
    try {
      const fresh = await api.getAudioDevices();
      setAudioDevices(fresh);
      setMicDeviceId((prev) =>
        prev && !fresh.some((d) => d.kind === "microphone" && d.id === prev) ? null : prev
      );
      setSysDeviceId((prev) =>
        prev && !fresh.some((d) => d.kind === "system" && d.id === prev) ? null : prev
      );
    } catch (_) {}
  }, []);

  // Automatically detect newly connected or disconnected headphones/microphones
  useEffect(() => {
    if (recStatus.state !== "idle" || activeTab !== "record") return;
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") {
        refreshAudioDeviceList();
      }
    }, 4000);
    return () => clearInterval(timer);
  }, [recStatus.state, activeTab, refreshAudioDeviceList]);

  // Poll recording status while recording/paused is active
  useEffect(() => {
    if (recStatus.state === "idle") return;
    const timer = setInterval(async () => {
      try {
        const st = await api.getRecordingStatus();
        setRecStatus(st);
        // The floating indicator can mute the mic too, so follow the backend's actual state.
        if (st.has_mic_audio) setMicMutedLive(st.mic_volume === 0);
        if (st.has_system_audio) setSysMutedLive(st.system_volume === 0);
      } catch (e) {
        console.error(e);
      }
    }, 180);
    return () => clearInterval(timer);
  }, [recStatus.state]);

  // Auto-updating live preview on Record tab (no manual refresh needed)
  useEffect(() => {
    if (
      !livePreviewEnabled ||
      activeTab !== "record" ||
      showRegionOverlay ||
      previewVideo ||
      editor
    ) {
      return;
    }
    let cancelled = false;
    let inFlight = false;

    const tick = async () => {
      if (cancelled || inFlight || document.visibilityState !== "visible") return;
      inFlight = true;
      try {
        const snap = await api.getSourcePreview(
          mode,
          selectedMonitorHandle,
          selectedWindowHwnd,
          region
        );
        if (!cancelled && snap) {
          setPreviewDataUrl(snap);
        }
      } catch (_) {
      } finally {
        inFlight = false;
      }
    };

    const timer = window.setInterval(tick, 750);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [
    livePreviewEnabled,
    activeTab,
    showRegionOverlay,
    previewVideo,
    editor,
    mode,
    selectedMonitorHandle,
    selectedWindowHwnd,
    region,
  ]);

  // Persist last used recording preferences automatically
  useEffect(() => {
    if (!settings) return;
    try {
      localStorage.setItem(
        "recora_last_session",
        JSON.stringify({
          mode,
          fps,
          resolution,
          qualityPreset,
          audioMode,
          separateAudioTracks,
          micNoiseSuppression,
          normalizeAudio,
          countdownSeconds,
          autoStopMinutes,
          captureCursor,
        })
      );
    } catch (_) {}
  }, [
    settings,
    mode,
    fps,
    resolution,
    qualityPreset,
    audioMode,
    separateAudioTracks,
    micNoiseSuppression,
    normalizeAudio,
    countdownSeconds,
    autoStopMinutes,
    captureCursor,
  ]);

  useEffect(() => {
    try {
      localStorage.setItem("recora_live_preview", String(livePreviewEnabled));
    } catch (_) {}
  }, [livePreviewEnabled]);

  // Keep latest callbacks/state in refs so Tauri event listeners only register once
  const selectedMonitorRef = useRef<number | null>(null);
  const startRecordingRef = useRef<() => Promise<void>>(async () => {});
  const stopRecordingRef = useRef<() => Promise<void>>(async () => {});
  const pttAudioRef = useRef<{ isRecActive: boolean; hasMic: boolean; sysVol: number; micVol: number; sysMuted: boolean }>({
    isRecActive: false,
    hasMic: false,
    sysVol: 1,
    micVol: 1,
    sysMuted: false,
  });
  selectedMonitorRef.current = selectedMonitorHandle;

  // Listen to backend Tauri events (registered once to prevent churn/duplicate triggers)
  useEffect(() => {
    if (typeof window === "undefined" || !("__TAURI_INTERNALS__" in window)) {
      return;
    }
    let disposed = false;
    const unlistenFns: Array<() => void> = [];

    const register = (promise: Promise<() => void>) => {
      promise
        .then((unlisten) => {
          if (disposed) {
            unlisten();
          } else {
            unlistenFns.push(unlisten);
          }
        })
        .catch(() => {});
    };

    register(
      listen<number | null>("open-inapp-region-selector", () => {
        setShowRegionOverlay(true);
      })
    );
    register(
      listen<RegionRect>("region-selected", (ev) => {
        setShowRegionOverlay(false);
        setRegion(ev.payload);
        setMode("region");
        api
          .getSourcePreview("region", selectedMonitorRef.current, null, ev.payload)
          .then(setPreviewDataUrl)
          .catch(() => {});
        setBanner({
          type: "info",
          text: `Selected area: ${ev.payload.width} × ${ev.payload.height} px`,
        });
      })
    );
    register(
      listen<ExportProgressEvent>("export-progress", (ev) => {
        setExportProgress(ev.payload);
        if (ev.payload.status === "completed") {
          api.getRecordings().then(setRecordings).catch(() => {});
        }
      })
    );
    register(
      listen<RecordingStatus>("recording-state-changed", (ev) => {
        setRecStatus(ev.payload);
      })
    );
    register(
      listen<RecordingItem>("recording-finished", (ev) => {
        setSelectedForExport(ev.payload);
        api.getRecordings().then(setRecordings).catch(() => {});
        setBanner({
          type: "success",
          text: `Video saved: ${ev.payload.filename} (${formatBytes(ev.payload.file_size_bytes)})`,
        });
      })
    );
    register(
      listen<{ recording: RecordingItem; reason: string }>(
        "recording-auto-stopped",
        (ev) => {
          setSelectedForExport(ev.payload.recording);
          api.getRecordings().then(setRecordings).catch(() => {});
          setBanner({
            type: "info",
            text: `${ev.payload.reason} Saved as ${ev.payload.recording.filename}.`,
          });
        }
      )
    );
    register(
      listen<string>("recording-error", (ev) => {
        setBanner({ type: "error", text: ev.payload });
        api.checkRecoverableRecordings().then(setRecoverableIds).catch(() => {});
      })
    );
    register(
      listen<string>("global-shortcut-triggered", async (ev) => {
        if (ev.payload === "start_stop") {
          const current = await api.getRecordingStatus();
          if (current.state === "recording" || current.state === "paused") {
            stopRecordingRef.current();
          } else if (current.state === "idle") {
            startRecordingRef.current();
          }
        } else if (ev.payload === "pause_resume") {
          const current = await api.getRecordingStatus();
          if (current.state === "recording") {
            const st = await api.pauseRecording();
            setRecStatus(st);
          } else if (current.state === "paused") {
            const st = await api.resumeRecording();
            setRecStatus(st);
          }
        }
      })
    );

    register(
      listen<boolean>("push-to-talk-changed", (ev) => {
        const ctx = pttAudioRef.current;
        if (!ctx.isRecActive || !ctx.hasMic) return;
        const muted = !ev.payload;
        setMicMutedLive(muted);
        api
          .updateLiveAudioVolumes(
            ctx.sysMuted ? 0 : ctx.sysVol,
            muted ? 0 : ctx.micVol
          )
          .catch(() => {});
      })
    );

    register(
      listen<{ kind: string; open: boolean }>("overlay-state-changed", (ev) => {
        if (ev.payload.kind === "webcam") setWebcamOpen(ev.payload.open);
        if (ev.payload.kind === "draw") setDrawOpen(ev.payload.open);
        if (ev.payload.kind === "keys") setKeysOpen(ev.payload.open);
      })
    );

    return () => {
      disposed = true;
      unlistenFns.forEach((fn) => fn());
    };
  }, []);

  // Close the video player with Escape key
  useEffect(() => {
    if (!previewVideo) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setPreviewVideo(null);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [previewVideo]);

  // Simple helpers to toggle System Audio and Microphone independently
  const isSystemAudioEnabled =
    audioMode === "system_and_mic" || audioMode === "system_only";
  const isMicEnabled = audioMode === "system_and_mic" || audioMode === "mic_only";

  const toggleSystemAudio = async () => {
    if (isRecActive) {
      if (!recStatus.has_system_audio) return;
      const nextMuted = !sysMutedLive;
      setSysMutedLive(nextMuted);
      try {
        await api.updateLiveAudioVolumes(
          nextMuted ? 0 : sysVolume,
          micMutedLive ? 0 : micVolume
        );
      } catch (_) {}
      return;
    }
    if (isSystemAudioEnabled) {
      setAudioMode(isMicEnabled ? "mic_only" : "none");
    } else {
      setAudioMode(isMicEnabled ? "system_and_mic" : "system_only");
    }
  };

  const toggleMicAudio = async () => {
    if (isRecActive) {
      if (!recStatus.has_mic_audio) return;
      const nextMuted = !micMutedLive;
      setMicMutedLive(nextMuted);
      try {
        await api.updateLiveAudioVolumes(
          sysMutedLive ? 0 : sysVolume,
          nextMuted ? 0 : micVolume
        );
      } catch (_) {}
      return;
    }
    if (isMicEnabled) {
      setAudioMode(isSystemAudioEnabled ? "system_only" : "none");
    } else {
      setAudioMode(isSystemAudioEnabled ? "system_and_mic" : "mic_only");
    }
  };

  const checkForUpdates = useCallback(async (manual = false) => {
    if (manual) setIsCheckingUpdate(true);
    try {
      const res = await fetch(
        "https://api.github.com/repos/hossainrabbi/recora/releases/latest"
      );
      if (!res.ok) throw new Error(`GitHub returned ${res.status}`);
      const data = await res.json();
      const tag = String(data?.tag_name || "");
      const url = String(
        data?.html_url || "https://github.com/hossainrabbi/recora/releases/latest"
      );
      if (tag && isNewerVersion(tag, APP_VERSION)) {
        setUpdateInfo({ tag, url });
      } else if (manual) {
        setBanner({
          type: "success",
          text: `You're up to date (Recora v${APP_VERSION}).`,
        });
      }
    } catch {
      if (manual) {
        setBanner({ type: "info", text: "Could not reach GitHub to check updates." });
      }
    } finally {
      if (manual) setIsCheckingUpdate(false);
    }
  }, []);

  useEffect(() => {
    void checkForUpdates(false);
  }, [checkForUpdates]);

  useEffect(() => {
    document.documentElement.style.setProperty("--recora-accent", accentColor);
    try {
      localStorage.setItem("recora_accent", accentColor);
    } catch (_) {}
  }, [accentColor]);

  const beginActualRecording = async () => {
    setBanner(null);
    setMicMutedLive(false);
    setSysMutedLive(false);
    setMarkers([]);
    autoStopTriggeredRef.current = false;
    setIsStarting(true);
    try {
      const targetWin = windows.find((w) => w.hwnd === selectedWindowHwnd);
      const status = await api.startRecording({
        mode,
        monitor_handle: selectedMonitorHandle,
        window_hwnd: selectedWindowHwnd,
        window_title: targetWin?.title || null,
        region: mode === "region" ? region : null,
        fps,
        resolution,
        codec,
        quality_preset: qualityPreset,
        prefer_hardware: preferHardware,
        audio_mode: audioMode,
        separate_audio_tracks: separateAudioTracks,
        mic_noise_suppression: micNoiseSuppression,
        normalize_audio: normalizeAudio,
        filename_pattern: settings?.filename_pattern || null,
        mic_device_id: micDeviceId,
        system_device_id: sysDeviceId,
        mic_volume: micVolume,
        system_volume: sysVolume,
        audio_bitrate_kbps: settings?.audio_bitrate_kbps || 192,
        capture_cursor: captureCursor,
        output_directory: outputDir,
      });
      setRecStatus(status);
    } catch (err: any) {
      setBanner({ type: "error", text: String(err) });
    } finally {
      setIsStarting(false);
    }
  };

  const cancelCountdown = () => {
    if (countdownTimerRef.current !== null) {
      window.clearInterval(countdownTimerRef.current);
      countdownTimerRef.current = null;
    }
    setCountdownRemaining(null);
  };

  const handleStartRecording = async () => {
    if (isStarting || countdownRemaining !== null) return;
    if (countdownSeconds <= 0) {
      await beginActualRecording();
      return;
    }
    let left = countdownSeconds;
    setCountdownRemaining(left);
    countdownTimerRef.current = window.setInterval(() => {
      left -= 1;
      if (left <= 0) {
        cancelCountdown();
        void beginActualRecording();
      } else {
        setCountdownRemaining(left);
      }
    }, 1000);
  };

  const handlePauseOrResume = async () => {
    try {
      if (recStatus.state === "recording") {
        const st = await api.pauseRecording();
        setRecStatus(st);
      } else if (recStatus.state === "paused") {
        const st = await api.resumeRecording();
        setRecStatus(st);
      }
    } catch (err: any) {
      setBanner({ type: "error", text: String(err) });
    }
  };

  const handleStopRecording = async () => {
    if (isStopping) return;
    setIsStopping(true);
    try {
      const savedItem = await api.stopRecording();
      const updated = await api.getRecordings();
      setRecordings(updated);
      setSelectedForExport(savedItem);
      setMicMutedLive(false);
      setSysMutedLive(false);
      setRecStatus((prev) => ({ ...prev, state: "idle", elapsed_seconds: 0 }));
      setIdleAudioLevels({
        mic_level: 0,
        system_level: 0,
        mic_active: false,
        system_active: false,
        warning: null,
      });
      setBanner({
        type: "success",
        text: `Saved "${savedItem.filename}" (${formatBytes(savedItem.file_size_bytes)})`,
      });
    } catch (err: any) {
      setRecStatus((prev) => ({ ...prev, state: "idle" }));
      setBanner({ type: "error", text: String(err) });
    } finally {
      setIsStopping(false);
    }
  };

  startRecordingRef.current = handleStartRecording;

  useEffect(() => {
    if (!scheduledStartAt) return;
    const ms = Math.max(0, scheduledStartAt - Date.now());
    const timer = window.setTimeout(() => {
      setScheduledStartAt(null);
      if (recStatus.state === "idle") {
        void startRecordingRef.current();
      }
    }, ms);
    return () => window.clearTimeout(timer);
  }, [scheduledStartAt, recStatus.state]);
  stopRecordingRef.current = handleStopRecording;

  // Auto-stop recording when timer limit is reached
  useEffect(() => {
    if (
      autoStopMinutes > 0 &&
      (recStatus.state === "recording" || recStatus.state === "paused") &&
      recStatus.elapsed_seconds >= autoStopMinutes * 60 &&
      !autoStopTriggeredRef.current
    ) {
      autoStopTriggeredRef.current = true;
      setBanner({
        type: "info",
        text: `Auto-stop timer (${autoStopMinutes} min) reached — saving recording...`,
      });
      void handleStopRecording();
    }
  }, [autoStopMinutes, recStatus.state, recStatus.elapsed_seconds]);

  const handleVolumeChange = async (newSysVol: number, newMicVol: number) => {
    setSysVolume(newSysVol);
    setMicVolume(newMicVol);
    if (recStatus.state === "recording" || recStatus.state === "paused") {
      try {
        await api.updateLiveAudioVolumes(
          sysMutedLive ? 0 : newSysVol,
          micMutedLive ? 0 : newMicVol
        );
      } catch (_) {}
    }
  };

  const handleRefreshSources = async () => {
    try {
      const [mons, wins] = await api.refreshCaptureSources();
      setMonitors(mons);
      setWindows(wins);
      await refreshAudioDeviceList();
      await refreshPreviewSnapshot();
    } catch (err: any) {
      setBanner({ type: "error", text: String(err) });
    }
  };

  // Sample live audio levels while the Options drawer is open so user can verify their headphone & mic
  useEffect(() => {
    if (recStatus.state !== "idle" || !showAdvancedOptions || activeTab !== "record") {
      return;
    }
    let cancelled = false;
    const sampleOnce = async () => {
      if (document.visibilityState !== "visible") return;
      try {
        const levels = await api.sampleAudioLevels(
          isMicEnabled ? micDeviceId : null,
          isSystemAudioEnabled ? sysDeviceId : null,
          micVolume,
          sysVolume
        );
        if (!cancelled) {
          setIdleAudioLevels(levels);
        }
      } catch (_) {}
    };
    sampleOnce();
    const timer = setInterval(sampleOnce, 650);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [
    recStatus.state,
    showAdvancedOptions,
    activeTab,
    isMicEnabled,
    isSystemAudioEnabled,
    micDeviceId,
    sysDeviceId,
    micVolume,
    sysVolume,
  ]);

  const handleRenameSubmit = async (id: string) => {
    try {
      await api.renameRecording(id, renameValue);
      const list = await api.getRecordings();
      setRecordings(list);
      setRenamingId(null);
      setBanner({ type: "success", text: "Video renamed." });
    } catch (err: any) {
      setBanner({ type: "error", text: String(err) });
    }
  };

  const handleDeleteConfirm = async (id: string) => {
    try {
      await api.deleteRecording(id);
      const list = await api.getRecordings();
      setRecordings(list);
      if (selectedForExport?.id === id) {
        setSelectedForExport(list[0] || null);
      }
      setConfirmDeleteId(null);
      setBanner({ type: "info", text: "Video deleted." });
    } catch (err: any) {
      setBanner({ type: "error", text: String(err) });
    }
  };

  const handleSaveSettings = async (updated: AppSettings) => {
    try {
      const saved = await api.saveSettings(updated);
      setSettings(saved);
      setOutputDir(saved.output_directory);
      setBanner({ type: "success", text: "Settings saved." });
    } catch (err: any) {
      setBanner({ type: "error", text: String(err) });
    }
  };

  const filteredRecordings = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return recordings;
    return recordings.filter((r) => r.filename.toLowerCase().includes(q));
  }, [recordings, searchQuery]);

  const totalRecordingsBytes = useMemo(
    () => recordings.reduce((sum, r) => sum + r.file_size_bytes, 0),
    [recordings]
  );

  const isRecActive = recStatus.state === "recording" || recStatus.state === "paused";
  const sysDevices = audioDevices.filter((d) => d.kind === "system");
  const micDevices = audioDevices.filter((d) => d.kind === "microphone");
  const defaultSysDevice = sysDevices.find((d) => d.is_default) || sysDevices[0];
  const defaultMicDevice = micDevices.find((d) => d.is_default) || micDevices[0];
  const activeSysName =
    sysDevices.find((d) => d.id === sysDeviceId)?.name ||
    defaultSysDevice?.name ||
    "Default Speaker";
  const activeMicName =
    micDevices.find((d) => d.id === micDeviceId)?.name ||
    defaultMicDevice?.name ||
    "Default Mic";
  const activeMicLevel = isRecActive ? recStatus.mic_level : idleAudioLevels.mic_level;
  const activeSysLevel = isRecActive ? recStatus.system_level : idleAudioLevels.system_level;

  const micOnNow = isRecActive
    ? recStatus.has_mic_audio && !micMutedLive
    : isMicEnabled;
  const sysOnNow = isRecActive
    ? recStatus.has_system_audio && !sysMutedLive
    : isSystemAudioEnabled;

  pttAudioRef.current = {
    isRecActive,
    hasMic: recStatus.has_mic_audio,
    sysVol: sysVolume,
    micVol: micVolume,
    sysMuted: sysMutedLive,
  };

  return (
    <div className="flex h-screen w-screen bg-[#0b0b0d] text-zinc-100 select-none overflow-hidden">
      {/* Minimal Left Sidebar (Linear / Raycast Native Desktop Style) */}
      <aside className="w-[188px] shrink-0 bg-[#111114] border-r border-[#222227] flex flex-col justify-between p-3">
        <div className="space-y-5">
          {/* Brand */}
          <div className="flex items-center gap-2.5 px-2 pt-1">
            <img
              src="/logo.png"
              alt="Recora"
              className="w-7 h-7 rounded-lg object-contain ring-1 ring-white/10"
            />
            <span className="font-semibold text-sm tracking-tight text-white">
              Recora
            </span>
          </div>

          {/* Primary Navigation */}
          <nav className="space-y-1">
            <button
              onClick={() => setActiveTab("record")}
              className={`w-full flex items-center gap-2.5 px-2.5 py-2 rounded-lg text-[13px] font-medium transition ${
                activeTab === "record"
                  ? "bg-[#222228] text-white"
                  : "text-zinc-400 hover:text-zinc-100 hover:bg-[#1a1a1f]"
              }`}
            >
              <Video className="w-4 h-4 shrink-0" />
              <span>Record</span>
              {isRecActive && (
                <span
                  className={`ml-auto w-2 h-2 rounded-full ${
                    recStatus.state === "paused"
                      ? "bg-amber-400"
                      : "bg-rose-500 animate-record-dot"
                  }`}
                />
              )}
            </button>

            <button
              onClick={() => setActiveTab("videos")}
              className={`w-full flex items-center gap-2.5 px-2.5 py-2 rounded-lg text-[13px] font-medium transition ${
                activeTab === "videos" || activeTab === "export"
                  ? "bg-[#222228] text-white"
                  : "text-zinc-400 hover:text-zinc-100 hover:bg-[#1a1a1f]"
              }`}
            >
              <Film className="w-4 h-4 shrink-0" />
              <span>Videos</span>
              {recordings.length > 0 && (
                <span className="ml-auto px-1.5 py-0.5 rounded bg-[#2a2a32] text-[10px] font-mono text-zinc-300 tabular-nums">
                  {recordings.length}
                </span>
              )}
            </button>

            <button
              onClick={() => setActiveTab("edit")}
              className={`w-full flex items-center gap-2.5 px-2.5 py-2 rounded-lg text-[13px] font-medium transition ${
                activeTab === "edit"
                  ? "bg-[#222228] text-white"
                  : "text-zinc-400 hover:text-zinc-100 hover:bg-[#1a1a1f]"
              }`}
            >
              <Clapperboard className="w-4 h-4 shrink-0" />
              <span>Video Edit</span>
            </button>

            <button
              onClick={() => setActiveTab("settings")}
              className={`w-full flex items-center gap-2.5 px-2.5 py-2 rounded-lg text-[13px] font-medium transition ${
                activeTab === "settings"
                  ? "bg-[#222228] text-white"
                  : "text-zinc-400 hover:text-zinc-100 hover:bg-[#1a1a1f]"
              }`}
            >
              <SettingsIcon className="w-4 h-4 shrink-0" />
              <span>Settings</span>
            </button>
          </nav>
        </div>

        {/* Bottom Utility Actions */}
        <div className="space-y-2 pt-3 border-t border-[#222227]">
          {isRecActive && (
            <div className="px-2.5 py-2 rounded-lg bg-[#19191d] border border-[#2a2a31] flex items-center justify-between">
              <div className="flex items-center gap-1.5">
                <span
                  className={`w-2 h-2 rounded-full ${
                    recStatus.state === "paused"
                      ? "bg-amber-400"
                      : "bg-rose-500 animate-record-dot"
                  }`}
                />
                <span className="text-[11px] font-medium text-zinc-300">
                  {recStatus.state === "paused" ? "Paused" : "Live"}
                </span>
              </div>
              <span className="text-xs font-mono font-semibold text-white tabular-nums">
                {formatDuration(recStatus.elapsed_seconds)}
              </span>
            </div>
          )}

          <button
            onClick={() => outputDir && api.openOutputFolder(outputDir)}
            className="w-full flex items-center gap-2 px-2.5 py-2 rounded-lg text-xs text-zinc-400 hover:text-zinc-100 hover:bg-[#1a1a1f] transition"
            title="Open saved videos folder"
          >
            <FolderOpen className="w-3.5 h-3.5 shrink-0" />
            <span>Open Folder</span>
          </button>

          <div className="px-2.5 text-[10px] font-mono text-zinc-600">
            v{APP_VERSION}
          </div>
        </div>
      </aside>

      {/* Main Content Area */}
      <main className="flex-1 flex flex-col min-h-0 px-6 py-5 overflow-hidden">
        {/* Update Available Banner */}
        {updateInfo && (
          <div className="mb-3 px-3.5 py-2 rounded-lg border bg-sky-950/40 border-sky-500/35 text-sky-100 text-xs flex items-center justify-between gap-3 shrink-0 animate-fade-in">
            <span>
              New version <strong className="font-mono">{updateInfo.tag}</strong> is available on GitHub (current: v{APP_VERSION}).
            </span>
            <div className="flex items-center gap-2 shrink-0">
              <a
                href={updateInfo.url}
                target="_blank"
                rel="noreferrer"
                className="px-2.5 py-1 rounded-md bg-sky-500 hover:bg-sky-400 text-black font-semibold"
              >
                Download
              </a>
              <button
                onClick={() => setUpdateInfo(null)}
                className="text-sky-300 hover:text-white px-1"
              >
                ✕
              </button>
            </div>
          </div>
        )}

        {/* Low Disk Space Warning Banner */}
        {performance.free_disk_gb > 0 && performance.free_disk_gb < 2.0 && (
          <div className="mb-3 px-3.5 py-2 rounded-lg border bg-amber-950/40 border-amber-500/35 text-amber-100 text-xs flex items-center gap-2 shrink-0 animate-fade-in">
            <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0" />
            <span>
              Low disk space: only{" "}
              <strong className="font-mono tabular-nums">
                {performance.free_disk_gb.toFixed(1)} GB
              </strong>{" "}
              free in your recordings folder.
            </span>
          </div>
        )}

        {/* Crash Recovery Banner */}
        {recoverableIds.length > 0 && !isRecActive && (
          <div className="mb-3 px-3.5 py-2.5 rounded-lg border bg-amber-950/40 border-amber-500/35 text-amber-100 text-xs flex items-center justify-between gap-3 shrink-0 animate-fade-in">
            <div className="flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0" />
              <span>
                Found {recoverableIds.length} interrupted recording
                {recoverableIds.length > 1 ? "s" : ""} from a previous session.
              </span>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button
                disabled={isRecovering}
                onClick={async () => {
                  const id = recoverableIds[0];
                  setIsRecovering(true);
                  try {
                    const item = await api.recoverRecording(id);
                    const updated = await api.getRecordings();
                    setRecordings(updated);
                    setRecoverableIds((prev) => prev.filter((x) => x !== id));
                    setSelectedForExport(item);
                    setBanner({
                      type: "success",
                      text: `Recovered "${item.filename}" (${formatBytes(item.file_size_bytes)})`,
                    });
                  } catch (err: any) {
                    setBanner({ type: "error", text: String(err) });
                  } finally {
                    setIsRecovering(false);
                  }
                }}
                className="px-3 py-1 rounded-md bg-amber-500 hover:bg-amber-400 text-black font-semibold disabled:opacity-50"
              >
                {isRecovering ? "Recovering..." : "Recover"}
              </button>
              <button
                disabled={isRecovering}
                onClick={async () => {
                  const id = recoverableIds[0];
                  await api.discardRecoverableRecording(id).catch(() => {});
                  setRecoverableIds((prev) => prev.filter((x) => x !== id));
                }}
                className="px-2.5 py-1 rounded-md bg-[#1f1f24] hover:bg-[#2a2a32] text-zinc-300"
              >
                Discard
              </button>
            </div>
          </div>
        )}

        {/* Clean Notification Toast / Banner */}
        {(banner || recStatus.warning) && (
          <div
            className={`mb-3.5 px-3.5 py-2 rounded-lg border text-xs flex items-center justify-between gap-3 shrink-0 animate-fade-in ${
              banner?.type === "error"
                ? "bg-rose-950/50 border-rose-500/30 text-rose-100"
                : banner?.type === "success"
                ? "bg-emerald-950/50 border-emerald-500/30 text-emerald-100"
                : "bg-amber-950/50 border-amber-500/30 text-amber-100"
            }`}
          >
            <div className="flex items-center gap-2">
              {banner?.type === "success" ? (
                <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
              ) : (
                <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0" />
              )}
              <span>{recStatus.warning || banner?.text}</span>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              {banner?.type === "success" && selectedForExport && (
                <>
                  <button
                    onClick={() => api.openRecordingFile(selectedForExport.id)}
                    className="px-2.5 py-1 rounded-lg bg-surface-800 hover:bg-surface-700 text-white font-medium"
                  >
                    Play Video
                  </button>
                  <button
                    onClick={() => {
                      setBanner(null);
                      setActiveTab("export");
                    }}
                    className="px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-medium"
                  >
                    Compress / Export
                  </button>
                  {markers.length > 0 && (
                    <button
                      onClick={async () => {
                        const text = formatYouTubeChapters(markers);
                        try {
                          await navigator.clipboard.writeText(text);
                          setBanner({
                            type: "info",
                            text: `Copied ${markers.length} chapter marker${markers.length > 1 ? "s" : ""} for YouTube!`,
                          });
                        } catch {
                          setBanner({ type: "info", text });
                        }
                      }}
                      className="px-2.5 py-1 rounded-lg bg-sky-600 hover:bg-sky-500 text-white font-medium"
                      title="Copy timestamped markers in YouTube chapter format"
                    >
                      Copy Chapters ({markers.length})
                    </button>
                  )}
                </>
              )}
              <button
                onClick={() => setBanner(null)}
                className="text-slate-400 hover:text-white px-1"
              >
                ✕
              </button>
            </div>
          </div>
        )}

        {/* ==================== TAB 1: RECORD (ULTRA SIMPLE & CLEAN) ==================== */}
        {activeTab === "record" && (
          <div className="flex-1 flex flex-col gap-3.5 min-h-0 animate-fade-in">
            {/* Single Compact Source Row: Mode Switch + Source Picker + Refresh */}
            <div className="flex flex-wrap items-center justify-between gap-2.5 panel rounded-xl p-2 shrink-0">
              <div className="flex items-center gap-0.5 bg-[#0e0e11] p-1 rounded-lg border border-[#222227] shrink-0">
                {[
                  { id: "display" as const, title: "Screen", icon: Monitor },
                  { id: "window" as const, title: "Window", icon: AppWindow },
                  { id: "region" as const, title: "Area", icon: Crop },
                ].map((item) => {
                  const Icon = item.icon;
                  const active = mode === item.id;
                  return (
                    <button
                      key={item.id}
                      disabled={isRecActive}
                      onClick={() => {
                        setMode(item.id);
                        api
                          .getSourcePreview(
                            item.id,
                            selectedMonitorHandle,
                            selectedWindowHwnd,
                            region
                          )
                          .then(setPreviewDataUrl)
                          .catch(() => {});
                      }}
                      className={`flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium transition ${
                        active
                          ? "bg-[#26262e] text-white"
                          : "text-zinc-400 hover:text-zinc-100"
                      } disabled:opacity-50`}
                    >
                      <Icon className="w-3.5 h-3.5" />
                      <span>{item.title}</span>
                    </button>
                  );
                })}
              </div>

              <div className="flex items-center gap-2 flex-1 min-w-[200px]">
                {mode === "display" && (
                  <CustomSelect
                    disabled={isRecActive}
                    value={selectedMonitorHandle ?? 0}
                    className="flex-1 max-w-md min-w-[180px]"
                    onChange={(h) => {
                      const handle = Number(h);
                      setSelectedMonitorHandle(handle);
                      api
                        .getSourcePreview("display", handle, null, null)
                        .then(setPreviewDataUrl)
                        .catch(() => {});
                    }}
                    options={monitors.map((m) => ({
                      value: m.handle,
                      label: `${m.name} (${m.width}×${m.height})`,
                    }))}
                  />
                )}

                {mode === "window" && (
                  <>
                    <CustomSelect
                      disabled={isRecActive}
                      value={selectedWindowHwnd ?? 0}
                      className="flex-1 min-w-[180px]"
                      onChange={(h) => {
                        const hwnd = Number(h);
                        setSelectedWindowHwnd(hwnd);
                        api
                          .getSourcePreview("window", null, hwnd, null)
                          .then(setPreviewDataUrl)
                          .catch((err) =>
                            setBanner({ type: "error", text: String(err) })
                          );
                      }}
                      options={windows.map((w) => ({
                        value: w.hwnd,
                        label: `${w.title}${w.is_minimized ? " [Minimized]" : ""}`,
                        sublabel: w.process_name,
                        disabled: w.is_protected,
                      }))}
                    />
                    <span
                      className="hidden sm:inline-flex items-center px-2 py-1 rounded-md bg-emerald-950/50 border border-emerald-500/30 text-[10px] font-medium text-emerald-300 shrink-0"
                      title="Only audio from this selected application window will be recorded (Windows 10/11 Process Loopback)"
                    >
                      App audio only
                    </span>
                  </>
                )}

                {mode === "region" && (
                  <div className="flex items-center gap-2">
                    <button
                      disabled={isRecActive}
                      onClick={() =>
                        api.openRegionSelectorOverlay(selectedMonitorHandle)
                      }
                      className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-xs font-medium transition disabled:opacity-50"
                    >
                      <Crosshair className="w-3.5 h-3.5" />
                      Select Area
                    </button>
                    <span className="text-xs font-mono text-slate-300 bg-surface-800 px-2.5 py-1.5 rounded-xl border border-slate-700">
                      {region.width}×{region.height}
                    </span>
                  </div>
                )}
              </div>

              <button
                onClick={async () => {
                  const next = !keysOpen;
                  try {
                    const opened = await api.toggleKeystrokeOverlay(next);
                    setKeysOpen(opened);
                  } catch (err: any) {
                    setBanner({ type: "error", text: String(err) });
                  }
                }}
                className={`px-2.5 py-2 rounded-xl border text-xs font-medium flex items-center gap-1.5 shrink-0 transition ${
                  keysOpen
                    ? "bg-sky-950/50 border-sky-500/40 text-sky-300"
                    : "bg-surface-800 hover:bg-surface-700 border-slate-700 text-slate-300"
                }`}
                title="Toggle floating live keystroke & mouse click overlay"
              >
                <Keyboard className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">Keys</span>
              </button>

              <button
                onClick={async () => {
                  const next = !drawOpen;
                  try {
                    const opened = await api.toggleDrawOverlay(next);
                    setDrawOpen(opened);
                  } catch (err: any) {
                    setBanner({ type: "error", text: String(err) });
                  }
                }}
                className={`px-2.5 py-2 rounded-xl border text-xs font-medium flex items-center gap-1.5 shrink-0 transition ${
                  drawOpen
                    ? "bg-amber-950/50 border-amber-500/40 text-amber-300"
                    : "bg-surface-800 hover:bg-surface-700 border-slate-700 text-slate-300"
                }`}
                title="Toggle fullscreen screen drawing & annotation overlay (Esc to close)"
              >
                <PenTool className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">Draw</span>
              </button>

              <button
                onClick={async () => {
                  const next = !webcamOpen;
                  try {
                    const opened = await api.toggleWebcamOverlay(next);
                    setWebcamOpen(opened);
                  } catch (err: any) {
                    setBanner({ type: "error", text: String(err) });
                  }
                }}
                className={`px-2.5 py-2 rounded-xl border text-xs font-medium flex items-center gap-1.5 shrink-0 transition ${
                  webcamOpen
                    ? "bg-emerald-950/50 border-emerald-500/40 text-emerald-300"
                    : "bg-surface-800 hover:bg-surface-700 border-slate-700 text-slate-300"
                }`}
                title="Toggle floating draggable webcam PiP bubble"
              >
                <Video className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">Cam</span>
              </button>

              <button
                disabled={isTakingShot || isRecActive}
                onClick={async () => {
                  setIsTakingShot(true);
                  try {
                    const [savedPath, sz] = await api.takeScreenshot(
                      mode,
                      selectedMonitorHandle,
                      selectedWindowHwnd,
                      mode === "region" ? region : null
                    );
                    const name = savedPath.split(/[\\/]/).pop() || savedPath;
                    setBanner({
                      type: "success",
                      text: `Screenshot saved: ${name} (${formatBytes(sz)})`,
                    });
                  } catch (err: any) {
                    setBanner({ type: "error", text: String(err) });
                  } finally {
                    setIsTakingShot(false);
                  }
                }}
                className="p-2 rounded-xl bg-surface-800 hover:bg-surface-700 border border-slate-700 text-slate-300 shrink-0 disabled:opacity-40"
                title="Take instant screenshot"
              >
                <Camera className="w-3.5 h-3.5" />
              </button>

              <button
                onClick={handleRefreshSources}
                className="p-2 rounded-xl bg-surface-800 hover:bg-surface-700 border border-slate-700 text-slate-300 shrink-0"
                title="Refresh preview"
              >
                <RefreshCw className="w-3.5 h-3.5" />
              </button>
            </div>

            {/* Center: Clean Studio Screen Preview */}
            <div
              className={`relative flex-1 rounded-xl overflow-hidden flex items-center justify-center min-h-[200px] transition-all duration-200 ${
                recStatus.state === "recording"
                  ? "bg-[#0e0e11] border-2 border-rose-500/80"
                  : recStatus.state === "paused"
                  ? "bg-[#0e0e11] border-2 border-amber-400/75"
                  : "panel"
              }`}
            >
              {isRecActive && (
                <div
                  className={`absolute top-3 left-3 z-10 flex items-center gap-2 px-3 py-1 rounded-full text-[11px] font-semibold tracking-wide backdrop-blur-md border ${
                    recStatus.state === "paused"
                      ? "bg-amber-500/20 border-amber-400/40 text-amber-200"
                      : "bg-rose-500/20 border-rose-400/40 text-rose-100"
                  }`}
                >
                  <span
                    className={`w-2 h-2 rounded-full ${
                      recStatus.state === "paused"
                        ? "bg-amber-400"
                        : "bg-rose-500 animate-record-dot"
                    }`}
                  />
                  <span>{recStatus.state === "paused" ? "PAUSED" : "REC • LIVE"}</span>
                </div>
              )}
              <div className="absolute bottom-3 right-3 z-10 flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setLivePreviewEnabled((v) => !v)}
                  className={`flex items-center gap-1.5 px-2.5 py-1 rounded-full backdrop-blur-md border text-[10px] font-medium transition ${
                    livePreviewEnabled
                      ? "bg-black/60 border-emerald-500/35 text-emerald-300"
                      : "bg-black/60 border-white/10 text-zinc-400 hover:text-white"
                  }`}
                  title={livePreviewEnabled ? "Pause auto live preview to save CPU" : "Enable auto live preview"}
                >
                  <span
                    className={`w-1.5 h-1.5 rounded-full ${
                      livePreviewEnabled ? "bg-emerald-400 animate-pulse" : "bg-zinc-500"
                    }`}
                  />
                  <span>{livePreviewEnabled ? "Live" : "Paused"}</span>
                </button>
                <div className="px-2.5 py-1 rounded-full bg-black/55 backdrop-blur-md border border-white/10 text-[10px] font-mono text-slate-300">
                  {resolution === "source" ? "Original" : resolution.toUpperCase()} • {fps} FPS
                </div>
              </div>
              {previewDataUrl ? (
                <img
                  src={previewDataUrl}
                  alt="Screen Preview"
                  className="max-h-full max-w-full object-contain p-2.5 rounded-xl drop-shadow-2xl"
                />
              ) : (
                <div className="text-xs text-slate-500 flex flex-col items-center gap-2.5">
                  <div className="w-12 h-12 rounded-2xl bg-white/[0.04] border border-white/[0.07] flex items-center justify-center">
                    <Monitor className="w-6 h-6 text-slate-500" />
                  </div>
                  <span>Click refresh to load screen preview</span>
                </div>
              )}
            </div>

            {/* Bottom Essential Control Dock */}
            <div className="panel rounded-xl px-4 py-3 space-y-3 shrink-0">
              <div className="flex flex-wrap items-center justify-between gap-3">
                {/* Left: Live Audio Toggles (work DURING recording!) + Options */}
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    disabled={isRecActive && !recStatus.has_system_audio}
                    onClick={toggleSystemAudio}
                    className={`flex items-center gap-2 px-3 py-2 rounded-lg border text-xs font-medium transition ${
                      sysOnNow
                        ? "bg-[#1f1f26] border-[#383842] text-white hover:bg-[#272730]"
                        : "bg-[#141418] border-[#24242a] text-zinc-500 hover:text-zinc-300"
                    } disabled:opacity-40 disabled:cursor-not-allowed`}
                    title={
                      isRecActive
                        ? recStatus.has_system_audio
                          ? sysMutedLive
                            ? "Click to unmute PC Sound live"
                            : "Click to mute PC Sound live"
                          : "Start recording with PC Sound enabled to mute/unmute live"
                        : `PC Sound: ${activeSysName}`
                    }
                  >
                    {sysOnNow ? (
                      <Volume2 className="w-4 h-4 text-sky-400 shrink-0" />
                    ) : (
                      <VolumeX className="w-4 h-4 text-zinc-500 shrink-0" />
                    )}
                    <span>{isRecActive ? (sysOnNow ? "PC Sound" : "PC Muted") : `PC ${sysOnNow ? "On" : "Off"}`}</span>
                    {sysOnNow && isRecActive && (
                      <AudioMeterBars level={activeSysLevel} color="blue" />
                    )}
                  </button>

                  <button
                    disabled={isRecActive && !recStatus.has_mic_audio}
                    onClick={toggleMicAudio}
                    className={`flex items-center gap-2 px-3 py-2 rounded-lg border text-xs font-medium transition ${
                      micOnNow
                        ? "bg-[#1f1f26] border-[#383842] text-white hover:bg-[#272730]"
                        : isRecActive && recStatus.has_mic_audio
                        ? "bg-rose-950/40 border-rose-500/40 text-rose-300 hover:bg-rose-950/60"
                        : "bg-[#141418] border-[#24242a] text-zinc-500 hover:text-zinc-300"
                    } disabled:opacity-40 disabled:cursor-not-allowed`}
                    title={
                      isRecActive
                        ? recStatus.has_mic_audio
                          ? micMutedLive
                            ? "Click to unmute Microphone live (instant, no disconnect)"
                            : "Click to mute Microphone live"
                          : "Start recording with Mic enabled to mute/unmute live"
                        : `Microphone: ${activeMicName}`
                    }
                  >
                    {micOnNow ? (
                      <Mic className="w-4 h-4 text-emerald-400 shrink-0" />
                    ) : (
                      <MicOff
                        className={`w-4 h-4 shrink-0 ${
                          isRecActive && recStatus.has_mic_audio
                            ? "text-rose-400"
                            : "text-zinc-500"
                        }`}
                      />
                    )}
                    <span>{isRecActive ? (micOnNow ? "Mic Live" : "Mic Muted") : `Mic ${micOnNow ? "On" : "Off"}`}</span>
                    {micOnNow && isRecActive && (
                      <AudioMeterBars level={activeMicLevel} color="emerald" />
                    )}
                  </button>

                  <button
                    onClick={() => {
                      refreshAudioDeviceList();
                      setShowAdvancedOptions(!showAdvancedOptions);
                    }}
                    className={`flex items-center gap-1.5 px-3 py-2 rounded-lg border text-xs transition ${
                      showAdvancedOptions
                        ? "bg-[#24242c] border-[#3a3a45] text-white"
                        : "btn-ghost"
                    }`}
                    title="More recording options"
                  >
                    <SlidersHorizontal className="w-3.5 h-3.5" />
                    <span>Options</span>
                    {showAdvancedOptions ? (
                      <ChevronUp className="w-3.5 h-3.5" />
                    ) : (
                      <ChevronDown className="w-3.5 h-3.5" />
                    )}
                  </button>
                </div>

                {/* Right: Primary Record / Stop Button */}
                <div className="flex items-center gap-3 ml-auto">
                  {!isRecActive ? (
                    <button
                      disabled={isStarting}
                      onClick={handleStartRecording}
                      className="btn-record flex items-center gap-2.5 px-7 py-2.5 rounded-xl disabled:opacity-60 text-white font-semibold text-sm transition-all duration-150 active:scale-[0.97]"
                    >
                      <span className="w-2.5 h-2.5 rounded-full bg-white shadow-sm animate-pulse" />
                      {isStarting
                        ? "Starting..."
                        : `Start Recording`}
                      <span className="ml-1 px-1.5 py-0.5 rounded bg-white/15 text-[10px] font-mono font-medium">
                        {settings?.shortcuts.start_stop || "F9"}
                      </span>
                    </button>
                  ) : (
                    <div className="flex items-center gap-2.5">
                      <div className="px-3.5 py-1.5 rounded-xl bg-black/45 border border-white/10 font-mono text-base font-bold text-white tabular-nums">
                        {formatDuration(recStatus.elapsed_seconds)}
                      </div>

                      <button
                        disabled={isStopping}
                        onClick={() => {
                          const sec = Math.max(0, Math.floor(recStatus.elapsed_seconds));
                          setMarkers((prev) => [...prev, sec]);
                          setBanner({
                            type: "info",
                            text: `Chapter marker added at ${formatDuration(sec).split(".")[0]}`,
                          });
                        }}
                        className="flex items-center gap-1 px-2.5 py-2.5 rounded-xl bg-white/[0.06] hover:bg-white/[0.12] disabled:opacity-50 border border-white/10 text-zinc-200 text-xs transition"
                        title="Add timestamped chapter marker"
                      >
                        <Flag className="w-3.5 h-3.5 text-sky-400" />
                        {markers.length > 0 && (
                          <span className="font-mono text-[11px]">{markers.length}</span>
                        )}
                      </button>

                      <button
                        disabled={isStopping}
                        onClick={handlePauseOrResume}
                        className="flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-white/[0.06] hover:bg-white/[0.12] disabled:opacity-50 border border-white/10 text-slate-100 text-xs font-semibold transition active:scale-[0.98]"
                      >
                        {recStatus.state === "paused" ? (
                          <>
                            <Play className="w-4 h-4 text-emerald-400 fill-current" />
                            Resume
                          </>
                        ) : (
                          <>
                            <Pause className="w-4 h-4 text-amber-400" />
                            Pause
                          </>
                        )}
                      </button>

                      <button
                        disabled={isStopping}
                        onClick={handleStopRecording}
                        className="btn-record flex items-center gap-2 px-5 py-2.5 rounded-xl disabled:opacity-60 text-white text-xs font-semibold transition active:scale-[0.98]"
                      >
                        <Square className="w-3.5 h-3.5 fill-current" />
                        {isStopping ? "Saving..." : "Stop & Save"}
                      </button>
                    </div>
                  )}
                </div>
              </div>

              {/* Collapsible Audio Device & Quality Options Drawer */}
              {showAdvancedOptions && (
                <div className="pt-3 border-t border-white/[0.07] grid grid-cols-1 sm:grid-cols-3 gap-4 text-xs animate-fade-in">
                  {/* Microphone Device & Volume */}
                  <div className="space-y-1.5">
                    <div className="flex justify-between items-center text-slate-400">
                      <span>Microphone Device ({micDevices.length})</span>
                      <span className="font-mono text-emerald-400">
                        Vol: {Math.round(micVolume * 100)}%
                      </span>
                    </div>
                    <select
                      disabled={isRecActive || !isMicEnabled}
                      value={micDeviceId || ""}
                      onFocus={refreshAudioDeviceList}
                      onMouseDown={refreshAudioDeviceList}
                      onChange={(e) => setMicDeviceId(e.target.value || null)}
                      className="w-full px-2.5 py-1.5 rounded-lg bg-surface-800 border border-slate-700 text-slate-200 disabled:opacity-50"
                    >
                      <option value="">
                        Auto / Default ({defaultMicDevice ? defaultMicDevice.name : "All Active Mics"})
                      </option>
                      {micDevices.map((d) => (
                        <option key={d.id} value={d.id}>
                          {d.name}
                          {d.is_default ? " ★ Active" : ""}
                        </option>
                      ))}
                    </select>
                    <div className="flex items-center gap-2">
                    <CustomSlider
                      min={0}
                      max={2}
                      step={0.05}
                      accent="emerald"
                      disabled={!isMicEnabled}
                      value={micVolume}
                      onChange={(v) => handleVolumeChange(sysVolume, v)}
                    />
                      <div className="w-12 h-2 bg-surface-800 rounded-full overflow-hidden border border-slate-700">
                        <div
                          className="h-full bg-emerald-400 transition-all duration-150"
                          style={{
                            width: `${Math.min(100, Math.round(activeMicLevel * 100))}%`,
                          }}
                        />
                      </div>
                    </div>
                  </div>

                  {/* System Sound Device & Volume */}
                  <div className="space-y-1.5">
                    <div className="flex justify-between items-center text-slate-400">
                      <span>System Speaker / Headphones ({sysDevices.length})</span>
                      <span className="font-mono text-blue-400">
                        Vol: {Math.round(sysVolume * 100)}%
                      </span>
                    </div>
                    <CustomSelect
                      placement="up"
                      disabled={isRecActive || !isSystemAudioEnabled}
                      value={sysDeviceId || ""}
                      onOpen={refreshAudioDeviceList}
                      onChange={(val) => setSysDeviceId(val || null)}
                      options={[
                        {
                          value: "",
                          label: `Auto / Default (${defaultSysDevice ? defaultSysDevice.name : "All Speakers"})`,
                        },
                        ...sysDevices.map((d) => ({
                          value: d.id,
                          label: `${d.name}${d.is_default ? " ★" : ""}`,
                        })),
                      ]}
                    />
                    <div className="flex items-center gap-2">
                      <CustomSlider
                        min={0}
                        max={2}
                        step={0.05}
                        accent="blue"
                        disabled={!isSystemAudioEnabled}
                        value={sysVolume}
                        onChange={(v) => handleVolumeChange(v, micVolume)}
                      />
                      <div className="w-12 h-2 bg-surface-800 rounded-full overflow-hidden border border-slate-700">
                        <div
                          className="h-full bg-blue-400 transition-all duration-150"
                          style={{
                            width: `${Math.min(100, Math.round(activeSysLevel * 100))}%`,
                          }}
                        />
                      </div>
                    </div>
                  </div>

                  {/* Video Quality, Resolution, FPS & Toggles */}
                  <div className="space-y-2">
                    <div className="flex items-center justify-between text-slate-400">
                      <span>Video & Options</span>
                      <button
                        type="button"
                        onClick={refreshAudioDeviceList}
                        className="text-[11px] text-blue-400 hover:text-blue-300 flex items-center gap-1"
                        title="Refresh connected headphones and microphones"
                      >
                        <RefreshCw className="w-3 h-3" /> Refresh
                      </button>
                    </div>
                    <div className="space-y-1.5">
                      <SegmentedControl
                        disabled={isRecActive}
                        value={resolution}
                        onChange={setResolution}
                        options={[
                          { value: "source", label: "Src" },
                          { value: "720p", label: "720p" },
                          { value: "1080p", label: "1080p" },
                          { value: "1440p", label: "2K" },
                          { value: "2160p", label: "4K" },
                        ]}
                      />
                      <div className="flex items-center justify-between gap-2">
                        <SegmentedControl
                          disabled={isRecActive}
                          value={fps}
                          onChange={setFps}
                          options={[
                            { value: 15, label: "15" },
                            { value: 24, label: "24" },
                            { value: 30, label: "30" },
                            { value: 60, label: "60" },
                          ]}
                        />
                        <SegmentedControl
                          disabled={isRecActive}
                          value={countdownSeconds}
                          onChange={setCountdownSeconds}
                          options={[
                            { value: 0, label: "0s" },
                            { value: 3, label: "3s" },
                            { value: 5, label: "5s" },
                          ]}
                        />
                      </div>
                      <CustomSelect
                        placement="up"
                        disabled={isRecActive}
                        value={qualityPreset}
                        onChange={(val) => setQualityPreset(val as QualityPreset)}
                        options={[
                          { value: "high", label: "High Quality" },
                          { value: "balanced", label: "Balanced Size" },
                          { value: "compact", label: "Smaller Size" },
                          { value: "lossless", label: "Lossless" },
                        ]}
                      />
                      <CustomSelect
                        placement="up"
                        disabled={isRecActive}
                        value={autoStopMinutes}
                        onChange={(val) => setAutoStopMinutes(Number(val))}
                        options={[
                          { value: 0, label: "Auto-stop: Off" },
                          { value: 5, label: "Auto-stop: 5 min" },
                          { value: 15, label: "Auto-stop: 15 min" },
                          { value: 30, label: "Auto-stop: 30 min" },
                          { value: 60, label: "Auto-stop: 1 hour" },
                          { value: 120, label: "Auto-stop: 2 hours" },
                        ]}
                      />
                    </div>
                    <div className="pt-1 space-y-1.5 border-t border-[#24242b]">
                      <div className="flex items-center justify-between gap-2 text-zinc-300">
                        <span>Show mouse cursor</span>
                        <ToggleSwitch
                          disabled={isRecActive}
                          checked={captureCursor}
                          onChange={setCaptureCursor}
                        />
                      </div>
                      <div
                        className="flex items-center justify-between gap-2 text-zinc-300"
                        title="Save PC sound and Microphone on separate audio tracks for video editors."
                      >
                        <span className={!(isSystemAudioEnabled && isMicEnabled) ? "opacity-50" : ""}>
                          Separate PC & Mic tracks
                        </span>
                        <ToggleSwitch
                          color="emerald"
                          disabled={isRecActive || !(isSystemAudioEnabled && isMicEnabled)}
                          checked={separateAudioTracks}
                          onChange={setSeparateAudioTracks}
                        />
                      </div>
                      <div
                        className="flex items-center justify-between gap-2 text-zinc-300"
                        title="Applies FFmpeg high-pass + noise reduction to the Microphone track only."
                      >
                        <span className={!isMicEnabled ? "opacity-50" : ""}>
                          Mic noise suppression
                        </span>
                        <ToggleSwitch
                          color="emerald"
                          disabled={isRecActive || !isMicEnabled}
                          checked={micNoiseSuppression}
                          onChange={setMicNoiseSuppression}
                        />
                      </div>
                      <div
                        className="flex items-center justify-between gap-2 text-zinc-300"
                        title="Normalizes audio track loudness to YouTube/podcast standard (-16 LUFS)."
                      >
                        <span className={!(isMicEnabled || isSystemAudioEnabled) ? "opacity-50" : ""}>
                          Auto loudness
                        </span>
                        <ToggleSwitch
                          color="emerald"
                          disabled={isRecActive || !(isMicEnabled || isSystemAudioEnabled)}
                          checked={normalizeAudio}
                          onChange={setNormalizeAudio}
                        />
                      </div>
                    </div>
                    <div className="pt-1.5 flex flex-wrap gap-1">
                      <button
                        type="button"
                        disabled={isRecActive}
                        onClick={() => {
                          setResolution("1080p");
                          setFps(60);
                          setQualityPreset("high");
                          setAudioMode("system_and_mic");
                          setSeparateAudioTracks(true);
                          setBanner({ type: "info", text: "Preset applied: YouTube 1080p60" });
                        }}
                        className="px-2 py-1 rounded-md bg-[#1f1f26] hover:bg-[#2a2a33] border border-[#30303a] text-[10px] text-zinc-200 disabled:opacity-40"
                      >
                        YouTube 1080p60
                      </button>
                      <button
                        type="button"
                        disabled={isRecActive}
                        onClick={() => {
                          setResolution("source");
                          setFps(30);
                          setQualityPreset("balanced");
                          setAudioMode("system_and_mic");
                          setSeparateAudioTracks(true);
                          setMicNoiseSuppression(true);
                          setNormalizeAudio(true);
                          setCountdownSeconds(3);
                          setBanner({ type: "info", text: "Preset applied: Tutorial + Clear Voice" });
                        }}
                        className="px-2 py-1 rounded-md bg-[#1f1f26] hover:bg-[#2a2a33] border border-[#30303a] text-[10px] text-zinc-200 disabled:opacity-40"
                      >
                        Tutorial + Voice
                      </button>
                      <button
                        type="button"
                        disabled={isRecActive}
                        onClick={() => {
                          setResolution("720p");
                          setFps(30);
                          setQualityPreset("compact");
                          setBanner({ type: "info", text: "Preset applied: Compact 720p" });
                        }}
                        className="px-2 py-1 rounded-md bg-[#1f1f26] hover:bg-[#2a2a33] border border-[#30303a] text-[10px] text-zinc-200 disabled:opacity-40"
                      >
                        Compact 720p
                      </button>
                    </div>
                  </div>
                </div>
              )}
            </div>
          </div>
        )}

        {/* ==================== TAB 2: RECORDED VIDEOS LIBRARY ==================== */}
        {activeTab === "videos" && (
          <div className="h-full flex flex-col min-h-0 animate-fade-in">
            <div className="flex flex-wrap items-center justify-between gap-3 mb-4 shrink-0">
              <div>
                <h2 className="text-base font-bold text-slate-100 flex items-center gap-2">
                  <span>Saved Videos</span>
                  <span className="px-2 py-0.5 rounded-full bg-white/[0.06] border border-white/[0.08] text-[11px] font-mono text-slate-300 tabular-nums">
                    {recordings.length} • {formatBytes(totalRecordingsBytes)}
                  </span>
                </h2>
                <p className="text-xs text-slate-400 truncate max-w-lg">
                  {outputDir}
                </p>
              </div>

              <div className="flex items-center gap-2">
                {recordings.length > 0 && (
                  <input
                    type="text"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Search videos..."
                    className="w-44 px-3 py-1.5 rounded-xl bg-white/[0.05] border border-white/[0.08] text-xs text-slate-100 placeholder:text-slate-500"
                  />
                )}
                {recordings.length >= 2 && (
                  <button
                    disabled={isMerging}
                    onClick={async () => {
                      const ids =
                        selectedMergeIds.length >= 2
                          ? selectedMergeIds
                          : [recordings[1].id, recordings[0].id];
                      setIsMerging(true);
                      try {
                        const merged = await api.mergeRecordings(ids);
                        setRecordings((prev) => [merged, ...prev]);
                        setSelectedMergeIds([]);
                        setBanner({
                          type: "success",
                          text: `Merged ${ids.length} videos: ${merged.filename}`,
                        });
                      } catch (err: any) {
                        setBanner({ type: "error", text: String(err) });
                      } finally {
                        setIsMerging(false);
                      }
                    }}
                    className={`px-3 py-1.5 rounded-xl border text-xs font-medium disabled:opacity-40 transition ${
                      selectedMergeIds.length >= 2
                        ? "bg-blue-600 hover:bg-blue-500 border-blue-500 text-white"
                        : "bg-white/[0.06] hover:bg-white/[0.12] border-white/[0.08] text-slate-200"
                    }`}
                    title="Select 2+ videos or merge the 2 most recent recordings"
                  >
                    {isMerging
                      ? "Merging..."
                      : selectedMergeIds.length >= 2
                      ? `Merge Selected (${selectedMergeIds.length})`
                      : "Merge Latest 2"}
                  </button>
                )}
                <button
                  onClick={() => api.getRecordings().then(setRecordings)}
                  className="p-2 rounded-xl bg-white/[0.05] hover:bg-white/[0.1] border border-white/[0.08] text-xs text-slate-300"
                  title="Refresh list"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                </button>
                <button
                  onClick={() => outputDir && api.openOutputFolder(outputDir)}
                  className="px-3 py-1.5 rounded-xl bg-blue-500/15 hover:bg-blue-500/25 border border-blue-400/30 text-xs text-blue-200 font-medium flex items-center gap-1.5"
                >
                  <FolderOpen className="w-3.5 h-3.5" /> Explorer
                </button>
              </div>
            </div>

            {recordings.length === 0 ? (
              <div className="flex-1 glass-panel rounded-2xl flex flex-col items-center justify-center p-12 text-center">
                <Film className="w-12 h-12 text-slate-600 mb-3" />
                <h3 className="text-sm font-semibold text-slate-200">
                  No Videos Recorded Yet
                </h3>
                <p className="text-xs text-slate-400 max-w-xs mt-1 mb-4">
                  Your recorded screen videos will appear here automatically.
                </p>
                <button
                  onClick={() => setActiveTab("record")}
                  className="px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold"
                >
                  Record a Video
                </button>
              </div>
            ) : filteredRecordings.length === 0 ? (
              <div className="flex-1 glass-panel rounded-2xl flex flex-col items-center justify-center p-12 text-center">
                <Film className="w-10 h-10 text-slate-600 mb-3" />
                <h3 className="text-sm font-semibold text-slate-200">
                  No matching videos
                </h3>
                <p className="text-xs text-slate-400 mt-1 mb-4">
                  No recordings match "{searchQuery}".
                </p>
                <button
                  onClick={() => setSearchQuery("")}
                  className="px-4 py-1.5 rounded-xl bg-white/[0.06] hover:bg-white/[0.12] border border-white/10 text-slate-200 text-xs font-medium"
                >
                  Clear Search
                </button>
              </div>
            ) : (
              <div className="flex-1 overflow-y-auto grid content-start grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4 pr-1 pb-6">
                {filteredRecordings.map((rec) => (
                  <div
                    key={rec.id}
                    className="glass-panel rounded-2xl overflow-hidden flex flex-col justify-between hover:-translate-y-0.5 hover:border-white/20 hover:shadow-2xl transition-all duration-200 group"
                  >
                    <div>
                      <div className="aspect-video bg-black/50 relative overflow-hidden flex items-center justify-center border-b border-white/[0.06]">
                        {rec.thumbnail_data_url ? (
                          <img
                            src={rec.thumbnail_data_url}
                            alt={rec.filename}
                            className="w-full h-full object-cover transition-transform duration-300 group-hover:scale-[1.04]"
                          />
                        ) : (
                          <Film className="w-10 h-10 text-slate-700" />
                        )}
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            setSelectedMergeIds((prev) =>
                              prev.includes(rec.id)
                                ? prev.filter((id) => id !== rec.id)
                                : [...prev, rec.id]
                            );
                          }}
                          className={`absolute top-2 left-2 z-10 w-5 h-5 rounded border flex items-center justify-center text-[11px] font-bold transition ${
                            selectedMergeIds.includes(rec.id)
                              ? "bg-blue-600 border-blue-400 text-white"
                              : "bg-black/60 border-white/25 text-transparent hover:border-white/60"
                          }`}
                          title="Select for merging"
                        >
                          ✓
                        </button>
                        <div className="absolute bottom-2 right-2 px-2 py-0.5 rounded bg-black/80 text-[11px] font-mono text-white">
                          {formatDuration(rec.duration_seconds)}
                        </div>
                        <button
                          onClick={() => setPreviewVideo(rec)}
                          className="absolute inset-0 bg-black/40 opacity-0 group-hover:opacity-100 transition flex items-center justify-center"
                          title="Play inside Recora"
                        >
                          <div className="w-11 h-11 rounded-full bg-blue-600 text-white flex items-center justify-center shadow-lg">
                            <Play className="w-5 h-5 fill-current ml-0.5" />
                          </div>
                        </button>
                      </div>

                      <div className="p-3.5 space-y-1.5">
                        {renamingId === rec.id ? (
                          <div className="flex items-center gap-1.5">
                            <input
                              type="text"
                              value={renameValue}
                              onChange={(e) => setRenameValue(e.target.value)}
                              className="flex-1 px-2 py-1 rounded bg-surface-800 border border-blue-500 text-xs text-white"
                              autoFocus
                            />
                            <button
                              onClick={() => handleRenameSubmit(rec.id)}
                              className="px-2 py-1 rounded bg-blue-600 text-white text-xs font-medium"
                            >
                              Save
                            </button>
                            <button
                              onClick={() => setRenamingId(null)}
                              className="px-2 py-1 rounded bg-surface-800 text-slate-400 text-xs"
                            >
                              ✕
                            </button>
                          </div>
                        ) : (
                          <div
                            className="font-semibold text-xs text-slate-100 truncate"
                            title={rec.filename}
                          >
                            {rec.filename}
                          </div>
                        )}

                        <div className="flex items-center justify-between text-[11px] text-slate-400">
                          <span className="flex items-center gap-1.5">
                            {rec.width}×{rec.height} • {rec.fps} FPS
                            {rec.has_separate_audio_tracks && (
                              <span
                                className="px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 text-[10px] font-medium"
                                title="System Audio and Microphone are saved on separate tracks"
                              >
                                2 Audio Tracks
                              </span>
                            )}
                          </span>
                          <span className="font-mono text-emerald-400 font-medium">
                            {formatBytes(rec.file_size_bytes)}
                          </span>
                        </div>
                      </div>
                    </div>

                    <div className="px-3.5 py-2.5 bg-surface-850 border-t border-slate-800/80 flex items-center justify-between gap-1 text-xs">
                      <div className="flex items-center gap-1.5">
                        <button
                          onClick={() => setPreviewVideo(rec)}
                          className="px-3 py-1 rounded-lg bg-blue-600 hover:bg-blue-500 text-white font-medium flex items-center gap-1"
                        >
                          <Play className="w-3 h-3 fill-current" /> Play
                        </button>
                        <button
                          onClick={() => {
                            setSelectedForExport(rec);
                            setActiveTab("export");
                          }}
                          className="px-2.5 py-1 rounded-lg bg-surface-800 hover:bg-surface-700 text-slate-200 border border-slate-700 flex items-center gap-1"
                        >
                          <Sparkles className="w-3 h-3 text-emerald-400" /> Compress
                        </button>
                      </div>

                      <div className="flex items-center gap-1">
                        <button
                          onClick={() => {
                            editVideo(rec);
                          }}
                          className="p-1.5 rounded hover:bg-[#2a2a32] text-zinc-400 hover:text-zinc-100"
                          title="Edit in the video editor"
                        >
                          <Scissors className="w-3.5 h-3.5" />
                        </button>
                        <button
                          onClick={() => api.revealRecordingInFolder(rec.id)}
                          className="p-1.5 rounded hover:bg-surface-700 text-slate-400 hover:text-slate-100"
                          title="Show in folder"
                        >
                          <ExternalLink className="w-3.5 h-3.5" />
                        </button>
                        <button
                          onClick={() => {
                            setRenamingId(rec.id);
                            setRenameValue(rec.filename.replace(/\.[^.]+$/, ""));
                          }}
                          className="p-1.5 rounded hover:bg-surface-700 text-slate-400 hover:text-slate-100"
                          title="Rename"
                        >
                          <Edit3 className="w-3.5 h-3.5" />
                        </button>
                        {confirmDeleteId === rec.id ? (
                          <div className="flex items-center gap-1 bg-red-950/60 px-1.5 py-0.5 rounded border border-red-500/40">
                            <button
                              onClick={() => handleDeleteConfirm(rec.id)}
                              className="text-[11px] font-bold text-red-300 hover:text-white"
                            >
                              Delete
                            </button>
                            <button
                              onClick={() => setConfirmDeleteId(null)}
                              className="text-[11px] text-slate-400"
                            >
                              ✕
                            </button>
                          </div>
                        ) : (
                          <button
                            onClick={() => setConfirmDeleteId(rec.id)}
                            className="p-1.5 rounded hover:bg-red-500/20 text-slate-400 hover:text-red-300"
                            title="Delete"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* ==================== TAB 3: EXPORT & COMPRESSION ==================== */}
        {activeTab === "export" && (
          <div className="flex-1 flex flex-col min-h-0 gap-3">
            <div className="flex items-center justify-between shrink-0">
              <button
                onClick={() => setActiveTab("videos")}
                className="px-3 py-1.5 rounded-xl bg-surface-900 hover:bg-surface-800 border border-slate-800 text-xs text-slate-300 font-medium transition"
              >
                ← Back to Videos
              </button>
            </div>
            <div className="flex-1 min-h-0">
              <ExportView
                recordings={recordings}
                selectedRecording={selectedForExport}
                onSelectRecording={setSelectedForExport}
                capabilities={capabilities}
                exportProgress={exportProgress}
                onClearProgress={() => setExportProgress(null)}
              />
            </div>
          </div>
        )}

        {/* ==================== TAB 4: CLEAN SETTINGS ==================== */}
        {(activeTab === "edit" || editing) && (
          <Editor
            key={editor.key}
            initial={editor.recording}
            recordings={recordings}
            onOpenChange={setEditing}
            onClose={() => editVideo(null)}
            onExported={(saved) => setRecordings((prev) => [saved, ...prev])}
          />
        )}

        {activeTab === "settings" && settings && (
          <div className="max-w-2xl mx-auto w-full space-y-4 overflow-y-auto pr-1 pb-6 animate-fade-in">
            <div className="flex items-center justify-between">
              <div>
                <h2 className="text-base font-bold text-slate-100">Settings</h2>
                <p className="text-xs text-slate-400">
                  Customize save folder, keyboard shortcuts, and defaults
                </p>
              </div>
              <button
                onClick={() => handleSaveSettings(settings)}
                className="px-4 py-2 rounded-xl bg-gradient-to-b from-blue-500 to-blue-600 hover:from-blue-400 hover:to-blue-500 text-white text-xs font-semibold shadow-md shadow-blue-500/25 transition"
              >
                Save Changes
              </button>
            </div>

            {/* Save Folder */}
            <div className="glass-panel rounded-2xl p-4 space-y-3">
              <label className="block text-xs font-semibold text-slate-200">
                Where to Save Recordings
              </label>
              <div className="flex gap-2">
                <input
                  type="text"
                  value={settings.output_directory}
                  onChange={(e) =>
                    setSettings({ ...settings, output_directory: e.target.value })
                  }
                  className="flex-1 px-3 py-2 rounded-xl bg-surface-800 border border-slate-700 text-xs font-mono text-slate-100"
                />
                <button
                  onClick={async () => {
                    const chosen = await api.pickOutputFolder(
                      settings.output_directory
                    );
                    if (chosen) {
                      const next = { ...settings, output_directory: chosen };
                      setSettings(next);
                      handleSaveSettings(next);
                    }
                  }}
                  className="px-3.5 py-2 rounded-xl bg-white/[0.06] hover:bg-white/[0.12] border border-white/10 text-xs text-slate-200 flex items-center gap-1.5 transition"
                >
                  <FolderOpen className="w-3.5 h-3.5 text-blue-400" /> Browse
                </button>
              </div>
              <div className="pt-2 border-t border-[#242429] space-y-1.5">
                <label className="block text-[11px] font-medium text-zinc-400">
                  Filename Pattern (tokens: <span className="font-mono text-zinc-300">{"{date}"}</span>, <span className="font-mono text-zinc-300">{"{time}"}</span>, <span className="font-mono text-zinc-300">{"{mode}"}</span>, <span className="font-mono text-zinc-300">{"{fps}"}</span>, <span className="font-mono text-zinc-300">{"{res}"}</span>)
                </label>
                <input
                  type="text"
                  value={settings.filename_pattern ?? "Recora_{date}_{time}"}
                  onChange={(e) =>
                    setSettings({ ...settings, filename_pattern: e.target.value })
                  }
                  placeholder="Recora_{date}_{time}"
                  className="w-full px-3 py-2 rounded-xl bg-surface-800 border border-slate-700 text-xs font-mono text-slate-100"
                />
              </div>
            </div>

            {/* Keyboard Shortcuts */}
            <div className="glass-panel rounded-2xl p-4 space-y-3">
              <div className="text-xs font-semibold text-slate-200">
                Keyboard Shortcuts
              </div>
              <div className="grid grid-cols-2 gap-3 text-xs">
                <div>
                  <label className="block text-slate-400 mb-1">
                    Start / Stop Recording
                  </label>
                  <select
                    value={settings.shortcuts.start_stop}
                    onChange={(e) =>
                      setSettings({
                        ...settings,
                        shortcuts: {
                          ...settings.shortcuts,
                          start_stop: e.target.value,
                        },
                      })
                    }
                    className="w-full px-3 py-2 rounded-xl bg-surface-800 border border-slate-700 font-mono"
                  >
                    <option value="F9">F9</option>
                    <option value="F8">F8</option>
                    <option value="Ctrl+Shift+R">Ctrl+Shift+R</option>
                    <option value="Alt+F9">Alt+F9</option>
                  </select>
                </div>

                <div>
                  <label className="block text-slate-400 mb-1">
                    Pause / Resume Recording
                  </label>
                  <select
                    value={settings.shortcuts.pause_resume}
                    onChange={(e) =>
                      setSettings({
                        ...settings,
                        shortcuts: {
                          ...settings.shortcuts,
                          pause_resume: e.target.value,
                        },
                      })
                    }
                    className="w-full px-3 py-2 rounded-xl bg-surface-800 border border-slate-700 font-mono"
                  >
                    <option value="F10">F10</option>
                    <option value="F7">F7</option>
                    <option value="Ctrl+Shift+P">Ctrl+Shift+P</option>
                  </select>
                </div>
              </div>
              <div className="pt-2 border-t border-[#242429] flex flex-wrap items-center justify-between gap-3 text-xs">
                <div className="flex items-center gap-2.5 text-zinc-200">
                  <ToggleSwitch
                    color="emerald"
                    checked={settings.shortcuts.push_to_talk_enabled ?? false}
                    onChange={(next) =>
                      setSettings({
                        ...settings,
                        shortcuts: {
                          ...settings.shortcuts,
                          push_to_talk_enabled: next,
                        },
                      })
                    }
                  />
                  <span>Push-to-Talk (hold key to unmute mic)</span>
                </div>
                <div className="flex items-center gap-2">
                  <Kbd>{settings.shortcuts.push_to_talk_key ?? "F11"}</Kbd>
                  <SegmentedControl
                    disabled={!(settings.shortcuts.push_to_talk_enabled ?? false)}
                    value={settings.shortcuts.push_to_talk_key ?? "F11"}
                    onChange={(val) =>
                      setSettings({
                        ...settings,
                        shortcuts: {
                          ...settings.shortcuts,
                          push_to_talk_key: String(val),
                        },
                      })
                    }
                    options={[
                      { value: "F11", label: "F11" },
                      { value: "F12", label: "F12" },
                      { value: "F6", label: "F6" },
                    ]}
                  />
                </div>
              </div>
            </div>

            {/* Defaults & Behavior */}
            <div className="panel rounded-xl p-4 space-y-1 text-xs divide-y divide-[#222228]">
              <div className="pb-2.5 font-semibold text-sm text-zinc-100">
                Recording Preferences
              </div>

              <SettingRow title="Default Format" description="Container codec for new recordings">
                <SegmentedControl
                  value={settings.default_codec}
                  onChange={(val) =>
                    setSettings({ ...settings, default_codec: val as VideoCodec })
                  }
                  options={[
                    { value: "h264", label: "H.264" },
                    { value: "h265", label: "H.265" },
                  ]}
                />
              </SettingRow>

              <SettingRow title="Default Frame Rate" description="Higher FPS looks smoother for motion">
                <SegmentedControl
                  value={settings.default_fps}
                  onChange={(val) =>
                    setSettings({ ...settings, default_fps: Number(val) })
                  }
                  options={[
                    { value: 15, label: "15" },
                    { value: 24, label: "24" },
                    { value: 30, label: "30" },
                    { value: 60, label: "60" },
                  ]}
                />
              </SettingRow>

              <SettingRow
                title="Separate PC & Mic Tracks"
                description="Edit or remove PC sound and mic independently in Premiere, Resolve, or CapCut"
              >
                <ToggleSwitch
                  color="emerald"
                  checked={settings.separate_audio_tracks ?? true}
                  onChange={(next) => {
                    setSettings({ ...settings, separate_audio_tracks: next });
                    setSeparateAudioTracks(next);
                  }}
                />
              </SettingRow>

              <SettingRow title="Accent Color" description="Customize primary highlight color across Recora">
                <div className="flex items-center gap-1.5">
                  {[
                    { name: "Rose", value: "#e11d48" },
                    { name: "Blue", value: "#2563eb" },
                    { name: "Emerald", value: "#059669" },
                    { name: "Amber", value: "#d97706" },
                    { name: "Violet", value: "#7c3aed" },
                  ].map((c) => (
                    <button
                      key={c.value}
                      type="button"
                      onClick={() => setAccentColor(c.value)}
                      className={`w-5 h-5 rounded-full border transition ${
                        accentColor === c.value
                          ? "border-white scale-110 ring-2 ring-white/25"
                          : "border-white/20 opacity-75 hover:opacity-100"
                      }`}
                      style={{ backgroundColor: c.value }}
                      title={c.name}
                    />
                  ))}
                </div>
              </SettingRow>

              <SettingRow
                title="Floating Mini Control Bar"
                description="Always-on-top compact bar during recording (excluded from video)"
              >
                <ToggleSwitch
                  checked={settings.show_recording_indicator ?? true}
                  onChange={(next) =>
                    setSettings({ ...settings, show_recording_indicator: next })
                  }
                />
              </SettingRow>

              <SettingRow
                title="Minimize on Record"
                description="Automatically minimize Recora when recording starts"
              >
                <ToggleSwitch
                  checked={settings.minimize_on_record}
                  onChange={(next) =>
                    setSettings({ ...settings, minimize_on_record: next })
                  }
                />
              </SettingRow>

              <SettingRow
                title="GPU Hardware Acceleration"
                description={`Prefer hardware encoding (${capabilities.recommended_h264})`}
              >
                <ToggleSwitch
                  checked={settings.prefer_hardware_encoder}
                  onChange={(next) =>
                    setSettings({ ...settings, prefer_hardware_encoder: next })
                  }
                />
              </SettingRow>
            </div>

            {/* Scheduled Recording & Custom Presets */}
            <div className="glass-panel rounded-2xl p-4 space-y-4 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <div className="font-semibold text-slate-200">Scheduled Recording</div>
                  <div className="text-[11px] text-slate-400">
                    {scheduledStartAt
                      ? `Starts in ~${Math.max(1, Math.ceil((scheduledStartAt - Date.now()) / 1000))}s`
                      : "Automatically start recording after a delay"}
                  </div>
                </div>
                <div className="flex items-center gap-1.5">
                  {scheduledStartAt ? (
                    <button
                      onClick={() => setScheduledStartAt(null)}
                      className="px-3 py-1.5 rounded-lg bg-red-500/20 border border-red-500/40 text-red-300 font-medium"
                    >
                      Cancel Schedule
                    </button>
                  ) : (
                    [1, 5, 10, 30].map((mins) => (
                      <button
                        key={mins}
                        onClick={() => {
                          setScheduledStartAt(Date.now() + mins * 60_000);
                          setBanner({
                            type: "info",
                            text: `Scheduled recording to start in ${mins} minute(s).`,
                          });
                        }}
                        className="px-2.5 py-1 rounded-lg bg-white/[0.06] hover:bg-white/[0.12] border border-white/10 text-slate-200 font-medium"
                      >
                        +{mins}m
                      </button>
                    ))
                  )}
                </div>
              </div>

              <div className="pt-3 border-t border-white/[0.07] space-y-2">
                <div className="font-semibold text-slate-200">Output Filename Pattern</div>
                <input
                  type="text"
                  value={filenamePattern}
                  onChange={(e) => {
                    const val = e.target.value;
                    setFilenamePattern(val);
                    try {
                      localStorage.setItem("recora_filename_pattern", val);
                    } catch (_) {}
                  }}
                  placeholder="Recora_{date}_{time}_{mode}"
                  className="w-full px-3 py-1.5 rounded-lg bg-black/30 border border-white/10 text-slate-100 font-mono text-[11px]"
                />
                <div className="text-[11px] text-slate-400">
                  Preview:{" "}
                  <span className="font-mono text-emerald-300">
                    {(filenamePattern || "Recora_{date}_{time}_{mode}")
                      .replace("{date}", "2026-12-24")
                      .replace("{time}", "14-30-00")
                      .replace("{mode}", mode)
                      .replace("{fps}", String(fps))
                      .replace("{res}", resolution)}
                    .mp4
                  </span>
                </div>
              </div>

              <div className="pt-3 border-t border-white/[0.07] space-y-2.5">
                <div className="font-semibold text-slate-200">Custom Recording Presets</div>
                <div className="flex gap-2">
                  <input
                    type="text"
                    value={presetNameInput}
                    onChange={(e) => setPresetNameInput(e.target.value)}
                    placeholder="Preset name (e.g. Meeting 720p)"
                    className="flex-1 px-3 py-1.5 rounded-lg bg-black/30 border border-white/10 text-slate-100 placeholder:text-slate-500"
                  />
                  <button
                    onClick={() => {
                      const name = presetNameInput.trim();
                      if (!name) return;
                      const next = [
                        ...customPresets,
                        {
                          id: `p_${Date.now()}`,
                          name,
                          fps,
                          resolution,
                          audioMode,
                          qualityPreset,
                        },
                      ];
                      setCustomPresets(next);
                      localStorage.setItem("recora_custom_presets", JSON.stringify(next));
                      setPresetNameInput("");
                      setBanner({ type: "success", text: `Saved preset "${name}".` });
                    }}
                    className="px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-white font-medium"
                  >
                    Save Current
                  </button>
                </div>
                {customPresets.length > 0 && (
                  <div className="flex flex-wrap gap-1.5">
                    {customPresets.map((p) => (
                      <div
                        key={p.id}
                        className="flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white/[0.05] border border-white/10"
                      >
                        <button
                          onClick={() => {
                            setFps(p.fps);
                            setResolution(p.resolution);
                            setAudioMode(p.audioMode);
                            setQualityPreset(p.qualityPreset);
                            setBanner({ type: "info", text: `Applied preset "${p.name}".` });
                          }}
                          className="text-slate-200 hover:text-white font-medium"
                        >
                          {p.name} ({p.resolution}·{p.fps})
                        </button>
                        <button
                          onClick={() => {
                            const next = customPresets.filter((x) => x.id !== p.id);
                            setCustomPresets(next);
                            localStorage.setItem("recora_custom_presets", JSON.stringify(next));
                          }}
                          className="text-slate-500 hover:text-red-400 pl-1"
                          title="Delete preset"
                        >
                          ×
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>

            {/* System Status & Maintenance */}
            <div className="glass-panel rounded-2xl p-4 flex flex-wrap items-center justify-between gap-3 text-xs">
              <div className="space-y-1">
                <div className="font-semibold text-slate-200 flex items-center gap-2">
                  <span>Recora v{APP_VERSION}</span>
                  <span
                    className={`px-2 py-0.5 rounded-full text-[10px] font-medium border ${
                      capabilities.ffmpeg_available
                        ? "bg-emerald-500/15 text-emerald-300 border-emerald-500/30"
                        : "bg-red-500/15 text-red-300 border-red-500/30"
                    }`}
                  >
                    {capabilities.ffmpeg_available ? "FFmpeg Ready" : "FFmpeg Missing"}
                  </span>
                </div>
                <div className="text-[11px] text-slate-400">
                  Encoder: <span className="font-mono text-slate-300">{capabilities.recommended_h264}</span>
                  {performance.free_disk_gb > 0 && (
                    <>
                      {" "}• Free disk:{" "}
                      <span
                        className={`font-mono tabular-nums ${
                          performance.free_disk_gb < 2
                            ? "text-amber-400 font-semibold"
                            : "text-slate-300"
                        }`}
                      >
                        {performance.free_disk_gb.toFixed(1)} GB
                      </span>
                    </>
                  )}
                </div>
              </div>
              <div className="flex items-center gap-2">
                <button
                  disabled={isCheckingUpdate}
                  onClick={() => void checkForUpdates(true)}
                  className="px-3 py-2 rounded-xl bg-white/[0.06] hover:bg-white/[0.12] disabled:opacity-50 border border-white/10 text-slate-200 font-medium transition"
                >
                  {isCheckingUpdate ? "Checking..." : "Check Updates"}
                </button>
                <button
                  disabled={isCleaningTemp || isRecActive}
                  onClick={async () => {
                    setIsCleaningTemp(true);
                    try {
                      const freed = await api.cleanTempFiles();
                      setBanner({
                        type: "success",
                        text: `Cleaned temporary files (${formatBytes(freed)} freed).`,
                      });
                    } catch (err: any) {
                      setBanner({ type: "error", text: String(err) });
                    } finally {
                      setIsCleaningTemp(false);
                    }
                  }}
                  className="px-3.5 py-2 rounded-xl bg-white/[0.06] hover:bg-white/[0.12] disabled:opacity-50 border border-white/10 text-slate-200 font-medium transition"
                >
                  {isCleaningTemp ? "Cleaning..." : "Clean Temp Files"}
                </button>
              </div>
            </div>
          </div>
        )}
      </main>

      {/* Built-in Video Player Modal */}
      {previewVideo && (
        <div
          className="fixed inset-0 z-50 bg-black/80 flex items-center justify-center p-6 animate-fade-in"
          onClick={() => setPreviewVideo(null)}
        >
          <div
            className="w-full max-w-4xl panel-elevated rounded-xl overflow-hidden shadow-2xl flex flex-col"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-4 py-3 border-b border-[#26262d] flex items-center justify-between gap-3">
              <div className="min-w-0">
                <h3 className="text-sm font-semibold text-white truncate">
                  {previewVideo.filename}
                </h3>
                <p className="text-[11px] text-zinc-400 font-mono">
                  {previewVideo.width}×{previewVideo.height} • {previewVideo.fps} FPS •{" "}
                  {formatBytes(previewVideo.file_size_bytes)}
                </p>
              </div>
              <button
                onClick={() => setPreviewVideo(null)}
                className="text-zinc-400 hover:text-white text-sm px-2 py-1 rounded hover:bg-[#23232a]"
              >
                ✕
              </button>
            </div>

            <div className="bg-black flex items-center justify-center aspect-video max-h-[65vh]">
              <video
                src={convertFileSrc(previewVideo.file_path)}
                controls
                autoPlay
                className="w-full h-full max-h-[65vh] outline-none"
              />
            </div>

            <div className="px-4 py-3 border-t border-[#26262d] flex flex-wrap items-center justify-between gap-2 text-xs bg-[#131316]">
              <div className="flex items-center gap-2">
                <button
                  onClick={() => {
                    const target = previewVideo;
                    setPreviewVideo(null);
                    editVideo(target);
                  }}
                  className="btn-ghost px-3 py-1.5 rounded-lg font-medium flex items-center gap-1.5"
                >
                  <Scissors className="w-3.5 h-3.5" /> Edit in Studio
                </button>
                <button
                  onClick={() => {
                    setSelectedForExport(previewVideo);
                    setPreviewVideo(null);
                    setActiveTab("export");
                  }}
                  className="btn-ghost px-3 py-1.5 rounded-lg font-medium flex items-center gap-1.5"
                >
                  <Sparkles className="w-3.5 h-3.5 text-emerald-400" /> Export
                </button>
                <button
                  onClick={() => api.revealRecordingInFolder(previewVideo.id)}
                  className="btn-ghost px-3 py-1.5 rounded-lg font-medium flex items-center gap-1.5"
                >
                  <FolderOpen className="w-3.5 h-3.5" /> Folder
                </button>
              </div>
              <button
                onClick={() => api.openRecordingFile(previewVideo.id)}
                className="btn-ghost px-3 py-1.5 rounded-lg font-medium flex items-center gap-1.5"
              >
                <ExternalLink className="w-3.5 h-3.5" /> Open Externally
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Countdown Overlay (3... 2... 1...) */}
      {countdownRemaining !== null && (
        <div className="fixed inset-0 z-50 bg-black/75 flex flex-col items-center justify-center gap-5 animate-fade-in">
          <div className="w-28 h-28 rounded-full border-4 border-rose-500 flex items-center justify-center bg-[#131316] shadow-2xl">
            <span className="text-5xl font-bold font-mono text-white tabular-nums">
              {countdownRemaining}
            </span>
          </div>
          <p className="text-sm text-zinc-300 font-medium">
            Recording starts in {countdownRemaining}...
          </p>
          <button
            onClick={cancelCountdown}
            className="btn-ghost px-4 py-2 rounded-lg text-xs font-medium"
          >
            Cancel
          </button>
        </div>
      )}

      {/* In-App Custom Region Selector Overlay */}
      {showRegionOverlay && (
        <RegionSelectorOverlay onClose={() => setShowRegionOverlay(false)} />
      )}
    </div>
  );
};
