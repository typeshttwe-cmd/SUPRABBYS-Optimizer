//! Live system monitor: Windows performance counters (PDH) for CPU, disk,
//! network and per-vendor GPU engines, GlobalMemoryStatusEx for RAM, and NVML
//! for NVIDIA GPUs (temperature, clocks, power, fan). One sample per second
//! while at least one view subscribes; nothing runs otherwise.

use std::collections::VecDeque;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde_json::{json, Value};
use windows_sys::Win32::System::Performance::*;
use windows_sys::Win32::System::SystemInformation::{GlobalMemoryStatusEx, MEMORYSTATUSEX};

use crate::nvml;

const HISTORY: usize = 300;
/// PDH_FMT_NOCAP100 (pdh.h): do not clamp percentages at 100.
const PDH_FMT_NOCAP100: PDH_FMT = 0x8000;

fn wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(std::iter::once(0)).collect()
}

/// A PDH query with named counters. Wildcard counters are summed.
pub struct Pdh {
    query: PDH_HQUERY,
    counters: Vec<(&'static str, PDH_HCOUNTER, bool)>,
}

unsafe impl Send for Pdh {}

impl Pdh {
    pub fn new(paths: &[(&'static str, &str)]) -> Option<Self> {
        let mut query: PDH_HQUERY = std::ptr::null_mut();
        if unsafe { PdhOpenQueryW(std::ptr::null(), 0, &mut query) } != 0 {
            return None;
        }
        let mut counters = Vec::new();
        for (name, path) in paths {
            let mut c: PDH_HCOUNTER = std::ptr::null_mut();
            // English names work on every display language.
            if unsafe { PdhAddEnglishCounterW(query, wide(path).as_ptr(), 0, &mut c) } == 0 {
                counters.push((*name, c, path.contains('*')));
            }
        }
        let s = Pdh { query, counters };
        s.collect();
        Some(s)
    }

    pub fn collect(&self) -> bool {
        unsafe { PdhCollectQueryData(self.query) == 0 }
    }

    /// Value of one counter; the sum over its instances for a wildcard.
    pub fn get(&self, name: &str) -> Option<f64> {
        let (_, c, wildcard) = self.counters.iter().find(|(n, _, _)| *n == name)?;
        if *wildcard {
            return Some(self.instances(name)?.iter().map(|(_, v)| v).sum());
        }
        unsafe {
            let mut v: PDH_FMT_COUNTERVALUE = std::mem::zeroed();
            if PdhGetFormattedCounterValue(
                *c,
                PDH_FMT_DOUBLE | PDH_FMT_NOCAP100,
                std::ptr::null_mut(),
                &mut v,
            ) != 0
                || v.CStatus != 0
            {
                return None;
            }
            Some(v.Anonymous.doubleValue)
        }
    }

    /// (instance name, value) of every instance of a wildcard counter.
    pub fn instances(&self, name: &str) -> Option<Vec<(String, f64)>> {
        let (_, c, _) = self.counters.iter().find(|(n, _, w)| *n == name && *w)?;
        unsafe {
            let (mut size, mut count) = (0u32, 0u32);
            let st = PdhGetFormattedCounterArrayW(
                *c,
                PDH_FMT_DOUBLE | PDH_FMT_NOCAP100,
                &mut size,
                &mut count,
                std::ptr::null_mut(),
            );
            if st != PDH_MORE_DATA || size == 0 {
                return if count == 0 && st == 0 {
                    Some(vec![])
                } else {
                    None
                };
            }
            let mut buf = vec![0u8; size as usize];
            let items = buf.as_mut_ptr() as *mut PDH_FMT_COUNTERVALUE_ITEM_W;
            if PdhGetFormattedCounterArrayW(
                *c,
                PDH_FMT_DOUBLE | PDH_FMT_NOCAP100,
                &mut size,
                &mut count,
                items,
            ) != 0
            {
                return None;
            }
            let slice = std::slice::from_raw_parts(items, count as usize);
            Some(
                slice
                    .iter()
                    .filter(|i| i.FmtValue.CStatus == 0)
                    .map(|i| (from_wide(i.szName), i.FmtValue.Anonymous.doubleValue))
                    .collect(),
            )
        }
    }
}

/// # Safety
/// `p` must point to a NUL-terminated UTF-16 string.
unsafe fn from_wide(p: *const u16) -> String {
    let mut n = 0;
    while *p.add(n) != 0 {
        n += 1;
    }
    String::from_utf16_lossy(std::slice::from_raw_parts(p, n))
}

/// Per-core load and clock from the per-processor counters ("0,3" = group 0,
/// processor 3; totals are skipped), ordered by logical processor.
fn per_core(usage: &[(String, f64)], perf: &[(String, f64)], base: Option<f64>) -> Vec<Value> {
    let key = |n: &str| -> Option<(u32, u32)> {
        let (g, p) = n.split_once(',')?;
        Some((g.parse().ok()?, p.parse().ok()?))
    };
    let mut rows: Vec<((u32, u32), Value)> = usage
        .iter()
        .filter_map(|(n, u)| {
            let perf = perf.iter().find(|(m, _)| m == n).map(|(_, v)| *v);
            let clock = perf.zip(base).map(|(p, b)| (b * p / 100.0).round());
            let v = json!({ "usage": round1(u.clamp(0.0, 100.0)), "clockMHz": clock });
            Some((key(n)?, v))
        })
        .collect();
    rows.sort_by_key(|r| r.0);
    rows.into_iter().map(|r| r.1).collect()
}

impl Drop for Pdh {
    fn drop(&mut self) {
        unsafe { PdhCloseQuery(self.query) };
    }
}

pub fn memory() -> Option<(u64, u64)> {
    let mut m: MEMORYSTATUSEX = unsafe { std::mem::zeroed() };
    m.dwLength = std::mem::size_of::<MEMORYSTATUSEX>() as u32;
    (unsafe { GlobalMemoryStatusEx(&mut m) } != 0)
        .then(|| (m.ullTotalPhys, m.ullTotalPhys - m.ullAvailPhys))
}

fn round1(v: f64) -> f64 {
    (v * 10.0).round() / 10.0
}

pub struct Monitor {
    subscribers: Mutex<u32>,
    running: Arc<AtomicBool>,
    history: Arc<Mutex<VecDeque<Value>>>,
    /// Base CPU clock (MHz) used to turn "% Processor Performance" into MHz.
    pub base_clock_mhz: Mutex<Option<f64>>,
    /// VRAM total for non-NVIDIA GPUs (from the adapter registry key).
    pub vram_total_mb: Mutex<Option<u64>>,
}

impl Monitor {
    pub fn new() -> Self {
        Monitor {
            subscribers: Mutex::new(0),
            running: Arc::new(AtomicBool::new(false)),
            history: Arc::new(Mutex::new(VecDeque::with_capacity(HISTORY))),
            base_clock_mhz: Mutex::new(None),
            vram_total_mb: Mutex::new(None),
        }
    }

    pub fn history(&self) -> Vec<Value> {
        self.history.lock().unwrap().iter().cloned().collect()
    }

    pub fn stop(&self) {
        let mut n = self.subscribers.lock().unwrap();
        *n = n.saturating_sub(1);
        if *n == 0 {
            self.running.store(false, Ordering::SeqCst);
        }
    }

    pub fn start(self: &Arc<Self>, emit: Arc<dyn Fn(Value) + Send + Sync>) {
        let mut n = self.subscribers.lock().unwrap();
        *n += 1;
        if self.running.swap(true, Ordering::SeqCst) {
            return;
        }
        let me = self.clone();
        std::thread::Builder::new()
            .name("monitor".into())
            .spawn(move || me.run(emit))
            .expect("monitor thread");
    }

    fn run(&self, emit: Arc<dyn Fn(Value) + Send + Sync>) {
        let pdh = Pdh::new(&[
            ("cpu", r"\Processor Information(_Total)\% Processor Utility"),
            (
                "cpuPerf",
                r"\Processor Information(_Total)\% Processor Performance",
            ),
            ("lpUsage", r"\Processor Information(*)\% Processor Utility"),
            (
                "lpPerf",
                r"\Processor Information(*)\% Processor Performance",
            ),
            ("diskIdle", r"\PhysicalDisk(_Total)\% Idle Time"),
            ("diskRead", r"\PhysicalDisk(_Total)\Disk Read Bytes/sec"),
            ("diskWrite", r"\PhysicalDisk(_Total)\Disk Write Bytes/sec"),
            ("netRx", r"\Network Interface(*)\Bytes Received/sec"),
            ("netTx", r"\Network Interface(*)\Bytes Sent/sec"),
            ("gpu3d", r"\GPU Engine(*engtype_3D)\Utilization Percentage"),
            ("gpuMem", r"\GPU Adapter Memory(*)\Dedicated Usage"),
        ]);
        let has_nvml = nvml::count() > 0;
        while self.running.load(Ordering::SeqCst) {
            std::thread::sleep(Duration::from_millis(1000));
            if !self.running.load(Ordering::SeqCst) {
                break;
            }
            let p = pdh.as_ref().filter(|p| p.collect());
            let g = |n: &str| p.and_then(|p| p.get(n));
            let base = *self.base_clock_mhz.lock().unwrap();
            let list = |n: &str| p.and_then(|p| p.instances(n)).unwrap_or_default();
            let cores = per_core(&list("lpUsage"), &list("lpPerf"), base);
            let ram = memory().map(|(t, u)| {
                let (t, u) = (t / 1_048_576, u / 1_048_576);
                json!({ "usedMB": u, "totalMB": t, "usage": round1(u as f64 * 100.0 / t.max(1) as f64) })
            });
            let nv = if has_nvml { nvml::sample(0) } else { None };
            let gpu = match &nv {
                Some(s) => json!({
                    "usage": s.usage, "tempC": s.temp_c, "clockMHz": s.core_clock_mhz,
                    "vramUsedMB": s.vram_used_mb, "vramTotalMB": s.vram_total_mb,
                    "memClockMHz": s.mem_clock_mhz, "powerW": s.power_w, "fanPercent": s.fan_percent,
                    "memUsage": s.mem_usage, "pstate": s.pstate, "source": "nvml",
                }),
                None => json!({
                    "usage": g("gpu3d").map(|v| round1(v.min(100.0))),
                    "tempC": null, "clockMHz": null,
                    "vramUsedMB": g("gpuMem").map(|b| (b / 1_048_576.0).round() as u64),
                    "vramTotalMB": *self.vram_total_mb.lock().unwrap(),
                    "source": if p.is_some() { "pdh" } else { "none" },
                }),
            };
            let at = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map(|d| d.as_millis() as u64)
                .unwrap_or(0);
            let sample = json!({
                "at": at,
                "cpu": {
                    "usage": g("cpu").map(|v| round1(v.min(100.0))),
                    "clockMHz": match (g("cpuPerf"), base) { (Some(perf), Some(b)) => Some((b * perf / 100.0).round()), _ => None },
                    "tempC": null,
                    "cores": cores,
                },
                "gpu": gpu,
                "ram": ram,
                "disk": {
                    "activePercent": g("diskIdle").map(|i| round1((100.0 - i).clamp(0.0, 100.0))),
                    "readBps": g("diskRead").map(f64::round),
                    "writeBps": g("diskWrite").map(f64::round),
                },
                "net": { "rxBps": g("netRx").map(f64::round), "txBps": g("netTx").map(f64::round) },
            });
            {
                let mut h = self.history.lock().unwrap();
                if h.len() == HISTORY {
                    h.pop_front();
                }
                h.push_back(sample.clone());
            }
            emit(sample);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn per_core_skips_totals_and_sorts() {
        let v = |n: &str, x: f64| (n.to_string(), x);
        let usage = [
            v("0,10", 5.0),
            v("0,_Total", 50.0),
            v("0,2", 120.0),
            v("_Total", 50.0),
        ];
        let perf = [v("0,2", 110.0)];
        let c = per_core(&usage, &perf, Some(4000.0));
        assert_eq!(c.len(), 2);
        assert_eq!(c[0], json!({ "usage": 100.0, "clockMHz": 4400.0 }));
        assert_eq!(c[1], json!({ "usage": 5.0, "clockMHz": null }));
    }

    #[test]
    fn pdh_counters_read() {
        let p = Pdh::new(&[
            ("cpu", r"\Processor Information(_Total)\% Processor Utility"),
            ("net", r"\Network Interface(*)\Bytes Received/sec"),
        ])
        .expect("pdh");
        std::thread::sleep(Duration::from_millis(300));
        assert!(p.collect());
        let cpu = p.get("cpu");
        eprintln!("cpu={cpu:?} net={:?} mem={:?}", p.get("net"), memory());
        assert!(cpu.is_some());
        assert!(memory().unwrap().0 > 0);
    }
}
