import { useEffect, useState } from 'react';
import { FlaskConical, Play, RotateCcw, Square, Trash2 } from 'lucide-react';
import type { AffinityMode, GameInfo, LabDecision, LabProgress, LabResult, TopologyInfo } from '../../backend/api';
import { api } from '../bridge';
import { useAsync, useMonitor } from '../hooks';
import { useStore } from '../store';
import { confirmDialog } from '../components/confirm';
import { CoreMap } from '../components/cores';
import { dtf, EmptyState, fmt, PageHead, Switch } from '../components/ui';
import { Confidence } from '../verdict';

const DECISION: Record<LabDecision, { cls: string; label: string }> = {
  baseline: { cls: 'outline', label: 'Reference' },
  better: { cls: 'ok', label: 'Better' },
  'no-difference': { cls: 'outline', label: 'No real difference' },
  'rejected-slower': { cls: 'danger', label: 'Rejected: slower' },
  'rejected-unstable': { cls: 'danger', label: 'Rejected: failed' },
};
/** Settling plus handover per measurement, on top of the capture itself. */
const OVERHEAD_S = 5;

export default function LabPage() {
  const info = useAsync(() => api().getTopology());
  const labs = useAsync(() => api().listLabs());
  const [games, setGames] = useState<GameInfo[]>([]);
  const [exe, setExe] = useState('cs2.exe');
  const live = useStore((s) => s.settings?.mode === 'live');
  const preview = useStore((s) => s.status?.preview);
  const navigate = useStore((s) => s.navigate);

  useEffect(() => {
    const load = () => void api().listGames().then(setGames, () => undefined);
    load();
    const t = window.setInterval(() => !document.hidden && load(), 4000);
    return () => window.clearInterval(t);
  }, []);

  const game = games.find((g) => g.exe.toLowerCase() === exe.toLowerCase());
  const lab = labs.data?.find((l) => l.exe.toLowerCase() === exe.toLowerCase());

  return (
    <>
      <PageHead title="Affinity Lab" description="Measures your game with different sets of CPU cores and keeps the best one only if it is measurably better than the Windows default." />
      {!live && !preview ? (
        <div className="banner info">
          <FlaskConical size={15} aria-hidden="true" />
          <span>The lab changes the CPU affinity of a running game, so it needs Live mode.</span>
          <button className="btn sm" onClick={() => navigate('settings')}>
            Open Settings
          </button>
        </div>
      ) : null}
      {info.error ? <div className="banner danger">{info.error}</div> : null}
      {info.data ? (
        <div className="stack">
          <GamePicker games={games} exe={exe} onPick={setExe} />
          <div className="split">
            <RunLab info={info.data} exe={exe} running={!!game?.running} enabled={live} onDone={labs.reload} />
            <Explain info={info.data} />
          </div>
          {lab ? <Result lab={lab} info={info.data} saved={game?.config?.label} onSaved={setGames} onDelete={() => void api().deleteLab(lab.id).then(labs.reload)} /> : null}
          <Manual key={exe} info={info.data} exe={exe} game={game} onSaved={setGames} />
          <Saved games={games} info={info.data} onChange={setGames} />
        </div>
      ) : null}
    </>
  );
}

function GamePicker({ games, exe, onPick }: { games: GameInfo[]; exe: string; onPick(e: string): void }) {
  const known = games.some((g) => g.exe.toLowerCase() === exe.toLowerCase());
  return (
    <div className="row wrap">
      <label className="field" style={{ width: 300 }}>
        Game
        <select className="select" value={known ? games.find((g) => g.exe.toLowerCase() === exe.toLowerCase())!.exe : ''} onChange={(e) => e.target.value && onPick(e.target.value)}>
          {!known ? <option value="">Other program</option> : null}
          {games.map((g) => (
            <option key={g.exe} value={g.exe}>
              {g.name}
              {g.running ? ' (running)' : ''}
            </option>
          ))}
        </select>
      </label>
      <label className="field" style={{ width: 300 }}>
        Program file
        <input className="input mono" name="lab-exe" autoComplete="off" spellCheck={false} value={exe} onChange={(e) => onPick(e.target.value.trim())} />
      </label>
    </div>
  );
}

function ModePicker({ mode, onChange }: { mode: AffinityMode; onChange(m: AffinityMode): void }) {
  return (
    <div>
      <div className="segmented" role="radiogroup" aria-label="Method" style={{ margin: 0 }}>
        {(['cpusets', 'affinity'] as const).map((m) => (
          <button key={m} role="radio" aria-checked={mode === m} aria-selected={mode === m} className="seg" onClick={() => onChange(m)}>
            {m === 'cpusets' ? 'Preference' : 'Strict limit'}
          </button>
        ))}
      </div>
      <div className="small muted" style={{ marginTop: 6 }}>
        {mode === 'cpusets' ? 'CPU Sets: Windows prefers these cores but may use others. Safer for most games.' : 'Affinity mask: the game can never use another core.'}
      </div>
    </div>
  );
}

function RunLab({ info, exe, running, enabled, onDone }: { info: TopologyInfo; exe: string; running: boolean; enabled: boolean; onDone(): void }) {
  const toast = useStore((s) => s.toast);
  const refreshStatus = useStore((s) => s.refreshStatus);
  const options = info.candidates.filter((c) => c.id !== 'default');
  const [picked, setPicked] = useState(() => new Set(options.map((c) => c.id)));
  const [mode, setMode] = useState<AffinityMode>('cpusets');
  const [seconds, setSeconds] = useState(30);
  const [repeats, setRepeats] = useState(3);
  const [progress, setProgress] = useState<LabProgress | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => api().onLab(setProgress), []);

  const steps = (picked.size + 1) * repeats;
  const minutes = Math.ceil((steps * (seconds + OVERHEAD_S)) / 60);

  const start = async () => {
    const ok = await confirmDialog({
      title: `Measure ${exe} for about ${minutes} minutes?`,
      confirmLabel: 'Start Lab',
      body: (
        <>
          <p>SUPRABBYS changes the CPU affinity of the running game {steps} times and records its frame times. The original affinity returns when the lab ends or you cancel it.</p>
          <p>Use a repeatable scene, such as a replay, a benchmark map or a bot match, and keep the game in the foreground. Do not run it during a ranked match. If an anti-cheat blocks the change, the lab stops there.</p>
        </>
      ),
    });
    if (!ok) return;
    setBusy(true);
    setProgress(null);
    try {
      const r = await api().runLab({ exe, seconds, repeats, mode, candidateIds: [...picked] });
      const best = r.results.find((c) => c.id === r.recommended);
      toast({ kind: 'ok', title: !r.completed ? 'Lab ended early' : r.recommended === 'default' ? 'The Windows default is best' : `Best measured: ${best?.label}` });
      onDone();
    } catch (e) {
      toast({ kind: 'error', title: 'Lab stopped', body: (e as Error).message });
    } finally {
      setBusy(false);
      void refreshStatus();
    }
  };

  return (
    <section className="card" aria-labelledby="lab-run">
      <div className="card-head">
        <h2 id="lab-run">Find the best cores</h2>
        <span className="right">
          <span className={`badge ${running ? 'ok' : 'outline'}`}>{running ? 'Game is running' : 'Game is not running'}</span>
        </span>
      </div>
      {busy ? (
        <div className="card-body stack" aria-live="polite">
          <div>
            <strong>{progress?.candidate ?? 'Looking for the game’s frames…'}</strong>
            <div className="small muted num">{progress?.total ? `Measurement ${progress.step} of ${progress.total}${progress.phase === 'result' ? `: ${fmt(progress.avgFps, 'FPS')}, 1% low ${fmt(progress.low1Fps, 'FPS')}` : ''}` : 'Keep the game in the foreground.'}</div>
          </div>
          <div className="meter">
            <span style={{ width: `${progress?.total ? ((progress.step - (progress.phase === 'result' ? 0 : 1)) / progress.total) * 100 : 0}%` }} />
          </div>
          <div>
            <button className="btn" onClick={() => void api().cancelCapture()}>
              <Square size={12} aria-hidden="true" /> Cancel and Restore
            </button>
          </div>
        </div>
      ) : (
        <>
          <div className="list">
            {options.map((c) => (
              <div className="pick" key={c.id}>
                <input
                  type="checkbox"
                  className="check"
                  id={`cand-${c.id}`}
                  checked={picked.has(c.id)}
                  onChange={() => setPicked((s) => new Set(s.has(c.id) ? [...s].filter((x) => x !== c.id) : [...s, c.id]))}
                />
                <label htmlFor={`cand-${c.id}`}>{c.label}</label>
                <span style={{ gridRow: '1 / 3', gridColumn: 3 }}>
                  <CoreMap mini topology={info.topology} selected={c.lps} label={`${c.label}: ${c.lps.length} threads`} />
                </span>
                <span className="small muted">{c.description}</span>
              </div>
            ))}
            {!options.length ? <div className="card-body small muted">This CPU offers no useful alternatives to the Windows default.</div> : null}
          </div>
          <div className="card-body stack" style={{ borderTop: '1px solid var(--border)' }}>
            <ModePicker mode={mode} onChange={setMode} />
            <div className="row wrap" style={{ alignItems: 'end' }}>
              <label className="field">
                Seconds per run
                <input className="input" type="number" min={10} max={180} value={seconds} onChange={(e) => setSeconds(Number(e.target.value))} onBlur={() => setSeconds((v) => Math.min(180, Math.max(10, v || 30)))} style={{ width: 110 }} />
              </label>
              <label className="field">
                Runs of each
                <select className="select" value={repeats} onChange={(e) => setRepeats(Number(e.target.value))}>
                  {[2, 3, 4, 5].map((n) => (
                    <option key={n}>{n}</option>
                  ))}
                </select>
              </label>
              <span className="spacer" />
              <button className="btn primary" disabled={!enabled || !running || !picked.size} onClick={() => void start()}>
                <Play size={13} aria-hidden="true" /> Start Lab, About {minutes} min
              </button>
            </div>
          </div>
        </>
      )}
    </section>
  );
}

function Explain({ info }: { info: TopologyInfo }) {
  const t = info.topology;
  return (
    <section className="card" aria-labelledby="lab-explain">
      <div className="card-head">
        <h2 id="lab-explain">Two different affinities</h2>
      </div>
      <div className="list">
        <div className="rec">
          <div>
            <h4>Game process affinity</h4>
            <p>Which CPU cores run the game’s own threads. This is what the lab changes. It lasts until the game closes and alters no files or registry keys.</p>
          </div>
        </div>
        <div className="rec">
          <div>
            <h4>GPU interrupt affinity</h4>
            <p>Which CPU core handles signals from the graphics driver. SUPRABBYS shows it but does not change it.</p>
            {info.gpuInterrupts.map((g) => (
              <p key={g.name} style={{ marginTop: 6, color: 'var(--text-2)' }}>
                {g.name}: {g.policyLabel}
                {g.msi != null ? `, message-signaled interrupts ${g.msi ? 'on' : 'off'}` : ''}
              </p>
            ))}
          </div>
        </div>
        <div className="rec">
          <div>
            <p>The GPU is connected to the processor over PCI Express, not to a single core. No setting can bind it to one.</p>
          </div>
        </div>
        {!t.hybrid && t.llcGroups === 1 ? (
          <div className="rec">
            <div>
              <h4>What to expect here</h4>
              <p>All {t.cores.length} cores of this CPU are equal and share one L3 cache. The Windows default is often already best, and the lab will say so.</p>
            </div>
          </div>
        ) : null}
      </div>
    </section>
  );
}

const avg = (v: number[]) => (v.length ? v.reduce((a, b) => a + b, 0) / v.length : null);

function Result({ lab, info, saved, onSaved, onDelete }: { lab: LabResult; info: TopologyInfo; saved?: string; onSaved(g: GameInfo[]): void; onDelete(): void }) {
  const toast = useStore((s) => s.toast);
  const best = lab.results.find((r) => r.id === lab.recommended)!;
  const isDefault = lab.recommended === 'default';
  const save = async () => {
    try {
      onSaved(await api().saveGameConfig({ exe: lab.exe, name: lab.exe.replace(/\.exe$/i, ''), mode: lab.mode, lps: best.lps, label: best.label, enabled: true, source: 'lab' }));
      toast({ kind: 'ok', title: `Saved for ${lab.exe}`, body: 'It is applied each time the game starts while SUPRABBYS is open.' });
    } catch (e) {
      toast({ kind: 'error', title: 'Could not save', body: (e as Error).message });
    }
  };
  return (
    <section className="card" aria-labelledby="lab-result">
      <div className="card-head">
        <h2 id="lab-result">Result for {lab.exe}</h2>
        <span className="sub">
          {dtf.format(new Date(lab.createdAt))}, {lab.repeats} runs of {lab.seconds} s, {lab.mode === 'cpusets' ? 'preference' : 'strict limit'}
        </span>
        <div className="right">
          <button className="btn ghost icon sm" aria-label="Delete result" onClick={onDelete}>
            <Trash2 size={13} aria-hidden="true" />
          </button>
        </div>
      </div>
      <div className="card-body row">
        <div>
          <strong style={{ fontSize: 16 }}>{!lab.completed ? 'The lab did not finish, so nothing is recommended' : isDefault ? 'Keep the Windows default' : `Use “${best.label}”`}</strong>
          <div className="small muted">{!lab.completed ? 'Run it again to compare all configurations.' : isDefault ? 'No other configuration was measurably better without making something else worse.' : best.reason}</div>
        </div>
        <span className="spacer" />
        {!isDefault ? (
          <button className="btn primary" disabled={saved === best.label} onClick={() => void save()}>
            {saved === best.label ? 'Saved' : 'Save for This Game'}
          </button>
        ) : null}
      </div>
      <table className="data">
        <thead>
          <tr>
            <th>Configuration</th>
            <th>Threads</th>
            <th className="num-r">Average</th>
            <th className="num-r">1% low</th>
            <th className="num-r">0.1% low</th>
            <th className="num-r">99% frame time</th>
            <th>Outcome</th>
          </tr>
        </thead>
        <tbody>
          {lab.results.map((r) => (
            <tr key={r.id}>
              <td>
                {r.label}
                <div className="small muted" style={{ maxWidth: '44ch' }}>
                  {r.reason}
                </div>
              </td>
              <td>
                <CoreMap mini topology={info.topology} selected={r.lps} label={`${r.lps.length} threads`} />
              </td>
              <td className="num-r">{fmt(avg(r.runs.map((x) => x.avgFps)), 'FPS', 1)}</td>
              <td className="num-r">{fmt(avg(r.runs.map((x) => x.low1Fps)), 'FPS', 1)}</td>
              <td className="num-r">{fmt(avg(r.runs.map((x) => x.low01Fps)), 'FPS', 1)}</td>
              <td className="num-r">{fmt(avg(r.runs.map((x) => x.frametime.p99)), 'ms', 2)}</td>
              <td>
                <span className={`badge ${DECISION[r.decision].cls}`}>{DECISION[r.decision].label}</span>
                {r.comparison[0] ? (
                  <div style={{ marginTop: 4 }}>
                    <Confidence level={r.comparison[0].confidence} />
                  </div>
                ) : null}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

function Manual({ info, exe, game, onSaved }: { info: TopologyInfo; exe: string; game?: GameInfo; onSaved(g: GameInfo[]): void }) {
  const all = info.topology.cores.flatMap((c) => c.lps);
  const samples = useMonitor(1);
  const [sel, setSel] = useState<number[]>(game?.config?.lps ?? all);
  const [mode, setMode] = useState<AffinityMode>(game?.config?.mode ?? 'cpusets');
  const toast = useStore((s) => s.toast);
  const save = async () => {
    try {
      onSaved(await api().saveGameConfig({ exe, name: game?.name ?? exe.replace(/\.exe$/i, ''), mode, lps: sel, label: `${sel.length} chosen threads`, enabled: true, source: 'manual' }));
      toast({ kind: 'ok', title: `Saved for ${exe}`, body: 'Benchmark the game to check that it helps.' });
    } catch (e) {
      toast({ kind: 'error', title: 'Could not save', body: (e as Error).message });
    }
  };
  return (
    <section className="card" aria-labelledby="manual-head">
      <div className="card-head">
        <h2 id="manual-head">Choose threads yourself</h2>
        <span className="sub num">
          {sel.length} of {all.length} selected
        </span>
        <div className="right">
          <button className="btn sm ghost" onClick={() => setSel(all)}>
            Select All
          </button>
          <button className="btn sm primary" disabled={!sel.length || sel.length === all.length || !/\.exe$/i.test(exe)} onClick={() => void save()}>
            Save for {exe || 'Game'}
          </button>
        </div>
      </div>
      <div className="card-body stack">
        <CoreMap topology={info.topology} sample={samples.at(-1)} selected={sel} onToggle={(lp) => setSel((s) => (s.includes(lp) ? s.filter((x) => x !== lp) : [...s, lp].sort((a, b) => a - b)))} label="Threads the game may use" />
        <ModePicker mode={mode} onChange={setMode} />
        {sel.length < 4 && sel.length > 0 ? <div className="banner warn" style={{ margin: 0 }}>Fewer than four threads usually causes heavy stutter in current games.</div> : null}
      </div>
    </section>
  );
}

function Saved({ games, info, onChange }: { games: GameInfo[]; info: TopologyInfo; onChange(g: GameInfo[]): void }) {
  const saved = games.filter((g) => g.config);
  const live = useStore((s) => s.settings?.mode === 'live');
  const toast = useStore((s) => s.toast);
  const act = (p: Promise<GameInfo[]>) => void p.then(onChange, (e: Error) => toast({ kind: 'error', title: 'That did not work', body: e.message }));
  return (
    <section className="card" aria-labelledby="saved-head">
      <div className="card-head">
        <h2 id="saved-head">Saved per game</h2>
        <div className="right">
          <button className="btn sm" disabled={!saved.some((g) => g.config!.enabled)} onClick={() => act(api().restoreAffinity())}>
            <RotateCcw size={13} aria-hidden="true" /> Restore All Now
          </button>
        </div>
      </div>
      {saved.length ? (
        <div className="list">
          {saved.map((g) => (
            <div className="list-row" key={g.exe}>
              <div style={{ minWidth: 0, flex: 1 }}>
                <strong>{g.name}</strong> <span className="mono faint">{g.exe}</span>
                <div className={`small ${g.error ? '' : 'muted'}`} style={g.error ? { color: 'var(--danger)' } : undefined}>
                  {g.error ?? `${g.config!.label}, ${g.config!.mode === 'cpusets' ? 'preference' : 'strict limit'}. ${!g.config!.enabled ? 'Off.' : g.active ? 'In effect now.' : !live ? 'Applied only in Live mode.' : 'Applied when the game starts.'}`}
                </div>
              </div>
              <CoreMap mini topology={info.topology} selected={g.config!.lps} label={`${g.config!.lps.length} threads`} />
              <Switch checked={g.config!.enabled} label={`Use saved cores for ${g.name}`} onChange={(enabled) => act(api().saveGameConfig({ ...g.config!, enabled }))} />
              <button className="btn ghost icon sm" aria-label={`Remove ${g.name}`} onClick={() => act(api().deleteGameConfig(g.exe))}>
                <Trash2 size={13} aria-hidden="true" />
              </button>
            </div>
          ))}
        </div>
      ) : (
        <EmptyState title="Nothing saved yet">Saved settings are applied when a game starts, while SUPRABBYS is open.</EmptyState>
      )}
    </section>
  );
}
