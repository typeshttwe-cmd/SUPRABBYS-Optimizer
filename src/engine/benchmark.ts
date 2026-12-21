/**
 * Benchmarking: frame-time statistics from PresentMon / CapFrameX CSV captures,
 * plus run comparison with an explicit noise model. SUPRABBYS never claims an
 * improvement that the measurements do not support.
 */

export interface FrameStats {
  frames: number;
  durationS: number;
  avgFps: number;
  /** 1% low: average FPS of the slowest 1% of frames (by frame time). */
  low1Fps: number;
  /** 0.1% low: average FPS of the slowest 0.1% of frames. */
  low01Fps: number;
  frametime: { avg: number; p50: number; p95: number; p99: number; p999: number; max: number; stdev: number };
  /** Frames longer than 2× the median frame time. */
  stutters: number;
  /** Average PC / click-to-photon latency in ms when the capture contains it. */
  latencyMs: number | null;
  latencySource: string | null;
  /** Average CPU/GPU busy time per frame (PresentMon 2.x) when present. */
  cpuBusyMs: number | null;
  gpuBusyMs: number | null;
}

export interface SystemUsageSummary {
  cpuAvg: number | null;
  gpuAvg: number | null;
  ramUsedMBAvg: number | null;
  cpuTempMax: number | null;
  gpuTempMax: number | null;
  samples: number;
}

export interface BenchmarkRun {
  id: string;
  name: string;
  /** Group label used for comparison, e.g. "Baseline" or "After Competitive profile". */
  group: string;
  createdAt: string;
  source: 'etw' | 'presentmon' | 'import' | 'microbench';
  application: string;
  stats: FrameStats | null;
  system: SystemUsageSummary | null;
  /** Tweak ids applied (live mode) when the run was recorded. */
  appliedTweaks: string[];
  /** Down-sampled frame times for charting (≤ 2000 points). */
  frametimes: number[];
  notes?: string;
  micro?: MicroBenchResult;
}

export interface MicroBenchResult {
  /** Timer precision test: requested 1 ms sleeps, measured actual durations. */
  sleepRequestedMs: number;
  sleepAvgMs: number;
  sleepP99Ms: number;
  sleepMaxMs: number;
  iterations: number;
}

const FT_COLUMNS = ['msbetweenpresents', 'frametime', 'msbetweendisplaychange'];
const LATENCY_COLUMNS: Array<[string, string]> = [
  ['msclicktophotonlatency', 'Click-to-photon'],
  ['clicktophotonlatency', 'Click-to-photon'],
  ['mspclatency', 'PC latency'],
  ['pclatency', 'PC latency'],
  ['displaylatency', 'Display latency'],
];

function splitCsvLine(line: string): string[] {
  const out: string[] = [];
  let cur = '';
  let q = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i]!;
    if (c === '"') {
      if (q && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else q = !q;
    } else if (c === ',' && !q) {
      out.push(cur);
      cur = '';
    } else cur += c;
  }
  out.push(cur);
  return out;
}

export interface ParsedCapture {
  application: string;
  frametimes: number[];
  latency: number[];
  latencySource: string | null;
  cpuBusy: number[];
  gpuBusy: number[];
}

/** Parse a PresentMon (1.x/2.x) or CapFrameX CSV. Picks the application with the most frames. */
export function parsePresentMonCsv(csv: string, preferApp?: string): ParsedCapture {
  const lines = csv.split(/\r?\n/).filter((l) => l.trim() && !l.startsWith('//'));
  if (lines.length < 2) throw new Error('CSV contains no frames');
  const header = splitCsvLine(lines[0]!).map((h) => h.trim().toLowerCase());
  const ftIdx = FT_COLUMNS.map((c) => header.indexOf(c)).find((i) => i >= 0);
  if (ftIdx === undefined) throw new Error('No frame-time column found (expected MsBetweenPresents or FrameTime)');
  const appIdx = header.indexOf('application');
  const lat = LATENCY_COLUMNS.map(([c, label]) => [header.indexOf(c), label] as const).find(([i]) => i >= 0);
  const cpuIdx = header.indexOf('cpubusy');
  const gpuIdx = header.indexOf('gpubusy');

  const byApp = new Map<string, ParsedCapture>();
  for (const line of lines.slice(1)) {
    const cells = splitCsvLine(line);
    const ft = Number(cells[ftIdx]);
    if (!Number.isFinite(ft) || ft <= 0 || ft > 5000) continue;
    const app = appIdx >= 0 ? (cells[appIdx] ?? 'unknown') : 'capture';
    let p = byApp.get(app);
    if (!p) {
      p = { application: app, frametimes: [], latency: [], latencySource: lat ? lat[1] : null, cpuBusy: [], gpuBusy: [] };
      byApp.set(app, p);
    }
    p.frametimes.push(ft);
    if (lat) {
      const v = Number(cells[lat[0]]);
      if (Number.isFinite(v) && v > 0) p.latency.push(v);
    }
    if (cpuIdx >= 0) {
      const v = Number(cells[cpuIdx]);
      if (Number.isFinite(v)) p.cpuBusy.push(v);
    }
    if (gpuIdx >= 0) {
      const v = Number(cells[gpuIdx]);
      if (Number.isFinite(v)) p.gpuBusy.push(v);
    }
  }
  if (byApp.size === 0) throw new Error('CSV contains no valid frames');
  const pref = preferApp ? [...byApp.values()].find((p) => p.application.toLowerCase() === preferApp.toLowerCase()) : undefined;
  return pref ?? [...byApp.values()].sort((a, b) => b.frametimes.length - a.frametimes.length)[0]!;
}

const mean = (a: number[]) => (a.length ? a.reduce((s, x) => s + x, 0) / a.length : 0);
const round = (x: number, d = 2) => Math.round(x * 10 ** d) / 10 ** d;

export function percentile(sorted: number[], p: number): number {
  if (!sorted.length) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx]!;
}

/** Average FPS of the slowest `fraction` of frames. */
function lowFps(sortedDesc: number[], fraction: number): number {
  const n = Math.max(1, Math.floor(sortedDesc.length * fraction));
  const worst = sortedDesc.slice(0, n);
  return 1000 / mean(worst);
}

export function computeFrameStats(cap: ParsedCapture): FrameStats {
  const ft = cap.frametimes;
  if (ft.length === 0) throw new Error('No frames');
  const total = ft.reduce((s, x) => s + x, 0);
  const asc = [...ft].sort((a, b) => a - b);
  const desc = [...asc].reverse();
  const avg = total / ft.length;
  const variance = mean(ft.map((x) => (x - avg) ** 2));
  const p50 = percentile(asc, 50);
  return {
    frames: ft.length,
    durationS: round(total / 1000, 1),
    // Frames / time — NOT the mean of instantaneous FPS values (which overstates).
    avgFps: round((ft.length * 1000) / total, 1),
    low1Fps: round(lowFps(desc, 0.01), 1),
    low01Fps: round(lowFps(desc, 0.001), 1),
    frametime: {
      avg: round(avg),
      p50: round(p50),
      p95: round(percentile(asc, 95)),
      p99: round(percentile(asc, 99)),
      p999: round(percentile(asc, 99.9)),
      max: round(asc[asc.length - 1]!),
      stdev: round(Math.sqrt(variance)),
    },
    stutters: ft.filter((x) => x > 2 * p50).length,
    latencyMs: cap.latency.length ? round(mean(cap.latency)) : null,
    latencySource: cap.latency.length ? cap.latencySource : null,
    cpuBusyMs: cap.cpuBusy.length ? round(mean(cap.cpuBusy)) : null,
    gpuBusyMs: cap.gpuBusy.length ? round(mean(cap.gpuBusy)) : null,
  };
}

export function downsample(values: number[], max = 2000): number[] {
  if (values.length <= max) return values.map((v) => round(v));
  const step = values.length / max;
  const out: number[] = [];
  // Keep the max of each bucket so spikes stay visible.
  for (let i = 0; i < max; i++) {
    const s = Math.floor(i * step);
    const e = Math.floor((i + 1) * step);
    let m = 0;
    for (let j = s; j < e; j++) m = Math.max(m, values[j]!);
    out.push(round(m));
  }
  return out;
}

export interface MetricComparison {
  metric: string;
  unit: string;
  higherIsBetter: boolean;
  baseline: number | null;
  candidate: number | null;
  deltaPct: number | null;
  /** Run-to-run spread (stdev %) inside each group when multiple runs exist. */
  noisePct: number | null;
  verdict: 'improved' | 'regressed' | 'within-noise' | 'insufficient-data';
  /** How far the verdict can be trusted, from run count and variance. */
  confidence: 'none' | 'low' | 'medium' | 'high';
}

const METRICS: Array<{ key: string; label: string; unit: string; higher: boolean; get: (s: FrameStats) => number | null }> = [
  { key: 'avgFps', label: 'Average FPS', unit: 'fps', higher: true, get: (s) => s.avgFps },
  { key: 'low1Fps', label: '1% low', unit: 'fps', higher: true, get: (s) => s.low1Fps },
  { key: 'low01Fps', label: '0.1% low', unit: 'fps', higher: true, get: (s) => s.low01Fps },
  { key: 'p99', label: '99th pct frame time', unit: 'ms', higher: false, get: (s) => s.frametime.p99 },
  { key: 'stdev', label: 'Frame time std. dev.', unit: 'ms', higher: false, get: (s) => s.frametime.stdev },
  { key: 'latency', label: 'Latency', unit: 'ms', higher: false, get: (s) => s.latencyMs },
];

/**
 * Compare two groups of runs. With one run per group the noise floor is
 * assumed to be 3% (typical run-to-run variance in games); with ≥2 runs per
 * group the measured coefficient of variation is used (×2 for ~95% confidence).
 */
export function compareRuns(baseline: BenchmarkRun[], candidate: BenchmarkRun[], assumedNoisePct = 3): MetricComparison[] {
  const statsA = baseline.map((r) => r.stats).filter((s): s is FrameStats => !!s);
  const statsB = candidate.map((r) => r.stats).filter((s): s is FrameStats => !!s);
  return METRICS.map((m) => {
    const a = statsA.map(m.get).filter((x): x is number => x !== null);
    const b = statsB.map(m.get).filter((x): x is number => x !== null);
    if (!a.length || !b.length) return { metric: m.label, unit: m.unit, higherIsBetter: m.higher, baseline: null, candidate: null, deltaPct: null, noisePct: null, verdict: 'insufficient-data' as const, confidence: 'none' as const };
    const ma = mean(a);
    const mb = mean(b);
    const cv = (xs: number[]) => {
      if (xs.length < 2) return null;
      const mu = mean(xs);
      return mu ? (Math.sqrt(xs.reduce((s, x) => s + (x - mu) ** 2, 0) / (xs.length - 1)) / mu) * 100 : null;
    };
    const cvs = [cv(a), cv(b)].filter((x): x is number => x !== null);
    // A few lucky near-identical runs must not produce a zero noise floor.
    let noise = cvs.length ? Math.max(...cvs.map((x) => x * 2), 1) : assumedNoisePct;
    if (a.length < 2 || b.length < 2) noise = Math.max(noise, assumedNoisePct);
    const delta = ma ? ((mb - ma) / ma) * 100 : 0;
    const better = m.higher ? delta > 0 : delta < 0;
    const runs = Math.min(a.length, b.length);
    const verdict = Math.abs(delta) <= noise ? 'within-noise' : better ? 'improved' : 'regressed';
    return { metric: m.label, unit: m.unit, higherIsBetter: m.higher, baseline: round(ma), candidate: round(mb), deltaPct: round(delta, 1), noisePct: round(noise, 1), verdict, confidence: runs === 1 ? 'low' : runs === 2 || noise > 5 ? 'medium' : 'high' };
  });
}

export function summarizeUsage(samples: Array<{ cpu: { usage: number | null; tempC: number | null }; gpu: { usage: number | null; tempC: number | null }; ram: { usedMB: number } | null }>): SystemUsageSummary {
  const nums = (xs: Array<number | null | undefined>) => xs.filter((x): x is number => typeof x === 'number');
  const avg = (xs: number[]) => (xs.length ? round(mean(xs), 1) : null);
  const max = (xs: number[]) => (xs.length ? Math.max(...xs) : null);
  return {
    cpuAvg: avg(nums(samples.map((s) => s.cpu.usage))),
    gpuAvg: avg(nums(samples.map((s) => s.gpu.usage))),
    ramUsedMBAvg: avg(nums(samples.map((s) => s.ram?.usedMB))),
    cpuTempMax: max(nums(samples.map((s) => s.cpu.tempC))),
    gpuTempMax: max(nums(samples.map((s) => s.gpu.tempC))),
    samples: samples.length,
  };
}

const CSV_COLUMNS: [string, (r: BenchmarkRun) => string | number | null | undefined][] = [
  ['name', (r) => r.name],
  ['group', (r) => r.group],
  ['created', (r) => r.createdAt],
  ['source', (r) => r.source],
  ['application', (r) => r.application],
  ['frames', (r) => r.stats?.frames],
  ['duration_s', (r) => r.stats?.durationS],
  ['avg_fps', (r) => r.stats?.avgFps],
  ['low_1pct_fps', (r) => r.stats?.low1Fps],
  ['low_0_1pct_fps', (r) => r.stats?.low01Fps],
  ['frametime_avg_ms', (r) => r.stats?.frametime.avg],
  ['frametime_p99_ms', (r) => r.stats?.frametime.p99],
  ['frametime_stdev_ms', (r) => r.stats?.frametime.stdev],
  ['stutters', (r) => r.stats?.stutters],
  ['latency_ms', (r) => r.stats?.latencyMs],
  ['cpu_avg_pct', (r) => r.system?.cpuAvg],
  ['gpu_avg_pct', (r) => r.system?.gpuAvg],
  ['ram_used_mb_avg', (r) => r.system?.ramUsedMBAvg],
  ['applied_tweaks', (r) => r.appliedTweaks.join(' ')],
];

function csvCell(v: string | number | null | undefined): string {
  if (v === null || v === undefined) return '';
  // A leading formula character would be executed by spreadsheet programs.
  const s = typeof v === 'string' && /^[=+\-@]/.test(v) ? `'${v}` : String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** One row per run. */
export function runsToCsv(runs: BenchmarkRun[]): string {
  return [CSV_COLUMNS.map((c) => c[0]).join(','), ...runs.map((r) => CSV_COLUMNS.map((c) => csvCell(c[1](r))).join(','))].join('\n') + '\n';
}
