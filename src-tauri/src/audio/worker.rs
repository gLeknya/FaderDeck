#![allow(non_snake_case)]

use super::types::{AudioState, SetMuteResult, SetVolumeResult};
use super::wasapi::{get_master_mute, get_master_peak, get_master_volume, set_master_mute, set_master_volume};
use crate::midi::learn::MidiLearnManager;
use crate::midi::parser::{parse_midi_message, MidiParsedMessage};
use crate::midi::router::MidiRouter;
use crossbeam_channel::{bounded, Receiver, Sender};
use parking_lot::{Mutex, RwLock};
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::collections::HashMap;
use std::path::Path;
use std::sync::atomic::{AtomicBool, AtomicU16, Ordering};
use std::sync::{Arc, LazyLock};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter};

pub const VOLUME_CHANGE_THRESHOLD: f64 = 0.5; // 0.5% (approx 0.5 dB)
pub const LEVEL_CHANGE_DB_THRESHOLD: f32 = 0.15; // 0.15 dB for responsive peak indicators
pub const SILENCE_PEAK_THRESHOLD: f32 = 0.001; // -60 dB
pub const SAMPLING_INTERVAL_ACTIVE_MS: u64 = 30; // ~33 Hz when audio is active
pub const SAMPLING_INTERVAL_SILENT_MS: u64 = 250; // 4 Hz when silent
pub const SAMPLING_INTERVAL_HIDDEN_MS: u64 = 500; // 2 Hz when window minimized/hidden

#[inline]
fn peak_diff_exceeds_threshold(new_p: f32, old_p: f32) -> bool {
    let new_silent = new_p < SILENCE_PEAK_THRESHOLD;
    let old_silent = old_p < SILENCE_PEAK_THRESHOLD;
    if new_silent && old_silent {
        return false;
    }
    if new_silent != old_silent {
        return true;
    }
    let db_new = 20.0 * new_p.log10();
    let db_old = 20.0 * old_p.log10();
    (db_new - db_old).abs() >= LEVEL_CHANGE_DB_THRESHOLD
}
use windows::core::{Interface, Result, HRESULT, PCWSTR, PWSTR};
use windows::Win32::Foundation::{BOOL, CloseHandle};
use windows::Win32::Media::Audio::Endpoints::{IAudioEndpointVolume, IAudioMeterInformation};
use windows::Win32::Media::Audio::{
    eAll, eCapture, eConsole, eRender, EDataFlow, ERole,
    AUDCLNT_SHAREMODE_SHARED, DEVICE_STATE, DEVICE_STATE_ACTIVE,
    IAudioClient, IMMDevice, IMMDeviceEnumerator,
    IMMEndpoint, IMMNotificationClient, MMDeviceEnumerator,
    IAudioSessionControl, IAudioSessionControl2, IAudioSessionEnumerator,
    IAudioSessionManager2, ISimpleAudioVolume,
};
use windows::Win32::System::Com::{
    CoCreateInstance, CoInitializeEx, CoTaskMemFree, CoUninitialize, CLSCTX_ALL, COINIT_MULTITHREADED,
};
use windows::Win32::System::Threading::{
    OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION,
};
use windows::Win32::UI::Shell::PropertiesSystem::PROPERTYKEY;

#[windows_core::interface("7991eec9-7e89-4d85-8390-6c703cec60c0")]
unsafe trait INotificationClient: windows_core::IUnknown {
    fn OnDeviceStateChanged(&self, pwstrdeviceid: PCWSTR, dwnewstate: DEVICE_STATE) -> HRESULT;
    fn OnDeviceAdded(&self, pwstrdeviceid: PCWSTR) -> HRESULT;
    fn OnDeviceRemoved(&self, pwstrdeviceid: PCWSTR) -> HRESULT;
    fn OnDefaultDeviceChanged(&self, flow: EDataFlow, role: ERole, pwstrdefaultdeviceid: PCWSTR) -> HRESULT;
    fn OnPropertyValueChanged(&self, pwstrdeviceid: PCWSTR, key: &PROPERTYKEY) -> HRESULT;
}

#[windows_core::implement(INotificationClient)]
struct AudioNotificationClient {
    tx: Sender<AudioCommand>,
}

#[allow(non_snake_case)]
impl INotificationClient_Impl for AudioNotificationClient_Impl {
    unsafe fn OnDeviceStateChanged(&self, _: PCWSTR, _: DEVICE_STATE) -> HRESULT {
        let _ = self.tx.try_send(AudioCommand::InvalidateCache);
        HRESULT(0)
    }

    unsafe fn OnDeviceAdded(&self, _: PCWSTR) -> HRESULT {
        let _ = self.tx.try_send(AudioCommand::InvalidateCache);
        HRESULT(0)
    }

    unsafe fn OnDeviceRemoved(&self, _: PCWSTR) -> HRESULT {
        let _ = self.tx.try_send(AudioCommand::InvalidateCache);
        HRESULT(0)
    }

    unsafe fn OnDefaultDeviceChanged(&self, flow: EDataFlow, _: ERole, _: PCWSTR) -> HRESULT {
        if flow == eRender || flow == eCapture || flow == eAll {
            let _ = self.tx.try_send(AudioCommand::InvalidateCache);
        }
        HRESULT(0)
    }

    unsafe fn OnPropertyValueChanged(&self, _: PCWSTR, _: &PROPERTYKEY) -> HRESULT {
        HRESULT(0)
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct DetectedSession {
    pub pid: u32,
    pub process: String,
    pub process_name: String,
    pub path: String,
    pub volume: f64,
    pub muted: bool,
    pub peak: f32,
}

static IS_WINDOW_VISIBLE: AtomicBool = AtomicBool::new(true);

pub fn set_window_visible(visible: bool) {
    IS_WINDOW_VISIBLE.store(visible, Ordering::Release);
}

pub fn is_window_visible() -> bool {
    IS_WINDOW_VISIBLE.load(Ordering::Acquire)
}

#[derive(Clone, Copy, Debug)]
pub struct RawMidiPacket {
    pub bytes: [u8; 3],
    pub len: u8,
}

pub struct MidiCoalescer {
    // 16 channels x 128 controls: CC value 0..127 in bits 0..7, dirty flag in bit 15
    cc_values: [[AtomicU16; 128]; 16],
    // 16 channels: Pitch bend value 0..16383 in bits 0..13, dirty flag in bit 15
    pitch_bend: [AtomicU16; 16],
    has_dirty: AtomicBool,
}

impl Default for MidiCoalescer {
    fn default() -> Self {
        Self::new()
    }
}

impl MidiCoalescer {
    pub fn new() -> Self {
        Self {
            cc_values: std::array::from_fn(|_| std::array::from_fn(|_| AtomicU16::new(0))),
            pitch_bend: std::array::from_fn(|_| AtomicU16::new(0)),
            has_dirty: AtomicBool::new(false),
        }
    }

    #[inline(always)]
    pub fn set_cc(&self, channel: u8, control: u8, value: u8) {
        if (channel as usize) < 16 && (control as usize) < 128 {
            let encoded = (value as u16) | 0x8000;
            self.cc_values[channel as usize][control as usize].store(encoded, Ordering::Release);
            self.has_dirty.store(true, Ordering::Release);
        }
    }

    #[inline(always)]
    pub fn set_pitch_bend(&self, channel: u8, value14: u16) {
        if (channel as usize) < 16 {
            let encoded = (value14 & 0x3FFF) | 0x8000;
            self.pitch_bend[channel as usize].store(encoded, Ordering::Release);
            self.has_dirty.store(true, Ordering::Release);
        }
    }

    pub fn drain_dirty(&self, out_cc: &mut Vec<(u8, u8, u8)>, out_pb: &mut Vec<(u8, u16)>) -> bool {
        if !self.has_dirty.swap(false, Ordering::AcqRel) {
            return false;
        }

        let mut found = false;
        for ch in 0..16 {
            for ctrl in 0..128 {
                let raw = self.cc_values[ch][ctrl].swap(0, Ordering::AcqRel);
                if raw & 0x8000 != 0 {
                    out_cc.push((ch as u8, ctrl as u8, (raw & 0x7F) as u8));
                    found = true;
                }
            }
            let raw_pb = self.pitch_bend[ch].swap(0, Ordering::AcqRel);
            if raw_pb & 0x8000 != 0 {
                out_pb.push((ch as u8, raw_pb & 0x3FFF));
                found = true;
            }
        }
        found
    }
}

pub enum AudioCommand {
    SetVolume {
        process: String,
        volume: f64,
        responder: Option<Sender<SetVolumeResult>>,
    },
    SetMute {
        process: String,
        muted: bool,
        responder: Option<Sender<SetMuteResult>>,
    },
    ToggleMute {
        process: String,
        responder: Option<Sender<SetMuteResult>>,
    },
    SetVolumeBatch {
        volume_map: HashMap<String, f64>,
        responder: Sender<HashMap<String, SetVolumeResult>>,
    },
    GetAudioStates {
        process_names: Vec<String>,
        remembered_states: HashMap<String, (f64, bool)>,
        responder: Sender<Vec<AudioState>>,
    },
    ListSessions {
        responder: Sender<Result<Vec<DetectedSession>>>,
    },
    SetTrackedProcesses {
        processes: Vec<String>,
    },
    InvalidateCache,
    ProcessCoalescedMidi,
    MidiDiscrete(RawMidiPacket),
    Shutdown,
}

struct SessionEntry {
    pid: u32,
    process_file: String,
    process_name: String,
    full_path: String,
    _session_control: IAudioSessionControl2,
    volume_control: ISimpleAudioVolume,
    meter: Option<IAudioMeterInformation>,
}

struct DeviceEndpointEntry {
    id: String,
    flow: String,
    volume_control: Option<IAudioEndpointVolume>,
    meter: Option<IAudioMeterInformation>,
    capture_client: Option<IAudioClient>,
}

impl Drop for DeviceEndpointEntry {
    fn drop(&mut self) {
        if let Some(ref client) = self.capture_client {
            unsafe {
                let _ = client.Stop();
            }
        }
    }
}

struct AudioWorkerContext {
    enumerator: Option<IMMDeviceEnumerator>,
    imm_notification_client: Option<IMMNotificationClient>,
    cached_session_manager: Option<IAudioSessionManager2>,
    cached_sessions: Vec<SessionEntry>,
    cached_devices: Vec<DeviceEndpointEntry>,
    pid_to_proc: HashMap<u32, (String, String, String)>,
    last_session_pids: Vec<u32>,
    coalescer: Arc<MidiCoalescer>,
    router: Arc<RwLock<Option<Arc<MidiRouter>>>>,
    learn: Arc<RwLock<Option<Arc<MidiLearnManager>>>>,
    app_handle: Arc<RwLock<Option<AppHandle>>>,
    selected_port_id: Arc<RwLock<Option<String>>>,
    tracked_processes: Vec<String>,
    last_emitted_states: HashMap<String, AudioState>,
    last_emitted_devices: HashMap<String, (f64, bool, f32)>,
    last_sound_instant: Option<Instant>,
    last_session_refresh: Instant,
}

impl AudioWorkerContext {
    fn new(
        coalescer: Arc<MidiCoalescer>,
        router: Arc<RwLock<Option<Arc<MidiRouter>>>>,
        learn: Arc<RwLock<Option<Arc<MidiLearnManager>>>>,
        app_handle: Arc<RwLock<Option<AppHandle>>>,
        selected_port_id: Arc<RwLock<Option<String>>>,
    ) -> Self {
        Self {
            enumerator: None,
            imm_notification_client: None,
            cached_session_manager: None,
            cached_sessions: Vec::new(),
            cached_devices: Vec::new(),
            pid_to_proc: HashMap::new(),
            last_session_pids: Vec::new(),
            coalescer,
            router,
            learn,
            app_handle,
            selected_port_id,
            tracked_processes: Vec::new(),
            last_emitted_states: HashMap::new(),
            last_emitted_devices: HashMap::new(),
            last_sound_instant: None,
            last_session_refresh: Instant::now(),
        }
    }

    fn init(&mut self, tx: Sender<AudioCommand>) {
        let enumerator: Result<IMMDeviceEnumerator> =
            unsafe { CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL) };

        if let Ok(enum_inst) = enumerator {
            let client_impl = AudioNotificationClient { tx };
            let client: INotificationClient = client_impl.into();
            if let Ok(imm_client) = client.cast::<IMMNotificationClient>() {
                unsafe {
                    let _ = enum_inst.RegisterEndpointNotificationCallback(&imm_client);
                }
                self.imm_notification_client = Some(imm_client);
            }
            self.enumerator = Some(enum_inst);
            self.refresh_device_endpoints();
        }
    }

    fn cleanup(&mut self) {
        if let (Some(enum_inst), Some(client)) = (&self.enumerator, &self.imm_notification_client) {
            unsafe {
                let _ = enum_inst.UnregisterEndpointNotificationCallback(client);
            }
        }
        self.imm_notification_client = None;
        self.cached_sessions.clear();
        self.cached_devices.clear();
        self.last_emitted_devices.clear();
        self.cached_session_manager = None;
        self.enumerator = None;
    }

    fn invalidate_cache(&mut self) {
        self.cached_session_manager = None;
        self.cached_sessions.clear();
        self.cached_devices.clear();
        self.last_emitted_devices.clear();
        self.last_session_pids.clear();
    }

    fn get_session_manager(&mut self) -> Result<IAudioSessionManager2> {
        if let Some(ref mgr) = self.cached_session_manager {
            return Ok(mgr.clone());
        }

        let enumerator = match self.enumerator.as_ref() {
            Some(e) => e.clone(),
            None => {
                let e: IMMDeviceEnumerator =
                    unsafe { CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL)? };
                self.enumerator = Some(e.clone());
                e
            }
        };

        let device: IMMDevice =
            unsafe { enumerator.GetDefaultAudioEndpoint(eRender, eConsole)? };
        let mgr: IAudioSessionManager2 = unsafe { device.Activate(CLSCTX_ALL, None)? };
        self.cached_session_manager = Some(mgr.clone());
        Ok(mgr)
    }

    fn query_process_info(&mut self, pid: u32) -> (String, String, String) {
        if pid == 0 {
            return (String::new(), String::new(), String::new());
        }

        if let Some(info) = self.pid_to_proc.get(&pid) {
            return info.clone();
        }

        let info = unsafe {
            let handle = match OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) {
                Ok(h) => h,
                Err(_) => return (String::new(), String::new(), String::new()),
            };

            let mut buf = [0u16; 1024];
            let mut len = buf.len() as u32;

            let res = if QueryFullProcessImageNameW(
                handle,
                PROCESS_NAME_WIN32,
                PWSTR(buf.as_mut_ptr()),
                &mut len,
            )
            .is_ok()
            {
                let full_path = String::from_utf16_lossy(&buf[..len as usize]);
                let file_name = Path::new(&full_path)
                    .file_name()
                    .and_then(|s| s.to_str())
                    .unwrap_or("")
                    .to_string();
                let process_name = file_name.trim_end_matches(".exe").to_string();
                (file_name, process_name, full_path)
            } else {
                (String::new(), String::new(), String::new())
            };

            let _ = CloseHandle(handle);
            res
        };

        if !info.0.is_empty() {
            self.pid_to_proc.insert(pid, info.clone());
        }

        info
    }

    fn refresh_sessions(&mut self) -> Result<()> {
        let mgr = self.get_session_manager()?;
        let enumerator: IAudioSessionEnumerator = unsafe { mgr.GetSessionEnumerator()? };
        let count = unsafe { enumerator.GetCount()? };

        let mut new_sessions = Vec::with_capacity(count as usize);
        let mut current_pids = Vec::with_capacity(count as usize);

        for i in 0..count {
            let control: IAudioSessionControl = match unsafe { enumerator.GetSession(i) } {
                Ok(c) => c,
                Err(_) => continue,
            };

            let control2 = match control.cast::<IAudioSessionControl2>() {
                Ok(c2) => c2,
                Err(_) => continue,
            };

            let pid = match unsafe { control2.GetProcessId() } {
                Ok(p) => p,
                Err(_) => continue,
            };

            if pid == 0 {
                continue;
            }

            let (file_name, process_name, full_path) = self.query_process_info(pid);
            if file_name.is_empty() {
                continue;
            }

            let volume_control = match control.cast::<ISimpleAudioVolume>() {
                Ok(v) => v,
                Err(_) => continue,
            };

            let meter = control.cast::<IAudioMeterInformation>().ok();

            current_pids.push(pid);
            new_sessions.push(SessionEntry {
                pid,
                process_file: file_name,
                process_name,
                full_path,
                _session_control: control2,
                volume_control,
                meter,
            });
        }

        // Invalidate closed PIDs from cache when session set changes
        if current_pids != self.last_session_pids {
            self.pid_to_proc.retain(|pid, _| current_pids.contains(pid));
            self.last_session_pids = current_pids;
        }

        self.cached_sessions = new_sessions;
        Ok(())
    }

    fn set_session_volume(&mut self, process_or_name: &str, volume: f64) -> SetVolumeResult {
        let normalized = process_or_name.trim().to_lowercase();
        let is_master = normalized == "master" || normalized == "system volume";

        if is_master {
            let _ = set_master_volume(volume);
            let actual_vol = get_master_volume().unwrap_or(volume);
            let is_muted = get_master_mute().unwrap_or(false);
            return SetVolumeResult {
                success: true,
                volume: actual_vol,
                process: "master".to_string(),
                muted: is_muted,
                updated_count: 1,
                has_audio_session: true,
            };
        }

        let scalar = (volume / 100.0).clamp(0.0, 1.0) as f32;
        let target_exe = if normalized.ends_with(".exe") {
            normalized.clone()
        } else {
            format!("{}.exe", normalized)
        };

        let mut updated = 0;
        let mut any_muted = false;

        // Try fast path with current cached sessions
        for s in &self.cached_sessions {
            let file_lower = s.process_file.to_lowercase();
            let name_lower = s.process_name.to_lowercase();

            if file_lower == normalized || name_lower == normalized || file_lower == target_exe {
                if unsafe { s.volume_control.SetMasterVolume(scalar, std::ptr::null()) }.is_ok() {
                    updated += 1;
                }
                if let Ok(m) = unsafe { s.volume_control.GetMute() } {
                    if m.as_bool() {
                        any_muted = true;
                    }
                }
            }
        }

        // If target process was not found in cache, refresh sessions once and retry
        if updated == 0 && self.refresh_sessions().is_ok() {
            for s in &self.cached_sessions {
                let file_lower = s.process_file.to_lowercase();
                let name_lower = s.process_name.to_lowercase();

                if file_lower == normalized || name_lower == normalized || file_lower == target_exe {
                    if unsafe { s.volume_control.SetMasterVolume(scalar, std::ptr::null()) }.is_ok() {
                        updated += 1;
                    }
                    if let Ok(m) = unsafe { s.volume_control.GetMute() } {
                        if m.as_bool() {
                            any_muted = true;
                        }
                    }
                }
            }
        }

        SetVolumeResult {
            success: true,
            volume: volume.clamp(0.0, 100.0),
            process: process_or_name.to_string(),
            muted: any_muted,
            updated_count: updated,
            has_audio_session: updated > 0,
        }
    }

    fn set_session_mute(&mut self, process_or_name: &str, muted: bool) -> SetMuteResult {
        let normalized = process_or_name.trim().to_lowercase();
        let is_master = normalized == "master" || normalized == "system volume";

        if is_master {
            let _ = set_master_mute(muted);
            let vol = get_master_volume().unwrap_or(100.0);
            return SetMuteResult {
                success: true,
                muted,
                process: "master".to_string(),
                volume: if muted { 0.0 } else { vol },
                updated_count: 1,
                has_audio_session: true,
            };
        }

        let mut updated = 0;
        let mut last_vol = 100.0;
        let target_exe = if normalized.ends_with(".exe") {
            normalized.clone()
        } else {
            format!("{}.exe", normalized)
        };

        for s in &self.cached_sessions {
            let file_lower = s.process_file.to_lowercase();
            let name_lower = s.process_name.to_lowercase();

            let matches = file_lower == normalized || name_lower == normalized || file_lower == target_exe;
            if matches && unsafe { s.volume_control.SetMute(BOOL::from(muted), std::ptr::null()) }.is_ok() {
                updated += 1;
                if let Ok(v) = unsafe { s.volume_control.GetMasterVolume() } {
                    last_vol = (v as f64 * 100.0).clamp(0.0, 100.0);
                }
            }
        }

        if updated == 0 && self.refresh_sessions().is_ok() {
            for s in &self.cached_sessions {
                let file_lower = s.process_file.to_lowercase();
                let name_lower = s.process_name.to_lowercase();

                let matches = file_lower == normalized || name_lower == normalized || file_lower == target_exe;
                if matches && unsafe { s.volume_control.SetMute(BOOL::from(muted), std::ptr::null()) }.is_ok() {
                    updated += 1;
                    if let Ok(v) = unsafe { s.volume_control.GetMasterVolume() } {
                        last_vol = (v as f64 * 100.0).clamp(0.0, 100.0);
                    }
                }
            }
        }

        SetMuteResult {
            success: true,
            muted,
            process: process_or_name.to_string(),
            volume: if muted { 0.0 } else { last_vol },
            updated_count: updated,
            has_audio_session: updated > 0,
        }
    }

    fn toggle_session_mute(&mut self, process_or_name: &str) -> SetMuteResult {
        let normalized = process_or_name.trim().to_lowercase();
        let is_master = normalized == "master" || normalized == "system volume";

        if is_master {
            let current = get_master_mute().unwrap_or(false);
            return self.set_session_mute("master", !current);
        }

        if self.cached_sessions.is_empty() {
            let _ = self.refresh_sessions();
        }

        let target_exe = if normalized.ends_with(".exe") {
            normalized.clone()
        } else {
            format!("{}.exe", normalized)
        };

        let found_muted = self
            .cached_sessions
            .iter()
            .find(|s| {
                let f = s.process_file.to_lowercase();
                let n = s.process_name.to_lowercase();
                f == normalized || n == normalized || f == target_exe
            })
            .and_then(|s| unsafe { s.volume_control.GetMute().ok() })
            .map(|m| m.as_bool());

        let current_muted = match found_muted {
            Some(m) => m,
            None => {
                let _ = self.refresh_sessions();
                self.cached_sessions
                    .iter()
                    .find(|s| {
                        let f = s.process_file.to_lowercase();
                        let n = s.process_name.to_lowercase();
                        f == normalized || n == normalized || f == target_exe
                    })
                    .and_then(|s| unsafe { s.volume_control.GetMute().ok() })
                    .map(|m| m.as_bool())
                    .unwrap_or(false)
            }
        };

        self.set_session_mute(process_or_name, !current_muted)
    }

    fn set_sessions_volume_batch(
        &mut self,
        volume_map: &HashMap<String, f64>,
    ) -> HashMap<String, SetVolumeResult> {
        let mut results = HashMap::new();
        let mut normalized_targets: HashMap<String, (String, f32)> = HashMap::new();

        for (name, vol) in volume_map {
            let norm = name.trim().to_lowercase();
            if norm == "master" || norm == "system volume" {
                let res = self.set_session_volume(name, *vol);
                results.insert(norm, res);
            } else {
                let scalar = (*vol / 100.0).clamp(0.0, 1.0) as f32;
                normalized_targets.insert(norm, (name.clone(), scalar));
            }
        }

        if normalized_targets.is_empty() {
            return results;
        }

        let mut updated_counts: HashMap<String, usize> = HashMap::new();
        let mut any_muteds: HashMap<String, bool> = HashMap::new();

        let _ = self.refresh_sessions();

        for s in &self.cached_sessions {
            let proc_file_lower = s.process_file.to_lowercase();
            let proc_name_lower = s.process_name.to_lowercase();

            for (target_norm, (_original_name, scalar)) in &normalized_targets {
                let target_exe = if target_norm.ends_with(".exe") {
                    target_norm.clone()
                } else {
                    format!("{}.exe", target_norm)
                };

                if proc_file_lower == *target_norm
                    || proc_name_lower == *target_norm
                    || proc_file_lower == target_exe
                {
                    if unsafe { s.volume_control.SetMasterVolume(*scalar, std::ptr::null()) }.is_ok() {
                        *updated_counts.entry(target_norm.clone()).or_insert(0) += 1;
                    }
                    if let Ok(m) = unsafe { s.volume_control.GetMute() } {
                        if m.as_bool() {
                            any_muteds.insert(target_norm.clone(), true);
                        }
                    }
                }
            }
        }

        for (target_norm, (original_name, scalar)) in normalized_targets {
            let updated = updated_counts.get(&target_norm).copied().unwrap_or(0);
            let muted = any_muteds.get(&target_norm).copied().unwrap_or(false);
            results.insert(
                target_norm,
                SetVolumeResult {
                    success: true,
                    volume: (scalar as f64 * 100.0).clamp(0.0, 100.0),
                    process: original_name,
                    muted,
                    updated_count: updated,
                    has_audio_session: updated > 0,
                },
            );
        }

        results
    }

    fn list_detected_sessions(&mut self) -> Result<Vec<DetectedSession>> {
        if self.cached_sessions.is_empty() || self.last_session_refresh.elapsed() >= Duration::from_millis(2500) {
            self.refresh_sessions()?;
            self.last_session_refresh = Instant::now();
        }
        let mut list = Vec::with_capacity(self.cached_sessions.len());

        for s in &self.cached_sessions {
            let volume = unsafe { s.volume_control.GetMasterVolume().unwrap_or(1.0) } as f64 * 100.0;
            let muted = unsafe { s.volume_control.GetMute().map(|m| m.as_bool()).unwrap_or(false) };
            let peak = s
                .meter
                .as_ref()
                .and_then(|m| unsafe { m.GetPeakValue().ok() })
                .unwrap_or(0.0)
                .clamp(0.0, 1.0);

            list.push(DetectedSession {
                pid: s.pid,
                process: s.process_file.clone(),
                process_name: s.process_name.clone(),
                path: s.full_path.clone(),
                volume: volume.clamp(0.0, 100.0),
                muted,
                peak,
            });
        }

        Ok(list)
    }

    fn get_audio_states(
        &mut self,
        process_names: &[String],
        remembered_states: &HashMap<String, (f64, bool)>,
    ) -> Vec<AudioState> {
        if self.cached_sessions.is_empty() {
            let _ = self.refresh_sessions();
            self.last_session_refresh = Instant::now();
        }

        let mut map: HashMap<String, (f64, bool, f32, usize)> = HashMap::new();
        for s in &self.cached_sessions {
            let volume = unsafe { s.volume_control.GetMasterVolume().unwrap_or(1.0) } as f64 * 100.0;
            let muted = unsafe { s.volume_control.GetMute().map(|m| m.as_bool()).unwrap_or(false) };
            let peak = s
                .meter
                .as_ref()
                .and_then(|m| unsafe { m.GetPeakValue().ok() })
                .unwrap_or(0.0)
                .clamp(0.0, 1.0);

            let key = s.process_file.to_lowercase();
            let entry = map.entry(key).or_insert((volume, muted, peak, 0));
            entry.3 += 1;
            if peak > entry.2 {
                entry.2 = peak;
            }
        }

        let mut result = Vec::new();

        for name in process_names {
            let lower = name.trim().to_lowercase();
            if lower == "master" || lower == "system volume" {
                let vol = get_master_volume().unwrap_or(100.0);
                let muted = get_master_mute().unwrap_or(false);
                let peak = get_master_peak();
                result.push(AudioState {
                    process: "master".to_string(),
                    volume: if muted { 0.0 } else { vol },
                    muted,
                    peak,
                    peak_level: peak,
                    has_audio_session: true,
                    session_count: 1,
                });
                continue;
            }

            let exe_lower = if lower.ends_with(".exe") {
                lower.clone()
            } else {
                format!("{}.exe", lower)
            };

            if let Some(&(vol, muted, peak, count)) = map.get(&exe_lower).or_else(|| map.get(&lower)) {
                result.push(AudioState {
                    process: name.clone(),
                    volume: if muted { 0.0 } else { vol },
                    muted,
                    peak,
                    peak_level: peak,
                    has_audio_session: true,
                    session_count: count,
                });
            } else if let Some(&(rem_vol, rem_muted)) =
                remembered_states.get(&lower).or_else(|| remembered_states.get(&exe_lower))
            {
                result.push(AudioState {
                    process: name.clone(),
                    volume: if rem_muted { 0.0 } else { rem_vol },
                    muted: rem_muted,
                    peak: 0.0,
                    peak_level: 0.0,
                    has_audio_session: false,
                    session_count: 0,
                });
            } else {
                result.push(AudioState {
                    process: name.clone(),
                    volume: 100.0,
                    muted: false,
                    peak: 0.0,
                    peak_level: 0.0,
                    has_audio_session: false,
                    session_count: 0,
                });
            }
        }

        result
    }

    fn drain_and_apply_coalesced_midi(&mut self) {
        let mut dirty_cc = Vec::new();
        let mut dirty_pb = Vec::new();

        if !self.coalescer.drain_dirty(&mut dirty_cc, &mut dirty_pb) {
            return;
        }

        let router_opt = self.router.read().clone();
        let learn_opt = self.learn.read().clone();
        let app_opt = self.app_handle.read().clone();
        let port_id = self.selected_port_id.read().clone();

        for (channel, control, value) in dirty_cc {
            let normalized_value = ((value as f64 / 127.0) * 1000.0).round() / 10.0;

            // 1. WASAPI Volume Adjustment and HUD callback
            if let Some(ref router) = router_opt {
                if let Some(target) = router.get_target_for_cc(channel, control) {
                    let _ = self.set_session_volume(&target.process, normalized_value);
                    router.notify_hud(&target, normalized_value);
                }
            }

            let parsed = MidiParsedMessage::ControlChange {
                channel,
                control,
                value,
                normalized_value,
            };

            // 2. MIDI Learn handling (runs in worker, NOT in midir callback)
            if let (Some(ref learn), Some(ref app)) = (&learn_opt, &app_opt) {
                if let Some(learned) = learn.process_message(&parsed) {
                    let _ = app.emit("midi:learned", learned);
                }
            }

            // 3. Emit message to Tauri frontend for WebMIDI compatibility & UI
            if let Some(ref app) = app_opt {
                let payload = json!({
                    "raw": [0xB0 | channel, control, value],
                    "parsed": parsed,
                    "portId": port_id
                });
                let _ = app.emit("midi:message", payload);
            }
        }

        for (channel, value14) in dirty_pb {
            let normalized_value = ((value14 as f64 / 16383.0) * 1000.0).round() / 10.0;

            if let Some(ref router) = router_opt {
                if let Some(target) = router.get_target_for_pitch_bend(channel) {
                    let _ = self.set_session_volume(&target.process, normalized_value);
                    router.notify_hud(&target, normalized_value);
                }
            }

            let parsed = MidiParsedMessage::PitchBend {
                channel,
                value: value14,
                normalized_value,
            };

            if let (Some(ref learn), Some(ref app)) = (&learn_opt, &app_opt) {
                if let Some(learned) = learn.process_message(&parsed) {
                    let _ = app.emit("midi:learned", learned);
                }
            }

            if let Some(ref app) = app_opt {
                let lsb = (value14 & 0x7F) as u8;
                let msb = ((value14 >> 7) & 0x7F) as u8;
                let payload = json!({
                    "raw": [0xE0 | channel, lsb, msb],
                    "parsed": parsed,
                    "portId": port_id
                });
                let _ = app.emit("midi:message", payload);
            }
        }
    }

    fn process_discrete_midi(&mut self, packet: RawMidiPacket) {
        let bytes = &packet.bytes[..packet.len as usize];
        let parsed = parse_midi_message(bytes);

        let learn_opt = self.learn.read().clone();
        let app_opt = self.app_handle.read().clone();
        let port_id = self.selected_port_id.read().clone();

        if let (Some(ref p), Some(ref learn), Some(ref app)) = (&parsed, &learn_opt, &app_opt) {
            if let Some(learned) = learn.process_message(p) {
                let _ = app.emit("midi:learned", learned);
            }
        }

        if let Some(ref app) = app_opt {
            let payload = json!({
                "raw": bytes,
                "parsed": parsed,
                "portId": port_id
            });
            let _ = app.emit("midi:message", payload);
        }
    }

    fn set_tracked_processes(&mut self, processes: Vec<String>) {
        self.tracked_processes = processes;
    }

    fn collect_tracked_targets(&self) -> Vec<String> {
        let mut set = std::collections::HashSet::new();
        set.insert("master".to_string());

        for p in &self.tracked_processes {
            let norm = p.trim().to_lowercase();
            if !norm.is_empty() {
                set.insert(norm);
            }
        }

        if let Some(ref router) = *self.router.read() {
            for target in router.get_all_targets() {
                let norm = target.process.trim().to_lowercase();
                if !norm.is_empty() {
                    set.insert(norm);
                }
            }
        }

        for s in &self.cached_sessions {
            let file_norm = s.process_file.trim().to_lowercase();
            if !file_norm.is_empty() {
                set.insert(file_norm);
            }
            let name_norm = s.process_name.trim().to_lowercase();
            if !name_norm.is_empty() {
                set.insert(name_norm);
            }
        }

        set.into_iter().collect()
    }

    fn sample_states(&mut self, is_ui_visible: bool, targets: &[String]) -> (Vec<AudioState>, bool) {
        let mut session_metrics: HashMap<String, (f64, bool, f32, usize)> = HashMap::new();
        let mut has_sound = false;

        for s in &self.cached_sessions {
            let volume = unsafe { s.volume_control.GetMasterVolume().unwrap_or(1.0) } as f64 * 100.0;
            let muted = unsafe { s.volume_control.GetMute().map(|m| m.as_bool()).unwrap_or(false) };
            let peak = if is_ui_visible {
                s.meter
                    .as_ref()
                    .and_then(|m| unsafe { m.GetPeakValue().ok() })
                    .unwrap_or(0.0)
                    .clamp(0.0, 1.0)
            } else {
                0.0
            };

            if peak > SILENCE_PEAK_THRESHOLD {
                has_sound = true;
            }

            let key_file = s.process_file.to_lowercase();
            let entry = session_metrics.entry(key_file).or_insert((volume, muted, peak, 0));
            entry.3 += 1;
            if peak > entry.2 {
                entry.2 = peak;
            }

            let key_name = s.process_name.to_lowercase();
            if key_name != s.process_file.to_lowercase() {
                let entry_name = session_metrics.entry(key_name).or_insert((volume, muted, peak, 0));
                entry_name.3 += 1;
                if peak > entry_name.2 {
                    entry_name.2 = peak;
                }
            }
        }

        let mut results = Vec::with_capacity(targets.len());

        for target in targets {
            let lower = target.trim().to_lowercase();
            if lower.is_empty() {
                continue;
            }

            if lower == "master" || lower == "system volume" {
                let vol = get_master_volume().unwrap_or(100.0);
                let muted = get_master_mute().unwrap_or(false);
                let peak = if is_ui_visible { get_master_peak() } else { 0.0 };
                if peak > SILENCE_PEAK_THRESHOLD {
                    has_sound = true;
                }
                results.push(AudioState {
                    process: "master".to_string(),
                    volume: if muted { 0.0 } else { vol },
                    muted,
                    peak,
                    peak_level: peak,
                    has_audio_session: true,
                    session_count: 1,
                });
                continue;
            }

            let exe_lower = if lower.ends_with(".exe") {
                lower.clone()
            } else {
                format!("{}.exe", lower)
            };

            if let Some(&(vol, muted, peak, count)) = session_metrics.get(&exe_lower).or_else(|| session_metrics.get(&lower)) {
                results.push(AudioState {
                    process: target.clone(),
                    volume: if muted { 0.0 } else { vol },
                    muted,
                    peak,
                    peak_level: peak,
                    has_audio_session: true,
                    session_count: count,
                });
            } else {
                results.push(AudioState {
                    process: target.clone(),
                    volume: 100.0,
                    muted: false,
                    peak: 0.0,
                    peak_level: 0.0,
                    has_audio_session: false,
                    session_count: 0,
                });
            }
        }

        (results, has_sound)
    }

    fn refresh_device_endpoints(&mut self) {
        let enumerator = match self.enumerator.as_ref() {
            Some(e) => e.clone(),
            None => {
                self.cached_devices.clear();
                return;
            }
        };

        let collection = match unsafe { enumerator.EnumAudioEndpoints(eAll, DEVICE_STATE_ACTIVE) } {
            Ok(c) => c,
            Err(_) => return,
        };

        let count = unsafe { collection.GetCount().unwrap_or(0) };
        let mut active_devices = Vec::with_capacity(count as usize);
        for i in 0..count {
            let device = match unsafe { collection.Item(i) } {
                Ok(d) => d,
                Err(_) => continue,
            };

            let id = unsafe {
                match device.GetId() {
                    Ok(raw_id) => {
                        let s = raw_id.to_string().unwrap_or_default();
                        CoTaskMemFree(Some(raw_id.as_ptr() as *const _));
                        s
                    }
                    Err(_) => continue,
                }
            };

            if id.is_empty() {
                continue;
            }

            active_devices.push((id, device));
        }

        // Skip tearing down active capture streams if the endpoint list is unchanged.
        if !self.cached_devices.is_empty()
            && self.cached_devices.len() == active_devices.len()
            && self
                .cached_devices
                .iter()
                .zip(active_devices.iter())
                .all(|(existing, (id, _))| existing.id == *id)
        {
            return;
        }

        self.cached_devices.clear();

        for (id, device) in active_devices {
            let flow = if let Ok(endpoint) = device.cast::<IMMEndpoint>() {
                if let Ok(flow_val) = unsafe { endpoint.GetDataFlow() } {
                    if flow_val == eCapture {
                        "input"
                    } else {
                        "output"
                    }
                } else {
                    "output"
                }
            } else {
                "output"
            };

            let volume_control =
                unsafe { device.Activate::<IAudioEndpointVolume>(CLSCTX_ALL, None).ok() };
            let meter =
                unsafe { device.Activate::<IAudioMeterInformation>(CLSCTX_ALL, None).ok() };

            // On Windows, capture endpoint IAudioMeterInformation::GetPeakValue() returns 0.0
            // unless an audio client stream is open on the endpoint.
            let capture_client = if flow == "input" {
                unsafe {
                    device
                        .Activate::<IAudioClient>(CLSCTX_ALL, None)
                        .ok()
                        .and_then(|client| {
                            let mix_fmt = client.GetMixFormat().ok()?;
                            let init_res = client.Initialize(
                                AUDCLNT_SHAREMODE_SHARED,
                                0,
                                1_000_000, // 100 ms in 100-ns units
                                0,
                                mix_fmt,
                                None,
                            );
                            CoTaskMemFree(Some(mix_fmt as *const _));
                            init_res.ok()?;
                            client.Start().ok()?;
                            Some(client)
                        })
                }
            } else {
                None
            };

            self.cached_devices.push(DeviceEndpointEntry {
                id,
                flow: flow.to_string(),
                volume_control,
                meter,
                capture_client,
            });
        }
    }

    fn sample_device_states(
        &mut self,
        is_ui_visible: bool,
    ) -> (Vec<serde_json::Value>, bool) {
        if self.cached_devices.is_empty() {
            self.refresh_device_endpoints();
        }

        let mut results = Vec::with_capacity(self.cached_devices.len());
        let mut has_sound = false;

        for dev in &self.cached_devices {
            let mut volume = 100.0f64;
            let mut muted = false;
            if let Some(ref vc) = dev.volume_control {
                if let Ok(v) = unsafe { vc.GetMasterVolumeLevelScalar() } {
                    volume = (v as f64 * 100.0).clamp(0.0, 100.0);
                }
                if let Ok(m) = unsafe { vc.GetMute() } {
                    muted = m.as_bool();
                }
            }

            let peak = if is_ui_visible && !muted {
                dev.meter
                    .as_ref()
                    .and_then(|m| unsafe { m.GetPeakValue().ok() })
                    .unwrap_or(0.0)
                    .clamp(0.0, 1.0)
            } else {
                0.0
            };

            if peak > SILENCE_PEAK_THRESHOLD {
                has_sound = true;
            }

            results.push(json!({
                "id": dev.id,
                "flow": dev.flow,
                "volume": volume,
                "muted": muted,
                "peak": peak,
                "peakLevel": peak
            }));
        }

        (results, has_sound)
    }

    fn tick_audio_state_sampling(&mut self) -> Duration {
        if self.last_session_refresh.elapsed() >= Duration::from_millis(2500) {
            let _ = self.refresh_sessions();
            self.refresh_device_endpoints();
            self.last_session_refresh = Instant::now();
        }

        let is_ui_visible = is_window_visible();

        let targets = self.collect_tracked_targets();
        let (current_states, has_app_sound) = self.sample_states(is_ui_visible, &targets);
        let (current_devices, has_device_sound) = self.sample_device_states(is_ui_visible);
        let has_active_sound = has_app_sound || has_device_sound;

        if has_active_sound {
            self.last_sound_instant = Some(Instant::now());
        }

        let mut diff = Vec::new();
        for state in current_states {
            let key = state.process.to_lowercase();
            let is_changed = match self.last_emitted_states.get(&key) {
                None => true,
                Some(prev) => {
                    (state.volume - prev.volume).abs() >= VOLUME_CHANGE_THRESHOLD
                        || state.muted != prev.muted
                        || state.has_audio_session != prev.has_audio_session
                        || (is_ui_visible && peak_diff_exceeds_threshold(state.peak, prev.peak))
                }
            };

            if is_changed {
                self.last_emitted_states.insert(key, state.clone());
                diff.push(state);
            }
        }

        let mut device_diff = Vec::new();
        for dev in current_devices {
            let id = dev.get("id").and_then(|v| v.as_str()).unwrap_or_default().to_string();
            if id.is_empty() {
                continue;
            }
            let volume = dev.get("volume").and_then(|v| v.as_f64()).unwrap_or(0.0);
            let muted = dev.get("muted").and_then(|v| v.as_bool()).unwrap_or(false);
            let peak = dev.get("peak").and_then(|v| v.as_f64()).unwrap_or(0.0) as f32;

            let is_changed = match self.last_emitted_devices.get(&id) {
                None => true,
                Some(&(prev_vol, prev_muted, prev_peak)) => {
                    (volume - prev_vol).abs() >= VOLUME_CHANGE_THRESHOLD
                        || muted != prev_muted
                        || (is_ui_visible && peak_diff_exceeds_threshold(peak, prev_peak))
                }
            };

            if is_changed {
                self.last_emitted_devices.insert(id, (volume, muted, peak));
                device_diff.push(dev);
            }
        }

        if !diff.is_empty() || !device_diff.is_empty() {
            if let Some(ref app) = *self.app_handle.read() {
                let _ = app.emit(
                    "audio:state-changed",
                    json!({
                        "changed": diff,
                        "devices": device_diff,
                        "is_full": false
                    }),
                );
            }
        }

        if !is_ui_visible {
            Duration::from_millis(SAMPLING_INTERVAL_HIDDEN_MS)
        } else if has_active_sound
            || self
                .last_sound_instant
                .map(|t| t.elapsed() < Duration::from_millis(600))
                .unwrap_or(false)
        {
            Duration::from_millis(SAMPLING_INTERVAL_ACTIVE_MS)
        } else {
            Duration::from_millis(SAMPLING_INTERVAL_SILENT_MS)
        }
    }

    fn emit_full_state_snapshot(&mut self) {
        let is_ui_visible = is_window_visible();

        let targets = self.collect_tracked_targets();
        let (current_states, _) = self.sample_states(is_ui_visible, &targets);
        let (current_devices, _) = self.sample_device_states(is_ui_visible);

        self.last_emitted_states.clear();
        for s in &current_states {
            self.last_emitted_states.insert(s.process.to_lowercase(), s.clone());
        }

        self.last_emitted_devices.clear();
        for dev in &current_devices {
            if let Some(id) = dev.get("id").and_then(|v| v.as_str()) {
                let volume = dev.get("volume").and_then(|v| v.as_f64()).unwrap_or(0.0);
                let muted = dev.get("muted").and_then(|v| v.as_bool()).unwrap_or(false);
                let peak = dev.get("peak").and_then(|v| v.as_f64()).unwrap_or(0.0) as f32;
                self.last_emitted_devices.insert(id.to_string(), (volume, muted, peak));
            }
        }

        if let Some(ref app) = *self.app_handle.read() {
            let _ = app.emit(
                "audio:state-changed",
                json!({
                    "changed": current_states,
                    "devices": current_devices,
                    "is_full": true
                }),
            );
        }
    }
}

fn dispatch_audio_command(ctx: &mut AudioWorkerContext, cmd: AudioCommand) {
    match cmd {
        AudioCommand::SetVolume {
            process,
            volume,
            responder,
        } => {
            let res = ctx.set_session_volume(&process, volume);
            if let Some(sender) = responder {
                let _ = sender.send(res);
            }
        }
        AudioCommand::SetMute {
            process,
            muted,
            responder,
        } => {
            let res = ctx.set_session_mute(&process, muted);
            if let Some(sender) = responder {
                let _ = sender.send(res);
            }
        }
        AudioCommand::ToggleMute { process, responder } => {
            let res = ctx.toggle_session_mute(&process);
            if let Some(sender) = responder {
                let _ = sender.send(res);
            }
        }
        AudioCommand::SetVolumeBatch {
            volume_map,
            responder,
        } => {
            let res = ctx.set_sessions_volume_batch(&volume_map);
            let _ = responder.send(res);
        }
        AudioCommand::GetAudioStates {
            process_names,
            remembered_states,
            responder,
        } => {
            let res = ctx.get_audio_states(&process_names, &remembered_states);
            let _ = responder.send(res);
        }
        AudioCommand::ListSessions { responder } => {
            let res = ctx.list_detected_sessions();
            let _ = responder.send(res);
        }
        AudioCommand::SetTrackedProcesses { processes } => {
            ctx.set_tracked_processes(processes);
            ctx.emit_full_state_snapshot();
        }
        AudioCommand::InvalidateCache => {
            ctx.invalidate_cache();
            let _ = ctx.refresh_sessions();
            ctx.emit_full_state_snapshot();
        }
        AudioCommand::ProcessCoalescedMidi => {
            ctx.drain_and_apply_coalesced_midi();
        }
        AudioCommand::MidiDiscrete(packet) => {
            ctx.process_discrete_midi(packet);
        }
        AudioCommand::Shutdown => {}
    }
}

pub struct AudioWorker {
    command_tx: Sender<AudioCommand>,
    coalescer: Arc<MidiCoalescer>,
    thread_handle: Mutex<Option<JoinHandle<()>>>,
    router: Arc<RwLock<Option<Arc<MidiRouter>>>>,
    learn: Arc<RwLock<Option<Arc<MidiLearnManager>>>>,
    app_handle: Arc<RwLock<Option<AppHandle>>>,
    selected_port_id: Arc<RwLock<Option<String>>>,
}

impl AudioWorker {
    pub fn start() -> Self {
        let (tx, rx): (Sender<AudioCommand>, Receiver<AudioCommand>) = bounded(2048);
        let coalescer = Arc::new(MidiCoalescer::new());
        let router = Arc::new(RwLock::new(None));
        let learn = Arc::new(RwLock::new(None));
        let app_handle = Arc::new(RwLock::new(None));
        let selected_port_id = Arc::new(RwLock::new(None));

        let coalescer_clone = Arc::clone(&coalescer);
        let router_clone = Arc::clone(&router);
        let learn_clone = Arc::clone(&learn);
        let app_handle_clone = Arc::clone(&app_handle);
        let selected_port_id_clone = Arc::clone(&selected_port_id);
        let tx_for_worker = tx.clone();

        let handle = std::thread::Builder::new()
            .name("faderdeck-audio-worker".to_string())
            .spawn(move || {
                unsafe {
                    let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
                }

                let mut ctx = AudioWorkerContext::new(
                    coalescer_clone,
                    router_clone,
                    learn_clone,
                    app_handle_clone,
                    selected_port_id_clone,
                );

                ctx.init(tx_for_worker);

                let mut next_timeout = Duration::from_millis(SAMPLING_INTERVAL_SILENT_MS);

                loop {
                    match rx.recv_timeout(next_timeout) {
                        Ok(AudioCommand::Shutdown) => break,
                        Ok(cmd) => {
                            dispatch_audio_command(&mut ctx, cmd);
                            let mut should_shutdown = false;
                            while let Ok(pending) = rx.try_recv() {
                                if matches!(pending, AudioCommand::Shutdown) {
                                    should_shutdown = true;
                                    break;
                                }
                                dispatch_audio_command(&mut ctx, pending);
                            }
                            if should_shutdown {
                                break;
                            }
                        }
                        Err(crossbeam_channel::RecvTimeoutError::Timeout) => {}
                        Err(crossbeam_channel::RecvTimeoutError::Disconnected) => break,
                    }

                    next_timeout = ctx.tick_audio_state_sampling();
                }

                ctx.cleanup();

                unsafe {
                    CoUninitialize();
                }
            })
            .expect("failed to spawn audio worker thread");

        Self {
            command_tx: tx,
            coalescer,
            thread_handle: Mutex::new(Some(handle)),
            router,
            learn,
            app_handle,
            selected_port_id,
        }
    }

    pub fn attach_midi(
        &self,
        router: Arc<MidiRouter>,
        learn: Arc<MidiLearnManager>,
        app_handle: AppHandle,
    ) {
        *self.router.write() = Some(router);
        *self.learn.write() = Some(learn);
        *self.app_handle.write() = Some(app_handle);
    }

    pub fn set_selected_port_id(&self, port_id: Option<String>) {
        *self.selected_port_id.write() = port_id;
    }

    pub fn set_session_volume(&self, process: &str, volume: f64) -> SetVolumeResult {
        let (tx, rx) = bounded(1);
        if self
            .command_tx
            .send(AudioCommand::SetVolume {
                process: process.to_string(),
                volume,
                responder: Some(tx),
            })
            .is_ok()
        {
            rx.recv_timeout(Duration::from_millis(500)).unwrap_or_else(|_| SetVolumeResult {
                success: false,
                volume,
                process: process.to_string(),
                muted: false,
                updated_count: 0,
                has_audio_session: false,
            })
        } else {
            SetVolumeResult {
                success: false,
                volume,
                process: process.to_string(),
                muted: false,
                updated_count: 0,
                has_audio_session: false,
            }
        }
    }

    pub fn set_session_mute(&self, process: &str, muted: bool) -> SetMuteResult {
        let (tx, rx) = bounded(1);
        if self
            .command_tx
            .send(AudioCommand::SetMute {
                process: process.to_string(),
                muted,
                responder: Some(tx),
            })
            .is_ok()
        {
            rx.recv_timeout(Duration::from_millis(500)).unwrap_or_else(|_| SetMuteResult {
                success: false,
                muted,
                process: process.to_string(),
                volume: 0.0,
                updated_count: 0,
                has_audio_session: false,
            })
        } else {
            SetMuteResult {
                success: false,
                muted,
                process: process.to_string(),
                volume: 0.0,
                updated_count: 0,
                has_audio_session: false,
            }
        }
    }

    pub fn toggle_session_mute(&self, process: &str) -> SetMuteResult {
        let (tx, rx) = bounded(1);
        if self
            .command_tx
            .send(AudioCommand::ToggleMute {
                process: process.to_string(),
                responder: Some(tx),
            })
            .is_ok()
        {
            rx.recv_timeout(Duration::from_millis(500)).unwrap_or_else(|_| SetMuteResult {
                success: false,
                muted: false,
                process: process.to_string(),
                volume: 0.0,
                updated_count: 0,
                has_audio_session: false,
            })
        } else {
            SetMuteResult {
                success: false,
                muted: false,
                process: process.to_string(),
                volume: 0.0,
                updated_count: 0,
                has_audio_session: false,
            }
        }
    }

    pub fn set_sessions_volume_batch(
        &self,
        volume_map: &HashMap<String, f64>,
    ) -> HashMap<String, SetVolumeResult> {
        let (tx, rx) = bounded(1);
        if self
            .command_tx
            .send(AudioCommand::SetVolumeBatch {
                volume_map: volume_map.clone(),
                responder: tx,
            })
            .is_ok()
        {
            rx.recv_timeout(Duration::from_millis(1000)).unwrap_or_default()
        } else {
            HashMap::new()
        }
    }

    pub fn list_detected_sessions(&self) -> Result<Vec<DetectedSession>> {
        let (tx, rx) = bounded(1);
        if self
            .command_tx
            .send(AudioCommand::ListSessions { responder: tx })
            .is_ok()
        {
            rx.recv_timeout(Duration::from_millis(1000))
                .map_err(|_| windows::core::Error::new(HRESULT(-1), "audio worker timeout"))?
        } else {
            Ok(Vec::new())
        }
    }

    pub fn get_audio_states(
        &self,
        process_names: &[String],
        remembered_states: &HashMap<String, (f64, bool)>,
    ) -> Vec<AudioState> {
        let (tx, rx) = bounded(1);
        if self
            .command_tx
            .send(AudioCommand::GetAudioStates {
                process_names: process_names.to_vec(),
                remembered_states: remembered_states.clone(),
                responder: tx,
            })
            .is_ok()
        {
            rx.recv_timeout(Duration::from_millis(1000)).unwrap_or_default()
        } else {
            Vec::new()
        }
    }

    pub fn invalidate_cache(&self) {
        let _ = self.command_tx.try_send(AudioCommand::InvalidateCache);
    }

    pub fn set_tracked_processes(&self, processes: Vec<String>) {
        let _ = self
            .command_tx
            .try_send(AudioCommand::SetTrackedProcesses { processes });
    }

    #[inline(always)]
    pub fn on_incoming_midi_bytes(&self, bytes: &[u8]) {
        if bytes.is_empty() {
            return;
        }

        // Filter MIDI Realtime bytes (0xF8 Timing Clock, 0xFE Active Sensing)
        if bytes.len() == 1 && (bytes[0] == 0xF8 || bytes[0] == 0xFE) {
            return;
        }

        let status = bytes[0];
        let msg_type = status & 0xF0;
        let channel = status & 0x0F;

        if msg_type == 0xB0 && bytes.len() >= 3 {
            let control = bytes[1];
            let value = bytes[2];
            if control < 128 && channel < 16 {
                self.coalescer.set_cc(channel, control, value);
                let _ = self.command_tx.try_send(AudioCommand::ProcessCoalescedMidi);
            }
        } else if msg_type == 0xE0 && bytes.len() >= 3 {
            let lsb = bytes[1] as u16;
            let msb = bytes[2] as u16;
            let value14 = (msb << 7) | lsb;
            if channel < 16 {
                self.coalescer.set_pitch_bend(channel, value14);
                let _ = self.command_tx.try_send(AudioCommand::ProcessCoalescedMidi);
            }
        } else {
            let mut packet = [0u8; 3];
            let len = bytes.len().min(3) as u8;
            packet[..len as usize].copy_from_slice(&bytes[..len as usize]);
            let _ = self.command_tx.try_send(AudioCommand::MidiDiscrete(RawMidiPacket {
                bytes: packet,
                len,
            }));
        }
    }

    pub fn shutdown(&self) {
        let _ = self.command_tx.send(AudioCommand::Shutdown);
        if let Some(handle) = self.thread_handle.lock().take() {
            let _ = handle.join();
        }
    }
}

static AUDIO_WORKER: LazyLock<AudioWorker> = LazyLock::new(AudioWorker::start);

pub fn get_audio_worker() -> &'static AudioWorker {
    &AUDIO_WORKER
}
