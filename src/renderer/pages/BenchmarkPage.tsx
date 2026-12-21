import { useMemo, useState } from 'react';
import { FileUp, Gauge, Play, Square, Timer, Trash2 } from 'lucide-react';
import type { BenchmarkRun } from '../../engine/benchmark';
import { buildBenchmarkReport } from '../../backend/report';
import { api } from '../bridge';
import { useAsync } from '../hooks';
import { useStore } from '../store';
import { confirmDialog } from '../components/confirm';
import { dtf, EmptyState, fmt, PageHead, Sparkline } from '../components/ui';
import { Confidence, overall, VERDICT } from '../verdict';

const SOURCE: Record<BenchmarkRun['source'], string> = { etw: 'Captured here', presentmon: 'PresentMon', import: 'Imported', microbench: 'Timer test' };
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

export default function BenchmarkPage() {
  const { data, reload } = useAsync(() => api().listBenchmarks());
  const games = useAsync(() => api().listGames());
  const toast = useStore((s) => s.toast);
  const status = useStore((s) => s.status);
  const refreshStatus = useStore((s) => s.refreshStatus);
  const [group, setGroup] = useState('Before');
  const [exe, setExe] = useState('cs2.exe');
  const [secs, setSecs] = useState(60);
  const [repeats, setRepeats] = useState(3);
  const [running, setRunning] = useState<string | null>(null);
  const [stop] = useState({ now: false });
  const [baseG, setBaseG] = useState('');
  const [candG, setCandG] = useState('');
  const [selected, setSelected] = useState<Set<string>>(new Set());

  const runs = useMemo(() => data ?? [], [data]);
  // Oldest group first, so the default comparison reads "before → after".
  const groups = useMemo(() => [...new Set([...runs].reverse().filter((r) => r.stats).map((r) => r.group))], [runs]);
  const base = groups.includes(baseG) ? baseG : (groups.at(-2) ?? '');
  const cand = groups.includes(candG) ? candG : (groups.at(-1) ?? '');
  const inGroup = (g: string) => runs.filter((r) => r.stats && r.group === g);
  const apps = new Set([...inGroup(base), ...inGroup(cand)].map((r) => r.application.toLowerCase()));
  const cmp = useAsync(
    async () => (base && cand && base !== cand ? api().compareBenchmarks(inGroup(base).map((r) => r.id), inGroup(cand).map((r) => r.id)) : null),
    [base, cand, runs],
  );
  const verdict = cmp.data ? overall(cmp.data) : null;

  const attempt = async (label: string, fn: () => Promise<unknown>) => {
    setRunning(label);
    try {
      await fn();
    } catch (e) {
      if (!stop.now) toast({ kind: 'error', title: `${label} failed`, body: (e as Error).message });
    } finally {
      setRunning(null);
      reload();
      void refreshStatus();
    }
  };

  const capture = () =>
    attempt('Capture', async () => {
      stop.now = false;
      for (let i = 1; i <= repeats && !stop.now; i++) {
        for (let s = 5; s > 0 && !stop.now; s--) {
          setRunning(`Run ${i} of ${repeats} starts in ${s} s. Switch to the game.`);
          await wait(1000);
        }
        if (stop.now) break;
        setRunning(`Recording run ${i} of ${repeats}, ${secs} s…`);
        const r = await api().runCapture({ processName: exe.trim(), seconds: secs, name: `${group || 'Run'} ${i}`, group: group || 'Before' });
        if (r.stats) toast({ kind: 'ok', title: `Run ${i}: ${fmt(r.stats.avgFps, 'FPS', 1)}`, body: `1% low ${fmt(r.stats.low1Fps, 'FPS', 1)}, 0.1% low ${fmt(r.stats.low01Fps, 'FPS', 1)}` });
        reload();
      }
    });

  const exportAs = async (format: string) => {
    try {
      const ids = [...selected];
      const list = ids.length ? runs.filter((r) => selected.has(r.id)) : runs;
      const ok = format === 'html' ? await api().exportBenchmarks(ids, 'html', buildBenchmarkReport(list, cmp.data, [base, cand])) : await api().exportBenchmarks(ids, format as 'csv' | 'json');
      if (ok) toast({ kind: 'ok', title: 'Exported' });
    } catch (e) {
      toast({ kind: 'error', title: 'Export failed', body: (e as Error).message });
    }
  };

  return (
    <>
      <PageHead
        title="Benchmark"
        description="Record a few runs, change something, then record the same scene again. Differences that could be chance are reported as such."
        actions={
          <select className="select" aria-label="Export runs" value="" disabled={!runs.length} onChange={(e) => void exportAs(e.target.value)}>
            <option value="" disabled>
              Export {selected.size ? `${selected.size} selected` : 'all'}…
            </option>
            <option value="csv">CSV table</option>
            <option value="json">JSON with frame times</option>
            <option value="html">HTML report</option>
          </select>
        }
      />

      <div className="split">
        <section className="card" aria-labelledby="cap-head">
          <div className="card-head">
            <Play size={14} aria-hidden="true" color="var(--accent)" />
            <h2 id="cap-head">Record a game</h2>
          </div>
          <div className="card-body stack">
            <div className="row wrap" style={{ alignItems: 'end' }}>
              <label className="field" style={{ flex: 1 }}>
                Program file
                <input className="input mono" name="bench-process" list="bench-games" autoComplete="off" spellCheck={false} value={exe} onChange={(e) => setExe(e.target.value)} />
                <datalist id="bench-games">
                  {(games.data ?? []).map((g) => (
                    <option key={g.exe} value={g.exe}>
                      {g.name}
                    </option>
                  ))}
                </datalist>
              </label>
              <label className="field" style={{ flex: 1 }}>
                Save runs under
                <input className="input" name="bench-group" list="bench-groups" autoComplete="off" value={group} onChange={(e) => setGroup(e.target.value)} />
                <datalist id="bench-groups">
                  {[...new Set([...groups, 'Before', 'After'])].map((g) => (
                    <option key={g} value={g} />
                  ))}
                </datalist>
              </label>
              <label className="field">
                Seconds
                <input className="input" type="number" name="bench-seconds" min={5} max={600} value={secs} onChange={(e) => setSecs(Number(e.target.value))} onBlur={() => setSecs((v) => Math.max(5, Math.min(600, v || 60)))} style={{ width: 84 }} />
              </label>
              <label className="field">
                Runs
                <select className="select" value={repeats} onChange={(e) => setRepeats(Number(e.target.value))}>
                  {[1, 2, 3, 4, 5].map((n) => (
                    <option key={n}>{n}</option>
                  ))}
                </select>
              </label>
            </div>
            {running ? (
              <div className="row" aria-live="polite">
                <span className="dot accent" />
                <span className="num">{running}</span>
                <span className="spacer" />
                <button
                  className="btn sm"
                  onClick={() => {
                    stop.now = true;
                    void api().cancelCapture();
                  }}
                >
                  <Square size={11} aria-hidden="true" /> Stop
                </button>
              </div>
            ) : (
              <div className="row">
                <button className="btn primary" disabled={status?.preview || !/\.exe$/i.test(exe.trim())} onClick={() => void capture()}>
                  Start Recording
                </button>
                <span className="small muted">{status?.preview ? 'Only available in the desktop app.' : status?.elevated ? 'Frame times come from Windows itself. Nothing is injected into the game.' : 'Windows asks for permission once, because frame events need administrator rights.'}</span>
              </div>
            )}
          </div>
        </section>
        <section className="card" aria-labelledby="other-head">
          <div className="card-head">
            <h2 id="other-head">Other sources</h2>
          </div>
          <div className="quick">
            <button className="quick-item" disabled={!!running} onClick={() => void attempt('Import', () => api().importBenchmarkCsv({ name: 'Imported run', group: group || 'Before' }))}>
              <FileUp size={15} aria-hidden="true" /> Import a PresentMon or CapFrameX CSV
            </button>
            <button className="quick-item" disabled={!!running} title="Shows how exactly Windows honors a 1 ms wait" onClick={() => void attempt('Timer test', () => api().runMicroBenchmark({ name: 'Timer precision', group: group || 'Before' }))}>
              <Timer size={15} aria-hidden="true" /> Test timer precision
            </button>
          </div>
        </section>
      </div>

      {groups.length >= 2 ? (
        <>
          <div className="row" style={{ margin: '28px 0 10px' }}>
            <h2 style={{ fontSize: 15 }}>Comparison</h2>
            <span className="spacer" />
            <select className="select sm" aria-label="Baseline group" value={base} onChange={(e) => setBaseG(e.target.value)}>
              {groups.map((g) => (
                <option key={g}>{g}</option>
              ))}
            </select>
            <span className="small muted">compared with</span>
            <select className="select sm" aria-label="Candidate group" value={cand} onChange={(e) => setCandG(e.target.value)}>
              {groups.map((g) => (
                <option key={g}>{g}</option>
              ))}
            </select>
          </div>
          {base === cand ? (
            <div className="card card-body small muted">Choose two different groups.</div>
          ) : (
            <div className="stack">
              {apps.size > 1 ? <div className="banner warn" style={{ margin: 0 }}>These groups contain runs of different programs, so the comparison is not meaningful.</div> : null}
              {verdict ? (
                <div className="verdict">
                  <strong style={{ color: verdict.tone === 'ok' ? 'var(--ok)' : verdict.tone === 'danger' ? 'var(--danger)' : undefined }}>{verdict.title}</strong>
                  <span className="muted">{verdict.detail}</span>
                  <Confidence level={verdict.confidence} />
                  {verdict.confidence === 'low' ? <span className="small muted">With one run per group, a variation of 3% is assumed. Record three runs in each group for a reliable answer.</span> : null}
                </div>
              ) : null}
              <div className="card">
                <table className="data">
                  <thead>
                    <tr>
                      <th>Metric</th>
                      <th className="num-r">{base}</th>
                      <th className="num-r">{cand}</th>
                      <th className="num-r">Change</th>
                      <th className="num-r">Normal variation</th>
                      <th>Verdict</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(cmp.data ?? [])
                      .filter((m) => m.verdict !== 'insufficient-data')
                      .map((m) => (
                        <tr key={m.metric}>
                          <td>{m.metric}</td>
                          <td className="num-r">{fmt(m.baseline, m.unit, 2)}</td>
                          <td className="num-r">{fmt(m.candidate, m.unit, 2)}</td>
                          <td className="num-r">{m.deltaPct === null ? '—' : `${m.deltaPct > 0 ? '+' : ''}${fmt(m.deltaPct, '%', 1)}`}</td>
                          <td className="num-r muted">{m.noisePct === null ? '—' : `±${fmt(m.noisePct, '%', 1)}`}</td>
                          <td>
                            <span className={`badge ${VERDICT[m.verdict].cls}`}>{VERDICT[m.verdict].label}</span>
                          </td>
                        </tr>
                      ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </>
      ) : null}

      <h2 className="section-title">Runs</h2>
      <div className="card">
        {runs.length === 0 ? (
          <EmptyState icon={<Gauge size={22} aria-hidden="true" />} title="No runs yet">
            Record your game before you apply anything, so you have something to compare with.
          </EmptyState>
        ) : (
          <table className="data">
            <thead>
              <tr>
                <th style={{ width: 30 }} aria-label="Select" />
                <th>Run</th>
                <th>Group</th>
                <th className="num-r">Average</th>
                <th className="num-r">1% low</th>
                <th className="num-r">0.1% low</th>
                <th className="num-r">CPU / GPU</th>
                <th>Frame times</th>
                <th style={{ width: 40 }} aria-label="Delete" />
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
                      onChange={(e) => setSelected((s) => new Set(e.target.checked ? [...s, r.id] : [...s].filter((x) => x !== r.id)))}
                    />
                  </td>
                  <td>
                    {r.name}
                    <div className="small faint">
                      {r.application} · {dtf.format(new Date(r.createdAt))} · {SOURCE[r.source]}
                    </div>
                  </td>
                  <td className="small">{r.group}</td>
                  {r.micro ? (
                    <td colSpan={5} className="small num">
                      A 1 ms wait took {fmt(r.micro.sleepAvgMs, 'ms', 2)} on average, {fmt(r.micro.sleepP99Ms, 'ms', 2)} at the 99th percentile.
                    </td>
                  ) : (
                    <>
                      <td className="num-r">{fmt(r.stats?.avgFps, '', 1)}</td>
                      <td className="num-r">{fmt(r.stats?.low1Fps, '', 1)}</td>
                      <td className="num-r">{fmt(r.stats?.low01Fps, '', 1)}</td>
                      <td className="num-r">{r.system ? `${fmt(r.system.cpuAvg, '%')} / ${fmt(r.system.gpuAvg, '%')}` : '—'}</td>
                      <td style={{ width: 170 }}>{r.frametimes.length > 1 ? <Sparkline values={r.frametimes} max={Math.max(...r.frametimes)} height={24} className="spark-inline" /> : null}</td>
                    </>
                  )}
                  <td>
                    <button
                      className="btn ghost icon sm"
                      aria-label={`Delete ${r.name}`}
                      onClick={async () => {
                        if (await confirmDialog({ title: `Delete “${r.name}”?`, tone: 'danger', confirmLabel: 'Delete Run', body: <p>The recorded results of this run are removed.</p> })) {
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
        )}
      </div>
    </>
  );
}
