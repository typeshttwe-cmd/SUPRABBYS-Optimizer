import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Clock,
  CornerDownLeft,
  FlaskConical,
  Gamepad2,
  Layers,
  MonitorSmartphone,
  RotateCw,
  Search,
  Settings,
  ShieldAlert,
  SlidersHorizontal,
  Stethoscope,
  Wrench,
  Zap,
  Minus,
  Square,
  X,
  type LucideIcon,
} from 'lucide-react';
import type { Profile } from '../../backend/api';
import { NAV, navById } from '../nav';
import { useStore } from '../store';
import { TWEAKS, TWEAK_MAP } from '../tweak-data';
import { byCategoryCount } from '../selectors';
import { buildIndex, loadRecent, prepare, pushRecent, search, type EntryKind, type SearchEntry } from '../search';
import { useMonitor } from '../hooks';
import { api } from '../bridge';
import { requestApply } from '../apply-flow';
import { RiskBadge, StatusIndicator, fmt } from './ui';
import { BUILTIN_PROFILES } from '../../profiles/builtin';
import { isTauri } from '../tauri-bridge';

/** Minimize / maximize / close for the frameless Tauri window. */
function WindowControls() {
  const win = async () => (await import('@tauri-apps/api/window')).getCurrentWindow();
  return (
    <div className="win-controls">
      <button className="win-btn" aria-label="Minimize" onClick={() => void win().then((w) => w.minimize())}>
        <Minus size={15} aria-hidden="true" />
      </button>
      <button className="win-btn" aria-label="Maximize" onClick={() => void win().then((w) => w.toggleMaximize())}>
        <Square size={12} aria-hidden="true" />
      </button>
      <button className="win-btn close" aria-label="Close" onClick={() => void win().then((w) => w.close())}>
        <X size={16} aria-hidden="true" />
      </button>
    </div>
  );
}

function LiveStatus() {
  const samples = useMonitor(2);
  const s = samples.at(-1);
  if (!s) return null;
  const gpuTemp = s.gpu.tempC != null ? ` · ${fmt(s.gpu.tempC, '°')}` : '';
  return (
    <div className="live-status" aria-label="Live system status">
      <span title="CPU utilization">
        <b>CPU</b> {fmt(s.cpu.usage, '%')}
      </span>
      <span title="GPU utilization and temperature">
        <b>GPU</b> {fmt(s.gpu.usage, '%')}
        {gpuTemp}
      </span>
      <span title="Memory in use">
        <b>RAM</b> {fmt(s.ram?.usage ?? null, '%')}
      </span>
    </div>
  );
}

export function Titlebar() {
  const status = useStore((s) => s.status);
  const setPalette = useStore((s) => s.setPalette);
  const navigate = useStore((s) => s.navigate);
  const live = status?.mode === 'live';
  return (
    <header className="titlebar" data-tauri-drag-region>
      <div className="brand" translate="no" data-tauri-drag-region>
        <span className="brand-mark" aria-hidden="true">
          S
        </span>
        SUPRABBYS
      </div>
      <button className="spot-trigger" onClick={() => setPalette(true)} aria-label="Search everything (Ctrl+K)" aria-keyshortcuts="Control+K">
        <Search size={14} aria-hidden="true" />
        <span>Search tweaks, GPU settings, tools…</span>
        <span className="kbd">Ctrl K</span>
      </button>
      <div className="titlebar-right" data-tauri-drag-region>
        <LiveStatus />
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
          {status?.preview ? 'Preview' : live ? 'Live' : 'Simulation'}
        </button>
        <button className="btn ghost icon" aria-label="Settings" title="Settings" onClick={() => navigate('settings')}>
          <Settings size={15} aria-hidden="true" />
        </button>
        {isTauri() ? <WindowControls /> : null}
      </div>
    </header>
  );
}

export function Sidebar() {
  const route = useStore((s) => s.route);
  const navigate = useStore((s) => s.navigate);
  const states = useStore((s) => s.states);
  const detecting = useStore((s) => s.detecting);
  const counts = useMemo(() => byCategoryCount(states), [states]);
  const sectionCount = (cats: string[]) => cats.reduce((a, c) => ({ applied: a.applied + (counts[c as keyof typeof counts]?.applied ?? 0), total: a.total + (counts[c as keyof typeof counts]?.total ?? 0) }), { applied: 0, total: 0 });
  const COUNTS: Partial<Record<string, string[]>> = {
    tweaks: ['gaming', 'latency', 'windows', 'services', 'debloat', 'power', 'storage', 'usb', 'boot', 'advanced'],
    gpu: ['gpu'],
    cpuram: ['cpu', 'ram'],
    network: ['network'],
  };

  return (
    <nav className="sidebar" aria-label="Sections">
      <div className="nav">
        {NAV.map((item) => {
          const Icon = item.icon;
          const cats = COUNTS[item.id];
          const c = cats ? sectionCount(cats) : null;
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
              <Icon size={16} aria-hidden="true" />
              <span className="truncate">{item.label}</span>
              {c && c.total ? (
                <span className="nav-count" title={`${c.applied} of ${c.total} applied`}>
                  {c.applied}/{c.total}
                </span>
              ) : null}
            </a>
          );
        })}
      </div>
      <SidebarFoot detecting={detecting} />
    </nav>
  );
}

function SidebarFoot({ detecting }: { detecting: boolean }) {
  const status = useStore((s) => s.status);
  const hw = useStore((s) => s.hardware);
  return (
    <div className="sidebar-foot small">
      <div className="truncate muted" title={hw?.os.caption}>
        {hw ? `${hw.os.caption.replace('Microsoft ', '')} · ${hw.os.displayVersion || hw.os.build}` : 'Detecting system…'}
      </div>
      <div className="faint">
        {detecting ? 'Scanning tweaks…' : `v${status?.version ?? '—'} · ${TWEAKS.length} tweaks`}
      </div>
    </div>
  );
}

const KIND_ICON: Record<EntryKind, LucideIcon> = {
  page: Layers,
  tool: Wrench,
  tweak: SlidersHorizontal,
  'gpu-setting': MonitorSmartphone,
  diagnostic: Stethoscope,
  profile: Gamepad2,
};
const KIND_LABEL: Record<EntryKind, string> = { page: 'Page', tool: 'Tool', tweak: 'Tweak', 'gpu-setting': 'GPU setting', diagnostic: 'Diagnostic', profile: 'Profile' };

export function CommandPalette() {
  const open = useStore((s) => s.paletteOpen);
  const setPalette = useStore((s) => s.setPalette);
  const navigate = useStore((s) => s.navigate);
  const states = useStore((s) => s.states);
  const busy = useStore((s) => s.busy);
  const simulated = useStore((s) => s.status?.mode !== 'live');
  const [q, setQ] = useState('');
  const [idx, setIdx] = useState(0);
  const [profiles, setProfiles] = useState<Profile[]>(BUILTIN_PROFILES);
  const [recent, setRecent] = useState<string[]>([]);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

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
    if (!open) return;
    setQ('');
    setIdx(0);
    setRecent(loadRecent());
    void api()
      .listProfiles()
      .then(setProfiles)
      .catch(() => undefined);
    requestAnimationFrame(() => inputRef.current?.focus());
  }, [open]);

  const prepared = useMemo(() => prepare(buildIndex(TWEAKS, profiles)), [profiles]);
  const byKey = useMemo(() => new Map(prepared.map((p) => [p.e.key, p.e])), [prepared]);

  const sections = useMemo(() => {
    const query = q.trim();
    if (query) return [{ label: 'Results', items: search(prepared, query, 60) }];
    const rec = recent.map((k) => byKey.get(k)).filter((e): e is SearchEntry => !!e);
    const pages = NAV.map((n) => byKey.get(`page:${n.id}`)!).filter(Boolean);
    return [...(rec.length ? [{ label: 'Recent', items: rec }] : []), { label: 'Go to', items: pages }];
  }, [q, prepared, byKey, recent]);
  const flat = useMemo(() => sections.flatMap((s) => s.items), [sections]);
  const sel = Math.min(idx, Math.max(0, flat.length - 1));
  const current = flat[sel];

  useEffect(() => {
    listRef.current?.querySelector<HTMLElement>(`[data-i="${sel}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [sel]);

  const openEntry = (e: SearchEntry) => {
    pushRecent(e.key);
    setPalette(false);
    navigate(e.route, e.sub ?? null, e.focusId ?? null);
  };
  const canApply = (e: SearchEntry | undefined) => {
    if (!e?.tweakId) return false;
    const st = states[e.tweakId]?.status;
    return st !== undefined && st !== 'Applied' && st !== 'Unsupported' && !busy.has(e.tweakId);
  };
  const applyEntry = async (e: SearchEntry) => {
    if (!canApply(e)) return;
    pushRecent(e.key);
    setPalette(false);
    await requestApply([e.tweakId!]);
  };

  if (!open) return null;
  let i = -1;
  return (
    <div className="spot-overlay" onMouseDown={(e) => e.target === e.currentTarget && setPalette(false)}>
      <div className="spotlight" role="dialog" aria-modal="true" aria-label="Search">
        <div className="spot-input">
          <Search size={17} aria-hidden="true" />
          <input
            ref={inputRef}
            autoFocus
            type="text"
            name="spotlight"
            autoComplete="off"
            spellCheck={false}
            placeholder="Search tweaks, GPU settings, profiles, tools…"
            aria-label="Search"
            role="combobox"
            aria-expanded="true"
            aria-controls="spot-list"
            aria-activedescendant={current ? `spot-${sel}` : undefined}
            value={q}
            onChange={(e) => {
              setQ(e.target.value);
              setIdx(0);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.preventDefault();
                if (q) setQ('');
                else setPalette(false);
              } else if (e.key === 'ArrowDown') {
                e.preventDefault();
                setIdx((x) => (flat.length ? (Math.min(x, flat.length - 1) + 1) % flat.length : 0));
              } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                setIdx((x) => (flat.length ? (Math.min(x, flat.length - 1) - 1 + flat.length) % flat.length : 0));
              } else if (e.key === 'Enter' && current) {
                e.preventDefault();
                if (e.ctrlKey || e.metaKey) void applyEntry(current);
                else openEntry(current);
              }
            }}
          />
          <span className="kbd">Esc</span>
        </div>
        <div className="spot-list" id="spot-list" role="listbox" ref={listRef} aria-label="Results">
          {sections.map((s) => (
            <div key={s.label} role="group" aria-label={s.label}>
              <div className="spot-group">
                {s.label === 'Recent' ? <Clock size={11} aria-hidden="true" /> : null}
                {s.label}
                {s.label === 'Results' ? <span className="faint"> · {s.items.length}</span> : null}
              </div>
              {s.items.map((e) => {
                i++;
                const n = i;
                const Icon = KIND_ICON[e.kind];
                const st = e.tweakId ? states[e.tweakId] : undefined;
                const t = e.tweakId ? TWEAK_MAP.get(e.tweakId) : undefined;
                return (
                  <div
                    key={`${s.label}:${e.key}`}
                    id={`spot-${n}`}
                    data-i={n}
                    role="option"
                    aria-selected={n === sel}
                    className="spot-item"
                    onMouseMove={() => n !== sel && setIdx(n)}
                    onClick={() => openEntry(e)}
                  >
                    <span className="spot-icon">
                      <Icon size={15} aria-hidden="true" />
                    </span>
                    <span className="spot-text">
                      <span className="spot-title truncate">{e.title}</span>
                      <span className="spot-desc truncate">{e.description}</span>
                    </span>
                    <span className="spot-meta">
                      {t ? <StatusIndicator status={st?.status} simulated={simulated} busy={busy.has(t.id)} /> : null}
                      {e.risk && e.risk !== 'Low' ? <RiskBadge risk={e.risk} /> : null}
                      {t?.tags.includes('Anti-cheat caution') ? <span className="badge danger">Anti-cheat</span> : null}
                      <span className="spot-section">{e.kind === 'page' && !e.sub ? KIND_LABEL[e.kind] : e.section}</span>
                    </span>
                  </div>
                );
              })}
            </div>
          ))}
          {flat.length === 0 ? (
            <div className="spot-empty">
              <Search size={22} aria-hidden="true" />
              <strong>No results for “{q}”</strong>
              <span className="small muted">Try a setting name (“HAGS”, “Game DVR”), a category (“network”) or a tool (“registry”).</span>
            </div>
          ) : null}
        </div>
        <div className="spot-foot">
          <span>
            <ArrowUp size={11} aria-hidden="true" />
            <ArrowDown size={11} aria-hidden="true" /> Navigate
          </span>
          <span>
            <CornerDownLeft size={11} aria-hidden="true" /> Open {current ? `· ${navById(current.route).label}` : ''}
          </span>
          {canApply(current) ? (
            <button className="btn sm primary" onClick={() => current && void applyEntry(current)}>
              {simulated ? 'Simulate' : 'Apply'} <span className="kbd on-accent">Ctrl ↵</span>
            </button>
          ) : current?.tweakId && states[current.tweakId]?.status === 'Applied' ? (
            <span className="ok-text">Already applied</span>
          ) : null}
        </div>
      </div>
    </div>
  );
}
