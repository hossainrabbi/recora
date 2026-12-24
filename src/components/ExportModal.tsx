import React, { useState, useMemo } from "react";
import {
  FileVideo,
  Sparkles,
  Sliders,
  Play,
  FolderOpen,
  XCircle,
  CheckCircle2,
  AlertTriangle,
  HardDrive,
  Cpu,
  ShieldCheck,
} from "lucide-react";
import { api } from "../api";
import {
  EncoderCapabilities,
  ExportProgressEvent,
  ExportRequest,
  formatBytes,
  formatDuration,
  RecordingItem,
} from "../types";

interface ExportViewProps {
  recordings: RecordingItem[];
  selectedRecording: RecordingItem | null;
  onSelectRecording: (rec: RecordingItem) => void;
  capabilities: EncoderCapabilities;
  exportProgress: ExportProgressEvent | null;
  onClearProgress: () => void;
}

export const ExportView: React.FC<ExportViewProps> = ({
  recordings,
  selectedRecording,
  onSelectRecording,
  capabilities,
  exportProgress,
  onClearProgress,
}) => {
  const activeRec = selectedRecording || recordings[0] || null;

  const [mode, setMode] = useState<"original" | "compressed" | "custom">("compressed");

  // Option 1: Original / Source Quality settings
  const [originalSubMode, setOriginalSubMode] = useState<"remux" | "lossless">("remux");
  const [originalContainer, setOriginalContainer] = useState<"mp4" | "mkv">("mp4");

  // Option 2: Compressed Video settings
  const [compressedPreset, setCompressedPreset] = useState<"smaller" | "balanced" | "high">("balanced");
  const [compressedCodec, setCompressedCodec] = useState<"h264" | "h265">("h264");
  const [compressedRes, setCompressedRes] = useState<string>("source");
  const [compressedFps, setCompressedFps] = useState<number>(0); // 0 = source
  const [compressedVideoKbps, setCompressedVideoKbps] = useState<number>(4200);
  const [compressedAudioKbps, setCompressedAudioKbps] = useState<number>(160);

  // Option 3: Custom Export settings
  const [customContainer, setCustomContainer] = useState<"mp4" | "mkv">("mp4");
  const [customVideoCodec, setCustomVideoCodec] = useState<"h264" | "h265" | "copy">("h264");
  const [customPreferHw, setCustomPreferHw] = useState<boolean>(true);
  const [customRes, setCustomRes] = useState<string>("source");
  const [customFps, setCustomFps] = useState<number>(0);
  const [customRateMode, setCustomRateMode] = useState<"bitrate" | "crf">("bitrate");
  const [customVideoKbps, setCustomVideoKbps] = useState<number>(6000);
  const [customCrf, setCustomCrf] = useState<number>(21);
  const [customAudioCodec, setCustomAudioCodec] = useState<"aac" | "opus" | "mp3" | "copy" | "none">("aac");
  const [customAudioKbps, setCustomAudioKbps] = useState<number>(192);
  const [customOutputDir, setCustomOutputDir] = useState<string>("");

  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [quickStatus, setQuickStatus] = useState<string | null>(null);
  const [isQuickBusy, setIsQuickBusy] = useState<boolean>(false);
  const [zoomFactor, setZoomFactor] = useState<number>(1.5);
  const [zoomSpot, setZoomSpot] = useState<"center" | "tl" | "tr" | "bl" | "br">("center");
  const [speedVal, setSpeedVal] = useState<number>(1.5);
  const [wmText, setWmText] = useState<string>("");
  const [wmCorner, setWmCorner] = useState<"br" | "bl" | "tr" | "tl">("br");

  const applyCompressedPreset = (preset: "smaller" | "balanced" | "high") => {
    setCompressedPreset(preset);
    if (preset === "smaller") {
      setCompressedRes("720p");
      setCompressedFps(30);
      setCompressedVideoKbps(1800);
      setCompressedAudioKbps(128);
    } else if (preset === "balanced") {
      setCompressedRes("source");
      setCompressedFps(0);
      setCompressedVideoKbps(4200);
      setCompressedAudioKbps(160);
    } else {
      setCompressedRes("source");
      setCompressedFps(0);
      setCompressedVideoKbps(8500);
      setCompressedAudioKbps(192);
    }
  };

  // Estimated output file size calculation
  const estimatedSizeBytes = useMemo(() => {
    if (!activeRec) return 0;
    const dur = Math.max(1, activeRec.duration_seconds);

    if (mode === "original") {
      if (originalSubMode === "remux") {
        return activeRec.file_size_bytes;
      }
      // Lossless CRF 0 estimate
      return Math.round(activeRec.file_size_bytes * (activeRec.is_lossless ? 1.0 : 4.2));
    }

    if (mode === "compressed") {
      const totalKbps = compressedVideoKbps + compressedAudioKbps;
      return Math.round(((totalKbps * 1000) / 8) * dur);
    }

    // Custom mode
    if (customVideoCodec === "copy") {
      return activeRec.file_size_bytes;
    }
    const vKbps =
      customRateMode === "bitrate"
        ? customVideoKbps
        : Math.round(12000 * Math.pow(0.86, customCrf - 18));
    const aKbps = customAudioCodec === "none" ? 0 : customAudioKbps;
    return Math.round((((vKbps + aKbps) * 1000) / 8) * dur);
  }, [
    activeRec,
    mode,
    originalSubMode,
    compressedVideoKbps,
    compressedAudioKbps,
    customVideoCodec,
    customRateMode,
    customVideoKbps,
    customCrf,
    customAudioCodec,
    customAudioKbps,
  ]);

  const handleStartExport = async () => {
    if (!activeRec) return;
    setErrorMsg(null);
    onClearProgress();

    try {
      let req: ExportRequest;
      if (mode === "original") {
        req = {
          source_recording_id: activeRec.id,
          source_path: activeRec.file_path,
          export_mode: "original",
          preset: originalSubMode === "lossless" ? "lossless" : "remux",
          container: originalContainer,
          video_codec: originalSubMode === "lossless" ? "h264" : "copy",
          prefer_hardware: false,
          resolution: "source",
          fps: 0,
          video_bitrate_kbps: null,
          crf: originalSubMode === "lossless" ? 0 : null,
          audio_codec: "copy",
          audio_bitrate_kbps: 192,
          custom_output_path: null,
          duration_seconds: activeRec.duration_seconds,
        };
      } else if (mode === "compressed") {
        req = {
          source_recording_id: activeRec.id,
          source_path: activeRec.file_path,
          export_mode: "compressed",
          preset: compressedPreset,
          container: "mp4",
          video_codec: compressedCodec,
          prefer_hardware: true,
          resolution: compressedRes,
          fps: compressedFps,
          video_bitrate_kbps: compressedVideoKbps,
          crf: null,
          audio_codec: "aac",
          audio_bitrate_kbps: compressedAudioKbps,
          custom_output_path: null,
          duration_seconds: activeRec.duration_seconds,
        };
      } else {
        let customOutPath: string | null = null;
        if (customOutputDir.trim()) {
          const baseName = activeRec.filename.replace(/\.[^.]+$/, "");
          customOutPath = `${customOutputDir.replace(/[\\/]+$/, "")}\\${baseName}_custom.${customContainer}`;
        }
        req = {
          source_recording_id: activeRec.id,
          source_path: activeRec.file_path,
          export_mode: "custom",
          preset: null,
          container: customContainer,
          video_codec: customVideoCodec,
          prefer_hardware: customPreferHw,
          resolution: customRes,
          fps: customFps,
          video_bitrate_kbps: customRateMode === "bitrate" ? customVideoKbps : null,
          crf: customRateMode === "crf" ? customCrf : null,
          audio_codec: customAudioCodec,
          audio_bitrate_kbps: customAudioKbps,
          custom_output_path: customOutPath,
          duration_seconds: activeRec.duration_seconds,
        };
      }

      await api.startExport(req);
    } catch (err: any) {
      setErrorMsg(String(err));
    }
  };

  const handleBrowseCustomDir = async () => {
    try {
      const chosen = await api.pickOutputFolder(customOutputDir || null);
      if (chosen) setCustomOutputDir(chosen);
    } catch (e) {
      console.error(e);
    }
  };

  const isRunning = exportProgress?.status === "running";
  const hasH265 = capabilities.available_h265_encoders.length > 0;

  if (!activeRec) {
    return (
      <div className="h-full flex flex-col items-center justify-center text-center p-12">
        <FileVideo className="w-12 h-12 text-slate-600 mb-3" />
        <h3 className="text-lg font-semibold text-slate-200">No Recording Selected for Export</h3>
        <p className="text-sm text-slate-400 max-w-md mt-1">
          Record a video first or select a recording from the Recording Library to export, remux, or compress it.
        </p>
      </div>
    );
  }

  const sizeDiffPct =
    activeRec.file_size_bytes > 0
      ? Math.round(((estimatedSizeBytes - activeRec.file_size_bytes) / activeRec.file_size_bytes) * 100)
      : 0;

  return (
    <div className="grid grid-cols-12 gap-5 h-full overflow-y-auto pr-1 pb-6 animate-fade-in">
      {/* Left Column: Source Video Summary & Selector */}
      <div className="col-span-12 lg:col-span-4 space-y-4">
        <div className="glass-panel rounded-2xl p-4 space-y-3">
          <div className="flex items-center justify-between">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-400">
              Source Recording
            </h3>
            <span className="text-xs px-2 py-0.5 rounded bg-blue-500/15 text-blue-400 font-medium">
              {activeRec.container} • {activeRec.codec}
            </span>
          </div>

          {recordings.length > 1 && (
            <select
              value={activeRec.id}
              onChange={(e) => {
                const found = recordings.find((r) => r.id === e.target.value);
                if (found) onSelectRecording(found);
              }}
              className="w-full px-3 py-2 rounded-lg bg-surface-800 border border-slate-700 text-xs text-slate-100 focus:outline-none focus:border-blue-500"
            >
              {recordings.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.filename} ({formatBytes(r.file_size_bytes)})
                </option>
              ))}
            </select>
          )}

          <div className="aspect-video rounded-lg bg-surface-950 border border-slate-800 overflow-hidden flex items-center justify-center relative">
            {activeRec.thumbnail_data_url ? (
              <img
                src={activeRec.thumbnail_data_url}
                alt={activeRec.filename}
                className="w-full h-full object-cover"
              />
            ) : (
              <FileVideo className="w-10 h-10 text-slate-700" />
            )}
            <div className="absolute bottom-2 right-2 px-2 py-0.5 rounded bg-black/80 text-[11px] font-mono text-slate-200">
              {formatDuration(activeRec.duration_seconds)}
            </div>
          </div>

          <div className="space-y-1.5 text-xs">
            <div className="font-semibold text-slate-100 truncate" title={activeRec.filename}>
              {activeRec.filename}
            </div>
            <div className="grid grid-cols-2 gap-2 pt-2 border-t border-slate-800/80 text-slate-400">
              <div>
                <span className="block text-[10px] uppercase text-slate-500">Resolution & FPS</span>
                <span className="text-slate-200 font-mono">
                  {activeRec.width}×{activeRec.height} @ {activeRec.fps}fps
                </span>
              </div>
              <div>
                <span className="block text-[10px] uppercase text-slate-500">Original Size</span>
                <span className="text-slate-200 font-mono">
                  {formatBytes(activeRec.file_size_bytes)}
                </span>
              </div>
              <div>
                <span className="block text-[10px] uppercase text-slate-500">Encoder Used</span>
                <span className="text-slate-200 font-mono">{activeRec.encoder_used}</span>
              </div>
              <div>
                <span className="block text-[10px] uppercase text-slate-500">Audio Track</span>
                <span className="text-slate-200">{activeRec.audio_mode}</span>
              </div>
            </div>
          </div>

          <div className="pt-2 flex items-center gap-2 text-[11px] text-emerald-400 bg-emerald-500/10 border border-emerald-500/20 rounded-lg px-3 py-2">
            <ShieldCheck className="w-4 h-4 shrink-0" />
            <span>Original recording is always preserved untouched after export.</span>
          </div>
        </div>

        {/* Estimated Output Comparison Card */}
        <div className="glass-panel rounded-2xl p-4 space-y-2">
          <div className="text-xs font-semibold uppercase tracking-wider text-slate-400">
            Estimated Export Output
          </div>
          <div className="flex items-baseline justify-between">
            <span className="text-2xl font-bold font-mono text-slate-100 tabular-nums">
              ~{formatBytes(estimatedSizeBytes)}
            </span>
            <span
              className={`text-xs font-semibold px-2 py-0.5 rounded ${
                sizeDiffPct < 0
                  ? "bg-emerald-500/15 text-emerald-400"
                  : sizeDiffPct === 0
                  ? "bg-blue-500/15 text-blue-400"
                  : "bg-amber-500/15 text-amber-400"
              }`}
            >
              {sizeDiffPct === 0
                ? "Stream Copy (1:1)"
                : sizeDiffPct < 0
                ? `${sizeDiffPct}% smaller`
                : `+${sizeDiffPct}% size`}
            </span>
          </div>
          <p className="text-[11px] text-slate-400">
            Actual output size depends on screen motion complexity and keyframe intervals.
          </p>
        </div>

        {/* Quick Extract Audio & GIF Card */}
        <div className="glass-panel rounded-2xl p-4 space-y-2.5">
          <div className="text-xs font-semibold uppercase tracking-wider text-zinc-400">
            Quick Convert (Audio & GIF)
          </div>
          <div className="grid grid-cols-2 gap-2 text-xs">
            <button
              disabled={isQuickBusy || (!activeRec.has_system_audio && !activeRec.has_mic_audio)}
              onClick={async () => {
                setIsQuickBusy(true);
                setQuickStatus("Extracting MP3...");
                setErrorMsg(null);
                try {
                  const [p, sz] = await api.extractAudio(activeRec.id, 0, "mp3");
                  setQuickStatus(`Saved MP3 (${formatBytes(sz)}): ${p.split(/[\\/]/).pop()}`);
                } catch (e: any) {
                  setQuickStatus(null);
                  setErrorMsg(String(e));
                } finally {
                  setIsQuickBusy(false);
                }
              }}
              className="btn-ghost px-2.5 py-2 rounded-lg font-medium disabled:opacity-40"
            >
              {activeRec.has_separate_audio_tracks ? "PC MP3" : "Audio MP3"}
            </button>
            <button
              disabled={isQuickBusy || (!activeRec.has_system_audio && !activeRec.has_mic_audio)}
              onClick={async () => {
                setIsQuickBusy(true);
                setQuickStatus("Extracting WAV...");
                setErrorMsg(null);
                try {
                  const [p, sz] = await api.extractAudio(activeRec.id, 0, "wav");
                  setQuickStatus(`Saved WAV (${formatBytes(sz)}): ${p.split(/[\\/]/).pop()}`);
                } catch (e: any) {
                  setQuickStatus(null);
                  setErrorMsg(String(e));
                } finally {
                  setIsQuickBusy(false);
                }
              }}
              className="btn-ghost px-2.5 py-2 rounded-lg font-medium disabled:opacity-40"
            >
              {activeRec.has_separate_audio_tracks ? "PC WAV" : "Audio WAV"}
            </button>
            {activeRec.has_separate_audio_tracks && (
              <>
                <button
                  disabled={isQuickBusy}
                  onClick={async () => {
                    setIsQuickBusy(true);
                    setQuickStatus("Extracting Mic MP3...");
                    setErrorMsg(null);
                    try {
                      const [p, sz] = await api.extractAudio(activeRec.id, 1, "mp3");
                      setQuickStatus(`Saved Mic MP3 (${formatBytes(sz)}): ${p.split(/[\\/]/).pop()}`);
                    } catch (e: any) {
                      setQuickStatus(null);
                      setErrorMsg(String(e));
                    } finally {
                      setIsQuickBusy(false);
                    }
                  }}
                  className="btn-ghost px-2.5 py-2 rounded-lg font-medium disabled:opacity-40"
                >
                  Mic MP3
                </button>
                <button
                  disabled={isQuickBusy}
                  onClick={async () => {
                    setIsQuickBusy(true);
                    setQuickStatus("Extracting Mic WAV...");
                    setErrorMsg(null);
                    try {
                      const [p, sz] = await api.extractAudio(activeRec.id, 1, "wav");
                      setQuickStatus(`Saved Mic WAV (${formatBytes(sz)}): ${p.split(/[\\/]/).pop()}`);
                    } catch (e: any) {
                      setQuickStatus(null);
                      setErrorMsg(String(e));
                    } finally {
                      setIsQuickBusy(false);
                    }
                  }}
                  className="btn-ghost px-2.5 py-2 rounded-lg font-medium disabled:opacity-40"
                >
                  Mic WAV
                </button>
              </>
            )}
          </div>
          <button
            disabled={isQuickBusy}
            onClick={async () => {
              setIsQuickBusy(true);
              setQuickStatus("Creating animated GIF...");
              setErrorMsg(null);
              try {
                const [p, sz] = await api.exportGif(activeRec.id, 12, 720);
                setQuickStatus(`Saved GIF (${formatBytes(sz)}): ${p.split(/[\\/]/).pop()}`);
              } catch (e: any) {
                setQuickStatus(null);
                setErrorMsg(String(e));
              } finally {
                setIsQuickBusy(false);
              }
            }}
            className="w-full btn-ghost px-3 py-2 rounded-lg text-xs font-medium disabled:opacity-40"
          >
            Export as Animated GIF (720p • 12 FPS)
          </button>

          <div className="pt-2 border-t border-[#242429] space-y-2">
            <div className="text-[11px] font-medium text-zinc-400">
              Smart Zoom Focus
            </div>
            <div className="grid grid-cols-2 gap-2 text-xs">
              <select
                value={zoomSpot}
                onChange={(e) => setZoomSpot(e.target.value as any)}
                className="control-input px-2 py-1.5 rounded-lg"
                title="Zoom focal point"
              >
                <option value="center">Center</option>
                <option value="tl">Top Left</option>
                <option value="tr">Top Right</option>
                <option value="bl">Bottom Left</option>
                <option value="br">Bottom Right</option>
              </select>
              <select
                value={zoomFactor}
                onChange={(e) => setZoomFactor(Number(e.target.value))}
                className="control-input px-2 py-1.5 rounded-lg"
                title="Zoom strength"
              >
                <option value={1.25}>1.25× Zoom</option>
                <option value={1.5}>1.5× Zoom</option>
                <option value={1.75}>1.75× Zoom</option>
                <option value={2.0}>2.0× Zoom</option>
              </select>
            </div>
            <button
              disabled={isQuickBusy}
              onClick={async () => {
                const coords: Record<string, [number, number]> = {
                  center: [0.5, 0.5],
                  tl: [0.1, 0.1],
                  tr: [0.9, 0.1],
                  bl: [0.1, 0.9],
                  br: [0.9, 0.9],
                };
                const [fx, fy] = coords[zoomSpot] || [0.5, 0.5];
                setIsQuickBusy(true);
                setQuickStatus("Rendering Smart Zoom Focus video...");
                setErrorMsg(null);
                try {
                  const saved = await api.exportZoomFocus(activeRec.id, fx, fy, zoomFactor);
                  setQuickStatus(`Saved Zoom copy (${formatBytes(saved.file_size_bytes)}): ${saved.filename}`);
                } catch (e: any) {
                  setQuickStatus(null);
                  setErrorMsg(String(e));
                } finally {
                  setIsQuickBusy(false);
                }
              }}
              className="w-full btn-ghost px-3 py-2 rounded-lg text-xs font-medium disabled:opacity-40"
            >
              Export Smart Zoom ({zoomFactor}×)
            </button>
          </div>

          <div className="pt-2 border-t border-[#242429]">
            <button
              disabled={isQuickBusy || (!activeRec.has_mic_audio && !activeRec.has_system_audio)}
              onClick={async () => {
                const trackIdx = activeRec.has_separate_audio_tracks ? 1 : 0;
                setIsQuickBusy(true);
                setQuickStatus("Generating offline subtitles (.srt) with Whisper...");
                setErrorMsg(null);
                try {
                  const [p, sz] = await api.generateSubtitles(activeRec.id, trackIdx);
                  setQuickStatus(`Saved Subtitles (${formatBytes(sz)}): ${p.split(/[\\/]/).pop()}`);
                } catch (e: any) {
                  setQuickStatus(null);
                  setErrorMsg(String(e));
                } finally {
                  setIsQuickBusy(false);
                }
              }}
              className="w-full btn-ghost px-3 py-2 rounded-lg text-xs font-medium disabled:opacity-40"
              title="Uses local OpenAI Whisper or whisper-cli.exe if installed"
            >
              Generate Offline Subtitles (.srt)
            </button>
          </div>

          <div className="pt-2 border-t border-[#242429] space-y-2 text-xs">
            <div className="text-[11px] font-medium text-zinc-400">
              Creator Tools
            </div>
            <div className="flex gap-2">
              <select
                value={speedVal}
                onChange={(e) => setSpeedVal(Number(e.target.value))}
                className="control-input px-2 py-1.5 rounded-lg"
                title="Playback speed"
              >
                <option value={0.5}>0.5×</option>
                <option value={0.75}>0.75×</option>
                <option value={1.25}>1.25×</option>
                <option value={1.5}>1.5×</option>
                <option value={2.0}>2.0×</option>
              </select>
              <button
                disabled={isQuickBusy}
                onClick={async () => {
                  setIsQuickBusy(true);
                  setQuickStatus(`Exporting ${speedVal}× speed video...`);
                  setErrorMsg(null);
                  try {
                    const saved = await api.exportSpeed(activeRec.id, speedVal);
                    setQuickStatus(`Saved ${speedVal}× (${formatBytes(saved.file_size_bytes)}): ${saved.filename}`);
                  } catch (e: any) {
                    setQuickStatus(null);
                    setErrorMsg(String(e));
                  } finally {
                    setIsQuickBusy(false);
                  }
                }}
                className="flex-1 btn-ghost px-2.5 py-1.5 rounded-lg font-medium disabled:opacity-40"
              >
                Apply Speed
              </button>
            </div>

            <div className="grid grid-cols-2 gap-2">
              <button
                disabled={isQuickBusy}
                onClick={async () => {
                  setIsQuickBusy(true);
                  setQuickStatus("Creating 9:16 Vertical Shorts/Reels...");
                  setErrorMsg(null);
                  try {
                    const saved = await api.exportVertical(activeRec.id);
                    setQuickStatus(`Saved 9:16 (${formatBytes(saved.file_size_bytes)}): ${saved.filename}`);
                  } catch (e: any) {
                    setQuickStatus(null);
                    setErrorMsg(String(e));
                  } finally {
                    setIsQuickBusy(false);
                  }
                }}
                className="btn-ghost px-2 py-1.5 rounded-lg font-medium disabled:opacity-40"
              >
                9:16 Shorts
              </button>
              <button
                disabled={isQuickBusy || (!activeRec.has_mic_audio && !activeRec.has_system_audio)}
                onClick={async () => {
                  setIsQuickBusy(true);
                  setQuickStatus("Removing silent pauses...");
                  setErrorMsg(null);
                  try {
                    const saved = await api.exportSilenceCut(activeRec.id);
                    setQuickStatus(`Saved Jump-Cut (${formatBytes(saved.file_size_bytes)}): ${saved.filename}`);
                  } catch (e: any) {
                    setQuickStatus(null);
                    setErrorMsg(String(e));
                  } finally {
                    setIsQuickBusy(false);
                  }
                }}
                className="btn-ghost px-2 py-1.5 rounded-lg font-medium disabled:opacity-40"
              >
                Cut Silence
              </button>
            </div>

            <div className="flex gap-1.5">
              <input
                type="text"
                value={wmText}
                onChange={(e) => setWmText(e.target.value)}
                placeholder="Watermark text..."
                className="control-input flex-1 min-w-0 px-2.5 py-1.5 rounded-lg"
              />
              <select
                value={wmCorner}
                onChange={(e) => setWmCorner(e.target.value as any)}
                className="control-input px-1.5 py-1.5 rounded-lg"
                title="Corner"
              >
                <option value="br">BR</option>
                <option value="bl">BL</option>
                <option value="tr">TR</option>
                <option value="tl">TL</option>
              </select>
              <button
                disabled={isQuickBusy || !wmText.trim()}
                onClick={async () => {
                  setIsQuickBusy(true);
                  setQuickStatus("Applying watermark...");
                  setErrorMsg(null);
                  try {
                    const saved = await api.exportWatermark(activeRec.id, wmText, wmCorner);
                    setQuickStatus(`Saved Watermarked (${formatBytes(saved.file_size_bytes)}): ${saved.filename}`);
                  } catch (e: any) {
                    setQuickStatus(null);
                    setErrorMsg(String(e));
                  } finally {
                    setIsQuickBusy(false);
                  }
                }}
                className="btn-ghost px-2.5 py-1.5 rounded-lg font-medium disabled:opacity-40"
              >
                Add
              </button>
            </div>
          </div>

          {quickStatus && (
            <p className="text-[11px] text-emerald-400 break-all">{quickStatus}</p>
          )}
        </div>
      </div>

      {/* Right Column: Three Required Export Options */}
      <div className="col-span-12 lg:col-span-8 space-y-4">
        {/* 3 Mode Tabs */}
        <div className="grid grid-cols-3 gap-3">
          <button
            onClick={() => setMode("original")}
            className={`p-3.5 rounded-2xl border text-left transition-all duration-150 ${
              mode === "original"
                ? "bg-blue-500/15 border-blue-400/70 text-slate-100 shadow-lg shadow-blue-500/15"
                : "glass-panel text-slate-400 hover:border-white/15 hover:text-slate-200"
            }`}
          >
            <div className="flex items-center gap-2 font-semibold text-sm text-slate-100">
              <HardDrive className="w-4 h-4 text-blue-400" />
              1. Original Quality
            </div>
            <p className="text-[11px] text-slate-400 mt-1">
              Zero-reencode stream copy remux or lossless master export.
            </p>
          </button>

          <button
            onClick={() => setMode("compressed")}
            className={`p-3.5 rounded-2xl border text-left transition-all duration-150 ${
              mode === "compressed"
                ? "bg-emerald-500/15 border-emerald-400/70 text-slate-100 shadow-lg shadow-emerald-500/15"
                : "glass-panel text-slate-400 hover:border-white/15 hover:text-slate-200"
            }`}
          >
            <div className="flex items-center gap-2 font-semibold text-sm text-slate-100">
              <Sparkles className="w-4 h-4 text-emerald-400" />
              2. Compressed Video
            </div>
            <p className="text-[11px] text-slate-400 mt-1">
              Reduce file size for sharing with H.264/H.265 presets & bitrate control.
            </p>
          </button>

          <button
            onClick={() => setMode("custom")}
            className={`p-3.5 rounded-2xl border text-left transition-all duration-150 ${
              mode === "custom"
                ? "bg-purple-500/15 border-purple-400/70 text-slate-100 shadow-lg shadow-purple-500/15"
                : "glass-panel text-slate-400 hover:border-white/15 hover:text-slate-200"
            }`}
          >
            <div className="flex items-center gap-2 font-semibold text-sm text-slate-100">
              <Sliders className="w-4 h-4 text-purple-400" />
              3. Custom Export
            </div>
            <p className="text-[11px] text-slate-400 mt-1">
              Full control over MP4/MKV container, codecs, CRF/Bitrate, and audio.
            </p>
          </button>
        </div>

        {/* Configuration Panel for Selected Mode */}
        <div className="glass-panel rounded-2xl p-5 space-y-5">
          {mode === "original" && (
            <div className="space-y-4">
              <div className="p-3.5 rounded-lg bg-surface-850 border border-slate-800 text-xs space-y-1.5">
                <div className="font-semibold text-slate-200 flex items-center gap-2">
                  <AlertTriangle className="w-4 h-4 text-amber-400" />
                  Source Capture Compression Notice
                </div>
                <p className="text-slate-400 leading-relaxed">
                  {activeRec.is_lossless
                    ? "This recording was captured using Lossless (CRF 0) encoding. Exporting via Stream Copy preserves 100% mathematically lossless source pixels."
                    : `This recording was encoded during live capture using ${activeRec.codec} (${activeRec.encoder_used}). Using Direct Stream-Copy / Remux copies the exact video & audio packets without re-encoding, preventing any generation loss and finishing nearly instantaneously.`}
                </p>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <button
                  onClick={() => setOriginalSubMode("remux")}
                  className={`p-3.5 rounded-lg border text-left ${
                    originalSubMode === "remux"
                      ? "bg-blue-600/15 border-blue-500 text-slate-100"
                      : "bg-surface-850 border-slate-800 text-slate-400"
                  }`}
                >
                  <div className="font-semibold text-xs text-slate-100">
                    Direct Stream-Copy / Remux (Recommended)
                  </div>
                  <div className="text-[11px] text-slate-400 mt-1">
                    Preserves exact source resolution ({activeRec.width}×{activeRec.height}), {activeRec.fps} FPS, and audio with zero re-encoding.
                  </div>
                </button>

                <button
                  onClick={() => setOriginalSubMode("lossless")}
                  className={`p-3.5 rounded-lg border text-left ${
                    originalSubMode === "lossless"
                      ? "bg-blue-600/15 border-blue-500 text-slate-100"
                      : "bg-surface-850 border-slate-800 text-slate-400"
                  }`}
                >
                  <div className="font-semibold text-xs text-slate-100">
                    Lossless Archival Re-Encode (H.264 CRF 0)
                  </div>
                  <div className="text-[11px] text-slate-400 mt-1">
                    Re-encodes into a mathematically lossless H.264 stream (larger file size, ideal for video editing suites).
                  </div>
                </button>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-300 mb-1.5">
                  Output Container Format
                </label>
                <div className="flex gap-2">
                  {(["mp4", "mkv"] as const).map((fmt) => (
                    <button
                      key={fmt}
                      onClick={() => setOriginalContainer(fmt)}
                      className={`px-4 py-2 rounded-lg text-xs font-semibold uppercase border ${
                        originalContainer === fmt
                          ? "bg-blue-600 border-blue-500 text-white"
                          : "bg-surface-800 border-slate-700 text-slate-300"
                      }`}
                    >
                      .{fmt}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          )}

          {mode === "compressed" && (
            <div className="space-y-4">
              <div>
                <label className="block text-xs font-medium text-slate-300 mb-2">
                  Compression Preset
                </label>
                <div className="grid grid-cols-3 gap-3">
                  {[
                    {
                      id: "smaller" as const,
                      title: "Smaller File",
                      desc: "720p • 30 FPS • 1.8 Mbps (Best for email/Discord)",
                    },
                    {
                      id: "balanced" as const,
                      title: "Balanced",
                      desc: "Source Res • 4.2 Mbps (Great clarity & compact size)",
                    },
                    {
                      id: "high" as const,
                      title: "High Quality",
                      desc: "Source Res • 8.5 Mbps (Crisp text & IDE details)",
                    },
                  ].map((p) => (
                    <button
                      key={p.id}
                      onClick={() => applyCompressedPreset(p.id)}
                      className={`p-3 rounded-lg border text-left transition ${
                        compressedPreset === p.id
                          ? "bg-emerald-500/15 border-emerald-500 text-slate-100"
                          : "bg-surface-850 border-slate-800 text-slate-400 hover:bg-surface-800"
                      }`}
                    >
                      <div className="font-semibold text-xs text-slate-100">{p.title}</div>
                      <div className="text-[11px] text-slate-400 mt-0.5">{p.desc}</div>
                    </button>
                  ))}
                </div>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-3 gap-4 pt-2">
                <div>
                  <label className="block text-xs font-medium text-slate-300 mb-1">
                    Video Codec
                  </label>
                  <select
                    value={compressedCodec}
                    onChange={(e) => setCompressedCodec(e.target.value as "h264" | "h265")}
                    className="w-full px-3 py-2 rounded-lg bg-surface-800 border border-slate-700 text-xs text-slate-100"
                  >
                    <option value="h264">H.264 / AVC (Universal)</option>
                    {hasH265 && <option value="h265">H.265 / HEVC (High Efficiency)</option>}
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-300 mb-1">
                    Target Resolution
                  </label>
                  <select
                    value={compressedRes}
                    onChange={(e) => setCompressedRes(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg bg-surface-800 border border-slate-700 text-xs text-slate-100"
                  >
                    <option value="source">
                      Source ({activeRec.width}×{activeRec.height})
                    </option>
                    <option value="1440p">1440p (QHD)</option>
                    <option value="1080p">1080p (Full HD)</option>
                    <option value="720p">720p (HD)</option>
                    <option value="480p">480p (SD)</option>
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-300 mb-1">
                    Frame Rate (FPS)
                  </label>
                  <select
                    value={compressedFps}
                    onChange={(e) => setCompressedFps(Number(e.target.value))}
                    className="w-full px-3 py-2 rounded-lg bg-surface-800 border border-slate-700 text-xs text-slate-100"
                  >
                    <option value={0}>Same as Source ({activeRec.fps} FPS)</option>
                    <option value={60}>60 FPS</option>
                    <option value={30}>30 FPS</option>
                    <option value={24}>24 FPS</option>
                    <option value={15}>15 FPS</option>
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-1">
                <div>
                  <div className="flex justify-between text-xs mb-1">
                    <span className="text-slate-300 font-medium">Video Bitrate</span>
                    <span className="font-mono text-blue-400">{compressedVideoKbps} kbps</span>
                  </div>
                  <input
                    type="range"
                    min={500}
                    max={20000}
                    step={100}
                    value={compressedVideoKbps}
                    onChange={(e) => setCompressedVideoKbps(Number(e.target.value))}
                    className="w-full accent-blue-500"
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-300 mb-1">
                    Audio Bitrate
                  </label>
                  <select
                    value={compressedAudioKbps}
                    onChange={(e) => setCompressedAudioKbps(Number(e.target.value))}
                    className="w-full px-3 py-2 rounded-lg bg-surface-800 border border-slate-700 text-xs text-slate-100"
                  >
                    <option value={96}>96 kbps (Compact)</option>
                    <option value={128}>128 kbps (Standard)</option>
                    <option value={160}>160 kbps (Balanced)</option>
                    <option value={192}>192 kbps (High Quality)</option>
                    <option value={320}>320 kbps (Studio)</option>
                  </select>
                </div>
              </div>
            </div>
          )}

          {mode === "custom" && (
            <div className="space-y-4">
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-300 mb-1">
                    Container
                  </label>
                  <select
                    value={customContainer}
                    onChange={(e) => setCustomContainer(e.target.value as "mp4" | "mkv")}
                    className="w-full px-3 py-2 rounded-lg bg-surface-800 border border-slate-700 text-xs text-slate-100"
                  >
                    <option value="mp4">MP4 (Standard)</option>
                    <option value="mkv">MKV (Matroska)</option>
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-300 mb-1">
                    Video Codec
                  </label>
                  <select
                    value={customVideoCodec}
                    onChange={(e) =>
                      setCustomVideoCodec(e.target.value as "h264" | "h265" | "copy")
                    }
                    className="w-full px-3 py-2 rounded-lg bg-surface-800 border border-slate-700 text-xs text-slate-100"
                  >
                    <option value="h264">H.264 / AVC</option>
                    {hasH265 && <option value="h265">H.265 / HEVC</option>}
                    <option value="copy">Stream Copy (No Re-encode)</option>
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-300 mb-1">
                    Resolution
                  </label>
                  <select
                    value={customRes}
                    onChange={(e) => setCustomRes(e.target.value)}
                    disabled={customVideoCodec === "copy"}
                    className="w-full px-3 py-2 rounded-lg bg-surface-800 border border-slate-700 text-xs text-slate-100 disabled:opacity-50"
                  >
                    <option value="source">Source ({activeRec.width}×{activeRec.height})</option>
                    <option value="2160p">2160p (4K)</option>
                    <option value="1440p">1440p (2K)</option>
                    <option value="1080p">1080p (Full HD)</option>
                    <option value="720p">720p (HD)</option>
                    <option value="480p">480p (SD)</option>
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-300 mb-1">
                    Frame Rate
                  </label>
                  <select
                    value={customFps}
                    onChange={(e) => setCustomFps(Number(e.target.value))}
                    disabled={customVideoCodec === "copy"}
                    className="w-full px-3 py-2 rounded-lg bg-surface-800 border border-slate-700 text-xs text-slate-100 disabled:opacity-50"
                  >
                    <option value={0}>Source ({activeRec.fps} FPS)</option>
                    <option value={60}>60 FPS</option>
                    <option value={30}>30 FPS</option>
                    <option value={24}>24 FPS</option>
                    <option value={15}>15 FPS</option>
                  </select>
                </div>
              </div>

              {customVideoCodec !== "copy" && (
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 items-end">
                  <div>
                    <label className="block text-xs font-medium text-slate-300 mb-1">
                      Quality Control Mode
                    </label>
                    <select
                      value={customRateMode}
                      onChange={(e) => setCustomRateMode(e.target.value as "bitrate" | "crf")}
                      className="w-full px-3 py-2 rounded-lg bg-surface-800 border border-slate-700 text-xs text-slate-100"
                    >
                      <option value="bitrate">Target Bitrate (kbps)</option>
                      <option value="crf">Constant Quality (CRF)</option>
                    </select>
                  </div>

                  {customRateMode === "bitrate" ? (
                    <div>
                      <div className="flex justify-between text-xs mb-1">
                        <span className="text-slate-300">Bitrate</span>
                        <span className="font-mono text-blue-400">{customVideoKbps} kbps</span>
                      </div>
                      <input
                        type="range"
                        min={500}
                        max={35000}
                        step={250}
                        value={customVideoKbps}
                        onChange={(e) => setCustomVideoKbps(Number(e.target.value))}
                        className="w-full accent-blue-500"
                      />
                    </div>
                  ) : (
                    <div>
                      <div className="flex justify-between text-xs mb-1">
                        <span className="text-slate-300">CRF (Lower = Higher Quality)</span>
                        <span className="font-mono text-blue-400">CRF {customCrf}</span>
                      </div>
                      <input
                        type="range"
                        min={14}
                        max={34}
                        step={1}
                        value={customCrf}
                        onChange={(e) => setCustomCrf(Number(e.target.value))}
                        className="w-full accent-blue-500"
                      />
                    </div>
                  )}

                  <label className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer pb-1.5">
                    <input
                      type="checkbox"
                      checked={customPreferHw}
                      onChange={(e) => setCustomPreferHw(e.target.checked)}
                      className="rounded accent-blue-500"
                    />
                    <Cpu className="w-3.5 h-3.5 text-blue-400" />
                    Prefer Hardware Encoder
                  </label>
                </div>
              )}

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-300 mb-1">
                    Audio Codec
                  </label>
                  <select
                    value={customAudioCodec}
                    onChange={(e) =>
                      setCustomAudioCodec(
                        e.target.value as "aac" | "opus" | "mp3" | "copy" | "none"
                      )
                    }
                    className="w-full px-3 py-2 rounded-lg bg-surface-800 border border-slate-700 text-xs text-slate-100"
                  >
                    <option value="aac">AAC (Standard)</option>
                    <option value="opus">Opus (High Efficiency)</option>
                    <option value="mp3">MP3</option>
                    <option value="copy">Stream Copy Audio</option>
                    <option value="none">Strip Audio (Mute)</option>
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-300 mb-1">
                    Audio Bitrate
                  </label>
                  <select
                    value={customAudioKbps}
                    onChange={(e) => setCustomAudioKbps(Number(e.target.value))}
                    disabled={customAudioCodec === "copy" || customAudioCodec === "none"}
                    className="w-full px-3 py-2 rounded-lg bg-surface-800 border border-slate-700 text-xs text-slate-100 disabled:opacity-50"
                  >
                    <option value={96}>96 kbps</option>
                    <option value={128}>128 kbps</option>
                    <option value={160}>160 kbps</option>
                    <option value={192}>192 kbps</option>
                    <option value={256}>256 kbps</option>
                    <option value={320}>320 kbps</option>
                  </select>
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-300 mb-1">
                  Output Destination Folder (Optional — defaults to source folder)
                </label>
                <div className="flex gap-2">
                  <input
                    type="text"
                    value={customOutputDir}
                    onChange={(e) => setCustomOutputDir(e.target.value)}
                    placeholder="Same directory as original recording"
                    className="flex-1 px-3 py-2 rounded-lg bg-surface-800 border border-slate-700 text-xs text-slate-100"
                  />
                  <button
                    onClick={handleBrowseCustomDir}
                    className="px-3 py-2 rounded-lg bg-surface-800 hover:bg-surface-700 border border-slate-700 text-xs text-slate-200 flex items-center gap-1.5"
                  >
                    <FolderOpen className="w-3.5 h-3.5 text-blue-400" />
                    Browse
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* Export Action & Live Progress Section */}
          <div className="pt-4 border-t border-slate-800 flex items-center justify-between gap-4">
            <div className="text-xs text-slate-400">
              Encoder:{" "}
              <span className="text-slate-200 font-mono">
                {mode === "original" && originalSubMode === "remux"
                  ? "Stream Copy (Direct Remux)"
                  : capabilities.recommended_h264}
              </span>
            </div>

            <div className="flex items-center gap-3">
              {isRunning ? (
                <button
                  onClick={() => api.cancelExport()}
                  className="flex items-center gap-2 px-4 py-2.5 rounded-lg bg-red-600/20 hover:bg-red-600/30 border border-red-500/40 text-red-300 text-xs font-semibold transition"
                >
                  <XCircle className="w-4 h-4" />
                  Cancel Export Safely
                </button>
              ) : (
                <button
                  onClick={handleStartExport}
                  className="flex items-center gap-2 px-5 py-2.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold shadow-lg transition"
                >
                  <Play className="w-4 h-4 fill-current" />
                  Start Export
                </button>
              )}
            </div>
          </div>

          {errorMsg && (
            <div className="p-3 rounded-lg bg-red-500/10 border border-red-500/30 text-xs text-red-300 flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0 text-red-400" />
              <span>{errorMsg}</span>
            </div>
          )}

          {exportProgress && (
            <div className="p-4 rounded-xl bg-surface-850 border border-slate-800 space-y-2.5">
              <div className="flex items-center justify-between text-xs">
                <div className="flex items-center gap-2 font-semibold">
                  {exportProgress.status === "completed" ? (
                    <CheckCircle2 className="w-4 h-4 text-emerald-400" />
                  ) : exportProgress.status === "error" ||
                    exportProgress.status === "cancelled" ? (
                    <AlertTriangle className="w-4 h-4 text-amber-400" />
                  ) : (
                    <Sparkles className="w-4 h-4 text-blue-400 animate-spin" />
                  )}
                  <span className="text-slate-100">{exportProgress.message}</span>
                </div>
                <span className="font-mono text-slate-400">
                  {exportProgress.progress_percent.toFixed(0)}% •{" "}
                  {exportProgress.elapsed_seconds.toFixed(1)}s
                </span>
              </div>

              <div className="w-full h-2 bg-surface-700 rounded-full overflow-hidden">
                <div
                  className={`h-full transition-all duration-200 ${
                    exportProgress.status === "completed"
                      ? "bg-emerald-500"
                      : exportProgress.status === "error"
                      ? "bg-red-500"
                      : "bg-blue-500"
                  }`}
                  style={{ width: `${Math.min(100, exportProgress.progress_percent)}%` }}
                />
              </div>

              {exportProgress.status === "completed" && exportProgress.output_path && (
                <div className="pt-2 flex items-center justify-between text-xs border-t border-slate-800/80">
                  <div className="text-slate-300 truncate max-w-md">
                    Saved:{" "}
                    <span className="font-mono text-slate-100">
                      {exportProgress.output_path}
                    </span>{" "}
                    {exportProgress.output_size_bytes && (
                      <span className="text-emerald-400 font-semibold ml-1">
                        ({formatBytes(exportProgress.output_size_bytes)})
                      </span>
                    )}
                  </div>
                  <button
                    onClick={() => {
                      const folder = exportProgress.output_path!.replace(/\\[^\\]+$/, "");
                      api.openOutputFolder(folder);
                    }}
                    className="px-3 py-1.5 rounded-lg bg-surface-800 hover:bg-surface-700 text-blue-400 font-medium flex items-center gap-1.5 shrink-0"
                  >
                    <FolderOpen className="w-3.5 h-3.5" />
                    Open Output Folder
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
