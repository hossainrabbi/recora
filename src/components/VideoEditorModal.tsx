import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import {
  Camera,
  Check,
  Download,
  FlipHorizontal,
  FlipVertical,
  Link2,
  Loader2,
  Music,
  Pause,
  Play,
  RotateCcw,
  RotateCw,
  Scissors,
  SkipBack,
  SkipForward,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  Type,
  Undo2,
  Redo2,
  Unlink2,
  Volume2,
  VolumeX,
  X,
  ZoomIn,
  ZoomOut,
  Film,
} from "lucide-react";
import { RecordingItem, formatDuration } from "../types";
import { api } from "../api";
import { CustomSlider, SegmentedControl, ToggleSwitch } from "./ui";

interface EditorAudioStreamInfo {
  stream_index: number;
  title: string;
  codec: string;
  channels: number;
  sample_rate: number;
  waveform: number[];
}

interface VideoEditorInfo {
  duration_seconds: number;
  width: number;
  height: number;
  fps: number;
  audio_streams: EditorAudioStreamInfo[];
  filmstrip: string[];
}

interface VideoClip {
  id: string;
  start: number;
  end: number;
  speed: number;
  deleted: boolean;
  reverse?: boolean;
  freeze_duration?: number;
}

interface BlurRegion {
  id: string;
  x_pct: number;
  y_pct: number;
  w_pct: number;
  h_pct: number;
  start: number;
  end: number;
  strength: number;
}

interface TimedTextItem {
  id: string;
  text: string;
  x_pct: number;
  y_pct: number;
  start: number;
  end: number;
  font_size: number;
}

interface ZoomKeyframe {
  id: string;
  start: number;
  end: number;
  scale: number;
  x_pct: number;
  y_pct: number;
}

interface AudioTrackState {
  stream_index: number;
  title: string;
  codec: string;
  channels: number;
  sample_rate: number;
  waveform: number[];
  muted: boolean;
  volume: number;
  noise_remove: boolean;
  normalize: boolean;
  remove_silence: boolean;
  fade_in: number;
  fade_out: number;
  trim_start: number;
  trim_end: number;
  linked: boolean;
}

interface Props {
  recording: RecordingItem;
  onClose: () => void;
  onExported: (newItem: RecordingItem) => void;
  onNotice: (type: "success" | "error" | "info", text: string) => void;
}

type InspectorTab = "video" | "audio" | "overlay" | "export";

const makeClipId = () => `c_${Math.random().toString(36).slice(2, 9)}`;

function formatTimecode(sec: number): string {
  const s = Math.max(0, sec);
  const mins = Math.floor(s / 60);
  const rem = s - mins * 60;
  return `${String(mins).padStart(2, "0")}:${rem.toFixed(1).padStart(4, "0")}`;
}

const LabeledSlider: React.FC<{
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  formatValue: (v: number) => string;
  onChange: (v: number) => void;
}> = ({ label, value, min, max, step = 0.05, formatValue, onChange }) => (
  <div className="space-y-1">
    <div className="flex items-center justify-between text-[11px]">
      <span className="text-zinc-300">{label}</span>
      <span className="font-mono text-zinc-400">{formatValue(value)}</span>
    </div>
    <CustomSlider value={value} min={min} max={max} step={step} onChange={onChange} />
  </div>
);

export const VideoEditorModal: React.FC<Props> = ({
  recording,
  onClose,
  onExported,
  onNotice,
}) => {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const timelineScrollRef = useRef<HTMLDivElement | null>(null);
  const rulerRef = useRef<HTMLDivElement | null>(null);

  const [loading, setLoading] = useState(true);
  const [info, setInfo] = useState<VideoEditorInfo | null>(null);
  const [duration, setDuration] = useState<number>(Math.max(0.5, recording.duration_seconds));

  const [clips, setClips] = useState<VideoClip[]>([
    { id: makeClipId(), start: 0, end: Math.max(0.5, recording.duration_seconds), speed: 1, deleted: false },
  ]);
  const [selectedClipId, setSelectedClipId] = useState<string | null>(null);
  const [audioTracks, setAudioTracks] = useState<AudioTrackState[]>([]);
  const [selectedAudioIdx, setSelectedAudioIdx] = useState<number>(0);

  // Undo / Redo history for clips
  const [history, setHistory] = useState<VideoClip[][]>([]);
  const [future, setFuture] = useState<VideoClip[][]>([]);

  // Playback & timeline
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [zoom, setZoom] = useState(1);
  const [inspectorTab, setInspectorTab] = useState<InspectorTab>("video");

  // Video FX
  const [globalSpeed, setGlobalSpeed] = useState<number>(1);
  const [cropAspect, setCropAspect] = useState<string>("original");
  const [rotation, setRotation] = useState<number>(0);
  const [flipH, setFlipH] = useState(false);
  const [flipV, setFlipV] = useState(false);
  const [brightness, setBrightness] = useState<number>(0);
  const [contrast, setContrast] = useState<number>(1);
  const [saturation, setSaturation] = useState<number>(1);
  const [watermarkText, setWatermarkText] = useState<string>("");
  const [watermarkPos, setWatermarkPos] = useState<string>("bottom-right");
  const [keepSeparateTracks, setKeepSeparateTracks] = useState<boolean>(true);
  const [blurRegions, setBlurRegions] = useState<BlurRegion[]>([]);
  const [timedTexts, setTimedTexts] = useState<TimedTextItem[]>([]);
  const [zoomKeyframes, setZoomKeyframes] = useState<ZoomKeyframe[]>([]);
  const [srtPath, setSrtPath] = useState<string>("");
  const [extraAudioPath, setExtraAudioPath] = useState<string>("");
  const [extraAudioVolume, setExtraAudioVolume] = useState<number>(0.35);
  const [autoDucking, setAutoDucking] = useState<boolean>(false);
  const [dragOverlay, setDragOverlay] = useState<
    | { kind: "blur"; id: string; startX: number; startY: number; origX: number; origY: number }
    | { kind: "blur-resize"; id: string; startX: number; startY: number; origW: number; origH: number }
    | { kind: "text"; id: string; startX: number; startY: number; origX: number; origY: number }
    | null
  >(null);
  const previewBoxRef = useRef<HTMLDivElement | null>(null);
  const draftStorageKey = `recora_editor_draft_${recording.id}`;

  useEffect(() => {
    if (!dragOverlay) return;
    const onMove = (e: MouseEvent) => {
      const box = previewBoxRef.current?.getBoundingClientRect();
      if (!box || box.width === 0 || box.height === 0) return;
      const dx = (e.clientX - dragOverlay.startX) / box.width;
      const dy = (e.clientY - dragOverlay.startY) / box.height;
      if (dragOverlay.kind === "blur") {
        setBlurRegions((prev) =>
          prev.map((b) =>
            b.id === dragOverlay.id
              ? {
                  ...b,
                  x_pct: Math.max(0, Math.min(1 - b.w_pct, dragOverlay.origX + dx)),
                  y_pct: Math.max(0, Math.min(1 - b.h_pct, dragOverlay.origY + dy)),
                }
              : b
          )
        );
      } else if (dragOverlay.kind === "blur-resize") {
        setBlurRegions((prev) =>
          prev.map((b) =>
            b.id === dragOverlay.id
              ? {
                  ...b,
                  w_pct: Math.max(0.06, Math.min(1 - b.x_pct, dragOverlay.origW + dx)),
                  h_pct: Math.max(0.05, Math.min(1 - b.y_pct, dragOverlay.origH + dy)),
                }
              : b
          )
        );
      } else {
        setTimedTexts((prev) =>
          prev.map((t) =>
            t.id === dragOverlay.id
              ? {
                  ...t,
                  x_pct: Math.max(0.05, Math.min(0.95, dragOverlay.origX + dx)),
                  y_pct: Math.max(0.05, Math.min(0.95, dragOverlay.origY + dy)),
                }
              : t
          )
        );
      }
    };
    const onUp = () => setDragOverlay(null);
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    return () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
  }, [dragOverlay]);

  // Action states
  const [exporting, setExporting] = useState(false);
  const [exportElapsed, setExportElapsed] = useState(0);
  const [capturingFrame, setCapturingFrame] = useState(false);

  // Sync live volume/mute preview with audio tracks
  useEffect(() => {
    const v = videoRef.current;
    if (!v || audioTracks.length === 0) return;
    const allMuted = audioTracks.every((t) => t.muted);
    v.muted = allMuted;
    const active = audioTracks[selectedAudioIdx] || audioTracks.find((t) => !t.muted);
    if (active) {
      v.volume = Math.max(0, Math.min(1, active.volume));
    }
  }, [audioTracks, selectedAudioIdx]);

  // Track elapsed render time while exporting
  useEffect(() => {
    if (!exporting) {
      setExportElapsed(0);
      return;
    }
    const id = window.setInterval(() => setExportElapsed((s) => s + 1), 1000);
    return () => window.clearInterval(id);
  }, [exporting]);
  const [extractingTrack, setExtractingTrack] = useState<number | null>(null);
  const [draggingPlayhead, setDraggingPlayhead] = useState(false);

  const videoSrc = useMemo(() => convertFileSrc(recording.file_path), [recording.file_path]);

  // Load metadata, filmstrip & waveforms
  useEffect(() => {
    let active = true;
    setLoading(true);
    invoke<VideoEditorInfo>("probe_editor_video", { id: recording.id })
      .then((res) => {
        if (!active) return;
        const dur = Math.max(0.5, res.duration_seconds || recording.duration_seconds);
        setInfo(res);
        setDuration(dur);
        const firstId = makeClipId();
        setClips([{ id: firstId, start: 0, end: dur, speed: 1, deleted: false }]);
        setSelectedClipId(firstId);
        setAudioTracks(
          res.audio_streams.map((s) => ({
            ...s,
            muted: false,
            volume: 1,
            noise_remove: s.title.toLowerCase().includes("mic"),
            normalize: false,
            remove_silence: false,
            fade_in: 0,
            fade_out: 0,
            trim_start: 0,
            trim_end: dur,
            linked: true,
          }))
        );
      })
      .catch((err) => {
        if (!active) return;
        onNotice("error", `Failed loading editor data: ${String(err)}`);
        const dur = Math.max(0.5, recording.duration_seconds);
        const firstId = makeClipId();
        setClips([{ id: firstId, start: 0, end: dur, speed: 1, deleted: false }]);
        setSelectedClipId(firstId);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [recording.id, recording.duration_seconds, onNotice]);

  const pushClipsWithHistory = useCallback((next: VideoClip[]) => {
    setClips((prev) => {
      setHistory((h) => [...h.slice(-24), prev]);
      setFuture([]);
      return next;
    });
  }, []);

  const handleUndo = useCallback(() => {
    setHistory((h) => {
      if (h.length === 0) return h;
      const previous = h[h.length - 1];
      setClips((cur) => {
        setFuture((f) => [cur, ...f.slice(0, 24)]);
        return previous;
      });
      return h.slice(0, -1);
    });
  }, []);

  const handleRedo = useCallback(() => {
    setFuture((f) => {
      if (f.length === 0) return f;
      const next = f[0];
      setClips((cur) => {
        setHistory((h) => [...h.slice(-24), cur]);
        return next;
      });
      return f.slice(1);
    });
  }, []);

  const allLinked = audioTracks.length === 0 || audioTracks.every((t) => t.linked);

  const toggleAllLinked = useCallback(() => {
    setAudioTracks((tracks) => {
      const target = !tracks.every((t) => t.linked);
      return tracks.map((t) => ({ ...t, linked: target }));
    });
  }, []);

  const seekTo = useCallback(
    (t: number) => {
      const clamped = Math.max(0, Math.min(duration, t));
      setCurrentTime(clamped);
      if (videoRef.current) {
        videoRef.current.currentTime = clamped;
      }
    },
    [duration]
  );

  const togglePlay = useCallback(() => {
    const v = videoRef.current;
    if (!v) return;
    if (v.paused) {
      v.play().catch(() => {});
      setIsPlaying(true);
    } else {
      v.pause();
      setIsPlaying(false);
    }
  }, []);

  const handleSplitAtPlayhead = useCallback(() => {
    const t = currentTime;
    const idx = clips.findIndex((c) => !c.deleted && t > c.start + 0.15 && t < c.end - 0.15);
    if (idx === -1) {
      onNotice("info", "Move the playhead inside a clip to split it.");
      return;
    }
    const target = clips[idx];
    const left: VideoClip = { ...target, end: Number(t.toFixed(2)) };
    const right: VideoClip = {
      id: makeClipId(),
      start: Number(t.toFixed(2)),
      end: target.end,
      speed: target.speed,
      deleted: false,
    };
    const next = [...clips.slice(0, idx), left, right, ...clips.slice(idx + 1)];
    pushClipsWithHistory(next);
    setSelectedClipId(right.id);
    onNotice("info", `Split clip at ${formatTimecode(t)}`);
  }, [clips, currentTime, onNotice, pushClipsWithHistory]);

  const handleDeleteSelected = useCallback(() => {
    const targetId =
      selectedClipId ||
      clips.find((c) => !c.deleted && currentTime >= c.start && currentTime <= c.end)?.id;
    if (!targetId) return;
    const activeCount = clips.filter((c) => !c.deleted).length;
    const target = clips.find((c) => c.id === targetId);
    if (!target) return;
    if (!target.deleted && activeCount <= 1) {
      onNotice("error", "Cannot delete the last remaining clip on the timeline.");
      return;
    }
    const next = clips.map((c) => (c.id === targetId ? { ...c, deleted: !c.deleted } : c));
    pushClipsWithHistory(next);
  }, [clips, currentTime, onNotice, pushClipsWithHistory, selectedClipId]);

  const handleRestoreAll = useCallback(() => {
    if (!clips.some((c) => c.deleted)) return;
    pushClipsWithHistory(clips.map((c) => ({ ...c, deleted: false })));
    onNotice("info", "Restored all deleted clips.");
  }, [clips, onNotice, pushClipsWithHistory]);

  // Keyboard shortcuts
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA") return;
      if (e.key === "Escape") {
        if (!exporting) onClose();
      } else if (e.key === " ") {
        e.preventDefault();
        togglePlay();
      } else if (e.key.toLowerCase() === "s" && !e.ctrlKey && !e.metaKey) {
        e.preventDefault();
        handleSplitAtPlayhead();
      } else if (e.key === "Delete" || e.key === "Backspace") {
        e.preventDefault();
        handleDeleteSelected();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") {
        e.preventDefault();
        if (e.shiftKey) handleRedo();
        else handleUndo();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "y") {
        e.preventDefault();
        handleRedo();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [exporting, onClose, togglePlay, handleSplitAtPlayhead, handleDeleteSelected, handleUndo, handleRedo]);

  // Live skip over deleted clips during preview playback
  const handleTimeUpdate = () => {
    const v = videoRef.current;
    if (!v) return;
    const t = v.currentTime;
    const curClip = clips.find((c) => t >= c.start && t < c.end);
    if (curClip?.deleted) {
      const nextActive = clips.find((c) => !c.deleted && c.start >= curClip.end - 0.01);
      if (nextActive) {
        v.currentTime = nextActive.start;
        setCurrentTime(nextActive.start);
        return;
      } else {
        v.pause();
        setIsPlaying(false);
      }
    }
    const desiredRate = Math.max(0.5, Math.min(2.0, (curClip?.speed ?? 1) * globalSpeed));
    if (Math.abs(v.playbackRate - desiredRate) > 0.02) {
      v.playbackRate = desiredRate;
    }
    setCurrentTime(t);
  };

  // Sync live video CSS preview transform & color filters
  const previewTransform = useMemo(() => {
    const parts: string[] = [];
    if (rotation !== 0) parts.push(`rotate(${rotation}deg)`);
    if (flipH) parts.push("scaleX(-1)");
    if (flipV) parts.push("scaleY(-1)");
    return parts.join(" ");
  }, [rotation, flipH, flipV]);

  const previewFilter = useMemo(() => {
    const b = 1 + brightness;
    return `brightness(${b.toFixed(2)}) contrast(${contrast.toFixed(2)}) saturate(${saturation.toFixed(2)})`;
  }, [brightness, contrast, saturation]);

  const outputDuration = useMemo(() => {
    return clips
      .filter((c) => !c.deleted)
      .reduce((acc, c) => acc + (c.end - c.start) / (c.speed * globalSpeed), 0);
  }, [clips, globalSpeed]);

  const selectedClip = clips.find((c) => c.id === selectedClipId) || null;
  const activeAudioTrack = audioTracks[selectedAudioIdx] || null;
  const deletedCount = clips.filter((c) => c.deleted).length;

  const updateTimeFromClientX = useCallback(
    (clientX: number) => {
      const el = rulerRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
      seekTo(ratio * duration);
    },
    [duration, seekTo]
  );

  useEffect(() => {
    if (!draggingPlayhead) return;
    const onMove = (e: MouseEvent) => updateTimeFromClientX(e.clientX);
    const onUp = () => setDraggingPlayhead(false);
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    return () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
  }, [draggingPlayhead, updateTimeFromClientX]);

  const handleExportFrame = async (format: "png" | "jpg") => {
    setCapturingFrame(true);
    try {
      const outPath = await invoke<string>("export_editor_frame", {
        id: recording.id,
        timestampSeconds: currentTime,
        format,
      });
      onNotice("success", `Frame saved as ${format.toUpperCase()}: ${outPath.split(/[\\/]/).pop()}`);
    } catch (err) {
      onNotice("error", `Frame export failed: ${String(err)}`);
    } finally {
      setCapturingFrame(false);
    }
  };

  const handleExtractTrack = async (trackIdx: number, fmt: "mp3" | "wav") => {
    setExtractingTrack(trackIdx);
    try {
      const outPath = await invoke<string>("extract_audio", {
        id: recording.id,
        trackIndex: trackIdx,
        format: fmt,
      });
      onNotice("success", `Audio exported: ${outPath.split(/[\\/]/).pop()}`);
    } catch (err) {
      onNotice("error", `Audio extract failed: ${String(err)}`);
    } finally {
      setExtractingTrack(null);
    }
  };

  const handleExportVideo = async () => {
    if (exporting) return;
    setExporting(true);
    try {
      const newItem = await invoke<RecordingItem>("export_edited_video", {
        id: recording.id,
        project: {
          video_clips: clips.map((c) => ({
            start: c.start,
            end: c.end,
            speed: c.speed,
            deleted: c.deleted,
            reverse: Boolean(c.reverse),
            freeze_duration: c.freeze_duration || 0,
          })),
          audio_tracks: audioTracks.map((t) => ({
            stream_index: t.stream_index,
            title: t.title,
            muted: t.muted,
            volume: t.volume,
            noise_remove: t.noise_remove,
            normalize: t.normalize,
            remove_silence: t.remove_silence,
            fade_in: t.fade_in,
            fade_out: t.fade_out,
            trim_start: t.trim_start,
            trim_end: t.trim_end,
            linked: t.linked,
          })),
          keep_separate_tracks: keepSeparateTracks,
          crop_aspect: cropAspect,
          rotation,
          flip_h: flipH,
          flip_v: flipV,
          brightness,
          contrast,
          saturation,
          watermark_text: watermarkText.trim() || null,
          watermark_position: watermarkPos,
          global_speed: globalSpeed,
          blur_regions: blurRegions.map((b) => ({
            x_pct: b.x_pct,
            y_pct: b.y_pct,
            w_pct: b.w_pct,
            h_pct: b.h_pct,
            start: b.start,
            end: b.end,
            strength: b.strength,
          })),
          timed_texts: timedTexts.map((t) => ({
            text: t.text,
            x_pct: t.x_pct,
            y_pct: t.y_pct,
            start: t.start,
            end: t.end,
            font_size: t.font_size,
          })),
          zoom_keyframes: zoomKeyframes.map((z) => ({
            start: z.start,
            end: z.end,
            scale: z.scale,
            x_pct: z.x_pct,
            y_pct: z.y_pct,
          })),
          srt_path: srtPath.trim() || null,
          extra_audio_path: extraAudioPath.trim() || null,
          extra_audio_volume: extraAudioVolume,
          auto_ducking: autoDucking,
        },
      });
      onExported(newItem);
      onNotice("success", `Edited video saved: ${newItem.filename}`);
      onClose();
    } catch (err) {
      onNotice("error", `Export failed: ${String(err)}`);
    } finally {
      setExporting(false);
    }
  };

  const updateAudioTrack = (idx: number, patch: Partial<AudioTrackState>) => {
    setAudioTracks((prev) => prev.map((t, i) => (i === idx ? { ...t, ...patch } : t)));
  };

  const tickCount = 10;
  const playheadPct = Math.max(0, Math.min(100, (currentTime / Math.max(0.1, duration)) * 100));

  return (
    <div className="fixed inset-0 z-50 bg-black/90 backdrop-blur-sm flex flex-col text-zinc-100 select-none">
      {/* Top Studio Header */}
      <div className="h-12 px-4 border-b border-white/[0.08] bg-[#0f1014] flex items-center justify-between shrink-0">
        <div className="flex items-center gap-3 min-w-0">
          <div className="flex items-center gap-2 text-sm font-semibold text-zinc-100">
            <Film className="w-4 h-4 text-[var(--recora-accent, #e11d48)]" />
            <span>Recora Studio Editor</span>
          </div>
          <span className="text-zinc-600">•</span>
          <span className="text-xs text-zinc-400 truncate max-w-[260px]" title={recording.filename}>
            {recording.filename}
          </span>
          <span className="px-2 py-0.5 rounded text-[11px] font-mono bg-white/[0.06] text-zinc-300 border border-white/[0.07]">
            Out: {formatTimecode(outputDuration)}
          </span>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={handleUndo}
            disabled={history.length === 0}
            className="p-1.5 rounded-lg bg-white/[0.05] hover:bg-white/[0.1] disabled:opacity-30 text-zinc-200 transition-colors"
            title="Undo (Ctrl+Z)"
          >
            <Undo2 className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={handleRedo}
            disabled={future.length === 0}
            className="p-1.5 rounded-lg bg-white/[0.05] hover:bg-white/[0.1] disabled:opacity-30 text-zinc-200 transition-colors"
            title="Redo (Ctrl+Y)"
          >
            <Redo2 className="w-3.5 h-3.5" />
          </button>
          <div className="h-4 w-px bg-white/[0.1] mx-1" />
          <button
            type="button"
            onClick={() => handleExportFrame("png")}
            disabled={capturingFrame || exporting}
            className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-white/[0.06] hover:bg-white/[0.12] border border-white/[0.08] text-xs font-medium text-zinc-200 transition-colors disabled:opacity-50"
            title="Export current frame as PNG image"
          >
            {capturingFrame ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Camera className="w-3.5 h-3.5" />}
            <span>Save Frame</span>
          </button>
          <button
            type="button"
            onClick={handleExportVideo}
            disabled={exporting || loading}
            className="flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-[var(--recora-accent, #e11d48)] hover:opacity-90 text-xs font-semibold text-white transition-opacity disabled:opacity-50"
          >
            {exporting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Download className="w-3.5 h-3.5" />}
            <span>{exporting ? `Exporting (${exportElapsed}s)...` : "Export Video"}</span>
          </button>
          <button
            type="button"
            onClick={() => !exporting && onClose()}
            className="p-1.5 rounded-lg text-zinc-400 hover:text-white hover:bg-white/[0.08] transition-colors ml-1"
            title="Close (Esc)"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Main Split: Preview Stage + Right Inspector */}
      <div className="flex-1 min-h-0 flex overflow-hidden">
        {/* Preview Stage */}
        <div className="flex-1 min-w-0 bg-[#090a0d] flex flex-col">
          <div className="flex-1 min-h-0 flex items-center justify-center p-4 overflow-hidden relative">
            <div
              ref={previewBoxRef}
              className="relative max-w-full max-h-full flex items-center justify-center overflow-hidden rounded-xl border border-white/[0.08] bg-black shadow-2xl"
            >
              <video
                ref={videoRef}
                src={videoSrc}
                className="max-h-[46vh] max-w-full object-contain transition-transform duration-150"
                style={{
                  transform: previewTransform || undefined,
                  filter: previewFilter,
                }}
                onClick={togglePlay}
                onPlay={() => setIsPlaying(true)}
                onPause={() => setIsPlaying(false)}
                onTimeUpdate={handleTimeUpdate}
                onLoadedMetadata={(e) => {
                  const d = e.currentTarget.duration;
                  if (Number.isFinite(d) && d > 0.5 && !info) {
                    setDuration(d);
                  }
                }}
              />
              {watermarkText.trim() && (
                <div
                  className={`pointer-events-none absolute px-2.5 py-1 rounded bg-black/55 text-white text-xs font-medium ${
                    watermarkPos === "top-left"
                      ? "top-3 left-3"
                      : watermarkPos === "top-right"
                      ? "top-3 right-3"
                      : watermarkPos === "bottom-left"
                      ? "bottom-3 left-3"
                      : "bottom-3 right-3"
                  }`}
                >
                  {watermarkText}
                </div>
              )}
              {/* Interactive Draggable Blur / Privacy Boxes */}
              {blurRegions
                .filter((b) => currentTime >= b.start && currentTime <= b.end)
                .map((b) => (
                  <div
                    key={b.id}
                    onMouseDown={(e) => {
                      e.stopPropagation();
                      setDragOverlay({
                        kind: "blur",
                        id: b.id,
                        startX: e.clientX,
                        startY: e.clientY,
                        origX: b.x_pct,
                        origY: b.y_pct,
                      });
                    }}
                    style={{
                      left: `${b.x_pct * 100}%`,
                      top: `${b.y_pct * 100}%`,
                      width: `${b.w_pct * 100}%`,
                      height: `${b.h_pct * 100}%`,
                      backdropFilter: `blur(${Math.max(4, Math.round(b.strength / 2))}px)`,
                      WebkitBackdropFilter: `blur(${Math.max(4, Math.round(b.strength / 2))}px)`,
                    }}
                    className="absolute border border-dashed border-sky-400/80 bg-black/20 rounded cursor-move z-10 flex items-start justify-end p-0.5"
                    title="Drag to move blur box"
                  >
                    <span className="text-[9px] font-mono px-1 rounded bg-black/60 text-sky-300">
                      BLUR
                    </span>
                    <div
                      onMouseDown={(e) => {
                        e.stopPropagation();
                        setDragOverlay({
                          kind: "blur-resize",
                          id: b.id,
                          startX: e.clientX,
                          startY: e.clientY,
                          origW: b.w_pct,
                          origH: b.h_pct,
                        });
                      }}
                      className="absolute bottom-0 right-0 w-3 h-3 bg-sky-400 rounded-tl cursor-nwse-resize"
                      title="Drag to resize blur box"
                    />
                  </div>
                ))}

              {/* Interactive Draggable Timed Titles */}
              {timedTexts
                .filter((t) => currentTime >= t.start && currentTime <= t.end)
                .map((t) => (
                  <div
                    key={t.id}
                    onMouseDown={(e) => {
                      e.stopPropagation();
                      setDragOverlay({
                        kind: "text",
                        id: t.id,
                        startX: e.clientX,
                        startY: e.clientY,
                        origX: t.x_pct,
                        origY: t.y_pct,
                      });
                    }}
                    style={{
                      left: `${t.x_pct * 100}%`,
                      top: `${t.y_pct * 100}%`,
                      transform: "translate(-50%, -50%)",
                    }}
                    className="absolute px-2.5 py-1 rounded bg-black/60 border border-white/25 text-white text-xs font-medium cursor-move z-20 whitespace-nowrap"
                    title="Drag to move title"
                  >
                    {t.text}
                  </div>
                ))}

              {cropAspect !== "original" && (
                <div className="pointer-events-none absolute top-2 left-2 px-2 py-0.5 rounded bg-black/70 border border-white/20 text-[10px] font-mono text-zinc-200">
                  Crop: {cropAspect}
                </div>
              )}
            </div>
          </div>

          {/* Transport Bar */}
          <div className="h-11 px-4 border-t border-white/[0.06] bg-[#0f1014] flex items-center justify-between shrink-0">
            <div className="flex items-center gap-2 font-mono text-xs text-zinc-300 w-36">
              <span className="text-zinc-100 font-semibold">{formatTimecode(currentTime)}</span>
              <span className="text-zinc-600">/</span>
              <span className="text-zinc-400">{formatTimecode(duration)}</span>
            </div>

            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => seekTo(0)}
                className="p-1.5 rounded-md hover:bg-white/[0.08] text-zinc-300"
                title="Jump to start"
              >
                <SkipBack className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={togglePlay}
                className="w-8 h-8 rounded-full bg-white text-zinc-950 hover:bg-zinc-200 flex items-center justify-center transition-colors"
                title="Play / Pause (Space)"
              >
                {isPlaying ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4 ml-0.5" />}
              </button>
              <button
                type="button"
                onClick={() => seekTo(duration)}
                className="p-1.5 rounded-md hover:bg-white/[0.08] text-zinc-300"
                title="Jump to end"
              >
                <SkipForward className="w-3.5 h-3.5" />
              </button>
            </div>

            <div className="flex items-center justify-end gap-2 w-36 text-[11px] text-zinc-400">
              {info ? (
                <span className="font-mono">
                  {info.width}×{info.height} • {Math.round(info.fps)}fps
                </span>
              ) : (
                <span className="font-mono">{formatDuration(duration)}</span>
              )}
            </div>
          </div>
        </div>

        {/* Right Inspector Panel */}
        <div className="w-80 border-l border-white/[0.08] bg-[#111216] flex flex-col shrink-0">
          <div className="p-2 border-b border-white/[0.07] grid grid-cols-4 gap-1">
            {(
              [
                { id: "video", label: "Video", icon: SlidersHorizontal },
                { id: "audio", label: "Audio", icon: Music },
                { id: "overlay", label: "Text", icon: Type },
                { id: "export", label: "Export", icon: Download },
              ] as const
            ).map((tab) => {
              const Icon = tab.icon;
              const active = inspectorTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setInspectorTab(tab.id)}
                  className={`flex flex-col items-center gap-1 py-1.5 rounded-lg text-[10px] font-medium transition-colors ${
                    active
                      ? "bg-white/[0.1] text-white"
                      : "text-zinc-400 hover:text-zinc-200 hover:bg-white/[0.04]"
                  }`}
                >
                  <Icon className="w-3.5 h-3.5" />
                  {tab.label}
                </button>
              );
            })}
          </div>

          <div className="flex-1 overflow-y-auto p-3.5 space-y-4 text-xs">
            {inspectorTab === "video" && (
              <>
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between text-zinc-300 font-medium">
                    <span>Global Speed</span>
                    <span className="font-mono text-zinc-400">{globalSpeed.toFixed(2)}×</span>
                  </div>
                  <SegmentedControl
                    value={String(globalSpeed)}
                    onChange={(v) => setGlobalSpeed(Number(v))}
                    options={[
                      { value: "0.5", label: "0.5×" },
                      { value: "1", label: "1×" },
                      { value: "1.25", label: "1.25×" },
                      { value: "1.5", label: "1.5×" },
                      { value: "2", label: "2×" },
                    ]}
                  />
                </div>

                {selectedClip && (
                  <div className="p-2.5 rounded-lg bg-white/[0.03] border border-white/[0.07] space-y-2">
                    <div className="flex items-center justify-between text-[11px] font-medium text-zinc-300">
                      <span>Selected Clip</span>
                      <span className="font-mono text-zinc-400">
                        {formatTimecode(selectedClip.start)} → {formatTimecode(selectedClip.end)}
                      </span>
                    </div>
                    <LabeledSlider
                      label="Clip Speed"
                      value={selectedClip.speed}
                      min={0.5}
                      max={2}
                      step={0.05}
                      formatValue={(v) => `${v.toFixed(2)}×`}
                      onChange={(val) =>
                        setClips((prev) =>
                          prev.map((c) => (c.id === selectedClip.id ? { ...c, speed: val } : c))
                        )
                      }
                    />
                    <LabeledSlider
                      label="Freeze End Frame"
                      value={selectedClip.freeze_duration || 0}
                      min={0}
                      max={5}
                      step={0.5}
                      formatValue={(v) => `+${v.toFixed(1)}s`}
                      onChange={(val) =>
                        setClips((prev) =>
                          prev.map((c) =>
                            c.id === selectedClip.id ? { ...c, freeze_duration: val } : c
                          )
                        )
                      }
                    />
                    <div className="flex items-center justify-between pt-1">
                      <span className="text-[11px] text-zinc-300">Reverse Clip</span>
                      <ToggleSwitch
                        checked={Boolean(selectedClip.reverse)}
                        onChange={(val) =>
                          setClips((prev) =>
                            prev.map((c) => (c.id === selectedClip.id ? { ...c, reverse: val } : c))
                          )
                        }
                      />
                    </div>
                    {clips.length > 1 && (
                      <div className="flex gap-1.5 pt-1">
                        <button
                          type="button"
                          onClick={() => {
                            const idx = clips.findIndex((c) => c.id === selectedClip.id);
                            if (idx <= 0) return;
                            const next = [...clips];
                            [next[idx - 1], next[idx]] = [next[idx], next[idx - 1]];
                            pushClipsWithHistory(next);
                          }}
                          className="flex-1 py-1 rounded bg-white/[0.06] hover:bg-white/[0.12] text-[10px] text-zinc-200"
                        >
                          ← Move Left
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            const idx = clips.findIndex((c) => c.id === selectedClip.id);
                            if (idx === -1 || idx >= clips.length - 1) return;
                            const next = [...clips];
                            [next[idx], next[idx + 1]] = [next[idx + 1], next[idx]];
                            pushClipsWithHistory(next);
                          }}
                          className="flex-1 py-1 rounded bg-white/[0.06] hover:bg-white/[0.12] text-[10px] text-zinc-200"
                        >
                          Move Right →
                        </button>
                      </div>
                    )}
                  </div>
                )}

                <div className="space-y-1.5">
                  <span className="text-zinc-300 font-medium block">Crop / Aspect Ratio</span>
                  <div className="grid grid-cols-5 gap-1">
                    {["original", "16:9", "9:16", "1:1", "4:3"].map((ratio) => (
                      <button
                        key={ratio}
                        type="button"
                        onClick={() => setCropAspect(ratio)}
                        className={`py-1.5 rounded-md text-[10px] font-medium border transition-colors ${
                          cropAspect === ratio
                            ? "bg-[var(--recora-accent, #e11d48)] border-[var(--recora-accent, #e11d48)] text-white"
                            : "bg-white/[0.03] border-white/[0.08] text-zinc-300 hover:bg-white/[0.08]"
                        }`}
                      >
                        {ratio === "original" ? "Orig" : ratio}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="space-y-1.5">
                  <span className="text-zinc-300 font-medium block">Rotate & Flip</span>
                  <div className="grid grid-cols-3 gap-1.5">
                    <button
                      type="button"
                      onClick={() => setRotation((r) => (r + 90) % 360)}
                      className="flex items-center justify-center gap-1 py-1.5 rounded-lg bg-white/[0.04] hover:bg-white/[0.09] border border-white/[0.08] text-zinc-200"
                    >
                      <RotateCw className="w-3.5 h-3.5" /> {rotation}°
                    </button>
                    <button
                      type="button"
                      onClick={() => setFlipH((v) => !v)}
                      className={`flex items-center justify-center gap-1 py-1.5 rounded-lg border ${
                        flipH
                          ? "bg-[var(--recora-accent, #e11d48)] border-[var(--recora-accent, #e11d48)] text-white"
                          : "bg-white/[0.04] hover:bg-white/[0.09] border-white/[0.08] text-zinc-200"
                      }`}
                    >
                      <FlipHorizontal className="w-3.5 h-3.5" /> Flip H
                    </button>
                    <button
                      type="button"
                      onClick={() => setFlipV((v) => !v)}
                      className={`flex items-center justify-center gap-1 py-1.5 rounded-lg border ${
                        flipV
                          ? "bg-[var(--recora-accent, #e11d48)] border-[var(--recora-accent, #e11d48)] text-white"
                          : "bg-white/[0.04] hover:bg-white/[0.09] border-white/[0.08] text-zinc-200"
                      }`}
                    >
                      <FlipVertical className="w-3.5 h-3.5" /> Flip V
                    </button>
                  </div>
                </div>

                <div className="space-y-3 pt-2 border-t border-white/[0.07]">
                  <div className="flex items-center justify-between">
                    <span className="text-zinc-300 font-medium">Color Adjustments</span>
                    <button
                      type="button"
                      onClick={() => {
                        setBrightness(0);
                        setContrast(1);
                        setSaturation(1);
                      }}
                      className="text-[10px] text-zinc-400 hover:text-zinc-200 flex items-center gap-1"
                    >
                      <RotateCcw className="w-3 h-3" /> Reset
                    </button>
                  </div>
                  <LabeledSlider
                    label="Brightness"
                    value={brightness}
                    min={-0.4}
                    max={0.4}
                    step={0.02}
                    formatValue={(v) => `${v >= 0 ? "+" : ""}${Math.round(v * 100)}%`}
                    onChange={setBrightness}
                  />
                  <LabeledSlider
                    label="Contrast"
                    value={contrast}
                    min={0.5}
                    max={1.8}
                    step={0.05}
                    formatValue={(v) => `${Math.round(v * 100)}%`}
                    onChange={setContrast}
                  />
                  <LabeledSlider
                    label="Saturation"
                    value={saturation}
                    min={0}
                    max={2.2}
                    step={0.05}
                    formatValue={(v) => `${Math.round(v * 100)}%`}
                    onChange={setSaturation}
                  />
                </div>
              </>
            )}

            {inspectorTab === "audio" && (
              <>
                {audioTracks.length === 0 ? (
                  <div className="p-4 rounded-xl bg-white/[0.03] border border-white/[0.07] text-center text-zinc-400">
                    No audio tracks found in this recording.
                  </div>
                ) : (
                  <>
                    <div className="flex items-center justify-between p-2.5 rounded-lg bg-white/[0.03] border border-white/[0.07]">
                      <div>
                        <div className="font-medium text-zinc-200">
                          {allLinked ? "Audio Linked to Video" : "Audio Unlinked (Independent)"}
                        </div>
                        <div className="text-[10px] text-zinc-400 mt-0.5">
                          Unlink to trim or edit tracks separately
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={toggleAllLinked}
                        className={`flex items-center gap-1 px-2.5 py-1.5 rounded-md text-[11px] font-medium border transition-colors ${
                          allLinked
                            ? "bg-white/[0.06] border-white/[0.1] text-zinc-200"
                            : "bg-amber-500/20 border-amber-500/40 text-amber-300"
                        }`}
                      >
                        {allLinked ? <Link2 className="w-3.5 h-3.5" /> : <Unlink2 className="w-3.5 h-3.5" />}
                        {allLinked ? "Unlink" : "Link"}
                      </button>
                    </div>

                    <div className="flex gap-1">
                      {audioTracks.map((t, i) => (
                        <button
                          key={t.stream_index}
                          type="button"
                          onClick={() => setSelectedAudioIdx(i)}
                          className={`flex-1 py-1.5 px-2 rounded-lg text-[11px] font-medium border truncate transition-colors ${
                            selectedAudioIdx === i
                              ? "bg-[var(--recora-accent, #e11d48)] border-[var(--recora-accent, #e11d48)] text-white"
                              : "bg-white/[0.03] border-white/[0.08] text-zinc-300 hover:bg-white/[0.08]"
                          }`}
                        >
                          {t.title}
                        </button>
                      ))}
                    </div>

                    {activeAudioTrack && (
                      <div className="space-y-3 p-3 rounded-xl bg-white/[0.03] border border-white/[0.07]">
                        <div className="flex items-center justify-between">
                          <span className="font-semibold text-zinc-100">{activeAudioTrack.title}</span>
                          <button
                            type="button"
                            onClick={() =>
                              updateAudioTrack(selectedAudioIdx, { muted: !activeAudioTrack.muted })
                            }
                            className={`flex items-center gap-1 px-2 py-1 rounded text-[10px] font-medium ${
                              activeAudioTrack.muted
                                ? "bg-red-500/20 text-red-300 border border-red-500/40"
                                : "bg-emerald-500/15 text-emerald-300 border border-emerald-500/30"
                            }`}
                          >
                            {activeAudioTrack.muted ? (
                              <>
                                <VolumeX className="w-3 h-3" /> Muted
                              </>
                            ) : (
                              <>
                                <Volume2 className="w-3 h-3" /> Active
                              </>
                            )}
                          </button>
                        </div>

                        <LabeledSlider
                          label="Volume"
                          value={activeAudioTrack.volume}
                          min={0}
                          max={2}
                          step={0.05}
                          formatValue={(v) => `${Math.round(v * 100)}%`}
                          onChange={(val) => updateAudioTrack(selectedAudioIdx, { volume: val })}
                        />

                        <div className="space-y-2 pt-2 border-t border-white/[0.06]">
                          <div className="flex items-center justify-between">
                            <span className="flex items-center gap-1.5 text-zinc-200">
                              <Sparkles className="w-3.5 h-3.5 text-sky-400" /> Noise Removal
                            </span>
                            <ToggleSwitch
                              checked={activeAudioTrack.noise_remove}
                              onChange={(v) => updateAudioTrack(selectedAudioIdx, { noise_remove: v })}
                            />
                          </div>
                          <div className="flex items-center justify-between">
                            <span className="text-zinc-200">Auto Loudness</span>
                            <ToggleSwitch
                              checked={activeAudioTrack.normalize}
                              onChange={(v) => updateAudioTrack(selectedAudioIdx, { normalize: v })}
                            />
                          </div>
                          <div className="flex items-center justify-between">
                            <span className="text-zinc-200">Remove Silence</span>
                            <ToggleSwitch
                              checked={activeAudioTrack.remove_silence}
                              onChange={(v) => updateAudioTrack(selectedAudioIdx, { remove_silence: v })}
                            />
                          </div>
                        </div>

                        <div className="space-y-2 pt-2 border-t border-white/[0.06]">
                          <LabeledSlider
                            label="Fade In"
                            value={activeAudioTrack.fade_in}
                            min={0}
                            max={5}
                            step={0.1}
                            formatValue={(v) => `${v.toFixed(1)}s`}
                            onChange={(val) => updateAudioTrack(selectedAudioIdx, { fade_in: val })}
                          />
                          <LabeledSlider
                            label="Fade Out"
                            value={activeAudioTrack.fade_out}
                            min={0}
                            max={5}
                            step={0.1}
                            formatValue={(v) => `${v.toFixed(1)}s`}
                            onChange={(val) => updateAudioTrack(selectedAudioIdx, { fade_out: val })}
                          />
                        </div>

                        {!activeAudioTrack.linked && (
                          <div className="space-y-2 pt-2 border-t border-amber-500/20">
                            <div className="text-[10px] font-medium text-amber-300">
                              Independent Track Trim (Unlinked)
                            </div>
                            <LabeledSlider
                              label="Start"
                              value={activeAudioTrack.trim_start}
                              min={0}
                              max={Math.max(0.2, activeAudioTrack.trim_end - 0.2)}
                              step={0.1}
                              formatValue={(v) => formatTimecode(v)}
                              onChange={(val) => updateAudioTrack(selectedAudioIdx, { trim_start: val })}
                            />
                            <LabeledSlider
                              label="End"
                              value={activeAudioTrack.trim_end}
                              min={Math.min(duration, activeAudioTrack.trim_start + 0.2)}
                              max={duration}
                              step={0.1}
                              formatValue={(v) => formatTimecode(v)}
                              onChange={(val) => updateAudioTrack(selectedAudioIdx, { trim_end: val })}
                            />
                          </div>
                        )}

                        <div className="pt-2 border-t border-white/[0.06] flex gap-1.5">
                          <button
                            type="button"
                            disabled={extractingTrack !== null}
                            onClick={() => handleExtractTrack(activeAudioTrack.stream_index, "mp3")}
                            className="flex-1 py-1.5 rounded-lg bg-white/[0.06] hover:bg-white/[0.12] border border-white/[0.08] text-[11px] font-medium text-zinc-200 disabled:opacity-40"
                          >
                            {extractingTrack === activeAudioTrack.stream_index ? "..." : "Extract MP3"}
                          </button>
                          <button
                            type="button"
                            disabled={extractingTrack !== null}
                            onClick={() => handleExtractTrack(activeAudioTrack.stream_index, "wav")}
                            className="flex-1 py-1.5 rounded-lg bg-white/[0.06] hover:bg-white/[0.12] border border-white/[0.08] text-[11px] font-medium text-zinc-200 disabled:opacity-40"
                          >
                            Extract WAV
                          </button>
                        </div>
                      </div>
                    )}

                    {/* Auto Audio Ducking & Background Music */}
                    <div className="space-y-2.5 p-3 rounded-xl bg-white/[0.03] border border-white/[0.07]">
                      <div className="flex items-center justify-between">
                        <div>
                          <div className="text-[11px] font-medium text-zinc-200">Auto Audio Ducking</div>
                          <div className="text-[10px] text-zinc-400">Lower PC/music when Mic speaks</div>
                        </div>
                        <ToggleSwitch checked={autoDucking} onChange={setAutoDucking} />
                      </div>
                      <div className="pt-2 border-t border-white/[0.06] space-y-1.5">
                        <label className="text-[11px] text-zinc-300 font-medium block">
                          Background Music Path (.mp3 / .wav)
                        </label>
                        <div className="flex gap-1.5">
                          <input
                            type="text"
                            value={extraAudioPath}
                            onChange={(e) => setExtraAudioPath(e.target.value)}
                            placeholder="C:\Music\bg.mp3"
                            className="flex-1 min-w-0 px-2.5 py-1.5 rounded-lg bg-black/40 border border-white/[0.1] text-[11px] text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:border-[var(--recora-accent,#e11d48)]"
                          />
                          <button
                            type="button"
                            onClick={async () => {
                              try {
                                const picked = await api.pickMediaFile("audio");
                                if (picked) setExtraAudioPath(picked);
                              } catch (err) {
                                onNotice("error", String(err));
                              }
                            }}
                            className="px-2.5 py-1.5 rounded-lg bg-white/[0.08] hover:bg-white/[0.15] border border-white/[0.1] text-[11px] text-zinc-200 shrink-0"
                          >
                            Browse
                          </button>
                        </div>
                        {extraAudioPath.trim() && (
                          <LabeledSlider
                            label="Music Volume"
                            value={extraAudioVolume}
                            min={0}
                            max={1.5}
                            step={0.05}
                            formatValue={(v) => `${Math.round(v * 100)}%`}
                            onChange={setExtraAudioVolume}
                          />
                        )}
                      </div>
                    </div>
                  </>
                )}
              </>
            )}

            {inspectorTab === "overlay" && (
              <div className="space-y-3">
                <div className="space-y-1.5">
                  <label className="text-zinc-300 font-medium block">Text / Watermark Overlay</label>
                  <input
                    type="text"
                    value={watermarkText}
                    onChange={(e) => setWatermarkText(e.target.value)}
                    placeholder="e.g. @yourchannel or Recora"
                    className="w-full px-3 py-2 rounded-lg bg-black/40 border border-white/[0.1] text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:border-[var(--recora-accent, #e11d48)]"
                  />
                </div>
                <div className="space-y-1.5">
                  <span className="text-zinc-300 font-medium block">Position</span>
                  <div className="grid grid-cols-2 gap-1.5">
                    {[
                      { id: "top-left", label: "Top Left" },
                      { id: "top-right", label: "Top Right" },
                      { id: "bottom-left", label: "Bottom Left" },
                      { id: "bottom-right", label: "Bottom Right" },
                    ].map((p) => (
                      <button
                        key={p.id}
                        type="button"
                        onClick={() => setWatermarkPos(p.id)}
                        className={`py-1.5 rounded-lg border text-[11px] font-medium ${
                          watermarkPos === p.id
                            ? "bg-[var(--recora-accent, #e11d48)] border-[var(--recora-accent, #e11d48)] text-white"
                            : "bg-white/[0.03] border-white/[0.08] text-zinc-300 hover:bg-white/[0.08]"
                        }`}
                      >
                        {p.label}
                      </button>
                    ))}
                  </div>
                </div>

                {/* Timed Text Titles */}
                <div className="pt-2.5 border-t border-white/[0.07] space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-zinc-300 font-medium">Timed Titles</span>
                    <button
                      type="button"
                      onClick={() =>
                        setTimedTexts((prev) => [
                          ...prev,
                          {
                            id: makeClipId(),
                            text: "New Title",
                            x_pct: 0.5,
                            y_pct: 0.85,
                            start: Number(currentTime.toFixed(1)),
                            end: Math.min(duration, Number((currentTime + 3).toFixed(1))),
                            font_size: 28,
                          },
                        ])
                      }
                      className="px-2 py-0.5 rounded bg-white/[0.08] hover:bg-white/[0.15] text-[10px] text-zinc-100"
                    >
                      + Add Title
                    </button>
                  </div>
                  {timedTexts.map((tt) => (
                    <div
                      key={tt.id}
                      className="p-2 rounded-lg bg-white/[0.03] border border-white/[0.07] space-y-1.5"
                    >
                      <div className="flex items-center gap-1.5">
                        <input
                          type="text"
                          value={tt.text}
                          onChange={(e) =>
                            setTimedTexts((prev) =>
                              prev.map((x) => (x.id === tt.id ? { ...x, text: e.target.value } : x))
                            )
                          }
                          className="flex-1 px-2 py-1 rounded bg-black/40 border border-white/[0.1] text-[11px] text-zinc-100"
                        />
                        <button
                          type="button"
                          onClick={() => setTimedTexts((prev) => prev.filter((x) => x.id !== tt.id))}
                          className="p-1 text-zinc-400 hover:text-red-400"
                        >
                          <Trash2 className="w-3 h-3" />
                        </button>
                      </div>
                      <div className="flex items-center justify-between text-[10px] font-mono text-zinc-400">
                        <span>{formatTimecode(tt.start)} → {formatTimecode(tt.end)}</span>
                        <span>{tt.font_size}px</span>
                      </div>
                    </div>
                  ))}
                </div>

                {/* Blur / Privacy Regions */}
                <div className="pt-2.5 border-t border-white/[0.07] space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-zinc-300 font-medium">Blur / Privacy Boxes</span>
                    <button
                      type="button"
                      onClick={() =>
                        setBlurRegions((prev) => [
                          ...prev,
                          {
                            id: makeClipId(),
                            x_pct: 0.35,
                            y_pct: 0.35,
                            w_pct: 0.28,
                            h_pct: 0.16,
                            start: Number(currentTime.toFixed(1)),
                            end: Math.min(duration, Number((currentTime + 4).toFixed(1))),
                            strength: 18,
                          },
                        ])
                      }
                      className="px-2 py-0.5 rounded bg-white/[0.08] hover:bg-white/[0.15] text-[10px] text-zinc-100"
                    >
                      + Add Blur
                    </button>
                  </div>
                  {blurRegions.map((br) => (
                    <div
                      key={br.id}
                      className="p-2 rounded-lg bg-white/[0.03] border border-white/[0.07] space-y-1.5"
                    >
                      <div className="flex items-center justify-between text-[10px] font-mono text-zinc-300">
                        <span>{formatTimecode(br.start)} → {formatTimecode(br.end)}</span>
                        <button
                          type="button"
                          onClick={() => setBlurRegions((prev) => prev.filter((x) => x.id !== br.id))}
                          className="text-zinc-400 hover:text-red-400"
                        >
                          <Trash2 className="w-3 h-3" />
                        </button>
                      </div>
                      <LabeledSlider
                        label="Blur Strength"
                        value={br.strength}
                        min={6}
                        max={30}
                        step={2}
                        formatValue={(v) => `${v}px`}
                        onChange={(v) =>
                          setBlurRegions((prev) =>
                            prev.map((x) => (x.id === br.id ? { ...x, strength: v } : x))
                          )
                        }
                      />
                    </div>
                  ))}
                </div>

                {/* Click-to-Zoom Keyframes */}
                <div className="pt-2.5 border-t border-white/[0.07] space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-zinc-300 font-medium">Zoom Keyframes</span>
                    <button
                      type="button"
                      onClick={() =>
                        setZoomKeyframes((prev) => [
                          ...prev,
                          {
                            id: makeClipId(),
                            start: Number(currentTime.toFixed(1)),
                            end: Math.min(duration, Number((currentTime + 3).toFixed(1))),
                            scale: 1.5,
                            x_pct: 0.5,
                            y_pct: 0.5,
                          },
                        ])
                      }
                      className="px-2 py-0.5 rounded bg-white/[0.08] hover:bg-white/[0.15] text-[10px] text-zinc-100"
                    >
                      + Add Zoom
                    </button>
                  </div>
                  {zoomKeyframes.map((zk) => (
                    <div
                      key={zk.id}
                      className="p-2 rounded-lg bg-white/[0.03] border border-white/[0.07] space-y-1.5"
                    >
                      <div className="flex items-center justify-between text-[10px] font-mono text-zinc-300">
                        <span>{formatTimecode(zk.start)} → {formatTimecode(zk.end)}</span>
                        <button
                          type="button"
                          onClick={() => setZoomKeyframes((prev) => prev.filter((x) => x.id !== zk.id))}
                          className="text-zinc-400 hover:text-red-400"
                        >
                          <Trash2 className="w-3 h-3" />
                        </button>
                      </div>
                      <LabeledSlider
                        label="Zoom Scale"
                        value={zk.scale}
                        min={1.1}
                        max={2.5}
                        step={0.1}
                        formatValue={(v) => `${v.toFixed(1)}×`}
                        onChange={(v) =>
                          setZoomKeyframes((prev) =>
                            prev.map((x) => (x.id === zk.id ? { ...x, scale: v } : x))
                          )
                        }
                      />
                    </div>
                  ))}
                </div>

                {/* SRT Subtitle Burn-In */}
                <div className="pt-2.5 border-t border-white/[0.07] space-y-1.5">
                  <label className="text-zinc-300 font-medium block">
                    Subtitle Burn-In (`.srt` path)
                  </label>
                  <div className="flex gap-1.5">
                    <input
                      type="text"
                      value={srtPath}
                      onChange={(e) => setSrtPath(e.target.value)}
                      placeholder="C:\Videos\captions.srt"
                      className="flex-1 min-w-0 px-2.5 py-1.5 rounded-lg bg-black/40 border border-white/[0.1] text-[11px] text-zinc-100 placeholder:text-zinc-500"
                    />
                    <button
                      type="button"
                      onClick={async () => {
                        try {
                          const picked = await api.pickMediaFile("srt");
                          if (picked) setSrtPath(picked);
                        } catch (err) {
                          onNotice("error", String(err));
                        }
                      }}
                      className="px-2.5 py-1.5 rounded-lg bg-white/[0.08] hover:bg-white/[0.15] border border-white/[0.1] text-[11px] text-zinc-200 shrink-0"
                    >
                      Browse
                    </button>
                  </div>
                </div>
              </div>
            )}

            {inspectorTab === "export" && (
              <div className="space-y-3">
                <div className="p-3 rounded-xl bg-white/[0.03] border border-white/[0.07] space-y-2">
                  <div className="text-zinc-200 font-medium">Summary</div>
                  <div className="flex justify-between text-zinc-400">
                    <span>Kept Clips</span>
                    <span className="text-zinc-100 font-mono">
                      {clips.filter((c) => !c.deleted).length} / {clips.length}
                    </span>
                  </div>
                  <div className="flex justify-between text-zinc-400">
                    <span>Output Duration</span>
                    <span className="text-zinc-100 font-mono">{formatTimecode(outputDuration)}</span>
                  </div>
                  <div className="flex justify-between text-zinc-400">
                    <span>Active Audio Tracks</span>
                    <span className="text-zinc-100 font-mono">
                      {audioTracks.filter((t) => !t.muted).length}
                    </span>
                  </div>
                </div>

                {audioTracks.length > 1 && (
                  <div className="flex items-center justify-between p-2.5 rounded-lg bg-white/[0.03] border border-white/[0.07]">
                    <div>
                      <div className="text-zinc-200 font-medium">Keep Separate Tracks</div>
                      <div className="text-[10px] text-zinc-400">
                        Preserve PC & Mic as separate MP4 tracks
                      </div>
                    </div>
                    <ToggleSwitch
                      checked={keepSeparateTracks}
                      onChange={setKeepSeparateTracks}
                    />
                  </div>
                )}

                <div className="space-y-1.5 pt-2 border-t border-white/[0.07]">
                  <span className="text-zinc-300 font-medium block">Project Draft (Save & Resume)</span>
                  <div className="grid grid-cols-2 gap-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        try {
                          const draft = {
                            clips,
                            globalSpeed,
                            cropAspect,
                            rotation,
                            flipH,
                            flipV,
                            brightness,
                            contrast,
                            saturation,
                            watermarkText,
                            watermarkPos,
                            blurRegions,
                            timedTexts,
                            zoomKeyframes,
                            srtPath,
                            extraAudioPath,
                            extraAudioVolume,
                            autoDucking,
                          };
                          localStorage.setItem(draftStorageKey, JSON.stringify(draft));
                          onNotice("success", "Editor draft saved locally.");
                        } catch (e) {
                          onNotice("error", `Failed saving draft: ${String(e)}`);
                        }
                      }}
                      className="py-1.5 rounded-lg bg-white/[0.06] hover:bg-white/[0.12] border border-white/[0.08] text-zinc-200 font-medium"
                    >
                      Save Draft
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        try {
                          const raw = localStorage.getItem(draftStorageKey);
                          if (!raw) {
                            onNotice("info", "No saved draft found for this video.");
                            return;
                          }
                          const d = JSON.parse(raw);
                          if (Array.isArray(d.clips) && d.clips.length > 0) setClips(d.clips);
                          if (typeof d.globalSpeed === "number") setGlobalSpeed(d.globalSpeed);
                          if (d.cropAspect) setCropAspect(d.cropAspect);
                          if (typeof d.rotation === "number") setRotation(d.rotation);
                          if (typeof d.flipH === "boolean") setFlipH(d.flipH);
                          if (typeof d.flipV === "boolean") setFlipV(d.flipV);
                          if (typeof d.brightness === "number") setBrightness(d.brightness);
                          if (typeof d.contrast === "number") setContrast(d.contrast);
                          if (typeof d.saturation === "number") setSaturation(d.saturation);
                          if (typeof d.watermarkText === "string") setWatermarkText(d.watermarkText);
                          if (d.watermarkPos) setWatermarkPos(d.watermarkPos);
                          if (Array.isArray(d.blurRegions)) setBlurRegions(d.blurRegions);
                          if (Array.isArray(d.timedTexts)) setTimedTexts(d.timedTexts);
                          if (Array.isArray(d.zoomKeyframes)) setZoomKeyframes(d.zoomKeyframes);
                          if (typeof d.srtPath === "string") setSrtPath(d.srtPath);
                          if (typeof d.extraAudioPath === "string") setExtraAudioPath(d.extraAudioPath);
                          if (typeof d.extraAudioVolume === "number") setExtraAudioVolume(d.extraAudioVolume);
                          if (typeof d.autoDucking === "boolean") setAutoDucking(d.autoDucking);
                          onNotice("success", "Draft loaded! Ready to continue editing.");
                        } catch (e) {
                          onNotice("error", `Failed loading draft: ${String(e)}`);
                        }
                      }}
                      className="py-1.5 rounded-lg bg-white/[0.06] hover:bg-white/[0.12] border border-white/[0.08] text-zinc-200 font-medium"
                    >
                      Load Draft
                    </button>
                  </div>
                </div>

                <div className="space-y-1.5 pt-2 border-t border-white/[0.07]">
                  <span className="text-zinc-300 font-medium block">Export Frame as Image</span>
                  <div className="grid grid-cols-2 gap-1.5">
                    <button
                      type="button"
                      disabled={capturingFrame}
                      onClick={() => handleExportFrame("png")}
                      className="flex items-center justify-center gap-1.5 py-2 rounded-lg bg-white/[0.06] hover:bg-white/[0.12] border border-white/[0.08] text-zinc-200 font-medium disabled:opacity-40"
                    >
                      <Camera className="w-3.5 h-3.5" /> Save PNG
                    </button>
                    <button
                      type="button"
                      disabled={capturingFrame}
                      onClick={() => handleExportFrame("jpg")}
                      className="flex items-center justify-center gap-1.5 py-2 rounded-lg bg-white/[0.06] hover:bg-white/[0.12] border border-white/[0.08] text-zinc-200 font-medium disabled:opacity-40"
                    >
                      <Camera className="w-3.5 h-3.5" /> Save JPG
                    </button>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={handleExportVideo}
                  disabled={exporting || loading}
                  className="w-full py-2.5 rounded-xl bg-[var(--recora-accent, #e11d48)] hover:opacity-90 text-white font-semibold flex items-center justify-center gap-2 transition-opacity disabled:opacity-50"
                >
                  {exporting ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" /> Rendering Offline...
                    </>
                  ) : (
                    <>
                      <Check className="w-4 h-4" /> Render & Save Edited Video
                    </>
                  )}
                </button>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Bottom Interactive Multi-Track Timeline */}
      <div className="h-60 border-t border-white/[0.1] bg-[#0c0d11] flex flex-col shrink-0">
        {/* Timeline Toolbar */}
        <div className="h-10 px-3 border-b border-white/[0.07] bg-[#111217] flex items-center justify-between shrink-0">
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={handleSplitAtPlayhead}
              className="flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-white/[0.06] hover:bg-white/[0.12] border border-white/[0.08] text-xs font-medium text-zinc-100"
              title="Split clip at playhead (S)"
            >
              <Scissors className="w-3.5 h-3.5 text-[var(--recora-accent, #e11d48)]" />
              <span>Split (S)</span>
            </button>
            <button
              type="button"
              onClick={handleDeleteSelected}
              className="flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-white/[0.05] hover:bg-red-500/20 border border-white/[0.08] hover:border-red-500/40 text-xs font-medium text-zinc-200 hover:text-red-300"
              title="Delete / Toggle selected clip (Del)"
            >
              <Trash2 className="w-3.5 h-3.5" />
              <span>{selectedClip?.deleted ? "Restore" : "Delete"}</span>
            </button>
            {deletedCount > 0 && (
              <button
                type="button"
                onClick={handleRestoreAll}
                className="flex items-center gap-1 px-2 py-1 rounded-md bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/30 text-[11px] font-medium text-amber-300"
              >
                <RotateCcw className="w-3 h-3" /> Restore All ({deletedCount})
              </button>
            )}
            <div className="h-4 w-px bg-white/[0.1] mx-1" />
            <button
              type="button"
              onClick={toggleAllLinked}
              className={`flex items-center gap-1.5 px-2.5 py-1 rounded-md border text-xs font-medium transition-colors ${
                allLinked
                  ? "bg-white/[0.05] border-white/[0.08] text-zinc-200 hover:bg-white/[0.1]"
                  : "bg-amber-500/20 border-amber-500/40 text-amber-300"
              }`}
              title="Link or Unlink audio tracks from video cuts"
            >
              {allLinked ? <Link2 className="w-3.5 h-3.5" /> : <Unlink2 className="w-3.5 h-3.5" />}
              <span>{allLinked ? "Linked" : "Unlinked"}</span>
            </button>
          </div>

          <div className="flex items-center gap-1.5 text-zinc-400">
            <button
              type="button"
              onClick={() => setZoom((z) => Math.max(1, Number((z - 0.5).toFixed(1))))}
              className="p-1 rounded hover:bg-white/[0.08] hover:text-white"
              title="Zoom out"
            >
              <ZoomOut className="w-3.5 h-3.5" />
            </button>
            <span className="text-[11px] font-mono w-10 text-center">{zoom.toFixed(1)}×</span>
            <button
              type="button"
              onClick={() => setZoom((z) => Math.min(4, Number((z + 0.5).toFixed(1))))}
              className="p-1 rounded hover:bg-white/[0.08] hover:text-white"
              title="Zoom in"
            >
              <ZoomIn className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        {/* Tracks Area */}
        <div className="flex-1 min-h-0 flex overflow-hidden">
          {/* Left Track Headers */}
          <div className="w-36 border-r border-white/[0.08] bg-[#101116] flex flex-col shrink-0">
            <div className="h-6 border-b border-white/[0.06]" />
            <div className="h-14 px-2.5 border-b border-white/[0.06] flex items-center gap-2 text-xs text-zinc-200 font-medium">
              <Film className="w-3.5 h-3.5 text-[var(--recora-accent, #e11d48)] shrink-0" />
              <span className="truncate">V1 Video</span>
            </div>
            {audioTracks.map((t, i) => (
              <div
                key={t.stream_index}
                onClick={() => {
                  setSelectedAudioIdx(i);
                  setInspectorTab("audio");
                }}
                className={`h-12 px-2 border-b border-white/[0.06] flex items-center justify-between gap-1 cursor-pointer transition-colors ${
                  selectedAudioIdx === i ? "bg-white/[0.05]" : "hover:bg-white/[0.03]"
                }`}
              >
                <div className="flex items-center gap-1.5 min-w-0">
                  <Music className="w-3 h-3 text-emerald-400 shrink-0" />
                  <span className="text-[11px] text-zinc-200 truncate" title={t.title}>
                    A{i + 1} {t.title}
                  </span>
                </div>
                <div className="flex items-center gap-0.5 shrink-0">
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      updateAudioTrack(i, { linked: !t.linked });
                    }}
                    className={`p-1 rounded ${
                      t.linked ? "text-zinc-500 hover:text-zinc-200" : "text-amber-400"
                    }`}
                    title={t.linked ? "Unlink track" : "Link track"}
                  >
                    {t.linked ? <Link2 className="w-3 h-3" /> : <Unlink2 className="w-3 h-3" />}
                  </button>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      updateAudioTrack(i, { muted: !t.muted });
                    }}
                    className={`p-1 rounded ${
                      t.muted ? "text-red-400" : "text-zinc-400 hover:text-white"
                    }`}
                    title={t.muted ? "Unmute" : "Mute"}
                  >
                    {t.muted ? <VolumeX className="w-3 h-3" /> : <Volume2 className="w-3 h-3" />}
                  </button>
                </div>
              </div>
            ))}
          </div>

          {/* Right Scrollable Lanes */}
          <div ref={timelineScrollRef} className="flex-1 overflow-x-auto overflow-y-hidden relative">
            <div style={{ width: `${zoom * 100}%`, minWidth: "100%" }} className="relative h-full">
              {/* Time Ruler */}
              <div
                ref={rulerRef}
                onMouseDown={(e) => {
                  setDraggingPlayhead(true);
                  updateTimeFromClientX(e.clientX);
                }}
                className="h-6 border-b border-white/[0.08] bg-[#14151b] relative cursor-ew-resize"
              >
                {Array.from({ length: tickCount + 1 }).map((_, i) => {
                  const pct = (i / tickCount) * 100;
                  const t = (i / tickCount) * duration;
                  return (
                    <div
                      key={i}
                      style={{ left: `${pct}%` }}
                      className="absolute top-0 bottom-0 flex flex-col justify-between pointer-events-none"
                    >
                      <span className="text-[9px] font-mono text-zinc-500 pl-1 pt-0.5 whitespace-nowrap">
                        {formatTimecode(t)}
                      </span>
                      <div className="w-px h-1.5 bg-white/20" />
                    </div>
                  );
                })}
              </div>

              {/* V1 Video Track Lane */}
              <div className="h-14 border-b border-white/[0.06] relative bg-[#0e0f14]">
                {clips.map((clip) => {
                  const leftPct = (clip.start / Math.max(0.1, duration)) * 100;
                  const widthPct = ((clip.end - clip.start) / Math.max(0.1, duration)) * 100;
                  const selected = clip.id === selectedClipId;
                  return (
                    <div
                      key={clip.id}
                      onClick={(e) => {
                        e.stopPropagation();
                        setSelectedClipId(clip.id);
                      }}
                      style={{ left: `${leftPct}%`, width: `${Math.max(0.5, widthPct)}%` }}
                      className={`absolute top-1 bottom-1 rounded-md overflow-hidden border transition-all cursor-pointer ${
                        clip.deleted
                          ? "border-red-500/40 bg-red-950/30 opacity-40"
                          : selected
                          ? "border-[var(--recora-accent, #e11d48)] ring-1 ring-[var(--recora-accent, #e11d48)]/60 bg-zinc-800"
                          : "border-white/[0.15] bg-zinc-800/80 hover:border-white/30"
                      }`}
                    >
                      {info && info.filmstrip.length > 0 && !clip.deleted && (
                        <div className="absolute inset-0 flex opacity-70 pointer-events-none">
                          {info.filmstrip.map((src, fIdx) => (
                            <img
                              key={fIdx}
                              src={src}
                              alt=""
                              className="h-full flex-1 object-cover min-w-0"
                              draggable={false}
                            />
                          ))}
                        </div>
                      )}
                      <div className="relative z-10 h-full flex items-end justify-between px-1.5 pb-1 bg-gradient-to-t from-black/70 via-transparent to-transparent">
                        <span className="text-[10px] font-mono text-white drop-shadow truncate">
                          {clip.deleted ? "CUT" : formatTimecode(clip.end - clip.start)}
                        </span>
                        {clip.speed !== 1 && !clip.deleted && (
                          <span className="text-[9px] font-mono px-1 rounded bg-black/60 text-sky-300">
                            {clip.speed.toFixed(1)}×
                          </span>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>

              {/* Audio Track Lanes */}
              {audioTracks.map((t, i) => {
                const startPct = t.linked ? 0 : (t.trim_start / Math.max(0.1, duration)) * 100;
                const endPct = t.linked ? 100 : (t.trim_end / Math.max(0.1, duration)) * 100;
                return (
                  <div
                    key={t.stream_index}
                    onClick={() => {
                      setSelectedAudioIdx(i);
                      setInspectorTab("audio");
                    }}
                    className={`h-12 border-b border-white/[0.06] relative cursor-pointer ${
                      i === 0 ? "bg-[#0d1412]" : "bg-[#0d1118]"
                    }`}
                  >
                    <div
                      style={{
                        left: `${startPct}%`,
                        width: `${Math.max(1, endPct - startPct)}%`,
                      }}
                      className={`absolute top-1 bottom-1 rounded-md border overflow-hidden flex items-center px-1 gap-px ${
                        t.muted
                          ? "opacity-25 border-white/10 bg-zinc-900"
                          : i === 0
                          ? "border-emerald-500/35 bg-emerald-500/10"
                          : "border-sky-500/35 bg-sky-500/10"
                      }`}
                    >
                      {t.waveform.map((peak, bIdx) => (
                        <div
                          key={bIdx}
                          style={{ height: `${Math.max(10, Math.round(peak * 86))}%` }}
                          className={`flex-1 rounded-full ${
                            i === 0 ? "bg-emerald-400/75" : "bg-sky-400/75"
                          }`}
                        />
                      ))}
                      <div className="absolute top-0.5 right-1 flex gap-1 pointer-events-none">
                        {t.noise_remove && (
                          <span className="text-[8px] font-mono px-1 rounded bg-sky-500/30 text-sky-200">
                            NR
                          </span>
                        )}
                        {!t.linked && (
                          <span className="text-[8px] font-mono px-1 rounded bg-amber-500/30 text-amber-200">
                            UNLINKED
                          </span>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })}

              {/* Vertical Playhead Line */}
              <div
                style={{ left: `${playheadPct}%` }}
                className="pointer-events-none absolute top-0 bottom-0 w-px bg-[var(--recora-accent, #e11d48)] z-30"
              >
                <div className="w-2.5 h-2.5 -ml-[4.5px] rounded-b-sm bg-[var(--recora-accent, #e11d48)] shadow" />
              </div>

              {loading && (
                <div className="absolute inset-0 bg-black/55 flex items-center justify-center gap-2 text-xs text-zinc-300 z-40">
                  <Loader2 className="w-4 h-4 animate-spin text-[var(--recora-accent, #e11d48)]" />
                  <span>Loading timeline filmstrip & waveforms...</span>
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
