/**
 * Spotlight search index and ranking. Pure functions (no React, no store) so
 * the ranking is unit-tested. Every entry points at something real: a page, a
 * tweak, an NVIDIA driver setting, a GPU diagnostic, a profile or a tool.
 */
import type { Category, Risk, TweakDefinition } from '../engine/types';
import type { Profile } from '../backend/api';
import { NAV, TOOL_SECTIONS, TWEAK_SECTIONS, locationOfCategory, type RouteId } from './nav';

export type EntryKind = 'page' | 'tweak' | 'gpu-setting' | 'diagnostic' | 'profile' | 'tool';

export interface SearchEntry {
  key: string;
  kind: EntryKind;
  title: string;
  description: string;
  /** Category / section label shown on the right. */
  section: string;
  route: RouteId;
  sub?: string | null;
  /** DOM id to scroll to and highlight after navigating. */
  focusId?: string;
  tweakId?: string;
  risk?: Risk;
  category?: Category;
  /** Extra searchable text: keywords, technical details, aliases. */
  keywords: string;
}

/**
 * Common names, abbreviations and misspellings → phrases they stand for. An
 * entry whose text contains one of the phrases also matches the alias.
 */
export const ALIASES: Record<string, string[]> = {
  hags: ['hardware-accelerated gpu scheduling', 'hwschmode', 'gpu scheduling'],
  dvr: ['game dvr', 'background recording', 'game capture'],
  gamebar: ['game bar'],
  rebar: ['resizable bar', 'bar1'],
  sam: ['resizable bar'],
  'smart access memory': ['resizable bar'],
  vsync: ['vertical sync'],
  'v-sync': ['vertical sync'],
  ull: ['low latency mode'],
  'ultra low latency': ['low latency mode'],
  'nvidia low latency': ['low latency mode'],
  'pre-rendered frames': ['low latency mode'],
  'mouse acceleration': ['enhance pointer precision', 'mouse acceleration'],
  'pointer precision': ['mouse acceleration'],
  epp: ['enhance pointer precision', 'energy performance preference'],
  nagle: ['tcp ack', 'tcpackfrequency', 'tcpnodelay', 'nagle'],
  ping: ['network', 'latency', 'tcp'],
  'power plan': ['power plan', 'high performance plan', 'ultimate performance'],
  'ultimate performance': ['ultimate performance'],
  superfetch: ['sysmain'],
  prefetch: ['sysmain', 'prefetch'],
  'core isolation': ['memory integrity', 'hvci'],
  vbs: ['virtualization-based security', 'memory integrity', 'hypervisor'],
  hvci: ['memory integrity'],
  'shader cache': ['shader cache', 'shader'],
  'network optimization': ['tcp', 'network throttling', 'rss', 'autotuning'],
  'texture filtering': ['texture filtering'],
  'power management': ['power management mode', 'prefer maximum performance'],
  telemetry: ['telemetry', 'diagnostic data', 'ceip'],
  bloat: ['debloat', 'appx'],
  fps: ['frame rate', 'max frame rate', 'benchmark'],
  'frame cap': ['max frame rate'],
  timer: ['timer resolution', 'hpet', 'useplatformclock'],
  hpet: ['useplatformclock', 'platform clock'],
  mpo: ['multiplane overlay'],
  msi: ['message signaled interrupts'],
  'fullscreen optimizations': ['fullscreen optimization', 'fso'],
  fso: ['fullscreen optimization'],
  'game mode': ['game mode'],
  undo: ['history', 'rollback'],
  rollback: ['history', 'revert'],
  restore: ['history', 'restore point', 'rollback'],
};

/** NVIDIA driver settings shown on the GPU page (names as in NvApiDriverSettings.h / the Control Panel). */
const NV_SETTINGS: { key: string; title: string; description: string; keywords: string }[] = [
  { key: 'powerManagement', title: 'NVIDIA Power Management Mode', description: 'Driver power state while a 3D application runs (Normal, Adaptive, Prefer maximum performance).', keywords: 'power management mode prefer maximum performance pstate nvidia control panel' },
  { key: 'lowLatency', title: 'NVIDIA Low Latency Mode', description: 'Maximum pre-rendered frames: Off or On (1 queued frame).', keywords: 'low latency mode pre-rendered frames render queue nvidia reflex' },
  { key: 'shaderCache', title: 'NVIDIA Shader Cache', description: 'Store compiled shaders on disk to avoid recompilation stutter.', keywords: 'shader cache disk compilation stutter nvidia' },
  { key: 'textureQuality', title: 'NVIDIA Texture Filtering Quality', description: 'Texture filtering - Quality: High quality, Quality, Performance, High performance.', keywords: 'texture filtering quality anisotropic nvidia' },
  { key: 'threadedOptimization', title: 'NVIDIA Threaded Optimization', description: 'OpenGL driver worker thread: Auto, On or Off.', keywords: 'threaded optimization opengl nvidia' },
  { key: 'vsync', title: 'NVIDIA Vertical Sync', description: 'Force V-Sync on or off, or let the application decide.', keywords: 'vertical sync tearing nvidia' },
  { key: 'maxFrameRate', title: 'NVIDIA Max Frame Rate', description: 'Driver-level frame-rate cap (frames per second).', keywords: 'max frame rate fps cap limiter nvidia' },
];

const GPU_DIAGNOSTICS: { key: string; title: string; description: string; keywords: string }[] = [
  { key: 'gpu-telemetry', title: 'GPU Live Telemetry', description: 'Utilization, temperature, clocks, VRAM, power and fan speed.', keywords: 'gpu temperature usage clock vram power fan monitor nvml' },
  { key: 'gpu-hags', title: 'Hardware-Accelerated GPU Scheduling status', description: 'Current HAGS setting (HwSchMode) and whether a restart is pending.', keywords: 'hags hardware-accelerated gpu scheduling hwschmode' },
  { key: 'gpu-rebar', title: 'Resizable BAR detection', description: 'Whether the CPU can map all of the GPU memory (BAR1 aperture size).', keywords: 'resizable bar rebar smart access memory bar1' },
  { key: 'gpu-driver', title: 'GPU driver diagnostics', description: 'Driver version, NVAPI / NVML availability and PCIe link.', keywords: 'driver version nvapi nvml pcie link diagnostics' },
];

const TWEAK_SECTION_LABEL = new Map<string, string>(TWEAK_SECTIONS.map((t) => [t.id, t.label]));
export function sectionLabel(c: Category): string {
  return c === 'gpu' ? 'GPU' : c === 'cpu' ? 'CPU' : c === 'ram' ? 'Memory' : c === 'network' ? 'Network' : (TWEAK_SECTION_LABEL.get(c) ?? c);
}

export function buildIndex(tweaks: TweakDefinition[], profiles: Profile[]): SearchEntry[] {
  const out: SearchEntry[] = [];
  for (const n of NAV) out.push({ key: `page:${n.id}`, kind: 'page', title: n.label, description: n.description, section: 'Page', route: n.id, keywords: n.keywords });
  for (const s of TWEAK_SECTIONS)
    out.push({ key: `page:tweaks/${s.id}`, kind: 'page', title: `${s.label} Tweaks`, description: s.description, section: 'Windows Tweaks', route: 'tweaks', sub: s.id, keywords: s.id });
  for (const t of TOOL_SECTIONS)
    out.push({ key: `tool:${t.id}`, kind: 'tool', title: t.label, description: t.description, section: 'Tools', route: 'tools', sub: t.id, keywords: t.keywords });
  out.push({ key: 'page:cpuram/cpu', kind: 'page', title: 'CPU Tweaks', description: 'Scheduling, power states, core parking, timers and mitigations.', section: 'CPU & RAM', route: 'cpuram', sub: 'cpu', keywords: 'processor' });
  out.push({ key: 'page:cpuram/ram', kind: 'page', title: 'Memory Tweaks', description: 'Memory manager, paging file and compression.', section: 'CPU & RAM', route: 'cpuram', sub: 'ram', keywords: 'ram memory paging pagefile compression' });
  for (const s of NV_SETTINGS)
    out.push({ key: `nv:${s.key}`, kind: 'gpu-setting', title: s.title, description: s.description, section: 'GPU · NVIDIA Driver', route: 'gpu', focusId: `nv-${s.key}`, keywords: s.keywords });
  for (const d of GPU_DIAGNOSTICS)
    out.push({ key: `diag:${d.key}`, kind: 'diagnostic', title: d.title, description: d.description, section: 'GPU · Diagnostics', route: 'gpu', focusId: d.key, keywords: d.keywords });
  for (const p of profiles)
    out.push({ key: `profile:${p.id}`, kind: 'profile', title: `${p.name} profile`, description: p.description, section: 'Gaming Profiles', route: 'profiles', focusId: `profile-${p.id}`, keywords: `profile preset ${p.builtin ? 'built-in' : 'custom'}` });
  for (const t of tweaks) {
    const loc = locationOfCategory(t.category);
    out.push({
      key: `tweak:${t.id}`,
      kind: 'tweak',
      title: t.name,
      description: t.description,
      section: sectionLabel(t.category),
      route: loc.route,
      sub: loc.sub ?? null,
      focusId: `tweak-${t.id}`,
      tweakId: t.id,
      risk: t.risk,
      category: t.category,
      keywords: `${t.subcategory} ${t.tags.join(' ')} ${t.technical} ${t.id.replace(/[.-]/g, ' ')}`,
    });
  }
  // Attach aliases: an entry matching any phrase of an alias becomes findable by the alias.
  for (const e of out) {
    const hay = norm(`${e.title} ${e.description} ${e.keywords}`);
    const extra = Object.entries(ALIASES)
      .filter(([, phrases]) => phrases.some((p) => hay.includes(p)))
      .map(([alias]) => alias);
    if (extra.length) e.keywords += ` ${extra.join(' ')}`;
  }
  return out;
}

export function norm(s: string): string {
  return s
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9+\- ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Edit distance with adjacent transpositions (optimal string alignment), capped at `max`. */
function editDistance(a: string, b: string, max: number): number {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  const d: number[][] = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array<number>(b.length).fill(0)]);
  for (let j = 0; j <= b.length; j++) d[0]![j] = j;
  for (let i = 1; i <= a.length; i++) {
    let rowMin = Infinity;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let v = Math.min(d[i - 1]![j]! + 1, d[i]![j - 1]! + 1, d[i - 1]![j - 1]! + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) v = Math.min(v, d[i - 2]![j - 2]! + 1);
      d[i]![j] = v;
      rowMin = Math.min(rowMin, v);
    }
    if (rowMin > max) return max + 1;
  }
  return d[a.length]![b.length]!;
}

/** Characters of `q` appear in order in `s` (fuzzy "acronym" match). */
function isSubsequence(q: string, s: string): boolean {
  let i = 0;
  for (const c of s) if (c === q[i] && ++i === q.length) return true;
  return q.length === 0;
}

interface Prepared {
  e: SearchEntry;
  title: string;
  titleWords: string[];
  desc: string;
  keys: string;
  section: string;
}

export function prepare(entries: SearchEntry[]): Prepared[] {
  return entries.map((e) => {
    const title = norm(e.title);
    return { e, title, titleWords: title.split(' '), desc: norm(e.description), keys: norm(e.keywords), section: norm(e.section) };
  });
}

const KIND_BOOST: Record<EntryKind, number> = { page: 6, tool: 4, 'gpu-setting': 3, diagnostic: 2, profile: 3, tweak: 0 };

function scoreToken(p: Prepared, tok: string): number {
  if (p.titleWords.some((w) => w === tok)) return 30;
  if (p.titleWords.some((w) => w.startsWith(tok))) return 22;
  if (p.title.includes(tok)) return 16;
  if (p.keys.split(' ').includes(tok)) return 12;
  if (p.section.includes(tok)) return 9;
  if (p.keys.includes(tok)) return 8;
  if (p.desc.includes(tok)) return 6;
  if (tok.length >= 4) {
    const max = tok.length >= 7 ? 2 : 1;
    if (p.titleWords.some((w) => w.length >= 3 && (editDistance(tok, w, max) <= max || editDistance(tok, w.slice(0, tok.length), max) <= max))) return 7;
  }
  return 0;
}

/** Rank entries for `query`. Empty query → no results (the UI shows recents and sections). */
export function search(prepared: Prepared[], query: string, limit = 50): SearchEntry[] {
  const q = norm(query);
  if (!q) return [];
  const tokens = q.split(' ');
  const scored: { e: SearchEntry; s: number }[] = [];
  for (const p of prepared) {
    let total = 0;
    let ok = true;
    for (const t of tokens) {
      const s = scoreToken(p, t);
      if (!s) {
        ok = false;
        break;
      }
      total += s;
    }
    // Whole-phrase bonuses.
    if (ok) {
      if (p.title === q) total += 60;
      else if (p.title.startsWith(q)) total += 30;
      else if (p.title.includes(q)) total += 18;
      else if (p.keys.includes(q)) total += 10;
    } else if (tokens.length === 1 && q.length >= 3 && isSubsequence(q, p.title.replace(/ /g, ''))) {
      // "gdvr" → "Disable Game DVR"
      ok = true;
      total = 4;
    }
    if (ok) scored.push({ e: p.e, s: total + KIND_BOOST[p.e.kind] - p.title.length / 40 });
  }
  scored.sort((a, b) => b.s - a.s);
  return scored.slice(0, limit).map((x) => x.e);
}

// ─────────── recent searches ───────────
const RECENT_KEY = 'suprabbys.spotlight.recent';
export function loadRecent(): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(RECENT_KEY) ?? '[]');
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').slice(0, 8) : [];
  } catch {
    return [];
  }
}
export function pushRecent(key: string) {
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify([key, ...loadRecent().filter((k) => k !== key)].slice(0, 8)));
  } catch {
    /* storage unavailable: recents are a convenience */
  }
}
