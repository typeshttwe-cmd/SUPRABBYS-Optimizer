/**
 * SUPRABBYS engine — core type definitions.
 *
 * The engine is pure TypeScript with no Electron / DOM dependency so it can be
 * unit-tested under Node with a mock executor. Every system change is expressed
 * as a declarative `TweakAction`; the engine knows how to read, write, verify
 * and restore each action kind generically.
 */

// ───────────────────────────── Tweak metadata ─────────────────────────────

export type Category =
  | 'cpu'
  | 'gpu'
  | 'ram'
  | 'gaming'
  | 'latency'
  | 'network'
  | 'windows'
  | 'services'
  | 'debloat'
  | 'storage'
  | 'boot'
  | 'usb'
  | 'power'
  | 'advanced';

export type Impact = 'Very High' | 'High' | 'Medium' | 'Low' | 'Experimental';
export type Risk = 'Low' | 'Moderate' | 'High';
export type RestartRequirement = 'None' | 'Recommended' | 'Required';
export type ImplementationType = 'Registry' | 'PowerShell' | 'Service' | 'BCD' | 'Driver' | 'Power Plan' | 'Scheduled Task' | 'AppX' | 'Other';

export type TweakTag =
  | 'Recommended'
  | 'Advanced'
  | 'Experimental'
  | 'Hardware-specific'
  | 'Gaming'
  | 'Latency'
  | 'Privacy'
  | 'Requires restart'
  | 'Potentially conflicting'
  | 'Laptop caution'
  | 'Irreversible'
  /** Touches a security feature anti-cheat platforms may check (HVCI, VBS, hypervisor, CPU mitigations). */
  | 'Anti-cheat caution';

export type Vendor = 'nvidia' | 'amd' | 'intel';

export interface Compatibility {
  /** Supported OS families. Omit for both. */
  os?: Array<'win10' | 'win11'>;
  /** Minimum Windows build number (e.g. 19041 = 20H1, 22000 = Win11 21H2). */
  minBuild?: number;
  maxBuild?: number;
  /** Requires a GPU from one of these vendors. */
  gpuVendor?: Vendor[];
  /** Requires a CPU from one of these vendors. */
  cpuVendor?: Array<'intel' | 'amd'>;
  /** Only meaningful on desktops (no battery) — shown as a caution on laptops. */
  desktopOnly?: boolean;
  /** Requires an SSD/NVMe system drive. */
  requiresSsd?: boolean;
  /** Free-form note shown in the UI ("Windows 11 22H2+", "NVIDIA 531+ driver"). */
  note?: string;
}

export interface TweakDefinition {
  /** Stable unique id, kebab-case, prefixed with category: `cpu.win32-priority-separation`. */
  id: string;
  name: string;
  /** One-sentence user-facing summary. */
  description: string;
  /** Detailed technical explanation: what Windows does with this setting and why it matters. */
  technical: string;
  category: Category;
  subcategory: string;
  impact: Impact;
  risk: Risk;
  restart: RestartRequirement;
  compatibility: Compatibility;
  tags: TweakTag[];
  /** Ordered list of concrete system changes. */
  actions: TweakAction[];
  /** Ids of tweaks this one directly conflicts with (mutually exclusive). */
  conflicts?: string[];
  /** Extra warning shown before applying. */
  warning?: string;
  /** Sources / references (Microsoft docs, driver docs). */
  references?: string[];
}

// ───────────────────────────── Actions ─────────────────────────────

export type RegType = 'REG_DWORD' | 'REG_QWORD' | 'REG_SZ' | 'REG_EXPAND_SZ' | 'REG_MULTI_SZ' | 'REG_BINARY';

export interface RegistryAction {
  kind: 'registry';
  /** Full path, e.g. `HKLM\SYSTEM\CurrentControlSet\Control\PriorityControl`. */
  path: string;
  name: string;
  type: RegType;
  /** Target value. Numbers for DWORD/QWORD, string for SZ/EXPAND_SZ, hex string for BINARY, string[] for MULTI_SZ. */
  value?: number | string | string[];
  /** When true the target state is "value absent". */
  delete?: boolean;
  /** Windows default — used for rollback when no snapshot exists. `null` = value absent by default. */
  defaultValue?: number | string | string[] | null;
}

export type ServiceStartType = 'Boot' | 'System' | 'Automatic' | 'AutomaticDelayed' | 'Manual' | 'Disabled';

export interface ServiceAction {
  kind: 'service';
  name: string;
  startType: ServiceStartType;
  /** Stop the service immediately after changing the start type (when disabling). */
  stop?: boolean;
  defaultStartType?: ServiceStartType;
}

export interface BcdAction {
  kind: 'bcd';
  /** bcdedit element name, e.g. `disabledynamictick`. Applies to {current}. */
  element: string;
  value?: string;
  /** Target state is "element removed" (`bcdedit /deletevalue`). */
  delete?: boolean;
  defaultValue?: string | null;
}

export interface PowerCfgAction {
  kind: 'powercfg';
  /** Subgroup alias or GUID (e.g. `SUB_PROCESSOR`). */
  subgroup: string;
  /** Setting alias or GUID (e.g. `CPMINCORES`). */
  setting: string;
  ac: number;
  dc?: number;
  /** Unhide the setting in the Power Options UI (`powercfg -attributes ... -ATTRIB_HIDE`). */
  unhide?: boolean;
  defaultAc?: number;
  defaultDc?: number;
}

export interface ScheduledTaskAction {
  kind: 'scheduledTask';
  /** Task path + name, e.g. `\Microsoft\Windows\Application Experience\ProgramDataUpdater`. */
  task: string;
  enabled: boolean;
}

/**
 * Generic PowerShell-backed action for settings without a simpler primitive
 * (netsh/NetTCPSetting, MMAgent, adapter advanced properties, ...).
 *
 * - `detect` must print a single normalized string describing the current state.
 * - `apply` performs the change.
 * - `revert` restores; it receives the snapshot as `$Previous` (string).
 * - `expected` is the `detect` output once applied.
 */
export interface PowerShellAction {
  kind: 'powershell';
  label: string;
  detect: string;
  apply: string;
  revert: string;
  expected: string;
  /** Output of `detect` meaning "not supported on this machine". */
  unsupportedWhen?: string;
}

export interface AppxAction {
  kind: 'appx';
  /** Package name (wildcards allowed), e.g. `Microsoft.BingNews`. Removed for the current user only. */
  package: string;
  /** Store id / name the user can reinstall from. */
  reinstallHint: string;
}

/** NVIDIA driver (DRS) setting written through NVAPI — global profile, or the profile of `app`. Rust build only. */
export interface NvidiaDrsAction {
  kind: 'nvidiaDrs';
  /** Setting id from NvApiDriverSettings.h. */
  settingId: number;
  /** NVIDIA Control Panel name. */
  setting: string;
  value: number;
  valueLabel: string;
  /** Executable name for a per-application profile; omitted = global profile. */
  app?: string;
  /** Documented driver default. */
  defaultValue?: number;
}

export type TweakAction =
  | RegistryAction
  | ServiceAction
  | BcdAction
  | PowerCfgAction
  | ScheduledTaskAction
  | PowerShellAction
  | AppxAction
  | NvidiaDrsAction;

// ───────────────────────────── Runtime state ─────────────────────────────

export type TweakStatus = 'Applied' | 'Not Applied' | 'Partial' | 'Failed' | 'Unsupported' | 'Unknown';

/** Serialized snapshot of one action's previous state (enough to restore it). */
export interface ActionSnapshot {
  index: number;
  /** `null` means "did not exist / absent". */
  previous: unknown;
  /** True when the executor confirmed the previous state was read successfully. */
  captured: boolean;
}

export interface ActionState {
  index: number;
  description: string;
  current: string;
  target: string;
  matches: boolean;
  supported: boolean;
  error?: string;
}

export interface TweakState {
  id: string;
  status: TweakStatus;
  actions: ActionState[];
  compatible: boolean;
  compatibilityReason?: string;
  checkedAt: string;
}

export interface ApplyResult {
  id: string;
  ok: boolean;
  status: TweakStatus;
  simulated: boolean;
  skipped?: 'already-applied' | 'unsupported' | 'incompatible' | 'requires-confirmation';
  error?: string;
  /** Actions that were rolled back because a later action failed. */
  rolledBack?: number[];
  verified: boolean;
  log: LogEntry[];
}

export interface RevertResult {
  id: string;
  ok: boolean;
  simulated: boolean;
  usedDefaults: boolean;
  error?: string;
  log: LogEntry[];
}

export type LogLevel = 'info' | 'warn' | 'error' | 'debug';
export interface LogEntry {
  at: string;
  level: LogLevel;
  tweakId?: string;
  message: string;
}

/** One record in the persistent history (write-ahead: saved before changes are made). */
export interface HistoryRecord {
  recordId: string;
  tweakId: string;
  tweakName: string;
  appliedAt: string;
  /** Batch / session id grouping a bulk operation — used for "restore point" rollback. */
  batchId: string;
  simulated: boolean;
  snapshots: ActionSnapshot[];
  outcome: 'pending' | 'applied' | 'failed' | 'reverted' | 'revert-failed';
  revertedAt?: string;
  error?: string;
  /**
   * Definition of an ad-hoc change made from a manager page (service manager,
   * registry editor, BCD editor, startup manager, power plans). Stored so the
   * change can be reverted exactly like a database tweak.
   */
  adhoc?: TweakDefinition;
}
