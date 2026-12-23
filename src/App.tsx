import React, { useEffect, useState, useCallback } from "react";
import { listen } from "@tauri-apps/api/event";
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
} from "lucide-react";
import { api } from "./api";
import {
  AppSettings,
  AudioDeviceInfo,
  AudioLevels,
  AudioMode,
  CapturableWindow,
  EncoderCapabilities,
  ExportProgressEvent,
  formatBytes,
  formatDuration,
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

type ActiveTab = "record" | "videos" | "export" | "settings";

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
  const [, setPerformance] = useState<PerformanceMetrics>({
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
      setMicDeviceId(ov.settings.preferred_mic_device_id);
      setSysDeviceId(ov.settings.preferred_system_device_id);
      setMicVolume(ov.settings.mic_volume);
      setSysVolume(ov.settings.system_volume);
      setCaptureCursor(ov.settings.capture_cursor);
      setOutputDir(ov.settings.output_directory);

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

  // Automatically detect newly connected or disconnected headphones/microphones every 2.5s
  useEffect(() => {
    if (recStatus.state !== "idle") return;
    const timer = setInterval(() => {
      refreshAudioDeviceList();
    }, 2500);
    return () => clearInterval(timer);
  }, [recStatus.state, refreshAudioDeviceList]);

  // Poll recording status while recording/paused is active
  useEffect(() => {
    if (recStatus.state === "idle") return;
    const timer = setInterval(async () => {
      try {
        const st = await api.getRecordingStatus();
        setRecStatus(st);
      } catch (e) {
        console.error(e);
      }
    }, 180);
    return () => clearInterval(timer);
  }, [recStatus.state]);

  // Listen to backend Tauri events
  useEffect(() => {
    if (typeof window === "undefined" || !("__TAURI_INTERNALS__" in window)) {
      return;
    }
    const unlistenPromises = [
      listen<number | null>("open-inapp-region-selector", () => {
        setShowRegionOverlay(true);
      }),
      listen<RegionRect>("region-selected", (ev) => {
        setShowRegionOverlay(false);
        setRegion(ev.payload);
        setMode("region");
        api
          .getSourcePreview("region", selectedMonitorHandle, null, ev.payload)
          .then(setPreviewDataUrl)
          .catch(() => {});
        setBanner({
          type: "info",
          text: `Selected area: ${ev.payload.width} × ${ev.payload.height} px`,
        });
      }),
      listen<ExportProgressEvent>("export-progress", (ev) => {
        setExportProgress(ev.payload);
        if (ev.payload.status === "completed") {
          api.getRecordings().then(setRecordings).catch(() => {});
        }
      }),
      listen<RecordingStatus>("recording-state-changed", (ev) => {
        setRecStatus(ev.payload);
      }),
      listen<RecordingItem>("recording-finished", (ev) => {
        setSelectedForExport(ev.payload);
        api.getRecordings().then(setRecordings).catch(() => {});
        setBanner({
          type: "success",
          text: `Video saved: ${ev.payload.filename} (${formatBytes(ev.payload.file_size_bytes)})`,
        });
      }),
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
      ),
      listen<string>("global-shortcut-triggered", async (ev) => {
        if (ev.payload === "start_stop") {
          const current = await api.getRecordingStatus();
          if (current.state === "recording" || current.state === "paused") {
            handleStopRecording();
          } else if (current.state === "idle") {
            handleStartRecording();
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
      }),
    ];

    return () => {
      unlistenPromises.forEach((p) => p.then((unlisten) => unlisten()));
    };
  });

  // Simple helpers to toggle System Audio and Microphone independently
  const isSystemAudioEnabled =
    audioMode === "system_and_mic" || audioMode === "system_only";
  const isMicEnabled = audioMode === "system_and_mic" || audioMode === "mic_only";

  const toggleSystemAudio = () => {
    if (isRecActive) return;
    if (isSystemAudioEnabled) {
      setAudioMode(isMicEnabled ? "mic_only" : "none");
    } else {
      setAudioMode(isMicEnabled ? "system_and_mic" : "system_only");
    }
  };

  const toggleMicAudio = () => {
    if (isRecActive) return;
    if (isMicEnabled) {
      setAudioMode(isSystemAudioEnabled ? "system_only" : "none");
    } else {
      setAudioMode(isSystemAudioEnabled ? "system_and_mic" : "mic_only");
    }
  };

  const handleStartRecording = async () => {
    if (isStarting) return;
    setBanner(null);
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

  const handleVolumeChange = async (newSysVol: number, newMicVol: number) => {
    setSysVolume(newSysVol);
    setMicVolume(newMicVol);
    if (recStatus.state === "recording" || recStatus.state === "paused") {
      try {
        await api.updateLiveAudioVolumes(newSysVol, newMicVol);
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

  return (
    <div className="flex flex-col h-screen w-screen bg-surface-950 text-slate-100 select-none overflow-hidden">
      {/* Clean Minimal Top Bar */}
      <header className="h-14 px-6 bg-surface-900/90 border-b border-slate-800/80 flex items-center justify-between shrink-0">
        {/* Left: Brand */}
        <div className="flex items-center gap-2.5">
          <img
            src="/logo.png"
            alt="Recora Logo"
            className="w-8 h-8 rounded-xl shadow-sm object-contain"
          />
          <span className="font-semibold text-base tracking-tight text-white">
            Recora
          </span>
        </div>

        {/* Center: Simple Navigation Pills */}
        <nav className="flex items-center gap-1 bg-surface-950 p-1 rounded-xl border border-slate-800/90">
          <button
            onClick={() => setActiveTab("record")}
            className={`flex items-center gap-2 px-4 py-1.5 rounded-lg text-xs font-medium transition ${
              activeTab === "record"
                ? "bg-blue-600 text-white shadow-sm"
                : "text-slate-400 hover:text-slate-200"
            }`}
          >
            <Video className="w-3.5 h-3.5" />
            <span>Record</span>
          </button>

          <button
            onClick={() => setActiveTab("videos")}
            className={`flex items-center gap-2 px-4 py-1.5 rounded-lg text-xs font-medium transition ${
              activeTab === "videos"
                ? "bg-blue-600 text-white shadow-sm"
                : "text-slate-400 hover:text-slate-200"
            }`}
          >
            <Film className="w-3.5 h-3.5" />
            <span>Videos</span>
            {recordings.length > 0 && (
              <span
                className={`px-1.5 py-0.2 rounded-full text-[10px] font-mono ${
                  activeTab === "videos"
                    ? "bg-white/20 text-white"
                    : "bg-surface-800 text-slate-300"
                }`}
              >
                {recordings.length}
              </span>
            )}
          </button>

          <button
            onClick={() => setActiveTab("export")}
            className={`flex items-center gap-2 px-4 py-1.5 rounded-lg text-xs font-medium transition ${
              activeTab === "export"
                ? "bg-blue-600 text-white shadow-sm"
                : "text-slate-400 hover:text-slate-200"
            }`}
          >
            <Sparkles className="w-3.5 h-3.5" />
            <span>Export / Compress</span>
          </button>

          <button
            onClick={() => setActiveTab("settings")}
            className={`flex items-center gap-2 px-4 py-1.5 rounded-lg text-xs font-medium transition ${
              activeTab === "settings"
                ? "bg-blue-600 text-white shadow-sm"
                : "text-slate-400 hover:text-slate-200"
            }`}
          >
            <SettingsIcon className="w-3.5 h-3.5" />
            <span>Settings</span>
          </button>
        </nav>

        {/* Right: Quick Folder Button */}
        <div className="flex items-center gap-2.5">
          {isRecActive && (
            <div className="flex items-center gap-2 px-3 py-1 rounded-full bg-red-500/15 border border-red-500/40 text-xs">
              <span
                className={`w-2 h-2 rounded-full ${
                  recStatus.state === "paused"
                    ? "bg-amber-400"
                    : "bg-red-500 animate-record-dot"
                }`}
              />
              <span className="font-mono font-bold text-white">
                {formatDuration(recStatus.elapsed_seconds)}
              </span>
            </div>
          )}
          <button
            onClick={() => outputDir && api.openOutputFolder(outputDir)}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-surface-800 hover:bg-surface-700 border border-slate-700/70 text-xs text-slate-200 transition"
            title="Open saved videos folder"
          >
            <FolderOpen className="w-3.5 h-3.5 text-blue-400" />
            <span>Open Folder</span>
          </button>
        </div>
      </header>

      {/* Main Content Area */}
      <main className="flex-1 flex flex-col min-h-0 max-w-5xl w-full mx-auto px-6 py-5 overflow-hidden">
        {/* Clean Notification Toast / Banner */}
        {(banner || recStatus.warning) && (
          <div
            className={`mb-4 px-4 py-2.5 rounded-xl border text-xs flex items-center justify-between gap-3 shrink-0 ${
              banner?.type === "error"
                ? "bg-red-500/10 border-red-500/30 text-red-200"
                : banner?.type === "success"
                ? "bg-emerald-500/10 border-emerald-500/30 text-emerald-200"
                : "bg-amber-500/10 border-amber-500/30 text-amber-200"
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

        {/* ==================== TAB 1: RECORD (CLEAN & MINIMAL) ==================== */}
        {activeTab === "record" && (
          <div className="flex-1 flex flex-col gap-4 min-h-0">
            {/* Step 1: 3 Simple Capture Mode Cards */}
            <div className="grid grid-cols-3 gap-3 shrink-0">
              {[
                {
                  id: "display" as const,
                  title: "Full Screen",
                  desc: "Record your entire screen",
                  icon: Monitor,
                },
                {
                  id: "window" as const,
                  title: "App Window",
                  desc: "Record a specific open app",
                  icon: AppWindow,
                },
                {
                  id: "region" as const,
                  title: "Custom Area",
                  desc: `Selected: ${region.width} × ${region.height} px`,
                  icon: Crop,
                },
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
                    className={`flex items-center gap-3.5 p-3.5 rounded-2xl border text-left transition ${
                      active
                        ? "bg-blue-600/15 border-blue-500 text-white shadow-sm"
                        : "bg-surface-900 border-slate-800/90 text-slate-400 hover:bg-surface-850 hover:text-slate-200"
                    } disabled:opacity-50`}
                  >
                    <div
                      className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 ${
                        active
                          ? "bg-blue-600 text-white"
                          : "bg-surface-800 text-slate-400"
                      }`}
                    >
                      <Icon className="w-5 h-5" />
                    </div>
                    <div className="min-w-0">
                      <div className="font-semibold text-sm text-slate-100">
                        {item.title}
                      </div>
                      <div className="text-xs text-slate-400 truncate">
                        {item.desc}
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>

            {/* Contextual Source Bar (Only shows what is needed for the chosen mode) */}
            <div className="flex items-center justify-between gap-3 bg-surface-900 border border-slate-800/80 rounded-xl px-4 py-2.5 shrink-0">
              <div className="flex items-center gap-3 flex-1 min-w-0">
                {mode === "display" && (
                  <>
                    <span className="text-xs font-medium text-slate-400 shrink-0">
                      Screen:
                    </span>
                    <select
                      disabled={isRecActive}
                      value={selectedMonitorHandle ?? ""}
                      onChange={(e) => {
                        const h = Number(e.target.value);
                        setSelectedMonitorHandle(h);
                        api
                          .getSourcePreview("display", h, null, null)
                          .then(setPreviewDataUrl)
                          .catch(() => {});
                      }}
                      className="px-3 py-1.5 rounded-lg bg-surface-800 border border-slate-700 text-xs text-slate-100 flex-1 max-w-md truncate"
                    >
                      {monitors.map((m) => (
                        <option key={m.handle} value={m.handle}>
                          {m.name} ({m.width}×{m.height})
                        </option>
                      ))}
                    </select>
                  </>
                )}

                {mode === "window" && (
                  <>
                    <span className="text-xs font-medium text-slate-400 shrink-0">
                      Window:
                    </span>
                    <select
                      disabled={isRecActive}
                      value={selectedWindowHwnd ?? ""}
                      onChange={(e) => {
                        const h = Number(e.target.value);
                        setSelectedWindowHwnd(h);
                        api
                          .getSourcePreview("window", null, h, null)
                          .then(setPreviewDataUrl)
                          .catch((err) =>
                            setBanner({ type: "error", text: String(err) })
                          );
                      }}
                      className="px-3 py-1.5 rounded-lg bg-surface-800 border border-slate-700 text-xs text-slate-100 flex-1 truncate"
                    >
                      {windows.map((w) => (
                        <option key={w.hwnd} value={w.hwnd} disabled={w.is_protected}>
                          {w.title} — {w.process_name} ({w.width}×{w.height})
                          {w.is_minimized ? " [Minimized]" : ""}
                        </option>
                      ))}
                    </select>
                  </>
                )}

                {mode === "region" && (
                  <div className="flex items-center gap-3 flex-wrap">
                    <button
                      disabled={isRecActive}
                      onClick={() =>
                        api.openRegionSelectorOverlay(selectedMonitorHandle)
                      }
                      className="flex items-center gap-2 px-3.5 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold shadow-sm transition disabled:opacity-50"
                    >
                      <Crosshair className="w-3.5 h-3.5" />
                      Select Area on Screen
                    </button>
                    <span className="text-xs font-mono text-slate-300 bg-surface-800 px-2.5 py-1 rounded-lg border border-slate-700">
                      {region.width} × {region.height} px
                    </span>
                    <div className="hidden sm:flex items-center gap-1">
                      {[
                        { label: "1080p", w: 1920, h: 1080 },
                        { label: "720p", w: 1280, h: 720 },
                        { label: "Square", w: 1080, h: 1080 },
                      ].map((p) => (
                        <button
                          key={p.label}
                          disabled={isRecActive}
                          onClick={() =>
                            setRegion({ ...region, width: p.w, height: p.h })
                          }
                          className="px-2 py-1 rounded bg-surface-800 hover:bg-surface-700 text-[11px] text-slate-300 border border-slate-700/70"
                        >
                          {p.label}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>

              <button
                onClick={handleRefreshSources}
                className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-surface-800 hover:bg-surface-700 border border-slate-700 text-xs text-slate-300 shrink-0"
                title="Refresh preview"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">Refresh Preview</span>
              </button>
            </div>

            {/* Center: Clean Screen Preview */}
            <div className="relative flex-1 bg-surface-900 border border-slate-800/80 rounded-2xl overflow-hidden flex items-center justify-center min-h-[200px]">
              {previewDataUrl ? (
                <img
                  src={previewDataUrl}
                  alt="Screen Preview"
                  className="max-h-full max-w-full object-contain p-2"
                />
              ) : (
                <div className="text-xs text-slate-500 flex flex-col items-center gap-2">
                  <Monitor className="w-8 h-8 text-slate-700" />
                  <span>Click "Refresh Preview" to see screen snapshot</span>
                </div>
              )}
            </div>

            {/* Bottom Control Dock: Audio + Video Quality + Record Button */}
            <div className="bg-surface-900 border border-slate-800/90 rounded-2xl p-4 space-y-3 shrink-0">
              <div className="flex flex-wrap items-center justify-between gap-4">
                {/* Left: Simple Audio Toggles & Quality Selectors */}
                <div className="flex flex-wrap items-center gap-2.5">
                  {/* System Audio Toggle */}
                  <button
                    disabled={isRecActive}
                    onClick={toggleSystemAudio}
                    className={`flex items-center gap-2 px-3.5 py-2 rounded-xl border text-xs font-medium transition ${
                      isSystemAudioEnabled
                        ? "bg-blue-600/15 border-blue-500/60 text-white"
                        : "bg-surface-800 border-slate-700 text-slate-400"
                    } disabled:opacity-50`}
                    title={`System Sound: ${activeSysName}`}
                  >
                    {isSystemAudioEnabled ? (
                      <Volume2 className="w-4 h-4 text-blue-400 shrink-0" />
                    ) : (
                      <VolumeX className="w-4 h-4 text-slate-500 shrink-0" />
                    )}
                    <div className="text-left">
                      <div className="leading-tight">
                        System Sound: {isSystemAudioEnabled ? "On" : "Off"}
                      </div>
                      {isSystemAudioEnabled && (
                        <div className="text-[10px] text-blue-300/90 max-w-[145px] truncate leading-tight">
                          {activeSysName}
                        </div>
                      )}
                    </div>
                    {isSystemAudioEnabled && (isRecActive || showAdvancedOptions) && (
                      <div className="w-8 h-1.5 bg-surface-700 rounded-full overflow-hidden ml-1">
                        <div
                          className="h-full bg-blue-400 transition-all duration-150"
                          style={{
                            width: `${Math.min(100, Math.round(activeSysLevel * 100))}%`,
                          }}
                        />
                      </div>
                    )}
                  </button>

                  {/* Microphone Toggle */}
                  <button
                    disabled={isRecActive}
                    onClick={toggleMicAudio}
                    className={`flex items-center gap-2 px-3.5 py-2 rounded-xl border text-xs font-medium transition ${
                      isMicEnabled
                        ? "bg-emerald-600/15 border-emerald-500/60 text-white"
                        : "bg-surface-800 border-slate-700 text-slate-400"
                    } disabled:opacity-50`}
                    title={`Microphone: ${activeMicName}`}
                  >
                    {isMicEnabled ? (
                      <Mic className="w-4 h-4 text-emerald-400 shrink-0" />
                    ) : (
                      <MicOff className="w-4 h-4 text-slate-500 shrink-0" />
                    )}
                    <div className="text-left">
                      <div className="leading-tight">
                        Microphone: {isMicEnabled ? "On" : "Off"}
                      </div>
                      {isMicEnabled && (
                        <div className="text-[10px] text-emerald-300/90 max-w-[145px] truncate leading-tight">
                          {activeMicName}
                        </div>
                      )}
                    </div>
                    {isMicEnabled && (isRecActive || showAdvancedOptions) && (
                      <div className="w-8 h-1.5 bg-surface-700 rounded-full overflow-hidden ml-1">
                        <div
                          className="h-full bg-emerald-400 transition-all duration-150"
                          style={{
                            width: `${Math.min(100, Math.round(activeMicLevel * 100))}%`,
                          }}
                        />
                      </div>
                    )}
                  </button>

                  {/* Quick Resolution & FPS Selectors */}
                  <select
                    disabled={isRecActive}
                    value={resolution}
                    onChange={(e) => setResolution(e.target.value)}
                    className="px-3 py-2.5 rounded-xl bg-surface-800 border border-slate-700 text-xs font-medium text-slate-200"
                    title="Video Resolution"
                  >
                    <option value="source">Original Quality</option>
                    <option value="1080p">1080p Full HD</option>
                    <option value="720p">720p HD</option>
                    <option value="1440p">1440p 2K</option>
                    <option value="2160p">2160p 4K</option>
                  </select>

                  <select
                    disabled={isRecActive}
                    value={fps}
                    onChange={(e) => setFps(Number(e.target.value))}
                    className="px-3 py-2.5 rounded-xl bg-surface-800 border border-slate-700 text-xs font-medium text-slate-200"
                    title="Video Frame Rate"
                  >
                    <option value={60}>60 FPS (Smooth)</option>
                    <option value={30}>30 FPS (Standard)</option>
                    <option value={24}>24 FPS</option>
                    <option value={15}>15 FPS</option>
                  </select>

                  {/* More Options Toggle */}
                  <button
                    onClick={() => {
                      refreshAudioDeviceList();
                      setShowAdvancedOptions(!showAdvancedOptions);
                    }}
                    className="flex items-center gap-1.5 px-3 py-2.5 rounded-xl bg-surface-800 hover:bg-surface-700 border border-slate-700 text-xs text-slate-300 transition"
                  >
                    <SlidersHorizontal className="w-3.5 h-3.5 text-slate-400" />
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
                      className="flex items-center gap-2.5 px-7 py-3 rounded-xl bg-red-600 hover:bg-red-500 disabled:opacity-60 text-white font-semibold text-sm shadow-lg shadow-red-600/25 transition active:scale-[0.99]"
                    >
                      <span className="w-3 h-3 rounded-full bg-white animate-pulse" />
                      {isStarting
                        ? "Starting..."
                        : `Start Recording (${settings?.shortcuts.start_stop || "F9"})`}
                    </button>
                  ) : (
                    <div className="flex items-center gap-2.5">
                      <div className="px-3 py-1.5 rounded-xl bg-surface-950 border border-slate-800 font-mono text-lg font-bold text-white">
                        {formatDuration(recStatus.elapsed_seconds)}
                      </div>

                      <button
                        disabled={isStopping}
                        onClick={handlePauseOrResume}
                        className="flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-surface-800 hover:bg-surface-700 disabled:opacity-50 border border-slate-700 text-slate-100 text-xs font-semibold transition"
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
                        className="flex items-center gap-2 px-5 py-2.5 rounded-xl bg-red-600 hover:bg-red-500 disabled:opacity-60 text-white text-xs font-semibold shadow-lg transition"
                      >
                        <Square className="w-4 h-4 fill-current" />
                        {isStopping ? "Saving..." : "Stop & Save"}
                      </button>
                    </div>
                  )}
                </div>
              </div>

              {/* Collapsible Audio Device & Quality Options Drawer */}
              {showAdvancedOptions && (
                <div className="pt-3 border-t border-slate-800/90 grid grid-cols-1 sm:grid-cols-3 gap-4 text-xs">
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
                      <input
                        type="range"
                        min={0}
                        max={2}
                        step={0.05}
                        disabled={!isMicEnabled}
                        value={micVolume}
                        onChange={(e) =>
                          handleVolumeChange(sysVolume, Number(e.target.value))
                        }
                        className="flex-1 accent-emerald-500"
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
                    <select
                      disabled={isRecActive || !isSystemAudioEnabled}
                      value={sysDeviceId || ""}
                      onFocus={refreshAudioDeviceList}
                      onMouseDown={refreshAudioDeviceList}
                      onChange={(e) => setSysDeviceId(e.target.value || null)}
                      className="w-full px-2.5 py-1.5 rounded-lg bg-surface-800 border border-slate-700 text-slate-200 disabled:opacity-50"
                    >
                      <option value="">
                        Auto / Default ({defaultSysDevice ? defaultSysDevice.name : "All Speakers & Headphones"})
                      </option>
                      {sysDevices.map((d) => (
                        <option key={d.id} value={d.id}>
                          {d.name}
                          {d.is_default ? " ★ Active" : ""}
                        </option>
                      ))}
                    </select>
                    <div className="flex items-center gap-2">
                      <input
                        type="range"
                        min={0}
                        max={2}
                        step={0.05}
                        disabled={!isSystemAudioEnabled}
                        value={sysVolume}
                        onChange={(e) =>
                          handleVolumeChange(Number(e.target.value), micVolume)
                        }
                        className="flex-1 accent-blue-500"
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

                  {/* Quality & Mouse Cursor */}
                  <div className="space-y-2">
                    <div className="flex items-center justify-between text-slate-400">
                      <span>Video Quality & Cursor</span>
                      <button
                        type="button"
                        onClick={refreshAudioDeviceList}
                        className="text-[11px] text-blue-400 hover:text-blue-300 flex items-center gap-1"
                        title="Refresh connected headphones and microphones"
                      >
                        <RefreshCw className="w-3 h-3" /> Refresh Audio
                      </button>
                    </div>
                    <select
                      disabled={isRecActive}
                      value={qualityPreset}
                      onChange={(e) =>
                        setQualityPreset(e.target.value as QualityPreset)
                      }
                      className="w-full px-2.5 py-1.5 rounded-lg bg-surface-800 border border-slate-700 text-slate-200"
                    >
                      <option value="high">High Quality (Recommended)</option>
                      <option value="balanced">Balanced Size</option>
                      <option value="compact">Smaller File Size</option>
                      <option value="lossless">Lossless (Maximum Size)</option>
                    </select>
                    <label className="flex items-center gap-2 text-slate-300 cursor-pointer pt-0.5">
                      <input
                        type="checkbox"
                        disabled={isRecActive}
                        checked={captureCursor}
                        onChange={(e) => setCaptureCursor(e.target.checked)}
                        className="rounded accent-blue-500"
                      />
                      <span>Show mouse cursor in video</span>
                    </label>
                    <label
                      className="flex items-center gap-2 text-slate-300 cursor-pointer"
                      title="Save PC sound and Microphone on separate audio tracks so you can mute or remove either one in video editors like Premiere Pro, DaVinci Resolve, or CapCut."
                    >
                      <input
                        type="checkbox"
                        disabled={isRecActive || !(isSystemAudioEnabled && isMicEnabled)}
                        checked={separateAudioTracks}
                        onChange={(e) => setSeparateAudioTracks(e.target.checked)}
                        className="rounded accent-emerald-500 disabled:opacity-50"
                      />
                      <span
                        className={
                          !(isSystemAudioEnabled && isMicEnabled) ? "opacity-50" : ""
                        }
                      >
                        Separate PC & Mic tracks (editors)
                      </span>
                    </label>
                  </div>
                </div>
              )}
            </div>
          </div>
        )}

        {/* ==================== TAB 2: RECORDED VIDEOS LIBRARY ==================== */}
        {activeTab === "videos" && (
          <div className="h-full flex flex-col min-h-0">
            <div className="flex items-center justify-between mb-4 shrink-0">
              <div>
                <h2 className="text-base font-bold text-slate-100">
                  Saved Videos ({recordings.length})
                </h2>
                <p className="text-xs text-slate-400 truncate max-w-lg">
                  Folder: {outputDir}
                </p>
              </div>

              <div className="flex items-center gap-2">
                <button
                  onClick={() => api.getRecordings().then(setRecordings)}
                  className="px-3 py-1.5 rounded-lg bg-surface-900 hover:bg-surface-800 border border-slate-800 text-xs text-slate-300 flex items-center gap-1.5"
                >
                  <RefreshCw className="w-3.5 h-3.5" /> Refresh
                </button>
                <button
                  onClick={() => outputDir && api.openOutputFolder(outputDir)}
                  className="px-3 py-1.5 rounded-lg bg-blue-600/20 hover:bg-blue-600/30 border border-blue-500/40 text-xs text-blue-300 font-medium flex items-center gap-1.5"
                >
                  <FolderOpen className="w-3.5 h-3.5" /> Open in Explorer
                </button>
              </div>
            </div>

            {recordings.length === 0 ? (
              <div className="flex-1 bg-surface-900 border border-slate-800/80 rounded-2xl flex flex-col items-center justify-center p-12 text-center">
                <Film className="w-12 h-12 text-slate-700 mb-3" />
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
            ) : (
              <div className="flex-1 overflow-y-auto grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4 pr-1 pb-6">
                {recordings.map((rec) => (
                  <div
                    key={rec.id}
                    className="bg-surface-900 border border-slate-800/90 rounded-2xl overflow-hidden flex flex-col justify-between hover:border-slate-700 transition group"
                  >
                    <div>
                      <div className="aspect-video bg-surface-950 relative overflow-hidden flex items-center justify-center border-b border-slate-800">
                        {rec.thumbnail_data_url ? (
                          <img
                            src={rec.thumbnail_data_url}
                            alt={rec.filename}
                            className="w-full h-full object-cover"
                          />
                        ) : (
                          <Film className="w-10 h-10 text-slate-700" />
                        )}
                        <div className="absolute bottom-2 right-2 px-2 py-0.5 rounded bg-black/80 text-[11px] font-mono text-white">
                          {formatDuration(rec.duration_seconds)}
                        </div>
                        <button
                          onClick={() => api.openRecordingFile(rec.id)}
                          className="absolute inset-0 bg-black/40 opacity-0 group-hover:opacity-100 transition flex items-center justify-center"
                          title="Play Video"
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
                          onClick={() => api.openRecordingFile(rec.id)}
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
          <ExportView
            recordings={recordings}
            selectedRecording={selectedForExport}
            onSelectRecording={setSelectedForExport}
            capabilities={capabilities}
            exportProgress={exportProgress}
            onClearProgress={() => setExportProgress(null)}
          />
        )}

        {/* ==================== TAB 4: CLEAN SETTINGS ==================== */}
        {activeTab === "settings" && settings && (
          <div className="max-w-2xl mx-auto w-full space-y-4 overflow-y-auto pr-1 pb-6">
            <div className="flex items-center justify-between">
              <div>
                <h2 className="text-base font-bold text-slate-100">Settings</h2>
                <p className="text-xs text-slate-400">
                  Customize save folder, keyboard shortcuts, and defaults
                </p>
              </div>
              <button
                onClick={() => handleSaveSettings(settings)}
                className="px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold shadow-sm"
              >
                Save Changes
              </button>
            </div>

            {/* Save Folder */}
            <div className="bg-surface-900 border border-slate-800/90 rounded-2xl p-4 space-y-3">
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
                  className="px-3.5 py-2 rounded-xl bg-surface-800 hover:bg-surface-700 border border-slate-700 text-xs text-slate-200 flex items-center gap-1.5"
                >
                  <FolderOpen className="w-3.5 h-3.5 text-blue-400" /> Browse
                </button>
              </div>
            </div>

            {/* Keyboard Shortcuts */}
            <div className="bg-surface-900 border border-slate-800/90 rounded-2xl p-4 space-y-3">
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
            </div>

            {/* Defaults & Behavior */}
            <div className="bg-surface-900 border border-slate-800/90 rounded-2xl p-4 space-y-3 text-xs">
              <div className="font-semibold text-slate-200">
                Recording Preferences
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-slate-400 mb-1">Default Format</label>
                  <select
                    value={settings.default_codec}
                    onChange={(e) =>
                      setSettings({
                        ...settings,
                        default_codec: e.target.value as VideoCodec,
                      })
                    }
                    className="w-full px-3 py-2 rounded-xl bg-surface-800 border border-slate-700"
                  >
                    <option value="h264">MP4 (H.264 — Most Compatible)</option>
                    <option value="h265">MP4 (H.265 / HEVC)</option>
                  </select>
                </div>

                <div>
                  <label className="block text-slate-400 mb-1">
                    Default Frame Rate
                  </label>
                  <select
                    value={settings.default_fps}
                    onChange={(e) =>
                      setSettings({
                        ...settings,
                        default_fps: Number(e.target.value),
                      })
                    }
                    className="w-full px-3 py-2 rounded-xl bg-surface-800 border border-slate-700"
                  >
                    <option value={60}>60 FPS</option>
                    <option value={30}>30 FPS</option>
                    <option value={24}>24 FPS</option>
                    <option value={15}>15 FPS</option>
                  </select>
                </div>
              </div>

              <div className="space-y-2 pt-2 border-t border-slate-800">
                <label className="flex items-center gap-2.5 text-slate-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={settings.separate_audio_tracks ?? true}
                    onChange={(e) => {
                      const next = e.target.checked;
                      setSettings({
                        ...settings,
                        separate_audio_tracks: next,
                      });
                      setSeparateAudioTracks(next);
                    }}
                    className="rounded accent-emerald-500"
                  />
                  <span>
                    Save PC sound & Microphone on separate audio tracks (for video editors like Premiere Pro, DaVinci Resolve, CapCut)
                  </span>
                </label>

                <label className="flex items-center gap-2.5 text-slate-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={settings.minimize_on_record}
                    onChange={(e) =>
                      setSettings({
                        ...settings,
                        minimize_on_record: e.target.checked,
                      })
                    }
                    className="rounded accent-blue-500"
                  />
                  <span>Minimize recorder window when recording starts</span>
                </label>

                <label className="flex items-center gap-2.5 text-slate-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={settings.prefer_hardware_encoder}
                    onChange={(e) =>
                      setSettings({
                        ...settings,
                        prefer_hardware_encoder: e.target.checked,
                      })
                    }
                    className="rounded accent-blue-500"
                  />
                  <span>
                    Use GPU hardware acceleration ({capabilities.recommended_h264})
                  </span>
                </label>
              </div>
            </div>
          </div>
        )}
      </main>

      {/* In-App Custom Region Selector Overlay */}
      {showRegionOverlay && (
        <RegionSelectorOverlay onClose={() => setShowRegionOverlay(false)} />
      )}
    </div>
  );
};
