import { useDeferredValue, useMemo, useState } from 'react';
import { Copy, Download, Eye, GitCompare, Pencil, Play, Plus, RotateCcw, Trash2, Upload } from 'lucide-react';
import type { Profile } from '../../backend/api';
import { findConflicts } from '../../engine/conflicts';
import { api } from '../bridge';
import { useAsync } from '../hooks';
import { requestApply } from '../apply-flow';
import { useStore } from '../store';
import { CATEGORY_LABELS, SEARCH_INDEX, TWEAKS, TWEAK_MAP } from '../tweak-data';
import { confirmDialog } from '../components/confirm';
import { PageHead } from '../components/ui';
import { ProfileIcon } from './QuickOptimize';

type Draft = { id: string; name: string; description: string; tweakIds: string[] };

export default function ProfilesPage() {
  const { data, reload } = useAsync(() => api().listProfiles());
  const toast = useStore((s) => s.toast);
  const settings = useStore((s) => s.settings);
  const updateSettings = useStore((s) => s.updateSettings);
  const refreshStates = useStore((s) => s.refreshStates);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [compare, setCompare] = useState<string[]>([]);
  const [inspect, setInspect] = useState<string | null>(null);
  const active = data?.find((p) => p.id === settings?.activeProfileId) ?? null;

  const applyProfile = async (p: Profile) => {
    const r = await requestApply(p.tweakIds);
    if (r && r.results.some((x) => x.ok && !x.skipped)) await updateSettings({ activeProfileId: p.id, activeProfileBatchId: r.batchId });
  };

  const restore = async () => {
    if (!active || !settings?.activeProfileBatchId) return;
    const ok = await confirmDialog({
      title: `Restore the configuration from before “${active.name}”?`,
      confirmLabel: 'Restore Previous Configuration',
      body: <p>Every change this profile made is rolled back from its snapshot. Settings that were already in place before the profile are left untouched.</p>,
    });
    if (!ok) return;
    try {
      const res = await api().revertBatch(settings.activeProfileBatchId);
      const failed = res.filter((r) => !r.ok);
      toast({ kind: failed.length ? 'error' : res.some((r) => r.simulated) ? 'sim' : 'ok', title: failed.length ? `${failed.length} change(s) could not be restored` : `Restored ${res.length} setting(s)`, body: failed[0]?.error });
      await updateSettings({ activeProfileId: null, activeProfileBatchId: null });
      await refreshStates();
    } catch (e) {
      toast({ kind: 'error', title: 'Restore failed', body: (e as Error).message });
    }
  };

  const run = async (fn: () => Promise<unknown>, okMsg?: string) => {
    try {
      await fn();
      if (okMsg) toast({ kind: 'ok', title: okMsg });
      reload();
    } catch (e) {
      toast({ kind: 'error', title: 'Profile operation failed', body: (e as Error).message });
    }
  };

  const toggleCompare = (id: string) => setCompare((c) => (c.includes(id) ? c.filter((x) => x !== id) : [...c.slice(-1), id]));

  return (
    <>
      <PageHead
        title="Gaming Profiles"
        description="Each profile combines Windows and GPU settings. Inspect exactly what changes before applying; the previous configuration is snapshotted and can be restored in one step. Profiles change settings — they do not promise a specific FPS gain."
        actions={
          <>
            <button className="btn" onClick={() => void run(() => api().importProfile(), 'Profile imported')}>
              <Upload size={13} aria-hidden="true" /> Import
            </button>
            <button className="btn primary" onClick={() => setDraft({ id: `custom-${Date.now().toString(36)}`, name: 'My profile', description: '', tweakIds: [] })}>
              <Plus size={13} aria-hidden="true" /> New Profile
            </button>
          </>
        }
      />

      {active ? (
        <div className="banner info">
          <Play size={14} aria-hidden="true" />
          <span>
            <strong>{active.name}</strong> is the active profile.
          </span>
          {settings?.activeProfileBatchId ? (
            <button className="btn sm" onClick={() => void restore()}>
              <RotateCcw size={13} aria-hidden="true" /> Restore Previous Configuration
            </button>
          ) : null}
        </div>
      ) : null}

      {compare.length === 2 && data ? <CompareView a={data.find((p) => p.id === compare[0])!} b={data.find((p) => p.id === compare[1])!} onClose={() => setCompare([])} /> : null}

      <div className="grid c3">
        {(data ?? []).map((p) => (
          <article key={p.id} aria-label={p.name} id={`profile-${p.id}`} className={`card profile-card${active?.id === p.id ? ' active' : ''}`}>
            <h3>
              <ProfileIcon p={p} />
              <span className="truncate">{p.name}</span>
              {active?.id === p.id ? <span className="badge accent">Active</span> : p.builtin ? <span className="badge outline">Built-in</span> : null}
            </h3>
            <p>{p.description || <span className="faint">No description.</span>}</p>
            <ProfileSummary p={p} />
            <div className="row wrap" style={{ marginTop: 4 }}>
              <button className="btn sm primary" onClick={() => void applyProfile(p)}>
                <Play size={12} aria-hidden="true" /> Apply
              </button>
              <button className="btn sm" aria-expanded={inspect === p.id} onClick={() => setInspect(inspect === p.id ? null : p.id)}>
                <Eye size={12} aria-hidden="true" /> Inspect
              </button>
              {p.builtin ? (
                <button className="btn sm" onClick={() => setDraft({ id: `custom-${Date.now().toString(36)}`, name: `${p.name} (copy)`, description: p.description, tweakIds: [...p.tweakIds] })}>
                  <Copy size={12} aria-hidden="true" /> Duplicate
                </button>
              ) : (
                <button className="btn sm" onClick={() => setDraft({ id: p.id, name: p.name, description: p.description, tweakIds: [...p.tweakIds] })}>
                  <Pencil size={12} aria-hidden="true" /> Edit
                </button>
              )}
              <button className="btn sm" aria-pressed={compare.includes(p.id)} onClick={() => toggleCompare(p.id)} title="Select two profiles to compare">
                <GitCompare size={12} aria-hidden="true" /> {compare.includes(p.id) ? 'Comparing' : 'Compare'}
              </button>
              <button className="btn sm ghost icon" aria-label={`Export ${p.name}`} onClick={() => void run(() => api().exportProfile(p.id))}>
                <Download size={13} aria-hidden="true" />
              </button>
              {!p.builtin ? (
                <button
                  className="btn sm ghost icon danger"
                  aria-label={`Delete ${p.name}`}
                  onClick={async () => {
                    if (await confirmDialog({ title: `Delete “${p.name}”?`, tone: 'danger', confirmLabel: 'Delete Profile', body: <p>This removes the profile definition only. Tweaks already applied stay applied and remain revertible from History.</p> }))
                      void run(() => api().deleteProfile(p.id), 'Profile deleted');
                  }}
                >
                  <Trash2 size={13} aria-hidden="true" />
                </button>
              ) : null}
            </div>
          </article>
        ))}
      </div>

      {inspect && data?.find((p) => p.id === inspect) ? <ProfileInspect p={data.find((p) => p.id === inspect)!} onClose={() => setInspect(null)} /> : null}

      {draft ? (
        <ProfileEditor
          draft={draft}
          onCancel={() => setDraft(null)}
          onSave={(d) =>
            void run(async () => {
              await api().saveProfile(d);
              setDraft(null);
            }, 'Profile saved')
          }
        />
      ) : null}
    </>
  );
}

const isGpu = (id: string) => TWEAK_MAP.get(id)?.category === 'gpu';

function ProfileSummary({ p }: { p: Profile }) {
  const states = useStore((s) => s.states);
  const gpu = p.tweakIds.filter(isGpu).length;
  const unsupported = p.tweakIds.filter((id) => states[id]?.status === 'Unsupported').length;
  const applied = p.tweakIds.filter((id) => states[id]?.status === 'Applied').length;
  return (
    <span className="small faint num">
      {p.tweakIds.length - gpu} Windows · {gpu} GPU · {applied} already applied{unsupported ? ` · ${unsupported} not supported here` : ''}
    </span>
  );
}

function ProfileInspect({ p, onClose }: { p: Profile; onClose(): void }) {
  const states = useStore((s) => s.states);
  const simulated = useStore((s) => s.settings?.mode !== 'live');
  const groups: [string, string[]][] = [
    ['Windows', p.tweakIds.filter((id) => !isGpu(id) && states[id]?.status !== 'Unsupported')],
    ['GPU', p.tweakIds.filter((id) => isGpu(id) && states[id]?.status !== 'Unsupported')],
    ['Skipped on this PC (unsupported)', p.tweakIds.filter((id) => states[id]?.status === 'Unsupported')],
  ];
  return (
    <section className="card" style={{ marginTop: 16 }} aria-labelledby="inspect-head" ref={(el) => el?.scrollIntoView({ block: "nearest", behavior: "smooth" })}>
      <div className="card-head">
        <Eye size={14} aria-hidden="true" color="var(--accent)" />
        <h2 id="inspect-head">{p.name} — what changes</h2>
        <div className="right">
          <button className="btn ghost sm" onClick={onClose}>
            Close
          </button>
        </div>
      </div>
      <div className="card-body grid c3">
        {groups.map(([label, ids]) => (
          <div key={label}>
            <div className="small muted" style={{ marginBottom: 6 }}>
              {label} <span className="num">({ids.length})</span>
            </div>
            {ids.length ? (
              <ul className="inspect-list">
                {ids.map((id) => {
                  const t = TWEAK_MAP.get(id);
                  const st = states[id]?.status;
                  return (
                    <li key={id}>
                      <span className="truncate">{t?.name ?? id}</span>
                      <span className={`small ${st === 'Applied' ? 'ok-text' : 'faint'}`}>{st === 'Applied' ? (simulated ? 'Simulated' : 'Already set') : st === 'Unsupported' ? states[id]?.compatibilityReason ?? 'Unsupported' : (t?.risk ?? '') + ' risk'}</span>
                    </li>
                  );
                })}
              </ul>
            ) : (
              <div className="small faint">None</div>
            )}
          </div>
        ))}
      </div>
    </section>
  );
}

function CompareView({ a, b, onClose }: { a: Profile; b: Profile; onClose(): void }) {
  const onlyA = a.tweakIds.filter((x) => !b.tweakIds.includes(x));
  const onlyB = b.tweakIds.filter((x) => !a.tweakIds.includes(x));
  const both = a.tweakIds.filter((x) => b.tweakIds.includes(x));
  const conflicts = findConflicts([...new Set([...a.tweakIds, ...b.tweakIds])].map((id) => TWEAK_MAP.get(id)!).filter(Boolean));
  const col = (title: string, ids: string[]) => (
    <div>
      <div className="small muted" style={{ marginBottom: 6 }}>
        {title} <span className="num">({ids.length})</span>
      </div>
      <ul className="small" style={{ margin: 0, paddingLeft: 18, maxHeight: 260, overflowY: 'auto' }}>
        {ids.map((id) => (
          <li key={id}>{TWEAK_MAP.get(id)?.name ?? id}</li>
        ))}
      </ul>
    </div>
  );
  return (
    <section className="card" style={{ marginBottom: 16 }} aria-labelledby="cmp-head">
      <div className="card-head">
        <GitCompare size={14} aria-hidden="true" color="var(--accent)" />
        <h2 id="cmp-head">
          {a.name} vs {b.name}
        </h2>
        <div className="right">
          <button className="btn ghost sm" onClick={onClose}>
            Close
          </button>
        </div>
      </div>
      <div className="card-body grid c3">
        {col(`Only in ${a.name}`, onlyA)}
        {col('In both', both)}
        {col(`Only in ${b.name}`, onlyB)}
      </div>
      {conflicts.length ? (
        <div className="card-body" style={{ borderTop: '1px solid var(--border)' }}>
          <strong className="small">Conflicts if combined</strong>
          <ul className="small muted">{conflicts.map((c) => <li key={c.a + c.b}>{c.explanation}</li>)}</ul>
        </div>
      ) : null}
    </section>
  );
}

function ProfileEditor({ draft, onCancel, onSave }: { draft: Draft; onCancel(): void; onSave(d: Draft): void }) {
  const [d, setD] = useState(draft);
  const [q, setQ] = useState('');
  const dq = useDeferredValue(q.toLowerCase());
  const sel = useMemo(() => new Set(d.tweakIds), [d.tweakIds]);
  const list = useMemo(() => TWEAKS.filter((t) => !dq || SEARCH_INDEX.get(t.id)!.includes(dq)), [dq]);
  const conflicts = useMemo(() => findConflicts(d.tweakIds.map((id) => TWEAK_MAP.get(id)!).filter(Boolean)), [d.tweakIds]);
  const toggle = (id: string) => setD((x) => ({ ...x, tweakIds: sel.has(id) ? x.tweakIds.filter((i) => i !== id) : [...x.tweakIds, id] }));

  return (
    <div className="overlay">
      <div className="dialog wide" role="dialog" aria-modal="true" aria-labelledby="pe-title">
        <div className="dialog-head">
          <h2 id="pe-title">Edit profile</h2>
        </div>
        <div className="dialog-body">
          <div className="grid c2">
            <label className="field">
              Name
              <input className="input" name="profile-name" autoComplete="off" value={d.name} onChange={(e) => setD({ ...d, name: e.target.value })} maxLength={80} />
            </label>
            <label className="field">
              Description
              <input className="input" name="profile-description" autoComplete="off" value={d.description} onChange={(e) => setD({ ...d, description: e.target.value })} maxLength={300} />
            </label>
          </div>
          <div className="row">
            <input className="input" type="search" name="profile-tweak-search" autoComplete="off" spellCheck={false} placeholder="Search tweaks to add…" aria-label="Search tweaks" value={q} onChange={(e) => setQ(e.target.value)} style={{ flex: 1 }} />
            <span className="small muted num">{d.tweakIds.length} selected</span>
          </div>
          {conflicts.length ? <div className="banner warn" style={{ margin: 0 }}>{conflicts.length} conflict(s): {conflicts.map((c) => `${TWEAK_MAP.get(c.a)?.name} ↔ ${TWEAK_MAP.get(c.b)?.name}`).join('; ')}</div> : null}
          <div className="table-wrap" style={{ maxHeight: 360 }}>
            <table className="data">
              <tbody>
                {list.map((t) => (
                  <tr key={t.id}>
                    <td style={{ width: 30 }}>
                      <input type="checkbox" className="check" checked={sel.has(t.id)} onChange={() => toggle(t.id)} aria-label={`Include ${t.name}`} id={`pe-${t.id}`} />
                    </td>
                    <td>
                      <label htmlFor={`pe-${t.id}`} style={{ cursor: 'pointer' }}>
                        {t.name}
                      </label>
                    </td>
                    <td className="small muted">{CATEGORY_LABELS[t.category]}</td>
                    <td className="small muted">{t.risk} risk</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
        <div className="dialog-foot">
          <button className="btn" onClick={onCancel}>
            Cancel
          </button>
          <button className="btn primary" disabled={!d.name.trim() || !d.tweakIds.length || conflicts.length > 0} onClick={() => onSave({ ...d, name: d.name.trim() })}>
            Save Profile
          </button>
        </div>
      </div>
    </div>
  );
}
