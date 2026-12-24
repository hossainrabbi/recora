pub mod audio;
pub mod capture;
pub mod commands;
pub mod editor;
pub mod encoding;
pub mod recording;
pub mod storage;

use commands::AppState;
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager, WindowEvent};

pub fn run() {
    capture::init_dpi_awareness();
    ensure_clean_single_instance();

    tauri::Builder::default()
        .manage(AppState::new())
        .setup(|app| {
            let handle = app.handle().clone();
            let _ = setup_system_tray(app);
            spawn_global_shortcut_listener(handle.clone());
            spawn_taskbar_badge_updater(handle);
            Ok(())
        })
        .on_window_event(|window, event| {
            if window.label() == "main" {
                match event {
                    WindowEvent::CloseRequested { .. } => {
                        let app = window.app_handle();
                        commands::close_indicator_window(app);
                        if let Some(overlay) = app.get_webview_window("region-selector") {
                            let _ = overlay.close();
                        }
                        let state = app.state::<AppState>();
                        state.coordinator.shutdown_and_save(&state.storage);
                        std::process::exit(0);
                    }
                    WindowEvent::Destroyed => {
                        std::process::exit(0);
                    }
                    _ => {}
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            commands::get_system_overview,
            commands::get_performance_metrics,
            commands::refresh_capture_sources,
            commands::get_audio_devices,
            commands::get_source_preview,
            commands::take_screenshot,
            commands::sample_audio_levels,
            commands::start_recording,
            commands::pause_recording,
            commands::resume_recording,
            commands::stop_recording,
            commands::get_recording_status,
            commands::update_live_audio_volumes,
            commands::get_recordings,
            commands::rename_recording,
            commands::delete_recording,
            commands::trim_recording,
            commands::merge_recordings,
            commands::generate_tts_voiceover,
            commands::extract_audio,
            commands::export_gif,
            commands::export_zoom_focus,
            commands::generate_subtitles,
            commands::export_speed,
            commands::export_vertical,
            commands::export_watermark,
            commands::export_silence_cut,
            commands::open_recording_file,
            commands::reveal_recording_in_folder,
            commands::open_output_folder,
            commands::pick_output_folder,
            commands::save_settings,
            commands::clean_temp_files,
            commands::check_recoverable_recordings,
            commands::recover_recording,
            commands::discard_recoverable_recording,
            commands::start_export,
            commands::cancel_export,
            commands::open_region_selector_overlay,
            commands::confirm_region_selection,
            commands::close_region_selector_overlay,
            commands::toggle_webcam_overlay,
            commands::toggle_draw_overlay,
            commands::toggle_keystroke_overlay,
            editor::commands::editor_import,
            editor::commands::editor_pick_files,
            editor::commands::editor_preview_copy,
            editor::commands::editor_waveform,
            editor::commands::editor_filmstrip,
            editor::commands::editor_silences,
            editor::commands::editor_loudness,
            editor::commands::editor_transcribe,
            editor::commands::editor_read_text,
            editor::commands::editor_save_srt,
            editor::commands::editor_save_asset,
            editor::commands::editor_list_projects,
            editor::commands::editor_save_project,
            editor::commands::editor_load_project,
            editor::commands::editor_delete_project,
            editor::commands::editor_save_frame,
            editor::commands::editor_export,
            editor::commands::editor_cancel_export,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Recora");
}

/// The main window is titled "Recora" when idle and "● 01:23 — Recora" while recording.
#[cfg(windows)]
fn is_main_window_title(title: &str) -> bool {
    title == "Recora" || title.ends_with("— Recora")
}

fn ensure_clean_single_instance() {
    #[cfg(windows)]
    unsafe {
        use std::ffi::OsString;
        use std::os::windows::ffi::OsStringExt;
        use std::os::windows::process::CommandExt;
        use windows::Win32::Foundation::{BOOL, HWND, LPARAM};
        use windows::core::PWSTR;
        use windows::Win32::Foundation::CloseHandle;
        use windows::Win32::System::Threading::{
            OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_WIN32,
            PROCESS_QUERY_LIMITED_INFORMATION,
        };
        use windows::Win32::UI::WindowsAndMessaging::{
            EnumWindows, GetWindowTextW, GetWindowThreadProcessId, IsIconic,
            IsWindowVisible, SetForegroundWindow, ShowWindow, SW_RESTORE, SW_SHOW,
        };

        let current_pid = std::process::id();

        unsafe extern "system" fn enum_proc(hwnd: HWND, lparam: LPARAM) -> BOOL {
            let target_ptr = lparam.0 as *mut (u32, isize);
            let (curr_pid, ref mut found_hwnd) = *target_ptr;

            if !IsWindowVisible(hwnd).as_bool() {
                return BOOL(1);
            }

            let mut win_pid = 0u32;
            GetWindowThreadProcessId(hwnd, Some(&mut win_pid));
            if win_pid == 0 || win_pid == curr_pid {
                return BOOL(1);
            }

            let mut title_buf = [0u16; 64];
            let title_len = GetWindowTextW(hwnd, &mut title_buf);
            if title_len <= 0 {
                return BOOL(1);
            }
            let title = OsString::from_wide(&title_buf[..title_len as usize])
                .to_string_lossy()
                .to_string();
            if is_main_window_title(&title) && is_recora_process(win_pid) {
                *found_hwnd = hwnd.0 as isize;
                return BOOL(0);
            }
            BOOL(1)
        }

        /// True if the process runs an executable with the same file name as this one.
        unsafe fn is_recora_process(pid: u32) -> bool {
            let Ok(handle) = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) else {
                return false;
            };
            let mut buf = [0u16; 1024];
            let mut len = buf.len() as u32;
            let res = QueryFullProcessImageNameW(
                handle,
                PROCESS_NAME_WIN32,
                PWSTR(buf.as_mut_ptr()),
                &mut len,
            );
            let _ = CloseHandle(handle);
            if res.is_err() {
                return false;
            }
            let other = std::path::PathBuf::from(OsString::from_wide(&buf[..len as usize]));
            let own = std::env::current_exe().unwrap_or_default();
            match (other.file_name(), own.file_name()) {
                (Some(a), Some(b)) => a.eq_ignore_ascii_case(b),
                _ => false,
            }
        }

        let mut state = (current_pid, 0isize);
        let _ = EnumWindows(
            Some(enum_proc),
            LPARAM(&mut state as *mut (u32, isize) as isize),
        );
        let existing_hwnd = state.1;

        if existing_hwnd != 0 {
            let hwnd = HWND(existing_hwnd as *mut core::ffi::c_void);
            if IsIconic(hwnd).as_bool() {
                let _ = ShowWindow(hwnd, SW_RESTORE);
            } else {
                let _ = ShowWindow(hwnd, SW_SHOW);
            }
            let _ = SetForegroundWindow(hwnd);
            std::process::exit(0);
        }

        // No visible window exists; clean up a stale headless copy holding WebView2 locks. Only
        // processes with this executable's own name: a renamed copy must not kill a running Recora.
        let own_name = std::env::current_exe()
            .ok()
            .and_then(|p| p.file_name().map(|n| n.to_string_lossy().to_string()))
            .unwrap_or_else(|| "Recora.exe".to_string());
        if let Ok(out) = std::process::Command::new("taskkill")
            .args([
                "/F",
                "/T",
                "/FI",
                &format!("IMAGENAME eq {}", own_name),
                "/FI",
                &format!("PID ne {}", current_pid),
            ])
            .creation_flags(0x08000000)
            .output()
        {
            let stdout = String::from_utf8_lossy(&out.stdout);
            if stdout.contains("SUCCESS") {
                std::thread::sleep(Duration::from_millis(150));
            }
        }
    }
}

fn setup_system_tray(app: &tauri::App) -> tauri::Result<()> {
    use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
    use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};

    let show_i = MenuItem::with_id(app, "show", "Show Recora", true, None::<&str>)?;
    let rec_i = MenuItem::with_id(
        app,
        "toggle_record",
        "Start / Stop Recording (F9)",
        true,
        None::<&str>,
    )?;
    let pause_i = MenuItem::with_id(
        app,
        "toggle_pause",
        "Pause / Resume (F10)",
        true,
        None::<&str>,
    )?;
    let folder_i = MenuItem::with_id(
        app,
        "open_folder",
        "Open Videos Folder",
        true,
        None::<&str>,
    )?;
    let sep = PredefinedMenuItem::separator(app)?;
    let quit_i = MenuItem::with_id(app, "quit", "Quit Recora", true, None::<&str>)?;

    let menu = Menu::with_items(app, &[&show_i, &rec_i, &pause_i, &folder_i, &sep, &quit_i])?;

    let mut builder = TrayIconBuilder::new()
        .menu(&menu)
        .tooltip("Recora — Screen Recorder")
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id.as_ref() {
            "show" => {
                if let Some(win) = app.get_webview_window("main") {
                    let _ = win.show();
                    let _ = win.unminimize();
                    let _ = win.set_focus();
                }
            }
            "toggle_record" => {
                let _ = app.emit("global-shortcut-triggered", "start_stop");
            }
            "toggle_pause" => {
                let _ = app.emit("global-shortcut-triggered", "pause_resume");
            }
            "open_folder" => {
                let dir = app.state::<AppState>().storage.load_settings().output_directory;
                #[cfg(windows)]
                {
                    let _ = std::process::Command::new("explorer.exe").arg(dir).spawn();
                }
                #[cfg(target_os = "macos")]
                {
                    let _ = std::process::Command::new("open").arg(dir).spawn();
                }
                #[cfg(all(not(windows), not(target_os = "macos")))]
                {
                    let _ = std::process::Command::new("xdg-open").arg(dir).spawn();
                }
            }
            "quit" => {
                let state = app.state::<AppState>();
                state.coordinator.shutdown_and_save(&state.storage);
                app.exit(0);
            }
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                let app = tray.app_handle();
                if let Some(win) = app.get_webview_window("main") {
                    let _ = win.show();
                    let _ = win.unminimize();
                    let _ = win.set_focus();
                }
            }
        });

    if let Some(icon) = app.default_window_icon() {
        builder = builder.icon(icon.clone());
    }

    let _tray = builder.build(app)?;
    Ok(())
}

fn spawn_taskbar_badge_updater(app: AppHandle) {
    std::thread::spawn(move || {
        let mut last_state = String::from("idle");
        let mut last_secs = u64::MAX;
        let mut blink_on = true;
        let mut last_blink_toggle = std::time::Instant::now();

        loop {
            std::thread::sleep(Duration::from_millis(200));

            let status = app.state::<AppState>().coordinator.get_status();
            let is_recording = status.state == "recording";
            let is_paused = status.state == "paused";
            let is_active = is_recording || is_paused;
            let whole_secs = status.elapsed_seconds.max(0.0) as u64;

            let blink_changed = if is_recording && last_blink_toggle.elapsed() >= Duration::from_millis(650) {
                blink_on = !blink_on;
                last_blink_toggle = std::time::Instant::now();
                true
            } else if !is_recording {
                let changed = !blink_on;
                blink_on = true;
                changed
            } else {
                false
            };

            if status.state == last_state && (!is_active || (whole_secs == last_secs && !blink_changed)) {
                continue;
            }

            let Some(main_win) = app.get_webview_window("main") else {
                continue;
            };

            if is_active {
                // On Windows taskbar (16x16 overlay icons), a blinking red dot is far clearer than tiny text.
                // Paused state shows a solid amber dot.
                #[cfg(windows)]
                {
                    if is_recording {
                        if blink_on {
                            let rgba = render_taskbar_dot_rgba(false);
                            let icon = tauri::image::Image::new_owned(rgba, 32, 32);
                            let _ = main_win.set_overlay_icon(Some(icon));
                        } else {
                            let _ = main_win.set_overlay_icon(None);
                        }
                    } else {
                        let rgba = render_taskbar_dot_rgba(true);
                        let icon = tauri::image::Image::new_owned(rgba, 32, 32);
                        let _ = main_win.set_overlay_icon(Some(icon));
                    }
                }
                #[cfg(not(windows))]
                let _ = (is_recording, blink_on);

                // Keep exact timer in native badge count (macOS/Linux) and window title (Windows hover / Alt+Tab)
                let _ = main_win.set_badge_count(Some(whole_secs as i64));

                let hrs = whole_secs / 3600;
                let mins = (whole_secs % 3600) / 60;
                let secs = whole_secs % 60;
                let prefix = if is_paused { "⏸" } else { "●" };
                let title = if hrs > 0 {
                    format!("{} {:02}:{:02}:{:02} — Recora", prefix, hrs, mins, secs)
                } else {
                    format!("{} {:02}:{:02} — Recora", prefix, mins, secs)
                };
                let _ = main_win.set_title(&title);
            } else {
                #[cfg(windows)]
                let _ = main_win.set_overlay_icon(None);
                let _ = main_win.set_badge_count(None);
                let _ = main_win.set_title("Recora");
            }

            last_state = status.state;
            last_secs = whole_secs;
        }
    });
}

#[cfg(windows)]
fn render_taskbar_dot_rgba(paused: bool) -> Vec<u8> {
    const SIZE: usize = 32;
    let mut rgba = vec![0u8; SIZE * SIZE * 4];

    let cx = 15.5f32;
    let cy = 15.5f32;
    let outer_r = 14.8f32;
    let border_r = 11.8f32;
    let (bg_r, bg_g, bg_b) = if paused {
        (245u8, 158u8, 11u8) // Amber when paused
    } else {
        (255u8, 30u8, 60u8) // Vivid red dot when recording
    };

    for y in 0..SIZE {
        for x in 0..SIZE {
            let dx = x as f32 - cx;
            let dy = y as f32 - cy;
            let dist = (dx * dx + dy * dy).sqrt();
            if dist <= outer_r {
                let alpha = ((outer_r - dist).clamp(0.0, 1.0) * 255.0) as u8;
                let (r, g, b) = if dist > border_r {
                    (255u8, 255u8, 255u8)
                } else {
                    (bg_r, bg_g, bg_b)
                };
                let idx = (y * SIZE + x) * 4;
                rgba[idx] = r;
                rgba[idx + 1] = g;
                rgba[idx + 2] = b;
                rgba[idx + 3] = alpha;
            }
        }
    }

    rgba
}

fn spawn_global_shortcut_listener(app: AppHandle) {
    std::thread::spawn(move || {
        let mut prev_start_stop = false;
        let mut prev_pause_resume = false;
        let mut prev_cancel = false;
        let mut prev_ptt = false;

        loop {
            std::thread::sleep(Duration::from_millis(45));

            let state = app.state::<AppState>();
            let shortcuts = state.cached_shortcuts.lock().clone();

            let start_down = is_shortcut_pressed(&shortcuts.start_stop);
            let pause_down = is_shortcut_pressed(&shortcuts.pause_resume);
            let cancel_down = is_shortcut_pressed(&shortcuts.cancel_region);

            if start_down && !prev_start_stop {
                let _ = app.emit("global-shortcut-triggered", "start_stop");
            }
            if pause_down && !prev_pause_resume {
                let _ = app.emit("global-shortcut-triggered", "pause_resume");
            }
            if cancel_down && !prev_cancel {
                if let Some(overlay) = app.get_webview_window("region-selector") {
                    let _ = overlay.close();
                    let _ = app.emit("global-shortcut-triggered", "cancel_region");
                }
            }

            if shortcuts.push_to_talk_enabled {
                let ptt_down = is_shortcut_pressed(&shortcuts.push_to_talk_key);
                if ptt_down != prev_ptt {
                    let _ = app.emit("push-to-talk-changed", ptt_down);
                    prev_ptt = ptt_down;
                }
            } else if prev_ptt {
                let _ = app.emit("push-to-talk-changed", false);
                prev_ptt = false;
            }

            prev_start_stop = start_down;
            prev_pause_resume = pause_down;
            prev_cancel = cancel_down;
        }
    });
}

fn is_shortcut_pressed(shortcut: &str) -> bool {
    #[cfg(windows)]
    unsafe {
        use windows::Win32::UI::Input::KeyboardAndMouse::{
            GetAsyncKeyState, VK_CONTROL, VK_ESCAPE, VK_F10, VK_F11, VK_F12, VK_F6, VK_F7, VK_F8,
            VK_F9, VK_MENU, VK_SHIFT,
        };

        let parts: Vec<&str> = shortcut.split('+').map(|s| s.trim()).collect();
        if parts.is_empty() {
            return false;
        }

        for part in parts {
            let vk: i32 = match part.to_uppercase().as_str() {
                "CTRL" | "CONTROL" => VK_CONTROL.0 as i32,
                "SHIFT" => VK_SHIFT.0 as i32,
                "ALT" => VK_MENU.0 as i32,
                "F6" => VK_F6.0 as i32,
                "F7" => VK_F7.0 as i32,
                "F8" => VK_F8.0 as i32,
                "F9" => VK_F9.0 as i32,
                "F10" => VK_F10.0 as i32,
                "F11" => VK_F11.0 as i32,
                "F12" => VK_F12.0 as i32,
                "ESC" | "ESCAPE" => VK_ESCAPE.0 as i32,
                s if s.len() == 1 => {
                    let ch = s.chars().next().unwrap();
                    if ch.is_ascii_alphanumeric() {
                        ch.to_ascii_uppercase() as i32
                    } else {
                        return false;
                    }
                }
                _ => return false,
            };

            let state = GetAsyncKeyState(vk);
            if (state as u16 & 0x8000) == 0 {
                return false;
            }
        }
        return true;
    }
    #[cfg(not(windows))]
    false
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn main_window_is_recognized_while_recording() {
        assert!(is_main_window_title("Recora"));
        assert!(is_main_window_title("● 00:12 — Recora"));
        assert!(is_main_window_title("⏸ 01:02:03 — Recora"));
        assert!(!is_main_window_title("Recora Controls"));
        assert!(!is_main_window_title("Recora - Google Chrome"));
    }

    use crate::capture::{enumerate_monitors, enumerate_windows, RegionRect};
    use crate::encoding::{get_encoder_capabilities, run_export_job, validate_video_file, ExportRequest};
    use crate::recording::{RecordingCoordinator, StartRecordingConfig};
    use crate::storage::{AudioMode, QualityPreset, RecordingMode, StorageManager, VideoCodec};
    use std::sync::{atomic::AtomicBool, Arc};
    use std::time::Duration;

    #[test]
    fn test_windows_hardware_and_ffmpeg_discovery() {
        let monitors = enumerate_monitors();
        assert!(!monitors.is_empty(), "Must detect at least one physical display monitor");
        println!("Detected monitors: {:?}", monitors);

        let windows = enumerate_windows();
        println!("Detected {} capturable windows", windows.len());

        let audio_devs = audio::enumerate_audio_devices();
        println!("Detected {} WASAPI audio endpoints", audio_devs.len());

        let caps = get_encoder_capabilities(true);
        assert!(caps.ffmpeg_available, "FFmpeg must be discovered on system");
        assert!(
            !caps.available_h264_encoders.is_empty(),
            "At least one H.264 encoder must be verified working"
        );
        println!("Verified encoder capabilities: {:?}", caps);
    }

    #[test]
    fn test_full_display_and_region_recording_and_export_pipeline() {
        // A private library file, so running the tests never touches the user's own recordings list.
        let data_dir = std::env::temp_dir().join(format!("recora_pipeline_{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&data_dir).unwrap();
        let storage = StorageManager::with_base_dir(&data_dir);
        let coordinator = RecordingCoordinator::new();
        let out_dir = storage::temp_work_dir().join("integration_tests");
        let _ = std::fs::create_dir_all(&out_dir);

        // 1. Test Full Display Recording with Pause & Resume
        let config_display = StartRecordingConfig {
            mode: RecordingMode::Display,
            monitor_handle: None,
            window_hwnd: None,
            window_title: None,
            region: None,
            fps: 30,
            resolution: "720p".to_string(),
            codec: VideoCodec::H264,
            quality_preset: QualityPreset::High,
            prefer_hardware: true,
            audio_mode: AudioMode::SystemAndMic,
            separate_audio_tracks: true,
            mic_noise_suppression: false,
            normalize_audio: false,
            filename_pattern: None,
            mic_device_id: None,
            system_device_id: None,
            mic_volume: 1.0,
            system_volume: 1.0,
            audio_bitrate_kbps: 192,
            capture_cursor: true,
            output_directory: out_dir.to_string_lossy().to_string(),
        };

        let status = coordinator
            .start_recording(config_display)
            .expect("Full display recording should start");
        assert_eq!(status.state, "recording");

        std::thread::sleep(Duration::from_millis(900));
        let paused = coordinator.pause_recording().expect("Should pause");
        assert_eq!(paused.state, "paused");
        std::thread::sleep(Duration::from_millis(400));
        let resumed = coordinator.resume_recording().expect("Should resume");
        assert_eq!(resumed.state, "recording");
        std::thread::sleep(Duration::from_millis(900));

        let item_display = coordinator
            .stop_recording(&storage)
            .expect("Display recording should finalize cleanly");

        let size_display = validate_video_file(std::path::Path::new(&item_display.file_path))
            .expect("Display recording file must be valid MP4");
        assert!(size_display > 1024, "Recorded file must be non-trivial");
        println!(
            "Full display recording verified: {} ({} bytes, {}x{} @ {}fps, encoder={})",
            item_display.file_path,
            size_display,
            item_display.width,
            item_display.height,
            item_display.fps,
            item_display.encoder_used
        );

        // 2. Test Application Window Capture (spawning a real Win32 window and capturing it)
        let (hwnd_tx, hwnd_rx) = crossbeam_channel::bounded::<isize>(1);
        let close_win_flag = Arc::new(AtomicBool::new(false));
        let close_win_c = close_win_flag.clone();
        let win_thread = std::thread::spawn(move || unsafe {
            use windows::core::w;
            use windows::Win32::Foundation::HWND;
            use windows::Win32::UI::WindowsAndMessaging::{
                CreateWindowExW, DestroyWindow, DispatchMessageW, PeekMessageW, ShowWindow,
                TranslateMessage, MSG, PM_REMOVE, SW_SHOW, WINDOW_EX_STYLE, WS_OVERLAPPEDWINDOW,
                WS_VISIBLE,
            };

            let hwnd: HWND = CreateWindowExW(
                WINDOW_EX_STYLE(0),
                w!("STATIC"),
                w!("Recora Integration Target Window"),
                WS_OVERLAPPEDWINDOW | WS_VISIBLE,
                80,
                80,
                640,
                400,
                None,
                None,
                None,
                None,
            )
            .expect("Failed to create test Win32 window");
            let _ = ShowWindow(hwnd, SW_SHOW);
            let _ = hwnd_tx.send(hwnd.0 as isize);

            let mut msg = MSG::default();
            while !close_win_c.load(std::sync::atomic::Ordering::Relaxed) {
                while PeekMessageW(&mut msg, hwnd, 0, 0, PM_REMOVE).as_bool() {
                    let _ = TranslateMessage(&msg);
                    DispatchMessageW(&msg);
                }
                std::thread::sleep(Duration::from_millis(15));
            }
            let _ = DestroyWindow(hwnd);
        });

        let test_hwnd = hwnd_rx
            .recv_timeout(Duration::from_secs(3))
            .expect("Test window should be created");
        std::thread::sleep(Duration::from_millis(150));

        let enumerated = enumerate_windows();
        assert!(
            enumerated.iter().any(|w| w.hwnd == test_hwnd),
            "enumerate_windows() must discover the active application window"
        );

        let config_window = StartRecordingConfig {
            mode: RecordingMode::Window,
            monitor_handle: None,
            window_hwnd: Some(test_hwnd),
            window_title: Some("Recora Integration Target Window".to_string()),
            region: None,
            fps: 30,
            resolution: "source".to_string(),
            codec: VideoCodec::H264,
            quality_preset: QualityPreset::High,
            prefer_hardware: true,
            audio_mode: AudioMode::None,
            separate_audio_tracks: false,
            mic_noise_suppression: false,
            normalize_audio: false,
            filename_pattern: None,
            mic_device_id: None,
            system_device_id: None,
            mic_volume: 1.0,
            system_volume: 1.0,
            audio_bitrate_kbps: 192,
            capture_cursor: false,
            output_directory: out_dir.to_string_lossy().to_string(),
        };

        coordinator
            .start_recording(config_window)
            .expect("Window recording should start");
        std::thread::sleep(Duration::from_millis(1000));
        let item_window = coordinator
            .stop_recording(&storage)
            .expect("Window recording should finalize cleanly");

        close_win_flag.store(true, std::sync::atomic::Ordering::SeqCst);
        let _ = win_thread.join();

        let size_window = validate_video_file(std::path::Path::new(&item_window.file_path))
            .expect("Window recording must be valid MP4");
        println!(
            "Application window recording verified: {} ({} bytes, {}x{})",
            item_window.file_path, size_window, item_window.width, item_window.height
        );
        let _ = storage.delete_recording(&item_window.id);

        // 3. Test Custom Region Recording (verifying exact cropped resolution)
        let config_region = StartRecordingConfig {
            mode: RecordingMode::Region,
            monitor_handle: None,
            window_hwnd: None,
            window_title: None,
            region: Some(RegionRect {
                x: 60,
                y: 60,
                width: 640,
                height: 360,
                monitor_id: None,
            }),
            fps: 30,
            resolution: "source".to_string(),
            codec: VideoCodec::H264,
            quality_preset: QualityPreset::High,
            prefer_hardware: false,
            audio_mode: AudioMode::None,
            separate_audio_tracks: false,
            mic_noise_suppression: false,
            normalize_audio: false,
            filename_pattern: None,
            mic_device_id: None,
            system_device_id: None,
            mic_volume: 1.0,
            system_volume: 1.0,
            audio_bitrate_kbps: 192,
            capture_cursor: false,
            output_directory: out_dir.to_string_lossy().to_string(),
        };

        coordinator
            .start_recording(config_region)
            .expect("Region recording should start");
        std::thread::sleep(Duration::from_millis(1100));
        let item_region = coordinator
            .stop_recording(&storage)
            .expect("Region recording should finalize");
        assert_eq!(item_region.width, 640);
        assert_eq!(item_region.height, 360);
        let size_region = validate_video_file(std::path::Path::new(&item_region.file_path))
            .expect("Region recording must be valid MP4");
        println!(
            "Custom region recording verified: {} ({} bytes, exact {}x{})",
            item_region.file_path, size_region, item_region.width, item_region.height
        );

        // 3. Test Compressed Export & Original Preservation
        let cancel_flag = Arc::new(AtomicBool::new(false));
        let export_req = ExportRequest {
            source_recording_id: item_display.id.clone(),
            source_path: item_display.file_path.clone(),
            export_mode: "compressed".to_string(),
            preset: Some("smaller".to_string()),
            container: "mp4".to_string(),
            video_codec: "h264".to_string(),
            prefer_hardware: false,
            resolution: "480p".to_string(),
            fps: 15,
            video_bitrate_kbps: Some(400),
            crf: Some(30),
            audio_codec: "aac".to_string(),
            audio_bitrate_kbps: 96,
            custom_output_path: None,
            duration_seconds: item_display.duration_seconds,
        };

        let (exported_path, exported_size) =
            run_export_job(export_req, cancel_flag, |_| {}).expect("Export job must succeed");
        assert!(
            exported_path.exists(),
            "Compressed export file must exist on disk"
        );
        assert!(
            std::path::Path::new(&item_display.file_path).exists(),
            "Original recording must remain untouched after compressed export"
        );
        println!(
            "Export verified: original={} bytes, compressed={} bytes at {:?}",
            size_display, exported_size, exported_path
        );

        // Clean up test artifacts from library
        let _ = storage.delete_recording(&item_display.id);
        let _ = storage.delete_recording(&item_region.id);
        let _ = std::fs::remove_file(&exported_path);
        let _ = std::fs::remove_dir_all(&data_dir);
    }
}
