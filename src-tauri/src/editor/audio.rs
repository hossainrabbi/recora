//! Mixes the timeline's sound to a raw 48 kHz stereo file.

use super::model::{gain_at, Item, Project};
use super::render::{collect_errors, Guard, CANCELLED};
use super::{command, ffmpeg_path};
use std::collections::HashSet;
use std::io::{BufWriter, Read, Write};
use std::path::Path;
use std::process::{ChildStdout, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

const RATE: f64 = 48000.0;
/// Volume is evaluated once per block and glides in between.
const BLOCK: usize = 480;
/// FFmpeg input options that describe the mixed file.
pub const RAW_INPUT: [&str; 6] = ["-f", "f32le", "-ar", "48000", "-ac", "2"];

/// Ducking: music drops to this level while other tracks are louder than the threshold (RMS).
const DUCK_LEVEL: f64 = 0.2;
const DUCK_THRESHOLD: f64 = 0.015;
const DUCK_ATTACK: f64 = 0.08;
const DUCK_RELEASE: f64 = 0.6;

struct Voice<'a> {
    item: &'a Item,
    volume: f64,
    duck: bool,
    first: i64,
    last: i64,
    reader: Option<Reader>,
    finished: bool,
}

struct Reader {
    child: Guard,
    stdout: ChildStdout,
    log: Arc<Mutex<String>>,
    heard: bool,
}

/// `atempo` only accepts 0.5 to 2 with full quality, so larger changes are split into steps.
fn tempo_filter(mut speed: f64) -> String {
    let mut out = String::new();
    while speed > 2.0 {
        out.push_str(",atempo=2");
        speed /= 2.0;
    }
    while speed < 0.5 {
        out.push_str(",atempo=0.5");
        speed *= 2.0;
    }
    if (speed - 1.0).abs() > 1e-4 {
        out.push_str(&format!(",atempo={:.6}", speed));
    }
    out
}

impl Reader {
    fn open(project: &Project, item: &Item, skip: f64, tail: f64) -> Result<Self, String> {
        let media = project
            .media_of(item)
            .ok_or_else(|| format!("The file behind '{}' is missing from the project.", item.name))?;
        if !Path::new(&media.path).is_file() {
            return Err(format!("'{}' is missing. Relink or remove it, then export again.", media.name));
        }
        let speed = item.speed.clamp(0.05, 20.0);
        // Reversed sound has to be read whole; otherwise jump straight to where it starts.
        let (from, length) = if item.reversed {
            (item.in_point, item.duration * speed)
        } else {
            (item.in_point + skip * speed, (item.duration + tail - skip) * speed)
        };
        let mono = media.audio_streams.iter().any(|a| a.index == item.stream_index && a.channels == 1);
        // `-ac 2` would turn mono down by 3 dB; browsers, and so the preview, do not.
        let mut filter = String::from(if mono { "pan=stereo|c0=c0|c1=c0" } else { "aformat=channel_layouts=stereo" });
        filter.push_str(",aresample=48000:async=1:first_pts=0");
        if item.reversed {
            filter.push_str(&format!(",atrim=end={:.6},areverse", length));
        }
        filter.push_str(&tempo_filter(speed));
        if item.audio_fx.denoise {
            filter.push_str(",highpass=f=80,afftdn=nf=-25");
        }
        if item.audio_fx.bass != 0.0 {
            filter.push_str(&format!(",bass=g={:.2}:f=200", item.audio_fx.bass.clamp(-20.0, 20.0)));
        }
        if item.audio_fx.treble != 0.0 {
            filter.push_str(&format!(",treble=g={:.2}:f=3200", item.audio_fx.treble.clamp(-20.0, 20.0)));
        }
        if item.reversed && skip > 0.0 {
            filter.push_str(&format!(",atrim=start={:.6}", skip));
        }
        let mut cmd = command(&ffmpeg_path()?);
        cmd.args(["-loglevel", "error", "-ss", &format!("{:.6}", from), "-t", &format!("{:.6}", length)])
            .args(["-i", &media.path, "-vn", "-map", &format!("0:a:{}", item.stream_index), "-af", &filter])
            .args(["-ar", "48000", "-f", "f32le", "pipe:1"])
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        let mut child = Guard(cmd.spawn().map_err(|e| format!("FFmpeg could not start: {}", e))?);
        let log = collect_errors(&mut child.0);
        let stdout = child.0.stdout.take().ok_or("FFmpeg gave no sound.")?;
        Ok(Self { child, stdout, log, heard: false })
    }

    /// Fills `out`; returns false once the clip has no more sound.
    fn read(&mut self, out: &mut [f32], bytes: &mut Vec<u8>) -> bool {
        bytes.resize(out.len() * 4, 0);
        let mut got = 0;
        while got < bytes.len() {
            match self.stdout.read(&mut bytes[got..]) {
                Ok(0) | Err(_) => break,
                Ok(n) => got += n,
            }
        }
        self.heard |= got > 0;
        for (i, v) in out.iter_mut().enumerate() {
            *v = if i * 4 + 4 <= got {
                f32::from_le_bytes([bytes[i * 4], bytes[i * 4 + 1], bytes[i * 4 + 2], bytes[i * 4 + 3]])
            } else {
                0.0
            };
        }
        got == bytes.len()
    }
}

/// Writes the mix of `[from, to)` to `output`. Returns false when nothing can be heard.
pub fn render_audio(
    project: &Project,
    from: f64,
    to: f64,
    output: &Path,
    cancel: &AtomicBool,
    progress: impl Fn(f64),
) -> Result<bool, String> {
    let solo: HashSet<&str> =
        project.tracks.iter().filter(|t| t.solo && t.kind == "audio").map(|t| t.id.as_str()).collect();
    let origin = (from * RATE).round() as i64;
    let total = ((to - from) * RATE).round() as i64;
    let mut voices: Vec<Voice> = Vec::new();
    for item in project.items.iter().filter(|i| i.kind == "audio" && !i.disabled) {
        let Some(track) = project.track(&item.track_id) else { continue };
        if track.muted || (!solo.is_empty() && !solo.contains(track.id.as_str())) {
            continue;
        }
        let tail = project.tail(item).map(|(_, d)| d).unwrap_or(0.0);
        let first = (item.start * RATE).round() as i64 - origin;
        let last = ((item.end() + tail) * RATE).round() as i64 - origin;
        if last <= 0 || first >= total {
            continue;
        }
        voices.push(Voice { item, volume: track.volume, duck: track.duck, first, last, reader: None, finished: false });
    }
    if voices.is_empty() {
        return Ok(false);
    }

    let file = std::fs::File::create(output).map_err(|e| format!("Could not write the sound mix: {}", e))?;
    let mut file = BufWriter::with_capacity(1 << 20, file);
    let mut bytes = Vec::new();
    let mut samples = vec![0f32; BLOCK * 2];
    let mut duck = 1.0f64;
    let blocks = (total as usize).div_ceil(BLOCK);
    for b in 0..blocks {
        if b % 100 == 0 {
            if cancel.load(Ordering::Relaxed) {
                return Err(CANCELLED.to_string());
            }
            progress(b as f64 / blocks as f64);
        }
        let at = (b * BLOCK) as i64;
        let mut main = [0f32; BLOCK * 2];
        let mut ducked = [0f32; BLOCK * 2];
        for voice in &mut voices {
            // Offsets of the voice's first and last sample inside this block.
            let a = (voice.first - at).clamp(0, BLOCK as i64) as usize;
            let z = (voice.last - at).clamp(0, BLOCK as i64) as usize;
            if voice.finished || a >= z {
                if at >= voice.last {
                    voice.reader = None;
                }
                continue;
            }
            if voice.reader.is_none() {
                let skip = (at - voice.first).max(0) as f64 / RATE;
                let tail = (voice.last - voice.first) as f64 / RATE - voice.item.duration;
                voice.reader = Some(Reader::open(project, voice.item, skip, tail.max(0.0))?);
            }
            let reader = voice.reader.as_mut().unwrap();
            let part = &mut samples[..(z - a) * 2];
            if !reader.read(part, &mut bytes) {
                voice.finished = true;
                let status = reader.child.0.wait().map_err(|e| e.to_string())?;
                if !reader.heard && !status.success() {
                    let log = reader.log.lock().unwrap();
                    return Err(format!("The sound of '{}' could not be read: {}", voice.item.name, log.trim()));
                }
            }
            let time = |s: usize| (origin + at + s as i64) as f64 / RATE;
            let g0 = gain_at(project, voice.item, time(a)) * voice.volume;
            let g1 = gain_at(project, voice.item, time(z) - 1e-6) * voice.volume;
            let bus = if voice.duck { &mut ducked } else { &mut main };
            for i in 0..z - a {
                let g = (g0 + (g1 - g0) * i as f64 / (z - a) as f64) as f32;
                bus[(a + i) * 2] += part[i * 2] * g;
                bus[(a + i) * 2 + 1] += part[i * 2 + 1] * g;
            }
            if voice.finished {
                voice.reader = None;
            }
        }
        let rms = (main.iter().map(|v| (*v as f64).powi(2)).sum::<f64>() / main.len() as f64).sqrt();
        let (goal, seconds) = if rms > DUCK_THRESHOLD { (DUCK_LEVEL, DUCK_ATTACK) } else { (1.0, DUCK_RELEASE) };
        let next = goal + (duck - goal) * (-(BLOCK as f64) / RATE / seconds).exp();
        let count = BLOCK.min(total as usize - b * BLOCK);
        for i in 0..count {
            let d = (duck + (next - duck) * i as f64 / BLOCK as f64) as f32;
            for ch in 0..2 {
                let v = (main[i * 2 + ch] + ducked[i * 2 + ch] * d) * project.master_volume as f32;
                file.write_all(&v.to_le_bytes()).map_err(|e| format!("Could not write the sound mix: {}", e))?;
            }
        }
        duck = next;
    }
    file.flush().map_err(|e| format!("Could not write the sound mix: {}", e))?;
    Ok(true)
}
