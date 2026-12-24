// Compiled only into an opt-in local test bundle. No script or path comes from the renderer.
use block2::RcBlock;
use objc2::{msg_send, runtime::AnyObject};
use objc2_app_kit::NSImage;
use std::{fs, path::PathBuf, thread, time::Duration};
use tauri::{AppHandle, Manager, WebviewWindow};

fn save(path: &std::path::Path, data: impl AsRef<[u8]>) {
    use std::io::Write;
    if let Ok(mut file) = fs::File::create_new(path) {
        let _ = file.write_all(data.as_ref());
    }
}

fn snapshot(window: &WebviewWindow, path: PathBuf) {
    let _ = window.with_webview(move |wv| {
        let done = RcBlock::new(move |image: *mut NSImage, _error: *mut AnyObject| {
            // WebKit owns the image until this main-thread completion returns.
            let data = unsafe { image.as_ref() }.and_then(|img| img.TIFFRepresentation());
            if let Some(bytes) = data {
                save(&path, bytes.to_vec());
            } else {
                save(&path.with_extension("failed"), "snapshot unavailable");
            }
        });
        // WKWebView accepts nil for the default snapshot of its own bounds.
        unsafe {
            let view = &*wv.inner().cast::<AnyObject>();
            let _: () = msg_send![view, takeSnapshotWithConfiguration: std::ptr::null::<AnyObject>(), completionHandler: &*done];
        }
    });
}

pub fn start(app: AppHandle) {
    let Some(dir) = super::real_data_dir().map(|d| d.join("wk-probe")) else {
        return;
    };
    if !dir.is_dir() || dir.is_symlink() {
        return;
    }
    thread::spawn(move || {
        for _ in 0..3600 {
            thread::sleep(Duration::from_millis(250));
            let Some(window) = app.get_webview_window("main") else {
                break;
            };
            for step in [
                "pump", "tick", "ready", "reload", "chat", "file", "anchor", "ticket", "deck",
                "ppt", "bottom", "escape", "search", "check",
            ] {
                if fs::remove_file(dir.join(step)).is_err() {
                    continue;
                }
                let out = dir.join(format!("{step}.json"));
                let visible = window.is_visible().ok();
                let focused = window.is_focused().ok();
                let script = include_str!("wk_probe.js").replace("__STEP__", step);
                let script = if step == "pump" {
                    format!(
                        "sessionStorage.setItem('wkTick','1');{}\n{}",
                        include_str!("wk_clock.js"),
                        script
                    )
                } else {
                    script
                };
                let _ = window.eval_with_callback(script, move |value| {
                    save(
                        &out,
                        serde_json::json!({"visible":visible,"focused":focused,"result":value})
                            .to_string(),
                    );
                });
                thread::sleep(Duration::from_millis(900));
                snapshot(&window, dir.join(format!("{step}.tiff")));
            }
        }
    });
}
