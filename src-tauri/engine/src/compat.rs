//! Hardware/OS compatibility gate (mirror of `src/engine/compat.ts`).

use serde::{Deserialize, Serialize};

use crate::types::{Compatibility, CpuVendor, OsFamily, Vendor};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ProfileOs {
    Win10,
    Win11,
    Unknown,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ProfileCpu {
    Intel,
    Amd,
    Other,
}

/// Facts about the machine used for compatibility checks and recommendations.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SystemProfile {
    pub os: ProfileOs,
    pub build: u32,
    pub cpu_vendor: ProfileCpu,
    pub gpu_vendors: Vec<Vendor>,
    pub has_battery: bool,
    pub system_disk_ssd: Option<bool>,
    pub is_admin: bool,
}

impl Default for SystemProfile {
    fn default() -> Self {
        SystemProfile {
            os: ProfileOs::Unknown,
            build: 0,
            cpu_vendor: ProfileCpu::Other,
            gpu_vendors: vec![],
            has_battery: false,
            system_disk_ssd: None,
            is_admin: false,
        }
    }
}

#[derive(Debug, Clone, Default, PartialEq)]
pub struct CompatResult {
    pub compatible: bool,
    /// Hard incompatibility (tweak will not be applied).
    pub reason: Option<String>,
    /// Soft caution (applies, but the user is warned).
    pub caution: Option<String>,
}

fn os_name(o: OsFamily) -> &'static str {
    match o {
        OsFamily::Win10 => "Windows 10",
        OsFamily::Win11 => "Windows 11",
    }
}

pub fn vendor_name(v: Vendor) -> &'static str {
    match v {
        Vendor::Nvidia => "NVIDIA",
        Vendor::Amd => "AMD",
        Vendor::Intel => "Intel",
    }
}

fn cpu_name(v: CpuVendor) -> &'static str {
    match v {
        CpuVendor::Intel => "Intel",
        CpuVendor::Amd => "AMD",
    }
}

fn incompatible(reason: String) -> CompatResult {
    CompatResult {
        compatible: false,
        reason: Some(reason),
        caution: None,
    }
}

pub fn check_compatibility(c: &Compatibility, p: &SystemProfile) -> CompatResult {
    if let Some(os) = &c.os {
        let family = match p.os {
            ProfileOs::Win10 => Some(OsFamily::Win10),
            ProfileOs::Win11 => Some(OsFamily::Win11),
            ProfileOs::Unknown => None,
        };
        if let Some(f) = family {
            if !os.contains(&f) {
                let names: Vec<_> = os.iter().map(|o| os_name(*o)).collect();
                return incompatible(format!("Requires {}", names.join(" or ")));
            }
        }
    }
    if p.build > 0 {
        if let Some(min) = c.min_build.filter(|m| p.build < *m) {
            return incompatible(format!(
                "Requires Windows build {min} or newer (this is {})",
                p.build
            ));
        }
        if let Some(max) = c.max_build.filter(|m| p.build > *m) {
            return incompatible(format!("Not applicable after build {max}"));
        }
    }
    if let Some(gv) = &c.gpu_vendor {
        if !p.gpu_vendors.is_empty() && !gv.iter().any(|v| p.gpu_vendors.contains(v)) {
            let names: Vec<_> = gv.iter().map(|v| vendor_name(*v)).collect();
            return incompatible(format!("Requires a {} GPU", names.join("/")));
        }
    }
    if let Some(cv) = &c.cpu_vendor {
        let mine = match p.cpu_vendor {
            ProfileCpu::Intel => Some(CpuVendor::Intel),
            ProfileCpu::Amd => Some(CpuVendor::Amd),
            ProfileCpu::Other => None,
        };
        if let Some(m) = mine {
            if !cv.contains(&m) {
                let names: Vec<_> = cv.iter().map(|v| cpu_name(*v)).collect();
                return incompatible(format!("Requires an {} CPU", names.join("/")));
            }
        }
    }
    if c.requires_ssd == Some(true) && p.system_disk_ssd == Some(false) {
        return incompatible("Requires an SSD system drive".into());
    }
    if c.desktop_only == Some(true) && p.has_battery {
        return CompatResult {
            compatible: true,
            reason: None,
            caution: Some(
                "Designed for desktops — increases power draw and heat on battery devices".into(),
            ),
        };
    }
    CompatResult {
        compatible: true,
        reason: None,
        caution: None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn win11() -> SystemProfile {
        SystemProfile {
            os: ProfileOs::Win11,
            build: 26200,
            cpu_vendor: ProfileCpu::Amd,
            gpu_vendors: vec![Vendor::Nvidia],
            has_battery: false,
            system_disk_ssd: Some(true),
            is_admin: true,
        }
    }

    #[test]
    fn os_build_and_vendor_gates() {
        let p = win11();
        let c = Compatibility {
            os: Some(vec![OsFamily::Win10]),
            ..Default::default()
        };
        assert_eq!(
            check_compatibility(&c, &p).reason.as_deref(),
            Some("Requires Windows 10")
        );
        let c = Compatibility {
            min_build: Some(30000),
            ..Default::default()
        };
        assert!(!check_compatibility(&c, &p).compatible);
        let c = Compatibility {
            gpu_vendor: Some(vec![Vendor::Amd]),
            ..Default::default()
        };
        assert_eq!(
            check_compatibility(&c, &p).reason.as_deref(),
            Some("Requires a AMD GPU")
        );
        let c = Compatibility {
            cpu_vendor: Some(vec![CpuVendor::Intel]),
            ..Default::default()
        };
        assert!(!check_compatibility(&c, &p).compatible);
        let c = Compatibility {
            gpu_vendor: Some(vec![Vendor::Nvidia]),
            cpu_vendor: Some(vec![CpuVendor::Amd]),
            ..Default::default()
        };
        assert!(check_compatibility(&c, &p).compatible);
    }

    #[test]
    fn unknown_profile_does_not_block() {
        let c = Compatibility {
            os: Some(vec![OsFamily::Win10]),
            min_build: Some(30000),
            gpu_vendor: Some(vec![Vendor::Amd]),
            ..Default::default()
        };
        assert!(check_compatibility(&c, &SystemProfile::default()).compatible);
    }

    #[test]
    fn laptop_gets_caution_not_block() {
        let p = SystemProfile {
            has_battery: true,
            ..win11()
        };
        let r = check_compatibility(
            &Compatibility {
                desktop_only: Some(true),
                ..Default::default()
            },
            &p,
        );
        assert!(r.compatible);
        assert!(r.caution.is_some());
    }
}
