//! Generic handlers for every action kind: read, compare, apply, restore a
//! snapshot, restore Windows defaults, and the human-readable texts.

use serde_json::{json, Value};

use crate::executor::{
    ExecError, ExecResult, Executor, PowerSettingValue, PsPhase, RegValue, ServiceInfo,
};
use crate::types::*;

#[derive(Debug, Clone, PartialEq)]
pub struct ReadResult {
    pub supported: bool,
    /// Serializable state, stored as the snapshot. `Value::Null` = absent.
    pub value: Value,
    pub display: String,
}

impl ReadResult {
    pub fn error(message: impl std::fmt::Display) -> Self {
        ReadResult {
            supported: false,
            value: Value::Null,
            display: format!("Error: {message}"),
        }
    }
}

pub fn fmt_reg(v: Option<&RegData>) -> String {
    match v {
        None => "(not set)".into(),
        Some(RegData::Multi(xs)) => xs.join(" | "),
        Some(RegData::Number(n)) => format!("{n} (0x{n:X})"),
        Some(RegData::Text(s)) => serde_json::to_string(s).unwrap_or_else(|_| s.clone()),
    }
}

fn norm_bcd(v: Option<&str>) -> Option<String> {
    let s = v?.trim().to_lowercase();
    Some(match s.as_str() {
        "true" | "on" => "yes".into(),
        "false" | "off" => "no".into(),
        _ => s,
    })
}

fn reg_equals(a: &RegistryAction, data: &RegData) -> bool {
    match (&a.value, data) {
        (Some(RegData::Multi(v)), RegData::Multi(d)) => v == d,
        (Some(RegData::Number(v)), RegData::Number(d)) => {
            v == d || (a.reg_type == RegType::Dword && (*v as u32) == (*d as u32))
        }
        (Some(RegData::Text(v)), RegData::Text(d)) if a.reg_type == RegType::Binary => {
            v.eq_ignore_ascii_case(d)
        }
        (Some(v), d) => v == d,
        (None, _) => false,
    }
}

fn start_name(s: ServiceStartType) -> &'static str {
    match s {
        ServiceStartType::Boot => "Boot",
        ServiceStartType::System => "System",
        ServiceStartType::Automatic => "Automatic",
        ServiceStartType::AutomaticDelayed => "AutomaticDelayed",
        ServiceStartType::Manual => "Manual",
        ServiceStartType::Disabled => "Disabled",
    }
}

pub fn target_text(a: &TweakAction) -> String {
    match a {
        TweakAction::Registry(r) => {
            if r.delete == Some(true) {
                "(not set)".into()
            } else {
                fmt_reg(r.value.as_ref())
            }
        }
        TweakAction::Service(s) => start_name(s.start_type).into(),
        TweakAction::Bcd(b) => {
            if b.delete == Some(true) {
                "(not set)".into()
            } else {
                b.value.clone().unwrap_or_default()
            }
        }
        TweakAction::PowerCfg(p) => match p.dc {
            None => format!("AC {}", p.ac),
            Some(dc) => format!("AC {} / DC {dc}", p.ac),
        },
        TweakAction::ScheduledTask(t) => (if t.enabled { "Enabled" } else { "Disabled" }).into(),
        TweakAction::PowerShell(p) => p.expected.clone(),
        TweakAction::Appx(_) => "Not installed".into(),
        TweakAction::NvidiaDrs(n) => n.value_label.clone(),
    }
}

/// "Exact change" description, derived from the action itself.
pub fn describe_action(a: &TweakAction) -> String {
    match a {
        TweakAction::Registry(r) => {
            if r.delete == Some(true) {
                format!("Delete registry value {}\\{}", r.path, r.name)
            } else {
                format!(
                    "Set {}\\{} = {} ({})",
                    r.path,
                    r.name,
                    fmt_reg(r.value.as_ref()),
                    r.reg_type.as_str()
                )
            }
        }
        TweakAction::Service(s) => format!(
            "Set service \"{}\" startup type to {}{}",
            s.name,
            start_name(s.start_type),
            if s.stop == Some(true) {
                " and stop it"
            } else {
                ""
            }
        ),
        TweakAction::Bcd(b) => {
            if b.delete == Some(true) {
                format!("bcdedit /deletevalue {{current}} {}", b.element)
            } else {
                format!(
                    "bcdedit /set {{current}} {} {}",
                    b.element,
                    b.value.as_deref().unwrap_or("")
                )
            }
        }
        TweakAction::PowerCfg(p) => format!(
            "powercfg /setacvalueindex SCHEME_CURRENT {} {} {}{}{}",
            p.subgroup,
            p.setting,
            p.ac,
            p.dc.map(|d| format!(" (DC {d})")).unwrap_or_default(),
            if p.unhide == Some(true) {
                " (unhidden)"
            } else {
                ""
            }
        ),
        TweakAction::ScheduledTask(t) => format!(
            "{} scheduled task {}",
            if t.enabled { "Enable" } else { "Disable" },
            t.task
        ),
        TweakAction::PowerShell(p) => format!("PowerShell: {}", p.label),
        TweakAction::Appx(x) => format!("Remove AppX package {} for the current user", x.package),
        TweakAction::NvidiaDrs(n) => format!(
            "NVIDIA {} profile: {} = {}",
            nv_scope(n),
            n.setting,
            n.value_label
        ),
    }
}

pub fn verification_text(a: &TweakAction) -> String {
    match a {
        TweakAction::Registry(r) => format!(
            "Read back {}\\{} and compare with {}",
            r.path,
            r.name,
            target_text(a)
        ),
        TweakAction::Service(s) => format!(
            "Query service \"{}\" start type (expect {})",
            s.name,
            start_name(s.start_type)
        ),
        TweakAction::Bcd(b) => format!(
            "bcdedit /enum {{current}} — element \"{}\" {}",
            b.element,
            if b.delete == Some(true) {
                "absent".to_string()
            } else {
                format!("= {}", b.value.as_deref().unwrap_or(""))
            }
        ),
        TweakAction::PowerCfg(p) => format!(
            "powercfg /query SCHEME_CURRENT {} {} — AC index = {}",
            p.subgroup, p.setting, p.ac
        ),
        TweakAction::ScheduledTask(t) => {
            format!(
                "Get-ScheduledTask \"{}\" state is {}",
                t.task,
                if t.enabled { "Ready" } else { "Disabled" }
            )
        }
        TweakAction::PowerShell(p) => format!("Detection script output equals \"{}\"", p.expected),
        TweakAction::Appx(x) => format!("Get-AppxPackage {} returns nothing", x.package),
        TweakAction::NvidiaDrs(n) => {
            format!(
                "Read {} back from the NVIDIA {} profile through NVAPI (expect {})",
                n.setting,
                nv_scope(n),
                n.value_label
            )
        }
    }
}

pub fn rollback_text(a: &TweakAction) -> String {
    match a {
        TweakAction::Registry(r) => {
            let def = match &r.default_value {
                None => "the recorded previous value".to_string(),
                Some(None) => "deleting the value (Windows default: not set)".to_string(),
                Some(Some(v)) => format!("Windows default {}", fmt_reg(Some(v))),
            };
            format!("Restore the snapshot taken before applying; without a snapshot fall back to {def}.")
        }
        TweakAction::Service(s) => format!(
            "Restore previous startup type{} and restart the service if it was running.",
            s.default_start_type.map(|d| format!(" (Windows default: {})", start_name(d))).unwrap_or_default()
        ),
        TweakAction::Bcd(b) => match &b.default_value {
            Some(Some(d)) => format!("Restore previous value, or bcdedit /set {{current}} {} {d}.", b.element),
            _ => format!("Restore previous value, or bcdedit /deletevalue {{current}} {}.", b.element),
        },
        TweakAction::PowerCfg(p) => format!(
            "Restore the previous AC/DC index of {}/{} on the current scheme{}.",
            p.subgroup,
            p.setting,
            p.default_ac.map(|d| format!(" (default AC {d})")).unwrap_or_default()
        ),
        TweakAction::ScheduledTask(t) => format!(
            "{} the task {} (previous state restored).",
            if t.enabled { "Disable" } else { "Re-enable" },
            t.task
        ),
        TweakAction::PowerShell(_) => "Run the revert script with the recorded previous state.".into(),
        TweakAction::Appx(x) => format!(
            "Not automatically reversible — reinstall \"{}\" from the Microsoft Store.",
            x.reinstall_hint
        ),
        TweakAction::NvidiaDrs(n) => format!(
            "Restore the previous value of {} in the NVIDIA {} profile; if it was not set before, the user value is removed so the driver default applies again.",
            n.setting,
            nv_scope(n)
        ),
    }
}

fn nv_scope(n: &NvidiaDrsAction) -> String {
    match &n.app {
        Some(app) => format!("\"{app}\""),
        None => "global".into(),
    }
}

pub fn is_reversible(a: &TweakAction) -> bool {
    !matches!(a, TweakAction::Appx(_))
}

fn status_name(s: &ServiceInfo) -> String {
    serde_json::to_value(s.status)
        .ok()
        .and_then(|v| v.as_str().map(String::from))
        .unwrap_or_default()
}

pub fn read_action(exec: &dyn Executor, a: &TweakAction) -> ExecResult<ReadResult> {
    Ok(match a {
        TweakAction::Registry(r) => {
            let v = exec.reg_read(&r.path, &r.name)?;
            let display = v
                .as_ref()
                .map(|x| fmt_reg(Some(&x.data)))
                .unwrap_or_else(|| "(not set)".into());
            ReadResult {
                supported: true,
                value: serde_json::to_value(&v).unwrap_or(Value::Null),
                display,
            }
        }
        TweakAction::Service(s) => match exec.service_get(&s.name)? {
            None => ReadResult {
                supported: false,
                value: Value::Null,
                display: "Service not installed".into(),
            },
            Some(info) => {
                let st = status_name(&info);
                ReadResult {
                    supported: true,
                    value: json!({ "startType": info.start_type, "status": st }),
                    display: format!("{} ({st})", start_name(info.start_type)),
                }
            }
        },
        TweakAction::Bcd(b) => {
            let all = exec.bcd_read()?;
            match all.get(&b.element.to_lowercase()) {
                Some(v) => ReadResult {
                    supported: true,
                    value: Value::String(v.clone()),
                    display: v.clone(),
                },
                None => ReadResult {
                    supported: true,
                    value: Value::Null,
                    display: "(not set)".into(),
                },
            }
        }
        TweakAction::PowerCfg(p) => match exec.power_read(&p.subgroup, &p.setting)? {
            None => ReadResult {
                supported: false,
                value: Value::Null,
                display: "Setting not available on this system".into(),
            },
            Some(v) => ReadResult {
                supported: true,
                value: json!({ "ac": v.ac, "dc": v.dc }),
                display: format!("AC {} / DC {}", v.ac, v.dc),
            },
        },
        TweakAction::ScheduledTask(t) => {
            let info = exec.task_get(&t.task)?;
            if !info.exists {
                ReadResult {
                    supported: false,
                    value: Value::Null,
                    display: "Task not present".into(),
                }
            } else {
                ReadResult {
                    supported: true,
                    value: Value::Bool(info.enabled),
                    display: (if info.enabled { "Enabled" } else { "Disabled" }).into(),
                }
            }
        }
        TweakAction::PowerShell(p) => {
            let r = exec.ps_action(p, PsPhase::Detect, &[])?;
            if r.code != 0 {
                let why = if r.stderr.trim().is_empty() {
                    format!("exit {}", r.code)
                } else {
                    r.stderr.trim().to_string()
                };
                ReadResult {
                    supported: false,
                    value: Value::Null,
                    display: format!("Detection failed: {why}"),
                }
            } else {
                let out = r.stdout.trim().to_string();
                let unsupported = p.unsupported_when.as_deref() == Some(out.as_str());
                ReadResult {
                    supported: !unsupported,
                    display: if unsupported {
                        "Not supported on this hardware".into()
                    } else {
                        out.clone()
                    },
                    value: Value::String(out),
                }
            }
        }
        TweakAction::Appx(x) => {
            let installed = exec.appx_installed(&x.package)?;
            ReadResult {
                supported: true,
                value: Value::Bool(installed),
                display: (if installed {
                    "Installed"
                } else {
                    "Not installed"
                })
                .into(),
            }
        }
        TweakAction::NvidiaDrs(n) => match exec.nv_drs_get(n.app.as_deref(), n.setting_id)? {
            None => ReadResult {
                supported: false,
                value: Value::Null,
                display: "NVIDIA driver settings are not available on this system".into(),
            },
            Some(v) => {
                // Snapshot = the user value (null = not set); `effective` is what the driver uses.
                let effective = v.effective.or(v.user_value).or(n.default_value);
                let display = match (v.user_value, effective) {
                    (Some(u), _) => crate::nvsettings::value_label(n.setting_id, u),
                    (None, Some(e)) => format!(
                        "Driver default ({})",
                        crate::nvsettings::value_label(n.setting_id, e)
                    ),
                    (None, None) => "Driver default".into(),
                };
                ReadResult {
                    supported: true,
                    value: json!({ "user": v.user_value, "effective": effective }),
                    display,
                }
            }
        },
    })
}

fn snapshot_reg(v: &Value) -> Option<RegValue> {
    serde_json::from_value::<Option<RegValue>>(v.clone())
        .ok()
        .flatten()
}

fn snapshot_power(v: &Value) -> Option<PowerSettingValue> {
    serde_json::from_value(v.clone()).ok()
}

fn snapshot_service(v: &Value) -> Option<(ServiceStartType, String)> {
    let st: ServiceStartType = serde_json::from_value(v.get("startType")?.clone()).ok()?;
    Some((
        st,
        v.get("status")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string(),
    ))
}

pub fn action_matches(a: &TweakAction, r: &ReadResult) -> bool {
    if !r.supported {
        return false;
    }
    match a {
        TweakAction::Registry(reg) => {
            let v = snapshot_reg(&r.value);
            if reg.delete == Some(true) {
                return v.is_none();
            }
            v.is_some_and(|v| reg_equals(reg, &v.data))
        }
        TweakAction::Service(s) => {
            snapshot_service(&r.value).is_some_and(|(st, _)| st == s.start_type)
        }
        TweakAction::Bcd(b) => {
            if b.delete == Some(true) {
                r.value.is_null()
            } else {
                norm_bcd(r.value.as_str()) == norm_bcd(b.value.as_deref())
            }
        }
        TweakAction::PowerCfg(p) => snapshot_power(&r.value)
            .is_some_and(|v| v.ac == p.ac && p.dc.is_none_or(|dc| v.dc == dc)),
        TweakAction::ScheduledTask(t) => r.value == Value::Bool(t.enabled),
        TweakAction::PowerShell(p) => r.value.as_str() == Some(p.expected.as_str()),
        TweakAction::Appx(_) => r.value == Value::Bool(false),
        TweakAction::NvidiaDrs(n) => {
            r.value.get("effective").and_then(Value::as_u64) == Some(n.value as u64)
        }
    }
}

pub fn apply_action(exec: &dyn Executor, a: &TweakAction, previous: &ReadResult) -> ExecResult<()> {
    match a {
        TweakAction::Registry(r) => {
            if r.delete == Some(true) {
                exec.reg_delete(&r.path, &r.name)
            } else {
                let data = r
                    .value
                    .clone()
                    .ok_or_else(|| ExecError::new("Registry action has no value"))?;
                exec.reg_write(
                    &r.path,
                    &r.name,
                    &RegValue {
                        reg_type: r.reg_type,
                        data,
                    },
                )
            }
        }
        TweakAction::Service(s) => {
            exec.service_set_start(&s.name, s.start_type)?;
            let running = snapshot_service(&previous.value).is_some_and(|(_, st)| st == "Running");
            if s.stop == Some(true) && running {
                exec.service_stop(&s.name)?;
            }
            Ok(())
        }
        TweakAction::Bcd(b) => {
            if b.delete == Some(true) {
                if !previous.value.is_null() {
                    exec.bcd_delete(&b.element)?;
                }
                Ok(())
            } else {
                exec.bcd_set(&b.element, b.value.as_deref().unwrap_or(""))
            }
        }
        TweakAction::PowerCfg(p) => {
            if p.unhide == Some(true) {
                exec.power_unhide(&p.subgroup, &p.setting)?;
            }
            let prev = snapshot_power(&previous.value)
                .ok_or_else(|| ExecError::new("Power setting was not readable"))?;
            exec.power_write(
                &p.subgroup,
                &p.setting,
                PowerSettingValue {
                    ac: p.ac,
                    dc: p.dc.unwrap_or(prev.dc),
                },
            )
        }
        TweakAction::ScheduledTask(t) => exec.task_set(&t.task, t.enabled),
        TweakAction::PowerShell(p) => {
            let r = exec.ps_action(p, PsPhase::Apply, &[])?;
            if r.code != 0 {
                let why = if r.stderr.trim().is_empty() {
                    format!("exit {}", r.code)
                } else {
                    r.stderr.trim().to_string()
                };
                return Err(ExecError::new(format!("Apply script failed: {why}")));
            }
            Ok(())
        }
        TweakAction::Appx(x) => {
            if previous.value == Value::Bool(true) {
                exec.appx_remove(&x.package)?;
            }
            Ok(())
        }
        TweakAction::NvidiaDrs(n) => {
            if !crate::nvsettings::is_valid(n.setting_id, n.value) {
                return Err(ExecError::new(format!(
                    "{} = {} is not a documented NVIDIA value",
                    n.setting, n.value
                )));
            }
            exec.nv_drs_set(n.app.as_deref(), n.setting_id, n.value)
        }
    }
}

/// Restore a captured snapshot value.
pub fn restore_action(exec: &dyn Executor, a: &TweakAction, previous: &Value) -> ExecResult<()> {
    match a {
        TweakAction::Registry(r) => match snapshot_reg(previous) {
            None => exec.reg_delete(&r.path, &r.name),
            Some(v) => exec.reg_write(&r.path, &r.name, &v),
        },
        TweakAction::Service(s) => {
            let Some((st, status)) = snapshot_service(previous) else {
                return Ok(());
            };
            exec.service_set_start(&s.name, st)?;
            if status == "Running" {
                let _ = exec.service_start(&s.name); // best effort
            }
            Ok(())
        }
        TweakAction::Bcd(b) => match previous.as_str() {
            None => {
                if exec.bcd_read()?.contains_key(&b.element.to_lowercase()) {
                    exec.bcd_delete(&b.element)?;
                }
                Ok(())
            }
            Some(v) => exec.bcd_set(&b.element, v),
        },
        TweakAction::PowerCfg(p) => {
            let v = snapshot_power(previous)
                .ok_or_else(|| ExecError::new("Snapshot has no power value"))?;
            exec.power_write(&p.subgroup, &p.setting, v)
        }
        TweakAction::ScheduledTask(t) => match previous.as_bool() {
            Some(enabled) => exec.task_set(&t.task, enabled),
            None => Ok(()),
        },
        TweakAction::PowerShell(p) => {
            let prev = match previous {
                Value::Null => String::new(),
                Value::String(s) => s.clone(),
                other => other.to_string(),
            };
            let r = exec.ps_action(p, PsPhase::Revert, &[("Previous", prev.as_str())])?;
            if r.code != 0 {
                let why = if r.stderr.trim().is_empty() {
                    format!("exit {}", r.code)
                } else {
                    r.stderr.trim().to_string()
                };
                return Err(ExecError::new(format!("Revert script failed: {why}")));
            }
            Ok(())
        }
        TweakAction::NvidiaDrs(n) => {
            // Snapshots hold {"user": n|null, "effective": ...}; a bare number or null is accepted too.
            let user = match previous {
                Value::Object(_) => previous.get("user").and_then(Value::as_u64),
                other => other.as_u64(),
            };
            match user {
                Some(u) => exec.nv_drs_set(n.app.as_deref(), n.setting_id, u as u32),
                None => exec.nv_drs_delete(n.app.as_deref(), n.setting_id),
            }
        }
        TweakAction::Appx(x) => {
            if previous == &Value::Bool(true) {
                return Err(ExecError::new(format!(
                    "\"{}\" cannot be restored automatically — reinstall \"{}\" from the Microsoft Store.",
                    x.package, x.reinstall_hint
                )));
            }
            Ok(())
        }
    }
}

/// Restore Windows defaults when no snapshot exists. `Ok(false)` = no known default.
pub fn restore_default(exec: &dyn Executor, a: &TweakAction) -> ExecResult<bool> {
    match a {
        TweakAction::Registry(r) => match &r.default_value {
            None => Ok(false),
            Some(None) => exec.reg_delete(&r.path, &r.name).map(|_| true),
            Some(Some(d)) => exec
                .reg_write(
                    &r.path,
                    &r.name,
                    &RegValue {
                        reg_type: r.reg_type,
                        data: d.clone(),
                    },
                )
                .map(|_| true),
        },
        TweakAction::Service(s) => match s.default_start_type {
            None => Ok(false),
            Some(d) => exec.service_set_start(&s.name, d).map(|_| true),
        },
        TweakAction::Bcd(b) => match &b.default_value {
            None => Ok(false),
            Some(d) => {
                let prev = d.clone().map(Value::String).unwrap_or(Value::Null);
                restore_action(exec, a, &prev).map(|_| true)
            }
        },
        TweakAction::PowerCfg(p) => match p.default_ac {
            None => Ok(false),
            Some(ac) => exec
                .power_write(
                    &p.subgroup,
                    &p.setting,
                    PowerSettingValue {
                        ac,
                        dc: p.default_dc.unwrap_or(ac),
                    },
                )
                .map(|_| true),
        },
        TweakAction::ScheduledTask(t) => exec.task_set(&t.task, !t.enabled).map(|_| true),
        TweakAction::NvidiaDrs(n) => exec
            .nv_drs_delete(n.app.as_deref(), n.setting_id)
            .map(|_| true),
        TweakAction::PowerShell(_) | TweakAction::Appx(_) => Ok(false),
    }
}

pub fn implementation_types(actions: &[TweakAction]) -> Vec<&'static str> {
    let mut out: Vec<&'static str> = Vec::new();
    for a in actions {
        let t = match a {
            TweakAction::Registry(_) => "Registry",
            TweakAction::Service(_) => "Service",
            TweakAction::Bcd(_) => "BCD",
            TweakAction::PowerCfg(_) => "Power Plan",
            TweakAction::ScheduledTask(_) => "Scheduled Task",
            TweakAction::PowerShell(_) => "PowerShell",
            TweakAction::Appx(_) => "AppX",
            TweakAction::NvidiaDrs(_) => "NVIDIA Driver",
        };
        if !out.contains(&t) {
            out.push(t);
        }
    }
    out
}
