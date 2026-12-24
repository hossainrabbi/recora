use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use std::collections::VecDeque;
use std::fs::File;
use std::io::{BufWriter, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::sync::{
    atomic::{AtomicBool, AtomicU32, Ordering},
    Arc,
};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};
#[cfg(windows)]
use windows::{
    core::{Interface, GUID, HRESULT, IUnknown, IUnknown_Vtbl, PCWSTR, PROPVARIANT},
    Win32::{
        Devices::FunctionDiscovery::PKEY_Device_FriendlyName,
        Media::Audio::{
            eCapture, eCommunications, eConsole, eMultimedia, eRender,
            ActivateAudioInterfaceAsync, IActivateAudioInterfaceAsyncOperation,
            IActivateAudioInterfaceCompletionHandler,
            IActivateAudioInterfaceCompletionHandler_Vtbl, IAudioCaptureClient, IAudioClient,
            IAudioRenderClient, IMMDevice, IMMDeviceCollection, IMMDeviceEnumerator,
            MMDeviceEnumerator, AUDCLNT_BUFFERFLAGS_SILENT, AUDCLNT_SHAREMODE_SHARED,
            AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM, AUDCLNT_STREAMFLAGS_LOOPBACK,
            AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY, AUDIOCLIENT_ACTIVATION_PARAMS,
            AUDIOCLIENT_ACTIVATION_PARAMS_0, AUDIOCLIENT_ACTIVATION_TYPE_PROCESS_LOOPBACK,
            AUDIOCLIENT_PROCESS_LOOPBACK_PARAMS, DEVICE_STATE_ACTIVE,
            PROCESS_LOOPBACK_MODE_INCLUDE_TARGET_PROCESS_TREE,
            VIRTUAL_AUDIO_DEVICE_PROCESS_LOOPBACK, WAVEFORMATEX,
        },
        System::Com::{
            CoCreateInstance, CoInitializeEx, CoTaskMemFree, CoUninitialize,
            StructuredStorage::PropVariantToStringAlloc, CLSCTX_ALL, COINIT_MULTITHREADED,
            STGM_READ,
        },
        UI::Shell::PropertiesSystem::IPropertyStore,
    },
};

const TARGET_SAMPLE_RATE: u32 = 48_000;
const TARGET_CHANNELS: u16 = 2;
#[cfg(windows)]
const WAVE_FORMAT_IEEE_FLOAT_TAG: u16 = 0x0003;
const WAVE_FORMAT_PCM_TAG: u16 = 0x0001;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AudioDeviceInfo {
    pub id: String,
    pub name: String,
    pub kind: String, // "system" (render loopback) or "microphone" (capture)
    pub is_default: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AudioLevels {
    pub mic_level: f32,
    pub system_level: f32,
    pub mic_active: bool,
    pub system_active: bool,
    pub warning: Option<String>,
}

fn is_headset_or_external_name(name: &str) -> bool {
    let lower = name.to_lowercase();
    lower.contains("headset")
        || lower.contains("headphone")
        || lower.contains("earphone")
        || lower.contains("earbud")
        || lower.contains("airpod")
        || lower.contains("buds")
        || lower.contains("hoco")
        || lower.contains("bluetooth")
        || lower.contains("usb")
        || lower.contains("wireless")
}

#[cfg(windows)]
pub fn enumerate_audio_devices() -> Vec<AudioDeviceInfo> {
    let mut devices = Vec::new();
    unsafe {
        let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
        let Ok(enumerator): Result<IMMDeviceEnumerator, _> =
            CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL)
        else {
            return devices;
        };

        // For System Audio (Render), prefer eConsole / eMultimedia, or eCommunications if headset
        let default_render_id = enumerator
            .GetDefaultAudioEndpoint(eRender, eConsole)
            .ok()
            .and_then(|d| get_device_id(&d))
            .or_else(|| {
                enumerator
                    .GetDefaultAudioEndpoint(eRender, eMultimedia)
                    .ok()
                    .and_then(|d| get_device_id(&d))
            });

        if let Ok(collection) = enumerator.EnumAudioEndpoints(eRender, DEVICE_STATE_ACTIVE) {
            let mut sys_list = Vec::new();
            collect_endpoints(
                &collection,
                "system",
                default_render_id.as_deref(),
                &mut sys_list,
            );
            // Sort default & headset/headphone devices first
            sys_list.sort_by(|a, b| {
                b.is_default
                    .cmp(&a.is_default)
                    .then_with(|| {
                        is_headset_or_external_name(&b.name)
                            .cmp(&is_headset_or_external_name(&a.name))
                    })
            });
            devices.extend(sys_list);
        }

        // For Microphone (Capture), check eCommunications FIRST (Windows assigns Bluetooth/USB
        // headsets like HOCO EQ34 Plus ANC to eCommunications while leaving laptop array as eConsole!)
        let comm_capture_id = enumerator
            .GetDefaultAudioEndpoint(eCapture, eCommunications)
            .ok()
            .and_then(|d| get_device_id(&d));
        let console_capture_id = enumerator
            .GetDefaultAudioEndpoint(eCapture, eConsole)
            .ok()
            .and_then(|d| get_device_id(&d));

        let preferred_default_mic_id = comm_capture_id.or(console_capture_id);

        if let Ok(collection) = enumerator.EnumAudioEndpoints(eCapture, DEVICE_STATE_ACTIVE) {
            let mut mic_list = Vec::new();
            collect_endpoints(
                &collection,
                "microphone",
                preferred_default_mic_id.as_deref(),
                &mut mic_list,
            );
            // If a headset/external mic is connected, ensure it is marked default and sorted first
            if !mic_list.iter().any(|d| d.is_default && is_headset_or_external_name(&d.name)) {
                if let Some(pos) = mic_list
                    .iter()
                    .position(|d| is_headset_or_external_name(&d.name))
                {
                    for (idx, item) in mic_list.iter_mut().enumerate() {
                        item.is_default = idx == pos;
                    }
                }
            }
            mic_list.sort_by(|a, b| {
                b.is_default
                    .cmp(&a.is_default)
                    .then_with(|| {
                        is_headset_or_external_name(&b.name)
                            .cmp(&is_headset_or_external_name(&a.name))
                    })
            });
            devices.extend(mic_list);
        }
    }
    devices
}

#[cfg(windows)]
unsafe fn collect_endpoints(
    collection: &IMMDeviceCollection,
    kind: &str,
    default_id: Option<&str>,
    out: &mut Vec<AudioDeviceInfo>,
) {
    let count = collection.GetCount().unwrap_or(0);
    for i in 0..count {
        if let Ok(device) = collection.Item(i) {
            let Some(id) = get_device_id(&device) else {
                continue;
            };
            let name = get_device_friendly_name(&device).unwrap_or_else(|| {
                if kind == "system" {
                    format!("System Audio Output {}", i + 1)
                } else {
                    format!("Microphone Input {}", i + 1)
                }
            });
            let is_default = default_id.map(|d| d == id).unwrap_or(i == 0);
            out.push(AudioDeviceInfo {
                id,
                name,
                kind: kind.to_string(),
                is_default,
            });
        }
    }
}

#[cfg(windows)]
unsafe fn get_device_id(device: &IMMDevice) -> Option<String> {
    let raw = device.GetId().ok()?;
    let s = raw.to_string().ok();
    CoTaskMemFree(Some(raw.0 as *const _));
    s
}

#[cfg(windows)]
unsafe fn get_device_friendly_name(device: &IMMDevice) -> Option<String> {
    let store: IPropertyStore = device.OpenPropertyStore(STGM_READ).ok()?;
    let prop = store.GetValue(&PKEY_Device_FriendlyName).ok()?;
    let raw_pwstr = PropVariantToStringAlloc(&prop).ok()?;
    let name = raw_pwstr.to_string().ok();
    CoTaskMemFree(Some(raw_pwstr.0 as *const _));
    name
}

/// Resolves the best single endpoint (used when a specific device ID is requested, or as primary fallback).
#[cfg(windows)]
unsafe fn resolve_primary_device(
    enumerator: &IMMDeviceEnumerator,
    is_loopback: bool,
    preferred_id: Option<&str>,
) -> Result<IMMDevice, String> {
    if let Some(id_str) = preferred_id {
        let trimmed = id_str.trim();
        if !trimmed.is_empty() && trimmed != "default" {
            let wide: Vec<u16> = trimmed.encode_utf16().chain(std::iter::once(0)).collect();
            if let Ok(dev) = enumerator.GetDevice(PCWSTR(wide.as_ptr())) {
                if let Ok(state) = dev.GetState() {
                    if state == DEVICE_STATE_ACTIVE {
                        return Ok(dev);
                    }
                }
            }
        }
    }

    if is_loopback {
        // For system audio: check eConsole, then eMultimedia, then eCommunications
        if let Ok(dev) = enumerator.GetDefaultAudioEndpoint(eRender, eConsole) {
            return Ok(dev);
        }
        if let Ok(dev) = enumerator.GetDefaultAudioEndpoint(eRender, eMultimedia) {
            return Ok(dev);
        }
        enumerator
            .GetDefaultAudioEndpoint(eRender, eCommunications)
            .map_err(|e| {
                format!(
                    "No active speaker or headphone output device found for system audio: {}",
                    e
                )
            })
    } else {
        // For microphone: prefer connected headset/external mic or eCommunications first!
        if let Ok(collection) = enumerator.EnumAudioEndpoints(eCapture, DEVICE_STATE_ACTIVE) {
            let count = collection.GetCount().unwrap_or(0);
            for i in 0..count {
                if let Ok(dev) = collection.Item(i) {
                    if let Some(name) = get_device_friendly_name(&dev) {
                        if is_headset_or_external_name(&name) {
                            return Ok(dev);
                        }
                    }
                }
            }
        }
        if let Ok(dev) = enumerator.GetDefaultAudioEndpoint(eCapture, eCommunications) {
            return Ok(dev);
        }
        if let Ok(dev) = enumerator.GetDefaultAudioEndpoint(eCapture, eConsole) {
            return Ok(dev);
        }
        enumerator
            .GetDefaultAudioEndpoint(eCapture, eMultimedia)
            .map_err(|e| format!("No active microphone input device found: {}", e))
    }
}

/// Resolves all target endpoints to capture from:
/// - If `preferred_id` is a specific device ID, returns that device (plus fallback if unavailable).
/// - If `preferred_id` is `None` / `"default"` / `""`, returns ALL active endpoints for that flow
///   (e.g. both Bluetooth Headphones AND Speakers for loopback, or both Bluetooth Headset Mic AND
///   Laptop Mic Array for microphone) so audio is captured regardless of which endpoint is active!
#[cfg(windows)]
unsafe fn resolve_target_device_ids(
    enumerator: &IMMDeviceEnumerator,
    is_loopback: bool,
    preferred_id: Option<&str>,
) -> Vec<String> {
    if let Some(id_str) = preferred_id {
        let trimmed = id_str.trim();
        if !trimmed.is_empty() && trimmed != "default" {
            let wide: Vec<u16> = trimmed.encode_utf16().chain(std::iter::once(0)).collect();
            if let Ok(dev) = enumerator.GetDevice(PCWSTR(wide.as_ptr())) {
                if let Ok(state) = dev.GetState() {
                    if state == DEVICE_STATE_ACTIVE {
                        if let Some(id) = get_device_id(&dev) {
                            return vec![id];
                        }
                    }
                }
            }
        }
    }

    let mut ids = Vec::new();
    let flow = if is_loopback { eRender } else { eCapture };

    // Put primary device first
    if let Ok(primary) = resolve_primary_device(enumerator, is_loopback, None) {
        if let Some(id) = get_device_id(&primary) {
            ids.push(id);
        }
    }

    // Add any other active endpoints so Default mode never misses audio from another active output/mic
    if let Ok(collection) = enumerator.EnumAudioEndpoints(flow, DEVICE_STATE_ACTIVE) {
        let count = collection.GetCount().unwrap_or(0);
        for i in 0..count {
            if let Ok(dev) = collection.Item(i) {
                if let Some(id) = get_device_id(&dev) {
                    if !ids.contains(&id) && ids.len() < 4 {
                        ids.push(id);
                    }
                }
            }
        }
    }

    ids
}

/// Initializes an `IAudioClient` in shared mode at 48,000 Hz 32-bit IEEE Float,
/// preserving the endpoint's native channel count (1 for mono Bluetooth/USB mics, 2+ for stereo)
/// so `AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM` succeeds on all devices.
#[cfg(windows)]
unsafe fn initialize_audio_client_float48k(
    client: &IAudioClient,
    is_loopback: bool,
    buffer_duration_100ns: i64,
) -> Result<u16, String> {
    let mut dev_channels: u16 = 2;
    if let Ok(mix_ptr) = client.GetMixFormat() {
        if !mix_ptr.is_null() {
            dev_channels = (*mix_ptr).nChannels.clamp(1, 8);
            CoTaskMemFree(Some(mix_ptr as *const _));
        }
    }

    let mut flags = AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM | AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY;
    if is_loopback {
        flags |= AUDCLNT_STREAMFLAGS_LOOPBACK;
    }

    for &ch in &[dev_channels, 2u16, 1u16] {
        let desired_fmt = WAVEFORMATEX {
            wFormatTag: WAVE_FORMAT_IEEE_FLOAT_TAG,
            nChannels: ch,
            nSamplesPerSec: TARGET_SAMPLE_RATE,
            nAvgBytesPerSec: TARGET_SAMPLE_RATE * (ch as u32) * 4,
            nBlockAlign: ch * 4,
            wBitsPerSample: 32,
            cbSize: 0,
        };

        if client
            .Initialize(
                AUDCLNT_SHAREMODE_SHARED,
                flags,
                buffer_duration_100ns,
                0,
                &desired_fmt,
                None,
            )
            .is_ok()
        {
            return Ok(ch);
        }
    }

    Err("WASAPI endpoint rejected 48kHz float stream initialization.".to_string())
}

#[cfg(not(windows))]
pub fn enumerate_audio_devices() -> Vec<AudioDeviceInfo> {
    Vec::new()
}

#[cfg(not(windows))]
pub fn probe_audio_levels(
    _mic_device_id: Option<&str>,
    _sys_device_id: Option<&str>,
    _mic_vol: f32,
    _sys_vol: f32,
) -> AudioLevels {
    AudioLevels {
        mic_level: 0.0,
        system_level: 0.0,
        mic_active: false,
        system_active: false,
        warning: None,
    }
}

#[cfg(windows)]
pub fn probe_audio_levels(
    mic_device_id: Option<&str>,
    sys_device_id: Option<&str>,
    mic_vol: f32,
    sys_vol: f32,
) -> AudioLevels {
    let mut mic_level = 0.0f32;
    let mut system_level = 0.0f32;
    let mut mic_active = false;
    let mut system_active = false;
    let mut warnings = Vec::new();

    unsafe {
        let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
        if let Ok(enumerator) =
            CoCreateInstance::<_, IMMDeviceEnumerator>(&MMDeviceEnumerator, None, CLSCTX_ALL)
        {
            let mic_ids = resolve_target_device_ids(&enumerator, false, mic_device_id);
            for id in mic_ids {
                let wide: Vec<u16> = id.encode_utf16().chain(std::iter::once(0)).collect();
                if let Ok(mic_dev) = enumerator.GetDevice(PCWSTR(wide.as_ptr())) {
                    match sample_endpoint_peak(&mic_dev, false) {
                        Ok(peak) => {
                            mic_active = true;
                            let boosted = (peak * 2.2 * mic_vol).clamp(0.0, 1.0);
                            if boosted > mic_level {
                                mic_level = boosted;
                            }
                        }
                        Err(e) => warnings.push(format!("Mic: {}", e)),
                    }
                }
            }

            let sys_ids = resolve_target_device_ids(&enumerator, true, sys_device_id);
            for id in sys_ids {
                let wide: Vec<u16> = id.encode_utf16().chain(std::iter::once(0)).collect();
                if let Ok(sys_dev) = enumerator.GetDevice(PCWSTR(wide.as_ptr())) {
                    match sample_endpoint_peak(&sys_dev, true) {
                        Ok(peak) => {
                            system_active = true;
                            let scaled = (peak * sys_vol).clamp(0.0, 1.0);
                            if scaled > system_level {
                                system_level = scaled;
                            }
                        }
                        Err(e) => warnings.push(format!("System audio: {}", e)),
                    }
                }
            }
        }
    }

    AudioLevels {
        mic_level,
        system_level,
        mic_active,
        system_active,
        warning: if warnings.is_empty() {
            None
        } else {
            Some(warnings.join(" | "))
        },
    }
}

#[cfg(windows)]
unsafe fn sample_endpoint_peak(device: &IMMDevice, is_loopback: bool) -> Result<f32, String> {
    let client: IAudioClient = device
        .Activate(CLSCTX_ALL, None)
        .map_err(|e| format!("Audio client activation failed: {}", e))?;

    let channels = initialize_audio_client_float48k(&client, is_loopback, 500_000)?;

    let capture_client: IAudioCaptureClient = client
        .GetService()
        .map_err(|e| format!("Audio capture service failed: {}", e))?;

    client
        .Start()
        .map_err(|e| format!("Audio start failed: {}", e))?;
    thread::sleep(Duration::from_millis(45));

    let mut max_peak = 0.0f32;
    while let Ok(packet_len) = capture_client.GetNextPacketSize() {
        if packet_len == 0 {
            break;
        }
        let mut data_ptr = std::ptr::null_mut();
        let mut num_frames = 0u32;
        let mut dw_flags = 0u32;
        if capture_client
            .GetBuffer(&mut data_ptr, &mut num_frames, &mut dw_flags, None, None)
            .is_ok()
        {
            if (dw_flags & (AUDCLNT_BUFFERFLAGS_SILENT.0 as u32)) == 0 && !data_ptr.is_null() {
                let sample_count = (num_frames as usize) * (channels as usize);
                let samples = std::slice::from_raw_parts(data_ptr as *const f32, sample_count);
                for &s in samples {
                    let a = s.abs();
                    if a > max_peak {
                        max_peak = a;
                    }
                }
            }
            let _ = capture_client.ReleaseBuffer(num_frames);
        } else {
            break;
        }
    }

    let _ = client.Stop();
    Ok(max_peak.clamp(0.0, 1.0))
}

pub struct PauseAwareClock {
    start_instant: Instant,
    state: Mutex<ClockState>,
}

struct ClockState {
    is_paused: bool,
    paused_at: Option<Instant>,
    total_paused: Duration,
}

impl PauseAwareClock {
    pub fn new() -> Self {
        Self {
            start_instant: Instant::now(),
            state: Mutex::new(ClockState {
                is_paused: false,
                paused_at: None,
                total_paused: Duration::ZERO,
            }),
        }
    }

    pub fn pause(&self) {
        let mut st = self.state.lock();
        if !st.is_paused {
            st.is_paused = true;
            st.paused_at = Some(Instant::now());
        }
    }

    pub fn resume(&self) {
        let mut st = self.state.lock();
        if st.is_paused {
            if let Some(p) = st.paused_at.take() {
                st.total_paused += p.elapsed();
            }
            st.is_paused = false;
        }
    }

    pub fn is_paused(&self) -> bool {
        self.state.lock().is_paused
    }

    pub fn elapsed_active(&self) -> Duration {
        let st = self.state.lock();
        let total = self.start_instant.elapsed();
        let paused = if let Some(p) = st.paused_at {
            st.total_paused + p.elapsed()
        } else {
            st.total_paused
        };
        total.saturating_sub(paused)
    }
}

#[derive(Debug, Clone)]
pub struct AudioTrackOutput {
    pub path: PathBuf,
    pub title: String,
}

pub struct AudioSessionHandle {
    stop_flag: Arc<AtomicBool>,
    mic_vol_bits: Arc<AtomicU32>,
    sys_vol_bits: Arc<AtomicU32>,
    mic_peak_bits: Arc<AtomicU32>,
    sys_peak_bits: Arc<AtomicU32>,
    pub has_system_audio: bool,
    pub has_mic_audio: bool,
    pub separate_tracks: bool,
    pub warning: Arc<Mutex<Option<String>>>,
    mixer_join: Option<JoinHandle<Result<Vec<AudioTrackOutput>, String>>>,
    capture_threads: Vec<JoinHandle<()>>,
}

impl AudioSessionHandle {
    #[allow(clippy::too_many_arguments)]
    pub fn start(
        wav_path: PathBuf,
        sys_wav_path: Option<PathBuf>,
        mic_wav_path: Option<PathBuf>,
        separate_tracks: bool,
        clock: Arc<PauseAwareClock>,
        capture_system: bool,
        capture_mic: bool,
        preferred_sys_id: Option<String>,
        preferred_mic_id: Option<String>,
        target_process_id: Option<u32>,
        initial_sys_vol: f32,
        initial_mic_vol: f32,
    ) -> Result<Self, String> {
        let stop_flag = Arc::new(AtomicBool::new(false));
        let mic_vol_bits = Arc::new(AtomicU32::new(initial_mic_vol.to_bits()));
        let sys_vol_bits = Arc::new(AtomicU32::new(initial_sys_vol.to_bits()));
        let mic_peak_bits = Arc::new(AtomicU32::new(0.0f32.to_bits()));
        let sys_peak_bits = Arc::new(AtomicU32::new(0.0f32.to_bits()));
        let warning: Arc<Mutex<Option<String>>> = Arc::new(Mutex::new(None));

        let mut sys_queues: Vec<Arc<Mutex<VecDeque<f32>>>> = Vec::new();
        let mut mic_queues: Vec<Arc<Mutex<VecDeque<f32>>>> = Vec::new();
        let active_sys_ids: Arc<Mutex<Vec<String>>> = Arc::new(Mutex::new(Vec::new()));
        let active_mic_ids: Arc<Mutex<Vec<String>>> = Arc::new(Mutex::new(Vec::new()));

        let mut capture_threads = Vec::new();
        let mut confirmed_system = false;
        let mut confirmed_mic = false;

        #[cfg(windows)]
        let (target_sys_ids, target_mic_ids) = unsafe {
            let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
            if let Ok(enumerator) =
                CoCreateInstance::<_, IMMDeviceEnumerator>(&MMDeviceEnumerator, None, CLSCTX_ALL)
            {
                let s_ids = if capture_system {
                    resolve_target_device_ids(&enumerator, true, preferred_sys_id.as_deref())
                } else {
                    Vec::new()
                };
                let m_ids = if capture_mic {
                    resolve_target_device_ids(&enumerator, false, preferred_mic_id.as_deref())
                } else {
                    Vec::new()
                };
                (s_ids, m_ids)
            } else {
                (Vec::new(), Vec::new())
            }
        };
        #[cfg(not(windows))]
        let (target_sys_ids, target_mic_ids): (Vec<String>, Vec<String>) = {
            let _ = (&preferred_sys_id, &preferred_mic_id);
            (Vec::new(), Vec::new())
        };

        if capture_system {
            // When recording a specific application window on Windows 10 (20348+) / 11,
            // use Process Loopback Capture to isolate ONLY that window's process tree audio!
            #[cfg(windows)]
            if let Some(target_pid) = target_process_id {
                let q = Arc::new(Mutex::new(VecDeque::with_capacity(
                    TARGET_SAMPLE_RATE as usize * 4,
                )));
                let (init_tx, init_rx) = crossbeam_channel::bounded::<Result<(), String>>(1);
                let stop_c = stop_flag.clone();
                let clock_c = clock.clone();
                let q_c = q.clone();
                let peak_c = sys_peak_bits.clone();
                let warn_c = warning.clone();

                let handle = thread::spawn(move || {
                    run_process_loopback_capture_worker(
                        target_pid,
                        init_tx,
                        stop_c,
                        clock_c,
                        q_c,
                        peak_c,
                        warn_c,
                    );
                });

                if let Ok(Ok(())) = init_rx.recv_timeout(Duration::from_millis(2500)) {
                    confirmed_system = true;
                    sys_queues.push(q);
                    capture_threads.push(handle);
                } else {
                    let _ = handle.join();
                }
            }
            #[cfg(not(windows))]
            let _ = target_process_id;

            // Fall back to standard system loopback capture when not in window mode
            // or if per-process loopback is unavailable on older Windows builds.
            if !confirmed_system {
                for dev_id in target_sys_ids {
                    let q = Arc::new(Mutex::new(VecDeque::with_capacity(
                        TARGET_SAMPLE_RATE as usize * 4,
                    )));
                    let (init_tx, init_rx) = crossbeam_channel::bounded::<Result<(), String>>(1);
                    let stop_c = stop_flag.clone();
                    let clock_c = clock.clone();
                    let q_c = q.clone();
                    let peak_c = sys_peak_bits.clone();
                    let warn_c = warning.clone();
                    let active_ids_c = active_sys_ids.clone();

                    let handle = thread::spawn(move || {
                        run_wasapi_capture_worker(
                            true,
                            Some(dev_id),
                            init_tx,
                            stop_c,
                            clock_c,
                            q_c,
                            peak_c,
                            warn_c,
                            active_ids_c,
                        );
                    });

                    if let Ok(Ok(())) = init_rx.recv_timeout(Duration::from_millis(1500)) {
                        confirmed_system = true;
                        sys_queues.push(q);
                        capture_threads.push(handle);
                    }
                }
            }
            if !confirmed_system {
                *warning.lock() =
                    Some("No active system audio output device could be initialized.".to_string());
            }
        }

        if capture_mic {
            for dev_id in target_mic_ids {
                let q = Arc::new(Mutex::new(VecDeque::with_capacity(
                    TARGET_SAMPLE_RATE as usize * 4,
                )));
                let (init_tx, init_rx) = crossbeam_channel::bounded::<Result<(), String>>(1);
                let stop_c = stop_flag.clone();
                let clock_c = clock.clone();
                let q_c = q.clone();
                let peak_c = mic_peak_bits.clone();
                let warn_c = warning.clone();
                let active_ids_c = active_mic_ids.clone();

                let handle = thread::spawn(move || {
                    run_wasapi_capture_worker(
                        false,
                        Some(dev_id),
                        init_tx,
                        stop_c,
                        clock_c,
                        q_c,
                        peak_c,
                        warn_c,
                        active_ids_c,
                    );
                });

                if let Ok(Ok(())) = init_rx.recv_timeout(Duration::from_millis(1500)) {
                    confirmed_mic = true;
                    mic_queues.push(q);
                    capture_threads.push(handle);
                }
            }
            if !confirmed_mic {
                let mut w = warning.lock();
                let msg = "No active microphone input device could be initialized.".to_string();
                *w = Some(match w.take() {
                    Some(prev) => format!("{} | {}", prev, msg),
                    None => msg,
                });
            }
        }

        if (capture_system || capture_mic) && !confirmed_system && !confirmed_mic {
            let err_msg = warning.lock().clone().unwrap_or_else(|| {
                "Requested audio capture devices could not be initialized.".to_string()
            });
            return Err(err_msg);
        }

        let use_separate_tracks = separate_tracks
            && confirmed_system
            && confirmed_mic
            && sys_wav_path.is_some()
            && mic_wav_path.is_some();

        let stop_mix = stop_flag.clone();
        let sys_vol_mix = sys_vol_bits.clone();
        let mic_vol_mix = mic_vol_bits.clone();
        let clock_mix = clock.clone();
        let out_wav = wav_path.clone();

        let mixer_handle = thread::spawn(move || {
            if use_separate_tracks {
                run_synchronized_dual_wav_writer(
                    sys_wav_path.unwrap(),
                    mic_wav_path.unwrap(),
                    stop_mix,
                    clock_mix,
                    sys_queues,
                    mic_queues,
                    sys_vol_mix,
                    mic_vol_mix,
                )
            } else {
                run_synchronized_wav_mixer(
                    out_wav,
                    stop_mix,
                    clock_mix,
                    sys_queues,
                    mic_queues,
                    sys_vol_mix,
                    mic_vol_mix,
                    confirmed_system,
                    confirmed_mic,
                )
            }
        });

        Ok(Self {
            stop_flag,
            mic_vol_bits,
            sys_vol_bits,
            mic_peak_bits,
            sys_peak_bits,
            has_system_audio: confirmed_system,
            has_mic_audio: confirmed_mic,
            separate_tracks: use_separate_tracks,
            warning,
            mixer_join: Some(mixer_handle),
            capture_threads,
        })
    }

    pub fn set_volumes(&self, sys_vol: f32, mic_vol: f32) {
        self.sys_vol_bits
            .store(sys_vol.clamp(0.0, 2.0).to_bits(), Ordering::Relaxed);
        self.mic_vol_bits
            .store(mic_vol.clamp(0.0, 2.0).to_bits(), Ordering::Relaxed);
    }

    /// Live `(system, microphone)` gain; `0.0` means muted.
    pub fn volumes(&self) -> (f32, f32) {
        (
            f32::from_bits(self.sys_vol_bits.load(Ordering::Relaxed)),
            f32::from_bits(self.mic_vol_bits.load(Ordering::Relaxed)),
        )
    }

    pub fn current_levels(&self) -> (f32, f32) {
        let sys_p = f32::from_bits(self.sys_peak_bits.load(Ordering::Relaxed));
        let mic_p = f32::from_bits(self.mic_peak_bits.load(Ordering::Relaxed));
        let sys_v = f32::from_bits(self.sys_vol_bits.load(Ordering::Relaxed));
        let mic_v = f32::from_bits(self.mic_vol_bits.load(Ordering::Relaxed));
        (
            (sys_p * sys_v).clamp(0.0, 1.0),
            (mic_p * mic_v).clamp(0.0, 1.0),
        )
    }

    pub fn stop_and_finalize(&mut self) -> Result<Vec<AudioTrackOutput>, String> {
        self.stop_flag.store(true, Ordering::SeqCst);
        for t in self.capture_threads.drain(..) {
            let _ = t.join();
        }
        if let Some(mixer) = self.mixer_join.take() {
            mixer
                .join()
                .map_err(|_| "Audio mixer thread panicked.".to_string())?
        } else {
            Err("Audio mixer already finalized.".to_string())
        }
    }
}

/// Starts a silent shared-mode render client on a loopback endpoint so the Windows WASAPI
/// audio engine pumps continuous 48kHz timing packets even when no media is playing.
#[cfg(windows)]
unsafe fn start_silent_keepalive_renderer(
    device: &IMMDevice,
) -> Option<(IAudioClient, IAudioRenderClient, u32)> {
    let render_client_audio: IAudioClient = device.Activate(CLSCTX_ALL, None).ok()?;
    let fmt_ptr = render_client_audio.GetMixFormat().ok()?;
    if fmt_ptr.is_null() {
        return None;
    }
    let init_res =
        render_client_audio.Initialize(AUDCLNT_SHAREMODE_SHARED, 0, 1_000_000, 0, fmt_ptr, None);
    CoTaskMemFree(Some(fmt_ptr as *const _));
    init_res.ok()?;

    let buf_size = render_client_audio.GetBufferSize().ok()?;
    let render_service: IAudioRenderClient = render_client_audio.GetService().ok()?;

    if let Ok(ptr) = render_service.GetBuffer(buf_size) {
        let _ = render_service.ReleaseBuffer(buf_size, AUDCLNT_BUFFERFLAGS_SILENT.0 as u32);
        let _ = ptr;
    }
    render_client_audio.Start().ok()?;
    Some((render_client_audio, render_service, buf_size))
}

#[cfg(windows)]
unsafe fn resolve_device_for_worker(
    enumerator: &IMMDeviceEnumerator,
    is_loopback: bool,
    preferred_id: Option<&str>,
    active_ids: &Mutex<Vec<String>>,
) -> Result<(IMMDevice, String), String> {
    let owned = active_ids.lock().clone();

    // 1. Always prefer the worker's original/selected device if it is active and not owned by another worker.
    if let Some(id_str) = preferred_id {
        let trimmed = id_str.trim();
        if !trimmed.is_empty() && trimmed != "default" && !owned.iter().any(|x| x == trimmed) {
            let wide: Vec<u16> = trimmed.encode_utf16().chain(std::iter::once(0)).collect();
            if let Ok(dev) = enumerator.GetDevice(PCWSTR(wide.as_ptr())) {
                if let Ok(state) = dev.GetState() {
                    if state == DEVICE_STATE_ACTIVE {
                        if let Some(actual_id) = get_device_id(&dev) {
                            if !owned.iter().any(|x| x == &actual_id) {
                                return Ok((dev, actual_id));
                            }
                        }
                    }
                }
            }
        }
    }

    // 2. Fallback to the current system default endpoint if it is not already captured by another worker.
    if let Ok(dev) = resolve_primary_device(enumerator, is_loopback, None) {
        if let Some(id) = get_device_id(&dev) {
            if !owned.iter().any(|x| x == &id) {
                return Ok((dev, id));
            }
        }
    }

    // 3. Final fallback: pick any other active endpoint for this flow not currently owned by another worker.
    let flow = if is_loopback { eRender } else { eCapture };
    if let Ok(collection) = enumerator.EnumAudioEndpoints(flow, DEVICE_STATE_ACTIVE) {
        let count = collection.GetCount().unwrap_or(0);
        for i in 0..count {
            if let Ok(dev) = collection.Item(i) {
                if let Some(id) = get_device_id(&dev) {
                    if !owned.iter().any(|x| x == &id) {
                        return Ok((dev, id));
                    }
                }
            }
        }
    }

    Err(if is_loopback {
        "No available system audio output device to reconnect.".to_string()
    } else {
        "No available microphone input device to reconnect.".to_string()
    })
}

fn sleep_with_stop(stop_flag: &AtomicBool, total_ms: u64) -> bool {
    let mut waited = 0u64;
    while waited < total_ms {
        if stop_flag.load(Ordering::Relaxed) {
            return true;
        }
        let step = (total_ms - waited).min(50);
        thread::sleep(Duration::from_millis(step));
        waited += step;
    }
    stop_flag.load(Ordering::Relaxed)
}

fn set_disconnect_warning(warning: &Mutex<Option<String>>, label: &str, detail: &str) {
    let mut w = warning.lock();
    *w = Some(format!("{} — reconnecting ({})", label, detail));
}

fn clear_disconnect_warning(warning: &Mutex<Option<String>>, label: &str) {
    let mut w = warning.lock();
    if let Some(current) = w.as_ref() {
        if current.starts_with(label) {
            *w = None;
        }
    }
}

#[cfg(windows)]
#[repr(C)]
struct RawProcessLoopbackHandler {
    vtable: &'static IActivateAudioInterfaceCompletionHandler_Vtbl,
    ref_count: AtomicU32,
    tx: crossbeam_channel::Sender<Result<IAudioClient, String>>,
}

#[cfg(windows)]
const IAGILE_OBJECT_IID: GUID = GUID::from_u128(0x94ea2b94_e9cc_49e0_c0ff_ee64ca8f5b90);

#[cfg(windows)]
unsafe extern "system" fn pl_query_interface(
    this: *mut core::ffi::c_void,
    riid: *const GUID,
    ppv: *mut *mut core::ffi::c_void,
) -> HRESULT {
    if ppv.is_null() || riid.is_null() {
        return HRESULT(0x80004003u32 as i32); // E_POINTER
    }
    let iid = *riid;
    if iid == IUnknown::IID
        || iid == IActivateAudioInterfaceCompletionHandler::IID
        || iid == IAGILE_OBJECT_IID
    {
        pl_add_ref(this);
        *ppv = this;
        HRESULT(0) // S_OK
    } else {
        *ppv = core::ptr::null_mut();
        HRESULT(0x80004002u32 as i32) // E_NOINTERFACE
    }
}

#[cfg(windows)]
unsafe extern "system" fn pl_add_ref(this: *mut core::ffi::c_void) -> u32 {
    let h = &*(this as *const RawProcessLoopbackHandler);
    h.ref_count.fetch_add(1, Ordering::Relaxed) + 1
}

#[cfg(windows)]
unsafe extern "system" fn pl_release(this: *mut core::ffi::c_void) -> u32 {
    let h = &*(this as *const RawProcessLoopbackHandler);
    let prev = h.ref_count.fetch_sub(1, Ordering::Release);
    if prev == 1 {
        std::sync::atomic::fence(Ordering::Acquire);
        drop(Box::from_raw(this as *mut RawProcessLoopbackHandler));
        0
    } else {
        prev - 1
    }
}

#[cfg(windows)]
unsafe extern "system" fn pl_activate_completed(
    this: *mut core::ffi::c_void,
    activate_operation: *mut core::ffi::c_void,
) -> HRESULT {
    let h = &*(this as *const RawProcessLoopbackHandler);
    if activate_operation.is_null() {
        let _ = h
            .tx
            .send(Err("Audio activation operation was null.".to_string()));
        return HRESULT(0);
    }
    let op = IActivateAudioInterfaceAsyncOperation::from_raw_borrowed(&activate_operation);
    let Some(op) = op else {
        let _ = h
            .tx
            .send(Err("Invalid activation operation handle.".to_string()));
        return HRESULT(0);
    };

    let mut activate_hr = HRESULT(0);
    let mut activated_unknown: Option<IUnknown> = None;
    if let Err(e) = op.GetActivateResult(&mut activate_hr, &mut activated_unknown) {
        let _ = h
            .tx
            .send(Err(format!("GetActivateResult failed: {}", e)));
        return HRESULT(0);
    }
    if activate_hr.is_err() {
        let _ = h.tx.send(Err(format!(
            "Process loopback activation failed: {:?}",
            activate_hr
        )));
        return HRESULT(0);
    }
    match activated_unknown.and_then(|u| u.cast::<IAudioClient>().ok()) {
        Some(client) => {
            let _ = h.tx.send(Ok(client));
        }
        None => {
            let _ = h
                .tx
                .send(Err("Activated interface was not IAudioClient.".to_string()));
        }
    }
    HRESULT(0)
}

#[cfg(windows)]
static PROCESS_LOOPBACK_VTABLE: IActivateAudioInterfaceCompletionHandler_Vtbl =
    IActivateAudioInterfaceCompletionHandler_Vtbl {
        base__: IUnknown_Vtbl {
            QueryInterface: pl_query_interface,
            AddRef: pl_add_ref,
            Release: pl_release,
        },
        ActivateCompleted: pl_activate_completed,
    };

#[cfg(windows)]
impl RawProcessLoopbackHandler {
    fn into_com(
        tx: crossbeam_channel::Sender<Result<IAudioClient, String>>,
    ) -> IActivateAudioInterfaceCompletionHandler {
        let boxed = Box::new(Self {
            vtable: &PROCESS_LOOPBACK_VTABLE,
            ref_count: AtomicU32::new(1),
            tx,
        });
        unsafe {
            IActivateAudioInterfaceCompletionHandler::from_raw(
                Box::into_raw(boxed) as *mut core::ffi::c_void,
            )
        }
    }
}

#[cfg(windows)]
#[repr(C)]
struct RawBlobPropVariant {
    vt: u16,
    w_reserved1: u16,
    w_reserved2: u16,
    w_reserved3: u16,
    cb_size: u32,
    _pad: u32,
    p_blob_data: *mut u8,
}

#[cfg(windows)]
unsafe fn activate_process_loopback_client(target_pid: u32) -> Result<IAudioClient, String> {
    let mut activation_params = AUDIOCLIENT_ACTIVATION_PARAMS {
        ActivationType: AUDIOCLIENT_ACTIVATION_TYPE_PROCESS_LOOPBACK,
        Anonymous: AUDIOCLIENT_ACTIVATION_PARAMS_0 {
            ProcessLoopbackParams: AUDIOCLIENT_PROCESS_LOOPBACK_PARAMS {
                TargetProcessId: target_pid,
                ProcessLoopbackMode: PROCESS_LOOPBACK_MODE_INCLUDE_TARGET_PROCESS_TREE,
            },
        },
    };

    let raw_prop = RawBlobPropVariant {
        vt: 65, // VT_BLOB
        w_reserved1: 0,
        w_reserved2: 0,
        w_reserved3: 0,
        cb_size: std::mem::size_of::<AUDIOCLIENT_ACTIVATION_PARAMS>() as u32,
        _pad: 0,
        p_blob_data: &mut activation_params as *mut _ as *mut u8,
    };

    let (tx, rx) = crossbeam_channel::bounded::<Result<IAudioClient, String>>(1);
    let handler = RawProcessLoopbackHandler::into_com(tx);

    let prop_ptr = &raw_prop as *const RawBlobPropVariant as *const PROPVARIANT;
    let _op = ActivateAudioInterfaceAsync(
        VIRTUAL_AUDIO_DEVICE_PROCESS_LOOPBACK,
        &IAudioClient::IID,
        Some(prop_ptr),
        &handler,
    )
    .map_err(|e| format!("ActivateAudioInterfaceAsync failed: {}", e))?;

    rx.recv_timeout(Duration::from_millis(2000))
        .map_err(|_| "Timed out activating per-window process loopback audio.".to_string())?
}

#[cfg(windows)]
fn run_process_loopback_capture_worker(
    target_pid: u32,
    init_tx: crossbeam_channel::Sender<Result<(), String>>,
    stop_flag: Arc<AtomicBool>,
    clock: Arc<PauseAwareClock>,
    sample_queue: Arc<Mutex<VecDeque<f32>>>,
    peak_bits: Arc<AtomicU32>,
    warning: Arc<Mutex<Option<String>>>,
) {
    let label = "Target window audio disconnected";
    let max_queue_samples = (TARGET_SAMPLE_RATE as usize) * (TARGET_CHANNELS as usize) * 2;
    let mut initial_sent = false;
    let mut is_reconnecting = false;

    let fmt = WAVEFORMATEX {
        wFormatTag: WAVE_FORMAT_IEEE_FLOAT_TAG,
        nChannels: TARGET_CHANNELS,
        nSamplesPerSec: TARGET_SAMPLE_RATE,
        nAvgBytesPerSec: TARGET_SAMPLE_RATE * (TARGET_CHANNELS as u32) * 4,
        nBlockAlign: TARGET_CHANNELS * 4,
        wBitsPerSample: 32,
        cbSize: 0,
    };

    unsafe {
        let _ = CoInitializeEx(None, COINIT_MULTITHREADED);

        while !stop_flag.load(Ordering::Relaxed) {
            let client = match activate_process_loopback_client(target_pid) {
                Ok(c) => c,
                Err(err) => {
                    if !initial_sent {
                        let _ = init_tx.send(Err(err));
                        CoUninitialize();
                        return;
                    }
                    set_disconnect_warning(&warning, label, "waiting for window audio");
                    peak_bits.store(0.0f32.to_bits(), Ordering::Relaxed);
                    if sleep_with_stop(&stop_flag, 350) {
                        break;
                    }
                    continue;
                }
            };

            let flags = AUDCLNT_STREAMFLAGS_LOOPBACK
                | AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM
                | AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY;
            if let Err(err) =
                client.Initialize(AUDCLNT_SHAREMODE_SHARED, flags, 1_000_000, 0, &fmt, None)
            {
                let msg = format!("Process loopback Initialize failed: {}", err);
                if !initial_sent {
                    let _ = init_tx.send(Err(msg));
                    CoUninitialize();
                    return;
                }
                set_disconnect_warning(&warning, label, "re-initializing stream");
                if sleep_with_stop(&stop_flag, 350) {
                    break;
                }
                continue;
            }

            let capture_client: IAudioCaptureClient = match client.GetService() {
                Ok(c) => c,
                Err(err) => {
                    let msg = format!("Process loopback GetService failed: {}", err);
                    if !initial_sent {
                        let _ = init_tx.send(Err(msg));
                        CoUninitialize();
                        return;
                    }
                    set_disconnect_warning(&warning, label, "waiting for audio service");
                    if sleep_with_stop(&stop_flag, 350) {
                        break;
                    }
                    continue;
                }
            };

            if let Err(err) = client.Start() {
                let msg = format!("Process loopback Start failed: {}", err);
                if !initial_sent {
                    let _ = init_tx.send(Err(msg));
                    CoUninitialize();
                    return;
                }
                set_disconnect_warning(&warning, label, "waiting to restart stream");
                if sleep_with_stop(&stop_flag, 350) {
                    break;
                }
                continue;
            }

            if !initial_sent {
                let _ = init_tx.send(Ok(()));
                initial_sent = true;
            } else if is_reconnecting {
                clear_disconnect_warning(&warning, label);
                is_reconnecting = false;
            }

            let mut disconnected = false;
            let mut consecutive_buffer_errors = 0u32;

            while !stop_flag.load(Ordering::Relaxed) {
                thread::sleep(Duration::from_millis(5));

                let mut local_peak = 0.0f32;
                let mut had_packets = false;

                loop {
                    let packet_size = match capture_client.GetNextPacketSize() {
                        Ok(s) => s,
                        Err(e) => {
                            set_disconnect_warning(&warning, label, &format!("{}", e));
                            disconnected = true;
                            break;
                        }
                    };

                    if packet_size == 0 {
                        break;
                    }
                    had_packets = true;

                    let mut data_ptr = std::ptr::null_mut();
                    let mut num_frames = 0u32;
                    let mut dw_flags = 0u32;

                    match capture_client.GetBuffer(
                        &mut data_ptr,
                        &mut num_frames,
                        &mut dw_flags,
                        None,
                        None,
                    ) {
                        Ok(()) => {
                            consecutive_buffer_errors = 0;
                            let frames = num_frames as usize;
                            let is_silent = (dw_flags & (AUDCLNT_BUFFERFLAGS_SILENT.0 as u32)) != 0
                                || data_ptr.is_null();

                            if !clock.is_paused() && frames > 0 {
                                let mut q = sample_queue.lock();
                                if is_silent {
                                    for _ in 0..(frames * 2) {
                                        if q.len() < max_queue_samples {
                                            q.push_back(0.0);
                                        }
                                    }
                                } else {
                                    let slice = std::slice::from_raw_parts(
                                        data_ptr as *const f32,
                                        frames * (TARGET_CHANNELS as usize),
                                    );
                                    for f_idx in 0..frames {
                                        let base = f_idx * (TARGET_CHANNELS as usize);
                                        let left = slice[base].clamp(-1.0, 1.0);
                                        let right = slice[base + 1].clamp(-1.0, 1.0);
                                        let abs_l = left.abs();
                                        let abs_r = right.abs();
                                        if abs_l > local_peak {
                                            local_peak = abs_l;
                                        }
                                        if abs_r > local_peak {
                                            local_peak = abs_r;
                                        }
                                        if q.len() + 2 <= max_queue_samples {
                                            q.push_back(left);
                                            q.push_back(right);
                                        }
                                    }
                                }
                            }
                            let _ = capture_client.ReleaseBuffer(num_frames);
                        }
                        Err(e) => {
                            consecutive_buffer_errors = consecutive_buffer_errors.saturating_add(1);
                            if consecutive_buffer_errors >= 5 {
                                set_disconnect_warning(&warning, label, &format!("{}", e));
                                disconnected = true;
                            }
                            break;
                        }
                    }
                }

                if disconnected {
                    break;
                }

                if had_packets {
                    let prev = f32::from_bits(peak_bits.load(Ordering::Relaxed));
                    let merged = local_peak.max(prev * 0.75).clamp(0.0, 1.0);
                    peak_bits.store(merged.to_bits(), Ordering::Relaxed);
                } else {
                    let prev = f32::from_bits(peak_bits.load(Ordering::Relaxed));
                    peak_bits.store((prev * 0.85).to_bits(), Ordering::Relaxed);
                }
            }

            let _ = client.Stop();
            peak_bits.store(0.0f32.to_bits(), Ordering::Relaxed);

            if disconnected && !stop_flag.load(Ordering::Relaxed) {
                is_reconnecting = true;
                if sleep_with_stop(&stop_flag, 350) {
                    break;
                }
                continue;
            }
            break;
        }

        CoUninitialize();
    }
}

#[cfg(not(windows))]
#[allow(clippy::too_many_arguments)]
fn run_wasapi_capture_worker(
    _is_loopback: bool,
    _preferred_id: Option<String>,
    init_tx: crossbeam_channel::Sender<Result<(), String>>,
    _stop_flag: Arc<AtomicBool>,
    _clock: Arc<PauseAwareClock>,
    _sample_queue: Arc<Mutex<VecDeque<f32>>>,
    _peak_bits: Arc<AtomicU32>,
    _warning: Arc<Mutex<Option<String>>>,
    _active_ids: Arc<Mutex<Vec<String>>>,
) {
    let _ = init_tx.send(Err("WASAPI audio capture is only available on Windows.".to_string()));
}

#[cfg(windows)]
#[allow(clippy::too_many_arguments)]
fn run_wasapi_capture_worker(
    is_loopback: bool,
    preferred_id: Option<String>,
    init_tx: crossbeam_channel::Sender<Result<(), String>>,
    stop_flag: Arc<AtomicBool>,
    clock: Arc<PauseAwareClock>,
    sample_queue: Arc<Mutex<VecDeque<f32>>>,
    peak_bits: Arc<AtomicU32>,
    warning: Arc<Mutex<Option<String>>>,
    active_ids: Arc<Mutex<Vec<String>>>,
) {
    let label = if is_loopback {
        "System audio device disconnected"
    } else {
        "Microphone device disconnected"
    };
    let max_queue_samples = (TARGET_SAMPLE_RATE as usize) * (TARGET_CHANNELS as usize) * 2;
    // Clean pre-amp boost for quiet Bluetooth HFP / laptop microphones
    let pre_gain = if is_loopback { 1.0f32 } else { 2.2f32 };
    let mut initial_sent = false;
    let mut is_reconnecting = false;

    unsafe {
        let _ = CoInitializeEx(None, COINIT_MULTITHREADED);

        while !stop_flag.load(Ordering::Relaxed) {
            let enumerator: IMMDeviceEnumerator =
                match CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL) {
                    Ok(e) => e,
                    Err(err) => {
                        let msg = format!("COM MMDeviceEnumerator failed: {}", err);
                        if !initial_sent {
                            let _ = init_tx.send(Err(msg));
                            CoUninitialize();
                            return;
                        }
                        set_disconnect_warning(&warning, label, &msg);
                        if sleep_with_stop(&stop_flag, 350) {
                            break;
                        }
                        continue;
                    }
                };

            let (device, device_id) = match resolve_device_for_worker(
                &enumerator,
                is_loopback,
                preferred_id.as_deref(),
                &active_ids,
            ) {
                Ok(pair) => pair,
                Err(err) => {
                    if !initial_sent {
                        let _ = init_tx.send(Err(err));
                        CoUninitialize();
                        return;
                    }
                    set_disconnect_warning(&warning, label, "waiting for device");
                    peak_bits.store(0.0f32.to_bits(), Ordering::Relaxed);
                    if sleep_with_stop(&stop_flag, 350) {
                        break;
                    }
                    continue;
                }
            };

            let client: IAudioClient = match device.Activate(CLSCTX_ALL, None) {
                Ok(c) => c,
                Err(err) => {
                    let msg = format!("WASAPI Activate failed: {}", err);
                    if !initial_sent {
                        let _ = init_tx.send(Err(msg));
                        CoUninitialize();
                        return;
                    }
                    set_disconnect_warning(&warning, label, "re-initializing device");
                    if sleep_with_stop(&stop_flag, 350) {
                        break;
                    }
                    continue;
                }
            };

            let dev_channels =
                match initialize_audio_client_float48k(&client, is_loopback, 1_000_000) {
                    Ok(ch) => ch,
                    Err(err) => {
                        if !initial_sent {
                            let _ = init_tx.send(Err(err));
                            CoUninitialize();
                            return;
                        }
                        set_disconnect_warning(&warning, label, "re-initializing stream");
                        if sleep_with_stop(&stop_flag, 350) {
                            break;
                        }
                        continue;
                    }
                };

            let capture_client: IAudioCaptureClient = match client.GetService() {
                Ok(c) => c,
                Err(err) => {
                    let msg = format!("WASAPI GetService failed: {}", err);
                    if !initial_sent {
                        let _ = init_tx.send(Err(msg));
                        CoUninitialize();
                        return;
                    }
                    set_disconnect_warning(&warning, label, "waiting for audio service");
                    if sleep_with_stop(&stop_flag, 350) {
                        break;
                    }
                    continue;
                }
            };

            // Keep loopback clock pumping continuously even during silent pauses
            let keepalive = if is_loopback {
                start_silent_keepalive_renderer(&device)
            } else {
                None
            };

            if let Err(err) = client.Start() {
                let msg = format!("WASAPI Start failed: {}", err);
                if let Some((ref ka_client, _, _)) = keepalive {
                    let _ = ka_client.Stop();
                }
                if !initial_sent {
                    let _ = init_tx.send(Err(msg));
                    CoUninitialize();
                    return;
                }
                set_disconnect_warning(&warning, label, "waiting to restart stream");
                if sleep_with_stop(&stop_flag, 350) {
                    break;
                }
                continue;
            }

            {
                let mut ids = active_ids.lock();
                if !ids.iter().any(|x| x == &device_id) {
                    ids.push(device_id.clone());
                }
            }

            if !initial_sent {
                let _ = init_tx.send(Ok(()));
                initial_sent = true;
            } else if is_reconnecting {
                clear_disconnect_warning(&warning, label);
                is_reconnecting = false;
            }

            let ch_usize = (dev_channels as usize).max(1);
            let mut disconnected = false;
            let mut consecutive_buffer_errors = 0u32;

            while !stop_flag.load(Ordering::Relaxed) {
                thread::sleep(Duration::from_millis(5));

                // Top up silent keepalive renderer if active; treat error as endpoint disconnect
                if let Some((ref ka_client, ref ka_render, buf_size)) = keepalive {
                    match ka_client.GetCurrentPadding() {
                        Ok(padding) => {
                            let avail = buf_size.saturating_sub(padding);
                            if avail > 0 {
                                if ka_render.GetBuffer(avail).is_ok() {
                                    let _ = ka_render
                                        .ReleaseBuffer(avail, AUDCLNT_BUFFERFLAGS_SILENT.0 as u32);
                                }
                            }
                        }
                        Err(e) => {
                            set_disconnect_warning(&warning, label, &format!("{}", e));
                            disconnected = true;
                            break;
                        }
                    }
                }

                let mut local_peak = 0.0f32;
                let mut had_packets = false;

                loop {
                    let packet_size = match capture_client.GetNextPacketSize() {
                        Ok(s) => s,
                        Err(e) => {
                            set_disconnect_warning(&warning, label, &format!("{}", e));
                            disconnected = true;
                            break;
                        }
                    };

                    if packet_size == 0 {
                        break;
                    }
                    had_packets = true;

                    let mut data_ptr = std::ptr::null_mut();
                    let mut num_frames = 0u32;
                    let mut dw_flags = 0u32;

                    match capture_client.GetBuffer(
                        &mut data_ptr,
                        &mut num_frames,
                        &mut dw_flags,
                        None,
                        None,
                    ) {
                        Ok(()) => {
                            consecutive_buffer_errors = 0;
                            let frames = num_frames as usize;
                            let is_silent = (dw_flags & (AUDCLNT_BUFFERFLAGS_SILENT.0 as u32)) != 0
                                || data_ptr.is_null();

                            if !clock.is_paused() && frames > 0 {
                                let mut q = sample_queue.lock();
                                if is_silent {
                                    for _ in 0..(frames * 2) {
                                        if q.len() < max_queue_samples {
                                            q.push_back(0.0);
                                        }
                                    }
                                } else {
                                    let slice = std::slice::from_raw_parts(
                                        data_ptr as *const f32,
                                        frames * ch_usize,
                                    );
                                    for f_idx in 0..frames {
                                        let base = f_idx * ch_usize;
                                        let raw_l = slice[base] * pre_gain;
                                        let raw_r = if ch_usize >= 2 {
                                            slice[base + 1] * pre_gain
                                        } else {
                                            raw_l
                                        };
                                        let left = raw_l.clamp(-1.0, 1.0);
                                        let right = raw_r.clamp(-1.0, 1.0);
                                        let abs_l = left.abs();
                                        let abs_r = right.abs();
                                        if abs_l > local_peak {
                                            local_peak = abs_l;
                                        }
                                        if abs_r > local_peak {
                                            local_peak = abs_r;
                                        }
                                        if q.len() + 2 <= max_queue_samples {
                                            q.push_back(left);
                                            q.push_back(right);
                                        }
                                    }
                                }
                            }

                            let _ = capture_client.ReleaseBuffer(num_frames);
                        }
                        Err(e) => {
                            consecutive_buffer_errors = consecutive_buffer_errors.saturating_add(1);
                            if consecutive_buffer_errors >= 5 {
                                set_disconnect_warning(&warning, label, &format!("{}", e));
                                disconnected = true;
                            }
                            break;
                        }
                    }
                }

                if disconnected {
                    break;
                }

                if had_packets {
                    let prev = f32::from_bits(peak_bits.load(Ordering::Relaxed));
                    let merged = local_peak.max(prev * 0.75).clamp(0.0, 1.0);
                    peak_bits.store(merged.to_bits(), Ordering::Relaxed);
                } else {
                    let prev = f32::from_bits(peak_bits.load(Ordering::Relaxed));
                    peak_bits.store((prev * 0.85).to_bits(), Ordering::Relaxed);
                }
            }

            let _ = client.Stop();
            if let Some((ref ka_client, _, _)) = keepalive {
                let _ = ka_client.Stop();
            }
            {
                let mut ids = active_ids.lock();
                ids.retain(|x| x != &device_id);
            }
            peak_bits.store(0.0f32.to_bits(), Ordering::Relaxed);

            if disconnected && !stop_flag.load(Ordering::Relaxed) {
                is_reconnecting = true;
                if sleep_with_stop(&stop_flag, 350) {
                    break;
                }
                continue;
            }

            break;
        }

        CoUninitialize();
    }
}

#[allow(clippy::too_many_arguments)]
fn run_synchronized_dual_wav_writer(
    sys_wav_path: PathBuf,
    mic_wav_path: PathBuf,
    stop_flag: Arc<AtomicBool>,
    clock: Arc<PauseAwareClock>,
    sys_queues: Vec<Arc<Mutex<VecDeque<f32>>>>,
    mic_queues: Vec<Arc<Mutex<VecDeque<f32>>>>,
    sys_vol_bits: Arc<AtomicU32>,
    mic_vol_bits: Arc<AtomicU32>,
) -> Result<Vec<AudioTrackOutput>, String> {
    let sys_file = File::create(&sys_wav_path).map_err(|e| {
        format!(
            "Failed to create temporary system audio track '{}': {}",
            sys_wav_path.display(),
            e
        )
    })?;
    let mic_file = File::create(&mic_wav_path).map_err(|e| {
        format!(
            "Failed to create temporary microphone audio track '{}': {}",
            mic_wav_path.display(),
            e
        )
    })?;

    let mut sys_writer = BufWriter::with_capacity(65536, sys_file);
    let mut mic_writer = BufWriter::with_capacity(65536, mic_file);

    write_wav_header(&mut sys_writer, 0)
        .map_err(|e| format!("Failed to write system WAV header: {}", e))?;
    write_wav_header(&mut mic_writer, 0)
        .map_err(|e| format!("Failed to write microphone WAV header: {}", e))?;

    let mut written_frames: u64 = 0;
    let mut sys_pcm_bytes_written: u32 = 0;
    let mut mic_pcm_bytes_written: u32 = 0;

    while !stop_flag.load(Ordering::Relaxed) {
        thread::sleep(Duration::from_millis(10));
        if clock.is_paused() {
            continue;
        }

        let elapsed_secs = clock.elapsed_active().as_secs_f64();
        let target_frames = (elapsed_secs * (TARGET_SAMPLE_RATE as f64)) as u64;

        if target_frames > written_frames {
            let frames_to_write = (target_frames - written_frames).min(4800) as usize;
            let samples_needed = frames_to_write * (TARGET_CHANNELS as usize);

            let sys_gain = f32::from_bits(sys_vol_bits.load(Ordering::Relaxed));
            let mic_gain = f32::from_bits(mic_vol_bits.load(Ordering::Relaxed));

            let mut sys_out_bytes = Vec::with_capacity(samples_needed * 2);
            let mut mic_out_bytes = Vec::with_capacity(samples_needed * 2);

            let mut sys_guards: Vec<_> = sys_queues.iter().map(|q| q.lock()).collect();
            let mut mic_guards: Vec<_> = mic_queues.iter().map(|q| q.lock()).collect();

            for _ in 0..samples_needed {
                let mut s_sum = 0.0f32;
                for sq in sys_guards.iter_mut() {
                    s_sum += sq.pop_front().unwrap_or(0.0);
                }
                let mut m_sum = 0.0f32;
                for mq in mic_guards.iter_mut() {
                    m_sum += mq.pop_front().unwrap_or(0.0);
                }

                let sys_pcm16 = ((s_sum * sys_gain).clamp(-1.0, 1.0) * 32767.0) as i16;
                let mic_pcm16 = ((m_sum * mic_gain).clamp(-1.0, 1.0) * 32767.0) as i16;
                sys_out_bytes.extend_from_slice(&sys_pcm16.to_le_bytes());
                mic_out_bytes.extend_from_slice(&mic_pcm16.to_le_bytes());
            }

            drop(sys_guards);
            drop(mic_guards);

            sys_writer
                .write_all(&sys_out_bytes)
                .map_err(|e| format!("Failed writing system audio PCM data: {}", e))?;
            mic_writer
                .write_all(&mic_out_bytes)
                .map_err(|e| format!("Failed writing microphone audio PCM data: {}", e))?;

            written_frames += frames_to_write as u64;
            sys_pcm_bytes_written = sys_pcm_bytes_written.saturating_add(sys_out_bytes.len() as u32);
            mic_pcm_bytes_written = mic_pcm_bytes_written.saturating_add(mic_out_bytes.len() as u32);
        }
    }

    for (writer, pcm_bytes, label) in [
        (sys_writer, sys_pcm_bytes_written, "system"),
        (mic_writer, mic_pcm_bytes_written, "microphone"),
    ] {
        let mut writer = writer;
        writer
            .flush()
            .map_err(|e| format!("Failed flushing {} audio file: {}", label, e))?;
        let mut inner_file = writer
            .into_inner()
            .map_err(|e| format!("Failed unwrapping {} audio writer: {}", label, e))?;
        inner_file
            .seek(SeekFrom::Start(0))
            .map_err(|e| format!("Failed seeking {} WAV header: {}", label, e))?;
        write_wav_header(&mut inner_file, pcm_bytes)
            .map_err(|e| format!("Failed finalizing {} WAV header: {}", label, e))?;
        inner_file
            .sync_all()
            .map_err(|e| format!("Failed syncing {} WAV file to disk: {}", label, e))?;
    }

    Ok(vec![
        AudioTrackOutput {
            path: sys_wav_path,
            title: "System Audio".to_string(),
        },
        AudioTrackOutput {
            path: mic_wav_path,
            title: "Microphone".to_string(),
        },
    ])
}

#[allow(clippy::too_many_arguments)]
fn run_synchronized_wav_mixer(
    wav_path: PathBuf,
    stop_flag: Arc<AtomicBool>,
    clock: Arc<PauseAwareClock>,
    sys_queues: Vec<Arc<Mutex<VecDeque<f32>>>>,
    mic_queues: Vec<Arc<Mutex<VecDeque<f32>>>>,
    sys_vol_bits: Arc<AtomicU32>,
    mic_vol_bits: Arc<AtomicU32>,
    has_sys: bool,
    has_mic: bool,
) -> Result<Vec<AudioTrackOutput>, String> {
    let file = File::create(&wav_path).map_err(|e| {
        format!(
            "Failed to create temporary audio track '{}': {}",
            wav_path.display(),
            e
        )
    })?;
    let mut writer = BufWriter::with_capacity(65536, file);

    write_wav_header(&mut writer, 0).map_err(|e| format!("Failed to write WAV header: {}", e))?;

    let mut written_frames: u64 = 0;
    let mut pcm_bytes_written: u32 = 0;

    while !stop_flag.load(Ordering::Relaxed) {
        thread::sleep(Duration::from_millis(10));
        if clock.is_paused() {
            continue;
        }

        let elapsed_secs = clock.elapsed_active().as_secs_f64();
        let target_frames = (elapsed_secs * (TARGET_SAMPLE_RATE as f64)) as u64;

        if target_frames > written_frames {
            let frames_to_write = (target_frames - written_frames).min(4800) as usize;
            let samples_needed = frames_to_write * (TARGET_CHANNELS as usize);

            let sys_gain = f32::from_bits(sys_vol_bits.load(Ordering::Relaxed));
            let mic_gain = f32::from_bits(mic_vol_bits.load(Ordering::Relaxed));

            let mut out_bytes = Vec::with_capacity(samples_needed * 2);

            let mut sys_guards: Vec<_> = sys_queues.iter().map(|q| q.lock()).collect();
            let mut mic_guards: Vec<_> = mic_queues.iter().map(|q| q.lock()).collect();

            for _ in 0..samples_needed {
                let mut s_sum = 0.0f32;
                if has_sys {
                    for sq in sys_guards.iter_mut() {
                        s_sum += sq.pop_front().unwrap_or(0.0);
                    }
                }
                let mut m_sum = 0.0f32;
                if has_mic {
                    for mq in mic_guards.iter_mut() {
                        m_sum += mq.pop_front().unwrap_or(0.0);
                    }
                }

                let mixed = (s_sum * sys_gain + m_sum * mic_gain).clamp(-1.0, 1.0);
                let pcm16 = (mixed * 32767.0) as i16;
                out_bytes.extend_from_slice(&pcm16.to_le_bytes());
            }

            drop(sys_guards);
            drop(mic_guards);

            writer
                .write_all(&out_bytes)
                .map_err(|e| format!("Failed writing audio PCM data: {}", e))?;

            written_frames += frames_to_write as u64;
            pcm_bytes_written = pcm_bytes_written.saturating_add(out_bytes.len() as u32);
        }
    }

    writer
        .flush()
        .map_err(|e| format!("Failed flushing audio file: {}", e))?;
    let mut inner_file = writer
        .into_inner()
        .map_err(|e| format!("Failed unwrapping audio writer: {}", e))?;
    inner_file
        .seek(SeekFrom::Start(0))
        .map_err(|e| format!("Failed seeking WAV header: {}", e))?;
    write_wav_header(&mut inner_file, pcm_bytes_written)
        .map_err(|e| format!("Failed finalizing WAV header: {}", e))?;
    inner_file
        .sync_all()
        .map_err(|e| format!("Failed syncing WAV file to disk: {}", e))?;

    let title = if has_sys && has_mic {
        "System + Mic"
    } else if has_sys {
        "System Audio"
    } else {
        "Microphone"
    };

    Ok(vec![AudioTrackOutput {
        path: wav_path,
        title: title.to_string(),
    }])
}

/// Rewrites the size fields of a WAV track from its real length. The writers only fill them in on
/// a clean stop, so after a crash the header still claims zero audio bytes.
pub fn repair_wav_header(path: &Path) -> std::io::Result<()> {
    let data_bytes = std::fs::metadata(path)?.len().saturating_sub(44);
    let mut file = std::fs::OpenOptions::new().write(true).open(path)?;
    write_wav_header(&mut file, data_bytes.min(u32::MAX as u64) as u32)
}

fn write_wav_header<W: Write>(w: &mut W, data_bytes: u32) -> std::io::Result<()> {
    let byte_rate = TARGET_SAMPLE_RATE * (TARGET_CHANNELS as u32) * 2;
    let block_align = TARGET_CHANNELS * 2;
    let riff_size = 36u32.saturating_add(data_bytes);

    w.write_all(b"RIFF")?;
    w.write_all(&riff_size.to_le_bytes())?;
    w.write_all(b"WAVE")?;
    w.write_all(b"fmt ")?;
    w.write_all(&16u32.to_le_bytes())?;
    w.write_all(&WAVE_FORMAT_PCM_TAG.to_le_bytes())?;
    w.write_all(&TARGET_CHANNELS.to_le_bytes())?;
    w.write_all(&TARGET_SAMPLE_RATE.to_le_bytes())?;
    w.write_all(&byte_rate.to_le_bytes())?;
    w.write_all(&block_align.to_le_bytes())?;
    w.write_all(&16u16.to_le_bytes())?;
    w.write_all(b"data")?;
    w.write_all(&data_bytes.to_le_bytes())?;
    Ok(())
}
