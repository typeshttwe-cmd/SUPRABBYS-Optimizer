import { useCallback, useDeferredValue, useMemo, useState } from 'react';
import { CheckCheck, RotateCcw, Search, Sparkles, X } from 'lucide-react';
import type { TweakDefinition, TweakTag } from '../../engine/types';
import { requestApply, requestRevert } from '../apply-flow';
import { SEARCH_INDEX } from '../tweak-data';
import { useStore } from '../store';
import { confirmDialog } from './confirm';
import { TweakCard } from './TweakCard';
import { EmptyState } from './ui';

type StatusFilter = 'all' | 'applied' | 'not-applied' | 'unsupported';
type SortKey = 'default' | 'name' | 'impact' | 'risk' | 'status';
const IMPACT_RANK: Record<string, number> = { 'Very High': 0, High: 1, Medium: 2, Low: 3, Experimental: 4 };
const RISK_RANK: Record<string, number> = { Low: 0, Moderate: 1, High: 2 };
const STATUS_RANK: Record<string, number> = { Partial: 0, 'Not Applied': 1, Failed: 2, Unknown: 3, Applied: 4, Unsupported: 5 };
const TAG_FILTERS: TweakTag[] = ['Recommended', 'Gaming', 'Latency', 'Privacy', 'Hardware-specific', 'Experimental', 'Advanced'];

export function TweakList({ tweaks, groupBy = 'subcategory' }: { tweaks: TweakDefinition[]; groupBy?: 'subcategory' | 'none' }) {
  const states = useStore((s) => s.states);
  const busy = useStore((s) => s.busy);
  const simulated = useStore((s) => s.settings?.mode !== 'live');
  const [query, setQuery] = useState('');
  const deferredQuery = useDeferredValue(query);
  const [status, setStatus] = useState<StatusFilter>('all');
  const [tags, setTags] = useState<Set<TweakTag>>(new Set());
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [sort, setSort] = useState<SortKey>('default');

  const filtered = useMemo(() => {
    const q = deferredQuery.trim().toLowerCase();
    return tweaks.filter((t) => {
      if (q && !SEARCH_INDEX.get(t.id)!.includes(q)) return false;
      for (const tag of tags) if (!t.tags.includes(tag)) return false;
      const st = states[t.id]?.status;
      if (status === 'applied' && st !== 'Applied') return false;
      if (status === 'not-applied' && (st === 'Applied' || st === 'Unsupported')) return false;
      if (status === 'unsupported' && st !== 'Unsupported') return false;
      return true;
    });
  }, [tweaks, deferredQuery, tags, status, states]);

  const sorted = useMemo(() => {
    if (sort === 'default') return filtered;
    const key = (t: TweakDefinition): number | string =>
      sort === 'name' ? t.name.toLowerCase() : sort === 'impact' ? IMPACT_RANK[t.impact]! : sort === 'risk' ? RISK_RANK[t.risk]! : (STATUS_RANK[states[t.id]?.status ?? 'Unknown'] ?? 3);
    return [...filtered].sort((a, b) => {
      const ka = key(a);
      const kb = key(b);
      return ka < kb ? -1 : ka > kb ? 1 : a.name.localeCompare(b.name);
    });
  }, [filtered, sort, states]);

  const groups = useMemo(() => {
    if (groupBy === 'none' || sort !== 'default') return [['', sorted] as const];
    const m = new Map<string, TweakDefinition[]>();
    for (const t of sorted) m.set(t.subcategory, [...(m.get(t.subcategory) ?? []), t]);
    return [...m.entries()];
  }, [sorted, groupBy, sort]);

  const counts = useMemo(() => {
    let applied = 0;
    let unsupported = 0;
    for (const t of tweaks) {
      const st = states[t.id]?.status;
      if (st === 'Applied') applied++;
      else if (st === 'Unsupported') unsupported++;
    }
    return { applied, unsupported, total: tweaks.length };
  }, [tweaks, states]);

  const onSelect = useCallback((id: string, v: boolean) => {
    setSelected((s) => {
      const n = new Set(s);
      if (v) n.add(id);
      else n.delete(id);
      return n;
    });
  }, []);
  const onApply = useCallback((id: string) => void requestApply([id]), []);
  const onRevert = useCallback((id: string) => void requestRevert(id), []);

  const toggleTag = (tag: TweakTag) =>
    setTags((s) => {
      const n = new Set(s);
      if (n.has(tag)) n.delete(tag);
      else n.add(tag);
      return n;
    });

  const selectRecommended = () => setSelected(new Set(tweaks.filter((t) => t.tags.includes('Recommended') && states[t.id]?.status !== 'Applied' && states[t.id]?.status !== 'Unsupported').map((t) => t.id)));

  const applySelected = async () => {
    if (await requestApply([...selected])) setSelected(new Set());
  };
  const revertSelected = async () => {
    const ids = [...selected].filter((id) => states[id]?.status === 'Applied' || states[id]?.status === 'Partial');
    if (!ids.length) return;
    const ok = await confirmDialog({ title: `Revert ${ids.length} tweak(s)?`, confirmLabel: 'Revert Selected', body: <p>Each tweak is restored from its snapshot (or Windows defaults when none exists).</p> });
    if (!ok) return;
    for (const id of ids) await useStore.getState().revertTweak(id);
    setSelected(new Set());
  };

  return (
    <div>
      <div className="toolbar">
        <div className="search">
          <Search size={14} aria-hidden="true" />
          <input className="input" type="search" name="tweak-search" autoComplete="off" spellCheck={false} placeholder="Filter tweaks…" aria-label="Filter tweaks" value={query} onChange={(e) => setQuery(e.target.value)} />
        </div>
        <select className="select" aria-label="Status filter" value={status} onChange={(e) => setStatus(e.target.value as StatusFilter)}>
          <option value="all">All ({counts.total})</option>
          <option value="applied">Applied ({counts.applied})</option>
          <option value="not-applied">Not applied</option>
          <option value="unsupported">Unsupported ({counts.unsupported})</option>
        </select>
        <select className="select" aria-label="Sort tweaks" value={sort} onChange={(e) => setSort(e.target.value as SortKey)}>
          <option value="default">Sort: Grouped</option>
          <option value="name">Sort: Name</option>
          <option value="impact">Sort: Impact</option>
          <option value="risk">Sort: Risk</option>
          <option value="status">Sort: Status</option>
        </select>
        {TAG_FILTERS.map((tag) => (
          <button key={tag} className="chip" aria-pressed={tags.has(tag)} onClick={() => toggleTag(tag)}>
            {tag}
          </button>
        ))}
        <span className="spacer" />
        <button className="btn sm" onClick={selectRecommended}>
          <Sparkles size={13} aria-hidden="true" /> Select Recommended
        </button>
      </div>

      {filtered.length === 0 ? (
        <div className="card">
          <EmptyState icon={<Search size={22} aria-hidden="true" />} title="No tweaks match these filters">
            Clear the search or filters to see all {tweaks.length} tweaks.
          </EmptyState>
        </div>
      ) : (
        groups.map(([group, list]) => (
          <section key={group || 'all'} aria-label={group || 'Tweaks'}>
            {group ? <h2 className="subcat">{group}</h2> : null}
            <div className="tweak-list">
              {list.map((t) => (
                <TweakCard key={t.id} tweak={t} state={states[t.id]} simulated={simulated} busy={busy.has(t.id)} selected={selected.has(t.id)} onSelect={onSelect} onApply={onApply} onRevert={onRevert} />
              ))}
            </div>
          </section>
        ))
      )}

      {selected.size > 0 ? (
        <div className="bulkbar" role="region" aria-label="Bulk actions">
          <strong className="num">{selected.size} selected</strong>
          <span className="spacer" />
          <button className="btn ghost sm" onClick={() => setSelected(new Set())}>
            <X size={13} aria-hidden="true" /> Clear
          </button>
          <button className="btn sm" onClick={revertSelected}>
            <RotateCcw size={13} aria-hidden="true" /> Revert Selected
          </button>
          <button className="btn primary sm" onClick={applySelected}>
            <CheckCheck size={13} aria-hidden="true" /> {simulated ? 'Simulate Selected' : 'Apply Selected'}
          </button>
        </div>
      ) : null}
    </div>
  );
}
