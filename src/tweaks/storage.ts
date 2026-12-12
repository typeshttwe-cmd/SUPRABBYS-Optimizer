import { defineTweaks, dword, powercfg, ps, task, CV } from './define';

/** PowerShell scripts are written with String.raw so registry backslashes survive untouched. */
const R = String.raw;

const FILESYSTEM = 'HKLM\\SYSTEM\\CurrentControlSet\\Control\\FileSystem';
const STORAGE_SENSE = `${CV}\\StorageSense\\Parameters\\StoragePolicy`;
/** AHCI Link Power Management - HIPM/DIPM (hidden). Index 0 = Active, 1 = HIPM, 2 = HIPM+DIPM, 3 = DIPM, 4 = Lowest. */
const AHCI_HIPM_DIPM = '0b2d69d7-a2a1-449c-9680-f91c70521c60';
/** One-shot maintenance markers (cleanup tweaks have no persistent system state to detect). */
const MARKER_KEY = R`HKLM:\SOFTWARE\SUPRABBYS\Maintenance`;

/** detect/revert for a one-shot maintenance job tracked by a timestamp marker valid for `days`. */
const oneShot = (label: string, marker: string, days: number, apply: string, note: string) =>
  ps({
    label,
    detect:
      R`$t=(Get-ItemProperty -Path '${MARKER_KEY}' -Name '${marker}' -ErrorAction SilentlyContinue).'${marker}'; ` +
      R`if($t -and ([datetime]::UtcNow - [datetime]::Parse($t,[Globalization.CultureInfo]::InvariantCulture).ToUniversalTime()).TotalDays -lt ${String(days)}){'done'} else {'pending'}`,
    apply:
      apply +
      R`; New-Item -Path '${MARKER_KEY}' -Force | Out-Null; ` +
      R`New-ItemProperty -Path '${MARKER_KEY}' -Name '${marker}' -PropertyType String -Value ([datetime]::UtcNow.ToString('o')) -Force | Out-Null`,
    revert: R`Write-Output '${note}'; Remove-ItemProperty -Path '${MARKER_KEY}' -Name '${marker}' -ErrorAction SilentlyContinue`,
    expected: 'done',
  });

export default defineTweaks([
  // ───────────────────────────── SSD health ─────────────────────────────
  {
    id: 'storage.trim-enabled',
    name: 'Ensure TRIM (delete notifications) is enabled',
    description: 'Makes sure NTFS tells SSDs which blocks are free so the drive can keep write performance up.',
    technical:
      'DisableDeleteNotify = 0 (the default) lets NTFS send TRIM/UNMAP commands when files are deleted and lets the Optimize Drives task ' +
      'issue periodic re-trims. With TRIM off, an SSD controller cannot tell free pages from live data, so garbage collection copies stale ' +
      'data and sustained write speed and endurance degrade over time. Applied with "fsutil behavior set DisableDeleteNotify 0" (immediate); ' +
      'detected from the FileSystem\\DisableDeleteNotification value fsutil maintains. Only restores the default if something disabled it.',
    category: 'storage',
    subcategory: 'SSD',
    impact: 'Medium',
    risk: 'Low',
    restart: 'None',
    compatibility: { requiresSsd: true },
    tags: ['Recommended'],
    actions: [
      ps({
        label: 'NTFS DisableDeleteNotify',
        detect: R`$v=(Get-ItemProperty -Path 'HKLM:\SYSTEM\CurrentControlSet\Control\FileSystem' -Name DisableDeleteNotification -ErrorAction SilentlyContinue).DisableDeleteNotification; if($null -eq $v){'0'} else {"$v"}`,
        apply: R`fsutil behavior set DisableDeleteNotify 0 | Out-Null; if($LASTEXITCODE -ne 0){ throw 'fsutil failed' }`,
        revert: R`if($Previous -eq '1'){ fsutil behavior set DisableDeleteNotify 1 | Out-Null }`,
        expected: '0',
      }),
    ],
    references: ['https://learn.microsoft.com/en-us/windows-server/administration/windows-commands/fsutil-behavior'],
  },
  {
    id: 'storage.scheduled-optimization-enabled',
    name: 'Keep scheduled drive optimization enabled',
    description: 'Ensures the weekly Optimize Drives task runs — on SSDs it re-trims, it does not defragment.',
    technical:
      'The \\Microsoft\\Windows\\Defrag\\ScheduledDefrag task runs defrag.exe, which is media-aware: on SSDs it issues a full-volume re-trim ' +
      '(plus an occasional light defrag only when volume shadow copies make fragmentation of metadata a problem); on HDDs it defragments. ' +
      'Many "SSD tweak" guides disable it, which removes the re-trim safety net. It runs in maintenance windows, so it does not compete ' +
      'with games. This restores the default (enabled) state.',
    category: 'storage',
    subcategory: 'SSD',
    impact: 'Low',
    risk: 'Low',
    restart: 'None',
    compatibility: {},
    tags: ['Recommended'],
    actions: [task('\\Microsoft\\Windows\\Defrag\\ScheduledDefrag', true)],
    references: ['https://learn.microsoft.com/en-us/powershell/module/storage/optimize-volume'],
  },

  // ───────────────────────────── NTFS behavior ─────────────────────────────
  {
    id: 'storage.ntfs-last-access-off',
    name: 'Disable NTFS last-access timestamp updates',
    description: 'Stops NTFS from writing a metadata update every time a file or folder is read.',
    technical:
      'NtfsDisableLastAccessUpdate: 0x80000000 = user-managed, updates on; 0x80000001 = user-managed, updates off; 0x80000002 = system-managed ' +
      '(default since Windows 10 1803), on; 0x80000003 = system-managed, off. In system-managed mode Windows already disables updates on ' +
      'system volumes larger than 128 GB, so on most gaming PCs this only pins the existing behavior. When updates are on, reads dirty MFT ' +
      'records that must be flushed later (lazy, up to 1 h granularity). Tools relying on last-access times (some backup/tiering software) ' +
      'lose that data. Applies after restart.',
    category: 'storage',
    subcategory: 'NTFS',
    impact: 'Low',
    risk: 'Low',
    restart: 'Recommended',
    compatibility: {},
    tags: ['Recommended'],
    actions: [dword(FILESYSTEM, 'NtfsDisableLastAccessUpdate', 0x80000001, 0x80000002)],
    references: ['https://learn.microsoft.com/en-us/windows-server/administration/windows-commands/fsutil-behavior'],
  },
  {
    id: 'storage.disable-8dot3-names',
    name: 'Disable 8.3 short-name creation (all volumes)',
    description: 'Stops NTFS generating legacy DOS-style short names (PROGRA~1) for new files.',
    technical:
      'NtfsDisable8dot3NameCreation: 0 = create on all volumes, 1 = disable on all volumes, 2 = per-volume setting (default), 3 = disable ' +
      'except on the system volume. Generating short names costs extra directory work, which becomes measurable in folders with very large ' +
      'numbers of similarly named files (shader caches, mod folders). Only affects files created afterwards — existing short names stay ' +
      '(strip with "fsutil 8dot3name strip", not done here). Some very old 16-bit-era installers rely on short names.',
    category: 'storage',
    subcategory: 'NTFS',
    impact: 'Low',
    risk: 'Low',
    restart: 'Recommended',
    compatibility: {},
    tags: ['Advanced'],
    actions: [dword(FILESYSTEM, 'NtfsDisable8dot3NameCreation', 1, 2)],
    warning: 'Rare legacy installers that hard-code short paths may fail on newly created folders.',
    references: ['https://learn.microsoft.com/en-us/windows-server/administration/windows-commands/fsutil-8dot3name'],
  },
  {
    id: 'storage.ntfs-memory-usage',
    name: 'NTFS memory usage: increased (2)',
    description: 'Lets NTFS use more paged-pool memory for caching file-system metadata.',
    technical:
      'NtfsMemoryUsage (fsutil behavior set memoryusage): 0/1 = default, 2 = increase the size of NTFS lookaside lists and memory thresholds ' +
      'for metadata caching. Benefits workloads that touch very many files (large game libraries being verified, compiling, asset tools) ' +
      'and has no effect on GPU-bound frame rates. Costs some paged pool; Microsoft notes it is mainly useful on systems with ample RAM. ' +
      'Requires a restart.',
    category: 'storage',
    subcategory: 'NTFS',
    impact: 'Low',
    risk: 'Low',
    restart: 'Required',
    compatibility: { note: 'Best with 16 GB+ RAM' },
    tags: ['Advanced', 'Requires restart'],
    actions: [dword(FILESYSTEM, 'NtfsMemoryUsage', 2, 0)],
    references: ['https://learn.microsoft.com/en-us/windows-server/administration/windows-commands/fsutil-behavior'],
  },

  // ───────────────────────────── Disk power ─────────────────────────────
  {
    id: 'storage.ahci-link-power-active',
    name: 'AHCI link power management: Active (no HIPM/DIPM)',
    description: 'Keeps SATA links fully powered instead of entering Partial/Slumber states.',
    technical:
      'The hidden "AHCI Link Power Management - HIPM/DIPM" setting (SUB_DISK 0b2d69d7-a2a1-449c-9680-f91c70521c60) chooses whether the AHCI ' +
      'driver lets SATA links enter Partial/Slumber power states (host- or device-initiated). Waking a link from Slumber can take up to ~10 ms, ' +
      'adding latency to the first I/O after idle. 0 = Active disables link power management. Only affects SATA devices on the inbox AHCI ' +
      'driver (StorAHCI); NVMe drives are not affected. The setting is unhidden in Power Options.',
    category: 'storage',
    subcategory: 'Power',
    impact: 'Low',
    risk: 'Low',
    restart: 'None',
    compatibility: { note: 'SATA drives on the Microsoft AHCI driver' },
    tags: ['Latency', 'Hardware-specific', 'Laptop caution'],
    actions: [powercfg('SUB_DISK', AHCI_HIPM_DIPM, 0, 0, { unhide: true })],
  },

  // ───────────────────────────── Space ─────────────────────────────
  {
    id: 'storage.reserved-storage-off',
    name: 'Disable Reserved Storage',
    description: 'Releases the ~7 GB Windows sets aside for updates, temp files and caches.',
    technical:
      'Reserved Storage (Windows 10 1903+) keeps a fixed reservation on the system volume so updates can install when the disk is nearly full. ' +
      'Set-WindowsReservedStorageState -State Disabled (equivalent to DISM /Set-ReservedStorageState) returns that space. The change is ' +
      'refused while an update is pending — reboot and retry. Afterwards, updates on a nearly-full disk may fail with low-space errors. ' +
      'Space only; no performance effect.',
    category: 'storage',
    subcategory: 'Space',
    impact: 'Low',
    risk: 'Low',
    restart: 'None',
    compatibility: { minBuild: 18362 },
    tags: ['Advanced'],
    actions: [
      ps({
        label: 'Reserved Storage state',
        detect: R`try { "$((Get-WindowsReservedStorageState -ErrorAction Stop).ReservedStorageState)" } catch { 'unsupported' }`,
        apply: R`Set-WindowsReservedStorageState -State Disabled -ErrorAction Stop | Out-Null`,
        revert: R`if($Previous -eq 'Enabled'){ Set-WindowsReservedStorageState -State Enabled -ErrorAction Stop | Out-Null }`,
        expected: 'Disabled',
        unsupportedWhen: 'unsupported',
      }),
    ],
    warning: 'Fails while Windows Update has a pending operation. Keep enough free space for feature updates.',
    references: ['https://learn.microsoft.com/en-us/windows-hardware/manufacture/desktop/dism-reserved-storage-command-line-options'],
  },
  {
    id: 'storage.storage-sense-enable',
    name: 'Enable Storage Sense',
    description: 'Lets Windows automatically clean temporary files and the recycle bin according to its default schedule.',
    technical:
      'Storage Sense (StoragePolicy\\01 = 1) runs during low disk space or on its configured cadence and removes temporary app files and, per ' +
      'its defaults, recycle-bin items older than 30 days. It keeps game drives from slowly filling with temp data. Downloads-folder cleanup is ' +
      'off by default and is not changed here. Per-user setting; a Group Policy can override it.',
    category: 'storage',
    subcategory: 'Space',
    impact: 'Low',
    risk: 'Low',
    restart: 'None',
    compatibility: {},
    tags: [],
    actions: [dword(STORAGE_SENSE, '01', 1, null)],
    references: ['https://learn.microsoft.com/en-us/windows/configuration/storage/storage-sense'],
  },

  // ───────────────────────────── Cleanup (irreversible) ─────────────────────────────
  {
    id: 'storage.cleanup-temp-files',
    name: 'Clean temporary files (older than 24 h)',
    description: 'Deletes files older than one day from the user and Windows temp folders.',
    technical:
      'Removes files last written more than 24 hours ago from %TEMP% and C:\\Windows\\Temp, skipping files in use. The age filter avoids ' +
      'breaking installers or apps that are currently using their temp files. This is a one-shot maintenance job: the "applied" state is a ' +
      'timestamp marker valid for 7 days, and revert cannot restore deleted files — it only prints a note and clears the marker.',
    category: 'storage',
    subcategory: 'Cleanup',
    impact: 'Low',
    risk: 'Low',
    restart: 'None',
    compatibility: {},
    tags: ['Irreversible'],
    actions: [
      oneShot(
        'Delete temp files older than 24 h',
        'TempCleanup',
        7,
        R`$c=(Get-Date).AddDays(-1); foreach($d in @($env:TEMP, "$env:SystemRoot\Temp")){ if(Test-Path $d){ ` +
          R`Get-ChildItem -LiteralPath $d -Recurse -Force -File -ErrorAction SilentlyContinue | Where-Object { $_.LastWriteTime -lt $c } | Remove-Item -Force -ErrorAction SilentlyContinue; ` +
          R`Get-ChildItem -LiteralPath $d -Recurse -Force -Directory -ErrorAction SilentlyContinue | Sort-Object { $_.FullName.Length } -Descending | ` +
          R`Where-Object { -not (Get-ChildItem -LiteralPath $_.FullName -Force -ErrorAction SilentlyContinue) } | Remove-Item -Force -ErrorAction SilentlyContinue } }`,
        'Deleted temporary files cannot be restored.',
      ),
    ],
    warning: 'Irreversible: deleted temp files cannot be recovered. Close installers before running.',
  },
  {
    id: 'storage.component-store-cleanup',
    name: 'Clean up the WinSxS component store',
    description: 'Runs DISM StartComponentCleanup to remove superseded Windows component versions.',
    technical:
      '"DISM /Online /Cleanup-Image /StartComponentCleanup" removes component versions superseded by installed cumulative updates, immediately ' +
      'rather than after the 30-day grace period the scheduled servicing task uses. /ResetBase is NOT used, so installed updates remain ' +
      'uninstallable, but the superseded versions are gone permanently. It can take 5-30+ minutes and is CPU/disk heavy while running. ' +
      'One-shot job tracked by a 30-day marker; revert cannot restore removed components and only prints a note.',
    category: 'storage',
    subcategory: 'Cleanup',
    impact: 'Low',
    risk: 'Low',
    restart: 'None',
    compatibility: {},
    tags: ['Irreversible'],
    actions: [
      oneShot(
        'DISM StartComponentCleanup',
        'ComponentCleanup',
        30,
        R`Dism.exe /Online /Cleanup-Image /StartComponentCleanup /Quiet /NoRestart | Out-Null; if($LASTEXITCODE -ne 0 -and $LASTEXITCODE -ne 3010){ throw "DISM exited with $LASTEXITCODE" }`,
        'Removed superseded components cannot be restored.',
      ),
    ],
    warning: 'Irreversible and long-running (can exceed 30 minutes, heavy disk/CPU use). Do not run while gaming.',
    references: ['https://learn.microsoft.com/en-us/windows-hardware/manufacture/desktop/clean-up-the-winsxs-folder'],
  },
]);
