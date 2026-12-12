import { useState } from 'react';
import { RefreshCw, Trash2 } from 'lucide-react';
import { api } from '../bridge';
import { useAsync } from '../hooks';
import { guardedManual } from '../manual';
import { PageHead } from '../components/ui';

/** Elements that may be edited here. Boot-critical elements (device, path, osdevice, systemroot…) are blocked in the backend too. */
const EDITABLE: Array<{ el: string; label: string; values: string[]; note: string }> = [
  { el: 'useplatformclock', label: 'Force platform clock (HPET)', values: ['Yes', 'No'], note: 'Forces HPET as the QPC source. Usually slower than TSC; delete to restore the default.' },
  { el: 'useplatformtick', label: 'Use platform tick', values: ['Yes', 'No'], note: 'Uses the platform timer for the clock tick instead of a synthetic tick.' },
  { el: 'disabledynamictick', label: 'Disable dynamic tick', values: ['Yes', 'No'], note: 'Keeps the periodic timer tick running when idle; increases idle power.' },
  { el: 'tscsyncpolicy', label: 'TSC sync policy', values: ['Default', 'Legacy', 'Enhanced'], note: 'How processors synchronize their time-stamp counters at boot.' },
  { el: 'bootmenupolicy', label: 'Boot menu policy', values: ['Standard', 'Legacy'], note: 'Legacy shows the text boot menu (F8 access).' },
  { el: 'quietboot', label: 'Quiet boot', values: ['Yes', 'No'], note: 'Hides the boot animation and progress indicator.' },
  { el: 'hypervisorlaunchtype', label: 'Hypervisor launch', values: ['Auto', 'Off'], note: 'Off disables Hyper-V, WSL2, Windows Sandbox, VBS/HVCI and Memory Integrity.' },
  { el: 'nx', label: 'Data Execution Prevention', values: ['OptIn', 'OptOut', 'AlwaysOn'], note: 'AlwaysOff is intentionally not offered — it disables a core exploit mitigation.' },
];

export default function BcdPage() {
  const { data, loading, reload } = useAsync(() => api().bcdRead());
  const [sel, setSel] = useState<Record<string, string>>({});

  const set = async (el: string, value: string | null) => {
    const r = await guardedManual(value === null ? `Delete BCD element “${el}”?` : `Set ${el} = ${value}?`, value === null ? `“${el}” is removed from the current boot entry, restoring the firmware/Windows default.` : `bcdedit /set {current} ${el} ${value}. Takes effect after a restart.`, () => api().bcdSet(el, value), { alwaysConfirm: true, danger: el === 'hypervisorlaunchtype' || el === 'nx' });
    if (r?.ok) reload();
  };

  return (
    <>
      <PageHead
        title="BCD"
        description="Boot Configuration Data for the current Windows entry. Only timer, menu and hypervisor elements are editable — boot-device and path elements are protected. Changes need a restart."
        actions={
          <button className="btn" onClick={reload} disabled={loading}>
            <RefreshCw size={13} className={loading ? 'spin' : undefined} aria-hidden="true" /> Refresh
          </button>
        }
      />
      {data && !data.ok ? <div className="banner danger">{data.error ?? 'bcdedit could not be read. Reading BCD requires administrator rights.'}</div> : null}
      <div className="grid c2">
        <section className="card" aria-labelledby="bcd-edit">
          <div className="card-head">
            <h2 id="bcd-edit">Editable elements</h2>
          </div>
          {EDITABLE.map((e) => {
            const cur = data?.entries[e.el];
            return (
              <div key={e.el} className="row" style={{ padding: '10px 14px', borderBottom: '1px solid var(--border)', alignItems: 'flex-start' }}>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div>
                    {e.label} <span className="mono small faint">{e.el}</span>
                  </div>
                  <div className="small muted">{e.note}</div>
                  <div className="small">
                    Current: <span className="mono">{cur ?? <span className="faint">not set (default)</span>}</span>
                  </div>
                </div>
                <select className="select" aria-label={`New value for ${e.el}`} value={sel[e.el] ?? ''} onChange={(ev) => setSel({ ...sel, [e.el]: ev.target.value })} style={{ width: 110, height: 28 }}>
                  <option value="">Value…</option>
                  {e.values.map((v) => (
                    <option key={v}>{v}</option>
                  ))}
                </select>
                <button className="btn sm" disabled={!sel[e.el]} onClick={() => void set(e.el, sel[e.el]!)}>
                  Set
                </button>
                <button className="btn sm ghost icon" disabled={cur === undefined} aria-label={`Delete ${e.el}`} onClick={() => void set(e.el, null)}>
                  <Trash2 size={13} aria-hidden="true" />
                </button>
              </div>
            );
          })}
        </section>
        <section className="card" aria-labelledby="bcd-all">
          <div className="card-head">
            <h2 id="bcd-all">Current entry (read-only)</h2>
          </div>
          <table className="data">
            <tbody>
              {Object.entries(data?.entries ?? {}).map(([k, v]) => (
                <tr key={k}>
                  <td className="mono small">{k}</td>
                  <td className="mono small muted truncate" style={{ maxWidth: 300 }} title={v}>
                    {v}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      </div>
    </>
  );
}
