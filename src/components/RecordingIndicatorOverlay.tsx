import React, { useEffect, useState } from "react";
import { Pause, Play, Square, GripHorizontal, Mic, Volume2 } from "lucide-react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { api } from "../api";
import { formatDuration, RecordingStatus } from "../types";

export const RecordingIndicatorOverlay: React.FC = () => {
  const [status, setStatus] = useState<RecordingStatus | null>(null);

  useEffect(() => {
    let active = true;
    const poll = async () => {
      try {
        const s = await api.getRecordingStatus();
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

  const handleStop = async () => {
    try {
      await api.stopRecording();
    } catch (e) {
      console.error(e);
    }
  };

  const isPaused = status?.state === "paused";

  return (
    <div className="w-screen h-screen bg-surface-900/95 border border-slate-700/90 rounded-lg px-3 flex items-center justify-between text-xs text-slate-100 select-none overflow-hidden shadow-2xl">
      <div
        onMouseDown={handleDrag}
        className="flex items-center gap-2 cursor-grab active:cursor-grabbing pr-2"
        title="Drag indicator (Excluded from video capture)"
      >
        <GripHorizontal className="w-3.5 h-3.5 text-slate-500" />
        <span
          className={`w-2.5 h-2.5 rounded-full ${
            isPaused ? "bg-amber-400" : "bg-red-500 animate-record-dot"
          }`}
        />
        <span className="font-mono font-bold text-sm tracking-tight">
          {formatDuration(status?.elapsed_seconds || 0)}
        </span>
      </div>

      {/* Live audio activity mini-meters */}
      <div className="flex items-center gap-2 px-2 border-x border-slate-800">
        <div className="flex items-center gap-1" title="System Audio">
          <Volume2 className="w-3 h-3 text-blue-400" />
          <div className="w-8 h-1.5 bg-surface-700 rounded-full overflow-hidden">
            <div
              className="h-full bg-blue-400 transition-all duration-150"
              style={{ width: `${Math.min(100, Math.round((status?.system_level || 0) * 100))}%` }}
            />
          </div>
        </div>
        <div className="flex items-center gap-1" title="Microphone">
          <Mic className="w-3 h-3 text-emerald-400" />
          <div className="w-8 h-1.5 bg-surface-700 rounded-full overflow-hidden">
            <div
              className="h-full bg-emerald-400 transition-all duration-150"
              style={{ width: `${Math.min(100, Math.round((status?.mic_level || 0) * 100))}%` }}
            />
          </div>
        </div>
      </div>

      <div className="flex items-center gap-1.5 pl-1">
        <button
          onClick={handleTogglePause}
          className="p-1.5 rounded bg-surface-800 hover:bg-surface-700 text-slate-200 transition"
          title={isPaused ? "Resume (F10)" : "Pause (F10)"}
        >
          {isPaused ? <Play className="w-3.5 h-3.5 text-emerald-400" /> : <Pause className="w-3.5 h-3.5 text-amber-400" />}
        </button>
        <button
          onClick={handleStop}
          className="flex items-center gap-1 px-2.5 py-1 rounded bg-red-600 hover:bg-red-500 text-white font-semibold transition"
          title="Stop & Finalize Recording (F9)"
        >
          <Square className="w-3 h-3 fill-current" />
          Stop
        </button>
      </div>
    </div>
  );
};
