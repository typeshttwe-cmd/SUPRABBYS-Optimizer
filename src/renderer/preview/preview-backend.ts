/**
 * Browser preview backend. Runs the real Backend + engine against a seeded
 * MockExecutor so the UI can be developed and tested without Windows. The UI
 * shows a persistent "Preview — demo data" banner; nothing here touches a real
 * system and live mode is disabled.
 */
import { Backend, type MonitorSource, type Platform } from '../../backend/backend';
import type { SuprabbysApi, TopologyInfo } from '../../backend/api';
import { MockExecutor } from '../../engine/executors/mock';
import type { MonitorSample } from '../../engine/monitor';
import type { HistoryRecord } from '../../engine/types';
import { TWEAKS } from '../../tweaks';
import { DEMO_HARDWARE_RAW } from './demo-data';

function seedExecutor(): MockExecutor {
  const exec = new MockExecutor();
  const psState = new Map<string, string>();
  const applyMap = new Map<string, { detect: string; expected: string }>();
  const revertMap = new Map<string, string>();
  let i = 0;
  for (const t of TWEAKS) {
    for (const a of t.actions) {
      i++;
      switch (a.kind) {
        case 'registry':
          if (a.defaultValue !== null && a.defaultValue !== undefined) exec.setReg(a.path, a.name, { type: a.type, data: a.defaultValue });
          // Make a few tweaks appear already applied for a realistic demo.
          if (i % 11 === 0 && !a.delete && a.value !== undefined) exec.setReg(a.path, a.name, { type: a.type, data: a.value });
          break;
        case 'service':
          exec.addService(a.name, a.defaultStartType ?? 'Manual', a.defaultStartType === 'Automatic' ? 'Running' : 'Stopped');
          break;
        case 'powercfg':
          exec.setPower(a.subgroup, a.setting, { ac: a.defaultAc ?? 10, dc: a.defaultDc ?? a.defaultAc ?? 5 });
          break;
        case 'scheduledTask':
          exec.state.tasks[a.task.toLowerCase()] = true;
          break;
        case 'appx':
          exec.state.appx.add(a.package.toLowerCase());
          break;
        case 'powershell':
          if (!psState.has(a.detect)) psState.set(a.detect, i % 7 === 0 ? a.expected : 'default');
          applyMap.set(a.apply, { detect: a.detect, expected: a.expected });
          revertMap.set(a.revert, a.detect);
          break;
        case 'bcd':
        case 'nvidiaDrs':
          break;
      }
    }
  }
  // Realistic BCD + services for manager pages.
  Object.assign(exec.state.bcd, { identifier: '{current}', device: 'partition=C:', path: '\\Windows\\system32\\winload.efi', description: 'Windows 11', locale: 'en-US', nx: 'OptIn', bootmenupolicy: 'Standard' });
  for (const [name, start] of [['AudioSrv', 'Automatic'], ['Dhcp', 'Automatic'], ['Dnscache', 'Automatic'], ['EventLog', 'Automatic'], ['W32Time', 'Manual'], ['wuauserv', 'Manual'], ['BITS', 'Manual']] as const) exec.addService(name, start, start === 'Automatic' ? 'Running' : 'Stopped');
  // Startup entries.
  const run = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run';
  exec.setReg(run, 'Discord', { type: 'REG_SZ', data: '"C:\\Users\\demo\\AppData\\Local\\Discord\\Update.exe" --processStart Discord.exe' });
  exec.setReg(run, 'Steam', { type: 'REG_SZ', data: '"C:\\Program Files (x86)\\Steam\\steam.exe" -silent' });
  exec.setReg(run, 'OneDrive', { type: 'REG_SZ', data: '"C:\\Program Files\\Microsoft OneDrive\\OneDrive.exe" /background' });
  exec.setReg('HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Run', 'SecurityHealth', { type: 'REG_EXPAND_SZ', data: '%windir%\\system32\\SecurityHealthSystray.exe' });
  exec.setReg('HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\Run', 'OneDrive', { type: 'REG_BINARY', data: '030000000000000000000000' });

  exec.psHandler = (script, vars) => {
    if (script.includes('[Environment]::GetFolderPath')) return { stdout: '[]', stderr: '', code: 0 };
    if (script.trim() === 'powercfg /list')
      return {
        stdout: [
          'Existing Power Schemes (* Active)',
          '-----------------------------------',
          'Power Scheme GUID: 381b4222-f694-41f0-9685-ff5bb260df2e  (Balanced) *',
          'Power Scheme GUID: 8c5e7fda-e8bf-4a96-9a85-a6e23a8c635c  (High performance)',
          'Power Scheme GUID: a1841308-3541-4fab-bc81-f71556f20b4a  (Power saver)',
        ].join('\n'),
        stderr: '',
        code: 0,
      };
    if (script.includes('powercfg /getactivescheme')) return { stdout: psState.get(script) ?? '381b4222-f694-41f0-9685-ff5bb260df2e', stderr: '', code: 0 };
    const ap = applyMap.get(script);
    if (ap) {
      psState.set(ap.detect, ap.expected);
      return { stdout: '', stderr: '', code: 0 };
    }
    const rv = revertMap.get(script);
    if (rv) {
      psState.set(rv, vars?.Previous ?? 'default');
      return { stdout: '', stderr: '', code: 0 };
    }
    const cur = psState.get(script);
    if (cur !== undefined) return { stdout: cur, stderr: '', code: 0 };
    return { stdout: '', stderr: 'Not available in preview', code: 1 };
  };
  return exec;
}

class SyntheticMonitor implements MonitorSource {
  history: MonitorSample[] = [];
  private timer: ReturnType<typeof setInterval> | null = null;
  private listeners = new Set<(s: MonitorSample) => void>();
  private t = 0;
  start() {
    if (this.timer) return;
    this.timer = setInterval(() => this.tick(), 1000);
    this.tick();
  }
  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }
  onSample(cb: (s: MonitorSample) => void) {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }
  private tick() {
    this.t++;
    const w = (base: number, amp: number, f: number) => Math.max(0, Math.min(100, base + amp * Math.sin(this.t / f) + (Math.random() - 0.5) * amp * 0.6));
    const s: MonitorSample = {
      at: Date.now(),
      cpu: { usage: Math.round(w(24, 14, 5) * 10) / 10, clockMHz: Math.round(4300 + 350 * Math.sin(this.t / 3)), tempC: null, cores: Array.from({ length: 12 }, (_, i) => ({ usage: Math.round(w(24, 20, 3 + (i % 5))), clockMHz: Math.round(4300 + 300 * Math.sin(this.t / 3 + i)) })) },
      gpu: { usage: Math.round(w(38, 25, 7)), tempC: Math.round(52 + 6 * Math.sin(this.t / 9)), clockMHz: Math.round(2500 + 200 * Math.sin(this.t / 4)), vramUsedMB: Math.round(3400 + 300 * Math.sin(this.t / 11)), vramTotalMB: 8151 },
      ram: { usedMB: Math.round(9800 + 400 * Math.sin(this.t / 13)), totalMB: 16034, usage: 0 },
      disk: { activePercent: Math.round(w(3, 6, 2)), readBps: Math.round(Math.abs(Math.sin(this.t / 2)) * 4e6), writeBps: Math.round(Math.abs(Math.cos(this.t / 3)) * 2e6) },
      net: { rxBps: Math.round(Math.abs(Math.sin(this.t / 5)) * 8e5), txBps: Math.round(Math.abs(Math.cos(this.t / 6)) * 2e5) },
    };
    s.ram!.usage = Math.round((s.ram!.usedMB / s.ram!.totalMB) * 1000) / 10;
    this.history.push(s);
    if (this.history.length > 600) this.history.shift();
    for (const l of this.listeners) l(s);
  }
}

/** Layout of a 6-core CPU with SMT, as on a Ryzen 5 8400F. */
const DEMO_LPS = Array.from({ length: 12 }, (_, i) => i);
const DEMO_TOPOLOGY: TopologyInfo = {
  topology: {
    cores: Array.from({ length: 6 }, (_, i) => ({ index: i, lps: [i * 2, i * 2 + 1], llc: 0, efficiencyClass: 0, schedulingClass: 0 })),
    threads: 12,
    smt: true,
    llcGroups: 1,
    hybrid: false,
    affinitySupported: true,
  },
  candidates: [
    { id: 'default', label: 'Windows default', description: 'No restriction.', lps: DEMO_LPS },
    { id: 'one-thread-per-core', label: 'One thread per core', description: 'Uses only the first logical processor of each core.', lps: DEMO_LPS.filter((i) => i % 2 === 0) },
    { id: 'avoid-core-0', label: 'Avoid core 0', description: 'Leaves the first core to Windows.', lps: DEMO_LPS.slice(2) },
  ],
  gpuInterrupts: [{ name: 'Demo GPU', policy: null, policyLabel: 'Windows default', msi: true }],
};

const LS = 'suprabbys-preview:';

export function createPreviewBackend(): SuprabbysApi {
  const records: { r: HistoryRecord[] } = { r: JSON.parse(localStorage.getItem(`${LS}history`) ?? '[]') as HistoryRecord[] };
  const platform: Platform = {
    version: '2.0.0 preview',
    topology: DEMO_TOPOLOGY,
    preview: true,
    realExecutor: seedExecutor(),
    history: {
      async load() {
        return structuredClone(records.r);
      },
      async save(r) {
        records.r = structuredClone(r);
        localStorage.setItem(`${LS}history`, JSON.stringify(r));
      },
    },
    async readJson(name, fallback) {
      const v = localStorage.getItem(LS + name);
      return v ? JSON.parse(v) : fallback;
    },
    async writeJson(name, data) {
      localStorage.setItem(LS + name, JSON.stringify(data));
    },
    async detectHardwareRaw() {
      return DEMO_HARDWARE_RAW;
    },
    monitor: new SyntheticMonitor(),
    openTextFile(_title, extensions) {
      return new Promise((resolve) => {
        const input = document.createElement('input');
        input.type = 'file';
        input.accept = extensions.map((e) => `.${e}`).join(',');
        input.onchange = async () => {
          const f = input.files?.[0];
          resolve(f ? { name: f.name, content: await f.text() } : null);
        };
        input.click();
      });
    },
    async saveTextFile(defaultName, content) {
      const url = URL.createObjectURL(new Blob([content]));
      const a = document.createElement('a');
      a.href = url;
      a.download = defaultName;
      a.click();
      URL.revokeObjectURL(url);
      return true;
    },
    async runPresentMon() {
      throw new Error('PresentMon capture is only available in the desktop app. You can import an existing PresentMon/CapFrameX CSV instead.');
    },
    async timerBenchmark() {
      const samples: number[] = [];
      for (let k = 0; k < 60; k++) {
        const t0 = performance.now();
        await new Promise((r) => setTimeout(r, 1));
        samples.push(performance.now() - t0);
      }
      samples.sort((a, b) => a - b);
      const r = (x: number) => Math.round(x * 1000) / 1000;
      return { sleepRequestedMs: 1, sleepAvgMs: r(samples.reduce((s, x) => s + x, 0) / samples.length), sleepP99Ms: r(samples[samples.length - 1]!), sleepMaxMs: r(samples[samples.length - 1]!), iterations: samples.length };
    },
  };
  return new Backend(platform);
}
