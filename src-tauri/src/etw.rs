//! Frame capture through Event Tracing for Windows, the mechanism PresentMon and
//! CapFrameX use. Purely observational: nothing is injected into the game and no
//! game memory is read. Needs administrator rights (Windows restricts real-time
//! ETW sessions).
//!
//! Sources, by the event ids in the providers' registered manifests:
//!  - Microsoft-Windows-DXGI  42 (Present), 55 (PresentMultiplaneOverlay)
//!  - Microsoft-Windows-D3D9   1 (Present)
//!  - Microsoft-Windows-DxgKrnl 184 (Present), for OpenGL and Vulkan games that
//!    bypass DXGI.

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use windows_sys::core::GUID;
use windows_sys::Win32::Foundation::{CloseHandle, ERROR_SUCCESS, HANDLE, WAIT_TIMEOUT};
use windows_sys::Win32::System::Diagnostics::Etw::*;
use windows_sys::Win32::System::Performance::{QueryPerformanceCounter, QueryPerformanceFrequency};

use windows_sys::Win32::System::Threading::{
    OpenProcess, WaitForSingleObject, PROCESS_SYNCHRONIZE,
};

use crate::priority::Boost;

const SESSION: &str = "SUPRABBYS-FrameCapture";
const DXGI: GUID = GUID::from_u128(0xca11c036_0102_4a2d_a6ad_f03cfed5d3c9);
const D3D9: GUID = GUID::from_u128(0x783aca0a_790e_4d7f_8451_aa850511c6b9);
const DXGKRNL: GUID = GUID::from_u128(0x802ec45a_1e99_4b83_9920_87c98277ba9d);
const KRNL_KEYWORD_PRESENT: u64 = 0x800_0000;
/// DXGI_PRESENT_TEST: checks the swap chain without showing a frame.
const DXGI_PRESENT_TEST: u32 = 1;

#[derive(Clone, Copy, PartialEq, Eq, Hash, Debug)]
enum Api {
    Dxgi,
    D3d9,
    Kernel,
}

#[derive(Clone, Copy, Debug)]
struct Present {
    api: Api,
    pid: u32,
    /// Swap chain pointer, or the window handle for kernel events.
    chain: u64,
    qpc: i64,
}

struct Sink {
    pids: Vec<u32>,
    events: Mutex<Vec<Present>>,
}

pub struct FrameCapture {
    pub pid: u32,
    pub api: &'static str,
    pub frametimes: Vec<f64>,
}

fn wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(std::iter::once(0)).collect()
}

fn same(a: &GUID, b: &GUID) -> bool {
    (a.data1, a.data2, a.data3, a.data4) == (b.data1, b.data2, b.data3, b.data4)
}

unsafe extern "system" fn on_event(rec: *mut EVENT_RECORD) {
    let r = unsafe { &*rec };
    let sink = unsafe { &*(r.UserContext as *const Sink) };
    let h = &r.EventHeader;
    if !sink.pids.contains(&h.ProcessId) {
        return;
    }
    let len = r.UserDataLength as usize;
    let data = r.UserData as *const u8;
    let id = h.EventDescriptor.Id;
    let (api, chain) = if same(&h.ProviderId, &DXGI) && matches!(id, 42 | 55) && len >= 12 {
        let flags = unsafe { data.add(8).cast::<u32>().read_unaligned() };
        if flags & DXGI_PRESENT_TEST != 0 {
            return;
        }
        (Api::Dxgi, unsafe { data.cast::<u64>().read_unaligned() })
    } else if same(&h.ProviderId, &D3D9) && id == 1 && len >= 8 {
        (Api::D3d9, unsafe { data.cast::<u64>().read_unaligned() })
    } else if same(&h.ProviderId, &DXGKRNL) && id == 184 && len >= 12 {
        // hContext (u32), then hWindow.
        let window = unsafe { data.add(4).cast::<u64>().read_unaligned() };
        (Api::Kernel, window)
    } else {
        return;
    };
    if let Ok(mut e) = sink.events.lock() {
        e.push(Present {
            api,
            pid: h.ProcessId,
            chain,
            qpc: h.TimeStamp,
        });
    }
}

/// Handles to the recorded processes: checking them costs microseconds, unlike
/// a process list (a few milliseconds, too long to run ahead of a game).
struct Watch(Vec<HANDLE>);

impl Watch {
    fn new(pids: &[u32]) -> Option<Self> {
        let h: Vec<HANDLE> = pids
            .iter()
            .map(|p| unsafe { OpenProcess(PROCESS_SYNCHRONIZE, 0, *p) })
            .collect();
        let w = Watch(h.into_iter().filter(|h| !h.is_null()).collect());
        // Protected games may refuse; the caller's check is used then.
        (w.0.len() == pids.len()).then_some(w)
    }

    fn any_running(&self) -> bool {
        self.0
            .iter()
            .any(|h| unsafe { WaitForSingleObject(*h, 0) } == WAIT_TIMEOUT)
    }
}

impl Drop for Watch {
    fn drop(&mut self) {
        for h in &self.0 {
            unsafe { CloseHandle(*h) };
        }
    }
}

/// EVENT_TRACE_PROPERTIES followed by room for the session name.
fn properties() -> Vec<u64> {
    let head = std::mem::size_of::<EVENT_TRACE_PROPERTIES>();
    let size = head + (SESSION.len() + 1) * 2;
    let mut buf = vec![0u64; size.div_ceil(8)];
    let p = unsafe { &mut *(buf.as_mut_ptr() as *mut EVENT_TRACE_PROPERTIES) };
    p.Wnode.BufferSize = (buf.len() * 8) as u32;
    p.Wnode.Flags = WNODE_FLAG_TRACED_GUID;
    p.Wnode.ClientContext = 1; // timestamps from QueryPerformanceCounter
    p.LogFileMode = EVENT_TRACE_REAL_TIME_MODE;
    p.BufferSize = 64;
    p.MinimumBuffers = 32;
    p.MaximumBuffers = 128;
    p.FlushTimer = 1;
    p.LoggerNameOffset = head as u32;
    buf
}

fn stop_session() {
    let mut p = properties();
    unsafe {
        ControlTraceW(
            CONTROLTRACE_HANDLE { Value: 0 },
            wide(SESSION).as_ptr(),
            p.as_mut_ptr() as *mut _,
            EVENT_TRACE_CONTROL_STOP,
        )
    };
}

struct SessionGuard;
impl Drop for SessionGuard {
    fn drop(&mut self) {
        stop_session();
    }
}

fn enable(session: CONTROLTRACE_HANDLE, provider: &GUID, keyword: u64, ids: &[u16]) -> u32 {
    // EVENT_FILTER_EVENT_ID: FilterIn (u8), Reserved (u8), Count (u16), ids (u16...).
    let mut filter: Vec<u16> = vec![1, ids.len() as u16];
    filter.extend(ids);
    let mut desc = EVENT_FILTER_DESCRIPTOR {
        Ptr: filter.as_ptr() as u64,
        Size: (filter.len() * 2) as u32,
        Type: EVENT_FILTER_TYPE_EVENT_ID,
    };
    let params = ENABLE_TRACE_PARAMETERS {
        Version: ENABLE_TRACE_PARAMETERS_VERSION_2,
        EnableProperty: 0,
        ControlFlags: 0,
        SourceId: unsafe { std::mem::zeroed() },
        EnableFilterDesc: &mut desc,
        FilterDescCount: 1,
    };
    unsafe {
        EnableTraceEx2(
            session,
            provider,
            EVENT_CONTROL_CODE_ENABLE_PROVIDER,
            TRACE_LEVEL_INFORMATION as u8,
            keyword,
            0,
            0,
            &params,
        )
    }
}

/// Record every present of `pids` for `duration`. `alive` is polled so the
/// capture ends early when the game exits; `cancel` aborts it.
pub fn capture(
    pids: &[u32],
    duration: Duration,
    cancel: &AtomicBool,
    alive: impl Fn() -> bool,
) -> Result<FrameCapture, String> {
    // This thread only sleeps and checks; without the boost, a game that keeps
    // every CPU thread busy delays the end of the recording.
    let boost = Boost::new();
    let watch = Watch::new(pids);
    let alive = || match &watch {
        Some(w) => w.any_running(),
        None => boost.without(&alive),
    };
    stop_session(); // left over from a crash
    let name = wide(SESSION);
    let mut props = properties();
    let mut session = CONTROLTRACE_HANDLE { Value: 0 };
    let rc = unsafe { StartTraceW(&mut session, name.as_ptr(), props.as_mut_ptr() as *mut _) };
    if rc == 5 {
        return Err("Frame capture needs administrator rights.".into());
    }
    if rc != ERROR_SUCCESS {
        return Err(format!(
            "Windows could not start the capture session (error {rc})."
        ));
    }
    let guard = SessionGuard;
    let ok = [
        enable(session, &DXGI, 0x2, &[42, 55]),
        enable(session, &D3D9, 0, &[1]),
        enable(session, &DXGKRNL, KRNL_KEYWORD_PRESENT, &[184]),
    ];
    if ok.iter().all(|r| *r != ERROR_SUCCESS) {
        return Err(format!(
            "The graphics event providers could not be enabled (error {}).",
            ok[0]
        ));
    }

    let sink = Box::new(Sink {
        pids: pids.to_vec(),
        events: Mutex::new(Vec::with_capacity(100_000)),
    });
    let mut log: EVENT_TRACE_LOGFILEW = unsafe { std::mem::zeroed() };
    log.LoggerName = name.as_ptr() as *mut _;
    log.Anonymous1.ProcessTraceMode = PROCESS_TRACE_MODE_REAL_TIME
        | PROCESS_TRACE_MODE_EVENT_RECORD
        | PROCESS_TRACE_MODE_RAW_TIMESTAMP;
    log.Anonymous2.EventRecordCallback = Some(on_event);
    log.Context = &*sink as *const Sink as *mut _;
    let trace = unsafe { OpenTraceW(&mut log) };
    if trace.Value == u64::MAX {
        return Err("Windows could not open the capture session.".into());
    }
    let handle = trace.Value;
    // Returns once the session is stopped and its buffers are drained, so `sink`
    // outlives every callback.
    let worker = std::thread::spawn(move || {
        let _boost = Boost::new();
        let h = PROCESSTRACE_HANDLE { Value: handle };
        unsafe { ProcessTrace(&h, 1, std::ptr::null(), std::ptr::null()) }
    });

    let (mut freq, mut from) = (0i64, 0i64);
    unsafe {
        QueryPerformanceFrequency(&mut freq);
        QueryPerformanceCounter(&mut from);
    }
    let end = Instant::now() + duration;
    let mut exited = false;
    let mut cancelled = false;
    let mut tick = 0u32;
    while Instant::now() < end {
        std::thread::sleep(Duration::from_millis(100).min(end - Instant::now().min(end)));
        tick += 1;
        cancelled = cancel.load(Ordering::Relaxed);
        exited = tick.is_multiple_of(5) && !alive();
        if cancelled || exited {
            break;
        }
    }
    drop(guard);
    let _ = worker.join();
    unsafe { CloseTrace(PROCESSTRACE_HANDLE { Value: handle }) };

    if cancelled {
        return Err("Cancelled.".into());
    }
    if exited {
        return Err("The game closed during the capture.".into());
    }
    let mut events = std::mem::take(&mut *sink.events.lock().unwrap());
    keep_window(&mut events, from, duration, freq);
    select(events, freq).ok_or_else(|| {
        "No frames were recorded. Make sure the game is running, visible and not minimized.".into()
    })
}

/// Drop presents outside the requested time, so a session that stopped late
/// cannot lengthen the recording.
fn keep_window(events: &mut Vec<Present>, from: i64, duration: Duration, freq: i64) {
    let to = from + (duration.as_secs_f64() * freq as f64) as i64;
    events.retain(|e| (from..=to).contains(&e.qpc));
}

/// Keep the busiest swap chain. DXGI/D3D9 events are preferred; kernel events
/// are used when the runtimes explain less than half of the presents (OpenGL and
/// Vulkan games, whose overlays may still own a small DXGI swap chain).
fn select(events: Vec<Present>, freq: i64) -> Option<FrameCapture> {
    let mut chains: HashMap<(Api, u32, u64), Vec<i64>> = HashMap::new();
    for e in events {
        chains
            .entry((e.api, e.pid, e.chain))
            .or_default()
            .push(e.qpc);
    }
    let busiest = |kernel: bool| {
        chains
            .iter()
            .filter(|(k, _)| (k.0 == Api::Kernel) == kernel)
            .max_by_key(|(_, v)| v.len())
    };
    let (key, times) = match (busiest(false), busiest(true)) {
        (Some(r), Some(k)) if r.1.len() * 2 < k.1.len() => k,
        (Some(r), _) => r,
        (None, Some(k)) => k,
        (None, None) => return None,
    };
    let mut t = times.clone();
    t.sort_unstable();
    let frametimes: Vec<f64> = t
        .windows(2)
        .map(|w| (w[1] - w[0]) as f64 * 1000.0 / freq as f64)
        .filter(|ms| *ms > 0.0 && *ms <= 5000.0)
        .collect();
    (!frametimes.is_empty()).then_some(FrameCapture {
        pid: key.1,
        api: match key.0 {
            Api::Dxgi => "DXGI",
            Api::D3d9 => "Direct3D 9",
            Api::Kernel => "OpenGL / Vulkan (kernel)",
        },
        frametimes,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn events(api: Api, chain: u64, n: i64, step: i64) -> Vec<Present> {
        (0..n)
            .map(|i| Present {
                api,
                pid: 1,
                chain,
                qpc: i * step,
            })
            .collect()
    }

    #[test]
    fn picks_the_busiest_runtime_chain() {
        let mut e = events(Api::Dxgi, 1, 1000, 50_000);
        e.extend(events(Api::Dxgi, 2, 60, 900_000));
        e.extend(events(Api::Kernel, 9, 1001, 50_000));
        let c = select(e, 10_000_000).unwrap();
        assert_eq!((c.api, c.frametimes.len()), ("DXGI", 999));
        assert!((c.frametimes[0] - 5.0).abs() < 1e-9);
    }

    #[test]
    fn frames_after_the_requested_time_are_dropped() {
        // 20 s of 100 FPS, of which 5 s were asked for, starting at 1 s.
        let mut e = events(Api::Dxgi, 1, 2000, 100_000);
        keep_window(&mut e, 10_000_000, Duration::from_secs(5), 10_000_000);
        assert_eq!(e.len(), 501);
        assert_eq!((e[0].qpc, e[500].qpc), (10_000_000, 60_000_000));
    }

    #[test]
    fn opengl_games_with_a_dxgi_overlay_use_kernel_presents() {
        let mut e = events(Api::Dxgi, 1, 60, 900_000);
        e.extend(events(Api::Kernel, 9, 1000, 50_000));
        let c = select(e, 10_000_000).unwrap();
        assert_eq!(c.frametimes.len(), 999);
        assert!(c.api.starts_with("OpenGL"));
        assert!(select(vec![], 1).is_none());
    }
}
