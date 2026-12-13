//! NVIDIA Driver Settings (DRS) through NVAPI.
//!
//! `nvapi64.dll` ships with every NVIDIA display driver. It is loaded at run
//! time and its functions are resolved through `nvapi_QueryInterface` with the
//! interface ids published in NVIDIA's `nvapi_interface.h` — exactly what the
//! public static `nvapi64.lib` does — so the app still starts on systems
//! without an NVIDIA driver. Structure layouts follow the public `nvapi.h`.
//!
//! Reading needs no privileges; `NvAPI_DRS_SaveSettings` needs administrator
//! rights (the driver database lives under ProgramData).

use std::ffi::c_void;
use std::sync::{Mutex, OnceLock};

use windows_sys::Win32::System::LibraryLoader::{GetProcAddress, LoadLibraryW};

use crate::executor::{ExecError, ExecResult, NvDrsValue};

type NvStatus = i32;
type Handle = *mut c_void;

const NVAPI_OK: NvStatus = 0;
const NVAPI_NVIDIA_DEVICE_NOT_FOUND: NvStatus = -6;
const NVAPI_INVALID_USER_PRIVILEGE: NvStatus = -137;
const NVAPI_SETTING_NOT_FOUND: NvStatus = -160;
const NVAPI_PROFILE_NOT_FOUND: NvStatus = -163;
const NVAPI_EXECUTABLE_NOT_FOUND: NvStatus = -166;

// Interface ids (nvapi_interface.h).
const ID_INITIALIZE: u32 = 0x0150_e828;
const ID_GET_ERROR_MESSAGE: u32 = 0x6c2d_048c;
const ID_SYS_GET_DRIVER_AND_BRANCH: u32 = 0x2926_aaad;
const ID_DRS_CREATE_SESSION: u32 = 0x0694_d52e;
const ID_DRS_DESTROY_SESSION: u32 = 0xdad9_cff8;
const ID_DRS_LOAD_SETTINGS: u32 = 0x375d_bd6b;
const ID_DRS_SAVE_SETTINGS: u32 = 0xfcbc_7e14;
const ID_DRS_CREATE_PROFILE: u32 = 0xcc17_6068;
const ID_DRS_GET_CURRENT_GLOBAL_PROFILE: u32 = 0x617b_ff9f;
const ID_DRS_FIND_PROFILE_BY_NAME: u32 = 0x7e4a_9a0b;
const ID_DRS_CREATE_APPLICATION: u32 = 0x4347_a9de;
const ID_DRS_FIND_APPLICATION_BY_NAME: u32 = 0xeee5_66b2;
const ID_DRS_SET_SETTING: u32 = 0x577d_d202;
const ID_DRS_GET_SETTING: u32 = 0x73bf_8338;
const ID_DRS_DELETE_PROFILE_SETTING: u32 = 0xe4a2_6362;

const UNICODE_MAX: usize = 2048;
const BINARY_MAX: usize = 4096;
type UnicodeString = [u16; UNICODE_MAX];

#[repr(C, packed(4))]
#[derive(Clone, Copy)]
struct BinarySetting {
    value_length: u32,
    value_data: [u8; BINARY_MAX],
}

#[repr(C, packed(4))]
#[derive(Clone, Copy)]
union SettingValue {
    u32_value: u32,
    binary: BinarySetting,
    wsz: UnicodeString,
    u64_value: u64,
    f32_value: f32,
}

/// NVDRS_SETTING_V1 (nvapi.h declares it under #pragma pack(4)).
#[repr(C, packed(4))]
#[derive(Clone, Copy)]
struct DrsSetting {
    version: u32,
    setting_name: UnicodeString,
    setting_id: u32,
    setting_type: u32,
    setting_location: u32,
    is_current_predefined: u32,
    is_predefined_valid: u32,
    predefined: SettingValue,
    current: SettingValue,
}

/// NVDRS_APPLICATION_V1.
#[repr(C)]
struct DrsApplication {
    version: u32,
    is_predefined: u32,
    app_name: UnicodeString,
    user_friendly_name: UnicodeString,
    launcher: UnicodeString,
}

/// NVDRS_PROFILE_V1.
#[repr(C)]
struct DrsProfile {
    version: u32,
    profile_name: UnicodeString,
    gpu_support: u32,
    is_predefined: u32,
    num_of_apps: u32,
    num_of_settings: u32,
}

const fn make_version<T>(v: u32) -> u32 {
    std::mem::size_of::<T>() as u32 | (v << 16)
}

const SETTING_LOCATION_CURRENT: u32 = 0;
const SETTING_TYPE_DWORD: u32 = 0;

type FnQuery = unsafe extern "C" fn(u32) -> *mut c_void;
type FnVoid = unsafe extern "C" fn() -> NvStatus;
type FnErrMsg = unsafe extern "C" fn(NvStatus, *mut [u8; 64]) -> NvStatus;
type FnDriver = unsafe extern "C" fn(*mut u32, *mut [u8; 64]) -> NvStatus;
type FnSessionOut = unsafe extern "C" fn(*mut Handle) -> NvStatus;
type FnSession = unsafe extern "C" fn(Handle) -> NvStatus;
type FnCreateProfile = unsafe extern "C" fn(Handle, *mut DrsProfile, *mut Handle) -> NvStatus;
type FnGlobalProfile = unsafe extern "C" fn(Handle, *mut Handle) -> NvStatus;
type FnFindProfile = unsafe extern "C" fn(Handle, *const u16, *mut Handle) -> NvStatus;
type FnCreateApp = unsafe extern "C" fn(Handle, Handle, *mut DrsApplication) -> NvStatus;
type FnFindApp =
    unsafe extern "C" fn(Handle, *const u16, *mut Handle, *mut DrsApplication) -> NvStatus;
type FnSetSetting = unsafe extern "C" fn(Handle, Handle, *mut DrsSetting) -> NvStatus;
type FnGetSetting = unsafe extern "C" fn(Handle, Handle, u32, *mut DrsSetting) -> NvStatus;
type FnDeleteSetting = unsafe extern "C" fn(Handle, Handle, u32) -> NvStatus;

struct Api {
    error_message: Option<FnErrMsg>,
    driver_version: Option<FnDriver>,
    create_session: FnSessionOut,
    destroy_session: FnSession,
    load_settings: FnSession,
    save_settings: FnSession,
    create_profile: FnCreateProfile,
    global_profile: FnGlobalProfile,
    find_profile: FnFindProfile,
    create_app: FnCreateApp,
    find_app: FnFindApp,
    set_setting: FnSetSetting,
    get_setting: FnGetSetting,
    delete_setting: FnDeleteSetting,
}

// SAFETY: the API table only holds function pointers into a DLL that stays loaded.
unsafe impl Send for Api {}
unsafe impl Sync for Api {}

static API: OnceLock<Result<Api, String>> = OnceLock::new();
/// DRS sessions are not documented as thread-safe: serialize all use.
static LOCK: Mutex<()> = Mutex::new(());

fn wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(std::iter::once(0)).collect()
}

fn unicode(s: &str) -> UnicodeString {
    let mut out = [0u16; UNICODE_MAX];
    for (i, c) in s.encode_utf16().take(UNICODE_MAX - 1).enumerate() {
        out[i] = c;
    }
    out
}

fn load() -> Result<Api, String> {
    unsafe {
        let module = LoadLibraryW(wide("nvapi64.dll").as_ptr());
        if module.is_null() {
            return Err("NVIDIA driver (nvapi64.dll) not found".into());
        }
        let query = GetProcAddress(module, c"nvapi_QueryInterface".as_ptr() as *const u8)
            .ok_or("nvapi_QueryInterface missing")?;
        let query: FnQuery = std::mem::transmute(query);
        macro_rules! get {
            ($id:expr, $t:ty) => {{
                let p = query($id);
                if p.is_null() {
                    return Err(format!("NVAPI function 0x{:08x} unavailable", $id));
                }
                std::mem::transmute::<*mut c_void, $t>(p)
            }};
        }
        macro_rules! opt {
            ($id:expr, $t:ty) => {{
                let p = query($id);
                if p.is_null() {
                    None
                } else {
                    Some(std::mem::transmute::<*mut c_void, $t>(p))
                }
            }};
        }
        let init: FnVoid = get!(ID_INITIALIZE, FnVoid);
        let st = init();
        if st != NVAPI_OK {
            return Err(if st == NVAPI_NVIDIA_DEVICE_NOT_FOUND {
                "No NVIDIA GPU driving a display".into()
            } else {
                format!("NvAPI_Initialize failed ({st})")
            });
        }
        Ok(Api {
            error_message: opt!(ID_GET_ERROR_MESSAGE, FnErrMsg),
            driver_version: opt!(ID_SYS_GET_DRIVER_AND_BRANCH, FnDriver),
            create_session: get!(ID_DRS_CREATE_SESSION, FnSessionOut),
            destroy_session: get!(ID_DRS_DESTROY_SESSION, FnSession),
            load_settings: get!(ID_DRS_LOAD_SETTINGS, FnSession),
            save_settings: get!(ID_DRS_SAVE_SETTINGS, FnSession),
            create_profile: get!(ID_DRS_CREATE_PROFILE, FnCreateProfile),
            global_profile: get!(ID_DRS_GET_CURRENT_GLOBAL_PROFILE, FnGlobalProfile),
            find_profile: get!(ID_DRS_FIND_PROFILE_BY_NAME, FnFindProfile),
            create_app: get!(ID_DRS_CREATE_APPLICATION, FnCreateApp),
            find_app: get!(ID_DRS_FIND_APPLICATION_BY_NAME, FnFindApp),
            set_setting: get!(ID_DRS_SET_SETTING, FnSetSetting),
            get_setting: get!(ID_DRS_GET_SETTING, FnGetSetting),
            delete_setting: get!(ID_DRS_DELETE_PROFILE_SETTING, FnDeleteSetting),
        })
    }
}

fn api() -> Result<&'static Api, String> {
    API.get_or_init(load).as_ref().map_err(Clone::clone)
}

/// Whether NVIDIA driver settings can be read on this system.
pub fn available() -> bool {
    api().is_ok()
}

/// Why NVIDIA driver settings are unavailable, if they are.
pub fn unavailable_reason() -> Option<String> {
    api().err()
}

/// Driver version as NVIDIA prints it (e.g. "576.88") and the build branch.
pub fn driver_version() -> Option<(String, String)> {
    let api = api().ok()?;
    let f = api.driver_version?;
    let mut ver = 0u32;
    let mut branch = [0u8; 64];
    let st = unsafe { f(&mut ver, &mut branch) };
    if st != NVAPI_OK {
        return None;
    }
    let end = branch.iter().position(|&b| b == 0).unwrap_or(64);
    Some((
        format!("{}.{:02}", ver / 100, ver % 100),
        String::from_utf8_lossy(&branch[..end]).into_owned(),
    ))
}

fn message(api: &Api, st: NvStatus) -> String {
    let base = match st {
        NVAPI_INVALID_USER_PRIVILEGE => {
            return "Administrator rights are required to change NVIDIA driver settings".into()
        }
        NVAPI_NVIDIA_DEVICE_NOT_FOUND => return "No NVIDIA GPU driving a display".into(),
        _ => format!("NVAPI error {st}"),
    };
    if let Some(f) = api.error_message {
        let mut buf = [0u8; 64];
        if unsafe { f(st, &mut buf) } == NVAPI_OK {
            let end = buf.iter().position(|&b| b == 0).unwrap_or(64);
            return format!("{base}: {}", String::from_utf8_lossy(&buf[..end]));
        }
    }
    base
}

struct Session<'a> {
    api: &'a Api,
    h: Handle,
}

impl Drop for Session<'_> {
    fn drop(&mut self) {
        unsafe { (self.api.destroy_session)(self.h) };
    }
}

impl<'a> Session<'a> {
    fn open(api: &'a Api) -> ExecResult<Self> {
        let mut h: Handle = std::ptr::null_mut();
        let st = unsafe { (api.create_session)(&mut h) };
        if st != NVAPI_OK {
            return Err(ExecError::new(format!(
                "Could not open the NVIDIA settings database: {}",
                message(api, st)
            )));
        }
        let s = Session { api, h };
        let st = unsafe { (api.load_settings)(h) };
        if st != NVAPI_OK {
            return Err(ExecError::new(format!(
                "Could not load NVIDIA settings: {}",
                message(api, st)
            )));
        }
        Ok(s)
    }

    fn err(&self, what: &str, st: NvStatus) -> ExecError {
        ExecError::new(format!("{what}: {}", message(self.api, st)))
    }

    /// Profile for `app` (None = current global profile). `Ok(None)` = the app has no profile.
    fn profile(&self, app: Option<&str>) -> ExecResult<Option<Handle>> {
        let mut h: Handle = std::ptr::null_mut();
        match app {
            None => {
                let st = unsafe { (self.api.global_profile)(self.h, &mut h) };
                if st != NVAPI_OK {
                    return Err(self.err("Could not open the global NVIDIA profile", st));
                }
                Ok(Some(h))
            }
            Some(exe) => {
                let mut app_info: Box<DrsApplication> = unsafe { Box::new(std::mem::zeroed()) };
                app_info.version = make_version::<DrsApplication>(1);
                let name = unicode(exe);
                let st =
                    unsafe { (self.api.find_app)(self.h, name.as_ptr(), &mut h, &mut *app_info) };
                match st {
                    NVAPI_OK => Ok(Some(h)),
                    NVAPI_EXECUTABLE_NOT_FOUND | NVAPI_PROFILE_NOT_FOUND => Ok(None),
                    _ => Err(self.err(
                        &format!("Could not look up the NVIDIA profile for {exe}"),
                        st,
                    )),
                }
            }
        }
    }

    /// Profile for `app`, creating "SUPRABBYS - <exe>" with the application when missing.
    fn profile_or_create(&self, exe: &str) -> ExecResult<Handle> {
        if let Some(h) = self.profile(Some(exe))? {
            return Ok(h);
        }
        let name = format!("SUPRABBYS - {exe}");
        let wname = unicode(&name);
        let mut h: Handle = std::ptr::null_mut();
        let st = unsafe { (self.api.find_profile)(self.h, wname.as_ptr(), &mut h) };
        if st != NVAPI_OK {
            let mut p: Box<DrsProfile> = unsafe { Box::new(std::mem::zeroed()) };
            p.version = make_version::<DrsProfile>(1);
            p.profile_name = wname;
            let st = unsafe { (self.api.create_profile)(self.h, &mut *p, &mut h) };
            if st != NVAPI_OK {
                return Err(self.err(&format!("Could not create NVIDIA profile \"{name}\""), st));
            }
        }
        let mut a: Box<DrsApplication> = unsafe { Box::new(std::mem::zeroed()) };
        a.version = make_version::<DrsApplication>(1);
        a.app_name = unicode(exe);
        a.user_friendly_name = unicode(exe);
        let st = unsafe { (self.api.create_app)(self.h, h, &mut *a) };
        if st != NVAPI_OK {
            return Err(self.err(
                &format!("Could not add {exe} to NVIDIA profile \"{name}\""),
                st,
            ));
        }
        Ok(h)
    }

    fn get(&self, profile: Handle, id: u32) -> ExecResult<Option<NvDrsValue>> {
        let mut s: Box<DrsSetting> = unsafe { Box::new(std::mem::zeroed()) };
        s.version = make_version::<DrsSetting>(1);
        let st = unsafe { (self.api.get_setting)(self.h, profile, id, &mut *s) };
        match st {
            NVAPI_OK => {
                if s.setting_type != SETTING_TYPE_DWORD {
                    return Err(ExecError::new(format!(
                        "NVIDIA setting 0x{id:08X} is not a DWORD setting"
                    )));
                }
                let current = unsafe { s.current.u32_value };
                let user =
                    s.setting_location == SETTING_LOCATION_CURRENT && s.is_current_predefined == 0;
                Ok(Some(NvDrsValue {
                    user_value: user.then_some(current),
                    effective: Some(current),
                }))
            }
            NVAPI_SETTING_NOT_FOUND => Ok(Some(NvDrsValue::default())),
            _ => Err(self.err(&format!("Could not read NVIDIA setting 0x{id:08X}"), st)),
        }
    }

    fn save(&self) -> ExecResult<()> {
        let st = unsafe { (self.api.save_settings)(self.h) };
        if st != NVAPI_OK {
            return Err(self.err("Could not save NVIDIA settings", st));
        }
        Ok(())
    }
}

fn with_session<T>(f: impl FnOnce(&Session) -> ExecResult<T>) -> ExecResult<Option<T>> {
    let api = match api() {
        Ok(a) => a,
        Err(_) => return Ok(None),
    };
    let _guard = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let session = Session::open(api)?;
    f(&session).map(Some)
}

pub fn get(app: Option<&str>, id: u32) -> ExecResult<Option<NvDrsValue>> {
    Ok(with_session(|s| match s.profile(app)? {
        Some(p) => s.get(p, id),
        // No profile for the app yet: the global value applies.
        None => {
            let g = s.profile(None)?.expect("global profile");
            Ok(Some(NvDrsValue {
                user_value: None,
                effective: s.get(g, id)?.and_then(|v| v.effective),
            }))
        }
    })?
    .flatten())
}

pub fn set(app: Option<&str>, id: u32, value: u32) -> ExecResult<()> {
    let r = with_session(|s| {
        let p = match app {
            Some(exe) => s.profile_or_create(exe)?,
            None => s.profile(None)?.expect("global profile"),
        };
        let mut st: Box<DrsSetting> = unsafe { Box::new(std::mem::zeroed()) };
        st.version = make_version::<DrsSetting>(1);
        st.setting_id = id;
        st.setting_type = SETTING_TYPE_DWORD;
        st.current.u32_value = value;
        let code = unsafe { (s.api.set_setting)(s.h, p, &mut *st) };
        if code != NVAPI_OK {
            return Err(s.err(&format!("Could not set NVIDIA setting 0x{id:08X}"), code));
        }
        s.save()
    })?;
    r.ok_or_else(|| {
        ExecError::new(
            unavailable_reason()
                .unwrap_or_else(|| "NVIDIA driver settings are not available".into()),
        )
    })
}

pub fn delete(app: Option<&str>, id: u32) -> ExecResult<()> {
    let r = with_session(|s| {
        let Some(p) = s.profile(app)? else {
            return Ok(());
        };
        let code = unsafe { (s.api.delete_setting)(s.h, p, id) };
        if code != NVAPI_OK && code != NVAPI_SETTING_NOT_FOUND {
            return Err(s.err(&format!("Could not reset NVIDIA setting 0x{id:08X}"), code));
        }
        s.save()
    })?;
    r.ok_or_else(|| {
        ExecError::new(
            unavailable_reason()
                .unwrap_or_else(|| "NVIDIA driver settings are not available".into()),
        )
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn struct_layouts_match_nvapi_h() {
        // NVDRS_SETTING_V1 under pack(4): 4 + 4096 + 5*4 = 4120, then two 4100-byte unions.
        assert_eq!(std::mem::size_of::<SettingValue>(), 4100);
        assert_eq!(std::mem::offset_of!(DrsSetting, predefined), 4120);
        assert_eq!(std::mem::size_of::<DrsSetting>(), 12320);
        assert_eq!(std::mem::size_of::<DrsApplication>(), 4 + 4 + 3 * 4096);
        assert_eq!(std::mem::size_of::<DrsProfile>(), 4 + 4096 + 4 * 4);
        assert_eq!(make_version::<DrsSetting>(1), 0x0001_3020);
    }

    /// Read-only probe against the real driver (no writes). Prints instead of
    /// asserting because CI machines have no NVIDIA GPU.
    #[test]
    fn read_only_probe() {
        match get(None, crate::nvsettings::PREFERRED_PSTATE) {
            Ok(v) => eprintln!(
                "power management (global): {v:?}; driver {:?}",
                driver_version()
            ),
            Err(e) => eprintln!("nvapi read error: {}", e.full()),
        }
        for app in ["cs2.exe", "suprabbys-no-such-game.exe"] {
            match get(Some(app), crate::nvsettings::PRERENDERLIMIT) {
                Ok(v) => eprintln!("low latency ({app}): {v:?}"),
                Err(e) => eprintln!("nvapi read error ({app}): {}", e.full()),
            }
        }
    }
}
