/** Calls into the desktop side of the editor. */
import { invoke } from "@tauri-apps/api/core";
import type { RecordingItem } from "../types";
import { cachedCube } from "./sources";
import { gradeTable } from "./grade";
import { end, isVisual, Item, Media, Project } from "./model";
import { rasterizeText } from "./text";

export interface ProjectSummary {
  id: string;
  name: string;
  modified: number;
  duration: number;
  width: number;
  height: number;
  clips: number;
}

export interface ExportOptions {
  width: number;
  height: number;
  fps: number;
  format: "mp4" | "mkv" | "gif" | "mp3" | "wav";
  codec: "h264" | "h265";
  quality: "max" | "high" | "medium" | "small";
  bitrateKbps: number;
  hardware: boolean;
  audioKbps: number;
  normalize: boolean;
  from: number;
  to: number;
}

export interface ExportEvent {
  status: "running" | "completed" | "cancelled" | "error";
  fraction: number;
  elapsed: number;
  message: string;
  recording: RecordingItem | null;
}

interface Asset {
  rasterPath?: string;
  rasterW?: number;
  rasterH?: number;
  lutPath?: string;
}

function toBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve((reader.result as string).split(",")[1] ?? "");
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

const saveAsset = async (blob: Blob, ext: "png" | "lut") =>
  invoke<string>("editor_save_asset", { data: await toBase64(blob), ext });

/** Draws texts and colour tables for the renderer; `unit` is output pixels per project pixel. */
async function prepareAssets(project: Project, items: Item[], unit: number): Promise<Record<string, Asset>> {
  const assets: Record<string, Asset> = {};
  const luts = new Map<Uint16Array, string>();
  for (const item of items) {
    const asset: Asset = {};
    if (item.kind === "text") {
      const peak = Math.max(item.keys.scale?.length ? 0 : item.scale, ...(item.keys.scale ?? []).map((k) => k.v));
      const raster = rasterizeText(item, Math.max(0.1, peak * unit));
      const blob = await new Promise<Blob | null>((done) => raster.canvas.toBlob(done, "image/png"));
      if (!blob) throw new Error(`The text "${item.text.content.slice(0, 30)}" could not be drawn.`);
      Object.assign(asset, { rasterPath: await saveAsset(blob, "png"), rasterW: raster.w, rasterH: raster.h });
    }
    const cube = item.grade.lutPath ? await cachedCube(item.grade.lutPath) : null;
    const table = gradeTable(item.grade, cube);
    if (table) {
      if (!luts.has(table)) luts.set(table, await saveAsset(new Blob([table.buffer as ArrayBuffer]), "lut"));
      asset.lutPath = luts.get(table);
    }
    if (Object.keys(asset).length) assets[item.id] = asset;
  }
  return assets;
}

const shown = (p: Project, from: number, to: number) =>
  p.items.filter(
    (i) => isVisual(i) && !i.disabled && end(i) > from - 5 && i.start < to && !p.tracks.find((t) => t.id === i.trackId)?.hidden
  );

export const bridge = {
  importFiles: (paths: string[]) =>
    invoke<{ media: Media | null; error: string | null }[]>("editor_import", { paths }),
  pickFiles: (kind: "media" | "srt" | "lut") => invoke<string[]>("editor_pick_files", { kind }),
  previewCopy: (path: string, stream: number | null) => invoke<string>("editor_preview_copy", { path, stream }),
  waveform: (path: string, stream: number) => invoke<string>("editor_waveform", { path, stream }),
  filmstrip: (path: string, duration: number, count: number) =>
    invoke<string>("editor_filmstrip", { path, duration, count }),
  silences: (path: string, stream: number, from: number, length: number, thresholdDb: number, minSeconds: number) =>
    invoke<[number, number][]>("editor_silences", { path, stream, from, length, thresholdDb, minSeconds }),
  loudness: (path: string, stream: number, from: number, length: number) =>
    invoke<number>("editor_loudness", { path, stream, from, length }),
  transcribe: (path: string, stream: number) => invoke<string>("editor_transcribe", { path, stream }),
  readText: (path: string) => invoke<string>("editor_read_text", { path }),
  saveSrt: (name: string, content: string) => invoke<string>("editor_save_srt", { name, content }),
  listProjects: () => invoke<ProjectSummary[]>("editor_list_projects"),
  saveProject: (project: Project) => invoke<void>("editor_save_project", { id: project.id, project }),
  loadProject: (id: string) => invoke<[Project, string[]]>("editor_load_project", { id }),
  deleteProject: (id: string) => invoke<void>("editor_delete_project", { id }),
  cancelExport: () => invoke<void>("editor_cancel_export"),

  async saveFrame(project: Project, time: number): Promise<string> {
    const assets = await prepareAssets(project, shown(project, time, time + 0.01), 1);
    return invoke<string>("editor_save_frame", { project, assets, time });
  },

  async startExport(project: Project, options: ExportOptions, name: string): Promise<void> {
    const sound = options.format === "mp3" || options.format === "wav";
    const items = sound ? [] : shown(project, options.from, options.to || Infinity);
    const assets = await prepareAssets(project, items, options.width / project.width);
    await invoke<void>("editor_export", { project, assets, options, name });
  },
};
