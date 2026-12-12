import { useMemo, useState } from 'react';
import { CheckCircle2, CircleDashed, Crosshair, Gauge, MousePointer, Rocket, Scale, Shield, Zap, type LucideIcon } from 'lucide-react';
import type { Profile } from '../../backend/api';
import { api } from '../bridge';
import { useAsync } from '../hooks';
import { requestApply } from '../apply-flow';
import { useStore } from '../store';
import { CATEGORY_LABELS, TWEAK_MAP } from '../tweak-data';
import { ImpactBadge, PageHead, RiskBadge } from '../components/ui';

export const PROFILE_ICONS: Record<string, LucideIcon> = { scale: Scale, gauge: Gauge, 'mouse-pointer': MousePointer, crosshair: Crosshair, zap: Zap, shield: Shield };

export function ProfileIcon({ p }: { p: Profile }) {
  const Icon = PROFILE_ICONS[p.icon ?? ''] ?? Rocket;
  return (
    <span className="icon-box">
      <Icon size={15} aria-hidden="true" />
    </span>
  );
}

export default function QuickOptimize() {
  const profiles = useAsync(() => api().listProfiles());
  const states = useStore((s) => s.states);
  const hasBattery = useStore((s) => s.status?.profile.hasBattery);
  const live = useStore((s) => s.settings?.mode === 'live');
  const [selectedId, setSelectedId] = useState<string>('builtin.balanced');
  const profile = profiles.data?.find((p) => p.id === selectedId) ?? profiles.data?.[0];

  const plan = useMemo(() => {
    if (!profile) return null;
    const rows = profile.tweakIds.map((id) => ({ t: TWEAK_MAP.get(id)!, st: states[id]?.status })).filter((r) => r.t);
    return {
      rows,
      change: rows.filter((r) => r.st !== 'Applied' && r.st !== 'Unsupported'),
      done: rows.filter((r) => r.st === 'Applied'),
      unsupported: rows.filter((r) => r.st === 'Unsupported'),
      restart: rows.filter((r) => r.st !== 'Applied' && r.t.restart !== 'None').length,
    };
  }, [profile, states]);

  return (
    <>
      <PageHead title="Quick Optimize" description="Choose a profile and review exactly what will change on this PC. Already-applied and unsupported tweaks are skipped automatically." />
      <div className="grid c3">
        {(profiles.data ?? []).slice(0, 6).map((p) => (
          <button key={p.id} className={`card profile-card${p.id === profile?.id ? ' active' : ''}`} onClick={() => setSelectedId(p.id)} aria-pressed={p.id === profile?.id} style={{ textAlign: 'left', color: 'inherit' }}>
            <h3>
              <ProfileIcon p={p} />
              {p.name}
            </h3>
            <p>{p.description}</p>
            <span className="small faint num">{p.tweakIds.length} tweaks</span>
          </button>
        ))}
      </div>

      {profile && plan ? (
        <section className="card" style={{ marginTop: 16 }} aria-labelledby="plan-head">
          <div className="card-head">
            <h2 id="plan-head">{profile.name} — change plan</h2>
            <span className="sub num">
              {plan.change.length} to change · {plan.done.length} already applied · {plan.unsupported.length} unsupported{plan.restart ? ` · ${plan.restart} need restart` : ''}
            </span>
            <div className="right">
              <button className="btn primary" disabled={!plan.change.length} onClick={() => void requestApply(plan.change.map((r) => r.t.id))}>
                <Rocket size={13} aria-hidden="true" /> {live ? `Apply ${plan.change.length} Changes` : `Simulate ${plan.change.length} Changes`}
              </button>
            </div>
          </div>
          {hasBattery && profile.tweakIds.some((id) => TWEAK_MAP.get(id)?.tags.includes('Laptop caution')) ? (
            <div className="banner warn" style={{ margin: 14, marginBottom: 0 }}>
              This profile includes power-hungry tweaks marked “Laptop caution”. On battery they reduce runtime and raise temperatures.
            </div>
          ) : null}
          <div className="table-wrap" style={{ border: 0, borderRadius: 0 }}>
            <table className="data">
              <thead>
                <tr>
                  <th>Tweak</th>
                  <th>Category</th>
                  <th>Impact</th>
                  <th>Risk</th>
                  <th>Current</th>
                </tr>
              </thead>
              <tbody>
                {plan.rows.map(({ t, st }) => (
                  <tr key={t.id} style={{ opacity: st === 'Applied' || st === 'Unsupported' ? 0.55 : 1 }}>
                    <td>
                      <div>{t.name}</div>
                      <div className="small muted truncate" style={{ maxWidth: 520 }}>
                        {t.description}
                      </div>
                    </td>
                    <td className="small">{CATEGORY_LABELS[t.category]}</td>
                    <td>
                      <ImpactBadge impact={t.impact} />
                    </td>
                    <td>
                      <RiskBadge risk={t.risk} />
                    </td>
                    <td className="small">
                      <span className="row">
                        {st === 'Applied' ? <CheckCircle2 size={13} color="var(--ok)" aria-hidden="true" /> : <CircleDashed size={13} color="var(--faint)" aria-hidden="true" />}
                        {st === 'Applied' ? 'Already applied' : st === 'Unsupported' ? 'Unsupported — skipped' : st ?? 'Checking…'}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      ) : (
        <div className="skeleton" style={{ height: 300, marginTop: 16 }} />
      )}
      <p className="small faint" style={{ marginTop: 12 }}>
        SUPRABBYS does not promise FPS gains. Measure before and after in Benchmarking to see what actually changed on your hardware.
      </p>
    </>
  );
}
