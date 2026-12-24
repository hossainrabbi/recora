//! Export engine tests. They render small synthetic clips with FFmpeg and check the actual output
//! (duration, pixels, loudness), because a filtergraph can be accepted and still be wrong.

use super::*;

struct TempDir(PathBuf);

impl TempDir {
    fn new() -> Self {
        // An apostrophe, a space and Bangla letters: all legal in a Windows folder name.
        let dir = std::env::temp_dir().join(format!("recora it's টেস্ট {}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        Self(dir)
    }

    fn path(&self, name: &str) -> PathBuf {
        self.0.join(name)
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn ffmpeg(args: &[&str]) -> std::process::Output {
    let out = Command::new(locate_ffmpeg().expect("FFmpeg is required"))
        .args(["-y", "-hide_banner", "-nostats"])
        .args(args)
        .output()
        .unwrap();
    assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
    out
}

/// Renders `video` (a lavfi source) with one audio track per entry of `audio`.
fn make_clip(path: &Path, video: &str, audio: &[&str]) {
    let mut args = vec!["-f", "lavfi", "-i", video];
    for a in audio {
        args.extend(["-f", "lavfi", "-i", a]);
    }
    let maps: Vec<String> = (0..=audio.len()).map(|i| i.to_string()).collect();
    for m in &maps {
        args.extend(["-map", m]);
    }
    let out = path.to_string_lossy().to_string();
    args.extend(["-pix_fmt", "yuv420p", "-preset", "ultrafast", "-crf", "12", &out]);
    ffmpeg(&args);
}

/// Average RGB of a region (`w:h:x:y`) of the frame at `time`.
fn color_at(path: &Path, time: f64, crop: &str) -> [i32; 3] {
    let vf = format!("crop={},scale=1:1:flags=area,format=rgb24", crop);
    let out = ffmpeg(&[
        "-ss", &time.to_string(), "-i", &path.to_string_lossy(), "-frames:v", "1", "-vf", &vf,
        "-f", "rawvideo", "-",
    ]);
    [out.stdout[0] as i32, out.stdout[1] as i32, out.stdout[2] as i32]
}

fn luma_at(path: &Path, time: f64, crop: &str) -> i32 {
    color_at(path, time, crop).iter().sum::<i32>() / 3
}

/// Mean volume in dB of audio track `track` between two times.
fn volume_db(path: &Path, track: usize, start: f64, end: f64) -> f64 {
    let filter = format!("[0:a:{}]atrim={}:{},volumedetect[o]", track, start, end);
    let out = ffmpeg(&[
        "-i", &path.to_string_lossy(), "-filter_complex", &filter, "-map", "[o]", "-f", "null", "-",
    ]);
    let log = String::from_utf8_lossy(&out.stderr).to_string();
    let rest = log.split("mean_volume: ").nth(1).expect("volumedetect output");
    rest.split_whitespace().next().unwrap().parse().unwrap()
}

fn assert_near(actual: f64, expected: f64, tolerance: f64, what: &str) {
    assert!(
        (actual - expected).abs() <= tolerance,
        "{}: expected {} ± {}, got {}",
        what, expected, tolerance, actual
    );
}

fn clip(start: f64, end: f64) -> EditorVideoClip {
    EditorVideoClip { start, end, speed: 1.0, deleted: false, reverse: false, freeze_duration: 0.0 }
}

fn project(clips: Vec<EditorVideoClip>, tracks: usize) -> TimelineEditProject {
    let audio_tracks: Vec<serde_json::Value> = (0..tracks)
        .map(|i| {
            serde_json::json!({
                "stream_index": i, "title": format!("Track {}", i), "muted": false, "volume": 1.0,
                "noise_remove": false, "normalize": false, "remove_silence": false, "fade_in": 0.0,
                "fade_out": 0.0, "trim_start": 0.0, "trim_end": 60.0, "linked": true
            })
        })
        .collect();
    serde_json::from_value(serde_json::json!({
        "video_clips": clips, "audio_tracks": audio_tracks, "keep_separate_tracks": true,
        "crop_aspect": "original", "rotation": 0, "flip_h": false, "flip_v": false,
        "brightness": 0.0, "contrast": 1.0, "saturation": 1.0, "watermark_text": null,
        "watermark_position": null, "global_speed": 1.0
    }))
    .unwrap()
}

const TONE: &str = "sine=f=440:r=48000:d=4";

#[test]
fn source_times_follow_cuts_speed_reverse_and_freeze() {
    let near = |a: Vec<(f64, f64)>, b: &[(f64, f64)]| {
        assert_eq!(a.len(), b.len(), "{:?} vs {:?}", a, b);
        for (x, y) in a.iter().zip(b) {
            assert!((x.0 - y.0).abs() < 1e-6 && (x.1 - y.1).abs() < 1e-6, "{:?} vs {:?}", a, b);
        }
    };
    // 0-2 kept, 2-5 deleted, 5-10 kept: source 6-7 plays at 3-4.
    let cut = [clip(0.0, 2.0), clip(5.0, 10.0)];
    near(source_range_to_output(&cut, 1.0, 6.0, 7.0), &[(3.0, 4.0)]);
    near(source_range_to_output(&cut, 1.0, 1.0, 6.0), &[(1.0, 3.0)]);
    near(source_range_to_output(&cut, 1.0, 2.5, 4.5), &[]);
    near(source_range_to_output(&cut, 2.0, 6.0, 7.0), &[(1.5, 2.0)]);

    let mut reversed = clip(0.0, 4.0);
    reversed.reverse = true;
    near(source_range_to_output(&[reversed], 1.0, 0.5, 1.0), &[(3.0, 3.5)]);

    let mut frozen = clip(0.0, 2.0);
    frozen.freeze_duration = 3.0;
    let freeze = [frozen, clip(2.0, 4.0)];
    near(source_range_to_output(&freeze, 1.0, 1.0, 2.0), &[(1.0, 5.0)]);
    near(source_range_to_output(&freeze, 1.0, 3.0, 4.0), &[(6.0, 7.0)]);
}

#[test]
fn silence_parsing_and_keep_ranges() {
    let log = "[silencedetect @ 0x1] silence_start: 1.0\n\
               [silencedetect @ 0x1] silence_end: 3.0 | silence_duration: 2.0\n\
               [silencedetect @ 0x1] silence_start: 8.0\n";
    let silences = parse_silences(log, 10.0);
    assert_eq!(silences, [(1.0, 3.0), (8.0, 10.0)]);
    assert_eq!(frames_to_keep(&silences, 10.0, 20.0), [(0, 23), (57, 163)]);
    assert_eq!(frames_to_keep(&[], 10.0, 20.0), [(0, 200)]);
    assert!(frames_to_keep(&[(0.0, 10.0)], 10.0, 20.0).is_empty());
}

#[test]
fn cutting_silence_shortens_picture_and_sound_together() {
    let dir = TempDir::new();
    let (src, out) = (dir.path("src.mp4"), dir.path("out.mp4"));
    // Red with a tone, two silent blue seconds, then green with a tone. Track 2 is always silent.
    let video = "color=red:s=320x180:r=30:d=6,drawbox=c=blue:t=fill:enable='between(t,2,3.99)',drawbox=c=lime:t=fill:enable='gte(t,4)'";
    let tone = "sine=f=440:r=48000:d=6,volume=0:enable='between(t,2,4)'";
    make_clip(&src, video, &[tone, "anullsrc=r=48000:cl=mono:d=6"]);
    export_remove_silence(&src, &out).unwrap();

    let media = probe_media(&out).unwrap();
    assert_near(media.duration, 4.3, 0.1, "duration");
    assert_eq!(media.audio_streams, 2);
    // Green starts at 2.3 s in the picture, and the tone resumes at the same moment.
    assert!(color_at(&out, 2.45, "320:180:0:0")[1] > 200);
    assert!(volume_db(&out, 0, 2.35, 2.6) > -30.0);
    assert!(volume_db(&out, 0, 2.05, 2.25) < -50.0);

    let steady = dir.path("steady.mp4");
    make_clip(&steady, "color=red:s=320x180:r=30:d=2", &["sine=d=2"]);
    assert!(export_remove_silence(&steady, &out).unwrap_err().contains("No silent pauses"));
}

#[test]
fn merging_clips_of_different_shapes_keeps_everything() {
    let dir = TempDir::new();
    let (a, b, c) = (dir.path("a.mp4"), dir.path("b.mp4"), dir.path("c.mp4"));
    make_clip(&a, "color=red:s=640x360:r=30:d=1", &["anullsrc=r=48000:cl=stereo:d=1", "sine=d=1"]);
    make_clip(&b, "color=lime:s=360x640:r=60:d=1", &[]);
    make_clip(&c, "color=blue:s=320x180:r=24:d=1", &["sine=r=44100:d=1"]);
    let out = dir.path("out.mp4");
    merge_video_recordings(&[a, b, c], &out).unwrap();

    let media = probe_media(&out).unwrap();
    assert_eq!((media.width, media.height), (640, 360));
    assert_near(media.duration, 3.0, 0.1, "duration");
    assert!(color_at(&out, 0.5, "40:40:300:160")[0] > 200);
    assert!(color_at(&out, 1.5, "40:40:300:160")[1] > 200);
    assert!(luma_at(&out, 1.5, "40:40:0:0") < 20, "portrait clip is letterboxed, not stretched");
    assert!(color_at(&out, 2.5, "40:40:300:160")[2] > 200);
    assert!(volume_db(&out, 0, 0.2, 0.8) > -30.0, "the second (mic) track must be heard");
    assert!(volume_db(&out, 0, 1.2, 1.8) < -60.0);
    assert!(volume_db(&out, 0, 2.2, 2.8) > -30.0);
}

#[test]
fn text_with_special_characters_and_bangla_is_burned_in() {
    let dir = TempDir::new();
    let src = dir.path("src.mp4");
    make_clip(&src, "color=black:s=640x360:r=30:d=1", &[TONE]);
    for text in ["it's: 50% [a], b; \\ %{pts}", "বাংলা লেখা"] {
        let wm = dir.path("wm.mp4");
        export_watermarked_video(&src, text, "tl", &wm).unwrap();
        assert!(luma_at(&wm, 0.5, "120:30:24:20") > 15, "{} not drawn", text);

        let mut p = project(vec![clip(0.0, 1.0)], 1);
        p.watermark_text = Some(text.to_string());
        p.timed_texts = vec![EditorTimedText {
            text: text.to_string(), x_pct: 0.5, y_pct: 0.5, start: 0.0, end: 1.0, font_size: 40,
        }];
        let out = dir.path("out.mp4");
        export_timeline_edit(&src, &out, &p).unwrap();
        assert!(luma_at(&out, 0.5, "160:40:240:160") > 15, "{} not drawn", text);
    }
}

#[test]
fn subtitles_and_lut_load_from_awkward_paths() {
    let dir = TempDir::new();
    let src = dir.path("src.mp4");
    make_clip(&src, "color=black:s=640x360:r=30:d=1", &[]);
    let srt = dir.path("sub [1], x.srt");
    fs::write(&srt, "1\n00:00:00,000 --> 00:00:01,000\nHELLO WORLD\n").unwrap();
    let lut = dir.path("invert.cube");
    let mut cube = String::from("LUT_3D_SIZE 2\n");
    for i in 0..8 {
        cube += &format!("{} {} {}\n", 1 - (i & 1), 1 - (i >> 1 & 1), 1 - (i >> 2 & 1));
    }
    fs::write(&lut, cube).unwrap();

    let out = dir.path("out.mp4");
    let mut p = project(vec![clip(0.0, 1.0)], 0);
    p.srt_path = Some(srt.to_string_lossy().to_string());
    export_timeline_edit(&src, &out, &p).unwrap();
    assert!(luma_at(&out, 0.5, "300:60:170:290") > 5, "subtitle not drawn");

    p.srt_path = None;
    p.lut_cube_path = Some(lut.to_string_lossy().to_string());
    export_timeline_edit(&src, &out, &p).unwrap();
    assert!(luma_at(&out, 0.5, "640:360:0:0") > 230, "inverting LUT turns black into white");
}

#[test]
fn privacy_blur_stays_on_its_content_after_a_cut() {
    let dir = TempDir::new();
    let (src, out) = (dir.path("src.mp4"), dir.path("out.mp4"));
    // A thin white line ("the secret") is visible from 3 s to 4 s.
    make_clip(
        &src,
        "color=black:s=640x360:r=30:d=4,drawbox=x=300:y=100:w=4:h=40:c=white:t=fill:enable='gte(t,2.99)'",
        &[],
    );
    let mut deleted = clip(1.0, 2.5);
    deleted.deleted = true;
    let mut p = project(vec![clip(0.0, 1.0), deleted, clip(2.5, 4.0)], 0);
    p.blur_regions = vec![EditorBlurRegion {
        x_pct: 0.4, y_pct: 0.2, w_pct: 0.2, h_pct: 0.25, start: 3.0, end: 4.0, strength: 18,
    }];
    export_timeline_edit(&src, &out, &p).unwrap();
    assert_near(probe_media(&out).unwrap().duration, 2.5, 0.1, "duration");
    for t in [1.52, 2.0, 2.4] {
        let line = luma_at(&out, t, "2:20:300:110");
        assert!(line < 90, "secret readable at {}s (luma {})", t, line);
    }
}

#[test]
fn small_blur_boxes_do_not_break_the_export() {
    let dir = TempDir::new();
    let (src, out) = (dir.path("src.mp4"), dir.path("out.mp4"));
    make_clip(&src, "testsrc=s=320x180:r=30:d=1", &[]);
    let mut p = project(vec![clip(0.0, 1.0)], 0);
    p.blur_regions = vec![EditorBlurRegion {
        x_pct: 0.5, y_pct: 0.5, w_pct: 0.06, h_pct: 0.05, start: 0.0, end: 1.0, strength: 32,
    }];
    export_timeline_edit(&src, &out, &p).unwrap();
}

#[test]
fn every_zoom_keyframe_is_applied_at_its_focus_point() {
    let dir = TempDir::new();
    let (src, out) = (dir.path("src.mp4"), dir.path("out.mp4"));
    // Four colored quadrants around a white center square.
    let quadrants = "color=red:s=640x360:r=30:d=3,drawbox=x=320:w=320:h=180:c=lime:t=fill,drawbox=y=180:w=320:h=180:c=blue:t=fill,drawbox=x=320:y=180:w=320:h=180:c=yellow:t=fill,drawbox=x=280:y=140:w=80:h=80:c=white:t=fill";
    make_clip(&src, quadrants, &[]);
    let zoom = |start, end, x_pct, y_pct| EditorZoomKeyframe { start, end, scale: 2.0, x_pct, y_pct };
    let mut p = project(vec![clip(0.0, 3.0)], 0);
    p.zoom_keyframes = vec![zoom(0.0, 0.9, 0.5, 0.5), zoom(2.0, 3.0, 1.0, 1.0)];
    export_timeline_edit(&src, &out, &p).unwrap();

    // Zoomed 2x on the center, the 80 px square covers 160 px.
    assert!(luma_at(&out, 0.5, "120:120:260:120") > 235);
    // No zoom in between.
    assert!(luma_at(&out, 1.5, "20:20:250:110") < 150);
    // Second keyframe: bottom-right corner fills the frame with yellow.
    let c = color_at(&out, 2.5, "300:150:300:180");
    assert!(c[0] > 200 && c[1] > 200 && c[2] < 60, "{:?}", c);
}

#[test]
fn audio_stays_in_sync_after_a_freeze_frame() {
    let dir = TempDir::new();
    let (src, out) = (dir.path("src.mp4"), dir.path("out.mp4"));
    // Silent first second, tone in the second one.
    make_clip(&src, "testsrc=s=320x180:r=30:d=2", &["sine=f=440:r=48000:d=2,volume=0:enable='lt(t,1)'"]);
    let mut frozen = clip(0.0, 1.0);
    frozen.freeze_duration = 1.0;
    export_timeline_edit(&src, &out, &project(vec![frozen, clip(1.0, 2.0)], 1)).unwrap();
    assert_near(probe_media(&out).unwrap().duration, 3.0, 0.1, "duration");
    assert!(volume_db(&out, 0, 1.1, 1.9) < -50.0, "nothing plays during the freeze");
    assert!(volume_db(&out, 0, 2.1, 2.9) > -30.0);

    // Reversed, the tone comes first.
    let mut reversed = clip(0.0, 2.0);
    reversed.reverse = true;
    export_timeline_edit(&src, &out, &project(vec![reversed], 1)).unwrap();
    assert!(volume_db(&out, 0, 0.1, 0.9) > -30.0);
    assert!(volume_db(&out, 0, 1.1, 1.9) < -50.0);
}

#[test]
fn ducking_lowers_music_under_speech_and_logo_is_overlaid() {
    let dir = TempDir::new();
    let (src, music, logo, out) =
        (dir.path("src.mp4"), dir.path("music.wav"), dir.path("logo.png"), dir.path("out.mp4"));
    // System track silent; the mic "speaks" from 2 s on. Music sits at a different frequency.
    let speech = "sine=f=300:r=48000:d=4,volume=0:enable='lt(t,2)'";
    make_clip(&src, "color=black:s=640x360:r=30:d=4", &["anullsrc=r=48000:cl=stereo:d=4", speech]);
    ffmpeg(&["-f", "lavfi", "-i", "sine=f=4000:r=48000:d=2", &music.to_string_lossy()]);
    ffmpeg(&["-f", "lavfi", "-i", "color=white:s=100x50", "-frames:v", "1", &logo.to_string_lossy()]);

    let mut p = project(vec![clip(0.0, 4.0)], 2);
    p.extra_audio_path = Some(music.to_string_lossy().to_string());
    p.extra_audio_volume = 1.0;
    p.auto_ducking = true;
    p.overlay_image_path = Some(logo.to_string_lossy().to_string());
    p.overlay_image_pos = Some("top-left".to_string());
    p.overlay_image_scale = 0.2;
    export_timeline_edit(&src, &out, &p).unwrap();
    assert!(luma_at(&out, 2.0, "60:30:40:36") > 230, "logo missing");

    let music_db = |from: f64, to: f64| {
        let filter = format!("[0:a:0]atrim={}:{},highpass=f=2500:p=2,highpass=f=2500:p=2,volumedetect[o]", from, to);
        let o = ffmpeg(&["-i", &out.to_string_lossy(), "-filter_complex", &filter, "-map", "[o]", "-f", "null", "-"]);
        let log = String::from_utf8_lossy(&o.stderr).to_string();
        log.split("mean_volume: ").nth(1).unwrap().split_whitespace().next().unwrap().parse::<f64>().unwrap()
    };
    let (alone, under_speech) = (music_db(0.5, 1.5), music_db(2.3, 2.45));
    assert!(alone > -30.0, "music audible alone: {} dB", alone);
    assert!(under_speech < alone - 2.0, "not ducked: {} -> {} dB", alone, under_speech);
}

#[test]
fn mixing_tracks_keeps_their_loudness() {
    let dir = TempDir::new();
    let (src, out) = (dir.path("src.mp4"), dir.path("out.mp4"));
    // Stereo, like Recora's own recordings.
    let tone = "sine=r=48000:d=2,aformat=channel_layouts=stereo";
    make_clip(&src, "color=black:s=320x180:r=30:d=2", &[tone, "anullsrc=r=48000:cl=stereo:d=2"]);
    let mut p = project(vec![clip(0.0, 2.0)], 2);
    p.keep_separate_tracks = false;
    export_timeline_edit(&src, &out, &p).unwrap();
    assert_near(
        volume_db(&out, 0, 0.5, 1.5), volume_db(&src, 0, 0.5, 1.5), 1.0, "loudness after mixing",
    );
}

#[test]
fn every_audio_and_color_effect_exports() {
    let dir = TempDir::new();
    let (src, out) = (dir.path("src.mp4"), dir.path("out.mp4"));
    make_clip(&src, "testsrc=s=320x180:r=30:d=2", &["sine=r=44100:d=2"]);
    for (i, voice) in ["none", "deep", "chipmunk", "echo", "bass"].iter().enumerate() {
        let mut p = project(vec![clip(0.0, 1.0), clip(1.0, 2.0)], 1);
        p.crop_aspect = ["16:9", "9:16", "1:1", "4:3", "original"][i].to_string();
        p.rotation = [0, 90, 180, 270, 0][i];
        p.global_speed = [1.0, 2.0, 0.5, 1.25, 1.0][i];
        p.gamma = 1.2;
        p.temperature = 0.4;
        p.hue_deg = 20.0;
        p.vignette = true;
        p.sharpen = true;
        p.film_grain = true;
        p.video_fade_in = 0.3;
        p.video_fade_out = 0.3;
        let t = &mut p.audio_tracks[0];
        t.voice_fx = voice.to_string();
        t.normalize = true;
        t.noise_remove = true;
        t.limiter_enabled = true;
        t.eq_low_db = 3.0;
        t.fade_in = 0.2;
        t.fade_out = 0.2;
        let speed = p.global_speed;
        export_timeline_edit(&src, &out, &p).unwrap_or_else(|e| panic!("{}: {}", voice, e));
        assert_near(probe_media(&out).unwrap().duration, 2.0 / speed, 0.35, voice);
    }
}

#[test]
fn tall_recordings_fit_the_vertical_export() {
    let dir = TempDir::new();
    let (src, out) = (dir.path("src.mp4"), dir.path("out.mp4"));
    make_clip(&src, "color=red:s=200x800:r=30:d=1,drawbox=h=40:c=white:t=fill", &[]);
    export_vertical_shorts(&src, &out).unwrap();
    let media = probe_media(&out).unwrap();
    assert_eq!((media.width, media.height), (1080, 1920));
    assert!(luma_at(&out, 0.5, "100:40:490:20") > 220, "top edge must not be cropped off");
}

#[test]
fn short_audio_does_not_truncate_the_video() {
    let dir = TempDir::new();
    let (video, audio, out) = (dir.path("v.mp4"), dir.path("a.wav"), dir.path("out.mp4"));
    make_clip(&video, "color=red:s=320x180:r=30:d=3", &[]);
    ffmpeg(&["-f", "lavfi", "-i", "sine=r=48000:d=1", &audio.to_string_lossy()]);
    finalize_recording_mux_tracks(&video, &[(audio, "Microphone".to_string())], &out, 192).unwrap();
    assert_near(probe_media(&out).unwrap().duration, 3.0, 0.1, "duration");
}

/// FFmpeg 9.1 hangs on this input unless the audio is encoded in stereo.
#[test]
fn mono_sound_after_silence_can_be_exported() {
    let dir = TempDir::new();
    let src = dir.path("src.mkv");
    let tone = "sine=f=440:r=48000:d=4,volume=0:enable='lt(t,2)'";
    ffmpeg(&[
        "-f", "lavfi", "-i", "color=red:s=320x180:r=30:d=4", "-f", "lavfi", "-i", tone,
        "-c:a", "pcm_s16le", &src.to_string_lossy(),
    ]);
    let request: ExportRequest = serde_json::from_value(serde_json::json!({
        "source_recording_id": "x", "source_path": src, "export_mode": "compressed",
        "preset": "balanced", "container": "mp4", "video_codec": "h264", "prefer_hardware": false,
        "resolution": "source", "fps": 0, "video_bitrate_kbps": 1000, "crf": null,
        "audio_codec": "aac", "audio_bitrate_kbps": 192, "custom_output_path": null,
        "duration_seconds": 4.0
    }))
    .unwrap();
    let (out, _) = run_export_job(request, Arc::new(AtomicBool::new(false)), |_| {}).unwrap();
    assert!(volume_db(&out, 0, 2.2, 3.8) > -30.0);

    let sped_up = dir.path("fast.mp4");
    export_speed_video(&src, 1.25, true, &sped_up).unwrap();
    assert_near(probe_media(&sped_up).unwrap().duration, 3.2, 0.1, "duration");
}

#[test]
fn a_killed_recording_can_be_recovered() {
    let dir = TempDir::new();
    let video = dir.path("crash.mp4");
    let mut enc =
        RealtimeVideoEncoder::start(video.clone(), 320, 180, "source", 30, "h264", false, "high")
            .unwrap();
    let frame = vec![90u8; 320 * 180 * 4];
    for _ in 0..300 {
        enc.write_raw_bgra_frame(&frame).unwrap();
    }
    std::thread::sleep(std::time::Duration::from_millis(1500));
    let mut child = enc.child.take().unwrap();
    child.kill().unwrap();
    child.wait().unwrap();

    // The audio writer fills in the WAV sizes only on a clean stop.
    let wav = dir.path("crash.wav");
    let mut header = Vec::new();
    header.extend_from_slice(b"RIFF\x24\0\0\0WAVEfmt \x10\0\0\0\x01\0\x02\0");
    header.extend_from_slice(&48_000u32.to_le_bytes());
    header.extend_from_slice(&192_000u32.to_le_bytes());
    header.extend_from_slice(b"\x04\0\x10\0data\0\0\0\0");
    assert_eq!(header.len(), 44);
    header.extend((0..192_000 * 5).map(|i| (i % 50) as u8));
    fs::write(&wav, header).unwrap();
    crate::audio::repair_wav_header(&wav).unwrap();

    let out = dir.path("recovered.mp4");
    finalize_recording_mux_tracks(&video, &[(wav, "Audio".to_string())], &out, 192).unwrap();
    let media = probe_media(&out).unwrap();
    assert!(media.duration >= 6.0, "only {}s recovered", media.duration);
    assert_eq!(media.audio_streams, 1);
    assert!(volume_db(&out, 0, 1.0, 4.0) > -60.0, "recovered audio is silent");
}
