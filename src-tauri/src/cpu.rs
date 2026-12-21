//! CPU topology, process affinity and the built-in CPU benchmark. Documented
//! user-mode Win32 APIs only (the same calls Task Manager uses).

use std::collections::BTreeMap;
use std::hint::black_box;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use suprabbys_engine::affinity::{lps_of, mask_of, Core, Topology};
use suprabbys_engine::bench::{mean, round};
use windows_sys::Win32::Foundation::{CloseHandle, GetLastError, HANDLE, INVALID_HANDLE_VALUE};
use windows_sys::Win32::System::Diagnostics::ToolHelp::*;
use windows_sys::Win32::System::SystemInformation::{
    CpuSetInformation, GetSystemCpuSetInformation, SYSTEM_CPU_SET_INFORMATION,
};
use windows_sys::Win32::System::Threading::*;
use winreg::enums::*;
use winreg::RegKey;

// ─────────────────────────── topology ───────────────────────────

struct CpuSet {
    id: u32,
    lp: u32,
    group: u16,
    core: u8,
    llc: u8,
    efficiency: u8,
    scheduling: u8,
}

fn cpu_sets() -> Vec<CpuSet> {
    let mut len = 0u32;
    unsafe {
        GetSystemCpuSetInformation(std::ptr::null_mut(), 0, &mut len, GetCurrentProcess(), 0)
    };
    let mut buf = vec![0u64; (len as usize).div_ceil(8)];
    let ok = unsafe {
        GetSystemCpuSetInformation(
            buf.as_mut_ptr() as *mut _,
            len,
            &mut len,
            GetCurrentProcess(),
            0,
        )
    };
    let mut out = Vec::new();
    let mut off = 0usize;
    while ok != 0 && off < len as usize {
        // SAFETY: variable-size records, each starting with its own Size.
        let r = unsafe {
            &*((buf.as_ptr() as *const u8).add(off) as *const SYSTEM_CPU_SET_INFORMATION)
        };
        if r.Size == 0 {
            break;
        }
        if r.Type == CpuSetInformation {
            let c = unsafe { &r.Anonymous.CpuSet };
            out.push(CpuSet {
                id: c.Id,
                lp: c.LogicalProcessorIndex as u32,
                group: c.Group,
                core: c.CoreIndex,
                llc: c.LastLevelCacheIndex,
                efficiency: c.EfficiencyClass,
                scheduling: unsafe { c.Anonymous2.SchedulingClass },
            });
        }
        off += r.Size as usize;
    }
    out
}

pub fn topology() -> Topology {
    let sets = cpu_sets();
    let single = sets.iter().all(|s| s.group == 0);
    let mut cores: BTreeMap<(u16, u8), Core> = BTreeMap::new();
    for s in &sets {
        let c = cores.entry((s.group, s.core)).or_insert(Core {
            index: 0,
            lps: vec![],
            llc: s.llc as u32,
            efficiency_class: s.efficiency,
            scheduling_class: s.scheduling,
        });
        c.lps.push(s.group as u32 * 64 + s.lp);
        c.scheduling_class = c.scheduling_class.max(s.scheduling);
    }
    Topology::new(cores.into_values().collect(), single)
}

// ─────────────────────────── processes ───────────────────────────

pub struct Process {
    pub pid: u32,
    pub exe: String,
}

pub fn processes() -> Vec<Process> {
    let mut out = Vec::new();
    unsafe {
        let snap = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
        if snap == INVALID_HANDLE_VALUE {
            return out;
        }
        let mut e: PROCESSENTRY32W = std::mem::zeroed();
        e.dwSize = std::mem::size_of::<PROCESSENTRY32W>() as u32;
        let mut more = Process32FirstW(snap, &mut e) != 0;
        while more {
            let n = e
                .szExeFile
                .iter()
                .position(|c| *c == 0)
                .unwrap_or(e.szExeFile.len());
            out.push(Process {
                pid: e.th32ProcessID,
                exe: String::from_utf16_lossy(&e.szExeFile[..n]),
            });
            more = Process32NextW(snap, &mut e) != 0;
        }
        CloseHandle(snap);
    }
    out
}

pub fn pids_of(exe: &str) -> Vec<u32> {
    processes()
        .into_iter()
        .filter(|p| p.exe.eq_ignore_ascii_case(exe))
        .map(|p| p.pid)
        .collect()
}

/// An executable file name, never a path or pattern.
pub fn valid_exe(exe: &str) -> Result<String, String> {
    let e = exe.trim();
    let bad = |c: char| c.is_control() || r#"\/:*?"<>|"#.contains(c);
    if e.len() > 4 && e.len() <= 128 && e.to_lowercase().ends_with(".exe") && !e.contains(bad) {
        Ok(e.to_string())
    } else {
        Err("Enter the game's executable name, e.g. cs2.exe".into())
    }
}

struct Handle(HANDLE);
impl Drop for Handle {
    fn drop(&mut self) {
        unsafe { CloseHandle(self.0) };
    }
}

fn open(pid: u32, access: u32) -> Result<Handle, String> {
    let h = unsafe { OpenProcess(access, 0, pid) };
    if h.is_null() {
        return Err(denied(unsafe { GetLastError() }));
    }
    Ok(Handle(h))
}

fn denied(code: u32) -> String {
    match code {
        5 => "Windows denied access to this process. Its anti-cheat protects it; SUPRABBYS does not work around that.".into(),
        87 => "The process is no longer running.".into(),
        c => format!("Windows refused the change (error {c})."),
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Mode {
    /// Hard limit (`SetProcessAffinityMask`).
    Affinity,
    /// Preference the scheduler may override (`SetProcessDefaultCpuSets`).
    CpuSets,
}

/// What a process had before SUPRABBYS changed it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Original {
    mask: u64,
    sets: Vec<u32>,
}

pub fn read_affinity(pid: u32) -> Result<Original, String> {
    let h = open(pid, PROCESS_QUERY_LIMITED_INFORMATION)?;
    let (mut mask, mut system) = (0usize, 0usize);
    if unsafe { GetProcessAffinityMask(h.0, &mut mask, &mut system) } == 0 {
        return Err(denied(unsafe { GetLastError() }));
    }
    let mut n = 0u32;
    let mut sets = Vec::new();
    unsafe { GetProcessDefaultCpuSets(h.0, std::ptr::null_mut(), 0, &mut n) };
    if n > 0 {
        sets = vec![0u32; n as usize];
        if unsafe { GetProcessDefaultCpuSets(h.0, sets.as_mut_ptr(), n, &mut n) } == 0 {
            sets.clear();
        }
    }
    Ok(Original {
        mask: mask as u64,
        sets,
    })
}

fn write_mask(pid: u32, mask: u64) -> Result<(), String> {
    let h = open(
        pid,
        PROCESS_SET_INFORMATION | PROCESS_QUERY_LIMITED_INFORMATION,
    )?;
    if unsafe { SetProcessAffinityMask(h.0, mask as usize) } == 0 {
        return Err(denied(unsafe { GetLastError() }));
    }
    Ok(())
}

fn write_sets(pid: u32, ids: &[u32]) -> Result<(), String> {
    let h = open(pid, PROCESS_SET_LIMITED_INFORMATION)?;
    let p = if ids.is_empty() {
        std::ptr::null()
    } else {
        ids.as_ptr()
    };
    if unsafe { SetProcessDefaultCpuSets(h.0, p, ids.len() as u32) } == 0 {
        return Err(denied(unsafe { GetLastError() }));
    }
    Ok(())
}

/// Restrict a process and verify by reading the value back.
pub fn set_affinity(pid: u32, lps: &[u32], mode: Mode) -> Result<(), String> {
    match mode {
        Mode::Affinity => {
            let want = mask_of(lps);
            write_mask(pid, want)?;
            let now = read_affinity(pid)?.mask;
            if now != want {
                return Err(format!(
                    "The game changed its own affinity back (now {} threads).",
                    lps_of(now).len()
                ));
            }
        }
        Mode::CpuSets => {
            let mut ids: Vec<u32> = cpu_sets()
                .iter()
                .filter(|s| s.group == 0 && lps.contains(&s.lp))
                .map(|s| s.id)
                .collect();
            write_sets(pid, &ids)?;
            let mut now = read_affinity(pid)?.sets;
            ids.sort_unstable();
            now.sort_unstable();
            if now != ids {
                return Err("The CPU set preference could not be verified.".into());
            }
        }
    }
    Ok(())
}

pub fn restore_affinity(pid: u32, o: &Original) -> Result<(), String> {
    let now = read_affinity(pid)?;
    if now.mask != o.mask {
        write_mask(pid, o.mask)?;
    }
    if now.sets != o.sets {
        write_sets(pid, &o.sets)?;
    }
    Ok(())
}

// ─────────────────────────── GPU interrupt policy (read-only) ───────────────────────────

/// The interrupt affinity policy of each display adapter, as documented by
/// Microsoft ("Interrupt Affinity and Priority"). Shown for reference only.
pub fn gpu_interrupts() -> Vec<Value> {
    const DISPLAY: &str = "{4d36e968-e325-11ce-bfc1-08002be10318}";
    let mut out = Vec::new();
    let Ok(pci) =
        RegKey::predef(HKEY_LOCAL_MACHINE).open_subkey(r"SYSTEM\CurrentControlSet\Enum\PCI")
    else {
        return out;
    };
    for dev in pci.enum_keys().flatten() {
        let Ok(d) = pci.open_subkey(&dev) else {
            continue;
        };
        for inst in d.enum_keys().flatten() {
            let Ok(k) = d.open_subkey(&inst) else {
                continue;
            };
            let class: String = k.get_value("ClassGUID").unwrap_or_default();
            if !class.eq_ignore_ascii_case(DISPLAY) {
                continue;
            }
            let desc: String = k.get_value("DeviceDesc").unwrap_or_default();
            let im = r"Device Parameters\Interrupt Management";
            let policy: Option<u32> = k
                .open_subkey(format!(r"{im}\Affinity Policy"))
                .and_then(|p| p.get_value("DevicePolicy"))
                .ok();
            let msi: Option<u32> = k
                .open_subkey(format!(r"{im}\MessageSignaledInterruptProperties"))
                .and_then(|p| p.get_value("MSISupported"))
                .ok();
            let label = match policy {
                None | Some(0) => "Windows default",
                Some(1) => "All close processors",
                Some(2) => "One close processor",
                Some(3) => "All processors in the machine",
                Some(4) => "Specified processors",
                Some(5) => "Spread messages across all processors",
                Some(_) => "Unrecognized policy",
            };
            out.push(json!({
                "name": desc.rsplit(';').next().unwrap_or(""),
                "policy": policy, "policyLabel": label, "msi": msi.map(|m| m == 1),
            }));
        }
    }
    out
}

// ─────────────────────────── CPU benchmark ───────────────────────────

/// Fixed integer + floating-point mix that stays in the L1 cache.
fn kernel(seed: u64) -> u64 {
    let mut x = seed | 1;
    let mut f = 1.000_1f64;
    let mut table = [0u64; 256];
    for i in 0..20_000u64 {
        x ^= x << 13;
        x ^= x >> 7;
        x ^= x << 17;
        let slot = (x & 255) as usize;
        table[slot] = table[slot].wrapping_add(x.rotate_left((i & 31) as u32));
        f = (f * 1.000_000_7 + (x & 1023) as f64 * 1e-9).sqrt() + 0.000_3;
    }
    table.iter().fold(f.to_bits(), |a, b| a ^ b)
}

/// Kernel iterations per second on the current thread, optionally pinned.
fn rate(lp: Option<u32>, time: Duration) -> f64 {
    if let Some(lp) = lp.filter(|l| *l < 64) {
        unsafe { SetThreadAffinityMask(GetCurrentThread(), 1usize << lp) };
        std::thread::sleep(Duration::from_millis(1)); // migrate
    }
    let warm = Instant::now();
    while warm.elapsed() < Duration::from_millis(40) {
        black_box(kernel(black_box(3)));
    }
    let start = Instant::now();
    let mut n = 0u64;
    while start.elapsed() < time {
        black_box(kernel(black_box(n)));
        n += 1;
    }
    n as f64 / start.elapsed().as_secs_f64()
}

fn all_threads(t: &Topology, time: Duration) -> f64 {
    let hs: Vec<_> = t
        .all()
        .into_iter()
        .map(|lp| std::thread::spawn(move || rate(Some(lp), time)))
        .collect();
    hs.into_iter().map(|h| h.join().unwrap_or(0.0)).sum()
}

/// Measures every core on its own, then all threads together, three rounds
/// each. Scores are kernel iterations per second: comparable between runs on
/// this PC, not with other benchmarks. Takes about 12 s on a 6-core CPU.
pub fn benchmark(t: &Topology, slice: Duration) -> Value {
    const ROUNDS: usize = 3;
    let mut per_core: Vec<Vec<f64>> = vec![vec![]; t.cores.len()];
    let mut multi = Vec::new();
    for _ in 0..ROUNDS {
        for (i, c) in t.cores.iter().enumerate() {
            let lp = c.lps.first().copied();
            let r = std::thread::spawn(move || rate(lp, slice)).join();
            per_core[i].push(r.unwrap_or(0.0));
        }
        multi.push(all_threads(t, slice * 2));
    }
    let spread = |v: &[f64]| {
        let (lo, hi) = v
            .iter()
            .fold((f64::MAX, 0f64), |(l, h), x| (l.min(*x), h.max(*x)));
        round((hi - lo) / mean(v).max(1.0) * 100.0, 1)
    };
    let cores: Vec<Value> = t
        .cores
        .iter()
        .zip(&per_core)
        .map(|(c, v)| json!({ "core": c.index, "score": mean(v).round(), "spreadPct": spread(v) }))
        .collect();
    let single = per_core.iter().map(|v| mean(v)).fold(0.0, f64::max);
    let m = mean(&multi);
    json!({
        "at": suprabbys_engine::types::now_iso(),
        "single": single.round(),
        "multi": m.round(),
        "scaling": round(m / single.max(1.0), 2),
        "multiSpreadPct": spread(&multi),
        "cores": cores,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn topology_matches_the_machine() {
        let t = topology();
        assert_eq!(
            t.threads as usize,
            std::thread::available_parallelism().unwrap().get()
        );
        assert_eq!(t.cores.len() as u32, crate::hardware::cpu_topology().cores);
    }

    #[test]
    fn exe_names() {
        assert_eq!(valid_exe(" cs2.exe ").unwrap(), "cs2.exe");
        for bad in ["cs2", ".exe", r"C:\x\cs2.exe", "a|b.exe", ""] {
            assert!(valid_exe(bad).is_err(), "{bad}");
        }
    }

    /// Restrict a child process we own, verify, and restore it exactly.
    #[test]
    fn affinity_round_trip_on_own_child() {
        use std::os::windows::process::CommandExt;
        let mut child = std::process::Command::new("ping.exe")
            .args(["-n", "30", "127.0.0.1"])
            .stdout(std::process::Stdio::null())
            .creation_flags(0x0800_0000)
            .spawn()
            .unwrap();
        let pid = child.id();
        let before = read_affinity(pid).unwrap();
        let lps = [0u32, 1];
        let hard = set_affinity(pid, &lps, Mode::Affinity).map(|_| read_affinity(pid).unwrap());
        let restored = restore_affinity(pid, &before).map(|_| read_affinity(pid).unwrap());
        let soft = set_affinity(pid, &lps, Mode::CpuSets).map(|_| read_affinity(pid).unwrap());
        let restored2 = restore_affinity(pid, &before).map(|_| read_affinity(pid).unwrap());
        child.kill().unwrap();
        child.wait().unwrap();
        assert_eq!(hard.unwrap().mask, 0b11);
        assert_eq!(restored.unwrap(), before);
        assert_eq!(soft.unwrap().sets.len(), 2);
        assert_eq!(restored2.unwrap(), before);
        assert!(set_affinity(pid, &lps, Mode::Affinity).is_err(), "exited");
    }

    #[test]
    fn benchmark_measures_every_core() {
        let t = topology();
        let b = benchmark(&t, Duration::from_millis(15));
        assert_eq!(b["cores"].as_array().unwrap().len(), t.cores.len());
        assert!(b["single"].as_f64().unwrap() > 0.0);
        assert!(b["scaling"].as_f64().unwrap() > 1.0, "{b}");
    }
}
