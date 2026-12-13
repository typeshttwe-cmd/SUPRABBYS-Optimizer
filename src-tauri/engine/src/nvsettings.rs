//! Catalogue of the NVIDIA driver (DRS) settings SUPRABBYS exposes.
//!
//! Every id, value and default comes from NVIDIA's public
//! `NvApiDriverSettings.h` (github.com/NVIDIA/nvapi, MIT; a copy is kept in
//! `vendor/nvapi`). Settings NVIDIA does not document there (for example the
//! "Ultra" low-latency mode or overclocking) are intentionally not exposed.

use serde::Serialize;

#[derive(Debug, Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NvValue {
    pub value: u32,
    pub label: &'static str,
}

#[derive(Debug, Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NvSetting {
    pub id: u32,
    /// NVIDIA Control Panel / NvApiDriverSettings.h name.
    pub name: &'static str,
    pub key: &'static str,
    pub default: u32,
    pub values: &'static [NvValue],
    /// Plain-language explanation shown in the UI.
    pub help: &'static str,
    /// Accepts any integer in `range` instead of only the listed values.
    pub range: Option<(u32, u32)>,
}

const fn v(value: u32, label: &'static str) -> NvValue {
    NvValue { value, label }
}

pub const PREFERRED_PSTATE: u32 = 0x1057_EB71;
pub const PRERENDERLIMIT: u32 = 0x007B_A09E;
pub const SHADER_CACHE: u32 = 0x0019_8FFF;
pub const TEXTURE_QUALITY: u32 = 0x00CE_2691;
pub const THREADED_OPTIMIZATION: u32 = 0x20C1_221E;
pub const VSYNC_MODE: u32 = 0x00A8_79CF;
pub const FRAME_RATE_LIMIT: u32 = 0x1083_5002;

pub const SETTINGS: &[NvSetting] = &[
    NvSetting {
        id: PREFERRED_PSTATE,
        name: "Power management mode",
        key: "powerManagement",
        default: 5,
        values: &[v(5, "Normal (optimal power)"), v(0, "Adaptive"), v(1, "Prefer maximum performance"), v(3, "Prefer consistent performance")],
        help: "How aggressively the GPU lowers its clocks when the load drops. Prefer maximum performance keeps clocks high while a 3D application runs, which avoids clock ramp-up stalls but raises power draw and heat.",
        range: None,
    },
    NvSetting {
        id: PRERENDERLIMIT,
        name: "Low Latency Mode (maximum pre-rendered frames)",
        key: "lowLatency",
        default: 0,
        values: &[v(0, "Off (application controlled)"), v(1, "On (1 queued frame)")],
        help: "Limits how many frames the CPU may queue ahead of the GPU. NVIDIA documents Low Latency Mode \"On\" as one pre-rendered frame. It mainly helps when the GPU is the bottleneck; in CPU-bound games it can lower frame rate. Ultra mode uses an undocumented setting and is not offered.",
        range: None,
    },
    NvSetting {
        id: SHADER_CACHE,
        name: "Shader Cache",
        key: "shaderCache",
        default: 1,
        values: &[v(1, "On"), v(0, "Off")],
        help: "Stores compiled shaders on disk so they are not recompiled on every launch. Keeping it on reduces compilation stutter.",
        range: None,
    },
    NvSetting {
        id: TEXTURE_QUALITY,
        name: "Texture filtering - Quality",
        key: "textureQuality",
        default: 0,
        values: &[v(0, "Quality"), v(0xFFFF_FFF6, "High quality"), v(10, "Performance"), v(20, "High performance")],
        help: "Trades texture filtering precision for speed. On modern GPUs the frame-rate difference is usually small; High performance can cause visible shimmering.",
        range: None,
    },
    NvSetting {
        id: THREADED_OPTIMIZATION,
        name: "Threaded optimization",
        key: "threadedOptimization",
        default: 0,
        values: &[v(0, "Auto"), v(1, "On"), v(2, "Off")],
        help: "Lets the OpenGL driver use a worker thread. Affects OpenGL games only; Auto is the right choice for most.",
        range: None,
    },
    NvSetting {
        id: VSYNC_MODE,
        name: "Vertical sync",
        key: "vsync",
        default: 0x6092_5292,
        values: &[v(0x6092_5292, "Use the 3D application setting"), v(0x0841_6747, "Force off"), v(0x4781_4940, "Force on")],
        help: "Forces V-Sync on or off regardless of the game. Off gives the lowest latency but allows tearing; with G-SYNC/FreeSync most players keep it application-controlled or on with a frame cap.",
        range: None,
    },
    NvSetting {
        id: FRAME_RATE_LIMIT,
        name: "Max Frame Rate",
        key: "maxFrameRate",
        default: 0,
        values: &[v(0, "Off")],
        help: "Driver-level frame-rate cap (frames per second, 0 = off). A cap a few FPS below the refresh rate keeps variable-refresh displays in range.",
        range: Some((0, 1023)),
    },
];

pub fn find(id: u32) -> Option<&'static NvSetting> {
    SETTINGS.iter().find(|s| s.id == id)
}

/// Human-readable label for a value of a known setting.
pub fn value_label(id: u32, value: u32) -> String {
    match find(id) {
        Some(s) => match s.values.iter().find(|x| x.value == value) {
            Some(x) => x.label.to_string(),
            None if s.id == FRAME_RATE_LIMIT => format!("{value} FPS"),
            None => format!("0x{value:08X}"),
        },
        None => format!("0x{value:08X}"),
    }
}

/// Whether `value` is allowed for the setting (listed value or within its range).
pub fn is_valid(id: u32, value: u32) -> bool {
    match find(id) {
        Some(s) => {
            s.values.iter().any(|x| x.value == value)
                || s.range.is_some_and(|(lo, hi)| (lo..=hi).contains(&value))
        }
        None => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn catalogue_is_consistent() {
        let mut ids = std::collections::HashSet::new();
        for s in SETTINGS {
            assert!(ids.insert(s.id), "duplicate id {}", s.name);
            assert!(
                is_valid(s.id, s.default),
                "{} default must be a valid value",
                s.name
            );
        }
        assert_eq!(value_label(VSYNC_MODE, 0x0841_6747), "Force off");
        assert_eq!(value_label(FRAME_RATE_LIMIT, 141), "141 FPS");
        assert!(is_valid(FRAME_RATE_LIMIT, 237));
        assert!(!is_valid(PREFERRED_PSTATE, 99));
        assert!(!is_valid(0xDEAD_BEEF, 0));
    }
}
