/** Playable addresses, waveforms and thumbnails for imported files, loaded on demand. */
import { convertFileSrc } from "@tauri-apps/api/core";
import { bridge } from "./bridge";
import { Cube, parseCube } from "./grade";
import type { Media } from "./model";

type Listener = () => void;

const listeners = new Set<Listener>();
const urls = new Map<string, string>();
const failed = new Map<string, string>();
const pending = new Set<string>();
const waves = new Map<string, Uint8Array>();
const strips = new Map<string, { image: HTMLImageElement; count: number }>();
const cubes = new Map<string, Cube | null>();

const PLAYABLE_SOUND = ["mp3", "wav", "m4a", "aac", "ogg", "opus", "flac"];

export function onSourcesChanged(fn: Listener): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
const changed = () => listeners.forEach((l) => l());

/** Runs `work` once per key, no matter how often it is asked for. */
function once(key: string, work: () => Promise<void>): void {
  if (pending.has(key) || failed.has(key)) return;
  pending.add(key);
  work()
    .catch((e) => failed.set(key, String(e)))
    .finally(() => {
      pending.delete(key);
      changed();
    });
}

function address(m: Media, stream: number | null): string {
  const key = `${m.path}|${stream ?? "v"}`;
  const known = urls.get(key);
  if (known !== undefined) return known;
  const ext = m.path.split(".").pop()!.toLowerCase();
  const codec = m.audioStreams.find((s) => s.index === stream)?.codec ?? "";
  const direct =
    stream === null
      ? !m.needsProxy
      : stream === 0 &&
        (m.kind === "audio"
          ? PLAYABLE_SOUND.includes(ext) && codec !== "alac"
          : !m.needsProxy && ["aac", "mp3", "opus", "vorbis", "flac"].includes(codec));
  const original = direct ? convertFileSrc(m.path) : "";
  // The sound of a video file seeks as slowly as its picture, so it also gets a copy of its own.
  if (direct && !(stream === null ? m.slowSeek : m.kind === "video")) {
    urls.set(key, original);
    return original;
  }
  once(key, async () => {
    try {
      urls.set(key, convertFileSrc(await bridge.previewCopy(m.path, stream)));
    } catch (e) {
      if (!original) throw e;
      urls.set(key, original);
    }
  });
  // Until the copy is ready the original will do.
  return original;
}

export const pictureUrl = (m: Media): string => address(m, null);
export const soundUrl = (m: Media, stream: number): string => address(m, stream);
/** Starts whatever the preview of this file needs, so it is ready before the playhead gets there. */
export function prepare(m: Media): void {
  if (m.kind !== "audio") pictureUrl(m);
  if (m.audioStreams.length) soundUrl(m, m.audioStreams[0].index);
}
export const isPreparing = (m: Media): boolean => [...pending].some((k) => k.startsWith(`${m.path}|`) && !k.endsWith("strip"));
export const failureOf = (m: Media): string | undefined =>
  [...failed].find(([k]) => k.startsWith(`${m.path}|`) && !/(wave|strip)$/.test(k))?.[1];

export function forget(m: Media): void {
  for (const map of [urls, failed, waves, strips]) {
    for (const k of [...map.keys()]) if (k.startsWith(`${m.path}|`)) map.delete(k);
  }
  changed();
}

/** 50 peaks per second, 0 to 255. */
export function waveform(m: Media, stream: number): Uint8Array | null {
  const key = `${m.path}|${stream}wave`;
  const known = waves.get(key);
  if (known) return known;
  once(key, async () => {
    const raw = atob(await bridge.waveform(m.path, stream));
    waves.set(key, Uint8Array.from(raw, (c) => c.charCodeAt(0)));
  });
  return null;
}

export function filmstrip(m: Media): { image: HTMLImageElement; count: number } | null {
  const key = `${m.path}|strip`;
  const known = strips.get(key);
  if (known) return known;
  once(key, async () => {
    const image = new Image();
    let count = 1;
    if (m.kind === "image") {
      image.src = pictureUrl(m) || convertFileSrc(m.path);
    } else {
      count = Math.max(4, Math.min(60, Math.round(m.duration / 2)));
      image.src = convertFileSrc(await bridge.filmstrip(m.path, m.duration, count));
    }
    await image.decode();
    strips.set(key, { image, count });
  });
  return null;
}

export async function cachedCube(path: string): Promise<Cube> {
  const known = cubes.get(path);
  if (known) return known;
  const cube = parseCube(await bridge.readText(path));
  cubes.set(path, cube);
  return cube;
}

/** The colour table if it is loaded already; otherwise starts loading it. */
export function cubeNow(path: string): Cube | null {
  if (!cubes.has(path)) {
    cubes.set(path, null);
    bridge
      .readText(path)
      .then((t) => cubes.set(path, parseCube(t)))
      .catch((e) => console.warn("LUT:", e))
      .finally(changed);
  }
  return cubes.get(path) ?? null;
}
