// Hide the console window in release builds.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod backend;
mod cpu;
mod etw;
mod gpu;
mod hardware;
mod helper;
mod monitor;
mod nvml;
mod priority;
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

/// Window backdrop. `material` is auto, acrylic, mica or solid; the result says
/// what is in effect, so the UI can use solid surfaces when nothing is.
#[tauri::command]
fn set_appearance(window: tauri::WebviewWindow, theme: String, material: String) -> Value {
    use tauri::window::{Effect, EffectsBuilder};
    let _ = window.set_theme(match theme.as_str() {
        "dark" => Some(tauri::Theme::Dark),
        "light" => Some(tauri::Theme::Light),
        _ => None,
    });
    let dark = !matches!(window.theme(), Ok(tauri::Theme::Light));
    let (build, transparency) = (system::build_number(), system::transparency_enabled());
    // Windows 11 has composited backdrops; the Windows 10 emulation lags while
    // the window moves, so solid surfaces are the better choice there.
    let effect = match material.as_str() {
        _ if build < 22000 || !transparency => None,
        "solid" => None,
        "mica" if dark => Some(Effect::MicaDark),
        "mica" => Some(Effect::MicaLight),
        _ => Some(Effect::Acrylic),
    };
    let applied = match effect {
        Some(e) => window.set_effects(EffectsBuilder::new().effect(e).build()),
        None => window.set_effects(None),
    };
    let name = match effect {
        Some(Effect::Acrylic) if applied.is_ok() => "acrylic",
        Some(_) if applied.is_ok() => "mica",
        _ => "solid",
    };
    // The window starts hidden and appears once the UI has painted.
    let _ = window.show();
    serde_json::json!({ "material": name, "dark": dark, "transparencyEnabled": transparency })
}

fn main() {
    priority::at_least_normal();
    let args: Vec<String> = std::env::args().skip(1).collect();
    if args.first().is_some_and(|a| a == helper::FLAG) {
        let ok = helper::serve(&args[1..], env!("CARGO_PKG_VERSION")).is_ok();
        std::process::exit(if ok { 0 } else { 1 });
    }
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
            let handle = app.handle().clone();
            let _ = backend.emit_event.set(Arc::new(move |name: &str, payload| {
                let _ = handle.emit(name, payload);
            }));
            backend.start_affinity_watcher();
            // Detect hardware in the background so the first getHardware call is instant.
            let b = backend.clone();
            std::thread::spawn(move || {
                b.hardware(false);
            });
            app.manage(backend);
            // Never stay invisible if the UI fails to load.
            if let Some(w) = app.get_webview_window("main") {
                std::thread::spawn(move || {
                    std::thread::sleep(std::time::Duration::from_secs(6));
                    let _ = w.show();
                });
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![api, set_appearance])
        .run(tauri::generate_context!())
        .expect("error while running SUPRABBYS");
}
