//! Rust port of src/backend/backend.ts (in progress). The UI calls it through
//! one whitelisted `api(method, args)` command, exactly like the Electron IPC
//! bridge. Methods not ported yet return an explicit error instead of data.

use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use serde_json::{json, Map, Value};
use suprabbys_engine::executor::Executor;
use suprabbys_engine::executors::simulation::SimulationExecutor;
use suprabbys_engine::executors::windows::{run_powershell, WindowsExecutor};
use suprabbys_engine::history::FileHistoryStore;
use suprabbys_engine::*;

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
}

fn default_settings() -> Map<String, Value> {
    match json!({
        "mode": "simulation",
        "accent": "blue",
        "createRestorePoint": true,
        "confirmHighRisk": true,
        "presentMonPath": "",
        "reduceMotion": false,
        "monitorOnDashboard": true
    }) {
        Value::Object(m) => m,
        _ => unreachable!(),
    }
}

/// Atomic JSON write (temp file + rename), like src/node/json-store.ts.
fn write_json(path: &PathBuf, v: &Value) -> Result<(), String> {
    if let Some(d) = path.parent() {
        std::fs::create_dir_all(d).map_err(|e| e.to_string())?;
    }
    let tmp = path.with_extension("json.tmp");
    std::fs::write(&tmp, serde_json::to_string_pretty(v).unwrap()).map_err(|e| e.to_string())?;
    std::fs::rename(&tmp, path).map_err(|e| e.to_string())
}

fn read_json(path: &PathBuf) -> Option<Value> {
    serde_json::from_str(&std::fs::read_to_string(path).ok()?).ok()
}

fn arg<T: serde::de::DeserializeOwned>(args: &[Value], i: usize) -> Result<T, String> {
    serde_json::from_value(args.get(i).cloned().unwrap_or(Value::Null)).map_err(|e| format!("Invalid argument {i}: {e}"))
}

fn to_value<T: serde::Serialize>(v: T) -> Result<Value, String> {
    serde_json::to_value(v).map_err(|e| e.to_string())
}

impl Backend {
    pub fn new(data_dir: PathBuf, version: String) -> Result<Self, String> {
        let tweaks = load_tweaks(TWEAKS_JSON).map_err(|e| format!("Tweak database is invalid: {e}"))?;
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
        let builtin_profiles: Vec<Value> = serde_json::from_str(PROFILES_JSON).map_err(|e| e.to_string())?;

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
        };
        b.engine.set_executor(b.executor_for(&b.mode()));
        Ok(b)
    }

    fn mode(&self) -> String {
        self.settings.lock().unwrap().get("mode").and_then(Value::as_str).unwrap_or("simulation").to_string()
    }

    fn executor_for(&self, mode: &str) -> Arc<dyn Executor> {
        if mode == "live" { self.real.clone() } else { self.sim.clone() }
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
            "version": self.version,
            "profile": profile,
            "pendingRestart": self.pending_restart.load(Ordering::Relaxed),
        })
    }

    fn set_mode(&self, mode: &str) -> Result<Value, String> {
        if mode != "live" && mode != "simulation" {
            return Err(format!("Unknown mode {mode}"));
        }
        self.settings.lock().unwrap().insert("mode".into(), Value::String(mode.into()));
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
            let why = out.strip_prefix("ERR:").map(str::to_string).filter(|s| !s.is_empty()).unwrap_or_else(|| r.stderr.trim().to_string());
            json!({ "ok": false, "message": format!("Restore point failed: {why} — is System Protection enabled for the system drive?") })
        }
    }

    fn apply(&self, ids: Vec<String>, opts: Value) -> Result<Value, String> {
        let options = ApplyOptions {
            batch_id: None,
            force: opts.get("force").and_then(Value::as_bool).unwrap_or(false),
            confirm_irreversible: opts.get("confirmIrreversible").and_then(Value::as_bool).unwrap_or(false),
        };
        let create_rp = self.settings.lock().unwrap().get("createRestorePoint").and_then(Value::as_bool).unwrap_or(true);
        let restore_point = (self.mode() == "live" && create_rp && ids.len() > 1)
            .then(|| self.create_restore_point(&format!("SUPRABBYS — before applying {} tweaks", ids.len())));
        let res = self.engine.apply_many(&ids, &options);
        for r in &res.results {
            if r.ok && r.skipped.is_none() && !r.simulated {
                if let Ok(t) = self.engine.get(&r.id) {
                    if t.restart != RestartRequirement::None {
                        self.pending_restart.store(true, Ordering::Relaxed);
                    }
                }
            }
        }
        let mut v = to_value(&res)?;
        if let Some(rp) = restore_point {
            v["restorePoint"] = rp;
        }
        Ok(v)
    }

    fn save_profile(&self, p: Value) -> Result<Value, String> {
        let id = p.get("id").and_then(Value::as_str).ok_or("Profile needs an id")?.to_string();
        if id.starts_with("builtin.") {
            return Err("Built-in profiles cannot be modified — save a copy instead.".into());
        }
        let valid: std::collections::HashSet<&str> = self.engine.tweaks().iter().map(|t| t.id.as_str()).collect();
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
        write_json(&self.data_dir.join("profiles.json"), &Value::Array(list.clone()))?;
        Ok(profile)
    }

    /// Dispatch one UI call. Every method name the UI may use is listed here.
    pub fn call(&self, method: &str, args: &[Value]) -> Result<Value, String> {
        match method {
            "getStatus" => Ok(self.status()),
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
                let states: Vec<TweakState> =
                    self.engine.detect_all(ids.as_deref(), 8).into_iter().collect::<Result<_, _>>()?;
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

            "listServices" => to_value(self.engine.executor().service_list().map_err(|e| e.full())?),
            "registryList" => {
                let path: String = arg(args, 0)?;
                let l = self.engine.executor().reg_list(&path).map_err(|e| e.full())?;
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
            "deleteProfile" => {
                let id: String = arg(args, 0)?;
                let mut list = self.profiles.lock().unwrap();
                list.retain(|x| x.get("id").and_then(Value::as_str) != Some(id.as_str()));
                write_json(&self.data_dir.join("profiles.json"), &Value::Array(list.clone()))?;
                Ok(Value::Null)
            }

            // Hardware detection, the live monitor and benchmarking are not ported yet.
            // Report "no data" rather than inventing any.
            "getHardware" => Ok(Value::Null),
            "getRecommendations" | "getMonitorHistory" | "listBenchmarks" => Ok(json!([])),
            "startMonitor" | "stopMonitor" => Ok(Value::Null),

            "setServiceStart" | "listStartup" | "setStartupEnabled" | "registrySet" | "registryDelete" | "bcdSet"
            | "listPowerPlans" | "setActivePowerPlan" | "exportProfile" | "importProfile" | "importBenchmarkCsv"
            | "runPresentMon" | "runMicroBenchmark" | "deleteBenchmark" | "compareBenchmarks" | "exportBenchmarkReport"
            | "exportDiagnostics" => Err(format!("\"{method}\" is not available in the Rust build yet.")),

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
            .filter(|t| t.actions.iter().all(|a| matches!(a, TweakAction::Registry(r) if r.path.starts_with("HKCU"))))
            .map(|t| t.id.clone())
            .collect();
        let states = b.call("detect", &[json!(ids)]).unwrap();
        let id = states.as_array().unwrap().iter().find(|s| s["status"] == "Not Applied").expect("an unapplied HKCU tweak")["id"]
            .as_str()
            .unwrap()
            .to_string();
        let real_before = b.real.reg_read("HKCU\\Control Panel\\Desktop", "MenuShowDelay").unwrap();

        let out = b.call("apply", &[json!([id]), json!({})]).unwrap();
        let r = &out["results"][0];
        assert_eq!(r["ok"], true, "{out}");
        assert_eq!(r["simulated"], true);
        assert!(out.get("restorePoint").is_none(), "no restore point in simulation");
        assert_eq!(b.call("detect", &[json!([id])]).unwrap()[0]["status"], "Applied");

        let hist = b.call("getHistory", &[]).unwrap();
        assert_eq!(hist[0]["simulated"], true);
        assert!(dir.join("history.json").exists(), "snapshot persisted");

        assert_eq!(b.call("revert", &[json!(id)]).unwrap()["ok"], true);
        assert_eq!(b.call("detect", &[json!([id])]).unwrap()[0]["status"], "Not Applied");
        assert_eq!(b.real.reg_read("HKCU\\Control Panel\\Desktop", "MenuShowDelay").unwrap(), real_before);

        assert!(b.call("exportDiagnostics", &[]).unwrap_err().contains("not available in the Rust build yet"));
        assert!(b.call("nope", &[]).is_err());
        let _ = std::fs::remove_dir_all(&dir);
    }
}
