/** WebGL effects for the preview; the formulas match `src-tauri/src/editor/compositor.rs`. */
import { LUT_SIZE } from "./grade";
import type { Effects, Mask } from "./model";

const VERTEX = `#version 300 es
in vec2 p; out vec2 uv;
void main(){ uv = p * 0.5 + 0.5; gl_Position = vec4(p, 0.0, 1.0); }`;

const HEAD = `#version 300 es
precision highp float; precision highp sampler3D;
in vec2 uv; out vec4 o; uniform sampler2D tex; uniform vec2 size;
`;

/** Straight colour in, premultiplied colour out. */
const MAIN = `${HEAD}
uniform sampler3D lut; uniform bool useLut; uniform bool chroma; uniform vec3 key;
uniform vec3 chromaP; uniform float sharpen, vignette, grain, seed;
vec2 plane(vec3 c){ return vec2(-0.168736*c.r-0.331264*c.g+0.5*c.b, 0.5*c.r-0.418688*c.g-0.081312*c.b); }
void main(){
  vec4 s = texture(tex, uv); vec3 c = s.rgb; float a = s.a;
  if (chroma) {
    a *= smoothstep(chromaP.x, chromaP.x + max(chromaP.y, 1e-5), distance(plane(c), plane(key)));
    if (key.g >= key.r && key.g >= key.b) { float l = max(c.r, c.b); if (c.g > l) c.g += (l - c.g) * chromaP.z; }
    else if (key.b >= key.r) { float l = max(c.r, c.g); if (c.b > l) c.b += (l - c.b) * chromaP.z; }
    else { float l = max(c.g, c.b); if (c.r > l) c.r += (l - c.r) * chromaP.z; }
  }
  if (sharpen > 0.0) {
    vec2 d = 1.0 / size;
    vec3 n = texture(tex, uv + vec2(d.x, 0.0)).rgb + texture(tex, uv - vec2(d.x, 0.0)).rgb
           + texture(tex, uv + vec2(0.0, d.y)).rgb + texture(tex, uv - vec2(0.0, d.y)).rgb;
    c += (s.rgb - n * 0.25) * 2.0 * sharpen;
  }
  c = clamp(c, 0.0, 1.0);
  if (useLut) c = texture(lut, (c * ${LUT_SIZE - 1}.0 + 0.5) / ${LUT_SIZE}.0).rgb;
  if (vignette > 0.0) c *= 1.0 - vignette * smoothstep(0.3, 0.75, length(uv - 0.5));
  if (grain > 0.0) {
    float n = fract(sin(dot(floor(uv * size) + seed, vec2(12.9898, 78.233))) * 43758.5453) - 0.5;
    c += n * 0.25 * grain;
  }
  c = clamp(c, 0.0, 1.0);
  o = vec4(c * a, a);
}`;

const BLUR = `${HEAD}
uniform vec2 dir; uniform float sigma;
void main(){
  float gap = max(1.0, sigma / 6.0); vec4 sum = vec4(0.0); float total = 0.0;
  for (int i = -20; i <= 20; i++) {
    float x = float(i) * gap; if (abs(x) > sigma * 3.0 + 0.5) continue;
    float w = exp(-x * x / (2.0 * sigma * sigma));
    sum += texture(tex, uv + dir * x / size) * w; total += w;
  }
  o = sum / total;
}`;

const MASK = `${HEAD}
uniform vec4 area; uniform vec2 px; uniform float feather, radius; uniform bool ellipse, invert;
void main(){
  vec2 q = (vec2(uv.x, 1.0 - uv.y) - area.xy) * px; vec2 half_ = max(area.zw * px * 0.5, vec2(0.01)); float d;
  float m = min(half_.x, half_.y);
  if (ellipse) d = (length(q / half_) - 1.0) * m;
  else { float r = clamp(radius, 0.0, 1.0) * m; vec2 e = abs(q) - half_ + r; d = length(max(e, 0.0)) + min(max(e.x, e.y), 0.0) - r; }
  float k = clamp(0.5 - d / max(feather, 1.0), 0.0, 1.0);
  o = texture(tex, uv) * (invert ? 1.0 - k : k);
}`;

const hex = (h: string): [number, number, number] => {
  const n = parseInt(h.replace("#", "").padEnd(6, "0"), 16) || 0;
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
};

interface Program {
  id: WebGLProgram;
  at: (name: string) => WebGLUniformLocation | null;
}

interface Target {
  tex: WebGLTexture;
  fbo: WebGLFramebuffer;
}

export interface FxOptions {
  fx?: Effects;
  table?: Uint16Array | null;
  /** Gaussian sigma in output pixels. */
  blur?: number;
  mask?: Mask;
  /** Displayed size of the item and size of a project pixel, in the units of `feather`. */
  maskSize?: [number, number];
  maskUnit?: number;
  seed?: number;
}

export const needsFx = (fx: Effects, table: Uint16Array | null, mask: Mask): boolean =>
  !!table || fx.chroma || fx.blur > 0 || fx.sharpen > 0 || fx.vignette > 0 || fx.grain > 0 || mask.shape !== "none";

export class FxRenderer {
  readonly canvas = document.createElement("canvas");
  private gl: WebGL2RenderingContext;
  private main!: Program;
  private blurP!: Program;
  private maskP!: Program;
  private input!: WebGLTexture;
  private targets: Target[] = [];
  private targetSize = "";
  private luts = new Map<Uint16Array, WebGLTexture>();

  constructor() {
    const gl = this.canvas.getContext("webgl2", { premultipliedAlpha: true, antialias: false });
    if (!gl) throw new Error("WebGL 2 is not available.");
    this.gl = gl;
    this.canvas.addEventListener("webglcontextlost", (e) => e.preventDefault());
    this.canvas.addEventListener("webglcontextrestored", () => this.setup());
    this.setup();
  }

  private setup(): void {
    const gl = this.gl;
    this.luts.clear();
    this.targets = [];
    this.targetSize = "";
    this.main = this.program(MAIN);
    this.blurP = this.program(BLUR);
    this.maskP = this.program(MASK);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    this.input = this.texture();
  }

  private program(fragment: string): Program {
    const gl = this.gl;
    const id = gl.createProgram()!;
    for (const [type, code] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, fragment]] as const) {
      const shader = gl.createShader(type)!;
      gl.shaderSource(shader, code);
      gl.compileShader(shader);
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS) && !gl.isContextLost()) {
        throw new Error(gl.getShaderInfoLog(shader) ?? "Shader error");
      }
      gl.attachShader(id, shader);
    }
    gl.bindAttribLocation(id, 0, "p");
    gl.linkProgram(id);
    const cache = new Map<string, WebGLUniformLocation | null>();
    return {
      id,
      at: (name) => {
        if (!cache.has(name)) cache.set(name, gl.getUniformLocation(id, name));
        return cache.get(name)!;
      },
    };
  }

  private texture(): WebGLTexture {
    const gl = this.gl;
    const tex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    for (const [k, v] of [
      [gl.TEXTURE_MIN_FILTER, gl.LINEAR],
      [gl.TEXTURE_MAG_FILTER, gl.LINEAR],
      [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE],
      [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE],
    ])
      gl.texParameteri(gl.TEXTURE_2D, k, v);
    return tex;
  }

  private resize(w: number, h: number): void {
    const gl = this.gl;
    if (this.targetSize === `${w}x${h}`) return;
    this.targetSize = `${w}x${h}`;
    this.canvas.width = w;
    this.canvas.height = h;
    for (const t of this.targets) {
      gl.deleteTexture(t.tex);
      gl.deleteFramebuffer(t.fbo);
    }
    this.targets = [0, 1].map(() => {
      const tex = this.texture();
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      const fbo = gl.createFramebuffer()!;
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
      return { tex, fbo };
    });
  }

  private lut(table: Uint16Array): WebGLTexture {
    const gl = this.gl;
    let tex = this.luts.get(table);
    gl.activeTexture(gl.TEXTURE1);
    if (!tex) {
      tex = gl.createTexture()!;
      gl.bindTexture(gl.TEXTURE_3D, tex);
      const data = new Uint8Array(LUT_SIZE ** 3 * 4);
      for (let i = 0; i < LUT_SIZE ** 3; i++) {
        for (let c = 0; c < 3; c++) data[i * 4 + c] = table[i * 3 + c] / 257;
        data[i * 4 + 3] = 255;
      }
      // The flip meant for pictures would also apply here and is not allowed for 3D textures.
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
      gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGBA8, LUT_SIZE, LUT_SIZE, LUT_SIZE, 0, gl.RGBA, gl.UNSIGNED_BYTE, data);
      for (const [k, v] of [
        [gl.TEXTURE_MIN_FILTER, gl.LINEAR],
        [gl.TEXTURE_MAG_FILTER, gl.LINEAR],
        [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE],
        [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE],
        [gl.TEXTURE_WRAP_R, gl.CLAMP_TO_EDGE],
      ])
        gl.texParameteri(gl.TEXTURE_3D, k, v);
      if (this.luts.size > 40) {
        const [old, oldTex] = this.luts.entries().next().value!;
        gl.deleteTexture(oldTex);
        this.luts.delete(old);
      }
      this.luts.set(table, tex);
    }
    gl.bindTexture(gl.TEXTURE_3D, tex);
    gl.activeTexture(gl.TEXTURE0);
    return tex;
  }

  /** Returns this renderer's canvas; use it before the next call. */
  process(source: TexImageSource, width: number, height: number, opt: FxOptions): HTMLCanvasElement {
    const gl = this.gl;
    const w = Math.max(1, Math.round(width));
    const h = Math.max(1, Math.round(height));
    this.resize(w, h);
    gl.viewport(0, 0, w, h);
    gl.disable(gl.BLEND);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.input);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);

    const passes: ((last: boolean) => void)[] = [];
    const use = (p: Program) => {
      gl.useProgram(p.id);
      gl.uniform1i(p.at("tex"), 0);
      gl.uniform2f(p.at("size"), w, h);
    };
    passes.push(() => {
      const { fx, table } = opt;
      const p = this.main;
      use(p);
      gl.uniform1i(p.at("lut"), 1);
      gl.uniform1i(p.at("useLut"), table ? 1 : 0);
      if (table) this.lut(table);
      gl.uniform1i(p.at("chroma"), fx?.chroma ? 1 : 0);
      gl.uniform3f(p.at("key"), ...hex(fx?.chromaColor ?? "#000000"));
      gl.uniform3f(p.at("chromaP"), fx?.chromaSimilarity ?? 0, fx?.chromaSmooth ?? 0, fx?.chromaSpill ?? 0);
      gl.uniform1f(p.at("sharpen"), fx?.sharpen ?? 0);
      gl.uniform1f(p.at("vignette"), fx?.vignette ?? 0);
      gl.uniform1f(p.at("grain"), fx?.grain ?? 0);
      gl.uniform1f(p.at("seed"), (opt.seed ?? 0) % 997);
    });
    const sigma = opt.blur ?? 0;
    if (sigma >= 0.3) {
      for (const [x, y] of [[1, 0], [0, 1]]) {
        passes.push(() => {
          use(this.blurP);
          gl.uniform2f(this.blurP.at("dir"), x, y);
          gl.uniform1f(this.blurP.at("sigma"), sigma);
        });
      }
    }
    const mask = opt.mask;
    if (mask && mask.shape !== "none") {
      passes.push(() => {
        const p = this.maskP;
        use(p);
        gl.uniform4f(p.at("area"), mask.x, mask.y, mask.w, mask.h);
        gl.uniform2f(p.at("px"), ...(opt.maskSize ?? [w, h]));
        gl.uniform1f(p.at("feather"), mask.feather * (opt.maskUnit ?? 1));
        gl.uniform1f(p.at("radius"), mask.radius);
        gl.uniform1i(p.at("ellipse"), mask.shape === "ellipse" ? 1 : 0);
        gl.uniform1i(p.at("invert"), mask.invert ? 1 : 0);
      });
    }
    let from = this.input;
    passes.forEach((pass, i) => {
      const last = i === passes.length - 1;
      const to = this.targets[i % 2];
      gl.bindFramebuffer(gl.FRAMEBUFFER, last ? null : to.fbo);
      pass(last);
      gl.bindTexture(gl.TEXTURE_2D, from);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      from = to.tex;
    });
    return this.canvas;
  }
}
