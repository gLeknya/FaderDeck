#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    std::panic::set_hook(Box::new(|info| {
        faderdeck_lib::append_exit_log(&format!("PANIC: {:?}", info));
    }));

    // Disable background timer throttling in WebView2 so timers stay responsive
    #[cfg(debug_assertions)]
    let browser_args = "--disable-background-timer-throttling --remote-debugging-port=9222";

    #[cfg(not(debug_assertions))]
    let browser_args = if std::env::args().any(|arg| arg.starts_with("--remote-debugging-port")) {
        "--disable-background-timer-throttling --remote-debugging-port=9222"
    } else {
        "--disable-background-timer-throttling"
    };

    std::env::set_var("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS", browser_args);

    faderdeck_lib::append_exit_log(&format!(
        "[{:?}] Starting faderdeck_lib::run()",
        std::time::SystemTime::now()
    ));

    faderdeck_lib::run();

    faderdeck_lib::append_exit_log(&format!(
        "[{:?}] faderdeck_lib::run() returned normally!",
        std::time::SystemTime::now()
    ));
}
