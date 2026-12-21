<p align="center">
  <img src="docs/images/banner.jpg" alt="SUPRABBYS — Your PC. Your performance." width="100%">
</p>

<h3 align="center">The Windows gaming optimizer that shows its work.</h3>

<p align="center">
  Every change explained before it happens. Every change verified after. Every change undoable in one click.<br>
  And instead of promising FPS, it <b>measures</b> it.
</p>

<p align="center">
  <img src="https://img.shields.io/badge/Windows-10%20%7C%2011-0078D4?logo=windows&logoColor=white" alt="Windows 10 | 11">
  <img src="https://img.shields.io/badge/built%20with-Rust%20%2B%20Tauri-dea584?logo=rust&logoColor=white" alt="Rust + Tauri">
  <img src="https://img.shields.io/badge/optimizations-228-5b8cff" alt="228 optimizations">
  <img src="https://img.shields.io/badge/version-2.0.0-7c5cff" alt="Version 2.0.0">
</p>

<p align="center">
  <img src="docs/images/overview.jpg" alt="SUPRABBYS overview with live CPU, GPU and memory monitoring" width="100%">
</p>

## Why SUPRABBYS

Most "FPS boosters" flip hundreds of registry values and hope for the best. You can't see what changed, you can't tell whether it helped, and you can't easily undo it.

SUPRABBYS does the opposite:

- 🔍 **You see everything.** Each of the 228 optimizations comes with what it does, why, the exact values it writes, its risk, and whether it needs a restart.
- 🧪 **Try it safely first.** The app starts in **Simulation mode**. It reads your real system, but nothing is written until you switch to Live mode yourself.
- ↩️ **One-click undo.** Before any change, the old value is saved. Undo a single tweak, a whole profile, or everything.
- 📈 **Proof, not promises.** Record your game before and after, and SUPRABBYS tells you whether the difference is real or just noise.
- 🛡️ **Plays nice with anti-cheat.** It never touches TPM or Secure Boot, and it always warns before anything that FACEIT or Vanguard care about.

## Features

### ⚡ Affinity Lab: find the best CPU cores for your game
Runs your game on different sets of CPU cores, measures each one several times, and only keeps a set if it's *measurably* better than the Windows default. The winner is saved per game and applied automatically when the game starts.

<img src="docs/images/affinity-lab.jpg" alt="Affinity Lab: core selection and saved per-game settings" width="100%">

### 📊 Real benchmarks, with an honest verdict
Records frame times straight from Windows (the same mechanism PresentMon uses). Nothing is injected into your game. You get average FPS, 1% and 0.1% lows and frame-time percentiles, plus a verdict that accounts for run-to-run noise: *Measurably better*, *No real difference* or *Measurably worse*. It also imports PresentMon and CapFrameX CSVs, and exports runs to CSV, JSON or HTML.

<img src="docs/images/benchmark.jpg" alt="Benchmark comparison with confidence rating" width="100%">

### 🎮 Profiles you can actually read
**Maximum Gaming Performance**, **Competitive Gaming**, **Low Latency**, **Windows Debloat**, **Balanced**, **Maximum Responsiveness**, **Privacy & Quiet Background**, or build your own. Open any profile to see every change it would make, switch individual settings off, then review the exact registry and system changes before you apply anything.

<img src="docs/images/profile-review.jpg" alt="Profile review listing every change before it is applied" width="100%">

### 🧠 CPU Tuning
Live per-core load and clocks, a built-in CPU benchmark (single core, all threads, scaling), memory details, and a clear breakdown of what can and can't be tuned on *your* CPU.

<img src="docs/images/cpu.jpg" alt="CPU Tuning: per-core clocks, load and CPU benchmark" width="100%">

### 🔎 Spotlight search
Press **Ctrl+K** to search every optimization, NVIDIA setting, profile, tool and page. It tolerates typos.

<img src="docs/images/spotlight.jpg" alt="Spotlight search" width="100%">

### And more
- **NVIDIA driver settings** through NVIDIA's documented driver-settings interface, plus live GPU telemetry.
- **Hardware-aware:** detects your CPU, GPU, driver, RAM, motherboard, storage, network adapters and Windows build, and only offers what fits.
- **Tools:** history with rollback, startup apps, services, registry, boot configuration and diagnostics.
- **Liquid Glass interface** with light and dark themes and full keyboard shortcuts (press `?`).
- **Administrator rights only when needed.** Privileged work runs in a small separate helper with a fixed list of allowed actions.

## How it keeps your PC safe

| | |
|---|---|
| **Simulation first** | Real reads; changes stay in memory until you choose Live mode |
| **Snapshot before writing** | Previous values are saved before the first change |
| **Read-back check** | A tweak only counts as applied if every value reads back correctly |
| **Atomic rollback** | If any step of a tweak fails, its earlier steps are undone |
| **Confirmation** | Required for Live mode, batches, high-risk and irreversible items; conflicting tweaks are blocked |
| **Restore point** | Requested before live batches (Windows allows one per 24 hours) |
| **Hard limits** | Never changes BIOS or firmware, never overclocks, never touches GPU clocks, voltages, power limits or fan curves |

> Profiles change settings. They don't promise a specific FPS gain, because no honest tool can. That's why the benchmark is built in: measure before and after on your own PC.

## Getting started

There's no packaged installer for 2.0 yet, so build it from source. You need Windows 10 or 11, [Node.js](https://nodejs.org) and the [Rust toolchain](https://rustup.rs).

```powershell
git clone https://github.com/typeshttwe-cmd/SUPRABBYS-Optimizer.git
cd SUPRABBYS-Optimizer
npm install
npx tauri build --no-bundle    # app: src-tauri\target\release\suprabbys.exe
```

Run `suprabbys.exe`. It opens in Simulation mode, so you can explore everything safely. To apply changes for real, go to **Settings → Live mode**. Windows asks for permission the first time a change needs administrator rights.

<details>
<summary><b>For developers</b></summary>

```powershell
npx tauri dev                  # app with hot reload
npm run dev:web                # browser preview on http://localhost:5199 (demo data, mock system)
npm test                       # frontend, backend and UI tests
npm run export:data            # TypeScript tweak database → src-tauri/data/*.json
cd src-tauri; cargo test --workspace; cargo clippy --workspace --all-targets
```

Set `SUPRABBYS_DATA_DIR` to a scratch folder to test with fresh settings. Otherwise the app uses `%APPDATA%\SUPRABBYS`, where settings, history, profiles and benchmark runs are stored as JSON. History is what undo relies on, so keep it.

```
src/tweaks      the tweak database (pure data), one file per category
src/profiles    built-in profiles
src/renderer    React UI
src/backend     the API contract the UI calls; it never touches the system directly
src-tauri       Rust: engine crate (actions, executors, NVIDIA driver settings, snapshots,
                rollback) and the Tauri app (frame capture, Affinity Lab, monitor, helper)
electron        the earlier Electron build (v0.1.0)
tests           engine, database, profiles, backend and UI tests
```
</details>

## Disclaimer

System tweaks can have side effects. Read each tweak's risk and warning, start with the Recommended set, benchmark before and after, and keep backups. SUPRABBYS writes NVIDIA driver settings only with documented values, and every change can be undone from History.
