import { defineTweaks, dword, powercfg, MMCSS, MMCSS_GAMES, sz, MEM_MGMT, SESSION_MGR } from './define';

const PRIORITY_CONTROL = 'HKLM\\SYSTEM\\CurrentControlSet\\Control\\PriorityControl';
const POWER_THROTTLING = 'HKLM\\SYSTEM\\CurrentControlSet\\Control\\Power\\PowerThrottling';
const DEVICE_GUARD = 'HKLM\\SYSTEM\\CurrentControlSet\\Control\\DeviceGuard';

export default defineTweaks([
  {
    id: 'cpu.win32-priority-separation',
    name: 'Foreground-optimized quantum (Win32PrioritySeparation 0x26)',
    description: 'Gives the foreground application short, variable time slices with a 3:1 boost over background processes.',
    technical:
      'Win32PrioritySeparation is a 6-bit field: bits 4-5 select quantum length (short/long), bits 2-3 select fixed vs variable quanta, ' +
      'bits 0-1 the foreground quantum boost. 0x26 (38) = short, variable, 3x foreground boost. The client default (2) defers length/variability ' +
      'to the SKU default (also short/variable on client SKUs) with the same 3x boost, so the gain is mostly determinism: the value is pinned ' +
      'explicitly instead of derived. Effective immediately for new quanta; no reboot needed.',
    category: 'cpu',
    subcategory: 'Scheduling',
    impact: 'Low',
    risk: 'Low',
    restart: 'None',
    compatibility: {},
    tags: ['Recommended', 'Gaming', 'Latency'],
    actions: [dword(PRIORITY_CONTROL, 'Win32PrioritySeparation', 0x26, 2)],
    conflicts: ['cpu.win32-priority-separation-long'],
    references: ['https://learn.microsoft.com/en-us/previous-versions/cc976120(v=technet.10)'],
  },
  {
    id: 'cpu.win32-priority-separation-long',
    name: 'Long fixed quantum (Win32PrioritySeparation 0x18)',
    description: 'Server-style long, fixed time slices with no foreground boost — favors throughput of background/batch work.',
    technical:
      '0x18 (24) = long quanta, fixed length, no foreground boost. Fewer context switches benefit render/encode workloads running in the ' +
      'background, at the cost of foreground responsiveness. Mutually exclusive with the foreground-optimized value.',
    category: 'cpu',
    subcategory: 'Scheduling',
    impact: 'Low',
    risk: 'Low',
    restart: 'None',
    compatibility: {},
    tags: ['Advanced', 'Potentially conflicting'],
    actions: [dword(PRIORITY_CONTROL, 'Win32PrioritySeparation', 0x18, 2)],
    conflicts: ['cpu.win32-priority-separation'],
  },
  {
    id: 'cpu.disable-power-throttling',
    name: 'Disable Power Throttling',
    description: 'Stops Windows from pushing background processes onto efficient (slower) execution states.',
    technical:
      'Power Throttling (Windows 10 1709+) uses EcoQoS to run work the OS deems "background" at lower frequency and, on hybrid CPUs ' +
      '(Intel 12th gen+), prefers E-cores for it. PowerThrottlingOff=1 disables this classification globally, so background helpers of a game ' +
      '(launchers, overlays, voice chat) keep full clocks. Increases power draw — not recommended on battery.',
    category: 'cpu',
    subcategory: 'Power',
    impact: 'Medium',
    risk: 'Low',
    restart: 'Recommended',
    compatibility: { minBuild: 16299 },
    tags: ['Recommended', 'Gaming', 'Laptop caution'],
    actions: [dword(POWER_THROTTLING, 'PowerThrottlingOff', 1, null)],
    references: ['https://learn.microsoft.com/en-us/windows/win32/procthread/quality-of-service'],
  },
  {
    id: 'cpu.unpark-cores',
    name: 'Disable core parking (AC)',
    description: 'Keeps all logical processors available instead of letting the power manager park idle cores.',
    technical:
      'Sets "Processor performance core parking min cores" (CPMINCORES) to 100% on the active power scheme while on AC power. Parked cores ' +
      'must be unparked before the scheduler can use them, which adds latency to bursty workloads. Modern CPUs park far less aggressively, ' +
      'so the benefit is largest on older Intel/AMD parts and Balanced plans.',
    category: 'cpu',
    subcategory: 'Power',
    impact: 'Medium',
    risk: 'Low',
    restart: 'None',
    compatibility: {},
    tags: ['Recommended', 'Gaming', 'Latency', 'Laptop caution'],
    actions: [powercfg('SUB_PROCESSOR', 'CPMINCORES', 100, undefined, { unhide: true })],
  },
  {
    id: 'cpu.min-processor-state-100',
    name: 'Minimum processor state 100% (AC)',
    description: 'Prevents the CPU from dropping to low P-states while plugged in.',
    technical:
      'PROCTHROTTLEMIN is the floor for the OS performance-state request. At 100% the processor is always asked for its nominal frequency, ' +
      'eliminating ramp-up delay after idle. On CPUs with hardware P-states (Speed Shift / CPPC) the hardware still manages turbo. Raises idle ' +
      'temperature and power use.',
    category: 'cpu',
    subcategory: 'Power',
    impact: 'Medium',
    risk: 'Low',
    restart: 'None',
    compatibility: { desktopOnly: true },
    tags: ['Gaming', 'Latency', 'Laptop caution'],
    actions: [powercfg('SUB_PROCESSOR', 'PROCTHROTTLEMIN', 100, undefined)],
  },
  {
    id: 'cpu.boost-mode-aggressive',
    name: 'Processor boost mode: Aggressive',
    description: 'Requests the highest turbo frequency whenever the workload allows.',
    technical:
      'PERFBOOSTMODE controls how Windows requests turbo frequencies. 2 = Aggressive (always request max boost when busy). The default on ' +
      'Balanced is typically 1/Enabled or 3/Efficient Aggressive depending on OEM. Setting is hidden by default and is unhidden by this tweak.',
    category: 'cpu',
    subcategory: 'Power',
    impact: 'Medium',
    risk: 'Low',
    restart: 'None',
    compatibility: {},
    tags: ['Gaming', 'Laptop caution'],
    actions: [powercfg('SUB_PROCESSOR', 'PERFBOOSTMODE', 2, undefined, { unhide: true })],
  },
  {
    id: 'cpu.epp-performance',
    name: 'Energy Performance Preference 0 (max performance)',
    description: 'Tells hardware-managed P-states (Intel Speed Shift / AMD CPPC) to always favor performance.',
    technical:
      'PERFEPP maps to the IA32_HWP_REQUEST energy-performance-preference field (0 = performance, 255 = energy saving). On CPUs with ' +
      'autonomous P-states this is the main lever for how quickly the core ramps. No effect on CPUs without HWP/CPPC.',
    category: 'cpu',
    subcategory: 'Power',
    impact: 'Medium',
    risk: 'Low',
    restart: 'None',
    compatibility: { note: 'Requires Intel Speed Shift (6th gen+) or AMD CPPC (Zen 2+)' },
    tags: ['Gaming', 'Latency', 'Hardware-specific', 'Laptop caution'],
    actions: [powercfg('SUB_PROCESSOR', 'PERFEPP', 0, undefined, { unhide: true })],
  },
  {
    id: 'cpu.disable-idle-states',
    name: 'Disable processor idle states (C-states)',
    description: 'Keeps every core in C0 — removes C-state exit latency at a large power and heat cost.',
    technical:
      'IDLEDISABLE=1 makes the idle loop poll instead of entering C1+ states. Exit latency from deep C-states can be tens of microseconds; ' +
      'this removes it entirely. CPU will report 100% usage in Task Manager, idle temperatures rise sharply, and turbo headroom may DROP ' +
      'because cores never cool. Only for latency experiments on well-cooled desktops; measure before keeping.',
    category: 'cpu',
    subcategory: 'Power',
    impact: 'Experimental',
    risk: 'High',
    restart: 'None',
    compatibility: { desktopOnly: true },
    tags: ['Experimental', 'Advanced', 'Latency', 'Laptop caution'],
    actions: [powercfg('SUB_PROCESSOR', 'IDLEDISABLE', 1, undefined, { unhide: true })],
    warning: 'CPU will run hot and show 100% usage. Revert immediately if temperatures exceed safe limits.',
  },
  {
    id: 'cpu.mmcss-system-responsiveness',
    name: 'MMCSS SystemResponsiveness 10%',
    description: 'Reduces the CPU share MMCSS reserves for low-priority tasks from 20% to 10%.',
    technical:
      'The Multimedia Class Scheduler Service boosts threads registered for multimedia tasks and guarantees background tasks a share of CPU ' +
      'defined by SystemResponsiveness (default 20). Microsoft documents that values below 10 are treated as 10 (and non-multiples of 10 are ' +
      'rounded up), so 10 is the real minimum — values like 0 advertised elsewhere have no extra effect.',
    category: 'cpu',
    subcategory: 'Scheduling',
    impact: 'Low',
    risk: 'Low',
    restart: 'Recommended',
    compatibility: {},
    tags: ['Recommended', 'Gaming', 'Latency'],
    actions: [dword(MMCSS, 'SystemResponsiveness', 10, 20)],
    references: ['https://learn.microsoft.com/en-us/windows/win32/procthread/multimedia-class-scheduler-service'],
  },
  {
    id: 'cpu.mmcss-games-task',
    name: 'MMCSS "Games" task: High scheduling category',
    description: 'Raises scheduling and I/O priority for threads that register with the MMCSS "Games" task.',
    technical:
      'Games and engines that call AvSetMmThreadCharacteristics("Games") get the priority defined under ' +
      'SystemProfile\\Tasks\\Games. Defaults: Priority 2, Scheduling Category Medium, SFIO Priority Normal. This sets Priority 6, ' +
      'Scheduling Category High, SFIO Priority High. Only affects titles that actually register with MMCSS; others are unchanged.',
    category: 'cpu',
    subcategory: 'Scheduling',
    impact: 'Low',
    risk: 'Low',
    restart: 'Recommended',
    compatibility: {},
    tags: ['Gaming'],
    actions: [
      dword(MMCSS_GAMES, 'Priority', 6, 2),
      sz(MMCSS_GAMES, 'Scheduling Category', 'High', 'Medium'),
      sz(MMCSS_GAMES, 'SFIO Priority', 'High', 'Normal'),
      dword(MMCSS_GAMES, 'GPU Priority', 8, 8),
    ],
    references: ['https://learn.microsoft.com/en-us/windows/win32/procthread/multimedia-class-scheduler-service'],
  },
  {
    id: 'cpu.global-timer-resolution',
    name: 'Restore global timer-resolution behavior',
    description: 'Makes a timer-resolution request by any process apply system-wide again (pre-Windows 10 2004 behavior).',
    technical:
      'Since Windows 10 2004, timeBeginPeriod() only affects the calling process. On Windows 11 / Server 2022 the kernel honors ' +
      'GlobalTimerResolutionRequests=1, restoring the old global behavior so a background tool can raise resolution for every process. ' +
      'Raises idle power use. Only useful if you deliberately run a timer-resolution tool.',
    category: 'cpu',
    subcategory: 'Timers',
    impact: 'Experimental',
    risk: 'Moderate',
    restart: 'Required',
    compatibility: { os: ['win11'], minBuild: 22000 },
    tags: ['Experimental', 'Advanced', 'Latency', 'Requires restart'],
    actions: [dword(`${SESSION_MGR}\\kernel`, 'GlobalTimerResolutionRequests', 1, null)],
  },
  {
    id: 'cpu.disable-memory-integrity',
    name: 'Disable Memory Integrity (HVCI)',
    description: 'Turns off hypervisor-enforced code integrity, which has a measurable cost in some games.',
    technical:
      'HVCI runs kernel code-integrity checks inside the VBS hypervisor. Microsoft acknowledges a gaming performance cost on some ' +
      'configurations (especially CPUs without MBEC/GMET). Disabling it reduces protection against kernel-mode malware and vulnerable ' +
      'drivers. Some anti-cheat systems require it to remain ON (e.g. Valorant Vanguard on Windows 11 with certain settings).',
    category: 'cpu',
    subcategory: 'Virtualization',
    impact: 'Medium',
    risk: 'High',
    restart: 'Required',
    compatibility: {},
    tags: ['Anti-cheat caution', 'Advanced', 'Gaming', 'Requires restart'],
    actions: [dword(`${DEVICE_GUARD}\\Scenarios\\HypervisorEnforcedCodeIntegrity`, 'Enabled', 0, null)],
    warning: 'Reduces kernel security. Some anti-cheat software requires Memory Integrity enabled. Anti-cheat: FACEIT AC and Riot Vanguard can require Memory Integrity (HVCI), VBS or the hypervisor on Windows 11 and may refuse to start without them — re-enable before playing those games. SUPRABBYS never changes TPM or Secure Boot.',
    references: ['https://learn.microsoft.com/en-us/windows/security/hardware-security/enable-virtualization-based-protection-of-code-integrity'],
  },
  {
    id: 'cpu.disable-spectre-mitigations',
    name: 'Disable Spectre/Meltdown OS mitigations',
    description: 'Removes kernel speculative-execution mitigations; can help older CPUs at a significant security cost.',
    technical:
      'FeatureSettingsOverride=3 with FeatureSettingsOverrideMask=3 disables the CVE-2017-5715 (Spectre v2) and CVE-2017-5754 (Meltdown) ' +
      'mitigations per Microsoft KB4073119. Pre-2019 Intel CPUs see the largest syscall/I/O overhead from these. Modern CPUs have hardware ' +
      'fixes and gain little. This exposes the system to cross-process memory disclosure attacks.',
    category: 'cpu',
    subcategory: 'Security mitigations',
    impact: 'Experimental',
    risk: 'High',
    restart: 'Required',
    compatibility: {},
    tags: ['Anti-cheat caution', 'Advanced', 'Experimental', 'Requires restart'],
    actions: [dword(MEM_MGMT, 'FeatureSettingsOverride', 3, null), dword(MEM_MGMT, 'FeatureSettingsOverrideMask', 3, null)],
    warning: 'Significantly weakens security. Only for offline / dedicated gaming machines. Anti-cheat: FACEIT AC and Riot Vanguard can require Memory Integrity (HVCI), VBS or the hypervisor on Windows 11 and may refuse to start without them — re-enable before playing those games. SUPRABBYS never changes TPM or Secure Boot.',
    references: ['https://support.microsoft.com/en-us/topic/kb4073119'],
  },
]);
