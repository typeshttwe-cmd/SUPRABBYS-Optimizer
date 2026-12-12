import { ListChecks, RefreshCw } from 'lucide-react';
import type { StartupItem } from '../../backend/api';
import { api } from '../bridge';
import { useAsync } from '../hooks';
import { guardedManual } from '../manual';
import { EmptyState, PageHead, Switch } from '../components/ui';

export default function StartupPage() {
  const { data, loading, error, reload } = useAsync(() => api().listStartup());
  const toggle = async (item: StartupItem, enabled: boolean) => {
    const r = await guardedManual(
      `${enabled ? 'Enable' : 'Disable'} “${item.name}” at sign-in?`,
      `This uses the same StartupApproved flag as Task Manager's Startup tab; the program itself is not modified or removed.`,
      () => api().setStartupEnabled(item, enabled),
    );
    if (r) reload();
  };
  const enabledCount = (data ?? []).filter((i) => i.enabled).length;

  return (
    <>
      <PageHead
        title="Startup Manager"
        description="Programs launched at sign-in from the Run keys and Startup folders. Disabling uses Windows' own StartupApproved mechanism — identical to Task Manager, fully reversible."
        actions={
          <button className="btn" onClick={reload} disabled={loading}>
            <RefreshCw size={13} className={loading ? 'spin' : undefined} aria-hidden="true" /> Refresh
          </button>
        }
      />
      {error ? <div className="banner danger">{error}</div> : null}
      <div className="card">
        <div className="card-head">
          <h2>Sign-in programs</h2>
          <span className="sub num">
            {enabledCount} of {data?.length ?? 0} enabled
          </span>
        </div>
        {data && data.length === 0 ? (
          <EmptyState icon={<ListChecks size={22} aria-hidden="true" />} title="No startup entries found" />
        ) : (
          <table className="data">
            <thead>
              <tr>
                <th>Program</th>
                <th>Location</th>
                <th>Command</th>
                <th style={{ width: 80, textAlign: 'right' }}>Enabled</th>
              </tr>
            </thead>
            <tbody>
              {(data ?? []).map((item) => (
                <tr key={item.id}>
                  <td style={{ fontWeight: 550 }}>{item.name}</td>
                  <td className="small muted">{item.location}</td>
                  <td className="mono small muted truncate" style={{ maxWidth: 420 }} title={item.command}>
                    {item.command}
                  </td>
                  <td style={{ textAlign: 'right' }}>
                    <Switch checked={item.enabled} label={`${item.enabled ? 'Disable' : 'Enable'} ${item.name}`} onChange={(v) => void toggle(item, v)} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {loading && !data ? <div className="card-body"><div className="skeleton" style={{ height: 160 }} /></div> : null}
      </div>
    </>
  );
}
