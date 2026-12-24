/** Turns colour settings into one lookup table, used by both the preview and the export. */
import type { Grade } from "./model";

export const LUT_SIZE = 33;
type RGB = [number, number, number];

export interface Cube {
  size: number;
  min: RGB;
  max: RGB;
  data: Float32Array;
}

type Tweaks = Partial<Omit<Grade, "preset" | "lutPath" | "lutAmount">>;

export const LOOKS: { id: string; name: string; grade: Tweaks }[] = [
  { id: "none", name: "None", grade: {} },
  { id: "cinematic", name: "Cinematic", grade: { contrast: 0.18, saturation: -0.12, temperature: 0.12, shadows: -0.1, highlights: -0.08 } },
  { id: "tealorange", name: "Teal & Orange", grade: { contrast: 0.15, saturation: 0.2, temperature: 0.3, tint: -0.12 } },
  { id: "vivid", name: "Vivid", grade: { contrast: 0.12, saturation: 0.45, exposure: 0.05 } },
  { id: "warm", name: "Golden hour", grade: { temperature: 0.45, exposure: 0.08, saturation: 0.12, highlights: 0.1 } },
  { id: "cool", name: "Cool blue", grade: { temperature: -0.4, contrast: 0.08 } },
  { id: "bw", name: "Black & white", grade: { saturation: -1, contrast: 0.15 } },
  { id: "noir", name: "Noir", grade: { saturation: -1, contrast: 0.5, shadows: -0.25 } },
  { id: "vintage", name: "Vintage", grade: { saturation: -0.3, temperature: 0.25, contrast: -0.12, shadows: 0.25, highlights: -0.15 } },
  { id: "faded", name: "Faded film", grade: { contrast: -0.2, saturation: -0.2, shadows: 0.35 } },
  { id: "night", name: "Night", grade: { exposure: -0.5, temperature: -0.35, contrast: 0.2, saturation: -0.2 } },
  { id: "screen", name: "Screen boost", grade: { contrast: 0.1, saturation: 0.12, gamma: 1.05 } },
];

const luma = (c: RGB) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
const unit = (v: number) => Math.min(1, Math.max(0, v));

function tweak(c: RGB, g: Tweaks): RGB {
  const gain = Math.pow(2, g.exposure ?? 0);
  const temp = g.temperature ?? 0;
  const tint = g.tint ?? 0;
  let o: RGB = [
    c[0] * gain * (1 + 0.25 * temp),
    c[1] * gain * (1 - 0.15 * tint),
    c[2] * gain * (1 - 0.25 * temp),
  ];
  const contrast = 1 + (g.contrast ?? 0);
  o = o.map((v) => unit((v - 0.5) * contrast + 0.5)) as RGB;
  const l = luma(o);
  const lift = (g.shadows ?? 0) * 0.35 * (1 - l) * (1 - l) + (g.highlights ?? 0) * 0.35 * l * l;
  o = o.map((v) => unit(v + lift)) as RGB;
  const gamma = g.gamma ?? 1;
  if (gamma !== 1) o = o.map((v) => Math.pow(v, 1 / gamma)) as RGB;
  const sat = 1 + (g.saturation ?? 0);
  if (sat !== 1) {
    const y = luma(o);
    o = o.map((v) => unit(y + (v - y) * sat)) as RGB;
  }
  if (g.hue) {
    // Rotation around the grey axis.
    const a = (g.hue * Math.PI) / 180;
    const cos = Math.cos(a);
    const k = (1 - cos) / 3;
    const s = Math.sin(a) * Math.sqrt(1 / 3);
    o = [
      unit(o[0] * (cos + k) + o[1] * (k - s) + o[2] * (k + s)),
      unit(o[0] * (k + s) + o[1] * (cos + k) + o[2] * (k - s)),
      unit(o[0] * (k - s) + o[1] * (k + s) + o[2] * (cos + k)),
    ];
  }
  return o;
}

export function parseCube(text: string): Cube {
  let size = 0;
  let min: RGB = [0, 0, 0];
  let max: RGB = [1, 1, 1];
  const values: number[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#") || line.startsWith("TITLE")) continue;
    const parts = line.split(/\s+/);
    if (parts[0] === "LUT_3D_SIZE") size = parseInt(parts[1], 10);
    else if (parts[0] === "LUT_1D_SIZE") throw new Error("This is a 1D LUT. Please choose a 3D .cube file.");
    else if (parts[0] === "DOMAIN_MIN") min = parts.slice(1, 4).map(Number) as RGB;
    else if (parts[0] === "DOMAIN_MAX") max = parts.slice(1, 4).map(Number) as RGB;
    else if (/^[-+.\d]/.test(line)) values.push(+parts[0], +parts[1], +parts[2]);
  }
  if (size < 2 || values.length !== size ** 3 * 3 || values.some((v) => !Number.isFinite(v))) {
    throw new Error("This .cube file is incomplete or damaged.");
  }
  return { size, min, max, data: Float32Array.from(values) };
}

function sampleCube(cube: Cube, c: RGB): RGB {
  const n = cube.size - 1;
  const base = [0, 0, 0];
  const frac = [0, 0, 0];
  for (let i = 0; i < 3; i++) {
    const p = unit((c[i] - cube.min[i]) / (cube.max[i] - cube.min[i])) * n;
    base[i] = Math.min(n - 1, Math.floor(p));
    frac[i] = p - base[i];
  }
  const out: RGB = [0, 0, 0];
  for (let k = 0; k < 8; k++) {
    const h = [k & 1, (k >> 1) & 1, (k >> 2) & 1];
    const w = h.reduce((m, v, i) => m * (v ? frac[i] : 1 - frac[i]), 1);
    if (!w) continue;
    const at = ((base[2] + h[2]) * cube.size * cube.size + (base[1] + h[1]) * cube.size + base[0] + h[0]) * 3;
    for (let i = 0; i < 3; i++) out[i] += cube.data[at + i] * w;
  }
  return out.map(unit) as RGB;
}

export function gradeColor(c: RGB, g: Grade, cube: Cube | null): RGB {
  const look = LOOKS.find((l) => l.id === g.preset);
  let o = look && look.id !== "none" ? tweak(c, look.grade) : c;
  o = tweak(o, g);
  if (cube && g.lutAmount > 0) {
    const s = sampleCube(cube, o);
    o = o.map((v, i) => v + (s[i] - v) * g.lutAmount) as RGB;
  }
  return o;
}

export const isGraded = (g: Grade): boolean =>
  g.preset !== "none" || !!g.lutPath || g.gamma !== 1 ||
  !!(g.exposure || g.contrast || g.saturation || g.temperature || g.tint || g.hue || g.shadows || g.highlights);

const tables = new Map<string, Uint16Array>();

/** 33³ RGB values of 16 bits, red changing fastest. Null when the settings change nothing. */
export function gradeTable(g: Grade, cube: Cube | null): Uint16Array | null {
  if (!isGraded(g)) return null;
  const key = JSON.stringify(g) + (cube ? "+" : "-");
  let table = tables.get(key);
  if (!table) {
    table = new Uint16Array(LUT_SIZE ** 3 * 3);
    const n = LUT_SIZE - 1;
    let at = 0;
    for (let b = 0; b <= n; b++)
      for (let gr = 0; gr <= n; gr++)
        for (let r = 0; r <= n; r++) for (const v of gradeColor([r / n, gr / n, b / n], g, cube)) table[at++] = Math.round(v * 65535);
    // Dragging a slider creates many tables; only recent ones are worth keeping.
    if (tables.size > 60) tables.delete(tables.keys().next().value!);
    tables.set(key, table);
  }
  return table;
}
