import React, { useState } from "react";
import {
  AudioLines, Captions, Circle, Film, FolderOpen, ImageIcon, Layers, Loader2, Mic, Music, Plus, Shapes, Square, Trash2, Type,
} from "lucide-react";
import type { RecordingItem } from "../types";
import { formatDuration } from "../types";
import { drag } from "./controls";
import * as M from "./model";
import { failureOf, filmstrip, isPreparing } from "./sources";

type Tab = "media" | "text" | "elements" | "captions" | "voice";

export const TEXT_STYLES: { name: string; color: string; text: Partial<M.TextStyle>; y?: number; anim?: string }[] = [
  { name: "Title", color: "#ffffff", text: { content: "Your title", size: 120, shadow: 12 }, anim: "slideUp" },
  { name: "Subtitle", color: "#e5e7eb", text: { content: "Subtitle", size: 60, bold: false }, y: 0.12, anim: "fade" },
  { name: "Lower third", color: "#ffffff", text: { content: "Name\nRole", size: 54, align: "left", background: "#0f172a", backgroundOpacity: 0.85 }, y: 0.34, anim: "slideRight" },
  { name: "Impact", color: "#fde047", text: { content: "WOW!", size: 170, font: "Impact", bold: false, strokeWidth: 10 }, anim: "zoomIn" },
  { name: "Highlight", color: "#111827", text: { content: "Important", size: 70, background: "#facc15", backgroundOpacity: 1 }, anim: "zoomIn" },
  { name: "Neon", color: "#67e8f9", text: { content: "Neon", size: 120, strokeWidth: 2, strokeColor: "#0891b2", shadow: 24 }, anim: "fade" },
  { name: "Handwritten", color: "#ffffff", text: { content: "Handwritten", size: 100, font: "Segoe Script", bold: false }, anim: "wipe" },
  { name: "বাংলা", color: "#ffffff", text: { content: "আপনার লেখা", size: 110, font: "Nirmala UI", strokeWidth: 4 }, anim: "zoomIn" },
];

const ELEMENTS: { id: string; name: string; hint: string; icon: React.ReactNode; make: (p: M.Project) => Partial<M.Item> & { kind: M.ItemKind } }[] = [
  { id: "blur", name: "Blur area", hint: "Hide passwords, faces or names", icon: <Square className="w-4 h-4" />, make: (p) => ({ kind: "region", region: "blur", strength: 24, boxW: p.width * 0.3, boxH: p.height * 0.2 }) },
  { id: "pixelate", name: "Pixelate area", hint: "Mosaic over part of the picture", icon: <Square className="w-4 h-4" />, make: (p) => ({ kind: "region", region: "pixelate", strength: 28, boxW: p.width * 0.3, boxH: p.height * 0.2 }) },
  { id: "spotlight", name: "Spotlight", hint: "Darken everything else", icon: <Circle className="w-4 h-4" />, make: (p) => ({ kind: "region", region: "spotlight", strength: 65, boxW: p.width * 0.35, boxH: p.height * 0.35, mask: { ...M.DEFAULT_MASK, shape: "ellipse", w: 1, h: 1, feather: 40 } }) },
  { id: "adjust", name: "Adjustment layer", hint: "Colour and effects for all tracks below", icon: <Layers className="w-4 h-4" />, make: (p) => ({ kind: "adjust", boxW: p.width, boxH: p.height }) },
  { id: "background", name: "Colour background", hint: "Fills the frame", icon: <Square className="w-4 h-4" />, make: (p) => ({ kind: "solid", color: "#1e3a8a", boxW: p.width, boxH: p.height }) },
  { id: "rect", name: "Rectangle", hint: "Rounded box", icon: <Square className="w-4 h-4" />, make: (p) => ({ kind: "solid", color: "#ef4444", boxW: p.width * 0.25, boxH: p.height * 0.15, mask: { ...M.DEFAULT_MASK, shape: "rect", w: 1, h: 1, radius: 0.2 } }) },
  { id: "circle", name: "Circle", hint: "Round shape", icon: <Circle className="w-4 h-4" />, make: (p) => ({ kind: "solid", color: "#22c55e", boxW: p.height * 0.25, boxH: p.height * 0.25, mask: { ...M.DEFAULT_MASK, shape: "ellipse", w: 1, h: 1 } }) },
  { id: "line", name: "Line", hint: "Thin bar", icon: <Shapes className="w-4 h-4" />, make: (p) => ({ kind: "solid", color: "#ffffff", boxW: p.width * 0.4, boxH: Math.max(4, p.height * 0.008) }) },
];

interface Props {
  project: M.Project;
  recordings: RecordingItem[];
  missing: Set<string>;
  busy: string;
  /** Rerenders the list when previews arrive. */
  version: number;
  onImport: () => void;
  onImportPath: (path: string) => void;
  onAdd: (m: M.Media) => void;
  onDrop: (m: M.Media, x: number, y: number) => void;
  onRemove: (m: M.Media) => void;
  onRelink: (m: M.Media) => void;
  onText: (style: (typeof TEXT_STYLES)[number]) => void;
  onElement: (item: Partial<M.Item> & { kind: M.ItemKind }, name: string) => void;
  onImportSrt: () => void;
  onExportSrt: () => void;
  onTranscribe: () => void;
  onSpeak: (text: string, rate: number) => void;
}

const Thumb: React.FC<{ media: M.Media }> = ({ media }) => {
  if (media.kind === "audio") return <AudioLines className="w-6 h-6 text-emerald-400" />;
  const strip = filmstrip(media);
  if (!strip) return media.kind === "image" ? <ImageIcon className="w-5 h-5 text-zinc-600" /> : <Film className="w-5 h-5 text-zinc-600" />;
  if (media.kind === "image") return <img src={strip.image.src} alt="" draggable={false} className="w-full h-full object-contain" />;
  return (
    <div
      className="w-full h-full"
      style={{ backgroundImage: `url("${strip.image.src}")`, backgroundSize: `${strip.count * 100}% 100%`, backgroundPosition: `${strip.count > 1 ? (Math.floor(strip.count / 4) / (strip.count - 1)) * 100 : 0}% 0` }}
    />
  );
};

export const MediaPanel: React.FC<Props> = (props) => {
  const { project, recordings, missing, busy } = props;
  const [tab, setTab] = useState<Tab>("media");
  const [ghost, setGhost] = useState<{ name: string; x: number; y: number } | null>(null);
  const [speech, setSpeech] = useState("");
  const [rate, setRate] = useState(0);
  const others = recordings.filter((r) => !project.media.some((m) => m.path === r.file_path));

  const tabs: [Tab, string, React.ReactNode][] = [
    ["media", "Media", <Film key="m" className="w-4 h-4" />],
    ["text", "Text", <Type key="t" className="w-4 h-4" />],
    ["elements", "Elements", <Shapes key="e" className="w-4 h-4" />],
    ["captions", "Captions", <Captions key="c" className="w-4 h-4" />],
    ["voice", "Voice", <Mic key="v" className="w-4 h-4" />],
  ];
  const wide = "btn-ghost w-full rounded-lg px-3 py-2 text-xs flex items-center justify-center gap-2 disabled:opacity-40";

  return (
    <div className="w-72 shrink-0 flex border-r border-[#242429] bg-[#111114] min-h-0">
      <div className="w-14 border-r border-[#1f1f24] flex flex-col py-1">
        {tabs.map(([id, label, icon]) => (
          <button key={id} type="button" onClick={() => setTab(id)} className={`flex flex-col items-center gap-1 py-2 text-[9px] ${tab === id ? "text-sky-300 bg-sky-500/10" : "text-zinc-500 hover:text-zinc-200"}`}>
            {icon}
            {label}
          </button>
        ))}
      </div>
      <div className="flex-1 min-w-0 overflow-y-auto p-2.5 space-y-2.5">
        {tab === "media" && (
          <>
            <button type="button" onClick={props.onImport} className="w-full btn-primary rounded-lg px-3 py-2 text-xs font-semibold flex items-center justify-center gap-2">
              <FolderOpen className="w-4 h-4" /> Import media
            </button>
            <p className="text-[10px] text-zinc-500">Video, image, GIF or sound from anywhere. You can also drop files into the window.</p>
            <div className="grid grid-cols-2 gap-2">
              {project.media.map((m) => {
                const gone = missing.has(m.id);
                const error = failureOf(m);
                return (
                  <div
                    key={m.id}
                    data-media={m.name}
                    title={error ?? `${m.path}\nDouble-click or drag to add`}
                    onDoubleClick={() => !gone && props.onAdd(m)}
                    onPointerDown={(e) => {
                      if (e.button !== 0 || gone || (e.target as HTMLElement).closest("button")) return;
                      drag(
                        e,
                        (_dx, _dy, ev) => setGhost({ name: m.name, x: ev.clientX, y: ev.clientY }),
                        (moved, ev) => {
                          setGhost(null);
                          if (moved) props.onDrop(m, ev.clientX, ev.clientY);
                        }
                      );
                    }}
                    className="group cursor-grab select-none"
                  >
                    <div className={`relative h-14 rounded-md overflow-hidden bg-[#1a1a1f] border flex items-center justify-center ${gone || error ? "border-rose-500" : "border-[#2a2a31] group-hover:border-sky-500"}`}>
                      <Thumb media={m} />
                      {m.kind !== "image" && <span className="absolute bottom-0 right-0 bg-black/70 text-[9px] font-mono px-1">{formatDuration(m.duration)}</span>}
                      {isPreparing(m) && (
                        <span className="absolute inset-x-0 top-0 bg-black/70 text-[9px] flex items-center justify-center gap-1 py-0.5">
                          <Loader2 className="w-2.5 h-2.5 animate-spin" /> Preparing
                        </span>
                      )}
                      <div className="absolute top-0.5 right-0.5 flex gap-0.5 opacity-0 group-hover:opacity-100">
                        {!gone && <button type="button" aria-label={`Add ${m.name}`} title="Add at the playhead" onClick={() => props.onAdd(m)} className="bg-sky-600 rounded p-0.5"><Plus className="w-3 h-3" /></button>}
                        <button type="button" aria-label={`Remove ${m.name}`} title="Remove from project" onClick={() => props.onRemove(m)} className="bg-black/70 rounded p-0.5"><Trash2 className="w-3 h-3" /></button>
                      </div>
                    </div>
                    <div className="text-[10px] text-zinc-400 truncate mt-0.5">{m.name}</div>
                    {(gone || error) && (
                      <button type="button" onClick={() => props.onRelink(m)} className="text-[10px] text-rose-400 hover:underline">
                        {gone ? "Missing: find file" : "Cannot play: replace"}
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
            {others.length > 0 && (
              <div className="pt-1">
                <div className="text-[10px] font-semibold text-zinc-500 mb-1">Your recordings</div>
                {others.slice(0, 50).map((r) => (
                  <button key={r.id} type="button" onClick={() => props.onImportPath(r.file_path)} className="w-full flex items-center gap-2 px-1.5 py-1 rounded hover:bg-[#1e1e23] text-left text-[11px] text-zinc-300">
                    <Plus className="w-3 h-3 shrink-0 text-zinc-500" />
                    <span className="truncate flex-1">{r.filename}</span>
                    <span className="text-[9px] font-mono text-zinc-500">{formatDuration(r.duration_seconds)}</span>
                  </button>
                ))}
              </div>
            )}
          </>
        )}

        {tab === "text" && (
          <div className="grid grid-cols-2 gap-2">
            {TEXT_STYLES.map((s) => (
              <button
                key={s.name}
                type="button"
                onClick={() => props.onText(s)}
                className="h-16 rounded-md bg-[#1a1a1f] border border-[#2a2a31] hover:border-sky-500 flex items-center justify-center overflow-hidden px-1"
                style={{ fontFamily: `"${s.text.font ?? "Segoe UI"}"`, color: s.color === "#111827" ? "#facc15" : s.color, fontWeight: s.text.bold === false ? 400 : 700 }}
              >
                {s.name}
              </button>
            ))}
          </div>
        )}

        {tab === "elements" &&
          ELEMENTS.map((e) => (
            <button key={e.id} type="button" onClick={() => props.onElement(e.make(project), e.name)} className="w-full flex items-center gap-2.5 p-2 rounded-lg bg-[#1a1a1f] border border-[#2a2a31] hover:border-sky-500 text-left">
              <span className="text-sky-300">{e.icon}</span>
              <span>
                <span className="block text-[11px] text-zinc-100">{e.name}</span>
                <span className="block text-[10px] text-zinc-500">{e.hint}</span>
              </span>
            </button>
          ))}

        {tab === "captions" && (
          <>
            <button type="button" disabled={!!busy} onClick={props.onTranscribe} className={wide}>
              {busy === "captions" ? <Loader2 className="w-4 h-4 animate-spin" /> : <Captions className="w-4 h-4" />} Captions from speech
            </button>
            <p className="text-[10px] text-zinc-500">Select an audio clip first. This runs offline and needs Whisper installed on this computer.</p>
            <button type="button" onClick={props.onImportSrt} className={wide}>Import .srt file</button>
            <button type="button" onClick={props.onExportSrt} className={wide}>Save captions as .srt</button>
            <p className="text-[10px] text-zinc-500">Captions become normal text clips: cut, move and style them like any other.</p>
          </>
        )}

        {tab === "voice" && (
          <>
            <textarea aria-label="Voice-over text" value={speech} onChange={(e) => setSpeech(e.target.value)} rows={6} placeholder="Type what should be spoken..." className="control-input w-full rounded-lg px-2 py-1.5 text-xs resize-y" />
            <label className="flex items-center gap-2 text-[11px] text-zinc-400">
              Pace
              <input type="range" min={-6} max={6} step={1} value={rate} onChange={(e) => setRate(+e.target.value)} className="flex-1" />
            </label>
            <button type="button" disabled={!!busy || !speech.trim()} onClick={() => props.onSpeak(speech, rate)} className={wide}>
              {busy === "voice" ? <Loader2 className="w-4 h-4 animate-spin" /> : <Music className="w-4 h-4" />} Create voice-over
            </button>
            <p className="text-[10px] text-zinc-500">Uses the voices installed in Windows, offline.</p>
          </>
        )}
      </div>
      {ghost && (
        <div className="fixed z-[70] pointer-events-none bg-sky-600 text-white text-[11px] rounded px-2 py-1 shadow-xl max-w-48 truncate" style={{ left: ghost.x + 10, top: ghost.y + 10 }}>
          {ghost.name}
        </div>
      )}
    </div>
  );
};
