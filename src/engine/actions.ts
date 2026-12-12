/**
 * Generic handlers for every action kind: read current state, compare with
 * the target, apply, restore a snapshot, restore Windows defaults, and
 * produce human-readable "exact change / verification / rollback" text.
 */
import type { RegValue, SystemExecutor } from './executor';
import type { NvidiaDrsAction, RegistryAction, TweakAction } from './types';

export interface ReadResult {
  supported: boolean;
  /** Serializable state, stored as the snapshot. `null` = absent. */
  value: unknown;
  display: string;
}

const fmtReg = (v: unknown): string => {
  if (v === null || v === undefined) return '(not set)';
  if (Array.isArray(v)) return v.join(' | ');
  if (typeof v === 'number') return `${v} (0x${v.toString(16).toUpperCase()})`;
  return JSON.stringify(v);
};

const normBcd = (v: string | null | undefined): string | null => {
  if (v === null || v === undefined) return null;
  const s = v.trim().toLowerCase();
  if (s === 'true' || s === 'on') return 'yes';
  if (s === 'false' || s === 'off') return 'no';
  return s;
};

const regEquals = (a: RegistryAction, data: RegValue['data']): boolean => {
  const v = a.value;
  if (Array.isArray(v)) return Array.isArray(data) && v.length === data.length && v.every((x, i) => x === data[i]);
  if (typeof v === 'number') return typeof data === 'number' && data >>> 0 === v >>> 0 || data === v;
  if (a.type === 'REG_BINARY' && typeof v === 'string' && typeof data === 'string') return v.toLowerCase() === data.toLowerCase();
  return data === v;
};

export function targetText(a: TweakAction): string {
  switch (a.kind) {
    case 'registry':
      return a.delete ? '(not set)' : fmtReg(a.value);
    case 'service':
      return a.startType;
    case 'bcd':
      return a.delete ? '(not set)' : a.value ?? '';
    case 'powercfg':
      return a.dc === undefined ? `AC ${a.ac}` : `AC ${a.ac} / DC ${a.dc}`;
    case 'scheduledTask':
      return a.enabled ? 'Enabled' : 'Disabled';
    case 'powershell':
      return a.expected;
    case 'appx':
      return 'Not installed';
    case 'nvidiaDrs':
      return a.valueLabel;
  }
}

/** "Exact change" description, derived from the action itself. */
export function describeAction(a: TweakAction): string {
  switch (a.kind) {
    case 'registry':
      return a.delete
        ? `Delete registry value ${a.path}\\${a.name}`
        : `Set ${a.path}\\${a.name} = ${fmtReg(a.value)} (${a.type})`;
    case 'service':
      return `Set service "${a.name}" startup type to ${a.startType}${a.stop ? ' and stop it' : ''}`;
    case 'bcd':
      return a.delete ? `bcdedit /deletevalue {current} ${a.element}` : `bcdedit /set {current} ${a.element} ${a.value}`;
    case 'powercfg':
      return `powercfg /setacvalueindex SCHEME_CURRENT ${a.subgroup} ${a.setting} ${a.ac}${a.dc !== undefined ? ` (DC ${a.dc})` : ''}${a.unhide ? ' (unhidden)' : ''}`;
    case 'scheduledTask':
      return `${a.enabled ? 'Enable' : 'Disable'} scheduled task ${a.task}`;
    case 'powershell':
      return `PowerShell: ${a.label}`;
    case 'appx':
      return `Remove AppX package ${a.package} for the current user`;
    case 'nvidiaDrs':
      return `NVIDIA ${nvScope(a)} profile: ${a.setting} = ${a.valueLabel}`;
  }
}

export function verificationText(a: TweakAction): string {
  switch (a.kind) {
    case 'registry':
      return `Read back ${a.path}\\${a.name} and compare with ${targetText(a)}`;
    case 'service':
      return `Query service "${a.name}" start type (expect ${a.startType})`;
    case 'bcd':
      return `bcdedit /enum {current} — element "${a.element}" ${a.delete ? 'absent' : `= ${a.value}`}`;
    case 'powercfg':
      return `powercfg /query SCHEME_CURRENT ${a.subgroup} ${a.setting} — AC index = ${a.ac}`;
    case 'scheduledTask':
      return `Get-ScheduledTask "${a.task}" state is ${a.enabled ? 'Ready' : 'Disabled'}`;
    case 'powershell':
      return `Detection script output equals "${a.expected}"`;
    case 'appx':
      return `Get-AppxPackage ${a.package} returns nothing`;
    case 'nvidiaDrs':
      return `Read ${a.setting} back from the NVIDIA ${nvScope(a)} profile through NVAPI (expect ${a.valueLabel})`;
  }
}

export function rollbackText(a: TweakAction): string {
  switch (a.kind) {
    case 'registry': {
      const def = a.defaultValue === undefined ? 'the recorded previous value' : a.defaultValue === null ? 'deleting the value (Windows default: not set)' : `Windows default ${fmtReg(a.defaultValue)}`;
      return `Restore the snapshot taken before applying; without a snapshot fall back to ${def}.`;
    }
    case 'service':
      return `Restore previous startup type${a.defaultStartType ? ` (Windows default: ${a.defaultStartType})` : ''} and restart the service if it was running.`;
    case 'bcd':
      return a.defaultValue === null || a.defaultValue === undefined
        ? `Restore previous value, or bcdedit /deletevalue {current} ${a.element}.`
        : `Restore previous value, or bcdedit /set {current} ${a.element} ${a.defaultValue}.`;
    case 'powercfg':
      return `Restore the previous AC/DC index of ${a.subgroup}/${a.setting} on the current scheme${a.defaultAc !== undefined ? ` (default AC ${a.defaultAc})` : ''}.`;
    case 'scheduledTask':
      return `${a.enabled ? 'Disable' : 'Re-enable'} the task ${a.task} (previous state restored).`;
    case 'powershell':
      return `Run the revert script with the recorded previous state.`;
    case 'appx':
      return `Not automatically reversible — reinstall "${a.reinstallHint}" from the Microsoft Store.`;
    case 'nvidiaDrs':
      return `Restore the previous value of ${a.setting} in the NVIDIA ${nvScope(a)} profile; if it was not set before, the user value is removed so the driver default applies again.`;
  }
}

function nvScope(a: NvidiaDrsAction): string {
  return a.app ? `"${a.app}"` : 'global';
}

export function isReversible(a: TweakAction): boolean {
  return a.kind !== 'appx';
}

export async function readAction(exec: SystemExecutor, a: TweakAction): Promise<ReadResult> {
  switch (a.kind) {
    case 'registry': {
      const v = await exec.regRead(a.path, a.name);
      return { supported: true, value: v, display: v ? fmtReg(v.data) : '(not set)' };
    }
    case 'service': {
      const s = await exec.serviceGet(a.name);
      if (!s) return { supported: false, value: null, display: 'Service not installed' };
      return { supported: true, value: { startType: s.startType, status: s.status }, display: `${s.startType} (${s.status})` };
    }
    case 'bcd': {
      const all = await exec.bcdRead();
      const v = all[a.element.toLowerCase()] ?? null;
      return { supported: true, value: v, display: v ?? '(not set)' };
    }
    case 'powercfg': {
      const v = await exec.powerRead(a.subgroup, a.setting);
      if (!v) return { supported: false, value: null, display: 'Setting not available on this system' };
      return { supported: true, value: v, display: `AC ${v.ac} / DC ${v.dc}` };
    }
    case 'scheduledTask': {
      const t = await exec.taskGet(a.task);
      if (!t.exists) return { supported: false, value: null, display: 'Task not present' };
      return { supported: true, value: t.enabled, display: t.enabled ? 'Enabled' : 'Disabled' };
    }
    case 'powershell': {
      const r = await exec.ps(a.detect);
      if (r.code !== 0) return { supported: false, value: null, display: `Detection failed: ${r.stderr.trim() || `exit ${r.code}`}` };
      const out = r.stdout.trim();
      const unsupported = a.unsupportedWhen !== undefined && out === a.unsupportedWhen;
      return { supported: !unsupported, value: out, display: unsupported ? 'Not supported on this hardware' : out };
    }
    case 'appx': {
      const installed = await exec.appxInstalled(a.package);
      return { supported: true, value: installed, display: installed ? 'Installed' : 'Not installed' };
    }
    case 'nvidiaDrs': {
      const v = exec.nvDrsGet ? await exec.nvDrsGet(a.app, a.settingId) : null;
      if (!v) return { supported: false, value: null, display: 'NVIDIA driver settings are not available on this system' };
      const effective = v.effective ?? v.userValue ?? a.defaultValue ?? null;
      return { supported: true, value: { user: v.userValue, effective }, display: v.userValue !== null ? String(v.userValue) : 'Driver default' };
    }
  }
}

export function actionMatches(a: TweakAction, r: ReadResult): boolean {
  if (!r.supported) return false;
  switch (a.kind) {
    case 'registry': {
      const v = r.value as RegValue | null;
      if (a.delete) return v === null;
      return v !== null && regEquals(a, v.data);
    }
    case 'service':
      return (r.value as { startType: string }).startType === a.startType;
    case 'bcd':
      return a.delete ? r.value === null : normBcd(r.value as string | null) === normBcd(a.value);
    case 'powercfg': {
      const v = r.value as { ac: number; dc: number };
      return v.ac === a.ac && (a.dc === undefined || v.dc === a.dc);
    }
    case 'scheduledTask':
      return r.value === a.enabled;
    case 'powershell':
      return r.value === a.expected;
    case 'appx':
      return r.value === false;
    case 'nvidiaDrs':
      return (r.value as { effective: number | null }).effective === a.value;
  }
}

export async function applyAction(exec: SystemExecutor, a: TweakAction, previous: ReadResult): Promise<void> {
  switch (a.kind) {
    case 'registry':
      if (a.delete) await exec.regDelete(a.path, a.name);
      else await exec.regWrite(a.path, a.name, { type: a.type, data: a.value as RegValue['data'] });
      return;
    case 'service':
      await exec.serviceSetStart(a.name, a.startType);
      if (a.stop && (previous.value as { status: string } | null)?.status === 'Running') await exec.serviceStop(a.name);
      return;
    case 'bcd':
      if (a.delete) {
        if (previous.value !== null) await exec.bcdDelete(a.element);
      } else await exec.bcdSet(a.element, a.value ?? '');
      return;
    case 'powercfg': {
      if (a.unhide) await exec.powerUnhide(a.subgroup, a.setting);
      const prev = previous.value as { ac: number; dc: number };
      await exec.powerWrite(a.subgroup, a.setting, { ac: a.ac, dc: a.dc ?? prev.dc });
      return;
    }
    case 'scheduledTask':
      await exec.taskSet(a.task, a.enabled);
      return;
    case 'powershell': {
      const r = await exec.ps(a.apply);
      if (r.code !== 0) throw new Error(`Apply script failed: ${r.stderr.trim() || `exit ${r.code}`}`);
      return;
    }
    case 'appx':
      if (previous.value === true) await exec.appxRemove(a.package);
      return;
    case 'nvidiaDrs':
      if (!exec.nvDrsSet) throw new Error('NVIDIA driver settings are not available');
      await exec.nvDrsSet(a.app, a.settingId, a.value);
      return;
  }
}

/** Restore a captured snapshot value. */
export async function restoreAction(exec: SystemExecutor, a: TweakAction, previous: unknown): Promise<void> {
  switch (a.kind) {
    case 'registry': {
      const v = previous as RegValue | null;
      if (v === null) await exec.regDelete(a.path, a.name);
      else await exec.regWrite(a.path, a.name, v);
      return;
    }
    case 'service': {
      const v = previous as { startType: import('./types').ServiceStartType; status: string } | null;
      if (!v) return;
      await exec.serviceSetStart(a.name, v.startType);
      if (v.status === 'Running') await exec.serviceStart(a.name).catch(() => undefined);
      return;
    }
    case 'bcd': {
      const v = previous as string | null;
      if (v === null) {
        const cur = (await exec.bcdRead())[a.element.toLowerCase()];
        if (cur !== undefined) await exec.bcdDelete(a.element);
      } else await exec.bcdSet(a.element, v);
      return;
    }
    case 'powercfg':
      await exec.powerWrite(a.subgroup, a.setting, previous as { ac: number; dc: number });
      return;
    case 'scheduledTask':
      if (typeof previous === 'boolean') await exec.taskSet(a.task, previous);
      return;
    case 'powershell': {
      const r = await exec.ps(a.revert, { Previous: String(previous ?? '') });
      if (r.code !== 0) throw new Error(`Revert script failed: ${r.stderr.trim() || `exit ${r.code}`}`);
      return;
    }
    case 'appx':
      if (previous === true) throw new Error(`"${a.package}" cannot be restored automatically — reinstall "${a.reinstallHint}" from the Microsoft Store.`);
      return;
    case 'nvidiaDrs': {
      const user = previous && typeof previous === 'object' ? (previous as { user: number | null }).user : (previous as number | null);
      if (!exec.nvDrsSet || !exec.nvDrsDelete) throw new Error('NVIDIA driver settings are not available');
      if (typeof user === 'number') await exec.nvDrsSet(a.app, a.settingId, user);
      else await exec.nvDrsDelete(a.app, a.settingId);
      return;
    }
  }
}

/** Restore Windows defaults when no snapshot exists. Returns false if no default is known. */
export async function restoreDefault(exec: SystemExecutor, a: TweakAction): Promise<boolean> {
  switch (a.kind) {
    case 'registry':
      if (a.defaultValue === undefined) return false;
      if (a.defaultValue === null) await exec.regDelete(a.path, a.name);
      else await exec.regWrite(a.path, a.name, { type: a.type, data: a.defaultValue });
      return true;
    case 'service':
      if (!a.defaultStartType) return false;
      await exec.serviceSetStart(a.name, a.defaultStartType);
      return true;
    case 'bcd':
      if (a.defaultValue === undefined) return false;
      await restoreAction(exec, a, a.defaultValue);
      return true;
    case 'powercfg':
      if (a.defaultAc === undefined) return false;
      await exec.powerWrite(a.subgroup, a.setting, { ac: a.defaultAc, dc: a.defaultDc ?? a.defaultAc });
      return true;
    case 'scheduledTask':
      await exec.taskSet(a.task, !a.enabled);
      return true;
    case 'nvidiaDrs':
      if (!exec.nvDrsDelete) return false;
      await exec.nvDrsDelete(a.app, a.settingId);
      return true;
    case 'powershell':
    case 'appx':
      return false;
  }
}

export function implementationTypes(actions: TweakAction[]): string[] {
  const map: Record<TweakAction['kind'], string> = {
    registry: 'Registry',
    service: 'Service',
    bcd: 'BCD',
    powercfg: 'Power Plan',
    scheduledTask: 'Scheduled Task',
    powershell: 'PowerShell',
    appx: 'AppX',
    nvidiaDrs: 'NVIDIA Driver',
  };
  return [...new Set(actions.map((a) => map[a.kind]))];
}
