import { useDeferredValue, useEffect, useMemo, useState } from 'react';
import { Copy, Download, GitCompare, ListChecks, Pencil, Play, Plus, RotateCcw, Trash2, Undo2, Upload } from 'lucide-react';
import type { Profile } from '../../backend/api';
import { findConflicts } from '../../engine/conflicts';
import { api } from '../bridge';
import { useAsync } from '../hooks';
import { requestApply } from '../apply-flow';
import { useStore } from '../store';
import { SEARCH_INDEX, TWEAKS, TWEAK_MAP } from '../tweak-data';
import { confirmDialog } from '../components/confirm';
import { dtf, PageHead, StatusIndicator, Switch } from '../components/ui';
import { ProfileIcon } from '../components/ProfileIcon';
import { refreshLastProfile, restoreDefaults, undoLastProfile, useLastProfile } from '../profile-actions';
import { insightOf } from '../../tweaks/insights';
import { areaById, areaOf } from '../nav';

type Draft = { id: string; name: string; description: string; tweakIds: string[] };

export default function ProfilesPage() {
  const { data, reload } = useAsync(() => api().listProfiles());
  const toast = useStore((s) => s.toast);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [compare, setCompare] = useState<string[]>([]);
  const [inspect, setInspect] = useState<string | null>(null);
  const last = useLastProfile((s) => s.run);
  useEffect(() => void refreshLastProfile(), []);

  const applyProfile = async (p: Profile, ids = p.tweakIds) => {
    if (await requestApply(ids, { id: p.id, name: p.name })) await refreshLastProfile();
  };
  const custom = (from?: Profile, ids = from?.tweakIds ?? []): Draft => ({ id: `custom-${Date.now().toString(36)}`, name: from ? `${from.name} (custom)` : 'My profile', description: from?.description ?? '', tweakIds: [...ids] });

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
        title="Profiles"
        description="A profile is a set of Windows and GPU settings. You see every change before it is applied, and one click takes it back. Profiles do not promise a specific FPS gain, so measure before and after."
        actions={
          <>
            <button className="btn" onClick={() => void run(() => api().importProfile(), 'Profile imported')}>
              <Upload size={13} aria-hidden="true" /> Import
            </button>
            <button className="btn primary" onClick={() => setDraft(custom())}>
              <Plus size={13} aria-hidden="true" /> New Custom Profile
            </button>
          </>
        }
      />

      <div className="card row" style={{ padding: '12px 16px', marginBottom: 14 }}>
        <div style={{ minWidth: 0 }}>
          <strong>{last ? `Last applied: ${last.name}` : 'No profile applied'}</strong>
          <div className="small muted num">{last ? `${dtf.format(new Date(last.at))}, ${last.count} ${last.count === 1 ? 'setting' : 'settings'} changed${last.simulated ? ' (simulated)' : ''}` : 'Your settings are saved before a profile changes them.'}</div>
        </div>
        <span className="spacer" />
        <button className="btn" disabled={!last} onClick={() => void undoLastProfile()}>
          <RotateCcw size={13} aria-hidden="true" /> Undo Last Profile
        </button>
        <button className="btn" onClick={() => void restoreDefaults()}>
          <Undo2 size={13} aria-hidden="true" /> Restore Defaults
        </button>
      </div>

      {compare.length === 2 && data ? <CompareView a={data.find((p) => p.id === compare[0])!} b={data.find((p) => p.id === compare[1])!} onClose={() => setCompare([])} /> : null}

      {inspect && data?.find((p) => p.id === inspect) ? <ProfileInspect key={inspect} p={data.find((p) => p.id === inspect)!} onClose={() => setInspect(null)} onApply={(p, ids) => void applyProfile(p, ids)} onSave={(p, ids) => setDraft(custom(p, ids))} /> : null}

      <div className="grid c3">
        {(data ?? []).map((p) => (
          <article key={p.id} aria-label={p.name} id={`profile-${p.id}`} className={`card profile-card${last?.profileId === p.id ? ' active' : ''}`}>
            <h3>
              <ProfileIcon icon={p.icon} />
              <span className="truncate">{p.name}</span>
              {last?.profileId === p.id ? <span className="badge accent">Applied</span> : !p.builtin ? <span className="badge outline">Custom</span> : null}
            </h3>
            <p>{p.description || <span className="faint">No description.</span>}</p>
            <ProfileSummary p={p} />
            <div className="row wrap" style={{ marginTop: 4 }}>
              <button className="btn sm primary" onClick={() => void applyProfile(p)}>
                <Play size={12} aria-hidden="true" /> Apply
              </button>
              <button className="btn sm" aria-expanded={inspect === p.id} onClick={() => setInspect(inspect === p.id ? null : p.id)}>
                <ListChecks size={12} aria-hidden="true" /> Choose Settings
              </button>
              {p.builtin ? (
                <button className="btn sm" onClick={() => setDraft(custom(p))}>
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
                    if (await confirmDialog({ title: `Delete “${p.name}”?`, tone: 'danger', confirmLabel: 'Delete Profile', body: <p>This removes the profile definition only. Settings it already changed stay as they are and can be reverted from History.</p> }))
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

/** Every setting of a profile with its own switch. */
function ProfileInspect({ p, onClose, onApply, onSave }: { p: Profile; onClose(): void; onApply(p: Profile, ids: string[]): void; onSave(p: Profile, ids: string[]): void }) {
  const states = useStore((s) => s.states);
  const simulated = useStore((s) => s.settings?.mode !== 'live');
  const [on, setOn] = useState(() => new Set(p.tweakIds));
  const all = [...p.tweakIds, ...(p.optionalIds ?? [])];
  const usable = all.filter((id) => states[id]?.status !== 'Unsupported');
  const groups: [string, string[]][] = [
    ['Windows', usable.filter((id) => !isGpu(id) && p.tweakIds.includes(id))],
    ['GPU', usable.filter((id) => isGpu(id) && p.tweakIds.includes(id))],
    ['Optional, off by default', usable.filter((id) => !p.tweakIds.includes(id))],
    ['Not supported on this PC', all.filter((id) => states[id]?.status === 'Unsupported')],
  ];
  const ids = usable.filter((id) => on.has(id));
  const todo = ids.filter((id) => states[id]?.status !== 'Applied');
  const toggle = (id: string, v: boolean) => setOn((s) => new Set(v ? [...s, id] : [...s].filter((x) => x !== id)));
  return (
    <section className="card" style={{ marginBottom: 16 }} aria-labelledby="inspect-head">
      <div className="card-head">
        <h2 id="inspect-head">{p.name}: what changes</h2>
        <span className="sub num">
          {ids.length} on, {todo.length} would change
        </span>
        <div className="right">
          <button className="btn ghost sm" onClick={onClose}>
            Close
          </button>
          <button className="btn sm" disabled={!ids.length} onClick={() => onSave(p, ids)}>
            Save as Custom
          </button>
          <button className="btn sm primary" disabled={!todo.length} onClick={() => onApply(p, ids)}>
            <Play size={12} aria-hidden="true" /> Review and Apply
          </button>
        </div>
      </div>
      <div style={{ maxHeight: 460, overflowY: 'auto' }}>
        {groups
          .filter(([, list]) => list.length)
          .map(([label, list]) => (
            <div key={label}>
              <div className="small muted" style={{ padding: '14px 16px 4px' }}>
                {label} <span className="num">({list.length})</span>
              </div>
              {list.map((id) => {
                const t = TWEAK_MAP.get(id);
                const st = states[id];
                const off = st?.status === 'Unsupported';
                return (
                  <div className="pick" key={id}>
                    <Switch checked={!off && on.has(id)} disabled={off} label={`Include ${t?.name ?? id}`} onChange={(v) => toggle(id, v)} />
                    <span style={{ fontWeight: 550 }}>
                      {t?.name ?? id}
                      {t?.tags.includes('Irreversible') ? <span className="badge danger" style={{ marginLeft: 8 }}>Cannot be undone</span> : null}
                    </span>
                    <span className="small muted">{off ? st?.compatibilityReason : `${insightOf(id)?.benefit} Side effects: ${insightOf(id)?.sideEffect}`}</span>
                    <span className="status">
                      <StatusIndicator status={st?.status} simulated={simulated} />
                    </span>
                  </div>
                );
              })}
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
            <input className="input" type="search" name="profile-tweak-search" autoComplete="off" spellCheck={false} placeholder="Search optimizations to add…" aria-label="Search optimizations" value={q} onChange={(e) => setQ(e.target.value)} style={{ flex: 1 }} />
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
                    <td className="small muted">{areaById(areaOf(t)).label}</td>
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
