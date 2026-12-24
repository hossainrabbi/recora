//! Renders a project: FFmpeg decodes the clips, the compositor stacks them, FFmpeg encodes.

use super::audio;
use super::compositor::{draw, draw_adjustment, draw_region, Lut, Picture, Placement, Style};
use super::model::{fitted_size, parse_color, pose_at, Item, Media, Project};
use super::{command, ffmpeg_path, run};
use crate::encoding::choose_video_encoder;
use serde::Deserialize;
use std::collections::HashMap;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{sync_channel, Receiver, RecvTimeoutError};
use std::sync::{Arc, Mutex};
use std::time::Duration;

/// Files the frontend prepared for an item: text drawn as a picture, and its colour table.
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Asset {
    pub raster_path: Option<String>,
    /// Size of the drawn text at scale 1, in project pixels.
    pub raster_w: f64,
    pub raster_h: f64,
    pub lut_path: Option<String>,
}

pub type Assets = HashMap<String, Asset>;

#[derive(Debug, Clone, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct RenderOptions {
    pub width: u32,
    pub height: u32,
    pub fps: f64,
    /// "mp4", "mkv", "gif", "mp3" or "wav"
    pub format: String,
    pub codec: String,
    pub quality: String,
    /// 0 lets the quality setting decide.
    pub bitrate_kbps: u32,
    pub hardware: bool,
    pub audio_kbps: u32,
    pub normalize: bool,
    /// Export only this part of the timeline; `to` = 0 means until the end.
    pub from: f64,
    pub to: f64,
}

impl Default for RenderOptions {
    fn default() -> Self {
        Self {
            width: 1920,
            height: 1080,
            fps: 30.0,
            format: "mp4".into(),
            codec: "h264".into(),
            quality: "high".into(),
            bitrate_kbps: 0,
            hardware: true,
            audio_kbps: 192,
            normalize: false,
            from: 0.0,
            to: 0.0,
        }
    }
}

pub const CANCELLED: &str = "Export cancelled.";

/// Longest stretch of reversed video held in memory at once.
const REVERSE_SECONDS: f64 = 2.0;
/// Clips are opened this long before they appear, so cuts do not stall the export.
const OPEN_AHEAD: f64 = 1.0;

/// A child process that never outlives its owner.
pub struct Guard(pub Child);

impl Drop for Guard {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

/// Collects a process's error output so its pipe can never fill up and block it.
pub fn collect_errors(child: &mut Child) -> Arc<Mutex<String>> {
    let log = Arc::new(Mutex::new(String::new()));
    if let Some(mut stderr) = child.stderr.take() {
        let log = log.clone();
        std::thread::spawn(move || {
            let mut buf = [0u8; 4096];
            while let Ok(n) = stderr.read(&mut buf) {
                if n == 0 {
                    break;
                }
                let mut log = log.lock().unwrap();
                if log.len() < 8000 {
                    log.push_str(&String::from_utf8_lossy(&buf[..n]));
                }
            }
        });
    }
    log
}

fn check(cancel: &AtomicBool) -> Result<(), String> {
    if cancel.load(Ordering::Relaxed) {
        Err(CANCELLED.to_string())
    } else {
        Ok(())
    }
}

/// Decodes one clip in the background, frame by frame at the output rate.
struct Clip {
    frames: Receiver<Result<Vec<u8>, String>>,
    stop: Arc<AtomicBool>,
    w: usize,
    h: usize,
    alpha: bool,
    /// Output frame number the next decoded frame belongs to.
    next: i64,
    ended: bool,
    current: Option<Picture>,
}

impl Drop for Clip {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Relaxed);
    }
}

struct Decode {
    ffmpeg: PathBuf,
    path: String,
    w: usize,
    h: usize,
    fps: f64,
    speed: f64,
    in_point: f64,
    matrix: String,
    alpha: bool,
}

impl Decode {
    /// Decodes output frames `[from, from + count)` counted from the clip's in-point.
    fn command(&self, from: i64, count: i64, reverse: bool) -> Command {
        let source = |frames: i64| frames as f64 / self.fps * self.speed;
        let mut cmd = command(&self.ffmpeg);
        cmd.args(["-loglevel", "error", "-ss", &format!("{:.6}", self.in_point + source(from))]);
        cmd.args(["-t", &format!("{:.6}", source(count) + 0.5), "-i", &self.path]);
        let mut filter = format!(
            "setpts=PTS/{:.6},fps={:.6}:start_time=0,trim=end_frame={},scale={}:{}:flags=bicubic{}{},setsar=1,format={}",
            self.speed,
            self.fps,
            count,
            self.w,
            self.h,
            self.matrix,
            // Opaque video travels as compact YUV and is unpacked on all cores.
            if self.alpha { "" } else { ":out_color_matrix=bt709:out_range=tv" },
            if self.alpha { "rgba" } else { "yuv420p" },
        );
        if reverse {
            filter.push_str(",reverse");
        }
        cmd.args(["-map", "0:v:0", "-an", "-sn", "-vf", &filter, "-f", "rawvideo", "pipe:1"]);
        cmd.stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
        cmd
    }
}

impl Clip {
    /// Opens `item` so that its first frame is output frame `first` (counted from the item start).
    fn open(project: &Project, item: &Item, media: &Media, opts: &RenderOptions, first: i64) -> Result<Self, String> {
        if !Path::new(&media.path).is_file() {
            return Err(format!("'{}' is missing. Relink or remove it, then export again.", media.name));
        }
        let unit = opts.width as f64 / project.width as f64;
        let (fit_w, _) = fitted_size(project, media.width as f64, media.height as f64);
        // Never decode more pixels than the clip shows at its largest, nor more than it has.
        let shrink = (fit_w * item.max_scale() * unit / media.width as f64).min(1.0);
        let even = |v: f64| ((v / 2.0).round() as usize * 2).max(2);
        let w = even(media.width as f64 * shrink);
        let h = even(media.height as f64 * shrink);
        let speed = item.speed.clamp(0.05, 20.0);
        let matrix = super::media::input_matrix(media);
        let decode = Decode {
            ffmpeg: ffmpeg_path()?,
            path: media.path.clone(),
            w,
            h,
            fps: opts.fps,
            speed,
            in_point: item.in_point,
            matrix: matrix.into(),
            alpha: media.alpha,
        };
        let total = (item.duration * opts.fps).round() as i64;
        let tail = project.tail(item).map(|(_, d)| (d * opts.fps).ceil() as i64).unwrap_or(0);
        let reversed = item.reversed;
        let name = media.name.clone();
        let stop = Arc::new(AtomicBool::new(false));
        let (send, frames) = sync_channel(3);
        let stopped = stop.clone();
        let alpha = media.alpha;
        let frame_len = if alpha { w * h * 4 } else { w * h * 3 / 2 };
        std::thread::spawn(move || {
            // Reversed video is decoded in short stretches from the end towards the start.
            let mut jobs: Vec<(i64, i64)> = Vec::new();
            if reversed {
                let step = ((REVERSE_SECONDS / speed.max(1.0) * decode.fps) as i64).max(1);
                let mut at = first;
                while at < total {
                    let n = step.min(total - at);
                    jobs.push((total - at - n, n));
                    at += n;
                }
            } else {
                jobs.push((first, total + tail - first));
            }
            let mut delivered = false;
            for (from, count) in jobs {
                if count <= 0 {
                    continue;
                }
                let mut child = match decode.command(from, count, reversed).spawn() {
                    Ok(c) => Guard(c),
                    Err(e) => {
                        let _ = send.send(Err(format!("FFmpeg could not start: {}", e)));
                        return;
                    }
                };
                let log = collect_errors(&mut child.0);
                let Some(mut stdout) = child.0.stdout.take() else { return };
                loop {
                    if stopped.load(Ordering::Relaxed) {
                        return;
                    }
                    let mut buf = vec![0u8; frame_len];
                    if stdout.read_exact(&mut buf).is_err() {
                        break;
                    }
                    delivered = true;
                    if send.send(Ok(buf)).is_err() {
                        return;
                    }
                }
                let _ = child.0.wait();
                if !delivered {
                    let detail = log.lock().unwrap().trim().to_string();
                    let detail = if detail.is_empty() { "no picture at this position".into() } else { detail };
                    let _ = send.send(Err(format!("'{}' could not be decoded: {}", name, detail)));
                    return;
                }
            }
        });
        Ok(Self { frames, stop, w, h, alpha, next: first, ended: false, current: None })
    }

    /// Moves to frame `n` of the clip. Past the end of the file its last picture stays.
    fn advance(&mut self, n: i64, cancel: &AtomicBool, prepare: impl FnOnce(&mut Picture)) -> Result<(), String> {
        let mut fresh = None;
        while !self.ended && self.next <= n {
            match self.frames.recv_timeout(Duration::from_millis(200)) {
                Ok(frame) => {
                    fresh = Some(frame?);
                    self.next += 1;
                }
                Err(RecvTimeoutError::Timeout) => check(cancel)?,
                Err(RecvTimeoutError::Disconnected) => self.ended = true,
            }
        }
        if let Some(data) = fresh {
            let mut picture = if self.alpha {
                Picture::from_straight(self.w, self.h, data)
            } else {
                Picture::from_yuv420(self.w, self.h, &data)
            };
            prepare(&mut picture);
            self.current = Some(picture);
        }
        Ok(())
    }
}

pub struct Renderer<'a> {
    project: &'a Project,
    opts: &'a RenderOptions,
    assets: &'a Assets,
    unit: f64,
    /// Bottom to top.
    order: Vec<&'a Item>,
    clips: HashMap<String, Clip>,
    stills: HashMap<String, Picture>,
    luts: HashMap<String, Lut>,
    frame: Picture,
    background: [u8; 3],
}

impl<'a> Renderer<'a> {
    pub fn new(project: &'a Project, opts: &'a RenderOptions, assets: &'a Assets) -> Result<Self, String> {
        let mut order = Vec::new();
        for track in project.tracks.iter().rev().filter(|t| t.kind == "video" && !t.hidden) {
            let mut items: Vec<&Item> = project
                .items
                .iter()
                .filter(|i| i.track_id == track.id && !i.disabled && i.kind != "audio")
                .collect();
            // Later clips are drawn on top, which is what transitions rely on.
            items.sort_by(|a, b| a.start.total_cmp(&b.start));
            order.extend(items);
        }
        let mut luts = HashMap::new();
        for item in &order {
            if let Some(path) = assets.get(&item.id).and_then(|a| a.lut_path.as_ref()) {
                let bytes = std::fs::read(path).map_err(|e| format!("Colour table is missing: {}", e))?;
                luts.insert(item.id.clone(), Lut::from_bytes(&bytes)?);
            }
        }
        let background = parse_color(&project.background);
        Ok(Self {
            project,
            opts,
            assets,
            unit: opts.width as f64 / project.width as f64,
            order,
            clips: HashMap::new(),
            stills: HashMap::new(),
            luts,
            frame: Picture::new(opts.width as usize, opts.height as usize, background),
            background,
        })
    }

    fn load_still(&self, item: &Item) -> Result<Picture, String> {
        let (path, max_w) = if item.kind == "image" {
            let media = self.project.media_of(item).ok_or("An image is missing from the project.")?;
            let (w, _) = fitted_size(self.project, media.width as f64, media.height as f64);
            (media.path.clone(), Some(w * item.max_scale() * self.unit))
        } else {
            let asset = self.assets.get(&item.id).and_then(|a| a.raster_path.clone());
            (asset.ok_or_else(|| format!("Text '{}' was not prepared for export.", item.name))?, None)
        };
        if !Path::new(&path).is_file() {
            return Err(format!("'{}' is missing. Relink or remove it, then export again.", path));
        }
        // FFmpeg reads every picture format, including WebP and BMP, and honours photo rotation.
        let mut cmd = command(&ffmpeg_path()?);
        cmd.args(["-loglevel", "error", "-i", &path, "-frames:v", "1", "-vf"]);
        cmd.arg(match max_w {
            Some(w) => format!("scale='min(iw,{})':-1:flags=lanczos,format=rgba", w.ceil().max(2.0)),
            None => "format=rgba".to_string(),
        });
        cmd.args(["-c:v", "png", "-f", "image2pipe", "pipe:1"]);
        let png = run(cmd)?;
        let image = image::load_from_memory(&png).map_err(|e| e.to_string())?.to_rgba8();
        let (w, h) = image.dimensions();
        let mut picture = Picture::from_straight(w as usize, h as usize, image.into_raw());
        picture.apply_effects(&item.fx, self.luts.get(&item.id), 0);
        picture.premultiply();
        let (quad_w, _) = self.base_size(item)?;
        picture.blur(item.fx.blur * w as f64 / quad_w.max(1.0));
        Ok(picture)
    }

    /// Size of an item at scale 1, in project pixels.
    fn base_size(&self, item: &Item) -> Result<(f64, f64), String> {
        Ok(match item.kind.as_str() {
            "video" | "image" => {
                let media = self
                    .project
                    .media_of(item)
                    .ok_or_else(|| format!("The file behind '{}' is missing from the project.", item.name))?;
                fitted_size(self.project, media.width as f64, media.height as f64)
            }
            "text" => self.assets.get(&item.id).map(|a| (a.raster_w, a.raster_h)).unwrap_or((0.0, 0.0)),
            _ => (item.box_w, item.box_h),
        })
    }

    /// Draws output frame `n` (counted from the start of the timeline).
    pub fn draw_frame(&mut self, n: i64, cancel: &AtomicBool) -> Result<&Picture, String> {
        let time = n as f64 / self.opts.fps;
        self.frame.fill(self.background);
        for item in self.order.clone() {
            let first = (item.start * self.opts.fps).round() as i64;
            if item.kind == "video" && !self.clips.contains_key(&item.id) {
                let tail = self.project.tail(item).map(|(_, d)| d).unwrap_or(0.0);
                if time + OPEN_AHEAD >= item.start && time < item.end() + tail {
                    let media = self
                        .project
                        .media_of(item)
                        .ok_or_else(|| format!("The file behind '{}' is missing from the project.", item.name))?;
                    let clip = Clip::open(self.project, item, media, self.opts, (n - first).max(0))?;
                    self.clips.insert(item.id.clone(), clip);
                }
            }
            // Item edges are compared on whole frames so rounding never drops or doubles one.
            let Some(pose) = pose_at(self.project, item, item.start + (n - first) as f64 / self.opts.fps) else {
                if time > item.end() {
                    self.clips.remove(&item.id);
                    self.stills.remove(&item.id);
                }
                continue;
            };
            self.draw_item(item, n - first, n, &pose, cancel)?;
        }
        Ok(&self.frame)
    }

    fn draw_item(
        &mut self,
        item: &Item,
        local: i64,
        n: i64,
        pose: &super::model::Pose,
        cancel: &AtomicBool,
    ) -> Result<(), String> {
        let (base_w, base_h) = self.base_size(item)?;
        let unit = self.unit;
        let place = Placement {
            cx: (self.project.width as f64 / 2.0 + pose.x) * unit,
            cy: (self.project.height as f64 / 2.0 + pose.y) * unit,
            w: base_w * pose.scale * unit,
            h: base_h * pose.scale * unit,
            rotation: pose.rotation,
        };
        let style = Style {
            opacity: pose.opacity,
            blend: if item.blend.is_empty() { "normal" } else { &item.blend },
            flip_h: item.flip_h,
            flip_v: item.flip_v,
            crop: &item.crop,
            mask: &item.mask,
            unit,
            wipe_l: pose.wipe_l,
            wipe_r: pose.wipe_r,
        };
        let lut = self.luts.get(&item.id);
        match item.kind.as_str() {
            "video" => {
                let Some(clip) = self.clips.get_mut(&item.id) else { return Ok(()) };
                let blur = item.fx.blur * clip.w as f64 / base_w.max(1.0);
                clip.advance(local, cancel, |p| {
                    p.apply_effects(&item.fx, lut, n as u32);
                    p.premultiply();
                    p.blur(blur);
                })?;
                if let Some(picture) = &clip.current {
                    draw(&mut self.frame, picture, &place, &style);
                }
            }
            "image" | "text" => {
                if !self.stills.contains_key(&item.id) {
                    let still = self.load_still(item)?;
                    self.stills.insert(item.id.clone(), still);
                }
                draw(&mut self.frame, &self.stills[&item.id], &place, &style);
            }
            "solid" => {
                draw(&mut self.frame, &Picture::new(1, 1, parse_color(&item.color)), &place, &style);
            }
            "region" => {
                draw_region(&mut self.frame, &item.region, item.strength, &place, &style);
            }
            "adjust" => {
                draw_adjustment(&mut self.frame, &item.fx, lut, n as u32, &place, &style);
            }
            _ => {}
        }
        Ok(())
    }
}

fn quality_args(encoder: &str, opts: &RenderOptions) -> Vec<String> {
    let crf = match opts.quality.as_str() {
        "max" => 14,
        "high" => 18,
        "small" => 28,
        _ => 23,
    };
    let list = |v: &[&str]| v.iter().map(|s| s.to_string()).collect::<Vec<_>>();
    if opts.bitrate_kbps > 0 {
        let rate = opts.bitrate_kbps;
        let mut args = vec![
            "-b:v".into(),
            format!("{}k", rate),
            "-maxrate".into(),
            format!("{}k", rate * 3 / 2),
            "-bufsize".into(),
            format!("{}k", rate * 2),
        ];
        if encoder.starts_with("libx") {
            args.extend(list(&["-preset", "veryfast"]));
        }
        return args;
    }
    let crf = crf.to_string();
    if encoder.starts_with("libx") {
        list(&["-preset", "veryfast", "-crf", &crf])
    } else if encoder.contains("nvenc") {
        list(&["-preset", "p5", "-rc", "vbr", "-cq", &crf, "-b:v", "0"])
    } else if encoder.contains("qsv") {
        list(&["-global_quality", &crf])
    } else if encoder.contains("amf") {
        list(&["-rc", "cqp", "-qp_i", &crf, "-qp_p", &crf])
    } else {
        // Encoders without a quality mode get a bitrate that suits the picture size.
        let factor = match opts.quality.as_str() {
            "max" => 0.25,
            "high" => 0.14,
            "small" => 0.04,
            _ => 0.08,
        };
        let bits = opts.width as f64 * opts.height as f64 * opts.fps * factor;
        list(&["-b:v", &format!("{}k", (bits / 1000.0).max(500.0) as u64)])
    }
}

/// Exports the project to `output`. `progress` receives a fraction and a short description.
pub fn render(
    project: &Project,
    assets: &Assets,
    opts: &RenderOptions,
    output: &Path,
    cancel: &AtomicBool,
    progress: impl Fn(f64, &str),
) -> Result<(), String> {
    let mut opts = opts.clone();
    opts.width = (opts.width.clamp(16, 7680) / 2) * 2;
    opts.height = (opts.height.clamp(16, 7680) / 2) * 2;
    opts.fps = opts.fps.clamp(1.0, 120.0);
    let end = if opts.to > 0.0 { opts.to.min(project.duration()) } else { project.duration() };
    let from = opts.from.clamp(0.0, end);
    if end - from < 0.01 {
        return Err("The timeline is empty. Add a clip before exporting.".to_string());
    }
    let audio_only = matches!(opts.format.as_str(), "mp3" | "wav");
    let folder = output.parent().ok_or("Invalid output folder.")?;
    let ext = output.extension().and_then(|e| e.to_str()).unwrap_or("mp4");
    let tag = uuid::Uuid::new_v4();
    // Written next to the target and renamed at the end, so a failed export leaves nothing behind.
    let part = folder.join(format!(".recora-{}.{}", tag, ext));
    let sound = crate::storage::temp_work_dir().join(format!("editor_{}.pcm", tag));
    let result = (|| {
        let has_audio = opts.format != "gif"
            && audio::render_audio(project, from, end, &sound, cancel, |p| {
                progress(p * if audio_only { 0.9 } else { 0.1 }, "Mixing audio")
            })?;
        if audio_only {
            if !has_audio {
                return Err("There is no audible sound on the timeline.".to_string());
            }
            encode_audio(&sound, &part, &opts)?;
        } else {
            encode_video(project, assets, &opts, from, end, has_audio.then_some(&sound), &part, cancel, &progress)?;
        }
        check(cancel)?;
        std::fs::rename(&part, output).map_err(|e| format!("Could not save the export: {}", e))
    })();
    let _ = std::fs::remove_file(&sound);
    if result.is_err() {
        let _ = std::fs::remove_file(&part);
    }
    result
}

fn sound_filter(opts: &RenderOptions) -> String {
    let limit = "alimiter=limit=0.97:level=0";
    if opts.normalize {
        format!("loudnorm=I=-14:TP=-1.5:LRA=11,aresample=48000,{}", limit)
    } else {
        limit.to_string()
    }
}

fn encode_audio(sound: &Path, output: &Path, opts: &RenderOptions) -> Result<(), String> {
    let mut cmd = command(&ffmpeg_path()?);
    cmd.args(["-y", "-loglevel", "error"]).args(audio::RAW_INPUT).arg("-i").arg(sound).args(["-af", &sound_filter(opts)]);
    if opts.format == "mp3" {
        cmd.args(["-c:a", "libmp3lame", "-b:a", &format!("{}k", opts.audio_kbps.clamp(64, 320))]);
    } else {
        cmd.args(["-c:a", "pcm_s16le"]);
    }
    cmd.arg(output);
    run(cmd).map(|_| ())
}

#[allow(clippy::too_many_arguments)]
fn encode_video(
    project: &Project,
    assets: &Assets,
    opts: &RenderOptions,
    from: f64,
    end: f64,
    sound: Option<&PathBuf>,
    output: &Path,
    cancel: &AtomicBool,
    progress: &impl Fn(f64, &str),
) -> Result<(), String> {
    let first = (from * opts.fps).round() as i64;
    let count = (((end - from) * opts.fps).round() as i64).max(1);
    let mut cmd = command(&ffmpeg_path()?);
    // GIF needs the exact colours for its palette.
    let gif = opts.format == "gif";
    cmd.args(["-y", "-loglevel", "error", "-f", "rawvideo", "-pix_fmt", if gif { "rgba" } else { "yuv420p" }])
        .args(["-s", &format!("{}x{}", opts.width, opts.height), "-r", &format!("{:.6}", opts.fps)])
        .args(["-i", "pipe:0"]);
    if gif {
        cmd.args(["-vf", "split[a][b];[a]palettegen=stats_mode=single[p];[b][p]paletteuse=new=1:dither=bayer:bayer_scale=4"]);
        cmd.args(["-loop", "0"]);
    } else {
        if let Some(sound) = sound {
            cmd.args(audio::RAW_INPUT).arg("-i").arg(sound).args(["-map", "0:v", "-map", "1:a", "-af", &sound_filter(opts)]);
            cmd.args(["-c:a", "aac", "-ac", "2", "-b:a", &format!("{}k", opts.audio_kbps.clamp(64, 320))]);
        }
        let encoder = choose_video_encoder(&opts.codec, opts.hardware, false);
        // Without the tags players may read the colours as BT.601.
        let tags = "setparams=range=tv:colorspace=bt709:color_primaries=bt709:color_trc=bt709";
        cmd.args(["-vf", tags, "-c:v", &encoder, "-pix_fmt", "yuv420p"]);
        cmd.args(quality_args(&encoder, opts));
        cmd.args(["-g", &((opts.fps * 2.0).round() as i64).to_string()]);
        cmd.args(["-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709", "-color_range", "tv"]);
        if opts.format == "mp4" {
            if opts.codec == "h265" {
                cmd.args(["-tag:v", "hvc1"]);
            }
            cmd.args(["-movflags", "+faststart"]);
        }
    }
    cmd.arg(output).stdin(Stdio::piped()).stdout(Stdio::null()).stderr(Stdio::piped());
    let mut encoder = Guard(cmd.spawn().map_err(|e| format!("FFmpeg could not start: {}", e))?);
    let log = collect_errors(&mut encoder.0);
    let mut stdin = encoder.0.stdin.take().ok_or("FFmpeg did not accept input.")?;

    // Encoding runs beside the compositor; a small queue keeps both busy.
    let (send, recv) = sync_channel::<Vec<u8>>(3);
    let writer = std::thread::spawn(move || {
        for frame in recv {
            if stdin.write_all(&frame).is_err() {
                return false;
            }
        }
        true
    });
    let mut renderer = Renderer::new(project, opts, assets)?;
    let mut drawn = Ok(());
    for i in 0..count {
        drawn = check(cancel)
            .and_then(|_| renderer.draw_frame(first + i, cancel).map(|p| if gif { p.data.clone() } else { p.to_yuv420() }))
            .and_then(|data| send.send(data).map_err(|_| String::new()));
        if drawn.is_err() {
            break;
        }
        if i % 5 == 0 {
            progress(0.1 + 0.89 * i as f64 / count as f64, "Rendering video");
        }
    }
    drop(send);
    let failed = |log: &Mutex<String>| format!("Encoding failed: {}", log.lock().unwrap().trim());
    match drawn {
        Err(e) if !e.is_empty() => {
            // Stop the encoder first: the writer may be blocked on its full input pipe.
            let _ = encoder.0.kill();
            let _ = writer.join();
            return Err(e);
        }
        _ => {}
    }
    let written = writer.join().unwrap_or(false);
    let status = loop {
        if let Some(s) = encoder.0.try_wait().map_err(|e| e.to_string())? {
            break s;
        }
        check(cancel)?;
        std::thread::sleep(Duration::from_millis(30));
    };
    if !written || !status.success() {
        std::thread::sleep(Duration::from_millis(50));
        return Err(failed(&log));
    }
    Ok(())
}

/// Renders the single picture shown at `time`.
pub fn render_still(project: &Project, assets: &Assets, time: f64, output: &Path) -> Result<(), String> {
    let opts = RenderOptions {
        width: project.width,
        height: project.height,
        fps: project.fps.max(1.0),
        ..RenderOptions::default()
    };
    let mut renderer = Renderer::new(project, &opts, assets)?;
    let picture = renderer.draw_frame((time * opts.fps).floor() as i64, &AtomicBool::new(false))?;
    image::save_buffer(output, &picture.data, picture.w as u32, picture.h as u32, image::ColorType::Rgba8)
        .map_err(|e| format!("Could not save the picture: {}", e))
}
