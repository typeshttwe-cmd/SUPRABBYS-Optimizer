//! The app's backend. The UI calls it through one whitelisted
//! `api(method, args)` command. Operations that need administrator rights are
//! forwarded to the elevated helper (see helper.rs) when this process has none.

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};

use serde_json::{json, Map, Value};
use suprabbys_engine::executor::Executor;
use suprabbys_engine::executors::simulation::SimulationExecutor;
use suprabbys_engine::executors::windows::{run_powershell, WindowsExecutor};
use suprabbys_engine::history::FileHistoryStore;
use suprabbys_engine::*;

mod lab;
mod managers;

type EventSink = Arc<dyn Fn(&str, Value) + Send + Sync>;

pub struct Backend {
    pub engine: TweakEngine,
    sim: Arc<SimulationExecutor>,
    real: Arc<WindowsExecutor>,
    settings: Mutex<Map<String, Value>>,
    profiles: Mutex<Vec<Value>>,
    builtin_profiles: Vec<Value>,
    data_dir: PathBuf,
    pending_restart: AtomicBool,
    version: String,
    hardware: Mutex<Option<Value>>,
    pub monitor: Arc<crate::monitor::Monitor>,
    /// Sends a live monitor sample to the UI (set by main.rs).
    pub emit_monitor: OnceLock<Arc<dyn Fn(Value) + Send + Sync>>,
    /// Sends any other event to the UI.
    pub emit_event: OnceLock<EventSink>,
    lab: lab::LabState,
    /// This instance is the elevated helper: it never forwards or saves settings.
    is_helper: bool,
    helper: Mutex<Option<Arc<crate::helper::Client>>>,
}

fn default_settings() -> Map<String, Value> {
    match json!({
        "mode": "simulation",
        "accent": "blue",
        "theme": "system",
        "material": "auto",
        "createRestorePoint": true,
        "confirmHighRisk": true,
        "reduceMotion": false,
        "monitorOnDashboard": true
    }) {
        Value::Object(m) => m,
        _ => unreachable!(),
    }
}

/// Atomic JSON write (temp file + rename), like src/node/json-store.ts.
fn write_json(path: &Path, v: &Value) -> Result<(), String> {
    if let Some(d) = path.parent() {
        std::fs::create_dir_all(d).map_err(|e| e.to_string())?;
    }
    let tmp = path.with_extension("json.tmp");
    std::fs::write(&tmp, serde_json::to_string_pretty(v).unwrap()).map_err(|e| e.to_string())?;
    std::fs::rename(&tmp, path).map_err(|e| e.to_string())
}

fn read_json(path: &Path) -> Option<Value> {
    serde_json::from_str(&std::fs::read_to_string(path).ok()?).ok()
}

fn arg<T: serde::de::DeserializeOwned>(args: &[Value], i: usize) -> Result<T, String> {
    serde_json::from_value(args.get(i).cloned().unwrap_or(Value::Null))
        .map_err(|e| format!("Invalid argument {i}: {e}"))
}

fn to_value<T: serde::Serialize>(v: T) -> Result<Value, String> {
    serde_json::to_value(v).map_err(|e| e.to_string())
}

impl Backend {
    pub fn new(data_dir: PathBuf, version: String) -> Result<Self, String> {
        let tweaks =
            load_tweaks(TWEAKS_JSON).map_err(|e| format!("Tweak database is invalid: {e}"))?;
        let real = Arc::new(WindowsExecutor::new());
        let sim = Arc::new(SimulationExecutor::new(real.clone(), &tweaks));
        let history = Box::new(FileHistoryStore::new(data_dir.join("history.json")));
        let engine = TweakEngine::new(sim.clone(), tweaks, history, crate::system::profile())?;

        let mut settings = default_settings();
        if let Some(Value::Object(saved)) = read_json(&data_dir.join("settings.json")) {
            settings.extend(saved);
        }
        let profiles = match read_json(&data_dir.join("profiles.json")) {
            Some(Value::Array(a)) => a,
            _ => vec![],
        };
        let builtin_profiles: Vec<Value> =
            serde_json::from_str(PROFILES_JSON).map_err(|e| e.to_string())?;

        let b = Backend {
            engine,
            sim,
            real,
            settings: Mutex::new(settings),
            profiles: Mutex::new(profiles),
            builtin_profiles,
            data_dir,
            pending_restart: AtomicBool::new(false),
            version,
            hardware: Mutex::new(None),
            monitor: Arc::new(crate::monitor::Monitor::new()),
            emit_monitor: OnceLock::new(),
            emit_event: OnceLock::new(),
            lab: Default::default(),
            is_helper: false,
            helper: Mutex::new(None),
        };
        b.engine.set_executor(b.executor_for(&b.mode()));
        Ok(b)
    }

    /// The instance that runs inside the elevated helper process.
    pub fn new_helper(data_dir: PathBuf, version: String) -> Result<Self, String> {
        let mut b = Self::new(data_dir, version)?;
        b.is_helper = true;
        Ok(b)
    }

    fn mode(&self) -> String {
        self.settings
            .lock()
            .unwrap()
            .get("mode")
            .and_then(Value::as_str)
            .unwrap_or("simulation")
            .to_string()
    }

    fn executor_for(&self, mode: &str) -> Arc<dyn Executor> {
        if mode == "live" {
            self.real.clone()
        } else {
            self.sim.clone()
        }
    }

    fn save_settings(&self) -> Result<(), String> {
        let s = Value::Object(self.settings.lock().unwrap().clone());
        write_json(&self.data_dir.join("settings.json"), &s)
    }

    fn status(&self) -> Value {
        let profile = self.engine.profile();
        json!({
            "mode": self.mode(),
            "preview": false,
            "isAdmin": profile.is_admin,
            "elevated": profile.is_admin || self.helper_alive().is_some(),
            "version": self.version,
            "profile": profile,
            "pendingRestart": self.pending_restart.load(Ordering::Relaxed),
        })
    }

    fn set_mode(&self, mode: &str) -> Result<Value, String> {
        if mode != "live" && mode != "simulation" {
            return Err(format!("Unknown mode {mode}"));
        }
        self.settings
            .lock()
            .unwrap()
            .insert("mode".into(), Value::String(mode.into()));
        self.engine.set_executor(self.executor_for(mode));
        self.save_settings()?;
        Ok(self.status())
    }

    fn create_restore_point(&self, description: &str) -> Value {
        if self.mode() != "live" {
            return json!({ "ok": false, "message": "Skipped — simulation mode makes no system changes." });
        }
        let desc: String = description.replace('\'', "''").chars().take(200).collect();
        let r = run_powershell(
            &format!("try {{ Checkpoint-Computer -Description '{desc}' -RestorePointType 'MODIFY_SETTINGS' -WarningVariable w -ErrorAction Stop 3>$null; if ($w) {{ 'WARN:' + ($w -join ' ') }} else {{ 'OK' }} }} catch {{ 'ERR:' + $_.Exception.Message }}"),
            &[],
            std::time::Duration::from_secs(300),
        );
        let out = r.stdout.trim();
        if out == "OK" {
            json!({ "ok": true, "message": "System restore point created." })
        } else if let Some(w) = out.strip_prefix("WARN:") {
            json!({ "ok": false, "message": format!("Windows did not create a restore point: {w} (Windows allows one restore point per 24 h by default.)") })
        } else {
            let why = out
                .strip_prefix("ERR:")
                .map(str::to_string)
                .filter(|s| !s.is_empty())
                .unwrap_or_else(|| r.stderr.trim().to_string());
            json!({ "ok": false, "message": format!("Restore point failed: {why} — is System Protection enabled for the system drive?") })
        }
    }

    fn apply(&self, ids: Vec<String>, opts: Value) -> Result<Value, String> {
        let options = ApplyOptions {
            batch_id: None,
            force: opts.get("force").and_then(Value::as_bool).unwrap_or(false),
            confirm_irreversible: opts
                .get("confirmIrreversible")
                .and_then(Value::as_bool)
                .unwrap_or(false),
        };
        let create_rp = self
            .settings
            .lock()
            .unwrap()
            .get("createRestorePoint")
            .and_then(Value::as_bool)
            .unwrap_or(true);
        let restore_point = (self.mode() == "live" && create_rp && ids.len() > 1).then(|| {
            self.create_restore_point(&format!("SUPRABBYS — before applying {} tweaks", ids.len()))
        });
        let res = self.engine.apply_many(&ids, &options);
        let mut v = to_value(&res)?;
        self.note_restart(&v);
        if let Some(rp) = restore_point {
            v["restorePoint"] = rp;
        }
        Ok(v)
    }

    /// Remember that an applied change only takes effect after a restart.
    fn note_restart(&self, batch: &Value) {
        for r in batch["results"].as_array().into_iter().flatten() {
            let changed = r["ok"] == true && r["skipped"].is_null() && r["simulated"] == false;
            let tweak = self.engine.get(r["id"].as_str().unwrap_or(""));
            if changed && tweak.is_ok_and(|t| t.restart != RestartRequirement::None) {
                self.pending_restart.store(true, Ordering::Relaxed);
            }
        }
    }

    // ─────────── elevation ───────────

    fn helper_alive(&self) -> Option<Arc<crate::helper::Client>> {
        self.helper.lock().unwrap().clone().filter(|h| h.alive())
    }

    /// True when every change of these tweaks is a per-user registry value.
    fn per_user_only(&self, ids: &[String]) -> bool {
        ids.iter().all(|id| {
            self.engine.get(id).is_ok_and(|t| {
                t.actions.iter().all(|a| {
                    matches!(a, TweakAction::Registry(r) if r.path.to_uppercase().starts_with("HKCU\\")
                        && !r.path.to_lowercase().contains("\\policies\\"))
                })
            })
        })
    }

    /// Whether this call has to run in the elevated helper.
    fn needs_helper(&self, method: &str, args: &[Value]) -> bool {
        if self.is_helper
            || self.engine.profile().is_admin
            || !crate::helper::METHODS.contains(&method)
        {
            return false;
        }
        let live = self.mode() == "live";
        match method {
            // Frame events need administrator rights in either mode.
            "runCapture" => true,
            "cancelCapture" => self.helper_alive().is_some(),
            // Reads use the helper once it runs, but never cause a prompt.
            "detect" | "bcdRead" => live && self.helper_alive().is_some(),
            "apply" => {
                let ids: Vec<String> = arg(args, 0).unwrap_or_default();
                live && !self.per_user_only(&ids)
            }
            "revert" => {
                let _ = self.engine.history(); // loads ad-hoc definitions
                live && !self.per_user_only(&[arg::<String>(args, 0).unwrap_or_default()])
            }
            "setStartupEnabled" => {
                let key = args.first().and_then(|i| i["approvedKey"].as_str());
                live && !key.is_some_and(|k| k.to_uppercase().starts_with("HKCU"))
            }
            _ => live,
        }
    }

    /// The running helper, or a new one after a UAC prompt.
    fn helper(&self) -> Result<Arc<crate::helper::Client>, String> {
        let mut slot = self.helper.lock().unwrap();
        if let Some(h) = slot.clone().filter(|h| h.alive()) {
            return Ok(h);
        }
        let sink = self.emit_event.get().cloned();
        let sink = sink.unwrap_or_else(|| Arc::new(|_: &str, _: Value| {}));
        let h = Arc::new(crate::helper::Client::start(&self.data_dir, sink)?);
        *slot = Some(h.clone());
        Ok(h)
    }

    fn call_elevated(&self, method: &str, args: &[Value]) -> Result<Value, String> {
        if method == "cancelCapture" {
            self.lab.cancel.store(true, Ordering::SeqCst);
        }
        let client = self.helper()?;
        // The per-game watcher must not interfere with a measurement.
        let _pause = (method == "runLab")
            .then(|| self.pause_affinity())
            .transpose()?;
        let settings = self.settings.lock().unwrap().clone();
        let r = client.call(method, args, &settings);
        self.engine.reload_history();
        if let (Ok(v), "apply") = (&r, method) {
            self.note_restart(v);
        }
        r
    }

    /// Entry point used by the elevated helper; `settings` come from the UI process.
    pub fn call_as_helper(
        &self,
        method: &str,
        args: &[Value],
        settings: Option<&Map<String, Value>>,
    ) -> Result<Value, String> {
        if let Some(s) = settings {
            let before = self.mode();
            *self.settings.lock().unwrap() = s.clone();
            if self.mode() != before {
                self.engine.set_executor(self.executor_for(&self.mode()));
            }
        }
        if method != "cancelCapture" {
            self.engine.reload_history();
        }
        self.call_local(method, args)
    }

    // ─────────── profiles ───────────

    /// Apply a selection as one batch and remember it for "Undo last profile".
    fn apply_profile(&self, profile: Value, ids: Value, opts: Value) -> Result<Value, String> {
        let res = self.call("apply", &[ids, opts])?;
        let changed = res["results"].as_array().into_iter().flatten();
        let changed = changed.filter(|r| r["ok"] == true && r["skipped"].is_null());
        let count = changed.count();
        if count > 0 {
            let path = self.data_dir.join("profile-runs.json");
            let mut runs = self.profile_runs();
            runs.push(json!({
                "batchId": res["batchId"], "profileId": profile["id"], "name": profile["name"],
                "at": now_iso(), "count": count, "simulated": self.mode() != "live", "undone": false,
            }));
            let skip = runs.len().saturating_sub(100);
            write_json(&path, &Value::Array(runs.split_off(skip)))?;
        }
        Ok(res)
    }

    fn profile_runs(&self) -> Vec<Value> {
        match read_json(&self.data_dir.join("profile-runs.json")) {
            Some(Value::Array(a)) => a,
            _ => vec![],
        }
    }

    /// The most recent profile applied in the current mode that is still in effect.
    fn last_profile(&self) -> Option<Value> {
        let simulated = self.mode() != "live";
        let mut runs = self.profile_runs().into_iter().rev();
        runs.find(|r| r["undone"] == false && r["simulated"] == simulated)
    }

    fn undo_last_profile(&self) -> Result<Value, String> {
        let last = self.last_profile().ok_or("There is no profile to undo.")?;
        let results = self.call("revertBatch", &[last["batchId"].clone()])?;
        let failed = results.as_array().into_iter().flatten();
        if failed.filter(|r| r["ok"] != true).count() == 0 {
            self.mark_undone(|r| r["batchId"] == last["batchId"])?;
        }
        Ok(json!({ "profile": last, "results": results }))
    }

    fn mark_undone(&self, which: impl Fn(&Value) -> bool) -> Result<(), String> {
        let mut runs = self.profile_runs();
        for r in runs.iter_mut().filter(|r| which(r)) {
            r["undone"] = json!(true);
        }
        write_json(
            &self.data_dir.join("profile-runs.json"),
            &Value::Array(runs),
        )
    }

    /// Put back everything SUPRABBYS changed: tweaks, manual edits, affinities.
    fn restore_defaults(&self) -> Result<Value, String> {
        self.call("restoreAffinity", &[])?;
        let results = self.call("revertAll", &[])?;
        let simulated = self.mode() != "live";
        self.mark_undone(|r| r["simulated"] == simulated)?;
        Ok(results)
    }

    /// Hardware inventory, detected once (or again with `refresh`). Also feeds
    /// the compatibility profile (system disk type) and the monitor.
    pub fn hardware(&self, refresh: bool) -> Value {
        let mut slot = self.hardware.lock().unwrap();
        if refresh || slot.is_none() {
            let h = crate::hardware::detect();
            let mut profile = self.engine.profile();
            if let Some(sys) = h["disks"]
                .as_array()
                .and_then(|d| d.iter().find(|d| d["isSystem"] == true))
            {
                profile.system_disk_ssd = Some(sys["mediaType"] == "SSD");
            }
            self.engine.set_profile(profile);
            *self.monitor.base_clock_mhz.lock().unwrap() = h["cpu"]["baseClockMHz"].as_f64();
            *self.monitor.vram_total_mb.lock().unwrap() = h["gpus"]
                .as_array()
                .and_then(|g| g.iter().filter_map(|g| g["vramMB"].as_u64()).max());
            *slot = Some(h);
        }
        slot.clone().unwrap_or(Value::Null)
    }

    /// GPU page data: adapters, NVML telemetry facts, driver interfaces,
    /// HAGS / Resizable BAR status and the NVIDIA driver settings in effect.
    fn gpu_details(&self) -> Value {
        let hw = self.hardware(false);
        let nv_count = crate::nvml::count();
        let nv: Vec<Value> = (0..nv_count)
            .filter_map(crate::nvml::info)
            .map(|i| serde_json::to_value(i).unwrap())
            .collect();
        let hags = crate::gpu::hags_status();
        let rebar = nv.first().and_then(|g| g["bar1TotalMb"].as_u64()).map(
            |bar| json!({ "enabled": bar > 256, "bar1MB": bar, "source": "NVML BAR1 aperture" }),
        );
        let exec = self.engine.executor();
        let nvapi_ok = suprabbys_engine::executors::nvapi::available();
        let settings: Vec<Value> = if nvapi_ok {
            suprabbys_engine::nvsettings::SETTINGS
                .iter()
                .map(|s| {
                    let cur = exec.nv_drs_get(None, s.id);
                    let mut v = serde_json::to_value(s).unwrap();
                    match cur {
                        Ok(Some(c)) => {
                            let eff = c.effective.or(c.user_value).unwrap_or(s.default);
                            v["userValue"] = json!(c.user_value);
                            v["effective"] = json!(eff);
                            v["effectiveLabel"] =
                                json!(suprabbys_engine::nvsettings::value_label(s.id, eff));
                        }
                        Ok(None) => v["error"] = json!("NVIDIA driver settings unavailable"),
                        Err(e) => v["error"] = json!(e.full()),
                    }
                    v
                })
                .collect()
        } else {
            vec![]
        };
        json!({
            "adapters": hw["gpus"],
            "nvml": { "available": nv_count > 0, "driverVersion": crate::nvml::driver_version(), "gpus": nv },
            "nvapi": {
                "available": nvapi_ok,
                "reason": suprabbys_engine::executors::nvapi::unavailable_reason(),
                "driver": suprabbys_engine::executors::nvapi::driver_version().map(|(v, b)| json!({ "version": v, "branch": b })),
            },
            "hags": hags,
            "resizableBar": rebar,
            "nvidiaSettings": settings,
            "simulated": exec.simulated(),
        })
    }

    /// Change one NVIDIA driver setting through the engine (snapshot, verify,
    /// history, revertible) as an ad-hoc change.
    fn set_nvidia_setting(
        &self,
        setting_id: u32,
        value: u32,
        app: Option<String>,
    ) -> Result<Value, String> {
        let meta =
            suprabbys_engine::nvsettings::find(setting_id).ok_or("Unknown NVIDIA setting")?;
        if !suprabbys_engine::nvsettings::is_valid(setting_id, value) {
            return Err(format!(
                "{value} is not a documented value for {}",
                meta.name
            ));
        }
        let app = app.map(|a| a.trim().to_string()).filter(|a| !a.is_empty());
        if let Some(a) = &app {
            if !a.to_lowercase().ends_with(".exe") || a.contains(['\\', '/']) {
                return Err("Enter the game's executable name, e.g. cs2.exe".into());
            }
        }
        let label = suprabbys_engine::nvsettings::value_label(setting_id, value);
        let scope = app.clone().unwrap_or_else(|| "global".into());
        let def = TweakDefinition {
            id: format!(
                "manual.nvidia.{}.{:08x}.{}",
                scope.to_lowercase(),
                setting_id,
                value
            ),
            name: format!("NVIDIA ({scope}): {} = {label}", meta.name),
            description: format!(
                "Set {} to {label} in the NVIDIA {scope} profile.",
                meta.name
            ),
            technical: meta.help.to_string(),
            category: Category::Gpu,
            subcategory: "NVIDIA Driver".into(),
            impact: Impact::Low,
            risk: Risk::Low,
            restart: RestartRequirement::None,
            compatibility: Compatibility::default(),
            tags: vec![TweakTag::HardwareSpecific],
            actions: vec![TweakAction::NvidiaDrs(NvidiaDrsAction {
                setting_id,
                setting: meta.name.into(),
                value,
                value_label: label,
                app,
                default_value: Some(meta.default),
            })],
            conflicts: None,
            warning: None,
            references: Some(vec![
                "https://github.com/NVIDIA/nvapi/blob/main/NvApiDriverSettings.h".into(),
            ]),
        };
        to_value(self.engine.apply_adhoc(def, &ApplyOptions::default())?)
    }

    fn save_profile(&self, p: Value) -> Result<Value, String> {
        let id = p
            .get("id")
            .and_then(Value::as_str)
            .ok_or("Profile needs an id")?
            .to_string();
        if id.starts_with("builtin.") {
            return Err("Built-in profiles cannot be modified — save a copy instead.".into());
        }
        let valid: std::collections::HashSet<&str> =
            self.engine.tweaks().iter().map(|t| t.id.as_str()).collect();
        let mut seen = std::collections::HashSet::new();
        let ids: Vec<Value> = p
            .get("tweakIds")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .filter_map(Value::as_str)
            .filter(|i| valid.contains(i) && seen.insert(i.to_string()))
            .map(|i| Value::String(i.into()))
            .collect();
        let mut profile = p.clone();
        profile["tweakIds"] = Value::Array(ids);
        profile["builtin"] = Value::Bool(false);
        if profile.get("createdAt").and_then(Value::as_str).is_none() {
            profile["createdAt"] = Value::String(now_iso());
        }
        let mut list = self.profiles.lock().unwrap();
        list.retain(|x| x.get("id").and_then(Value::as_str) != Some(id.as_str()));
        list.push(profile.clone());
        write_json(
            &self.data_dir.join("profiles.json"),
            &Value::Array(list.clone()),
        )?;
        Ok(profile)
    }

    /// Dispatch one UI call. Every method name the UI may use is listed here.
    pub fn call(&self, method: &str, args: &[Value]) -> Result<Value, String> {
        if self.needs_helper(method, args) {
            return self.call_elevated(method, args);
        }
        self.call_local(method, args)
    }

    fn call_local(&self, method: &str, args: &[Value]) -> Result<Value, String> {
        if let Some(r) = self
            .call_manager(method, args)
            .or_else(|| self.call_lab(method, args))
        {
            return r;
        }
        match method {
            "getStatus" => Ok(self.status()),
            "elevate" => {
                if !self.is_helper && !self.engine.profile().is_admin {
                    self.helper()?;
                }
                Ok(self.status())
            }
            "getSettings" => Ok(Value::Object(self.settings.lock().unwrap().clone())),
            "updateSettings" => {
                let patch: Map<String, Value> = arg(args, 0)?;
                let new_mode = patch.get("mode").and_then(Value::as_str).map(String::from);
                {
                    let mut s = self.settings.lock().unwrap();
                    for (k, v) in patch {
                        if k != "mode" {
                            s.insert(k, v);
                        }
                    }
                }
                self.save_settings()?;
                if let Some(m) = new_mode.filter(|m| *m != self.mode()) {
                    self.set_mode(&m)?;
                }
                Ok(Value::Object(self.settings.lock().unwrap().clone()))
            }
            "setMode" => self.set_mode(&arg::<String>(args, 0)?),

            "detect" => {
                let ids: Option<Vec<String>> = arg(args, 0)?;
                let states: Vec<TweakState> = self
                    .engine
                    .detect_all(ids.as_deref(), 8)
                    .into_iter()
                    .collect::<Result<_, _>>()?;
                to_value(states)
            }
            "apply" => self.apply(arg(args, 0)?, args.get(1).cloned().unwrap_or(Value::Null)),
            "revert" => to_value(self.engine.revert(&arg::<String>(args, 0)?)?),
            "revertBatch" => to_value(self.engine.revert_batch(&arg::<String>(args, 0)?)?),
            "revertAll" => to_value(self.engine.revert_all()?),
            "conflicts" => to_value(self.engine.conflicts(&arg::<Vec<String>>(args, 0)?)),

            "getHistory" => {
                let mut h = self.engine.history()?;
                h.reverse();
                to_value(h)
            }
            "clearSimulatedHistory" => {
                self.engine.clear_simulated_history()?;
                self.sim.reset();
                Ok(Value::Null)
            }
            "getLogs" => to_value(self.engine.logs()),

            "listServices" => to_value(
                self.engine
                    .executor()
                    .service_list()
                    .map_err(|e| e.full())?,
            ),
            "registryList" => {
                let path: String = arg(args, 0)?;
                let l = self
                    .engine
                    .executor()
                    .reg_list(&path)
                    .map_err(|e| e.full())?;
                Ok(json!({
                    "path": path,
                    "exists": l.is_some(),
                    "subkeys": l.as_ref().map(|x| x.subkeys.clone()).unwrap_or_default(),
                    "values": l.map(|x| x.values).unwrap_or_default(),
                }))
            }
            "bcdRead" => Ok(match self.engine.executor().bcd_read() {
                Ok(entries) => json!({ "ok": true, "entries": entries }),
                Err(e) => json!({ "ok": false, "entries": {}, "error": e.full() }),
            }),
            "createRestorePoint" => Ok(self.create_restore_point(&arg::<String>(args, 0)?)),

            "listProfiles" => {
                let mut all = self.builtin_profiles.clone();
                all.extend(self.profiles.lock().unwrap().iter().cloned());
                Ok(Value::Array(all))
            }
            "saveProfile" => self.save_profile(arg(args, 0)?),
            "applyProfile" => self.apply_profile(
                arg(args, 0)?,
                arg(args, 1)?,
                args.get(2).cloned().unwrap_or(Value::Null),
            ),
            "getLastProfile" => Ok(self.last_profile().unwrap_or(Value::Null)),
            "undoLastProfile" => self.undo_last_profile(),
            "restoreDefaults" => self.restore_defaults(),
            "deleteProfile" => {
                let id: String = arg(args, 0)?;
                let mut list = self.profiles.lock().unwrap();
                list.retain(|x| x.get("id").and_then(Value::as_str) != Some(id.as_str()));
                write_json(
                    &self.data_dir.join("profiles.json"),
                    &Value::Array(list.clone()),
                )?;
                Ok(Value::Null)
            }

            "getHardware" => Ok(self.hardware(arg::<Option<bool>>(args, 0)?.unwrap_or(false))),
            "getRecommendations" => Ok(Value::Array(crate::hardware::recommendations(
                &self.hardware(false),
            ))),
            "getMonitorHistory" => Ok(Value::Array(self.monitor.history())),
            "startMonitor" => {
                if let Some(emit) = self.emit_monitor.get() {
                    self.monitor.start(emit.clone());
                }
                Ok(Value::Null)
            }
            "stopMonitor" => {
                self.monitor.stop();
                Ok(Value::Null)
            }
            "getGpuDetails" => Ok(self.gpu_details()),
            "setNvidiaSetting" => {
                self.set_nvidia_setting(arg(args, 0)?, arg(args, 1)?, arg(args, 2)?)
            }
            _ => Err(format!("Unknown method {method}")),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Simulation end to end through the UI dispatcher: reads the real system,
    /// writes nothing to it, and records a simulated snapshot.
    #[test]
    fn simulated_apply_and_revert_through_dispatcher() {
        let dir = std::env::temp_dir().join(format!("suprabbys-backend-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let b = Backend::new(dir.clone(), "test".into()).unwrap();
        assert_eq!(b.call("getStatus", &[]).unwrap()["mode"], "simulation");

        // Pick a registry-only HKCU tweak that is not applied yet.
        let ids: Vec<String> = b
            .engine
            .tweaks()
            .iter()
            .filter(|t| {
                t.actions
                    .iter()
                    .all(|a| matches!(a, TweakAction::Registry(r) if r.path.starts_with("HKCU")))
            })
            .map(|t| t.id.clone())
            .collect();
        let states = b.call("detect", &[json!(ids)]).unwrap();
        let id = states
            .as_array()
            .unwrap()
            .iter()
            .find(|s| s["status"] == "Not Applied")
            .expect("an unapplied HKCU tweak")["id"]
            .as_str()
            .unwrap()
            .to_string();
        let real_before = b
            .real
            .reg_read("HKCU\\Control Panel\\Desktop", "MenuShowDelay")
            .unwrap();

        let out = b.call("apply", &[json!([id]), json!({})]).unwrap();
        let r = &out["results"][0];
        assert_eq!(r["ok"], true, "{out}");
        assert_eq!(r["simulated"], true);
        assert!(
            out.get("restorePoint").is_none(),
            "no restore point in simulation"
        );
        assert_eq!(
            b.call("detect", &[json!([id])]).unwrap()[0]["status"],
            "Applied"
        );

        let hist = b.call("getHistory", &[]).unwrap();
        assert_eq!(hist[0]["simulated"], true);
        assert!(dir.join("history.json").exists(), "snapshot persisted");

        assert_eq!(b.call("revert", &[json!(id)]).unwrap()["ok"], true);
        assert_eq!(
            b.call("detect", &[json!([id])]).unwrap()[0]["status"],
            "Not Applied"
        );
        assert_eq!(
            b.real
                .reg_read("HKCU\\Control Panel\\Desktop", "MenuShowDelay")
                .unwrap(),
            real_before
        );

        // Managers: simulated writes go through the engine and never reach Windows.
        let reg_path = "HKCU\\Software\\SUPRABBYS-Test";
        let r = b
            .call(
                "registrySet",
                &[
                    json!(reg_path),
                    json!("Probe"),
                    json!("REG_DWORD"),
                    json!(7),
                ],
            )
            .unwrap();
        assert_eq!(r["ok"], true, "{r}");
        assert_eq!(r["simulated"], true);
        assert!(b.real.reg_read(reg_path, "Probe").unwrap().is_none());
        assert!(b
            .call(
                "registrySet",
                &[json!("HKU\\x"), json!("a"), json!("REG_SZ"), json!("b")]
            )
            .is_err());
        assert!(b
            .call("bcdSet", &[json!("device"), json!("partition=C:")])
            .unwrap_err()
            .contains("protected"));
        assert!(b
            .call("setActivePowerPlan", &[json!("not-a-guid")])
            .is_err());
        let plans = b.call("listPowerPlans", &[]).unwrap();
        let plans = plans.as_array().unwrap();
        assert!(!plans.is_empty(), "powercfg lists at least one plan");
        let real_active = b.real.ps("powercfg /getactivescheme", &[]).unwrap().stdout;
        if let Some(other) = plans.iter().find(|p| p["active"] == false) {
            let guid = other["guid"].as_str().unwrap();
            let r = b.call("setActivePowerPlan", &[json!(guid)]).unwrap();
            assert_eq!(r["ok"], true, "{r}");
            assert_eq!(r["simulated"], true);
            let after = b.call("listPowerPlans", &[]).unwrap();
            let active: Vec<_> = after
                .as_array()
                .unwrap()
                .iter()
                .filter(|p| p["active"] == true)
                .collect();
            assert_eq!(active.len(), 1);
            assert_eq!(active[0]["guid"], guid, "simulated activation is visible");
        }
        assert_eq!(
            b.real.ps("powercfg /getactivescheme", &[]).unwrap().stdout,
            real_active,
            "real power plan untouched"
        );
        assert!(b.call("listStartup", &[]).unwrap().is_array());

        assert!(b.call("nope", &[]).is_err());
        let _ = std::fs::remove_dir_all(&dir);
    }

    fn temp_backend(tag: &str) -> (Backend, PathBuf) {
        let dir = std::env::temp_dir().join(format!("suprabbys-{tag}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        (Backend::new(dir.clone(), "test".into()).unwrap(), dir)
    }

    #[test]
    fn profiles_undo_in_order_and_restore_defaults_clears_the_rest() {
        let (b, dir) = temp_backend("profiles");
        // Whatever this PC has not set yet, one registry value each.
        let all: Vec<String> = b
            .engine
            .tweaks()
            .iter()
            .filter(|t| matches!(&t.actions[..], [TweakAction::Registry(r)] if r.path.starts_with("HKCU")))
            .map(|t| t.id.clone())
            .collect();
        let all = json!(all);
        let free: Vec<String> = b
            .call("detect", &[all])
            .unwrap()
            .as_array()
            .unwrap()
            .iter()
            .filter(|s| s["status"] == "Not Applied")
            .map(|s| s["id"].as_str().unwrap().to_string())
            .collect();
        assert!(free.len() >= 2, "needs two settings that are not set yet");
        let status = |id: &str| {
            b.call("detect", &[json!([id])]).unwrap()[0]["status"]
                .as_str()
                .unwrap()
                .to_string()
        };
        let apply = |id: &str, name: &str, tweak: &str| {
            b.call(
                "applyProfile",
                &[json!({ "id": id, "name": name }), json!([tweak]), json!({})],
            )
            .unwrap()
        };
        assert!(b.call("getLastProfile", &[]).unwrap().is_null());
        apply("p1", "One", &free[0]);
        apply("p2", "Two", &free[1]);
        assert_eq!(b.call("getLastProfile", &[]).unwrap()["name"], "Two");
        assert_eq!(b.call("getLastProfile", &[]).unwrap()["simulated"], true);

        let undone = b.call("undoLastProfile", &[]).unwrap();
        assert_eq!(undone["profile"]["name"], "Two");
        assert_eq!(status(&free[0]), "Applied");
        assert_eq!(status(&free[1]), "Not Applied");
        assert_eq!(b.call("getLastProfile", &[]).unwrap()["name"], "One");

        b.call("restoreDefaults", &[]).unwrap();
        assert_eq!(status(&free[0]), "Not Applied");
        assert!(b.call("getLastProfile", &[]).unwrap().is_null());
        assert!(b.call("undoLastProfile", &[]).is_err());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn invalid_requests_are_refused() {
        let (b, dir) = temp_backend("invalid");
        assert!(b
            .call("exportBenchmarks", &[json!([]), json!("csv")])
            .is_err());
        assert!(b
            .call("exportBenchmarks", &[json!([]), json!("exe")])
            .is_err());
        let lab = json!({ "exe": "cs2.exe", "seconds": 30, "repeats": 3, "mode": "affinity", "candidateIds": ["one-thread-per-core"] });
        assert!(
            b.call("runLab", &[lab]).is_err(),
            "the lab never touches a process in simulation"
        );
        for exe in ["..\\x.exe", "notepad", "", "lsass.exe"] {
            let c = json!({ "exe": exe, "name": "x", "mode": "affinity", "lps": [0], "label": "x", "enabled": true, "source": "manual" });
            assert!(b.call("saveGameConfig", &[c]).is_err(), "{exe:?}");
        }
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn only_machine_wide_changes_need_the_helper() {
        let (b, dir) = temp_backend("helper");
        assert!(b.per_user_only(&["windows.explorer-show-file-extensions".into()]));
        assert!(!b.per_user_only(&["services.disable-diagtrack".into()]));
        assert!(!b.per_user_only(&["does.not-exist".into()]));
        // Nothing to elevate for while simulating.
        assert!(!b.needs_helper("apply", &[json!(["services.disable-diagtrack"])]));
        let _ = std::fs::remove_dir_all(&dir);
    }
}
