import type { PowerShellAction } from '../engine/types';
import { defineTweaks, dword, ps, MEM_MGMT } from './define';

const CONTROL = 'HKLM\\SYSTEM\\CurrentControlSet\\Control';
const FTH = 'HKLM\\SOFTWARE\\Microsoft\\FTH';
const CHROME_POLICIES = 'HKLM\\SOFTWARE\\Policies\\Google\\Chrome';

type MMAgentFeature = 'MemoryCompression' | 'PageCombining' | 'ApplicationPreLaunch';

/**
 * Get-/Enable-/Disable-MMAgent wrapper. The MMAgent cmdlets talk to the SysMain
 * service; when SysMain is disabled they throw, which is reported as "Unavailable".
 */
const mmAgent = (feature: MMAgentFeature, enable: boolean): PowerShellAction =>
  ps({
    label: `${enable ? 'Enable' : 'Disable'} MMAgent ${feature}`,
    detect: `try { $m = Get-MMAgent -ErrorAction Stop; if ($m.${feature}) { 'Enabled' } else { 'Disabled' } } catch { 'Unavailable' }`,
    apply: `${enable ? 'Enable' : 'Disable'}-MMAgent -${feature} -ErrorAction Stop`,
    revert:
      `if ($Previous -eq 'Enabled') { Enable-MMAgent -${feature} -ErrorAction Stop } ` +
      `elseif ($Previous -eq 'Disabled') { Disable-MMAgent -${feature} -ErrorAction Stop }`,
    expected: enable ? 'Enabled' : 'Disabled',
    unsupportedWhen: 'Unavailable',
  });

// ── Page file helpers ──
// State string: 'Auto' | 'Manual:None' | 'Manual:<Name>=<InitialMB>,<MaxMB>;...'
const PAGEFILE_STATE = `$c = Get-CimInstance Win32_ComputerSystem
if ($c.AutomaticManagedPagefile) { $state = 'Auto' } else {
  $s = @(Get-CimInstance Win32_PageFileSetting | Sort-Object Name)
  if ($s.Count -eq 0) { $state = 'Manual:None' } else { $state = 'Manual:' + (($s | ForEach-Object { "$($_.Name)=$($_.InitialSize),$($_.MaximumSize)" }) -join ';') }
}`;

/** Restores the exact previous page file configuration captured by PAGEFILE_STATE. */
const PAGEFILE_RESTORE = `$c = Get-CimInstance Win32_ComputerSystem
if ($Previous -eq 'Auto') {
  Set-CimInstance -InputObject $c -Property @{ AutomaticManagedPagefile = $true }
} elseif ($Previous -like 'Manual:*') {
  Set-CimInstance -InputObject $c -Property @{ AutomaticManagedPagefile = $false }
  Get-CimInstance Win32_PageFileSetting | Remove-CimInstance
  $list = $Previous.Substring(7)
  if ($list -ne 'None') {
    foreach ($e in $list.Split(';')) {
      $n, $sz = $e.Split('='); $i, $m = $sz.Split(',')
      New-CimInstance -ClassName Win32_PageFileSetting -Property @{ Name = $n } | Out-Null
      Get-CimInstance Win32_PageFileSetting | Where-Object { $_.Name -eq $n } | Set-CimInstance -Property @{ InitialSize = [uint32]$i; MaximumSize = [uint32]$m }
    }
  }
}`;

/** Target sizes for the preallocated page file (MB): initial = RAM clamped to 8-32 GB; max = 3x RAM capped at 1/8 of the system volume (Windows' own system-managed ceiling). */
const PAGEFILE_TARGET = `$ram = [math]::Ceiling((Get-CimInstance Win32_ComputerSystem).TotalPhysicalMemory / 1MB)
$vol = [math]::Floor((Get-CimInstance Win32_LogicalDisk -Filter "DeviceID='$env:SystemDrive'").Size / 1MB)
$init = [uint32][math]::Min([math]::Max($ram, 8192), 32768)
$max = [uint32][math]::Max($init, [math]::Min(3 * $ram, [math]::Floor($vol / 8)))
$pf = "$env:SystemDrive\\pagefile.sys"`;

export default defineTweaks([
  {
    id: 'ram.disable-memory-compression',
    name: 'Disable memory compression',
    description: 'Stops Windows from compressing pages in RAM, trading memory capacity for a little less CPU work.',
    technical:
      'Since Windows 10, the memory manager compresses pages that would otherwise be trimmed to the page file and keeps them in the ' +
      '"Memory Compression" store (a process owned by SysMain). Compressing and decompressing costs CPU time on whichever core faults the ' +
      'page in. With plenty of free RAM (32 GB+) the store is rarely used and disabling it changes almost nothing; with 8-16 GB it actively ' +
      'prevents hard faults to disk, so disabling it usually makes things WORSE. Takes effect after a reboot; requires SysMain to be running.',
    category: 'ram',
    subcategory: 'Memory manager',
    impact: 'Experimental',
    risk: 'Moderate',
    restart: 'Required',
    compatibility: { note: 'Only sensible with 32 GB RAM or more. Requires the SysMain service to be running.' },
    tags: ['Experimental', 'Advanced', 'Requires restart', 'Potentially conflicting'],
    actions: [mmAgent('MemoryCompression', false)],
    conflicts: ['ram.enable-memory-compression'],
    warning: 'On systems with 16 GB RAM or less this typically increases paging to disk and stutter. Measure before keeping.',
    references: ['https://learn.microsoft.com/en-us/powershell/module/mmagent/disable-mmagent'],
  },
  {
    id: 'ram.enable-memory-compression',
    name: 'Enable memory compression (low-RAM systems)',
    description: 'Re-enables RAM page compression, which reduces disk paging on systems with 16 GB or less.',
    technical:
      'Many "optimizer" guides disable memory compression. On low-memory machines that forces trimmed pages straight to the page file, ' +
      'turning soft faults (microseconds, decompress from RAM) into hard faults (milliseconds, read from disk). Re-enabling the compression ' +
      'store restores the Windows default and is the right choice for 8-16 GB systems running a game plus browser/voice chat. Takes effect ' +
      'after a reboot; requires SysMain to be running.',
    category: 'ram',
    subcategory: 'Memory manager',
    impact: 'Medium',
    risk: 'Low',
    restart: 'Required',
    compatibility: { note: 'Recommended for 16 GB RAM or less. Requires the SysMain service to be running.' },
    tags: ['Recommended', 'Requires restart', 'Potentially conflicting'],
    actions: [mmAgent('MemoryCompression', true)],
    conflicts: ['ram.disable-memory-compression'],
    references: ['https://learn.microsoft.com/en-us/powershell/module/mmagent/enable-mmagent'],
  },
  {
    id: 'ram.disable-page-combining',
    name: 'Disable page combining',
    description: 'Stops the periodic background scan that merges identical memory pages.',
    technical:
      'Page combining (Windows 8+) periodically hashes private pages and merges identical ones into a single copy-on-write page, saving a ' +
      'small amount of RAM. The scan runs as low-priority background work and the merged pages incur a copy-on-write fault when written again. ' +
      'On systems with ample RAM the savings are irrelevant, so disabling it removes a source of background memory-manager activity. Gains are ' +
      'small; with little RAM leave it enabled.',
    category: 'ram',
    subcategory: 'Memory manager',
    impact: 'Low',
    risk: 'Low',
    restart: 'Recommended',
    compatibility: { note: 'Requires the SysMain service to be running.' },
    tags: ['Advanced'],
    actions: [mmAgent('PageCombining', false)],
    references: ['https://learn.microsoft.com/en-us/powershell/module/mmagent/disable-mmagent'],
  },
  {
    id: 'ram.disable-application-prelaunch',
    name: 'Disable UWP application prelaunch',
    description: 'Stops Windows from launching frequently-used Store apps in the background before you open them.',
    technical:
      'Application PreLaunch starts packaged (UWP/Store) apps that the user is predicted to open in a suspended state so they appear faster. ' +
      'Each prelaunched app holds its working set in RAM and briefly uses CPU and disk when it is launched. Disabling it frees that memory at ' +
      'the cost of slower first launch of those apps. Has no effect on classic Win32 programs or games.',
    category: 'ram',
    subcategory: 'Background memory',
    impact: 'Low',
    risk: 'Low',
    restart: 'Recommended',
    compatibility: { note: 'Requires the SysMain service to be running.' },
    tags: ['Recommended'],
    actions: [mmAgent('ApplicationPreLaunch', false)],
    references: ['https://learn.microsoft.com/en-us/powershell/module/mmagent/disable-mmagent'],
  },
  {
    id: 'ram.disable-paging-executive',
    name: 'Keep kernel and drivers resident (DisablePagingExecutive)',
    description: 'Prevents pageable kernel-mode code and data from being written to the page file.',
    technical:
      'DisablePagingExecutive=1 tells the memory manager not to trim the pageable sections of ntoskrnl and drivers. On a machine with plenty ' +
      'of RAM those pages are almost never trimmed anyway, so the measurable effect is close to zero; under memory pressure it removes a few ' +
      'MB from what can be reclaimed for applications. Mostly useful for kernel debugging. Included for transparency because it is a widely ' +
      'repeated tweak.',
    category: 'ram',
    subcategory: 'Memory manager',
    impact: 'Experimental',
    risk: 'Low',
    restart: 'Required',
    compatibility: {},
    tags: ['Experimental', 'Requires restart'],
    actions: [dword(MEM_MGMT, 'DisablePagingExecutive', 1, 0)],
  },
  {
    id: 'ram.pagefile-system-managed',
    name: 'System-managed page file',
    description: 'Lets Windows size the page file automatically (the default) — fixes broken manual or disabled configurations.',
    technical:
      'With AutomaticManagedPagefile the page file starts at a size derived from RAM and crash-dump settings and can grow up to 3x RAM (max ' +
      '1/8 of the volume), so the commit limit expands instead of applications failing allocation. Many games reserve large commit amounts ' +
      'without using them; a too-small or disabled page file makes them crash with "out of memory" even when RAM is free. The previous manual ' +
      'configuration (every drive and size) is captured and restored exactly on revert. Takes effect after a reboot.',
    category: 'ram',
    subcategory: 'Page file',
    impact: 'Medium',
    risk: 'Low',
    restart: 'Required',
    compatibility: {},
    tags: ['Recommended', 'Requires restart', 'Potentially conflicting'],
    actions: [
      ps({
        label: 'Page file: automatic management',
        detect: `${PAGEFILE_STATE}\n$state`,
        apply: `Set-CimInstance -InputObject (Get-CimInstance Win32_ComputerSystem) -Property @{ AutomaticManagedPagefile = $true }`,
        revert: PAGEFILE_RESTORE,
        expected: 'Auto',
      }),
    ],
    conflicts: ['ram.pagefile-preallocated', 'ram.disable-pagefile'],
    references: [
      'https://learn.microsoft.com/en-us/troubleshoot/windows-client/performance/how-to-determine-the-appropriate-page-file-size-for-64-bit-versions-of-windows',
    ],
  },
  {
    id: 'ram.pagefile-preallocated',
    name: 'Preallocated page file on system drive',
    description: 'Creates the page file at a large initial size so it never has to grow during a gaming session.',
    technical:
      'A system-managed page file starts small and is extended on demand when commit charge approaches the commit limit; the extension ' +
      'happens synchronously in the faulting/allocating thread and can coincide with a stutter. This sets a single page file on the system ' +
      'drive with initial size = installed RAM (clamped to 8-32 GB) and maximum = 3x RAM capped at 1/8 of the volume (the same ceiling Windows ' +
      'uses), so growth headroom is kept. On NVMe the gain is small; the main benefit is a predictable commit limit. Uses disk space equal to ' +
      'the initial size. Previous configuration is restored exactly on revert.',
    category: 'ram',
    subcategory: 'Page file',
    impact: 'Low',
    risk: 'Low',
    restart: 'Required',
    compatibility: { note: 'Needs free space on the system drive at least equal to installed RAM (8-32 GB).' },
    tags: ['Advanced', 'Requires restart', 'Potentially conflicting'],
    actions: [
      ps({
        label: 'Page file: preallocated fixed initial size',
        detect:
          `${PAGEFILE_STATE}\n${PAGEFILE_TARGET}\n` +
          `$s = @(Get-CimInstance Win32_PageFileSetting)\n` +
          `if (-not $c.AutomaticManagedPagefile -and $s.Count -eq 1 -and $s[0].Name -eq $pf -and $s[0].InitialSize -eq $init -and $s[0].MaximumSize -eq $max) { 'Preallocated' } else { $state }`,
        apply:
          `${PAGEFILE_TARGET}\n` +
          `Set-CimInstance -InputObject (Get-CimInstance Win32_ComputerSystem) -Property @{ AutomaticManagedPagefile = $false }\n` +
          `Get-CimInstance Win32_PageFileSetting | Where-Object { $_.Name -ne $pf } | Remove-CimInstance\n` +
          `if (-not (Get-CimInstance Win32_PageFileSetting | Where-Object { $_.Name -eq $pf })) { New-CimInstance -ClassName Win32_PageFileSetting -Property @{ Name = $pf } | Out-Null }\n` +
          `Get-CimInstance Win32_PageFileSetting | Where-Object { $_.Name -eq $pf } | Set-CimInstance -Property @{ InitialSize = $init; MaximumSize = $max }`,
        revert: PAGEFILE_RESTORE,
        expected: 'Preallocated',
      }),
    ],
    conflicts: ['ram.pagefile-system-managed', 'ram.disable-pagefile'],
    references: [
      'https://learn.microsoft.com/en-us/troubleshoot/windows-client/performance/how-to-determine-the-appropriate-page-file-size-for-64-bit-versions-of-windows',
    ],
  },
  {
    id: 'ram.disable-pagefile',
    name: 'Disable the page file (not recommended)',
    description: 'Removes every page file — caps total commit at physical RAM; applications crash when it runs out.',
    technical:
      'Without a page file the commit limit equals installed RAM (minus what the kernel uses). Windows does not page private memory to disk, ' +
      'but it still evicts file-backed pages (executables, DLLs, mapped game assets) under pressure, so "no paging" is a myth. Games, browsers ' +
      'and drivers routinely reserve commit they never touch, so allocation failures and crashes appear long before RAM is actually full. ' +
      'Kernel crash dumps also cannot be written. There is no performance gain on systems that were not already paging heavily.',
    category: 'ram',
    subcategory: 'Page file',
    impact: 'Experimental',
    risk: 'High',
    restart: 'Required',
    compatibility: {},
    tags: ['Experimental', 'Advanced', 'Requires restart', 'Potentially conflicting'],
    actions: [
      ps({
        label: 'Page file: none',
        detect: `${PAGEFILE_STATE}\n$state`,
        apply:
          `Set-CimInstance -InputObject (Get-CimInstance Win32_ComputerSystem) -Property @{ AutomaticManagedPagefile = $false }\n` +
          `Get-CimInstance Win32_PageFileSetting | Remove-CimInstance`,
        revert: PAGEFILE_RESTORE,
        expected: 'Manual:None',
      }),
    ],
    conflicts: ['ram.pagefile-system-managed', 'ram.pagefile-preallocated'],
    warning:
      'Strongly discouraged. Expect "out of memory" crashes in games and browsers once commit reaches installed RAM, and no crash dumps for BSOD diagnosis.',
    references: [
      'https://learn.microsoft.com/en-us/troubleshoot/windows-client/performance/how-to-determine-the-appropriate-page-file-size-for-64-bit-versions-of-windows',
    ],
  },
  {
    id: 'ram.svchost-split-threshold',
    name: 'Group services into shared svchost processes',
    description: 'Raises the svchost split threshold so services share host processes as on pre-1703 Windows.',
    technical:
      'Since Windows 10 1703, if installed RAM exceeds SvcHostSplitThresholdInKB (default 0x380000 KB = 3.5 GB) each service runs in its own ' +
      'svchost.exe. Setting the threshold above installed RAM (here 256 GB) restores grouping: ~60-100 fewer processes and a few hundred MB ' +
      'less private memory/handles. The tradeoff is isolation: a crashing service takes its group down, and per-service resource attribution ' +
      'in Task Manager is lost. CPU/FPS effect is negligible; it is a RAM-footprint tweak.',
    category: 'ram',
    subcategory: 'Background memory',
    impact: 'Low',
    risk: 'Moderate',
    restart: 'Required',
    compatibility: { minBuild: 15063 },
    tags: ['Advanced', 'Requires restart'],
    actions: [dword(CONTROL, 'SvcHostSplitThresholdInKB', 0x10000000, 0x380000)],
    warning: 'Reduces fault isolation between Windows services; one failing service can restart several others.',
    references: ['https://learn.microsoft.com/en-us/windows/application-management/svchost-service-refactoring'],
  },
  {
    id: 'ram.disable-fault-tolerant-heap',
    name: 'Disable Fault Tolerant Heap',
    description: 'Stops Windows from silently applying slower heap mitigations to programs that crashed in the past.',
    technical:
      'The Fault Tolerant Heap (Windows 7+) watches for applications that crash with heap corruption and, after repeated crashes, transparently ' +
      'applies mitigations (padding, delayed frees) to that executable. Those shims add allocation overhead and extra memory use, and they stay ' +
      'applied even after the bug was fixed by a game update. Microsoft documents Enabled=0 under HKLM\\Software\\Microsoft\\FTH to turn it off. ' +
      'Genuinely buggy programs may crash more often without it.',
    category: 'ram',
    subcategory: 'Heap',
    impact: 'Low',
    risk: 'Low',
    restart: 'Recommended',
    compatibility: {},
    tags: ['Gaming'],
    actions: [dword(FTH, 'Enabled', 0, 1)],
    references: ['https://learn.microsoft.com/en-us/windows/win32/win7appqual/fault-tolerant-heap'],
  },
  {
    id: 'ram.clear-pagefile-at-shutdown',
    name: 'Wipe page file at shutdown (privacy)',
    description: 'Overwrites the page file on shutdown so its contents cannot be read offline — slows shutdown, no performance gain.',
    technical:
      'ClearPageFileAtShutdown=1 makes the memory manager zero every page-file page during shutdown, so secrets paged out of RAM cannot be ' +
      'recovered from the disk. This is a security setting, often misrepresented as a performance tweak: it adds seconds to minutes to every ' +
      'full shutdown (proportional to page file size) and does nothing for runtime speed. A Fast Startup (hybrid) shutdown hibernates the ' +
      'kernel session instead, so the wipe only happens on restarts and full shutdowns.',
    category: 'ram',
    subcategory: 'Page file',
    impact: 'Low',
    risk: 'Low',
    restart: 'Required',
    compatibility: {},
    tags: ['Privacy', 'Requires restart'],
    actions: [dword(MEM_MGMT, 'ClearPageFileAtShutdown', 1, 0)],
    warning: 'Makes shutdown noticeably slower. This is a privacy option, not an optimization.',
  },
  {
    id: 'ram.disable-chrome-background',
    name: 'Stop Google Chrome running in the background',
    description: 'Prevents Chrome from keeping processes alive after its last window is closed.',
    technical:
      'Chrome\'s background mode ("Continue running background apps when Google Chrome is closed") keeps the browser process and extension ' +
      'processes resident with a tray icon. The documented enterprise policy BackgroundModeEnabled=0 forces it off, so closing Chrome before ' +
      'launching a game actually frees its memory. Has no effect if Chrome is not installed. Chrome will show "Managed by your organization".',
    category: 'ram',
    subcategory: 'Background memory',
    impact: 'Low',
    risk: 'Low',
    restart: 'None',
    compatibility: { note: 'Only relevant when Google Chrome is installed.' },
    tags: [],
    actions: [dword(CHROME_POLICIES, 'BackgroundModeEnabled', 0, null)],
    references: ['https://chromeenterprise.google/policies/#BackgroundModeEnabled'],
  },
]);
