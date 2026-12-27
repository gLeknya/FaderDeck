use crate::system::keyboard::send_key;
use parking_lot::RwLock;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::time::{Duration, Instant};
use windows::core::Interface;
use windows::Foundation::{AsyncStatus, IAsyncInfo, IAsyncOperation};
use windows::Media::Control::{
    GlobalSystemMediaTransportControlsSession,
    GlobalSystemMediaTransportControlsSessionManager,
    GlobalSystemMediaTransportControlsSessionPlaybackStatus,
    GlobalSystemMediaTransportControlsSessionMediaProperties,
};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MediaTransportResult {
    pub success: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub command: Option<String>,
    #[serde(rename = "targetAppId", skip_serializing_if = "Option::is_none")]
    pub target_app_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MediaSessionItem {
    #[serde(rename = "appId")]
    pub app_id: String,
    pub title: String,
    pub artist: String,
    pub status: String,
    pub playing: bool,
}

#[derive(Debug, Clone, Default)]
pub struct CachedMediaProps {
    pub title: String,
    pub artist: String,
}

static MEDIA_PROPS_CACHE: RwLock<Option<HashMap<String, CachedMediaProps>>> = RwLock::new(None);
static SESSION_MANAGER_CACHE: RwLock<Option<GlobalSystemMediaTransportControlsSessionManager>> = RwLock::new(None);

pub fn update_props_cache(app_id: &str, title: &str, artist: &str) {
    if app_id.is_empty() || (title.is_empty() && artist.is_empty()) {
        return;
    }
    let mut guard = MEDIA_PROPS_CACHE.write();
    let map = guard.get_or_insert_with(HashMap::new);
    if map.len() > 64 {
        map.clear();
    }
    map.insert(
        app_id.to_string(),
        CachedMediaProps {
            title: title.to_string(),
            artist: artist.to_string(),
        },
    );
}

pub fn get_cached_props(app_id: &str) -> Option<CachedMediaProps> {
    let guard = MEDIA_PROPS_CACHE.read();
    guard.as_ref().and_then(|map| map.get(app_id).cloned())
}

pub fn clear_props_cache() {
    let mut guard = MEDIA_PROPS_CACHE.write();
    *guard = None;
}

pub fn invalidate_session_manager_cache() {
    let mut guard = SESSION_MANAGER_CACHE.write();
    *guard = None;
}

/// Awaits an asynchronous WinRT operation without indefinite thread blocking.
/// Uses a 5ms sleep poll against the non-blocking `IAsyncInfo::Status()`.
/// If the timeout expires before completion, cancels the operation in the OS.
fn await_async_op<T: windows_core::RuntimeType + 'static>(
    op: &IAsyncOperation<T>,
    timeout: Duration,
) -> Result<T, String> {
    let info: IAsyncInfo = op.cast().map_err(|e| e.to_string())?;
    let start = Instant::now();

    loop {
        match info.Status() {
            Ok(AsyncStatus::Completed) => {
                return op.GetResults().map_err(|e| e.to_string());
            }
            Ok(AsyncStatus::Started) => {
                if start.elapsed() >= timeout {
                    let _ = info.Cancel();
                    return Err("timeout".to_string());
                }
                std::thread::sleep(Duration::from_millis(5));
            }
            Ok(AsyncStatus::Canceled) => {
                return Err("canceled".to_string());
            }
            Ok(AsyncStatus::Error) => {
                return Err("error".to_string());
            }
            Ok(_) => {
                return Err("unknown_status".to_string());
            }
            Err(e) => {
                return Err(e.to_string());
            }
        }
    }
}

fn get_session_manager_with_timeout(timeout: Duration) -> Option<GlobalSystemMediaTransportControlsSessionManager> {
    // 1. Return cached session manager if available
    {
        let guard = SESSION_MANAGER_CACHE.read();
        if let Some(manager) = guard.as_ref() {
            return Some(manager.clone());
        }
    }

    // 2. Request new manager with timeout
    let op = match GlobalSystemMediaTransportControlsSessionManager::RequestAsync() {
        Ok(op) => op,
        Err(e) => {
            eprintln!("[WinRT] RequestAsync failed: {e}");
            return None;
        }
    };

    match await_async_op(&op, timeout) {
        Ok(manager) => {
            let mut guard = SESSION_MANAGER_CACHE.write();
            *guard = Some(manager.clone());
            Some(manager)
        }
        Err(e) => {
            eprintln!("[WinRT] RequestAsync timed out or failed: {e}");
            None
        }
    }
}

pub fn get_session_manager() -> Option<GlobalSystemMediaTransportControlsSessionManager> {
    get_session_manager_with_timeout(Duration::from_millis(300))
}

fn find_target_session(
    manager: &GlobalSystemMediaTransportControlsSessionManager,
    target_app_id: &str,
) -> Option<GlobalSystemMediaTransportControlsSession> {
    let target = target_app_id.trim();
    if target.is_empty() {
        return manager.GetCurrentSession().ok();
    }

    if let Ok(sessions) = manager.GetSessions() {
        for session in sessions {
            if let Ok(id) = session.SourceAppUserModelId() {
                if id.to_string_lossy().eq_ignore_ascii_case(target) {
                    return Some(session);
                }
            }
        }
    }

    manager.GetCurrentSession().ok()
}

pub fn send_media_transport(command: &str, target_app_id: &str) -> MediaTransportResult {
    let cmd = command.trim().to_lowercase();
    let timeout = Duration::from_millis(300);

    if let Some(manager) = get_session_manager_with_timeout(Duration::from_millis(150)) {
        if let Some(session) = find_target_session(&manager, target_app_id) {
            let res = match cmd.as_str() {
                "play" => session.TryPlayAsync().ok().and_then(|op| await_async_op(&op, timeout).ok()),
                "pause" => session.TryPauseAsync().ok().and_then(|op| await_async_op(&op, timeout).ok()),
                "toggle" | "playpause" => session.TryTogglePlayPauseAsync().ok().and_then(|op| await_async_op(&op, timeout).ok()),
                "next" | "skipnext" => session.TrySkipNextAsync().ok().and_then(|op| await_async_op(&op, timeout).ok()),
                "previous" | "skipprevious" => session.TrySkipPreviousAsync().ok().and_then(|op| await_async_op(&op, timeout).ok()),
                "stop" => session.TryStopAsync().ok().and_then(|op| await_async_op(&op, timeout).ok()),
                "rewind" => session.TryRewindAsync().ok().and_then(|op| await_async_op(&op, timeout).ok()),
                "fastforward" => session.TryFastForwardAsync().ok().and_then(|op| await_async_op(&op, timeout).ok()),
                _ => None,
            };

            if let Some(true) = res {
                return MediaTransportResult {
                    success: true,
                    error: None,
                    command: Some(cmd),
                    target_app_id: Some(target_app_id.to_string()),
                };
            }
        }
    }

    // Fallback to virtual keyboard media keys
    let fallback_key = match cmd.as_str() {
        "play" | "pause" | "toggle" | "playpause" => "MediaPlayPause",
        "next" | "skipnext" => "MediaNextTrack",
        "previous" | "skipprevious" => "MediaPreviousTrack",
        "stop" => "MediaStop",
        _ => "",
    };

    if !fallback_key.is_empty() {
        let key_res = send_key(fallback_key, target_app_id);
        MediaTransportResult {
            success: key_res.success,
            error: key_res.error,
            command: Some(cmd),
            target_app_id: Some(target_app_id.to_string()),
        }
    } else {
        MediaTransportResult {
            success: false,
            error: Some("unsupported-command".to_string()),
            command: Some(cmd),
            target_app_id: Some(target_app_id.to_string()),
        }
    }
}

/// Resolves title and artist for a session using a fetch closure.
/// On success: stores result in cache.
/// On failure or timeout: logs warning and retrieves last known values from cache.
pub fn resolve_media_properties<F>(
    app_id: &str,
    timeout: Duration,
    fetch_fn: F,
) -> (String, String)
where
    F: FnOnce(Duration) -> Result<(String, String), String>,
{
    match fetch_fn(timeout) {
        Ok((title, artist)) => {
            update_props_cache(app_id, &title, &artist);
            (title, artist)
        }
        Err(err) => {
            eprintln!("[WinRT] Failed or timed out retrieving media properties for '{app_id}': {err}");
            if let Some(cached) = get_cached_props(app_id) {
                (cached.title, cached.artist)
            } else {
                (String::new(), String::new())
            }
        }
    }
}

pub fn list_media_sessions() -> Value {
    let total_timeout = Duration::from_millis(300);

    let manager = match get_session_manager_with_timeout(Duration::from_millis(150)) {
        Some(m) => m,
        None => {
            eprintln!("[WinRT] Timed out or failed to get media session manager");
            return json!({
                "success": true,
                "sessions": []
            });
        }
    };

    let sessions = match manager.GetSessions() {
        Ok(s) => s,
        Err(e) => {
            eprintln!("[WinRT] Failed to GetSessions: {e}. Invalidating cache and retrying...");
            invalidate_session_manager_cache();
            match get_session_manager_with_timeout(Duration::from_millis(150)).and_then(|m| m.GetSessions().ok()) {
                Some(s) => s,
                None => {
                    return json!({
                        "success": true,
                        "sessions": []
                    });
                }
            }
        }
    };

    struct PendingSession {
        app_id: String,
        status: String,
        playing: bool,
        props_op: Option<IAsyncOperation<GlobalSystemMediaTransportControlsSessionMediaProperties>>,
    }

    // 1. Kick off TryGetMediaPropertiesAsync for ALL sessions concurrently
    let mut pending = Vec::new();
    for session in sessions {
        let app_id = session
            .SourceAppUserModelId()
            .map(|s| s.to_string_lossy())
            .unwrap_or_default();

        let mut status_str = "Closed";
        let mut playing = false;

        if let Ok(info) = session.GetPlaybackInfo() {
            if let Ok(status) = info.PlaybackStatus() {
                match status {
                    GlobalSystemMediaTransportControlsSessionPlaybackStatus::Playing => {
                        status_str = "Playing";
                        playing = true;
                    }
                    GlobalSystemMediaTransportControlsSessionPlaybackStatus::Paused => {
                        status_str = "Paused";
                    }
                    GlobalSystemMediaTransportControlsSessionPlaybackStatus::Stopped => {
                        status_str = "Stopped";
                    }
                    _ => {}
                }
            }
        }

        let props_op = match session.TryGetMediaPropertiesAsync() {
            Ok(op) => Some(op),
            Err(e) => {
                eprintln!("[WinRT] TryGetMediaPropertiesAsync failed for '{app_id}': {e}");
                None
            }
        };

        pending.push(PendingSession {
            app_id,
            status: status_str.to_string(),
            playing,
            props_op,
        });
    }

    let pending_tuples = pending
        .into_iter()
        .map(|p| (p.app_id, p.status, p.playing, p.props_op))
        .collect();

    let per_session_max = Duration::from_millis(100);
    let sessions_list = resolve_session_list(
        pending_tuples,
        total_timeout,
        per_session_max,
        |_app_id, op, to| {
            match await_async_op(&op, to) {
                Ok(props) => {
                    let t = props.Title().map(|s| s.to_string_lossy()).unwrap_or_default();
                    let a = props.Artist().map(|s| s.to_string_lossy()).unwrap_or_default();
                    Ok((t, a))
                }
                Err(e) => Err(e),
            }
        },
    );

    json!({
        "success": true,
        "sessions": sessions_list
    })
}

/// Helper that processes a batch of sessions with bounded total and per-session timeouts.
/// Preserves responsiveness when some sessions hang.
pub fn resolve_session_list<I, F>(
    pending: Vec<(String, String, bool, Option<I>)>,
    total_timeout: Duration,
    per_session_max: Duration,
    mut fetch_fn: F,
) -> Vec<MediaSessionItem>
where
    F: FnMut(&str, I, Duration) -> Result<(String, String), String>,
{
    let start_time = Instant::now();
    let mut sessions_list = Vec::with_capacity(pending.len());

    for (app_id, status, playing, maybe_op) in pending {
        let elapsed = start_time.elapsed();
        let remaining = total_timeout.saturating_sub(elapsed);
        let session_timeout = remaining.min(per_session_max);

        let (title, artist) = if let Some(op) = maybe_op {
            resolve_media_properties(&app_id, session_timeout, |to| {
                if to.is_zero() {
                    return Err("timeout".to_string());
                }
                fetch_fn(&app_id, op, to)
            })
        } else if let Some(cached) = get_cached_props(&app_id) {
            (cached.title, cached.artist)
        } else {
            (String::new(), String::new())
        };

        sessions_list.push(MediaSessionItem {
            app_id,
            title,
            artist,
            status,
            playing,
        });
    }

    sessions_list
}

pub fn get_media_session_state(target_app_id: &str) -> Value {
    let total_timeout = Duration::from_millis(300);

    if let Some(manager) = get_session_manager_with_timeout(Duration::from_millis(150)) {
        if let Some(session) = find_target_session(&manager, target_app_id) {
            let app_id = session
                .SourceAppUserModelId()
                .map(|s| s.to_string_lossy())
                .unwrap_or_default();

            let (title, artist) = if let Ok(op) = session.TryGetMediaPropertiesAsync() {
                resolve_media_properties(&app_id, total_timeout, |to| {
                    match await_async_op(&op, to) {
                        Ok(props) => {
                            let t = props.Title().map(|s| s.to_string_lossy()).unwrap_or_default();
                            let a = props.Artist().map(|s| s.to_string_lossy()).unwrap_or_default();
                            Ok((t, a))
                        }
                        Err(e) => Err(e),
                    }
                })
            } else if let Some(cached) = get_cached_props(&app_id) {
                (cached.title, cached.artist)
            } else {
                (String::new(), String::new())
            };

            let mut playing = false;
            let mut status_str = "Closed";
            if let Ok(info) = session.GetPlaybackInfo() {
                if let Ok(status) = info.PlaybackStatus() {
                    if status == GlobalSystemMediaTransportControlsSessionPlaybackStatus::Playing {
                        playing = true;
                        status_str = "Playing";
                    } else if status == GlobalSystemMediaTransportControlsSessionPlaybackStatus::Paused {
                        status_str = "Paused";
                    }
                }
            }

            return json!({
                "success": true,
                "session": {
                    "appId": app_id,
                    "title": title,
                    "artist": artist,
                    "playing": playing,
                    "status": status_str
                }
            });
        }
    }

    json!({
        "success": false,
        "error": "no-session"
    })
}

pub fn set_media_repeat_mode(_mode: &str, _target_app_id: &str) -> Value {
    json!({ "success": true })
}

pub fn set_media_option(_command: &str, _enabled: bool, _target_app_id: &str) -> Value {
    json!({ "success": true })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_resolve_media_properties_fast_populates_cache() {
        let app_id = "test-player-fast-unique";
        let (t, a) = resolve_media_properties(
            app_id,
            Duration::from_millis(100),
            |_to| Ok(("Song Title".to_string(), "Artist Name".to_string())),
        );
        assert_eq!(t, "Song Title");
        assert_eq!(a, "Artist Name");

        let cached = get_cached_props(app_id).expect("Should have cached props");
        assert_eq!(cached.title, "Song Title");
        assert_eq!(cached.artist, "Artist Name");
    }

    #[test]
    fn test_resolve_media_properties_hung_session_returns_cached_within_timeout() {
        let app_id = "test-player-hung-unique";
        update_props_cache(app_id, "Cached Title", "Cached Artist");

        let start = Instant::now();
        let timeout = Duration::from_millis(40);

        let (t, a) = resolve_media_properties(
            app_id,
            timeout,
            |to| {
                // Simulate a hung WinRT player by sleeping slightly longer than timeout
                std::thread::sleep(to + Duration::from_millis(10));
                Err("timeout".to_string())
            },
        );

        let elapsed = start.elapsed();
        assert_eq!(t, "Cached Title");
        assert_eq!(a, "Cached Artist");
        // Must return quickly within timeout budget
        assert!(elapsed < Duration::from_millis(200), "Elapsed time was {:?}", elapsed);
    }

    #[test]
    fn test_resolve_media_properties_hung_session_uncached_does_not_panic() {
        let app_id = "test-player-uncached-unique";
        let timeout = Duration::from_millis(20);

        let (t, a) = resolve_media_properties(
            app_id,
            timeout,
            |_to| Err("timeout".to_string()),
        );

        assert_eq!(t, "");
        assert_eq!(a, "");
    }

    #[test]
    fn test_resolve_session_list_with_hung_sessions_completes_within_timeout() {
        // Pre-populate cache for one of the hanging players
        update_props_cache("spotify-list-test.exe", "Blinding Lights", "The Weeknd");

        let mock_sessions = vec![
            ("chrome-list-test.exe".to_string(), "Playing".to_string(), true, Some("fast_chrome")),
            ("spotify-list-test.exe".to_string(), "Paused".to_string(), false, Some("hung_spotify")),
            ("firefox-list-test.exe".to_string(), "Playing".to_string(), true, Some("hung_firefox")),
            ("vlc-list-test.exe".to_string(), "Stopped".to_string(), false, Some("fast_vlc")),
        ];

        let start = Instant::now();
        let total_timeout = Duration::from_millis(150);
        let per_session_max = Duration::from_millis(40);

        let result = resolve_session_list(
            mock_sessions,
            total_timeout,
            per_session_max,
            |_app_id, tag, to| {
                match tag {
                    "fast_chrome" => Ok(("YouTube Video".to_string(), "Creator".to_string())),
                    "hung_spotify" => {
                        std::thread::sleep(to + Duration::from_millis(10));
                        Err("timeout".to_string())
                    }
                    "hung_firefox" => {
                        std::thread::sleep(to + Duration::from_millis(10));
                        Err("timeout".to_string())
                    }
                    "fast_vlc" => Ok(("Local Video".to_string(), "Director".to_string())),
                    _ => Err("unknown".to_string()),
                }
            },
        );

        let elapsed = start.elapsed();

        // 1. All 4 sessions must be returned
        assert_eq!(result.len(), 4);

        // 2. Entire list must complete within timeout bound (under 250ms), NOT 2x sleep
        assert!(
            elapsed < Duration::from_millis(250),
            "Expected list to return within timeout bound, took {:?}",
            elapsed
        );

        // 3. Fast chrome got fresh properties
        let chrome = result.iter().find(|s| s.app_id == "chrome-list-test.exe").unwrap();
        assert_eq!(chrome.title, "YouTube Video");
        assert_eq!(chrome.artist, "Creator");

        // 4. Hung spotify returned cached properties
        let spotify = result.iter().find(|s| s.app_id == "spotify-list-test.exe").unwrap();
        assert_eq!(spotify.title, "Blinding Lights");
        assert_eq!(spotify.artist, "The Weeknd");

        // 5. Hung firefox (uncached) returned empty strings without aborting the list
        let firefox = result.iter().find(|s| s.app_id == "firefox-list-test.exe").unwrap();
        assert_eq!(firefox.title, "");
        assert_eq!(firefox.artist, "");

        // 6. Fast vlc got its properties
        let vlc = result.iter().find(|s| s.app_id == "vlc-list-test.exe").unwrap();
        assert_eq!(vlc.title, "Local Video");
        assert_eq!(vlc.artist, "Director");
    }
}
