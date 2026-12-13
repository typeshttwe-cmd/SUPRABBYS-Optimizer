//! Parity check (read-only): the fast detection path (batched PowerShell,
//! cached AppX list, schtasks XML) must report exactly what the original
//! one-process-per-check path reports.
//!
//!   cargo run --release --example parity

use std::collections::BTreeMap;
use std::sync::Arc;
use std::time::{Duration, Instant};

use suprabbys_engine::compat::{ProfileCpu, ProfileOs, SystemProfile};
use suprabbys_engine::executor::*;
use suprabbys_engine::executors::simulation::SimulationExecutor;
use suprabbys_engine::executors::windows::{run_powershell, WindowsExecutor};
use suprabbys_engine::history::MemoryHistoryStore;
use suprabbys_engine::*;

/// The original slow behaviour: one PowerShell process per probe.
struct Reference(WindowsExecutor);

const T: Duration = Duration::from_secs(120);

impl Executor for Reference {
    fn simulated(&self) -> bool {
        false
    }
    fn name(&self) -> &'static str {
        "reference"
    }
    fn reg_read(&self, p: &str, n: &str) -> ExecResult<Option<RegValue>> {
        self.0.reg_read(p, n)
    }
    fn reg_write(&self, _: &str, _: &str, _: &RegValue) -> ExecResult<()> {
        Err(ExecError::new("read-only"))
    }
    fn reg_delete(&self, _: &str, _: &str) -> ExecResult<()> {
        Err(ExecError::new("read-only"))
    }
    fn reg_list(&self, p: &str) -> ExecResult<Option<RegListing>> {
        self.0.reg_list(p)
    }
    fn service_get(&self, n: &str) -> ExecResult<Option<ServiceInfo>> {
        self.0.service_get(n)
    }
    fn service_set_start(&self, _: &str, _: ServiceStartType) -> ExecResult<()> {
        Err(ExecError::new("read-only"))
    }
    fn service_stop(&self, _: &str) -> ExecResult<()> {
        Err(ExecError::new("read-only"))
    }
    fn service_start(&self, _: &str) -> ExecResult<()> {
        Err(ExecError::new("read-only"))
    }
    fn service_list(&self) -> ExecResult<Vec<ServiceInfo>> {
        self.0.service_list()
    }
    fn bcd_read(&self) -> ExecResult<std::collections::BTreeMap<String, String>> {
        self.0.bcd_read()
    }
    fn bcd_set(&self, _: &str, _: &str) -> ExecResult<()> {
        Err(ExecError::new("read-only"))
    }
    fn bcd_delete(&self, _: &str) -> ExecResult<()> {
        Err(ExecError::new("read-only"))
    }
    fn power_read(&self, s: &str, t: &str) -> ExecResult<Option<PowerSettingValue>> {
        self.0.power_read(s, t)
    }
    fn power_write(&self, _: &str, _: &str, _: PowerSettingValue) -> ExecResult<()> {
        Err(ExecError::new("read-only"))
    }
    fn power_unhide(&self, _: &str, _: &str) -> ExecResult<()> {
        Err(ExecError::new("read-only"))
    }
    fn task_get(&self, task: &str) -> ExecResult<TaskInfo> {
        let i = task.rfind('\\').unwrap_or(0);
        let (path, name) = (&task[..=i], &task[i + 1..]);
        let r = run_powershell(
            &format!(
                "$t = Get-ScheduledTask -TaskPath {} -TaskName {} -ErrorAction SilentlyContinue; if ($t) {{ [string]$t.State }} else {{ 'missing' }}",
                ps_quote(path),
                ps_quote(name)
            ),
            &[],
            T,
        );
        let s = r.stdout.trim();
        if r.code != 0 || s.is_empty() || s == "missing" {
            return Ok(TaskInfo {
                exists: false,
                enabled: false,
            });
        }
        Ok(TaskInfo {
            exists: true,
            enabled: s != "Disabled",
        })
    }
    fn task_set(&self, _: &str, _: bool) -> ExecResult<()> {
        Err(ExecError::new("read-only"))
    }
    fn ps(&self, script: &str, vars: &[(&str, &str)]) -> ExecResult<PsResult> {
        Ok(run_powershell(script, vars, T))
    }
    fn appx_installed(&self, pkg: &str) -> ExecResult<bool> {
        let r = run_powershell(
            &format!(
                "if (Get-AppxPackage -Name {}) {{ 'yes' }} else {{ 'no' }}",
                ps_quote(pkg)
            ),
            &[],
            T,
        );
        Ok(r.stdout.trim() == "yes")
    }
    fn appx_remove(&self, _: &str) -> ExecResult<()> {
        Err(ExecError::new("read-only"))
    }
}

fn run(
    exec: Arc<dyn Executor>,
    tweaks: &[TweakDefinition],
) -> (Duration, BTreeMap<String, Vec<(String, bool)>>) {
    let profile = SystemProfile {
        os: ProfileOs::Win11,
        build: 26200,
        cpu_vendor: ProfileCpu::Other,
        ..Default::default()
    };
    let sim = Arc::new(SimulationExecutor::new(exec, tweaks));
    let e = TweakEngine::new(
        sim,
        tweaks.to_vec(),
        Box::new(MemoryHistoryStore::default()),
        profile,
    )
    .unwrap();
    let t0 = Instant::now();
    let states = e.detect_all(None, 8);
    let dt = t0.elapsed();
    let map = states
        .into_iter()
        .flatten()
        .map(|s| {
            (
                s.id.clone(),
                s.actions
                    .iter()
                    .map(|a| (a.current.clone(), a.supported))
                    .collect(),
            )
        })
        .collect();
    (dt, map)
}

fn main() {
    let tweaks = load_tweaks(TWEAKS_JSON).unwrap();
    let (t_fast, fast) = run(Arc::new(WindowsExecutor::new()), &tweaks);
    let (t_ref, reference) = run(Arc::new(Reference(WindowsExecutor::new())), &tweaks);
    let mut diffs = 0;
    for (id, r) in &reference {
        let f = &fast[id];
        if f != r {
            diffs += 1;
            println!("DIFF {id}\n  reference: {r:?}\n  fast:      {f:?}");
        }
    }
    println!(
        "fast {:.1}s, reference {:.1}s, {} tweaks, {diffs} differences",
        t_fast.as_secs_f64(),
        t_ref.as_secs_f64(),
        reference.len()
    );
    std::process::exit(if diffs == 0 { 0 } else { 1 });
}
