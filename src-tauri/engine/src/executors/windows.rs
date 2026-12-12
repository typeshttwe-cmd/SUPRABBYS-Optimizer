//! WindowsExecutor: performs REAL system changes.
//!
//! The registry is read and written natively (no `reg.exe` process per value),
//! and service configuration/status is queried natively through the Service
//! Control Manager. That covers most of the database, which is why detection is
//! much faster than in the Electron build. BCD, power settings, scheduled
//! tasks, AppX and PowerShell actions still go through the system tools.

use std::collections::{BTreeMap, HashMap};
use std::ffi::OsStr;
use std::io::{ErrorKind, Read};
use std::os::windows::process::CommandExt;
use std::process::{Command, Stdio};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use base64::Engine as _;
use winreg::enums::*;
use winreg::RegKey;

use super::parsers::{parse_bcd_enum, parse_power_query};
use crate::executor::*;
use crate::types::{RegData, RegType, ServiceStartType};

const CREATE_NO_WINDOW: u32 = 0x0800_0000;

pub struct RunOutput {
    pub stdout: String,
    pub stderr: String,
    pub code: i32,
}

/// Run a program hidden, with a timeout. Output is read on helper threads so a
/// chatty child can never block on a full pipe.
pub fn run(file: &str, args: &[&str], timeout: Duration) -> RunOutput {
    let child = Command::new(file)
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .creation_flags(CREATE_NO_WINDOW)
        .spawn();
    let mut child = match child {
        Ok(c) => c,
        Err(e) => {
            return RunOutput {
                stdout: String::new(),
                stderr: format!("Could not start {file}: {e}"),
                code: -1,
            }
        }
    };
    let mut so = child.stdout.take().unwrap();
    let mut se = child.stderr.take().unwrap();
    let t_out = std::thread::spawn(move || {
        let mut b = Vec::new();
        let _ = so.read_to_end(&mut b);
        b
    });
    let t_err = std::thread::spawn(move || {
        let mut b = Vec::new();
        let _ = se.read_to_end(&mut b);
        b
    });
    let start = Instant::now();
    let code = loop {
        match child.try_wait() {
            Ok(Some(st)) => break st.code().unwrap_or(-1),
            Ok(None) if start.elapsed() > timeout => {
                let _ = child.kill();
                let _ = child.wait();
                break -2;
            }
            Ok(None) => std::thread::sleep(Duration::from_millis(10)),
            Err(_) => break -1,
        }
    };
    let stdout = String::from_utf8_lossy(&t_out.join().unwrap_or_default()).into_owned();
    let mut stderr = String::from_utf8_lossy(&t_err.join().unwrap_or_default()).into_owned();
    if code == -2 {
        stderr = format!("{file} timed out after {}s", timeout.as_secs());
    }
    RunOutput {
        stdout,
        stderr,
        code,
    }
}

const PS_PRELUDE: &str =
    "[Console]::OutputEncoding=[Text.Encoding]::UTF8;$ProgressPreference='SilentlyContinue';";

pub fn run_powershell(script: &str, vars: &[(&str, &str)], timeout: Duration) -> PsResult {
    let mut full = String::from(PS_PRELUDE);
    for (k, v) in vars {
        let name: String = k
            .chars()
            .filter(|c| c.is_ascii_alphanumeric() || *c == '_')
            .collect();
        full.push_str(&format!("${name} = {};", ps_quote(v)));
    }
    full.push('\n');
    full.push_str(script);
    let utf16: Vec<u8> = full.encode_utf16().flat_map(|u| u.to_le_bytes()).collect();
    let encoded = base64::engine::general_purpose::STANDARD.encode(utf16);
    let r = run(
        "powershell.exe",
        &[
            "-NoProfile",
            "-NonInteractive",
            "-ExecutionPolicy",
            "Bypass",
            "-EncodedCommand",
            &encoded,
        ],
        timeout,
    );
    PsResult {
        stdout: r.stdout,
        stderr: r.stderr,
        code: r.code,
    }
}

// ───────────────────────────── registry helpers ─────────────────────────────

fn split_hive(path: &str) -> ExecResult<(RegKey, &str)> {
    let (hive, rest) = path.split_once('\\').unwrap_or((path, ""));
    let h = match hive.to_ascii_uppercase().as_str() {
        "HKLM" | "HKEY_LOCAL_MACHINE" => HKEY_LOCAL_MACHINE,
        "HKCU" | "HKEY_CURRENT_USER" => HKEY_CURRENT_USER,
        "HKCR" | "HKEY_CLASSES_ROOT" => HKEY_CLASSES_ROOT,
        "HKU" | "HKEY_USERS" => HKEY_USERS,
        "HKCC" | "HKEY_CURRENT_CONFIG" => HKEY_CURRENT_CONFIG,
        _ => return Err(ExecError::new(format!("Unknown registry hive in {path}"))),
    };
    Ok((RegKey::predef(h), rest))
}

fn utf16_to_string(bytes: &[u8]) -> String {
    let units: Vec<u16> = bytes
        .chunks_exact(2)
        .map(|c| u16::from_le_bytes([c[0], c[1]]))
        .collect();
    String::from_utf16_lossy(&units)
}

fn string_to_utf16(s: &str) -> Vec<u8> {
    s.encode_utf16()
        .chain(std::iter::once(0))
        .flat_map(|u| u.to_le_bytes())
        .collect()
}

/// Decode a raw registry value. Unsupported types (REG_NONE, …) → `None`.
fn decode(vtype: &winreg::enums::RegType, bytes: &[u8]) -> Option<RegValue> {
    Some(match vtype {
        REG_DWORD => {
            let mut b = [0u8; 4];
            b[..bytes.len().min(4)].copy_from_slice(&bytes[..bytes.len().min(4)]);
            RegValue {
                reg_type: RegType::Dword,
                data: RegData::Number(u32::from_le_bytes(b) as i64),
            }
        }
        REG_QWORD => {
            let mut b = [0u8; 8];
            b[..bytes.len().min(8)].copy_from_slice(&bytes[..bytes.len().min(8)]);
            RegValue {
                reg_type: RegType::Qword,
                data: RegData::Number(u64::from_le_bytes(b) as i64),
            }
        }
        REG_SZ | REG_EXPAND_SZ => {
            let s = utf16_to_string(bytes).trim_end_matches('\0').to_string();
            let t = if *vtype == REG_SZ {
                RegType::Sz
            } else {
                RegType::ExpandSz
            };
            RegValue {
                reg_type: t,
                data: RegData::Text(s),
            }
        }
        REG_MULTI_SZ => {
            let s = utf16_to_string(bytes);
            let mut parts: Vec<String> = s.split('\0').map(String::from).collect();
            while parts.last().is_some_and(|p| p.is_empty()) {
                parts.pop();
            }
            RegValue {
                reg_type: RegType::MultiSz,
                data: RegData::Multi(parts),
            }
        }
        REG_BINARY => {
            let hex: String = bytes.iter().map(|b| format!("{b:02x}")).collect();
            RegValue {
                reg_type: RegType::Binary,
                data: RegData::Text(hex),
            }
        }
        _ => return None,
    })
}

fn encode(v: &RegValue) -> ExecResult<(winreg::enums::RegType, Vec<u8>)> {
    let bad = || ExecError::new(format!("Value does not match type {}", v.reg_type.as_str()));
    Ok(match (v.reg_type, &v.data) {
        (RegType::Dword, RegData::Number(n)) => {
            let x = u32::try_from(*n)
                .or_else(|_| i32::try_from(*n).map(|i| i as u32))
                .map_err(|_| bad())?;
            (REG_DWORD, x.to_le_bytes().to_vec())
        }
        (RegType::Qword, RegData::Number(n)) => (REG_QWORD, (*n as u64).to_le_bytes().to_vec()),
        (RegType::Sz, RegData::Text(s)) => (REG_SZ, string_to_utf16(s)),
        (RegType::ExpandSz, RegData::Text(s)) => (REG_EXPAND_SZ, string_to_utf16(s)),
        (RegType::MultiSz, RegData::Multi(xs)) => {
            let mut b = Vec::new();
            for x in xs {
                b.extend(string_to_utf16(x));
            }
            b.extend([0, 0]);
            (REG_MULTI_SZ, b)
        }
        (RegType::Binary, RegData::Text(h)) => {
            let h: String = h
                .chars()
                .filter(|c| !c.is_whitespace() && *c != ',')
                .collect();
            if h.len() % 2 != 0 {
                return Err(bad());
            }
            let bytes = (0..h.len())
                .step_by(2)
                .map(|i| u8::from_str_radix(&h[i..i + 2], 16))
                .collect::<Result<Vec<_>, _>>()
                .map_err(|_| bad())?;
            (REG_BINARY, bytes)
        }
        _ => return Err(bad()),
    })
}

fn io_err(what: String, e: std::io::Error) -> ExecError {
    let hint = if e.kind() == ErrorKind::PermissionDenied {
        " (access denied: administrator rights required)"
    } else {
        ""
    };
    ExecError::with_detail(format!("{what}{hint}"), e.to_string())
}

// ───────────────────────────── executor ─────────────────────────────

pub struct WindowsExecutor {
    bcd_cache: Mutex<Option<(Instant, BTreeMap<String, String>)>>,
    /// Prefetched read-only script results, each served once.
    ps_cache: Mutex<HashMap<String, (Instant, PsResult)>>,
    /// Names of AppX packages installed for the current user.
    appx_cache: Mutex<Option<(Instant, Vec<String>)>>,
}

impl Default for WindowsExecutor {
    fn default() -> Self {
        Self::new()
    }
}

const PS_CACHE_TTL: Duration = Duration::from_secs(60);
const APPX_CACHE_TTL: Duration = Duration::from_secs(10);
/// PowerShell processes used for one prefetch (each one runs a share of the scripts).
const PS_BATCH_PROCESSES: usize = 4;

/// Runs base64-encoded scripts one after another in child scopes and prints
/// one JSON result per script: stdout, error text, and the exit code the
/// script would have had as its own `powershell.exe -EncodedCommand` process.
const BATCH_RUNNER: &str = r#"
$__res = foreach ($__b in $__scripts) {
  $__src = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($__b))
  $__err = New-Object System.Collections.Generic.List[string]
  $__code = 0
  try {
    $__raw = @(& ([ScriptBlock]::Create($__src)) 2>&1)
    if (-not $?) { $__code = 1 }
  } catch {
    $__raw = @(); $__err.Add("$_"); $__code = 1
  }
  $__outs = foreach ($__x in $__raw) { if ($__x -is [System.Management.Automation.ErrorRecord]) { $__err.Add("$__x") } else { $__x } }
  [pscustomobject]@{ o = (($__outs | Out-String)); e = ($__err -join "`n"); c = $__code }
}
ConvertTo-Json -InputObject @($__res) -Compress -Depth 3
"#;

impl WindowsExecutor {
    pub fn new() -> Self {
        WindowsExecutor {
            bcd_cache: Mutex::new(None),
            ps_cache: Mutex::new(HashMap::new()),
            appx_cache: Mutex::new(None),
        }
    }
    fn invalidate_bcd(&self) {
        *self.bcd_cache.lock().unwrap() = None;
    }

    /// Run `scripts` in one PowerShell process. `None` if the batch itself failed.
    pub fn run_batch(scripts: &[String]) -> Option<Vec<PsResult>> {
        let list: Vec<String> = scripts
            .iter()
            .map(|s| {
                format!(
                    "'{}'",
                    base64::engine::general_purpose::STANDARD.encode(s.as_bytes())
                )
            })
            .collect();
        let program = format!("$__scripts = @({})\n{BATCH_RUNNER}", list.join(","));
        let r = run_powershell(&program, &[], T_PS * 4);
        if r.code != 0 {
            return None;
        }
        #[derive(serde::Deserialize)]
        struct Row {
            o: Option<String>,
            e: Option<String>,
            c: i32,
        }
        let rows: Vec<Row> = serde_json::from_str(r.stdout.trim()).ok()?;
        if rows.len() != scripts.len() {
            return None;
        }
        Some(
            rows.into_iter()
                .map(|x| PsResult {
                    stdout: x.o.unwrap_or_default(),
                    stderr: x.e.unwrap_or_default(),
                    code: x.c,
                })
                .collect(),
        )
    }

    fn appx_names(&self) -> ExecResult<Vec<String>> {
        let mut c = self.appx_cache.lock().unwrap();
        if let Some((at, v)) = c.as_ref() {
            if at.elapsed() < APPX_CACHE_TTL {
                return Ok(v.clone());
            }
        }
        let r = run_powershell("Get-AppxPackage | ForEach-Object { $_.Name }", &[], T_PS);
        if r.code != 0 {
            return Err(ExecError::with_detail(
                "Could not list AppX packages",
                r.stderr,
            ));
        }
        let v: Vec<String> = r
            .stdout
            .lines()
            .map(|l| l.trim().to_string())
            .filter(|l| !l.is_empty())
            .collect();
        *c = Some((Instant::now(), v.clone()));
        Ok(v)
    }
}

/// Case-insensitive wildcard match with `*` and `?` (the `-Name` semantics of Get-AppxPackage).
pub fn wildcard_match(pattern: &str, text: &str) -> bool {
    let p: Vec<char> = pattern.to_lowercase().chars().collect();
    let t: Vec<char> = text.to_lowercase().chars().collect();
    let (mut pi, mut ti, mut star, mut mark) = (0usize, 0usize, None::<usize>, 0usize);
    while ti < t.len() {
        if pi < p.len() && (p[pi] == '?' || p[pi] == t[ti]) {
            pi += 1;
            ti += 1;
        } else if pi < p.len() && p[pi] == '*' {
            star = Some(pi);
            mark = ti;
            pi += 1;
        } else if let Some(s) = star {
            pi = s + 1;
            mark += 1;
            ti = mark;
        } else {
            return false;
        }
    }
    while pi < p.len() && p[pi] == '*' {
        pi += 1;
    }
    pi == p.len()
}

/// `Enabled` of the task's `<Settings>` block in `schtasks /query /xml` output
/// (absent = enabled). Trigger blocks have their own `<Enabled>` and are ignored.
pub fn task_xml_enabled(xml: &str) -> bool {
    let Some(start) = xml.find("<Settings>") else {
        return true;
    };
    let end = xml[start..]
        .find("</Settings>")
        .map(|e| start + e)
        .unwrap_or(xml.len());
    let settings = &xml[start..end];
    // Skip nested blocks that may carry their own Enabled element.
    let mut flat = settings.to_string();
    for tag in ["IdleSettings", "NetworkSettings", "MaintenanceSettings"] {
        while let (Some(a), Some(b)) = (
            flat.find(&format!("<{tag}>")),
            flat.find(&format!("</{tag}>")),
        ) {
            if b < a {
                break;
            }
            flat.replace_range(a..b + tag.len() + 3, "");
        }
    }
    !flat.contains("<Enabled>false</Enabled>")
}

const T_SHORT: Duration = Duration::from_secs(60);
const T_PS: Duration = Duration::from_secs(120);

fn sc_start(st: ServiceStartType) -> &'static str {
    match st {
        ServiceStartType::Boot => "boot",
        ServiceStartType::System => "system",
        ServiceStartType::Automatic => "auto",
        ServiceStartType::AutomaticDelayed => "delayed-auto",
        ServiceStartType::Manual => "demand",
        ServiceStartType::Disabled => "disabled",
    }
}

fn split_task(task: &str) -> (String, String) {
    match task.rfind('\\') {
        Some(i) => (task[..=i].to_string(), task[i + 1..].to_string()),
        None => ("\\".into(), task.to_string()),
    }
}

fn tool_err(what: String, r: &RunOutput) -> ExecError {
    let d = if r.stdout.trim().is_empty() {
        r.stderr.trim()
    } else {
        r.stdout.trim()
    };
    ExecError::with_detail(what, d)
}

impl Executor for WindowsExecutor {
    fn simulated(&self) -> bool {
        false
    }
    fn name(&self) -> &'static str {
        "windows"
    }

    // ─── registry (native) ───
    fn reg_read(&self, path: &str, name: &str) -> ExecResult<Option<RegValue>> {
        let (root, sub) = split_hive(path)?;
        let key = match root.open_subkey_with_flags(sub, KEY_READ | KEY_WOW64_64KEY) {
            Ok(k) => k,
            Err(e) if e.kind() == ErrorKind::NotFound => return Ok(None),
            Err(e) => return Err(io_err(format!("Could not open {path}"), e)),
        };
        match key.get_raw_value(name) {
            Ok(v) => Ok(decode(&v.vtype, &v.bytes)),
            Err(e) if e.kind() == ErrorKind::NotFound => Ok(None),
            Err(e) => Err(io_err(format!("Could not read {path}\\{name}"), e)),
        }
    }

    fn reg_write(&self, path: &str, name: &str, value: &RegValue) -> ExecResult<()> {
        let (root, sub) = split_hive(path)?;
        let (vtype, bytes) = encode(value)?;
        let (key, _) = root
            .create_subkey_with_flags(sub, KEY_SET_VALUE | KEY_WOW64_64KEY)
            .map_err(|e| io_err(format!("Could not open {path} for writing"), e))?;
        key.set_raw_value(
            name,
            &winreg::RegValue {
                vtype,
                bytes: bytes.into(),
            },
        )
        .map_err(|e| io_err(format!("Could not write {path}\\{name}"), e))
    }

    fn reg_delete(&self, path: &str, name: &str) -> ExecResult<()> {
        let (root, sub) = split_hive(path)?;
        let key = match root.open_subkey_with_flags(sub, KEY_SET_VALUE | KEY_WOW64_64KEY) {
            Ok(k) => k,
            Err(e) if e.kind() == ErrorKind::NotFound => return Ok(()),
            Err(e) => return Err(io_err(format!("Could not open {path} for writing"), e)),
        };
        match key.delete_value(name) {
            Ok(()) => Ok(()),
            Err(e) if e.kind() == ErrorKind::NotFound => Ok(()),
            Err(e) => Err(io_err(format!("Could not delete {path}\\{name}"), e)),
        }
    }

    fn reg_list(&self, path: &str) -> ExecResult<Option<RegListing>> {
        let (root, sub) = split_hive(path)?;
        let key = match root.open_subkey_with_flags(sub, KEY_READ | KEY_WOW64_64KEY) {
            Ok(k) => k,
            Err(e) if e.kind() == ErrorKind::NotFound => return Ok(None),
            Err(e) => return Err(io_err(format!("Could not open {path}"), e)),
        };
        let subkeys = key.enum_keys().filter_map(Result::ok).collect();
        let values = key
            .enum_values()
            .filter_map(Result::ok)
            .filter_map(|(n, v)| {
                decode(&v.vtype, &v.bytes).map(|d| NamedRegValue {
                    name: n,
                    reg_type: d.reg_type,
                    data: d.data,
                })
            })
            .collect();
        Ok(Some(RegListing { subkeys, values }))
    }

    // ─── services (native reads, sc.exe writes) ───
    fn service_get(&self, name: &str) -> ExecResult<Option<ServiceInfo>> {
        use windows_service::service::{ServiceAccess, ServiceStartType as WinStart, ServiceState};
        use windows_service::service_manager::{ServiceManager, ServiceManagerAccess};
        let mgr = ServiceManager::local_computer(None::<&OsStr>, ServiceManagerAccess::CONNECT)
            .map_err(|e| {
                ExecError::with_detail("Could not open the Service Control Manager", e.to_string())
            })?;
        let svc = match mgr.open_service(
            name,
            ServiceAccess::QUERY_CONFIG | ServiceAccess::QUERY_STATUS,
        ) {
            Ok(s) => s,
            Err(_) => return Ok(None), // not installed (or not visible to this user)
        };
        let cfg = svc.query_config().map_err(|e| {
            ExecError::with_detail(format!("Could not query {name}"), e.to_string())
        })?;
        let status = svc.query_status().map(|s| match s.current_state {
            ServiceState::Running => ServiceStatus::Running,
            ServiceState::Stopped => ServiceStatus::Stopped,
            ServiceState::StartPending => ServiceStatus::StartPending,
            ServiceState::StopPending => ServiceStatus::StopPending,
            ServiceState::Paused => ServiceStatus::Paused,
            _ => ServiceStatus::Unknown,
        });
        let mut start = match cfg.start_type {
            WinStart::BootStart => ServiceStartType::Boot,
            WinStart::SystemStart => ServiceStartType::System,
            WinStart::AutoStart => ServiceStartType::Automatic,
            WinStart::OnDemand => ServiceStartType::Manual,
            WinStart::Disabled => ServiceStartType::Disabled,
        };
        if start == ServiceStartType::Automatic {
            let delayed = self.reg_read(
                &format!("HKLM\\SYSTEM\\CurrentControlSet\\Services\\{name}"),
                "DelayedAutostart",
            )?;
            if matches!(delayed.map(|d| d.data), Some(RegData::Number(1))) {
                start = ServiceStartType::AutomaticDelayed;
            }
        }
        Ok(Some(ServiceInfo {
            name: name.to_string(),
            display_name: cfg.display_name.to_string_lossy().into_owned(),
            start_type: start,
            status: status.unwrap_or(ServiceStatus::Unknown),
        }))
    }

    fn service_set_start(&self, name: &str, start: ServiceStartType) -> ExecResult<()> {
        let r = run(
            "sc.exe",
            &["config", name, "start=", sc_start(start)],
            T_SHORT,
        );
        if r.code != 0 {
            return Err(tool_err(format!("Could not set {name} to {start:?}"), &r));
        }
        Ok(())
    }
    fn service_stop(&self, name: &str) -> ExecResult<()> {
        run("sc.exe", &["stop", name], T_SHORT); // best effort: dependents may keep it running until reboot
        Ok(())
    }
    fn service_start(&self, name: &str) -> ExecResult<()> {
        run("sc.exe", &["start", name], T_SHORT);
        Ok(())
    }
    fn service_list(&self) -> ExecResult<Vec<ServiceInfo>> {
        let r = run_powershell(
            "Get-CimInstance Win32_Service | ForEach-Object { [pscustomobject]@{ n=$_.Name; d=$_.DisplayName; m=$_.StartMode; s=$_.State; dl=[bool]$_.DelayedAutoStart } } | ConvertTo-Json -Compress",
            &[],
            T_PS,
        );
        if r.code != 0 {
            return Err(ExecError::with_detail("Could not list services", r.stderr));
        }
        #[derive(serde::Deserialize)]
        struct Row {
            n: String,
            d: Option<String>,
            m: Option<String>,
            s: Option<String>,
            dl: Option<bool>,
        }
        let v: serde_json::Value =
            serde_json::from_str(r.stdout.trim()).unwrap_or(serde_json::Value::Array(vec![]));
        let rows: Vec<Row> = match v {
            serde_json::Value::Array(_) => serde_json::from_value(v).unwrap_or_default(),
            other => serde_json::from_value::<Row>(other)
                .map(|r| vec![r])
                .unwrap_or_default(),
        };
        Ok(rows
            .into_iter()
            .map(|x| {
                let dl = x.dl.unwrap_or(false);
                let start = match x.m.as_deref() {
                    Some("Auto") if dl => ServiceStartType::AutomaticDelayed,
                    Some("Auto") => ServiceStartType::Automatic,
                    Some("Manual") => ServiceStartType::Manual,
                    Some("Disabled") => ServiceStartType::Disabled,
                    Some("Boot") => ServiceStartType::Boot,
                    _ => ServiceStartType::System,
                };
                let status = match x.s.as_deref() {
                    Some("Running") => ServiceStatus::Running,
                    Some("Stopped") => ServiceStatus::Stopped,
                    Some("Paused") => ServiceStatus::Paused,
                    Some("Start Pending") => ServiceStatus::StartPending,
                    Some("Stop Pending") => ServiceStatus::StopPending,
                    _ => ServiceStatus::Unknown,
                };
                ServiceInfo {
                    display_name: x.d.unwrap_or_else(|| x.n.clone()),
                    name: x.n,
                    start_type: start,
                    status,
                }
            })
            .collect())
    }

    // ─── BCD ───
    fn bcd_read(&self) -> ExecResult<BTreeMap<String, String>> {
        let mut cache = self.bcd_cache.lock().unwrap();
        if let Some((at, v)) = cache.as_ref() {
            if at.elapsed() < Duration::from_millis(1500) {
                return Ok(v.clone());
            }
        }
        let r = run("bcdedit.exe", &["/enum", "{current}"], T_SHORT);
        if r.code != 0 {
            return Err(tool_err("bcdedit requires administrator rights".into(), &r));
        }
        let v = parse_bcd_enum(&r.stdout);
        *cache = Some((Instant::now(), v.clone()));
        Ok(v)
    }
    fn bcd_set(&self, element: &str, value: &str) -> ExecResult<()> {
        self.invalidate_bcd();
        let r = run(
            "bcdedit.exe",
            &["/set", "{current}", element, value],
            T_SHORT,
        );
        if r.code != 0 {
            return Err(tool_err(format!("bcdedit /set {element} failed"), &r));
        }
        Ok(())
    }
    fn bcd_delete(&self, element: &str) -> ExecResult<()> {
        self.invalidate_bcd();
        let r = run(
            "bcdedit.exe",
            &["/deletevalue", "{current}", element],
            T_SHORT,
        );
        if r.code != 0 {
            return Err(tool_err(
                format!("bcdedit /deletevalue {element} failed"),
                &r,
            ));
        }
        Ok(())
    }

    // ─── power ───
    fn power_read(&self, sub: &str, set: &str) -> ExecResult<Option<PowerSettingValue>> {
        let r = run(
            "powercfg.exe",
            &["/qh", "SCHEME_CURRENT", sub, set],
            T_SHORT,
        );
        if r.code != 0 {
            return Ok(None);
        }
        Ok(parse_power_query(&r.stdout))
    }
    fn power_write(&self, sub: &str, set: &str, v: PowerSettingValue) -> ExecResult<()> {
        for (flag, val) in [("/setacvalueindex", v.ac), ("/setdcvalueindex", v.dc)] {
            let r = run(
                "powercfg.exe",
                &[flag, "SCHEME_CURRENT", sub, set, &val.to_string()],
                T_SHORT,
            );
            if r.code != 0 {
                return Err(tool_err(format!("powercfg {flag} {sub} {set} failed"), &r));
            }
        }
        run("powercfg.exe", &["/setactive", "SCHEME_CURRENT"], T_SHORT);
        Ok(())
    }
    fn power_unhide(&self, sub: &str, set: &str) -> ExecResult<()> {
        run(
            "powercfg.exe",
            &["-attributes", sub, set, "-ATTRIB_HIDE"],
            T_SHORT,
        );
        Ok(())
    }

    // ─── scheduled tasks ───
    fn task_get(&self, task: &str) -> ExecResult<TaskInfo> {
        // schtasks' XML is language-independent and ~50x faster than starting PowerShell.
        let r = run("schtasks.exe", &["/query", "/tn", task, "/xml"], T_SHORT);
        if r.code != 0 || !r.stdout.contains("<Task") {
            return Ok(TaskInfo {
                exists: false,
                enabled: false,
            });
        }
        Ok(TaskInfo {
            exists: true,
            enabled: task_xml_enabled(&r.stdout),
        })
    }
    fn task_set(&self, task: &str, enabled: bool) -> ExecResult<()> {
        let (path, name) = split_task(task);
        let verb = if enabled { "Enable" } else { "Disable" };
        let r = run_powershell(
            &format!(
                "{verb}-ScheduledTask -TaskPath {} -TaskName {} -ErrorAction Stop | Out-Null",
                ps_quote(&path),
                ps_quote(&name)
            ),
            &[],
            T_PS,
        );
        if r.code != 0 {
            return Err(ExecError::with_detail(
                format!("Could not {} task {task}", verb.to_lowercase()),
                r.stderr,
            ));
        }
        Ok(())
    }

    // ─── PowerShell ───
    fn ps(&self, script: &str, vars: &[(&str, &str)]) -> ExecResult<PsResult> {
        if vars.is_empty() {
            let mut c = self.ps_cache.lock().unwrap();
            if let Some((at, r)) = c.remove(script) {
                if at.elapsed() < PS_CACHE_TTL {
                    return Ok(r);
                }
            }
        }
        Ok(run_powershell(script, vars, T_PS))
    }

    fn prefetch_ps(&self, scripts: &[String]) {
        let mut unique: Vec<String> = Vec::new();
        for s in scripts {
            if !unique.contains(s) {
                unique.push(s.clone());
            }
        }
        if unique.len() < 2 {
            return; // nothing to gain over a normal call
        }
        let per = unique.len().div_ceil(PS_BATCH_PROCESSES);
        let results: Vec<(String, PsResult)> = std::thread::scope(|s| {
            let handles: Vec<_> = unique
                .chunks(per)
                .map(|chunk| {
                    s.spawn(move || {
                        Self::run_batch(chunk)
                            .map(|r| chunk.iter().cloned().zip(r).collect::<Vec<_>>())
                    })
                })
                .collect();
            // A failed batch simply leaves its scripts uncached: they run individually later.
            handles
                .into_iter()
                .filter_map(|h| h.join().ok().flatten())
                .flatten()
                .collect()
        });
        let now = Instant::now();
        let mut c = self.ps_cache.lock().unwrap();
        for (script, r) in results {
            c.insert(script, (now, r));
        }
    }

    // ─── AppX ───
    fn appx_installed(&self, pkg: &str) -> ExecResult<bool> {
        Ok(self.appx_names()?.iter().any(|n| wildcard_match(pkg, n)))
    }
    fn appx_remove(&self, pkg: &str) -> ExecResult<()> {
        *self.appx_cache.lock().unwrap() = None;
        let r = run_powershell(
            &format!(
                "Get-AppxPackage -Name {} | Remove-AppxPackage -ErrorAction Stop",
                ps_quote(pkg)
            ),
            &[],
            T_PS,
        );
        if r.code != 0 {
            return Err(ExecError::with_detail(
                format!("Could not remove {pkg}"),
                r.stderr,
            ));
        }
        Ok(())
    }

    // ─── NVIDIA driver settings (NVAPI DRS) ───
    fn nv_drs_get(&self, app: Option<&str>, setting_id: u32) -> ExecResult<Option<NvDrsValue>> {
        super::nvapi::get(app, setting_id)
    }
    fn nv_drs_set(&self, app: Option<&str>, setting_id: u32, value: u32) -> ExecResult<()> {
        super::nvapi::set(app, setting_id, value)
    }
    fn nv_drs_delete(&self, app: Option<&str>, setting_id: u32) -> ExecResult<()> {
        super::nvapi::delete(app, setting_id)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn wildcard_semantics() {
        assert!(wildcard_match("Microsoft.BingNews", "microsoft.bingnews"));
        assert!(wildcard_match("*Teams*", "MicrosoftTeams"));
        assert!(wildcard_match("Microsoft.Xbox?pp", "Microsoft.XboxApp"));
        assert!(!wildcard_match("Microsoft.Bing", "Microsoft.BingNews"));
        assert!(!wildcard_match("*Teams", "MSTeams.Preview"));
    }

    #[test]
    fn task_enabled_reads_settings_not_triggers() {
        let disabled = "<Task><Triggers><TimeTrigger><Enabled>true</Enabled></TimeTrigger></Triggers><Settings><Enabled>false</Enabled></Settings></Task>";
        let enabled = "<Task><Triggers><TimeTrigger><Enabled>false</Enabled></TimeTrigger></Triggers><Settings><StartWhenAvailable>true</StartWhenAvailable></Settings></Task>";
        assert!(!task_xml_enabled(disabled));
        assert!(
            task_xml_enabled(enabled),
            "a disabled trigger does not disable the task"
        );
    }

    #[test]
    fn registry_round_trip_encoding() {
        for v in [
            RegValue {
                reg_type: RegType::Dword,
                data: RegData::Number(4294967295),
            },
            RegValue {
                reg_type: RegType::Qword,
                data: RegData::Number(1 << 40),
            },
            RegValue {
                reg_type: RegType::Sz,
                data: RegData::Text("Hëllo".into()),
            },
            RegValue {
                reg_type: RegType::MultiSz,
                data: RegData::Multi(vec!["a".into(), "b c".into()]),
            },
            RegValue {
                reg_type: RegType::Binary,
                data: RegData::Text("00ff10".into()),
            },
        ] {
            let (t, b) = encode(&v).unwrap();
            assert_eq!(decode(&t, &b), Some(v));
        }
        assert!(encode(&RegValue {
            reg_type: RegType::Dword,
            data: RegData::Text("x".into())
        })
        .is_err());
    }
}
