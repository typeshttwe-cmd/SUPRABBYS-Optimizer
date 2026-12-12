import { useEffect, useMemo, useRef, useState } from 'react';
import { CornerDownLeft, FlaskConical, RotateCw, Search, ShieldAlert, Zap } from 'lucide-react';
import { ALL_NAV, NAV, type RouteId } from '../nav';
import { useStore } from '../store';
import { CATEGORY_LABELS, SEARCH_INDEX, TWEAKS } from '../tweak-data';
import { byCategoryCount } from '../selectors';

export function Titlebar() {
  const status = useStore((s) => s.status);
  const setPalette = useStore((s) => s.setPalette);
  const navigate = useStore((s) => s.navigate);
  const live = status?.mode === 'live';
  return (
    <div className="titlebar">
      <div className="brand" translate="no">
        <span className="brand-mark" aria-hidden="true">S</span>
        SUPRABBYS
      </div>
      <div className="drag" />
      <button className="cmdk-trigger" onClick={() => setPalette(true)} aria-label="Search tweaks and pages (Ctrl+K)">
        <Search size={13} aria-hidden="true" /> Search tweaks, pages…<span className="kbd">Ctrl K</span>
      </button>
      <div className="drag" />
      {status?.pendingRestart ? (
        <span className="badge warn" title="Some applied changes need a restart to take full effect">
          <RotateCw size={11} aria-hidden="true" /> Restart pending
        </span>
      ) : null}
      {status && !status.isAdmin && !status.preview ? (
        <span className="badge danger" title="Run SUPRABBYS as administrator to apply machine-wide changes">
          <ShieldAlert size={11} aria-hidden="true" /> Not elevated
        </span>
      ) : null}
      <button className={`mode-pill ${live ? 'live' : 'sim'}`} onClick={() => navigate('settings')} title="Execution mode — change in Settings">
        {live ? <Zap size={12} aria-hidden="true" /> : <FlaskConical size={12} aria-hidden="true" />}
        {status?.preview ? 'Preview · demo data' : live ? 'Live mode' : 'Simulation mode'}
      </button>
    </div>
  );
}

export function Sidebar() {
  const route = useStore((s) => s.route);
  const navigate = useStore((s) => s.navigate);
  const states = useStore((s) => s.states);
  const [q, setQ] = useState('');
  const counts = useMemo(() => byCategoryCount(states), [states]);
  const query = q.trim().toLowerCase();
  const groups = NAV.map((g) => ({ ...g, items: g.items.filter((i) => !query || `${i.label} ${i.keywords ?? ''}`.toLowerCase().includes(query)) })).filter((g) => g.items.length);

  return (
    <nav className="sidebar" aria-label="Sections">
      <div className="nav-search">
        <Search size={13} aria-hidden="true" />
        <input type="search" name="nav-search" autoComplete="off" spellCheck={false} placeholder="Jump to section…" aria-label="Filter sections" value={q} onChange={(e) => setQ(e.target.value)} />
      </div>
      <div className="nav">
        {groups.map((g) => (
          <div className="nav-group" key={g.label}>
            <div className="nav-group-label">{g.label}</div>
            {g.items.map((item) => {
              const Icon = item.icon;
              const c = item.category ? counts[item.category] : undefined;
              return (
                <a
                  key={item.id}
                  href={`#/${item.id}`}
                  className="nav-item"
                  aria-current={route === item.id ? 'page' : undefined}
                  onClick={(e) => {
                    if (e.ctrlKey || e.metaKey || e.shiftKey || e.button !== 0) return;
                    e.preventDefault();
                    navigate(item.id);
                  }}
                >
                  <Icon size={15} aria-hidden="true" />
                  {item.label}
                  {c ? (
                    <span className="nav-count" title={`${c.applied} of ${c.total} applied`}>
                      {c.applied}/{c.total}
                    </span>
                  ) : null}
                </a>
              );
            })}
          </div>
        ))}
        {groups.length === 0 ? <div className="small muted" style={{ padding: 12 }}>No section matches “{q}”.</div> : null}
      </div>
      <SidebarFoot />
    </nav>
  );
}

function SidebarFoot() {
  const status = useStore((s) => s.status);
  const hw = useStore((s) => s.hardware);
  return (
    <div className="sidebar-foot small">
      <div className="truncate muted" title={hw?.os.caption}>
        {hw ? `${hw.os.caption.replace('Microsoft ', '')} · ${hw.os.displayVersion || hw.os.build}` : 'Detecting system…'}
      </div>
      <div className="faint">v{status?.version ?? '—'} · {TWEAKS.length} tweaks</div>
    </div>
  );
}

interface PaletteItem {
  key: string;
  label: string;
  hint: string;
  run(): void;
}

export function CommandPalette() {
  const open = useStore((s) => s.paletteOpen);
  const setPalette = useStore((s) => s.setPalette);
  const navigate = useStore((s) => s.navigate);
  const [q, setQ] = useState('');
  const [idx, setIdx] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setPalette(!useStore.getState().paletteOpen);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [setPalette]);

  useEffect(() => {
    if (open) {
      setQ('');
      setIdx(0);
      requestAnimationFrame(() => inputRef.current?.focus());
    }
  }, [open]);

  const items = useMemo<PaletteItem[]>(() => {
    const query = q.trim().toLowerCase();
    const pages: PaletteItem[] = ALL_NAV.filter((n) => !query || `${n.label} ${n.keywords ?? ''}`.toLowerCase().includes(query)).map((n) => ({
      key: `p:${n.id}`,
      label: n.label,
      hint: 'Page',
      run: () => navigate(n.id),
    }));
    if (!query) return pages;
    const tweaks: PaletteItem[] = TWEAKS.filter((t) => SEARCH_INDEX.get(t.id)!.includes(query))
      .slice(0, 30)
      .map((t) => ({
        key: `t:${t.id}`,
        label: t.name,
        hint: CATEGORY_LABELS[t.category],
        run: () => {
          navigate(t.category as RouteId);
          setTimeout(() => document.querySelector(`[aria-label="${CSS.escape(t.name)}"]`)?.scrollIntoView({ block: 'center' }), 120);
        },
      }));
    return [...pages, ...tweaks];
  }, [q, navigate]);

  if (!open) return null;
  const sel = Math.min(idx, Math.max(0, items.length - 1));
  return (
    <div className="overlay" onMouseDown={(e) => e.target === e.currentTarget && setPalette(false)}>
      <div className="dialog cmdk" role="dialog" aria-modal="true" aria-label="Command palette">
        <input
          ref={inputRef}
          type="search"
          name="palette"
          autoComplete="off"
          spellCheck={false}
          placeholder="Search pages and tweaks…"
          aria-label="Search pages and tweaks"
          aria-controls="palette-list"
          aria-activedescendant={items[sel] ? `pal-${sel}` : undefined}
          value={q}
          onChange={(e) => {
            setQ(e.target.value);
            setIdx(0);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Escape') setPalette(false);
            else if (e.key === 'ArrowDown') {
              e.preventDefault();
              setIdx((i) => Math.min(i + 1, items.length - 1));
            } else if (e.key === 'ArrowUp') {
              e.preventDefault();
              setIdx((i) => Math.max(i - 1, 0));
            } else if (e.key === 'Enter' && items[sel]) {
              items[sel].run();
              setPalette(false);
            }
          }}
        />
        <div className="cmdk-list" role="listbox" id="palette-list">
          {items.map((it, i) => (
            <button
              key={it.key}
              id={`pal-${i}`}
              role="option"
              aria-selected={i === sel}
              className="cmdk-item"
              onMouseMove={() => setIdx(i)}
              onClick={() => {
                it.run();
                setPalette(false);
              }}
            >
              <span className="truncate">{it.label}</span>
              <span className="hint">{it.hint}</span>
              {i === sel ? <CornerDownLeft size={12} aria-hidden="true" color="var(--faint)" /> : null}
            </button>
          ))}
          {items.length === 0 ? <div className="empty small">No results for “{q}”.</div> : null}
        </div>
      </div>
    </div>
  );
}
