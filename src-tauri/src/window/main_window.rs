use parking_lot::RwLock;
use std::sync::LazyLock;
use tauri::{AppHandle, Manager};

static CLOSE_TO_TRAY_ENABLED: LazyLock<RwLock<bool>> = LazyLock::new(|| RwLock::new(true));

pub fn set_close_to_tray(enabled: bool) {
    *CLOSE_TO_TRAY_ENABLED.write() = enabled;
}

pub fn is_close_to_tray_enabled() -> bool {
    *CLOSE_TO_TRAY_ENABLED.read()
}

pub fn handle_window_control(app: &AppHandle, action: &str) {
    if let Some(window) = app.get_webview_window("main") {
        match action {
            "minimize" => {
                let _ = window.minimize();
            }
            "maximize" => {
                if let Ok(is_max) = window.is_maximized() {
                    if is_max {
                        let _ = window.unmaximize();
                    } else {
                        let _ = window.maximize();
                    }
                }
            }
            "close" => {
                if is_close_to_tray_enabled() {
                    let _ = window.hide();
                } else {
                    app.exit(0);
                }
            }
            _ => {}
        }
    }
}

fn get_or_recreate_main_window(app: &AppHandle) -> Option<tauri::WebviewWindow> {
    if let Some(window) = app.get_webview_window("main") {
        if window.hwnd().is_ok() {
            return Some(window);
        }
        crate::append_exit_log("get_or_recreate_main_window: window 'main' exists but hwnd is invalid, destroying dead reference...");
        let _ = window.destroy();
    }

    crate::append_exit_log("get_or_recreate_main_window: creating new 'main' window...");
    match tauri::WebviewWindowBuilder::new(
        app,
        "main",
        tauri::WebviewUrl::App("index.html".into()),
    )
    .title("FaderDeck")
    .inner_size(1400.0, 800.0)
    .min_inner_size(980.0, 640.0)
    .resizable(true)
    .decorations(false)
    .transparent(false)
    .shadow(true)
    .center()
    .visible(true)
    .build()
    {
        Ok(w) => Some(w),
        Err(e) => {
            crate::append_exit_log(&format!("get_or_recreate_main_window: build failed: {:?}", e));
            None
        }
    }
}

pub fn focus_main_window(app: &AppHandle) {
    if let Some(window) = get_or_recreate_main_window(app) {
        let s_res = window.show();
        let u_res = window.unminimize();
        let f_res = window.set_focus();
        let h_res = window.hwnd();
        let is_vis = window.is_visible();
        crate::append_exit_log(&format!(
            "focus_main_window: show={:?} unmin={:?} focus={:?} is_visible={:?} hwnd={:?}",
            s_res, u_res, f_res, is_vis, h_res
        ));

        #[cfg(target_os = "windows")]
        if let Ok(raw_hwnd) = window.hwnd() {
            unsafe {
                use windows::Win32::Foundation::HWND;
                use windows::Win32::UI::WindowsAndMessaging::{
                    BringWindowToTop, IsIconic, IsZoomed, SetForegroundWindow, ShowWindow,
                    SW_RESTORE, SW_SHOW,
                };

                let hwnd = HWND(raw_hwnd.0 as *mut _);
                if IsIconic(hwnd).as_bool() {
                    let _ = ShowWindow(hwnd, SW_RESTORE);
                } else if !IsZoomed(hwnd).as_bool() {
                    let _ = ShowWindow(hwnd, SW_SHOW);
                }

                let _ = BringWindowToTop(hwnd);
                let _ = SetForegroundWindow(hwnd);
            }
        }
    } else {
        crate::append_exit_log("focus_main_window: could not get or recreate main window!");
    }
}
