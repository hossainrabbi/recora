/** Plays the timeline live: keeps media elements in time with the playhead and draws each frame. */
import { Cube, gradeTable } from "./grade";
import { FxRenderer, needsFx } from "./fx";
import {
  clamp,
  end,
  fittedSize,
  gainAt,
  Item,
  mediaOf,
  Pose,
  poseAt,
  Project,
  projectDuration,
  sourceTime,
  tailOf,
} from "./model";
import { cachedText } from "./text";

/** Playable addresses of the project's files; empty until a preview copy is ready. */
export interface Sources {
  picture: (mediaId: string) => string;
  sound: (mediaId: string, stream: number) => string;
  cube: (path: string) => Cube | null;
}

const BLEND: Record<string, GlobalCompositeOperation> = {
  multiply: "multiply",
  screen: "screen",
  overlay: "overlay",
  darken: "darken",
  lighten: "lighten",
  add: "lighter",
  softLight: "soft-light",
  hardLight: "hard-light",
  difference: "difference",
  colorDodge: "color-dodge",
  colorBurn: "color-burn",
};

/** Media elements are prepared this many seconds before their clip appears. */
const PREPARE = 1.5;
const DUCK_LEVEL = 0.2;
const DUCK_THRESHOLD = 0.015;

interface Player {
  el: HTMLVideoElement | HTMLAudioElement;
  url: string;
  bass?: BiquadFilterNode;
  treble?: BiquadFilterNode;
  gain?: GainNode;
  out?: MediaElementAudioSourceNode;
  bus?: AudioNode;
}

export class Engine {
  time = 0;
  playing = false;
  rate = 1;
  /** Preview resolution relative to the project. */
  quality = 0.5;
  onTime: (time: number) => void = () => {};
  onPlaying: (playing: boolean) => void = () => {};

  private project: Project;
  private players = new Map<string, Player>();
  private images = new Map<string, HTMLImageElement>();
  private ctx: CanvasRenderingContext2D;
  private layer = document.createElement("canvas");
  private white = document.createElement("canvas");
  private copy = document.createElement("canvas");
  private fx: FxRenderer | null = null;
  private audio: AudioContext | null = null;
  private main!: GainNode;
  private music!: GainNode;
  private master!: GainNode;
  private mainMeter!: AnalyserNode;
  private meter!: AnalyserNode;
  private samples = new Float32Array(1024);
  private last = 0;
  private stalled = 0;
  private raf = 0;
  private dirty = true;
  private landed = false;
  private heldSince = 0;
  private disposed = false;

  constructor(
    readonly canvas: HTMLCanvasElement,
    project: Project,
    private sources: Sources
  ) {
    this.project = project;
    this.ctx = canvas.getContext("2d", { alpha: false })!;
    this.white.width = this.white.height = 2;
    const w = this.white.getContext("2d")!;
    w.fillStyle = "#fff";
    w.fillRect(0, 0, 2, 2);
    try {
      this.fx = new FxRenderer();
    } catch (e) {
      console.warn("Effects preview is off:", e);
    }
    this.raf = requestAnimationFrame(this.tick);
  }

  dispose(): void {
    this.disposed = true;
    cancelAnimationFrame(this.raf);
    for (const id of [...this.players.keys()]) this.drop(id);
    void this.audio?.close();
  }

  setProject(p: Project): void {
    this.project = p;
    this.dirty = true;
  }

  invalidate = (): void => {
    this.dirty = true;
  };

  /** Loudness of the last moment, 0 to 1. */
  level(): number {
    return this.playing && this.audio ? Math.min(1, this.rms(this.meter) * 3) : 0;
  }

  seek(time: number): void {
    this.time = clamp(time, 0, Math.max(0, projectDuration(this.project)));
    this.dirty = true;
    this.onTime(this.time);
  }

  play(rate = 1): void {
    const length = projectDuration(this.project);
    if (!length) return;
    if (this.time >= length - 1 / this.project.fps) this.time = 0;
    this.startAudio();
    void this.audio!.resume();
    this.rate = rate;
    this.last = performance.now();
    this.stalled = 0;
    if (!this.playing) {
      this.playing = true;
      this.onPlaying(true);
    }
  }

  pause(): void {
    if (!this.playing) return;
    this.playing = false;
    this.rate = 1;
    for (const p of this.players.values()) p.el.pause();
    this.dirty = true;
    this.onPlaying(false);
  }

  /* ---------------------------------------------------------------- sound */

  private startAudio(): void {
    if (this.audio) return;
    const a = new AudioContext();
    this.audio = a;
    this.main = a.createGain();
    this.music = a.createGain();
    this.master = a.createGain();
    this.mainMeter = a.createAnalyser();
    this.meter = a.createAnalyser();
    this.mainMeter.fftSize = this.meter.fftSize = 1024;
    // The export limits peaks as well, so loud mixes should not crackle here either.
    const limiter = a.createDynamicsCompressor();
    limiter.threshold.value = -1;
    limiter.knee.value = 0;
    limiter.ratio.value = 20;
    limiter.attack.value = 0.002;
    limiter.release.value = 0.1;
    this.main.connect(this.mainMeter);
    this.main.connect(this.master);
    this.music.connect(this.master);
    this.master.connect(limiter);
    limiter.connect(this.meter);
    limiter.connect(a.destination);
    for (const p of this.players.values()) this.connect(p);
  }

  private connect(p: Player): void {
    if (!this.audio || p.out || !(p.el instanceof HTMLAudioElement)) return;
    const a = this.audio;
    p.out = a.createMediaElementSource(p.el);
    p.bass = a.createBiquadFilter();
    p.bass.type = "lowshelf";
    p.bass.frequency.value = 200;
    p.treble = a.createBiquadFilter();
    p.treble.type = "highshelf";
    p.treble.frequency.value = 3200;
    p.gain = a.createGain();
    p.gain.gain.value = 0;
    p.out.connect(p.bass).connect(p.treble).connect(p.gain);
  }

  private rms(node: AnalyserNode): number {
    node.getFloatTimeDomainData(this.samples);
    let sum = 0;
    for (const v of this.samples) sum += v * v;
    return Math.sqrt(sum / this.samples.length);
  }

  /* -------------------------------------------------------------- playback */

  private drop(id: string): void {
    const p = this.players.get(id);
    if (!p) return;
    p.el.pause();
    p.el.removeAttribute("src");
    p.el.load();
    for (const n of [p.out, p.bass, p.treble, p.gain]) n?.disconnect();
    this.players.delete(id);
  }

  private player(item: Item): Player | null {
    const url =
      item.kind === "video"
        ? this.sources.picture(item.mediaId)
        : this.sources.sound(item.mediaId, item.streamIndex);
    const old = this.players.get(item.id);
    if (old && old.url === url) return old;
    if (old) this.drop(item.id);
    if (!url) return null;
    const el = document.createElement(item.kind === "video" ? "video" : "audio");
    // Without this the picture could not be read back for effects.
    el.crossOrigin = "anonymous";
    el.preload = "auto";
    if (el instanceof HTMLVideoElement) {
      el.muted = true;
      el.playsInline = true;
    }
    for (const event of ["seeked", "loadeddata", "canplay"]) {
      el.addEventListener(event, () => {
        if (item.kind === "video") this.landed = true;
        this.dirty = true;
      });
    }
    // Chromium lets only one reader at a time use a cached address, so a clip's picture and sound
    // would wait for each other. A different query for each element avoids that.
    el.src = `${url}?for=${item.id}`;
    const p: Player = { el, url };
    this.players.set(item.id, p);
    this.connect(p);
    return p;
  }

  /** Brings every element near the playhead into position. Returns true while one is not ready. */
  private sync(): boolean {
    const { project, time } = this;
    const solo = project.tracks.some((t) => t.kind === "audio" && t.solo);
    let waiting = false;
    const keep = new Set<string>();
    for (const item of project.items) {
      if (item.disabled || (item.kind !== "video" && item.kind !== "audio")) continue;
      const stop = end(item) + (tailOf(project, item)?.duration ?? 0);
      const ahead = this.playing ? PREPARE * this.rate : 0.05;
      if (time < item.start - ahead || time >= stop + 0.3) continue;
      const track = project.tracks.find((t) => t.id === item.trackId);
      if (!track || (item.kind === "video" && track.hidden)) continue;
      const p = this.player(item);
      if (!p) {
        // Its preview copy is still being made.
        if (item.kind === "video" && time >= item.start - 1e-6 && time < stop) waiting = true;
        continue;
      }
      keep.add(item.id);
      const active = time >= item.start - 1e-6 && time < stop;
      const { el } = p;
      const wanted = Math.max(0, sourceTime(item, active ? time : Math.max(time, item.start)) + 0.001);
      const target = Number.isFinite(el.duration) ? Math.min(wanted, el.duration - 0.001) : wanted;
      const off = Math.abs(el.currentTime - target);
      const runs = this.playing && active && !item.reversed && wanted <= target + 0.05;

      if (item.kind === "audio") {
        const audible = !track.muted && (!solo || track.solo) && !item.reversed;
        const gain = active && audible ? gainAt(project, item, time) * track.volume : 0;
        if (p.gain && this.audio) {
          const bus = track.duck ? this.music : this.main;
          if (p.bus !== bus) {
            p.gain.disconnect();
            p.gain.connect(bus);
            p.bus = bus;
          }
          p.gain.gain.setTargetAtTime(gain, this.audio.currentTime, 0.008);
          p.bass!.gain.value = item.audioFx.bass;
          p.treble!.gain.value = item.audioFx.treble;
        }
        if (runs && audible) {
          el.playbackRate = clamp(item.speed * this.rate, 0.0625, 16);
          if (off > 0.12 && !el.seeking) el.currentTime = target;
          if (el.paused) void el.play().catch(() => {});
        } else {
          if (!el.paused) el.pause();
          if (off > 0.05 && !el.seeking) el.currentTime = target;
        }
        continue;
      }
      if (runs) {
        el.playbackRate = clamp(item.speed * this.rate, 0.0625, 16);
        if (off > 0.15 && !el.seeking) el.currentTime = target;
        if (el.paused) void el.play().catch(() => {});
        if (el.readyState < 2) waiting = true;
      } else {
        if (!el.paused) el.pause();
        if (off > 0.4 / project.fps && !el.seeking) el.currentTime = target;
        if (active && !this.playing && (el.seeking || el.readyState < 2)) waiting = true;
      }
    }
    for (const id of [...this.players.keys()]) if (!keep.has(id)) this.drop(id);
    return waiting;
  }

  private tick = (now: number): void => {
    if (this.disposed) return;
    this.raf = requestAnimationFrame(this.tick);
    if (this.playing) {
      const passed = Math.min(0.25, (now - this.last) / 1000);
      this.last = now;
      const waiting = this.sync();
      // A clip that is still loading holds the playhead, but never for long.
      if (waiting && this.stalled < 2) this.stalled += passed;
      else {
        if (!waiting) this.stalled = 0;
        this.time += passed * this.rate;
      }
      const length = projectDuration(this.project);
      if (this.time >= length) {
        this.time = length;
        this.pause();
      }
      const a = this.audio!;
      const loud = this.rms(this.mainMeter) > DUCK_THRESHOLD;
      this.music.gain.setTargetAtTime(loud ? DUCK_LEVEL : 1, a.currentTime, loud ? 0.08 : 0.6);
      this.master.gain.setTargetAtTime(this.project.masterVolume, a.currentTime, 0.02);
      this.onTime(this.time);
      this.draw();
    } else if (this.dirty) {
      // While dragging the playhead, show each picture that arrives before asking for the next.
      if (this.landed && this.hasPictures()) this.draw();
      this.landed = false;
      const waiting = this.sync();
      if (!waiting) this.heldSince = 0;
      else if (!this.heldSince) this.heldSince = now;
      // Until the new picture is there, the previous one stays: black flashes are distracting.
      if (waiting && now - this.heldSince < 4000) return;
      this.heldSince = 0;
      this.dirty = false;
      this.draw();
    }
  };

  /** Whether every video at the playhead has a picture to show, even if not yet the exact one. */
  private hasPictures(): boolean {
    return this.visible().every(({ item }) => {
      if (item.kind !== "video") return true;
      const el = this.players.get(item.id)?.el;
      return !!el && el.readyState >= 2;
    });
  }

  /* --------------------------------------------------------------- picture */

  /** Size of an item at scale 1, in project pixels. */
  baseSize(item: Item): [number, number] {
    if (item.kind === "text") {
      const r = cachedText(item, 1);
      return [r.w, r.h];
    }
    if (item.kind === "video" || item.kind === "image") {
      const m = mediaOf(this.project, item);
      return m ? fittedSize(this.project, m.width, m.height) : [0, 0];
    }
    return [item.boxW, item.boxH];
  }

  /** Visible items at the playhead, bottom to top. */
  visible(time = this.time): { item: Item; pose: Pose }[] {
    const p = this.project;
    return [...p.tracks]
      .reverse()
      .filter((t) => t.kind === "video" && !t.hidden)
      .flatMap((t) =>
        p.items
          .filter((i) => i.trackId === t.id && !i.disabled && i.kind !== "audio")
          .sort((a, b) => a.start - b.start)
          .flatMap((item) => {
            const pose = poseAt(p, item, time);
            return pose ? [{ item, pose }] : [];
          })
      );
  }

  private image(item: Item): HTMLImageElement | null {
    const url = this.sources.picture(item.mediaId);
    if (!url) return null;
    let img = this.images.get(url);
    if (!img) {
      img = new Image();
      img.crossOrigin = "anonymous";
      img.onload = this.invalidate;
      img.src = url;
      this.images.set(url, img);
    }
    return img.complete && img.naturalWidth ? img : null;
  }

  private draw(): void {
    const { project: p, ctx, canvas } = this;
    const w = Math.max(2, Math.round(p.width * this.quality));
    const h = Math.max(2, Math.round(p.height * this.quality));
    for (const c of [canvas, this.layer, this.copy]) {
      if (c.width !== w || c.height !== h) {
        c.width = w;
        c.height = h;
      }
    }
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = "source-over";
    const visible = this.visible();
    ctx.imageSmoothingQuality = "high";
    ctx.fillStyle = p.background;
    ctx.fillRect(0, 0, w, h);
    for (const { item, pose } of visible) this.drawItem(item, pose, w / p.width);
  }

  private drawItem(item: Item, pose: Pose, unit: number): void {
    const { ctx } = this;
    const [bw, bh] = this.baseSize(item);
    const w = bw * pose.scale * unit;
    const h = bh * pose.scale * unit;
    if (w < 0.01 || h < 0.01 || pose.opacity <= 0) return;
    const table = gradeTable(item.grade, item.grade.lutPath ? this.sources.cube(item.grade.lutPath) : null);
    const seed = Math.round(this.time * this.project.fps);

    if (item.kind === "region" || item.kind === "adjust") {
      this.drawArea(item, pose, unit, w, h, table, seed);
      return;
    }
    let source: CanvasImageSource & TexImageSource;
    let sw: number;
    let sh: number;
    if (item.kind === "video") {
      const el = this.players.get(item.id)?.el as HTMLVideoElement | undefined;
      if (!el || el.readyState < 2 || !el.videoWidth) return;
      [source, sw, sh] = [el, el.videoWidth, el.videoHeight];
    } else if (item.kind === "image") {
      const img = this.image(item);
      if (!img) return;
      [source, sw, sh] = [img, img.naturalWidth, img.naturalHeight];
    } else if (item.kind === "text") {
      const r = cachedText(item, clamp(pose.scale * unit, 0.25, 4));
      [source, sw, sh] = [r.canvas, r.canvas.width, r.canvas.height];
    } else {
      this.copyFill(item.color);
      [source, sw, sh] = [this.white, 2, 2];
    }
    if (this.fx && needsFx(item.fx, table, item.mask)) {
      // Effects do not need more pixels than are shown, but a mask edge needs at least that many.
      const k = item.kind === "solid" ? Infinity : 1;
      const fw = clamp(Math.min(sw * k, w), 2, 2048);
      const fh = clamp(Math.min(sh * k, h), 2, 2048);
      source = this.fx.process(source, fw, fh, {
        fx: item.fx,
        table,
        blur: (item.fx.blur * fw) / bw,
        mask: item.mask,
        maskSize: [w, h],
        maskUnit: unit,
        seed,
      });
      [sw, sh] = [source.width, source.height];
    }
    ctx.save();
    ctx.globalAlpha = pose.opacity;
    ctx.globalCompositeOperation = BLEND[item.blend] ?? "source-over";
    this.paint(ctx, source, sw, sh, item, pose, unit, w, h);
    ctx.restore();
  }

  private copyFill(color: string): void {
    const c = this.white.getContext("2d")!;
    c.fillStyle = color;
    c.fillRect(0, 0, 2, 2);
  }

  /** Draws a picture where the item sits, honouring crop, wipe and flipping. */
  private paint(
    ctx: CanvasRenderingContext2D,
    source: CanvasImageSource,
    sw: number,
    sh: number,
    item: Item,
    pose: Pose,
    unit: number,
    w: number,
    h: number
  ): void {
    const { crop } = item;
    const l = Math.max(crop.l, item.flipH ? pose.wipeR : pose.wipeL);
    const r = Math.max(crop.r, item.flipH ? pose.wipeL : pose.wipeR);
    const cw = 1 - l - r;
    const ch = 1 - crop.t - crop.b;
    if (cw <= 0 || ch <= 0) return;
    ctx.translate((this.project.width / 2 + pose.x) * unit, (this.project.height / 2 + pose.y) * unit);
    ctx.rotate((pose.rotation * Math.PI) / 180);
    ctx.scale(item.flipH ? -1 : 1, item.flipV ? -1 : 1);
    ctx.drawImage(source, l * sw, crop.t * sh, cw * sw, ch * sh, (l - 0.5) * w, (crop.t - 0.5) * h, cw * w, ch * h);
  }

  /** Effects that change what is already on the frame inside a rectangle or mask. */
  private drawArea(
    item: Item,
    pose: Pose,
    unit: number,
    w: number,
    h: number,
    table: Uint16Array | null,
    seed: number
  ): void {
    const { ctx, canvas, layer, copy, fx } = this;
    const cw = canvas.width;
    const ch = canvas.height;
    const l = layer.getContext("2d")!;
    l.setTransform(1, 0, 0, 1, 0, 0);
    l.globalCompositeOperation = "source-over";
    l.clearRect(0, 0, cw, ch);
    const spotlight = item.kind === "region" && item.region === "spotlight";
    if (spotlight) {
      l.fillStyle = `rgba(0,0,0,${clamp(item.strength / 100, 0, 1)})`;
      l.fillRect(0, 0, cw, ch);
    } else if (item.kind === "region" && item.region === "pixelate") {
      const size = Math.max(2, Math.round(item.strength * unit));
      const c = copy.getContext("2d")!;
      const [nw, nh] = [Math.ceil(cw / size), Math.ceil(ch / size)];
      c.imageSmoothingQuality = "medium";
      c.clearRect(0, 0, nw, nh);
      c.drawImage(canvas, 0, 0, nw * size, nh * size, 0, 0, nw, nh);
      l.imageSmoothingEnabled = false;
      l.drawImage(copy, 0, 0, nw, nh, 0, 0, nw * size, nh * size);
      l.imageSmoothingEnabled = true;
    } else if (fx) {
      const blur = item.kind === "region" ? item.strength * unit : item.fx.blur * unit;
      const effects = item.kind === "region" ? undefined : { ...item.fx, chroma: false };
      l.drawImage(fx.process(canvas, cw, ch, { fx: effects, table, blur, seed }), 0, 0);
    } else return;
    // Keep only what lies inside the item's shape (or outside of it, for a spotlight).
    this.copyFill("#ffffff");
    let shape: CanvasImageSource = this.white;
    let [sw, sh] = [2, 2];
    if (fx && item.mask.shape !== "none") {
      [sw, sh] = [clamp(Math.round(w), 2, 2048), clamp(Math.round(h), 2, 2048)];
      shape = fx.process(this.white, sw, sh, { mask: item.mask, maskSize: [w, h], maskUnit: unit });
    }
    l.save();
    l.globalCompositeOperation = spotlight ? "destination-out" : "destination-in";
    this.paint(l, shape, sw, sh, item, pose, unit, w, h);
    l.restore();
    ctx.globalAlpha = pose.opacity;
    ctx.globalCompositeOperation = "source-over";
    ctx.drawImage(layer, 0, 0);
    ctx.globalAlpha = 1;
  }
}
