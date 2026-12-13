# Overnight development report (Tauri / Rust build)

Branch: `tauri-rust` in `typeshttwe-cmd/SUPRABBYS-Optimizer`. All work happened on this branch; `main` and the published Electron release are unchanged.

## Summary

- **Rust engine and Tauri app:** the tweak engine, hardware detection, live monitor and manual managers now run in Rust. The UI calls one whitelisted Tauri command (`api`).
- **NVIDIA driver settings:**
  - Implemented through NVIDIA's documented driver-settings interface (NVAPI DRS), global or per game.
  - Every change is snapshotted, read back and undoable from History.
  - Only values defined in NVIDIA's public `NvApiDriverSettings.h` are accepted.
- **Redesigned UI:**
  - Eight sections, a near-black palette with a single blue accent, compact cards and a frameless window.
  - A **Spotlight** command palette (Ctrl+K) searches everything and tolerates typos.
- **Real-data pages:** the Dashboard, GPU, CPU & RAM and Network pages show live telemetry. Metrics the hardware or driver can't report are marked **Not available** instead of being invented.
- **Gaming Profiles** now combine Windows and GPU settings:
  - **Inspect** shows exactly what changes and what this PC skips as unsupported.
  - The active profile is tracked.
  - **Restore Previous Configuration** rolls the profile back in one step.
- **Anti-cheat safety:**
  - Tweaks that affect Memory Integrity (HVCI), the hypervisor or CPU mitigations carry an *Anti-cheat caution* tag and always ask for confirmation, with a FACEIT / Vanguard warning.
  - TPM and Secure Boot are never touched.
  - No built-in profile includes these tweaks.

## Commits (this session, oldest first)

| Commit | What |
|---|---|
| `e79accf` | Port the tweak engine to Rust (step 1) |
| `71a1923` | Tauri app shell around the Rust engine (step 2) |
| `1a21ac9` | NVIDIA driver settings (NVAPI DRS) as an engine action kind, plus 6 NVIDIA tweaks and the anti-cheat safety tests |
| `387b180` | Hardware detection and the live monitor ported to Rust; GPU details (NVML, HAGS, ReBAR) |
| `ad5d79e` | Raycast-style redesign: 8-section shell, Spotlight, GPU page, real-data dashboard, Gaming Profiles inspect/restore |
| `920dace` | Manual managers ported to Rust: services, startup apps, registry, BCD, power plans, profile import/export, diagnostics export |
| `343d49d` | README update, this report, CPU metrics layout |
| *(this one)* | Push status recorded below |

## Push status

`tauri-rust` was pushed to `origin` (github.com/typeshttwe-cmd/SUPRABBYS-Optimizer) as a **new branch**. There was no force-push, and no remote work existed to overwrite. After the push, `git rev-parse origin/tauri-rust` matched the local HEAD (`343d49d`). This note was then committed and pushed the same way. `main` is unchanged.

## UI redesign

- **Shell:**
  - The top bar holds the brand, a Spotlight trigger, live CPU/GPU/RAM status, elevation and restart badges, the mode pill, Settings and custom window controls.
  - The sidebar lists Dashboard, Windows Tweaks, GPU, CPU & RAM, Gaming Profiles, Network, Tools and Settings, each with an applied/total count.
- **Routing:** sub-routes use `#/route/sub`. Old Electron-era hashes such as `#/latency` or `#/history` are mapped to their new location.
- **Palette:**
  - Charcoal surfaces from `#0b0b0d` to `#202025`, hairline borders (6.5% white) and one restrained accent (`#5b8def`).
  - Status colors: ok, warn, danger, and simulation (violet).
  - No neon and no glows.
- **Charts:** a lightweight SVG `LineChart` (grid, gradient area, max label, no chart library) is used on the Dashboard tiles, the GPU telemetry, CPU & RAM and network throughput.
- **Windows Tweaks:** a segmented tab rail across the 10 categories. The tweak list gained a sort (Grouped / Name / Impact / Risk / Status) alongside the existing search, tag filters and status filter.

## Spotlight (Ctrl+K)

- **Opening:** a centered overlay with a blurred backdrop and a short scale/fade animation. The input is auto-focused.
- **Keys:**
  - Esc clears the query, then closes.
  - ↑/↓ wrap around the list; Enter opens the selected result.
  - Ctrl+Enter applies a tweak directly. Anything above Low risk, or flagged for anti-cheat, still opens the confirmation dialog.
- **What it searches:**
  - All 228 tweaks.
  - The 7 NVIDIA driver settings.
  - 4 GPU diagnostics: telemetry, driver, HAGS, Resizable BAR.
  - Profiles, the 7 tools and the 8 pages.
- **Matching:**
  - Token scoring with a phrase bonus.
  - Typo tolerance using optimal-string-alignment edit distance, so "latncy" and "shdaer" match.
  - An alias table (e.g. "hags", "rebar", "nagle", "vbs", "hvci", "mpo", "ull", "dvr").
  - Category and keyword hits, and a subsequence fallback.
- **Results:** each shows its title, description, section, current status, risk badge and Anti-cheat badge. Recent searches are kept locally; empty states explain what to try.
- **Navigation:** selecting a result opens the right page and sub-section, scrolls the exact card or setting into view and briefly highlights it.
- **Tests:** `tests/renderer/search.test.ts` and the Spotlight UI test (Ctrl+K → typo query → result → navigation).

## GPU management

- **Detection:**
  - Display adapters via `EnumDisplayDevices` / `EnumDisplaySettings` and the registry: name, vendor, driver, VRAM, resolution and refresh rate.
  - NVIDIA details via NVML: VRAM, BAR1 size, PCIe generation and width, clocks and power limit.
- **Telemetry:**
  - NVML on NVIDIA: utilization, temperature, core and memory clock, VRAM, power, fan and P-state.
  - Elsewhere, Windows GPU performance counters (PDH): utilization and VRAM.
  - Each metric that isn't available is shown as *Not available* with the reason.
- **Diagnostics:** driver version and branch, NVAPI/NVML availability, PCIe link, HAGS state (`HwSchMode`), and Resizable BAR inferred from the BAR1 aperture (256 MB means off).
  - On the dev PC (RTX 5060, driver 621.47), BAR1 is 256 MB, so ReBAR reads as **off**. Enabling it is a firmware setting and is not changed by the app.
- **NVIDIA driver settings (NVAPI DRS):**
  - Power management mode, Low Latency mode (pre-rendered frames), Shader cache, Texture filtering quality, Threaded optimization, Vertical sync and the frame-rate limiter.
  - Changes apply globally or to a `game.exe`. A per-game change creates a `SUPRABBYS - game.exe` driver profile if needed.
  - Live-mode changes ask for confirmation and warn when the app isn't elevated (NVIDIA requires admin to save).
- **NVIDIA tweaks:** six database tweaks wrap the same settings so they can be part of profiles:
  - `gpu.nv-power-prefer-max`
  - `gpu.nv-low-latency-on`
  - `gpu.nv-shader-cache-on`
  - `gpu.nv-texture-filtering-performance`
  - `gpu.nv-threaded-optimization-on`
  - `gpu.nv-vsync-force-off`
- **Not offered, on purpose:**
  - "Ultra" low-latency mode, because it uses an undocumented setting.
  - Overclocking, voltages, power limits and fan curves.
- **AMD / Intel:** their driver settings are only exposed through the vendors' own SDKs (ADLX / IGCL), which are not shipped. The GPU page says so and shows no fake controls. Detection, utilization/VRAM telemetry and the generic GPU tweaks work.

### GPU profiles

The built-in profiles now include GPU settings:

| Profile | NVIDIA settings added |
|---|---|
| Max FPS | Prefer maximum performance, Shader cache on |
| Min Latency | Prefer maximum performance, Shader cache on, Low Latency on |
| Competitive | Prefer maximum performance, Shader cache on, Low Latency on |
| Balanced | Shader cache on |

Custom profiles can mix any Windows and GPU tweaks. On non-NVIDIA systems the NVIDIA items show as *unsupported here* in **Inspect** and are skipped, never faked.

## Gaming Profiles

- **Each card shows:**
  - How many Windows and GPU tweaks the profile contains.
  - How many are already applied.
  - How many aren't supported on this PC.
- **Inspect** lists every change grouped into Windows, GPU and Skipped (unsupported), with each item's current state and risk.
- **Apply** goes through the normal confirmation flow, which shows conflicts, risk, restart requirements, anti-cheat warnings and the restore-point option.
- **Active profile:** the profile and the batch that applied it are stored in settings (`activeProfileId`, `activeProfileBatchId`). **Restore Previous Configuration** reverts exactly that batch from its snapshots.
- **Profile management:** Duplicate, Edit, Compare, Import, Export and Delete work as before. Import and Export use native file dialogs in the Rust build.
- **No performance claims:** the page says profiles change settings and don't promise a specific FPS gain.

## Windows tweaks and managers

- **Database:** 228 tweaks (222 + 6 NVIDIA). Every tweak has a real implementation, detection, apply/revert, compatibility, risk, verification and restart info. The database tests enforce this.
- **Managers ported to Rust:** service startup type, startup apps (StartupApproved, the mechanism Task Manager uses), registry set/delete, BCD set/delete, power-plan switching, profile import/export and the diagnostics export.
- **Input validation:**
  - Service names are character-checked.
  - The registry editor is limited to HKCU/HKLM.
  - BCD uses an allow-list of timer, boot-menu and hypervisor elements; boot-device and path elements are refused.
  - Power plans are GUID-checked.
  - Startup toggles may only write to StartupApproved keys.
- **Shared safety path:** every manager write goes through the engine's `apply_adhoc`, which snapshots, verifies by reading back, honors Simulation mode and records the change in History for undo.

## Rust modules

| Module | Role |
|---|---|
| `src-tauri/engine` (`suprabbys-engine`) | Types, action handlers (registry, service, BCD, powercfg, scheduled task, PowerShell, AppX, **NVIDIA DRS**), conflicts, compatibility, snapshots/history, rollback, verification, irreversible gate |
| `engine/src/executors/windows.rs` | Real Windows executor (winreg, SCM, bcdedit, powercfg, PowerShell fallback) |
| `engine/src/executors/nvapi.rs` | Runtime-loaded `nvapi64.dll` (no vendored binary), DRS sessions serialized by a mutex |
| `engine/src/executors/simulation.rs` | Real reads with an in-memory write overlay; refuses unregistered scripts |
| `engine/src/executors/mock.rs` | Seeded mock system for tests |
| `engine/src/nvsettings.rs` | Catalogue of documented NVIDIA setting IDs and values |
| `src-tauri/src/backend.rs` | API dispatcher (the same contract as the Electron backend), settings, profiles, status |
| `src-tauri/src/backend/managers.rs` | Manual managers, import/export, diagnostics |
| `src-tauri/src/hardware.rs` | CPU (registry + `GetLogicalProcessorInformationEx`), memory (SMBIOS type 17), GPU, OS, board/BIOS, disks/NICs (one PowerShell query), recommendations |
| `src-tauri/src/monitor.rs` | PDH counters + `GlobalMemoryStatusEx`, 1 s loop with subscriber refcount, 300-sample history |
| `src-tauri/src/nvml.rs` | Runtime-loaded NVML (read-only) |
| `src-tauri/src/gpu.rs` | HAGS status |

PowerShell is used only where Windows has no reasonable native API, and those uses are documented next to the call: startup-folder listing, disk/NIC inventory, PowerShell-kind tweaks and restore points.

## Test results (final run)

| Check | Result |
|---|---|
| `npm run typecheck` | clean |
| `npx vitest run` | **541 passed** in 8 files: engine, parsers, hardware/monitor, tweak database and anti-cheat safety, profiles, backend, Spotlight search, UI integration (jsdom) |
| `cargo fmt --all --check` | clean |
| `cargo clippy --workspace --all-targets` | **0 warnings** |
| `cargo test --workspace` | **43 passed**: app 11 (dispatcher, simulated managers, power-plan parser, hardware/SMBIOS), engine unit 15, engine integration 17 |
| `npx tauri build` | release `suprabbys.exe` (8.7 MB) and `SUPRABBYS_0.1.0_x64-setup.exe` (2.55 MiB, NSIS) |
| Release smoke test | Launched with an empty `SUPRABBYS_DATA_DIR`: started in Simulation mode, window responsive, real CPU/GPU (NVML 50 °C / 25 W) and RAM telemetry, initial scan running at capture time (216 of 228 states in; 101 already applied on this PC from earlier manual configuration, 20 unsupported). Closed afterwards. |
| Browser preview | Dashboard, GPU, CPU & RAM, Gaming Profiles (Inspect), Tools and Spotlight (typo query → result → navigation) checked visually |

## Safety notes

- **Dev PC protection:** no tweak was applied to the development PC. Every test of the app used Simulation mode, the mock executor, or a scratch `SUPRABBYS_DATA_DIR`. The user's own settings (`%APPDATA%\SUPRABBYS\settings.json`, which is in Live mode) were never opened by a test build.
- **Read-only checks:** NVAPI and NVML were only read on this PC (driver version and current setting values). No driver setting was written.
- **Backend tests:** they assert that simulated registry writes and a simulated power-plan switch leave the real registry value and the real active power plan unchanged.
- **Benchmarking (Rust build):** the PresentMon port isn't done, so it returns "not available" instead of data. No FPS numbers are invented anywhere.

## Known issues and limitations

- **Not yet ported to Rust:**
  - Benchmarking: PresentMon capture, CSV import, the timer micro-benchmark and reports. The Tools → Benchmarking page reports this.
- **Elevation:** the Tauri app does not request administrator rights on launch; there is no `requireAdministrator` manifest yet. Without elevation, machine-wide changes fail, and the top bar shows a *Not elevated* badge. Run it as administrator to apply changes.
- **CPU temperature:** Windows has no supported user-mode API for it without a kernel driver, so it's shown as not available.
- **Browser preview** (`npm run dev:web`): it has no NVAPI, so NVIDIA settings appear as unsupported there. It is a demo of the UI only.
- **Spotlight focus in the preview pane:** in a backgrounded browser tab, focusing the input in `requestAnimationFrame` sometimes didn't stick. `autoFocus` was added as a second path.
- **Electron release (v0.1.0, published):** it still has the known simulation bug where tweaks sharing one PowerShell revert script can show each other's simulated state. It is fixed in the Rust engine, which records simulated effects per detect script, but not in the published Electron build.
- **Prettier:** the repo has no Prettier configuration, so `prettier --check` reports pre-existing style differences across files. It is not a project gate.

## Next steps

1. Port benchmarking (PresentMon runner, CSV parser, statistics) to Rust.
2. Decide on elevation: a `requireAdministrator` manifest or an on-demand elevated helper.
3. Release the Tauri build as v0.2.0 in SUPRABBYS-Releases once benchmarking is ported.
