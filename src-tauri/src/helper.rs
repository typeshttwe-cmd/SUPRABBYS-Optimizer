//! Elevated helper: the UI process stays unprivileged. The first operation that
//! needs administrator rights starts a second instance of this executable
//! through the normal UAC prompt; it runs only an allow-list of operations and
//! exits with the UI.
//!
//! Transport: two one-way named pipes (synchronous pipe handles cannot read and
//! write at the same time) carrying one JSON document per line. Names are
//! random, remote clients are rejected, and both sides verify the process id at
//! the other end.

use std::collections::HashMap;
use std::fs::File;
use std::io::{BufRead, BufReader, Write};
use std::os::windows::io::{AsRawHandle, FromRawHandle};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{mpsc, Arc, Mutex};
use std::time::Duration;

use serde_json::{json, Map, Value};
use windows_sys::Win32::Foundation::{
    CloseHandle, GetLastError, HANDLE, INVALID_HANDLE_VALUE, WAIT_OBJECT_0,
};
use windows_sys::Win32::Storage::FileSystem::{
    FILE_FLAG_FIRST_PIPE_INSTANCE, PIPE_ACCESS_INBOUND, PIPE_ACCESS_OUTBOUND,
};
use windows_sys::Win32::System::Pipes::*;
use windows_sys::Win32::System::Threading::{GetProcessId, WaitForSingleObject};
use windows_sys::Win32::UI::Shell::{ShellExecuteExW, SEE_MASK_NOCLOSEPROCESS, SHELLEXECUTEINFOW};

use crate::backend::Backend;

pub const FLAG: &str = "--elevated-helper";
const ERROR_CANCELLED: u32 = 1223;
const CONNECT_TIMEOUT: Duration = Duration::from_secs(20);

/// Everything the helper accepts. `getX` reads that need elevation are included.
pub const METHODS: [&str; 17] = [
    "apply",
    "revert",
    "revertBatch",
    "revertAll",
    "detect",
    "bcdRead",
    "setNvidiaSetting",
    "setServiceStart",
    "setStartupEnabled",
    "registrySet",
    "registryDelete",
    "bcdSet",
    "setActivePowerPlan",
    "createRestorePoint",
    "runCapture",
    "runLab",
    "cancelCapture",
];

fn wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(std::iter::once(0)).collect()
}

fn account() -> String {
    let v = |n: &str| std::env::var(n).unwrap_or_default();
    format!("{}\\{}", v("USERDOMAIN"), v("USERNAME")).to_lowercase()
}

type EventSink = Arc<dyn Fn(&str, Value) + Send + Sync>;
type Pending = Arc<Mutex<HashMap<u64, mpsc::Sender<Result<Value, String>>>>>;

/// UI-side connection to the helper process.
pub struct Client {
    writer: Mutex<File>,
    pending: Pending,
    alive: Arc<AtomicBool>,
    next: AtomicU64,
}

fn create_pipe(name: &str, access: u32) -> Result<File, String> {
    let h = unsafe {
        CreateNamedPipeW(
            wide(name).as_ptr(),
            access | FILE_FLAG_FIRST_PIPE_INSTANCE,
            PIPE_TYPE_BYTE | PIPE_READMODE_BYTE | PIPE_WAIT | PIPE_REJECT_REMOTE_CLIENTS,
            1,
            1 << 16,
            1 << 16,
            0,
            std::ptr::null(),
        )
    };
    if h == INVALID_HANDLE_VALUE {
        return Err(format!("Could not create a pipe (error {}).", unsafe {
            GetLastError()
        }));
    }
    // SAFETY: a fresh, owned handle.
    Ok(unsafe { File::from_raw_handle(h as _) })
}

/// Starts the helper with a UAC prompt and returns its process handle.
fn launch_elevated(args: &str) -> Result<HANDLE, String> {
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    let (verb, file, params) = (wide("runas"), wide(&exe.to_string_lossy()), wide(args));
    let mut info: SHELLEXECUTEINFOW = unsafe { std::mem::zeroed() };
    info.cbSize = std::mem::size_of::<SHELLEXECUTEINFOW>() as u32;
    info.fMask = SEE_MASK_NOCLOSEPROCESS;
    info.lpVerb = verb.as_ptr();
    info.lpFile = file.as_ptr();
    info.lpParameters = params.as_ptr();
    if unsafe { ShellExecuteExW(&mut info) } == 0 {
        return Err(match unsafe { GetLastError() } {
            ERROR_CANCELLED => "Administrator permission was declined. Nothing was changed.".into(),
            e => format!("The administrator helper could not be started (error {e})."),
        });
    }
    Ok(info.hProcess)
}

struct ProcessHandle(HANDLE);
impl Drop for ProcessHandle {
    fn drop(&mut self) {
        unsafe { CloseHandle(self.0) };
    }
}

impl Client {
    pub fn start(data_dir: &std::path::Path, events: EventSink) -> Result<Self, String> {
        Self::start_with(data_dir, events, launch_elevated)
    }

    fn start_with(
        data_dir: &std::path::Path,
        events: EventSink,
        launch: impl FnOnce(&str) -> Result<HANDLE, String>,
    ) -> Result<Self, String> {
        let base = format!(r"\\.\pipe\suprabbys-{:032x}", rand_u128());
        let (req, res) = (format!("{base}-req"), format!("{base}-res"));
        let requests = create_pipe(&req, PIPE_ACCESS_OUTBOUND)?;
        let responses = create_pipe(&res, PIPE_ACCESS_INBOUND)?;
        let args = format!(
            "{FLAG} {base} {} \"{}\" \"{}\"",
            std::process::id(),
            account(),
            data_dir.to_string_lossy().trim_end_matches('\\')
        );
        let process = ProcessHandle(launch(&args)?);
        let expected = unsafe { GetProcessId(process.0) };

        // ConnectNamedPipe blocks; if the helper dies first, connecting to our
        // own pipes releases it.
        let (tx, rx) = mpsc::channel();
        let handles = [
            requests.as_raw_handle() as usize,
            responses.as_raw_handle() as usize,
        ];
        std::thread::spawn(move || {
            for h in handles {
                unsafe { ConnectNamedPipe(h as HANDLE, std::ptr::null_mut()) };
            }
            let _ = tx.send(());
        });
        let mut waited = Duration::ZERO;
        let step = Duration::from_millis(100);
        let connected = loop {
            if rx.recv_timeout(step).is_ok() {
                break true;
            }
            waited += step;
            let exited = unsafe { WaitForSingleObject(process.0, 0) } == WAIT_OBJECT_0;
            if exited || waited > CONNECT_TIMEOUT {
                break false;
            }
        };
        if !connected {
            let _ = std::fs::OpenOptions::new().read(true).open(&req);
            let _ = std::fs::OpenOptions::new().write(true).open(&res);
            let _ = rx.recv_timeout(Duration::from_secs(2));
            return Err("The administrator helper did not start.".into());
        }
        for h in handles {
            let mut pid = 0u32;
            unsafe { GetNamedPipeClientProcessId(h as HANDLE, &mut pid) };
            if pid != expected {
                return Err("An unexpected process connected to the helper pipe.".into());
            }
        }

        let pending: Pending = Arc::default();
        let alive = Arc::new(AtomicBool::new(true));
        let (p, a) = (pending.clone(), alive.clone());
        std::thread::spawn(move || {
            for line in BufReader::new(responses).lines().map_while(Result::ok) {
                let Ok(mut v) = serde_json::from_str::<Value>(&line) else {
                    continue;
                };
                if let Some(e) = v["event"].as_str().map(String::from) {
                    events(&e, v["payload"].take());
                } else if let Some(tx) = v["id"]
                    .as_u64()
                    .and_then(|id| p.lock().unwrap().remove(&id))
                {
                    let r = match v["err"].as_str() {
                        Some(e) => Err(e.to_string()),
                        None => Ok(v["ok"].take()),
                    };
                    let _ = tx.send(r);
                }
            }
            a.store(false, Ordering::SeqCst);
            p.lock().unwrap().clear(); // drops the senders: waiting calls fail
        });
        Ok(Client {
            writer: Mutex::new(requests),
            pending,
            alive,
            next: AtomicU64::new(1),
        })
    }

    pub fn alive(&self) -> bool {
        self.alive.load(Ordering::SeqCst)
    }

    pub fn call(
        &self,
        method: &str,
        args: &[Value],
        settings: &Map<String, Value>,
    ) -> Result<Value, String> {
        const LOST: &str = "The administrator helper stopped. Check History to see what was applied, then try again.";
        let id = self.next.fetch_add(1, Ordering::Relaxed);
        let (tx, rx) = mpsc::channel();
        self.pending.lock().unwrap().insert(id, tx);
        let line = json!({ "id": id, "method": method, "args": args, "settings": settings });
        let sent = writeln!(self.writer.lock().unwrap(), "{line}");
        if sent.is_err() || !self.alive() {
            self.alive.store(false, Ordering::SeqCst);
            self.pending.lock().unwrap().remove(&id);
            return Err(LOST.into());
        }
        rx.recv().map_err(|_| LOST.to_string())?
    }
}

fn rand_u128() -> u128 {
    // new_id mixes time and a random number; two hashes with the std hasher's
    // per-process random keys make the name unguessable.
    use std::hash::{BuildHasher, RandomState};
    let h = || RandomState::new().hash_one(suprabbys_engine::engine::new_id("p")) as u128;
    h() << 64 | h()
}

/// Entry point of the elevated instance. `args` follow the flag.
pub fn serve(args: &[String], version: &str) -> Result<(), String> {
    let [base, parent, user, data_dir] = args else {
        return Err("bad arguments".into());
    };
    if !base.starts_with(r"\\.\pipe\suprabbys-") {
        return Err("bad pipe".into());
    }
    let parent: u32 = parent.parse().map_err(|_| "bad parent")?;
    let requests = File::open(format!("{base}-req")).map_err(|e| e.to_string())?;
    let responses = std::fs::OpenOptions::new()
        .write(true)
        .open(format!("{base}-res"))
        .map_err(|e| e.to_string())?;
    for f in [&requests, &responses] {
        let mut pid = 0u32;
        unsafe { GetNamedPipeServerProcessId(f.as_raw_handle() as HANDLE, &mut pid) };
        if pid != parent {
            return Err("unexpected pipe server".into());
        }
    }
    let out = Arc::new(Mutex::new(responses));
    let send = {
        let out = out.clone();
        move |v: Value| {
            let _ = writeln!(out.lock().unwrap(), "{v}");
        }
    };
    // Per-user settings would otherwise go to the administrator's profile.
    let same_user = *user == account();
    let backend = Arc::new(Backend::new_helper(
        PathBuf::from(data_dir),
        version.to_string(),
    )?);
    let s = send.clone();
    let _ = backend.emit_event.set(Arc::new(move |e: &str, p: Value| {
        s(json!({ "event": e, "payload": p }))
    }));
    let s = send.clone();
    backend
        .engine
        .on_log(move |e| s(json!({ "event": "log", "payload": e })));

    for line in BufReader::new(requests).lines().map_while(Result::ok) {
        let Ok(req) = serde_json::from_str::<Value>(&line) else {
            continue;
        };
        let (b, send) = (backend.clone(), send.clone());
        std::thread::spawn(move || {
            let method = req["method"].as_str().unwrap_or("");
            let r = if !same_user {
                Err("The prompt was approved with a different account. Per-user settings would go to that account, so nothing was changed.".to_string())
            } else if !METHODS.contains(&method) {
                Err(format!("\"{method}\" is not allowed in the helper."))
            } else {
                let args = req["args"].as_array().cloned().unwrap_or_default();
                b.call_as_helper(method, &args, req["settings"].as_object())
            };
            send(match r {
                Ok(v) => json!({ "id": req["id"], "ok": v }),
                Err(e) => json!({ "id": req["id"], "err": e }),
            });
        });
    }
    Ok(()) // the UI closed its end
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Same protocol, with the "helper" served by a thread of this process.
    #[test]
    fn protocol_round_trip_and_allow_list() {
        let dir = std::env::temp_dir().join(format!("suprabbys-helper-{}", std::process::id()));
        let events = Arc::new(Mutex::new(0usize));
        let ev = events.clone();
        let client = Client::start_with(
            &dir,
            Arc::new(move |_, _| *ev.lock().unwrap() += 1),
            |args| {
                let base = args.split(' ').nth(1).unwrap().to_string();
                let dir = args.rsplit('"').nth(1).unwrap().to_string();
                std::thread::spawn(move || {
                    let a = [base, std::process::id().to_string(), account(), dir];
                    serve(&a, "test").unwrap();
                });
                Ok(unsafe { windows_sys::Win32::System::Threading::GetCurrentProcess() })
            },
        )
        .unwrap();
        // Simulation keeps this test from touching the system.
        let sim = json!({ "mode": "simulation" }).as_object().unwrap().clone();
        let id = "windows.explorer-show-file-extensions";
        let v = client.call("detect", &[json!([id])], &sim).unwrap();
        assert_eq!(v[0]["id"], id);
        let v = client
            .call("apply", &[json!([id]), json!({ "force": true })], &sim)
            .unwrap();
        assert_eq!(v["results"][0]["simulated"], true, "{v}");
        assert!(client
            .call("updateSettings", &[json!({})], &sim)
            .unwrap_err()
            .contains("not allowed"));
        assert!(*events.lock().unwrap() > 0, "log events are forwarded");
        assert!(client.alive());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn helper_that_never_starts_is_reported() {
        let r = Client::start_with(&std::env::temp_dir(), Arc::new(|_, _| {}), |_| {
            Err("declined".into())
        });
        assert_eq!(r.err().unwrap(), "declined");
    }
}
