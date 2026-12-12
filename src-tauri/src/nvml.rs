//! NVIDIA Management Library (NVML) — read-only GPU telemetry.
//!
//! `nvml.dll` is installed with the NVIDIA display driver (System32 on DCH
//! drivers, NVSMI on older ones). It is loaded at run time; when it is absent
//! every query returns `None` and the UI marks the metric as unavailable.
//! Only documented, read-only NVML entry points are used: nothing here changes
//! clocks, voltages, power limits or fan speeds.

use std::ffi::{c_char, c_void};
use std::sync::OnceLock;

use serde::Serialize;
use windows_sys::Win32::System::LibraryLoader::{GetProcAddress, LoadLibraryW};

type Ret = i32;
type Device = *mut c_void;
const OK: Ret = 0;

#[repr(C)]
#[derive(Default)]
struct Utilization {
    gpu: u32,
    memory: u32,
}

#[repr(C)]
#[derive(Default)]
struct Memory {
    total: u64,
    free: u64,
    used: u64,
}

#[repr(C)]
#[derive(Default)]
struct Bar1Memory {
    total: u64,
    free: u64,
    used: u64,
}

// nvmlClockType_t
const CLOCK_GRAPHICS: u32 = 0;
const CLOCK_MEM: u32 = 2;
// nvmlTemperatureSensors_t
const TEMPERATURE_GPU: u32 = 0;

struct Lib {
    device_count: unsafe extern "C" fn(*mut u32) -> Ret,
    handle_by_index: unsafe extern "C" fn(u32, *mut Device) -> Ret,
    name: unsafe extern "C" fn(Device, *mut c_char, u32) -> Ret,
    driver_version: unsafe extern "C" fn(*mut c_char, u32) -> Ret,
    utilization: unsafe extern "C" fn(Device, *mut Utilization) -> Ret,
    temperature: unsafe extern "C" fn(Device, u32, *mut u32) -> Ret,
    clock: unsafe extern "C" fn(Device, u32, *mut u32) -> Ret,
    max_clock: unsafe extern "C" fn(Device, u32, *mut u32) -> Ret,
    memory: unsafe extern "C" fn(Device, *mut Memory) -> Ret,
    power: unsafe extern "C" fn(Device, *mut u32) -> Ret,
    power_limit: unsafe extern "C" fn(Device, *mut u32) -> Ret,
    fan: unsafe extern "C" fn(Device, *mut u32) -> Ret,
    pcie_gen: unsafe extern "C" fn(Device, *mut u32) -> Ret,
    pcie_width: unsafe extern "C" fn(Device, *mut u32) -> Ret,
    pcie_max_gen: unsafe extern "C" fn(Device, *mut u32) -> Ret,
    pcie_max_width: unsafe extern "C" fn(Device, *mut u32) -> Ret,
    bar1: unsafe extern "C" fn(Device, *mut Bar1Memory) -> Ret,
    pstate: unsafe extern "C" fn(Device, *mut i32) -> Ret,
}

unsafe impl Send for Lib {}
unsafe impl Sync for Lib {}

static LIB: OnceLock<Option<Lib>> = OnceLock::new();

fn wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(std::iter::once(0)).collect()
}

// Each symbol is cast to the exact fn-pointer type of the struct field it is assigned to.
#[allow(clippy::missing_transmute_annotations)]
fn load() -> Option<Lib> {
    unsafe {
        let mut module = LoadLibraryW(wide("nvml.dll").as_ptr());
        if module.is_null() {
            let pf = std::env::var("ProgramFiles").unwrap_or_else(|_| r"C:\Program Files".into());
            module =
                LoadLibraryW(wide(&format!(r"{pf}\NVIDIA Corporation\NVSMI\nvml.dll")).as_ptr());
        }
        if module.is_null() {
            return None;
        }
        macro_rules! sym {
            ($name:literal) => {
                std::mem::transmute(GetProcAddress(module, concat!($name, "\0").as_ptr())?)
            };
        }
        let init: unsafe extern "C" fn() -> Ret = sym!("nvmlInit_v2");
        if init() != OK {
            return None;
        }
        Some(Lib {
            device_count: sym!("nvmlDeviceGetCount_v2"),
            handle_by_index: sym!("nvmlDeviceGetHandleByIndex_v2"),
            name: sym!("nvmlDeviceGetName"),
            driver_version: sym!("nvmlSystemGetDriverVersion"),
            utilization: sym!("nvmlDeviceGetUtilizationRates"),
            temperature: sym!("nvmlDeviceGetTemperature"),
            clock: sym!("nvmlDeviceGetClockInfo"),
            max_clock: sym!("nvmlDeviceGetMaxClockInfo"),
            memory: sym!("nvmlDeviceGetMemoryInfo"),
            power: sym!("nvmlDeviceGetPowerUsage"),
            power_limit: sym!("nvmlDeviceGetEnforcedPowerLimit"),
            fan: sym!("nvmlDeviceGetFanSpeed"),
            pcie_gen: sym!("nvmlDeviceGetCurrPcieLinkGeneration"),
            pcie_width: sym!("nvmlDeviceGetCurrPcieLinkWidth"),
            pcie_max_gen: sym!("nvmlDeviceGetMaxPcieLinkGeneration"),
            pcie_max_width: sym!("nvmlDeviceGetMaxPcieLinkWidth"),
            bar1: sym!("nvmlDeviceGetBAR1MemoryInfo"),
            pstate: sym!("nvmlDeviceGetPerformanceState"),
        })
    }
}

fn lib() -> Option<&'static Lib> {
    LIB.get_or_init(load).as_ref()
}

fn cstr(buf: &[c_char]) -> String {
    let bytes: Vec<u8> = buf
        .iter()
        .take_while(|&&c| c != 0)
        .map(|&c| c as u8)
        .collect();
    String::from_utf8_lossy(&bytes).trim().to_string()
}

fn u32_of(f: unsafe extern "C" fn(Device, *mut u32) -> Ret, d: Device) -> Option<u32> {
    let mut v = 0u32;
    (unsafe { f(d, &mut v) } == OK).then_some(v)
}

/// Static facts about one NVIDIA GPU.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NvGpuInfo {
    pub index: u32,
    pub name: String,
    pub vram_total_mb: Option<u64>,
    pub max_core_clock_mhz: Option<u32>,
    pub max_mem_clock_mhz: Option<u32>,
    pub power_limit_w: Option<f64>,
    pub pcie_gen: Option<u32>,
    pub pcie_width: Option<u32>,
    pub pcie_max_gen: Option<u32>,
    pub pcie_max_width: Option<u32>,
    /// BAR1 aperture. Larger than 256 MiB means Resizable BAR is active.
    pub bar1_total_mb: Option<u64>,
}

/// One live sample.
#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NvSample {
    pub usage: Option<u32>,
    pub mem_usage: Option<u32>,
    pub temp_c: Option<u32>,
    pub core_clock_mhz: Option<u32>,
    pub mem_clock_mhz: Option<u32>,
    pub vram_used_mb: Option<u64>,
    pub vram_total_mb: Option<u64>,
    pub power_w: Option<f64>,
    pub fan_percent: Option<u32>,
    pub pstate: Option<i32>,
}

#[allow(dead_code)]
pub fn available() -> bool {
    lib().is_some()
}

pub fn driver_version() -> Option<String> {
    let l = lib()?;
    let mut buf = [0 as c_char; 96];
    (unsafe { (l.driver_version)(buf.as_mut_ptr(), buf.len() as u32) } == OK).then(|| cstr(&buf))
}

fn device(i: u32) -> Option<(&'static Lib, Device)> {
    let l = lib()?;
    let mut d: Device = std::ptr::null_mut();
    (unsafe { (l.handle_by_index)(i, &mut d) } == OK).then_some((l, d))
}

pub fn count() -> u32 {
    let Some(l) = lib() else { return 0 };
    let mut n = 0;
    if unsafe { (l.device_count)(&mut n) } == OK {
        n
    } else {
        0
    }
}

pub fn info(i: u32) -> Option<NvGpuInfo> {
    let (l, d) = device(i)?;
    let mut name = [0 as c_char; 96];
    unsafe { (l.name)(d, name.as_mut_ptr(), name.len() as u32) };
    let mut mem = Memory::default();
    let vram = (unsafe { (l.memory)(d, &mut mem) } == OK).then_some(mem.total / 1_048_576);
    let mut bar = Bar1Memory::default();
    let bar1 = (unsafe { (l.bar1)(d, &mut bar) } == OK).then_some(bar.total / 1_048_576);
    let max_clock = |t| {
        let mut v = 0;
        (unsafe { (l.max_clock)(d, t, &mut v) } == OK).then_some(v)
    };
    Some(NvGpuInfo {
        index: i,
        name: cstr(&name),
        vram_total_mb: vram,
        max_core_clock_mhz: max_clock(CLOCK_GRAPHICS),
        max_mem_clock_mhz: max_clock(CLOCK_MEM),
        power_limit_w: u32_of(l.power_limit, d).map(|mw| mw as f64 / 1000.0),
        pcie_gen: u32_of(l.pcie_gen, d),
        pcie_width: u32_of(l.pcie_width, d),
        pcie_max_gen: u32_of(l.pcie_max_gen, d),
        pcie_max_width: u32_of(l.pcie_max_width, d),
        bar1_total_mb: bar1,
    })
}

pub fn sample(i: u32) -> Option<NvSample> {
    let (l, d) = device(i)?;
    let mut util = Utilization::default();
    let util_ok = unsafe { (l.utilization)(d, &mut util) } == OK;
    let mut temp = 0;
    let temp_ok = unsafe { (l.temperature)(d, TEMPERATURE_GPU, &mut temp) } == OK;
    let clock = |t| {
        let mut v = 0;
        (unsafe { (l.clock)(d, t, &mut v) } == OK).then_some(v)
    };
    let mut mem = Memory::default();
    let mem_ok = unsafe { (l.memory)(d, &mut mem) } == OK;
    let mut ps = 0i32;
    let ps_ok = unsafe { (l.pstate)(d, &mut ps) } == OK;
    Some(NvSample {
        usage: util_ok.then_some(util.gpu),
        mem_usage: util_ok.then_some(util.memory),
        temp_c: temp_ok.then_some(temp),
        core_clock_mhz: clock(CLOCK_GRAPHICS),
        mem_clock_mhz: clock(CLOCK_MEM),
        vram_used_mb: mem_ok.then_some(mem.used / 1_048_576),
        vram_total_mb: mem_ok.then_some(mem.total / 1_048_576),
        power_w: u32_of(l.power, d).map(|mw| (mw as f64 / 100.0).round() / 10.0),
        // Not every board reports fan speed (passive / some laptops).
        fan_percent: u32_of(l.fan, d),
        pstate: ps_ok.then_some(ps),
    })
}

#[cfg(test)]
mod tests {
    #[test]
    fn probe_is_read_only_and_safe_without_nvidia() {
        let n = super::count();
        eprintln!(
            "nvml available={} devices={n} driver={:?}",
            super::available(),
            super::driver_version()
        );
        for i in 0..n {
            eprintln!("{:?}\n{:?}", super::info(i), super::sample(i));
        }
    }
}
