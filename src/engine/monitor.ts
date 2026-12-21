/**
 * Live system monitor.
 *
 * A single long-lived PowerShell process samples non-localized CIM performance
 * classes once per second and prints one JSON line per sample. NVIDIA metrics
 * (temperature, clocks) come from nvidia-smi when present. Values that cannot
 * be measured are reported as `null` — never estimated.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { run } from './executors/windows';

export interface MonitorSample {
  at: number;
  cpu: { usage: number | null; clockMHz: number | null; tempC: number | null; /** Per logical processor. */ cores?: { usage: number; clockMHz: number | null }[] };
  gpu: {
    usage: number | null;
    tempC: number | null;
    clockMHz: number | null;
    vramUsedMB: number | null;
    vramTotalMB: number | null;
    /** NVIDIA (NVML) only. */
    memClockMHz?: number | null;
    powerW?: number | null;
    fanPercent?: number | null;
    memUsage?: number | null;
    pstate?: number | null;
    /** Where GPU metrics came from: NVML (NVIDIA driver) or Windows performance counters. */
    source?: 'nvml' | 'pdh' | 'none';
  };
  ram: { usedMB: number; totalMB: number; usage: number } | null;
  disk: { activePercent: number | null; readBps: number | null; writeBps: number | null };
  net: { rxBps: number | null; txBps: number | null };
}

/**
 * Emits RAW counters (fast: ~20 ms per class vs ~270 ms for the Formatted
 * classes). Large 64-bit counters are emitted as strings and differenced with
 * BigInt in `MonitorComputer`.
 */
export const MONITOR_SCRIPT = String.raw`
$ErrorActionPreference = 'SilentlyContinue'
$tzOk = $true
while ($true) {
  $p = Get-CimInstance Win32_PerfRawData_PerfOS_Processor -Filter "Name='_Total'"
  $pi = Get-CimInstance Win32_PerfRawData_Counters_ProcessorInformation -Filter "Name='_Total'"
  $d = Get-CimInstance Win32_PerfRawData_PerfDisk_PhysicalDisk -Filter "Name='_Total'"
  $n = @(Get-CimInstance Win32_PerfRawData_Tcpip_NetworkInterface)
  $os = Get-CimInstance Win32_OperatingSystem -Property FreePhysicalMemory,TotalVisibleMemorySize
  $eng = @(Get-CimInstance Win32_PerfRawData_GPUPerformanceCounters_GPUEngine | Where-Object { $_.Name -like '*engtype_3D*' })
  $gm = @(Get-CimInstance Win32_PerfRawData_GPUPerformanceCounters_GPUAdapterMemory)
  $tz = $null
  if ($tzOk) { $z = @(Get-CimInstance -Namespace root/wmi MSAcpi_ThermalZoneTemperature); if ($z.Count) { $tz = ($z | Measure-Object CurrentTemperature -Maximum).Maximum } else { $tzOk = $false } }
  $rx = [decimal]0; $tx = [decimal]0
  foreach ($nic in $n) { $rx += [decimal]$nic.BytesReceivedPersec; $tx += [decimal]$nic.BytesSentPersec }
  [pscustomobject]@{
    ts = [string]$p.Timestamp_Sys100NS
    idle = [string]$p.PercentProcessorTime
    ppp = [string]$pi.PercentProcessorPerformance
    pppBase = [string]$pi.PercentProcessorPerformance_Base
    freq = $pi.ProcessorFrequency
    diskT = [string]$d.PercentDiskTime
    diskTs = [string]$d.Timestamp_Sys100NS
    diskR = [string]$d.DiskReadBytesPersec
    diskW = [string]$d.DiskWriteBytesPersec
    pt = [string]$d.Timestamp_PerfTime
    pf = [string]$d.Frequency_PerfTime
    rx = [string]$rx
    tx = [string]$tx
    gpu = @($eng | ForEach-Object { @{ n = $_.Name; u = [string]$_.UtilizationPercentage; ts = [string]$_.Timestamp_Sys100NS } })
    memFreeKB = $os.FreePhysicalMemory
    memTotalKB = $os.TotalVisibleMemorySize
    vramUsed = [string](($gm | Measure-Object DedicatedUsage -Maximum).Maximum)
    tz = $tz
  } | ConvertTo-Json -Compress -Depth 3
  Start-Sleep -Milliseconds 850
}
`;

const n = (x: unknown): number | null => (typeof x === 'number' && Number.isFinite(x) ? x : typeof x === 'string' && x !== '' && !Number.isNaN(Number(x)) ? Number(x) : null);

const big = (x: unknown): bigint | null => {
  if (typeof x !== 'string' && typeof x !== 'number') return null;
  const s = String(x).trim();
  if (!/^\d+$/.test(s)) return null;
  return BigInt(s);
};
const delta = (a: unknown, b: unknown): number | null => {
  const x = big(a);
  const y = big(b);
  return x === null || y === null ? null : Number(y - x);
};

export interface RawSample {
  ts?: string;
  idle?: string;
  ppp?: string;
  pppBase?: string;
  freq?: number;
  diskT?: string;
  diskTs?: string;
  diskR?: string;
  diskW?: string;
  pt?: string;
  pf?: string;
  rx?: string;
  tx?: string;
  gpu?: Array<{ n: string; u: string; ts: string }>;
  memFreeKB?: number;
  memTotalKB?: number;
  vramUsed?: string;
  tz?: number | null;
}

/** Converts consecutive raw samples into rates/percentages (Windows perf counter math). */
export function computeRates(prev: RawSample, cur: RawSample) {
  const clamp = (v: number | null) => (v === null || !Number.isFinite(v) ? null : Math.max(0, Math.min(100, Math.round(v * 10) / 10)));
  // PERF_100NSEC_TIMER_INV: % busy = 100 * (1 - Δidle / Δtime)
  const dTs = delta(prev.ts, cur.ts);
  const dIdle = delta(prev.idle, cur.idle);
  const cpu = dTs && dIdle !== null && dTs > 0 ? clamp(100 * (1 - dIdle / dTs)) : null;
  // PERF_AVERAGE_BULK: Δvalue / Δbase
  const dPpp = delta(prev.ppp, cur.ppp);
  const dBase = delta(prev.pppBase, cur.pppBase);
  const perfPct = dPpp !== null && dBase ? dPpp / dBase : null;
  const clock = perfPct !== null && typeof cur.freq === 'number' ? Math.round((cur.freq * perfPct) / 100) : null;
  // PERF_PRECISION_100NS_TIMER: Δvalue / Δtimestamp
  const dDiskT = delta(prev.diskT, cur.diskT);
  const dDiskTs = delta(prev.diskTs, cur.diskTs);
  const diskPct = dDiskT !== null && dDiskTs ? clamp((100 * dDiskT) / dDiskTs) : null;
  // PERF_COUNTER_BULK_COUNT: Δcount / (ΔperfTime / freq)
  const dPt = delta(prev.pt, cur.pt);
  const freq = n(cur.pf);
  const secs = dPt && freq ? dPt / freq : null;
  const rate = (a?: string, b?: string) => {
    const d = delta(a, b);
    return d !== null && secs ? Math.max(0, Math.round(d / secs)) : null;
  };
  // GPU: sum 3D-engine utilization per adapter (LUID), report the busiest adapter.
  let gpu: number | null = null;
  if (cur.gpu?.length && prev.gpu?.length) {
    const prevMap = new Map(prev.gpu.map((g) => [g.n, g]));
    const perAdapter = new Map<string, number>();
    for (const g of cur.gpu) {
      const p = prevMap.get(g.n);
      if (!p) continue;
      const du = delta(p.u, g.u);
      const dt = delta(p.ts, g.ts);
      if (du === null || !dt) continue;
      const luid = /luid_0x[0-9a-f]+_0x[0-9a-f]+/i.exec(g.n)?.[0] ?? 'default';
      perAdapter.set(luid, (perAdapter.get(luid) ?? 0) + (100 * du) / dt);
    }
    if (perAdapter.size) gpu = clamp(Math.max(...perAdapter.values()));
  }
  return { cpu, clock, diskPct, diskR: rate(prev.diskR, cur.diskR), diskW: rate(prev.diskW, cur.diskW), rx: rate(prev.rx, cur.rx), tx: rate(prev.tx, cur.tx), gpu };
}

export class MonitorComputer {
  private prev: RawSample | null = null;
  constructor(private vramTotalMB: number | null = null) {}
  setVramTotal(mb: number | null) {
    this.vramTotalMB = mb;
  }
  /** Returns null for the first sample (rates need two points). */
  push(raw: RawSample, nv: NvidiaSmi | null, at = Date.now()): MonitorSample | null {
    const prev = this.prev;
    this.prev = raw;
    if (!prev) return null;
    const r = computeRates(prev, raw);
    const tzK10 = n(raw.tz);
    const tzC = tzK10 !== null ? Math.round((tzK10 / 10 - 273.15) * 10) / 10 : null;
    const totalKB = n(raw.memTotalKB);
    const freeKB = n(raw.memFreeKB);
    const vramUsedBytes = n(raw.vramUsed);
    return {
      at,
      cpu: { usage: r.cpu, clockMHz: r.clock, tempC: tzC !== null && tzC > 5 && tzC < 115 ? tzC : null },
      gpu: {
        usage: nv?.usage ?? r.gpu,
        tempC: nv?.tempC ?? null,
        clockMHz: nv?.clockMHz ?? null,
        vramUsedMB: nv?.vramUsedMB ?? (vramUsedBytes !== null ? Math.round(vramUsedBytes / 1048576) : null),
        vramTotalMB: nv?.vramTotalMB ?? this.vramTotalMB,
      },
      ram:
        totalKB && freeKB !== null
          ? { usedMB: Math.round((totalKB - freeKB) / 1024), totalMB: Math.round(totalKB / 1024), usage: Math.round(((totalKB - freeKB) / totalKB) * 1000) / 10 }
          : null,
      disk: { activePercent: r.diskPct, readBps: r.diskR, writeBps: r.diskW },
      net: { rxBps: r.rx, txBps: r.tx },
    };
  }
}

export interface NvidiaSmi {
  tempC: number | null;
  clockMHz: number | null;
  usage: number | null;
  vramUsedMB: number | null;
  vramTotalMB: number | null;
}

/** Parse `nvidia-smi --query-gpu=temperature.gpu,clocks.gr,utilization.gpu,memory.used,memory.total --format=csv,noheader,nounits` */
export function parseNvidiaSmi(csv: string): NvidiaSmi | null {
  const line = csv.split(/\r?\n/).find((l) => l.trim());
  if (!line) return null;
  const [t, c, u, mu, mt] = line.split(',').map((x) => {
    const v = Number(x.trim());
    return Number.isFinite(v) && x.trim() !== '[N/A]' ? v : null;
  });
  return { tempC: t ?? null, clockMHz: c ?? null, usage: u ?? null, vramUsedMB: mu ?? null, vramTotalMB: mt ?? null };
}

const NVSMI_PATHS = ['C:\\Windows\\System32\\nvidia-smi.exe', 'C:\\Program Files\\NVIDIA Corporation\\NVSMI\\nvidia-smi.exe'];

/** Owns the sampling process; emits samples to listeners. Start/stop are idempotent. */
export class SystemMonitor {
  private proc: ChildProcess | null = null;
  private buffer = '';
  private nv: NvidiaSmi | null = null;
  private nvTimer: NodeJS.Timeout | null = null;
  private readonly nvPath = NVSMI_PATHS.find((p) => existsSync(p)) ?? null;
  private listeners = new Set<(s: MonitorSample) => void>();
  private readonly computer: MonitorComputer;
  history: MonitorSample[] = [];

  constructor(vramTotalMB: number | null = null) {
    this.computer = new MonitorComputer(vramTotalMB);
  }

  setVramTotal(mb: number | null) {
    this.computer.setVramTotal(mb);
  }

  onSample(fn: (s: MonitorSample) => void) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  get running() {
    return this.proc !== null;
  }

  start() {
    if (this.proc) return;
    const encoded = Buffer.from(MONITOR_SCRIPT, 'utf16le').toString('base64');
    this.proc = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded], { windowsHide: true });
    this.proc.stdout?.setEncoding('utf8');
    this.proc.stdout?.on('data', (chunk: string) => {
      this.buffer += chunk;
      let i: number;
      while ((i = this.buffer.indexOf('\n')) >= 0) {
        const line = this.buffer.slice(0, i).trim();
        this.buffer = this.buffer.slice(i + 1);
        if (!line.startsWith('{')) continue;
        try {
          const s = this.computer.push(JSON.parse(line) as RawSample, this.nv);
          if (!s) continue;
          this.history.push(s);
          if (this.history.length > 600) this.history.shift();
          for (const l of this.listeners) l(s);
        } catch {
          /* ignore malformed line */
        }
      }
    });
    this.proc.on('exit', () => {
      this.proc = null;
    });
    if (this.nvPath) {
      const poll = async () => {
        const r = await run(this.nvPath!, ['--query-gpu=temperature.gpu,clocks.gr,utilization.gpu,memory.used,memory.total', '--format=csv,noheader,nounits'], 5000);
        this.nv = r.code === 0 ? parseNvidiaSmi(r.stdout) : null;
      };
      void poll();
      this.nvTimer = setInterval(poll, 1000);
    }
  }

  stop() {
    this.proc?.kill();
    this.proc = null;
    if (this.nvTimer) clearInterval(this.nvTimer);
    this.nvTimer = null;
  }
}
