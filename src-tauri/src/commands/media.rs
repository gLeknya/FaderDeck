use crate::media::winrt::{
    get_media_session_state as winrt_get_session, list_media_sessions as winrt_list_sessions,
    send_media_transport as winrt_send_transport, set_media_option as winrt_set_option,
    set_media_repeat_mode as winrt_set_repeat, MediaTransportResult,
};
use serde_json::{json, Value};

#[tauri::command]
pub async fn send_media_transport(
    command: String,
    target_app_id: Option<String>,
) -> MediaTransportResult {
    let cmd = command.clone();
    let target = target_app_id.clone();
    tauri::async_runtime::spawn_blocking(move || {
        winrt_send_transport(&cmd, target.as_deref().unwrap_or(""))
    })
    .await
    .unwrap_or_else(|_| MediaTransportResult {
        success: false,
        error: Some("task_aborted".to_string()),
        command: Some(command),
        target_app_id,
    })
}

#[tauri::command]
pub async fn list_media_sessions() -> Value {
    tauri::async_runtime::spawn_blocking(move || {
        winrt_list_sessions()
    })
    .await
    .unwrap_or_else(|_| json!({ "success": true, "sessions": [] }))
}

#[tauri::command]
pub async fn get_media_session_state(target_app_id: Option<String>) -> Value {
    let target = target_app_id.clone();
    tauri::async_runtime::spawn_blocking(move || {
        winrt_get_session(target.as_deref().unwrap_or(""))
    })
    .await
    .unwrap_or_else(|_| json!({ "success": false, "error": "task_aborted" }))
}

#[tauri::command]
pub fn set_media_repeat_mode(
    mode: Option<String>,
    target_app_id: Option<String>,
) -> Value {
    winrt_set_repeat(
        mode.as_deref().unwrap_or("off"),
        target_app_id.as_deref().unwrap_or(""),
    )
}

#[tauri::command]
pub fn set_media_option(
    command: String,
    enabled: Option<bool>,
    target_app_id: Option<String>,
) -> Value {
    winrt_set_option(
        &command,
        enabled.unwrap_or(true),
        target_app_id.as_deref().unwrap_or(""),
    )
}
