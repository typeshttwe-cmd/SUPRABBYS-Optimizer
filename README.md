# SUPRABBYS

A Windows 10/11 gaming optimization suite that only ships **real, documented** tweaks, shows exactly what each one changes, verifies every write by reading it back, and can undo all of it.

- **222 tweaks** across 14 categories. Each has an ID, description, technical explanation, impact, risk, compatibility, restart requirement, exact changes, verification method, rollback instructions and labels.
- **Simulation mode by default.** It reads the real system and keeps every change in memory. Nothing is written until you deliberately switch to Live mode.
- **Snapshots before every change**, atomic per-tweak rollback, batch and global revert, an optional System Restore point.
- **Hardware-aware**: detects CPU/GPU/driver/RAM/board/storage/NICs/Windows build and gates vendor-specific tweaks.
- **Measure, don't guess**: PresentMon capture/CSV import, avg FPS, 1%/0.1% lows, frame-time percentiles, latency, and noise-aware baseline-vs-after comparison. No invented FPS claims anywhere.

## Pages

Dashboard (live monitor, status, recommendations) · Quick Optimize · CPU · GPU · RAM · Storage · USB & Peripherals · Power Management (plan switcher) · Gaming · Input Latency · Network · Windows · Services (curated + full manager) · Debloat · Boot · Startup Manager · Registry editor · BCD editor · Advanced Tweaks · Diagnostics · Benchmarking · Profiles · History · Settings. Press **Ctrl+K** to search any page or tweak.

## Getting started

```powershell
npm install
npm run dev        # Electron app with hot reload
npm run dev:web    # browser preview on http://localhost:5199 (demo data, mock system)
npm test           # unit, integration, backend and UI tests
npm run build      # typecheck + renderer + main/preload bundles
npm run dist       # Windows installer + portable build (requires administrator at runtime)
```

To apply changes for real, run the packaged app **as administrator**, open Settings, and switch to **Live mode** (it asks for confirmation). Without elevation, machine-wide reads and writes (HKLM, services, BCD, power, DISM) fail. Detection then reports those tweaks as *Unknown — requires administrator*.

## Safety model

| Layer | What it does |
|---|---|
| Simulation executor | Real reads; writes go to an in-memory overlay; unregistered PowerShell is refused |
| Write-ahead snapshot | Previous values are persisted before the first write |
| Read-back verification | A tweak is "Applied" only if every value reads back as intended |
| Atomic rollback | Any failed action restores the tweak's earlier actions |
| Already-applied skip | Nothing is re-applied or re-recorded |
| Confirmation | Live mode, multi-tweak batches, High-risk and Irreversible items, conflicts (blocked) |
| Irreversible gate | AppX removal requires explicit confirmation |
| Allow-lists | BCD elements/values, power-plan GUIDs, core-service warning |
| Restore point | Requested before live batches (Windows limits this to one per 24 h) |

## Architecture

```
src/engine      TweakEngine, action handlers, executors (Windows / Simulation / Mock), parsers,
                hardware detection, live monitor, benchmark statistics, conflicts, compatibility
src/tweaks      the tweak database (pure data), one file per category
src/profiles    built-in profiles
src/backend     SuprabbysApi contract + Backend (shared by Electron main and the browser preview)
src/node        Node platform: JSON stores, PresentMon runner, dialogs
electron        main process (IPC whitelist, sandboxed renderer) and preload bridge
src/renderer    React UI (zustand store, pages, components)
tests           engine, parsers, hardware/monitor, database, profiles, backend, UI (jsdom)
.claude/skills  windows-internals, tweak-engineering, rollback-engineering,
                performance-benchmarking, hardware-optimization
```

The UI never touches the system directly. It calls the `SuprabbysApi` contract, which runs over IPC in Electron or in-process against a mock system in the browser preview.

## Data

Settings, history, profiles and benchmark runs are stored as JSON in the app's user-data folder (`%APPDATA%\SUPRABBYS`). History is the rollback source of truth, so keep it if you plan to revert later.

## Disclaimer

System tweaks can have side effects. Read each tweak's risk and warning, prefer the Recommended set, benchmark before and after, and keep backups. SUPRABBYS does not modify GPU driver profiles, firmware or BIOS settings.
