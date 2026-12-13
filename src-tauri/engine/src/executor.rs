//! Low-level system access. The engine only talks to Windows through [`Executor`].

use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

use crate::types::{PowerShellAction, RegData, RegType, ServiceStartType};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PsPhase {
    Detect,
    Apply,
    Revert,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct RegValue {
    #[serde(rename = "type")]
    pub reg_type: RegType,
    pub data: RegData,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct NamedRegValue {
    pub name: String,
    #[serde(rename = "type")]
    pub reg_type: RegType,
    pub data: RegData,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct RegListing {
    pub subkeys: Vec<String>,
    pub values: Vec<NamedRegValue>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum ServiceStatus {
    Running,
    Stopped,
    StartPending,
    StopPending,
    Paused,
    Unknown,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ServiceInfo {
    pub name: String,
    pub display_name: String,
    pub start_type: ServiceStartType,
    pub status: ServiceStatus,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct PowerSettingValue {
    pub ac: u32,
    pub dc: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct TaskInfo {
    pub exists: bool,
    pub enabled: bool,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct PsResult {
    pub stdout: String,
    pub stderr: String,
    pub code: i32,
}

#[derive(Debug, thiserror::Error)]
pub enum ExecError {
    #[error("{message}")]
    Failed {
        message: String,
        detail: Option<String>,
    },
}

impl ExecError {
    pub fn new(message: impl Into<String>) -> Self {
        ExecError::Failed {
            message: message.into(),
            detail: None,
        }
    }
    pub fn with_detail(message: impl Into<String>, detail: impl Into<String>) -> Self {
        let d = detail.into();
        ExecError::Failed {
            message: message.into(),
            detail: if d.trim().is_empty() { None } else { Some(d) },
        }
    }
    /// Message including the tool output, for logs and the UI.
    pub fn full(&self) -> String {
        match self {
            ExecError::Failed {
                message,
                detail: Some(d),
            } => format!("{message}: {}", d.trim()),
            ExecError::Failed { message, .. } => message.clone(),
        }
    }
}

pub type ExecResult<T> = Result<T, ExecError>;

/// System access. Implementations must be thread-safe: detection runs reads in parallel.
pub trait Executor: Send + Sync {
    /// `true` when writes never reach the real system.
    fn simulated(&self) -> bool;
    fn name(&self) -> &'static str;

    fn reg_read(&self, path: &str, name: &str) -> ExecResult<Option<RegValue>>;
    fn reg_write(&self, path: &str, name: &str, value: &RegValue) -> ExecResult<()>;
    fn reg_delete(&self, path: &str, name: &str) -> ExecResult<()>;
    /// `None` = key missing.
    fn reg_list(&self, path: &str) -> ExecResult<Option<RegListing>>;

    fn service_get(&self, name: &str) -> ExecResult<Option<ServiceInfo>>;
    fn service_set_start(&self, name: &str, start: ServiceStartType) -> ExecResult<()>;
    fn service_stop(&self, name: &str) -> ExecResult<()>;
    fn service_start(&self, name: &str) -> ExecResult<()>;
    fn service_list(&self) -> ExecResult<Vec<ServiceInfo>>;

    /// Elements of the {current} boot entry, lowercase element name → value.
    fn bcd_read(&self) -> ExecResult<BTreeMap<String, String>>;
    fn bcd_set(&self, element: &str, value: &str) -> ExecResult<()>;
    fn bcd_delete(&self, element: &str) -> ExecResult<()>;

    fn power_read(&self, subgroup: &str, setting: &str) -> ExecResult<Option<PowerSettingValue>>;
    fn power_write(&self, subgroup: &str, setting: &str, v: PowerSettingValue) -> ExecResult<()>;
    fn power_unhide(&self, subgroup: &str, setting: &str) -> ExecResult<()>;

    fn task_get(&self, task: &str) -> ExecResult<TaskInfo>;
    fn task_set(&self, task: &str, enabled: bool) -> ExecResult<()>;

    /// Run a PowerShell script. `vars` are injected as `$Name = '<value>'` (quote-escaped).
    fn ps(&self, script: &str, vars: &[(&str, &str)]) -> ExecResult<PsResult>;

    /// Run one phase of a database PowerShell action. The engine always goes
    /// through this, so an executor knows exactly which action a script belongs
    /// to (several tweaks share one revert script). Default: run the script.
    fn ps_action(
        &self,
        action: &PowerShellAction,
        phase: PsPhase,
        vars: &[(&str, &str)],
    ) -> ExecResult<PsResult> {
        let script = match phase {
            PsPhase::Detect => &action.detect,
            PsPhase::Apply => &action.apply,
            PsPhase::Revert => &action.revert,
        };
        self.ps(script, vars)
    }

    /// Hint: these read-only scripts are about to be run without variables.
    /// An executor may run them together ahead of time and serve each result
    /// once from a short-lived cache. Default: do nothing.
    fn prefetch_ps(&self, _scripts: &[String]) {}

    fn appx_installed(&self, pkg: &str) -> ExecResult<bool>;
    fn appx_remove(&self, pkg: &str) -> ExecResult<()>;

    /// NVIDIA driver setting in the global profile (`app` = None) or an
    /// application profile. `Ok(None)` = NVIDIA driver settings unavailable.
    fn nv_drs_get(&self, _app: Option<&str>, _setting_id: u32) -> ExecResult<Option<NvDrsValue>> {
        Ok(None)
    }
    fn nv_drs_set(&self, _app: Option<&str>, _setting_id: u32, _value: u32) -> ExecResult<()> {
        Err(ExecError::new("NVIDIA driver settings are not available"))
    }
    /// Remove the user value so the driver's predefined value applies again.
    fn nv_drs_delete(&self, _app: Option<&str>, _setting_id: u32) -> ExecResult<()> {
        Err(ExecError::new("NVIDIA driver settings are not available"))
    }
}

/// State of one NVIDIA driver setting in a profile.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NvDrsValue {
    /// Value explicitly set by the user in this profile (`None` = not set).
    pub user_value: Option<u32>,
    /// Value the driver uses (user, predefined, or inherited from global), when known.
    pub effective: Option<u32>,
}

/// Escape a value for a single-quoted PowerShell string literal.
pub fn ps_quote(s: &str) -> String {
    format!("'{}'", s.replace('\'', "''"))
}
