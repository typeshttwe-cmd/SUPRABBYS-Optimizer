//! Benchmark captures, the Affinity Lab and per-game CPU affinity.
//!
//! Affinity is a property of a running process: it disappears when the game
//! exits and nothing is written to the registry or the game's files.

use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use suprabbys_engine::affinity::{candidates, evaluate, schedule, CandidateResult, DEFAULT_ID};
use suprabbys_engine::bench::{
    compare, downsample, frame_stats, mean, parse_csv, percentile, round, runs_to_csv,
    BenchmarkRun, Capture, FrameStats, MicroBench, SystemUsage,
};
use suprabbys_engine::engine::new_id;
use suprabbys_engine::types::{now_iso, TweakStatus};

use super::managers::save_text_file;
use super::{arg, read_json, to_value, write_json, Backend};
use crate::cpu::{self, Mode, Original};
use crate::etw::{self, FrameCapture};

/// Games offered by default: (executable, name).
const KNOWN_GAMES: [(&str, &str); 8] = [
    ("cs2.exe", "Counter-Strike 2"),
    ("FortniteClient-Win64-Shipping.exe", "Fortnite"),
    ("RocketLeague.exe", "Rocket League"),
    ("RainbowSix.exe", "Rainbow Six Siege"),
    ("RainbowSix_Vulkan.exe", "Rainbow Six Siege (Vulkan)"),
    ("javaw.exe", "Minecraft: Java Edition"),
    ("Minecraft.Windows.exe", "Minecraft for Windows"),
    ("acs.exe", "Assetto Corsa"),
];

/// Parts of Windows and anti-cheat services whose affinity must stay alone.
const PROTECTED: [&str; 17] = [
    "audiodg.exe",
    "beservice.exe",
    "csrss.exe",
    "dwm.exe",
    "easyanticheat.exe",
    "easyanticheat_eos.exe",
    "explorer.exe",
    "faceitservice.exe",
    "fontdrvhost.exe",
    "lsass.exe",
    "msmpeng.exe",
    "services.exe",
    "smss.exe",
    "svchost.exe",
    "vgc.exe",
    "wininit.exe",
    "winlogon.exe",
];

/// A program file name whose processes may get an affinity.
fn tunable_exe(name: &str) -> Result<String, String> {
    let exe = cpu::valid_exe(name)?;
    if PROTECTED.contains(&exe.to_lowercase().as_str()) {
        return Err(format!(
            "{exe} belongs to Windows or an anti-cheat and is left alone."
        ));
    }
    Ok(exe)
}

const MAX_RUNS: usize = 500;
const MAX_LABS: usize = 50;
/// Time for the scheduler and the game to settle after a change.
const SETTLE: Duration = Duration::from_secs(3);

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GameConfig {
    exe: String,
    name: String,
    mode: Mode,
    lps: Vec<u32>,
    label: String,
    enabled: bool,
    /// `lab` or `manual`.
    source: String,
    #[serde(default)]
    updated_at: String,
}

struct Applied {
    exe: String,
    original: Original,
}

#[derive(Default)]
pub struct LabState {
    pub cancel: AtomicBool,
    pub busy: AtomicBool,
    /// Processes SUPRABBYS restricted, with what they had before.
    applied: Mutex<HashMap<u32, Applied>>,
    /// Processes that refused, so they are not retried every few seconds.
    refused: Mutex<HashMap<u32, String>>,
}

/// Clears the busy flag however the operation ends.
struct Busy<'a>(&'a AtomicBool);
impl Drop for Busy<'_> {
    fn drop(&mut self) {
        self.0.store(false, Ordering::SeqCst);
    }
}

/// Puts a process back to its original affinity however the lab ends.
struct Restore {
    pid: u32,
    original: Original,
}
impl Drop for Restore {
    fn drop(&mut self) {
        let _ = cpu::restore_affinity(self.pid, &self.original);
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CaptureRequest {
    process_name: String,
    seconds: u64,
    name: String,
    group: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct LabRequest {
    exe: String,
    seconds: u64,
    repeats: usize,
    mode: Mode,
    candidate_ids: Vec<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct LabResult {
    id: String,
    exe: String,
    created_at: String,
    seconds: u64,
    repeats: usize,
    mode: Mode,
    api: String,
    /// False when the lab was cancelled or the game closed.
    completed: bool,
    recommended: String,
    results: Vec<CandidateResult>,
}

fn running(exe: &str) -> Result<Vec<u32>, String> {
    let pids = cpu::pids_of(exe);
    if pids.is_empty() {
        return Err(format!("{exe} is not running. Start the game first."));
    }
    Ok(pids)
}

impl Backend {
    fn list(&self, file: &str) -> Vec<Value> {
        match read_json(&self.data_dir.join(file)) {
            Some(Value::Array(a)) => a,
            _ => vec![],
        }
    }

    fn save_list(&self, file: &str, items: Vec<Value>) -> Result<(), String> {
        write_json(&self.data_dir.join(file), &Value::Array(items))
    }

    fn remove_from(&self, file: &str, id: &str) -> Result<Value, String> {
        let mut l = self.list(file);
        l.retain(|x| x["id"] != id);
        self.save_list(file, l)?;
        Ok(Value::Null)
    }

    /// Newest first, capped.
    fn prepend(&self, file: &str, item: Value, max: usize) -> Result<Value, String> {
        let mut l = self.list(file);
        l.insert(0, item.clone());
        l.truncate(max);
        self.save_list(file, l)?;
        Ok(item)
    }

    fn progress(&self, v: Value) {
        if let Some(e) = self.emit_event.get() {
            e("lab", v);
        }
    }

    fn begin(&self) -> Result<Busy<'_>, String> {
        if self.lab.busy.swap(true, Ordering::SeqCst) {
            return Err("Another measurement is already running.".into());
        }
        self.lab.cancel.store(false, Ordering::SeqCst);
        Ok(Busy(&self.lab.busy))
    }

    /// Undo per-game affinities and hold the watcher while the helper measures.
    pub(super) fn pause_affinity(&self) -> Result<impl Drop + '_, String> {
        let b = self.begin()?;
        self.restore_exe("");
        Ok(b)
    }

    // ─────────── captures ───────────

    fn applied_live_tweaks(&self) -> Vec<String> {
        if self.mode() != "live" {
            return vec![]; // simulated changes did not affect the measurement
        }
        let states = self.engine.detect_all(None, 8).into_iter().flatten();
        states
            .filter(|s| s.status == TweakStatus::Applied)
            .map(|s| s.id)
            .collect()
    }

    fn usage_since(&self, from: u64) -> SystemUsage {
        let samples: Vec<Value> = self
            .monitor
            .history()
            .into_iter()
            .filter(|s| s["at"].as_u64().unwrap_or(0) >= from)
            .collect();
        let col = |a: &str, b: &str| -> Vec<f64> {
            samples.iter().filter_map(|s| s[a][b].as_f64()).collect()
        };
        let avg = |v: Vec<f64>| (!v.is_empty()).then(|| round(mean(&v), 1));
        SystemUsage {
            cpu_avg: avg(col("cpu", "usage")),
            gpu_avg: avg(col("gpu", "usage")),
            ram_used_mb_avg: avg(col("ram", "usedMB")),
            cpu_temp_max: None,
            gpu_temp_max: col("gpu", "tempC").into_iter().reduce(f64::max),
            samples: samples.len(),
        }
    }

    /// One capture with system telemetry recorded alongside.
    fn measure(
        &self,
        exe: &str,
        seconds: u64,
    ) -> Result<(FrameStats, FrameCapture, SystemUsage), String> {
        let pids = running(exe)?;
        let from = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_millis() as u64)
            .unwrap_or(0);
        let emit = self.emit_monitor.get().cloned();
        self.monitor
            .start(emit.unwrap_or_else(|| Arc::new(|_: Value| {})));
        let cap = etw::capture(
            &pids,
            Duration::from_secs(seconds),
            &self.lab.cancel,
            || !cpu::pids_of(exe).is_empty(),
        );
        self.monitor.stop();
        let cap = cap?;
        if cap.frametimes.len() < 100 {
            return Err(format!(
                "Only {} frames were recorded. Keep the game in the foreground.",
                cap.frametimes.len()
            ));
        }
        let stats = frame_stats(&Capture {
            frametimes: cap.frametimes.clone(),
            ..Default::default()
        })?;
        Ok((stats, cap, self.usage_since(from)))
    }

    fn save_run(&self, run: BenchmarkRun) -> Result<Value, String> {
        self.prepend("benchmarks.json", to_value(run)?, MAX_RUNS)
    }

    fn run_capture(&self, req: CaptureRequest) -> Result<Value, String> {
        let exe = cpu::valid_exe(&req.process_name)?;
        let _busy = self.begin()?;
        let (stats, cap, system) = self.measure(&exe, req.seconds.clamp(5, 600))?;
        self.save_run(BenchmarkRun {
            id: new_id("bench"),
            name: req.name.chars().take(80).collect(),
            group: req.group.chars().take(80).collect(),
            created_at: now_iso(),
            source: "etw".into(),
            application: exe,
            stats: Some(stats),
            system: Some(system),
            applied_tweaks: self.applied_live_tweaks(),
            frametimes: downsample(&cap.frametimes, 2000),
            notes: Some(cap.api.into()),
            micro: None,
        })
    }

    fn import_csv(&self, meta: Value) -> Result<Value, String> {
        let Some(path) = rfd::FileDialog::new()
            .set_title("Import PresentMon / CapFrameX CSV")
            .add_filter("CSV", &["csv"])
            .pick_file()
        else {
            return Ok(Value::Null);
        };
        if std::fs::metadata(&path).map_err(|e| e.to_string())?.len() > 512 * 1024 * 1024 {
            return Err("The file is too large.".into());
        }
        let text =
            String::from_utf8_lossy(&std::fs::read(&path).map_err(|e| e.to_string())?).into_owned();
        let cap = parse_csv(&text)?;
        self.save_run(BenchmarkRun {
            id: new_id("bench"),
            name: meta["name"].as_str().unwrap_or("Import").into(),
            group: meta["group"].as_str().unwrap_or("Baseline").into(),
            created_at: now_iso(),
            source: "import".into(),
            application: cap.application.clone(),
            stats: Some(frame_stats(&cap)?),
            system: None,
            applied_tweaks: vec![],
            frametimes: downsample(&cap.frametimes, 2000),
            notes: None,
            micro: None,
        })
    }

    fn timer_test(&self, meta: Value) -> Result<Value, String> {
        const N: usize = 300;
        let mut ms: Vec<f64> = (0..N)
            .map(|_| {
                let t = std::time::Instant::now();
                std::thread::sleep(Duration::from_millis(1));
                t.elapsed().as_secs_f64() * 1000.0
            })
            .collect();
        ms.sort_by(f64::total_cmp);
        self.save_run(BenchmarkRun {
            id: new_id("bench"),
            name: meta["name"].as_str().unwrap_or("Timer precision").into(),
            group: meta["group"].as_str().unwrap_or("Baseline").into(),
            created_at: now_iso(),
            source: "microbench".into(),
            application: "Timer precision (1 ms sleep)".into(),
            stats: None,
            system: None,
            applied_tweaks: self.applied_live_tweaks(),
            frametimes: vec![],
            notes: None,
            micro: Some(MicroBench {
                sleep_requested_ms: 1.0,
                sleep_avg_ms: round(mean(&ms), 3),
                sleep_p99_ms: round(percentile(&ms, 99.0), 3),
                sleep_max_ms: round(ms[N - 1], 3),
                iterations: N,
            }),
        })
    }

    fn compare_runs(&self, a: Vec<String>, b: Vec<String>) -> Result<Value, String> {
        let runs: Vec<BenchmarkRun> = self
            .list("benchmarks.json")
            .into_iter()
            .filter_map(|r| serde_json::from_value(r).ok())
            .collect();
        let pick = |ids: &[String]| -> Vec<&FrameStats> {
            runs.iter()
                .filter(|r| ids.contains(&r.id))
                .filter_map(|r| r.stats.as_ref())
                .collect()
        };
        to_value(compare(&pick(&a), &pick(&b)))
    }

    /// Save the selected runs (all when `ids` is empty) as CSV, JSON or an HTML report.
    fn export_runs(
        &self,
        ids: Vec<String>,
        format: String,
        html: Option<String>,
    ) -> Result<Value, String> {
        let mut runs = self.list("benchmarks.json");
        runs.retain(|r| ids.is_empty() || ids.iter().any(|i| r["id"] == i.as_str()));
        if runs.is_empty() {
            return Err("There are no runs to export.".into());
        }
        let text = match format.as_str() {
            "csv" => {
                let runs = runs.into_iter().map(serde_json::from_value);
                runs_to_csv(&runs.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())?)
            }
            "json" => serde_json::to_string_pretty(&json!({
                "format": "suprabbys-benchmarks", "version": 1, "exportedAt": now_iso(), "runs": runs,
            }))
            .map_err(|e| e.to_string())?,
            // The report itself is laid out by the UI.
            "html" => html.ok_or("Missing report")?,
            _ => return Err("Unknown export format".into()),
        };
        let name = format!("suprabbys-benchmarks-{}.{format}", &now_iso()[..10]);
        Ok(json!(save_text_file(&name, &text)?))
    }

    // ─────────── lab ───────────

    fn run_lab(&self, req: LabRequest) -> Result<Value, String> {
        if self.mode() != "live" {
            return Err("The lab changes the affinity of a running game. Switch to Live mode in Settings first.".into());
        }
        let exe = tunable_exe(&req.exe)?;
        let seconds = req.seconds.clamp(10, 180);
        let repeats = req.repeats.clamp(2, 5);
        let topo = cpu::topology();
        let cands: Vec<_> = candidates(&topo)
            .into_iter()
            .filter(|c| c.id == DEFAULT_ID || req.candidate_ids.contains(&c.id))
            .collect();
        if cands.len() < 2 {
            return Err("Select at least one configuration to compare with the default.".into());
        }
        let _busy = self.begin()?;
        self.restore_exe(&exe); // measure from the game's own state

        // The process that presents frames is the one to restrict.
        self.progress(json!({ "exe": exe, "step": 0, "phase": "detect" }));
        let probe = etw::capture(
            &running(&exe)?,
            Duration::from_secs(2),
            &self.lab.cancel,
            || true,
        )?;
        let (pid, api) = (probe.pid, probe.api.to_string());
        let original = cpu::read_affinity(pid)?;
        let restore = Restore {
            pid,
            original: original.clone(),
        };

        let order = schedule(cands.len(), repeats);
        let mut runs: Vec<Vec<FrameStats>> = vec![vec![]; cands.len()];
        let mut failures: Vec<Option<String>> = vec![None; cands.len()];
        let mut completed = true;
        for (step, &i) in order.iter().enumerate() {
            if failures[i].is_some() {
                continue;
            }
            let c = &cands[i];
            self.progress(json!({
                "exe": exe, "step": step + 1, "total": order.len(), "candidate": c.label,
                "phase": "capture", "seconds": seconds,
            }));
            let set = cpu::restore_affinity(pid, &original).and_then(|_| {
                if i == 0 {
                    Ok(())
                } else {
                    cpu::set_affinity(pid, &c.lps, req.mode)
                }
            });
            if let Err(e) = set {
                if i == 0 {
                    return Err(e);
                }
                failures[i] = Some(e);
                continue;
            }
            std::thread::sleep(SETTLE);
            match self.measure(&exe, seconds) {
                Ok((stats, _, _)) => {
                    self.progress(json!({
                        "exe": exe, "step": step + 1, "total": order.len(), "candidate": c.label,
                        "phase": "result", "avgFps": stats.avg_fps, "low1Fps": stats.low1_fps,
                    }));
                    runs[i].push(stats);
                }
                Err(e) => {
                    let gone = !cpu::pids_of(&exe).contains(&pid);
                    if self.lab.cancel.load(Ordering::Relaxed) {
                        completed = false;
                    } else if gone {
                        completed = false;
                        failures[i] =
                            Some("The game closed while this configuration was active.".into());
                    } else {
                        failures[i] = Some(e);
                    }
                    if !completed {
                        break;
                    }
                }
            }
        }
        drop(restore);
        if runs[0].is_empty() {
            return Err("The lab ended before the default configuration was measured.".into());
        }
        let (results, mut recommended) = evaluate(&cands, runs, &failures, repeats);
        if !completed {
            recommended = DEFAULT_ID.into();
        }
        let r = LabResult {
            id: new_id("lab"),
            exe,
            created_at: now_iso(),
            seconds,
            repeats,
            mode: req.mode,
            api,
            completed,
            recommended,
            results,
        };
        self.prepend("labs.json", to_value(r)?, MAX_LABS)
    }

    // ─────────── per-game affinity ───────────

    fn games(&self) -> Vec<GameConfig> {
        let l = self.list("games.json").into_iter();
        l.filter_map(|g| serde_json::from_value(g).ok()).collect()
    }

    fn save_games(&self, g: &[GameConfig]) -> Result<(), String> {
        self.save_list(
            "games.json",
            g.iter()
                .filter_map(|g| serde_json::to_value(g).ok())
                .collect(),
        )
    }

    fn list_games(&self) -> Value {
        let configs = self.games();
        let procs = cpu::processes();
        let applied = self.lab.applied.lock().unwrap();
        let refused = self.lab.refused.lock().unwrap();
        let row = |exe: &str, name: &str, config: Option<&GameConfig>| {
            let pids: Vec<u32> = procs
                .iter()
                .filter(|p| p.exe.eq_ignore_ascii_case(exe))
                .map(|p| p.pid)
                .collect();
            json!({
                "exe": exe, "name": name, "running": !pids.is_empty(), "config": config,
                "active": pids.iter().any(|p| applied.contains_key(p)),
                "error": pids.iter().find_map(|p| refused.get(p)),
            })
        };
        let mut out: Vec<Value> = KNOWN_GAMES
            .iter()
            .map(|(exe, name)| {
                let c = configs.iter().find(|c| c.exe.eq_ignore_ascii_case(exe));
                row(exe, name, c)
            })
            .collect();
        for c in &configs {
            let known = |k: &(&str, &str)| k.0.eq_ignore_ascii_case(&c.exe);
            if !KNOWN_GAMES.iter().any(known) {
                out.push(row(&c.exe, &c.name, Some(c)));
            }
        }
        Value::Array(out)
    }

    fn save_game(&self, mut c: GameConfig) -> Result<Value, String> {
        c.exe = tunable_exe(&c.exe)?;
        cpu::topology().check(&c.lps)?;
        c.lps.sort_unstable();
        c.lps.dedup();
        c.name = c.name.chars().take(80).collect();
        c.label = c.label.chars().take(80).collect();
        c.updated_at = now_iso();
        let mut all = self.games();
        all.retain(|x| !x.exe.eq_ignore_ascii_case(&c.exe));
        all.push(c.clone());
        self.save_games(&all)?;
        self.restore_exe(&c.exe);
        self.affinity_tick();
        Ok(self.list_games())
    }

    fn delete_game(&self, exe: &str) -> Result<Value, String> {
        let mut all = self.games();
        all.retain(|x| !x.exe.eq_ignore_ascii_case(exe));
        self.save_games(&all)?;
        self.restore_exe(exe);
        Ok(self.list_games())
    }

    /// Give running instances of `exe` (or every game) their original affinity back.
    fn restore_exe(&self, exe: &str) {
        let mut applied = self.lab.applied.lock().unwrap();
        applied.retain(|pid, a| {
            if !exe.is_empty() && !a.exe.eq_ignore_ascii_case(exe) {
                return true;
            }
            let _ = cpu::restore_affinity(*pid, &a.original);
            false
        });
        self.lab.refused.lock().unwrap().clear();
    }

    /// Turn off every per-game configuration and undo the ones in effect.
    fn restore_all_affinity(&self) -> Result<Value, String> {
        let mut all = self.games();
        for g in all.iter_mut() {
            g.enabled = false;
        }
        self.save_games(&all)?;
        self.restore_exe("");
        Ok(self.list_games())
    }

    fn affinity_tick(&self) {
        if self.mode() != "live" || self.lab.busy.load(Ordering::SeqCst) {
            return;
        }
        let configs: Vec<GameConfig> = self.games().into_iter().filter(|g| g.enabled).collect();
        if configs.is_empty() {
            return;
        }
        let procs = cpu::processes();
        let alive: HashSet<u32> = procs.iter().map(|p| p.pid).collect();
        let mut applied = self.lab.applied.lock().unwrap();
        let mut refused = self.lab.refused.lock().unwrap();
        applied.retain(|p, _| alive.contains(p));
        refused.retain(|p, _| alive.contains(p));
        for p in &procs {
            let Some(c) = configs.iter().find(|c| c.exe.eq_ignore_ascii_case(&p.exe)) else {
                continue;
            };
            if applied.contains_key(&p.pid) || refused.contains_key(&p.pid) {
                continue;
            }
            let original = cpu::read_affinity(p.pid);
            let done =
                original.and_then(|o| cpu::set_affinity(p.pid, &c.lps, c.mode).map(|_| o.clone()));
            match done {
                Ok(original) => {
                    let exe = c.exe.clone();
                    applied.insert(p.pid, Applied { exe, original });
                }
                Err(e) => {
                    refused.insert(p.pid, e);
                }
            }
        }
    }

    /// Applies saved configurations when a game starts. A process list every
    /// 4 s, and only while at least one configuration is enabled.
    pub fn start_affinity_watcher(self: &Arc<Self>) {
        let me = Arc::downgrade(self);
        std::thread::spawn(move || loop {
            std::thread::sleep(Duration::from_secs(4));
            let Some(b) = me.upgrade() else { return };
            b.affinity_tick();
        });
    }

    /// Methods of this module; `None` when `method` is not one of them.
    pub(super) fn call_lab(&self, method: &str, args: &[Value]) -> Option<Result<Value, String>> {
        let r = match method {
            "getTopology" => {
                let t = cpu::topology();
                Ok(json!({
                    "candidates": candidates(&t), "topology": t, "gpuInterrupts": cpu::gpu_interrupts(),
                }))
            }
            "listGames" => Ok(self.list_games()),
            "saveGameConfig" => (|| self.save_game(arg(args, 0)?))(),
            "deleteGameConfig" => (|| self.delete_game(&arg::<String>(args, 0)?))(),
            "restoreAffinity" => self.restore_all_affinity(),
            "runLab" => (|| self.run_lab(arg(args, 0)?))(),
            "listLabs" => Ok(Value::Array(self.list("labs.json"))),
            "deleteLab" => (|| self.remove_from("labs.json", &arg::<String>(args, 0)?))(),
            "runCapture" => (|| self.run_capture(arg(args, 0)?))(),
            "cancelCapture" => {
                self.lab.cancel.store(true, Ordering::SeqCst);
                Ok(Value::Null)
            }
            "listBenchmarks" => Ok(Value::Array(self.list("benchmarks.json"))),
            "importBenchmarkCsv" => (|| self.import_csv(arg(args, 0)?))(),
            "runMicroBenchmark" => (|| self.timer_test(arg(args, 0)?))(),
            "deleteBenchmark" => {
                (|| self.remove_from("benchmarks.json", &arg::<String>(args, 0)?))()
            }
            "compareBenchmarks" => (|| self.compare_runs(arg(args, 0)?, arg(args, 1)?))(),
            "exportBenchmarks" => {
                (|| self.export_runs(arg(args, 0)?, arg(args, 1)?, arg(args, 2)?))()
            }
            "runCpuBenchmark" => (|| {
                let _busy = self.begin()?;
                let mut v = cpu::benchmark(&cpu::topology(), Duration::from_millis(400));
                v["id"] = json!(new_id("cpu"));
                self.prepend("cpubench.json", v, 30)
            })(),
            "listCpuBenchmarks" => Ok(Value::Array(self.list("cpubench.json"))),
            _ => return None,
        };
        Some(r)
    }
}
