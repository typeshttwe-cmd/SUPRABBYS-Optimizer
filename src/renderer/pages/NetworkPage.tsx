import { Wifi, Cable } from 'lucide-react';
import { useStore } from '../store';
import { useMonitor } from '../hooks';
import { LineChart } from '../components/charts';
import { PageHead, fmtBytes } from '../components/ui';
import CategoryPage from './CategoryPage';

export default function NetworkPage() {
  const hw = useStore((s) => s.hardware);
  const samples = useMonitor(60);
  const last = samples.at(-1);
  const adapters = hw?.network ?? [];
  return (
    <>
      <PageHead title="Network" description="Adapters, live throughput and TCP/IP, DNS and background-traffic tweaks." />
      <div className="grid c3" style={{ marginBottom: 16 }}>
        <div className="card" style={{ gridColumn: 'span 2' }}>
          <div className="card-head">
            <h2>Throughput</h2>
            <span className="legend right">
              <span>
                <i style={{ background: 'var(--accent)' }} />
                Download {fmtBytes(last?.net.rxBps, true)}
              </span>
              <span>
                <i style={{ background: 'var(--ok)' }} />
                Upload {fmtBytes(last?.net.txBps, true)}
              </span>
            </span>
          </div>
          <div className="card-body">
            <LineChart
              ariaLabel="Network throughput, last 60 seconds"
              unit="B/s"
              series={[
                { label: 'Download', values: samples.map((s) => s.net.rxBps), color: 'var(--accent)' },
                { label: 'Upload', values: samples.map((s) => s.net.txBps), color: 'var(--ok)' },
              ]}
            />
          </div>
        </div>
        <div className="card">
          <div className="card-head">
            <h2>Adapters</h2>
          </div>
          {adapters.length ? (
            <div className="list">
              {adapters.map((a) => (
                <div className="list-row" key={a.mac || a.name}>
                  {a.wireless ? <Wifi size={15} aria-hidden="true" /> : <Cable size={15} aria-hidden="true" />}
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <div className="truncate">{a.description || a.name}</div>
                    <div className="small faint">
                      {a.name} · {a.linkSpeed || '—'}
                    </div>
                  </div>
                  <span className={`badge ${a.status === 'Up' ? 'ok' : 'outline'}`}>{a.status || 'Unknown'}</span>
                </div>
              ))}
            </div>
          ) : (
            <div className="card-body small muted">{hw ? 'No physical adapters reported.' : 'Detecting adapters…'}</div>
          )}
        </div>
      </div>
      {adapters.some((a) => a.wireless && a.status === 'Up') && !adapters.some((a) => !a.wireless && a.status === 'Up') ? (
        <div className="banner info">You are connected over Wi-Fi. A wired connection reduces jitter more than any setting below.</div>
      ) : null}
      <CategoryPage category="network" />
    </>
  );
}
