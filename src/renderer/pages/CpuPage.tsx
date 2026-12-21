import { useState } from 'react';
import { Check, Gauge, Minus } from 'lucide-react';
import { api } from '../bridge';
import { useAsync, useMonitor } from '../hooks';
import { useStore } from '../store';
import { CoreMap } from '../components/cores';
import { LineChart, Metric } from '../components/charts';
import { dtf, fmt, nf, nf0, PageHead } from '../components/ui';
import CategoryPage from './CategoryPage';

export default function CpuPage() {
  const hw = useStore((s) => s.hardware);
  const samples = useMonitor(60);
  const last = samples.at(-1);
  const topo = useAsync(() => api().getTopology());
  const t = topo.data?.topology;
  const mods = hw?.memory.modules ?? [];
  const ram = last?.ram;

  return (
    <>
      <PageHead title="CPU Tuning" description={hw?.cpu.name ?? 'Detecting processor…'} />
      <div className="stack">
        <section className="card" aria-labelledby="cores-head">
          <div className="card-head">
            <h2 id="cores-head">Cores</h2>
            <span className="sub num">
              {t ? `${t.cores.length} cores, ${t.threads} threads${t.smt ? ', SMT on' : ''}${t.llcGroups > 1 ? `, ${t.llcGroups} L3 groups` : ', one shared L3'}` : topo.error}
            </span>
            <span className="right num muted">{last?.cpu.clockMHz != null ? `${nf.format(last.cpu.clockMHz)} MHz average` : null}</span>
          </div>
          <div className="card-body">{t ? <CoreMap topology={t} sample={last} label="Load per thread and clock per core" /> : <div className="skeleton" style={{ height: 96 }} />}</div>
        </section>

        <div className="split">
          <section className="card" aria-labelledby="cpu-load">
            <div className="card-head">
              <h2 id="cpu-load">Load</h2>
              <span className="sub right num">{fmt(last?.cpu.usage, '%')}</span>
            </div>
            <div className="card-body stack">
              <LineChart ariaLabel="CPU load, last 60 seconds" max={100} unit="%" series={[{ label: 'CPU', values: samples.map((s) => s.cpu.usage), color: 'var(--accent)' }]} />
              <div className="metrics c3">
                <Metric label="Base clock" value={hw?.cpu.baseClockMHz ? nf.format(hw.cpu.baseClockMHz) : '—'} unit=" MHz" />
                <Metric label="L3 cache" value={hw?.cpu.l3KB ? nf.format(hw.cpu.l3KB / 1024) : '—'} unit=" MB" />
                <Metric label="Temperature" value={last?.cpu.tempC ?? ''} unit=" °C" unsupported={last?.cpu.tempC == null ? 'Reading it needs a kernel driver, which SUPRABBYS does not install.' : undefined} />
              </div>
            </div>
          </section>
          <CpuBench />
        </div>

        <div className="split">
          <Overclocking name={hw?.cpu.name ?? ''} />
          <section className="card" aria-labelledby="mem-head">
            <div className="card-head">
              <h2 id="mem-head">Memory</h2>
              <span className="sub right num">{ram ? `${nf.format(ram.usedMB / 1024)} of ${nf.format(ram.totalMB / 1024)} GB in use` : ''}</span>
            </div>
            <div className="card-body stack">
              <LineChart ariaLabel="Memory in use, last 60 seconds" max={100} unit="%" height={80} series={[{ label: 'Memory', values: samples.map((s) => s.ram?.usage ?? null), color: 'var(--sim)' }]} />
              <div className="metrics c3">
                <Metric label="Modules" value={mods.length || '—'} sub={hw?.memory.channelsGuess} />
                <Metric label="Rated speed" value={mods[0]?.speedMTs ?? '—'} unit={mods[0]?.speedMTs ? ' MT/s' : ''} />
                <Metric label="Running at" value={mods[0]?.configuredSpeedMTs ?? '—'} unit={mods[0]?.configuredSpeedMTs ? ' MT/s' : ''} />
              </div>
            </div>
          </section>
        </div>
      </div>
      <h2 className="section-title">CPU optimizations</h2>
      <CategoryPage area="cpu" />
    </>
  );
}

function CpuBench() {
  const hist = useAsync(() => api().listCpuBenchmarks());
  const toast = useStore((s) => s.toast);
  const [busy, setBusy] = useState(false);
  const runs = hist.data ?? [];
  const [now, prev] = runs;
  const run = async () => {
    setBusy(true);
    try {
      await api().runCpuBenchmark();
      hist.reload();
    } catch (e) {
      toast({ kind: 'error', title: 'CPU benchmark failed', body: (e as Error).message });
    } finally {
      setBusy(false);
    }
  };
  const change = (a: number, b: number) => ((a - b) / b) * 100;
  const noise = now && prev ? Math.max(now.multiSpreadPct, prev.multiSpreadPct, 1) : 0;
  const delta = now && prev ? change(now.multi, prev.multi) : 0;
  const best = Math.max(1, ...(now?.cores.map((c) => c.score) ?? []));
  return (
    <section className="card" aria-labelledby="bench-head">
      <div className="card-head">
        <h2 id="bench-head">CPU benchmark</h2>
        <div className="right">
          <button className="btn sm primary" disabled={busy} onClick={() => void run()}>
            <Gauge size={13} aria-hidden="true" /> {busy ? 'Measuring…' : 'Run Benchmark'}
          </button>
        </div>
      </div>
      <div className="card-body stack">
        {now ? (
          <>
            <div className="metrics c3">
              <Metric label="Best core" value={nf0.format(now.single)} />
              <Metric label="All threads" value={nf0.format(now.multi)} />
              <Metric label="Scaling" value={now.scaling} unit="×" />
            </div>
            <div style={{ display: 'grid', gap: 5 }}>
              {now.cores.map((c) => (
                <div key={c.core} className="row small num" title={`Varied by ${c.spreadPct}% between rounds`}>
                  <span className="muted" style={{ width: 48 }}>
                    Core {c.core}
                  </span>
                  <span className="meter" style={{ flex: 1 }}>
                    <span style={{ width: `${(c.score / best) * 100}%` }} />
                  </span>
                  <span style={{ width: 52 }} className="num-r">
                    {nf0.format(c.score)}
                  </span>
                </div>
              ))}
            </div>
            <div className="small muted">
              {prev ? (Math.abs(delta) <= noise ? `No real difference from the run on ${dtf.format(new Date(prev.at))}.` : `${delta > 0 ? '+' : ''}${nf.format(delta)}% with all threads since ${dtf.format(new Date(prev.at))}.`) : 'Run it again after a change to compare.'}
            </div>
          </>
        ) : (
          <p className="small muted" style={{ margin: 0 }}>
            Measures each core alone, then all threads together. It takes about 12 seconds. Close other programs first. Scores only compare with earlier runs on this PC.
          </p>
        )}
      </div>
    </section>
  );
}

function Overclocking({ name }: { name: string }) {
  const amd = /ryzen/i.test(name);
  const rows: [boolean, string, string][] = [
    [true, 'Boost behavior, core parking and minimum clock', 'Windows power settings. Change them below and revert at any time.'],
    [true, 'Which cores a game uses', 'Set per game in the Affinity Lab.'],
    [false, 'Clock multiplier and voltage', 'There is no official interface for other apps, so SUPRABBYS never changes them.'],
  ];
  return (
    <section className="card" aria-labelledby="oc-head">
      <div className="card-head">
        <h2 id="oc-head">What can be tuned on this CPU</h2>
      </div>
      <div className="list">
        {rows.map(([ok, title, detail]) => (
          <div className="rec" key={title}>
            {ok ? <Check size={15} color="var(--ok)" aria-label="Available" style={{ flex: 'none', marginTop: 2 }} /> : <Minus size={15} color="var(--faint)" aria-label="Not available" style={{ flex: 'none', marginTop: 2 }} />}
            <div>
              <h4>{title}</h4>
              <p>{detail}</p>
            </div>
          </div>
        ))}
      </div>
      {amd ? (
        <div className="card-body small muted" style={{ borderTop: '1px solid var(--border)' }}>
          {/8400F/i.test(name) ? 'AMD lists the Ryzen 5 8400F as unlocked and supports Precision Boost Overdrive, Curve Optimizer and EXPO on it. ' : ''}
          To overclock, use the BIOS or AMD Ryzen Master. Start with EXPO for memory, then Precision Boost Overdrive. AMD’s warranty does not cover damage from overclocking. Benchmark here before and after.
        </div>
      ) : null}
    </section>
  );
}
