//! Renders small projects and checks the pixels and loudness that come out.

use super::model::*;
use super::render::*;
use super::{command, ffmpeg_path, media};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::AtomicBool;

struct TempDir(PathBuf);

impl TempDir {
    fn new() -> Self {
        let dir = std::env::temp_dir().join(format!("recora ed it's টেস্ট {}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        Self(dir)
    }
    fn path(&self, name: &str) -> PathBuf {
        self.0.join(name)
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn ffmpeg(args: &[&str]) -> std::process::Output {
    let out = command(&ffmpeg_path().unwrap()).args(["-y", "-hide_banner", "-nostats"]).args(args).output().unwrap();
    assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
    out
}

fn make(path: &Path, inputs: &[&str]) -> Media {
    let mut args = Vec::new();
    for i in inputs {
        args.extend(["-f", "lavfi", "-i", i]);
    }
    let maps: Vec<String> = (0..inputs.len()).map(|i| i.to_string()).collect();
    for m in &maps {
        args.extend(["-map", m]);
    }
    let out = path.to_string_lossy().to_string();
    args.push(&out);
    ffmpeg(&args);
    media::probe(path).unwrap()
}

fn color_at(path: &Path, time: f64, crop: &str) -> [i32; 3] {
    let vf = format!("crop={},scale=1:1:flags=area,format=rgb24", crop);
    let out = ffmpeg(&[
        "-ss", &time.to_string(), "-i", &path.to_string_lossy(), "-frames:v", "1", "-vf", &vf, "-f", "rawvideo", "-",
    ]);
    [out.stdout[0] as i32, out.stdout[1] as i32, out.stdout[2] as i32]
}

#[track_caller]
fn assert_color(actual: [i32; 3], expected: [i32; 3], what: &str) {
    let ok = actual.iter().zip(expected).all(|(a, e)| (a - e).abs() <= 14);
    assert!(ok, "{}: got {:?}, expected {:?}", what, actual, expected);
}

fn volume_db(path: &Path, start: f64, end: f64) -> f64 {
    let af = format!("atrim={}:{},volumedetect", start, end);
    let out = ffmpeg(&["-i", &path.to_string_lossy(), "-vn", "-af", &af, "-f", "null", "-"]);
    let log = String::from_utf8_lossy(&out.stderr).to_string();
    log.split("mean_volume:").nth(1).and_then(|s| s.split_whitespace().next()).unwrap().parse().unwrap()
}

fn project(media: Vec<Media>, items: Vec<Item>) -> Project {
    let track = |id: &str, kind: &str| Track { id: id.into(), kind: kind.into(), ..Track::default() };
    Project {
        width: 320,
        height: 180,
        fps: 30.0,
        media,
        tracks: vec![track("v2", "video"), track("v1", "video"), track("a1", "audio"), track("a2", "audio")],
        items,
        ..Project::default()
    }
}

fn item(id: &str, track: &str, kind: &str, media: Option<&Media>, start: f64, duration: f64) -> Item {
    Item {
        id: id.into(),
        name: id.into(),
        track_id: track.into(),
        kind: kind.into(),
        media_id: media.map(|m| m.id.clone()).unwrap_or_default(),
        start,
        duration,
        box_w: 320.0,
        box_h: 180.0,
        ..Item::default()
    }
}

fn options() -> RenderOptions {
    RenderOptions { width: 320, height: 180, hardware: false, ..RenderOptions::default() }
}

fn export(p: &Project, assets: &Assets, opts: &RenderOptions, out: &Path) {
    render(p, assets, opts, out, &AtomicBool::new(false), |_, _| {}).unwrap();
}

fn keys(list: &[(f64, f64)]) -> Vec<Keyframe> {
    list.iter().map(|&(t, v)| Keyframe { t, v, ease: Ease::Linear }).collect()
}

const FULL: &str = "300:160:10:10";

#[test]
fn clips_from_different_files_play_in_order_with_layers() {
    let dir = TempDir::new();
    let red = make(&dir.path("red.mp4"), &["color=red:s=640x360:r=30:d=2"]);
    // A tall clip in another container, codec and frame rate: outside footage, not a recording.
    let blue = make(&dir.path("blue.avi"), &["color=blue:s=180x320:r=24:d=2"]);
    let logo = make(&dir.path("logo.webp"), &["color=lime:s=64x36:d=0.04:r=25"]);
    assert_eq!((blue.kind.as_str(), blue.needs_proxy), ("video", true));
    assert_eq!((logo.kind.as_str(), logo.duration), ("image", 0.0));
    let mut small = item("logo", "v2", "image", Some(&logo), 0.5, 1.0);
    small.scale = 0.25;
    small.x = 100.0;
    small.y = -60.0;
    let items = vec![
        item("a", "v1", "video", Some(&red), 0.0, 1.0),
        Item { in_point: 0.5, ..item("b", "v1", "video", Some(&blue), 1.0, 1.0) },
        small,
    ];
    let p = project(vec![red, blue, logo], items);
    let out = dir.path("out.mp4");
    export(&p, &Assets::new(), &options(), &out);

    let info = media::probe(&out).unwrap();
    assert!((info.duration - 2.0).abs() < 0.05, "{}", info.duration);
    assert_eq!((info.width, info.height), (320, 180));
    assert_color(color_at(&out, 0.2, "20:20:250:20"), [255, 0, 0], "no logo yet");
    assert_color(color_at(&out, 0.8, "20:20:250:20"), [0, 255, 0], "logo in its corner");
    assert_color(color_at(&out, 0.9, "40:40:140:70"), [255, 0, 0], "first clip");
    assert_color(color_at(&out, 1.1, "40:40:140:70"), [0, 0, 255], "second clip");
    assert_color(color_at(&out, 1.8, "40:40:10:70"), [0, 0, 0], "a tall clip is not stretched");
}

#[test]
fn frame_count_is_exact_and_cuts_are_frame_accurate() {
    let dir = TempDir::new();
    // Brightness rises by a known step every frame.
    let ramp = make(
        &dir.path("ramp.mkv"),
        &["nullsrc=s=320x180:r=30:d=4,format=gray,geq=lum='mod(N*2,250)',format=yuv420p"],
    );
    let mut items = Vec::new();
    for i in 0..10 {
        let at = i as f64 * 0.1;
        items.push(Item { in_point: at * 3.0, ..item(&format!("c{}", i), "v1", "video", Some(&ramp), at, 0.1) });
    }
    let p = project(vec![ramp], items);
    let out = dir.path("out.mp4");
    export(&p, &Assets::new(), &RenderOptions { quality: "max".into(), ..options() }, &out);
    let raw = ffmpeg(&["-i", &out.to_string_lossy(), "-vf", "scale=1:1:flags=area,format=gray", "-f", "rawvideo", "-"]).stdout;
    assert_eq!(raw.len(), 30, "one second at 30 fps");
    for (n, value) in raw.iter().enumerate() {
        let source_frame = (n / 3) * 9 + n % 3;
        let expected = ((source_frame * 2) as f64 - 16.0) * 255.0 / 219.0;
        assert!((*value as f64 - expected.max(0.0)).abs() < 6.0, "frame {}: {} vs {}", n, value, expected);
    }
}

#[test]
fn speed_reverse_and_part_export_pick_the_right_moment() {
    let dir = TempDir::new();
    let clip = make(
        &dir.path("half.mp4"),
        &["color=red:s=320x180:r=30:d=6,drawbox=c=blue:t=fill:enable='gte(t,3)'"],
    );
    let p = project(
        vec![clip.clone()],
        vec![
            Item { speed: 2.0, ..item("fast", "v1", "video", Some(&clip), 0.0, 3.0) },
            Item { reversed: true, ..item("back", "v1", "video", Some(&clip), 3.0, 6.0) },
        ],
    );
    let out = dir.path("out.mp4");
    export(&p, &Assets::new(), &options(), &out);
    assert_color(color_at(&out, 1.3, FULL), [255, 0, 0], "fast, before the change");
    assert_color(color_at(&out, 1.7, FULL), [0, 0, 255], "fast, after the change");
    assert_color(color_at(&out, 5.8, FULL), [0, 0, 255], "reversed starts at the end");
    assert_color(color_at(&out, 6.2, FULL), [255, 0, 0], "reversed ends at the start");

    let part = dir.path("part.mp4");
    export(&p, &Assets::new(), &RenderOptions { from: 5.5, to: 6.5, ..options() }, &part);
    assert!((media::probe(&part).unwrap().duration - 1.0).abs() < 0.05);
    assert_color(color_at(&part, 0.2, FULL), [0, 0, 255], "part, first half");
    assert_color(color_at(&part, 0.8, FULL), [255, 0, 0], "part, second half");
}

#[test]
fn transitions_and_keyframes_move_and_fade() {
    let dir = TempDir::new();
    let red = make(&dir.path("r.mp4"), &["color=red:s=320x180:r=30:d=1"]);
    let blue = make(&dir.path("b.mp4"), &["color=blue:s=320x180:r=30:d=3"]);
    let mut b = item("b", "v1", "video", Some(&blue), 1.0, 2.0);
    b.transition = Animation { kind: "dissolve".into(), duration: 1.0 };
    let mut square = item("s", "v2", "solid", None, 0.0, 3.0);
    square.box_w = 40.0;
    square.box_h = 40.0;
    square.color = "#ffffff".into();
    square.keys.insert("x".into(), keys(&[(0.0, -100.0), (2.0, 100.0)]));
    square.keys.insert("opacity".into(), keys(&[(2.0, 1.0), (2.5, 0.0)]));
    let p = project(vec![red, blue], vec![item("a", "v1", "video", None, 0.0, 1.0), b, square]);
    let mut p = p;
    p.items[0].media_id = p.media[0].id.clone();
    let out = dir.path("out.mp4");
    export(&p, &Assets::new(), &options(), &out);
    // The red file is only 1 s long: under the transition its last picture stays.
    assert_color(color_at(&out, 1.5, "60:40:10:10"), [127, 0, 127], "middle of the dissolve");
    assert_color(color_at(&out, 0.0, "20:20:50:80"), [255, 255, 255], "square at the left");
    assert_color(color_at(&out, 1.0, "20:20:150:80"), [255, 255, 255], "square in the middle");
    assert_color(color_at(&out, 2.8, "20:20:250:80"), [0, 0, 255], "square faded out");
}

#[test]
fn blend_mask_key_region_and_adjustment_change_the_picture() {
    let dir = TempDir::new();
    let gray = make(&dir.path("g.png"), &["color=0x808080:s=320x180:r=1:d=1"]);
    let green = make(&dir.path("green.png"), &["color=0x00ff00:s=320x180:r=1:d=1,drawbox=x=0:w=160:c=red:t=fill"]);
    let still = |list: Vec<Item>, assets: &Assets, name: &str| {
        let p = project(vec![gray.clone(), green.clone()], list);
        let out = dir.path(name);
        render_still(&p, assets, 0.5, &out).unwrap();
        out
    };
    let base = || item("base", "v1", "image", Some(&gray), 0.0, 1.0);
    let none = Assets::new();

    let mut multiply = item("m", "v2", "solid", None, 0.0, 1.0);
    multiply.color = "#ff0000".into();
    multiply.blend = "multiply".into();
    multiply.mask = Mask { shape: "ellipse".into(), w: 0.5, h: 0.5, ..Mask::default() };
    let out = still(vec![base(), multiply], &none, "blend.png");
    assert_color(color_at(&out, 0.0, "10:10:155:85"), [128, 0, 0], "multiplied inside the mask");
    assert_color(color_at(&out, 0.0, "10:10:5:5"), [128, 128, 128], "untouched outside the mask");

    let mut keyed = item("k", "v2", "image", Some(&green), 0.0, 1.0);
    keyed.fx.chroma = true;
    let out = still(vec![base(), keyed.clone()], &none, "key.png");
    assert_color(color_at(&out, 0.0, "60:60:240:60"), [128, 128, 128], "green removed");
    assert_color(color_at(&out, 0.0, "60:60:40:60"), [255, 0, 0], "red kept");

    keyed.fx.chroma = false;
    keyed.flip_h = true;
    keyed.crop.r = 0.5;
    let out = still(vec![base(), keyed.clone()], &none, "flip.png");
    assert_color(color_at(&out, 0.0, "60:60:240:60"), [255, 0, 0], "the red half is mirrored");
    assert_color(color_at(&out, 0.0, "60:60:40:60"), [128, 128, 128], "the green half is cropped");

    let mut blur = item("r", "v2", "region", None, 0.0, 1.0);
    let half = Item { track_id: "v1".into(), ..item("half", "v1", "image", Some(&green), 0.0, 1.0) };
    for kind in ["blur", "pixelate"] {
        blur.region = kind.into();
        blur.strength = 64.0;
        blur.box_w = 100.0;
        blur.box_h = 100.0;
        let out = still(vec![half.clone(), blur.clone()], &none, "blur.png");
        let mid = color_at(&out, 0.0, "4:40:156:70");
        assert!(mid[0] > 70 && mid[1] > 70, "{} mixes the colours: {:?}", kind, mid);
        assert_color(color_at(&out, 0.0, "10:10:5:5"), [255, 0, 0], "outside the area");
    }
    blur.region = "spotlight".into();
    blur.strength = 50.0;
    let out = still(vec![base(), blur], &none, "spot.png");
    assert_color(color_at(&out, 0.0, "10:10:155:85"), [128, 128, 128], "inside the spotlight");
    assert_color(color_at(&out, 0.0, "10:10:5:5"), [64, 64, 64], "outside the spotlight");

    // A table that swaps red and blue.
    let mut lut = Vec::new();
    for b in 0..33u32 {
        for g in 0..33u32 {
            for r in 0..33u32 {
                for v in [b, g, r] {
                    lut.extend_from_slice(&((v * 65535 / 32) as u16).to_le_bytes());
                }
            }
        }
    }
    std::fs::write(dir.path("swap.lut"), lut).unwrap();
    let asset = Asset { lut_path: Some(dir.path("swap.lut").to_string_lossy().into()), ..Asset::default() };
    let out = still(
        vec![half, item("adj", "v2", "adjust", None, 0.0, 1.0)],
        &HashMap::from([("adj".to_string(), asset)]),
        "lut.png",
    );
    assert_color(color_at(&out, 0.0, "60:60:40:60"), [0, 0, 255], "red became blue");
}

#[test]
fn sound_is_cut_faded_ducked_and_mixed() {
    let dir = TempDir::new();
    // Mono, loud only between 1 s and 2 s.
    let voice = make(&dir.path("voice.wav"), &["sine=440:r=44100:d=3,volume='4*between(t,1,2)':eval=frame"]);
    let music = make(&dir.path("music.mp3"), &["sine=220:r=48000:d=8,volume=4,aformat=channel_layouts=stereo"]);
    assert_eq!((voice.kind.as_str(), music.kind.as_str()), ("audio", "audio"));
    let alone = |from: f64, to: f64| volume_db(Path::new(&voice.path), from, to);

    let mut p = project(
        vec![voice.clone(), music.clone()],
        vec![
            Item { in_point: 1.0, ..item("loud", "a1", "audio", Some(&voice), 0.5, 1.0) },
            Item { in_point: 1.0, volume: 0.5, ..item("half", "a1", "audio", Some(&voice), 2.0, 1.0) },
        ],
    );
    let wav = RenderOptions { format: "wav".into(), ..options() };
    let out = dir.path("cut.wav");
    export(&p, &Assets::new(), &wav, &out);
    let level = alone(1.1, 1.9);
    assert!(volume_db(&out, 0.0, 0.45) < -80.0, "silent before the clip");
    assert!((volume_db(&out, 0.6, 1.4) - level).abs() < 0.6, "mono keeps its loudness");
    assert!(volume_db(&out, 1.55, 1.95) < -80.0, "silent between the clips");
    assert!((volume_db(&out, 2.1, 2.9) - (level - 6.0)).abs() < 0.6, "half volume");

    p.items.push(item("music", "a2", "audio", Some(&music), 0.0, 6.0));
    p.tracks[3].duck = true;
    p.tracks[2].volume = 1.0;
    let out = dir.path("duck.wav");
    export(&p, &Assets::new(), &wav, &out);
    let low = |from: f64, to: f64| {
        let af = format!("atrim={}:{},lowpass=f=260:p=2,lowpass=f=260:p=2,volumedetect", from, to);
        let o = ffmpeg(&["-i", &out.to_string_lossy(), "-af", &af, "-f", "null", "-"]);
        let log = String::from_utf8_lossy(&o.stderr).to_string();
        log.split("mean_volume:").nth(1).unwrap().split_whitespace().next().unwrap().parse::<f64>().unwrap()
    };
    assert!(low(5.0, 6.0) - low(1.0, 1.4) > 5.0, "music drops under the voice");

    p.tracks[2].muted = true;
    p.items[2].speed = 2.0;
    p.items[2].duration = 3.0;
    p.items[2].fade_out = 1.0;
    let out = dir.path("mute.wav");
    export(&p, &Assets::new(), &wav, &out);
    let info = media::probe(&out).unwrap();
    assert!((info.duration - 3.0).abs() < 0.02, "{}", info.duration);
    assert!(volume_db(&out, 1.0, 1.5) - volume_db(&out, 2.7, 3.0) > 10.0, "fades out");
}

#[test]
fn picture_and_sound_stay_together_in_the_video() {
    let dir = TempDir::new();
    let clip = make(
        &dir.path("flash.mp4"),
        &[
            "color=black:s=320x180:r=30:d=4,drawbox=c=white:t=fill:enable='between(t,2,2.99)'",
            "sine=1000:r=48000:d=4,volume='4*between(t,2,3)':eval=frame",
        ],
    );
    let mut p = project(vec![clip.clone()], Vec::new());
    p.items = vec![
        Item { in_point: 1.5, ..item("v", "v1", "video", Some(&clip), 1.0, 2.0) },
        Item { in_point: 1.5, ..item("a", "a1", "audio", Some(&clip), 1.0, 2.0) },
    ];
    let out = dir.path("out.mp4");
    export(&p, &Assets::new(), &options(), &out);
    assert_color(color_at(&out, 1.3, FULL), [0, 0, 0], "before the flash");
    assert_color(color_at(&out, 1.7, FULL), [255, 255, 255], "flash");
    assert_color(color_at(&out, 2.7, FULL), [0, 0, 0], "after the flash");
    assert!(volume_db(&out, 1.6, 2.4) - volume_db(&out, 1.0, 1.4) > 40.0, "tone starts with the flash");
    assert!(volume_db(&out, 1.6, 2.4) - volume_db(&out, 2.6, 2.95) > 30.0, "tone ends with the flash");
}

#[test]
fn every_format_exports_and_failures_leave_no_files() {
    let dir = TempDir::new();
    let clip = make(&dir.path("c.mp4"), &["testsrc=s=320x180:r=30:d=1", "sine=440:d=1"]);
    let mut p = project(vec![clip.clone()], Vec::new());
    p.items = vec![item("v", "v1", "video", Some(&clip), 0.0, 1.0), item("a", "a1", "audio", Some(&clip), 0.0, 1.0)];
    std::fs::create_dir_all(dir.path("exports")).unwrap();
    for (format, codec) in [("mp4", "h264"), ("mp4", "h265"), ("mkv", "h264"), ("gif", ""), ("mp3", ""), ("wav", "")] {
        let out = dir.path(&format!("exports/{}.{}", codec, format));
        let opts = RenderOptions { format: format.into(), codec: codec.into(), fps: 12.5, normalize: true, ..options() };
        export(&p, &Assets::new(), &opts, &out);
        assert!((media::probe(&out).unwrap().duration - 1.0).abs() < 0.12, "{} {}", format, codec);
        std::fs::remove_file(&out).unwrap();
    }
    let run = |p: &Project, cancel: bool| {
        render(p, &Assets::new(), &options(), &dir.path("exports/x.mp4"), &AtomicBool::new(cancel), |_, _| {})
    };
    assert_eq!(run(&p, true).unwrap_err(), CANCELLED);
    p.media[0].path = dir.path("gone.mp4").to_string_lossy().into();
    assert!(run(&p, false).unwrap_err().contains("missing"));
    assert_eq!(std::fs::read_dir(dir.path("exports")).unwrap().count(), 0, "no leftovers");
}

#[test]
fn import_reads_previews_and_analysis() {
    let dir = TempDir::new();
    let path = dir.path("two tracks.mkv");
    make(
        &path,
        &["testsrc=s=640x360:r=30:d=4", "sine=440:d=4,volume='between(t,1,2)':eval=frame", "sine=880:d=4"],
    );
    let m = media::probe(&path).unwrap();
    assert_eq!((m.kind.as_str(), m.audio_streams.len(), m.needs_proxy), ("video", 2, true));
    let copy = media::probe(&media::preview_video(&path).unwrap()).unwrap();
    assert!(!copy.needs_proxy && (copy.duration - 4.0).abs() < 0.1);
    let sound = media::probe(&media::preview_audio(&path, 1).unwrap()).unwrap();
    assert_eq!((sound.kind.as_str(), sound.audio_streams.len()), ("audio", 1));
    // FFmpeg's default keyframe distance is far too long for scrubbing; short ones are fine.
    let far = dir.path("far.mp4");
    ffmpeg(&["-i", &path.to_string_lossy(), "-an", "-pix_fmt", "yuv420p", &far.to_string_lossy()]);
    let near = dir.path("near.mp4");
    ffmpeg(&["-i", &path.to_string_lossy(), "-an", "-pix_fmt", "yuv420p", "-g", "12", &near.to_string_lossy()]);
    assert!(media::probe(&far).unwrap().slow_seek && !media::probe(&near).unwrap().slow_seek);
    let peaks = media::waveform(&path, 0).unwrap();
    assert!((peaks.len() as i64 - 200).abs() <= 2, "{}", peaks.len());
    assert!(peaks[20] < 3 && peaks[75] > 10 && peaks[150] < 3);
    let strip = media::probe(&media::filmstrip(&path, 4.0, 8).unwrap()).unwrap();
    assert_eq!((strip.width, strip.height), (1024, 72));
    let quiet = media::silences(&path, 0, 0.5, 3.0, -40.0, 0.3).unwrap();
    assert_eq!(quiet.len(), 2, "{:?}", quiet);
    assert!((quiet[0].1 - 1.0).abs() < 0.05 && (quiet[1].0 - 2.0).abs() < 0.05, "{:?}", quiet);
    assert!(media::loudness(&path, 1, 0.0, 4.0).unwrap() < -5.0);

    // Phones store upright video sideways plus a rotation note.
    let flat = dir.path("flat.mp4");
    make(&flat, &["testsrc=s=640x360:r=30:d=1"]);
    let turned = dir.path("turned.mp4");
    ffmpeg(&["-display_rotation", "90", "-i", &flat.to_string_lossy(), "-c", "copy", &turned.to_string_lossy()]);
    let m = media::probe(&turned).unwrap();
    assert_eq!((m.width, m.height), (360, 640));
    std::fs::write(dir.path("notes.txt"), "hello").unwrap();
    assert!(media::probe(&dir.path("notes.txt")).is_err());
}
