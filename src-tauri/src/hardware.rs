//! Hardware inventory (the `HardwareInfo` shape of src/engine/hardware.ts).
//!
//! Native sources: registry (CPU name, display adapters, BIOS/board, OS),
//! Win32 (logical processor topology, memory status, display modes), SMBIOS
//! (memory modules) and NVML (NVIDIA VRAM). Disks and network adapters come
//! from one read-only PowerShell query (Storage / NetAdapter modules), the
//! documented fallback for data that has no simple native API.

use std::time::Duration;

use serde_json::{json, Value};
use winreg::enums::*;
use winreg::RegKey;

use crate::system;

fn hklm() -> RegKey {
    RegKey::predef(HKEY_LOCAL_MACHINE)
}

fn reg_str(path: &str, name: &str) -> String {
    hklm()
        .open_subkey(path)
        .and_then(|k| k.get_value::<String, _>(name))
        .map(|s| s.trim().to_string())
        .unwrap_or_default()
}

fn reg_u32(path: &str, name: &str) -> Option<u32> {
    hklm()
        .open_subkey(path)
        .and_then(|k| k.get_value::<u32, _>(name))
        .ok()
}

pub const DISPLAY_CLASS: &str =
    r"SYSTEM\CurrentControlSet\Control\Class\{4d36e968-e325-11ce-bfc1-08002be10318}";

pub fn gpu_vendor(text: &str) -> &'static str {
    let s = text.to_lowercase();
    if s.contains("nvidia")
        || s.contains("geforce")
        || s.contains("quadro")
        || s.contains("rtx")
        || s.contains("gtx")
    {
        "nvidia"
    } else if s.contains("radeon")
        || s.contains("advanced micro devices")
        || s.split(|c: char| !c.is_alphanumeric())
            .any(|w| w == "amd" || w == "ati")
    {
        "amd"
    } else if s.contains("intel")
        || s.contains("iris")
        || s.contains("uhd graphics")
        || s.split_whitespace().any(|w| w == "arc")
    {
        "intel"
    } else {
        "other"
    }
}

/// NVIDIA Windows driver 32.0.15.6636 → 566.36 (last 5 digits of the last two groups).
pub fn nvidia_driver_version(win: &str) -> Option<String> {
    let parts: Vec<&str> = win.split('.').collect();
    if parts.len() != 4 {
        return None;
    }
    let joined = format!("{}{:0>4}", parts[2], parts[3]);
    let digits = &joined[joined.len().checked_sub(5)?..];
    if !digits.chars().all(|c| c.is_ascii_digit()) {
        return None;
    }
    Some(format!(
        "{}.{}",
        digits[..3].parse::<u32>().ok()?,
        &digits[3..]
    ))
}

fn is_virtual_adapter(name: &str) -> bool {
    let n = name.to_lowercase();
    [
        "basic display",
        "remote display",
        "parsec",
        "virtual display",
        "meta virtual",
        "idd",
    ]
    .iter()
    .any(|p| n.contains(p))
}

/// Registry key of each physical display adapter: (subkey, DriverDesc, ProviderName, DriverVersion, VRAM bytes, MatchingDeviceId).
pub fn display_adapters() -> Vec<(String, String, String, String, Option<u64>, String)> {
    let mut out = Vec::new();
    let Ok(class) = hklm().open_subkey(DISPLAY_CLASS) else {
        return out;
    };
    for sub in class
        .enum_keys()
        .filter_map(Result::ok)
        .filter(|n| n.len() == 4 && n.chars().all(|c| c.is_ascii_digit()))
    {
        let Ok(k) = class.open_subkey(&sub) else {
            continue;
        };
        let desc: String = k.get_value("DriverDesc").unwrap_or_default();
        if desc.is_empty() || is_virtual_adapter(&desc) {
            continue;
        }
        let vram = k
            .get_raw_value("HardwareInformation.qwMemorySize")
            .ok()
            .and_then(|v| match v.bytes.len() {
                8 => Some(u64::from_le_bytes(v.bytes[..8].try_into().ok()?)),
                4 => Some(u32::from_le_bytes(v.bytes[..4].try_into().ok()?) as u64),
                _ => None,
            })
            .or_else(|| {
                k.get_raw_value("HardwareInformation.MemorySize")
                    .ok()
                    .and_then(|v| {
                        (v.bytes.len() >= 4)
                            .then(|| u32::from_le_bytes(v.bytes[..4].try_into().unwrap()) as u64)
                    })
            });
        out.push((
            sub,
            desc,
            k.get_value("ProviderName").unwrap_or_default(),
            k.get_value("DriverVersion").unwrap_or_default(),
            vram,
            k.get_value("MatchingDeviceId").unwrap_or_default(),
        ));
    }
    out
}

/// Current mode of the first desktop-attached display per adapter name.
fn display_modes() -> Vec<(String, u32, u32, u32)> {
    use windows_sys::Win32::Graphics::Gdi::*;
    let mut out = Vec::new();
    for i in 0.. {
        let mut dd: DISPLAY_DEVICEW = unsafe { std::mem::zeroed() };
        dd.cb = std::mem::size_of::<DISPLAY_DEVICEW>() as u32;
        if unsafe { EnumDisplayDevicesW(std::ptr::null(), i, &mut dd, 0) } == 0 {
            break;
        }
        if dd.StateFlags & DISPLAY_DEVICE_ATTACHED_TO_DESKTOP == 0 {
            continue;
        }
        let mut dm: DEVMODEW = unsafe { std::mem::zeroed() };
        dm.dmSize = std::mem::size_of::<DEVMODEW>() as u16;
        if unsafe { EnumDisplaySettingsW(dd.DeviceName.as_ptr(), ENUM_CURRENT_SETTINGS, &mut dm) }
            == 0
        {
            continue;
        }
        let name = String::from_utf16_lossy(&dd.DeviceString)
            .trim_end_matches('\0')
            .trim()
            .to_string();
        out.push((name, dm.dmPelsWidth, dm.dmPelsHeight, dm.dmDisplayFrequency));
    }
    out
}

pub struct CpuTopology {
    pub cores: u32,
    pub threads: u32,
    pub l3_kb: Option<u32>,
    /// Some(true) when the CPU reports more than one efficiency class (P + E cores).
    pub hybrid: Option<bool>,
}

pub fn cpu_topology() -> CpuTopology {
    use windows_sys::Win32::System::SystemInformation::*;
    let mut len = 0u32;
    unsafe { GetLogicalProcessorInformationEx(RelationAll, std::ptr::null_mut(), &mut len) };
    let mut buf = vec![0u8; len as usize];
    let (mut cores, mut threads, mut l3, mut classes) =
        (0u32, 0u32, 0u32, std::collections::BTreeSet::new());
    if len > 0
        && unsafe {
            GetLogicalProcessorInformationEx(RelationAll, buf.as_mut_ptr() as *mut _, &mut len)
        } != 0
    {
        let mut off = 0usize;
        while off < len as usize {
            // SAFETY: the buffer holds variable-size records, each starting with Relationship + Size.
            let rec = unsafe {
                &*(buf.as_ptr().add(off) as *const SYSTEM_LOGICAL_PROCESSOR_INFORMATION_EX)
            };
            match rec.Relationship {
                r if r == RelationProcessorCore => {
                    cores += 1;
                    let p = unsafe { &rec.Anonymous.Processor };
                    classes.insert(p.EfficiencyClass);
                    for g in 0..p.GroupCount as usize {
                        let mask = unsafe { *p.GroupMask.as_ptr().add(g) }.Mask;
                        threads += mask.count_ones();
                    }
                }
                r if r == RelationCache => {
                    let c = unsafe { &rec.Anonymous.Cache };
                    if c.Level == 3 {
                        l3 += c.CacheSize / 1024;
                    }
                }
                _ => {}
            }
            off += rec.Size as usize;
        }
    }
    CpuTopology {
        cores,
        threads: if threads > 0 {
            threads
        } else {
            std::thread::available_parallelism()
                .map(|n| n.get() as u32)
                .unwrap_or(0)
        },
        l3_kb: (l3 > 0).then_some(l3),
        hybrid: (cores > 0).then_some(classes.len() > 1),
    }
}

/// SMBIOS type 17 (Memory Device) records.
fn memory_modules() -> Vec<Value> {
    use windows_sys::Win32::System::SystemInformation::GetSystemFirmwareTable;
    const RSMB: u32 = u32::from_be_bytes(*b"RSMB");
    let size = unsafe { GetSystemFirmwareTable(RSMB, 0, std::ptr::null_mut(), 0) };
    if size == 0 {
        return vec![];
    }
    let mut buf = vec![0u8; size as usize];
    if unsafe { GetSystemFirmwareTable(RSMB, 0, buf.as_mut_ptr() as *mut _, size) } != size {
        return vec![];
    }
    parse_smbios_memory(&buf)
}

/// Parses a RawSMBIOSData blob (8-byte header + structure table).
pub fn parse_smbios_memory(raw: &[u8]) -> Vec<Value> {
    let mut out = Vec::new();
    if raw.len() < 8 {
        return out;
    }
    let len = u32::from_le_bytes(raw[4..8].try_into().unwrap()) as usize;
    let table = &raw[8..(8 + len).min(raw.len())];
    let mut i = 0usize;
    while i + 4 <= table.len() {
        let typ = table[i];
        let flen = table[i + 1] as usize;
        if flen < 4 || i + flen > table.len() {
            break;
        }
        let f = &table[i..i + flen];
        // String section: NUL-terminated strings, terminated by a double NUL.
        let mut k = i + flen;
        while k + 1 < table.len() && !(table[k] == 0 && table[k + 1] == 0) {
            k += 1;
        }
        let strings: Vec<String> = table[i + flen..k.min(table.len())]
            .split(|&c| c == 0)
            .filter(|x| !x.is_empty())
            .map(|x| String::from_utf8_lossy(x).trim().to_string())
            .collect();
        let j = k + 2;
        let s = |idx: usize| -> String {
            let n = *f.get(idx).unwrap_or(&0) as usize;
            if n == 0 {
                String::new()
            } else {
                strings.get(n - 1).cloned().unwrap_or_default()
            }
        };
        let w = |off: usize| -> Option<u16> {
            f.get(off..off + 2)
                .map(|b| u16::from_le_bytes([b[0], b[1]]))
        };
        let d = |off: usize| -> Option<u32> {
            f.get(off..off + 4)
                .map(|b| u32::from_le_bytes([b[0], b[1], b[2], b[3]]))
        };
        if typ == 17 {
            let size_mb = match w(0x0C) {
                None | Some(0) | Some(0xFFFF) => 0u64,
                Some(0x7FFF) => d(0x1C).unwrap_or(0) as u64 & 0x7FFF_FFFF,
                Some(v) if v & 0x8000 != 0 => (v & 0x7FFF) as u64 / 1024,
                Some(v) => v as u64,
            };
            if size_mb > 0 {
                let speed = |off: usize, ext: usize| match w(off) {
                    Some(0) | None => None,
                    Some(0xFFFF) => d(ext).filter(|&v| v > 0),
                    Some(v) => Some(v as u32),
                };
                let locator = s(0x10);
                let slot = if locator.is_empty() { s(0x11) } else { locator };
                out.push(json!({
                    "capacityGB": (size_mb as f64 / 1024.0 * 10.0).round() / 10.0,
                    "speedMTs": speed(0x15, 0x54),
                    "configuredSpeedMTs": speed(0x20, 0x58),
                    "manufacturer": s(0x17),
                    "partNumber": s(0x1A),
                    "slot": slot,
                }));
            }
        }
        if typ == 127 {
            break;
        }
        i = j;
    }
    out
}

const DISK_NET_SCRIPT: &str = r#"
$ErrorActionPreference = 'SilentlyContinue'
$disks = @(Get-PhysicalDisk | Select-Object FriendlyName, MediaType, BusType, Size, DeviceId)
$sys = (Get-Partition -DriveLetter ($env:SystemDrive.TrimEnd(':')) | Select-Object -First 1).DiskNumber
$nets = @(Get-NetAdapter -Physical | Select-Object Name, InterfaceDescription, LinkSpeed, MacAddress, Status, NdisPhysicalMedium)
[pscustomobject]@{ disks = $disks; sysDisk = $sys; nets = $nets } | ConvertTo-Json -Depth 3 -Compress
"#;

fn as_array(v: &Value) -> Vec<Value> {
    match v {
        Value::Array(a) => a.clone(),
        Value::Null => vec![],
        other => vec![other.clone()],
    }
}

fn text(v: &Value) -> String {
    match v {
        Value::String(s) => s.trim().to_string(),
        Value::Null => String::new(),
        other => other.to_string(),
    }
}

fn disks_and_network() -> (Vec<Value>, Vec<Value>) {
    let r = suprabbys_engine::executors::windows::run_powershell(
        DISK_NET_SCRIPT,
        &[],
        Duration::from_secs(25),
    );
    let Ok(raw) = serde_json::from_str::<Value>(r.stdout.trim()) else {
        return (vec![], vec![]);
    };
    let sys = raw["sysDisk"].as_u64();
    let disks = as_array(&raw["disks"])
        .iter()
        .map(|d| {
            let media = match text(&d["MediaType"]).as_str() {
                "3" | "HDD" => "HDD",
                "4" | "SSD" => "SSD",
                _ => "Unspecified",
            };
            let bus = match text(&d["BusType"]).as_str() {
                "17" => "NVMe".to_string(),
                "11" => "SATA".into(),
                "7" => "USB".into(),
                "3" => "ATA".into(),
                "8" => "RAID".into(),
                "10" => "SAS".into(),
                "15" => "Virtual".into(),
                "16" => "File-backed virtual".into(),
                other => other.to_string(),
            };
            let media = if media == "Unspecified" && bus == "NVMe" {
                "SSD"
            } else {
                media
            };
            json!({
                "model": text(&d["FriendlyName"]),
                "mediaType": media,
                "busType": bus,
                "sizeGB": (d["Size"].as_f64().unwrap_or(0.0) / 1e9).round(),
                "isSystem": sys.is_some_and(|s| text(&d["DeviceId"]) == s.to_string()),
            })
        })
        .collect();
    let nets = as_array(&raw["nets"])
        .iter()
        .map(|n| {
            let desc = text(&n["InterfaceDescription"]);
            let name = text(&n["Name"]);
            let both = format!("{desc} {name}").to_lowercase();
            json!({
                "name": name, "description": desc, "linkSpeed": text(&n["LinkSpeed"]), "mac": text(&n["MacAddress"]),
                "status": text(&n["Status"]),
                "wireless": both.contains("wi-fi") || both.contains("wifi") || both.contains("wireless") || both.contains("802.11") || both.contains("wlan") || n["NdisPhysicalMedium"].as_u64() == Some(9),
            })
        })
        .collect();
    (disks, nets)
}

fn bios_date(s: &str) -> String {
    // Registry BIOSReleaseDate is MM/DD/YYYY.
    let p: Vec<&str> = s.split('/').collect();
    if p.len() == 3 && p[2].len() == 4 {
        format!("{}-{:0>2}-{:0>2}", p[2], p[0], p[1])
    } else {
        s.to_string()
    }
}

pub fn detect() -> Value {
    // The PowerShell part is the slow one (~1-2 s): run it while the native parts are read.
    let slow = std::thread::spawn(disks_and_network);

    const CPU: &str = r"HARDWARE\DESCRIPTION\System\CentralProcessor\0";
    let cpu_name = reg_str(CPU, "ProcessorNameString");
    let vendor_id = reg_str(CPU, "VendorIdentifier");
    let cpu_vendor = match vendor_id.as_str() {
        "GenuineIntel" => "intel",
        "AuthenticAMD" => "amd",
        _ => "other",
    };
    let topo = cpu_topology();
    let base_mhz = reg_u32(CPU, "~MHz");

    let modes = display_modes();
    let nv_info: Vec<_> = (0..crate::nvml::count())
        .filter_map(crate::nvml::info)
        .collect();
    let gpus: Vec<Value> = display_adapters()
        .into_iter()
        .map(|(_, desc, provider, ver, vram, _)| {
            let vendor = gpu_vendor(&format!("{desc} {provider}"));
            let mode = modes.iter().find(|m| m.0 == desc);
            // The registry value is capped at 4 GiB on some drivers; NVML reports the real size.
            let nv_vram = nv_info.iter().find(|n| n.name == desc || desc.contains(&n.name)).and_then(|n| n.vram_total_mb);
            json!({
                "name": desc,
                "vendor": vendor,
                "driverVersion": ver,
                "vendorDriverVersion": if vendor == "nvidia" { nvidia_driver_version(&ver) } else { None },
                "vramMB": nv_vram.or(vram.map(|b| b / 1_048_576)),
                "resolution": mode.map(|m| format!("{}×{}", m.1, m.2)),
                "refreshRate": mode.map(|m| m.3),
            })
        })
        .collect();

    let modules = memory_modules();
    let from_modules: f64 = modules
        .iter()
        .filter_map(|m| m["capacityGB"].as_f64())
        .sum();
    let total_gb = if from_modules > 0.0 {
        from_modules
    } else {
        crate::monitor::memory()
            .map(|(t, _)| (t as f64 / 1_073_741_824.0 * 10.0).round() / 10.0)
            .unwrap_or(0.0)
    };
    let channels = match modules.len() {
        0 => "Unknown".to_string(),
        1 => "Single channel (1 module)".into(),
        n if n % 2 == 0 => format!("Likely dual channel ({n} modules)"),
        n => format!("{n} modules (check channel population)"),
    };

    const BIOS: &str = r"HARDWARE\DESCRIPTION\System\BIOS";
    const CV: &str = r"SOFTWARE\Microsoft\Windows NT\CurrentVersion";
    let build: u32 = reg_str(CV, "CurrentBuildNumber").parse().unwrap_or(0);
    let mut caption = reg_str(CV, "ProductName");
    // ProductName still says "Windows 10" on Windows 11.
    if build >= 22000 {
        caption = caption.replace("Windows 10", "Windows 11");
    }
    let install = hklm()
        .open_subkey(CV)
        .and_then(|k| k.get_value::<u32, _>("InstallDate"))
        .ok();
    let install_date = install
        .and_then(|s| chrono_like_date(s as i64))
        .unwrap_or_default();
    let sys_manufacturer = reg_str(BIOS, "SystemManufacturer");
    let sys_model = reg_str(BIOS, "SystemProductName");
    let vm_text = format!("{sys_manufacturer} {sys_model}").to_lowercase();
    let virtual_machine = ["virtual", "vmware", "qemu", "kvm", "hyper-v", "virtualbox"]
        .iter()
        .any(|p| vm_text.contains(p));

    let (disks, network) = slow.join().unwrap_or_default();
    json!({
        "cpu": {
            "name": cpu_name, "vendor": cpu_vendor, "cores": topo.cores, "threads": topo.threads,
            "baseClockMHz": base_mhz, "l3KB": topo.l3_kb,
            "hybrid": if cpu_vendor == "intel" { topo.hybrid } else { Some(topo.hybrid.unwrap_or(false)) },
        },
        "gpus": gpus,
        "memory": { "totalGB": (total_gb * 10.0).round() / 10.0, "modules": modules, "channelsGuess": channels },
        "motherboard": {
            "manufacturer": reg_str(BIOS, "BaseBoardManufacturer"), "product": reg_str(BIOS, "BaseBoardProduct"),
            "biosVersion": reg_str(BIOS, "BIOSVersion"), "biosDate": bios_date(&reg_str(BIOS, "BIOSReleaseDate")),
        },
        "disks": disks,
        "network": network,
        "os": {
            "caption": caption, "edition": reg_str(CV, "EditionID"), "version": format!("10.0.{build}"), "build": build,
            "ubr": reg_u32(CV, "UBR"), "displayVersion": reg_str(CV, "DisplayVersion"),
            "architecture": if cfg!(target_pointer_width = "64") { "64-bit" } else { "32-bit" },
            "installDate": install_date,
        },
        "system": {
            "manufacturer": sys_manufacturer, "model": sys_model, "hasBattery": system::has_battery(), "isAdmin": system::is_admin(),
            "virtualMachine": virtual_machine,
        },
        "detectedAt": suprabbys_engine::types::now_iso(),
    })
}

/// Unix seconds → YYYY-MM-DD (UTC), without a date library.
fn chrono_like_date(secs: i64) -> Option<String> {
    let days = secs.div_euclid(86_400);
    // Civil-from-days (Howard Hinnant).
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + i64::from(m <= 2);
    Some(format!("{y:04}-{m:02}-{d:02}"))
}

/// Hardware-aware recommendations — factual observations, no performance promises (port of recommendationsFor).
pub fn recommendations(h: &Value) -> Vec<Value> {
    let mut out = Vec::new();
    let modules = h["memory"]["modules"]
        .as_array()
        .cloned()
        .unwrap_or_default();
    if modules.len() == 1 {
        out.push(json!({ "id": "ram-single-channel", "severity": "warning", "title": "Single memory module detected", "detail": "Running one DIMM limits the memory controller to one channel. Adding a matched second module typically has a larger effect on CPU-bound frame times than any software tweak." }));
    }
    if let Some(m) = modules.iter().find(|m| matches!((m["speedMTs"].as_u64(), m["configuredSpeedMTs"].as_u64()), (Some(s), Some(c)) if c < s)) {
        out.push(json!({ "id": "ram-xmp", "severity": "suggestion", "title": "Memory running below its rated speed", "detail": format!("Modules are rated {} MT/s but configured at {} MT/s. Enabling XMP/EXPO in BIOS applies the rated profile (a firmware setting — SUPRABBYS cannot change it).", m["speedMTs"], m["configuredSpeedMTs"]) }));
    }
    if h["system"]["hasBattery"] == true {
        out.push(json!({ "id": "laptop", "severity": "info", "title": "Laptop detected", "detail": "Tweaks that disable power saving are marked \"Laptop caution\": they raise heat and reduce battery life. Prefer applying them only on AC power." }));
    }
    let disks = h["disks"].as_array().cloned().unwrap_or_default();
    if disks
        .iter()
        .any(|d| d["isSystem"] == true && d["mediaType"] == "HDD")
    {
        out.push(json!({ "id": "hdd-system", "severity": "warning", "title": "Windows is on a hard disk", "detail": "An SSD will improve load times and stutter far more than any setting. Keep SysMain (Superfetch) enabled on HDD systems." }));
    }
    let gpus = h["gpus"].as_array().cloned().unwrap_or_default();
    if let Some(nv) = gpus.iter().find(|g| g["vendor"] == "nvidia") {
        let ver = nv["vendorDriverVersion"]
            .as_str()
            .or(nv["driverVersion"].as_str())
            .unwrap_or("");
        out.push(json!({ "id": "gpu-nvidia", "severity": "info", "title": format!("NVIDIA GPU: {}", text(&nv["name"])), "detail": format!("Driver {ver}. NVIDIA driver settings and telemetry are available on the GPU page.") }));
    }
    if let Some(amd) = gpus.iter().find(|g| g["vendor"] == "amd") {
        out.push(json!({ "id": "gpu-amd", "severity": "info", "title": format!("AMD GPU: {}", text(&amd["name"])), "detail": "AMD-specific tweaks (ULPS) are available on the GPU page. Radeon driver settings are managed in AMD Software." }));
    }
    if h["cpu"]["hybrid"] == true {
        out.push(json!({ "id": "cpu-hybrid", "severity": "info", "title": "Hybrid CPU (P-cores + E-cores)", "detail": "Thread Director relies on Windows 11 scheduling and Power Throttling hints. Keep Windows 11 up to date; disabling power throttling keeps background helpers off E-cores." }));
    }
    let nets = h["network"].as_array().cloned().unwrap_or_default();
    if nets
        .iter()
        .any(|n| n["wireless"] == true && n["status"] == "Up")
        && !nets
            .iter()
            .any(|n| n["wireless"] == false && n["status"] == "Up")
    {
        out.push(json!({ "id": "wifi", "severity": "suggestion", "title": "Connected over Wi-Fi", "detail": "Wireless links add jitter and retransmissions. A wired connection is the most effective latency improvement for online games." }));
    }
    if h["system"]["isAdmin"] == false {
        out.push(json!({ "id": "not-admin", "severity": "warning", "title": "Not running as administrator", "detail": "Most system tweaks (HKLM, services, BCD, power, NVIDIA driver settings) need elevation. Restart SUPRABBYS as administrator to apply them." }));
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn nvidia_version_conversion() {
        assert_eq!(
            nvidia_driver_version("32.0.15.6636").as_deref(),
            Some("566.36")
        );
        assert_eq!(
            nvidia_driver_version("32.0.16.2147").as_deref(),
            Some("621.47")
        );
        assert_eq!(nvidia_driver_version("bad"), None);
    }

    #[test]
    fn vendor_classification() {
        assert_eq!(gpu_vendor("NVIDIA GeForce RTX 5060"), "nvidia");
        assert_eq!(gpu_vendor("AMD Radeon RX 7800 XT"), "amd");
        assert_eq!(gpu_vendor("Intel(R) Arc(TM) A770 Graphics"), "intel");
        assert_eq!(gpu_vendor("Microsoft Basic Display Adapter"), "other");
    }

    #[test]
    fn dates() {
        assert_eq!(chrono_like_date(0).as_deref(), Some("1970-01-01"));
        assert_eq!(
            chrono_like_date(1_700_000_000).as_deref(),
            Some("2023-11-14")
        );
        assert_eq!(bios_date("03/07/2025"), "2025-03-07");
    }

    #[test]
    fn smbios_type17_parsing() {
        // One type-17 record (length 0x5C) with 16 GiB @ 5600, configured 4800, then end-of-table.
        let mut f = vec![0u8; 0x5C];
        f[0] = 17;
        f[1] = 0x5C;
        f[0x0C..0x0E].copy_from_slice(&16384u16.to_le_bytes());
        f[0x10] = 1; // device locator
        f[0x15..0x17].copy_from_slice(&5600u16.to_le_bytes());
        f[0x17] = 2; // manufacturer
        f[0x1A] = 3; // part number
        f[0x20..0x22].copy_from_slice(&4800u16.to_le_bytes());
        let mut table = f;
        table.extend_from_slice(b"DIMM_A1\0Kingston\0KF556C40-16\0\0");
        table.extend_from_slice(&[127, 4, 0, 0, 0, 0]);
        let mut raw = vec![0, 3, 4, 0];
        raw.extend_from_slice(&(table.len() as u32).to_le_bytes());
        raw.extend_from_slice(&table);
        let m = parse_smbios_memory(&raw);
        assert_eq!(m.len(), 1);
        assert_eq!(m[0]["capacityGB"], 16.0);
        assert_eq!(m[0]["speedMTs"], 5600);
        assert_eq!(m[0]["configuredSpeedMTs"], 4800);
        assert_eq!(m[0]["slot"], "DIMM_A1");
        assert_eq!(m[0]["manufacturer"], "Kingston");
        assert_eq!(m[0]["partNumber"], "KF556C40-16");
    }

    #[test]
    fn detect_real_machine_read_only() {
        let h = detect();
        eprintln!("{}", serde_json::to_string_pretty(&h).unwrap());
        assert!(!h["cpu"]["name"].as_str().unwrap().is_empty());
        assert!(h["cpu"]["threads"].as_u64().unwrap() > 0);
        assert!(h["os"]["build"].as_u64().unwrap() > 0);
    }
}
