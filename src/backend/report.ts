/** Self-contained HTML benchmark report (no external assets). */
import type { BenchmarkRun, MetricComparison } from '../engine/benchmark';

const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
const fmt = (v: number | null | undefined, d = 1) => (v === null || v === undefined ? '—' : v.toFixed(d));

function sparkline(ft: number[]): string {
  if (ft.length < 2) return '';
  const w = 600;
  const h = 80;
  const max = Math.max(...ft, 1);
  const pts = ft.map((v, i) => `${((i / (ft.length - 1)) * w).toFixed(1)},${(h - (v / max) * h).toFixed(1)}`).join(' ');
  return `<svg viewBox="0 0 ${w} ${h}" width="100%" height="${h}" preserveAspectRatio="none"><polyline fill="none" stroke="#5b8cff" stroke-width="1" points="${pts}"/></svg>`;
}

export function buildBenchmarkReport(runs: BenchmarkRun[], comparison: MetricComparison[] | null, groups: string[]): string {
  const rows = runs
    .map(
      (r) => `<tr><td>${esc(r.name)}</td><td>${esc(r.group)}</td><td>${esc(r.application)}</td><td>${fmt(r.stats?.avgFps)}</td><td>${fmt(r.stats?.low1Fps)}</td><td>${fmt(r.stats?.low01Fps)}</td><td>${fmt(r.stats?.frametime.p99, 2)}</td><td>${fmt(r.stats?.latencyMs, 2)}</td><td>${fmt(r.system?.cpuAvg)}</td><td>${fmt(r.system?.gpuAvg)}</td><td>${esc(new Date(r.createdAt).toLocaleString())}</td></tr>`,
    )
    .join('');
  const cmp = comparison
    ? `<h2>${esc(groups[0])} → ${esc(groups[1])}</h2><table><tr><th>Metric</th><th>${esc(groups[0])}</th><th>${esc(groups[1])}</th><th>Δ</th><th>Noise floor</th><th>Verdict</th></tr>${comparison
        .map((c) => `<tr><td>${esc(c.metric)}</td><td>${fmt(c.baseline, 2)} ${esc(c.unit)}</td><td>${fmt(c.candidate, 2)} ${esc(c.unit)}</td><td>${c.deltaPct === null ? '—' : `${c.deltaPct > 0 ? '+' : ''}${c.deltaPct}%`}</td><td>±${fmt(c.noisePct)}%</td><td class="${c.verdict}">${esc(c.verdict.replace(/-/g, ' '))}</td></tr>`)
        .join('')}</table><p class="note">"Within noise" means the difference is smaller than run-to-run variance and should not be read as an improvement or regression. Record ≥3 runs per group for a measured noise floor.</p>`
    : '';
  const charts = runs.filter((r) => r.frametimes.length).map((r) => `<h3>${esc(r.name)} — frame times (ms)</h3>${sparkline(r.frametimes)}`).join('');
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>SUPRABBYS benchmark report</title><style>
body{font:14px/1.5 system-ui,sans-serif;background:#111214;color:#e6e7ea;max-width:1100px;margin:40px auto;padding:0 24px}
h1{font-size:22px;margin:0 0 4px}h2{font-size:17px;margin-top:32px}h3{font-size:14px;color:#a0a3ab;font-weight:500}
table{border-collapse:collapse;width:100%;margin-top:12px}td,th{border-bottom:1px solid #26282d;padding:8px 10px;text-align:left}th{color:#8a8e97;font-weight:500}
.improved{color:#3ecf8e}.regressed{color:#ff6b6b}.within-noise,.insufficient-data{color:#8a8e97}.note{color:#8a8e97;font-size:12px}
</style></head><body><h1>SUPRABBYS benchmark report</h1><div class="note">Generated ${esc(new Date().toLocaleString())}. 1% / 0.1% low = average FPS of the slowest 1% / 0.1% of frames.</div>
<h2>Runs</h2><table><tr><th>Run</th><th>Group</th><th>Application</th><th>Avg FPS</th><th>1% low</th><th>0.1% low</th><th>P99 ms</th><th>Latency ms</th><th>CPU %</th><th>GPU %</th><th>Date</th></tr>${rows}</table>
${cmp}${charts}</body></html>`;
}
