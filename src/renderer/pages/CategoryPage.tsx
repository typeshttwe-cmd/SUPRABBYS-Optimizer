import { useDeferredValue, useMemo, useState } from 'react';
import { Check, RefreshCw, Search } from 'lucide-react';
import type { Category, ServiceStartType } from '../../engine/types';
import type { ServiceInfo } from '../../engine/executor';
import { api } from '../bridge';
import { useAsync } from '../hooks';
import { navById, type RouteId } from '../nav';
import { guardedManual } from '../manual';
import { TWEAKS } from '../tweak-data';
import { TweakList } from '../components/TweakList';
import { confirmDialog } from '../components/confirm';
import { EmptyState, PageHead } from '../components/ui';

export default function CategoryPage({ category }: { category: Category }) {
  const nav = navById(category as RouteId);
  const tweaks = useMemo(() => TWEAKS.filter((t) => t.category === category), [category]);
  const [tab, setTab] = useState<'tweaks' | 'manager'>('tweaks');
  const hasManager = category === 'services';

  return (
    <>
      <PageHead title={nav.label} description={nav.description} />
      {category === 'power' ? <PowerPlans /> : null}
      {hasManager ? (
        <div className="tabs" role="tablist">
          <button role="tab" className="tab" aria-selected={tab === 'tweaks'} onClick={() => setTab('tweaks')}>
            Curated Tweaks ({tweaks.length})
          </button>
          <button role="tab" className="tab" aria-selected={tab === 'manager'} onClick={() => setTab('manager')}>
            All Services
          </button>
        </div>
      ) : null}
      {hasManager && tab === 'manager' ? <ServiceManager /> : <TweakList tweaks={tweaks} />}
    </>
  );
}

const START_TYPES: ServiceStartType[] = ['Automatic', 'AutomaticDelayed', 'Manual', 'Disabled'];
const CRITICAL = new Set(['rpcss', 'rpceptmapper', 'dcomlaunch', 'lsm', 'winmgmt', 'eventlog', 'audiosrv', 'audioendpointbuilder', 'dhcp', 'dnscache', 'nsi', 'bfe', 'mpssvc', 'cryptsvc', 'samss', 'schedule', 'profsvc', 'power', 'plugplay', 'brokerinfrastructure', 'staterepository', 'coremessagingregistrar', 'systemeventsbroker', 'usermanager', 'gpsvc', 'trustedinstaller', 'wudfsvc']);

function ServiceManager() {
  const { data, loading, error, reload } = useAsync(() => api().listServices());
  const [q, setQ] = useState('');
  const dq = useDeferredValue(q.toLowerCase());
  const [onlyRunning, setOnlyRunning] = useState(false);
  const rows = useMemo(
    () =>
      (data ?? [])
        .filter((s) => (!dq || `${s.name} ${s.displayName}`.toLowerCase().includes(dq)) && (!onlyRunning || s.status === 'Running'))
        .sort((a, b) => a.displayName.localeCompare(b.displayName)),
    [data, dq, onlyRunning],
  );

  const change = async (s: ServiceInfo, startType: ServiceStartType) => {
    if (CRITICAL.has(s.name.toLowerCase()) && startType === 'Disabled') {
      const ok = await confirmDialog({
        title: `Disable ${s.displayName}?`,
        tone: 'danger',
        confirmLabel: 'Disable Anyway',
        body: <p>“{s.name}” is a core Windows service. Disabling it can break networking, audio, sign-in or Windows Update, or prevent Windows from booting normally.</p>,
      });
      if (!ok) return;
    }
    const r = await guardedManual(`Set ${s.displayName} to ${startType}?`, `Startup type of “${s.name}” changes from ${s.startType} to ${startType}.`, () => api().setServiceStart(s.name, startType));
    if (r) reload();
  };

  return (
    <div>
      <div className="toolbar">
        <div className="search">
          <Search size={14} aria-hidden="true" />
          <input className="input" type="search" name="svc-search" autoComplete="off" spellCheck={false} placeholder="Filter services…" aria-label="Filter services" value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
        <button className="chip" aria-pressed={onlyRunning} onClick={() => setOnlyRunning((v) => !v)}>
          Running only
        </button>
        <span className="spacer" />
        <span className="small muted num">{rows.length} services</span>
        <button className="btn sm" onClick={reload} disabled={loading}>
          <RefreshCw size={13} className={loading ? 'spin' : undefined} aria-hidden="true" /> Refresh
        </button>
      </div>
      {error ? <div className="banner danger">{error}</div> : null}
      <div className="table-wrap" style={{ maxHeight: 'calc(100vh - 280px)' }}>
        <table className="data">
          <thead>
            <tr>
              <th>Service</th>
              <th>Name</th>
              <th>Status</th>
              <th style={{ width: 190 }}>Startup type</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((s) => (
              <tr key={s.name}>
                <td className="truncate" style={{ maxWidth: 360 }} title={s.displayName}>
                  {s.displayName}
                  {CRITICAL.has(s.name.toLowerCase()) ? <span className="badge warn" style={{ marginLeft: 8 }}>Core</span> : null}
                </td>
                <td className="mono muted" translate="no">{s.name}</td>
                <td>
                  <span className="row small">
                    <span className={`dot ${s.status === 'Running' ? 'ok' : ''}`} /> {s.status}
                  </span>
                </td>
                <td>
                  {s.startType === 'Boot' || s.startType === 'System' ? (
                    <span className="muted small">{s.startType} (driver)</span>
                  ) : (
                    <select className="select" aria-label={`Startup type for ${s.displayName}`} value={s.startType} onChange={(e) => void change(s, e.target.value as ServiceStartType)} style={{ height: 26, width: '100%' }}>
                      {START_TYPES.map((t) => (
                        <option key={t} value={t}>
                          {t === 'AutomaticDelayed' ? 'Automatic (delayed)' : t}
                        </option>
                      ))}
                    </select>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {!loading && rows.length === 0 ? <EmptyState title="No services match" /> : null}
      </div>
    </div>
  );
}

function PowerPlans() {
  const { data, loading, reload } = useAsync(() => api().listPowerPlans());
  const activate = async (guid: string, name: string) => {
    const r = await guardedManual(`Activate “${name}”?`, `The active power plan switches to ${name}.`, () => api().setActivePowerPlan(guid));
    if (r) reload();
  };
  return (
    <section className="card" style={{ marginBottom: 18 }} aria-labelledby="plans-head">
      <div className="card-head">
        <h2 id="plans-head">Power plans</h2>
        <span className="sub">Tweaks below modify the active plan.</span>
        <div className="right">
          <button className="btn ghost sm" onClick={reload} disabled={loading} aria-label="Refresh power plans">
            <RefreshCw size={13} className={loading ? 'spin' : undefined} aria-hidden="true" />
          </button>
        </div>
      </div>
      <div className="card-body row wrap" style={{ gap: 8 }}>
        {(data ?? []).map((p) => (
          <button key={p.guid} className={`btn${p.active ? ' primary' : ''}`} onClick={() => !p.active && void activate(p.guid, p.name)} aria-pressed={p.active} title={p.guid}>
            {p.active ? <Check size={13} aria-hidden="true" /> : null}
            {p.name}
          </button>
        ))}
        {!loading && !data?.length ? <span className="small muted">No power plans found.</span> : null}
      </div>
    </section>
  );
}
