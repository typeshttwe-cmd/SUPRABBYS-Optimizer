import { useMemo, useState } from 'react';
import { CheckCircle2, CircleAlert, Download, RefreshCw, TriangleAlert } from 'lucide-react';
import { api } from '../bridge';
import { useStore } from '../store';
import { statusSummary } from '../selectors';
import { fmt, PageHead } from '../components/ui';

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="card">
      <div className="card-head">
        <h2>{title}</h2>
      </div>
      <dl className="hw-list">{children}</dl>
    </section>
  );
}
const Row = ({ k, v }: { k: string; v: React.ReactNode }) => (
  <div className="hw-row">
    <dt>{k}</dt>
    <dd className="truncate" title={typeof v === 'string' ? v : undefined}>
      {v ?? '—'}
    </dd>
  </div>
);

export default function DiagnosticsPage() {
  const hw = useStore((s) => s.hardware);
  const status = useStore((s) => s.status);
  const states = useStore((s) => s.states);
  const toast = useStore((s) => s.toast);
  const [refreshing, setRefreshing] = useState(false);
  const summary = useMemo(() => statusSummary(states), [states]);
  const partial = useMemo(() => Object.values(states).filter((s) => s.status === 'Partial'), [states]);

  const refresh = async () => {
    setRefreshing(true);
    try {
      const h = await api().getHardware(true);
      useStore.setState({ hardware: h });
    } finally {
      setRefreshing(false);
    }
  };

  const checks: Array<{ ok: boolean | 'warn'; label: string; detail: string }> = hw
    ? [
        { ok: status?.isAdmin ?? false, label: 'Administrator rights', detail: status?.isAdmin ? 'Elevated' : 'Machine-wide tweaks need elevation' },
        { ok: hw.os.build >= 22000 ? true : 'warn', label: 'Windows version', detail: `Build ${hw.os.build}${hw.os.build >= 22000 ? ' (Windows 11)' : ' (Windows 10 — some tweaks unavailable)'}` },
        { ok: hw.memory.modules.length >= 2 ? true : 'warn', label: 'Memory channels', detail: hw.memory.channelsGuess },
        { ok: hw.disks.find((d) => d.isSystem)?.mediaType === 'HDD' ? 'warn' : true, label: 'System drive', detail: `${hw.disks.find((d) => d.isSystem)?.mediaType ?? 'Unknown'} on ${hw.disks.find((d) => d.isSystem)?.busType ?? '?'}` },
        { ok: !hw.system.virtualMachine || 'warn', label: 'Bare metal', detail: hw.system.virtualMachine ? 'Hypervisor present (VBS, Hyper-V or a VM)' : 'No hypervisor detected' },
        { ok: partial.length ? 'warn' : true, label: 'Tweak consistency', detail: partial.length ? `${partial.length} tweak(s) partially applied (another tool or Windows Update changed some values)` : 'No partially applied tweaks' },
      ]
    : [];

  return (
    <>
      <PageHead
        title="Diagnostics"
        description="Detected hardware, environment checks and a full exportable report for troubleshooting."
        actions={
          <>
            <button className="btn" onClick={() => void refresh()} disabled={refreshing}>
              <RefreshCw size={13} className={refreshing ? 'spin' : undefined} aria-hidden="true" /> Re-detect Hardware
            </button>
            <button className="btn primary" onClick={async () => (await api().exportDiagnostics()) && toast({ kind: 'ok', title: 'Diagnostics report exported' })}>
              <Download size={13} aria-hidden="true" /> Export Report
            </button>
          </>
        }
      />
      {!hw ? (
        <div className="skeleton" style={{ height: 300 }} />
      ) : (
        <>
          <section className="card" style={{ marginBottom: 12 }}>
            <div className="card-head">
              <h2>Health checks</h2>
              <span className="sub num">
                {summary.applied} applied · {summary.partial} partial · {summary.unsupported} unsupported
              </span>
            </div>
            <div className="card-body grid c3">
              {checks.map((c) => (
                <div key={c.label} className="row" style={{ alignItems: 'flex-start' }}>
                  {c.ok === true ? <CheckCircle2 size={15} color="var(--ok)" aria-hidden="true" /> : c.ok === 'warn' ? <TriangleAlert size={15} color="var(--warn)" aria-hidden="true" /> : <CircleAlert size={15} color="var(--danger)" aria-hidden="true" />}
                  <div>
                    <div>{c.label}</div>
                    <div className="small muted">{c.detail}</div>
                  </div>
                </div>
              ))}
            </div>
          </section>
          <div className="grid c2">
            <Section title="Processor">
              <Row k="Model" v={hw.cpu.name} />
              <Row k="Cores / threads" v={`${hw.cpu.cores} / ${hw.cpu.threads}`} />
              <Row k="Base clock" v={fmt(hw.cpu.baseClockMHz, 'MHz')} />
              <Row k="L3 cache" v={hw.cpu.l3KB ? fmt(hw.cpu.l3KB / 1024, 'MB') : '—'} />
              <Row k="Hybrid design" v={hw.cpu.hybrid === null ? 'Unknown' : hw.cpu.hybrid ? 'Yes (P/E cores)' : 'No'} />
            </Section>
            <Section title="Graphics">
              {hw.gpus.map((g) => (
                <div key={g.name}>
                  <Row k="Adapter" v={g.name} />
                  <Row k="Driver" v={`${g.vendorDriverVersion ? `${g.vendorDriverVersion} · ` : ''}${g.driverVersion}`} />
                  <Row k="VRAM" v={g.vramMB ? fmt(g.vramMB / 1024, 'GB', 1) : '—'} />
                  <Row k="Display" v={g.resolution ? `${g.resolution}${g.refreshRate ? ` @ ${g.refreshRate} Hz` : ''}` : '—'} />
                </div>
              ))}
            </Section>
            <Section title="Memory">
              <Row k="Installed" v={`${fmt(hw.memory.totalGB, 'GB')} · ${hw.memory.channelsGuess}`} />
              {hw.memory.modules.map((m, i) => (
                <Row key={i} k={m.slot || `Module ${i + 1}`} v={`${m.capacityGB} GB ${m.manufacturer} ${m.partNumber} · ${m.configuredSpeedMTs ?? '?'} / ${m.speedMTs ?? '?'} MT/s`} />
              ))}
            </Section>
            <Section title="Platform">
              <Row k="Motherboard" v={`${hw.motherboard.manufacturer} ${hw.motherboard.product}`} />
              <Row k="BIOS" v={`${hw.motherboard.biosVersion} (${hw.motherboard.biosDate})`} />
              <Row k="System" v={`${hw.system.manufacturer} ${hw.system.model}`} />
              <Row k="Form factor" v={hw.system.hasBattery ? 'Laptop (battery present)' : 'Desktop'} />
              <Row k="Windows" v={`${hw.os.caption} ${hw.os.displayVersion} · ${hw.os.version}.${hw.os.ubr ?? 0} · ${hw.os.architecture}`} />
            </Section>
            <Section title="Storage">
              {hw.disks.map((d, i) => (
                <Row key={i} k={d.isSystem ? 'System disk' : `Disk ${i}`} v={`${d.model} · ${d.mediaType} · ${d.busType} · ${fmt(d.sizeGB, 'GB')}`} />
              ))}
            </Section>
            <Section title="Network">
              {hw.network.map((n) => (
                <Row key={n.name} k={n.name} v={`${n.description} · ${n.status}${n.status === 'Up' ? ` · ${n.linkSpeed}` : ''}${n.wireless ? ' · Wi-Fi' : ''}`} />
              ))}
            </Section>
          </div>
          <p className="small faint" style={{ marginTop: 10 }}>Detected {new Date(hw.detectedAt).toLocaleString()}.</p>
        </>
      )}
    </>
  );
}
