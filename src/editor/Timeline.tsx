import React, { useCallback, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState } from "react";
import {
  ArrowDown, ArrowUp, Eye, EyeOff, Headphones, Link2, Lock, Mic2, Plus, Trash2, Unlock, Volume2, VolumeX,
} from "lucide-react";
import { drag, formatTime, useSize } from "./controls";
import * as M from "./model";
import { filmstrip, waveform } from "./sources";
import type { Change } from "./useProject";

const HEADER = 148;
const RULER = 26;
const VIDEO_H = 54;
const AUDIO_H = 46;
const heightOf = (t: M.Track) => (t.kind === "video" ? VIDEO_H : AUDIO_H);

const COLORS: Record<M.ItemKind, string> = {
  video: "#1d4e6b",
  image: "#4a3f7a",
  text: "#8a4b1f",
  solid: "#4b5563",
  region: "#7a2f4b",
  adjust: "#6b5a1d",
  audio: "#17523f",
};

export interface TimelineHandle {
  /** Track and time under a point on the screen, or null outside the timeline. */
  locate: (x: number, y: number) => { track: M.Track | null; time: number } | null;
  fit: () => void;
  showTime: (time: number) => void;
}

export interface MenuRequest {
  x: number;
  y: number;
  itemId: string | null;
  gap: [number, number] | null;
}

interface Props {
  project: M.Project;
  selected: Set<string>;
  zoom: number;
  snapping: boolean;
  ripple: boolean;
  razor: boolean;
  /** Changes when waveforms or thumbnails arrive. */
  version: number;
  currentTime: () => number;
  playing: boolean;
  onZoom: (z: number) => void;
  onSelect: (ids: Set<string>) => void;
  onSeek: (t: number) => void;
  onMenu: (m: MenuRequest) => void;
  change: Change;
}

/** Draws thumbnails or the waveform for the visible part of an item only. */
const ItemPicture: React.FC<{
  project: M.Project;
  item: M.Item;
  zoom: number;
  height: number;
  from: number;
  to: number;
  version: number;
}> = React.memo(({ project, item, zoom, height, from, to, version }) => {
  const ref = useRef<HTMLCanvasElement>(null);
  const width = Math.max(0, Math.round(to - from));
  const media = M.mediaOf(project, item);
  useLayoutEffect(() => {
    const canvas = ref.current;
    if (!canvas || !media || width < 2) return;
    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    const ctx = canvas.getContext("2d")!;
    ctx.scale(dpr, dpr);
    const source = (x: number) => M.sourceTime(item, item.start + (from + x) / zoom);
    if (item.kind === "audio") {
      const peaks = waveform(media, item.streamIndex);
      if (!peaks) return;
      ctx.fillStyle = "#4ade80";
      ctx.globalAlpha = 0.75;
      const mid = height / 2;
      const span = Math.max(1, Math.round((50 * item.speed) / zoom));
      for (let x = 0; x < width; x++) {
        const at = Math.floor(source(x) * 50);
        let peak = 0;
        for (let k = 0; k < span; k++) peak = Math.max(peak, peaks[at + (item.reversed ? -k : k)] ?? 0);
        const time = (from + x) / zoom;
        const loud = Math.min(1.3, M.gainAt(project, item, item.start + Math.min(time, item.duration - 1e-4)));
        const h = Math.max(0.5, Math.min(1, (peak / 255) * loud) * (height - 6));
        ctx.fillRect(x, mid - h / 2, 1, h);
      }
    } else {
      const strip = filmstrip(media);
      if (!strip) return;
      const [iw, ih] = [strip.image.naturalWidth / strip.count, strip.image.naturalHeight];
      const tile = Math.max(20, (iw / ih) * height);
      ctx.globalAlpha = 0.8;
      for (let i = Math.floor(from / tile); i * tile < to; i++) {
        const t = source((i + 0.5) * tile - from);
        const n = M.clamp(Math.floor((t / Math.max(0.01, media.duration)) * strip.count), 0, strip.count - 1);
        ctx.drawImage(strip.image, n * iw, 0, iw, ih, i * tile - from, 0, tile, height);
      }
    }
  }, [project, item, zoom, height, from, width, media, version, to]);
  return <canvas ref={ref} className="absolute top-0 pointer-events-none" style={{ left: from, width, height }} />;
});

export const Timeline = React.forwardRef<TimelineHandle, Props>((props, handle) => {
  const { project, selected, zoom, snapping, ripple, razor, version, currentTime, playing, change } = props;
  const scroller = useRef<HTMLDivElement>(null);
  const playhead = useRef<HTMLDivElement>(null);
  const [viewW] = useSize(scroller);
  const [scroll, setScroll] = useState(0);
  const [guide, setGuide] = useState<number | null>(null);
  const [box, setBox] = useState<{ x: number; y: number; w: number; h: number } | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const latest = useRef(props);
  latest.current = props;

  const length = M.projectDuration(project);
  const laneW = Math.max(viewW - HEADER, (length + 10) * zoom);
  const tops = new Map<string, number>();
  let y = RULER;
  for (const t of project.tracks) {
    tops.set(t.id, y);
    y += heightOf(t);
  }

  const timeAt = useCallback((clientX: number) => {
    const el = scroller.current!;
    return Math.max(0, (clientX - el.getBoundingClientRect().left - HEADER + el.scrollLeft) / latest.current.zoom);
  }, []);

  const trackAt = useCallback((clientY: number): M.Track | null => {
    const el = scroller.current!;
    let at = clientY - el.getBoundingClientRect().top + el.scrollTop - RULER;
    for (const t of latest.current.project.tracks) {
      if (at >= 0 && at < heightOf(t)) return t;
      at -= heightOf(t);
    }
    return null;
  }, []);

  useImperativeHandle(handle, () => ({
    locate: (x, yy) => {
      const r = scroller.current!.getBoundingClientRect();
      if (x < r.left + HEADER || x > r.right || yy < r.top || yy > r.bottom) return null;
      const { project: p, snapping: snaps, zoom: z, currentTime: now } = latest.current;
      const time = timeAt(x);
      const [off] = snaps ? M.snapDelta([time], 0, M.snapPoints(p, new Set(), now()), 9 / z) : [0];
      return { track: trackAt(yy), time: time + off };
    },
    fit: () => {
      const total = M.projectDuration(latest.current.project);
      if (total) latest.current.onZoom(M.clamp((scroller.current!.clientWidth - HEADER - 40) / total, 0.5, 600));
      scroller.current!.scrollLeft = 0;
    },
    showTime: (time) => {
      const el = scroller.current;
      if (!el || !playhead.current) return;
      const x = time * latest.current.zoom;
      playhead.current.style.transform = `translateX(${x}px)`;
      // Turn the page when the playhead leaves the view during playback.
      if (latest.current.playing) {
        const w = el.clientWidth - HEADER;
        if (x > el.scrollLeft + w - 20 || x < el.scrollLeft) el.scrollLeft = Math.max(0, x - 60);
      }
    },
  }));

  useLayoutEffect(() => {
    if (playhead.current) playhead.current.style.transform = `translateX(${currentTime() * zoom}px)`;
  });

  // Ctrl + wheel zooms around the pointer; React's own wheel listener could not stop page zoom.
  useEffect(() => {
    const el = scroller.current!;
    const wheel = (e: WheelEvent) => {
      if (e.ctrlKey || e.altKey) {
        e.preventDefault();
        const old = latest.current.zoom;
        const next = M.clamp(old * Math.exp(-e.deltaY * 0.0022), 0.5, 600);
        const anchor = timeAt(e.clientX);
        latest.current.onZoom(next);
        requestAnimationFrame(() => {
          el.scrollLeft += anchor * (next - old);
        });
      } else if (e.shiftKey && !e.deltaX) {
        e.preventDefault();
        el.scrollLeft += e.deltaY;
      }
    };
    el.addEventListener("wheel", wheel, { passive: false });
    return () => el.removeEventListener("wheel", wheel);
  }, [timeAt]);

  const scrub = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    const go = (x: number) => latest.current.onSeek(M.snapFrame(timeAt(x), project.fps));
    go(e.clientX);
    drag(e, (_dx, _dy, ev) => go(ev.clientX));
  };

  const reach = 9 / zoom;

  const grabItem = (e: React.PointerEvent, item: M.Item) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    if (razor) {
      const t = M.snapFrame(timeAt(e.clientX), project.fps);
      change((p) => M.split(p, t, e.altKey ? new Set([item.id]) : M.withLinks(p, [item.id])));
      return;
    }
    const linked = M.withLinks(project, [item.id]);
    let ids = selected;
    if (e.ctrlKey || e.shiftKey) {
      ids = new Set(selected);
      const add = !ids.has(item.id);
      for (const id of linked) add ? ids.add(id) : ids.delete(id);
      props.onSelect(ids);
      if (!add) return;
    } else if (!selected.has(item.id)) {
      // Alt picks just the sound or just the picture of a linked pair.
      ids = e.altKey ? new Set([item.id]) : linked;
      props.onSelect(ids);
    }
    if (M.isLocked(project, item)) return;
    const base = project;
    const group = base.items.filter((i) => ids.has(i.id));
    const edges = group.flatMap((i) => [i.start, M.end(i)]);
    const points = M.snapPoints(base, ids, currentTime());
    const tag = `drag:${M.uid()}`;
    drag(
      e,
      (dx, _dy, ev) => {
        let delta = dx / zoom;
        let line: number | null = null;
        if (snapping) [delta, line] = M.snapDelta(edges, delta, points, reach);
        const next = M.move(base, ids, delta, item.id, trackAt(ev.clientY)?.id ?? null);
        if (next) change(() => next, tag);
        setGuide(next ? line : null);
      },
      (moved) => {
        setGuide(null);
        if (!moved && !e.ctrlKey && !e.shiftKey && selected.has(item.id) && selected.size > linked.size) {
          props.onSelect(linked);
        }
      }
    );
  };

  const grabEdge = (e: React.PointerEvent, item: M.Item, edge: "start" | "end") => {
    if (e.button !== 0) return;
    e.stopPropagation();
    if (M.isLocked(project, item)) return;
    const among = selected.has(item.id) ? selected : e.altKey ? new Set([item.id]) : M.withLinks(project, [item.id]);
    if (among !== selected) props.onSelect(among);
    const base = project;
    const at = edge === "start" ? item.start : M.end(item);
    const points = M.snapPoints(base, M.withLinks(base, [item.id]), currentTime());
    const tag = `drag:${M.uid()}`;
    drag(
      e,
      (dx) => {
        let delta = dx / zoom;
        let line: number | null = null;
        if (snapping) [delta, line] = M.snapDelta([at], delta, points, reach);
        delta = M.snapFrame(at + delta, base.fps) - at;
        change(() => M.trim(base, item.id, edge, delta, ripple, among), tag);
        setGuide(line);
      },
      () => setGuide(null)
    );
  };

  const grabFade = (e: React.PointerEvent, item: M.Item, side: "fadeIn" | "fadeOut") => {
    e.stopPropagation();
    const start = item[side];
    const tag = `drag:${M.uid()}`;
    const other = item[side === "fadeIn" ? "fadeOut" : "fadeIn"];
    drag(e, (dx) => {
      const v = M.clamp(start + (side === "fadeIn" ? dx : -dx) / zoom, 0, item.duration - other);
      change((p) => M.patchItems(p, [item.id], () => ({ [side]: v })), tag);
    });
  };

  const grabEmpty = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    const el = scroller.current!;
    const rect = el.getBoundingClientRect();
    const x0 = e.clientX - rect.left + el.scrollLeft;
    const y0 = e.clientY - rect.top + el.scrollTop;
    const keep = e.ctrlKey || e.shiftKey ? selected : new Set<string>();
    drag(
      e,
      (dx, dy) => {
        const b = { x: Math.min(x0, x0 + dx), y: Math.min(y0, y0 + dy), w: Math.abs(dx), h: Math.abs(dy) };
        setBox(b);
        const from = (b.x - HEADER) / zoom;
        const to = (b.x + b.w - HEADER) / zoom;
        const hit = project.items.filter((i) => {
          const top = tops.get(i.trackId)!;
          const h = heightOf(project.tracks.find((t) => t.id === i.trackId)!);
          return i.start < to && M.end(i) > from && top < b.y + b.h && top + h > b.y;
        });
        props.onSelect(new Set([...keep, ...hit.map((i) => i.id)]));
      },
      (moved, ev) => {
        setBox(null);
        if (!moved) {
          props.onSelect(new Set());
          props.onSeek(M.snapFrame(timeAt(ev.clientX), project.fps));
        }
      }
    );
  };

  const emptyMenu = (e: React.MouseEvent) => {
    e.preventDefault();
    const t = timeAt(e.clientX);
    const track = trackAt(e.clientY);
    const items = project.items.filter((i) => i.trackId === track?.id);
    const before = items.filter((i) => M.end(i) <= t).reduce((m, i) => Math.max(m, M.end(i)), 0);
    const after = items.filter((i) => i.start >= t).reduce((m, i) => Math.min(m, i.start), Infinity);
    props.onMenu({ x: e.clientX, y: e.clientY, itemId: null, gap: Number.isFinite(after) ? [before, after] : null });
  };

  const patchTrack = (id: string, patch: Partial<M.Track>) =>
    change((p) => ({ ...p, tracks: p.tracks.map((t) => (t.id === id ? { ...t, ...patch } : t)) }), `track:${id}`);

  const moveTrack = (id: string, by: number) =>
    change((p) => {
      const tracks = [...p.tracks];
      const i = tracks.findIndex((t) => t.id === id);
      const other = tracks[i + by];
      if (!other || other.kind !== tracks[i].kind) return p;
      [tracks[i], tracks[i + by]] = [other, tracks[i]];
      return { ...p, tracks };
    });

  const step = [1 / project.fps, 0.1, 0.25, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 1800, 3600].find((s) => s * zoom >= 76) ?? 3600;
  const viewFrom = scroll / zoom;
  const viewTo = (scroll + viewW) / zoom;
  const ticks: number[] = [];
  for (let n = Math.floor(viewFrom / step); n * step <= viewTo; n++) ticks.push(n * step);

  const small = "p-0.5 rounded hover:bg-[#2a2a33]";
  return (
    <div
      ref={scroller}
      onScroll={(e) => setScroll(e.currentTarget.scrollLeft)}
      className={`relative flex-1 min-h-0 overflow-auto bg-[#0e0e11] select-none ${razor ? "cursor-crosshair" : ""}`}
    >
      <div className="relative" style={{ width: HEADER + laneW, minHeight: "100%", height: y + 34 }}>
        {/* Ruler */}
        <div className="sticky top-0 z-30 flex bg-[#131316] border-b border-[#242429]" style={{ height: RULER }}>
          <div className="sticky left-0 z-10 bg-[#131316] border-r border-[#242429] flex items-center gap-1 px-1.5" style={{ width: HEADER }}>
            {(["video", "audio"] as const).map((kind) => (
              <button
                key={kind}
                type="button"
                onClick={() => change((p) => M.addTrack(p, kind)[0])}
                className="flex items-center gap-0.5 text-[10px] text-zinc-400 hover:text-white px-1 py-0.5 rounded hover:bg-[#26262e]"
              >
                <Plus className="w-3 h-3" /> {kind === "video" ? "Video" : "Audio"}
              </button>
            ))}
          </div>
          <div data-testid="ruler" className="relative flex-1 cursor-ew-resize" onPointerDown={scrub}>
            {ticks.map((t) => (
              <div key={t} className="absolute top-0 bottom-0 border-l border-[#2f2f38] pl-1 text-[9px] font-mono text-zinc-500 pointer-events-none" style={{ left: t * zoom }}>
                {formatTime(t, project.fps)}
              </div>
            ))}
            {project.markers.map((m) => (
              <button
                key={m.t}
                type="button"
                title={`${m.name || "Marker"} (double-click removes it)`}
                onPointerDown={(e) => e.stopPropagation()}
                onClick={() => props.onSeek(m.t)}
                onDoubleClick={() => change((p) => ({ ...p, markers: p.markers.filter((x) => x.t !== m.t) }))}
                className="absolute bottom-0 -ml-1.5 w-3 h-3 bg-amber-400 rounded-b-full rounded-t-sm"
                style={{ left: m.t * zoom }}
              />
            ))}
          </div>
        </div>

        {/* Tracks */}
        {project.tracks.map((t) => {
          const h = heightOf(t);
          return (
            <div key={t.id} className="flex border-b border-[#1c1c21]" style={{ height: h }}>
              <div className="sticky left-0 z-20 bg-[#131316] border-r border-[#242429] px-1.5 py-1 flex flex-col justify-between text-zinc-400" style={{ width: HEADER }}>
                <div className="flex items-center gap-0.5">
                  {renaming === t.id ? (
                    <input
                      autoFocus
                      defaultValue={t.name}
                      onBlur={(e) => {
                        patchTrack(t.id, { name: e.target.value.trim() || t.name });
                        setRenaming(null);
                      }}
                      onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
                      className="control-input w-16 rounded px-1 text-[10px]"
                    />
                  ) : (
                    <button type="button" title="Double-click to rename" onDoubleClick={() => setRenaming(t.id)} className="flex-1 text-left truncate text-[11px] font-semibold text-zinc-200">
                      {t.name}
                    </button>
                  )}
                  <button type="button" className={small} title="Move track up" aria-label={`Move ${t.name} up`} onClick={() => moveTrack(t.id, -1)}><ArrowUp className="w-3 h-3" /></button>
                  <button type="button" className={small} title="Move track down" aria-label={`Move ${t.name} down`} onClick={() => moveTrack(t.id, 1)}><ArrowDown className="w-3 h-3" /></button>
                  {project.tracks.filter((x) => x.kind === t.kind).length > 1 && !project.items.some((i) => i.trackId === t.id) && (
                    <button type="button" className={small} title="Delete empty track" aria-label={`Delete ${t.name}`} onClick={() => change((p) => ({ ...p, tracks: p.tracks.filter((x) => x.id !== t.id) }))}>
                      <Trash2 className="w-3 h-3" />
                    </button>
                  )}
                </div>
                <div className="flex items-center gap-0.5">
                  {t.kind === "video" ? (
                    <button type="button" className={small} title={t.hidden ? "Show track" : "Hide track"} aria-label={`Show ${t.name}`} onClick={() => patchTrack(t.id, { hidden: !t.hidden })}>
                      {t.hidden ? <EyeOff className="w-3.5 h-3.5 text-rose-400" /> : <Eye className="w-3.5 h-3.5" />}
                    </button>
                  ) : (
                    <>
                      <button type="button" className={small} title={t.muted ? "Unmute" : "Mute"} aria-label={`Mute ${t.name}`} onClick={() => patchTrack(t.id, { muted: !t.muted })}>
                        {t.muted ? <VolumeX className="w-3.5 h-3.5 text-rose-400" /> : <Volume2 className="w-3.5 h-3.5" />}
                      </button>
                      <button type="button" className={`${small} ${t.solo ? "text-amber-400" : ""}`} title="Solo: hear only this track" aria-label={`Solo ${t.name}`} onClick={() => patchTrack(t.id, { solo: !t.solo })}>
                        <Headphones className="w-3.5 h-3.5" />
                      </button>
                      <button type="button" className={`${small} ${t.duck ? "text-sky-400" : ""}`} title="Auto-duck: lower this track while the others are speaking" aria-label={`Duck ${t.name}`} onClick={() => patchTrack(t.id, { duck: !t.duck })}>
                        <Mic2 className="w-3.5 h-3.5" />
                      </button>
                    </>
                  )}
                  <button type="button" className={small} title={t.locked ? "Unlock track" : "Lock track"} aria-label={`Lock ${t.name}`} onClick={() => patchTrack(t.id, { locked: !t.locked })}>
                    {t.locked ? <Lock className="w-3.5 h-3.5 text-amber-400" /> : <Unlock className="w-3.5 h-3.5" />}
                  </button>
                  {t.kind === "audio" && (
                    <input
                      type="range" min={0} max={2} step={0.01} value={t.volume} title={`Track volume ${Math.round(t.volume * 100)}%`} aria-label={`${t.name} volume`}
                      onChange={(e) => patchTrack(t.id, { volume: +e.target.value })}
                      className="flex-1 min-w-0 h-1 accent-emerald-400"
                    />
                  )}
                </div>
              </div>
              <div
                data-track={t.name}
                className={`relative flex-1 ${t.locked ? "bg-[repeating-linear-gradient(45deg,#141418_0_6px,#0e0e11_6px_12px)]" : ""} ${t.hidden || t.muted ? "opacity-40" : ""}`}
                onPointerDown={grabEmpty}
                onContextMenu={emptyMenu}
              >
                {project.items
                  .filter((i) => i.trackId === t.id && M.end(i) >= viewFrom - 1 && i.start <= viewTo + 1)
                  .map((i) => {
                    const w = Math.max(3, i.duration * zoom);
                    const isOn = selected.has(i.id);
                    const from = M.clamp(scroll - i.start * zoom - 100, 0, w);
                    const to = M.clamp(scroll + viewW - i.start * zoom + 100, 0, w);
                    const entering = M.transitionLength(i);
                    const flat = M.mediaOf(project, i);
                    return (
                      <div
                        key={i.id}
                        data-item={i.kind}
                        data-id={i.id}
                        onPointerDown={(e) => grabItem(e, i)}
                        onContextMenu={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          if (!selected.has(i.id)) props.onSelect(M.withLinks(project, [i.id]));
                          props.onMenu({ x: e.clientX, y: e.clientY, itemId: i.id, gap: null });
                        }}
                        className={`group absolute top-[2px] rounded overflow-hidden ring-1 ${isOn ? "ring-2 ring-white z-10" : "ring-black/60"} ${i.disabled ? "opacity-40 grayscale" : ""}`}
                        style={{ left: i.start * zoom, width: w, height: h - 5, background: COLORS[i.kind] }}
                      >
                        {flat && <ItemPicture project={project} item={i} zoom={zoom} height={h - 5} from={from} to={to} version={version} />}
                        <div className="absolute top-0 left-0 max-w-full px-1.5 py-px text-[10px] text-white truncate bg-black/50 rounded-br flex items-center gap-1 pointer-events-none">
                          {i.linkId && <Link2 className="w-2.5 h-2.5 shrink-0 text-sky-300" />}
                          <span className="truncate">{i.kind === "text" ? i.text.content.replace(/\n/g, " ") : i.name}</span>
                          {i.speed !== 1 && <span className="text-amber-300">{+i.speed.toFixed(2)}x</span>}
                          {i.reversed && <span className="text-amber-300">◀</span>}
                        </div>
                        {entering > 0 && (
                          <div title={`Transition: ${i.transition.type}`} className="absolute inset-y-0 left-0 bg-white/25 border-r border-white/60 pointer-events-none" style={{ width: entering * zoom, clipPath: "polygon(0 0, 100% 0, 0 100%)" }} />
                        )}
                        {i.kind === "audio" && w > 40 && !t.locked && (
                          <>
                            {i.fadeIn > 0 && <div className="absolute inset-y-0 left-0 bg-black/50 pointer-events-none" style={{ width: i.fadeIn * zoom, clipPath: "polygon(0 0, 100% 0, 0 100%)" }} />}
                            {i.fadeOut > 0 && <div className="absolute inset-y-0 right-0 bg-black/50 pointer-events-none" style={{ width: i.fadeOut * zoom, clipPath: "polygon(0 0, 100% 0, 100% 100%)" }} />}
                            <div title="Drag to fade in" onPointerDown={(e) => grabFade(e, i, "fadeIn")} className="absolute top-0 w-2.5 h-2.5 rounded-full bg-white border border-black opacity-0 group-hover:opacity-100 cursor-ew-resize z-10" style={{ left: Math.max(7, i.fadeIn * zoom - 5) }} />
                            <div title="Drag to fade out" onPointerDown={(e) => grabFade(e, i, "fadeOut")} className="absolute top-0 w-2.5 h-2.5 rounded-full bg-white border border-black opacity-0 group-hover:opacity-100 cursor-ew-resize z-10" style={{ right: Math.max(7, i.fadeOut * zoom - 5) }} />
                          </>
                        )}
                        {isOn &&
                          Object.values(i.keys).flatMap((list, n) =>
                            list!
                              .filter((k) => k.t >= -1e-6 && k.t <= i.duration)
                              .map((k, m) => (
                                <div
                                  key={`${n}-${m}`}
                                  title="Keyframe: click to go there"
                                  onPointerDown={(e) => {
                                    e.stopPropagation();
                                    props.onSeek(i.start + k.t);
                                  }}
                                  className="absolute bottom-0.5 w-2 h-2 -ml-1 rotate-45 bg-amber-400 border border-black/60 cursor-pointer"
                                  style={{ left: k.t * zoom }}
                                />
                              ))
                          )}
                        {!razor && !t.locked && (
                          <>
                            <div data-edge="start" onPointerDown={(e) => grabEdge(e, i, "start")} className="absolute inset-y-0 left-0 w-1.5 cursor-ew-resize hover:bg-white/60" />
                            <div data-edge="end" onPointerDown={(e) => grabEdge(e, i, "end")} className="absolute inset-y-0 right-0 w-1.5 cursor-ew-resize hover:bg-white/60" />
                          </>
                        )}
                      </div>
                    );
                  })}
              </div>
            </div>
          );
        })}

        {!project.items.length && (
          <div className="absolute pointer-events-none text-xs text-zinc-500" style={{ left: HEADER + 24, top: RULER + VIDEO_H - 8 }}>
            Import a video, image or sound, or drop files here.
          </div>
        )}
        {box && <div className="absolute z-20 border border-sky-400 bg-sky-400/10 pointer-events-none" style={{ left: box.x, top: box.y, width: box.w, height: box.h }} />}
        {/* Clipped so the playhead never runs over the track names. */}
        <div className="absolute inset-y-0 z-30 overflow-hidden pointer-events-none" style={{ left: HEADER + scroll, width: Math.max(0, viewW - HEADER) }}>
          <div className="absolute inset-y-0" style={{ left: -scroll }}>
            {guide !== null && <div className="absolute inset-y-0 w-px bg-amber-300" style={{ left: guide * zoom }} />}
            <div ref={playhead} className="absolute inset-y-0 left-0">
              <div className="absolute inset-y-0 -ml-px w-0.5 bg-rose-500" />
              <div className="absolute top-0 -ml-[5px] w-2.5 h-3 bg-rose-500 rounded-b" />
            </div>
          </div>
        </div>
      </div>
    </div>
  );
});
