import { FlaskConical, ShieldCheck, Zap } from 'lucide-react';
import type { Settings } from '../../backend/api';
import { api } from '../bridge';
import { useTransparency } from '../appearance';
import { restoreDefaults } from '../profile-actions';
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

function Choice<T extends string>({ label, value, options, onChange }: { label: string; value: T; options: Record<T, string>; onChange(v: T): void }) {
  return (
    <div className="segmented" role="radiogroup" aria-label={label} style={{ margin: 0 }}>
      {(Object.keys(options) as T[]).map((k) => (
        <button key={k} role="radio" aria-checked={value === k} aria-selected={value === k} className="seg" onClick={() => onChange(k)}>
          {options[k]}
        </button>
      ))}
    </div>
  );
}

export default function SettingsPage() {
  const settings = useStore((s) => s.settings);
  const status = useStore((s) => s.status);
  const update = useStore((s) => s.updateSettings);
  const refreshStates = useStore((s) => s.refreshStates);
  const toast = useStore((s) => s.toast);
  const navigate = useStore((s) => s.navigate);
  const transparency = useTransparency((s) => s.enabled);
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
              <li>The current value is saved before every change and can be restored from History.</li>
              <li>Removing apps cannot be undone and always asks separately.</li>
              <li>Windows is asked for a restore point before several changes at once, if that is enabled below.</li>
              {!status.elevated ? <li>Windows asks for administrator permission the first time a change needs it.</li> : null}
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

  const elevate = async () => {
    try {
      await api().elevate();
      await update({});
      void refreshStates();
    } catch (e) {
      toast({ kind: 'error', title: 'Permission was not granted', body: (e as Error).message });
    }
  };

  return (
    <>
      <PageHead title="Settings" description="Mode, safety and appearance." />
      <h2 className="section-title">Execution mode</h2>
      <div className="grid c2">
        <button className={`card profile-card${settings.mode === 'simulation' ? ' active' : ''}`} style={{ textAlign: 'left', color: 'inherit' }} aria-pressed={settings.mode === 'simulation'} onClick={() => void switchMode('simulation')}>
          <h3>
            <span className="icon-box" style={{ background: 'var(--sim-soft)', color: 'var(--sim)' }}>
              <FlaskConical size={15} aria-hidden="true" />
            </span>
            Simulation
          </h3>
          <p>Reads your real settings and only pretends to change them. Nothing is written to Windows.</p>
        </button>
        <button className={`card profile-card${settings.mode === 'live' ? ' active' : ''}`} style={{ textAlign: 'left', color: 'inherit', opacity: status.preview ? 0.5 : 1 }} aria-pressed={settings.mode === 'live'} disabled={status.preview} onClick={() => void switchMode('live')}>
          <h3>
            <span className="icon-box" style={{ background: 'var(--ok-soft)', color: 'var(--ok)' }}>
              <Zap size={15} aria-hidden="true" />
            </span>
            Live
          </h3>
          <p>{status.preview ? 'Unavailable in the browser preview.' : 'Changes Windows for real. Every change is saved, verified and reversible.'}</p>
        </button>
      </div>

      <h2 className="section-title">Safety</h2>
      <div className="card">
        <Row title="Create a System Restore point" desc="Requested before several changes are applied at once. Windows allows one per day by default.">
          <Switch checked={settings.createRestorePoint} label="Create restore point before batches" onChange={(v) => set({ createRestorePoint: v })} />
        </Row>
        <Row title="Confirm high-risk changes" desc="Shows a review before high-risk changes. Irreversible changes always ask.">
          <Switch checked={settings.confirmHighRisk} label="Confirm high-risk changes" onChange={(v) => set({ confirmHighRisk: v })} />
        </Row>
        <Row title="Administrator permission" desc={status.elevated ? 'Granted until you close SUPRABBYS.' : 'Changes that need it run in a separate helper, so the window itself keeps normal rights.'}>
          {status.elevated || status.preview ? (
            <span className={`badge ${status.elevated ? 'ok' : 'outline'}`}>
              <ShieldCheck size={11} aria-hidden="true" /> {status.elevated ? 'Granted' : 'Not needed in the preview'}
            </span>
          ) : (
            <button className="btn" onClick={() => void elevate()}>
              <ShieldCheck size={13} aria-hidden="true" /> Allow Now
            </button>
          )}
        </Row>
        <Row title="Restore defaults" desc="Undo every change SUPRABBYS has recorded and turn off per-game affinity.">
          <button className="btn danger" onClick={() => void restoreDefaults()}>
            Restore Defaults
          </button>
        </Row>
      </div>

      <h2 className="section-title">Appearance</h2>
      <div className="card">
        <Row title="Theme" desc="System follows Windows.">
          <Choice label="Theme" value={settings.theme} options={{ system: 'System', dark: 'Dark', light: 'Light' }} onChange={(theme) => set({ theme })} />
        </Row>
        <Row title="Window material" desc="Acrylic shows blurred windows behind SUPRABBYS, Mica only tints with your wallpaper and is the lightest. Solid is used automatically when Windows transparency is off.">
          <Choice label="Window material" value={settings.material} options={{ auto: 'Automatic', acrylic: 'Acrylic', mica: 'Mica', solid: 'Solid' }} onChange={(material) => set({ material })} />
        </Row>
        {!transparency ? (
          <Row title="Transparency is off in Windows" desc="That is why SUPRABBYS shows solid surfaces. Turn on “Transparency effects” in Windows Settings, or revert the matching optimization here, then restart SUPRABBYS.">
            <button className="btn" onClick={() => navigate('optimizer', 'visual')}>
              Open Visual Effects
            </button>
          </Row>
        ) : null}
        <Row title="Accent color" desc="Used for buttons, graphs and highlights.">
          <div className="row">
            {(['blue', 'purple'] as const).map((a) => (
              <button key={a} className="chip" aria-pressed={settings.accent === a} onClick={() => set({ accent: a })}>
                {a === 'blue' ? 'Blue' : 'Purple'}
              </button>
            ))}
          </div>
        </Row>
        <Row title="Reduce motion" desc="Turns off animations. The Windows setting is always respected.">
          <Switch checked={settings.reduceMotion} label="Reduce motion" onChange={(v) => set({ reduceMotion: v })} />
        </Row>
        <Row title="Live graphs on Overview" desc="Reads performance counters once per second while Overview is open. Paused when the window is hidden.">
          <Switch checked={settings.monitorOnDashboard} label="Live graphs on Overview" onChange={(v) => set({ monitorOnDashboard: v })} />
        </Row>
      </div>
    </>
  );
}
