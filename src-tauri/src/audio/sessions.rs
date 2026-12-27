use super::types::{AudioState, SetMuteResult, SetVolumeResult};
use super::wasapi::get_default_render_device;
use super::worker::{get_audio_worker, DetectedSession};
use std::collections::HashMap;
use windows::core::Result;
use windows::Win32::Media::Audio::IAudioSessionManager2;
use windows::Win32::System::Com::CLSCTX_ALL;

pub fn invalidate_session_manager_cache() {
    get_audio_worker().invalidate_cache();
}

pub fn get_session_manager() -> Result<IAudioSessionManager2> {
    let device = get_default_render_device()?;
    unsafe { device.Activate(CLSCTX_ALL, None) }
}

pub fn list_detected_sessions() -> Result<Vec<DetectedSession>> {
    get_audio_worker().list_detected_sessions()
}

pub fn set_session_volume(process_or_name: &str, volume: f64) -> SetVolumeResult {
    get_audio_worker().set_session_volume(process_or_name, volume)
}

pub fn set_session_mute(process_or_name: &str, muted: bool) -> SetMuteResult {
    get_audio_worker().set_session_mute(process_or_name, muted)
}

pub fn toggle_session_mute(process_or_name: &str) -> SetMuteResult {
    get_audio_worker().toggle_session_mute(process_or_name)
}

pub fn set_sessions_volume_batch(
    volume_map: &HashMap<String, f64>,
) -> HashMap<String, SetVolumeResult> {
    get_audio_worker().set_sessions_volume_batch(volume_map)
}

pub fn get_audio_states(
    process_names: &[String],
    remembered_states: &HashMap<String, (f64, bool)>,
) -> Vec<AudioState> {
    get_audio_worker().get_audio_states(process_names, remembered_states)
}

pub fn set_tracked_audio_processes(processes: Vec<String>) {
    get_audio_worker().set_tracked_processes(processes);
}

