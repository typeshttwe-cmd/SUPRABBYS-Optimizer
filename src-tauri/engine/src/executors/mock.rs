//! Fully in-memory executor for tests. Supports failure injection and records
//! every call so tests can assert exactly what would have been executed.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::sync::{Mutex, MutexGuard};

use crate::executor::*;
use crate::types::ServiceStartType;

#[derive(Default)]
pub struct MockState {
    pub registry: BTreeMap<String, (String, RegValue)>,
    pub services: HashMap<String, ServiceInfo>,
    pub bcd: BTreeMap<String, String>,
    pub power: HashMap<String, PowerSettingValue>,
    pub tasks: HashMap<String, bool>,
    pub appx: HashSet<String>,
    /// detect script → result
    pub ps: HashMap<String, PsResult>,
    /// NVIDIA DRS: None = no NVIDIA driver. key `app|id` → user value.
    pub nv: Option<HashMap<String, u32>>,
    /// Driver predefined values (key `app|id`), used when no user value is set.
    pub nv_predefined: HashMap<String, u32>,
}

type PsHandler = Box<dyn Fn(&str, &[(&str, &str)]) -> PsResult + Send + Sync>;

#[derive(Default)]
pub struct MockExecutor {
    pub state: Mutex<MockState>,
    pub calls: Mutex<Vec<String>>,
    /// Any call whose description contains one of these substrings fails.
    pub fail_on: Mutex<Vec<String>>,
    pub ps_handler: Mutex<Option<PsHandler>>,
    /// Report as a real (non-simulated) executor; tests of the live path.
    pub live: bool,
}

fn reg_key(path: &str, name: &str) -> String {
    format!("{}::{}", path.to_lowercase(), name.to_lowercase())
}
fn nv_key(app: Option<&str>, id: u32) -> String {
    format!("{}|{id:08x}", app.unwrap_or("").to_lowercase())
}
fn pwr_key(sub: &str, set: &str) -> String {
    format!("{}/{}", sub.to_lowercase(), set.to_lowercase())
}

impl MockExecutor {
    pub fn new() -> Self {
        Self::default()
    }
    pub fn st(&self) -> MutexGuard<'_, MockState> {
        self.state.lock().unwrap()
    }
    fn record(&self, call: String) -> ExecResult<()> {
        let fail = self
            .fail_on
            .lock()
            .unwrap()
            .iter()
            .any(|f| call.contains(f.as_str()));
        self.calls.lock().unwrap().push(call.clone());
        if fail {
            return Err(ExecError::new(format!("Injected failure: {call}")));
        }
        Ok(())
    }
    pub fn fail_on(&self, s: &str) {
        self.fail_on.lock().unwrap().push(s.to_string());
    }
    pub fn calls(&self) -> Vec<String> {
        self.calls.lock().unwrap().clone()
    }

    // seeding helpers
    pub fn set_reg(&self, path: &str, name: &str, v: RegValue) {
        self.st()
            .registry
            .insert(reg_key(path, name), (name.to_string(), v));
    }
    pub fn get_reg(&self, path: &str, name: &str) -> Option<RegValue> {
        self.st()
            .registry
            .get(&reg_key(path, name))
            .map(|x| x.1.clone())
    }
    pub fn add_service(&self, name: &str, start: ServiceStartType, status: ServiceStatus) {
        self.st().services.insert(
            name.to_lowercase(),
            ServiceInfo {
                name: name.into(),
                display_name: name.into(),
                start_type: start,
                status,
            },
        );
    }
    pub fn set_power(&self, sub: &str, set: &str, v: PowerSettingValue) {
        self.st().power.insert(pwr_key(sub, set), v);
    }
    pub fn set_task(&self, task: &str, enabled: bool) {
        self.st().tasks.insert(task.to_lowercase(), enabled);
    }
    /// Pretend an NVIDIA driver is installed (DRS settings become available).
    pub fn enable_nvidia(&self) {
        self.st().nv.get_or_insert_with(HashMap::new);
    }
    pub fn nv_user(&self, app: Option<&str>, id: u32) -> Option<u32> {
        self.st()
            .nv
            .as_ref()
            .and_then(|m| m.get(&nv_key(app, id)).copied())
    }
    pub fn add_appx(&self, pkg: &str) {
        self.st().appx.insert(pkg.to_lowercase());
    }
    pub fn set_ps(&self, script: &str, stdout: &str) {
        self.st().ps.insert(
            script.into(),
            PsResult {
                stdout: stdout.into(),
                stderr: String::new(),
                code: 0,
            },
        );
    }
    pub fn set_ps_handler(
        &self,
        f: impl Fn(&str, &[(&str, &str)]) -> PsResult + Send + Sync + 'static,
    ) {
        *self.ps_handler.lock().unwrap() = Some(Box::new(f));
    }
}

impl Executor for MockExecutor {
    fn simulated(&self) -> bool {
        !self.live
    }
    fn name(&self) -> &'static str {
        "mock"
    }

    fn reg_read(&self, path: &str, name: &str) -> ExecResult<Option<RegValue>> {
        self.record(format!("regRead {path}\\{name}"))?;
        Ok(self.get_reg(path, name))
    }
    fn reg_write(&self, path: &str, name: &str, value: &RegValue) -> ExecResult<()> {
        self.record(format!(
            "regWrite {path}\\{name}={}",
            serde_json::to_string(&value.data).unwrap()
        ))?;
        self.set_reg(path, name, value.clone());
        Ok(())
    }
    fn reg_delete(&self, path: &str, name: &str) -> ExecResult<()> {
        self.record(format!("regDelete {path}\\{name}"))?;
        self.st().registry.remove(&reg_key(path, name));
        Ok(())
    }
    fn reg_list(&self, path: &str) -> ExecResult<Option<RegListing>> {
        self.record(format!("regList {path}"))?;
        let prefix = path.to_lowercase();
        let st = self.st();
        let values: Vec<NamedRegValue> = st
            .registry
            .iter()
            .filter(|(k, _)| k.split("::").next() == Some(prefix.as_str()))
            .map(|(_, (n, v))| NamedRegValue {
                name: n.clone(),
                reg_type: v.reg_type,
                data: v.data.clone(),
            })
            .collect();
        let mut subkeys: Vec<String> = Vec::new();
        let sub_prefix = format!("{prefix}\\");
        for k in st.registry.keys() {
            let p = k.split("::").next().unwrap_or("");
            if let Some(rest) = p.strip_prefix(&sub_prefix) {
                let first = rest.split('\\').next().unwrap_or("").to_string();
                if !subkeys.contains(&first) {
                    subkeys.push(first);
                }
            }
        }
        Ok((!values.is_empty() || !subkeys.is_empty()).then_some(RegListing { subkeys, values }))
    }

    fn service_get(&self, name: &str) -> ExecResult<Option<ServiceInfo>> {
        self.record(format!("serviceGet {name}"))?;
        Ok(self.st().services.get(&name.to_lowercase()).cloned())
    }
    fn service_set_start(&self, name: &str, start: ServiceStartType) -> ExecResult<()> {
        self.record(format!("serviceSetStart {name}={start:?}"))?;
        match self.st().services.get_mut(&name.to_lowercase()) {
            Some(s) => {
                s.start_type = start;
                Ok(())
            }
            None => Err(ExecError::new(format!("Service {name} not found"))),
        }
    }
    fn service_stop(&self, name: &str) -> ExecResult<()> {
        self.record(format!("serviceStop {name}"))?;
        if let Some(s) = self.st().services.get_mut(&name.to_lowercase()) {
            s.status = ServiceStatus::Stopped;
        }
        Ok(())
    }
    fn service_start(&self, name: &str) -> ExecResult<()> {
        self.record(format!("serviceStart {name}"))?;
        if let Some(s) = self.st().services.get_mut(&name.to_lowercase()) {
            s.status = ServiceStatus::Running;
        }
        Ok(())
    }
    fn service_list(&self) -> ExecResult<Vec<ServiceInfo>> {
        Ok(self.st().services.values().cloned().collect())
    }

    fn bcd_read(&self) -> ExecResult<BTreeMap<String, String>> {
        self.record("bcdRead".into())?;
        Ok(self.st().bcd.clone())
    }
    fn bcd_set(&self, element: &str, value: &str) -> ExecResult<()> {
        self.record(format!("bcdSet {element}={value}"))?;
        self.st().bcd.insert(element.to_lowercase(), value.into());
        Ok(())
    }
    fn bcd_delete(&self, element: &str) -> ExecResult<()> {
        self.record(format!("bcdDelete {element}"))?;
        self.st().bcd.remove(&element.to_lowercase());
        Ok(())
    }

    fn power_read(&self, sub: &str, set: &str) -> ExecResult<Option<PowerSettingValue>> {
        self.record(format!("powerRead {sub}/{set}"))?;
        Ok(self.st().power.get(&pwr_key(sub, set)).copied())
    }
    fn power_write(&self, sub: &str, set: &str, v: PowerSettingValue) -> ExecResult<()> {
        self.record(format!("powerWrite {sub}/{set}={}/{}", v.ac, v.dc))?;
        self.st().power.insert(pwr_key(sub, set), v);
        Ok(())
    }
    fn power_unhide(&self, sub: &str, set: &str) -> ExecResult<()> {
        self.record(format!("powerUnhide {sub}/{set}"))
    }

    fn task_get(&self, task: &str) -> ExecResult<TaskInfo> {
        self.record(format!("taskGet {task}"))?;
        Ok(match self.st().tasks.get(&task.to_lowercase()) {
            None => TaskInfo {
                exists: false,
                enabled: false,
            },
            Some(e) => TaskInfo {
                exists: true,
                enabled: *e,
            },
        })
    }
    fn task_set(&self, task: &str, enabled: bool) -> ExecResult<()> {
        self.record(format!("taskSet {task}={enabled}"))?;
        match self.st().tasks.get_mut(&task.to_lowercase()) {
            Some(e) => {
                *e = enabled;
                Ok(())
            }
            None => Err(ExecError::new("Task not found")),
        }
    }

    fn ps(&self, script: &str, vars: &[(&str, &str)]) -> ExecResult<PsResult> {
        self.record(format!(
            "ps {}",
            script.chars().take(60).collect::<String>()
        ))?;
        if let Some(h) = self.ps_handler.lock().unwrap().as_ref() {
            return Ok(h(script, vars));
        }
        Ok(self.st().ps.get(script).cloned().unwrap_or(PsResult {
            stdout: String::new(),
            stderr: "no mock".into(),
            code: 1,
        }))
    }

    fn appx_installed(&self, pkg: &str) -> ExecResult<bool> {
        self.record(format!("appxInstalled {pkg}"))?;
        Ok(self.st().appx.contains(&pkg.to_lowercase()))
    }
    fn appx_remove(&self, pkg: &str) -> ExecResult<()> {
        self.record(format!("appxRemove {pkg}"))?;
        self.st().appx.remove(&pkg.to_lowercase());
        Ok(())
    }

    fn nv_drs_get(&self, app: Option<&str>, id: u32) -> ExecResult<Option<NvDrsValue>> {
        self.record(format!("nvGet {} {id:08x}", app.unwrap_or("global")))?;
        let st = self.st();
        let Some(nv) = &st.nv else { return Ok(None) };
        let user = nv.get(&nv_key(app, id)).copied();
        let inherited = || {
            app.and_then(|_| {
                nv.get(&nv_key(None, id))
                    .copied()
                    .or_else(|| st.nv_predefined.get(&nv_key(None, id)).copied())
            })
        };
        let effective = user
            .or_else(|| st.nv_predefined.get(&nv_key(app, id)).copied())
            .or_else(inherited);
        Ok(Some(NvDrsValue {
            user_value: user,
            effective,
        }))
    }
    fn nv_drs_set(&self, app: Option<&str>, id: u32, value: u32) -> ExecResult<()> {
        self.record(format!(
            "nvSet {} {id:08x}={value}",
            app.unwrap_or("global")
        ))?;
        match &mut self.st().nv {
            Some(nv) => {
                nv.insert(nv_key(app, id), value);
                Ok(())
            }
            None => Err(ExecError::new("NVIDIA driver settings are not available")),
        }
    }
    fn nv_drs_delete(&self, app: Option<&str>, id: u32) -> ExecResult<()> {
        self.record(format!("nvDelete {} {id:08x}", app.unwrap_or("global")))?;
        match &mut self.st().nv {
            Some(nv) => {
                nv.remove(&nv_key(app, id));
                Ok(())
            }
            None => Err(ExecError::new("NVIDIA driver settings are not available")),
        }
    }
}
