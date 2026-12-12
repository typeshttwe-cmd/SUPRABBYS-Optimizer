import { useMemo, useState } from 'react';
import { BarChart3, Download, FileUp, Play, Timer, Trash2 } from 'lucide-react';
import type { BenchmarkRun, MetricComparison } from '../../engine/benchmark';
import { api } from '../bridge';
import { useAsync } from '../hooks';
import { useStore } from '../store';
import { confirmDialog } from '../components/confirm';
import { dtf, EmptyState, fmt, PageHead, Sparkline } from '../components/ui';

const VERDICT: Record<MetricComparison['verdict'], { cls: string; label: string }> = {
  improved: { cls: 'ok', label: 'Improved' },
  regressed: { cls: 'danger', label: 'Regressed' },
  'within-noise': { cls: 'outline', label: 'Within noise' },
  'insufficient-data': { cls: 'outline', label: 'No data' },
};

export default function BenchmarkPage() {
  const { data, reload } = useAsync(() => api().listBenchmarks());
  const toast = useStore((s) => s.toast);
  const presentMonPath = useStore((s) => s.settings?.presentMonPath);
  const preview = useStore((s) => s.status?.preview);
  const [name, setName] = useState('Run');
  const [group, setGroup] = useState('Baseline');
  const [proc, setProc] = useState('');
  const [secs, setSecs] = useState(60);
  const [running, setRunning] = useState<string | null>(null);
  const [baseG, setBaseG] = useState('');
  const [candG, setCandG] = useState('');
  const [selected, setSelected] = useState<Set<string>>(new Set());

  const runs = data ?? [];
  const groups = useMemo(() => [...new Set(runs.filter((r) => r.stats).map((r) => r.group))], [runs]);
  const base = baseG || groups[0] || '';
  const cand = candG || groups[1] || '';
  const cmp = useAsync(async () => (base && cand && base !== cand ? api().compareBenchmarks(runs.filter((r) => r.group === base).map((r) => r.id), runs.filter((r) => r.group === cand).map((r) => r.id)) : null), [base, cand, runs.length]);

  const go = async (label: string, fn: () => Promise<BenchmarkRun | null>) => {
    setRunning(label);
    try {
      const r = await fn();
      if (r) toast({ kind: 'ok', title: `${label} complete`, body: r.stats ? `${fmt(r.stats.avgFps, 'FPS', 1)} avg · ${fmt(r.stats.low1Fps, 'FPS', 1)} 1% low` : undefined });
      reload();
    } catch (e) {
      toast({ kind: 'error', title: `${label} failed`, body: (e as Error).message });
    } finally {
      setRunning(null);
    }
  };

  return (
    <>
      <PageHead
        title="Benchmarking"
        description="Measure instead of guessing. Record a baseline, apply changes, record again under the same conditions, and compare. Differences smaller than run-to-run noise are reported as such."
        actions={
          <button className="btn" disabled={!selected.size} onClick={async () => (await api().exportBenchmarkReport([...selected])) && toast({ kind: 'ok', title: 'Report exported' })}>
            <Download size={13} aria-hidden="true" /> Export Report ({selected.size})
          </button>
        }
      />

      <div className="grid c3">
        <section className="card">
          <div className="card-head">
            <Play size={14} aria-hidden="true" color="var(--accent)" />
            <h2>Capture with PresentMon</h2>
          </div>
          <div className="card-body grid" style={{ gap: 8 }}>
            <label className="field">
              Game executable
              <input className="input mono" name="bench-process" autoComplete="off" spellCheck={false} placeholder="game.exe…" value={proc} onChange={(e) => setProc(e.target.value)} />
            </label>
            <label className="field">
              Duration (seconds)
              <input className="input" type="number" name="bench-seconds" min={5} max={600} inputMode="numeric" value={secs} onChange={(e) => setSecs(Math.max(5, Math.min(600, Number(e.target.value) || 60)))} />
            </label>
            <button className="btn primary" disabled={!!running || !proc.trim() || !presentMonPath || preview} onClick={() => void go('Capture', () => api().runPresentMon({ processName: proc.trim(), seconds: secs, name, group }))}>
              {running === 'Capture' ? 'Capturing…' : 'Start Capture'}
            </button>
            <span className="small muted">{preview ? 'Unavailable in the browser preview.' : !presentMonPath ? 'Set the PresentMon path in Settings first.' : 'Start the game first, then capture during a repeatable scene.'}</span>
          </div>
        </section>
        <section className="card">
          <div className="card-head">
            <FileUp size={14} aria-hidden="true" color="var(--accent)" />
            <h2>Import capture</h2>
          </div>
          <div className="card-body grid" style={{ gap: 8 }}>
            <p className="small muted" style={{ margin: 0 }}>
              Import a CSV from PresentMon 1.x/2.x, CapFrameX or compatible tools. Frame times, latency and CPU/GPU busy columns are detected automatically.
            </p>
            <button className="btn" disabled={!!running} onClick={() => void go('Import', () => api().importBenchmarkCsv({ name, group }))}>
              Choose CSV File…
            </button>
          </div>
        </section>
        <section className="card">
          <div className="card-head">
            <Timer size={14} aria-hidden="true" color="var(--accent)" />
            <h2>Run metadata</h2>
          </div>
          <div className="card-body grid" style={{ gap: 8 }}>
            <label className="field">
              Run name
              <input className="input" name="bench-name" autoComplete="off" value={name} onChange={(e) => setName(e.target.value)} />
            </label>
            <label className="field">
              Group (compare groups against each other)
              <input className="input" name="bench-group" autoComplete="off" list="bench-groups" value={group} onChange={(e) => setGroup(e.target.value)} />
              <datalist id="bench-groups">
                {groups.map((g) => (
                  <option key={g} value={g} />
                ))}
              </datalist>
            </label>
            <button className="btn" disabled={!!running} aria-describedby="timer-test-desc" onClick={() => void go('Timer precision test', () => api().runMicroBenchmark({ name: `${name} · timer`, group }))}>
              {running === 'Timer precision test' ? 'Measuring…' : 'Timer Precision Test'}
            </button>
            <span id="timer-test-desc" className="small muted">
              Measures how accurately 1 ms sleeps are honored — reflects timer-resolution settings.
            </span>
          </div>
        </section>
      </div>

      {groups.length >= 2 ? (
        <section className="card" style={{ marginTop: 14 }}>
          <div className="card-head">
            <BarChart3 size={14} aria-hidden="true" color="var(--accent)" />
            <h2>Comparison</h2>
            <div className="right row">
              <select className="select" aria-label="Baseline group" value={base} onChange={(e) => setBaseG(e.target.value)} style={{ height: 28 }}>
                {groups.map((g) => (
                  <option key={g}>{g}</option>
                ))}
              </select>
              <span className="small muted">vs</span>
              <select className="select" aria-label="Candidate group" value={cand} onChange={(e) => setCandG(e.target.value)} style={{ height: 28 }}>
                {groups.map((g) => (
                  <option key={g}>{g}</option>
                ))}
              </select>
            </div>
          </div>
          {base === cand ? (
            <div className="card-body small muted">Choose two different groups.</div>
          ) : (
            <table className="data">
              <thead>
                <tr>
                  <th>Metric</th>
                  <th className="num">{base}</th>
                  <th className="num">{cand}</th>
                  <th className="num">Change</th>
                  <th className="num">Noise floor</th>
                  <th>Verdict</th>
                </tr>
              </thead>
              <tbody>
                {(cmp.data ?? []).map((m) => (
                  <tr key={m.metric}>
                    <td>
                      {m.metric} <span className="faint small">({m.higherIsBetter ? 'higher' : 'lower'} is better)</span>
                    </td>
                    <td className="num">{fmt(m.baseline, m.unit, 1)}</td>
                    <td className="num">{fmt(m.candidate, m.unit, 1)}</td>
                    <td className="num">{m.deltaPct === null ? '—' : `${m.deltaPct > 0 ? '+' : ''}${fmt(m.deltaPct, '%', 1)}`}</td>
                    <td className="num muted">{m.noisePct === null ? '—' : `±${fmt(m.noisePct, '%', 1)}`}</td>
                    <td>
                      <span className={`badge ${VERDICT[m.verdict].cls}`}>{VERDICT[m.verdict].label}</span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          <div className="card-body small faint" style={{ borderTop: '1px solid var(--border)' }}>
            With one run per group a 3% noise floor is assumed. Record 3+ runs per group to measure real variance.
          </div>
        </section>
      ) : null}

      <h2 className="section-title">Runs</h2>
      {runs.length === 0 ? (
        <div className="card">
          <EmptyState icon={<BarChart3 size={22} aria-hidden="true" />} title="No benchmark runs yet">
            Capture or import a baseline before applying tweaks.
          </EmptyState>
        </div>
      ) : (
        <div className="card">
          <table className="data">
            <thead>
              <tr>
                <th style={{ width: 30 }} />
                <th>Run</th>
                <th>Group</th>
                <th className="num">Avg FPS</th>
                <th className="num">1% low</th>
                <th className="num">0.1% low</th>
                <th className="num">P99 frame</th>
                <th>Frame times</th>
                <th style={{ width: 40 }} />
              </tr>
            </thead>
            <tbody>
              {runs.map((r) => (
                <tr key={r.id}>
                  <td>
                    <input
                      type="checkbox"
                      className="check"
                      aria-label={`Select ${r.name}`}
                      checked={selected.has(r.id)}
                      onChange={(e) =>
                        setSelected((s) => {
                          const n = new Set(s);
                          if (e.target.checked) n.add(r.id);
                          else n.delete(r.id);
                          return n;
                        })
                      }
                    />
                  </td>
                  <td>
                    <div>{r.name}</div>
                    <div className="small faint">
                      {r.application} · {dtf.format(new Date(r.createdAt))} · {r.source}
                    </div>
                  </td>
                  <td className="small">{r.group}</td>
                  {r.micro ? (
                    <td colSpan={4} className="small">
                      1 ms sleep → avg {fmt(r.micro.sleepAvgMs, 'ms', 2)} · p99 {fmt(r.micro.sleepP99Ms, 'ms', 2)} · max {fmt(r.micro.sleepMaxMs, 'ms', 2)}
                    </td>
                  ) : (
                    <>
                      <td className="num">{fmt(r.stats?.avgFps, '', 1)}</td>
                      <td className="num">{fmt(r.stats?.low1Fps, '', 1)}</td>
                      <td className="num">{fmt(r.stats?.low01Fps, '', 1)}</td>
                      <td className="num">{fmt(r.stats?.frametime.p99, 'ms', 2)}</td>
                    </>
                  )}
                  <td style={{ width: 160 }}>{r.frametimes.length > 1 ? <Sparkline values={r.frametimes} max={Math.max(...r.frametimes)} height={24} className="spark-inline" /> : null}</td>
                  <td>
                    <button
                      className="btn ghost icon sm danger"
                      aria-label={`Delete ${r.name}`}
                      onClick={async () => {
                        if (await confirmDialog({ title: `Delete “${r.name}”?`, tone: 'danger', confirmLabel: 'Delete Run', body: <p>The recorded statistics for this run are removed.</p> })) {
                          await api().deleteBenchmark(r.id);
                          reload();
                        }
                      }}
                    >
                      <Trash2 size={13} aria-hidden="true" />
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
