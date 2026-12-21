import { useState } from 'react';
import { CircleCheck, CircleSlash, Cpu, History, Info, RefreshCw } from 'lucide-react';
import type { GpuDetails, NvidiaSettingInfo } from '../../backend/api';
import { api } from '../bridge';
import { useAsync, useMonitor } from '../hooks';
import { useStore } from '../store';
import { confirmDialog } from '../components/confirm';
import { LineChart, Metric } from '../components/charts';
import { PageHead, fmt, nf } from '../components/ui';
import CategoryPage from './CategoryPage';

export default function GpuPage() {
  const hw = useStore((s) => s.hardware);
  const details = useAsync(() => api().getGpuDetails(), []);
  const samples = useMonitor(60);
  const last = samples.at(-1);
  const gpu = hw?.gpus[0];
  const d = details.data;
  const nv = d?.nvml.gpus[0];
  const isNvidia = gpu?.vendor === 'nvidia';
  const nvml = last?.gpu.source === 'nvml';
  const noDriverMetric = isNvidia ? 'NVML did not report this value.' : 'Windows does not expose this for this GPU without the vendor SDK.';

  return (
    <>
      <PageHead
        title={gpu?.name ?? 'GPU'}
        description={
          gpu
            ? `${vendorName(gpu.vendor)} · driver ${gpu.vendorDriverVersion ?? gpu.driverVersion}${gpu.vramMB ? ` · ${nf.format(gpu.vramMB / 1024)} GB VRAM` : ''}${gpu.resolution ? ` · ${gpu.resolution} @ ${gpu.refreshRate} Hz` : ''}`
            : 'Detecting display adapters…'
        }
        actions={
          <button className="btn sm" onClick={details.reload} disabled={details.loading}>
            <RefreshCw size={13} className={details.loading ? 'spin' : undefined} aria-hidden="true" /> Refresh
          </button>
        }
      />

      <div className="card" id="gpu-telemetry" style={{ marginBottom: 16 }}>
        <div className="card-head">
          <h2>Live telemetry</h2>
          <span className="sub">{nvml ? 'NVIDIA NVML' : last?.gpu.source === 'pdh' ? 'Windows GPU performance counters' : last ? 'Simulated sensor data' : 'Waiting for samples…'}</span>
          <span className="legend right">
            <span>
              <i style={{ background: 'var(--accent)' }} />
              Utilization
            </span>
            {nvml ? (
              <span>
                <i style={{ background: 'var(--warn)' }} />
                Temperature
              </span>
            ) : null}
          </span>
        </div>
        <div className="card-body grid" style={{ gap: 14 }}>
          <LineChart
            ariaLabel="GPU utilization and temperature, last 60 seconds"
            max={100}
            series={[
              { label: 'Utilization %', values: samples.map((s) => s.gpu.usage), color: 'var(--accent)' },
              ...(nvml ? [{ label: 'Temperature °C', values: samples.map((s) => s.gpu.tempC), color: 'var(--warn)' }] : []),
            ]}
          />
          <div className="metrics">
            <Metric label="Utilization" value={fmt(last?.gpu.usage)} unit="%" />
            <Metric label="Temperature" value={fmt(last?.gpu.tempC)} unit=" °C" unsupported={last && last.gpu.tempC == null ? noDriverMetric : undefined} />
            <Metric label="Core clock" value={fmt(last?.gpu.clockMHz)} unit=" MHz" unsupported={last && last.gpu.clockMHz == null ? noDriverMetric : undefined} sub={nv?.maxCoreClockMhz ? `max ${nf.format(nv.maxCoreClockMhz)} MHz` : undefined} />
            <Metric label="Memory clock" value={fmt(last?.gpu.memClockMHz)} unit=" MHz" unsupported={last && last.gpu.memClockMHz == null ? noDriverMetric : undefined} />
            <Metric
              label="VRAM"
              value={last?.gpu.vramUsedMB != null ? nf.format(last.gpu.vramUsedMB / 1024) : '—'}
              unit={last?.gpu.vramTotalMB ? ` / ${nf.format(last.gpu.vramTotalMB / 1024)} GB` : ' GB'}
            />
            <Metric label="Power" value={fmt(last?.gpu.powerW, '', 1)} unit=" W" unsupported={last && last.gpu.powerW == null ? noDriverMetric : undefined} sub={nv?.powerLimitW ? `limit ${nv.powerLimitW} W` : undefined} />
            <Metric label="Fan" value={fmt(last?.gpu.fanPercent)} unit="%" unsupported={last && last.gpu.fanPercent == null ? noDriverMetric : undefined} sub={last?.gpu.fanPercent === 0 ? 'Fans stopped (zero-RPM idle)' : undefined} />
            <Metric label="Performance state" value={last?.gpu.pstate != null ? `P${last.gpu.pstate}` : '—'} unsupported={last && last.gpu.pstate == null ? noDriverMetric : undefined} />
          </div>
        </div>
      </div>

      <div className="grid c3" style={{ marginBottom: 16 }}>
        <Diagnostic id="gpu-driver" title="Driver" ok={!!gpu} >
          <dl className="kv compact">
            <dt>Version</dt>
            <dd className="num">{gpu ? (gpu.vendorDriverVersion ?? gpu.driverVersion) : '—'}</dd>
            {d?.nvapi.driver ? (
              <>
                <dt>Branch</dt>
                <dd className="mono">{d.nvapi.driver.branch}</dd>
              </>
            ) : null}
            <dt>NVAPI</dt>
            <dd>{d ? (d.nvapi.available ? 'Available' : (d.nvapi.reason ?? 'Unavailable')) : '…'}</dd>
            <dt>NVML</dt>
            <dd>{d ? (d.nvml.available ? 'Available' : 'Unavailable') : '…'}</dd>
            {nv?.pcieGen ? (
              <>
                <dt>PCIe link</dt>
                <dd className="num">
                  Gen {nv.pcieGen} ×{nv.pcieWidth} <span className="faint">(max Gen {nv.pcieMaxGen} ×{nv.pcieMaxWidth})</span>
                </dd>
              </>
            ) : null}
          </dl>
          {nv?.pcieGen && nv.pcieMaxGen && nv.pcieGen < nv.pcieMaxGen ? <p className="small faint">The link drops to a lower generation at idle to save power; check it under load.</p> : null}
        </Diagnostic>
        <Diagnostic id="gpu-hags" title="Hardware-accelerated GPU scheduling" ok={d?.hags.enabled ?? null}>
          <div className="big-state">{d?.hags.label ?? '…'}</div>
          <p className="small muted">
            Lets the GPU manage its own memory scheduling queue (Windows 10 2004+, recent drivers). Change it with the HAGS tweaks below; a restart is required.
          </p>
        </Diagnostic>
        <Diagnostic id="gpu-rebar" title="Resizable BAR" ok={d?.resizableBar ? d.resizableBar.enabled : null}>
          <div className="big-state">{d?.resizableBar ? (d.resizableBar.enabled ? 'Enabled' : 'Disabled') : 'Unknown'}</div>
          <p className="small muted">
            {d?.resizableBar
              ? `BAR1 aperture ${nf.format(d.resizableBar.bar1MB)} MB (${d.resizableBar.source}). ${d.resizableBar.enabled ? 'The CPU can address the whole frame buffer.' : '256 MB means the classic window; enabling needs Above 4G Decoding + Re-Size BAR in BIOS (firmware setting — not changed by SUPRABBYS).'}`
              : 'Detection needs the NVIDIA driver (NVML BAR1 size). AMD/Intel status is shown in their driver software.'}
          </p>
        </Diagnostic>
      </div>

      {isNvidia ? <NvidiaSettings details={d} loading={details.loading} error={details.error} reload={details.reload} /> : gpu ? <VendorNote vendor={gpu.vendor} /> : null}

      <h2 className="section-title">GPU tweaks</h2>
      <CategoryPage area="gpu" />
    </>
  );
}

function vendorName(v: string) {
  return v === 'nvidia' ? 'NVIDIA' : v === 'amd' ? 'AMD' : v === 'intel' ? 'Intel' : 'Other';
}

function Diagnostic({ id, title, ok, children }: { id: string; title: string; ok: boolean | null; children: React.ReactNode }) {
  return (
    <section className="card diag" id={id}>
      <div className="card-head">
        {ok === true ? <CircleCheck size={14} color="var(--ok)" aria-hidden="true" /> : ok === false ? <CircleSlash size={14} color="var(--muted)" aria-hidden="true" /> : <Info size={14} color="var(--faint)" aria-hidden="true" />}
        <h2>{title}</h2>
      </div>
      <div className="card-body">{children}</div>
    </section>
  );
}

function VendorNote({ vendor }: { vendor: string }) {
  return (
    <div className="card" style={{ marginBottom: 16 }}>
      <div className="card-head">
        <Cpu size={14} aria-hidden="true" />
        <h2>{vendorName(vendor)} driver settings</h2>
      </div>
      <div className="card-body small muted">
        {vendor === 'amd'
          ? 'Radeon driver settings (Anti-Lag, Chill, Enhanced Sync, texture quality) are only exposed through AMD’s ADLX SDK, which SUPRABBYS does not ship. Change them in AMD Software: Adrenalin Edition. Detection, live utilization/VRAM monitoring and the AMD tweaks below are supported.'
          : vendor === 'intel'
            ? 'Intel Arc / Iris driver settings are only exposed through Intel’s IGCL SDK, which SUPRABBYS does not ship. Change them in Intel Graphics Software. Detection, live utilization/VRAM monitoring and the generic GPU tweaks below are supported.'
            : 'No vendor driver interface is available for this adapter. Detection and Windows-level GPU tweaks are supported.'}
      </div>
    </div>
  );
}

function NvidiaSettings({ details, loading, error, reload }: { details: GpuDetails | null; loading: boolean; error: string | null; reload(): void }) {
  const status = useStore((s) => s.status);
  const navigate = useStore((s) => s.navigate);
  const toast = useStore((s) => s.toast);
  const [app, setApp] = useState('');
  const [busy, setBusy] = useState<number | null>(null);
  const live = status?.mode === 'live';
  const settings = details?.nvidiaSettings ?? [];

  const change = async (s: NvidiaSettingInfo, value: number) => {
    const scope = app.trim() ? `the "${app.trim()}" profile` : 'the global profile';
    const label = s.values.find((v) => v.value === value)?.label ?? `${value}`;
    if (live) {
      const ok = await confirmDialog({
        title: `Set ${s.name} to ${label}?`,
        confirmLabel: 'Apply',
        body: (
          <>
            <p>
              Writes this value to {scope} of the NVIDIA driver through NVAPI. The previous value is snapshotted first and can be restored from History.
            </p>
            <p className="small muted">{s.help}</p>
            {status?.mode === 'live' && !status.elevated ? <div className="banner info" style={{ margin: 0 }}>Windows asks for administrator permission, because the NVIDIA driver requires it.</div> : null}
          </>
        ),
      });
      if (!ok) return;
    }
    setBusy(s.id);
    try {
      const r = await api().setNvidiaSetting(s.id, value, app.trim() || null);
      toast({
        kind: r.ok ? (r.simulated ? 'sim' : 'ok') : 'error',
        title: r.ok ? (r.simulated ? `Simulated: ${s.name} → ${label}` : `${s.name} set to ${label}`) : `Could not change ${s.name}`,
        body: r.ok ? (r.verified ? 'Read back and verified. Undo it from History.' : undefined) : r.error,
      });
      if (!app.trim()) reload();
    } catch (e) {
      toast({ kind: 'error', title: `Could not change ${s.name}`, body: (e as Error).message });
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="card" style={{ marginBottom: 16 }} id="nv-settings">
      <div className="card-head">
        <h2>NVIDIA driver settings</h2>
        <span className="sub">NVAPI driver profiles · values documented in NvApiDriverSettings.h</span>
        <div className="right">
          <label className="row small muted" htmlFor="nv-app">
            Scope
          </label>
          <input id="nv-app" className="input sm" name="nv-app" placeholder="Global — or game.exe" value={app} onChange={(e) => setApp(e.target.value)} spellCheck={false} autoComplete="off" style={{ width: 180 }} />
          <button className="btn ghost sm" onClick={() => navigate('tools', 'history')}>
            <History size={13} aria-hidden="true" /> History
          </button>
        </div>
      </div>
      {error ? <div className="card-body small" style={{ color: 'var(--danger)' }}>{error}</div> : null}
      {details && !details.nvapi.available ? (
        <div className="card-body small muted">NVIDIA driver settings are unavailable: {details.nvapi.reason ?? 'NVAPI could not be loaded.'}</div>
      ) : null}
      {loading && !settings.length ? <div className="card-body"><div className="skeleton" style={{ height: 160 }} /></div> : null}
      <div className="list">
        {settings.map((s) => (
          <div className="list-row setting-row" key={s.id} id={`nv-${s.key}`}>
            <div style={{ minWidth: 0, flex: 1 }}>
              <div className="row">
                <strong>{s.name}</strong>
                {s.userValue != null ? <span className="badge accent">Set</span> : <span className="badge outline">Driver default</span>}
              </div>
              <div className="small muted">{s.help}</div>
              {app.trim() ? <div className="small faint">Current value shown is the global profile; the change applies to {app.trim()} only.</div> : null}
            </div>
            {s.range ? (
              <FrameCap s={s} disabled={busy === s.id} onSet={(v) => change(s, v)} />
            ) : (
              <select className="select" aria-label={s.name} value={s.effective ?? s.default} disabled={busy === s.id || !!s.error} onChange={(e) => void change(s, Number(e.target.value))}>
                {s.values.some((v) => v.value === (s.effective ?? s.default)) ? null : <option value={s.effective}>{s.effectiveLabel}</option>}
                {s.values.map((v) => (
                  <option key={v.value} value={v.value}>
                    {v.label}
                    {v.value === s.default ? ' (default)' : ''}
                  </option>
                ))}
              </select>
            )}
          </div>
        ))}
      </div>
      <div className="card-foot small faint">
        Overclocking, voltage, power-limit and fan-curve changes are intentionally not offered. “Ultra” low latency mode uses an undocumented setting and is not exposed.
      </div>
    </div>
  );
}

function FrameCap({ s, disabled, onSet }: { s: NvidiaSettingInfo; disabled: boolean; onSet(v: number): void }) {
  const [v, setV] = useState(String(s.effective ?? 0));
  const n = Number(v);
  const valid = Number.isInteger(n) && s.range != null && n >= s.range[0] && n <= s.range[1];
  return (
    <div className="row">
      <input className="input sm num" style={{ width: 80 }} inputMode="numeric" aria-label={`${s.name} (FPS, 0 = off)`} value={v} onChange={(e) => setV(e.target.value)} />
      <span className="small muted">FPS</span>
      <button className="btn sm" disabled={disabled || !valid || n === s.effective} onClick={() => onSet(n)}>
        Set
      </button>
    </div>
  );
}
