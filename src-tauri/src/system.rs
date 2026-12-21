//! Machine facts read natively at startup (registry + Win32), no PowerShell.

use suprabbys_engine::compat::{ProfileCpu, ProfileOs, SystemProfile};
use suprabbys_engine::types::Vendor;
use winreg::enums::*;
use winreg::RegKey;

fn hklm() -> RegKey {
    RegKey::predef(HKEY_LOCAL_MACHINE)
}

/// True when the process has administrator rights. Opening an HKLM key for
/// writing only succeeds elevated; nothing is written.
pub fn is_admin() -> bool {
    hklm()
        .open_subkey_with_flags(
            r"SOFTWARE\Microsoft\Windows\CurrentVersion",
            KEY_SET_VALUE | KEY_WOW64_64KEY,
        )
        .is_ok()
}

/// Settings > Personalization > Colors > Transparency effects.
pub fn transparency_enabled() -> bool {
    RegKey::predef(HKEY_CURRENT_USER)
        .open_subkey(r"Software\Microsoft\Windows\CurrentVersion\Themes\Personalize")
        .and_then(|k| k.get_value::<u32, _>("EnableTransparency"))
        .map_or(true, |v| v != 0)
}

pub fn build_number() -> u32 {
    hklm()
        .open_subkey(r"SOFTWARE\Microsoft\Windows NT\CurrentVersion")
        .and_then(|k| k.get_value::<String, _>("CurrentBuildNumber"))
        .ok()
        .and_then(|s| s.trim().parse().ok())
        .unwrap_or(0)
}

fn cpu_vendor() -> ProfileCpu {
    let v = hklm()
        .open_subkey(r"HARDWARE\DESCRIPTION\System\CentralProcessor\0")
        .and_then(|k| k.get_value::<String, _>("VendorIdentifier"))
        .unwrap_or_default();
    match v.as_str() {
        "GenuineIntel" => ProfileCpu::Intel,
        "AuthenticAMD" => ProfileCpu::Amd,
        _ => ProfileCpu::Other,
    }
}

/// Vendors of installed display adapters (display device class in the registry).
fn gpu_vendors() -> Vec<Vendor> {
    let mut out = Vec::new();
    let Ok(class) = hklm().open_subkey(
        r"SYSTEM\CurrentControlSet\Control\Class\{4d36e968-e325-11ce-bfc1-08002be10318}",
    ) else {
        return out;
    };
    for name in class
        .enum_keys()
        .filter_map(Result::ok)
        .filter(|n| n.chars().all(|c| c.is_ascii_digit()))
    {
        let Ok(k) = class.open_subkey(&name) else {
            continue;
        };
        let text = format!(
            "{} {}",
            k.get_value::<String, _>("ProviderName").unwrap_or_default(),
            k.get_value::<String, _>("DriverDesc").unwrap_or_default()
        )
        .to_lowercase();
        let v = if text.contains("nvidia") {
            Some(Vendor::Nvidia)
        } else if text.contains("advanced micro devices")
            || text.contains("amd")
            || text.contains("radeon")
        {
            Some(Vendor::Amd)
        } else if text.contains("intel") {
            Some(Vendor::Intel)
        } else {
            None
        };
        if let Some(v) = v {
            if !out.contains(&v) {
                out.push(v);
            }
        }
    }
    out
}

/// `BatteryFlag` 128 = "no system battery"; 255 = unknown (treated as no battery).
pub fn has_battery() -> bool {
    use windows_sys::Win32::System::Power::{GetSystemPowerStatus, SYSTEM_POWER_STATUS};
    let mut s: SYSTEM_POWER_STATUS = unsafe { std::mem::zeroed() };
    // SAFETY: valid out-pointer to a zeroed struct of the expected type.
    let ok = unsafe { GetSystemPowerStatus(&mut s) } != 0;
    ok && s.BatteryFlag != 128 && s.BatteryFlag != 255
}

pub fn profile() -> SystemProfile {
    let build = build_number();
    SystemProfile {
        os: match build {
            0 => ProfileOs::Unknown,
            b if b >= 22000 => ProfileOs::Win11,
            _ => ProfileOs::Win10,
        },
        build,
        cpu_vendor: cpu_vendor(),
        gpu_vendors: gpu_vendors(),
        has_battery: has_battery(),
        system_disk_ssd: None, // not yet ported: unknown never blocks a tweak
        is_admin: is_admin(),
    }
}
