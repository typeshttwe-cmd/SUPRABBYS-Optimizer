// Hide the console window in release builds.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod backend;
mod gpu;
mod hardware;
mod monitor;
mod nvml;
mod system;

use std::path::PathBuf;
use std::sync::Arc;

use backend::Backend;
use serde_json::Value;
use tauri::{Emitter, Manager, State};

/// The single command the UI may call (same shape as the Electron IPC channel).
/// Blocking system work runs off the async runtime.
#[tauri::command]
async fn api(
    state: State<'_, Arc<Backend>>,
    method: String,
    args: Option<Vec<Value>>,
) -> Result<Value, String> {
    let backend = state.inner().clone();
    let args = args.unwrap_or_default();
    tauri::async_runtime::spawn_blocking(move || backend.call(&method, &args))
        .await
        .map_err(|e| format!("Internal error: {e}"))?
}

/// Same folder as the Electron build (%APPDATA%\SUPRABBYS), so history and
/// snapshots recorded there stay revertible here. SUPRABBYS_DATA_DIR overrides
/// it (development and testing use an empty folder, which starts in simulation).
fn data_dir() -> PathBuf {
    if let Some(d) = std::env::var_os("SUPRABBYS_DATA_DIR").filter(|d| !d.is_empty()) {
        return PathBuf::from(d);
    }
    std::env::var_os("APPDATA")
        .map(PathBuf::from)
        .unwrap_or_else(std::env::temp_dir)
        .join("SUPRABBYS")
}

fn main() {
    tauri::Builder::default()
        .setup(|app| {
            let backend = Arc::new(Backend::new(
                data_dir(),
                app.package_info().version.to_string(),
            )?);
            let handle = app.handle().clone();
            backend.engine.on_log(move |e| {
                let _ = handle.emit("log", e);
            });
            let handle = app.handle().clone();
            let _ = backend.emit_monitor.set(Arc::new(move |sample| {
                let _ = handle.emit("monitor", sample);
            }));
            // Detect hardware in the background so the first getHardware call is instant.
            let b = backend.clone();
            std::thread::spawn(move || {
                b.hardware(false);
            });
            app.manage(backend);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![api])
        .run(tauri::generate_context!())
        .expect("error while running SUPRABBYS");
}
