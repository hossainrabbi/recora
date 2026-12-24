//! Importing files: what they contain, thumbnails, waveforms and preview copies.

use super::model::{AudioStream, Media};
use super::{command, ffmpeg_path, run};
use crate::encoding::locate_ffprobe_for;
use std::fs;
use std::hash::{Hash, Hasher};
use std::path::{Path, PathBuf};

/// Peaks per second in a waveform.
pub const PEAK_RATE: usize = 50;

const IMAGE_EXTENSIONS: [&str; 7] = ["png", "jpg", "jpeg", "webp", "bmp", "tif", "tiff"];

pub fn cache_dir() -> PathBuf {
    let dir = crate::storage::app_data_dir().join("editor-cache");
    let _ = fs::create_dir_all(&dir);
    dir
}

/// Deletes preview copies nobody has used for a month.
pub fn prune_cache() {
    let limit = std::time::Duration::from_secs(30 * 24 * 3600);
    for entry in fs::read_dir(cache_dir()).into_iter().flatten().flatten() {
        let age = entry.metadata().and_then(|m| m.modified()).ok().and_then(|t| t.elapsed().ok());
        if age.is_some_and(|a| a > limit) {
            let _ = fs::remove_file(entry.path());
        }
    }
}

/// Cache file for something derived from `path`; a changed source gets a new name.
fn cache_path(path: &Path, suffix: &str) -> PathBuf {
    let mut hasher = std::collections::hash_map::DefaultHasher::new();
    path.hash(&mut hasher);
    if let Ok(meta) = fs::metadata(path) {
        meta.len().hash(&mut hasher);
        meta.modified().ok().hash(&mut hasher);
    }
    cache_dir().join(format!("{:016x}{}", hasher.finish(), suffix))
}

/// Runs FFmpeg into a temporary name first, so an interrupted run never looks like a finished one.
fn cached(target: PathBuf, build: impl FnOnce(&Path) -> Result<(), String>) -> Result<PathBuf, String> {
    if target.is_file() {
        return Ok(target);
    }
    let ext = target.extension().and_then(|e| e.to_str()).unwrap_or("tmp").to_string();
    let temp = target.with_extension(format!("{}.{}", uuid::Uuid::new_v4(), ext));
    let result = build(&temp).and_then(|_| fs::rename(&temp, &target).map_err(|e| e.to_string()));
    if result.is_err() {
        let _ = fs::remove_file(&temp);
        if !target.is_file() {
            result?;
        }
    }
    Ok(target)
}

pub fn probe(path: &Path) -> Result<Media, String> {
    if !path.is_file() {
        return Err(format!("'{}' does not exist.", path.display()));
    }
    let ffprobe = locate_ffprobe_for(&ffmpeg_path()?)
        .ok_or("ffprobe was not found. It ships with FFmpeg; please reinstall FFmpeg.")?;
    let mut cmd = command(&ffprobe);
    cmd.args(["-v", "error", "-print_format", "json", "-show_format", "-show_streams"]).arg(path);
    let out = run(cmd).map_err(|e| format!("'{}' is not a media file: {}", file_name(path), e))?;
    let json: serde_json::Value =
        serde_json::from_slice(&out).map_err(|e| format!("Unexpected ffprobe output: {}", e))?;
    let streams = json["streams"].as_array().cloned().unwrap_or_default();
    let number = |v: &serde_json::Value| -> f64 {
        v.as_str().and_then(|s| s.parse().ok()).or(v.as_f64()).unwrap_or(0.0)
    };
    // A music file's cover art is a video stream too, but the file is still music.
    let video = streams
        .iter()
        .find(|s| s["codec_type"] == "video" && s["disposition"]["attached_pic"].as_i64() != Some(1));
    let audio_streams: Vec<AudioStream> = streams
        .iter()
        .filter(|s| s["codec_type"] == "audio")
        .enumerate()
        .map(|(index, s)| AudioStream {
            index,
            title: s["tags"]["title"]
                .as_str()
                .or(s["tags"]["handler_name"].as_str())
                .filter(|t| !t.trim().is_empty() && !t.contains("Handler"))
                .map(|t| t.trim().to_string())
                .unwrap_or_else(|| format!("Audio {}", index + 1)),
            channels: s["channels"].as_u64().unwrap_or(2) as u32,
            codec: s["codec_name"].as_str().unwrap_or("").to_string(),
        })
        .collect();

    let ext = path.extension().and_then(|e| e.to_str()).unwrap_or("").to_lowercase();
    let mut media = Media {
        id: uuid::Uuid::new_v4().to_string(),
        path: path.to_string_lossy().to_string(),
        name: file_name(path),
        duration: number(&json["format"]["duration"]),
        audio_streams,
        ..Media::default()
    };
    if let Some(v) = video {
        media.codec = v["codec_name"].as_str().unwrap_or("").to_string();
        media.color_space = v["color_space"].as_str().unwrap_or("").to_string();
        let ratio = |key: &str, sep: char| {
            v[key].as_str().and_then(|r| r.split_once(sep)).and_then(|(n, d)| {
                let (n, d) = (n.parse::<f64>().ok()?, d.parse::<f64>().ok()?);
                (n > 0.0 && d > 0.0).then_some(n / d)
            })
        };
        media.fps = ratio("avg_frame_rate", '/').or(ratio("r_frame_rate", '/')).unwrap_or(30.0).min(240.0);
        let mut w = v["width"].as_f64().unwrap_or(0.0);
        let mut h = v["height"].as_f64().unwrap_or(0.0);
        w *= ratio("sample_aspect_ratio", ':').unwrap_or(1.0);
        let turned = v["side_data_list"]
            .as_array()
            .and_then(|l| l.iter().find_map(|d| d["rotation"].as_f64()))
            .unwrap_or(0.0);
        if (turned.abs() as i64 / 90) % 2 == 1 {
            std::mem::swap(&mut w, &mut h);
        }
        media.width = w.round() as u32;
        media.height = h.round() as u32;
        if media.width == 0 || media.height == 0 {
            return Err(format!("'{}' has no readable picture.", media.name));
        }
        if media.duration <= 0.0 {
            media.duration = number(&v["duration"]);
        }
        media.kind = if IMAGE_EXTENSIONS.contains(&ext.as_str()) { "image" } else { "video" }.into();
        if media.kind == "video" {
            let pix = v["pix_fmt"].as_str().unwrap_or("");
            media.alpha = ["yuva", "rgba", "argb", "bgra", "abgr", "gbrap", "ya", "pal8"].iter().any(|p| pix.starts_with(p));
            let codec_ok = match media.codec.as_str() {
                "h264" => matches!(pix, "yuv420p" | "yuvj420p"),
                "vp8" | "vp9" | "av1" => true,
                _ => false,
            };
            media.needs_proxy =
                !codec_ok || !matches!(ext.as_str(), "mp4" | "m4v" | "mov" | "webm");
            media.slow_seek = !media.needs_proxy && has_sparse_keyframes(&ffprobe, path);
        } else {
            media.needs_proxy = matches!(ext.as_str(), "tif" | "tiff");
        }
    } else if media.audio_streams.is_empty() {
        return Err(format!("'{}' has no picture and no sound.", media.name));
    } else {
        media.kind = "audio".into();
    }
    if media.kind == "image" {
        media.duration = 0.0;
        media.audio_streams.clear();
    } else if media.duration <= 0.0 {
        media.duration = measure_duration(path)?;
    }
    Ok(media)
}

/// Looks at the first seconds only. Showing a frame means decoding everything since the keyframe
/// before it, so a gap of more than about half a second is felt while dragging the playhead.
fn has_sparse_keyframes(ffprobe: &Path, path: &Path) -> bool {
    let mut cmd = command(ffprobe);
    cmd.args(["-v", "error", "-select_streams", "v:0", "-read_intervals", "%+12"])
        .args(["-show_entries", "packet=pts_time,flags", "-of", "csv=p=0"])
        .arg(path);
    let Ok(out) = run(cmd) else { return false };
    let mut last_key = 0.0;
    for line in String::from_utf8_lossy(&out).lines() {
        let mut parts = line.split(',');
        let Some(time) = parts.next().and_then(|t| t.parse::<f64>().ok()) else { continue };
        if time - last_key > 0.7 {
            return true;
        }
        if parts.next().is_some_and(|f| f.starts_with('K')) {
            last_key = time;
        }
    }
    false
}

/// Some WebM recordings carry no duration; reading the whole file is the only way to learn it.
fn measure_duration(path: &Path) -> Result<f64, String> {
    let mut cmd = command(&ffmpeg_path()?);
    cmd.args(["-hide_banner", "-loglevel", "error", "-progress", "pipe:1", "-i"])
        .arg(path)
        .args(["-map", "0", "-c", "copy", "-f", "null", "-"]);
    let out = String::from_utf8_lossy(&run(cmd)?).to_string();
    out.lines()
        .filter_map(|l| l.strip_prefix("out_time_us="))
        .filter_map(|v| v.trim().parse::<f64>().ok())
        .next_back()
        .map(|us| us / 1e6)
        .filter(|d| *d > 0.0)
        .ok_or_else(|| format!("The length of '{}' could not be read.", file_name(path)))
}

fn file_name(path: &Path) -> String {
    path.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default()
}

/// A copy of the picture the webview can play. Frequent keyframes keep scrubbing quick.
/// Scale option for videos that do not say how their colours are stored: HD means BT.709, as in players.
pub fn input_matrix(media: &Media) -> &'static str {
    match media.color_space.as_str() {
        "" | "unknown" | "reserved" if media.height >= 720 => ":in_color_matrix=bt709",
        _ => "",
    }
}

pub fn preview_video(path: &Path) -> Result<PathBuf, String> {
    let media = probe(path)?;
    if media.kind == "image" {
        return cached(cache_path(path, "_p.png"), |out| {
            let mut cmd = command(&ffmpeg_path()?);
            cmd.args(["-y", "-loglevel", "error", "-i"]).arg(path).args(["-frames:v", "1"]).arg(out);
            run(cmd).map(|_| ())
        });
    }
    let target = cache_path(path, "_v.mp4");
    // One conversion at a time: several at once would make the whole computer sluggish.
    static ONE: std::sync::Mutex<()> = std::sync::Mutex::new(());
    let _turn = (!target.is_file()).then(|| ONE.lock().unwrap_or_else(|e| e.into_inner()));
    cached(target, |out| {
        let threads = std::thread::available_parallelism().map_or(4, |n| n.get());
        let mut cmd = command(&ffmpeg_path()?);
        cmd.args(["-y", "-loglevel", "error", "-i"])
            .arg(path)
            .args(["-map", "0:v:0", "-an", "-vf"])
            .arg(format!(
                "scale='min(1120,iw)':'min(1120,ih)':force_original_aspect_ratio=decrease:force_divisible_by=2{}\
                 :out_color_matrix=bt709:out_range=tv,setsar=1,format=yuv420p,\
                 setparams=range=tv:colorspace=bt709:color_primaries=bt709:color_trc=bt709",
                input_matrix(&media)
            ))
            .args(["-c:v", "libx264", "-preset", "superfast", "-crf", "24", "-g", "12", "-bf", "0"])
            // Half the processor, so the editor and other programs stay responsive.
            .args(["-threads", &(threads / 2).max(1).to_string()])
            .args(["-movflags", "+faststart"])
            .arg(out);
        run(cmd).map(|_| ())
    })
}

/// One audio stream as a file of its own: browsers only ever play a file's first stream.
pub fn preview_audio(path: &Path, stream: usize) -> Result<PathBuf, String> {
    cached(cache_path(path, &format!("_a{}.m4a", stream)), |out| {
        let mut cmd = command(&ffmpeg_path()?);
        cmd.args(["-y", "-loglevel", "error", "-i"])
            .arg(path)
            .args(["-vn", "-map", &format!("0:a:{}", stream)])
            .args(["-af", "aresample=48000:async=1:first_pts=0", "-ac", "2", "-c:a", "aac", "-b:a", "192k"])
            .args(["-movflags", "+faststart"])
            .arg(out);
        run(cmd).map(|_| ())
    })
}

/// Peak level (0-255) for every 1/`PEAK_RATE` second.
pub fn waveform(path: &Path, stream: usize) -> Result<Vec<u8>, String> {
    let file = cached(cache_path(path, &format!("_w{}.peaks", stream)), |out| {
        const RATE: usize = 8000;
        let mut cmd = command(&ffmpeg_path()?);
        cmd.args(["-loglevel", "error", "-i"])
            .arg(path)
            .args(["-vn", "-map", &format!("0:a:{}", stream)])
            .args(["-af", "aresample=8000:async=1:first_pts=0", "-ac", "1", "-f", "s16le", "pipe:1"]);
        let samples = run(cmd)?;
        let peaks: Vec<u8> = samples
            .chunks(RATE / PEAK_RATE * 2)
            .map(|c| {
                c.chunks_exact(2)
                    .map(|s| i16::from_le_bytes([s[0], s[1]]).unsigned_abs())
                    .max()
                    .unwrap_or(0)
                    .min(32767)
            })
            .map(|p| (p / 128) as u8)
            .collect();
        fs::write(out, peaks).map_err(|e| e.to_string())
    })?;
    fs::read(file).map_err(|e| e.to_string())
}

/// `count` small pictures side by side in one JPEG, evenly spread over the file.
pub fn filmstrip(path: &Path, duration: f64, count: usize) -> Result<PathBuf, String> {
    let count = count.clamp(1, 60);
    cached(cache_path(path, &format!("_s{}.jpg", count)), |out| {
        let ffmpeg = ffmpeg_path()?;
        let step = duration / count as f64;
        // Seeking to each picture is much faster than decoding a long recording end to end.
        let folder = std::env::temp_dir().join(format!("recora_strip_{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&folder).map_err(|e| e.to_string())?;
        let shoot = |i: usize| -> Result<(), String> {
            let mut cmd = command(&ffmpeg);
            cmd.args(["-y", "-loglevel", "error", "-ss", &format!("{:.3}", step * (i as f64 + 0.5)), "-i"])
                .arg(path)
                .args(["-an", "-frames:v", "1", "-vf"])
                .arg("scale=128:72:force_original_aspect_ratio=increase,crop=128:72,setsar=1")
                .arg(folder.join(format!("{:03}.jpg", i)));
            run(cmd).map(|_| ())
        };
        let next = std::sync::atomic::AtomicUsize::new(0);
        std::thread::scope(|scope| {
            for _ in 0..4 {
                scope.spawn(|| loop {
                    let i = next.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
                    if i >= count {
                        break;
                    }
                    let _ = shoot(i);
                });
            }
        });
        // Fill a picture that could not be read with its neighbour, so positions stay right.
        let mut last: Option<PathBuf> = None;
        for i in 0..count {
            let file = folder.join(format!("{:03}.jpg", i));
            if file.is_file() {
                last = Some(file);
            } else if let Some(previous) = &last {
                let _ = fs::copy(previous, &file);
            }
        }
        let mut cmd = command(&ffmpeg);
        cmd.args(["-y", "-loglevel", "error", "-i"])
            .arg(folder.join("%03d.jpg"))
            .args(["-vf", &format!("tile={}x1", count), "-frames:v", "1", "-q:v", "5"])
            .arg(out);
        let result = run(cmd).map(|_| ());
        let _ = fs::remove_dir_all(&folder);
        result
    })
}

/// Quiet stretches of `[from, from + length)` of one stream, in source seconds.
pub fn silences(
    path: &Path,
    stream: usize,
    from: f64,
    length: f64,
    threshold_db: f64,
    min_seconds: f64,
) -> Result<Vec<(f64, f64)>, String> {
    let mut cmd = command(&ffmpeg_path()?);
    cmd.args(["-hide_banner", "-nostats", "-ss", &format!("{:.4}", from), "-t", &format!("{:.4}", length), "-i"])
        .arg(path)
        .args(["-vn", "-map", &format!("0:a:{}", stream), "-af"])
        .arg(format!("silencedetect=noise={:.1}dB:d={:.2}", threshold_db, min_seconds))
        .args(["-f", "null", "-"]);
    let out = cmd.output().map_err(|e| e.to_string())?;
    let log = String::from_utf8_lossy(&out.stderr);
    if !out.status.success() {
        return Err(format!("Silence detection failed: {}", log.trim()));
    }
    Ok(crate::encoding::parse_silences(&log, length)
        .into_iter()
        .map(|(a, b)| (from + a, from + b.min(length)))
        .collect())
}

/// Integrated loudness in LUFS of part of a stream.
pub fn loudness(path: &Path, stream: usize, from: f64, length: f64) -> Result<f64, String> {
    let mut cmd = command(&ffmpeg_path()?);
    cmd.args(["-hide_banner", "-nostats", "-ss", &format!("{:.4}", from), "-t", &format!("{:.4}", length), "-i"])
        .arg(path)
        .args(["-vn", "-map", &format!("0:a:{}", stream), "-af", "ebur128", "-f", "null", "-"]);
    let out = cmd.output().map_err(|e| e.to_string())?;
    let log = String::from_utf8_lossy(&out.stderr);
    log.lines()
        .filter_map(|l| l.trim().strip_prefix("I:"))
        .filter_map(|l| l.trim().strip_suffix("LUFS"))
        .filter_map(|v| v.trim().parse::<f64>().ok())
        .next_back()
        .filter(|v| *v > -69.0)
        .ok_or_else(|| "This clip is silent, so there is nothing to level.".to_string())
}
