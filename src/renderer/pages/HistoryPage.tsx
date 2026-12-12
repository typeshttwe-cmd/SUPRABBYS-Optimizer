import { useEffect, useMemo, useRef, useState } from 'react';
import { Eraser, History as HistoryIcon, RotateCcw, Undo2 } from 'lucide-react';
import type { HistoryRecord, LogEntry } from '../../engine/types';
import { api } from '../bridge';
import { useAsync } from '../hooks';
import { useStore } from '../store';
import { confirmDialog } from '../components/confirm';
import { dtf, EmptyState, PageHead, tf } from '../components/ui';

const OUTCOME: Record<HistoryRecord['outcome'], string> = { applied: 'ok', reverted: 'outline', failed: 'danger', 'revert-failed': 'danger', pending: 'warn' };

export default function HistoryPage() {
  const { data, reload } = useAsync(() => api().getHistory());
  const [tab, setTab] = useState<'changes' | 'log'>('changes');
  const toast = useStore((s) => s.toast);
  const refreshStates = useStore((s) => s.refreshStates);
  const mode = useStore((s) => s.settings?.mode);

  const batches = useMemo(() => {
    const m = new Map<string, HistoryRecord[]>();
    for (const r of data ?? []) m.set(r.batchId, [...(m.get(r.batchId) ?? []), r]);
    return [...m.entries()];
  }, [data]);

  const after = async (label: string, p: Promise<Array<{ ok: boolean }>> | Promise<{ ok: boolean; error?: string }>) => {
    try {
      const r = await p;
      const list = Array.isArray(r) ? r : [r];
      const failed = list.filter((x) => !x.ok).length;
      toast({ kind: failed ? 'error' : 'ok', title: failed ? `${label}: ${failed} failed` : `${label} complete`, body: `${list.length - failed} restored` });
    } catch (e) {
      toast({ kind: 'error', title: `${label} failed`, body: (e as Error).message });
    }
    reload();
    void refreshStates();
  };

  const appliedCount = (data ?? []).filter((r) => r.outcome === 'applied' && r.simulated === (mode !== 'live')).length;

  return (
    <>
      <PageHead
        title="History"
        description="Every change is recorded with the exact previous values before it is made. Revert individual tweaks, whole batches, or everything."
        actions={
          <>
            <button className="btn" onClick={async () => (await confirmDialog({ title: 'Clear simulated history?', confirmLabel: 'Clear', body: <p>Removes simulation records and resets the in-memory simulated state. Live records are kept.</p> })) && (await api().clearSimulatedHistory(), reload(), void refreshStates())}>
              <Eraser size={13} aria-hidden="true" /> Clear Simulated
            </button>
            <button
              className="btn danger"
              disabled={!appliedCount}
              onClick={async () => {
                if (await confirmDialog({ title: `Revert all ${appliedCount} applied change(s)?`, tone: 'danger', confirmLabel: 'Revert Everything', body: <p>Every applied {mode === 'live' ? 'live' : 'simulated'} change is restored from its snapshot, newest first. Irreversible app removals cannot be restored automatically.</p> }))
                  void after('Revert all', api().revertAll());
              }}
            >
              <Undo2 size={13} aria-hidden="true" /> Revert All
            </button>
          </>
        }
      />
      <div className="tabs" role="tablist">
        <button role="tab" className="tab" aria-selected={tab === 'changes'} onClick={() => setTab('changes')}>
          Changes
        </button>
        <button role="tab" className="tab" aria-selected={tab === 'log'} onClick={() => setTab('log')}>
          Execution Log
        </button>
      </div>
      {tab === 'log' ? (
        <LogView />
      ) : batches.length === 0 ? (
        <div className="card">
          <EmptyState icon={<HistoryIcon size={22} aria-hidden="true" />} title="No changes yet">
            Applied tweaks and manual changes appear here with one-click rollback.
          </EmptyState>
        </div>
      ) : (
        <div className="grid">
          {batches.map(([batchId, recs]) => {
            const revertable = recs.filter((r) => r.outcome === 'applied');
            return (
              <section className="card" key={batchId}>
                <div className="card-head">
                  <span className={`badge ${recs[0]!.simulated ? 'sim' : 'ok'}`}>{recs[0]!.simulated ? 'Simulated' : 'Live'}</span>
                  <h3 className="num">{dtf.format(new Date(recs[recs.length - 1]!.appliedAt))}</h3>
                  <span className="sub num">
                    {recs.length} change{recs.length === 1 ? '' : 's'}
                  </span>
                  <div className="right">
                    {revertable.length > 1 ? (
                      <button className="btn sm" onClick={() => void after('Batch revert', api().revertBatch(batchId))}>
                        <RotateCcw size={12} aria-hidden="true" /> Revert Batch ({revertable.length})
                      </button>
                    ) : null}
                  </div>
                </div>
                <table className="data">
                  <tbody>
                    {recs.map((r) => (
                      <tr key={r.recordId}>
                        <td>
                          <div>{r.tweakName}</div>
                          <div className="small faint mono" translate="no">
                            {r.adhoc ? 'manual change' : r.tweakId}
                          </div>
                          {r.error ? <div className="small" style={{ color: 'var(--danger)' }}>{r.error}</div> : null}
                        </td>
                        <td className="small muted num" style={{ width: 120 }}>{tf.format(new Date(r.appliedAt))}</td>
                        <td style={{ width: 120 }}>
                          <span className={`badge ${OUTCOME[r.outcome]}`}>{r.outcome.replace('-', ' ')}</span>
                        </td>
                        <td style={{ width: 110, textAlign: 'right' }}>
                          {r.outcome === 'applied' ? (
                            <button className="btn sm" onClick={() => void after('Revert', api().revert(r.tweakId))}>
                              <RotateCcw size={12} aria-hidden="true" /> Revert
                            </button>
                          ) : null}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </section>
            );
          })}
        </div>
      )}
    </>
  );
}

function LogView() {
  const [logs, setLogs] = useState<LogEntry[]>([]);
  const [level, setLevel] = useState<'all' | 'warn'>('all');
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    void api().getLogs().then(setLogs);
    return api().onLog((e) => setLogs((l) => [...l.slice(-1999), e]));
  }, []);
  useEffect(() => {
    ref.current?.scrollTo({ top: ref.current.scrollHeight });
  }, [logs]);
  const shown = level === 'all' ? logs : logs.filter((l) => l.level === 'warn' || l.level === 'error');
  return (
    <div className="card">
      <div className="card-head">
        <h3>Execution log</h3>
        <span className="sub num">{shown.length} entries</span>
        <div className="right">
          <select className="select" aria-label="Log level" value={level} onChange={(e) => setLevel(e.target.value as 'all' | 'warn')} style={{ height: 26 }}>
            <option value="all">All levels</option>
            <option value="warn">Warnings &amp; errors</option>
          </select>
        </div>
      </div>
      <div className="card-body">
        <div className="log" ref={ref} aria-live="polite">
          {shown.length === 0 ? <span className="faint">No log entries yet.</span> : null}
          {shown.map((l, i) => (
            <div key={i} className={l.level}>
              <span className="faint">{tf.format(new Date(l.at))}</span> {l.tweakId ? <span className="faint">[{l.tweakId}]</span> : null} {l.message}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
