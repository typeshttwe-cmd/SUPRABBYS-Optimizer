import { useMemo } from 'react';
import { Activity, ArrowDown, ArrowUp, CircleAlert, Cpu, HardDrive, Info, Lightbulb, MemoryStick, MonitorSmartphone, Network, RefreshCw, Rocket } from 'lucide-react';
import type { Category } from '../../engine/types';
import { useAsync, useMonitor } from '../hooks';
import { api } from '../bridge';
import { useStore } from '../store';
import { byCategoryCount, statusSummary } from '../selectors';
import { CATEGORY_LABELS } from '../tweak-data';
import { fmt, fmtBytes, PageHead, Sparkline } from '../components/ui';
import type { RouteId } from '../nav';

function StatTile({ icon, label, value, unit, sub, series, max = 100, color }: { icon: React.ReactNode; label: string; value: string; unit?: string; sub: string; series: Array<number | null>; max?: number; color?: string }) {
  return (
    <div className="card stat">
      <div className="label">
        {icon}
        {label}
      </div>
      <div className="value">
        {value}
        {unit ? <small>{unit}</small> : null}
      </div>
      <div className="sub">{sub}</div>
      <div style={{ height: 30 }} />
      <Sparkline values={series} max={max} color={color} />
    </div>
  );
}

export default function Dashboard() {
  const monitorOn = useStore((s) => s.settings?.monitorOnDashboard ?? true);
  const samples = useMonitor(60, monitorOn);
  const last = samples[samples.length - 1];
  const hw = useStore((s) => s.hardware);
  const states = useStore((s) => s.states);
  const detecting = useStore((s) => s.detecting);
  const navigate = useStore((s) => s.navigate);
  const refreshStates = useStore((s) => s.refreshStates);
  const recs = useAsync(() => api().getRecommendations(), [hw]);
  const summary = useMemo(() => statusSummary(states), [states]);
  const perCat = useMemo(() => byCategoryCount(states), [states]);

  const netMax = Math.max(1, ...samples.map((s) => (s.net.rxBps ?? 0) + (s.net.txBps ?? 0)));
  const diskMax = Math.max(1, ...samples.map((s) => (s.disk.readBps ?? 0) + (s.disk.writeBps ?? 0)));
  const gpu = hw?.gpus[0];

  return (
    <>
      <PageHead
        title="Dashboard"
        description={hw ? `${hw.cpu.name} · ${gpu?.name ?? 'GPU not detected'} · ${fmt(hw.memory.totalGB, 'GB')} RAM` : 'Detecting hardware…'}
        actions={
          <>
            <button className="btn" onClick={() => void refreshStates()} disabled={detecting}>
              <RefreshCw size={13} className={detecting ? 'spin' : undefined} aria-hidden="true" /> {detecting ? 'Scanning…' : 'Rescan System'}
            </button>
            <button className="btn primary" onClick={() => navigate('quick')}>
              <Rocket size={13} aria-hidden="true" /> Quick Optimize
            </button>
          </>
        }
      />

      {monitorOn ? (
        <div className="grid" style={{ gridTemplateColumns: 'repeat(5, minmax(0, 1fr))' }} aria-label="Live system monitor">
          <StatTile
            icon={<Cpu size={13} aria-hidden="true" />}
            label="CPU"
            value={fmt(last?.cpu.usage, '', 0)}
            unit="%"
            sub={`${fmt(last?.cpu.clockMHz, 'MHz')}${last?.cpu.tempC != null ? ` · ${fmt(last.cpu.tempC, '°C')}` : ''}`}
            series={samples.map((s) => s.cpu.usage)}
          />
          <StatTile
            icon={<MonitorSmartphone size={13} aria-hidden="true" />}
            label="GPU"
            value={fmt(last?.gpu.usage, '', 0)}
            unit="%"
            sub={[last?.gpu.tempC != null ? fmt(last.gpu.tempC, '°C') : null, last?.gpu.clockMHz != null ? fmt(last.gpu.clockMHz, 'MHz') : null, last?.gpu.vramUsedMB != null ? `VRAM ${fmt((last.gpu.vramUsedMB ?? 0) / 1024, 'GB', 1)}${last.gpu.vramTotalMB ? ` / ${fmt(last.gpu.vramTotalMB / 1024, 'GB', 1)}` : ''}` : null].filter(Boolean).join(' · ') || '—'}
            series={samples.map((s) => s.gpu.usage)}
            color="#8b6cff"
          />
          <StatTile
            icon={<MemoryStick size={13} aria-hidden="true" />}
            label="Memory"
            value={fmt(last?.ram?.usage, '', 0)}
            unit="%"
            sub={last?.ram ? `${fmt(last.ram.usedMB / 1024, 'GB', 1)} of ${fmt(last.ram.totalMB / 1024, 'GB', 1)}` : '—'}
            series={samples.map((s) => s.ram?.usage ?? null)}
            color="#3fcf8e"
          />
          <StatTile
            icon={<HardDrive size={13} aria-hidden="true" />}
            label="Disk"
            value={fmt(last?.disk.activePercent, '', 0)}
            unit="% active"
            sub={`R ${fmtBytes(last?.disk.readBps, true)} · W ${fmtBytes(last?.disk.writeBps, true)}`}
            series={samples.map((s) => (s.disk.readBps ?? 0) + (s.disk.writeBps ?? 0))}
            max={diskMax}
            color="#f2b54b"
          />
          <StatTile
            icon={<Network size={13} aria-hidden="true" />}
            label="Network"
            value={fmtBytes((last?.net.rxBps ?? 0) + (last?.net.txBps ?? 0), true)}
            sub={`↓ ${fmtBytes(last?.net.rxBps, true)} · ↑ ${fmtBytes(last?.net.txBps, true)}`}
            series={samples.map((s) => (s.net.rxBps ?? 0) + (s.net.txBps ?? 0))}
            max={netMax}
            color="#4dd0e1"
          />
        </div>
      ) : null}

      <div className="grid" style={{ gridTemplateColumns: 'minmax(0, 1.35fr) minmax(0, 1fr)', marginTop: 12 }}>
        <section className="card" aria-labelledby="opt-status">
          <div className="card-head">
            <Activity size={14} aria-hidden="true" color="var(--accent)" />
            <h2 id="opt-status">Optimization status</h2>
            <span className="sub num">
              {summary.applied} applied · {summary.notApplied + summary.partial} available · {summary.unsupported} unsupported
            </span>
          </div>
          <div className="card-body" style={{ display: 'grid', gap: 10 }}>
            {(Object.keys(perCat) as Category[]).map((c) => {
              const v = perCat[c];
              const pct = v.total ? (v.applied / v.total) * 100 : 0;
              return (
                <button key={c} className="row" onClick={() => navigate(c as RouteId)} style={{ background: 'none', border: 0, padding: 0, textAlign: 'left', color: 'inherit' }} aria-label={`${CATEGORY_LABELS[c]}: ${v.applied} of ${v.total} applied`}>
                  <span style={{ width: 130 }} className="small">
                    {CATEGORY_LABELS[c]}
                  </span>
                  <span className="meter" style={{ flex: 1 }}>
                    <span style={{ width: `${pct}%` }} />
                  </span>
                  <span className="small muted num" style={{ width: 52, textAlign: 'right' }}>
                    {v.applied}/{v.total}
                  </span>
                </button>
              );
            })}
          </div>
        </section>

        <div className="grid" style={{ alignContent: 'start' }}>
          <section className="card" aria-labelledby="sys-head">
            <div className="card-head">
              <Info size={14} aria-hidden="true" color="var(--accent)" />
              <h2 id="sys-head">System</h2>
              <div className="right">
                <button className="btn ghost sm" onClick={() => navigate('diagnostics')}>
                  Details
                </button>
              </div>
            </div>
            {hw ? (
              <dl className="hw-list">
                <div className="hw-row"><dt>CPU</dt><dd className="truncate" title={hw.cpu.name}>{hw.cpu.name} · {hw.cpu.cores}C/{hw.cpu.threads}T</dd></div>
                {hw.gpus.map((g) => (
                  <div className="hw-row" key={g.name}><dt>GPU</dt><dd className="truncate" title={g.name}>{g.name} · driver {g.vendorDriverVersion ?? g.driverVersion}</dd></div>
                ))}
                <div className="hw-row"><dt>Memory</dt><dd className="truncate">{fmt(hw.memory.totalGB, 'GB')} · {hw.memory.channelsGuess}{hw.memory.modules[0]?.configuredSpeedMTs ? ` · ${hw.memory.modules[0].configuredSpeedMTs} MT/s` : ''}</dd></div>
                <div className="hw-row"><dt>Board</dt><dd className="truncate">{hw.motherboard.manufacturer} {hw.motherboard.product}</dd></div>
                <div className="hw-row"><dt>System disk</dt><dd className="truncate">{hw.disks.find((d) => d.isSystem)?.model ?? '—'} ({hw.disks.find((d) => d.isSystem)?.busType} {hw.disks.find((d) => d.isSystem)?.mediaType})</dd></div>
                <div className="hw-row"><dt>Windows</dt><dd className="truncate">{hw.os.caption.replace('Microsoft ', '')} {hw.os.displayVersion} · build {hw.os.build}{hw.os.ubr ? `.${hw.os.ubr}` : ''}</dd></div>
              </dl>
            ) : (
              <div className="card-body"><div className="skeleton" style={{ height: 150 }} /></div>
            )}
          </section>

          <section className="card" aria-labelledby="recs-head">
            <div className="card-head">
              <Lightbulb size={14} aria-hidden="true" color="var(--warn)" />
              <h2 id="recs-head">Recommendations</h2>
            </div>
            {recs.data?.length ? (
              recs.data.map((r) => (
                <div className="rec" key={r.id}>
                  {r.severity === 'warning' ? <CircleAlert size={15} color="var(--warn)" aria-hidden="true" style={{ flex: 'none', marginTop: 2 }} /> : r.severity === 'suggestion' ? <ArrowUp size={15} color="var(--accent)" aria-hidden="true" style={{ flex: 'none', marginTop: 2 }} /> : <ArrowDown size={15} color="var(--faint)" aria-hidden="true" style={{ flex: 'none', marginTop: 2, transform: 'rotate(-90deg)' }} />}
                  <div>
                    <h4>{r.title}</h4>
                    <p>{r.detail}</p>
                  </div>
                </div>
              ))
            ) : (
              <div className="card-body small muted">{recs.loading ? 'Analyzing hardware…' : 'No hardware-specific recommendations.'}</div>
            )}
          </section>
        </div>
      </div>
    </>
  );
}
