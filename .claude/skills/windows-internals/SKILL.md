---
name: windows-internals
description: Reference for the Windows subsystems SUPRABBYS tweaks touch — registry hives and policy keys, service control, BCD, power framework (powercfg GUIDs), scheduled tasks, AppX, MMCSS, timer resolution, and which operations need elevation. Use when adding or reviewing a tweak, writing a detect/apply/revert script, or debugging why a read or write fails on a real system.
---

# Windows internals for SUPRABBYS

Read this before writing any `TweakAction`. Every fact here is one the engine relies on.

## Registry

- Paths in the code are written `HKLM\...` / `HKCU\...` (reg.exe style). `parseRegQuery` expects reg.exe output: 4-space separators, `(Default)` for the unnamed value.
- **Policies beat preferences.** `HKLM\SOFTWARE\Policies\...` overrides user-level settings and is what Group Policy writes. Prefer the documented policy value when one exists (e.g. `AllowTelemetry`, `DisableWindowsConsumerFeatures`), and cite the ADMX/CSP reference in `references`.
- HKLM writes need elevation; HKCU writes do not. HKCU applies to the *current* user only — say so in the description.
- Some values are read once at boot (`Session Manager\Memory Management`, `PriorityControl`) → `restart: 'Required'`. Explorer reads most `Explorer\Advanced` values at start → `restart: 'Recommended'` and say in the description that signing out or restarting Explorer is enough.
- A value that does not exist means "Windows default". Model that with `defaultValue: null` so rollback without a snapshot deletes the value instead of inventing one.
- Per-device keys (`Control\Class\{guid}\000N`, `Enum\PCI\...\Device Parameters`) must be enumerated by a PowerShell action, never hard-coded.

## Services

- Start types: `Boot`(0) `System`(1) `Automatic`(2) `Manual`(3) `Disabled`(4); delayed auto = 2 + `DelayedAutostart=1`. `sc qc` shows `AUTO_START (DELAYED)`; `parseScQc` handles it.
- `sc config <name> start= disabled` (space after `=` is mandatory). Changing a service needs elevation.
- Never disable: RpcSs, DcomLaunch, LSM, Winmgmt, EventLog, Audiosrv, Dhcp, Dnscache, NSI, BFE, MpsSvc, CryptSvc, SamSs, Schedule, ProfSvc, Power, PlugPlay, BrokerInfrastructure, StateRepository, TrustedInstaller. The service manager flags these as "Core".
- Per-user services (`*_xxxxx` suffix, e.g. `CDPUserSvc_1a2b3`) must be changed on the template (`CDPUserSvc`) and only take effect at next sign-in.
- Protected services (WinDefend, Sense, WdNisSvc) refuse changes even as admin — don't ship tweaks for them.

## BCD (bcdedit)

- `bcdedit /enum {current}` requires elevation. Unelevated reads fail → the engine reports **Unknown**, never Unsupported.
- Elements on `{current}`: `useplatformclock`, `useplatformtick`, `disabledynamictick`, `tscsyncpolicy`, `x2apicpolicy`, `hypervisorlaunchtype`, `nx`, `quietboot`, `bootux`, `bootlog`, `bootmenupolicy`. `timeout` belongs to `{bootmgr}`.
- Removing a value (`/deletevalue`) restores the default; prefer that over setting the "default" explicitly.
- Never touch `device`, `osdevice`, `path`, `systemroot`, `resumeobject`, `recoverysequence`. The manual BCD page has an allow-list (`BCD_EDITABLE` in `src/backend/backend.ts`).
- BitLocker: changing boot configuration can trigger recovery-key entry. Mention it in `warning`.

## Power framework

- `powercfg /qh SCHEME_CURRENT <SUB> <SETTING>` shows hidden settings; the last two hex values are AC and DC (`parsePowerQuery`).
- Writes: `/setacvalueindex` and `/setdcvalueindex` then `/setactive SCHEME_CURRENT`. Omit DC unless the tweak intends to change battery behaviour (`powercfg()` helper: `dc` undefined → AC only).
- Hidden settings need `-attributes <SUB> <SETTING> -ATTRIB_HIDE` (`unhide: true`).
- Common GUID aliases: `SUB_PROCESSOR`, `PROCTHROTTLEMIN`, `CPMINCORES`, `PERFBOOSTMODE`, `PERFEPP`, `SUB_DISK`/`DISKIDLE`, `SUB_USB`, `SUB_PCIEXPRESS`/`ASPM`.
- Settings apply to the *active* plan only. Switching plans later loses them; say so.

## Scheduled tasks

- `Get-ScheduledTask -TaskPath '\Microsoft\Windows\X\' -TaskName Y`; `Disable-ScheduledTask` needs elevation for system tasks.
- Missing task → `supported: false` ("Task not present"), not an error. Tasks differ between builds.

## AppX

- `Get-AppxPackage <name>` (current user), `Remove-AppxPackage`. Removal is **irreversible** from SUPRABBYS's point of view (reinstall via Store). The engine refuses without `confirmIrreversible`.
- Never remove frameworks (`Microsoft.VCLibs`, `Microsoft.NET.Native.*`, `Microsoft.UI.Xaml`), Store, StorePurchaseApp, DesktopAppInstaller, SecHealthUI, ShellExperienceHost, StartMenuExperienceHost.

## Scheduling, MMCSS, timers

- `Win32PrioritySeparation` (PriorityControl): bit fields for quantum length, fixed/variable and foreground boost. 0x26 = 38 = short, variable, 3× boost (Windows client default is 2).
- MMCSS: `...\Multimedia\SystemProfile\SystemResponsiveness` (default 20; 10 is the minimum enforced value — lower values are clamped), `Tasks\Games` priorities.
- Timer resolution: since Windows 10 2004 a process's `timeBeginPeriod` request no longer raises resolution for other processes. `GlobalTimerResolutionRequests=1` (Windows 11 / Server 2022+) restores the global behaviour. Measure with the Benchmarking "Timer Precision Test".

## Elevation matrix

| Operation | Needs admin |
|---|---|
| HKCU read/write | no |
| HKLM read | usually no |
| HKLM write, services, powercfg write, bcdedit (any), DISM, Get-MmAgent, Get-MpPreference, optional features | **yes** |
| Get-NetAdapterAdvancedProperty read | no (write: yes) |

When a probe needs elevation, an unelevated detection must end as `Unknown` with the reason. `TweakEngine.detect` enforces this for `powershell` and `bcd` actions.
