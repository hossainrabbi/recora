/** Draws titles and captions. The export uses these same pictures, so every script renders alike. */
import type { Item } from "./model";

export interface Raster {
  canvas: HTMLCanvasElement;
  /** Size at scale 1, in project pixels. */
  w: number;
  h: number;
}

function wrap(ctx: CanvasRenderingContext2D, content: string, maxWidth: number): string[] {
  const lines = content.split("\n");
  if (maxWidth <= 0) return lines;
  return lines.flatMap((line) => {
    const out: string[] = [];
    let current = "";
    for (const word of line.split(" ")) {
      const next = current ? `${current} ${word}` : word;
      if (current && ctx.measureText(next).width > maxWidth) {
        out.push(current);
        current = word;
      } else current = next;
    }
    return [...out, current];
  });
}

export function rasterizeText(item: Item, scale: number): Raster {
  const s = item.text;
  const canvas = document.createElement("canvas");
  let ctx = canvas.getContext("2d")!;
  const setup = () => {
    // Nirmala UI has the Bangla and Hindi letters most Latin fonts lack.
    ctx.font = `${s.italic ? "italic " : ""}${s.bold ? "700" : "400"} ${s.size}px "${s.font}", "Nirmala UI", "Segoe UI Emoji", sans-serif`;
    ctx.letterSpacing = `${s.spacing}px`;
    ctx.textBaseline = "alphabetic";
    ctx.lineJoin = "round";
  };
  setup();
  const lines = wrap(ctx, s.content || " ", s.maxWidth);
  const width = Math.max(1, ...lines.map((l) => ctx.measureText(l).width));
  const line = s.size * s.lineHeight;
  const pad = Math.ceil(s.size * 0.25 + s.strokeWidth + s.shadow * 2);
  const w = Math.ceil(width) + pad * 2;
  const h = Math.ceil(line * lines.length) + pad * 2;
  // Very large text is drawn smaller and scaled up rather than failing.
  const k = Math.min(scale, 8000 / w, 8000 / h);
  canvas.width = Math.max(1, Math.round(w * k));
  canvas.height = Math.max(1, Math.round(h * k));
  ctx = canvas.getContext("2d")!;
  ctx.scale(canvas.width / w, canvas.height / h);
  setup();
  if (s.backgroundOpacity > 0) {
    ctx.globalAlpha = s.backgroundOpacity;
    ctx.fillStyle = s.background;
    ctx.beginPath();
    ctx.roundRect(0, 0, w, h, Math.min(s.size * 0.2, h / 2));
    ctx.fill();
    ctx.globalAlpha = 1;
  }
  const paint = (draw: (text: string, x: number, y: number) => void) =>
    lines.forEach((l, i) => {
      const lw = ctx.measureText(l).width;
      const x = pad + (s.align === "left" ? 0 : s.align === "right" ? width - lw : (width - lw) / 2);
      draw(l, x, pad + line * i + line / 2 + s.size * 0.35);
    });
  const shadow = (on: boolean) => {
    // Canvas shadows ignore the transform, so they need the scale applied by hand.
    ctx.shadowColor = on ? "rgba(0,0,0,0.75)" : "transparent";
    ctx.shadowBlur = on ? s.shadow * k : 0;
    ctx.shadowOffsetX = ctx.shadowOffsetY = on ? s.shadow * 0.35 * k : 0;
  };
  shadow(s.shadow > 0);
  if (s.strokeWidth > 0) {
    ctx.strokeStyle = s.strokeColor;
    ctx.lineWidth = s.strokeWidth * 2;
    paint((t, x, y) => ctx.strokeText(t, x, y));
    shadow(false);
  }
  ctx.fillStyle = item.color;
  paint((t, x, y) => ctx.fillText(t, x, y));
  return { canvas, w, h };
}

const cache = new Map<string, Raster>();

export function cachedText(item: Item, scale: number): Raster {
  const k = Math.max(0.25, Math.ceil(scale * 4) / 4);
  const key = JSON.stringify([item.text, item.color, k]);
  let raster = cache.get(key);
  if (!raster) {
    raster = rasterizeText(item, k);
    if (cache.size > 150) cache.delete(cache.keys().next().value!);
    cache.set(key, raster);
  }
  return raster;
}
