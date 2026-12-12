/**
 * Low-level system access. The engine only talks to Windows through this
 * interface, so it can be swapped for:
 *  - WindowsExecutor    — real changes (reg.exe, sc/PowerShell, bcdedit, powercfg)
 *  - SimulationExecutor — reads the real system, keeps writes in memory (never touches Windows)
 *  - MockExecutor       — fully in-memory, used by unit/integration tests
 */
import type { RegType, ServiceStartType } from './types';

export interface RegValue {
  type: RegType;
  /** DWORD/QWORD → number, SZ/EXPAND_SZ → string, MULTI_SZ → string[], BINARY → lowercase hex string. */
  data: number | string | string[];
}

export interface ServiceInfo {
  name: string;
  displayName: string;
  startType: ServiceStartType;
  status: 'Running' | 'Stopped' | 'StartPending' | 'StopPending' | 'Paused' | 'Unknown';
}

export interface PowerSettingValue {
  ac: number;
  dc: number;
}

export interface TaskInfo {
  exists: boolean;
  enabled: boolean;
}

export interface PsResult {
  stdout: string;
  stderr: string;
  code: number;
}

export interface SystemExecutor {
  /** `true` when writes never reach the real system. */
  readonly simulated: boolean;
  readonly name: string;

  regRead(path: string, name: string): Promise<RegValue | null>;
  regWrite(path: string, name: string, value: RegValue): Promise<void>;
  regDelete(path: string, name: string): Promise<void>;
  /** List subkeys and values of a key (for the registry browser). `null` = key missing. */
  regList(path: string): Promise<{ subkeys: string[]; values: Array<{ name: string } & RegValue> } | null>;

  serviceGet(name: string): Promise<ServiceInfo | null>;
  serviceSetStart(name: string, startType: ServiceStartType): Promise<void>;
  serviceStop(name: string): Promise<void>;
  serviceStart(name: string): Promise<void>;
  serviceList(): Promise<ServiceInfo[]>;

  /** Elements of the {current} boot entry, element name → value (lowercase keys). */
  bcdRead(): Promise<Record<string, string>>;
  bcdSet(element: string, value: string): Promise<void>;
  bcdDelete(element: string): Promise<void>;

  powerRead(subgroup: string, setting: string): Promise<PowerSettingValue | null>;
  powerWrite(subgroup: string, setting: string, value: PowerSettingValue): Promise<void>;
  powerUnhide(subgroup: string, setting: string): Promise<void>;

  taskGet(task: string): Promise<TaskInfo>;
  taskSet(task: string, enabled: boolean): Promise<void>;

  /** Run a PowerShell script. `vars` are injected as `$Name = '<value>'` (single-quote escaped). */
  ps(script: string, vars?: Record<string, string>): Promise<PsResult>;

  appxInstalled(pkg: string): Promise<boolean>;
  appxRemove(pkg: string): Promise<void>;

  /** NVIDIA driver settings (Rust/NVAPI build only). `null` = unavailable. */
  nvDrsGet?(app: string | undefined, settingId: number): Promise<NvDrsValue | null>;
  nvDrsSet?(app: string | undefined, settingId: number, value: number): Promise<void>;
  nvDrsDelete?(app: string | undefined, settingId: number): Promise<void>;
}

export interface NvDrsValue {
  /** Value explicitly set in this profile (null = not set). */
  userValue: number | null;
  /** Value the driver uses, when known. */
  effective: number | null;
}

export class ExecutorError extends Error {
  constructor(
    message: string,
    readonly detail?: string,
  ) {
    super(message);
    this.name = 'ExecutorError';
  }
}

/** Escape a value for a single-quoted PowerShell string literal. */
export const psQuote = (s: string): string => `'${s.replace(/'/g, "''")}'`;
