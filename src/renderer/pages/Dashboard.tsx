import { useMemo } from 'react';
import { ArrowUpRight, CircleAlert, Cpu, Gamepad2, History, Layers, Lightbulb, MemoryStick, MonitorSmartphone, RefreshCw, RotateCcw, Search, Undo2 } from 'lucide-react';
import type { Category } from '../../engine/types';
import { useAsync, useMonitor } from '../hooks';
import { api } from '../bridge';
import { useStore } from '../store';
import { byCategoryCount, statusSummary } from '../selectors';
import { TWEAK_MAP } from '../tweak-data';
import { locationOfCategory } from '../nav';
import { sectionLabel } from '../search';
import { LineChart } from '../components/charts';
import { dtf, fmt, nf, PageHead } from '../components/ui';

const OUTCOME = { pending: 'Pending', applied: 'Applied', failed: 'Failed', reverted: 'Reverted', 'revert-failed': 'Revert failed' } as const;

export default function Dashboard() {
  const monitorOn = useStore((s) => s.settings?.monitorOnDashboard ?? true);
  const samples = useMonitor(60, monitorOn);
  const last = samples.at(-1);
  const hw = useStore((s) => s.hardware);
  const states = useStore((s) => s.states);
  const settings = useStore((s) => s.settings);
  const detecting = useStore((s) => s.detecting);
  const navigate = useStore((s) => s.navigate);
  const setPalette = useStore((s) => s.setPalette);
  const refreshStates = useStore((s) => s.refreshStates);
  const recs = useAsync(() => api().getRecommendations(), [hw]);
  const history = useAsync(() => api().getHistory(), [states]);
  const profiles = useAsync(() => api().listProfiles(), []);
  const summary = useMemo(() => statusSummary(states), [states]);
  const perCat = useMemo(() => byCategoryCount(states), [states]);
  const gpu = hw?.gpus[0];
  const active = profiles.data?.find((p) => p.id === settings?.activeProfileId);
  const scanned = Object.keys(states).length;

  return (
    <>
      <PageHead
        title="Dashboard"
        description={hw ? `${hw.os.caption} ${hw.os.displayVersion} · build ${hw.os.build}${hw.os.ubr ? `.${hw.os.ubr}` : ''}` : 'Detecting system…'}
        actions={
          <button className="btn" onClick={() => void refreshStates()} disabled={detecting}>
            <RefreshCw size={13} className={detecting ? 'spin' : undefined} aria-hidden="true" /> {detecting ? 'Scanning…' : 'Rescan'}
          </button>
        }
      />

      <div className="tiles">
        <Tile icon={<Cpu size={14} aria-hidden="true" />} label="CPU" title={hw?.cpu.name} value={fmt(last?.cpu.usage)} unit="%" sub={hw ? `${hw.cpu.cores} cores · ${hw.cpu.threads} threads${last?.cpu.clockMHz ? ` · ${nf.format(last.cpu.clockMHz)} MHz` : ''}` : '…'} onClick={() => navigate('cpuram')} series={samples.map((s) => s.cpu.usage)} color="var(--accent)" />
        <Tile
          icon={<MonitorSmartphone size={14} aria-hidden="true" />}
          label="GPU"
          title={gpu?.name}
          value={fmt(last?.gpu.usage)}
          unit="%"
          sub={last?.gpu.tempC != null ? `${fmt(last.gpu.tempC)} °C${last.gpu.powerW != null ? ` · ${fmt(last.gpu.powerW, '', 0)} W` : ''}` : gpu ? `Temperature not available for this GPU` : '…'}
          onClick={() => navigate('gpu')}
          series={samples.map((s) => s.gpu.usage)}
          color="var(--ok)"
        />
        <Tile
          icon={<MemoryStick size={14} aria-hidden="true" />}
          label="Memory"
          title={hw ? `${hw.memory.totalGB} GB · ${hw.memory.channelsGuess}` : undefined}
          value={last?.ram ? nf.format(last.ram.usedMB / 1024) : '—'}
          unit={last?.ram ? ` / ${nf.format(last.ram.totalMB / 1024)} GB` : ''}
          sub={last?.ram ? `${fmt(last.ram.usage)}% in use` : '…'}
          onClick={() => navigate('cpuram', 'ram')}
          series={samples.map((s) => s.ram?.usage ?? null)}
          color="var(--sim)"
        />
        <button className="card tile" onClick={() => navigate('profiles')}>
          <div className="tile-head">
            <Gamepad2 size={14} aria-hidden="true" /> Gaming profile
          </div>
          <div className="tile-value">{active ? active.name : 'None'}</div>
          <div className="tile-sub">{active ? `${active.tweakIds.length} settings · applied with SUPRABBYS` : 'No profile applied yet'}</div>
          <div className="tile-foot">
            <span className="num">
              <b>{summary.applied}</b> of {scanned || '…'} tweaks applied
            </span>
            <span className="faint">{summary.unsupported} unsupported here</span>
          </div>
        </button>
      </div>

      <div className="grid" style={{ gridTemplateColumns: 'minmax(0, 1.4fr) minmax(0, 1fr)', marginTop: 12 }}>
        <div className="grid" style={{ alignContent: 'start' }}>
          <section className="card" aria-labelledby="load-head">
            <div className="card-head">
              <h2 id="load-head">Load</h2>
              <span className="sub">last 60 s</span>
              <span className="legend right">
                <span>
                  <i style={{ background: 'var(--accent)' }} />
                  CPU
                </span>
                <span>
                  <i style={{ background: 'var(--ok)' }} />
                  GPU
                </span>
              </span>
            </div>
            <div className="card-body">
              {monitorOn ? (
                <LineChart
                  ariaLabel="CPU and GPU utilization, last 60 seconds"
                  max={100}
                  unit="%"
                  height={140}
                  series={[
                    { label: 'CPU', values: samples.map((s) => s.cpu.usage), color: 'var(--accent)' },
                    { label: 'GPU', values: samples.map((s) => s.gpu.usage), color: 'var(--ok)' },
                  ]}
                />
              ) : (
                <div className="small muted">Live monitoring on the dashboard is turned off in Settings.</div>
              )}
            </div>
          </section>

          <section className="card" aria-labelledby="opt-status">
            <div className="card-head">
              <h2 id="opt-status">Optimization status</h2>
              <span className="sub num">
                {summary.applied} applied · {summary.notApplied + summary.partial} available · {summary.unsupported} unsupported
              </span>
            </div>
            <div className="cat-grid">
              {(Object.keys(perCat) as Category[]).map((c) => {
                const v = perCat[c];
                const pct = v.total ? (v.applied / v.total) * 100 : 0;
                const loc = locationOfCategory(c);
                return (
                  <button key={c} className="cat-row" onClick={() => navigate(loc.route, loc.sub ?? null)} aria-label={`${sectionLabel(c)}: ${v.applied} of ${v.total} applied`}>
                    <span className="small truncate">{sectionLabel(c)}</span>
                    <span className="meter">
                      <span style={{ width: `${pct}%` }} />
                    </span>
                    <span className="small muted num">
                      {v.applied}/{v.total}
                    </span>
                  </button>
                );
              })}
            </div>
          </section>
        </div>

        <div className="grid" style={{ alignContent: 'start' }}>
          <section className="card" aria-labelledby="quick-head">
            <div className="card-head">
              <h2 id="quick-head">Quick access</h2>
            </div>
            <div className="quick">
              <button className="quick-item" onClick={() => setPalette(true)}>
                <Search size={15} aria-hidden="true" /> Search everything <span className="kbd">Ctrl K</span>
              </button>
              <button className="quick-item" onClick={() => navigate('profiles')}>
                <Gamepad2 size={15} aria-hidden="true" /> Gaming profiles <ArrowUpRight size={13} aria-hidden="true" />
              </button>
              <button className="quick-item" onClick={() => navigate('gpu')}>
                <MonitorSmartphone size={15} aria-hidden="true" /> GPU &amp; driver settings <ArrowUpRight size={13} aria-hidden="true" />
              </button>
              <button className="quick-item" onClick={() => navigate('tweaks')}>
                <Layers size={15} aria-hidden="true" /> Windows tweaks <ArrowUpRight size={13} aria-hidden="true" />
              </button>
              <button className="quick-item" onClick={() => navigate('tools', 'history')}>
                <Undo2 size={15} aria-hidden="true" /> Undo changes (History) <ArrowUpRight size={13} aria-hidden="true" />
              </button>
            </div>
          </section>

          <section className="card" aria-labelledby="recent-head">
            <div className="card-head">
              <History size={14} aria-hidden="true" />
              <h2 id="recent-head">Recent actions</h2>
              <div className="right">
                <button className="btn ghost sm" onClick={() => navigate('tools', 'history')}>
                  All
                </button>
              </div>
            </div>
            {history.data?.length ? (
              <div className="list">
                {history.data.slice(0, 6).map((r) => (
                  <div className="list-row" key={r.recordId}>
                    {r.outcome === 'reverted' ? <RotateCcw size={13} color="var(--muted)" aria-hidden="true" /> : <span className={`dot ${r.outcome === 'applied' ? (r.simulated ? 'sim' : 'ok') : 'danger'}`} />}
                    <span className="truncate" style={{ flex: 1 }}>
                      {r.tweakName || TWEAK_MAP.get(r.tweakId)?.name || r.tweakId}
                    </span>
                    <span className="small faint">
                      {r.simulated ? 'Simulated · ' : ''}
                      {OUTCOME[r.outcome]}
                    </span>
                    <span className="small faint num">{dtf.format(new Date(r.appliedAt))}</span>
                  </div>
                ))}
              </div>
            ) : (
              <div className="card-body small muted">{history.loading ? 'Loading…' : 'No changes yet. Everything you apply appears here with one-click rollback.'}</div>
            )}
          </section>

          <section className="card" aria-labelledby="recs-head">
            <div className="card-head">
              <Lightbulb size={14} aria-hidden="true" color="var(--warn)" />
              <h2 id="recs-head">Hardware notes</h2>
            </div>
            {recs.data?.length ? (
              <div className="list">
                {recs.data.map((r) => (
                  <div className="rec" key={r.id}>
                    <CircleAlert size={14} color={r.severity === 'warning' ? 'var(--warn)' : r.severity === 'suggestion' ? 'var(--accent)' : 'var(--faint)'} aria-hidden="true" style={{ flex: 'none', marginTop: 2 }} />
                    <div>
                      <h4>{r.title}</h4>
                      <p>{r.detail}</p>
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <div className="card-body small muted">{recs.loading ? 'Analyzing hardware…' : 'No hardware-specific notes.'}</div>
            )}
          </section>
        </div>
      </div>
    </>
  );
}

function Tile({ icon, label, title, value, unit, sub, onClick, series, color }: { icon: React.ReactNode; label: string; title?: string; value: string; unit?: string; sub: string; onClick(): void; series: Array<number | null>; color: string }) {
  return (
    <button className="card tile" onClick={onClick}>
      <div className="tile-head">
        {icon} {label}
        <span className="tile-title truncate" title={title}>
          {title}
        </span>
      </div>
      <div className="tile-value num">
        {value}
        {unit ? <small>{unit}</small> : null}
      </div>
      <div className="tile-sub truncate">{sub}</div>
      <div className="tile-chart">
        <LineChart ariaLabel={`${label} history`} max={100} height={36} series={[{ label, values: series, color }]} />
      </div>
    </button>
  );
}
