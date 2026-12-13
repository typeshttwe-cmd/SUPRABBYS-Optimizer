//! SimulationExecutor: reads the REAL system through a base executor but keeps
//! every write in an in-memory overlay. Nothing is ever written to Windows.
//!
//! PowerShell actions are opaque, so their apply/revert scripts are never run:
//! the overlay records the expected detect output after apply and the previous
//! output after revert. Only registered read-only detect scripts reach the base.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::sync::{Arc, Mutex, MutexGuard};

use crate::executor::*;
use crate::types::{PowerShellAction, ServiceStartType, TweakAction, TweakDefinition};

#[derive(Clone)]
enum Over<T> {
    Set(T),
    Deleted,
}

#[derive(Default, Clone)]
struct SvcOverlay {
    start: Option<ServiceStartType>,
    status: Option<ServiceStatus>,
}

#[derive(Default)]
struct Overlay {
    /// key `path::name` (lowercase) → (original-case name, value)
    reg: HashMap<String, (String, Over<RegValue>)>,
    svc: HashMap<String, SvcOverlay>,
    bcd: HashMap<String, Over<String>>,
    power: HashMap<String, PowerSettingValue>,
    tasks: HashMap<String, bool>,
    appx_removed: HashSet<String>,
    ps_state: HashMap<String, String>,
    /// key `app|id` → simulated user value (None = deleted)
    nv: HashMap<String, Option<u32>>,
}

pub struct SimulationExecutor {
    base: Arc<dyn Executor>,
    o: Mutex<Overlay>,
    /// Detect scripts of the database: the only scripts allowed to reach the real system.
    read_only: Mutex<HashSet<String>>,
}

fn k(a: &str, b: &str) -> String {
    format!("{a}::{b}").to_lowercase()
}

impl SimulationExecutor {
    /// Wrap `base`; the detect scripts of `tweaks` are registered as read-only.
    pub fn new(base: Arc<dyn Executor>, tweaks: &[TweakDefinition]) -> Self {
        let mut read_only = HashSet::new();
        for t in tweaks {
            for a in &t.actions {
                if let TweakAction::PowerShell(p) = a {
                    read_only.insert(p.detect.clone());
                }
            }
        }
        SimulationExecutor {
            base,
            o: Mutex::new(Overlay::default()),
            read_only: Mutex::new(read_only),
        }
    }

    fn ov(&self) -> MutexGuard<'_, Overlay> {
        self.o.lock().unwrap_or_else(|p| p.into_inner())
    }

    /// Register the detect scripts of ad-hoc (manager) changes as read-only, like
    /// the database ones, so their state can be read in simulation.
    pub fn link_tweaks(&self, defs: &[TweakDefinition]) {
        let mut ro = self.read_only.lock().unwrap_or_else(|p| p.into_inner());
        for t in defs {
            for a in &t.actions {
                if let TweakAction::PowerShell(p) = a {
                    ro.insert(p.detect.clone());
                }
            }
        }
    }

    pub fn reset(&self) {
        *self.ov() = Overlay::default();
    }

    pub fn change_count(&self) -> usize {
        let o = self.ov();
        o.reg.len()
            + o.svc.len()
            + o.bcd.len()
            + o.power.len()
            + o.tasks.len()
            + o.appx_removed.len()
            + o.ps_state.len()
            + o.nv.len()
    }
}

impl Executor for SimulationExecutor {
    fn simulated(&self) -> bool {
        true
    }
    fn name(&self) -> &'static str {
        "simulation"
    }

    fn reg_read(&self, path: &str, name: &str) -> ExecResult<Option<RegValue>> {
        match self.ov().reg.get(&k(path, name)) {
            Some((_, Over::Deleted)) => return Ok(None),
            Some((_, Over::Set(v))) => return Ok(Some(v.clone())),
            None => {}
        }
        self.base.reg_read(path, name)
    }
    fn reg_write(&self, path: &str, name: &str, value: &RegValue) -> ExecResult<()> {
        self.ov()
            .reg
            .insert(k(path, name), (name.to_string(), Over::Set(value.clone())));
        Ok(())
    }
    fn reg_delete(&self, path: &str, name: &str) -> ExecResult<()> {
        self.ov()
            .reg
            .insert(k(path, name), (name.to_string(), Over::Deleted));
        Ok(())
    }
    /// Real listing merged with the overlay (simulated writes appear, deletes vanish).
    fn reg_list(&self, path: &str) -> ExecResult<Option<RegListing>> {
        let base = self.base.reg_list(path)?;
        let prefix = format!("{}::", path.to_lowercase());
        let overlay: Vec<(String, String, Over<RegValue>)> = self
            .ov()
            .reg
            .iter()
            .filter(|(key, _)| key.starts_with(&prefix))
            .map(|(key, (n, v))| (key[prefix.len()..].to_string(), n.clone(), v.clone()))
            .collect();
        if overlay.is_empty() {
            return Ok(base);
        }
        let mut values: BTreeMap<String, NamedRegValue> = base
            .as_ref()
            .map(|b| {
                b.values
                    .iter()
                    .map(|v| (v.name.to_lowercase(), v.clone()))
                    .collect()
            })
            .unwrap_or_default();
        for (lname, name, v) in overlay {
            match v {
                Over::Deleted => {
                    values.remove(&lname);
                }
                Over::Set(v) => {
                    values.insert(
                        lname,
                        NamedRegValue {
                            name,
                            reg_type: v.reg_type,
                            data: v.data,
                        },
                    );
                }
            }
        }
        if base.is_none() && values.is_empty() {
            return Ok(None);
        }
        Ok(Some(RegListing {
            subkeys: base.map(|b| b.subkeys).unwrap_or_default(),
            values: values.into_values().collect(),
        }))
    }

    fn service_get(&self, name: &str) -> ExecResult<Option<ServiceInfo>> {
        let Some(mut s) = self.base.service_get(name)? else {
            return Ok(None);
        };
        if let Some(o) = self.ov().svc.get(&name.to_lowercase()) {
            if let Some(st) = o.start {
                s.start_type = st;
            }
            if let Some(st) = o.status {
                s.status = st;
            }
        }
        Ok(Some(s))
    }
    fn service_set_start(&self, name: &str, start: ServiceStartType) -> ExecResult<()> {
        self.ov().svc.entry(name.to_lowercase()).or_default().start = Some(start);
        Ok(())
    }
    fn service_stop(&self, name: &str) -> ExecResult<()> {
        self.ov().svc.entry(name.to_lowercase()).or_default().status = Some(ServiceStatus::Stopped);
        Ok(())
    }
    fn service_start(&self, name: &str) -> ExecResult<()> {
        self.ov().svc.entry(name.to_lowercase()).or_default().status = Some(ServiceStatus::Running);
        Ok(())
    }
    fn service_list(&self) -> ExecResult<Vec<ServiceInfo>> {
        let mut list = self.base.service_list()?;
        let o = self.ov();
        for s in &mut list {
            if let Some(x) = o.svc.get(&s.name.to_lowercase()) {
                if let Some(st) = x.start {
                    s.start_type = st;
                }
                if let Some(st) = x.status {
                    s.status = st;
                }
            }
        }
        Ok(list)
    }

    fn bcd_read(&self) -> ExecResult<BTreeMap<String, String>> {
        let mut out = self.base.bcd_read()?;
        for (key, v) in &self.ov().bcd {
            match v {
                Over::Deleted => {
                    out.remove(key);
                }
                Over::Set(v) => {
                    out.insert(key.clone(), v.clone());
                }
            }
        }
        Ok(out)
    }
    fn bcd_set(&self, element: &str, value: &str) -> ExecResult<()> {
        self.ov()
            .bcd
            .insert(element.to_lowercase(), Over::Set(value.into()));
        Ok(())
    }
    fn bcd_delete(&self, element: &str) -> ExecResult<()> {
        self.ov().bcd.insert(element.to_lowercase(), Over::Deleted);
        Ok(())
    }

    fn power_read(&self, sub: &str, set: &str) -> ExecResult<Option<PowerSettingValue>> {
        if let Some(v) = self.ov().power.get(&k(sub, set)) {
            return Ok(Some(*v));
        }
        self.base.power_read(sub, set)
    }
    fn power_write(&self, sub: &str, set: &str, v: PowerSettingValue) -> ExecResult<()> {
        self.ov().power.insert(k(sub, set), v);
        Ok(())
    }
    fn power_unhide(&self, _: &str, _: &str) -> ExecResult<()> {
        Ok(())
    }

    fn task_get(&self, task: &str) -> ExecResult<TaskInfo> {
        let b = self.base.task_get(task)?;
        Ok(match self.ov().tasks.get(&task.to_lowercase()) {
            Some(e) if b.exists => TaskInfo {
                exists: true,
                enabled: *e,
            },
            _ => b,
        })
    }
    fn task_set(&self, task: &str, enabled: bool) -> ExecResult<()> {
        self.ov().tasks.insert(task.to_lowercase(), enabled);
        Ok(())
    }

    /// Free-form scripts: only registered read-only detect scripts may run.
    fn ps(&self, script: &str, vars: &[(&str, &str)]) -> ExecResult<PsResult> {
        if let Some(sim) = self.ov().ps_state.get(script) {
            return Ok(PsResult {
                stdout: sim.clone(),
                stderr: String::new(),
                code: 0,
            });
        }
        if self
            .read_only
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .contains(script)
        {
            return self.base.ps(script, vars);
        }
        Ok(PsResult {
            stdout: String::new(),
            stderr: "Simulation mode refused to run an unregistered script".into(),
            code: 1,
        })
    }

    fn prefetch_ps(&self, scripts: &[String]) {
        let ro = self
            .read_only
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .clone();
        let o = self.ov();
        let real: Vec<String> = scripts
            .iter()
            .filter(|s| ro.contains(*s) && !o.ps_state.contains_key(*s))
            .cloned()
            .collect();
        drop(o);
        self.base.prefetch_ps(&real);
    }

    /// Apply/revert scripts never run: their effect is recorded against the
    /// action's own detect script (several tweaks share one revert script).
    fn ps_action(
        &self,
        a: &PowerShellAction,
        phase: PsPhase,
        vars: &[(&str, &str)],
    ) -> ExecResult<PsResult> {
        match phase {
            PsPhase::Detect => self.ps(&a.detect, vars),
            PsPhase::Apply => {
                self.ov()
                    .ps_state
                    .insert(a.detect.clone(), a.expected.clone());
                Ok(PsResult::default())
            }
            PsPhase::Revert => {
                let prev = vars
                    .iter()
                    .find(|(n, _)| *n == "Previous")
                    .map(|(_, v)| v.to_string())
                    .unwrap_or_default();
                self.ov().ps_state.insert(a.detect.clone(), prev);
                Ok(PsResult::default())
            }
        }
    }

    fn appx_installed(&self, pkg: &str) -> ExecResult<bool> {
        if self.ov().appx_removed.contains(&pkg.to_lowercase()) {
            return Ok(false);
        }
        self.base.appx_installed(pkg)
    }
    fn appx_remove(&self, pkg: &str) -> ExecResult<()> {
        self.ov().appx_removed.insert(pkg.to_lowercase());
        Ok(())
    }

    fn nv_drs_get(&self, app: Option<&str>, id: u32) -> ExecResult<Option<NvDrsValue>> {
        let Some(real) = self.base.nv_drs_get(app, id)? else {
            return Ok(None);
        };
        let key = nv_key(app, id);
        let o = self.ov();
        Ok(Some(match o.nv.get(&key) {
            Some(Some(v)) => NvDrsValue {
                user_value: Some(*v),
                effective: Some(*v),
            },
            // Simulated delete: the driver default applies (unknown here unless the real value was predefined).
            Some(None) => NvDrsValue {
                user_value: None,
                effective: if real.user_value.is_none() {
                    real.effective
                } else {
                    None
                },
            },
            None => real,
        }))
    }
    fn nv_drs_set(&self, app: Option<&str>, id: u32, value: u32) -> ExecResult<()> {
        if self.base.nv_drs_get(app, id)?.is_none() {
            return Err(ExecError::new("NVIDIA driver settings are not available"));
        }
        self.ov().nv.insert(nv_key(app, id), Some(value));
        Ok(())
    }
    fn nv_drs_delete(&self, app: Option<&str>, id: u32) -> ExecResult<()> {
        self.ov().nv.insert(nv_key(app, id), None);
        Ok(())
    }
}

fn nv_key(app: Option<&str>, id: u32) -> String {
    format!("{}|{id:08x}", app.unwrap_or("").to_lowercase())
}
