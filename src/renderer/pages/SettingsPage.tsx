import { FlaskConical, ShieldCheck, Zap } from 'lucide-react';
import type { Settings } from '../../backend/api';
import { api } from '../bridge';
import { useStore } from '../store';
import { confirmDialog } from '../components/confirm';
import { PageHead, Switch } from '../components/ui';

function Row({ title, desc, children }: { title: string; desc: string; children: React.ReactNode }) {
  return (
    <div className="row" style={{ padding: '14px 16px', borderBottom: '1px solid var(--border)', gap: 16 }}>
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ fontWeight: 550 }}>{title}</div>
        <div className="small muted">{desc}</div>
      </div>
      {children}
    </div>
  );
}

export default function SettingsPage() {
  const settings = useStore((s) => s.settings);
  const status = useStore((s) => s.status);
  const update = useStore((s) => s.updateSettings);
  const refreshStates = useStore((s) => s.refreshStates);
  const toast = useStore((s) => s.toast);
  if (!settings || !status) return null;
  const set = (patch: Partial<Settings>) => void update(patch);

  const switchMode = async (mode: Settings['mode']) => {
    if (mode === 'live') {
      const ok = await confirmDialog({
        title: 'Enable live mode?',
        tone: 'danger',
        confirmLabel: 'Enable Live Mode',
        body: (
          <>
            <p>In live mode SUPRABBYS writes real changes to Windows: registry, services, boot configuration, power plans and installed apps.</p>
            <ul className="small">
              <li>Every change is snapshotted first and can be reverted from History.</li>
              <li>App removals (Debloat) are irreversible and always ask separately.</li>
              <li>A System Restore point is requested before multi-tweak batches (when enabled below).</li>
              {!status.isAdmin ? <li style={{ color: 'var(--danger)' }}>SUPRABBYS is not running as administrator — machine-wide changes will fail until you restart it elevated.</li> : null}
            </ul>
          </>
        ),
      });
      if (!ok) return;
    }
    try {
      await api().setMode(mode);
      await update({});
      toast({ kind: mode === 'live' ? 'ok' : 'sim', title: mode === 'live' ? 'Live mode enabled' : 'Simulation mode enabled' });
      void refreshStates();
    } catch (e) {
      toast({ kind: 'error', title: 'Could not switch mode', body: (e as Error).message });
    }
  };

  return (
    <>
      <PageHead title="Settings" description="Execution mode, safety behavior, benchmarking tools and appearance." />
      <h2 className="section-title">Execution mode</h2>
      <div className="grid c2">
        <button className={`card profile-card${settings.mode === 'simulation' ? ' active' : ''}`} style={{ textAlign: 'left', color: 'inherit' }} aria-pressed={settings.mode === 'simulation'} onClick={() => void switchMode('simulation')}>
          <h3>
            <span className="icon-box" style={{ background: 'var(--sim-soft)', color: 'var(--sim)' }}>
              <FlaskConical size={15} aria-hidden="true" />
            </span>
            Simulation
          </h3>
          <p>Reads your real configuration; every change stays in memory. Nothing is written to Windows. Safe for exploring.</p>
        </button>
        <button className={`card profile-card${settings.mode === 'live' ? ' active' : ''}`} style={{ textAlign: 'left', color: 'inherit', opacity: status.preview ? 0.5 : 1 }} aria-pressed={settings.mode === 'live'} disabled={status.preview} onClick={() => void switchMode('live')}>
          <h3>
            <span className="icon-box" style={{ background: 'var(--ok-soft)', color: 'var(--ok)' }}>
              <Zap size={15} aria-hidden="true" />
            </span>
            Live
          </h3>
          <p>{status.preview ? 'Unavailable in the browser preview.' : 'Writes real changes to Windows with snapshots, verification and rollback.'}</p>
        </button>
      </div>

      <h2 className="section-title">Safety</h2>
      <div className="card">
        <Row title="Create a System Restore point before batches" desc="Requested before applying more than one tweak in live mode. Windows allows one restore point per 24 hours by default.">
          <Switch checked={settings.createRestorePoint} label="Create restore point before batches" onChange={(v) => set({ createRestorePoint: v })} />
        </Row>
        <Row title="Confirm high-risk changes" desc="Always show a review dialog for high-risk and irreversible tweaks (cannot be disabled for irreversible ones).">
          <Switch checked={settings.confirmHighRisk} label="Confirm high-risk changes" onChange={(v) => set({ confirmHighRisk: v })} />
        </Row>
        <Row title="Administrator" desc={status.isAdmin ? 'Running elevated — machine-wide tweaks can be applied.' : 'Not elevated. Restart SUPRABBYS with “Run as administrator” to change HKLM, services, BCD and power settings.'}>
          <span className={`badge ${status.isAdmin ? 'ok' : 'danger'}`}>
            <ShieldCheck size={11} aria-hidden="true" /> {status.isAdmin ? 'Elevated' : 'Standard user'}
          </span>
        </Row>
      </div>

      <h2 className="section-title">Benchmarking</h2>
      <div className="card">
        <Row title="PresentMon executable" desc="Path to PresentMon (Intel's open-source frame-time capture tool). SUPRABBYS does not download it — get it from github.com/GameTechDev/PresentMon.">
          <input className="input mono" name="presentmon-path" autoComplete="off" spellCheck={false} placeholder="C:\Tools\PresentMon.exe…" aria-label="PresentMon path" defaultValue={settings.presentMonPath} onBlur={(e) => set({ presentMonPath: e.target.value.trim() })} style={{ width: 380 }} />
        </Row>
      </div>

      <h2 className="section-title">Appearance</h2>
      <div className="card">
        <Row title="Accent color" desc="Electric blue or purple.">
          <div className="row">
            {(['blue', 'purple'] as const).map((a) => (
              <button key={a} className="chip" aria-pressed={settings.accent === a} onClick={() => set({ accent: a })}>
                {a === 'blue' ? 'Blue' : 'Purple'}
              </button>
            ))}
          </div>
        </Row>
        <Row title="Reduce motion" desc="Disable interface animations (the system “reduce motion” preference is always respected).">
          <Switch checked={settings.reduceMotion} label="Reduce motion" onChange={(v) => set({ reduceMotion: v })} />
        </Row>
        <Row title="Live monitor on Dashboard" desc="Samples performance counters once per second while the Dashboard is open.">
          <Switch checked={settings.monitorOnDashboard} label="Live monitor on dashboard" onChange={(v) => set({ monitorOnDashboard: v })} />
        </Row>
      </div>
    </>
  );
}
