//! Manual managers (services, startup apps, registry, BCD, power plans) and
//! file import/export — the Rust port of the "managers" section of
//! src/backend/backend.ts.
//!
//! Every write goes through `TweakEngine::apply_adhoc`: the previous value is
//! snapshotted into history first, the change is verified by read-back, it is
//! simulated in Simulation mode, and it can be undone from History.

use std::time::{SystemTime, UNIX_EPOCH};

use serde_json::{json, Value};
use suprabbys_engine::executor::Executor;
use suprabbys_engine::*;

use super::{arg, to_value, Backend};

pub const STARTUP_ROOTS: [(&str, &str, &str); 3] = [
    (
        r"HKCU\Software\Microsoft\Windows\CurrentVersion\Run",
        r"HKCU\Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run",
        "HKCU Run",
    ),
    (
        r"HKLM\SOFTWARE\Microsoft\Windows\CurrentVersion\Run",
        r"HKLM\SOFTWARE\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run",
        "HKLM Run",
    ),
    (
        r"HKLM\SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Run",
        r"HKLM\SOFTWARE\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run32",
        "HKLM Run (32-bit)",
    ),
];

/// StartupApproved values: 12 bytes; first byte even (02/06) = enabled, odd (03/07) = disabled.
const APPROVED_ENABLED: &str = "020000000000000000000000";
const APPROVED_DISABLED: &str = "030000000000000000000000";

pub fn is_approved_enabled(hex: Option<&str>) -> bool {
    match hex
        .and_then(|h| h.get(0..2))
        .map(|b| u8::from_str_radix(b, 16))
    {
        Some(Ok(b)) => b % 2 == 0,
        _ => true,
    }
}

const STARTUP_FOLDER_SCRIPT: &str = r#"
$out = @()
foreach ($e in @(@{ p = [Environment]::GetFolderPath('Startup'); l = 'Startup folder (user)' }, @{ p = [Environment]::GetFolderPath('CommonStartup'); l = 'Startup folder (all users)' })) {
  if ($e.p -and (Test-Path $e.p)) {
    Get-ChildItem -LiteralPath $e.p -File -ErrorAction SilentlyContinue | Where-Object { $_.Name -ne 'desktop.ini' } | ForEach-Object { $out += [pscustomobject]@{ n = $_.Name; p = $_.FullName; l = $e.l } }
  }
}
ConvertTo-Json -InputObject @($out) -Compress
"#;

const ACTIVE_SCHEME_DETECT: &str = r#"$o = powercfg /getactivescheme; if ("$o" -match '([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})') { $Matches[1].ToLower() } else { 'unknown' }"#;

/// BCD elements editable from the manual BCD page ({current} entry), with their allowed values.
/// Boot-device and path elements are deliberately not editable.
pub const BCD_EDITABLE: [(&str, &[&str]); 9] = [
    ("useplatformclock", &["Yes", "No"]),
    ("useplatformtick", &["Yes", "No"]),
    ("disabledynamictick", &["Yes", "No"]),
    ("tscsyncpolicy", &["Default", "Legacy", "Enhanced"]),
    ("bootmenupolicy", &["Standard", "Legacy"]),
    ("hypervisorlaunchtype", &["Auto", "Off"]),
    ("nx", &["OptIn", "OptOut", "AlwaysOn"]),
    ("quietboot", &["Yes", "No"]),
    ("bootux", &["Disabled", "Basic", "Standard"]),
];

fn safe_id(s: &str) -> String {
    let mut out = String::new();
    for c in s.to_lowercase().chars() {
        if c.is_ascii_alphanumeric() {
            out.push(c);
        } else if !out.ends_with('-') {
            out.push('-');
        }
    }
    let t: String = out.trim_matches('-').chars().take(60).collect();
    if t.is_empty() {
        "x".into()
    } else {
        t
    }
}

fn base36(mut n: u128) -> String {
    const D: &[u8] = b"0123456789abcdefghijklmnopqrstuvwxyz";
    let mut v = Vec::new();
    loop {
        v.push(D[(n % 36) as usize]);
        n /= 36;
        if n == 0 {
            break;
        }
    }
    v.reverse();
    String::from_utf8(v).unwrap()
}

fn now_ms() -> u128 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0)
}

struct Adhoc {
    category: Category,
    suffix: String,
    name: String,
    description: String,
    actions: Vec<TweakAction>,
    risk: Risk,
    restart: RestartRequirement,
    warning: Option<String>,
}

fn category_key(c: Category) -> String {
    serde_json::to_value(c)
        .ok()
        .and_then(|v| v.as_str().map(str::to_lowercase))
        .unwrap_or_else(|| "advanced".into())
}

fn adhoc(a: Adhoc) -> TweakDefinition {
    let cat = category_key(a.category);
    let mut tags = vec![TweakTag::Advanced];
    if a.restart == RestartRequirement::Required {
        tags.push(TweakTag::RequiresRestart);
    }
    TweakDefinition {
        id: format!("{cat}.manual-{}-{}", safe_id(&a.suffix), base36(now_ms())),
        name: a.name,
        description: a.description,
        technical: format!("Manual change made from the {cat} manager. The previous value was snapshotted before the change and can be restored from History."),
        category: a.category,
        subcategory: "Manual change".into(),
        impact: Impact::Low,
        risk: a.risk,
        restart: a.restart,
        compatibility: Compatibility::default(),
        tags,
        actions: a.actions,
        conflicts: None,
        warning: a.warning,
        references: None,
    }
}

fn power_plan_def(guid: &str) -> TweakDefinition {
    adhoc(Adhoc {
        category: Category::Power,
        suffix: format!("plan-{guid}"),
        name: format!("Activate power plan {guid}"),
        description: format!("powercfg /setactive {guid}"),
        actions: vec![TweakAction::PowerShell(PowerShellAction {
            label: format!("Activate power plan {guid}"),
            detect: ACTIVE_SCHEME_DETECT.into(),
            apply: format!("powercfg /setactive {guid}; if ($LASTEXITCODE) {{ throw 'powercfg /setactive failed' }}"),
            revert: "if ($Previous -match '^[0-9a-f-]{36}$') { powercfg /setactive $Previous; if ($LASTEXITCODE) { throw 'powercfg /setactive failed' } }".into(),
            expected: guid.to_lowercase(),
            unsupported_when: None,
        })],
        risk: Risk::Low,
        restart: RestartRequirement::None,
        warning: None,
    })
}

pub fn parse_power_plans(stdout: &str) -> Vec<Value> {
    let mut plans = Vec::new();
    for line in stdout.lines() {
        // "Power Scheme GUID: 381b4222-f694-41f0-9685-ff5bb260df2e  (Balanced) *"
        // Localized Windows keeps the "GUID:" marker; take the first token after the colon.
        let Some(colon) = line
            .find("GUID")
            .and_then(|g| line[g..].find(':').map(|c| g + c + 1))
        else {
            continue;
        };
        let rest = line[colon..].trim_start();
        let Some(guid) = rest.get(0..36) else {
            continue;
        };
        if !is_guid(guid) {
            continue;
        }
        let tail = rest[36..].trim();
        let active = tail.ends_with('*');
        let name = tail
            .trim_end_matches('*')
            .trim()
            .trim_start_matches('(')
            .trim_end_matches(')')
            .to_string();
        plans.push(json!({ "guid": guid.to_lowercase(), "name": name, "active": active }));
    }
    plans
}

pub fn is_guid(s: &str) -> bool {
    s.len() == 36
        && s.chars().enumerate().all(|(i, c)| {
            if [8, 13, 18, 23].contains(&i) {
                c == '-'
            } else {
                c.is_ascii_hexdigit()
            }
        })
}

fn valid_service_name(n: &str) -> bool {
    !n.is_empty()
        && n.len() <= 256
        && n.chars()
            .all(|c| c.is_ascii_alphanumeric() || "_-.$ ".contains(c))
}

/// Registry paths the manual editor may write to: HKCU/HKLM only, no traversal.
fn valid_reg_path(p: &str) -> bool {
    let up = p.to_uppercase();
    (up.starts_with("HKCU\\") || up.starts_with("HKLM\\"))
        && !p.contains("\\\\")
        && !p.ends_with('\\')
        && p.len() < 1024
}

fn documents_dir() -> std::path::PathBuf {
    std::env::var_os("USERPROFILE")
        .map(|h| std::path::PathBuf::from(h).join("Documents"))
        .unwrap_or_else(std::env::temp_dir)
}

/// Native "Save as" dialog; returns false when the user cancels.
/// Ask where to save; false when the user cancels.
pub(super) fn save_text_file(file_name: &str, content: &str) -> Result<bool, String> {
    let ext = file_name.rsplit('.').next().unwrap_or("txt");
    let Some(path) = rfd::FileDialog::new()
        .set_directory(documents_dir())
        .set_file_name(file_name)
        .add_filter(ext.to_uppercase(), &[ext])
        .save_file()
    else {
        return Ok(false);
    };
    std::fs::write(&path, content)
        .map_err(|e| format!("Could not write {}: {e}", path.display()))?;
    Ok(true)
}

impl Backend {
    fn apply_manual(&self, def: TweakDefinition) -> Result<Value, String> {
        self.sim.link_tweaks(std::slice::from_ref(&def));
        to_value(self.engine.apply_adhoc(def, &ApplyOptions::default())?)
    }

    fn set_service_start(&self, name: String, start: ServiceStartType) -> Result<Value, String> {
        if !valid_service_name(&name) {
            return Err(format!("\"{name}\" is not a valid service name"));
        }
        let label = serde_json::to_value(start)
            .ok()
            .and_then(|v| v.as_str().map(String::from))
            .unwrap_or_default();
        self.apply_manual(adhoc(Adhoc {
            category: Category::Services,
            suffix: format!("svc-{name}-{label}"),
            name: format!("Service {name} → {label}"),
            description: format!("Set the startup type of \"{name}\" to {label}."),
            actions: vec![TweakAction::Service(ServiceAction {
                name: name.clone(),
                start_type: start,
                stop: Some(start == ServiceStartType::Disabled),
                default_start_type: None,
            })],
            risk: Risk::Moderate,
            restart: RestartRequirement::None,
            warning: None,
        }))
    }

    fn list_startup(&self) -> Result<Value, String> {
        let exec = self.engine.executor();
        let mut items = Vec::new();
        for (run, approved, location) in STARTUP_ROOTS {
            let Some(listing) = exec.reg_list(run).map_err(|e| e.full())? else {
                continue;
            };
            for v in listing.values {
                if v.name.is_empty() {
                    continue;
                }
                // reg_read sees in-memory simulated changes as well as the real value.
                let cur = exec.reg_read(approved, &v.name).ok().flatten();
                let hex = cur.as_ref().and_then(|c| match &c.data {
                    RegData::Text(t) => Some(t.clone()),
                    _ => None,
                });
                let command = match &v.data {
                    RegData::Text(t) => t.clone(),
                    RegData::Number(n) => n.to_string(),
                    RegData::Multi(m) => m.join(" "),
                };
                items.push(json!({
                    "id": format!("{location}:{}", v.name),
                    "name": v.name,
                    "command": command,
                    "location": location,
                    "enabled": is_approved_enabled(hex.as_deref()),
                    "approvedKey": approved,
                    "approvedName": v.name,
                }));
            }
        }
        let r = self.real.ps(STARTUP_FOLDER_SCRIPT, &[]);
        if let Ok(r) = r {
            if let Ok(Value::Array(files)) = serde_json::from_str::<Value>(r.stdout.trim()) {
                for f in files {
                    let (Some(n), Some(p), Some(l)) = (
                        f.get("n").and_then(Value::as_str),
                        f.get("p").and_then(Value::as_str),
                        f.get("l").and_then(Value::as_str),
                    ) else {
                        continue;
                    };
                    let key = if l == "Startup folder (user)" {
                        r"HKCU\Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\StartupFolder"
                    } else {
                        r"HKLM\SOFTWARE\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\StartupFolder"
                    };
                    let cur = exec.reg_read(key, n).ok().flatten();
                    let hex = cur.and_then(|c| match c.data {
                        RegData::Text(t) => Some(t),
                        _ => None,
                    });
                    let display = n
                        .strip_suffix(".lnk")
                        .or_else(|| n.strip_suffix(".LNK"))
                        .unwrap_or(n);
                    items.push(json!({
                        "id": format!("{l}:{n}"),
                        "name": display,
                        "command": p,
                        "location": l,
                        "enabled": is_approved_enabled(hex.as_deref()),
                        "approvedKey": key,
                        "approvedName": n,
                    }));
                }
            }
        }
        Ok(Value::Array(items))
    }

    fn set_startup_enabled(&self, item: Value, enabled: bool) -> Result<Value, String> {
        let name = item.get("name").and_then(Value::as_str).unwrap_or_default();
        let key = item
            .get("approvedKey")
            .and_then(Value::as_str)
            .ok_or("Missing approvedKey")?;
        let value_name = item
            .get("approvedName")
            .and_then(Value::as_str)
            .ok_or("Missing approvedName")?;
        // Only the StartupApproved keys Task Manager itself uses may be written.
        let allowed = key.to_lowercase().starts_with(
            r"hkcu\software\microsoft\windows\currentversion\explorer\startupapproved\",
        ) || key.to_lowercase().starts_with(
            r"hklm\software\microsoft\windows\currentversion\explorer\startupapproved\",
        );
        if !allowed {
            return Err("Startup entries can only be toggled through StartupApproved".into());
        }
        let verb = if enabled { "enable" } else { "disable" };
        self.apply_manual(adhoc(Adhoc {
            category: Category::Windows,
            suffix: format!("startup-{name}-{}", if enabled { "on" } else { "off" }),
            name: format!("Startup: {verb} {name}"),
            description: format!(
                "{} \"{name}\" at sign-in (same mechanism as Task Manager → Startup apps).",
                if enabled { "Enable" } else { "Disable" }
            ),
            actions: vec![TweakAction::Registry(RegistryAction {
                path: key.into(),
                name: value_name.into(),
                reg_type: RegType::Binary,
                value: Some(RegData::Text(
                    if enabled {
                        APPROVED_ENABLED
                    } else {
                        APPROVED_DISABLED
                    }
                    .into(),
                )),
                delete: None,
                default_value: None,
            })],
            risk: Risk::Low,
            restart: RestartRequirement::None,
            warning: None,
        }))
    }

    fn registry_set(
        &self,
        path: String,
        name: String,
        t: RegType,
        data: RegData,
    ) -> Result<Value, String> {
        if !valid_reg_path(&path) {
            return Err("Only HKCU\\… and HKLM\\… keys can be edited".into());
        }
        self.apply_manual(adhoc(Adhoc {
            category: Category::Advanced,
            suffix: format!("reg-{name}"),
            name: format!("Registry: {path}\\{name}"),
            description: format!("Set {path}\\{name}."),
            actions: vec![TweakAction::Registry(RegistryAction {
                path,
                name,
                reg_type: t,
                value: Some(data),
                delete: None,
                default_value: None,
            })],
            risk: Risk::Moderate,
            restart: RestartRequirement::None,
            warning: None,
        }))
    }

    fn registry_delete(&self, path: String, name: String) -> Result<Value, String> {
        if !valid_reg_path(&path) {
            return Err("Only HKCU\\… and HKLM\\… keys can be edited".into());
        }
        self.apply_manual(adhoc(Adhoc {
            category: Category::Advanced,
            suffix: format!("regdel-{name}"),
            name: format!("Registry: delete {path}\\{name}"),
            description: format!("Delete {path}\\{name}."),
            actions: vec![TweakAction::Registry(RegistryAction {
                path,
                name,
                reg_type: RegType::Sz,
                value: None,
                delete: Some(true),
                default_value: None,
            })],
            risk: Risk::Moderate,
            restart: RestartRequirement::None,
            warning: None,
        }))
    }

    fn bcd_set(&self, element: String, value: Option<String>) -> Result<Value, String> {
        let el = element.to_lowercase();
        let Some((_, allowed)) = BCD_EDITABLE.iter().find(|(k, _)| *k == el) else {
            return Err(format!("\"{element}\" cannot be edited here. Only timer, boot-menu and hypervisor elements are editable; boot-device and path elements are protected."));
        };
        if let Some(v) = &value {
            if !allowed.iter().any(|a| a.eq_ignore_ascii_case(v)) {
                return Err(format!(
                    "\"{v}\" is not an allowed value for {element} (allowed: {}).",
                    allowed.join(", ")
                ));
            }
        }
        let (name, desc) = match &value {
            None => (
                format!("BCD: delete {el}"),
                format!("bcdedit /deletevalue {{current}} {el}"),
            ),
            Some(v) => (
                format!("BCD: {el} = {v}"),
                format!("bcdedit /set {{current}} {el} {v}"),
            ),
        };
        self.apply_manual(adhoc(Adhoc {
            category: Category::Boot,
            suffix: format!("bcd-{el}"),
            name,
            description: desc,
            actions: vec![TweakAction::Bcd(BcdAction {
                element: el,
                delete: value.is_none().then_some(true),
                value,
                default_value: None,
            })],
            risk: Risk::High,
            restart: RestartRequirement::Required,
            warning: Some("Incorrect boot settings can prevent Windows from starting. Suspend BitLocker before changing boot configuration.".into()),
        }))
    }

    fn list_power_plans(&self) -> Result<Value, String> {
        let r = self.real.ps("powercfg /list", &[]).map_err(|e| e.full())?;
        let plans = parse_power_plans(&r.stdout);
        // Read the active scheme through the engine executor so simulated
        // activations show up; register the read-only detect script first.
        self.sim
            .link_tweaks(&[power_plan_def("00000000-0000-0000-0000-000000000000")]);
        let active = self
            .engine
            .executor()
            .ps(ACTIVE_SCHEME_DETECT, &[])
            .map(|r| r.stdout.trim().to_lowercase())
            .unwrap_or_default();
        let known = is_guid(&active);
        Ok(Value::Array(
            plans
                .into_iter()
                .map(|mut p| {
                    if known {
                        p["active"] = json!(p["guid"].as_str() == Some(active.as_str()));
                    }
                    p
                })
                .collect(),
        ))
    }

    fn set_active_power_plan(&self, guid: String) -> Result<Value, String> {
        if !is_guid(&guid) {
            return Err("Invalid power plan GUID".into());
        }
        self.apply_manual(power_plan_def(&guid.to_lowercase()))
    }

    fn export_profile(&self, id: String) -> Result<Value, String> {
        let all = self.call("listProfiles", &[])?;
        let p = all
            .as_array()
            .and_then(|a| {
                a.iter()
                    .find(|p| p.get("id").and_then(Value::as_str) == Some(id.as_str()))
            })
            .cloned()
            .ok_or("Profile not found")?;
        let doc = json!({
            "format": "suprabbys-profile",
            "version": 1,
            "profile": { "name": p["name"], "description": p["description"], "tweakIds": p["tweakIds"] },
        });
        let name = format!(
            "{}.suprabbys.json",
            safe_id(p["name"].as_str().unwrap_or("profile"))
        );
        Ok(json!(save_text_file(
            &name,
            &serde_json::to_string_pretty(&doc).unwrap()
        )?))
    }

    fn import_profile(&self) -> Result<Value, String> {
        let Some(path) = rfd::FileDialog::new()
            .set_title("Import SUPRABBYS profile")
            .set_directory(documents_dir())
            .add_filter("JSON", &["json"])
            .pick_file()
        else {
            return Ok(Value::Null);
        };
        let meta = std::fs::metadata(&path).map_err(|e| e.to_string())?;
        if meta.len() > 1024 * 1024 {
            return Err("Profile file is too large".into());
        }
        let text = std::fs::read_to_string(&path).map_err(|e| e.to_string())?;
        let doc: Value = serde_json::from_str(&text).map_err(|_| "Not a SUPRABBYS profile file")?;
        let p = doc
            .get("profile")
            .filter(|_| doc["format"] == "suprabbys-profile");
        let Some(ids) = p.and_then(|p| p.get("tweakIds")).and_then(Value::as_array) else {
            return Err("Not a SUPRABBYS profile file".into());
        };
        let p = p.unwrap();
        let ids: Vec<Value> = ids.iter().filter(|x| x.is_string()).cloned().collect();
        let name: String = p["name"]
            .as_str()
            .unwrap_or("Imported profile")
            .chars()
            .take(80)
            .collect();
        let desc: String = p["description"]
            .as_str()
            .unwrap_or("")
            .chars()
            .take(500)
            .collect();
        self.save_profile(json!({
            "id": format!("profile-{}", base36(now_ms())),
            "name": name,
            "description": desc,
            "tweakIds": ids,
        }))
    }

    fn export_diagnostics(&self) -> Result<Value, String> {
        let states: Vec<TweakState> = self
            .engine
            .detect_all(None, 8)
            .into_iter()
            .filter_map(Result::ok)
            .collect();
        let mut summary = serde_json::Map::new();
        for s in &states {
            let k = serde_json::to_value(s.status)
                .ok()
                .and_then(|v| v.as_str().map(String::from))
                .unwrap_or_default();
            let n = summary.get(&k).and_then(Value::as_u64).unwrap_or(0);
            summary.insert(k, json!(n + 1));
        }
        let logs = self.engine.logs();
        let skip = logs.len().saturating_sub(1000);
        let doc = json!({
            "generatedAt": suprabbys_engine::types::now_iso(),
            "app": { "version": self.version, "mode": self.mode(), "build": "tauri" },
            "hardware": self.hardware(false),
            "gpu": self.gpu_details(),
            "tweakStatusSummary": summary,
            "applied": states.iter().filter(|s| s.status == TweakStatus::Applied).map(|s| s.id.clone()).collect::<Vec<_>>(),
            "history": self.engine.history()?,
            "logs": logs.into_iter().skip(skip).collect::<Vec<_>>(),
        });
        let date = suprabbys_engine::types::now_iso()
            .chars()
            .take(10)
            .collect::<String>();
        Ok(json!(save_text_file(
            &format!("suprabbys-diagnostics-{date}.json"),
            &serde_json::to_string_pretty(&doc).unwrap()
        )?))
    }

    /// Manager methods; `None` when `method` is not one of them.
    pub(super) fn call_manager(
        &self,
        method: &str,
        args: &[Value],
    ) -> Option<Result<Value, String>> {
        let r = match method {
            "setServiceStart" => (|| self.set_service_start(arg(args, 0)?, arg(args, 1)?))(),
            "listStartup" => self.list_startup(),
            "setStartupEnabled" => (|| self.set_startup_enabled(arg(args, 0)?, arg(args, 1)?))(),
            "registrySet" => {
                (|| self.registry_set(arg(args, 0)?, arg(args, 1)?, arg(args, 2)?, arg(args, 3)?))()
            }
            "registryDelete" => (|| self.registry_delete(arg(args, 0)?, arg(args, 1)?))(),
            "bcdSet" => (|| self.bcd_set(arg(args, 0)?, arg(args, 1)?))(),
            "listPowerPlans" => self.list_power_plans(),
            "setActivePowerPlan" => (|| self.set_active_power_plan(arg(args, 0)?))(),
            "exportProfile" => (|| self.export_profile(arg(args, 0)?))(),
            "importProfile" => self.import_profile(),
            "exportDiagnostics" => self.export_diagnostics(),
            _ => return None,
        };
        Some(r)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_powercfg_list() {
        let out = "Existing Power Schemes (* Active)\r\n-----------------------------------\r\nPower Scheme GUID: 381b4222-f694-41f0-9685-ff5bb260df2e  (Balanced) *\r\nPower Scheme GUID: 8c5e7fda-e8bf-4a96-9a85-a6e23a8c635c  (High performance)\r\n";
        let p = parse_power_plans(out);
        assert_eq!(p.len(), 2);
        assert_eq!(p[0]["name"], "Balanced");
        assert_eq!(p[0]["active"], true);
        assert_eq!(p[1]["guid"], "8c5e7fda-e8bf-4a96-9a85-a6e23a8c635c");
        assert_eq!(p[1]["active"], false);
    }

    #[test]
    fn startup_approved_flag() {
        assert!(is_approved_enabled(None));
        assert!(is_approved_enabled(Some(APPROVED_ENABLED)));
        assert!(!is_approved_enabled(Some(APPROVED_DISABLED)));
        assert!(!is_approved_enabled(Some("070000000000000000000000")));
    }

    #[test]
    fn validation() {
        assert!(is_guid("381b4222-f694-41f0-9685-ff5bb260df2e"));
        assert!(!is_guid("381b4222-f694-41f0-9685-ff5bb260df2"));
        assert!(!is_guid("381b4222;f694-41f0-9685-ff5bb260df2e"));
        assert!(valid_service_name("SysMain"));
        assert!(!valid_service_name("a\"; rm"));
        assert!(valid_reg_path(r"HKCU\Software\Test"));
        assert!(!valid_reg_path(r"HKU\.DEFAULT\Software"));
        assert_eq!(safe_id("My Profile!"), "my-profile");
    }
}
