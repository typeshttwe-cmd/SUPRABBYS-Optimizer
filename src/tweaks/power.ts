import type { PowerCfgAction } from '../engine/types';
import { defineTweaks, dword, powercfg, ps } from './define';

const POWER = 'HKLM\\SYSTEM\\CurrentControlSet\\Control\\Power';
const SUB_WIFI = '19cbb8fa-5279-450e-9fac-8a3d5fedd0c1';
const WIFI_POWER_SAVING = '12bbebe6-58d6-4636-95bb-3217ef867c1a';

const ULTIMATE_TEMPLATE = 'e9a42b02-d5df-448d-aa00-03f14749eb61';
/** Fixed GUID for SUPRABBYS' copy of the Ultimate Performance template, so detect/revert are deterministic. */
const ULTIMATE_COPY = '5b0c3a7e-91d4-4f2a-b6e8-2c7d9f1a4e63';
const HIGH_PERFORMANCE = '8c5e7fda-e8bf-4a96-9a85-a6e23a8c635c';

/** Prints the active power scheme GUID, lowercase (language-independent). */
const ACTIVE_SCHEME_DETECT =
  "$o = powercfg /getactivescheme\n" +
  "if (\"$o\" -match '([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})') { $Matches[1].ToLower() } else { 'unknown' }";

/** AC-only power setting (leaves the battery value untouched). */
const acOnly = (subgroup: string, setting: string, ac: number, defaultAc?: number): PowerCfgAction => ({
  kind: 'powercfg',
  subgroup,
  setting,
  ac,
  ...(defaultAc === undefined ? {} : { defaultAc }),
});

const PLAN_WARNING =
  'Power-plan settings from other tweaks (CPU parking, minimum state, boost mode, EPP...) are stored per plan. Switch the plan first, then apply those tweaks so they land on the active plan.';

const PPM_REF = 'https://learn.microsoft.com/en-us/windows-hardware/customize/power-settings/configure-processor-power-management-options';
const POWERCFG_REF = 'https://learn.microsoft.com/en-us/windows-hardware/design/device-experiences/powercfg-command-line-options';

export default defineTweaks([
  {
    id: 'power.ultimate-performance-plan',
    name: 'Ultimate Performance power plan',
    description: 'Creates and activates a copy of Microsoft\'s hidden Ultimate Performance plan.',
    technical:
      'Ultimate Performance (template e9a42b02-...) is a High Performance derivative built for workstations: it removes most fine-grained ' +
      'power management, e.g. no hard-disk timeout, ASPM off, minimum processor state 100% and short PPM evaluation intervals. This ' +
      'duplicates the template under a fixed GUID and makes it active. Revert re-activates the previously active plan and deletes the copy. ' +
      'Not available on Modern Standby (S0) systems, where Windows only exposes Balanced.',
    category: 'power',
    subcategory: 'Power plan',
    impact: 'Medium',
    risk: 'Low',
    restart: 'None',
    compatibility: { desktopOnly: true, minBuild: 17134, note: 'Unavailable on Modern Standby (S0 low-power idle) systems.' },
    tags: ['Gaming', 'Latency', 'Laptop caution', 'Potentially conflicting'],
    actions: [
      ps({
        label: 'Activate Ultimate Performance plan',
        detect: ACTIVE_SCHEME_DETECT,
        apply:
          `if (-not ((powercfg /list) -match '${ULTIMATE_COPY}')) {\n` +
          `  powercfg /duplicatescheme ${ULTIMATE_TEMPLATE} ${ULTIMATE_COPY} | Out-Null\n` +
          `  if ($LASTEXITCODE) { throw 'Ultimate Performance template is not available on this system' }\n` +
          `}\n` +
          `powercfg /setactive ${ULTIMATE_COPY}\n` +
          `if ($LASTEXITCODE) { throw 'Failed to activate the Ultimate Performance plan' }`,
        revert:
          `powercfg /setactive $Previous\n` +
          `if ($LASTEXITCODE) { powercfg /setactive SCHEME_BALANCED }\n` +
          `if ($Previous -ne '${ULTIMATE_COPY}') { powercfg /delete ${ULTIMATE_COPY} | Out-Null }`,
        expected: ULTIMATE_COPY,
      }),
    ],
    conflicts: ['power.high-performance-plan'],
    warning: PLAN_WARNING,
    references: [POWERCFG_REF],
  },
  {
    id: 'power.high-performance-plan',
    name: 'High Performance power plan',
    description: 'Activates the built-in High Performance plan.',
    technical:
      'High Performance (8c5e7fda-...) sets minimum processor state 100% on AC, disables core parking, turns ASPM off and uses faster PPM ' +
      'ramp settings than Balanced. On CPUs with hardware P-states (Speed Shift / CPPC) much of the difference to Balanced comes from EPP and ' +
      'the minimum state; Balanced with tuned processor settings can be equivalent. Revert re-activates the previously active plan. ' +
      'Not available on Modern Standby (S0) systems.',
    category: 'power',
    subcategory: 'Power plan',
    impact: 'Medium',
    risk: 'Low',
    restart: 'None',
    compatibility: { note: 'Unavailable on Modern Standby (S0 low-power idle) systems.' },
    tags: ['Recommended', 'Gaming', 'Laptop caution', 'Potentially conflicting'],
    actions: [
      ps({
        label: 'Activate High Performance plan',
        detect: ACTIVE_SCHEME_DETECT,
        apply: `powercfg /setactive ${HIGH_PERFORMANCE}\nif ($LASTEXITCODE) { throw 'High Performance plan is not available on this system' }`,
        revert: `powercfg /setactive $Previous\nif ($LASTEXITCODE) { powercfg /setactive SCHEME_BALANCED }`,
        expected: HIGH_PERFORMANCE,
      }),
    ],
    conflicts: ['power.ultimate-performance-plan'],
    warning: PLAN_WARNING,
    references: [POWERCFG_REF],
  },
  {
    id: 'power.disk-never-sleep',
    name: 'Never turn off hard disks (AC)',
    description: 'Stops Windows from spinning down hard drives while on AC power.',
    technical:
      'DISKIDLE is the idle time after which Windows asks a disk to power down (Balanced: 20 minutes on AC). Spinning a hard drive back up ' +
      'takes several seconds and blocks every I/O to it — a classic cause of a long hitch when a game streams assets from a secondary HDD. ' +
      '0 = never. SSDs and NVMe drives manage their own low-power states (APST/DevSleep), so this has no effect on them.',
    category: 'power',
    subcategory: 'Storage',
    impact: 'Low',
    risk: 'Low',
    restart: 'None',
    compatibility: { note: 'Only affects rotational hard drives.' },
    tags: ['Gaming', 'Hardware-specific'],
    actions: [acOnly('SUB_DISK', 'DISKIDLE', 0, 1200)],
    references: [POWERCFG_REF],
  },
  {
    id: 'power.pcie-aspm-off',
    name: 'PCI Express Link State Power Management off',
    description: 'Keeps PCIe links (GPU, NVMe, NIC) in full-power L0 instead of entering L0s/L1 low-power states.',
    technical:
      'ASPM lets idle PCIe links drop into L0s/L1; waking the link back to L0 costs from hundreds of nanoseconds to tens of microseconds per ' +
      'transition, which can show up as extra latency for bursty device traffic. 0 = Off. Windows only controls ASPM when the firmware grants ' +
      'the OS PCIe control via _OSC; otherwise this setting is ignored. Increases idle power slightly, more on laptops.',
    category: 'power',
    subcategory: 'PCI Express',
    impact: 'Low',
    risk: 'Low',
    restart: 'None',
    compatibility: {},
    tags: ['Latency', 'Hardware-specific', 'Laptop caution'],
    actions: [powercfg('SUB_PCIEXPRESS', 'ASPM', 0, undefined)],
    references: [POWERCFG_REF],
  },
  {
    id: 'power.no-sleep-on-ac',
    name: 'Never sleep on AC power',
    description: 'Prevents the PC from going to sleep automatically while plugged in (battery behavior unchanged).',
    technical:
      'STANDBYIDLE=0 on AC disables the idle sleep timer. This is a convenience setting, not a performance one: it stops long downloads, ' +
      'shader-cache compilation or game updates from being interrupted by sleep. Applications that request "system required" already block ' +
      'sleep while running. Only the AC value is changed, so laptops still sleep on battery.',
    category: 'power',
    subcategory: 'Sleep',
    impact: 'Low',
    risk: 'Low',
    restart: 'None',
    compatibility: {},
    tags: [],
    actions: [acOnly('SUB_SLEEP', 'STANDBYIDLE', 0)],
    references: [POWERCFG_REF],
  },
  {
    id: 'power.disable-hybrid-sleep',
    name: 'Disable hybrid sleep',
    description: 'Sleep no longer also writes RAM contents to the hibernation file.',
    technical:
      'Hybrid sleep (on by default on desktops) saves memory to hiberfil.sys before entering S3 so the session survives a power cut. That write ' +
      'equals the amount of used RAM (compressed), delaying sleep by seconds and adding SSD writes every time. Disabling it makes sleep ' +
      'instant; the cost is losing the session if power fails while asleep. Irrelevant if hibernation is turned off.',
    category: 'power',
    subcategory: 'Sleep',
    impact: 'Low',
    risk: 'Low',
    restart: 'None',
    compatibility: { desktopOnly: true },
    tags: [],
    actions: [powercfg('SUB_SLEEP', 'HYBRIDSLEEP', 0, undefined)],
    references: [POWERCFG_REF],
  },
  {
    id: 'power.disable-hibernation',
    name: 'Disable hibernation',
    description: 'Turns hibernation off and deletes hiberfil.sys, freeing disk space equal to ~40% of RAM.',
    technical:
      '"powercfg /hibernate off" removes hiberfil.sys, which is sized at ~40% of installed RAM by default. It also disables Fast Startup ' +
      '(which hibernates the kernel session) and hybrid sleep, so every shutdown becomes a full shutdown and kernel/driver state starts clean ' +
      'on each boot. Cold boots take a little longer. Laptops lose hibernate on critical battery, which then forces a hard shutdown instead.',
    category: 'power',
    subcategory: 'Sleep',
    impact: 'Low',
    risk: 'Low',
    restart: 'None',
    compatibility: {},
    tags: ['Laptop caution'],
    actions: [
      ps({
        label: 'Hibernation',
        detect:
          "$v = (Get-ItemProperty 'HKLM:\\SYSTEM\\CurrentControlSet\\Control\\Power' -Name HibernateEnabled -ErrorAction SilentlyContinue).HibernateEnabled\n" +
          "if ($null -eq $v) { 'Unsupported' } elseif ($v -eq 0) { 'Off' } else { 'On' }",
        apply: "powercfg /hibernate off\nif ($LASTEXITCODE) { throw 'powercfg /hibernate off failed' }",
        revert: "if ($Previous -eq 'On') { powercfg /hibernate on; if ($LASTEXITCODE) { throw 'powercfg /hibernate on failed' } }",
        expected: 'Off',
        unsupportedWhen: 'Unsupported',
      }),
    ],
    warning: 'Also disables Fast Startup and hybrid sleep.',
    references: ['https://learn.microsoft.com/en-us/troubleshoot/windows-client/setup-upgrade-and-drivers/disable-and-re-enable-hibernation'],
  },
  {
    id: 'power.wifi-max-performance',
    name: 'Wireless adapter: Maximum Performance',
    description: 'Disables 802.11 power-save mode on both AC and battery.',
    technical:
      'The "Power Saving Mode" setting of the Wireless Adapter subgroup selects the 802.11 power-save level the driver uses. In power-save ' +
      'mode the adapter sleeps between beacons and the access point buffers incoming frames until it wakes, adding up to a beacon interval ' +
      '(~100 ms) of jitter to incoming packets. Built-in plans already use Maximum Performance on AC; the change is mainly on battery. Only ' +
      'drivers that honor this setting are affected.',
    category: 'power',
    subcategory: 'Network',
    impact: 'Low',
    risk: 'Low',
    restart: 'None',
    compatibility: { note: 'Wi-Fi adapters only; effect depends on the driver honoring the setting.' },
    tags: ['Gaming', 'Latency', 'Hardware-specific', 'Laptop caution'],
    actions: [powercfg(SUB_WIFI, WIFI_POWER_SAVING, 0, 0, { defaultAc: 0, defaultDc: 2 })],
    references: [POWERCFG_REF],
  },
  {
    id: 'power.fast-ppm-ramp',
    name: 'Fast processor ramp-up (legacy PPM tuning)',
    description: 'Makes the OS raise CPU frequency sooner and jump straight to maximum when load appears (AC only).',
    technical:
      'On CPUs WITHOUT autonomous hardware P-states, Windows evaluates utilization every check interval and changes the performance state using ' +
      'these settings: increase policy Rocket (jump to max instead of stepping), increase when utilization > 30%, decrease only below 10%, and ' +
      'evaluate over 1 interval. On Intel Speed Shift (6th gen+) and AMD CPPC systems the hardware controller decides and these values are ' +
      'largely ignored — use EPP instead. Experimental; increases power draw.',
    category: 'power',
    subcategory: 'Processor',
    impact: 'Experimental',
    risk: 'Low',
    restart: 'None',
    compatibility: { desktopOnly: true, note: 'Mainly affects CPUs without Speed Shift / CPPC (pre-Skylake Intel, pre-Zen 2 AMD).' },
    tags: ['Experimental', 'Advanced', 'Latency', 'Hardware-specific'],
    actions: [
      acOnly('SUB_PROCESSOR', 'PERFINCPOL', 2),
      acOnly('SUB_PROCESSOR', 'PERFINCTHRESHOLD', 30),
      acOnly('SUB_PROCESSOR', 'PERFDECTHRESHOLD', 10),
      acOnly('SUB_PROCESSOR', 'PERFINCTIME', 1),
      acOnly('SUB_PROCESSOR', 'PERFDECTIME', 1),
    ],
    references: [PPM_REF],
  },
  {
    id: 'power.hybrid-prefer-performant-cores',
    name: 'Hybrid CPUs: prefer performance cores (AC)',
    description: 'Tells the scheduler to prefer P-cores for both long- and short-running threads on hybrid CPUs while plugged in.',
    technical:
      'On processors with two efficiency classes (Intel 12th gen+, some Arm/AMD hybrid parts), SCHEDPOLICY (long-running threads) and ' +
      'SHORTSCHEDPOLICY (short-running threads) choose where work is placed: 0 all, 1 performant only, 2 prefer performant, 3 efficient only, ' +
      '4 prefer efficient, 5 automatic. Value 2 places threads on P-cores when one is available and falls back to E-cores otherwise. This can ' +
      'help latency-sensitive helper threads, but background work then competes with game threads for P-cores; heavily threaded games can ' +
      'lose performance. No effect on non-hybrid CPUs. Experimental — measure.',
    category: 'power',
    subcategory: 'Processor',
    impact: 'Experimental',
    risk: 'Low',
    restart: 'None',
    compatibility: { cpuVendor: ['intel'], note: 'Hybrid (P-core + E-core) CPUs only, e.g. Intel 12th gen and newer.' },
    tags: ['Experimental', 'Advanced', 'Hardware-specific'],
    actions: [acOnly('SUB_PROCESSOR', 'SCHEDPOLICY', 2), acOnly('SUB_PROCESSOR', 'SHORTSCHEDPOLICY', 2)],
    references: [PPM_REF],
  },
  {
    id: 'power.active-cooling-policy',
    name: 'System cooling policy: Active',
    description: 'Asks the firmware to raise fan speed before throttling the CPU, also on battery.',
    technical:
      'SYSCOOLPOL selects the ACPI cooling policy (_SCP): Passive (0) slows the processor before increasing fan speed, Active (1) increases fan ' +
      'speed first. Built-in plans use Active on AC and Passive on battery, so the practical change is on battery: less thermal throttling ' +
      'at the cost of fan noise and battery life. Many modern laptops manage fans in the embedded controller and ignore _SCP.',
    category: 'power',
    subcategory: 'Thermal',
    impact: 'Low',
    risk: 'Low',
    restart: 'None',
    compatibility: { note: 'Only effective on firmware that implements the ACPI _SCP method.' },
    tags: ['Hardware-specific', 'Laptop caution'],
    actions: [powercfg('SUB_PROCESSOR', 'SYSCOOLPOL', 1, 1, { defaultAc: 1, defaultDc: 0 })],
    references: [PPM_REF],
  },
  {
    id: 'power.battery-saver-never-auto',
    name: 'Never auto-enable Battery Saver',
    description: 'Stops Battery Saver / Energy Saver from switching on automatically at 20% battery.',
    technical:
      'ESBATTTHRESHOLD is the charge level at which Battery Saver turns on automatically (default 20%). Battery Saver applies EcoQoS and ' +
      'background throttling and lowers brightness, which can drop performance mid-game on a laptop running on battery. 0 = never turn on ' +
      'automatically; it can still be enabled manually. Battery will run out sooner.',
    category: 'power',
    subcategory: 'Battery',
    impact: 'Low',
    risk: 'Low',
    restart: 'None',
    compatibility: { note: 'Laptops / devices with a battery only.' },
    tags: ['Laptop caution'],
    actions: [powercfg('SUB_ENERGYSAVER', 'ESBATTTHRESHOLD', 0, 0, { defaultAc: 0, defaultDc: 20 })],
    references: ['https://learn.microsoft.com/en-us/windows-hardware/customize/power-settings/battery-saver-threshold'],
  },
  {
    id: 'power.disable-wake-timers',
    name: 'Disable wake timers',
    description: 'Prevents scheduled tasks (maintenance, updates) from waking the PC from sleep.',
    technical:
      'RTCWAKE controls whether wake timers set by scheduled tasks may wake the system (0 Disable, 1 Enable, 2 Important only). Automatic ' +
      'maintenance and Windows Update use them, which is why a PC can wake at night and start fans. Disabling them keeps the machine asleep; ' +
      'maintenance and update installs then run only while the PC is on. Not a performance change.',
    category: 'power',
    subcategory: 'Sleep',
    impact: 'Low',
    risk: 'Low',
    restart: 'None',
    compatibility: {},
    tags: [],
    actions: [powercfg('SUB_SLEEP', 'RTCWAKE', 0, 0)],
    references: [POWERCFG_REF],
  },
  {
    id: 'power.disable-standby-network',
    name: 'Disable network connectivity in Modern Standby',
    description: 'Disconnects Wi-Fi/Ethernet while a Modern Standby device is asleep.',
    technical:
      'On Modern Standby (S0 low-power idle) devices, CONNECTIVITYINSTANDBY lets the system keep the network up while the screen is off so ' +
      'mail, updates and notifications sync. That background activity drains battery and can wake fans in a bag. 0 = Disable ("disconnected ' +
      'standby"). Does not affect classic S3 sleep systems.',
    category: 'power',
    subcategory: 'Sleep',
    impact: 'Low',
    risk: 'Low',
    restart: 'None',
    compatibility: { note: 'Modern Standby (S0) devices only.' },
    tags: ['Hardware-specific', 'Laptop caution'],
    actions: [powercfg('SUB_NONE', 'CONNECTIVITYINSTANDBY', 0, 0)],
    references: ['https://learn.microsoft.com/en-us/windows-hardware/design/device-experiences/modern-standby'],
  },
  {
    id: 'power.disable-modern-standby',
    name: 'Disable Modern Standby (use S3 sleep)',
    description: 'Switches sleep from Modern Standby (S0ix) back to classic S3 suspend-to-RAM, if the firmware still supports S3.',
    technical:
      'PlatformAoAcOverride=0 tells the power manager to ignore the firmware\'s Modern Standby (Always On/Always Connected) capability. If the ' +
      'firmware also exposes S3, sleep becomes a true suspend-to-RAM with no background activity. Many recent laptops have S3 removed from ' +
      'firmware; then the system has NO sleep state at all except hibernate. The older CsEnabled value no longer works on Windows 10 2004+. ' +
      'Check "powercfg /a" before applying.',
    category: 'power',
    subcategory: 'Sleep',
    impact: 'Experimental',
    risk: 'High',
    restart: 'Required',
    compatibility: { minBuild: 19041, note: 'Modern Standby devices whose firmware also supports S3.' },
    tags: ['Experimental', 'Advanced', 'Hardware-specific', 'Laptop caution', 'Requires restart'],
    actions: [dword(POWER, 'PlatformAoAcOverride', 0, null)],
    warning: 'If the firmware has no S3 support the PC will have no sleep option at all. Verify with "powercfg /a" first.',
  },
]);
