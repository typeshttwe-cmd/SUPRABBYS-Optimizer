import { defineTweaks, dword, bcdSet, bcdDelete, ps, CV } from './define';

const SYSTEM_POLICIES = 'HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Policies\\System';
const EXPLORER_SERIALIZE = `${CV}\\Explorer\\Serialize`;

const BCD_REF = 'https://learn.microsoft.com/en-us/windows-hardware/drivers/devtest/bcdedit--set';
const BITLOCKER_WARNING =
  'If BitLocker / Device Encryption is on, suspend it before changing boot configuration, otherwise the next boot may ask for the recovery key.';

export default defineTweaks([
  {
    id: 'boot.remove-useplatformclock',
    name: 'Remove forced HPET clock source (useplatformclock)',
    description: 'Deletes the "useplatformclock" boot option so Windows uses the invariant TSC instead of the slow HPET timer.',
    technical:
      'useplatformclock=yes forces QueryPerformanceCounter to read the platform timer (HPET/ACPI PM) instead of the CPU\'s invariant TSC. ' +
      'An HPET read is a memory-mapped I/O access costing roughly 0.5-1 µs versus ~20-40 ns for RDTSC, and games call QPC thousands of times ' +
      'per frame, so this old "tweak" usually INCREASES frame-time overhead and input latency. The Windows default is the element being absent; ' +
      'removing it restores that. If it is already absent this tweak is reported as applied.',
    category: 'boot',
    subcategory: 'Timers',
    impact: 'Medium',
    risk: 'Low',
    restart: 'Required',
    compatibility: {},
    tags: ['Recommended', 'Gaming', 'Latency', 'Requires restart'],
    actions: [bcdDelete('useplatformclock')],
    warning: BITLOCKER_WARNING,
    references: [BCD_REF, 'https://learn.microsoft.com/en-us/windows/win32/sysinfo/acquiring-high-resolution-time-stamps'],
  },
  {
    id: 'boot.disable-dynamic-tick',
    name: 'Disable dynamic tick',
    description: 'Keeps the periodic clock interrupt running when the CPU is idle instead of skipping ticks.',
    technical:
      'Dynamic tick (Windows 8+) suppresses the periodic timer interrupt on idle processors to save power, reprogramming the timer for the ' +
      'next due event. disabledynamictick=yes restores a fixed periodic tick. Whether this helps is hardware- and driver-dependent: some systems ' +
      'show slightly more consistent DPC/timer latency, others measure no difference, and idle power rises on all of them. Treat as an ' +
      'experiment and measure frame-time consistency before keeping.',
    category: 'boot',
    subcategory: 'Timers',
    impact: 'Experimental',
    risk: 'Low',
    restart: 'Required',
    compatibility: {},
    tags: ['Experimental', 'Latency', 'Requires restart', 'Laptop caution'],
    actions: [bcdSet('disabledynamictick', 'Yes')],
    warning: BITLOCKER_WARNING,
    references: [BCD_REF],
  },
  {
    id: 'boot.use-platform-tick',
    name: 'Use platform timer for the clock tick (useplatformtick)',
    description: 'Drives the system clock interrupt from the platform timer instead of a synthesized per-processor source.',
    technical:
      'useplatformtick=yes forces the kernel to derive the clock tick from the platform timer hardware rather than from TSC-deadline/APIC ' +
      'timer emulation. The effect varies by chipset and firmware: on some systems it yields a timer resolution closer to the requested ' +
      'value, on others it slightly increases interrupt overhead. It does not change the QPC source (that is useplatformclock). Experimental — ' +
      'benchmark with a latency tool before and after.',
    category: 'boot',
    subcategory: 'Timers',
    impact: 'Experimental',
    risk: 'Low',
    restart: 'Required',
    compatibility: {},
    tags: ['Experimental', 'Latency', 'Hardware-specific', 'Requires restart'],
    actions: [bcdSet('useplatformtick', 'Yes')],
    warning: BITLOCKER_WARNING,
    references: [BCD_REF],
  },
  {
    id: 'boot.tsc-sync-enhanced',
    name: 'TSC synchronization policy: Enhanced',
    description: 'Uses the enhanced algorithm to synchronize the CPU time-stamp counters across cores at boot.',
    technical:
      'tscsyncpolicy selects how the kernel synchronizes per-core TSCs (Default, Legacy, Enhanced). Well-synchronized TSCs let Windows keep ' +
      'using the fast TSC as the QPC source instead of falling back to a platform timer. On modern CPUs with invariant, firmware-synchronized ' +
      'TSCs the default already works and this changes nothing; it can matter on multi-socket or older platforms where TSC drift was detected. ' +
      'Experimental and hardware-dependent.',
    category: 'boot',
    subcategory: 'Timers',
    impact: 'Experimental',
    risk: 'Low',
    restart: 'Required',
    compatibility: {},
    tags: ['Experimental', 'Hardware-specific', 'Requires restart'],
    actions: [bcdSet('tscsyncpolicy', 'Enhanced')],
    warning: BITLOCKER_WARNING,
    references: [BCD_REF],
  },
  {
    id: 'boot.x2apic-enable',
    name: 'Enable x2APIC mode',
    description: 'Asks Windows to use the x2APIC interrupt controller mode where the firmware and CPU support it.',
    technical:
      'x2APIC replaces the memory-mapped xAPIC interface with MSR-based access, which is cheaper for sending IPIs and acknowledging interrupts ' +
      'and is required for more than 255 logical processors. Most modern firmware already hands the OS an x2APIC-enabled system, in which case ' +
      'this changes nothing. On platforms where firmware leaves it to the OS it can slightly reduce interrupt overhead; on buggy firmware it ' +
      'can cause boot problems. Experimental, hardware-specific.',
    category: 'boot',
    subcategory: 'Interrupts',
    impact: 'Experimental',
    risk: 'Moderate',
    restart: 'Required',
    compatibility: { note: 'Requires CPU, chipset and firmware x2APIC support.' },
    tags: ['Experimental', 'Advanced', 'Hardware-specific', 'Requires restart'],
    actions: [bcdSet('x2apicpolicy', 'Enable')],
    warning: `If Windows fails to boot afterwards, use Advanced Startup > Command Prompt and run "bcdedit /deletevalue {current} x2apicpolicy". ${BITLOCKER_WARNING}`,
    references: [BCD_REF],
  },
  {
    id: 'boot.remove-cpu-memory-limits',
    name: 'Remove processor / memory boot limits',
    description: 'Deletes "number of processors" and "maximum memory" limits that msconfig or old guides may have set.',
    technical:
      'msconfig > Boot > Advanced options writes numproc and truncatememory into the boot entry; removememory has a similar effect. They are ' +
      'debugging options that LIMIT Windows to fewer cores or less RAM — a common myth claims ticking "Number of processors" speeds up boot, ' +
      'but it only caps the CPU count. By default none of these elements exist; removing them restores full hardware use. Reported as applied ' +
      'if none are present.',
    category: 'boot',
    subcategory: 'Boot configuration',
    impact: 'High',
    risk: 'Low',
    restart: 'Required',
    compatibility: {},
    tags: ['Recommended', 'Requires restart'],
    actions: [bcdDelete('numproc'), bcdDelete('truncatememory'), bcdDelete('removememory')],
    warning: BITLOCKER_WARNING,
    references: [BCD_REF, 'https://learn.microsoft.com/en-us/windows-hardware/drivers/devtest/boot-parameters-to-manipulate-memory'],
  },
  {
    id: 'boot.disable-hypervisor',
    name: 'Disable Hyper-V hypervisor at boot',
    description: 'Stops the Windows hypervisor from loading, which also turns off VBS, Memory Integrity, WSL2, Windows Sandbox and Docker.',
    technical:
      'hypervisorlaunchtype=off prevents hvix64/hvax64 from starting, so Windows runs on bare metal instead of as the root partition. This ' +
      'removes the small virtualization overhead on interrupts, timers and memory access (second-level address translation) and disables ' +
      'every VBS feature (Memory Integrity, Credential Guard). It breaks WSL2, Windows Sandbox, Hyper-V VMs, Docker Desktop, the Android ' +
      'subsystem and emulators that use the Windows Hypervisor Platform. Revert restores the previous value (Auto when Hyper-V/VBS is in use).',
    category: 'boot',
    subcategory: 'Virtualization',
    impact: 'Medium',
    risk: 'High',
    restart: 'Required',
    compatibility: {},
    tags: ['Anti-cheat caution', 'Advanced', 'Gaming', 'Requires restart'],
    actions: [bcdSet('hypervisorlaunchtype', 'Off', 'Auto')],
    warning:
      `Disables WSL2, Windows Sandbox, Hyper-V, Docker Desktop and all VBS security features. Some anti-cheat systems require VBS: FACEIT AC and Riot Vanguard can refuse to start without Memory Integrity (HVCI), VBS or the hypervisor on Windows 11 — re-enable before playing those games. SUPRABBYS never changes TPM or Secure Boot. ${BITLOCKER_WARNING}`,
    references: [BCD_REF, 'https://learn.microsoft.com/en-us/windows/security/hardware-security/enable-virtualization-based-protection-of-code-integrity'],
  },
  {
    id: 'boot.legacy-boot-menu',
    name: 'Legacy (F8) boot menu',
    description: 'Restores the text-mode boot menu so F8 opens Advanced Boot Options (Safe Mode) during startup.',
    technical:
      'bootmenupolicy=Legacy switches the boot manager from the graphical Windows 8+ menu to the classic text menu, which is drawn before ' +
      'the kernel loads and accepts F8 for Safe Mode / Last Known Good options. This is a recovery-usability change, not a speed tweak. ' +
      'The F8 window is short on fast NVMe systems, and Fast Startup boots skip the menu entirely.',
    category: 'boot',
    subcategory: 'Boot menu',
    impact: 'Low',
    risk: 'Low',
    restart: 'None',
    compatibility: {},
    tags: [],
    actions: [bcdSet('bootmenupolicy', 'Legacy', 'Standard')],
    warning: BITLOCKER_WARNING,
    references: [BCD_REF],
  },
  {
    id: 'boot.menu-timeout-3s',
    name: 'Boot menu timeout: 3 seconds',
    description: 'Shortens how long the boot manager waits on the OS selection menu (default 30 s).',
    technical:
      'The boot manager ({bootmgr}) timeout only applies when the menu is shown — multiple OS entries, a recovery entry or the legacy menu. ' +
      'In those cases every boot waits the full 30 seconds unless a key is pressed. 3 s keeps enough time to pick another entry while removing ' +
      'the idle wait. Single-OS systems with the standard menu see no difference. Revert restores the previous value or removes it.',
    category: 'boot',
    subcategory: 'Boot menu',
    impact: 'Low',
    risk: 'Low',
    restart: 'None',
    compatibility: {},
    tags: [],
    actions: [
      ps({
        label: 'Boot manager timeout',
        detect:
          "$o = bcdedit /enum '{bootmgr}'\n" +
          "if ($LASTEXITCODE) { 'Unavailable' } else {\n" +
          "  $l = $o | Where-Object { $_ -match '^timeout\\s+\\d+' } | Select-Object -First 1\n" +
          "  if ($l -match '(\\d+)\\s*$') { $Matches[1] } else { 'Absent' }\n" +
          '}',
        apply: "bcdedit /timeout 3 | Out-Null\nif ($LASTEXITCODE) { throw 'bcdedit /timeout failed' }",
        revert:
          "if ($Previous -match '^\\d+$') { bcdedit /timeout $Previous | Out-Null }\n" +
          "elseif ($Previous -eq 'Absent') { bcdedit /deletevalue '{bootmgr}' timeout | Out-Null }",
        expected: '3',
        unsupportedWhen: 'Unavailable',
      }),
    ],
    references: ['https://learn.microsoft.com/en-us/windows-hardware/manufacture/desktop/bcdedit-command-line-options'],
  },
  {
    id: 'boot.quiet-boot',
    name: 'Hide boot animation (quietboot)',
    description: 'Suppresses the boot logo and spinning dots during startup — cosmetic, not a measurable speed gain.',
    technical:
      'quietboot=yes tells winload not to draw the boot graphics (OEM/BGRT logo and progress spinner). It is often advertised as making boot ' +
      'faster; in practice rendering the animation costs a negligible amount of time on any modern GPU/UEFI system. It is mainly useful for a ' +
      'cleaner/black boot or to see the firmware screen untouched. Driver loading and the actual boot work are unchanged.',
    category: 'boot',
    subcategory: 'Boot experience',
    impact: 'Experimental',
    risk: 'Low',
    restart: 'None',
    compatibility: {},
    tags: ['Experimental'],
    actions: [bcdSet('quietboot', 'Yes')],
    warning: BITLOCKER_WARNING,
    references: [BCD_REF],
  },
  {
    id: 'boot.boot-log',
    name: 'Enable boot logging (diagnostic)',
    description: 'Writes a list of every driver loaded or skipped during boot to C:\\Windows\\ntbtlog.txt.',
    technical:
      'bootlog=yes makes the kernel append each driver load/failure to %SystemRoot%\\ntbtlog.txt on every boot. It is a troubleshooting aid ' +
      'for identifying slow or failing drivers, not an optimization: it adds a small amount of disk I/O to each boot and the log grows over ' +
      'time. Revert when the investigation is done.',
    category: 'boot',
    subcategory: 'Diagnostics',
    impact: 'Low',
    risk: 'Low',
    restart: 'None',
    compatibility: {},
    tags: ['Advanced'],
    actions: [bcdSet('bootlog', 'Yes')],
    warning: BITLOCKER_WARNING,
    references: [BCD_REF],
  },
  {
    id: 'boot.disable-automatic-repair',
    name: 'Disable automatic repair after failed boots',
    description: 'Stops Windows from entering Automatic Repair / WinRE after an interrupted or failed startup.',
    technical:
      'recoveryenabled=No prevents the boot manager from launching Windows RE automatically, and bootstatuspolicy=IgnoreAllFailures stops ' +
      'boot/shutdown failure tracking from forcing the recovery screen. This avoids repair loops after a forced power-off (common when a game ' +
      'hard-locks the PC). The tradeoff is real: a genuinely broken boot will no longer offer repair automatically and you must boot from ' +
      'installation media to reach recovery tools.',
    category: 'boot',
    subcategory: 'Recovery',
    impact: 'Low',
    risk: 'Moderate',
    restart: 'None',
    compatibility: {},
    tags: ['Advanced'],
    actions: [bcdSet('recoveryenabled', 'No', 'Yes'), bcdSet('bootstatuspolicy', 'IgnoreAllFailures')],
    warning: `Recovery tools will no longer start automatically when Windows cannot boot. Keep a Windows installation USB available. ${BITLOCKER_WARNING}`,
    references: [BCD_REF],
  },
  {
    id: 'boot.no-startup-app-delay',
    name: 'Remove startup-app launch delay',
    description: 'Makes Explorer start Run-key and Startup-folder apps immediately after sign-in instead of after a delay.',
    technical:
      'Explorer deliberately delays launching startup programs (Run keys, Startup folder) for several seconds after the desktop appears so the ' +
      'shell can finish loading first. StartupDelayInMSec=0 under Explorer\\Serialize removes that delay for the current user. The desktop ' +
      'becomes usable with your tray apps sooner, but startup programs then compete with the shell for disk/CPU during the first seconds. ' +
      'Does not affect services or scheduled tasks.',
    category: 'boot',
    subcategory: 'Sign-in',
    impact: 'Low',
    risk: 'Low',
    restart: 'None',
    compatibility: {},
    tags: [],
    actions: [dword(EXPLORER_SERIALIZE, 'StartupDelayInMSec', 0, null)],
  },
  {
    id: 'boot.disable-first-logon-animation',
    name: 'Disable first sign-in animation',
    description: 'Skips the "Hi / We\'re getting things ready" animation when a new user signs in for the first time.',
    technical:
      'The documented policy "Show first sign-in animation" (EnableFirstLogonAnimation=0) replaces the full-screen animation with the normal ' +
      'sign-in progress screen for new profiles. Profile creation itself still takes the same time; only the animated screen is skipped. ' +
      'Has no effect on existing profiles\' normal sign-ins.',
    category: 'boot',
    subcategory: 'Sign-in',
    impact: 'Low',
    risk: 'Low',
    restart: 'None',
    compatibility: {},
    tags: [],
    actions: [dword(SYSTEM_POLICIES, 'EnableFirstLogonAnimation', 0, null)],
    references: ['https://learn.microsoft.com/en-us/windows/client-management/mdm/policy-csp-windowslogon#enablefirstlogonanimation'],
  },
]);
