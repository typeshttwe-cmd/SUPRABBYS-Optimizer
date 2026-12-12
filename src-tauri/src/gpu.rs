//! GPU facts that are not telemetry: Hardware-Accelerated GPU Scheduling.

use serde_json::{json, Value};
use winreg::enums::*;
use winreg::RegKey;

/// HwSchMode under GraphicsDrivers: 2 = on, 1 = off, absent = Windows/driver default.
pub fn hags_status() -> Value {
    let v = RegKey::predef(HKEY_LOCAL_MACHINE)
        .open_subkey(r"SYSTEM\CurrentControlSet\Control\GraphicsDrivers")
        .and_then(|k| k.get_value::<u32, _>("HwSchMode"))
        .ok();
    let (enabled, label) = match v {
        Some(2) => (Some(true), "On"),
        Some(1) => (Some(false), "Off"),
        Some(_) => (None, "Unrecognized value"),
        None => (None, "Windows default (not set)"),
    };
    json!({ "value": v, "enabled": enabled, "label": label, "restartRequired": true })
}
