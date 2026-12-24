import React, { useEffect, useRef, useState } from "react";
import { Pause, Play, Square, GripHorizontal, Mic, MicOff, Volume2 } from "lucide-react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { api } from "../api";
import { formatDuration, RecordingStatus } from "../types";

export const RecordingIndicatorOverlay: React.FC = () => {
  const [status, setStatus] = useState<RecordingStatus | null>(null);
  const lastMicVolume = useRef<number>(1);

  useEffect(() => {
    let active = true;
    const poll = async () => {
      try {
        const s = await api.getRecordingStatus();
        if (s.mic_volume > 0) lastMicVolume.current = s.mic_volume;
        if (active) setStatus(s);
      } catch (e) {
        console.error(e);
      }
    };
    poll();
    const id = setInterval(poll, 200);
    return () => {
      active = false;
      clearInterval(id);
    };
  }, []);

  const micMuted = status?.mic_volume === 0;

  const handleDrag = async () => {
    try {
      await getCurrentWindow().startDragging();
    } catch (_) {}
  };

  const handleTogglePause = async () => {
    if (!status) return;
    try {
      if (status.state === "paused") {
        await api.resumeRecording();
      } else if (status.state === "recording") {
        await api.pauseRecording();
      }
    } catch (e) {
      console.error(e);
    }
  };

  const handleToggleMic = async () => {
    if (!status?.has_mic_audio) return;
    // Leave the PC audio volume alone and restore the mic to the level the user had chosen.
    const micVolume = micMuted ? lastMicVolume.current : 0;
    try {
      await api.updateLiveAudioVolumes(status.system_volume, micVolume);
      setStatus({ ...status, mic_volume: micVolume });
    } catch (_) {}
  };

  const handleStop = async () => {
    try {
      await api.stopRecording();
    } catch (e) {
      console.error(e);
    }
  };

  const isPaused = status?.state === "paused";
  const micActive = Boolean(status?.has_mic_audio && !micMuted);

  return (
    <div className="w-screen h-screen bg-[#131316] border border-[#2c2c34] rounded-xl px-2.5 flex items-center justify-between text-xs text-zinc-100 select-none overflow-hidden shadow-2xl">
      <div
        onMouseDown={handleDrag}
        className="flex items-center gap-2 cursor-grab active:cursor-grabbing pr-2"
        title="Drag bar (excluded from recorded video)"
      >
        <GripHorizontal className="w-3.5 h-3.5 text-zinc-500" />
        <span
          className={`w-2 h-2 rounded-full ${
            isPaused ? "bg-amber-400" : "bg-rose-500 animate-record-dot"
          }`}
        />
        <span className="font-mono font-semibold text-[13px] tracking-tight tabular-nums text-white">
          {formatDuration(status?.elapsed_seconds || 0)}
        </span>
      </div>

      <div className="flex items-center gap-1.5 px-2 border-x border-[#26262e]">
        <div className="flex items-center gap-1" title="PC Audio level">
          <Volume2 className="w-3 h-3 text-sky-400" />
          <div className="w-6 h-1.5 bg-[#23232a] rounded-full overflow-hidden">
            <div
              className="h-full bg-sky-400 transition-all duration-150"
              style={{
                width: `${Math.min(100, Math.round((status?.system_level || 0) * 100))}%`,
              }}
            />
          </div>
        </div>
        <button
          disabled={!status?.has_mic_audio}
          onClick={handleToggleMic}
          className={`p-1 rounded transition disabled:opacity-35 ${
            micActive
              ? "text-emerald-400 hover:bg-[#22222a]"
              : "text-rose-400 hover:bg-rose-950/50"
          }`}
          title={micActive ? "Mute microphone" : "Unmute microphone"}
        >
          {micActive ? <Mic className="w-3.5 h-3.5" /> : <MicOff className="w-3.5 h-3.5" />}
        </button>
      </div>

      <div className="flex items-center gap-1 pl-1">
        <button
          onClick={handleTogglePause}
          className="p-1.5 rounded-lg bg-[#1d1d23] hover:bg-[#272730] text-zinc-200 transition"
          title={isPaused ? "Resume (F10)" : "Pause (F10)"}
        >
          {isPaused ? (
            <Play className="w-3 h-3 text-emerald-400 fill-current" />
          ) : (
            <Pause className="w-3 h-3 text-amber-400" />
          )}
        </button>
        <button
          onClick={handleStop}
          className="flex items-center gap-1 px-2.5 py-1 rounded-lg bg-rose-600 hover:bg-rose-500 text-white font-semibold transition"
          title="Stop & Save (F9)"
        >
          <Square className="w-2.5 h-2.5 fill-current" />
          <span>Stop</span>
        </button>
      </div>
    </div>
  );
};
