/**
 * SimulationExecutor — reads the REAL system through a base executor, but keeps
 * every write in an in-memory overlay. Nothing is ever written to Windows.
 *
 * Results are flagged `simulated`, and the UI labels them "Simulated", never
 * "Applied". PowerShell actions cannot be simulated faithfully (their effect is
 * opaque), so the overlay records the expected detect output after apply and
 * the previous output after revert.
 */
import type { PowerSettingValue, PsResult, RegValue, ServiceInfo, SystemExecutor, TaskInfo } from '../executor';
import type { ServiceStartType } from '../types';

const DELETED = Symbol('deleted');

export class SimulationExecutor implements SystemExecutor {
  readonly simulated = true;
  readonly name = 'simulation';
  private reg = new Map<string, RegValue | typeof DELETED>();
  /** Original-case value names for overlay keys (keys are lowercased). */
  private regNames = new Map<string, string>();
  private svc = new Map<string, Partial<ServiceInfo>>();
  private bcd = new Map<string, string | typeof DELETED>();
  private power = new Map<string, PowerSettingValue>();
  private tasks = new Map<string, boolean>();
  private appxRemoved = new Set<string>();
  /** detect-script → simulated stdout */
  private psState = new Map<string, string>();
  /** Registered by the engine bridge: maps apply/revert scripts to their detect script + expected output. */
  private psLinks = new Map<string, { detect: string; expected?: string; isRevert?: boolean }>();

  constructor(private readonly base: SystemExecutor) {}

  /** Detect scripts that are known to be read-only and may run against the real system. */
  private readOnly = new Set<string>();

  /** Tell the simulator which detect script an apply/revert script affects. */
  linkPowerShell(detect: string, apply: string, revert: string, expected: string) {
    this.readOnly.add(detect);
    this.psLinks.set(apply, { detect, expected });
    this.psLinks.set(revert, { detect, isRevert: true });
  }

  /** Register every PowerShell action of the tweak database. */
  linkTweaks(tweaks: Array<{ actions: Array<{ kind: string } & Partial<Record<'detect' | 'apply' | 'revert' | 'expected', string>>> }>) {
    for (const t of tweaks)
      for (const a of t.actions)
        if (a.kind === 'powershell' && a.detect && a.apply && a.revert && a.expected !== undefined) this.linkPowerShell(a.detect, a.apply, a.revert, a.expected);
  }

  reset() {
    this.reg.clear();
    this.regNames.clear();
    this.svc.clear();
    this.bcd.clear();
    this.power.clear();
    this.tasks.clear();
    this.appxRemoved.clear();
    this.psState.clear();
  }

  get changeCount() {
    return this.reg.size + this.svc.size + this.bcd.size + this.power.size + this.tasks.size + this.appxRemoved.size + this.psState.size;
  }

  private k(...p: string[]) {
    return p.join('::').toLowerCase();
  }

  async regRead(path: string, name: string) {
    const o = this.reg.get(this.k(path, name));
    if (o === DELETED) return null;
    if (o) return o;
    return this.base.regRead(path, name);
  }
  async regWrite(path: string, name: string, value: RegValue) {
    this.reg.set(this.k(path, name), structuredClone(value));
    this.regNames.set(this.k(path, name), name);
  }
  async regDelete(path: string, name: string) {
    this.reg.set(this.k(path, name), DELETED);
    this.regNames.set(this.k(path, name), name);
  }
  /** Real listing merged with the in-memory overlay (simulated writes appear, simulated deletes vanish). */
  async regList(path: string) {
    const base = await this.base.regList(path);
    const prefix = `${path.toLowerCase()}::`;
    const overlay = [...this.reg.entries()].filter(([k]) => k.startsWith(prefix));
    if (!overlay.length) return base;
    const values = new Map((base?.values ?? []).map((v) => [v.name.toLowerCase(), v]));
    for (const [k, v] of overlay) {
      const lname = k.slice(prefix.length);
      if (v === DELETED) values.delete(lname);
      else values.set(lname, { name: this.regNames.get(k) ?? lname, ...v });
    }
    if (!base && values.size === 0) return null;
    return { subkeys: base?.subkeys ?? [], values: [...values.values()] };
  }

  async serviceGet(name: string) {
    const b = await this.base.serviceGet(name);
    if (!b) return null;
    return { ...b, ...this.svc.get(name.toLowerCase()) };
  }
  async serviceSetStart(name: string, startType: ServiceStartType) {
    this.svc.set(name.toLowerCase(), { ...this.svc.get(name.toLowerCase()), startType });
  }
  async serviceStop(name: string) {
    this.svc.set(name.toLowerCase(), { ...this.svc.get(name.toLowerCase()), status: 'Stopped' });
  }
  async serviceStart(name: string) {
    this.svc.set(name.toLowerCase(), { ...this.svc.get(name.toLowerCase()), status: 'Running' });
  }
  async serviceList() {
    const list = await this.base.serviceList();
    return list.map((s) => ({ ...s, ...this.svc.get(s.name.toLowerCase()) }));
  }

  async bcdRead() {
    const b = await this.base.bcdRead();
    const out = { ...b };
    for (const [k, v] of this.bcd) {
      if (v === DELETED) delete out[k];
      else out[k] = v;
    }
    return out;
  }
  async bcdSet(element: string, value: string) {
    this.bcd.set(element.toLowerCase(), value);
  }
  async bcdDelete(element: string) {
    this.bcd.set(element.toLowerCase(), DELETED);
  }

  async powerRead(sub: string, set: string) {
    return this.power.get(this.k(sub, set)) ?? this.base.powerRead(sub, set);
  }
  async powerWrite(sub: string, set: string, v: PowerSettingValue) {
    this.power.set(this.k(sub, set), { ...v });
  }
  async powerUnhide() {}

  async taskGet(task: string): Promise<TaskInfo> {
    const b = await this.base.taskGet(task);
    const o = this.tasks.get(task.toLowerCase());
    return o === undefined || !b.exists ? b : { exists: true, enabled: o };
  }
  async taskSet(task: string, enabled: boolean) {
    this.tasks.set(task.toLowerCase(), enabled);
  }

  async ps(script: string, vars?: Record<string, string>): Promise<PsResult> {
    const link = this.psLinks.get(script);
    if (link) {
      // A mutating script: record the simulated effect instead of running it.
      this.psState.set(link.detect, link.isRevert ? (vars?.Previous ?? '') : (link.expected ?? ''));
      return { stdout: '', stderr: '', code: 0 };
    }
    const sim = this.psState.get(script);
    if (sim !== undefined) return { stdout: sim, stderr: '', code: 0 };
    // Only registered read-only detect scripts may touch the real system.
    if (this.readOnly.has(script)) return this.base.ps(script, vars);
    return { stdout: '', stderr: 'Simulation mode refused to run an unregistered script', code: 1 };
  }

  async appxInstalled(pkg: string) {
    if (this.appxRemoved.has(pkg.toLowerCase())) return false;
    return this.base.appxInstalled(pkg);
  }
  async appxRemove(pkg: string) {
    this.appxRemoved.add(pkg.toLowerCase());
  }
}
