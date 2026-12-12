/**
 * Helpers for writing tweak definitions concisely.
 *
 * Every tweak in `src/tweaks/*.ts` is plain data built with these helpers. The
 * engine derives "exact changes", "verification method" and "rollback
 * instructions" from the actions, so they never drift from what is executed.
 */
import type {
  AppxAction,
  BcdAction,
  PowerCfgAction,
  PowerShellAction,
  RegistryAction,
  RegType,
  ScheduledTaskAction,
  ServiceAction,
  ServiceStartType,
  TweakDefinition,
} from '../engine/types';

export const defineTweaks = (list: TweakDefinition[]): TweakDefinition[] => list;

/** REG_DWORD write. `def` is the Windows default (`null` = value absent by default). */
export const dword = (path: string, name: string, value: number, def?: number | null): RegistryAction => ({
  kind: 'registry',
  path,
  name,
  type: 'REG_DWORD',
  value,
  defaultValue: def,
});

export const qword = (path: string, name: string, value: number, def?: number | null): RegistryAction => ({
  kind: 'registry',
  path,
  name,
  type: 'REG_QWORD',
  value,
  defaultValue: def,
});

export const sz = (path: string, name: string, value: string, def?: string | null, type: RegType = 'REG_SZ'): RegistryAction => ({
  kind: 'registry',
  path,
  name,
  type,
  value,
  defaultValue: def,
});

/** Target state: registry value removed. `def` is what Windows has by default (for rollback). */
export const regDelete = (path: string, name: string, type: RegType, def?: number | string | null): RegistryAction => ({
  kind: 'registry',
  path,
  name,
  type,
  delete: true,
  defaultValue: def,
});

export const service = (name: string, startType: ServiceStartType, defaultStartType?: ServiceStartType, stop = startType === 'Disabled'): ServiceAction => ({
  kind: 'service',
  name,
  startType,
  defaultStartType,
  stop,
});

export const bcdSet = (element: string, value: string, defaultValue: string | null = null): BcdAction => ({
  kind: 'bcd',
  element,
  value,
  defaultValue,
});

export const bcdDelete = (element: string): BcdAction => ({ kind: 'bcd', element, delete: true, defaultValue: null });

/** Power-plan setting on the active scheme. Omit `dc` to leave the battery value untouched (AC only). */
export const powercfg = (
  subgroup: string,
  setting: string,
  ac: number,
  dc?: number,
  opts: { unhide?: boolean; defaultAc?: number; defaultDc?: number } = {},
): PowerCfgAction => (dc === undefined ? { kind: 'powercfg', subgroup, setting, ac, ...opts } : { kind: 'powercfg', subgroup, setting, ac, dc, ...opts });

export const task = (taskPath: string, enabled = false): ScheduledTaskAction => ({ kind: 'scheduledTask', task: taskPath, enabled });

export const ps = (a: Omit<PowerShellAction, 'kind'>): PowerShellAction => ({ kind: 'powershell', ...a });

export const appx = (pkg: string, reinstallHint: string): AppxAction => ({ kind: 'appx', package: pkg, reinstallHint });

// Common registry roots
export const HKLM = 'HKLM';
export const HKCU = 'HKCU';
export const MMCSS = 'HKLM\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Multimedia\\SystemProfile';
export const MMCSS_GAMES = `${MMCSS}\\Tasks\\Games`;
export const POLICIES = 'HKLM\\SOFTWARE\\Policies\\Microsoft\\Windows';
export const CV = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion';
export const GFX_DRIVERS = 'HKLM\\SYSTEM\\CurrentControlSet\\Control\\GraphicsDrivers';
export const SESSION_MGR = 'HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager';
export const MEM_MGMT = `${SESSION_MGR}\\Memory Management`;
export const TCPIP_PARAMS = 'HKLM\\SYSTEM\\CurrentControlSet\\Services\\Tcpip\\Parameters';
/** Display adapter class key — `0000` is the first adapter; PowerShell actions should enumerate instead when vendor-specific. */
export const DISPLAY_CLASS = 'HKLM\\SYSTEM\\CurrentControlSet\\Control\\Class\\{4d36e968-e325-11ce-bfc1-08002be10318}';
export const NET_CLASS = 'HKLM\\SYSTEM\\CurrentControlSet\\Control\\Class\\{4d36e972-e325-11ce-bfc1-08002be10318}';
