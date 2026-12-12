/**
 * WindowsExecutor — performs REAL system changes.
 *
 * Uses native tools with minimal overhead (reg.exe / sc.exe / bcdedit / powercfg)
 * and PowerShell only where no native tool exists. Parsers avoid localized
 * strings wherever possible (numeric codes, hex indices, enum names).
 */
import { execFile } from 'node:child_process';
import { ExecutorError, type PowerSettingValue, type PsResult, type RegValue, type ServiceInfo, type SystemExecutor, type TaskInfo, psQuote } from '../executor';
import type { RegType, ServiceStartType } from '../types';
import { parseBcdEnum, parsePowerQuery, parseRegQuery, parseScQc, parseScQueryState } from './parsers';

interface RunResult {
  stdout: string;
  stderr: string;
  code: number;
}

export function run(file: string, args: string[], timeoutMs = 60_000): Promise<RunResult> {
  return new Promise((resolve) => {
    execFile(file, args, { windowsHide: true, timeout: timeoutMs, maxBuffer: 64 * 1024 * 1024, encoding: 'utf8' }, (err, stdout, stderr) => {
      const code = err ? (typeof (err as NodeJS.ErrnoException & { code?: unknown }).code === 'number' ? ((err as unknown as { code: number }).code) : 1) : 0;
      resolve({ stdout: String(stdout ?? ''), stderr: String(stderr ?? '') || (err && code !== 0 ? err.message : ''), code });
    });
  });
}

const PS_PRELUDE = "[Console]::OutputEncoding=[Text.Encoding]::UTF8;$ProgressPreference='SilentlyContinue';";

export function runPowerShell(script: string, vars?: Record<string, string>, timeoutMs = 120_000): Promise<PsResult> {
  const assigns = Object.entries(vars ?? {})
    .map(([k, v]) => `$${k.replace(/[^A-Za-z0-9_]/g, '')} = ${psQuote(v)};`)
    .join('');
  const encoded = Buffer.from(PS_PRELUDE + assigns + '\n' + script, 'utf16le').toString('base64');
  return run('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded], timeoutMs);
}

const SC_START: Record<ServiceStartType, string> = {
  Boot: 'boot',
  System: 'system',
  Automatic: 'auto',
  AutomaticDelayed: 'delayed-auto',
  Manual: 'demand',
  Disabled: 'disabled',
};

const regData = (v: RegValue): string => {
  const d = v.data;
  if (Array.isArray(d)) return d.join('\\0');
  if (typeof d === 'number') return String(d >>> 0 === d ? d : d);
  return d;
};

export class WindowsExecutor implements SystemExecutor {
  readonly simulated = false;
  readonly name = 'windows';
  private bcdCache: { at: number; value: Record<string, string> } | null = null;

  // ─── registry ───
  async regRead(path: string, name: string): Promise<RegValue | null> {
    const r = await run('reg.exe', ['query', path, '/v', name]);
    if (r.code !== 0) return null; // value or key missing
    const values = parseRegQuery(r.stdout).values;
    return values.find((v) => v.name.toLowerCase() === name.toLowerCase()) ?? null;
  }

  async regWrite(path: string, name: string, value: RegValue): Promise<void> {
    const r = await run('reg.exe', ['add', path, '/v', name, '/t', value.type, '/d', regData(value), '/f']);
    if (r.code !== 0) throw new ExecutorError(`reg add failed for ${path}\\${name}`, r.stderr.trim() || r.stdout.trim());
  }

  async regDelete(path: string, name: string): Promise<void> {
    const exists = await this.regRead(path, name);
    if (!exists) return;
    const r = await run('reg.exe', ['delete', path, '/v', name, '/f']);
    if (r.code !== 0) throw new ExecutorError(`reg delete failed for ${path}\\${name}`, r.stderr.trim());
  }

  async regList(path: string) {
    const r = await run('reg.exe', ['query', path]);
    if (r.code !== 0) return null;
    return parseRegQuery(r.stdout, path);
  }

  // ─── services ───
  async serviceGet(name: string): Promise<ServiceInfo | null> {
    const [qc, q] = await Promise.all([run('sc.exe', ['qc', name, '8192']), run('sc.exe', ['query', name])]);
    if (qc.code !== 0) return null;
    const parsed = parseScQc(qc.stdout);
    if (!parsed) return null;
    return { name, displayName: parsed.displayName || name, startType: parsed.startType, status: parseScQueryState(q.stdout) };
  }

  async serviceSetStart(name: string, startType: ServiceStartType): Promise<void> {
    const r = await run('sc.exe', ['config', name, 'start=', SC_START[startType]]);
    if (r.code !== 0) throw new ExecutorError(`Could not set ${name} to ${startType}`, r.stdout.trim() || r.stderr.trim());
  }

  async serviceStop(name: string): Promise<void> {
    await run('sc.exe', ['stop', name]); // best effort: dependent services may keep it running until reboot
  }

  async serviceStart(name: string): Promise<void> {
    await run('sc.exe', ['start', name]);
  }

  async serviceList(): Promise<ServiceInfo[]> {
    const r = await runPowerShell(
      "Get-CimInstance Win32_Service | ForEach-Object { [pscustomobject]@{ n=$_.Name; d=$_.DisplayName; m=$_.StartMode; s=$_.State; dl=[bool]$_.DelayedAutoStart } } | ConvertTo-Json -Compress",
    );
    if (r.code !== 0) throw new ExecutorError('Could not list services', r.stderr);
    const rows = JSON.parse(r.stdout || '[]') as Array<{ n: string; d: string; m: string; s: string; dl: boolean }>;
    const mode = (m: string, dl: boolean): ServiceStartType =>
      m === 'Auto' ? (dl ? 'AutomaticDelayed' : 'Automatic') : m === 'Manual' ? 'Manual' : m === 'Disabled' ? 'Disabled' : m === 'Boot' ? 'Boot' : 'System';
    const state = (s: string): ServiceInfo['status'] =>
      (['Running', 'Stopped', 'Paused'].includes(s) ? s : s === 'Start Pending' ? 'StartPending' : s === 'Stop Pending' ? 'StopPending' : 'Unknown') as ServiceInfo['status'];
    return (Array.isArray(rows) ? rows : [rows]).map((x) => ({ name: x.n, displayName: x.d, startType: mode(x.m, x.dl), status: state(x.s) }));
  }

  // ─── BCD ───
  async bcdRead(): Promise<Record<string, string>> {
    if (this.bcdCache && Date.now() - this.bcdCache.at < 1500) return this.bcdCache.value;
    const r = await run('bcdedit.exe', ['/enum', '{current}']);
    if (r.code !== 0) throw new ExecutorError('bcdedit requires administrator rights', r.stdout.trim() || r.stderr.trim());
    const value = parseBcdEnum(r.stdout);
    this.bcdCache = { at: Date.now(), value };
    return value;
  }
  async bcdSet(element: string, value: string) {
    this.bcdCache = null;
    const r = await run('bcdedit.exe', ['/set', '{current}', element, value]);
    if (r.code !== 0) throw new ExecutorError(`bcdedit /set ${element} failed`, r.stdout.trim() || r.stderr.trim());
  }
  async bcdDelete(element: string) {
    this.bcdCache = null;
    const r = await run('bcdedit.exe', ['/deletevalue', '{current}', element]);
    if (r.code !== 0) throw new ExecutorError(`bcdedit /deletevalue ${element} failed`, r.stdout.trim() || r.stderr.trim());
  }

  // ─── power ───
  async powerRead(sub: string, set: string): Promise<PowerSettingValue | null> {
    const r = await run('powercfg.exe', ['/qh', 'SCHEME_CURRENT', sub, set]);
    if (r.code !== 0) return null;
    return parsePowerQuery(r.stdout);
  }
  async powerWrite(sub: string, set: string, v: PowerSettingValue) {
    for (const [flag, val] of [
      ['/setacvalueindex', v.ac],
      ['/setdcvalueindex', v.dc],
    ] as const) {
      const r = await run('powercfg.exe', [flag, 'SCHEME_CURRENT', sub, set, String(val)]);
      if (r.code !== 0) throw new ExecutorError(`powercfg ${flag} ${sub} ${set} failed`, r.stdout.trim() || r.stderr.trim());
    }
    await run('powercfg.exe', ['/setactive', 'SCHEME_CURRENT']);
  }
  async powerUnhide(sub: string, set: string) {
    await run('powercfg.exe', ['-attributes', sub, set, '-ATTRIB_HIDE']);
  }

  // ─── scheduled tasks ───
  private splitTask(task: string) {
    const i = task.lastIndexOf('\\');
    return { path: task.slice(0, i + 1) || '\\', name: task.slice(i + 1) };
  }
  async taskGet(task: string): Promise<TaskInfo> {
    const { path, name } = this.splitTask(task);
    const r = await runPowerShell(`$t = Get-ScheduledTask -TaskPath ${psQuote(path)} -TaskName ${psQuote(name)} -ErrorAction SilentlyContinue; if ($t) { [string]$t.State } else { 'missing' }`);
    const s = r.stdout.trim();
    if (r.code !== 0 || s === 'missing' || !s) return { exists: false, enabled: false };
    return { exists: true, enabled: s !== 'Disabled' };
  }
  async taskSet(task: string, enabled: boolean) {
    const { path, name } = this.splitTask(task);
    const r = await runPowerShell(`${enabled ? 'Enable' : 'Disable'}-ScheduledTask -TaskPath ${psQuote(path)} -TaskName ${psQuote(name)} -ErrorAction Stop | Out-Null`);
    if (r.code !== 0) throw new ExecutorError(`Could not ${enabled ? 'enable' : 'disable'} task ${task}`, r.stderr.trim());
  }

  // ─── PowerShell ───
  ps(script: string, vars?: Record<string, string>) {
    return runPowerShell(script, vars);
  }

  // ─── AppX ───
  async appxInstalled(pkg: string) {
    const r = await runPowerShell(`if (Get-AppxPackage -Name ${psQuote(pkg)}) { 'yes' } else { 'no' }`);
    return r.stdout.trim() === 'yes';
  }
  async appxRemove(pkg: string) {
    const r = await runPowerShell(`Get-AppxPackage -Name ${psQuote(pkg)} | Remove-AppxPackage -ErrorAction Stop`);
    if (r.code !== 0) throw new ExecutorError(`Could not remove ${pkg}`, r.stderr.trim());
  }
}

export type { RegType };
