import { useMemo } from 'react';
import type { Category } from '../../engine/types';
import { useStore } from '../store';
import { useMonitor } from '../hooks';
import { byCategoryCount } from '../selectors';
import { LineChart, Metric } from '../components/charts';
import { PageHead, fmt, nf } from '../components/ui';
import CategoryPage from './CategoryPage';

const TABS: { id: Category; label: string }[] = [
  { id: 'cpu', label: 'CPU Tweaks' },
  { id: 'ram', label: 'Memory Tweaks' },
];

export default function CpuRamPage() {
  const hw = useStore((s) => s.hardware);
  const sub = useStore((s) => s.sub);
  const navigate = useStore((s) => s.navigate);
  const states = useStore((s) => s.states);
  const counts = useMemo(() => byCategoryCount(states), [states]);
  const samples = useMonitor(60);
  const last = samples.at(-1);
  const tab = TABS.find((t) => t.id === sub) ?? TABS[0]!;
  const mods = hw?.memory.modules ?? [];

  return (
    <>
      <PageHead title="CPU & RAM" description="Processor and memory details, live load, and scheduler, power and memory-manager tweaks." />
      <div className="grid c2" style={{ marginBottom: 16 }}>
        <div className="card">
          <div className="card-head">
            <h2 className="truncate">{hw?.cpu.name || 'Processor'}</h2>
            <span className="sub right num">{fmt(last?.cpu.usage, '%')}</span>
          </div>
          <div className="card-body grid" style={{ gap: 14 }}>
            <LineChart ariaLabel="CPU utilization, last 60 seconds" max={100} unit="%" series={[{ label: 'CPU', values: samples.map((s) => s.cpu.usage), color: 'var(--accent)' }]} />
            <div className="metrics c3">
              <Metric label="Cores / threads" value={hw ? `${hw.cpu.cores} / ${hw.cpu.threads}` : '—'} />
              <Metric label="Base clock" value={hw?.cpu.baseClockMHz ? nf.format(hw.cpu.baseClockMHz) : '—'} unit=" MHz" />
              <Metric label="Effective clock" value={last?.cpu.clockMHz != null ? nf.format(last.cpu.clockMHz) : '—'} unit=" MHz" />
              <Metric label="L3 cache" value={hw?.cpu.l3KB ? nf.format(hw.cpu.l3KB / 1024) : '—'} unit=" MB" />
              <Metric label="Temperature" value="" unsupported="Needs a kernel driver; SUPRABBYS does not install one." />
              <Metric label="Hybrid (P/E cores)" value={hw ? (hw.cpu.hybrid ? 'Yes' : hw.cpu.hybrid === false ? 'No' : 'Unknown') : '—'} />
            </div>
          </div>
        </div>
        <div className="card">
          <div className="card-head">
            <h2>Memory</h2>
            <span className="sub right num">
              {last?.ram ? `${nf.format(last.ram.usedMB / 1024)} / ${nf.format(last.ram.totalMB / 1024)} GB` : hw ? `${hw.memory.totalGB} GB` : ''}
            </span>
          </div>
          <div className="card-body grid" style={{ gap: 14 }}>
            <LineChart ariaLabel="Memory in use, last 60 seconds" max={100} unit="%" series={[{ label: 'RAM', values: samples.map((s) => s.ram?.usage ?? null), color: 'var(--sim)' }]} />
            <div className="metrics">
              <Metric label="Installed" value={hw ? hw.memory.totalGB : '—'} unit=" GB" />
              <Metric label="Modules" value={mods.length || '—'} sub={hw?.memory.channelsGuess} />
              <Metric label="Rated speed" value={mods[0]?.speedMTs ?? '—'} unit={mods[0]?.speedMTs ? ' MT/s' : ''} sub="SMBIOS maximum" />
              <Metric label="Configured speed" value={mods[0]?.configuredSpeedMTs ?? '—'} unit={mods[0]?.configuredSpeedMTs ? ' MT/s' : ''} />
            </div>
            {mods.length ? (
              <div className="small faint truncate">
                {mods.map((m) => `${m.slot}: ${m.capacityGB} GB ${m.manufacturer} ${m.partNumber}`.trim()).join(' · ')}
              </div>
            ) : null}
          </div>
        </div>
      </div>
      <div className="segmented" role="tablist" aria-label="CPU and memory tweaks">
        {TABS.map((t) => (
          <button key={t.id} role="tab" aria-selected={t.id === tab.id} className="seg" onClick={() => navigate('cpuram', t.id)}>
            {t.label}
            {counts[t.id] ? (
              <span className="seg-count num">
                {counts[t.id]!.applied}/{counts[t.id]!.total}
              </span>
            ) : null}
          </button>
        ))}
      </div>
      <CategoryPage key={tab.id} category={tab.id} />
    </>
  );
}
