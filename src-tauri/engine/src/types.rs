//! Core type definitions (mirror of `src/engine/types.ts`; JSON-compatible).

use serde::{Deserialize, Serialize};

use crate::serde_util::double_option;

// ───────────────────────────── Tweak metadata ─────────────────────────────

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Category {
    Cpu,
    Gpu,
    Ram,
    Gaming,
    Latency,
    Network,
    Windows,
    Services,
    Debloat,
    Storage,
    Boot,
    Usb,
    Power,
    Advanced,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum Impact {
    #[serde(rename = "Very High")]
    VeryHigh,
    High,
    Medium,
    Low,
    Experimental,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
pub enum Risk {
    Low,
    Moderate,
    High,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum RestartRequirement {
    None,
    Recommended,
    Required,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum TweakTag {
    Recommended,
    Advanced,
    Experimental,
    #[serde(rename = "Hardware-specific")]
    HardwareSpecific,
    Gaming,
    Latency,
    Privacy,
    #[serde(rename = "Requires restart")]
    RequiresRestart,
    #[serde(rename = "Potentially conflicting")]
    PotentiallyConflicting,
    #[serde(rename = "Laptop caution")]
    LaptopCaution,
    Irreversible,
    /// Touches a security feature some anti-cheat platforms check (HVCI, VBS,
    /// hypervisor, CPU mitigations, TPM, Secure Boot). Never in built-in profiles.
    #[serde(rename = "Anti-cheat caution")]
    AntiCheatCaution,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Vendor {
    Nvidia,
    Amd,
    Intel,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum OsFamily {
    Win10,
    Win11,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum CpuVendor {
    Intel,
    Amd,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Compatibility {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub os: Option<Vec<OsFamily>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub min_build: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_build: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub gpu_vendor: Option<Vec<Vendor>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cpu_vendor: Option<Vec<CpuVendor>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub desktop_only: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub requires_ssd: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TweakDefinition {
    pub id: String,
    pub name: String,
    pub description: String,
    pub technical: String,
    pub category: Category,
    pub subcategory: String,
    pub impact: Impact,
    pub risk: Risk,
    pub restart: RestartRequirement,
    pub compatibility: Compatibility,
    pub tags: Vec<TweakTag>,
    pub actions: Vec<TweakAction>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub conflicts: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub warning: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub references: Option<Vec<String>>,
}

// ───────────────────────────── Actions ─────────────────────────────

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum RegType {
    #[serde(rename = "REG_DWORD")]
    Dword,
    #[serde(rename = "REG_QWORD")]
    Qword,
    #[serde(rename = "REG_SZ")]
    Sz,
    #[serde(rename = "REG_EXPAND_SZ")]
    ExpandSz,
    #[serde(rename = "REG_MULTI_SZ")]
    MultiSz,
    #[serde(rename = "REG_BINARY")]
    Binary,
}

impl RegType {
    pub fn as_str(self) -> &'static str {
        match self {
            RegType::Dword => "REG_DWORD",
            RegType::Qword => "REG_QWORD",
            RegType::Sz => "REG_SZ",
            RegType::ExpandSz => "REG_EXPAND_SZ",
            RegType::MultiSz => "REG_MULTI_SZ",
            RegType::Binary => "REG_BINARY",
        }
    }
    pub fn parse(s: &str) -> Option<Self> {
        Some(match s {
            "REG_DWORD" => RegType::Dword,
            "REG_QWORD" => RegType::Qword,
            "REG_SZ" => RegType::Sz,
            "REG_EXPAND_SZ" => RegType::ExpandSz,
            "REG_MULTI_SZ" => RegType::MultiSz,
            "REG_BINARY" => RegType::Binary,
            _ => return None,
        })
    }
}

/// DWORD/QWORD → number, SZ/EXPAND_SZ → string, MULTI_SZ → list, BINARY → lowercase hex string.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(untagged)]
pub enum RegData {
    Number(i64),
    Text(String),
    Multi(Vec<String>),
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RegistryAction {
    pub path: String,
    pub name: String,
    #[serde(rename = "type")]
    pub reg_type: RegType,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub value: Option<RegData>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub delete: Option<bool>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        with = "double_option"
    )]
    pub default_value: Option<Option<RegData>>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum ServiceStartType {
    Boot,
    System,
    Automatic,
    AutomaticDelayed,
    Manual,
    Disabled,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ServiceAction {
    pub name: String,
    pub start_type: ServiceStartType,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub stop: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub default_start_type: Option<ServiceStartType>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct BcdAction {
    pub element: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub value: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub delete: Option<bool>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        with = "double_option"
    )]
    pub default_value: Option<Option<String>>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PowerCfgAction {
    pub subgroup: String,
    pub setting: String,
    pub ac: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub dc: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub unhide: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub default_ac: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub default_dc: Option<u32>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ScheduledTaskAction {
    pub task: String,
    pub enabled: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PowerShellAction {
    pub label: String,
    pub detect: String,
    pub apply: String,
    pub revert: String,
    pub expected: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub unsupported_when: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AppxAction {
    pub package: String,
    pub reinstall_hint: String,
}

/// An NVIDIA driver (DRS) setting, written through NVAPI to the global
/// profile or to the per-application profile of `app` (an .exe name).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct NvidiaDrsAction {
    pub setting_id: u32,
    /// NVIDIA Control Panel name of the setting.
    pub setting: String,
    pub value: u32,
    pub value_label: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub app: Option<String>,
    /// Documented driver default (NvApiDriverSettings.h).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub default_value: Option<u32>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind")]
pub enum TweakAction {
    #[serde(rename = "registry")]
    Registry(RegistryAction),
    #[serde(rename = "service")]
    Service(ServiceAction),
    #[serde(rename = "bcd")]
    Bcd(BcdAction),
    #[serde(rename = "powercfg")]
    PowerCfg(PowerCfgAction),
    #[serde(rename = "scheduledTask")]
    ScheduledTask(ScheduledTaskAction),
    #[serde(rename = "powershell")]
    PowerShell(PowerShellAction),
    #[serde(rename = "appx")]
    Appx(AppxAction),
    #[serde(rename = "nvidiaDrs")]
    NvidiaDrs(NvidiaDrsAction),
}

impl TweakAction {
    pub fn kind(&self) -> &'static str {
        match self {
            TweakAction::Registry(_) => "registry",
            TweakAction::Service(_) => "service",
            TweakAction::Bcd(_) => "bcd",
            TweakAction::PowerCfg(_) => "powercfg",
            TweakAction::ScheduledTask(_) => "scheduledTask",
            TweakAction::PowerShell(_) => "powershell",
            TweakAction::Appx(_) => "appx",
            TweakAction::NvidiaDrs(_) => "nvidiaDrs",
        }
    }
}

// ───────────────────────────── Runtime state ─────────────────────────────

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum TweakStatus {
    Applied,
    #[serde(rename = "Not Applied")]
    NotApplied,
    Partial,
    Failed,
    Unsupported,
    Unknown,
}

/// Serialized snapshot of one action's previous state. `previous: null` = absent.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ActionSnapshot {
    pub index: usize,
    pub previous: serde_json::Value,
    pub captured: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ActionState {
    pub index: usize,
    pub description: String,
    pub current: String,
    pub target: String,
    pub matches: bool,
    pub supported: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TweakState {
    pub id: String,
    pub status: TweakStatus,
    pub actions: Vec<ActionState>,
    pub compatible: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub compatibility_reason: Option<String>,
    pub checked_at: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum SkipReason {
    AlreadyApplied,
    Unsupported,
    Incompatible,
    RequiresConfirmation,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ApplyResult {
    pub id: String,
    pub ok: bool,
    pub status: TweakStatus,
    pub simulated: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub skipped: Option<SkipReason>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rolled_back: Option<Vec<usize>>,
    pub verified: bool,
    pub log: Vec<LogEntry>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RevertResult {
    pub id: String,
    pub ok: bool,
    pub simulated: bool,
    pub used_defaults: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    pub log: Vec<LogEntry>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum LogLevel {
    Info,
    Warn,
    Error,
    Debug,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LogEntry {
    pub at: String,
    pub level: LogLevel,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tweak_id: Option<String>,
    pub message: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Outcome {
    Pending,
    Applied,
    Failed,
    Reverted,
    RevertFailed,
}

/// One record in the persistent history (write-ahead: saved before changes are made).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryRecord {
    pub record_id: String,
    pub tweak_id: String,
    pub tweak_name: String,
    pub applied_at: String,
    pub batch_id: String,
    pub simulated: bool,
    pub snapshots: Vec<ActionSnapshot>,
    pub outcome: Outcome,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reverted_at: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    /// Definition of an ad-hoc change made from a manager page, kept so it stays revertible.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub adhoc: Option<TweakDefinition>,
}

pub fn now_iso() -> String {
    chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true)
}
