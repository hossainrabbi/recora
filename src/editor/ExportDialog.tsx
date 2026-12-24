import React, { useEffect, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { CheckCircle2, FolderOpen, X } from "lucide-react";
import { api } from "../api";
import type { RecordingItem } from "../types";
import { formatDuration } from "../types";
import { bridge, ExportEvent, ExportOptions } from "./bridge";
import { Check, Choice, NumberBox } from "./controls";
import * as M from "./model";

interface Props {
  project: M.Project;
  range: [number, number] | null;
  onClose: () => void;
  onExported: (r: RecordingItem) => void;
}

export const ExportDialog: React.FC<Props> = ({ project, range, onClose, onExported }) => {
  const [name, setName] = useState(project.name.replace(/[<>:"/\\|?*]/g, " ").trim() || "Video");
  const [format, setFormat] = useState<ExportOptions["format"]>("mp4");
  const [codec, setCodec] = useState<ExportOptions["codec"]>("h264");
  const [quality, setQuality] = useState<ExportOptions["quality"]>("high");
  const [bitrate, setBitrate] = useState(0);
  const [height, setHeight] = useState("project");
  const [fps, setFps] = useState("project");
  const [hardware, setHardware] = useState(true);
  const [normalize, setNormalize] = useState(false);
  const [useRange, setUseRange] = useState(!!range);
  const [event, setEvent] = useState<ExportEvent | null>(null);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState("");
  const exported = useRef(onExported);
  exported.current = onExported;

  useEffect(() => {
    const stop = listen<ExportEvent>("editor-export", (e) => {
      setEvent(e.payload);
      if (e.payload.status === "error") setError(e.payload.message);
      if (e.payload.recording) exported.current(e.payload.recording);
    });
    return () => void stop.then((f) => f());
  }, []);

  const sound = format === "mp3" || format === "wav";
  const gif = format === "gif";
  const short = Math.min(project.width, project.height);
  const target = height === "project" ? (gif ? Math.min(480, short) : short) : +height;
  const k = target / short;
  const width = Math.round((project.width * k) / 2) * 2;
  const outHeight = Math.round((project.height * k) / 2) * 2;
  const rate = fps === "project" ? (gif ? Math.min(15, project.fps) : project.fps) : +fps;
  const span = useRange && range ? range : [0, M.projectDuration(project)];
  const running = starting || event?.status === "running";
  useEffect(() => {
    const fn = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !running) onClose();
    };
    window.addEventListener("keydown", fn);
    return () => window.removeEventListener("keydown", fn);
  }, [running, onClose]);

  const start = async () => {
    setError("");
    setEvent(null);
    setStarting(true);
    try {
      await bridge.startExport(
        project,
        {
          width, height: outHeight, fps: rate, format, codec, quality, bitrateKbps: bitrate, hardware,
          audioKbps: 192, normalize, from: span[0], to: span[1],
        },
        name
      );
    } catch (e) {
      setError(String(e));
    } finally {
      setStarting(false);
    }
  };

  const pct = Math.round((event?.fraction ?? 0) * 100);
  const left = event && event.fraction > 0.03 ? (event.elapsed / event.fraction) * (1 - event.fraction) : null;

  return (
    <div role="dialog" aria-label="Export" className="fixed inset-0 z-[80] bg-black/70 flex items-center justify-center p-6">
      <div className="w-full max-w-md panel-elevated rounded-xl shadow-2xl">
        <div className="flex items-center justify-between px-4 py-3 border-b border-[#2a2a31]">
          <h3 className="text-sm font-semibold">Export</h3>
          <button type="button" aria-label="Close" disabled={running} onClick={onClose} className="text-zinc-400 hover:text-white disabled:opacity-30"><X className="w-4 h-4" /></button>
        </div>
        {event?.status === "completed" ? (
          <div className="p-6 text-center space-y-3">
            <CheckCircle2 className="w-10 h-10 text-emerald-400 mx-auto" />
            <p className="text-sm">Export finished in {formatDuration(event.elapsed)}</p>
            <p className="text-[11px] text-zinc-500 break-all">{event.message}</p>
            <div className="flex justify-center gap-2">
              <button type="button" onClick={() => void api.openOutputFolder(event.message.replace(/[\\/][^\\/]*$/, ""))} className="btn-ghost rounded-lg px-3 py-1.5 text-xs flex items-center gap-1.5"><FolderOpen className="w-3.5 h-3.5" /> Open folder</button>
              <button type="button" onClick={onClose} className="btn-primary rounded-lg px-4 py-1.5 text-xs font-semibold">Done</button>
            </div>
          </div>
        ) : (
          <div className="p-4 space-y-3">
            <fieldset disabled={running} className="space-y-2.5 disabled:opacity-50">
              <label className="flex items-center justify-between gap-2 text-[11px] text-zinc-400">
                Name
                <input value={name} onChange={(e) => setName(e.target.value)} className="control-input rounded px-2 py-1 text-xs flex-1 max-w-64" />
              </label>
              <Choice label="Format" value={format} onChange={setFormat} options={[{ value: "mp4", label: "MP4 video" }, { value: "mkv", label: "MKV video" }, { value: "gif", label: "Animated GIF" }, { value: "mp3", label: "MP3 sound only" }, { value: "wav", label: "WAV sound only" }]} />
              {!sound && (
                <>
                  <Choice label="Resolution" value={height} onChange={setHeight} options={[{ value: "project", label: gif ? "GIF default" : `Project (${project.width}×${project.height})` }, ...[2160, 1440, 1080, 720, 480, 360].map((h) => ({ value: String(h), label: `${h}p` }))]} />
                  <Choice label="Frame rate" value={fps} onChange={setFps} options={[{ value: "project", label: gif ? "GIF default" : `Project (${project.fps})` }, ...[10, 15, 24, 25, 30, 50, 60].map((f) => ({ value: String(f), label: `${f} fps` }))]} />
                </>
              )}
              {!sound && !gif && (
                <>
                  <Choice label="Codec" value={codec} onChange={setCodec} options={[{ value: "h264", label: "H.264 (plays everywhere)" }, { value: "h265", label: "H.265 (smaller file)" }]} />
                  <Choice label="Quality" value={quality} onChange={setQuality} options={[{ value: "max", label: "Best" }, { value: "high", label: "High" }, { value: "medium", label: "Medium" }, { value: "small", label: "Small file" }]} />
                  <div className="flex items-center justify-between text-[11px] text-zinc-400">
                    Fixed bitrate (kbps, 0 = automatic)
                    <NumberBox label="Bitrate" value={bitrate} min={0} max={200000} onChange={setBitrate} className="w-20" />
                  </div>
                  <Check label="Use the graphics card for encoding" value={hardware} onChange={setHardware} />
                </>
              )}
              {!gif && <Check label="Even out loudness (-14 LUFS, YouTube level)" value={normalize} onChange={setNormalize} />}
              {range && <Check label={`Only the marked part (${formatDuration(range[1] - range[0])})`} value={useRange} onChange={setUseRange} />}
              <p className="text-[11px] text-zinc-500">
                {sound ? "" : `${width}×${outHeight}, ${rate} fps, `}
                {formatDuration(span[1] - span[0])} long
              </p>
            </fieldset>
            {error && <p role="alert" className="text-[11px] text-rose-300 bg-rose-500/10 border border-rose-500/30 rounded p-2 max-h-28 overflow-auto break-words">{error}</p>}
            {running ? (
              <div className="space-y-2">
                <div className="h-2 rounded bg-[#26262e] overflow-hidden"><div className="h-full bg-sky-500 transition-all" style={{ width: `${pct}%` }} /></div>
                <div className="flex items-center justify-between text-[11px] text-zinc-400">
                  <span>{event ? `${event.message} ${pct}%` : "Preparing"}{left !== null && ` - about ${formatDuration(left)} left`}</span>
                  <button type="button" onClick={() => void bridge.cancelExport()} className="btn-ghost rounded px-3 py-1">Cancel</button>
                </div>
              </div>
            ) : (
              <button type="button" onClick={start} disabled={!name.trim() || !project.items.length} className="btn-primary w-full rounded-lg py-2 text-xs font-semibold disabled:opacity-40">Export</button>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
