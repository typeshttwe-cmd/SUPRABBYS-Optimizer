//! Pure parsers for native tool output (language-independent where possible).

use std::collections::BTreeMap;
use std::sync::OnceLock;

use regex::Regex;

use crate::executor::{PowerSettingValue, ServiceStatus};
use crate::types::ServiceStartType;

fn re(cell: &'static OnceLock<Regex>, pat: &str) -> &'static Regex {
    cell.get_or_init(|| Regex::new(pat).expect("valid regex"))
}

/// Parse `sc qc <name>`: numeric start code + the `(DELAYED)` marker, not localized words.
pub fn parse_sc_qc(stdout: &str) -> Option<(ServiceStartType, String)> {
    static START: OnceLock<Regex> = OnceLock::new();
    static NAME: OnceLock<Regex> = OnceLock::new();
    let m = re(&START, r"START_TYPE\s*:\s*(\d)\s+\S+(\s+\(DELAYED\))?").captures(stdout)?;
    let mut st = match &m[1] {
        "0" => ServiceStartType::Boot,
        "1" => ServiceStartType::System,
        "2" => ServiceStartType::Automatic,
        "4" => ServiceStartType::Disabled,
        _ => ServiceStartType::Manual,
    };
    if st == ServiceStartType::Automatic && m.get(2).is_some() {
        st = ServiceStartType::AutomaticDelayed;
    }
    let display = re(&NAME, r"DISPLAY_NAME\s*:\s*(.+)")
        .captures(stdout)
        .map(|c| c[1].trim().to_string())
        .unwrap_or_default();
    Some((st, display))
}

pub fn parse_sc_query_state(stdout: &str) -> ServiceStatus {
    static STATE: OnceLock<Regex> = OnceLock::new();
    match re(&STATE, r"STATE\s*:\s*(\d)")
        .captures(stdout)
        .map(|c| c[1].to_string())
        .as_deref()
    {
        Some("1") => ServiceStatus::Stopped,
        Some("2") => ServiceStatus::StartPending,
        Some("3") => ServiceStatus::StopPending,
        Some("4") => ServiceStatus::Running,
        Some("7") => ServiceStatus::Paused,
        _ => ServiceStatus::Unknown,
    }
}

/// Parse `bcdedit /enum {current}`: lines of `element<2+ spaces>value`. Keys lowercased.
pub fn parse_bcd_enum(stdout: &str) -> BTreeMap<String, String> {
    static LINE: OnceLock<Regex> = OnceLock::new();
    let line_re = re(&LINE, r"^(\S+)\s{2,}(.*)$");
    let mut out = BTreeMap::new();
    for line in stdout.lines() {
        let t = line.trim();
        if t.is_empty() || t.chars().all(|c| c == '-') {
            continue;
        }
        if let Some(c) = line_re.captures(line) {
            out.insert(c[1].to_lowercase(), c[2].trim().to_string());
        }
    }
    out
}

/// Parse `powercfg /qh SCHEME_CURRENT <sub> <setting>`: the last two hex values
/// ending their lines are the AC and DC indices.
pub fn parse_power_query(stdout: &str) -> Option<PowerSettingValue> {
    static HEX: OnceLock<Regex> = OnceLock::new();
    let hex_re = re(&HEX, r":\s*(0x[0-9a-fA-F]+)\s*$");
    let hex: Vec<u32> = stdout
        .lines()
        .filter_map(|l| hex_re.captures(l))
        .filter_map(|c| u32::from_str_radix(&c[1][2..], 16).ok())
        .collect();
    if hex.len() < 2 {
        return None;
    }
    Some(PowerSettingValue {
        ac: hex[hex.len() - 2],
        dc: hex[hex.len() - 1],
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fixture(name: &str) -> String {
        let p = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../tests/fixtures")
            .join(name);
        std::fs::read_to_string(&p).unwrap_or_default()
    }

    #[test]
    fn sc_qc_delayed_and_codes() {
        let out = "SERVICE_NAME: DiagTrack\n        TYPE               : 10  WIN32_OWN_PROCESS\n        START_TYPE         : 2   AUTO_START  (DELAYED)\n        DISPLAY_NAME       : Connected User Experiences and Telemetry\n";
        let (st, name) = parse_sc_qc(out).unwrap();
        assert_eq!(st, ServiceStartType::AutomaticDelayed);
        assert_eq!(name, "Connected User Experiences and Telemetry");
        assert_eq!(
            parse_sc_qc("        START_TYPE         : 4   DISABLED")
                .unwrap()
                .0,
            ServiceStartType::Disabled
        );
        assert!(parse_sc_qc("[SC] OpenService FAILED 1060").is_none());
    }

    #[test]
    fn sc_state() {
        assert_eq!(
            parse_sc_query_state("        STATE              : 4  RUNNING"),
            ServiceStatus::Running
        );
        assert_eq!(
            parse_sc_query_state("        STATE              : 1  STOPPED"),
            ServiceStatus::Stopped
        );
        assert_eq!(parse_sc_query_state("garbage"), ServiceStatus::Unknown);
    }

    #[test]
    fn bcd_enum() {
        let out = "Windows Boot Loader\n-------------------\nidentifier              {current}\nnx                      OptIn\ndisabledynamictick      Yes\n";
        let m = parse_bcd_enum(out);
        assert_eq!(m.get("nx").map(String::as_str), Some("OptIn"));
        assert_eq!(m.get("disabledynamictick").map(String::as_str), Some("Yes"));
        assert!(!m.contains_key("windows"));
    }

    #[test]
    fn power_query() {
        let out = "Power Scheme GUID: 381b4222  (Balanced)\n  Subgroup GUID: 54533251\n    Power Setting GUID: 0cc5b647\n      Minimum Possible Setting: 0x00000000\n      Maximum Possible Setting: 0x00000064\n    Current AC Power Setting Index: 0x00000064\n    Current DC Power Setting Index: 0x00000005\n";
        assert_eq!(
            parse_power_query(out),
            Some(PowerSettingValue { ac: 100, dc: 5 })
        );
        assert_eq!(parse_power_query("nothing"), None);
    }

    #[test]
    fn captured_fixtures_parse_when_present() {
        // The TypeScript test suite keeps real captured output under tests/fixtures.
        let bcd = fixture("bcdedit-enum.txt");
        if !bcd.is_empty() {
            assert!(parse_bcd_enum(&bcd).contains_key("identifier"));
        }
    }
}
