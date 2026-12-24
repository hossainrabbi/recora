//! The editor project as the frontend saves it, plus the time-based maths shared by the renderer.
//!
//! `src/editor/model.ts` contains the same formulas for the live preview. Keep the two in step:
//! what the user sees in the preview has to be what the export produces.

use serde::{Deserialize, Serialize};
use std::collections::HashMap;

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub enum Ease {
    #[default]
    Linear,
    EaseIn,
    EaseOut,
    EaseInOut,
    Hold,
}

impl Ease {
    fn apply(self, p: f64) -> f64 {
        match self {
            Ease::Linear => p,
            Ease::EaseIn => p * p,
            Ease::EaseOut => 1.0 - (1.0 - p) * (1.0 - p),
            Ease::EaseInOut => p * p * (3.0 - 2.0 * p),
            Ease::Hold => 0.0,
        }
    }
}

/// `t` is seconds from the item's start. Trimming an item can leave keyframes outside of it; they
/// still shape the curve inside.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Keyframe {
    pub t: f64,
    pub v: f64,
    #[serde(default)]
    pub ease: Ease,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct Crop {
    pub l: f64,
    pub t: f64,
    pub r: f64,
    pub b: f64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct Animation {
    #[serde(rename = "type")]
    pub kind: String,
    pub duration: f64,
}

/// Shape mask; position and size are fractions of the item, `feather` is in project pixels and
/// `radius` rounds a rectangle's corners (0 to 1).
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct Mask {
    pub shape: String,
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
    pub feather: f64,
    pub radius: f64,
    pub invert: bool,
}

impl Default for Mask {
    fn default() -> Self {
        Self {
            shape: "none".into(),
            x: 0.5,
            y: 0.5,
            w: 1.0,
            h: 1.0,
            feather: 0.0,
            radius: 0.0,
            invert: false,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Effects {
    pub blur: f64,
    pub sharpen: f64,
    pub vignette: f64,
    pub grain: f64,
    pub chroma: bool,
    pub chroma_color: String,
    pub chroma_similarity: f64,
    pub chroma_smooth: f64,
    pub chroma_spill: f64,
}

impl Default for Effects {
    fn default() -> Self {
        Self {
            blur: 0.0,
            sharpen: 0.0,
            vignette: 0.0,
            grain: 0.0,
            chroma: false,
            chroma_color: "#00ff00".into(),
            chroma_similarity: 0.3,
            chroma_smooth: 0.1,
            chroma_spill: 0.5,
        }
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct AudioFx {
    pub denoise: bool,
    pub bass: f64,
    pub treble: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Item {
    pub id: String,
    pub track_id: String,
    pub kind: String,
    pub name: String,
    pub media_id: String,
    pub stream_index: usize,
    pub start: f64,
    pub duration: f64,
    pub in_point: f64,
    pub speed: f64,
    pub reversed: bool,
    pub disabled: bool,
    pub x: f64,
    pub y: f64,
    pub scale: f64,
    pub rotation: f64,
    pub opacity: f64,
    pub volume: f64,
    pub flip_h: bool,
    pub flip_v: bool,
    pub box_w: f64,
    pub box_h: f64,
    pub color: String,
    pub region: String,
    pub strength: f64,
    pub crop: Crop,
    pub blend: String,
    pub mask: Mask,
    pub fx: Effects,
    pub audio_fx: AudioFx,
    pub fade_in: f64,
    pub fade_out: f64,
    pub anim_in: Animation,
    pub anim_out: Animation,
    pub transition: Animation,
    pub keys: HashMap<String, Vec<Keyframe>>,
}

impl Default for Item {
    fn default() -> Self {
        Self {
            id: String::new(),
            track_id: String::new(),
            kind: "video".into(),
            name: String::new(),
            media_id: String::new(),
            stream_index: 0,
            start: 0.0,
            duration: 1.0,
            in_point: 0.0,
            speed: 1.0,
            reversed: false,
            disabled: false,
            x: 0.0,
            y: 0.0,
            scale: 1.0,
            rotation: 0.0,
            opacity: 1.0,
            volume: 1.0,
            flip_h: false,
            flip_v: false,
            box_w: 0.0,
            box_h: 0.0,
            color: "#ffffff".into(),
            region: "blur".into(),
            strength: 20.0,
            crop: Crop::default(),
            blend: "normal".into(),
            mask: Mask::default(),
            fx: Effects::default(),
            audio_fx: AudioFx::default(),
            fade_in: 0.0,
            fade_out: 0.0,
            anim_in: Animation::default(),
            anim_out: Animation::default(),
            transition: Animation::default(),
            keys: HashMap::new(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Track {
    pub id: String,
    pub kind: String,
    pub hidden: bool,
    pub muted: bool,
    pub solo: bool,
    pub duck: bool,
    pub volume: f64,
}

impl Default for Track {
    fn default() -> Self {
        Self {
            id: String::new(),
            kind: "video".into(),
            hidden: false,
            muted: false,
            solo: false,
            duck: false,
            volume: 1.0,
        }
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct AudioStream {
    pub index: usize,
    pub title: String,
    pub channels: u32,
    pub codec: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Media {
    pub id: String,
    pub path: String,
    pub name: String,
    pub kind: String,
    pub duration: f64,
    pub width: u32,
    pub height: u32,
    pub fps: f64,
    pub codec: String,
    pub color_space: String,
    pub audio_streams: Vec<AudioStream>,
    /// The webview cannot play this file directly, so the preview needs a converted copy.
    pub needs_proxy: bool,
    /// Playable, but keyframes are so far apart that jumping around takes seconds.
    pub slow_seek: bool,
    /// The picture has transparent parts.
    pub alpha: bool,
}

/// `tracks` are ordered top to bottom as shown in the timeline: the first video track is in front.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Project {
    pub id: String,
    pub name: String,
    pub width: u32,
    pub height: u32,
    pub fps: f64,
    pub background: String,
    pub master_volume: f64,
    pub media: Vec<Media>,
    pub tracks: Vec<Track>,
    pub items: Vec<Item>,
}

impl Default for Project {
    fn default() -> Self {
        Self {
            id: String::new(),
            name: "Untitled".into(),
            width: 1920,
            height: 1080,
            fps: 30.0,
            background: "#000000".into(),
            master_volume: 1.0,
            media: Vec::new(),
            tracks: Vec::new(),
            items: Vec::new(),
        }
    }
}

/// Everything that moves a picture at one moment.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Pose {
    pub x: f64,
    pub y: f64,
    pub scale: f64,
    pub rotation: f64,
    pub opacity: f64,
    /// Fraction hidden from the left edge / right edge by a wipe.
    pub wipe_l: f64,
    pub wipe_r: f64,
}

/// Neighbouring clips count as touching when their edges are closer than this.
const TOUCHING: f64 = 0.02;

pub fn curve(keys: &[Keyframe], t: f64) -> Option<f64> {
    let first = keys.first()?;
    if t <= first.t {
        return Some(first.v);
    }
    for pair in keys.windows(2) {
        let (a, b) = (&pair[0], &pair[1]);
        if t < b.t {
            let p = (t - a.t) / (b.t - a.t).max(1e-6);
            return Some(a.v + (b.v - a.v) * a.ease.apply(p));
        }
    }
    keys.last().map(|k| k.v)
}

impl Item {
    pub fn end(&self) -> f64 {
        self.start + self.duration
    }

    pub fn value(&self, prop: &str, t: f64) -> f64 {
        if let Some(v) = self.keys.get(prop).and_then(|k| curve(k, t)) {
            return v;
        }
        match prop {
            "x" => self.x,
            "y" => self.y,
            "scale" => self.scale,
            "rotation" => self.rotation,
            "opacity" => self.opacity,
            "volume" => self.volume,
            _ => 0.0,
        }
    }

    /// The largest scale the item ever reaches, used to decode at a useful resolution.
    pub fn max_scale(&self) -> f64 {
        self.keys
            .get("scale")
            .filter(|k| !k.is_empty())
            .map(|k| k.iter().map(|k| k.v).fold(0.0, f64::max))
            .unwrap_or(self.scale)
            .max(0.01)
    }

    fn transition_len(&self) -> f64 {
        if self.transition.kind.is_empty() || self.transition.kind == "none" {
            0.0
        } else {
            self.transition.duration.min(self.duration).max(0.0)
        }
    }
}

impl Project {
    pub fn duration(&self) -> f64 {
        self.items.iter().map(Item::end).fold(0.0, f64::max)
    }

    pub fn track(&self, id: &str) -> Option<&Track> {
        self.tracks.iter().find(|t| t.id == id)
    }

    pub fn media_of(&self, item: &Item) -> Option<&Media> {
        self.media.iter().find(|m| m.id == item.media_id)
    }

    /// The clip that ends where `item` begins, if the two touch.
    pub fn previous(&self, item: &Item) -> Option<&Item> {
        self.items.iter().find(|o| {
            o.id != item.id && o.track_id == item.track_id && (o.end() - item.start).abs() < TOUCHING
        })
    }

    pub fn next(&self, item: &Item) -> Option<&Item> {
        self.items.iter().find(|o| {
            o.id != item.id && o.track_id == item.track_id && (item.end() - o.start).abs() < TOUCHING
        })
    }

    /// The transition that starts at this item's end. The item keeps running under it.
    pub fn tail(&self, item: &Item) -> Option<(String, f64)> {
        let next = self.next(item).filter(|n| !n.disabled)?;
        let len = next.transition_len();
        (len > 0.0).then(|| (next.transition.kind.clone(), len))
    }
}

/// How an item looks while entering, for progress `p` from 0 (hidden) to 1 (in place).
fn enter(kind: &str, p: f64, w: f64, h: f64, pose: &mut Pose) {
    let p = p.clamp(0.0, 1.0);
    let e = 1.0 - (1.0 - p).powi(3);
    match kind {
        "fade" | "dissolve" => pose.opacity *= p,
        "fadeBlack" => pose.opacity *= (p * 2.0 - 1.0).max(0.0),
        "slideLeft" | "pushLeft" => pose.x += w * (1.0 - e),
        "slideRight" | "pushRight" => pose.x -= w * (1.0 - e),
        "slideUp" => pose.y += h * (1.0 - e),
        "slideDown" => pose.y -= h * (1.0 - e),
        "zoomIn" => {
            pose.scale *= 0.5 + 0.5 * e;
            pose.opacity *= p;
        }
        "zoomOut" => {
            pose.scale *= 1.6 - 0.6 * e;
            pose.opacity *= p;
        }
        "spin" => {
            pose.rotation -= 180.0 * (1.0 - e);
            pose.scale *= 0.2 + 0.8 * e;
            pose.opacity *= p;
        }
        "wipe" => pose.wipe_r = 1.0 - e,
        _ => {}
    }
}

/// How an item looks while leaving, for progress `p` from 0 (in place) to 1 (gone).
fn leave(kind: &str, p: f64, w: f64, h: f64, pose: &mut Pose) {
    let p = p.clamp(0.0, 1.0);
    let e = p * p * p;
    match kind {
        "fade" => pose.opacity *= 1.0 - p,
        "slideLeft" => pose.x -= w * e,
        "slideRight" => pose.x += w * e,
        "slideUp" => pose.y -= h * e,
        "slideDown" => pose.y += h * e,
        "zoomIn" => {
            pose.scale *= 1.0 + 0.6 * e;
            pose.opacity *= 1.0 - p;
        }
        "zoomOut" => {
            pose.scale *= 1.0 - 0.5 * e;
            pose.opacity *= 1.0 - p;
        }
        "spin" => {
            pose.rotation += 180.0 * e;
            pose.scale *= 1.0 - 0.8 * e;
            pose.opacity *= 1.0 - p;
        }
        "wipe" => pose.wipe_l = e,
        _ => {}
    }
}

/// Position of `item` at timeline time `time`, or `None` when it is not on screen.
pub fn pose_at(project: &Project, item: &Item, time: f64) -> Option<Pose> {
    let t = time - item.start;
    let tail = project.tail(item);
    let tail_len = tail.as_ref().map(|(_, d)| *d).unwrap_or(0.0);
    if t < -1e-6 || t >= item.duration + tail_len - 1e-6 {
        return None;
    }
    let (w, h) = (project.width as f64, project.height as f64);
    let mut pose = Pose {
        x: item.value("x", t),
        y: item.value("y", t),
        scale: item.value("scale", t),
        rotation: item.value("rotation", t),
        opacity: item.value("opacity", t).clamp(0.0, 1.0),
        wipe_l: 0.0,
        wipe_r: 0.0,
    };

    let entering = item.transition_len();
    if entering > 0.0 {
        if t < entering {
            enter(&item.transition.kind, t / entering, w, h, &mut pose);
        }
    } else if item.anim_in.duration > 0.0 && t < item.anim_in.duration {
        enter(&item.anim_in.kind, t / item.anim_in.duration, w, h, &mut pose);
    }

    if let Some((kind, len)) = tail {
        if t >= item.duration {
            let p = (t - item.duration) / len;
            let e = 1.0 - (1.0 - p).powi(3);
            match kind.as_str() {
                "fadeBlack" => pose.opacity *= (1.0 - p * 2.0).max(0.0),
                "pushLeft" => pose.x -= w * e,
                "pushRight" => pose.x += w * e,
                _ => {}
            }
        }
    } else if item.anim_out.duration > 0.0 {
        let left = item.duration - t;
        if left < item.anim_out.duration {
            leave(&item.anim_out.kind, 1.0 - left / item.anim_out.duration, w, h, &mut pose);
        }
    }
    Some(pose)
}

/// Loudness of an audio item at timeline time `time`, without its track's volume.
pub fn gain_at(project: &Project, item: &Item, time: f64) -> f64 {
    let t = time - item.start;
    let tail_len = project.tail(item).map(|(_, d)| d).unwrap_or(0.0);
    if t < 0.0 || t >= item.duration + tail_len {
        return 0.0;
    }
    let mut gain = item.value("volume", t).max(0.0);
    let quarter = std::f64::consts::FRAC_PI_2;
    let entering = item.transition_len();
    if entering > 0.0 && t < entering {
        gain *= (t / entering * quarter).sin();
    }
    if tail_len > 0.0 && t >= item.duration {
        gain *= ((t - item.duration) / tail_len * quarter).cos();
    }
    if item.fade_in > 0.0 && t < item.fade_in {
        gain *= t / item.fade_in;
    }
    if tail_len <= 0.0 && item.fade_out > 0.0 && item.duration - t < item.fade_out {
        gain *= ((item.duration - t) / item.fade_out).max(0.0);
    }
    gain
}

/// Width and height of an item at scale 1, in project pixels: media is fitted inside the frame.
pub fn fitted_size(project: &Project, media_w: f64, media_h: f64) -> (f64, f64) {
    let k = (project.width as f64 / media_w.max(1.0)).min(project.height as f64 / media_h.max(1.0));
    (media_w * k, media_h * k)
}

pub fn parse_color(hex: &str) -> [u8; 3] {
    let h = hex.trim_start_matches('#');
    let part = |i: usize| h.get(i..i + 2).and_then(|s| u8::from_str_radix(s, 16).ok()).unwrap_or(0);
    [part(0), part(2), part(4)]
}
