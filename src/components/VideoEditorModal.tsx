import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import {
  Camera,
  Check,
  ChevronLeft,
  ChevronRight,
  Download,
  EyeOff,
  Film,
  FlipHorizontal,
  FlipVertical,
  FolderOpen,
  Link2,
  Loader2,
  Maximize2,
  Music,
  Palette,
  Pause,
  Play,
  Plus,
  Redo2,
  RotateCcw,
  RotateCw,
  Save,
  Scissors,
  SkipBack,
  SkipForward,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  Type,
  Undo2,
  Unlink2,
  Volume2,
  VolumeX,
  X,
  ZoomIn,
  ZoomOut,
  Snowflake,
  ArrowLeftRight,
} from "lucide-react";
import { RecordingItem, formatDuration } from "../types";
import { api } from "../api";
import { CustomSlider, ToggleSwitch } from "./ui";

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
  voice_fx?: string;
  eq_low_db?: number;
  eq_mid_db?: number;
  eq_high_db?: number;
  limiter_enabled?: boolean;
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

type LeftTab = "media" | "audio" | "text" | "effects" | "filters";
type Selection =
  | { kind: "clip"; id: string }
  | { kind: "audio"; idx: number }
  | { kind: "text"; id: string }
  | { kind: "blur"; id: string }
  | { kind: "zoom"; id: string }
  | null;

interface Props {
  recording: RecordingItem;
  allRecordings?: RecordingItem[];
  onSwitchRecording?: (rec: RecordingItem) => void;
  onClose: () => void;
  onExported: (newItem: RecordingItem) => void;
  onNotice: (type: "success" | "error" | "info", text: string) => void;
}

const makeId = (p = "i") => `${p}_${Math.random().toString(36).slice(2, 9)}`;
const EDITOR_PROBE_CACHE = new Map<string, VideoEditorInfo>();

function formatTimecode(sec: number): string {
  const s = Math.max(0, sec);
  const mins = Math.floor(s / 60);
  const rem = s - mins * 60;
  return `${String(mins).padStart(2, "0")}:${rem.toFixed(1).padStart(4, "0")}`;
}

const FILTER_PRESETS = [
  { name: "Natural", brightness: 0, contrast: 1, saturation: 1, gamma: 1, temperature: 0, tint: 0, hueDeg: 0, shadowsWarm: 0, highlightsWarm: 0, swatch: "from-zinc-600 to-zinc-800" },
  { name: "Teal & Orange", brightness: -0.02, contrast: 1.18, saturation: 1.25, gamma: 0.96, temperature: 0.25, tint: 0, shadowsWarm: -0.6, highlightsWarm: 0.55, swatch: "from-cyan-700 to-orange-600" },
  { name: "Golden Hour", brightness: 0.05, contrast: 1.08, saturation: 1.25, gamma: 1.08, temperature: 0.45, tint: 0.08, shadowsWarm: 0.15, highlightsWarm: 0.5, swatch: "from-amber-500 to-orange-800" },
  { name: "Moody Dark", brightness: -0.08, contrast: 1.28, saturation: 0.8, gamma: 0.88, temperature: -0.2, tint: 0, shadowsWarm: -0.35, highlightsWarm: 0, swatch: "from-slate-800 to-zinc-950" },
  { name: "Cyber Neon", brightness: 0.02, contrast: 1.25, saturation: 1.55, gamma: 1.0, temperature: -0.35, tint: 0.45, shadowsWarm: -0.5, highlightsWarm: 0.3, swatch: "from-fuchsia-600 to-cyan-500" },
  { name: "Crisp Studio", brightness: 0.04, contrast: 1.14, saturation: 1.08, gamma: 1.02, temperature: 0.05, tint: 0, shadowsWarm: 0, highlightsWarm: 0.1, swatch: "from-sky-400 to-slate-700" },
  { name: "Film Matte", brightness: 0.07, contrast: 0.86, saturation: 0.88, gamma: 1.12, temperature: 0.1, tint: 0.05, shadowsWarm: 0.1, highlightsWarm: 0.1, swatch: "from-stone-400 to-stone-700" },
  { name: "Noir B&W", brightness: 0.02, contrast: 1.32, saturation: 0, gamma: 0.95, temperature: 0, tint: 0, shadowsWarm: 0, highlightsWarm: 0, swatch: "from-zinc-200 to-zinc-950" },
];

const TEXT_TEMPLATES = [
  { label: "Default Title", text: "Your Title Here", y_pct: 0.5, font_size: 36, dur: 3 },
  { label: "Lower Third", text: "Name • Subtitle", y_pct: 0.84, font_size: 24, dur: 4 },
  { label: "Top Banner", text: "IMPORTANT STEP", y_pct: 0.14, font_size: 24, dur: 3.5 },
  { label: "Caption", text: "Type caption text...", y_pct: 0.9, font_size: 22, dur: 4 },
  { label: "CTA Badge", text: "Subscribe & Like!", y_pct: 0.82, font_size: 26, dur: 3 },
];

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
      <span className="font-mono text-zinc-400 tabular-nums">{formatValue(value)}</span>
    </div>
    <CustomSlider value={value} min={min} max={max} step={step} onChange={onChange} />
  </div>
);

export const VideoEditorModal: React.FC<Props> = ({
  recording,
  allRecordings = [],
  onSwitchRecording,
  onClose,
  onExported,
  onNotice,
}) => {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const bgAudioRef = useRef<HTMLAudioElement | null>(null);
  const previewBoxRef = useRef<HTMLDivElement | null>(null);
  const timelineLaneRef = useRef<HTMLDivElement | null>(null);

  const [loading, setLoading] = useState(true);
  const [info, setInfo] = useState<VideoEditorInfo | null>(null);
  const [duration, setDuration] = useState(Math.max(0.5, recording.duration_seconds));

  // Core timeline data
  const [clips, setClips] = useState<VideoClip[]>([
    { id: makeId("c"), start: 0, end: Math.max(0.5, recording.duration_seconds), speed: 1, deleted: false },
  ]);
  const [audioTracks, setAudioTracks] = useState<AudioTrackState[]>([]);
  const [timedTexts, setTimedTexts] = useState<TimedTextItem[]>([]);
  const [blurRegions, setBlurRegions] = useState<BlurRegion[]>([]);
  const [zoomKeyframes, setZoomKeyframes] = useState<ZoomKeyframe[]>([]);

  // Undo / Redo history for clips
  const [history, setHistory] = useState<VideoClip[][]>([]);
  const [future, setFuture] = useState<VideoClip[][]>([]);

  // UI state
  const [leftTab, setLeftTab] = useState<LeftTab>("media");
  const [selection, setSelection] = useState<Selection>(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [zoom, setZoom] = useState(1);

  // Global FX & Audio
  const [globalSpeed, setGlobalSpeed] = useState(1);
  const [cropAspect, setCropAspect] = useState("original");
  const [rotation, setRotation] = useState(0);
  const [flipH, setFlipH] = useState(false);
  const [flipV, setFlipV] = useState(false);
  const [brightness, setBrightness] = useState(0);
  const [contrast, setContrast] = useState(1);
  const [saturation, setSaturation] = useState(1);
  const [watermarkText, setWatermarkText] = useState("");
  const [watermarkPos, setWatermarkPos] = useState("bottom-right");
  const [srtPath, setSrtPath] = useState("");
  const [extraAudioPath, setExtraAudioPath] = useState("");
  const [extraAudioVolume, setExtraAudioVolume] = useState(0.35);
  const [autoDucking, setAutoDucking] = useState(false);
  const [ttsText, setTtsText] = useState("");
  const [ttsRate, setTtsRate] = useState(0);
  const [generatingTts, setGeneratingTts] = useState(false);
  const [keepSeparateTracks, setKeepSeparateTracks] = useState(true);
  const [videoFadeIn, setVideoFadeIn] = useState(0);
  const [videoFadeOut, setVideoFadeOut] = useState(0);
  const [vignette, setVignette] = useState(false);
  const [sharpen, setSharpen] = useState(false);
  const [filmGrain, setFilmGrain] = useState(false);
  const [chromaKeyEnabled, setChromaKeyEnabled] = useState(false);
  const [chromaKeyColor, setChromaKeyColor] = useState("#00ff00");
  const [chromaKeySim, setChromaKeySim] = useState(0.18);
  const [transitionStyle, setTransitionStyle] = useState("none");
  const [overlayImgPath, setOverlayImgPath] = useState("");
  const [overlayImgPos, setOverlayImgPos] = useState("top-right");
  const [overlayImgScale, setOverlayImgScale] = useState(0.18);
  const [gamma, setGamma] = useState(1.0);
  const [temperature, setTemperature] = useState(0.0);
  const [tint, setTint] = useState(0.0);
  const [hueDeg, setHueDeg] = useState(0);
  const [shadowsWarm, setShadowsWarm] = useState(0);
  const [highlightsWarm, setHighlightsWarm] = useState(0);
  const [lutCubePath, setLutCubePath] = useState("");
  const [exportCrf, setExportCrf] = useState(20);
  const [markIn, setMarkIn] = useState<number | null>(null);
  const [markOut, setMarkOut] = useState<number | null>(null);
  const [showShortcuts, setShowShortcuts] = useState(false);
  const [ctxMenu, setCtxMenu] = useState<{ x: number; y: number; clipId: string } | null>(null);

  // Action states
  const [exporting, setExporting] = useState(false);
  const [exportElapsed, setExportElapsed] = useState(0);
  const [capturingFrame, setCapturingFrame] = useState(false);
  const [extractingTrack, setExtractingTrack] = useState<number | null>(null);
  const [mergingId, setMergingId] = useState<string | null>(null);

  // Dragging states
  const [scrubbing, setScrubbing] = useState(false);
  const [previewDrag, setPreviewDrag] = useState<
    | { kind: "blur"; id: string; startX: number; startY: number; origX: number; origY: number }
    | { kind: "blur-resize"; id: string; startX: number; startY: number; origW: number; origH: number }
    | { kind: "text"; id: string; startX: number; startY: number; origX: number; origY: number }
    | null
  >(null);
  const [tlDrag, setTlDrag] = useState<
    | {
        kind: "clip-start" | "clip-end" | "text-move" | "text-start" | "text-end" | "blur-move" | "blur-start" | "blur-end" | "zoom-move" | "zoom-start" | "zoom-end" | "audio-start" | "audio-end";
        id: string;
        startX: number;
        origStart: number;
        origEnd: number;
      }
    | null
  >(null);

  const videoSrc = useMemo(() => convertFileSrc(recording.file_path), [recording.file_path]);
  const bgAudioSrc = useMemo(
    () => (extraAudioPath.trim() ? convertFileSrc(extraAudioPath.trim()) : ""),
    [extraAudioPath]
  );
  const draftKey = `recora_editor_draft_${recording.id}`;

  // Sync live background music playback with main video player
  useEffect(() => {
    const bg = bgAudioRef.current;
    if (!bg || !bgAudioSrc) return;
    bg.volume = Math.max(0, Math.min(1, extraAudioVolume));
    if (isPlaying) {
      if (Math.abs(bg.currentTime - currentTime) > 0.85) {
        try {
          bg.currentTime = currentTime % Math.max(1, bg.duration || 1);
        } catch (_) {}
      }
      if (bg.paused) bg.play().catch(() => {});
    } else if (!bg.paused) {
      bg.pause();
    }
  }, [isPlaying, bgAudioSrc, extraAudioVolume, currentTime]);

  // Load filmstrip, metadata & waveforms (cached for instant reopen, non-blocking)
  useEffect(() => {
    let active = true;
    const applyInfo = (res: VideoEditorInfo) => {
      const dur = Math.max(0.5, res.duration_seconds || recording.duration_seconds);
      setInfo(res);
      setDuration(dur);
      setClips((prev) =>
        prev.length === 1 && prev[0].start === 0 && !prev[0].deleted
          ? [{ ...prev[0], end: dur }]
          : prev
      );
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
    };

    const cached = EDITOR_PROBE_CACHE.get(recording.id);
    if (cached) {
      applyInfo(cached);
      setLoading(false);
      return () => {
        active = false;
      };
    }

    setLoading(true);
    invoke<VideoEditorInfo>("probe_editor_video", { id: recording.id })
      .then((res) => {
        if (!active) return;
        EDITOR_PROBE_CACHE.set(recording.id, res);
        applyInfo(res);
      })
      .catch((err) => {
        if (!active) return;
        onNotice("error", `Failed loading editor: ${String(err)}`);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [recording.id, recording.duration_seconds, onNotice]);

  // Live audio volume/mute preview sync
  useEffect(() => {
    const v = videoRef.current;
    if (!v || audioTracks.length === 0) return;
    const allMuted = audioTracks.every((t) => t.muted);
    v.muted = allMuted;
    const selTrack =
      selection?.kind === "audio"
        ? audioTracks[selection.idx]
        : audioTracks.find((t) => !t.muted);
    if (selTrack) {
      v.volume = Math.max(0, Math.min(1, selTrack.volume));
    }
  }, [audioTracks, selection]);

  // Export elapsed timer
  useEffect(() => {
    if (!exporting) {
      setExportElapsed(0);
      return;
    }
    const id = window.setInterval(() => setExportElapsed((s) => s + 1), 1000);
    return () => window.clearInterval(id);
  }, [exporting]);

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

  const pushClips = useCallback((next: VideoClip[]) => {
    setClips((prev) => {
      setHistory((h) => [...h.slice(-30), prev]);
      setFuture([]);
      return next;
    });
  }, []);

  const handleUndo = useCallback(() => {
    setHistory((h) => {
      if (h.length === 0) return h;
      const prev = h[h.length - 1];
      setClips((cur) => {
        setFuture((f) => [cur, ...f.slice(0, 30)]);
        return prev;
      });
      return h.slice(0, -1);
    });
  }, []);

  const handleRedo = useCallback(() => {
    setFuture((f) => {
      if (f.length === 0) return f;
      const next = f[0];
      setClips((cur) => {
        setHistory((h) => [...h.slice(-30), cur]);
        return next;
      });
      return f.slice(1);
    });
  }, []);

  const handleSplit = useCallback(() => {
    const t = currentTime;
    const idx = clips.findIndex((c) => !c.deleted && t > c.start + 0.1 && t < c.end - 0.1);
    if (idx === -1) {
      onNotice("info", "Click inside a video clip on the timeline to place the playhead, then click Split (S).");
      return;
    }
    const target = clips[idx];
    const left: VideoClip = { ...target, end: Number(t.toFixed(2)) };
    const right: VideoClip = {
      id: makeId("c"),
      start: Number(t.toFixed(2)),
      end: target.end,
      speed: target.speed,
      deleted: false,
      reverse: target.reverse,
    };
    const next = [...clips.slice(0, idx), left, right, ...clips.slice(idx + 1)];
    pushClips(next);
    setSelection({ kind: "clip", id: right.id });
  }, [clips, currentTime, onNotice, pushClips]);

  const handleDeleteSelected = useCallback(() => {
    if (!selection) {
      const under = clips.find((c) => !c.deleted && currentTime >= c.start && currentTime <= c.end);
      if (!under) return;
      if (clips.filter((c) => !c.deleted).length <= 1) {
        onNotice("error", "Cannot delete the last remaining clip.");
        return;
      }
      pushClips(clips.map((c) => (c.id === under.id ? { ...c, deleted: true } : c)));
      return;
    }
    if (selection.kind === "clip") {
      const target = clips.find((c) => c.id === selection.id);
      if (!target) return;
      if (!target.deleted && clips.filter((c) => !c.deleted).length <= 1) {
        onNotice("error", "Cannot delete the last remaining clip.");
        return;
      }
      pushClips(clips.map((c) => (c.id === selection.id ? { ...c, deleted: !c.deleted } : c)));
    } else if (selection.kind === "text") {
      setTimedTexts((p) => p.filter((x) => x.id !== selection.id));
      setSelection(null);
    } else if (selection.kind === "blur") {
      setBlurRegions((p) => p.filter((x) => x.id !== selection.id));
      setSelection(null);
    } else if (selection.kind === "zoom") {
      setZoomKeyframes((p) => p.filter((x) => x.id !== selection.id));
      setSelection(null);
    }
  }, [selection, clips, currentTime, onNotice, pushClips]);

  const allLinked = audioTracks.length === 0 || audioTracks.every((t) => t.linked);
  const toggleAllLinked = () => {
    setAudioTracks((tracks) => {
      const next = !tracks.every((t) => t.linked);
      return tracks.map((t) => ({ ...t, linked: next }));
    });
  };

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
        handleSplit();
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
      } else if (e.key === "ArrowLeft") {
        e.preventDefault();
        seekTo(currentTime - 0.1);
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        seekTo(currentTime + 0.1);
      } else if (e.key.toLowerCase() === "m") {
        e.preventDefault();
        setAudioTracks((p) => {
          const allMuted = p.every((t) => t.muted);
          return p.map((t) => ({ ...t, muted: !allMuted }));
        });
      } else if (e.key.toLowerCase() === "f") {
        e.preventDefault();
        setZoom(1);
      } else if (e.key === "[") {
        e.preventDefault();
        const prevCut = [...clips].reverse().find((c) => c.start < currentTime - 0.15);
        seekTo(prevCut ? prevCut.start : 0);
      } else if (e.key === "]") {
        e.preventDefault();
        const nextCut = clips.find((c) => c.start > currentTime + 0.15);
        if (nextCut) seekTo(nextCut.start);
      } else if (e.key.toLowerCase() === "i") {
        e.preventDefault();
        setMarkIn(Number(currentTime.toFixed(2)));
        onNotice("info", `Work area IN set at ${formatTimecode(currentTime)}`);
      } else if (e.key.toLowerCase() === "o") {
        e.preventDefault();
        setMarkOut(Number(currentTime.toFixed(2)));
        onNotice("info", `Work area OUT set at ${formatTimecode(currentTime)}`);
      } else if (e.key === "?") {
        e.preventDefault();
        setShowShortcuts((v) => !v);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [exporting, onClose, togglePlay, handleSplit, handleDeleteSelected, handleUndo, handleRedo, seekTo, currentTime]);

  // Scrubbing playhead across ruler & tracks
  const updatePlayheadFromClientX = useCallback(
    (clientX: number) => {
      const el = timelineLaneRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
      seekTo(ratio * duration);
    },
    [duration, seekTo]
  );

  useEffect(() => {
    if (!scrubbing) return;
    const onMove = (e: MouseEvent) => updatePlayheadFromClientX(e.clientX);
    const onUp = () => setScrubbing(false);
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    return () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
  }, [scrubbing, updatePlayheadFromClientX]);

  // Preview Canvas Dragging (Blur move/resize + Text move)
  useEffect(() => {
    if (!previewDrag) return;
    const onMove = (e: MouseEvent) => {
      const box = previewBoxRef.current?.getBoundingClientRect();
      if (!box || box.width === 0 || box.height === 0) return;
      const dx = (e.clientX - previewDrag.startX) / box.width;
      const dy = (e.clientY - previewDrag.startY) / box.height;
      if (previewDrag.kind === "blur") {
        setBlurRegions((prev) =>
          prev.map((b) =>
            b.id === previewDrag.id
              ? {
                  ...b,
                  x_pct: Math.max(0, Math.min(1 - b.w_pct, previewDrag.origX + dx)),
                  y_pct: Math.max(0, Math.min(1 - b.h_pct, previewDrag.origY + dy)),
                }
              : b
          )
        );
      } else if (previewDrag.kind === "blur-resize") {
        setBlurRegions((prev) =>
          prev.map((b) =>
            b.id === previewDrag.id
              ? {
                  ...b,
                  w_pct: Math.max(0.06, Math.min(1 - b.x_pct, previewDrag.origW + dx)),
                  h_pct: Math.max(0.05, Math.min(1 - b.y_pct, previewDrag.origH + dy)),
                }
              : b
          )
        );
      } else {
        setTimedTexts((prev) =>
          prev.map((t) =>
            t.id === previewDrag.id
              ? {
                  ...t,
                  x_pct: Math.max(0.05, Math.min(0.95, previewDrag.origX + dx)),
                  y_pct: Math.max(0.05, Math.min(0.95, previewDrag.origY + dy)),
                }
              : t
          )
        );
      }
    };
    const onUp = () => setPreviewDrag(null);
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    return () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
  }, [previewDrag]);

  // Timeline block dragging (Move & Edge Trim)
  useEffect(() => {
    if (!tlDrag) return;
    const onMove = (e: MouseEvent) => {
      const el = timelineLaneRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      const dt = ((e.clientX - tlDrag.startX) / rect.width) * duration;
      const minDur = 0.25;

      if (tlDrag.kind === "clip-start" || tlDrag.kind === "clip-end") {
        setClips((prev) =>
          prev.map((c) => {
            if (c.id !== tlDrag.id) return c;
            if (tlDrag.kind === "clip-start") {
              const ns = Math.max(0, Math.min(c.end - minDur, tlDrag.origStart + dt));
              return { ...c, start: Number(ns.toFixed(2)) };
            }
            const ne = Math.min(duration, Math.max(c.start + minDur, tlDrag.origEnd + dt));
            return { ...c, end: Number(ne.toFixed(2)) };
          })
        );
      } else if (tlDrag.kind === "audio-start" || tlDrag.kind === "audio-end") {
        const idx = Number(tlDrag.id);
        setAudioTracks((prev) =>
          prev.map((t, i) => {
            if (i !== idx) return t;
            if (tlDrag.kind === "audio-start") {
              return { ...t, trim_start: Number(Math.max(0, Math.min(t.trim_end - minDur, tlDrag.origStart + dt)).toFixed(2)) };
            }
            return { ...t, trim_end: Number(Math.min(duration, Math.max(t.trim_start + minDur, tlDrag.origEnd + dt)).toFixed(2)) };
          })
        );
      } else if (tlDrag.kind.startsWith("text-")) {
        setTimedTexts((prev) =>
          prev.map((t) => {
            if (t.id !== tlDrag.id) return t;
            const len = tlDrag.origEnd - tlDrag.origStart;
            if (tlDrag.kind === "text-move") {
              const ns = Math.max(0, Math.min(duration - len, tlDrag.origStart + dt));
              return { ...t, start: Number(ns.toFixed(2)), end: Number((ns + len).toFixed(2)) };
            }
            if (tlDrag.kind === "text-start") {
              return { ...t, start: Number(Math.max(0, Math.min(t.end - minDur, tlDrag.origStart + dt)).toFixed(2)) };
            }
            return { ...t, end: Number(Math.min(duration, Math.max(t.start + minDur, tlDrag.origEnd + dt)).toFixed(2)) };
          })
        );
      } else if (tlDrag.kind.startsWith("blur-")) {
        setBlurRegions((prev) =>
          prev.map((b) => {
            if (b.id !== tlDrag.id) return b;
            const len = tlDrag.origEnd - tlDrag.origStart;
            if (tlDrag.kind === "blur-move") {
              const ns = Math.max(0, Math.min(duration - len, tlDrag.origStart + dt));
              return { ...b, start: Number(ns.toFixed(2)), end: Number((ns + len).toFixed(2)) };
            }
            if (tlDrag.kind === "blur-start") {
              return { ...b, start: Number(Math.max(0, Math.min(b.end - minDur, tlDrag.origStart + dt)).toFixed(2)) };
            }
            return { ...b, end: Number(Math.min(duration, Math.max(b.start + minDur, tlDrag.origEnd + dt)).toFixed(2)) };
          })
        );
      } else if (tlDrag.kind.startsWith("zoom-")) {
        setZoomKeyframes((prev) =>
          prev.map((z) => {
            if (z.id !== tlDrag.id) return z;
            const len = tlDrag.origEnd - tlDrag.origStart;
            if (tlDrag.kind === "zoom-move") {
              const ns = Math.max(0, Math.min(duration - len, tlDrag.origStart + dt));
              return { ...z, start: Number(ns.toFixed(2)), end: Number((ns + len).toFixed(2)) };
            }
            if (tlDrag.kind === "zoom-start") {
              return { ...z, start: Number(Math.max(0, Math.min(z.end - minDur, tlDrag.origStart + dt)).toFixed(2)) };
            }
            return { ...z, end: Number(Math.min(duration, Math.max(z.start + minDur, tlDrag.origEnd + dt)).toFixed(2)) };
          })
        );
      }
    };
    const onUp = () => setTlDrag(null);
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    return () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
  }, [tlDrag, duration]);

  // Add elements straight onto timeline at playhead
  const addTextTemplate = (tpl: (typeof TEXT_TEMPLATES)[number]) => {
    const id = makeId("t");
    const end = Math.min(duration, Number((currentTime + tpl.dur).toFixed(2)));
    setTimedTexts((p) => [
      ...p,
      { id, text: tpl.text, x_pct: 0.5, y_pct: tpl.y_pct, start: Number(currentTime.toFixed(2)), end: Math.max(currentTime + 0.5, end), font_size: tpl.font_size },
    ]);
    setSelection({ kind: "text", id });
  };

  const addBlurBox = () => {
    const id = makeId("b");
    const end = Math.min(duration, Number((currentTime + 4).toFixed(2)));
    setBlurRegions((p) => [
      ...p,
      { id, x_pct: 0.35, y_pct: 0.35, w_pct: 0.28, h_pct: 0.16, start: Number(currentTime.toFixed(2)), end: Math.max(currentTime + 0.5, end), strength: 18 },
    ]);
    setSelection({ kind: "blur", id });
  };

  const addZoomKeyframe = (scale = 1.5) => {
    const id = makeId("z");
    const end = Math.min(duration, Number((currentTime + 3).toFixed(2)));
    setZoomKeyframes((p) => [
      ...p,
      { id, start: Number(currentTime.toFixed(2)), end: Math.max(currentTime + 0.5, end), scale, x_pct: 0.5, y_pct: 0.5 },
    ]);
    setSelection({ kind: "zoom", id });
  };

  // Playback skip over deleted cuts + live speed + active zoom preview
  const handleTimeUpdate = () => {
    const v = videoRef.current;
    if (!v) return;
    const t = v.currentTime;
    const curClip = clips.find((c) => t >= c.start && t < c.end);
    if (curClip?.deleted) {
      const next = clips.find((c) => !c.deleted && c.start >= curClip.end - 0.01);
      if (next) {
        v.currentTime = next.start;
        setCurrentTime(next.start);
        return;
      }
      v.pause();
      setIsPlaying(false);
    }
    const desiredRate = Math.max(0.5, Math.min(2.0, (curClip?.speed ?? 1) * globalSpeed));
    if (Math.abs(v.playbackRate - desiredRate) > 0.02) {
      v.playbackRate = desiredRate;
    }
    setCurrentTime(t);
  };

  const activeZoom = zoomKeyframes.find((z) => currentTime >= z.start && currentTime <= z.end);
  const previewTransform = useMemo(() => {
    const parts: string[] = [];
    if (activeZoom) parts.push(`scale(${activeZoom.scale.toFixed(2)})`);
    if (rotation !== 0) parts.push(`rotate(${rotation}deg)`);
    if (flipH) parts.push("scaleX(-1)");
    if (flipV) parts.push("scaleY(-1)");
    return parts.join(" ");
  }, [activeZoom, rotation, flipH, flipV]);

  const previewFilter = `brightness(${((1 + brightness) * gamma).toFixed(2)}) contrast(${contrast.toFixed(2)}) saturate(${saturation.toFixed(2)}) hue-rotate(${hueDeg}deg)`;
  const outputDuration = clips
    .filter((c) => !c.deleted)
    .reduce((acc, c) => acc + (c.end - c.start) / (c.speed * globalSpeed) + (c.freeze_duration || 0), 0);

  const selectedClip = selection?.kind === "clip" ? clips.find((c) => c.id === selection.id) || null : null;
  const selectedText = selection?.kind === "text" ? timedTexts.find((t) => t.id === selection.id) || null : null;
  const selectedBlur = selection?.kind === "blur" ? blurRegions.find((b) => b.id === selection.id) || null : null;
  const selectedZoom = selection?.kind === "zoom" ? zoomKeyframes.find((z) => z.id === selection.id) || null : null;
  const selectedAudio = selection?.kind === "audio" ? audioTracks[selection.idx] || null : null;

  // Save / Load draft
  const saveDraft = () => {
    localStorage.setItem(
      draftKey,
      JSON.stringify({
        clips,
        timedTexts,
        blurRegions,
        zoomKeyframes,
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
        srtPath,
        extraAudioPath,
        extraAudioVolume,
        autoDucking,
        keepSeparateTracks,
        videoFadeIn,
        videoFadeOut,
        vignette,
        sharpen,
        filmGrain,
        chromaKeyEnabled,
        chromaKeyColor,
        chromaKeySim,
        transitionStyle,
        overlayImgPath,
        overlayImgPos,
        overlayImgScale,
        gamma,
        temperature,
        tint,
        hueDeg,
        shadowsWarm,
        highlightsWarm,
        lutCubePath,
        exportCrf,
        audioTracks: audioTracks.map(({ waveform: _, ...settings }) => settings),
      })
    );
    onNotice("success", "Project draft saved locally.");
  };

  const loadDraft = () => {
    const raw = localStorage.getItem(draftKey);
    if (!raw) {
      onNotice("info", "No saved draft for this recording yet.");
      return;
    }
    try {
      const d = JSON.parse(raw);
      if (Array.isArray(d.clips) && d.clips.length) setClips(d.clips);
      if (Array.isArray(d.timedTexts)) setTimedTexts(d.timedTexts);
      if (Array.isArray(d.blurRegions)) setBlurRegions(d.blurRegions);
      if (Array.isArray(d.zoomKeyframes)) setZoomKeyframes(d.zoomKeyframes);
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
      if (typeof d.srtPath === "string") setSrtPath(d.srtPath);
      if (typeof d.extraAudioPath === "string") setExtraAudioPath(d.extraAudioPath);
      if (typeof d.extraAudioVolume === "number") setExtraAudioVolume(d.extraAudioVolume);
      if (typeof d.autoDucking === "boolean") setAutoDucking(d.autoDucking);
      if (typeof d.keepSeparateTracks === "boolean") setKeepSeparateTracks(d.keepSeparateTracks);
      if (typeof d.videoFadeIn === "number") setVideoFadeIn(d.videoFadeIn);
      if (typeof d.videoFadeOut === "number") setVideoFadeOut(d.videoFadeOut);
      if (typeof d.vignette === "boolean") setVignette(d.vignette);
      if (typeof d.sharpen === "boolean") setSharpen(d.sharpen);
      if (typeof d.filmGrain === "boolean") setFilmGrain(d.filmGrain);
      if (typeof d.chromaKeyEnabled === "boolean") setChromaKeyEnabled(d.chromaKeyEnabled);
      if (typeof d.chromaKeyColor === "string") setChromaKeyColor(d.chromaKeyColor);
      if (typeof d.chromaKeySim === "number") setChromaKeySim(d.chromaKeySim);
      if (typeof d.transitionStyle === "string") setTransitionStyle(d.transitionStyle);
      if (typeof d.overlayImgPath === "string") setOverlayImgPath(d.overlayImgPath);
      if (typeof d.overlayImgPos === "string") setOverlayImgPos(d.overlayImgPos);
      if (typeof d.overlayImgScale === "number") setOverlayImgScale(d.overlayImgScale);
      if (typeof d.gamma === "number") setGamma(d.gamma);
      if (typeof d.temperature === "number") setTemperature(d.temperature);
      if (typeof d.tint === "number") setTint(d.tint);
      if (typeof d.hueDeg === "number") setHueDeg(d.hueDeg);
      if (typeof d.shadowsWarm === "number") setShadowsWarm(d.shadowsWarm);
      if (typeof d.highlightsWarm === "number") setHighlightsWarm(d.highlightsWarm);
      if (typeof d.lutCubePath === "string") setLutCubePath(d.lutCubePath);
      if (typeof d.exportCrf === "number") setExportCrf(d.exportCrf);
      if (Array.isArray(d.audioTracks)) {
        const saved: Partial<AudioTrackState>[] = d.audioTracks;
        setAudioTracks((tracks) =>
          tracks.map((t) => ({ ...t, ...saved.find((s) => s.stream_index === t.stream_index) }))
        );
      }
      onNotice("success", "Project draft restored!");
    } catch {
      onNotice("error", "Could not read draft data.");
    }
  };

  const handleExportFrame = async () => {
    setCapturingFrame(true);
    try {
      const outPath = await invoke<string>("export_editor_frame", {
        id: recording.id,
        timestampSeconds: currentTime,
        format: "png",
      });
      onNotice("success", `Frame exported: ${outPath.split(/[\\/]/).pop()}`);
    } catch (err) {
      onNotice("error", String(err));
    } finally {
      setCapturingFrame(false);
    }
  };

  const handleExtractTrack = async (streamIdx: number, fmt: "mp3" | "wav") => {
    setExtractingTrack(streamIdx);
    try {
      const res = await api.extractAudio(recording.id, streamIdx, fmt);
      const name = String(res[0] ?? res).split(/[\\/]/).pop();
      onNotice("success", `Audio exported: ${name}`);
    } catch (err) {
      onNotice("error", String(err));
    } finally {
      setExtractingTrack(null);
    }
  };

  const handleExportVideo = async () => {
    if (exporting) return;
    setExporting(true);
    try {
      const saved = await invoke<RecordingItem>("export_edited_video", {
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
            voice_fx: t.voice_fx || "none",
            eq_low_db: t.eq_low_db || 0,
            eq_mid_db: t.eq_mid_db || 0,
            eq_high_db: t.eq_high_db || 0,
            limiter_enabled: Boolean(t.limiter_enabled),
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
          blur_regions: blurRegions.map(({ id: _, ...rest }) => rest),
          timed_texts: timedTexts.map(({ id: _, ...rest }) => rest),
          zoom_keyframes: zoomKeyframes.map(({ id: _, ...rest }) => rest),
          srt_path: srtPath.trim() || null,
          extra_audio_path: extraAudioPath.trim() || null,
          extra_audio_volume: extraAudioVolume,
          auto_ducking: autoDucking,
          video_fade_in: videoFadeIn,
          video_fade_out: videoFadeOut,
          vignette,
          sharpen,
          film_grain: filmGrain,
          chroma_key_enabled: chromaKeyEnabled,
          chroma_key_color: chromaKeyColor,
          chroma_key_similarity: chromaKeySim,
          transition_style: transitionStyle,
          overlay_image_path: overlayImgPath.trim() || null,
          overlay_image_pos: overlayImgPos,
          overlay_image_scale: overlayImgScale,
          gamma,
          temperature,
          export_crf: exportCrf,
          tint,
          hue_deg: hueDeg,
          shadows_warm: shadowsWarm,
          highlights_warm: highlightsWarm,
          lut_cube_path: lutCubePath.trim() || null,
        },
      });
      onExported(saved);
      onNotice("success", `Edited video saved: ${saved.filename}`);
      onClose();
    } catch (err) {
      onNotice("error", `Export failed: ${String(err)}`);
    } finally {
      setExporting(false);
    }
  };

  const playheadPct = Math.max(0, Math.min(100, (currentTime / Math.max(0.1, duration)) * 100));
  const deletedCount = clips.filter((c) => c.deleted).length;
  const tickCount = 12;

  return (
    <div className="fixed inset-0 z-50 bg-[#0b0c10] text-zinc-100 flex flex-col select-none font-sans">
      {/* CAPCUT-STYLE TOP BAR */}
      <header className="h-11 px-3 border-b border-white/[0.08] bg-[#14151a] flex items-center justify-between shrink-0">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="flex items-center gap-1.5 px-2 py-0.5 rounded bg-[#00c4cc]/15 border border-[#00c4cc]/40 text-[#3ce3ea] text-xs font-semibold">
            <Film className="w-3.5 h-3.5" />
            <span>Studio</span>
          </div>
          <span className="text-xs text-zinc-200 font-medium truncate max-w-[240px]" title={recording.filename}>
            {recording.filename}
          </span>
          <span className="hidden md:inline-block px-2 py-0.5 rounded bg-white/[0.05] text-[10px] font-mono text-zinc-400">
            Out {formatTimecode(outputDuration)}
          </span>
        </div>

        <div className="flex items-center gap-1.5">
          <select
            value={exportCrf}
            onChange={(e) => setExportCrf(Number(e.target.value))}
            className="hidden sm:block px-2 py-1 rounded bg-white/[0.06] border border-white/[0.1] text-[10px] font-mono text-zinc-200"
            title="Export Quality Preset (CRF)"
          >
            <option value={14}>Master (CRF 14)</option>
            <option value={18}>High (CRF 18)</option>
            <option value={20}>Standard (CRF 20)</option>
            <option value={26}>Compact (CRF 26)</option>
          </select>
          <button
            type="button"
            onClick={() => setShowShortcuts((v) => !v)}
            className="px-2 py-1 rounded bg-white/[0.05] hover:bg-white/[0.1] text-[11px] font-mono text-zinc-300"
            title="Keyboard Shortcuts (?)"
          >
            ?
          </button>
          <button
            type="button"
            onClick={saveDraft}
            className="flex items-center gap-1 px-2 py-1 rounded bg-white/[0.05] hover:bg-white/[0.1] text-[11px] text-zinc-300"
            title="Save Draft locally"
          >
            <Save className="w-3 h-3" /> Save
          </button>
          <button
            type="button"
            onClick={loadDraft}
            className="flex items-center gap-1 px-2 py-1 rounded bg-white/[0.05] hover:bg-white/[0.1] text-[11px] text-zinc-300"
            title="Load Saved Draft"
          >
            <FolderOpen className="w-3 h-3" /> Draft
          </button>
          <button
            type="button"
            onClick={handleExportFrame}
            disabled={capturingFrame || exporting}
            className="flex items-center gap-1 px-2 py-1 rounded bg-white/[0.05] hover:bg-white/[0.1] text-[11px] text-zinc-200 disabled:opacity-40"
            title="Export current frame as PNG"
          >
            <Camera className="w-3 h-3" /> Frame
          </button>
          <button
            type="button"
            onClick={handleExportVideo}
            disabled={exporting || loading}
            className="flex items-center gap-1.5 px-3.5 py-1.5 rounded-md bg-[#00c4cc] hover:bg-[#19d6de] text-zinc-950 text-xs font-bold transition disabled:opacity-50"
          >
            {exporting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Download className="w-3.5 h-3.5" />}
            <span>{exporting ? `Exporting ${exportElapsed}s...` : "Export"}</span>
          </button>
          <button
            type="button"
            onClick={() => !exporting && onClose()}
            className="p-1.5 rounded hover:bg-white/[0.1] text-zinc-400 hover:text-white ml-1"
            title="Close Editor (Esc)"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </header>

      {/* 3-COLUMN UPPER WORKSPACE */}
      <div className="flex-1 min-h-0 flex overflow-hidden">
        {/* LEFT CAPCUT ASSET PANEL */}
        <aside className="w-72 border-r border-white/[0.08] bg-[#121318] flex flex-col shrink-0">
          {/* Asset Category Tabs */}
          <div className="grid grid-cols-5 border-b border-white/[0.07] bg-[#16171d] shrink-0">
            {(
              [
                { id: "media", label: "Media", icon: Film },
                { id: "audio", label: "Audio", icon: Music },
                { id: "text", label: "Text", icon: Type },
                { id: "effects", label: "Effects", icon: Sparkles },
                { id: "filters", label: "Filters", icon: Palette },
              ] as const
            ).map((t) => {
              const Icon = t.icon;
              const active = leftTab === t.id;
              return (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setLeftTab(t.id)}
                  className={`py-2 flex flex-col items-center gap-0.5 text-[10px] font-medium border-b-2 transition ${
                    active
                      ? "border-[#00c4cc] text-[#3ce3ea] bg-[#00c4cc]/5"
                      : "border-transparent text-zinc-400 hover:text-zinc-200"
                  }`}
                >
                  <Icon className="w-3.5 h-3.5" />
                  {t.label}
                </button>
              );
            })}
          </div>

          <div className="flex-1 overflow-y-auto p-3 space-y-2.5 text-xs">
            {leftTab === "media" && (
              <>
                <div className="flex items-center justify-between text-[11px] font-semibold text-zinc-300">
                  <span>Project Media</span>
                  <span className="text-zinc-500 font-mono">{allRecordings.length || 1}</span>
                </div>
                <div className="grid grid-cols-2 gap-2">
                  {(allRecordings.length > 0 ? allRecordings : [recording]).map((rec) => {
                    const isCurrent = rec.id === recording.id;
                    return (
                      <div
                        key={rec.id}
                        className={`rounded-lg overflow-hidden border bg-black/50 group relative ${
                          isCurrent ? "border-[#00c4cc]" : "border-white/[0.08] hover:border-white/25"
                        }`}
                      >
                        <div className="aspect-video bg-zinc-900 relative overflow-hidden">
                          {rec.thumbnail_data_url ? (
                            <img src={rec.thumbnail_data_url} alt="" className="w-full h-full object-cover" />
                          ) : (
                            <div className="w-full h-full flex items-center justify-center text-zinc-700">
                              <Film className="w-5 h-5" />
                            </div>
                          )}
                          <span className="absolute bottom-1 right-1 px-1 rounded bg-black/80 text-[9px] font-mono text-white">
                            {formatDuration(rec.duration_seconds)}
                          </span>
                          {!isCurrent && (
                            <div className="absolute inset-0 bg-black/60 opacity-0 group-hover:opacity-100 flex items-center justify-center gap-1 transition">
                              {onSwitchRecording && (
                                <button
                                  type="button"
                                  onClick={() => onSwitchRecording(rec)}
                                  className="px-1.5 py-1 rounded bg-white/15 hover:bg-white/25 text-[9px] font-semibold text-white"
                                >
                                  Open
                                </button>
                              )}
                              <button
                                type="button"
                                disabled={mergingId !== null}
                                onClick={async () => {
                                  setMergingId(rec.id);
                                  try {
                                    const merged = await api.mergeRecordings([recording.id, rec.id]);
                                    onExported(merged);
                                    onNotice("success", `Appended clip into: ${merged.filename}`);
                                    onSwitchRecording?.(merged);
                                  } catch (err) {
                                    onNotice("error", String(err));
                                  } finally {
                                    setMergingId(null);
                                  }
                                }}
                                className="px-1.5 py-1 rounded bg-[#00c4cc] text-zinc-950 text-[9px] font-bold flex items-center gap-0.5"
                                title="Merge this clip after current video"
                              >
                                <Plus className="w-2.5 h-2.5" /> Add
                              </button>
                            </div>
                          )}
                        </div>
                        <div className="px-1.5 py-1 text-[10px] text-zinc-300 truncate" title={rec.filename}>
                          {isCurrent ? `● ${rec.filename}` : rec.filename}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </>
            )}

            {leftTab === "audio" && (
              <div className="space-y-3">
                <div className="p-2.5 rounded-lg bg-white/[0.03] border border-white/[0.08] space-y-2">
                  <div className="text-[11px] font-semibold text-zinc-200 flex items-center gap-1.5">
                    <Music className="w-3.5 h-3.5 text-violet-400" />
                    Add Background Music
                  </div>
                  <p className="text-[10px] text-zinc-400">
                    Add any `.mp3`, `.wav`, or `.m4a` onto the timeline as a separate music track.
                  </p>
                  <button
                    type="button"
                    onClick={async () => {
                      try {
                        const p = await api.pickMediaFile("audio");
                        if (p) {
                          setExtraAudioPath(p);
                          onNotice("success", `Added music track: ${p.split(/[\\/]/).pop()}`);
                        }
                      } catch (err) {
                        onNotice("error", String(err));
                      }
                    }}
                    className="w-full py-1.5 rounded-md bg-[#00c4cc] hover:bg-[#19d6de] text-zinc-950 font-bold text-[11px] flex items-center justify-center gap-1"
                  >
                    <Plus className="w-3.5 h-3.5" /> Choose Audio File
                  </button>
                  {extraAudioPath && (
                    <div className="space-y-1.5 pt-1 border-t border-white/[0.07]">
                      <div className="flex items-center justify-between text-[10px] text-violet-300">
                        <span className="truncate">{extraAudioPath.split(/[\\/]/).pop()}</span>
                        <button
                          type="button"
                          onClick={() => setExtraAudioPath("")}
                          className="text-zinc-500 hover:text-red-400 pl-1"
                        >
                          Remove
                        </button>
                      </div>
                      <LabeledSlider
                        label="Music Volume"
                        value={extraAudioVolume}
                        min={0}
                        max={1.5}
                        step={0.05}
                        formatValue={(v) => `${Math.round(v * 100)}%`}
                        onChange={setExtraAudioVolume}
                      />
                    </div>
                  )}
                </div>

                <div className="p-2.5 rounded-lg bg-white/[0.03] border border-white/[0.08] space-y-2">
                  <div className="text-[11px] font-semibold text-sky-300">
                    Text-to-Speech Voiceover (Offline)
                  </div>
                  <textarea
                    rows={2}
                    value={ttsText}
                    onChange={(e) => setTtsText(e.target.value)}
                    placeholder="Type script for voiceover..."
                    className="w-full px-2 py-1.5 rounded bg-black/40 border border-white/[0.1] text-[11px] text-zinc-100 placeholder:text-zinc-500 resize-none"
                  />
                  <LabeledSlider
                    label="Speech Speed"
                    value={ttsRate}
                    min={-4}
                    max={4}
                    step={1}
                    formatValue={(v) => (v > 0 ? `+${v}` : String(v))}
                    onChange={setTtsRate}
                  />
                  <button
                    type="button"
                    disabled={generatingTts || !ttsText.trim()}
                    onClick={async () => {
                      setGeneratingTts(true);
                      try {
                        const wavPath = await api.generateTtsVoiceover(ttsText, ttsRate);
                        setExtraAudioPath(wavPath);
                        setExtraAudioVolume(1.0);
                        onNotice("success", `Voiceover added to timeline: ${wavPath.split(/[\\/]/).pop()}`);
                      } catch (err) {
                        onNotice("error", String(err));
                      } finally {
                        setGeneratingTts(false);
                      }
                    }}
                    className="w-full py-1.5 rounded-md bg-sky-500 hover:bg-sky-400 text-zinc-950 font-bold text-[11px] disabled:opacity-40"
                  >
                    {generatingTts ? "Generating Voice..." : "Generate & Add to Timeline"}
                  </button>
                </div>

                <div className="p-2.5 rounded-lg bg-white/[0.03] border border-white/[0.08] flex items-center justify-between">
                  <div>
                    <div className="text-[11px] font-medium text-zinc-200">Auto Audio Ducking</div>
                    <div className="text-[10px] text-zinc-500">Dip PC/music when Mic speaks</div>
                  </div>
                  <ToggleSwitch checked={autoDucking} onChange={setAutoDucking} />
                </div>

                <div className="space-y-1.5">
                  <div className="text-[11px] font-semibold text-zinc-400">Recorded Tracks</div>
                  {audioTracks.map((t, i) => (
                    <button
                      key={t.stream_index}
                      type="button"
                      onClick={() => setSelection({ kind: "audio", idx: i })}
                      className="w-full p-2 rounded-lg bg-white/[0.03] hover:bg-white/[0.07] border border-white/[0.07] flex items-center justify-between text-left"
                    >
                      <span className="text-[11px] text-zinc-200 truncate">{t.title}</span>
                      <span className={`text-[9px] px-1.5 py-0.5 rounded ${t.muted ? "bg-red-500/20 text-red-300" : "bg-emerald-500/15 text-emerald-300"}`}>
                        {t.muted ? "MUTED" : `${Math.round(t.volume * 100)}%`}
                      </span>
                    </button>
                  ))}
                </div>
              </div>
            )}

            {leftTab === "text" && (
              <div className="space-y-2.5">
                <div className="text-[11px] font-semibold text-zinc-300">Add Text to Timeline</div>
                <div className="space-y-1.5">
                  {TEXT_TEMPLATES.map((tpl) => (
                    <button
                      key={tpl.label}
                      type="button"
                      onClick={() => addTextTemplate(tpl)}
                      className="w-full px-3 py-2 rounded-lg bg-white/[0.04] hover:bg-white/[0.09] border border-white/[0.08] flex items-center justify-between group"
                    >
                      <div className="text-left">
                        <div className="text-[11px] font-medium text-zinc-100">{tpl.label}</div>
                        <div className="text-[9px] text-zinc-500">{tpl.text}</div>
                      </div>
                      <span className="w-5 h-5 rounded bg-[#00c4cc] text-zinc-950 flex items-center justify-center opacity-80 group-hover:opacity-100">
                        <Plus className="w-3.5 h-3.5" />
                      </span>
                    </button>
                  ))}
                </div>

                <div className="pt-2 border-t border-white/[0.07] space-y-1.5">
                  <div className="text-[11px] font-semibold text-zinc-300">Subtitles (`.srt`)</div>
                  <button
                    type="button"
                    onClick={async () => {
                      try {
                        const p = await api.pickMediaFile("srt");
                        if (p) setSrtPath(p);
                      } catch (err) {
                        onNotice("error", String(err));
                      }
                    }}
                    className="w-full py-1.5 rounded-md bg-white/[0.06] hover:bg-white/[0.12] border border-white/[0.1] text-[11px] text-zinc-200 flex items-center justify-center gap-1"
                  >
                    <FolderOpen className="w-3.5 h-3.5" /> Import `.srt` File
                  </button>
                  {srtPath && (
                    <div className="flex justify-between items-center text-[10px] text-sky-300 px-1">
                      <span className="truncate">{srtPath.split(/[\\/]/).pop()}</span>
                      <button type="button" onClick={() => setSrtPath("")} className="text-zinc-500 hover:text-red-400">
                        Clear
                      </button>
                    </div>
                  )}
                </div>

                <div className="pt-2 border-t border-white/[0.07] space-y-1.5">
                  <div className="text-[11px] font-semibold text-zinc-300">Persistent Watermark</div>
                  <input
                    type="text"
                    value={watermarkText}
                    onChange={(e) => setWatermarkText(e.target.value)}
                    placeholder="@channel watermark"
                    className="w-full px-2.5 py-1.5 rounded-md bg-black/40 border border-white/[0.1] text-[11px] text-zinc-100 placeholder:text-zinc-500"
                  />
                </div>
              </div>
            )}

            {leftTab === "effects" && (
              <div className="space-y-2.5">
                <div className="text-[11px] font-semibold text-zinc-300">Add Effect at Playhead</div>
                <button
                  type="button"
                  onClick={addBlurBox}
                  className="w-full p-3 rounded-lg bg-sky-500/10 hover:bg-sky-500/20 border border-sky-500/30 flex items-center justify-between text-left"
                >
                  <div className="flex items-center gap-2.5">
                    <EyeOff className="w-4 h-4 text-sky-400" />
                    <div>
                      <div className="text-[11px] font-semibold text-sky-100">Blur / Privacy Box</div>
                      <div className="text-[9px] text-sky-300/70">Drag & resize on video</div>
                    </div>
                  </div>
                  <Plus className="w-4 h-4 text-sky-300" />
                </button>

                <button
                  type="button"
                  onClick={() => addZoomKeyframe(1.5)}
                  className="w-full p-3 rounded-lg bg-amber-500/10 hover:bg-amber-500/20 border border-amber-500/30 flex items-center justify-between text-left"
                >
                  <div className="flex items-center gap-2.5">
                    <Maximize2 className="w-4 h-4 text-amber-400" />
                    <div>
                      <div className="text-[11px] font-semibold text-amber-100">Zoom In (1.5×)</div>
                      <div className="text-[9px] text-amber-300/70">Dynamic focus zoom</div>
                    </div>
                  </div>
                  <Plus className="w-4 h-4 text-amber-300" />
                </button>

                <button
                  type="button"
                  onClick={() => addZoomKeyframe(2.0)}
                  className="w-full p-3 rounded-lg bg-amber-500/10 hover:bg-amber-500/20 border border-amber-500/30 flex items-center justify-between text-left"
                >
                  <div className="flex items-center gap-2.5">
                    <ZoomIn className="w-4 h-4 text-amber-400" />
                    <div>
                      <div className="text-[11px] font-semibold text-amber-100">Close Zoom (2.0×)</div>
                      <div className="text-[9px] text-amber-300/70">Strong detail zoom</div>
                    </div>
                  </div>
                  <Plus className="w-4 h-4 text-amber-300" />
                </button>

                {/* Video FX: Vignette, Sharpen, Film Grain, Fade, Transitions, Chroma Key */}
                <div className="pt-2.5 border-t border-white/[0.08] space-y-2">
                  <div className="text-[11px] font-semibold text-zinc-300">Visual Effects</div>
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] text-zinc-300">Vignette</span>
                    <ToggleSwitch checked={vignette} onChange={setVignette} />
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] text-zinc-300">Sharpen</span>
                    <ToggleSwitch checked={sharpen} onChange={setSharpen} />
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] text-zinc-300">Film Grain</span>
                    <ToggleSwitch checked={filmGrain} onChange={setFilmGrain} />
                  </div>
                  <LabeledSlider label="Fade In" value={videoFadeIn} min={0} max={3} step={0.1} formatValue={(v) => `${v.toFixed(1)}s`} onChange={setVideoFadeIn} />
                  <LabeledSlider label="Fade Out" value={videoFadeOut} min={0} max={3} step={0.1} formatValue={(v) => `${v.toFixed(1)}s`} onChange={setVideoFadeOut} />
                </div>

                <div className="pt-2.5 border-t border-white/[0.08] space-y-1.5">
                  <div className="text-[11px] font-semibold text-zinc-300">Transition Style</div>
                  <select
                    value={transitionStyle}
                    onChange={(e) => setTransitionStyle(e.target.value)}
                    className="w-full px-2.5 py-1.5 rounded bg-black/40 border border-white/[0.12] text-[11px] text-zinc-100"
                  >
                    <option value="none">None (Hard Cut)</option>
                    <option value="fade">Fade to Black</option>
                    <option value="dissolve">Cross Dissolve</option>
                    <option value="wipeleft">Wipe Left</option>
                    <option value="slideleft">Slide Left</option>
                  </select>
                </div>

                <div className="pt-2.5 border-t border-white/[0.08] space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] font-semibold text-emerald-300">Chroma Key (Green Screen)</span>
                    <ToggleSwitch checked={chromaKeyEnabled} onChange={setChromaKeyEnabled} />
                  </div>
                  {chromaKeyEnabled && (
                    <div className="space-y-1.5">
                      <div className="flex items-center gap-2">
                        <span className="text-[10px] text-zinc-400">Key Color</span>
                        <input
                          type="color"
                          value={chromaKeyColor}
                          onChange={(e) => setChromaKeyColor(e.target.value)}
                          className="w-6 h-5 rounded border border-white/20 bg-transparent cursor-pointer"
                        />
                        <span className="font-mono text-[10px] text-zinc-300">{chromaKeyColor}</span>
                      </div>
                      <LabeledSlider label="Similarity" value={chromaKeySim} min={0.05} max={0.45} step={0.02} formatValue={(v) => `${Math.round(v * 100)}%`} onChange={setChromaKeySim} />
                    </div>
                  )}
                </div>

                <div className="pt-2.5 border-t border-white/[0.08] space-y-1.5">
                  <div className="text-[11px] font-semibold text-zinc-300">Image / Logo Overlay</div>
                  <button
                    type="button"
                    onClick={async () => {
                      try {
                        const p = await api.pickMediaFile("image");
                        if (p) setOverlayImgPath(p);
                      } catch (err) {
                        onNotice("error", String(err));
                      }
                    }}
                    className="w-full py-1.5 rounded bg-white/[0.06] hover:bg-white/[0.12] border border-white/[0.1] text-[11px] text-zinc-200 flex items-center justify-center gap-1"
                  >
                    <FolderOpen className="w-3.5 h-3.5" /> Browse Logo / PNG
                  </button>
                  {overlayImgPath && (
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between text-[10px] text-sky-300">
                        <span className="truncate">{overlayImgPath.split(/[\\/]/).pop()}</span>
                        <button type="button" onClick={() => setOverlayImgPath("")} className="text-zinc-500 hover:text-red-400">Clear</button>
                      </div>
                      <LabeledSlider label="Size" value={overlayImgScale} min={0.08} max={0.45} step={0.02} formatValue={(v) => `${Math.round(v * 100)}%`} onChange={setOverlayImgScale} />
                      <select
                        value={overlayImgPos}
                        onChange={(e) => setOverlayImgPos(e.target.value)}
                        className="w-full px-2 py-1 rounded bg-black/40 border border-white/[0.12] text-[10px] text-zinc-200"
                      >
                        <option value="top-right">Top Right</option>
                        <option value="top-left">Top Left</option>
                        <option value="bottom-right">Bottom Right</option>
                        <option value="bottom-left">Bottom Left</option>
                      </select>
                    </div>
                  )}
                </div>
              </div>
            )}

            {leftTab === "filters" && (
              <div className="space-y-2.5">
                <div className="text-[11px] font-semibold text-zinc-300">One-Click Color Filters</div>
                <div className="grid grid-cols-2 gap-2">
                  {FILTER_PRESETS.map((fp) => (
                    <button
                      key={fp.name}
                      type="button"
                      onClick={() => {
                        setBrightness(fp.brightness);
                        setContrast(fp.contrast);
                        setSaturation(fp.saturation);
                        setGamma(fp.gamma ?? 1);
                        setTemperature(fp.temperature ?? 0);
                        setTint(fp.tint ?? 0);
                        setHueDeg(fp.hueDeg ?? 0);
                        setShadowsWarm(fp.shadowsWarm ?? 0);
                        setHighlightsWarm(fp.highlightsWarm ?? 0);
                      }}
                      className="rounded-lg overflow-hidden border border-white/[0.08] hover:border-[#00c4cc] text-left transition"
                    >
                      <div className={`h-10 bg-gradient-to-br ${fp.swatch}`} />
                      <div className="px-2 py-1 text-[10px] font-medium text-zinc-200 bg-black/40">
                        {fp.name}
                      </div>
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
        </aside>

        {/* CENTER VIDEO PREVIEW STAGE */}
        <main className="flex-1 min-w-0 bg-[#07080b] flex flex-col">
          <div className="flex-1 min-h-0 flex items-center justify-center p-4 overflow-hidden">
            <div
              ref={previewBoxRef}
              className="relative max-w-full max-h-full flex items-center justify-center overflow-hidden rounded-lg border border-white/[0.08] bg-black shadow-2xl"
            >
              <video
                ref={videoRef}
                src={videoSrc}
                className="max-h-[44vh] max-w-full object-contain transition-transform duration-150"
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
                  if (Number.isFinite(d) && d > 0.5 && !info) setDuration(d);
                }}
              />

              {/* Live Vignette Overlay */}
              {vignette && (
                <div
                  className="pointer-events-none absolute inset-0"
                  style={{
                    background: "radial-gradient(circle, transparent 48%, rgba(0,0,0,0.68) 100%)",
                  }}
                />
              )}

              {/* Live Logo / Image Overlay Preview */}
              {overlayImgPath.trim() && (
                <img
                  src={convertFileSrc(overlayImgPath.trim())}
                  alt=""
                  style={{ width: `${Math.round(overlayImgScale * 100)}%` }}
                  className={`pointer-events-none absolute rounded shadow-lg ${
                    overlayImgPos === "top-left"
                      ? "top-2.5 left-2.5"
                      : overlayImgPos === "bottom-left"
                      ? "bottom-2.5 left-2.5"
                      : overlayImgPos === "bottom-right"
                      ? "bottom-2.5 right-2.5"
                      : "top-2.5 right-2.5"
                  }`}
                />
              )}

              {/* Persistent Watermark Preview */}
              {watermarkText.trim() && (
                <div
                  className={`pointer-events-none absolute px-2 py-0.5 rounded bg-black/55 text-white text-[11px] font-medium ${
                    watermarkPos === "top-left"
                      ? "top-2.5 left-2.5"
                      : watermarkPos === "top-right"
                      ? "top-2.5 right-2.5"
                      : watermarkPos === "bottom-left"
                      ? "bottom-2.5 left-2.5"
                      : "bottom-2.5 right-2.5"
                  }`}
                >
                  {watermarkText}
                </div>
              )}

              {/* Live Draggable & Resizable Blur Boxes */}
              {blurRegions
                .filter((b) => currentTime >= b.start && currentTime <= b.end)
                .map((b) => {
                  const isSel = selection?.kind === "blur" && selection.id === b.id;
                  return (
                    <div
                      key={b.id}
                      onMouseDown={(e) => {
                        e.stopPropagation();
                        setSelection({ kind: "blur", id: b.id });
                        setPreviewDrag({ kind: "blur", id: b.id, startX: e.clientX, startY: e.clientY, origX: b.x_pct, origY: b.y_pct });
                      }}
                      style={{
                        left: `${b.x_pct * 100}%`,
                        top: `${b.y_pct * 100}%`,
                        width: `${b.w_pct * 100}%`,
                        height: `${b.h_pct * 100}%`,
                        backdropFilter: `blur(${Math.max(4, Math.round(b.strength / 2))}px)`,
                        WebkitBackdropFilter: `blur(${Math.max(4, Math.round(b.strength / 2))}px)`,
                      }}
                      className={`absolute rounded cursor-move z-10 border ${
                        isSel ? "border-[#00c4cc] ring-1 ring-[#00c4cc]" : "border-dashed border-sky-400/70"
                      }`}
                    >
                      <span className="text-[8px] font-mono px-1 rounded-br bg-sky-500/80 text-zinc-950 font-bold">
                        BLUR
                      </span>
                      <div
                        onMouseDown={(e) => {
                          e.stopPropagation();
                          setSelection({ kind: "blur", id: b.id });
                          setPreviewDrag({ kind: "blur-resize", id: b.id, startX: e.clientX, startY: e.clientY, origW: b.w_pct, origH: b.h_pct });
                        }}
                        className="absolute bottom-0 right-0 w-3 h-3 bg-[#00c4cc] rounded-tl cursor-nwse-resize"
                      />
                    </div>
                  );
                })}

              {/* Live Draggable Timed Titles */}
              {timedTexts
                .filter((t) => currentTime >= t.start && currentTime <= t.end)
                .map((t) => {
                  const isSel = selection?.kind === "text" && selection.id === t.id;
                  return (
                    <div
                      key={t.id}
                      onMouseDown={(e) => {
                        e.stopPropagation();
                        setSelection({ kind: "text", id: t.id });
                        setPreviewDrag({ kind: "text", id: t.id, startX: e.clientX, startY: e.clientY, origX: t.x_pct, origY: t.y_pct });
                      }}
                      style={{
                        left: `${t.x_pct * 100}%`,
                        top: `${t.y_pct * 100}%`,
                        transform: "translate(-50%, -50%)",
                        fontSize: `${Math.max(11, Math.round(t.font_size * 0.48))}px`,
                      }}
                      className={`absolute px-2.5 py-1 rounded bg-black/60 text-white font-semibold cursor-move z-20 whitespace-nowrap border ${
                        isSel ? "border-[#00c4cc]" : "border-white/25"
                      }`}
                    >
                      {t.text}
                    </div>
                  );
                })}
            </div>
          </div>

          {/* Player Transport Bar */}
          <div className="h-10 px-3 border-t border-white/[0.06] bg-[#14151a] flex items-center justify-between shrink-0 text-xs">
            <div className="font-mono tabular-nums flex items-center gap-1 w-32">
              <span className="text-[#3ce3ea] font-semibold">{formatTimecode(currentTime)}</span>
              <span className="text-zinc-600">/</span>
              <span className="text-zinc-400">{formatTimecode(duration)}</span>
            </div>

            <div className="flex items-center gap-1">
              <button type="button" onClick={() => seekTo(0)} className="p-1.5 rounded hover:bg-white/10 text-zinc-300" title="Start">
                <SkipBack className="w-3.5 h-3.5" />
              </button>
              <button type="button" onClick={() => seekTo(currentTime - 0.1)} className="p-1.5 rounded hover:bg-white/10 text-zinc-300" title="Step back">
                <ChevronLeft className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={togglePlay}
                className="w-7 h-7 rounded-full bg-white hover:bg-zinc-200 text-zinc-950 flex items-center justify-center mx-0.5"
                title="Play / Pause (Space)"
              >
                {isPlaying ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5 ml-0.5" />}
              </button>
              <button type="button" onClick={() => seekTo(currentTime + 0.1)} className="p-1.5 rounded hover:bg-white/10 text-zinc-300" title="Step forward">
                <ChevronRight className="w-3.5 h-3.5" />
              </button>
              <button type="button" onClick={() => seekTo(duration)} className="p-1.5 rounded hover:bg-white/10 text-zinc-300" title="End">
                <SkipForward className="w-3.5 h-3.5" />
              </button>
            </div>

            <div className="flex items-center justify-end gap-1.5 w-32">
              <select
                value={cropAspect}
                onChange={(e) => setCropAspect(e.target.value)}
                className="px-1.5 py-0.5 rounded bg-white/[0.06] border border-white/[0.1] text-[10px] font-mono text-zinc-200"
              >
                <option value="original">Ratio: Orig</option>
                <option value="16:9">16:9</option>
                <option value="9:16">9:16</option>
                <option value="1:1">1:1</option>
                <option value="4:3">4:3</option>
              </select>
            </div>
          </div>
        </main>

        {/* RIGHT CONTEXT-AWARE INSPECTOR */}
        <aside className="w-64 border-l border-white/[0.08] bg-[#121318] flex flex-col shrink-0">
          <div className="h-9 px-3 border-b border-white/[0.07] bg-[#16171d] flex items-center gap-1.5 text-[11px] font-semibold text-zinc-200 shrink-0">
            <SlidersHorizontal className="w-3.5 h-3.5 text-[#00c4cc]" />
            <span>
              {selectedText
                ? "Text Properties"
                : selectedBlur
                ? "Blur Properties"
                : selectedZoom
                ? "Zoom Keyframe"
                : selectedAudio
                ? `Audio: ${selectedAudio.title}`
                : "Video & Adjust"}
            </span>
          </div>

          <div className="flex-1 overflow-y-auto p-3 space-y-3 text-xs">
            {selectedText && (
              <div className="space-y-3">
                <div className="space-y-1">
                  <label className="text-[11px] text-zinc-300">Text</label>
                  <input
                    type="text"
                    value={selectedText.text}
                    onChange={(e) =>
                      setTimedTexts((p) => p.map((x) => (x.id === selectedText.id ? { ...x, text: e.target.value } : x)))
                    }
                    className="w-full px-2.5 py-1.5 rounded bg-black/40 border border-white/[0.12] text-zinc-100 text-xs"
                  />
                </div>
                <LabeledSlider
                  label="Font Size"
                  value={selectedText.font_size}
                  min={14}
                  max={72}
                  step={2}
                  formatValue={(v) => `${v}px`}
                  onChange={(v) =>
                    setTimedTexts((p) => p.map((x) => (x.id === selectedText.id ? { ...x, font_size: v } : x)))
                  }
                />
                <div className="text-[10px] font-mono text-zinc-400">
                  {formatTimecode(selectedText.start)} → {formatTimecode(selectedText.end)}
                </div>
                <button
                  type="button"
                  onClick={handleDeleteSelected}
                  className="w-full py-1.5 rounded bg-red-500/15 hover:bg-red-500/25 border border-red-500/30 text-red-300 text-[11px] font-medium"
                >
                  Delete Text
                </button>
              </div>
            )}

            {selectedBlur && (
              <div className="space-y-3">
                <LabeledSlider
                  label="Blur Strength"
                  value={selectedBlur.strength}
                  min={6}
                  max={32}
                  step={2}
                  formatValue={(v) => `${v}px`}
                  onChange={(v) =>
                    setBlurRegions((p) => p.map((x) => (x.id === selectedBlur.id ? { ...x, strength: v } : x)))
                  }
                />
                <LabeledSlider
                  label="Width"
                  value={selectedBlur.w_pct}
                  min={0.08}
                  max={0.9}
                  step={0.02}
                  formatValue={(v) => `${Math.round(v * 100)}%`}
                  onChange={(v) =>
                    setBlurRegions((p) => p.map((x) => (x.id === selectedBlur.id ? { ...x, w_pct: v } : x)))
                  }
                />
                <LabeledSlider
                  label="Height"
                  value={selectedBlur.h_pct}
                  min={0.06}
                  max={0.9}
                  step={0.02}
                  formatValue={(v) => `${Math.round(v * 100)}%`}
                  onChange={(v) =>
                    setBlurRegions((p) => p.map((x) => (x.id === selectedBlur.id ? { ...x, h_pct: v } : x)))
                  }
                />
                <div className="text-[10px] font-mono text-zinc-400">
                  {formatTimecode(selectedBlur.start)} → {formatTimecode(selectedBlur.end)}
                </div>
                <button
                  type="button"
                  onClick={handleDeleteSelected}
                  className="w-full py-1.5 rounded bg-red-500/15 hover:bg-red-500/25 border border-red-500/30 text-red-300 text-[11px] font-medium"
                >
                  Delete Blur
                </button>
              </div>
            )}

            {selectedZoom && (
              <div className="space-y-3">
                <LabeledSlider
                  label="Zoom Scale"
                  value={selectedZoom.scale}
                  min={1.1}
                  max={2.5}
                  step={0.1}
                  formatValue={(v) => `${v.toFixed(1)}×`}
                  onChange={(v) =>
                    setZoomKeyframes((p) => p.map((x) => (x.id === selectedZoom.id ? { ...x, scale: v } : x)))
                  }
                />
                <div className="text-[10px] font-mono text-zinc-400">
                  {formatTimecode(selectedZoom.start)} → {formatTimecode(selectedZoom.end)}
                </div>
                <button
                  type="button"
                  onClick={handleDeleteSelected}
                  className="w-full py-1.5 rounded bg-red-500/15 hover:bg-red-500/25 border border-red-500/30 text-red-300 text-[11px] font-medium"
                >
                  Delete Zoom
                </button>
              </div>
            )}

            {selectedAudio && selection?.kind === "audio" && (
              <div className="space-y-3">
                <div className="flex items-center justify-between">
                  <span className="text-zinc-300 font-medium">Mute Track</span>
                  <ToggleSwitch
                    checked={selectedAudio.muted}
                    onChange={(v) =>
                      setAudioTracks((p) => p.map((t, i) => (i === selection.idx ? { ...t, muted: v } : t)))
                    }
                  />
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-zinc-300 font-medium">Linked to Video</span>
                  <ToggleSwitch
                    checked={selectedAudio.linked}
                    onChange={(v) =>
                      setAudioTracks((p) => p.map((t, i) => (i === selection.idx ? { ...t, linked: v } : t)))
                    }
                  />
                </div>
                <LabeledSlider
                  label="Volume"
                  value={selectedAudio.volume}
                  min={0}
                  max={2}
                  step={0.05}
                  formatValue={(v) => `${Math.round(v * 100)}%`}
                  onChange={(v) =>
                    setAudioTracks((p) => p.map((t, i) => (i === selection.idx ? { ...t, volume: v } : t)))
                  }
                />
                <div className="space-y-2 pt-2 border-t border-white/[0.07]">
                  <div className="flex items-center justify-between">
                    <span className="text-zinc-300">Noise Removal</span>
                    <ToggleSwitch
                      checked={selectedAudio.noise_remove}
                      onChange={(v) =>
                        setAudioTracks((p) => p.map((t, i) => (i === selection.idx ? { ...t, noise_remove: v } : t)))
                      }
                    />
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="text-zinc-300">Auto Loudness</span>
                    <ToggleSwitch
                      checked={selectedAudio.normalize}
                      onChange={(v) =>
                        setAudioTracks((p) => p.map((t, i) => (i === selection.idx ? { ...t, normalize: v } : t)))
                      }
                    />
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="text-zinc-300">Remove Silence</span>
                    <ToggleSwitch
                      checked={selectedAudio.remove_silence}
                      onChange={(v) =>
                        setAudioTracks((p) => p.map((t, i) => (i === selection.idx ? { ...t, remove_silence: v } : t)))
                      }
                    />
                  </div>
                </div>
                <div className="space-y-1 pt-2 border-t border-white/[0.07]">
                  <label className="text-[11px] text-zinc-300 font-medium block">Voice Changer / Audio FX</label>
                  <select
                    value={selectedAudio.voice_fx || "none"}
                    onChange={(e) =>
                      setAudioTracks((p) =>
                        p.map((t, i) => (i === selection.idx ? { ...t, voice_fx: e.target.value } : t))
                      )
                    }
                    className="w-full px-2.5 py-1.5 rounded bg-black/40 border border-white/[0.12] text-[11px] text-zinc-100"
                  >
                    <option value="none">Normal (Original)</option>
                    <option value="deep">Deep Voice</option>
                    <option value="chipmunk">Chipmunk / High Pitch</option>
                    <option value="echo">Echo / Reverb</option>
                    <option value="bass">Bass Boost</option>
                  </select>
                </div>

                <div className="space-y-2 pt-2 border-t border-white/[0.07]">
                  <div className="text-[11px] font-semibold text-zinc-300">3-Band EQ & Limiter</div>
                  <LabeledSlider
                    label="Low (120Hz)"
                    value={selectedAudio.eq_low_db || 0}
                    min={-12}
                    max={12}
                    step={0.5}
                    formatValue={(v) => `${v >= 0 ? "+" : ""}${v.toFixed(1)}dB`}
                    onChange={(v) =>
                      setAudioTracks((p) => p.map((t, i) => (i === selection.idx ? { ...t, eq_low_db: v } : t)))
                    }
                  />
                  <LabeledSlider
                    label="Mid (1kHz)"
                    value={selectedAudio.eq_mid_db || 0}
                    min={-12}
                    max={12}
                    step={0.5}
                    formatValue={(v) => `${v >= 0 ? "+" : ""}${v.toFixed(1)}dB`}
                    onChange={(v) =>
                      setAudioTracks((p) => p.map((t, i) => (i === selection.idx ? { ...t, eq_mid_db: v } : t)))
                    }
                  />
                  <LabeledSlider
                    label="High (8kHz)"
                    value={selectedAudio.eq_high_db || 0}
                    min={-12}
                    max={12}
                    step={0.5}
                    formatValue={(v) => `${v >= 0 ? "+" : ""}${v.toFixed(1)}dB`}
                    onChange={(v) =>
                      setAudioTracks((p) => p.map((t, i) => (i === selection.idx ? { ...t, eq_high_db: v } : t)))
                    }
                  />
                  <div className="flex items-center justify-between pt-0.5">
                    <span className="text-[11px] text-zinc-300">Audio Limiter</span>
                    <ToggleSwitch
                      checked={Boolean(selectedAudio.limiter_enabled)}
                      onChange={(v) =>
                        setAudioTracks((p) => p.map((t, i) => (i === selection.idx ? { ...t, limiter_enabled: v } : t)))
                      }
                    />
                  </div>
                </div>

                <LabeledSlider
                  label="Fade In"
                  value={selectedAudio.fade_in}
                  min={0}
                  max={5}
                  step={0.1}
                  formatValue={(v) => `${v.toFixed(1)}s`}
                  onChange={(v) =>
                    setAudioTracks((p) => p.map((t, i) => (i === selection.idx ? { ...t, fade_in: v } : t)))
                  }
                />
                <LabeledSlider
                  label="Fade Out"
                  value={selectedAudio.fade_out}
                  min={0}
                  max={5}
                  step={0.1}
                  formatValue={(v) => `${v.toFixed(1)}s`}
                  onChange={(v) =>
                    setAudioTracks((p) => p.map((t, i) => (i === selection.idx ? { ...t, fade_out: v } : t)))
                  }
                />
                <div className="flex gap-1.5 pt-2 border-t border-white/[0.07]">
                  <button
                    type="button"
                    disabled={extractingTrack !== null}
                    onClick={() => handleExtractTrack(selectedAudio.stream_index, "mp3")}
                    className="flex-1 py-1.5 rounded bg-white/[0.06] hover:bg-white/[0.12] text-[10px] text-zinc-200"
                  >
                    MP3
                  </button>
                  <button
                    type="button"
                    disabled={extractingTrack !== null}
                    onClick={() => handleExtractTrack(selectedAudio.stream_index, "wav")}
                    className="flex-1 py-1.5 rounded bg-white/[0.06] hover:bg-white/[0.12] text-[10px] text-zinc-200"
                  >
                    WAV
                  </button>
                </div>
                {audioTracks.length > 1 && (
                  <div className="flex items-center justify-between pt-2 border-t border-white/[0.07]">
                    <span className="text-[11px] text-zinc-400">Keep Separate Tracks</span>
                    <ToggleSwitch checked={keepSeparateTracks} onChange={setKeepSeparateTracks} />
                  </div>
                )}
              </div>
            )}

            {(!selection || selection.kind === "clip") && (
              <div className="space-y-3">
                {selectedClip && (
                  <div className="p-2.5 rounded-lg bg-white/[0.03] border border-white/[0.08] space-y-2">
                    <div className="flex justify-between text-[10px] font-mono text-zinc-400">
                      <span>Clip</span>
                      <span>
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
                        setClips((prev) => prev.map((c) => (c.id === selectedClip.id ? { ...c, speed: val } : c)))
                      }
                    />
                    <LabeledSlider
                      label="Freeze End"
                      value={selectedClip.freeze_duration || 0}
                      min={0}
                      max={5}
                      step={0.5}
                      formatValue={(v) => `+${v.toFixed(1)}s`}
                      onChange={(val) =>
                        setClips((prev) =>
                          prev.map((c) => (c.id === selectedClip.id ? { ...c, freeze_duration: val } : c))
                        )
                      }
                    />
                    <div className="flex items-center justify-between">
                      <span className="text-[11px] text-zinc-300">Reverse</span>
                      <ToggleSwitch
                        checked={Boolean(selectedClip.reverse)}
                        onChange={(v) =>
                          setClips((prev) => prev.map((c) => (c.id === selectedClip.id ? { ...c, reverse: v } : c)))
                        }
                      />
                    </div>
                    {clips.length > 1 && (
                      <div className="flex gap-1 pt-1">
                        <button
                          type="button"
                          onClick={() => {
                            const idx = clips.findIndex((c) => c.id === selectedClip.id);
                            if (idx <= 0) return;
                            const next = [...clips];
                            [next[idx - 1], next[idx]] = [next[idx], next[idx - 1]];
                            pushClips(next);
                          }}
                          className="flex-1 py-1 rounded bg-white/[0.06] hover:bg-white/[0.12] text-[10px] flex items-center justify-center gap-0.5"
                        >
                          <ArrowLeftRight className="w-2.5 h-2.5" /> Move L
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            const idx = clips.findIndex((c) => c.id === selectedClip.id);
                            if (idx < 0 || idx >= clips.length - 1) return;
                            const next = [...clips];
                            [next[idx], next[idx + 1]] = [next[idx + 1], next[idx]];
                            pushClips(next);
                          }}
                          className="flex-1 py-1 rounded bg-white/[0.06] hover:bg-white/[0.12] text-[10px] flex items-center justify-center gap-0.5"
                        >
                          Move R <ArrowLeftRight className="w-2.5 h-2.5" />
                        </button>
                      </div>
                    )}
                  </div>
                )}

                <LabeledSlider
                  label="Global Speed"
                  value={globalSpeed}
                  min={0.5}
                  max={2}
                  step={0.05}
                  formatValue={(v) => `${v.toFixed(2)}×`}
                  onChange={setGlobalSpeed}
                />

                <div className="grid grid-cols-3 gap-1">
                  <button
                    type="button"
                    onClick={() => setRotation((r) => (r + 90) % 360)}
                    className="py-1.5 rounded bg-white/[0.05] hover:bg-white/[0.1] border border-white/[0.08] text-[10px] flex items-center justify-center gap-1"
                  >
                    <RotateCw className="w-3 h-3" /> {rotation}°
                  </button>
                  <button
                    type="button"
                    onClick={() => setFlipH((v) => !v)}
                    className={`py-1.5 rounded border text-[10px] flex items-center justify-center gap-1 ${
                      flipH ? "bg-[#00c4cc] text-zinc-950 border-[#00c4cc] font-bold" : "bg-white/[0.05] border-white/[0.08]"
                    }`}
                  >
                    <FlipHorizontal className="w-3 h-3" /> H
                  </button>
                  <button
                    type="button"
                    onClick={() => setFlipV((v) => !v)}
                    className={`py-1.5 rounded border text-[10px] flex items-center justify-center gap-1 ${
                      flipV ? "bg-[#00c4cc] text-zinc-950 border-[#00c4cc] font-bold" : "bg-white/[0.05] border-white/[0.08]"
                    }`}
                  >
                    <FlipVertical className="w-3 h-3" /> V
                  </button>
                </div>

                <div className="space-y-2.5 pt-2 border-t border-white/[0.07]">
                  <div className="flex justify-between items-center text-[11px] font-medium text-zinc-300">
                    <span>Color Adjust</span>
                    <button
                      type="button"
                      onClick={() => {
                        setBrightness(0);
                        setContrast(1);
                        setSaturation(1);
                        setGamma(1);
                        setTemperature(0);
                        setTint(0);
                        setHueDeg(0);
                        setShadowsWarm(0);
                        setHighlightsWarm(0);
                        setLutCubePath("");
                      }}
                      className="text-[10px] text-zinc-500 hover:text-zinc-200 flex items-center gap-0.5"
                    >
                      <RotateCcw className="w-2.5 h-2.5" /> Reset
                    </button>
                  </div>
                  <LabeledSlider label="Brightness" value={brightness} min={-0.4} max={0.4} step={0.02} formatValue={(v) => `${Math.round(v * 100)}%`} onChange={setBrightness} />
                  <LabeledSlider label="Contrast" value={contrast} min={0.5} max={1.8} step={0.05} formatValue={(v) => `${Math.round(v * 100)}%`} onChange={setContrast} />
                  <LabeledSlider label="Saturation" value={saturation} min={0} max={2.2} step={0.05} formatValue={(v) => `${Math.round(v * 100)}%`} onChange={setSaturation} />
                  <LabeledSlider label="Gamma (Lumetri)" value={gamma} min={0.5} max={2.0} step={0.05} formatValue={(v) => v.toFixed(2)} onChange={setGamma} />
                  <LabeledSlider label="Temperature" value={temperature} min={-1} max={1} step={0.05} formatValue={(v) => (v > 0 ? `Warm +${Math.round(v * 100)}` : v < 0 ? `Cool ${Math.round(v * 100)}` : "Neutral")} onChange={setTemperature} />
                  <LabeledSlider label="Tint (Green/Mag)" value={tint} min={-1} max={1} step={0.05} formatValue={(v) => (v > 0 ? `Mag +${Math.round(v * 100)}` : v < 0 ? `Grn ${Math.round(v * 100)}` : "0")} onChange={setTint} />
                  <LabeledSlider label="Hue Rotate" value={hueDeg} min={-180} max={180} step={2} formatValue={(v) => `${v}°`} onChange={setHueDeg} />
                  <LabeledSlider label="Shadows Balance" value={shadowsWarm} min={-1} max={1} step={0.05} formatValue={(v) => (v > 0 ? `Warm +${Math.round(v * 100)}` : v < 0 ? `Teal ${Math.round(v * 100)}` : "0")} onChange={setShadowsWarm} />
                  <LabeledSlider label="Highlights Balance" value={highlightsWarm} min={-1} max={1} step={0.05} formatValue={(v) => (v > 0 ? `Gold +${Math.round(v * 100)}` : v < 0 ? `Cool ${Math.round(v * 100)}` : "0")} onChange={setHighlightsWarm} />
                  <div className="pt-2 border-t border-white/[0.06] space-y-1">
                    <div className="text-[10px] font-semibold text-zinc-300">3D LUT (`.cube` file)</div>
                    <button
                      type="button"
                      onClick={async () => {
                        try {
                          const p = await api.pickMediaFile("lut");
                          if (p) setLutCubePath(p);
                        } catch (err) {
                          onNotice("error", String(err));
                        }
                      }}
                      className="w-full py-1.5 rounded bg-white/[0.06] hover:bg-white/[0.12] border border-white/[0.1] text-[10px] text-zinc-200 flex items-center justify-center gap-1"
                    >
                      <FolderOpen className="w-3 h-3" /> Import `.cube` LUT
                    </button>
                    {lutCubePath && (
                      <div className="flex items-center justify-between text-[9px] text-amber-300">
                        <span className="truncate">{lutCubePath.split(/[\\/]/).pop()}</span>
                        <button type="button" onClick={() => setLutCubePath("")} className="text-zinc-500 hover:text-red-400">Clear</button>
                      </div>
                    )}
                  </div>
                </div>
              </div>
            )}
          </div>
        </aside>
      </div>

      {/* CAPCUT-STYLE MULTI-TRACK TIMELINE */}
      <section className="h-[250px] border-t border-white/[0.1] bg-[#0e0f14] flex flex-col shrink-0">
        {/* Timeline Toolbar */}
        <div className="h-9 px-3 border-b border-white/[0.07] bg-[#15161c] flex items-center justify-between shrink-0 text-xs">
          <div className="flex items-center gap-1">
            <button type="button" onClick={handleUndo} disabled={history.length === 0} className="p-1.5 rounded hover:bg-white/10 disabled:opacity-30 text-zinc-200" title="Undo (Ctrl+Z)">
              <Undo2 className="w-3.5 h-3.5" />
            </button>
            <button type="button" onClick={handleRedo} disabled={future.length === 0} className="p-1.5 rounded hover:bg-white/10 disabled:opacity-30 text-zinc-200" title="Redo (Ctrl+Y)">
              <Redo2 className="w-3.5 h-3.5" />
            </button>
            <div className="h-4 w-px bg-white/10 mx-1" />
            <button
              type="button"
              onClick={handleSplit}
              className="flex items-center gap-1 px-2.5 py-1 rounded bg-[#00c4cc]/15 hover:bg-[#00c4cc]/25 border border-[#00c4cc]/40 text-[#3ce3ea] font-semibold"
              title="Split clip at playhead (S)"
            >
              <Scissors className="w-3.5 h-3.5" /> Split (S)
            </button>
            <button
              type="button"
              onClick={handleDeleteSelected}
              className="flex items-center gap-1 px-2 py-1 rounded hover:bg-red-500/20 text-zinc-300 hover:text-red-300"
              title="Delete / Restore selected item (Del)"
            >
              <Trash2 className="w-3.5 h-3.5" /> Delete
            </button>
            <button
              type="button"
              onClick={() => {
                if (!selectedClip) return;
                const idx = clips.findIndex((c) => c.id === selectedClip.id);
                if (idx === -1) return;
                const dup: VideoClip = { ...selectedClip, id: makeId("c"), deleted: false };
                const next = [...clips.slice(0, idx + 1), dup, ...clips.slice(idx + 1)];
                pushClips(next);
                setSelection({ kind: "clip", id: dup.id });
                onNotice("info", "Duplicated selected clip.");
              }}
              className="flex items-center gap-1 px-2 py-1 rounded hover:bg-white/10 text-zinc-300"
              title="Duplicate selected clip"
            >
              <Plus className="w-3.5 h-3.5 text-emerald-400" /> Dup
            </button>
            <button
              type="button"
              onClick={() => {
                if (!selectedClip) return;
                setClips((p) => p.map((c) => (c.id === selectedClip.id ? { ...c, freeze_duration: Math.min(5, (c.freeze_duration || 0) + 1) } : c)));
              }}
              className="flex items-center gap-1 px-2 py-1 rounded hover:bg-white/10 text-zinc-300"
              title="Freeze end frame (+1s)"
            >
              <Snowflake className="w-3.5 h-3.5 text-sky-400" /> Freeze
            </button>
            {deletedCount > 0 && (
              <button
                type="button"
                onClick={() => pushClips(clips.map((c) => ({ ...c, deleted: false })))}
                className="px-2 py-1 rounded bg-amber-500/15 border border-amber-500/35 text-amber-300 text-[11px]"
              >
                Restore ({deletedCount})
              </button>
            )}
            <div className="h-4 w-px bg-white/10 mx-1" />
            <button
              type="button"
              onClick={toggleAllLinked}
              className={`flex items-center gap-1 px-2 py-1 rounded border text-[11px] font-medium ${
                allLinked
                  ? "bg-white/[0.04] border-white/10 text-zinc-300 hover:bg-white/10"
                  : "bg-amber-500/20 border-amber-500/40 text-amber-300"
              }`}
              title="Link / Unlink Audio tracks"
            >
              {allLinked ? <Link2 className="w-3.5 h-3.5" /> : <Unlink2 className="w-3.5 h-3.5" />}
              <span>{allLinked ? "Linked" : "Unlinked"}</span>
            </button>
          </div>

          <div className="flex items-center gap-1.5 text-zinc-400">
            <button type="button" onClick={() => setZoom((z) => Math.max(1, Number((z - 0.5).toFixed(1))))} className="p-1 rounded hover:bg-white/10 hover:text-white">
              <ZoomOut className="w-3.5 h-3.5" />
            </button>
            <span className="font-mono text-[10px] w-8 text-center">{zoom.toFixed(1)}×</span>
            <button type="button" onClick={() => setZoom((z) => Math.min(5, Number((z + 0.5).toFixed(1))))} className="p-1 rounded hover:bg-white/10 hover:text-white">
              <ZoomIn className="w-3.5 h-3.5" />
            </button>
            <button type="button" onClick={() => setZoom(1)} className="px-1.5 py-0.5 rounded hover:bg-white/10 text-[10px] text-zinc-300">
              Fit
            </button>
          </div>
        </div>

        {/* Track Headers + Scrollable Lanes */}
        <div className="flex-1 min-h-0 flex overflow-hidden">
          {/* Headers */}
          <div className="w-36 border-r border-white/[0.08] bg-[#121318] flex flex-col shrink-0">
            <div className="h-5 border-b border-white/[0.06]" />
            <div className="h-7 px-2 border-b border-white/[0.05] flex items-center gap-1.5 text-[10px] text-purple-300 font-medium">
              <Type className="w-3 h-3" /> Text ({timedTexts.length})
            </div>
            <div className="h-7 px-2 border-b border-white/[0.05] flex items-center gap-1.5 text-[10px] text-sky-300 font-medium">
              <Sparkles className="w-3 h-3" /> FX ({blurRegions.length + zoomKeyframes.length})
            </div>
            <div className="h-12 px-2 border-b border-white/[0.06] flex items-center gap-1.5 text-[11px] text-zinc-100 font-semibold">
              <Film className="w-3.5 h-3.5 text-[#00c4cc]" /> V1 Video
            </div>
            {audioTracks.map((t, i) => (
              <div
                key={t.stream_index}
                onClick={() => setSelection({ kind: "audio", idx: i })}
                className={`h-9 px-2 border-b border-white/[0.05] flex items-center justify-between gap-1 cursor-pointer ${
                  selection?.kind === "audio" && selection.idx === i ? "bg-white/[0.07]" : "hover:bg-white/[0.03]"
                }`}
              >
                <span className="text-[10px] text-emerald-300 truncate">{t.title}</span>
                <div className="flex items-center shrink-0">
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      setAudioTracks((p) => p.map((x, idx) => (idx === i ? { ...x, linked: !x.linked } : x)));
                    }}
                    className={`p-0.5 rounded ${t.linked ? "text-zinc-500 hover:text-white" : "text-amber-400"}`}
                  >
                    {t.linked ? <Link2 className="w-3 h-3" /> : <Unlink2 className="w-3 h-3" />}
                  </button>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      setAudioTracks((p) => p.map((x, idx) => (idx === i ? { ...x, muted: !x.muted } : x)));
                    }}
                    className={`p-0.5 rounded ${t.muted ? "text-red-400" : "text-zinc-400 hover:text-white"}`}
                  >
                    {t.muted ? <VolumeX className="w-3 h-3" /> : <Volume2 className="w-3 h-3" />}
                  </button>
                </div>
              </div>
            ))}
            {extraAudioPath && (
              <div className="h-8 px-2 border-b border-white/[0.05] flex items-center gap-1.5 text-[10px] text-violet-300">
                <Music className="w-3 h-3 shrink-0" />
                <span className="truncate">Music</span>
              </div>
            )}
          </div>

          {/* Scrollable Timeline Lanes */}
          <div
            className="flex-1 overflow-x-auto overflow-y-hidden relative bg-[#0c0d11]"
            onWheel={(e) => {
              if (e.ctrlKey || e.metaKey) {
                e.preventDefault();
                setZoom((z) =>
                  Math.max(1, Math.min(5, Number((z + (e.deltaY < 0 ? 0.5 : -0.5)).toFixed(1))))
                );
              }
            }}
          >
            <div
              ref={timelineLaneRef}
              style={{ width: `${zoom * 100}%`, minWidth: "100%" }}
              className="relative h-full"
              onMouseDown={(e) => {
                setScrubbing(true);
                updatePlayheadFromClientX(e.clientX);
              }}
            >
              {/* Ruler + In/Out Work Area Marker */}
              <div className="h-5 border-b border-white/[0.08] bg-[#16171d] relative cursor-ew-resize">
                {markIn !== null && markOut !== null && markOut > markIn && (
                  <div
                    style={{
                      left: `${(markIn / duration) * 100}%`,
                      width: `${((markOut - markIn) / duration) * 100}%`,
                    }}
                    className="absolute inset-y-0 bg-[#00c4cc]/25 border-x-2 border-[#00c4cc] pointer-events-none"
                  />
                )}
                {Array.from({ length: tickCount + 1 }).map((_, i) => {
                  const pct = (i / tickCount) * 100;
                  return (
                    <div key={i} style={{ left: `${pct}%` }} className="absolute top-0 bottom-0 pointer-events-none">
                      <span className="text-[9px] font-mono text-zinc-500 pl-1 whitespace-nowrap">
                        {formatTimecode((i / tickCount) * duration)}
                      </span>
                      <div className="w-px h-1.5 bg-white/20 absolute bottom-0 left-0" />
                    </div>
                  );
                })}
              </div>

              {/* T: Text Track */}
              <div className="h-7 border-b border-white/[0.05] relative bg-[#110f17]">
                {timedTexts.map((t) => {
                  const isSel = selection?.kind === "text" && selection.id === t.id;
                  return (
                    <div
                      key={t.id}
                      onMouseDown={(e) => {
                        e.stopPropagation();
                        setSelection({ kind: "text", id: t.id });
                        setTlDrag({ kind: "text-move", id: t.id, startX: e.clientX, origStart: t.start, origEnd: t.end });
                      }}
                      style={{ left: `${(t.start / duration) * 100}%`, width: `${Math.max(1.5, ((t.end - t.start) / duration) * 100)}%` }}
                      className={`absolute top-1 bottom-1 rounded px-2 flex items-center cursor-move text-[9px] font-medium text-white truncate border ${
                        isSel ? "bg-purple-600/90 border-white" : "bg-purple-600/60 border-purple-400/50"
                      }`}
                    >
                      <div
                        onMouseDown={(e) => {
                          e.stopPropagation();
                          setTlDrag({ kind: "text-start", id: t.id, startX: e.clientX, origStart: t.start, origEnd: t.end });
                        }}
                        className="absolute left-0 top-0 bottom-0 w-1.5 cursor-ew-resize bg-white/30 rounded-l"
                      />
                      <span className="truncate mx-1">{t.text}</span>
                      <div
                        onMouseDown={(e) => {
                          e.stopPropagation();
                          setTlDrag({ kind: "text-end", id: t.id, startX: e.clientX, origStart: t.start, origEnd: t.end });
                        }}
                        className="absolute right-0 top-0 bottom-0 w-1.5 cursor-ew-resize bg-white/30 rounded-r"
                      />
                    </div>
                  );
                })}
              </div>

              {/* FX: Blur + Zoom Track */}
              <div className="h-7 border-b border-white/[0.05] relative bg-[#0e1318]">
                {blurRegions.map((b) => {
                  const isSel = selection?.kind === "blur" && selection.id === b.id;
                  return (
                    <div
                      key={b.id}
                      onMouseDown={(e) => {
                        e.stopPropagation();
                        setSelection({ kind: "blur", id: b.id });
                        setTlDrag({ kind: "blur-move", id: b.id, startX: e.clientX, origStart: b.start, origEnd: b.end });
                      }}
                      style={{ left: `${(b.start / duration) * 100}%`, width: `${Math.max(1.5, ((b.end - b.start) / duration) * 100)}%` }}
                      className={`absolute top-1 bottom-1 rounded px-1.5 flex items-center cursor-move text-[9px] font-bold text-zinc-950 truncate border ${
                        isSel ? "bg-sky-400 border-white" : "bg-sky-500/70 border-sky-300/60"
                      }`}
                    >
                      <div onMouseDown={(e) => { e.stopPropagation(); setTlDrag({ kind: "blur-start", id: b.id, startX: e.clientX, origStart: b.start, origEnd: b.end }); }} className="absolute left-0 top-0 bottom-0 w-1.5 cursor-ew-resize bg-black/25 rounded-l" />
                      <span className="truncate mx-1">BLUR</span>
                      <div onMouseDown={(e) => { e.stopPropagation(); setTlDrag({ kind: "blur-end", id: b.id, startX: e.clientX, origStart: b.start, origEnd: b.end }); }} className="absolute right-0 top-0 bottom-0 w-1.5 cursor-ew-resize bg-black/25 rounded-r" />
                    </div>
                  );
                })}
                {zoomKeyframes.map((z) => {
                  const isSel = selection?.kind === "zoom" && selection.id === z.id;
                  return (
                    <div
                      key={z.id}
                      onMouseDown={(e) => {
                        e.stopPropagation();
                        setSelection({ kind: "zoom", id: z.id });
                        setTlDrag({ kind: "zoom-move", id: z.id, startX: e.clientX, origStart: z.start, origEnd: z.end });
                      }}
                      style={{ left: `${(z.start / duration) * 100}%`, width: `${Math.max(1.5, ((z.end - z.start) / duration) * 100)}%` }}
                      className={`absolute top-1 bottom-1 rounded px-1.5 flex items-center cursor-move text-[9px] font-bold text-zinc-950 truncate border ${
                        isSel ? "bg-amber-400 border-white" : "bg-amber-500/75 border-amber-300/60"
                      }`}
                    >
                      <div onMouseDown={(e) => { e.stopPropagation(); setTlDrag({ kind: "zoom-start", id: z.id, startX: e.clientX, origStart: z.start, origEnd: z.end }); }} className="absolute left-0 top-0 bottom-0 w-1.5 cursor-ew-resize bg-black/25 rounded-l" />
                      <span className="truncate mx-1">{z.scale.toFixed(1)}×</span>
                      <div onMouseDown={(e) => { e.stopPropagation(); setTlDrag({ kind: "zoom-end", id: z.id, startX: e.clientX, origStart: z.start, origEnd: z.end }); }} className="absolute right-0 top-0 bottom-0 w-1.5 cursor-ew-resize bg-black/25 rounded-r" />
                    </div>
                  );
                })}
              </div>

              {/* V1: Video Track with Sequential Sliced Filmstrip + Edge Trim Handles */}
              <div className="h-12 border-b border-white/[0.06] relative bg-[#0c0d11]">
                {(() => {
                  const totalClipSpan = Math.max(
                    duration,
                    clips.reduce((acc, c) => acc + Math.max(0.1, c.end - c.start), 0)
                  );
                  let cursor = 0;
                  return clips.map((clip) => {
                    const segDur = Math.max(0.1, clip.end - clip.start);
                    const segStart = cursor;
                    cursor += segDur;
                    const isSel = selection?.kind === "clip" && selection.id === clip.id;
                    const leftPct = (segStart / totalClipSpan) * 100;
                    const widthPct = Math.max(0.8, (segDur / totalClipSpan) * 100);
                    const sliceRatio = Math.max(0.01, segDur / Math.max(0.1, duration));
                    return (
                      <div
                        key={clip.id}
                        onMouseDown={(e) => {
                          e.stopPropagation();
                          setCtxMenu(null);
                          setSelection({ kind: "clip", id: clip.id });
                          const rect = e.currentTarget.getBoundingClientRect();
                          const localRatio = Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width)));
                          seekTo(clip.start + localRatio * segDur);
                        }}
                        onContextMenu={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          setSelection({ kind: "clip", id: clip.id });
                          setCtxMenu({ x: e.clientX, y: e.clientY, clipId: clip.id });
                        }}
                        style={{ left: `${leftPct}%`, width: `${widthPct}%` }}
                        className={`absolute top-0.5 bottom-0.5 rounded overflow-hidden border transition ${
                          clip.deleted
                            ? "border-red-500/50 bg-red-950/40 opacity-45"
                            : isSel
                            ? "border-[#00c4cc] ring-1 ring-[#00c4cc] bg-zinc-800"
                            : "border-white/20 bg-zinc-800 hover:border-white/40"
                        }`}
                      >
                        {!clip.deleted && info && info.filmstrip.length > 0 && (
                          <div
                            className="absolute inset-y-0 flex pointer-events-none opacity-80"
                            style={{
                              width: `${100 / sliceRatio}%`,
                              left: `${-(clip.start / segDur) * 100}%`,
                            }}
                          >
                            {info.filmstrip.map((src, fIdx) => (
                              <img key={fIdx} src={src} alt="" decoding="async" className="h-full flex-1 object-cover min-w-0" draggable={false} />
                            ))}
                          </div>
                        )}
                        {!clip.deleted && (
                          <>
                            <div
                              onMouseDown={(e) => {
                                e.stopPropagation();
                                setSelection({ kind: "clip", id: clip.id });
                                setTlDrag({ kind: "clip-start", id: clip.id, startX: e.clientX, origStart: clip.start, origEnd: clip.end });
                              }}
                              className="absolute left-0 top-0 bottom-0 w-2 bg-[#00c4cc]/80 hover:bg-[#00c4cc] cursor-ew-resize z-20"
                            />
                            <div
                              onMouseDown={(e) => {
                                e.stopPropagation();
                                setSelection({ kind: "clip", id: clip.id });
                                setTlDrag({ kind: "clip-end", id: clip.id, startX: e.clientX, origStart: clip.start, origEnd: clip.end });
                              }}
                              className="absolute right-0 top-0 bottom-0 w-2 bg-[#00c4cc]/80 hover:bg-[#00c4cc] cursor-ew-resize z-20"
                            />
                          </>
                        )}
                        <div className="relative z-10 h-full px-2.5 flex items-end justify-between pb-0.5 bg-gradient-to-t from-black/75 via-transparent to-transparent pointer-events-none">
                          <span className="text-[9px] font-mono text-white">
                            {clip.deleted ? "CUT (Deleted)" : formatTimecode(segDur)}
                          </span>
                          <div className="flex gap-1">
                            {clip.reverse && <span className="text-[8px] px-1 rounded bg-purple-500/70 text-white">REV</span>}
                            {(clip.freeze_duration || 0) > 0 && (
                              <span className="text-[8px] px-1 rounded bg-sky-500/70 text-white">+{clip.freeze_duration}s</span>
                            )}
                            {clip.speed !== 1 && (
                              <span className="text-[8px] px-1 rounded bg-black/70 text-[#3ce3ea]">{clip.speed.toFixed(1)}×</span>
                            )}
                          </div>
                        </div>
                      </div>
                    );
                  });
                })()}
              </div>

              {/* A1 / A2: Real Waveform Audio Tracks */}
              {audioTracks.map((t, i) => {
                const startPct = t.linked ? 0 : (t.trim_start / duration) * 100;
                const endPct = t.linked ? 100 : (t.trim_end / duration) * 100;
                const isSel = selection?.kind === "audio" && selection.idx === i;
                return (
                  <div
                    key={t.stream_index}
                    onMouseDown={(e) => {
                      e.stopPropagation();
                      setSelection({ kind: "audio", idx: i });
                      updatePlayheadFromClientX(e.clientX);
                    }}
                    className="h-9 border-b border-white/[0.05] relative bg-[#0c1312]"
                  >
                    <div
                      style={{ left: `${startPct}%`, width: `${Math.max(1, endPct - startPct)}%` }}
                      className={`absolute top-0.5 bottom-0.5 rounded border overflow-hidden flex items-center px-1 gap-px ${
                        t.muted
                          ? "opacity-25 border-white/10 bg-zinc-900"
                          : isSel
                          ? "border-[#00c4cc] bg-emerald-500/15"
                          : i === 0
                          ? "border-emerald-500/40 bg-emerald-500/10"
                          : "border-sky-500/40 bg-sky-500/10"
                      }`}
                    >
                      {!t.linked && (
                        <>
                          <div
                            onMouseDown={(e) => {
                              e.stopPropagation();
                              setTlDrag({ kind: "audio-start", id: String(i), startX: e.clientX, origStart: t.trim_start, origEnd: t.trim_end });
                            }}
                            className="absolute left-0 top-0 bottom-0 w-2 bg-amber-400 cursor-ew-resize z-20"
                          />
                          <div
                            onMouseDown={(e) => {
                              e.stopPropagation();
                              setTlDrag({ kind: "audio-end", id: String(i), startX: e.clientX, origStart: t.trim_start, origEnd: t.trim_end });
                            }}
                            className="absolute right-0 top-0 bottom-0 w-2 bg-amber-400 cursor-ew-resize z-20"
                          />
                        </>
                      )}
                      {t.waveform.map((peak, bIdx) => (
                        <div
                          key={bIdx}
                          style={{ height: `${Math.max(12, Math.round(peak * 86))}%` }}
                          className={`flex-1 rounded-full ${i === 0 ? "bg-emerald-400/80" : "bg-sky-400/80"}`}
                        />
                      ))}
                    </div>
                  </div>
                );
              })}

              {/* Extra Background Music Track Lane */}
              {extraAudioPath && (
                <div className="h-8 border-b border-white/[0.05] relative bg-[#120e1b]">
                  <div className="absolute inset-x-0 top-1 bottom-1 rounded border border-violet-400/50 bg-violet-500/20 px-2 flex items-center text-[10px] text-violet-200 truncate">
                    ♫ {extraAudioPath.split(/[\\/]/).pop()} ({Math.round(extraAudioVolume * 100)}%)
                  </div>
                </div>
              )}

              {/* Hidden synced background music preview audio */}
              {bgAudioSrc && <audio ref={bgAudioRef} src={bgAudioSrc} loop className="hidden" />}

              {/* Playhead */}
              <div style={{ left: `${playheadPct}%` }} className="pointer-events-none absolute top-0 bottom-0 w-[1.5px] bg-white z-30 will-change-[left]">
                <div className="w-2.5 h-3 -ml-[4.5px] rounded-b bg-white shadow" />
              </div>

              {loading && (
                <div className="pointer-events-none absolute top-1.5 right-2 px-2 py-0.5 rounded-full bg-black/75 border border-white/15 flex items-center gap-1.5 text-[10px] text-zinc-300 z-40">
                  <Loader2 className="w-3 h-3 animate-spin text-[#00c4cc]" />
                  <span>Loading waveforms...</span>
                </div>
              )}
            </div>
          </div>
        </div>
      </section>

      {/* Keyboard Shortcuts Cheat-Sheet */}
      {showShortcuts && (
        <div
          className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4"
          onClick={() => setShowShortcuts(false)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-sm rounded-xl bg-[#16171d] border border-white/15 p-4 shadow-2xl space-y-2 text-xs"
          >
            <div className="flex items-center justify-between font-semibold text-zinc-100 pb-1 border-b border-white/10">
              <span>Studio Editor Shortcuts</span>
              <button type="button" onClick={() => setShowShortcuts(false)} className="text-zinc-400 hover:text-white">✕</button>
            </div>
            {[
              ["Space", "Play / Pause"],
              ["S", "Split clip at playhead"],
              ["Del / Backspace", "Delete / Restore selected"],
              ["← / →", "Step frame (-0.1s / +0.1s)"],
              ["[ / ]", "Jump Prev / Next split cut"],
              ["I / O", "Set Work Area IN / OUT"],
              ["M", "Mute / Unmute all audio"],
              ["F", "Fit timeline zoom (1×)"],
              ["Ctrl + Wheel", "Zoom timeline in / out"],
              ["Ctrl + Z / Y", "Undo / Redo"],
            ].map(([k, d]) => (
              <div key={k} className="flex items-center justify-between py-0.5">
                <span className="text-zinc-300">{d}</span>
                <kbd className="px-1.5 py-0.5 rounded bg-white/10 border border-white/15 font-mono text-[10px] text-[#3ce3ea]">
                  {k}
                </kbd>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Right-Click Clip Context Menu */}
      {ctxMenu && (
        <div
          className="fixed inset-0 z-50"
          onClick={() => setCtxMenu(null)}
          onContextMenu={(e) => {
            e.preventDefault();
            setCtxMenu(null);
          }}
        >
          <div
            style={{ left: Math.min(ctxMenu.x, window.innerWidth - 180), top: Math.min(ctxMenu.y, window.innerHeight - 200) }}
            onClick={(e) => e.stopPropagation()}
            className="fixed w-44 rounded-lg bg-[#1b1c23] border border-white/15 shadow-2xl py-1 text-xs text-zinc-200"
          >
            <button
              type="button"
              onClick={() => { handleSplit(); setCtxMenu(null); }}
              className="w-full px-3 py-1.5 text-left hover:bg-white/10 flex items-center justify-between"
            >
              <span>Split at Playhead</span>
              <span className="text-[10px] text-zinc-500">S</span>
            </button>
            <button
              type="button"
              onClick={() => {
                const idx = clips.findIndex((c) => c.id === ctxMenu.clipId);
                if (idx !== -1) {
                  const dup: VideoClip = { ...clips[idx], id: makeId("c"), deleted: false };
                  pushClips([...clips.slice(0, idx + 1), dup, ...clips.slice(idx + 1)]);
                }
                setCtxMenu(null);
              }}
              className="w-full px-3 py-1.5 text-left hover:bg-white/10"
            >
              Duplicate Clip
            </button>
            <button
              type="button"
              onClick={() => {
                setClips((p) => p.map((c) => (c.id === ctxMenu.clipId ? { ...c, reverse: !c.reverse } : c)));
                setCtxMenu(null);
              }}
              className="w-full px-3 py-1.5 text-left hover:bg-white/10"
            >
              Toggle Reverse
            </button>
            <button
              type="button"
              onClick={() => {
                setClips((p) =>
                  p.map((c) => (c.id === ctxMenu.clipId ? { ...c, freeze_duration: Math.min(5, (c.freeze_duration || 0) + 1) } : c))
                );
                setCtxMenu(null);
              }}
              className="w-full px-3 py-1.5 text-left hover:bg-white/10"
            >
              Freeze End (+1s)
            </button>
            <div className="my-1 border-t border-white/10" />
            <button
              type="button"
              onClick={() => { handleDeleteSelected(); setCtxMenu(null); }}
              className="w-full px-3 py-1.5 text-left hover:bg-red-500/20 text-red-300 flex items-center justify-between"
            >
              <span>Delete / Restore</span>
              <span className="text-[10px] text-red-400/70">Del</span>
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
