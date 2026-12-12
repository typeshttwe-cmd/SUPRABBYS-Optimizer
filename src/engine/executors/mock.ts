/**
 * Fully in-memory executor for tests. Supports failure injection and records
 * every call so tests can assert exactly what would have been executed.
 */
import type { PowerSettingValue, PsResult, RegValue, ServiceInfo, SystemExecutor, TaskInfo } from '../executor';
import type { ServiceStartType } from '../types';

export interface MockState {
  registry: Record<string, RegValue>;
  services: Record<string, ServiceInfo>;
  bcd: Record<string, string>;
  power: Record<string, PowerSettingValue>;
  tasks: Record<string, boolean>;
  appx: Set<string>;
  /** Simple key/value state for PowerShell actions: script → stdout. */
  ps: Map<string, PsResult>;
}

const regKey = (path: string, name: string) => `${path.toLowerCase()}::${name.toLowerCase()}`;
const pwrKey = (sub: string, set: string) => `${sub.toLowerCase()}/${set.toLowerCase()}`;

export class MockExecutor implements SystemExecutor {
  readonly simulated = true;
  readonly name = 'mock';
  calls: string[] = [];
  /** Substring matchers: any call whose description includes one of these throws. */
  failOn: string[] = [];
  /** Optional PowerShell handler for scripted PS actions. */
  psHandler?: (script: string, vars?: Record<string, string>) => PsResult | Promise<PsResult>;

  state: MockState = {
    registry: {},
    services: {},
    bcd: {},
    power: {},
    tasks: {},
    appx: new Set(),
    ps: new Map(),
  };

  private record(call: string) {
    this.calls.push(call);
    if (this.failOn.some((f) => call.includes(f))) throw new Error(`Injected failure: ${call}`);
  }

  // seeding helpers
  setReg(path: string, name: string, v: RegValue) {
    this.state.registry[regKey(path, name)] = v;
  }
  getReg(path: string, name: string) {
    return this.state.registry[regKey(path, name)] ?? null;
  }
  addService(name: string, startType: ServiceStartType, status: ServiceInfo['status'] = 'Running') {
    this.state.services[name.toLowerCase()] = { name, displayName: name, startType, status };
  }
  setPower(sub: string, set: string, v: PowerSettingValue) {
    this.state.power[pwrKey(sub, set)] = v;
  }

  async regRead(path: string, name: string) {
    this.record(`regRead ${path}\\${name}`);
    return this.state.registry[regKey(path, name)] ?? null;
  }
  async regWrite(path: string, name: string, value: RegValue) {
    this.record(`regWrite ${path}\\${name}=${JSON.stringify(value.data)}`);
    this.state.registry[regKey(path, name)] = structuredClone(value);
  }
  async regDelete(path: string, name: string) {
    this.record(`regDelete ${path}\\${name}`);
    delete this.state.registry[regKey(path, name)];
  }
  async regList(path: string) {
    this.record(`regList ${path}`);
    const prefix = path.toLowerCase();
    const values = Object.entries(this.state.registry)
      .filter(([k]) => k.startsWith(`${prefix}::`))
      .map(([k, v]) => ({ name: k.split('::')[1]!, ...v }));
    const subkeys = [
      ...new Set(
        Object.keys(this.state.registry)
          .map((k) => k.split('::')[0]!)
          .filter((p) => p.startsWith(`${prefix}\\`))
          .map((p) => p.slice(prefix.length + 1).split('\\')[0]!),
      ),
    ];
    return values.length || subkeys.length ? { subkeys, values } : null;
  }

  async serviceGet(name: string) {
    this.record(`serviceGet ${name}`);
    const s = this.state.services[name.toLowerCase()];
    return s ? { ...s } : null;
  }
  async serviceSetStart(name: string, startType: ServiceStartType) {
    this.record(`serviceSetStart ${name}=${startType}`);
    const s = this.state.services[name.toLowerCase()];
    if (!s) throw new Error(`Service ${name} not found`);
    s.startType = startType;
  }
  async serviceStop(name: string) {
    this.record(`serviceStop ${name}`);
    const s = this.state.services[name.toLowerCase()];
    if (s) s.status = 'Stopped';
  }
  async serviceStart(name: string) {
    this.record(`serviceStart ${name}`);
    const s = this.state.services[name.toLowerCase()];
    if (s) s.status = 'Running';
  }
  async serviceList() {
    return Object.values(this.state.services).map((s) => ({ ...s }));
  }

  async bcdRead() {
    this.record('bcdRead');
    return { ...this.state.bcd };
  }
  async bcdSet(element: string, value: string) {
    this.record(`bcdSet ${element}=${value}`);
    this.state.bcd[element.toLowerCase()] = value;
  }
  async bcdDelete(element: string) {
    this.record(`bcdDelete ${element}`);
    delete this.state.bcd[element.toLowerCase()];
  }

  async powerRead(sub: string, set: string) {
    this.record(`powerRead ${sub}/${set}`);
    const v = this.state.power[pwrKey(sub, set)];
    return v ? { ...v } : null;
  }
  async powerWrite(sub: string, set: string, v: PowerSettingValue) {
    this.record(`powerWrite ${sub}/${set}=${v.ac}/${v.dc}`);
    this.state.power[pwrKey(sub, set)] = { ...v };
  }
  async powerUnhide(sub: string, set: string) {
    this.record(`powerUnhide ${sub}/${set}`);
  }

  async taskGet(task: string): Promise<TaskInfo> {
    this.record(`taskGet ${task}`);
    const v = this.state.tasks[task.toLowerCase()];
    return v === undefined ? { exists: false, enabled: false } : { exists: true, enabled: v };
  }
  async taskSet(task: string, enabled: boolean) {
    this.record(`taskSet ${task}=${enabled}`);
    if (this.state.tasks[task.toLowerCase()] === undefined) throw new Error('Task not found');
    this.state.tasks[task.toLowerCase()] = enabled;
  }

  async ps(script: string, vars?: Record<string, string>): Promise<PsResult> {
    this.record(`ps ${script.slice(0, 60)}`);
    if (this.psHandler) return this.psHandler(script, vars);
    return this.state.ps.get(script) ?? { stdout: '', stderr: 'no mock', code: 1 };
  }

  async appxInstalled(pkg: string) {
    this.record(`appxInstalled ${pkg}`);
    return this.state.appx.has(pkg.toLowerCase());
  }
  async appxRemove(pkg: string) {
    this.record(`appxRemove ${pkg}`);
    this.state.appx.delete(pkg.toLowerCase());
  }
}
