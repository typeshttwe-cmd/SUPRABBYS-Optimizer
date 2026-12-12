---
name: hardware-optimization
description: Hardware-aware guidance for SUPRABBYS — how hardware is detected (CIM/registry/nvidia-smi), how the SystemProfile gates tweak compatibility, vendor-specific (NVIDIA/AMD/Intel, hybrid CPU, laptop, HDD/SSD, Wi-Fi) rules, and which hardware facts outweigh any software tweak. Use when changing src/engine/hardware.ts or compat.ts, adding vendor-specific tweaks, or writing recommendations.
---

# Hardware optimization

## Detection (src/engine/hardware.ts)

`HARDWARE_SCRIPT` is one read-only PowerShell/CIM script that returns JSON. `parseHardware` is pure and unit-tested against `tests/fixtures/hardware-raw.json` (a real capture with anonymized MACs).

| Field | Source |
|---|---|
| CPU name, vendor, cores/threads, base clock, L3 | `Win32_Processor` |
| Hybrid (P/E cores) | heuristic: Intel 12th-gen+ or Core Ultra name and threads < 2 × cores; `false` for non-Intel, `null` when unknown |
| GPUs, driver | `Win32_VideoController`; VRAM from `Control\Class\{4d36e968…}\HardwareInformation.qwMemorySize` (`AdapterRAM` caps at 4 GB) |
| NVIDIA driver version | derived from the Windows driver version (`32.0.15.6147` → `561.47`): last 5 digits |
| RAM modules, speed vs configured speed | `Win32_PhysicalMemory` (`Speed`, `ConfiguredClockSpeed`) |
| Channels | guessed from module count/slots → `channelsGuess` (labelled as a guess) |
| Board, BIOS | `Win32_BaseBoard`, `Win32_BIOS` |
| Disks, system disk | `Get-PhysicalDisk` + `Get-Partition -DriveLetter C` |
| NICs | `Get-NetAdapter -Physical` (wireless from `NdisPhysicalMedium`) |
| OS edition/build/UBR/display version | `Win32_OperatingSystem` + `CurrentVersion` key |
| Battery, admin, hypervisor | `Win32_Battery`, `WindowsPrincipal.IsInRole(Administrator)`, `HypervisorPresent` |

Never add detection that writes, loads a driver, or calls the network.

## Compatibility gating (src/engine/compat.ts)

`profileFromHardware` → `SystemProfile { os, build, cpuVendor, gpuVendors, hasBattery, systemDiskSsd, isAdmin }`. `checkCompatibility(tweak.compatibility, profile)`:

- `os`, `minBuild`, `maxBuild`, `gpuVendor`, `cpuVendor`, `requiresSsd` → **hard** incompatibility: the tweak shows *Unsupported* and the engine refuses to apply it.
- `desktopOnly` → **soft** caution on laptops (applies, with a warning), combined with the `Laptop caution` tag.
- Unknown profile (hardware detection failed) → nothing is excluded; detection results decide.
- Not elevated → probes that need admin report *Unknown*, never *Unsupported*.

## Vendor rules

- **NVIDIA**: driver-level settings live in the driver profile database (NVAPI / Control Panel), which SUPRABBYS does not modify. Only documented OS-side items ship (HAGS, MPO, telemetry tasks/container). Low-latency mode, Reflex and max-frame-rate are per-game driver or in-game settings; point users there.
- **AMD**: ULPS (`EnableUlps` under the display class key) for multi-GPU or idle-clock issues. Anti-Lag/Chill are driver features (Adrenalin).
- **Intel hybrid CPUs**: Thread Director depends on Windows 11 scheduling and the power plan's heterogeneous policy. Disabling power throttling keeps background work off E-cores. Never ship "disable E-cores" (a BIOS feature).
- **AMD Ryzen**: the "AMD Ryzen Balanced" plan is obsolete on Windows 11. The chipset driver's CPPC preferred-core support matters more than any registry value.
- **Laptops**: anything that disables idle states, parking, ASPM, USB suspend or Wi-Fi power saving costs battery and raises heat → tag `Laptop caution` and keep it out of the Balanced profile (test-enforced).
- **HDD system disk**: keep SysMain/prefetch on. **SSD**: never ship "disable TRIM" or defrag-schedule hacks. Windows already sends ReTrim to SSDs.

## Facts that outweigh any tweak (surfaced as recommendations)

1. **Single-channel memory** → add a matched module (large effect on CPU-bound frame times).
2. **RAM below rated speed** → enable XMP/EXPO in BIOS (firmware; SUPRABBYS cannot change it).
3. **Windows on an HDD** → move to an SSD.
4. **Wi-Fi only** → wired Ethernet for online games.
5. **Not elevated** → most system tweaks can't apply.

Plus informational notes for laptops, NVIDIA/AMD GPUs and hybrid CPUs. Recommendations are factual observations with no performance numbers (`recommendationsFor`). Driver and BIOS age are not checked yet. Adding that needs a vendor version source; never guess at what counts as "latest".
