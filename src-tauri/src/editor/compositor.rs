//! Software compositor. Layers are premultiplied RGBA; the frame below them is always opaque.
//! Every operation works on rows in parallel, so a frame costs a few milliseconds.

use super::model::{Crop, Effects, Mask};

pub struct Picture {
    pub w: usize,
    pub h: usize,
    pub data: Vec<u8>,
    pub opaque: bool,
}

/// Where a layer goes: centre and size in output pixels, rotation in degrees.
#[derive(Clone, Copy)]
pub struct Placement {
    pub cx: f64,
    pub cy: f64,
    pub w: f64,
    pub h: f64,
    pub rotation: f64,
}

pub struct Style<'a> {
    pub opacity: f64,
    pub blend: &'a str,
    pub flip_h: bool,
    pub flip_v: bool,
    pub crop: &'a Crop,
    pub mask: &'a Mask,
    /// Output pixels per project pixel, for the mask's feather.
    pub unit: f64,
    pub wipe_l: f64,
    pub wipe_r: f64,
}

/// 3D colour lookup table with `SIZE` steps per channel, red changing fastest.
pub struct Lut {
    table: Vec<[f32; 3]>,
}

impl Lut {
    pub const SIZE: usize = 33;

    /// Reads little-endian 16-bit values as written by the frontend.
    pub fn from_bytes(bytes: &[u8]) -> Result<Self, String> {
        let count = Self::SIZE * Self::SIZE * Self::SIZE;
        if bytes.len() != count * 6 {
            return Err(format!("Colour table has {} bytes, expected {}.", bytes.len(), count * 6));
        }
        let value = |i: usize| u16::from_le_bytes([bytes[i], bytes[i + 1]]) as f32 / 65535.0 * 255.0;
        Ok(Self {
            table: (0..count).map(|i| [value(i * 6), value(i * 6 + 2), value(i * 6 + 4)]).collect(),
        })
    }

    /// Tetrahedral interpolation: as smooth as mixing all eight corners, with half the work.
    #[inline(always)]
    fn apply(&self, rgb: [f32; 3]) -> [f32; 3] {
        const N: usize = Lut::SIZE - 1;
        const STEP: [usize; 3] = [1, Lut::SIZE, Lut::SIZE * Lut::SIZE];
        let mut index = 0;
        let mut frac = [0f32; 3];
        for c in 0..3 {
            let p = rgb[c].clamp(0.0, 255.0) * (N as f32 / 255.0);
            let base = (p as usize).min(N - 1);
            frac[c] = p - base as f32;
            index += base * STEP[c];
        }
        let [r, g, b] = frac;
        // Walk from the lower to the upper corner along the axes in order of their fractions.
        let order = if r >= g {
            if g >= b {
                [0, 1, 2]
            } else if r >= b {
                [0, 2, 1]
            } else {
                [2, 0, 1]
            }
        } else if r >= b {
            [1, 0, 2]
        } else if g >= b {
            [1, 2, 0]
        } else {
            [2, 1, 0]
        };
        let v0 = &self.table[index];
        let v1 = &self.table[index + STEP[order[0]]];
        let v2 = &self.table[index + STEP[order[0]] + STEP[order[1]]];
        let v3 = &self.table[index + STEP[0] + STEP[1] + STEP[2]];
        let (f1, f2, f3) = (frac[order[0]], frac[order[1]], frac[order[2]]);
        let mut out = [0f32; 3];
        for c in 0..3 {
            out[c] = v0[c] * (1.0 - f1) + v1[c] * (f1 - f2) + v2[c] * (f2 - f3) + v3[c] * f3;
        }
        out
    }
}

fn threads() -> usize {
    std::thread::available_parallelism().map(|n| n.get()).unwrap_or(4).clamp(1, 16)
}

/// Calls `work(y, row)` for every row of `data`, spread over the CPU cores.
fn for_rows(data: &mut [u8], row_len: usize, work: impl Fn(usize, &mut [u8]) + Sync) {
    let rows = data.len() / row_len;
    let band = rows.div_ceil(threads()).max(1);
    if rows < 32 {
        data.chunks_mut(row_len).enumerate().for_each(|(y, row)| work(y, row));
        return;
    }
    std::thread::scope(|scope| {
        for (i, chunk) in data.chunks_mut(band * row_len).enumerate() {
            let work = &work;
            scope.spawn(move || {
                for (j, row) in chunk.chunks_mut(row_len).enumerate() {
                    work(i * band + j, row);
                }
            });
        }
    });
}

fn smoothstep(a: f32, b: f32, x: f32) -> f32 {
    let t = ((x - a) / (b - a).max(1e-5)).clamp(0.0, 1.0);
    t * t * (3.0 - 2.0 * t)
}

fn chroma_plane(rgb: [f32; 3]) -> [f32; 2] {
    let [r, g, b] = [rgb[0] / 255.0, rgb[1] / 255.0, rgb[2] / 255.0];
    [-0.168736 * r - 0.331264 * g + 0.5 * b, 0.5 * r - 0.418688 * g - 0.081312 * b]
}

impl Picture {
    pub fn new(w: usize, h: usize, color: [u8; 3]) -> Self {
        let mut data = Vec::with_capacity(w * h * 4);
        for _ in 0..w * h {
            data.extend_from_slice(&[color[0], color[1], color[2], 255]);
        }
        Self { w, h, data, opaque: true }
    }

    pub fn fill(&mut self, color: [u8; 3]) {
        for px in self.data.chunks_exact_mut(4) {
            px.copy_from_slice(&[color[0], color[1], color[2], 255]);
        }
    }

    /// Wraps straight-alpha pixels.
    pub fn from_straight(w: usize, h: usize, data: Vec<u8>) -> Self {
        let opaque = data.chunks_exact(4).all(|p| p[3] == 255);
        Self { w, h, data, opaque }
    }

    pub fn premultiply(&mut self) {
        self.opaque = self.data.chunks_exact(4).all(|p| p[3] == 255);
        if self.opaque {
            return;
        }
        for_rows(&mut self.data, self.w * 4, |_, row| {
            for p in row.chunks_exact_mut(4) {
                let a = p[3] as u32;
                for c in &mut p[..3] {
                    *c = ((*c as u32 * a + 127) / 255) as u8;
                }
            }
        });
    }

    /// Runs the per-pixel effects on straight-alpha pixels. `seed` changes the film grain.
    pub fn apply_effects(&mut self, fx: &Effects, lut: Option<&Lut>, seed: u32) {
        let (w, h) = (self.w, self.h);
        if !(fx.chroma || lut.is_some() || fx.sharpen > 0.0 || fx.vignette > 0.0 || fx.grain > 0.0) {
            return;
        }
        if let (Some(lut), true) = (lut, !fx.chroma && fx.sharpen <= 0.0 && fx.vignette <= 0.0 && fx.grain <= 0.0) {
            for_rows(&mut self.data, w * 4, |_, row| {
                let mut last = ([0u8; 3], [0u8; 3]);
                last.1 = lut.apply([0.0; 3]).map(|v| (v + 0.5) as u8);
                for p in row.chunks_exact_mut(4) {
                    let key = [p[0], p[1], p[2]];
                    // Screens are full of runs of one colour.
                    if key != last.0 {
                        last = (key, lut.apply(key.map(|v| v as f32)).map(|v| (v + 0.5) as u8));
                    }
                    p[..3].copy_from_slice(&last.1);
                }
            });
            return;
        }
        let original = (fx.sharpen > 0.0).then(|| self.data.clone());
        let key = super::model::parse_color(&fx.chroma_color).map(|c| c as f32);
        let key_plane = chroma_plane(key);
        let dominant = if key[1] >= key[0] && key[1] >= key[2] {
            1
        } else if key[2] >= key[0] {
            2
        } else {
            0
        };
        for_rows(&mut self.data, w * 4, |y, row| {
            for x in 0..w {
                let p = &mut row[x * 4..x * 4 + 4];
                if p[3] == 0 {
                    continue;
                }
                let mut c = [p[0] as f32, p[1] as f32, p[2] as f32];
                let mut alpha = p[3] as f32;
                if fx.chroma {
                    let plane = chroma_plane(c);
                    let distance = (plane[0] - key_plane[0]).hypot(plane[1] - key_plane[1]);
                    let sim = fx.chroma_similarity as f32;
                    alpha *= smoothstep(sim, sim + fx.chroma_smooth as f32, distance);
                    let limit = c[(dominant + 1) % 3].max(c[(dominant + 2) % 3]);
                    if c[dominant] > limit {
                        c[dominant] += (limit - c[dominant]) * fx.chroma_spill as f32;
                    }
                }
                if let Some(src) = &original {
                    let at = |x: usize, y: usize, ch: usize| src[(y * w + x) * 4 + ch] as f32;
                    for (ch, v) in c.iter_mut().enumerate() {
                        let around = at(x.saturating_sub(1), y, ch)
                            + at((x + 1).min(w - 1), y, ch)
                            + at(x, y.saturating_sub(1), ch)
                            + at(x, (y + 1).min(h - 1), ch);
                        *v += (at(x, y, ch) - around * 0.25) * 2.0 * fx.sharpen as f32;
                    }
                }
                if let Some(lut) = lut {
                    c = lut.apply(c);
                }
                if fx.vignette > 0.0 {
                    let u = (x as f32 + 0.5) / w as f32 - 0.5;
                    let v = (y as f32 + 0.5) / h as f32 - 0.5;
                    let k = 1.0 - fx.vignette as f32 * smoothstep(0.3, 0.75, u.hypot(v));
                    c = c.map(|v| v * k);
                }
                if fx.grain > 0.0 {
                    let mut n = (x as u32).wrapping_mul(374_761_393)
                        ^ (y as u32).wrapping_mul(668_265_263)
                        ^ seed.wrapping_mul(2_246_822_519);
                    n = (n ^ (n >> 13)).wrapping_mul(1_274_126_177);
                    let noise = ((n ^ (n >> 16)) & 0xffff) as f32 / 65535.0 - 0.5;
                    c = c.map(|v| v + noise * 64.0 * fx.grain as f32);
                }
                for ch in 0..3 {
                    p[ch] = (c[ch] + 0.5).clamp(0.0, 255.0) as u8;
                }
                p[3] = (alpha + 0.5).clamp(0.0, 255.0) as u8;
            }
        });
    }

    /// Gaussian blur of premultiplied pixels; the edge colour continues outwards.
    pub fn blur(&mut self, sigma: f64) {
        if sigma < 0.3 || self.w == 0 || self.h == 0 {
            return;
        }
        // A wide blur looks the same at reduced size and is far cheaper there.
        let factor = ((sigma / 3.0) as usize).clamp(1, 32);
        if factor > 1 {
            let mut small = self.shrink(factor);
            small.blur_exact(sigma / factor as f64);
            let w = self.w;
            for_rows(&mut self.data, w * 4, |y, row| {
                let sy = (y as f32 + 0.5) / factor as f32 - 0.5;
                for x in 0..w {
                    let c = small.sample((x as f32 + 0.5) / factor as f32 - 0.5, sy);
                    for ch in 0..4 {
                        row[x * 4 + ch] = c[ch];
                    }
                }
            });
        } else {
            self.blur_exact(sigma);
        }
    }

    fn shrink(&self, k: usize) -> Picture {
        let (w, h) = (self.w.div_ceil(k), self.h.div_ceil(k));
        let mut data = vec![0u8; w * h * 4];
        for_rows(&mut data, w * 4, |y, row| {
            for x in 0..w {
                let mut sum = [0u32; 4];
                // Past the edge, repeat the last pixel so border blocks stay aligned.
                for j in 0..k {
                    let sy = (y * k + j).min(self.h - 1);
                    for i in 0..k {
                        let sx = (x * k + i).min(self.w - 1);
                        let p = &self.data[(sy * self.w + sx) * 4..][..4];
                        for ch in 0..4 {
                            sum[ch] += p[ch] as u32;
                        }
                    }
                }
                let n = (k * k) as u32;
                for ch in 0..4 {
                    row[x * 4 + ch] = ((sum[ch] + n / 2) / n) as u8;
                }
            }
        });
        Picture { w, h, data, opaque: self.opaque }
    }

    fn blur_exact(&mut self, sigma: f64) {
        let radius = (sigma * 3.0).ceil() as isize;
        let mut kernel: Vec<f32> =
            (-radius..=radius).map(|i| (-((i * i) as f64) / (2.0 * sigma * sigma)).exp() as f32).collect();
        let total: f32 = kernel.iter().sum();
        kernel.iter_mut().for_each(|k| *k /= total);
        let (w, h) = (self.w as isize, self.h as isize);
        let line = self.w * 4;
        let mut middle = vec![0u8; self.data.len()];
        let src = &self.data;
        for_rows(&mut middle, line, |y, row| {
            let src = &src[y * line..(y + 1) * line];
            for x in 0..w {
                let mut acc = [0.5f32; 4];
                for (i, k) in kernel.iter().enumerate() {
                    let sx = (x + i as isize - radius).clamp(0, w - 1) as usize * 4;
                    for ch in 0..4 {
                        acc[ch] += src[sx + ch] as f32 * k;
                    }
                }
                for ch in 0..4 {
                    row[x as usize * 4 + ch] = acc[ch] as u8;
                }
            }
        });
        for_rows(&mut self.data, line, |y, row| {
            let mut acc = vec![0.5f32; line];
            for (i, k) in kernel.iter().enumerate() {
                let sy = (y as isize + i as isize - radius).clamp(0, h - 1) as usize;
                for (a, s) in acc.iter_mut().zip(&middle[sy * line..(sy + 1) * line]) {
                    *a += *s as f32 * k;
                }
            }
            for (out, a) in row.iter_mut().zip(acc) {
                *out = a as u8;
            }
        });
    }

    /// Replaces the picture with `size`-pixel blocks, aligned to a fixed origin.
    pub fn pixelate(&mut self, size: usize) {
        let size = size.max(2);
        let small = self.shrink(size);
        let w = self.w;
        for_rows(&mut self.data, w * 4, |y, row| {
            for x in 0..w {
                let i = ((y / size) * small.w + x / size) * 4;
                row[x * 4..x * 4 + 4].copy_from_slice(&small.data[i..i + 4]);
            }
        });
    }

    #[inline(always)]
    fn pixel(&self, x: isize, y: isize) -> u64 {
        let i = (y as usize * self.w + x as usize) * 4;
        let p = &self.data[i..i + 4];
        let v = u32::from_le_bytes([p[0], p[1], p[2], p[3]]) as u64;
        // Four bytes spread into four 16-bit lanes, so one multiplication handles all channels.
        let v = (v | v << 16) & 0x0000_ffff_0000_ffff;
        (v | v << 8) & 0x00ff_00ff_00ff_00ff
    }

    /// Bilinear sample; positions outside continue the edge.
    #[inline(always)]
    fn sample(&self, x: f32, y: f32) -> [u8; 4] {
        const LANES: u64 = 0x00ff_00ff_00ff_00ff;
        const HALF: u64 = 0x0080_0080_0080_0080;
        let (mx, my) = (self.w as isize - 1, self.h as isize - 1);
        // Positions in 1/256 pixel.
        let fixed = |v: f32| (v * 256.0 + 0.5).floor() as isize;
        let (px, py) = (fixed(x), fixed(y));
        let (x0, y0) = (px >> 8, py >> 8);
        let (fx, fy) = ((px & 255) as u64, (py & 255) as u64);
        let (xa, xb) = (x0.clamp(0, mx), (x0 + 1).clamp(0, mx));
        let (ya, yb) = (y0.clamp(0, my), (y0 + 1).clamp(0, my));
        let mix = |a: u64, b: u64, f: u64| ((a * (256 - f) + b * f + HALF) >> 8) & LANES;
        let top = mix(self.pixel(xa, ya), self.pixel(xb, ya), fx);
        let v = if fy == 0 { top } else { mix(top, mix(self.pixel(xa, yb), self.pixel(xb, yb), fx), fy) };
        [v as u8, (v >> 16) as u8, (v >> 32) as u8, (v >> 48) as u8]
    }

    /// Unpacks BT.709 video-range 4:2:0. `w` and `h` must be even.
    pub fn from_yuv420(w: usize, h: usize, yuv: &[u8]) -> Self {
        let mut data = vec![255u8; w * h * 4];
        let (luma, chroma) = yuv.split_at(w * h);
        let (cb, cr) = chroma.split_at(w * h / 4);
        for_rows(&mut data, w * 4, |y, row| {
            let ys = &luma[y * w..(y + 1) * w];
            let at = y / 2 * (w / 2);
            let (us, vs) = (&cb[at..at + w / 2], &cr[at..at + w / 2]);
            for (((px, ys), &u), &v) in row.chunks_exact_mut(8).zip(ys.chunks_exact(2)).zip(us).zip(vs) {
                let (u, v) = (u as i32 - 128, v as i32 - 128);
                // 16.16 fixed point.
                let r = 117_489 * v + 32_768;
                let g = -13_975 * u - 34_925 * v + 32_768;
                let b = 138_438 * u + 32_768;
                for (p, &y) in px.chunks_exact_mut(4).zip(ys) {
                    let y = (y as i32 - 16) * 76_309;
                    p[0] = ((y + r) >> 16).clamp(0, 255) as u8;
                    p[1] = ((y + g) >> 16).clamp(0, 255) as u8;
                    p[2] = ((y + b) >> 16).clamp(0, 255) as u8;
                }
            }
        });
        Self { w, h, data, opaque: true }
    }

    /// Packs to BT.709 video-range 4:2:0. The size must be even.
    pub fn to_yuv420(&self) -> Vec<u8> {
        let (w, h) = (self.w, self.h);
        let mut out = vec![0u8; w * h * 3 / 2];
        let (luma, chroma) = out.split_at_mut(w * h);
        for_rows(luma, w, |y, row| {
            for (o, p) in row.iter_mut().zip(self.data[y * w * 4..].chunks_exact(4)) {
                let v = 11_966 * p[0] as i32 + 40_254 * p[1] as i32 + 4_064 * p[2] as i32;
                *o = ((v + (16 << 16) + 32_768) >> 16) as u8;
            }
        });
        let (cb, cr) = chroma.split_at_mut(w * h / 4);
        for (plane, k) in [(cb, [-6_596, -22_189, 28_784]), (cr, [28_784, -26_145, -2_640])] {
            for_rows(plane, w / 2, |y, row| {
                let a = &self.data[y * 2 * w * 4..][..w * 4];
                let b = &self.data[(y * 2 + 1) * w * 4..][..w * 4];
                for ((o, a), b) in row.iter_mut().zip(a.chunks_exact(8)).zip(b.chunks_exact(8)) {
                    let mut v = 0i32;
                    for c in 0..3 {
                        v += k[c] * (a[c] as i32 + a[c + 4] as i32 + b[c] as i32 + b[c + 4] as i32);
                    }
                    *o = ((v / 4 + (128 << 16) + 32_768) >> 16).clamp(0, 255) as u8;
                }
            });
        }
        out
    }
}

/// How much of a mask covers the point (`u`, `v`) of an item that is `w` x `h` output pixels.
fn mask_cover(mask: &Mask, u: f64, v: f64, w: f64, h: f64, unit: f64) -> f64 {
    let (half_w, half_h) = ((mask.w * w / 2.0).max(0.01), (mask.h * h / 2.0).max(0.01));
    let (px, py) = ((u - mask.x) * w, (v - mask.y) * h);
    let distance = match mask.shape.as_str() {
        "ellipse" => ((px / half_w).hypot(py / half_h) - 1.0) * half_w.min(half_h),
        "rect" => {
            let r = mask.radius.clamp(0.0, 1.0) * half_w.min(half_h);
            let (qx, qy) = (px.abs() - half_w + r, py.abs() - half_h + r);
            qx.max(0.0).hypot(qy.max(0.0)) + qx.max(qy).min(0.0) - r
        }
        _ => return 1.0,
    };
    let cover = (0.5 - distance / (mask.feather * unit).max(1.0)).clamp(0.0, 1.0);
    if mask.invert {
        1.0 - cover
    } else {
        cover
    }
}

fn hard_light(d: f32, s: f32) -> f32 {
    if s <= 0.5 {
        2.0 * d * s
    } else {
        1.0 - 2.0 * (1.0 - d) * (1.0 - s)
    }
}

/// `f(below, above)` for one channel from 0 to 1.
fn blend_mode(mode: &str) -> fn(f32, f32) -> f32 {
    match mode {
        "multiply" => |d, s| d * s,
        "screen" => |d, s| d + s - d * s,
        "overlay" => |d, s| hard_light(s, d),
        "hardLight" => hard_light,
        "softLight" => |d, s| {
            if s <= 0.5 {
                d - (1.0 - 2.0 * s) * d * (1.0 - d)
            } else {
                let g = if d <= 0.25 { ((16.0 * d - 12.0) * d + 4.0) * d } else { d.sqrt() };
                d + (2.0 * s - 1.0) * (g - d)
            }
        },
        "darken" => f32::min,
        "lighten" => f32::max,
        "add" => |d, s| (d + s).min(1.0),
        "difference" => |d, s| (d - s).abs(),
        "colorDodge" => |d, s| {
            if d <= 0.0 {
                0.0
            } else if s >= 1.0 {
                1.0
            } else {
                (d / (1.0 - s)).min(1.0)
            }
        },
        "colorBurn" => |d, s| {
            if d >= 1.0 {
                1.0
            } else if s <= 0.0 {
                0.0
            } else {
                1.0 - ((1.0 - d) / s).min(1.0)
            }
        },
        _ => |_, s| s,
    }
}

/// Walks the output pixels a placed rectangle touches. `paint(pixel, x, y, u, v, coverage)` gets
/// item coordinates from 0 to 1 before flipping.
fn for_covered(
    frame: &mut Picture,
    place: &Placement,
    style: &Style,
    paint: impl Fn(&mut [u8], usize, usize, f64, f64, f64) + Sync,
) {
    if place.w < 0.01 || place.h < 0.01 || style.opacity <= 0.0 {
        return;
    }
    let (sin, cos) = place.rotation.to_radians().sin_cos();
    let half_w = (place.w * cos).abs() / 2.0 + (place.h * sin).abs() / 2.0;
    let half_h = (place.w * sin).abs() / 2.0 + (place.h * cos).abs() / 2.0;
    let x0 = (place.cx - half_w - 1.0).floor().max(0.0) as usize;
    let x1 = ((place.cx + half_w + 1.0).ceil().max(0.0) as usize).min(frame.w);
    let y0 = (place.cy - half_h - 1.0).floor().max(0.0) as usize;
    let y1 = ((place.cy + half_h + 1.0).ceil().max(0.0) as usize).min(frame.h);
    if x0 >= x1 || y0 >= y1 {
        return;
    }
    let crop = style.crop;
    // Visible part of the item, in unflipped item coordinates.
    let (cl, cr) = if style.flip_h { (crop.r, crop.l) } else { (crop.l, crop.r) };
    let (ct, cb) = if style.flip_v { (crop.b, crop.t) } else { (crop.t, crop.b) };
    let left = cl.max(style.wipe_l);
    let right = 1.0 - cr.max(style.wipe_r);
    let (top, bottom) = (ct, 1.0 - cb);
    let has_mask = style.mask.shape == "rect" || style.mask.shape == "ellipse";
    let line = frame.w * 4;
    let (u_step, v_step) = (cos / place.w, -sin / place.h);
    for_rows(&mut frame.data[y0 * line..y1 * line], line, |row_index, row| {
        let y = y0 + row_index;
        let dy = y as f64 + 0.5 - place.cy;
        let u0 = dy * sin / place.w + 0.5;
        let v0 = dy * cos / place.h + 0.5;
        for x in x0..x1 {
            let dx = x as f64 + 0.5 - place.cx;
            let u = dx * u_step + u0;
            let v = dx * v_step + v0;
            // Distance to the nearest edge in pixels gives smooth edges at any angle.
            let edge_x = (u - left).min(right - u) * place.w + 0.5;
            let edge_y = (v - top).min(bottom - v) * place.h + 0.5;
            if edge_x <= 0.0 || edge_y <= 0.0 {
                continue;
            }
            let mut cover = edge_x.min(1.0) * edge_y.min(1.0) * style.opacity;
            if has_mask {
                let mu = if style.flip_h { 1.0 - u } else { u };
                let mv = if style.flip_v { 1.0 - v } else { v };
                cover *= mask_cover(style.mask, mu, mv, place.w, place.h, style.unit);
            }
            if cover > 0.0 {
                paint(&mut row[x * 4..x * 4 + 4], x, y, u, v, cover);
            }
        }
    });
}

pub fn draw(frame: &mut Picture, layer: &Picture, place: &Placement, style: &Style) {
    if layer.w == 0 || layer.h == 0 {
        return;
    }
    let left = place.cx - place.w / 2.0;
    let top = place.cy - place.h / 2.0;
    let whole = |v: f64| (v - v.round()).abs() < 1e-3;
    let plain = layer.opaque
        && style.opacity >= 1.0
        && style.blend == "normal"
        && !style.flip_h
        && !style.flip_v
        && style.mask.shape == "none"
        && style.wipe_l == 0.0
        && style.wipe_r == 0.0
        && style.crop.l + style.crop.r + style.crop.t + style.crop.b == 0.0
        && place.rotation == 0.0
        && (place.w - layer.w as f64).abs() < 1e-3
        && (place.h - layer.h as f64).abs() < 1e-3
        && whole(left)
        && whole(top);
    if plain {
        copy_rows(frame, layer, left.round() as isize, top.round() as isize);
        return;
    }
    let (sw, sh) = (layer.w as f64, layer.h as f64);
    let normal = style.blend == "normal" || style.blend.is_empty();
    let blend = blend_mode(style.blend);
    for_covered(frame, place, style, |px, _, _, u, v, cover| {
        let u = if style.flip_h { 1.0 - u } else { u };
        let v = if style.flip_v { 1.0 - v } else { v };
        let s = layer.sample((u * sw - 0.5) as f32, (v * sh - 0.5) as f32);
        if normal {
            if cover >= 1.0 && s[3] == 255 {
                px[..3].copy_from_slice(&s[..3]);
                return;
            }
            let k = cover as f32;
            let rest = 1.0 - s[3] as f32 / 255.0 * k;
            for ch in 0..3 {
                px[ch] = (s[ch] as f32 * k + px[ch] as f32 * rest + 0.5) as u8;
            }
        } else if s[3] > 0 {
            let alpha = s[3] as f32;
            let a = alpha / 255.0 * cover as f32;
            for ch in 0..3 {
                let d = px[ch] as f32;
                let out = d + (blend(d / 255.0, (s[ch] as f32 / alpha).min(1.0)) * 255.0 - d) * a;
                px[ch] = (out + 0.5).clamp(0.0, 255.0) as u8;
            }
        }
    });
}

fn copy_rows(frame: &mut Picture, layer: &Picture, left: isize, top: isize) {
    let x0 = left.max(0) as usize;
    let x1 = (left + layer.w as isize).clamp(0, frame.w as isize) as usize;
    let y0 = top.max(0) as usize;
    let y1 = (top + layer.h as isize).clamp(0, frame.h as isize) as usize;
    if x0 >= x1 || y0 >= y1 {
        return;
    }
    let line = frame.w * 4;
    for y in y0..y1 {
        let from = ((y as isize - top) as usize * layer.w + (x0 as isize - left) as usize) * 4;
        let len = (x1 - x0) * 4;
        frame.data[y * line + x0 * 4..][..len].copy_from_slice(&layer.data[from..from + len]);
    }
}

/// Applies an area effect ("blur", "pixelate", "spotlight") to everything already on the frame.
pub fn draw_region(frame: &mut Picture, kind: &str, strength: f64, place: &Placement, style: &Style) {
    if kind == "spotlight" {
        // Darkens the outside, so paint the inside coverage into a map first.
        let mut cover = Picture::new(frame.w, frame.h, [0, 0, 0]);
        let inside = Style { opacity: 1.0, ..*style };
        for_covered(&mut cover, place, &inside, |px, _, _, _, _, c| px[0] = (c * 255.0) as u8);
        let dim = (strength / 100.0).clamp(0.0, 1.0) * style.opacity;
        let line = frame.w * 4;
        for_rows(&mut frame.data, line, |y, row| {
            for (px, c) in row.chunks_exact_mut(4).zip(cover.data[y * line..].chunks_exact(4)) {
                let k = 1.0 - dim as f32 * (1.0 - c[0] as f32 / 255.0);
                for v in &mut px[..3] {
                    *v = (*v as f32 * k + 0.5) as u8;
                }
            }
        });
        return;
    }
    // Work on the touched rectangle plus what the blur reaches, not on the whole frame.
    let reach = strength * style.unit * 3.0 + 2.0;
    let radius = place.w.hypot(place.h) / 2.0 + reach;
    let size = ((strength * style.unit).round() as usize).max(2);
    // Block origins are multiples of the block size, so blocks do not swim as the area moves.
    let snap = |v: f64| (v.max(0.0) as usize) / size * size;
    let x0 = snap(place.cx - radius);
    let y0 = snap(place.cy - radius);
    let x1 = ((place.cx + radius).ceil().max(0.0) as usize).min(frame.w);
    let y1 = ((place.cy + radius).ceil().max(0.0) as usize).min(frame.h);
    if x0 >= x1 || y0 >= y1 {
        return;
    }
    let (w, h) = (x1 - x0, y1 - y0);
    let mut data = Vec::with_capacity(w * h * 4);
    for y in y0..y1 {
        data.extend_from_slice(&frame.data[(y * frame.w + x0) * 4..(y * frame.w + x1) * 4]);
    }
    let mut area = Picture { w, h, data, opaque: true };
    if kind == "pixelate" {
        area.pixelate(size);
    } else {
        area.blur(strength * style.unit);
    }
    for_covered(frame, place, style, |px, x, y, _, _, cover| {
        let s = &area.data[((y - y0) * w + x - x0) * 4..][..3];
        for ch in 0..3 {
            let d = px[ch] as f64;
            px[ch] = (d + (s[ch] as f64 - d) * cover + 0.5) as u8;
        }
    });
}

/// Adjustment layer: grades everything already on the frame inside the placed rectangle.
pub fn draw_adjustment(
    frame: &mut Picture,
    fx: &Effects,
    lut: Option<&Lut>,
    seed: u32,
    place: &Placement,
    style: &Style,
) {
    let mut graded = Picture { w: frame.w, h: frame.h, data: frame.data.clone(), opaque: true };
    graded.apply_effects(&Effects { chroma: false, ..fx.clone() }, lut, seed);
    graded.blur(fx.blur * style.unit);
    for_covered(frame, place, style, |px, x, y, _, _, cover| {
        let s = &graded.data[(y * graded.w + x) * 4..][..3];
        for ch in 0..3 {
            let d = px[ch] as f64;
            px[ch] = (d + (s[ch] as f64 - d) * cover + 0.5) as u8;
        }
    });
}
