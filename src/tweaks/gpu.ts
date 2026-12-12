import { defineTweaks, dword, ps, service, GFX_DRIVERS, HKLM } from './define';
import type { PowerShellAction } from '../engine/types';

const DWM = `${HKLM}\\SOFTWARE\\Microsoft\\Windows\\Dwm`;

// ───────────── PowerShell helpers ─────────────

/** PowerShell-provider path of the display adapter class key (see DISPLAY_CLASS in define.ts). */
const CLASS_PS = 'HKLM:\\SYSTEM\\CurrentControlSet\\Control\\Class\\{4d36e968-e325-11ce-bfc1-08002be10318}';

/**
 * Builds `$a` = adapter class subkeys (0000, 0001, ...) whose ProviderName/DriverDesc matches `vendorRegex`.
 * Each entry has `.Id` (subkey name) and `.Path` (PS path).
 */
const adapterEnum = (vendorRegex: string): string =>
  String.raw`$a=@(Get-ChildItem -LiteralPath '${CLASS_PS}' -EA SilentlyContinue | Where-Object { $_.PSChildName -match '^\d{4}$' } | ForEach-Object { $p=Get-ItemProperty -LiteralPath $_.PSPath -EA SilentlyContinue; if(([string]$p.ProviderName + ' ' + [string]$p.DriverDesc) -match '${vendorRegex}'){ [pscustomobject]@{Id=$_.PSChildName;Path=$_.PSPath} } })`;

/**
 * DWORD written to every matching adapter key. `detect` prints the common value ("1", "absent") when all adapters agree,
 * otherwise a per-adapter map ("0000=1;0001=absent"). `revert` accepts either form; `fallback` is used when no snapshot exists.
 */
const adapterDword = (opts: { label: string; vendorRegex: string; name: string; value: number; fallback?: string }): PowerShellAction => {
  const { label, vendorRegex, name, value, fallback } = opts;
  const en = adapterEnum(vendorRegex);
  return ps({
    label,
    detect: String.raw`${en}
if($a.Count -eq 0){ 'unsupported' } else {
  $v=@(foreach($i in $a){ $x=(Get-ItemProperty -LiteralPath $i.Path -Name '${name}' -EA SilentlyContinue).'${name}'; if($null -eq $x){ $i.Id + '=absent' } else { $i.Id + '=' + $x } })
  $u=@($v | ForEach-Object { $_.Split('=')[-1] } | Select-Object -Unique)
  if($u.Count -eq 1){ $u[0] } else { $v -join ';' }
}`,
    apply: String.raw`${en}
foreach($i in $a){ New-ItemProperty -LiteralPath $i.Path -Name '${name}' -Value ${value} -PropertyType DWord -Force | Out-Null }`,
    revert: String.raw`${en}
$prev=[string]$Previous; if(-not $prev){ $prev='${fallback ?? ''}' }
$m=@{}; $all=$null
if($prev -match '='){ foreach($e in $prev.Split(';')){ $kv=$e.Split('='); $m[$kv[0]]=$kv[1] } } else { $all=$prev }
foreach($i in $a){
  if($m.Count -gt 0){ $t=$m[$i.Id] } else { $t=$all }
  if(-not $t -or $t -eq 'unsupported'){ continue }
  if($t -eq 'absent'){ Remove-ItemProperty -LiteralPath $i.Path -Name '${name}' -EA SilentlyContinue }
  else { New-ItemProperty -LiteralPath $i.Path -Name '${name}' -Value ([int64]$t) -PropertyType DWord -Force | Out-Null }
}`,
    expected: String(value),
    unsupportedWhen: 'unsupported',
  });
};

/**
 * Edits one `Token=value;` pair inside HKCU\Software\Microsoft\DirectX\UserGpuPreferences\DirectXUserGlobalSettings
 * (the string behind Settings > Display > Graphics), leaving every other token intact. "absent" removes the token.
 */
const DX_KEY = 'HKCU:\\Software\\Microsoft\\DirectX\\UserGpuPreferences';
const dxSetBody = (token: string): string =>
  String.raw`$k='${DX_KEY}'; $n='DirectXUserGlobalSettings'
$s=[string](Get-ItemProperty -LiteralPath $k -Name $n -EA SilentlyContinue).$n
$parts=@($s.Split(';') | Where-Object { $_ -and $_ -notmatch '^${token}=' })
if($t -and $t -ne 'absent'){ $parts += '${token}=' + $t }
if(-not (Test-Path -LiteralPath $k)){ New-Item -Path $k -Force | Out-Null }
if($parts.Count -gt 0){ Set-ItemProperty -LiteralPath $k -Name $n -Value (($parts -join ';') + ';') -Type String } else { Remove-ItemProperty -LiteralPath $k -Name $n -EA SilentlyContinue }`;

const dxGlobalSetting = (label: string, token: string, value: string): PowerShellAction =>
  ps({
    label,
    detect: String.raw`$s=[string](Get-ItemProperty -LiteralPath '${DX_KEY}' -Name DirectXUserGlobalSettings -EA SilentlyContinue).DirectXUserGlobalSettings
$m=[regex]::Match($s,'(?:^|;)${token}=([^;]*)')
if($m.Success){ $m.Groups[1].Value } else { 'absent' }`,
    apply: `$t='${value}'\n${dxSetBody(token)}`,
    revert: `$t=[string]$Previous; if(-not $t){ $t='absent' }\n${dxSetBody(token)}`,
    expected: value,
  });

const NVIDIA = 'NVIDIA';
const AMD = 'Advanced Micro Devices|AMD|Radeon';

export default defineTweaks([
  // ───────────────────────── Scheduling ─────────────────────────
  {
    id: 'gpu.hags-enable',
    name: 'Enable Hardware-accelerated GPU scheduling (HAGS)',
    description: 'Lets the GPU\'s own scheduling processor manage its work queue instead of the CPU-side Windows scheduler.',
    technical:
      'With WDDM 2.7+ (Windows 10 2004) the graphics kernel (dxgkrnl) can offload most of its GPU context scheduling to a dedicated ' +
      'scheduler on the GPU. HwSchMode=2 turns this on, 1 turns it off; when absent Windows picks a default that depends on build and driver. ' +
      'It removes some CPU-side scheduling overhead and buffering, and it is a hard requirement for DLSS Frame Generation. Gains in ' +
      'average FPS are generally negligible; the value is ignored if the GPU/driver does not support it. Reboot required.',
    category: 'gpu',
    subcategory: 'Scheduling',
    impact: 'Medium',
    risk: 'Low',
    restart: 'Required',
    compatibility: {
      minBuild: 19041,
      note: 'Needs driver support: NVIDIA GTX 10-series+ (451.48+), AMD RX 5000+ (recent Adrenalin), Intel Arc',
    },
    tags: ['Recommended', 'Gaming', 'Latency', 'Requires restart'],
    actions: [dword(GFX_DRIVERS, 'HwSchMode', 2, null)],
    conflicts: ['gpu.hags-disable'],
    references: ['https://devblogs.microsoft.com/directx/hardware-accelerated-gpu-scheduling/'],
  },
  {
    id: 'gpu.hags-disable',
    name: 'Disable Hardware-accelerated GPU scheduling (HAGS)',
    description: 'Forces the classic CPU-side GPU scheduler — a troubleshooting option for stutter seen with some drivers or capture tools.',
    technical:
      'HwSchMode=1 keeps context scheduling in dxgkrnl on the CPU even when the GPU supports HAGS. Some driver versions and older capture/' +
      'streaming software have shown stutter or instability with HAGS on, and disabling it is the standard workaround. It disables DLSS ' +
      'Frame Generation and may slightly increase CPU-side scheduling overhead. Mutually exclusive with enabling HAGS. Reboot required.',
    category: 'gpu',
    subcategory: 'Scheduling',
    impact: 'Low',
    risk: 'Low',
    restart: 'Required',
    compatibility: { minBuild: 19041 },
    tags: ['Potentially conflicting', 'Requires restart'],
    actions: [dword(GFX_DRIVERS, 'HwSchMode', 1, null)],
    conflicts: ['gpu.hags-enable'],
    warning: 'DLSS Frame Generation requires HAGS and will be unavailable while this is applied.',
    references: ['https://devblogs.microsoft.com/directx/hardware-accelerated-gpu-scheduling/'],
  },

  // ───────────────────────── Presentation ─────────────────────────
  {
    id: 'gpu.windowed-game-optimizations',
    name: 'Optimizations for windowed games',
    description: 'Upgrades legacy DirectX 10/11 windowed and borderless games to the flip presentation model.',
    technical:
      'Older DX10/11 titles often present with the "blt" (copy) model in windowed/borderless mode, which forces DWM to compose an extra ' +
      'copy and blocks VRR and Auto HDR. SwapEffectUpgradeEnable=1 in DirectXUserGlobalSettings makes DXGI transparently upgrade them to ' +
      'flip-model swap chains, lowering presentation latency and enabling independent flip / VRR in borderless windows. Off by default; a ' +
      'small number of old games can misbehave and can be excluded per-app in Settings > Display > Graphics. Only this token is edited; other ' +
      'per-user graphics settings are preserved.',
    category: 'gpu',
    subcategory: 'Presentation',
    impact: 'Medium',
    risk: 'Low',
    restart: 'None',
    compatibility: { os: ['win11'], minBuild: 22621, note: 'Windows 11 22H2+' },
    tags: ['Recommended', 'Gaming', 'Latency'],
    actions: [dxGlobalSetting('DirectXUserGlobalSettings: SwapEffectUpgradeEnable=1', 'SwapEffectUpgradeEnable', '1')],
  },
  {
    id: 'gpu.vrr-optimizations',
    name: 'Variable refresh rate for games without native VRR',
    description: 'Lets Windows apply VRR (G-SYNC Compatible / FreeSync) to DirectX 11 games that do not support it natively.',
    technical:
      'VRROptimizeEnable=1 in DirectXUserGlobalSettings is the "Variable refresh rate" toggle under Graphics settings. DX11 games running ' +
      'in fullscreen or borderless that never request VRR themselves get it applied by the OS, removing tearing/judder between frame rate and ' +
      'refresh rate without V-Sync\'s added latency. Requires a VRR-capable display with VRR enabled in the GPU driver; it does nothing ' +
      'otherwise. Native VRR support in the game is unaffected. Only this token is edited.',
    category: 'gpu',
    subcategory: 'Presentation',
    impact: 'Low',
    risk: 'Low',
    restart: 'None',
    compatibility: { minBuild: 18362, note: 'Requires a VRR (G-SYNC Compatible / FreeSync / Adaptive-Sync) display and WDDM 2.6+ driver' },
    tags: ['Gaming', 'Hardware-specific'],
    actions: [dxGlobalSetting('DirectXUserGlobalSettings: VRROptimizeEnable=1', 'VRROptimizeEnable', '1')],
    references: ['https://devblogs.microsoft.com/directx/os-variable-refresh-rate/'],
  },
  {
    id: 'gpu.disable-mpo',
    name: 'Disable Multiplane Overlay (MPO)',
    description: 'Workaround for flicker, black screens and stutter on some driver/monitor combinations caused by multiplane overlays.',
    technical:
      'MPO lets DWM scan out several planes (e.g. a video or game swap chain over the desktop) directly from hardware instead of composing ' +
      'them, which normally saves power and latency. Some NVIDIA/AMD driver versions — especially with mixed refresh-rate multi-monitor setups — ' +
      'flicker, stutter or black-screen with it, and NVIDIA\'s own support article recommends OverlayTestMode=5 as a workaround. This is a ' +
      'fix for a symptom, not a performance gain: disabling MPO can increase DWM work and power. Reports suggest some recent Windows 11 builds ' +
      'ignore the value; verify the symptom actually changes.',
    category: 'gpu',
    subcategory: 'Presentation',
    impact: 'Experimental',
    risk: 'Low',
    restart: 'Required',
    compatibility: {},
    tags: ['Experimental', 'Requires restart'],
    actions: [dword(DWM, 'OverlayTestMode', 5, null)],
    warning: 'Only apply if you see flicker, black flashes or desktop stutter. It does not raise FPS.',
    references: ['https://nvidia.custhelp.com/app/answers/detail/a_id/5157'],
  },

  // ───────────────────────── Stability ─────────────────────────
  {
    id: 'gpu.tdr-delay',
    name: 'Increase GPU timeout (TdrDelay 8 s)',
    description: 'Gives the GPU 8 seconds instead of 2 before Windows resets the driver — avoids false "driver stopped responding" resets.',
    technical:
      'Timeout Detection and Recovery resets the display driver when a GPU preemption request is not honored within TdrDelay seconds ' +
      '(default 2, value absent). Heavy shader compilation, very long compute dispatches, or GPU-accelerated renderers can legitimately ' +
      'exceed that and get reset. 8 s avoids those false positives. This is a stability setting, not a performance one: a genuine GPU hang ' +
      'will now freeze the screen for up to 8 s before recovery. TdrLevel (which can disable recovery entirely) is intentionally not changed.',
    category: 'gpu',
    subcategory: 'Stability',
    impact: 'Low',
    risk: 'Low',
    restart: 'Required',
    compatibility: {},
    tags: ['Requires restart'],
    actions: [dword(GFX_DRIVERS, 'TdrDelay', 8, null)],
    references: ['https://learn.microsoft.com/en-us/windows-hardware/drivers/display/tdr-registry-keys'],
  },

  // ───────────────────────── NVIDIA ─────────────────────────
  {
    id: 'gpu.nvidia-disable-telemetry-tasks',
    name: 'NVIDIA: disable telemetry/crash-report scheduled tasks',
    description: 'Disables the NvTm* scheduled tasks the NVIDIA driver installs for telemetry and crash reporting.',
    technical:
      'NVIDIA driver packages register scheduled tasks named NvTmRep_CrashReport*_{GUID}, NvTmRepOnLogon_* and (on older drivers) NvTmMon_* ' +
      'that run NVIDIA\'s telemetry/crash-report uploaders at logon and on timers. Disabling them stops these background launches; it does not ' +
      'affect rendering, the control panel or driver updates. Tasks are matched by name prefix because the GUID suffix is part of the name. ' +
      'Reported as unsupported when no such tasks exist. A driver reinstall may re-enable them.',
    category: 'gpu',
    subcategory: 'NVIDIA',
    impact: 'Low',
    risk: 'Low',
    restart: 'None',
    compatibility: { gpuVendor: ['nvidia'] },
    tags: ['Hardware-specific', 'Privacy'],
    actions: [
      ps({
        label: 'Disable scheduled tasks matching NvTm*',
        detect:
          "$t=@(Get-ScheduledTask -EA SilentlyContinue | Where-Object { $_.TaskName -like 'NvTm*' })\n" +
          "if($t.Count -eq 0){ 'unsupported' } elseif(@($t | Where-Object { $_.State -ne 'Disabled' }).Count -eq 0){ 'disabled' } else { 'enabled' }",
        apply: "Get-ScheduledTask -EA SilentlyContinue | Where-Object { $_.TaskName -like 'NvTm*' } | Disable-ScheduledTask -EA SilentlyContinue | Out-Null",
        revert:
          "if($Previous -ne 'disabled' -and $Previous -ne 'unsupported'){ Get-ScheduledTask -EA SilentlyContinue | Where-Object { $_.TaskName -like 'NvTm*' } | Enable-ScheduledTask -EA SilentlyContinue | Out-Null }",
        expected: 'disabled',
        unsupportedWhen: 'unsupported',
      }),
    ],
  },
  {
    id: 'gpu.nvidia-disable-telemetry-container',
    name: 'NVIDIA: disable Telemetry Container service',
    description: 'Disables the NvTelemetryContainer service shipped with older NVIDIA drivers / GeForce Experience.',
    technical:
      'NvTelemetryContainer hosts NVIDIA\'s telemetry plugins and runs permanently as an automatic service on drivers that include it. It ' +
      'plays no role in rendering or the NVIDIA control panel. Current drivers no longer install it, in which case the tweak reports as ' +
      'unsupported. Do not confuse with NVDisplay.ContainerLocalSystem, which the control panel needs and is left untouched.',
    category: 'gpu',
    subcategory: 'NVIDIA',
    impact: 'Low',
    risk: 'Low',
    restart: 'None',
    compatibility: { gpuVendor: ['nvidia'], note: 'Only present on older driver packages' },
    tags: ['Hardware-specific', 'Privacy'],
    actions: [service('NvTelemetryContainer', 'Disabled', 'Automatic')],
  },
  {
    id: 'gpu.nvidia-disable-dynamic-pstate',
    name: 'NVIDIA: disable dynamic P-states (lock to P0)',
    description: 'Keeps the GPU in its highest performance state instead of downclocking between loads.',
    technical:
      'DisableDynamicPstate=1 in the NVIDIA adapter\'s class key makes nvlddmkm stop switching performance states, so memory and core ' +
      'clocks stay at P0 even on the desktop. This removes clock ramp-up after idle (sometimes visible as a stutter when a game scene ' +
      'suddenly gets heavy) at the cost of much higher idle power, heat and fan noise. It is undocumented by NVIDIA; the supported route is ' +
      '"Power management mode: Prefer maximum performance" per game in the NVIDIA Control Panel, which should be tried first. Applied to every ' +
      'NVIDIA adapter key; removed again on revert.',
    category: 'gpu',
    subcategory: 'NVIDIA',
    impact: 'Experimental',
    risk: 'Moderate',
    restart: 'Required',
    compatibility: { gpuVendor: ['nvidia'], desktopOnly: true },
    tags: ['Experimental', 'Advanced', 'Hardware-specific', 'Laptop caution', 'Requires restart'],
    actions: [
      adapterDword({ label: 'NVIDIA adapter keys: DisableDynamicPstate=1', vendorRegex: NVIDIA, name: 'DisableDynamicPstate', value: 1, fallback: 'absent' }),
    ],
    warning: 'GPU idles at full clocks: higher power draw, temperatures and fan noise. Not for laptops.',
  },

  // ───────────────────────── AMD ─────────────────────────
  {
    id: 'gpu.amd-disable-ulps',
    name: 'AMD: disable Ultra Low Power State (ULPS)',
    description: 'Stops the AMD driver from powering down secondary/idle Radeon GPUs into Ultra Low Power State.',
    technical:
      'EnableUlps (default 1, written by the Adrenalin driver into each adapter class key) lets the driver almost fully power off a GPU ' +
      'that is not driving a display — the secondary GPU in CrossFire or the dGPU in some hybrid setups. Waking from ULPS adds latency and ' +
      'is a known cause of black screens, failed wake-ups and broken overclock profiles with third-party tools. On a single desktop GPU ' +
      'driving the monitor the effect is minimal. Disabling increases idle power, notably on laptops.',
    category: 'gpu',
    subcategory: 'AMD',
    impact: 'Low',
    risk: 'Low',
    restart: 'Required',
    compatibility: { gpuVendor: ['amd'] },
    tags: ['Hardware-specific', 'Laptop caution', 'Requires restart'],
    actions: [adapterDword({ label: 'AMD adapter keys: EnableUlps=0', vendorRegex: AMD, name: 'EnableUlps', value: 0, fallback: '1' })],
  },
]);
