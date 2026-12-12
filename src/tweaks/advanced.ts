import type { PowerShellAction } from '../engine/types';
import { defineTweaks, dword, sz, ps, SESSION_MGR } from './define';

const CONTROL = 'HKLM\\SYSTEM\\CurrentControlSet\\Control';
const CRASH_CONTROL = `${CONTROL}\\CrashControl`;
const SYSTEM_POLICIES = 'HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Policies\\System';
const EXPLORER_POLICIES = 'HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Policies\\Explorer';
const WSH_SETTINGS = 'HKLM\\SOFTWARE\\Microsoft\\Windows Script Host\\Settings';
const DESKTOP = 'HKCU\\Control Panel\\Desktop';

/** Windows optional feature disable with exact restore. Absent features (removed from newer builds) report "Absent". */
const disableFeature = (feature: string): PowerShellAction =>
  ps({
    label: `Disable optional feature ${feature}`,
    detect:
      `$f = Get-WindowsOptionalFeature -Online -FeatureName ${feature} -ErrorAction SilentlyContinue\n` +
      `if (-not $f) { 'Absent' } elseif ("$($f.State)" -like 'Enable*') { 'Enabled' } else { 'Disabled' }`,
    apply: `Disable-WindowsOptionalFeature -Online -FeatureName ${feature} -NoRestart -ErrorAction Stop | Out-Null`,
    revert: `if ($Previous -eq 'Enabled') { Enable-WindowsOptionalFeature -Online -FeatureName ${feature} -All -NoRestart -ErrorAction Stop | Out-Null }`,
    expected: 'Disabled',
    unsupportedWhen: 'Absent',
  });

/** Microsoft Defender preference (Set-MpPreference). Reports "Unavailable" when Defender is not running (third-party AV). */
const mpPreference = (name: string, value: number | boolean): PowerShellAction => {
  const literal = typeof value === 'boolean' ? (value ? '$true' : '$false') : String(value);
  const restore = typeof value === 'boolean' ? '([bool]::Parse($Previous))' : '([int]$Previous)';
  return ps({
    label: `Defender ${name}`,
    detect: `try { $p = Get-MpPreference -ErrorAction Stop; [string]$p.${name} } catch { 'Unavailable' }`,
    apply: `Set-MpPreference -${name} ${literal} -ErrorAction Stop`,
    revert: `if ($Previous -ne 'Unavailable') { Set-MpPreference -${name} ${restore} -ErrorAction Stop }`,
    expected: typeof value === 'boolean' ? (value ? 'True' : 'False') : String(value),
    unsupportedWhen: 'Unavailable',
  });
};

const MP_REF = 'https://learn.microsoft.com/en-us/powershell/module/defender/set-mppreference';
const DUMP_REF = 'https://learn.microsoft.com/en-us/troubleshoot/windows-server/performance/memory-dump-file-options';

export default defineTweaks([
  // ── Microsoft Defender scan impact ──
  {
    id: 'advanced.defender-scan-cpu-limit',
    name: 'Limit Defender scan CPU usage to 20%',
    description: 'Lowers the average CPU load Microsoft Defender targets during scheduled scans from 50% to 20%.',
    technical:
      'ScanAvgCPULoadFactor sets the average CPU percentage a Defender scan aims for (default 50). With ThrottleForScheduledScanOnly at its ' +
      'default (true) the throttle applies to scheduled scans, which is when a scan is most likely to overlap a gaming session. It is a target, ' +
      'not a hard cap, and scans take longer. Real-time protection is unaffected. Settings may be overridden by Group Policy/Intune.',
    category: 'advanced',
    subcategory: 'Microsoft Defender',
    impact: 'Low',
    risk: 'Low',
    restart: 'None',
    compatibility: { note: 'Requires Microsoft Defender Antivirus to be the active antivirus.' },
    tags: ['Recommended', 'Gaming'],
    actions: [mpPreference('ScanAvgCPULoadFactor', 20)],
    references: [MP_REF],
  },
  {
    id: 'advanced.defender-low-cpu-priority',
    name: 'Run Defender scheduled scans at low CPU priority',
    description: 'Makes Microsoft Defender scheduled scans run with low CPU priority so foreground apps win CPU contention.',
    technical:
      'EnableLowCpuPriority=true lowers the scheduling priority of Defender\'s scheduled-scan threads (default false). Unlike the CPU load ' +
      'factor, this reacts immediately when a game needs the CPU: the scan only uses otherwise idle time. Scans may take longer to finish. ' +
      'Real-time protection keeps its normal priority.',
    category: 'advanced',
    subcategory: 'Microsoft Defender',
    impact: 'Low',
    risk: 'Low',
    restart: 'None',
    compatibility: { note: 'Requires Microsoft Defender Antivirus to be the active antivirus.' },
    tags: ['Recommended', 'Gaming'],
    actions: [mpPreference('EnableLowCpuPriority', true)],
    references: [MP_REF],
  },
  // ── Diagnostics ──
  {
    id: 'advanced.verbose-status-messages',
    name: 'Verbose startup/shutdown status messages',
    description: 'Shows which component Windows is waiting on during startup, shutdown, sign-in and sign-out.',
    technical:
      'The VerboseStatus policy replaces generic "Please wait" screens with detailed messages such as "Stopping services" or "Applying ' +
      'Group Policy". Useful to identify what makes boot or shutdown slow; it does not change timing itself. Ignored when the DisableStatusMessages ' +
      'policy is set.',
    category: 'advanced',
    subcategory: 'Diagnostics',
    impact: 'Low',
    risk: 'Low',
    restart: 'None',
    compatibility: {},
    tags: [],
    actions: [dword(SYSTEM_POLICIES, 'VerboseStatus', 1, null)],
    references: ['https://learn.microsoft.com/en-us/troubleshoot/windows-server/performance/enable-verbose-startup-shutdown-logon-logoff-status-messages'],
  },
  {
    id: 'advanced.small-memory-dump',
    name: 'Crash dump: small memory dump',
    description: 'Writes a small minidump (typically a few MB at most) on BSOD instead of an automatic (kernel-size) MEMORY.DMP.',
    technical:
      'CrashDumpEnabled=7 (default, Automatic memory dump) writes all kernel memory to %SystemRoot%\\MEMORY.DMP and makes Windows keep a page ' +
      'file large enough to hold it. 3 = Small memory dump writes only the stop code, loaded drivers and the faulting thread to ' +
      '%SystemRoot%\\Minidump — usually enough to identify a bad driver — saving GBs of disk and making BSOD reboots faster. Deep kernel ' +
      'analysis by Microsoft or driver vendors may need the larger dump.',
    category: 'advanced',
    subcategory: 'Diagnostics',
    impact: 'Low',
    risk: 'Low',
    restart: 'Required',
    compatibility: {},
    tags: ['Requires restart'],
    actions: [dword(CRASH_CONTROL, 'CrashDumpEnabled', 3, 7)],
    references: [DUMP_REF],
  },
  {
    id: 'advanced.no-auto-reboot-on-bsod',
    name: 'Do not auto-restart after a BSOD',
    description: 'Keeps the blue screen visible after a crash so the stop code and driver name can be read.',
    technical:
      'AutoReboot=1 (default) restarts the PC as soon as the crash dump is written, often before the stop code can be read. AutoReboot=0 ' +
      'leaves the bugcheck screen up until you power off. Purely diagnostic; the dump is still written. Not suitable for unattended machines ' +
      'that should recover by themselves.',
    category: 'advanced',
    subcategory: 'Diagnostics',
    impact: 'Low',
    risk: 'Low',
    restart: 'None',
    compatibility: {},
    tags: [],
    actions: [dword(CRASH_CONTROL, 'AutoReboot', 0, 1)],
    references: [DUMP_REF],
  },
  // ── Shutdown ──
  {
    id: 'advanced.service-kill-timeout',
    name: 'Shorter service shutdown timeout (2 s)',
    description: 'Reduces how long Windows waits for services to stop at shutdown from 5 s to 2 s.',
    technical:
      'WaitToKillServiceTimeout is the time the Service Control Manager waits for services to respond to the stop request at shutdown before ' +
      'terminating them (Windows 10/11 default 5000 ms). Lowering it only speeds up shutdowns where a service is slow to stop; well-behaved ' +
      'services stop well under the limit. A service that needed the time (databases, VM hosts, backup agents) can be killed mid-write. ' +
      'Services that register for preshutdown notification are not governed by this value.',
    category: 'advanced',
    subcategory: 'Shutdown',
    impact: 'Low',
    risk: 'Moderate',
    restart: 'Recommended',
    compatibility: {},
    tags: ['Advanced'],
    actions: [sz(CONTROL, 'WaitToKillServiceTimeout', '2000', '5000')],
    warning: 'Services that need longer to save state (databases, VM hosts, backup tools) may lose data at shutdown.',
  },
  {
    id: 'advanced.auto-end-tasks',
    name: 'Automatically close apps at shutdown',
    description: 'Shutdown no longer stops at the "This app is preventing shutdown" screen; open apps are closed automatically.',
    technical:
      'AutoEndTasks=1 for the current user makes Windows terminate applications that do not exit by themselves after the shutdown/sign-out ' +
      'timeout instead of waiting for you to choose. Shutdown and restart complete unattended, but any app with unsaved work (documents, ' +
      'editors, a game that is still saving) is killed and that data is lost.',
    category: 'advanced',
    subcategory: 'Shutdown',
    impact: 'Low',
    risk: 'Moderate',
    restart: 'None',
    compatibility: {},
    tags: ['Advanced'],
    actions: [sz(DESKTOP, 'AutoEndTasks', '1', null)],
    warning: 'Unsaved work in open applications is discarded at shutdown without prompting.',
  },
  // ── Compatibility ──
  {
    id: 'advanced.long-paths',
    name: 'Enable Win32 long paths',
    description: 'Allows long-path-aware applications to use file paths longer than 260 characters.',
    technical:
      'LongPathsEnabled=1 lifts the MAX_PATH (260 character) limit for Win32 file APIs in processes whose manifest declares longPathAware ' +
      '(e.g. modern Node.js, Python, Git, PowerShell 7). Fixes errors when mods, node_modules or deep game asset trees exceed 260 characters. ' +
      'Applications that are not long-path-aware are unaffected. Compatibility setting, no performance impact.',
    category: 'advanced',
    subcategory: 'Compatibility',
    impact: 'Low',
    risk: 'Low',
    restart: 'Recommended',
    compatibility: { minBuild: 14393 },
    tags: ['Recommended'],
    actions: [dword(`${CONTROL}\\FileSystem`, 'LongPathsEnabled', 1, 0)],
    references: ['https://learn.microsoft.com/en-us/windows/win32/fileio/maximum-file-path-limitation'],
  },
  {
    id: 'advanced.execution-policy-remotesigned',
    name: 'PowerShell execution policy: RemoteSigned (current user)',
    description: 'Lets local PowerShell scripts run while still requiring downloaded scripts to be signed.',
    technical:
      'On Windows clients the effective default is Restricted, which blocks every .ps1 file. RemoteSigned for the CurrentUser scope allows ' +
      'scripts created locally and requires a trusted signature for files carrying the Mark-of-the-Web (downloaded). Execution policy is a ' +
      'safety guard against accidental execution, not a security boundary. Group Policy settings take precedence. No performance impact.',
    category: 'advanced',
    subcategory: 'Scripting',
    impact: 'Low',
    risk: 'Low',
    restart: 'None',
    compatibility: {},
    tags: [],
    actions: [
      ps({
        label: 'Execution policy (CurrentUser)',
        detect: '[string](Get-ExecutionPolicy -Scope CurrentUser)',
        apply:
          "try { Set-ExecutionPolicy -Scope CurrentUser -ExecutionPolicy RemoteSigned -Force -ErrorAction Stop }\n" +
          "catch { if ([string](Get-ExecutionPolicy -Scope CurrentUser) -ne 'RemoteSigned') { throw } }",
        revert:
          "try { Set-ExecutionPolicy -Scope CurrentUser -ExecutionPolicy $Previous -Force -ErrorAction Stop }\n" +
          'catch { if ([string](Get-ExecutionPolicy -Scope CurrentUser) -ne $Previous) { throw } }',
        expected: 'RemoteSigned',
      }),
    ],
    references: ['https://learn.microsoft.com/en-us/powershell/module/microsoft.powershell.core/about/about_execution_policies'],
  },
  {
    id: 'advanced.disable-wpbt',
    name: 'Block firmware-injected software (WPBT)',
    description: 'Stops the motherboard firmware from making Windows run an OEM executable at every boot.',
    technical:
      'The Windows Platform Binary Table (WPBT) lets UEFI firmware hand Windows an executable that Session Manager runs at boot; OEMs use it to ' +
      'force-install utilities such as Armoury Crate or vendor update agents, which reappear after uninstalling. DisableWpbtExecution=1 under ' +
      'Session Manager makes smss skip it. Already-installed software is not removed. Some anti-theft products (e.g. Absolute) rely on WPBT.',
    category: 'advanced',
    subcategory: 'Firmware',
    impact: 'Low',
    risk: 'Low',
    restart: 'Required',
    compatibility: {},
    tags: ['Requires restart'],
    actions: [dword(SESSION_MGR, 'DisableWpbtExecution', 1, null)],
    warning: 'Firmware-based anti-theft/persistence agents (e.g. Absolute/Computrace) will stop working.',
  },
  // ── Security hardening ──
  {
    id: 'advanced.disable-smb1',
    name: 'Disable SMBv1 protocol',
    description: 'Removes the obsolete SMB 1.0 file-sharing protocol exploited by WannaCry/NotPetya.',
    technical:
      'SMBv1 lacks pre-authentication integrity, encryption and modern signing and was the vector for EternalBlue-based worms. It is not ' +
      'installed by default on Windows 10 1709+/11, so this is often already applied. Disabling it breaks access only to very old NAS devices ' +
      'or printers that speak SMB1 exclusively. Security setting, no performance impact. Requires a restart to complete.',
    category: 'advanced',
    subcategory: 'Security',
    impact: 'Low',
    risk: 'Low',
    restart: 'Required',
    compatibility: {},
    tags: ['Recommended', 'Requires restart'],
    actions: [disableFeature('SMB1Protocol')],
    references: ['https://learn.microsoft.com/en-us/windows-server/storage/file-server/troubleshoot/detect-enable-and-disable-smbv1-v2-v3'],
  },
  {
    id: 'advanced.disable-powershell-v2',
    name: 'Remove Windows PowerShell 2.0 engine',
    description: 'Disables the legacy PowerShell 2.0 engine that attackers use to bypass script logging and AMSI.',
    technical:
      'PowerShell 2.0 predates AMSI, script-block logging and constrained language mode; invoking "powershell -version 2" is a well-known ' +
      'downgrade attack. Microsoft deprecated it and removed it entirely from Windows 11 24H2, where this tweak reports as unsupported. Only ' +
      'very old scripts/tools that explicitly require v2 (and .NET 3.5) are affected. Security setting, no performance impact.',
    category: 'advanced',
    subcategory: 'Security',
    impact: 'Low',
    risk: 'Low',
    restart: 'Recommended',
    compatibility: {},
    tags: ['Recommended'],
    actions: [disableFeature('MicrosoftWindowsPowerShellV2Root')],
  },
  {
    id: 'advanced.disable-windows-script-host',
    name: 'Disable Windows Script Host',
    description: 'Blocks .vbs/.js/.wsf scripts from running via wscript/cscript, a common malware delivery path.',
    technical:
      'Windows Script Host executes VBScript and JScript files with full user rights when double-clicked; malicious e-mail attachments and ' +
      'downloads frequently use it. Enabled=0 under Windows Script Host\\Settings makes wscript.exe and cscript.exe refuse to run scripts. ' +
      'Some installers, OEM utilities and corporate logon scripts still use .vbs files and will fail. Security hardening, no performance impact.',
    category: 'advanced',
    subcategory: 'Security',
    impact: 'Low',
    risk: 'Moderate',
    restart: 'None',
    compatibility: {},
    tags: ['Advanced'],
    actions: [dword(WSH_SETTINGS, 'Enabled', 0, null)],
    warning: 'Installers or tools that rely on .vbs/.js scripts will fail until this is reverted.',
  },
  {
    id: 'advanced.disable-remote-assistance',
    name: 'Disable Remote Assistance',
    description: 'Prevents others from being invited to view or control this PC via Windows Remote Assistance.',
    technical:
      'fAllowToGetHelp=0 turns off "Allow Remote Assistance connections to this computer" and closes the related firewall rule set. Remote ' +
      'Assistance is rarely used on gaming PCs and is a common tech-support-scam vector. Remote Desktop and third-party remote tools are not ' +
      'affected. Security setting, no performance impact.',
    category: 'advanced',
    subcategory: 'Security',
    impact: 'Low',
    risk: 'Low',
    restart: 'None',
    compatibility: {},
    tags: ['Recommended', 'Privacy'],
    actions: [dword(`${CONTROL}\\Remote Assistance`, 'fAllowToGetHelp', 0, 1)],
  },
  {
    id: 'advanced.disable-autorun',
    name: 'Disable AutoRun on all drives',
    description: 'Stops autorun.inf on removable, network and optical media from launching programs automatically.',
    technical:
      'NoDriveTypeAutoRun=0xFF disables AutoRun for every drive type (the default 0x91 leaves some enabled). AutoRun from autorun.inf has been ' +
      'a classic USB-borne malware vector. AutoPlay\'s "choose what to do" prompts can still be used. Security setting, no performance impact.',
    category: 'advanced',
    subcategory: 'Security',
    impact: 'Low',
    risk: 'Low',
    restart: 'Recommended',
    compatibility: {},
    tags: ['Recommended'],
    actions: [dword(EXPLORER_POLICIES, 'NoDriveTypeAutoRun', 0xff, null)],
    references: ['https://learn.microsoft.com/en-us/windows/win32/shell/autoplay-reg'],
  },
]);
