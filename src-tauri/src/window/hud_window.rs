use parking_lot::Mutex;
use serde_json::Value;
use std::sync::LazyLock;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager, PhysicalPosition, PhysicalSize, Position, Size};
use windows::Win32::Foundation::HWND;
use windows::Win32::UI::WindowsAndMessaging::{
    GetWindowLongW, SetWindowLongW, SetWindowPos, GWL_EXSTYLE, SWP_FRAMECHANGED, SWP_NOACTIVATE,
    SWP_NOMOVE, SWP_NOSIZE, SWP_NOZORDER, WS_EX_LAYERED, WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW,
    WS_EX_TRANSPARENT,
};

static CONFIGURED_HWNDS: LazyLock<Mutex<Vec<isize>>> = LazyLock::new(|| Mutex::new(Vec::new()));
static HUD_CONTROLLER_TX: LazyLock<Mutex<Option<std::sync::mpsc::Sender<Value>>>> =
    LazyLock::new(|| Mutex::new(None));

pub const HUD_THROTTLE_INTERVAL: Duration = Duration::from_millis(25); // 40 Hz (within 30-60 Hz)
pub const HUD_AUTOHIDE_DELAY: Duration = Duration::from_millis(1350);
pub const HUD_FADEOUT_DURATION: Duration = Duration::from_millis(200);

pub fn configure_hud_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("volume-hud") {
        if let Ok(raw_hwnd) = window.hwnd() {
            let hwnd_val = raw_hwnd.0 as isize;
            let mut list = CONFIGURED_HWNDS.lock();
            if !list.contains(&hwnd_val) {
                unsafe {
                    let hwnd = HWND(raw_hwnd.0 as *mut _);
                    let ex = GetWindowLongW(hwnd, GWL_EXSTYLE);
                    let flags = (WS_EX_TRANSPARENT.0 | WS_EX_LAYERED.0 | WS_EX_NOACTIVATE.0 | WS_EX_TOOLWINDOW.0) as i32;
                    let _ = SetWindowLongW(hwnd, GWL_EXSTYLE, ex | flags);
                    let _ = SetWindowPos(
                        hwnd,
                        HWND(std::ptr::null_mut()),
                        0,
                        0,
                        0,
                        0,
                        SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER | SWP_FRAMECHANGED | SWP_NOACTIVATE,
                    );
                }
                list.push(hwnd_val);
            }
        }
    }
}

fn apply_hud_presentation(window: &tauri::WebviewWindow, payload: &Value, current_orientation: &mut String) {
    let orientation = payload
        .get("presentation")
        .and_then(|p| p.get("orientation"))
        .and_then(|o| o.as_str())
        .unwrap_or("horizontal");

    if current_orientation.as_str() != orientation {
        *current_orientation = orientation.to_string();
        let (logical_width, logical_height) = if orientation == "vertical" {
            (194.0, 242.0)
        } else {
            (328.0, 126.0)
        };

        let scale = window.scale_factor().unwrap_or(1.0);
        let phys_width = (logical_width * scale).round() as u32;
        let phys_height = (logical_height * scale).round() as u32;

        let _ = window.set_size(Size::Physical(PhysicalSize {
            width: phys_width,
            height: phys_height,
        }));

        if let Ok(Some(monitor)) = window.primary_monitor() {
            let screen_size = monitor.size();
            let bottom_margin = (48.0 * scale).round() as i32;
            let x = (screen_size.width as i32 - phys_width as i32) / 2;
            let y = screen_size.height as i32 - phys_height as i32 - bottom_margin;
            let _ = window.set_position(Position::Physical(PhysicalPosition { x, y }));
        }
    }
}

fn emit_hud_update(
    window: &tauri::WebviewWindow,
    payload: &Value,
    is_visible: &mut bool,
    current_orientation: &mut String,
) {
    apply_hud_presentation(window, payload, current_orientation);
    let _ = window.emit("volume-hud:update", payload);
    if !*is_visible {
        let _ = window.emit("volume-hud:visibility", serde_json::json!({ "visible": true }));
        let _ = window.show();
        *is_visible = true;
    }
}

fn ensure_hud_controller_started(app: &AppHandle) -> std::sync::mpsc::Sender<Value> {
    let mut tx_guard = HUD_CONTROLLER_TX.lock();
    if let Some(ref tx) = *tx_guard {
        return tx.clone();
    }

    let (tx, rx) = std::sync::mpsc::channel::<Value>();
    *tx_guard = Some(tx.clone());
    let app_handle = app.clone();

    let _ = std::thread::Builder::new()
        .name("hud-throttled-controller".to_string())
        .spawn(move || {
            let mut last_emit: Option<Instant> = None;
            let mut pending_payload: Option<Value> = None;
            let mut is_visible = false;
            let mut current_orientation = String::new();

            loop {
                // If we have a pending payload from previous throttle window, wait until throttle interval passes
                if pending_payload.is_some() {
                    let elapsed = last_emit.map(|t| t.elapsed()).unwrap_or(HUD_THROTTLE_INTERVAL);
                    if elapsed < HUD_THROTTLE_INTERVAL {
                        let wait_time = HUD_THROTTLE_INTERVAL - elapsed;
                        match rx.recv_timeout(wait_time) {
                            Ok(new_msg) => {
                                // Newer payload arrived while throttling - update pending
                                pending_payload = Some(new_msg);
                                continue;
                            }
                            Err(std::sync::mpsc::RecvTimeoutError::Timeout) => {
                                // Throttle window expired! Emit trailing edge
                            }
                            Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => return,
                        }
                    }

                    // Emit trailing edge payload!
                    if let Some(payload) = pending_payload.take() {
                        if let Some(win) = app_handle.get_webview_window("volume-hud") {
                            configure_hud_window(&app_handle);
                            emit_hud_update(&win, &payload, &mut is_visible, &mut current_orientation);
                            last_emit = Some(Instant::now());
                        }
                    }
                    continue;
                }

                // If no pending payload and HUD is currently visible: wait for either new payload or autohide
                if is_visible {
                    match rx.recv_timeout(HUD_AUTOHIDE_DELAY) {
                        Ok(new_msg) => {
                            // Check leading edge vs throttle
                            let elapsed = last_emit.map(|t| t.elapsed()).unwrap_or(HUD_THROTTLE_INTERVAL);
                            if elapsed >= HUD_THROTTLE_INTERVAL {
                                if let Some(win) = app_handle.get_webview_window("volume-hud") {
                                    configure_hud_window(&app_handle);
                                    emit_hud_update(&win, &new_msg, &mut is_visible, &mut current_orientation);
                                    last_emit = Some(Instant::now());
                                }
                            } else {
                                pending_payload = Some(new_msg);
                            }
                            continue;
                        }
                        Err(std::sync::mpsc::RecvTimeoutError::Timeout) => {
                            // Autohide triggered! Start fadeout animation
                            if let Some(win) = app_handle.get_webview_window("volume-hud") {
                                let _ = win.emit("volume-hud:visibility", serde_json::json!({ "visible": false }));
                                match rx.recv_timeout(HUD_FADEOUT_DURATION) {
                                    Ok(newer_msg) => {
                                        // Woke up during fadeout!
                                        if let Some(win) = app_handle.get_webview_window("volume-hud") {
                                            configure_hud_window(&app_handle);
                                            emit_hud_update(&win, &newer_msg, &mut is_visible, &mut current_orientation);
                                            last_emit = Some(Instant::now());
                                        }
                                        continue;
                                    }
                                    Err(std::sync::mpsc::RecvTimeoutError::Timeout) => {
                                        let _ = win.hide();
                                        is_visible = false;
                                        last_emit = None;
                                    }
                                    Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => return,
                                }
                            }
                            continue;
                        }
                        Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => return,
                    }
                }

                // HUD is not visible and no pending payload: block waiting for next message
                match rx.recv() {
                    Ok(new_msg) => {
                        // Leading edge! Emit immediately
                        if let Some(win) = app_handle.get_webview_window("volume-hud") {
                            configure_hud_window(&app_handle);
                            emit_hud_update(&win, &new_msg, &mut is_visible, &mut current_orientation);
                            last_emit = Some(Instant::now());
                        }
                    }
                    Err(_) => return,
                }
            }
        });

    tx
}

pub fn show_volume_hud(app: &AppHandle, payload: Value) {
    let tx = ensure_hud_controller_started(app);
    let _ = tx.send(payload);
}
