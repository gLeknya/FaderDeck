fn main() {
    println!("cargo:rustc-link-arg=/MANIFESTDEPENDENCY:type='win32' name='Microsoft.Windows.Common-Controls' version='6.0.0.0' processorArchitecture='*' publicKeyToken='6595b64144ccf1df' language='*'");

    println!("cargo:rerun-if-changed=../ui/index.html");
    println!("cargo:rerun-if-changed=../ui/style.css");
    println!("cargo:rerun-if-changed=../ui/js");
    println!("cargo:rerun-if-changed=../ui/dist/index.html");

    let src_index = std::path::Path::new("../ui/index.html");
    let dist_index = std::path::Path::new("../ui/dist/index.html");
    let needs_build = !dist_index.exists()
        || (src_index.exists()
            && dist_index.metadata().and_then(|dm| src_index.metadata().map(|sm| (dm, sm))).map(|(dm, sm)| {
                sm.modified().unwrap_or(std::time::SystemTime::UNIX_EPOCH) > dm.modified().unwrap_or(std::time::SystemTime::UNIX_EPOCH)
            }).unwrap_or(false));

    if needs_build {
        println!("cargo:warning=ui/dist is missing or stale, running npm run build...");
        let _ = if cfg!(target_os = "windows") {
            std::process::Command::new("cmd")
                .args(["/C", "npm run build"])
                .current_dir("..")
                .status()
        } else {
            std::process::Command::new("npm")
                .args(["run", "build"])
                .current_dir("..")
                .status()
        };
    }

    tauri_build::build();
}
