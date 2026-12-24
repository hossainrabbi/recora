import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import {
  ArrowLeft, Camera, ChevronsLeft, ChevronsRight, Download, Flag, Keyboard, Link2, Magnet, Maximize, MousePointer2, Pause,
  Play, Plus, Redo2, Scissors, SkipBack, SkipForward, Snowflake, Trash2, Undo2, Unlink2, VolumeX, ZoomIn, ZoomOut,
} from "lucide-react";
import { api } from "../api";
import type { RecordingItem } from "../types";
import { formatDuration } from "../types";
import { bridge, ProjectSummary } from "./bridge";
import { drag, formatTime, IconButton } from "./controls";
import { Engine } from "./engine";
import { ExportDialog } from "./ExportDialog";
import { Inspector } from "./Inspector";
import { MediaPanel, TEXT_STYLES } from "./MediaPanel";
import * as M from "./model";
import { Preview } from "./Preview";
import { cubeNow, failureOf, forget, onSourcesChanged, pictureUrl, prepare, soundUrl } from "./sources";
import { MenuRequest, Timeline, TimelineHandle } from "./Timeline";
import { useProject } from "./useProject";

type Notice = (type: "success" | "error", text: string) => void;

interface Props {
  /** Recording to start a new project with; without it the list of projects is shown. */
  initial: RecordingItem | null;
  recordings: RecordingItem[];
  /** Tells whether a project is open and covers the window. */
  onOpenChange: (open: boolean) => void;
  onClose: () => void;
  onExported: (r: RecordingItem) => void;
}

const SHORTCUTS: [string, string][] = [
  ["Space / K", "Play or pause"],
  ["L", "Play faster (2x, 4x)"],
  ["J", "Back 1 second"],
  ["Left / Right", "One frame (Shift: 1 second)"],
  ["Up / Down", "Previous / next cut"],
  ["Home / End", "Start / end"],
  ["S or Ctrl+B", "Cut at the playhead"],
  ["Q / W", "Trim start / end to the playhead"],
  ["Delete", "Delete"],
  ["Shift+Delete", "Delete and close the gap"],
  ["Ctrl+Z / Ctrl+Y", "Undo / redo"],
  ["Ctrl+C / X / V", "Copy, cut, paste"],
  ["Ctrl+D", "Duplicate"],
  ["Ctrl+A", "Select everything"],
  ["Ctrl+L", "Link or unlink picture and sound"],
  ["C / V", "Razor / select tool"],
  ["N", "Snapping on or off"],
  ["M", "Add marker"],
  ["I / O", "Mark in / out"],
  ["X", "Clear in / out"],
  ["Ctrl + wheel", "Zoom the timeline"],
  ["+ / -", "Zoom the timeline"],
  ["Alt + click", "Select only the picture or only the sound"],
];

/* ------------------------------------------------------------------ start page */

const Home: React.FC<{
  onNew: () => void;
  onOpen: (id: string) => void;
  onNotice: Notice;
}> = ({ onNew, onOpen, onNotice }) => {
  const [list, setList] = useState<ProjectSummary[] | null>(null);
  const [asking, setAsking] = useState<string | null>(null);
  const refresh = useCallback(() => {
    bridge
      .listProjects()
      .then(setList)
      .catch((e) => {
        setList([]);
        onNotice("error", String(e));
      });
  }, [onNotice]);
  useEffect(refresh, [refresh]);
  return (
    <div className="flex-1 min-h-0 overflow-auto">
      <div>
        <h2 className="text-lg font-semibold">Video Edit</h2>
        <p className="text-xs text-zinc-500 mt-1 mb-5">Edit any video, picture or sound from your PC.</p>
        <div className="grid grid-cols-[repeat(auto-fill,minmax(210px,1fr))] gap-3">
          <button type="button" onClick={onNew} className="h-32 rounded-xl border-2 border-dashed border-[#33333d] hover:border-sky-500 flex flex-col items-center justify-center gap-2 text-sm">
            <Plus className="w-6 h-6 text-sky-400" /> New project
          </button>
          {list?.map((p) => (
            <div key={p.id} className="h-32 rounded-xl panel-elevated p-3 flex flex-col hover:border-sky-500 transition">
              <button type="button" onClick={() => onOpen(p.id)} className="flex-1 text-left min-h-0">
                <div className="text-sm font-medium truncate">{p.name}</div>
                <div className="text-[11px] text-zinc-500 mt-1">{formatDuration(p.duration)} - {p.clips} clips</div>
                <div className="text-[11px] text-zinc-500">{p.width}×{p.height}</div>
              </button>
              <div className="flex items-center justify-between text-[10px] text-zinc-500">
                {new Date(p.modified).toLocaleString()}
                {asking === p.id ? (
                  <span className="flex gap-2">
                    <button type="button" className="text-rose-400" onClick={() => bridge.deleteProject(p.id).then(refresh, (e) => onNotice("error", String(e)))}>Delete</button>
                    <button type="button" onClick={() => setAsking(null)}>Keep</button>
                  </span>
                ) : (
                  <button type="button" aria-label={`Delete ${p.name}`} title="Delete project (your media files stay)" onClick={() => setAsking(p.id)} className="hover:text-rose-400"><Trash2 className="w-3.5 h-3.5" /></button>
                )}
              </div>
            </div>
          ))}
        </div>
        {list?.length === 0 && <p className="text-xs text-zinc-500 mt-4">Projects you make are saved here automatically.</p>}
      </div>
    </div>
  );
};

/* ---------------------------------------------------------------------- editor */

export const Editor: React.FC<Props> = ({ initial, recordings, onOpenChange, onClose, onExported }) => {
  const { project, change, load, undo, redo, canUndo, canRedo } = useProject();
  const [open, setOpen] = useState(false);
  useEffect(() => {
    onOpenChange(open);
    return () => onOpenChange(false);
  }, [open, onOpenChange]);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [missing, setMissing] = useState<Set<string>>(new Set());
  const [time, setTime] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [zoom, setZoom] = useState(40);
  const [snapping, setSnapping] = useState(true);
  const [ripple, setRipple] = useState(false);
  const [razor, setRazor] = useState(false);
  const [marks, setMarks] = useState<[number | null, number | null]>([null, null]);
  const [menu, setMenu] = useState<MenuRequest | null>(null);
  const [version, setVersion] = useState(0);
  const [quality, setQuality] = useState(0.5);
  const [timelineH, setTimelineH] = useState(300);
  const [exporting, setExporting] = useState(false);
  const [help, setHelp] = useState(false);
  const [busy, setBusy] = useState("");
  const [saved, setSaved] = useState(true);
  const [notice, setNotice] = useState<{ type: "success" | "error"; text: string } | null>(null);
  const [silence, setSilence] = useState<{ db: number; min: number } | null>(null);
  const [engine, setEngine] = useState<Engine | null>(null);

  const timeline = useRef<TimelineHandle>(null);
  const clock = useRef<HTMLSpanElement>(null);
  const meter = useRef<HTMLDivElement>(null);
  const clipboard = useRef<M.Item[]>([]);
  const live = useRef({ project, selected, time, zoom });
  live.current = { project, selected, time: engine?.time ?? time, zoom };

  const say: Notice = useCallback((type, text) => setNotice({ type, text }), []);
  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(() => setNotice(null), notice.type === "error" ? 9000 : 3500);
    return () => clearTimeout(t);
  }, [notice]);

  useEffect(() => onSourcesChanged(() => setVersion((v) => v + 1)), []);
  useEffect(() => {
    if (open) project.media.filter((m) => !missing.has(m.id)).forEach(prepare);
  }, [open, project.media, missing]);

  /* ------------------------------------------------------------ preview engine */

  const attach = useCallback((canvas: HTMLCanvasElement | null) => {
    setEngine((old) => {
      if (old?.canvas === canvas) return old;
      old?.dispose();
      if (!canvas) return null;
      const find = (id: string) => live.current.project.media.find((m) => m.id === id);
      return new Engine(canvas, live.current.project, {
        picture: (id) => {
          const m = find(id);
          return m ? pictureUrl(m) : "";
        },
        sound: (id, stream) => {
          const m = find(id);
          return m ? soundUrl(m, stream) : "";
        },
        cube: cubeNow,
      });
    });
  }, []);

  useEffect(() => {
    if (!engine) return;
    let last = 0;
    engine.onPlaying = setPlaying;
    engine.onTime = (t) => {
      timeline.current?.showTime(t);
      if (clock.current) clock.current.textContent = formatTime(t, live.current.project.fps);
      if (meter.current) meter.current.style.transform = `scaleY(${engine.level()})`;
      // Panels do not need sixty updates a second while playing.
      const now = performance.now();
      if (!engine.playing || now - last > 120) {
        last = now;
        setTime(t);
      }
    };
  }, [engine]);

  useEffect(() => {
    if (!playing && engine) {
      setTime(engine.time);
      if (meter.current) meter.current.style.transform = "scaleY(0)";
    }
  }, [playing, engine]);

  useEffect(() => {
    engine?.setProject(project);
  }, [engine, project]);
  useEffect(() => engine?.invalidate(), [engine, version]);
  useEffect(() => {
    if (!engine) return;
    // A full 4K preview canvas would be wasted on a small window.
    engine.quality = Math.min(quality, 1920 / Math.max(project.width, project.height));
    engine.invalidate();
  }, [engine, quality, project.width, project.height]);

  const seek = useCallback((t: number) => engine?.seek(t), [engine]);

  /* ------------------------------------------------------------ project files */

  const savedProject = useRef<M.Project | null>(null);
  const saving = useRef<Promise<void>>(Promise.resolve());
  const save = useCallback(() => {
    const p = live.current.project;
    if (savedProject.current === p || !p.items.length && !p.media.length) return saving.current;
    // One write after another, so an older version can never land last.
    saving.current = saving.current.then(() =>
      bridge.saveProject(p).then(
        () => {
          savedProject.current = p;
          if (live.current.project === p) setSaved(true);
        },
        (e) => say("error", String(e))
      )
    );
    return saving.current;
  }, [say]);

  useEffect(() => {
    if (!open || savedProject.current === project) return;
    setSaved(false);
    const t = setTimeout(() => void save(), 800);
    return () => clearTimeout(t);
  }, [project, open, save]);

  const start = useCallback(
    (p: M.Project, gone: string[] = []) => {
      savedProject.current = p;
      load(p);
      setMissing(new Set(gone));
      setSelected(new Set());
      setMarks([null, null]);
      setTime(0);
      setSaved(true);
      setOpen(true);
      requestAnimationFrame(() => timeline.current?.fit());
    },
    [load]
  );

  const openProject = async (id: string) => {
    try {
      const [raw, gone] = await bridge.loadProject(id);
      start(M.upgradeProject(raw), gone);
      if (gone.length) say("error", `${gone.length} file(s) were moved or deleted. Use "find file" in the media list.`);
    } catch (e) {
      say("error", String(e));
    }
  };

  const leave = async () => {
    engine?.pause();
    await save();
    onClose();
  };

  /* ------------------------------------------------------------------ importing */

  const importPaths = useCallback(
    async (paths: string[]): Promise<M.Media[]> => {
      const known = live.current.project.media;
      const fresh = paths.filter((p) => !known.some((m) => m.path === p));
      const results = fresh.length ? await bridge.importFiles(fresh) : [];
      const errors = results.flatMap((r) => (r.error ? [r.error] : []));
      if (errors.length) say("error", errors.join("\n"));
      const media = results.flatMap((r) => (r.media ? [r.media] : []));
      if (media.length) change((p) => ({ ...p, media: [...p.media, ...media] }));
      return [...known.filter((m) => paths.includes(m.path)), ...media];
    },
    [change, say]
  );

  const add = useCallback(
    (media: M.Media[], at?: { track: M.Track | null; time: number }) => {
      const p = live.current.project;
      const empty = !p.items.length;
      let next = p;
      let t = at?.time ?? live.current.time;
      const ids: string[] = [];
      for (const m of media) {
        const r = M.addMedia(next, m, t, {
          videoTrack: at?.track?.kind === "video" ? at.track.id : [...next.tracks].reverse().find((x) => x.kind === "video")?.id,
          audioTrack: at?.track?.kind === "audio" ? at.track.id : undefined,
        });
        next = r.project;
        ids.push(...r.ids);
        t = Math.max(...next.items.filter((i) => r.ids.includes(i.id)).map(M.end));
      }
      if (!ids.length) return;
      change(() => next);
      setSelected(new Set(ids));
      if (empty) setTimeout(() => timeline.current?.fit(), 50);
    },
    [change]
  );

  const pickMedia = async () => {
    try {
      const paths = await bridge.pickFiles("media");
      if (!paths.length) return;
      const media = await importPaths(paths);
      // On an empty timeline the wish is clear: start editing this.
      if (!live.current.project.items.length) add(media, { track: null, time: 0 });
    } catch (e) {
      say("error", String(e));
    }
  };

  const begun = useRef(false);
  useEffect(() => {
    if (!initial || begun.current) return;
    begun.current = true;
    bridge
      .importFiles([initial.file_path])
      .then(([r]) => {
        if (!r.media) throw r.error;
        const fresh = M.newProject(initial.filename.replace(/\.[^.]+$/, ""));
        start(M.addMedia(fresh, r.media, 0).project);
        savedProject.current = null;
      })
      .catch((e) => {
        say("error", String(e));
        start(M.newProject());
      });
  }, [initial, start, say]);

  useEffect(() => {
    if (!open) return;
    const stop = getCurrentWebview().onDragDropEvent(async ({ payload }) => {
      if (payload.type !== "drop" || !payload.paths.length) return;
      const k = window.devicePixelRatio || 1;
      const spot = timeline.current?.locate(payload.position.x / k, payload.position.y / k);
      try {
        const media = await importPaths(payload.paths);
        if (spot) add(media, spot);
        else if (!live.current.project.items.length) add(media, { track: null, time: 0 });
      } catch (e) {
        say("error", String(e));
      }
    });
    return () => void stop.then((f) => f());
  }, [open, importPaths, add, say]);

  const relink = async (m: M.Media) => {
    try {
      const [path] = await bridge.pickFiles("media");
      if (!path) return;
      const [r] = await bridge.importFiles([path]);
      if (!r.media) throw r.error;
      const found = { ...r.media, id: m.id };
      if (found.kind !== m.kind) throw `This is ${found.kind}, but the missing file was ${m.kind}.`;
      forget(m);
      change((p) => ({ ...p, media: p.media.map((x) => (x.id === m.id ? found : x)) }));
      setMissing((s) => new Set([...s].filter((id) => id !== m.id)));
    } catch (e) {
      say("error", String(e));
    }
  };

  /* -------------------------------------------------------------------- actions */

  const act = useMemo(() => {
    const now = () => M.snapFrame(engine?.time ?? 0, live.current.project.fps);
    const sel = () => live.current.selected;
    const insert = (over: Partial<M.Item> & { kind: M.ItemKind }, length = 4) => {
      const t = now();
      const id = M.uid();
      change((p) => {
        const under = p.tracks.find((k) => k.kind === "video" && p.items.some((i) => i.trackId === k.id && i.start < t + length && M.end(i) > t));
        const [q, trackId] = M.freeTrack(p, "video", t, length, undefined, under?.id);
        return { ...q, items: [...q.items, M.newItem({ ...over, id, trackId, start: t, duration: length })] };
      });
      setSelected(new Set([id]));
    };
    return {
      insert,
      split: () =>
        change((p) => {
          const t = now();
          const touched = [...sel()].some((id) => p.items.some((i) => i.id === id && i.start < t && M.end(i) > t));
          return M.split(p, t, touched ? sel() : null);
        }),
      trimTo: (edge: "start" | "end") =>
        change((p) => {
          const t = now();
          const bottom = [...p.tracks].reverse();
          const under = p.items.filter((i) => i.start < t && M.end(i) > t);
          const i = under.find((x) => sel().has(x.id)) ?? bottom.flatMap((k) => under.filter((x) => x.trackId === k.id && M.isVisual(x)))[0] ?? under[0];
          return i ? M.trim(p, i.id, edge, t - (edge === "start" ? i.start : M.end(i)), true, sel().has(i.id) ? sel() : undefined) : p;
        }),
      remove: (close: boolean) => {
        change((p) => M.remove(p, sel(), close));
        setSelected(new Set());
      },
      copy: () => {
        const p = live.current.project;
        clipboard.current = p.items.filter((i) => sel().has(i.id));
      },
      paste: (at?: number, source?: M.Item[]) => {
        const items = source ?? clipboard.current;
        if (!items.length) return;
        const first = Math.min(...items.map((i) => i.start));
        const t = at ?? now();
        const links = new Map<string, string>();
        const ids = items.map(() => M.uid());
        change((p) => {
          let q = p;
          items.forEach((i, n) => {
            const start = M.snapFrame(i.start - first + t, p.fps);
            let trackId: string;
            [q, trackId] = M.freeTrack(q, M.isVisual(i) ? "video" : "audio", start, i.duration, i.trackId);
            if (i.linkId && !links.has(i.linkId)) links.set(i.linkId, M.uid());
            q = { ...q, items: [...q.items, { ...i, id: ids[n], start, trackId, linkId: links.get(i.linkId) ?? "" }] };
          });
          return q;
        });
        setSelected(new Set(ids));
      },
      link: () =>
        change((p) => {
          const items = p.items.filter((i) => sel().has(i.id));
          if (!items.length) return p;
          if (items.some((i) => i.linkId)) return M.patchItems(p, M.withLinks(p, sel()), () => ({ linkId: "" }));
          const linkId = M.uid();
          return items.length > 1 ? M.patchItems(p, sel(), () => ({ linkId })) : p;
        }),
      marker: () =>
        change((p) => {
          const t = now();
          return p.markers.some((m) => m.t === t) ? p : { ...p, markers: [...p.markers, { t, name: `Marker ${p.markers.length + 1}` }] };
        }),
      jump: (by: 1 | -1) => {
        const points = [...new Set(live.current.project.items.flatMap((i) => [i.start, M.end(i)]))].sort((a, b) => a - b);
        const t = engine?.time ?? 0;
        const next = by > 0 ? points.find((x) => x > t + 1e-3) : points.reverse().find((x) => x < t - 1e-3);
        if (next !== undefined) engine?.seek(next);
      },
    };
  }, [change, engine]);

  const duplicate = useCallback(() => {
    const p = live.current.project;
    const items = p.items.filter((i) => live.current.selected.has(i.id));
    if (items.length) act.paste(Math.max(...items.map(M.end)), items);
  }, [act]);

  const saveFrame = async () => {
    try {
      say("success", `Picture saved: ${await bridge.saveFrame(project, engine?.time ?? 0)}`);
    } catch (e) {
      say("error", String(e));
    }
  };

  /** Holds the current picture for two seconds and moves the rest along. */
  const freeze = async () => {
    const t = M.snapFrame(engine?.time ?? 0, project.fps);
    const clip = project.items.find((i) => selected.has(i.id) && i.kind === "video" && i.start < t && M.end(i) > t)
      ?? project.items.find((i) => i.kind === "video" && i.start < t && M.end(i) > t);
    if (!clip) return say("error", "Put the playhead over a video clip first.");
    setBusy("freeze");
    try {
      // Only this clip, untouched, so its own position and effects are not applied twice.
      const plain = M.newItem({ kind: "video", trackId: clip.trackId, start: 0, duration: clip.duration, mediaId: clip.mediaId, inPoint: clip.inPoint, speed: clip.speed, reversed: clip.reversed });
      const media = M.mediaOf(project, clip)!;
      const even = (v: number) => Math.max(16, Math.floor(v / 2) * 2);
      const path = await bridge.saveFrame(
        { ...project, name: `${media.name} freeze`, width: even(media.width), height: even(media.height), items: [plain] },
        t - clip.start
      );
      const [r] = await bridge.importFiles([path]);
      if (!r.media) throw r.error;
      const still = r.media;
      const hold = 2;
      change((p) => {
        let q = M.split({ ...p, media: [...p.media, still] }, t, null);
        q = { ...q, items: q.items.map((i) => (i.start >= t - 1e-3 && !M.isLocked(q, i) ? { ...i, start: i.start + hold } : i)) };
        const local = t - clip.start;
        const pose = Object.fromEntries((["x", "y", "scale", "rotation", "opacity"] as M.Prop[]).map((k) => [k, M.valueAt(clip, k, local)]));
        const item = M.newItem({ ...clip, ...pose, id: M.uid(), kind: "image", mediaId: still.id, name: "Freeze frame", start: t, duration: hold, inPoint: 0, speed: 1, reversed: false, linkId: "", keys: {}, animIn: { type: "none", duration: 0.5 }, animOut: { type: "none", duration: 0.5 }, transition: { type: "none", duration: 0.5 } });
        return { ...q, items: [...q.items, item] };
      });
    } catch (e) {
      say("error", String(e));
    } finally {
      setBusy("");
    }
  };

  const cutSilence = async () => {
    if (!silence) return;
    const audio = project.items.filter((i) => i.kind === "audio" && selected.has(i.id));
    setBusy("silence");
    try {
      // With microphone and system sound selected, only cut where both are quiet.
      let quiet: [number, number][] | null = null;
      for (const i of audio) {
        const m = M.mediaOf(project, i)!;
        const found = await bridge.silences(m.path, i.streamIndex, i.inPoint, i.duration * i.speed, silence.db, silence.min * i.speed);
        const ranges = M.silencesOnTimeline(i, found, 0.1 * i.speed);
        quiet = quiet
          ? quiet.flatMap(([a, b]) => ranges.flatMap(([c, d]): [number, number][] => (Math.min(b, d) - Math.max(a, c) > 0.05 ? [[Math.max(a, c), Math.min(b, d)]] : [])))
          : ranges;
      }
      const total = (quiet ?? []).reduce((s, [a, b]) => s + b - a, 0);
      if (!quiet?.length) say("success", "No silent parts were found with these settings.");
      else {
        const list = quiet;
        change((p) => M.cutRanges(p, list));
        setSelected(new Set());
        say("success", `Removed ${list.length} silent parts (${formatDuration(total)}).`);
      }
      setSilence(null);
    } catch (e) {
      say("error", String(e));
    } finally {
      setBusy("");
    }
  };

  const addCaptions = (list: M.Caption[]) => {
    if (!list.length) return say("error", "No captions were found.");
    change((p) => {
      const [q, trackId] = M.addTrack(p, "video");
      return {
        ...q,
        tracks: q.tracks.map((t) => (t.id === trackId ? { ...t, name: "Captions" } : t)),
        items: [...q.items, ...list.map((c) => M.captionItem(q, trackId, c))],
      };
    });
    say("success", `${list.length} captions added.`);
  };

  const importSrt = async () => {
    try {
      const [path] = await bridge.pickFiles("srt");
      if (path) addCaptions(M.parseSrt(await bridge.readText(path)));
    } catch (e) {
      say("error", String(e));
    }
  };

  const exportSrt = async () => {
    const list = project.items
      .filter((i) => i.kind === "text" && !i.disabled)
      .sort((a, b) => a.start - b.start)
      .map((i) => ({ start: i.start, end: M.end(i), text: i.text.content }));
    if (!list.length) return say("error", "There are no captions on the timeline.");
    try {
      say("success", `Saved: ${await bridge.saveSrt(project.name.replace(/[<>:"/\\|?*]/g, " ").trim() || "Captions", M.formatSrt(list))}`);
    } catch (e) {
      say("error", String(e));
    }
  };

  const transcribe = async () => {
    const item = project.items.find((i) => i.kind === "audio" && selected.has(i.id));
    if (!item) return say("error", "Select the audio clip with the speech first.");
    setBusy("captions");
    try {
      const srt = await bridge.transcribe(M.mediaOf(project, item)!.path, item.streamIndex);
      addCaptions(M.captionsForItem(item, M.parseSrt(srt)));
    } catch (e) {
      say("error", String(e));
    } finally {
      setBusy("");
    }
  };

  const speak = async (text: string, rate: number) => {
    setBusy("voice");
    try {
      add(await importPaths([await api.generateTtsVoiceover(text, rate)]));
    } catch (e) {
      say("error", String(e));
    } finally {
      setBusy("");
    }
  };

  /* ------------------------------------------------------------------ keyboard */

  const keys = useRef<(e: KeyboardEvent) => void>(() => {});
  keys.current = (e) => {
    const el = e.target as HTMLElement;
    const typing = el.tagName === "TEXTAREA" || el.tagName === "SELECT" || (el.tagName === "INPUT" && !["range", "checkbox"].includes((el as HTMLInputElement).type));
    if (e.key === "Escape") {
      if (menu) setMenu(null);
      else if (help) setHelp(false);
      else if (silence) setSilence(null);
      else if (razor) setRazor(false);
      return;
    }
    if (typing || exporting || !open || !engine) return;
    const ctrl = e.ctrlKey || e.metaKey;
    const step = 1 / project.fps;
    const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;
    const run = (fn: () => void) => {
      e.preventDefault();
      fn();
    };
    if (ctrl) {
      if (key === "z") return run(e.shiftKey ? redo : undo);
      if (key === "y") return run(redo);
      if (key === "b" || key === "k") return run(act.split);
      if (key === "c") return run(act.copy);
      if (key === "x") return run(() => (act.copy(), act.remove(false)));
      if (key === "v") return run(() => act.paste());
      if (key === "d") return run(duplicate);
      if (key === "l") return run(act.link);
      if (key === "s") return run(() => void save());
      if (key === "a") return run(() => setSelected(new Set(project.items.map((i) => i.id))));
      return;
    }
    const table: Record<string, () => void> = {
      " ": () => (engine.playing ? engine.pause() : engine.play()),
      k: () => (engine.playing ? engine.pause() : engine.play()),
      l: () => engine.play(engine.playing ? Math.min(4, engine.rate * 2) : 1),
      j: () => seek(engine.time - 1),
      ArrowLeft: () => (engine.pause(), seek(M.snapFrame(engine.time, project.fps) - (e.shiftKey ? 1 : step))),
      ArrowRight: () => (engine.pause(), seek(M.snapFrame(engine.time, project.fps) + (e.shiftKey ? 1 : step))),
      ArrowUp: () => act.jump(-1),
      ArrowDown: () => act.jump(1),
      Home: () => seek(0),
      End: () => seek(M.projectDuration(project)),
      s: act.split,
      q: () => act.trimTo("start"),
      w: () => act.trimTo("end"),
      Delete: () => act.remove(e.shiftKey),
      Backspace: () => act.remove(e.shiftKey),
      c: () => setRazor(true),
      v: () => setRazor(false),
      n: () => setSnapping(!snapping),
      m: act.marker,
      i: () => setMarks(([, b]) => [engine.time, b !== null && b <= engine.time ? null : b]),
      o: () => setMarks(([a]) => [a !== null && a >= engine.time ? null : a, engine.time]),
      x: () => setMarks([null, null]),
      "+": () => setZoom(M.clamp(zoom * 1.3, 0.5, 600)),
      "=": () => setZoom(M.clamp(zoom * 1.3, 0.5, 600)),
      "-": () => setZoom(M.clamp(zoom / 1.3, 0.5, 600)),
    };
    if (table[key]) run(table[key]);
  };
  useEffect(() => {
    const fn = (e: KeyboardEvent) => keys.current(e);
    window.addEventListener("keydown", fn);
    return () => window.removeEventListener("keydown", fn);
  }, []);
  useEffect(() => {
    if (!menu) return;
    const close = () => setMenu(null);
    window.addEventListener("pointerdown", close);
    return () => window.removeEventListener("pointerdown", close);
  }, [menu]);

  /* ---------------------------------------------------------------------- view */

  const toast = notice && (
    <div role="status" onClick={() => setNotice(null)} className={`fixed bottom-6 left-1/2 -translate-x-1/2 z-[90] max-w-xl rounded-lg px-4 py-2.5 text-xs shadow-2xl whitespace-pre-line break-words cursor-pointer border ${notice.type === "error" ? "bg-[#3b1219] border-rose-500/50 text-rose-100" : "bg-[#0f2a22] border-emerald-500/50 text-emerald-100"}`}>
      {notice.text}
    </div>
  );

  if (!open) {
    return (
      <div className="flex-1 min-h-0 flex flex-col">
        {initial ? (
          <div className="flex-1 flex items-center justify-center text-sm text-zinc-400">Opening...</div>
        ) : (
          <Home onNew={() => start(M.newProject())} onOpen={openProject} onNotice={say} />
        )}
        {toast}
      </div>
    );
  }

  const length = M.projectDuration(project);
  const items = project.items.filter((i) => selected.has(i.id));
  const hasAudio = items.some((i) => i.kind === "audio");
  const range: [number, number] | null =
    marks[0] !== null || marks[1] !== null ? [marks[0] ?? 0, Math.min(length, marks[1] ?? length)] : null;
  /** File at the playhead whose preview copy is still being made. */
  const unready = project.items
    .filter((i) => i.kind === "video" && i.start <= time && M.end(i) > time)
    .map((i) => project.media.find((m) => m.id === i.mediaId))
    .find((m) => m && !missing.has(m.id) && !failureOf(m) && !pictureUrl(m));
  const icon = "w-4 h-4";
  const menuItem = (label: string, fn: () => void, hint = "", disabled = false) => (
    <button key={label} type="button" disabled={disabled} onPointerDown={(e) => e.stopPropagation()} onClick={() => (setMenu(null), fn())} className="w-full flex justify-between gap-6 px-3 py-1.5 text-[11px] text-left text-zinc-200 hover:bg-sky-600 disabled:opacity-30 disabled:hover:bg-transparent">
      {label}
      <span className="text-zinc-500">{hint}</span>
    </button>
  );

  return (
    <div className="fixed inset-0 z-50 bg-[#0b0b0d] text-zinc-200 flex flex-col" onContextMenu={(e) => e.preventDefault()}>
      {/* Top bar */}
      <div className="h-11 shrink-0 flex items-center gap-1 px-2 border-b border-[#242429] bg-[#131316]">
        <IconButton label="Close editor" onClick={() => void leave()}><ArrowLeft className={icon} /></IconButton>
        <input aria-label="Project name" value={project.name} onChange={(e) => change((p) => ({ ...p, name: e.target.value }), "name")} className="bg-transparent text-sm font-medium px-2 py-1 rounded hover:bg-[#1e1e23] w-56" />
        <span className="text-[10px] text-zinc-500 w-14">{saved ? "Saved" : "Saving..."}</span>
        <IconButton label="Undo (Ctrl+Z)" disabled={!canUndo} onClick={undo}><Undo2 className={icon} /></IconButton>
        <IconButton label="Redo (Ctrl+Y)" disabled={!canRedo} onClick={redo}><Redo2 className={icon} /></IconButton>
        <div className="flex-1" />
        <IconButton label="Save this picture" onClick={() => void saveFrame()}><Camera className={icon} /></IconButton>
        <IconButton label="Keyboard shortcuts" onClick={() => setHelp(true)}><Keyboard className={icon} /></IconButton>
        <button type="button" onClick={() => (engine?.pause(), setExporting(true))} disabled={!length} className="btn-primary rounded-lg px-4 py-1.5 text-xs font-semibold flex items-center gap-1.5 disabled:opacity-40 ml-1">
          <Download className="w-3.5 h-3.5" /> Export
        </button>
      </div>

      {/* Panels */}
      <div className="flex-1 min-h-0 flex">
        <MediaPanel
          project={project}
          recordings={recordings}
          missing={missing}
          busy={busy}
          version={version}
          onImport={() => void pickMedia()}
          onImportPath={(p) => void importPaths([p]).then((m) => add(m, live.current.project.items.length ? undefined : { track: null, time: 0 }))}
          onAdd={(m) => add([m])}
          onDrop={(m, x, y) => {
            const spot = timeline.current?.locate(x, y);
            if (spot) add([m], spot);
          }}
          onRemove={(m) => {
            const used = project.items.filter((i) => i.mediaId === m.id).length;
            if (used) return say("error", `"${m.name}" is still used by ${used} clip(s) on the timeline.`);
            change((p) => ({ ...p, media: p.media.filter((x) => x.id !== m.id) }));
          }}
          onRelink={(m) => void relink(m)}
          onText={(s: (typeof TEXT_STYLES)[number]) => {
            const k = Math.min(project.width, project.height) / 1080;
            act.insert({
              kind: "text", name: s.name, color: s.color, y: Math.round((s.y ?? 0) * project.height),
              text: { ...M.DEFAULT_TEXT, ...s.text, size: Math.round((s.text.size ?? 90) * k), strokeWidth: (s.text.strokeWidth ?? 0) * k, shadow: (s.text.shadow ?? 0) * k },
              animIn: { type: s.anim ?? "none", duration: 0.5 },
            });
          }}
          onElement={(item, name) => act.insert({ ...item, name })}
          onImportSrt={() => void importSrt()}
          onExportSrt={() => void exportSrt()}
          onTranscribe={() => void transcribe()}
          onSpeak={(t, r) => void speak(t, r)}
        />
        <div className="flex-1 min-w-0 flex flex-col">
          <Preview project={project} engine={engine} time={time} playing={playing} selected={selected} onSelect={setSelected} change={change}>
            <canvas ref={attach} className="block w-full h-full bg-black" />
            {unready && (
              <div role="status" className="absolute left-1/2 top-3 -translate-x-1/2 rounded-full bg-black/75 px-3 py-1 text-[11px] text-zinc-200 pointer-events-none">
                Preparing the preview of {unready.name}...
              </div>
            )}
          </Preview>
          <div className="h-10 shrink-0 flex items-center justify-center gap-1 border-t border-[#1f1f24] bg-[#111114] relative px-2">
            <span className="absolute left-3 text-[11px] font-mono text-zinc-400">
              <span ref={clock} data-testid="clock" className="text-white">{formatTime(time, project.fps)}</span> / {formatTime(length, project.fps)}
            </span>
            <IconButton label="Start" onClick={() => seek(0)}><ChevronsLeft className={icon} /></IconButton>
            <IconButton label="Previous cut" onClick={() => act.jump(-1)}><SkipBack className={icon} /></IconButton>
            <button type="button" aria-label={playing ? "Pause" : "Play"} onClick={() => (playing ? engine?.pause() : engine?.play())} className="w-8 h-8 rounded-full bg-white text-black flex items-center justify-center">
              {playing ? <Pause className="w-4 h-4" fill="currentColor" /> : <Play className="w-4 h-4 ml-0.5" fill="currentColor" />}
            </button>
            <IconButton label="Next cut" onClick={() => act.jump(1)}><SkipForward className={icon} /></IconButton>
            <IconButton label="End" onClick={() => seek(length)}><ChevronsRight className={icon} /></IconButton>
            <div className="absolute right-3 flex items-center gap-2">
              <div title="Loudness" className="w-1.5 h-6 bg-[#26262e] rounded overflow-hidden"><div ref={meter} className="w-full h-full origin-bottom bg-emerald-400" style={{ transform: "scaleY(0)" }} /></div>
              <select aria-label="Preview quality" title="Preview quality (exports are always full quality)" value={quality} onChange={(e) => setQuality(+e.target.value)} className="control-input rounded text-[10px] px-1 py-0.5">
                {[[1, "Full"], [0.5, "1/2"], [0.25, "1/4"]].map(([v, l]) => <option key={v} value={v} className="bg-[#19191e]">{l}</option>)}
              </select>
            </div>
          </div>
        </div>
        <div className="w-72 shrink-0 border-l border-[#242429] bg-[#111114] overflow-y-auto">
          <Inspector project={project} selected={selected} time={time} change={change} onSeek={seek} onNotice={say} />
        </div>
      </div>

      {/* Timeline */}
      <div className="h-1 cursor-ns-resize bg-[#242429] hover:bg-sky-500" onPointerDown={(e) => drag(e, (_x, dy) => setTimelineH(M.clamp(timelineH - dy, 140, window.innerHeight - 320)))} />
      <div className="shrink-0 flex flex-col" style={{ height: timelineH }}>
        <div className="h-9 shrink-0 flex items-center gap-0.5 px-2 border-b border-[#242429] bg-[#131316]">
          <IconButton label="Select tool (V)" active={!razor} onClick={() => setRazor(false)}><MousePointer2 className={icon} /></IconButton>
          <IconButton label="Razor tool: click a clip to cut it (C)" active={razor} onClick={() => setRazor(true)}><Scissors className={icon} /></IconButton>
          <span className="w-px h-5 bg-[#2a2a31] mx-1" />
          <IconButton label="Cut at the playhead (S)" onClick={act.split}><Scissors className={icon} /> Cut</IconButton>
          <IconButton label="Delete (Del)" disabled={!items.length} onClick={() => act.remove(false)}><Trash2 className={icon} /></IconButton>
          <IconButton label="Delete and close the gap (Shift+Del)" disabled={!items.length} onClick={() => act.remove(true)}><Trash2 className={icon} /> Ripple</IconButton>
          <IconButton label="Link or unlink picture and sound (Ctrl+L)" disabled={!items.length} onClick={act.link}>
            {items.some((i) => i.linkId) ? <><Unlink2 className={icon} /> Unlink</> : <><Link2 className={icon} /> Link</>}
          </IconButton>
          <IconButton label="Freeze this picture for 2 seconds" disabled={!!busy || !length} onClick={() => void freeze()}><Snowflake className={icon} /></IconButton>
          <IconButton label="Remove silent parts of the selected audio" disabled={!hasAudio || !!busy} onClick={() => setSilence({ db: -40, min: 0.6 })}><VolumeX className={icon} /> Silence</IconButton>
          <IconButton label="Add marker (M)" onClick={act.marker}><Flag className={icon} /></IconButton>
          <span className="w-px h-5 bg-[#2a2a31] mx-1" />
          <IconButton label="Snapping (N)" active={snapping} onClick={() => setSnapping(!snapping)}><Magnet className={icon} /></IconButton>
          <IconButton label="Ripple trim: later clips follow when you trim" active={ripple} onClick={() => setRipple(!ripple)}>Ripple trim</IconButton>
          <div className="flex-1" />
          {range && <button type="button" title="Clear in/out (X)" onClick={() => setMarks([null, null])} className="text-[10px] font-mono text-amber-300 px-2">{formatTime(range[0], project.fps)} - {formatTime(range[1], project.fps)} ✕</button>}
          <IconButton label="Zoom out (-)" onClick={() => setZoom(M.clamp(zoom / 1.4, 0.5, 600))}><ZoomOut className={icon} /></IconButton>
          <input type="range" aria-label="Timeline zoom" min={Math.log(0.5)} max={Math.log(600)} step={0.01} value={Math.log(zoom)} onChange={(e) => setZoom(Math.exp(+e.target.value))} className="w-24" />
          <IconButton label="Zoom in (+)" onClick={() => setZoom(M.clamp(zoom * 1.4, 0.5, 600))}><ZoomIn className={icon} /></IconButton>
          <IconButton label="Show everything" onClick={() => timeline.current?.fit()}><Maximize className={icon} /></IconButton>
        </div>
        <Timeline
          ref={timeline}
          project={project}
          selected={selected}
          zoom={zoom}
          snapping={snapping}
          ripple={ripple}
          razor={razor}
          version={version}
          playing={playing}
          currentTime={() => engine?.time ?? 0}
          onZoom={setZoom}
          onSelect={setSelected}
          onSeek={seek}
          onMenu={setMenu}
          change={change}
        />
      </div>

      {menu && (
        <div role="menu" className="fixed z-[75] min-w-52 py-1 rounded-lg bg-[#1a1a1f] border border-[#33333d] shadow-2xl" style={{ left: Math.min(menu.x, window.innerWidth - 230), top: Math.min(menu.y, window.innerHeight - 330) }}>
          {menu.itemId ? (
            <>
              {menuItem("Cut at the playhead", act.split, "S")}
              {menuItem("Copy", act.copy, "Ctrl+C")}
              {menuItem("Duplicate", duplicate, "Ctrl+D")}
              {menuItem(items.some((i) => i.linkId) ? "Unlink picture and sound" : "Link selected clips", act.link, "Ctrl+L")}
              {menuItem("Freeze this picture", () => void freeze())}
              {menuItem("Remove silent parts", () => setSilence({ db: -40, min: 0.6 }), "", !hasAudio)}
              {menuItem(items.every((i) => i.disabled) ? "Turn on" : "Turn off", () => change((p) => M.patchItems(p, selected, () => ({ disabled: !items.every((i) => i.disabled) }))))}
              {menuItem("Export only this part", () => (setMarks([Math.min(...items.map((i) => i.start)), Math.max(...items.map(M.end))]), engine?.pause(), setExporting(true)))}
              {menuItem("Delete", () => act.remove(false), "Del")}
              {menuItem("Delete and close the gap", () => act.remove(true), "Shift+Del")}
            </>
          ) : (
            <>
              {menuItem("Paste at the playhead", () => act.paste(), "Ctrl+V", !clipboard.current.length)}
              {menuItem("Close this gap", () => menu.gap && change((p) => M.closeGap(p, ...menu.gap!)), "", !menu.gap)}
              {menuItem("Select everything", () => setSelected(new Set(project.items.map((i) => i.id))), "Ctrl+A")}
              {menuItem("Import media", () => void pickMedia())}
            </>
          )}
        </div>
      )}

      {silence && (
        <div role="dialog" aria-label="Remove silence" className="fixed inset-0 z-[80] bg-black/60 flex items-center justify-center">
          <div className="w-80 panel-elevated rounded-xl p-4 space-y-3 text-[11px] text-zinc-400">
            <h3 className="text-sm font-semibold text-white">Remove silent parts</h3>
            <label className="block">Quieter than {silence.db} dB
              <input type="range" min={-60} max={-20} step={1} value={silence.db} onChange={(e) => setSilence({ ...silence, db: +e.target.value })} className="w-full" />
            </label>
            <label className="block">For at least {silence.min.toFixed(1)} s
              <input type="range" min={0.2} max={3} step={0.1} value={silence.min} onChange={(e) => setSilence({ ...silence, min: +e.target.value })} className="w-full" />
            </label>
            <p className="text-[10px] text-zinc-500">Those moments are cut from all unlocked tracks, so everything stays in sync.</p>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setSilence(null)} className="btn-ghost rounded px-3 py-1.5">Cancel</button>
              <button type="button" disabled={!!busy} onClick={() => void cutSilence()} className="btn-primary rounded px-3 py-1.5 font-semibold disabled:opacity-50">{busy ? "Listening..." : "Remove"}</button>
            </div>
          </div>
        </div>
      )}

      {help && (
        <div role="dialog" aria-label="Keyboard shortcuts" className="fixed inset-0 z-[80] bg-black/60 flex items-center justify-center" onClick={() => setHelp(false)}>
          <div className="panel-elevated rounded-xl p-5 grid grid-cols-2 gap-x-8 gap-y-1.5 text-[11px]" onClick={(e) => e.stopPropagation()}>
            {SHORTCUTS.map(([k, v]) => (
              <div key={k} className="flex justify-between gap-6"><span className="font-mono text-white">{k}</span><span className="text-zinc-400">{v}</span></div>
            ))}
          </div>
        </div>
      )}

      {exporting && <ExportDialog project={project} range={range} onClose={() => setExporting(false)} onExported={onExported} />}
      {toast}
    </div>
  );
};
