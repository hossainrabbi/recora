/**
 * The editor's project: types, time-based maths and every timeline operation as a pure function.
 *
 * `src-tauri/src/editor/model.rs` has the same formulas for the export. Keep the two in step: what
 * the preview shows has to be what the export produces.
 */

export type Ease = "linear" | "easeIn" | "easeOut" | "easeInOut" | "hold";
export type Prop = "x" | "y" | "scale" | "rotation" | "opacity" | "volume";
export type ItemKind = "video" | "image" | "text" | "solid" | "region" | "adjust" | "audio";

/** `t` is seconds from the item's start; it can lie outside the item after trimming. */
export interface Keyframe {
  t: number;
  v: number;
  ease: Ease;
}

export interface Animation {
  type: string;
  duration: number;
}

export interface Grade {
  preset: string;
  exposure: number;
  contrast: number;
  saturation: number;
  temperature: number;
  tint: number;
  hue: number;
  shadows: number;
  highlights: number;
  gamma: number;
  lutPath: string;
  lutAmount: number;
}

export interface Effects {
  blur: number;
  sharpen: number;
  vignette: number;
  grain: number;
  chroma: boolean;
  chromaColor: string;
  chromaSimilarity: number;
  chromaSmooth: number;
  chromaSpill: number;
}

export interface Mask {
  shape: "none" | "rect" | "ellipse";
  x: number;
  y: number;
  w: number;
  h: number;
  feather: number;
  radius: number;
  invert: boolean;
}

export interface TextStyle {
  content: string;
  font: string;
  size: number;
  bold: boolean;
  italic: boolean;
  align: "left" | "center" | "right";
  strokeColor: string;
  strokeWidth: number;
  background: string;
  backgroundOpacity: number;
  shadow: number;
  spacing: number;
  lineHeight: number;
  maxWidth: number;
}

export interface Item {
  id: string;
  trackId: string;
  kind: ItemKind;
  name: string;
  mediaId: string;
  streamIndex: number;
  start: number;
  duration: number;
  inPoint: number;
  speed: number;
  reversed: boolean;
  disabled: boolean;
  /** Items with the same link move, cut and trim together (a video and its sound). */
  linkId: string;
  x: number;
  y: number;
  scale: number;
  rotation: number;
  opacity: number;
  volume: number;
  flipH: boolean;
  flipV: boolean;
  boxW: number;
  boxH: number;
  color: string;
  region: "blur" | "pixelate" | "spotlight";
  strength: number;
  crop: { l: number; t: number; r: number; b: number };
  blend: string;
  mask: Mask;
  fx: Effects;
  grade: Grade;
  audioFx: { denoise: boolean; bass: number; treble: number };
  fadeIn: number;
  fadeOut: number;
  animIn: Animation;
  animOut: Animation;
  transition: Animation;
  text: TextStyle;
  keys: Partial<Record<Prop, Keyframe[]>>;
}

export interface Track {
  id: string;
  kind: "video" | "audio";
  name: string;
  hidden: boolean;
  muted: boolean;
  solo: boolean;
  locked: boolean;
  duck: boolean;
  volume: number;
}

export interface AudioStream {
  index: number;
  title: string;
  channels: number;
  codec: string;
}

export interface Media {
  id: string;
  path: string;
  name: string;
  kind: "video" | "image" | "audio";
  duration: number;
  width: number;
  height: number;
  fps: number;
  codec: string;
  colorSpace: string;
  audioStreams: AudioStream[];
  needsProxy: boolean;
  slowSeek?: boolean;
}

export interface Marker {
  t: number;
  name: string;
}

export interface Project {
  id: string;
  name: string;
  width: number;
  height: number;
  fps: number;
  background: string;
  masterVolume: number;
  media: Media[];
  /** Top to bottom as shown in the timeline; the first video track is in front. */
  tracks: Track[];
  items: Item[];
  markers: Marker[];
}

export const uid = (): string => crypto.randomUUID();

const NONE: Animation = { type: "none", duration: 0.5 };

export const DEFAULT_GRADE: Grade = {
  preset: "none",
  exposure: 0,
  contrast: 0,
  saturation: 0,
  temperature: 0,
  tint: 0,
  hue: 0,
  shadows: 0,
  highlights: 0,
  gamma: 1,
  lutPath: "",
  lutAmount: 1,
};

export const DEFAULT_FX: Effects = {
  blur: 0,
  sharpen: 0,
  vignette: 0,
  grain: 0,
  chroma: false,
  chromaColor: "#00ff00",
  chromaSimilarity: 0.3,
  chromaSmooth: 0.1,
  chromaSpill: 0.5,
};

export const DEFAULT_MASK: Mask = {
  shape: "none",
  x: 0.5,
  y: 0.5,
  w: 0.7,
  h: 0.7,
  feather: 0,
  radius: 0,
  invert: false,
};

export const DEFAULT_TEXT: TextStyle = {
  content: "Your text",
  font: "Segoe UI",
  size: 90,
  bold: true,
  italic: false,
  align: "center",
  strokeColor: "#000000",
  strokeWidth: 0,
  background: "#000000",
  backgroundOpacity: 0,
  shadow: 0,
  spacing: 0,
  lineHeight: 1.2,
  maxWidth: 0,
};

export function newItem(over: Partial<Item> & Pick<Item, "kind" | "trackId" | "start" | "duration">): Item {
  return {
    id: uid(),
    name: "",
    mediaId: "",
    streamIndex: 0,
    inPoint: 0,
    speed: 1,
    reversed: false,
    disabled: false,
    linkId: "",
    x: 0,
    y: 0,
    scale: 1,
    rotation: 0,
    opacity: 1,
    volume: 1,
    flipH: false,
    flipV: false,
    boxW: 0,
    boxH: 0,
    color: "#ffffff",
    region: "blur",
    strength: 20,
    crop: { l: 0, t: 0, r: 0, b: 0 },
    blend: "normal",
    mask: { ...DEFAULT_MASK },
    fx: { ...DEFAULT_FX },
    grade: { ...DEFAULT_GRADE },
    audioFx: { denoise: false, bass: 0, treble: 0 },
    fadeIn: 0,
    fadeOut: 0,
    animIn: { ...NONE },
    animOut: { ...NONE },
    transition: { ...NONE },
    text: { ...DEFAULT_TEXT },
    keys: {},
    ...over,
  };
}

export function newTrack(kind: Track["kind"], name: string): Track {
  return { id: uid(), kind, name, hidden: false, muted: false, solo: false, locked: false, duck: false, volume: 1 };
}

export function newProject(name = "Untitled project"): Project {
  return {
    id: uid(),
    name,
    width: 1920,
    height: 1080,
    fps: 30,
    background: "#000000",
    masterVolume: 1,
    media: [],
    tracks: [newTrack("video", "V2"), newTrack("video", "V1"), newTrack("audio", "A1"), newTrack("audio", "A2")],
    items: [],
    markers: [],
  };
}

/** Fills in settings that did not exist yet when an older project was saved. */
export function upgradeProject(raw: Project): Project {
  const base = newProject();
  return {
    ...base,
    ...raw,
    tracks: raw.tracks.map((t) => ({ ...newTrack(t.kind, t.name), ...t })),
    items: raw.items.map((i) => {
      const d = newItem(i);
      return {
        ...d,
        ...i,
        fx: { ...d.fx, ...i.fx },
        grade: { ...d.grade, ...i.grade },
        mask: { ...d.mask, ...i.mask },
        text: { ...d.text, ...i.text },
        audioFx: { ...d.audioFx, ...i.audioFx },
      };
    }),
  };
}

/* ------------------------------------------------------------------ evaluation */

const TOUCHING = 0.02;
export const EPS = 1e-6;

export const end = (i: Item): number => i.start + i.duration;
export const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));
export const projectDuration = (p: Project): number => p.items.reduce((m, i) => Math.max(m, end(i)), 0);
export const snapFrame = (t: number, fps: number): number => Math.round(t * fps) / fps;
export const isVisual = (i: Item): boolean => i.kind !== "audio";
export const mediaOf = (p: Project, i: Item): Media | undefined => p.media.find((m) => m.id === i.mediaId);

export function applyEase(ease: Ease, p: number): number {
  switch (ease) {
    case "easeIn":
      return p * p;
    case "easeOut":
      return 1 - (1 - p) * (1 - p);
    case "easeInOut":
      return p * p * (3 - 2 * p);
    case "hold":
      return 0;
    default:
      return p;
  }
}

export function curve(keys: Keyframe[], t: number): number {
  if (t <= keys[0].t) return keys[0].v;
  for (let i = 0; i + 1 < keys.length; i++) {
    const a = keys[i];
    const b = keys[i + 1];
    if (t < b.t) return a.v + (b.v - a.v) * applyEase(a.ease, (t - a.t) / Math.max(1e-6, b.t - a.t));
  }
  return keys[keys.length - 1].v;
}

export function valueAt(item: Item, prop: Prop, t: number): number {
  const keys = item.keys[prop];
  return keys && keys.length ? curve(keys, t) : item[prop];
}

export function transitionLength(item: Item): number {
  return item.transition.type === "none" ? 0 : clamp(item.transition.duration, 0, item.duration);
}

export const previousItem = (p: Project, item: Item): Item | undefined =>
  p.items.find((o) => o.id !== item.id && o.trackId === item.trackId && Math.abs(end(o) - item.start) < TOUCHING);

export const nextItem = (p: Project, item: Item): Item | undefined =>
  p.items.find((o) => o.id !== item.id && o.trackId === item.trackId && Math.abs(end(item) - o.start) < TOUCHING);

/** The transition starting at this item's end; the item keeps running underneath it. */
export function tailOf(p: Project, item: Item): Animation | null {
  const next = nextItem(p, item);
  const duration = next && !next.disabled ? transitionLength(next) : 0;
  return next && duration > 0 ? { type: next.transition.type, duration } : null;
}

export interface Pose {
  x: number;
  y: number;
  scale: number;
  rotation: number;
  opacity: number;
  wipeL: number;
  wipeR: number;
}

function enter(type: string, progress: number, w: number, h: number, o: Pose): void {
  const p = clamp(progress, 0, 1);
  const e = 1 - Math.pow(1 - p, 3);
  switch (type) {
    case "fade":
    case "dissolve":
      o.opacity *= p;
      break;
    case "fadeBlack":
      o.opacity *= Math.max(0, p * 2 - 1);
      break;
    case "slideLeft":
    case "pushLeft":
      o.x += w * (1 - e);
      break;
    case "slideRight":
    case "pushRight":
      o.x -= w * (1 - e);
      break;
    case "slideUp":
      o.y += h * (1 - e);
      break;
    case "slideDown":
      o.y -= h * (1 - e);
      break;
    case "zoomIn":
      o.scale *= 0.5 + 0.5 * e;
      o.opacity *= p;
      break;
    case "zoomOut":
      o.scale *= 1.6 - 0.6 * e;
      o.opacity *= p;
      break;
    case "spin":
      o.rotation -= 180 * (1 - e);
      o.scale *= 0.2 + 0.8 * e;
      o.opacity *= p;
      break;
    case "wipe":
      o.wipeR = 1 - e;
      break;
  }
}

function leave(type: string, progress: number, w: number, h: number, o: Pose): void {
  const p = clamp(progress, 0, 1);
  const e = p * p * p;
  switch (type) {
    case "fade":
      o.opacity *= 1 - p;
      break;
    case "slideLeft":
      o.x -= w * e;
      break;
    case "slideRight":
      o.x += w * e;
      break;
    case "slideUp":
      o.y -= h * e;
      break;
    case "slideDown":
      o.y += h * e;
      break;
    case "zoomIn":
      o.scale *= 1 + 0.6 * e;
      o.opacity *= 1 - p;
      break;
    case "zoomOut":
      o.scale *= 1 - 0.5 * e;
      o.opacity *= 1 - p;
      break;
    case "spin":
      o.rotation += 180 * e;
      o.scale *= 1 - 0.8 * e;
      o.opacity *= 1 - p;
      break;
    case "wipe":
      o.wipeL = e;
      break;
  }
}

export function poseAt(p: Project, item: Item, time: number): Pose | null {
  const t = time - item.start;
  const tail = tailOf(p, item);
  if (t < -EPS || t >= item.duration + (tail?.duration ?? 0) - EPS) return null;
  const o: Pose = {
    x: valueAt(item, "x", t),
    y: valueAt(item, "y", t),
    scale: valueAt(item, "scale", t),
    rotation: valueAt(item, "rotation", t),
    opacity: clamp(valueAt(item, "opacity", t), 0, 1),
    wipeL: 0,
    wipeR: 0,
  };
  const entering = transitionLength(item);
  if (entering > 0) {
    if (t < entering) enter(item.transition.type, t / entering, p.width, p.height, o);
  } else if (item.animIn.duration > 0 && t < item.animIn.duration) {
    enter(item.animIn.type, t / item.animIn.duration, p.width, p.height, o);
  }
  if (tail) {
    if (t >= item.duration) {
      const q = (t - item.duration) / tail.duration;
      const e = 1 - Math.pow(1 - q, 3);
      if (tail.type === "fadeBlack") o.opacity *= Math.max(0, 1 - q * 2);
      if (tail.type === "pushLeft") o.x -= p.width * e;
      if (tail.type === "pushRight") o.x += p.width * e;
    }
  } else if (item.animOut.duration > 0) {
    const left = item.duration - t;
    if (left < item.animOut.duration) {
      leave(item.animOut.type, 1 - left / item.animOut.duration, p.width, p.height, o);
    }
  }
  return o;
}

export function gainAt(p: Project, item: Item, time: number): number {
  const t = time - item.start;
  const tail = tailOf(p, item)?.duration ?? 0;
  if (t < 0 || t >= item.duration + tail) return 0;
  let gain = Math.max(0, valueAt(item, "volume", t));
  const entering = transitionLength(item);
  if (entering > 0 && t < entering) gain *= Math.sin((t / entering) * (Math.PI / 2));
  if (tail > 0 && t >= item.duration) gain *= Math.cos(((t - item.duration) / tail) * (Math.PI / 2));
  if (item.fadeIn > 0 && t < item.fadeIn) gain *= t / item.fadeIn;
  if (tail <= 0 && item.fadeOut > 0 && item.duration - t < item.fadeOut) {
    gain *= Math.max(0, (item.duration - t) / item.fadeOut);
  }
  return gain;
}

/** Source position shown at timeline time `time`. */
export function sourceTime(item: Item, time: number): number {
  const t = time - item.start;
  return item.inPoint + (item.reversed ? item.duration - t : t) * item.speed;
}

export function fittedSize(p: Project, w: number, h: number): [number, number] {
  const k = Math.min(p.width / Math.max(1, w), p.height / Math.max(1, h));
  return [w * k, h * k];
}

/* ------------------------------------------------------------------ editing */

const MIN_FRAMES = 1;
export const minDuration = (p: Project): number => MIN_FRAMES / p.fps;

/** Adds everything linked to the given items. */
export function withLinks(p: Project, ids: Iterable<string>): Set<string> {
  const set = new Set(ids);
  const links = new Set(p.items.filter((i) => set.has(i.id) && i.linkId).map((i) => i.linkId));
  for (const i of p.items) if (i.linkId && links.has(i.linkId)) set.add(i.id);
  return set;
}

export const isLocked = (p: Project, i: Item): boolean => !!p.tracks.find((t) => t.id === i.trackId)?.locked;

export function patchItems(p: Project, ids: Iterable<string>, patch: (i: Item) => Partial<Item>): Project {
  const set = new Set(ids);
  return { ...p, items: p.items.map((i) => (set.has(i.id) ? { ...i, ...patch(i) } : i)) };
}

const shiftKeys = (keys: Item["keys"], by: number): Item["keys"] =>
  Object.fromEntries(Object.entries(keys).map(([k, list]) => [k, list!.map((f) => ({ ...f, t: f.t + by }))]));

/** Cuts one item in two at `time`. */
function splitItem(i: Item, time: number): [Item, Item] {
  const left = time - i.start;
  const right = i.duration - left;
  const a: Item = {
    ...i,
    duration: left,
    inPoint: i.reversed ? i.inPoint + right * i.speed : i.inPoint,
    fadeOut: 0,
    animOut: { ...i.animOut, type: "none" },
  };
  const b: Item = {
    ...i,
    id: uid(),
    start: time,
    duration: right,
    inPoint: i.reversed ? i.inPoint : i.inPoint + left * i.speed,
    fadeIn: 0,
    animIn: { ...i.animIn, type: "none" },
    transition: { ...i.transition, type: "none" },
    keys: shiftKeys(i.keys, -left),
  };
  return [a, b];
}

/**
 * Cuts items at `time`. `ids` null cuts everything under the playhead on unlocked tracks. Only the
 * given items are cut: selecting a clip already includes what is linked to it, and someone who
 * selected just the sound wants just the sound.
 */
export function split(p: Project, time: number, ids: Set<string> | null): Project {
  const min = minDuration(p) - EPS;
  const inside = (i: Item) => time - i.start >= min && end(i) - time >= min;
  const cuts = (i: Item) => inside(i) && !isLocked(p, i) && (!ids || ids.has(i.id));
  // Both halves of a linked pair must stay linked to each other, not to the other side. When only
  // one of the pair is cut, all parts keep the same link and still move together.
  const links = new Map<string, string>();
  const whole = new Set(p.items.filter((i) => inside(i) && !cuts(i)).map((i) => i.linkId));
  let changed = false;
  const items = p.items.flatMap((i) => {
    if (!cuts(i)) return [i];
    changed = true;
    const [a, b] = splitItem(i, time);
    if (i.linkId && !whole.has(i.linkId)) {
      if (!links.has(i.linkId)) links.set(i.linkId, uid());
      b.linkId = links.get(i.linkId)!;
    }
    return [a, b];
  });
  return changed ? { ...p, items } : p;
}

export function remove(p: Project, ids: Iterable<string>, ripple: boolean): Project {
  const set = new Set(ids);
  for (const i of p.items) if (set.has(i.id) && isLocked(p, i)) set.delete(i.id);
  if (!set.size) return p;
  const gone = p.items.filter((i) => set.has(i.id));
  const next = { ...p, items: p.items.filter((i) => !set.has(i.id)) };
  return ripple ? closeRanges(next, gone.map((i) => [i.start, end(i)])) : next;
}

/** Merges overlapping `[from, to]` ranges. */
export function mergeRanges(ranges: [number, number][]): [number, number][] {
  const out: [number, number][] = [];
  for (const [a, b] of [...ranges].sort((x, y) => x[0] - y[0])) {
    const last = out[out.length - 1];
    if (last && a <= last[1] + EPS) last[1] = Math.max(last[1], b);
    else out.push([a, b]);
  }
  return out;
}

/**
 * Moves everything after each removed range to the left, on all unlocked tracks so they stay in
 * sync. Time something else still occupies is kept: closing it would create an overlap.
 */
function closeRanges(p: Project, ranges: [number, number][]): Project {
  const busy = mergeRanges(p.items.filter((i) => !isLocked(p, i)).map((i) => [i.start, end(i)]));
  const free: [number, number][] = [];
  for (const [a, b] of mergeRanges(ranges)) {
    let at = a;
    for (const [s, e] of busy) {
      if (e <= at || s >= b) continue;
      if (s > at + EPS) free.push([at, s]);
      at = Math.max(at, e);
    }
    if (at < b - EPS) free.push([at, b]);
  }
  const removedBefore = (t: number) =>
    free.reduce((sum, [a, b]) => sum + (b <= t + TOUCHING ? b - a : 0), 0);
  return {
    ...p,
    items: p.items.map((i) => (isLocked(p, i) ? i : { ...i, start: Math.max(0, i.start - removedBefore(i.start)) })),
    markers: p.markers.map((m) => ({ ...m, t: Math.max(0, m.t - removedBefore(m.t)) })),
  };
}

/** Cuts whole stretches of time out of all unlocked tracks and closes the gaps. */
export function cutRanges(p: Project, ranges: [number, number][]): Project {
  const merged = mergeRanges(ranges.map(([a, b]) => [snapFrame(a, p.fps), snapFrame(b, p.fps)] as [number, number]))
    .filter(([a, b]) => b - a >= minDuration(p) - EPS);
  let next = p;
  for (const [a, b] of merged) {
    next = split(next, a, null);
    next = split(next, b, null);
  }
  const inside = (i: Item) => merged.some(([a, b]) => i.start >= a - TOUCHING / 2 && end(i) <= b + TOUCHING / 2);
  next = { ...next, items: next.items.filter((i) => isLocked(p, i) || !inside(i)) };
  return closeRanges(next, merged);
}

/** Shifts a removed empty stretch closed on every unlocked track. */
export function closeGap(p: Project, from: number, to: number): Project {
  return closeRanges(p, [[from, to]]);
}

/** Longest duration an item can have, given how much source is left. */
function sourceRoom(p: Project, i: Item, edge: "start" | "end"): number {
  if (i.kind !== "video" && i.kind !== "audio") return Infinity;
  const m = mediaOf(p, i);
  if (!m) return i.duration;
  const before = i.inPoint / i.speed;
  const after = (m.duration - i.inPoint) / i.speed - i.duration;
  const atStart = i.reversed ? after : before;
  const atEnd = i.reversed ? before : after;
  return i.duration + Math.max(0, edge === "start" ? atStart : atEnd);
}

/**
 * Drags one edge of an item by `delta` seconds. Linked items follow, or only those in `among` if
 * that is given.
 */
export function trim(
  p: Project,
  id: string,
  edge: "start" | "end",
  delta: number,
  ripple: boolean,
  among?: Set<string>
): Project {
  const lead = p.items.find((i) => i.id === id);
  if (!lead) return p;
  // Linked items follow only where they share this edge.
  const ids = [...withLinks(p, [id])].filter((x) => {
    const i = p.items.find((o) => o.id === x)!;
    const same = edge === "start" ? i.start - lead.start : end(i) - end(lead);
    return !isLocked(p, i) && Math.abs(same) < TOUCHING && (!among || x === id || among.has(x));
  });
  if (!ids.length) return p;
  const group = p.items.filter((i) => ids.includes(i.id));
  const min = minDuration(p);
  // `grow` is how much longer the items get.
  let grow = edge === "start" ? -delta : delta;
  for (const i of group) {
    grow = Math.min(grow, sourceRoom(p, i, edge) - i.duration);
    grow = Math.max(grow, min - i.duration);
    if (ripple) continue;
    const others = p.items.filter((o) => o.trackId === i.trackId && !ids.includes(o.id));
    if (edge === "start") {
      const wall = others.filter((o) => end(o) <= i.start + EPS).reduce((m, o) => Math.max(m, end(o)), 0);
      grow = Math.min(grow, i.start - wall);
    } else {
      const wall = others.filter((o) => o.start >= end(i) - EPS).reduce((m, o) => Math.min(m, o.start), Infinity);
      grow = Math.min(grow, wall - end(i));
    }
  }
  if (Math.abs(grow) < EPS) return p;
  const oldEnd = end(lead);
  const items = p.items.map((i) => {
    if (ids.includes(i.id)) {
      const takesFromStart = edge === "start" ? !i.reversed : i.reversed;
      return {
        ...i,
        start: edge === "start" && !ripple ? i.start - grow : i.start,
        duration: i.duration + grow,
        inPoint: takesFromStart ? Math.max(0, i.inPoint - grow * i.speed) : i.inPoint,
        keys: edge === "start" ? shiftKeys(i.keys, grow) : i.keys,
      };
    }
    if (ripple && !isLocked(p, i) && i.start >= oldEnd - TOUCHING) return { ...i, start: i.start + grow };
    return i;
  });
  return { ...p, items };
}

const overlaps = (a: Item, b: Item): boolean => a.start < end(b) - EPS && b.start < end(a) - EPS;

/**
 * Drops items at a new place. Whatever they land on is cut away, like in other editors, so a
 * track never holds two items at the same moment.
 */
export function place(p: Project, moved: Item[]): Project {
  const ids = new Set(moved.map((i) => i.id));
  const min = minDuration(p) - EPS;
  let rest = p.items.filter((i) => !ids.has(i.id));
  for (const m of moved) {
    rest = rest.flatMap((i) => {
      if (i.trackId !== m.trackId || !overlaps(i, m)) return [i];
      const parts: Item[] = [];
      let tail: Item | null = i;
      if (m.start - i.start >= min) {
        const [a, b] = splitItem(i, m.start);
        parts.push(a);
        tail = b;
      }
      if (tail && end(i) - end(m) >= min) {
        const [, b] = splitItem(tail, end(m));
        parts.push(parts.length ? b : { ...b, id: i.id });
      }
      return parts;
    });
  }
  return { ...p, items: [...rest, ...moved] };
}

/** Moves items by time and, for the grabbed kind, by tracks. Returns null when it cannot fit. */
export function move(p: Project, ids: Set<string>, delta: number, leadId: string, targetTrack: string | null): Project | null {
  const group = p.items.filter((i) => ids.has(i.id));
  const lead = group.find((i) => i.id === leadId);
  if (!lead || group.some((i) => isLocked(p, i))) return null;
  const shift = Math.max(delta, -Math.min(...group.map((i) => i.start)));
  const from = p.tracks.find((t) => t.id === lead.trackId)!;
  const to = p.tracks.find((t) => t.id === targetTrack);
  const same = p.tracks.filter((t) => t.kind === from.kind);
  const step = to && to.kind === from.kind ? same.indexOf(to) - same.indexOf(from) : 0;
  const moved: Item[] = [];
  for (const i of group) {
    const track = p.tracks.find((t) => t.id === i.trackId)!;
    const target = track.kind === from.kind ? same[same.indexOf(track) + step] : track;
    if (!target || target.locked) return null;
    moved.push({ ...i, start: snapFrame(i.start + shift, p.fps), trackId: target.id });
  }
  return place(p, moved);
}

/** First track of `kind` that is free during `[start, start + duration)`, else a new one. */
export function freeTrack(
  p: Project,
  kind: Track["kind"],
  start: number,
  duration: number,
  prefer?: string,
  above?: string
): [Project, string] {
  const free = (id: string) =>
    !p.items.some((i) => i.trackId === id && i.start < start + duration - EPS && end(i) > start + EPS);
  let list = p.tracks.filter((t) => t.kind === kind && !t.locked);
  // Overlays belong in front of `above`; video tracks are searched from the back to the front.
  if (kind === "video") {
    if (above) list = list.slice(0, list.findIndex((t) => t.id === above));
    list = [...list].reverse();
  }
  const preferred = list.find((t) => t.id === prefer && free(t.id));
  const found = preferred ?? list.find((t) => free(t.id));
  if (found) return [p, found.id];
  return addTrack(p, kind);
}

export function addTrack(p: Project, kind: Track["kind"]): [Project, string] {
  const letter = kind === "video" ? "V" : "A";
  let n = p.tracks.filter((t) => t.kind === kind).length + 1;
  while (p.tracks.some((t) => t.name === `${letter}${n}`)) n++;
  const track = newTrack(kind, `${letter}${n}`);
  return [{ ...p, tracks: kind === "video" ? [track, ...p.tracks] : [...p.tracks, track] }, track.id];
}

export const isRecoraPair = (m: Media): boolean =>
  m.audioStreams.length === 2 && m.audioStreams[0].title === "System Audio" && m.audioStreams[1].title === "Microphone";

/** Puts a file on the timeline: its picture on a video track, its sound on audio tracks. */
export function addMedia(
  p: Project,
  m: Media,
  start: number,
  opts: { videoTrack?: string; audioTrack?: string; from?: number; to?: number } = {}
): { project: Project; ids: string[] } {
  let project = p.media.some((x) => x.id === m.id) ? p : { ...p, media: [...p.media, m] };
  // The first clip decides the frame: editing a phone video should start upright.
  if (!project.items.length && m.kind === "video") {
    const even = (v: number) => Math.max(16, Math.round(v / 2) * 2);
    const k = Math.min(1, 3840 / Math.max(m.width, m.height));
    project = { ...project, width: even(m.width * k), height: even(m.height * k), fps: niceFps(m.fps) };
  }
  start = snapFrame(Math.max(0, start), project.fps);
  const inPoint = opts.from ?? 0;
  const source = m.kind === "image" ? 5 : Math.max(0, (opts.to ?? m.duration) - inPoint);
  // Never promise a frame the file does not have.
  const duration = Math.max(minDuration(project), Math.floor(source * project.fps + 0.01) / project.fps);
  const linkId = m.kind === "video" && m.audioStreams.length ? uid() : "";
  const base = { mediaId: m.id, name: m.name, start, duration, inPoint, linkId };
  const added: Item[] = [];
  if (m.kind !== "audio") {
    let trackId: string;
    [project, trackId] = freeTrack(project, "video", start, duration, opts.videoTrack);
    const item = newItem({ ...base, kind: m.kind, trackId });
    added.push(item);
    project = { ...project, items: [...project.items, item] };
  }
  const streams = m.kind === "image" ? [] : isRecoraPair(m) ? m.audioStreams : m.audioStreams.slice(0, 1);
  for (const s of streams) {
    let trackId: string;
    [project, trackId] = freeTrack(project, "audio", start, duration, s === streams[0] ? opts.audioTrack : undefined);
    const name = streams.length > 1 ? `${s.title} - ${m.name}` : m.name;
    const item = newItem({ ...base, name, kind: "audio", trackId, streamIndex: s.index });
    added.push(item);
    project = { ...project, items: [...project.items, item] };
  }
  return { project, ids: added.map((i) => i.id) };
}

export function niceFps(fps: number): number {
  const common = [24, 25, 30, 50, 60];
  return common.find((c) => Math.abs(c - fps) < 0.6) ?? clamp(Math.round(fps), 15, 60);
}

/** Changes playback speed; the item keeps its content and gets shorter or longer. */
export function setSpeed(p: Project, ids: Iterable<string>, speed: number): Project {
  const set = withLinks(p, ids);
  let next = p;
  for (const i of p.items.filter((i) => set.has(i.id) && (i.kind === "video" || i.kind === "audio"))) {
    const wall = p.items
      .filter((o) => o.trackId === i.trackId && !set.has(o.id) && o.start >= end(i) - EPS)
      .reduce((m, o) => Math.min(m, o.start), Infinity);
    const wanted = Math.max(minDuration(p), snapFrame((i.duration * i.speed) / speed, p.fps));
    const factor = i.speed / speed;
    next = patchItems(next, [i.id], () => ({
      speed,
      duration: Math.min(wanted, wall - i.start),
      keys: Object.fromEntries(
        Object.entries(i.keys).map(([k, list]) => [k, list!.map((f) => ({ ...f, t: f.t * factor }))])
      ),
    }));
  }
  return next;
}

/** Adds or replaces the keyframe at `t` (seconds from the item's start). */
export function setKey(item: Item, prop: Prop, t: number, v: number): Item["keys"] {
  const old = item.keys[prop] ?? [];
  const near = old.find((k) => Math.abs(k.t - t) < 0.01);
  const list = near
    ? old.map((k) => (k === near ? { ...k, v } : k))
    : [...old, { t, v, ease: "easeInOut" as Ease }].sort((a, b) => a.t - b.t);
  return { ...item.keys, [prop]: list };
}

/** Changes a value the way animators expect: animated properties get a keyframe at the playhead. */
export function setValue(item: Item, prop: Prop, v: number, time: number): Partial<Item> {
  if (!item.keys[prop]?.length) return { [prop]: v };
  return { keys: setKey(item, prop, clamp(time - item.start, 0, item.duration), v) };
}

export function removeKey(item: Item, prop: Prop, index: number): Partial<Item> {
  const list = (item.keys[prop] ?? []).filter((_, i) => i !== index);
  if (list.length) return { keys: { ...item.keys, [prop]: list } };
  const keys = { ...item.keys };
  const last = item.keys[prop]?.[index]?.v;
  delete keys[prop];
  return { keys, ...(last === undefined ? {} : { [prop]: last }) };
}

export function withoutKeys(keys: Item["keys"], ...props: Prop[]): Item["keys"] {
  const next = { ...keys };
  for (const p of props) delete next[p];
  return next;
}

/** Sets the transition between an item and the one before it, sound included. */
export function setTransition(p: Project, id: string, type: string, duration: number): Project {
  const ids = [...withLinks(p, [id])];
  return patchItems(p, ids, (i) =>
    previousItem(p, i)
      ? { transition: { type: i.kind === "audio" && type !== "none" ? "dissolve" : type, duration } }
      : {}
  );
}

/** Times worth snapping to, leaving out the items being dragged. */
export function snapPoints(p: Project, skip: Set<string>, playhead: number): number[] {
  const points = [0, playhead, ...p.markers.map((m) => m.t)];
  for (const i of p.items) if (!skip.has(i.id)) points.push(i.start, end(i));
  return points;
}

export function snapDelta(edges: number[], delta: number, points: number[], reach: number): [number, number | null] {
  let best = reach;
  let result: [number, number | null] = [delta, null];
  for (const e of edges) {
    for (const s of points) {
      const d = Math.abs(e + delta - s);
      if (d < best) {
        best = d;
        result = [s - e, s];
      }
    }
  }
  return result;
}

/* ------------------------------------------------------------------ subtitles */

export interface Caption {
  start: number;
  end: number;
  text: string;
}

export function parseSrt(content: string): Caption[] {
  const time = (s: string) => {
    const m = /(\d+):(\d+):(\d+)[,.](\d+)/.exec(s);
    return m ? +m[1] * 3600 + +m[2] * 60 + +m[3] + +`0.${m[4]}` : NaN;
  };
  return content
    .replace(/\r/g, "")
    .split(/\n\s*\n/)
    .flatMap((block) => {
      const lines = block.split("\n").filter((l) => l.trim());
      const at = lines.findIndex((l) => l.includes("-->"));
      if (at < 0) return [];
      const [a, b] = lines[at].split("-->").map(time);
      const text = lines.slice(at + 1).join("\n").replace(/<[^>]+>|\{\\[^}]*\}/g, "").trim();
      return Number.isFinite(a) && b > a && text ? [{ start: a, end: b, text }] : [];
    });
}

export function formatSrt(captions: Caption[]): string {
  const time = (s: number) => {
    const ms = Math.round(s * 1000);
    const pad = (n: number, l = 2) => String(Math.floor(n)).padStart(l, "0");
    return `${pad(ms / 3600000)}:${pad((ms / 60000) % 60)}:${pad((ms / 1000) % 60)},${pad(ms % 1000, 3)}`;
  };
  return captions.map((c, i) => `${i + 1}\n${time(c.start)} --> ${time(c.end)}\n${c.text}\n`).join("\n");
}

/** Style shared by imported and generated captions. */
export function captionItem(p: Project, trackId: string, c: Caption): Item {
  const start = snapFrame(c.start, p.fps);
  return newItem({
    kind: "text",
    trackId,
    name: "Caption",
    start,
    duration: Math.max(minDuration(p), snapFrame(c.end, p.fps) - start),
    y: Math.round(p.height * 0.38),
    text: {
      ...DEFAULT_TEXT,
      content: c.text,
      size: Math.round(p.height * 0.05),
      backgroundOpacity: 0.6,
      maxWidth: Math.round(p.width * 0.8),
    },
  });
}

/** Maps captions timed on a source file to the timeline, following the clip's cut and speed. */
export function captionsForItem(item: Item, captions: Caption[]): Caption[] {
  const from = item.inPoint;
  const to = item.inPoint + item.duration * item.speed;
  return captions.flatMap((c) => {
    const a = Math.max(c.start, from);
    const b = Math.min(c.end, to);
    if (b - a < 0.05) return [];
    return [{ text: c.text, start: item.start + (a - from) / item.speed, end: item.start + (b - from) / item.speed }];
  });
}

/** Silent source stretches as timeline ranges, leaving `pad` seconds around speech. */
export function silencesOnTimeline(item: Item, silences: [number, number][], pad: number): [number, number][] {
  const from = item.inPoint;
  const to = item.inPoint + item.duration * item.speed;
  return silences.flatMap(([a, b]): [number, number][] => {
    // At the clip's own edges there is no speech to protect.
    const s = a <= from + 0.05 ? from : a + pad;
    const e = b >= to - 0.05 ? to : b - pad;
    if (e - s < 0.1) return [];
    const at = (x: number) =>
      item.start + (item.reversed ? to - x : x - from) / item.speed;
    return [item.reversed ? [at(e), at(s)] : [at(s), at(e)]];
  });
}
