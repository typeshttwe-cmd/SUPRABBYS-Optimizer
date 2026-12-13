import {
  Cpu,
  Gamepad2,
  LayoutDashboard,
  Layers,
  MonitorSmartphone,
  Network,
  Settings,
  Wrench,
  type LucideIcon,
} from 'lucide-react';
import type { Category } from '../engine/types';

/** The eight top-level sections. */
export type RouteId = 'dashboard' | 'tweaks' | 'gpu' | 'cpuram' | 'profiles' | 'network' | 'tools' | 'settings';

export interface NavItem {
  id: RouteId;
  label: string;
  icon: LucideIcon;
  keywords: string;
  description: string;
}

export const NAV: NavItem[] = [
  { id: 'dashboard', label: 'Dashboard', icon: LayoutDashboard, keywords: 'home overview monitor status', description: 'System overview, live telemetry and quick access.' },
  { id: 'tweaks', label: 'Windows Tweaks', icon: Layers, keywords: 'tweaks optimize windows services debloat gaming latency storage power usb boot', description: 'Every Windows tweak by category, with search, filters and one-click rollback.' },
  { id: 'gpu', label: 'GPU', icon: MonitorSmartphone, keywords: 'graphics nvidia amd intel radeon geforce driver', description: 'Adapter telemetry, diagnostics, NVIDIA driver settings and GPU tweaks.' },
  { id: 'cpuram', label: 'CPU & RAM', icon: Cpu, keywords: 'processor memory scheduling parking paging', description: 'Processor and memory details, live load and CPU / memory tweaks.' },
  { id: 'profiles', label: 'Gaming Profiles', icon: Gamepad2, keywords: 'profiles preset competitive fps latency balanced', description: 'Combined Windows and GPU profiles — inspect, apply, switch and restore.' },
  { id: 'network', label: 'Network', icon: Network, keywords: 'tcp dns adapter nagle ping wifi ethernet', description: 'Adapters and TCP/IP, DNS and background-traffic tweaks.' },
  { id: 'tools', label: 'Tools', icon: Wrench, keywords: 'registry bcd startup services diagnostics benchmark history', description: 'Startup, services, registry, BCD, diagnostics, benchmarking and history.' },
  { id: 'settings', label: 'Settings', icon: Settings, keywords: 'mode live simulation accent', description: 'Execution mode, safety and appearance.' },
];

export const navById = (id: RouteId) => NAV.find((n) => n.id === id) ?? NAV[0]!;

/** Windows Tweaks sub-sections (tweak categories that are not on a hardware page). */
export const TWEAK_SECTIONS: { id: Category; label: string; description: string }[] = [
  { id: 'gaming', label: 'Gaming', description: 'Game Mode, capture, Game Bar and fullscreen behavior.' },
  { id: 'latency', label: 'Input Latency', description: 'Mouse, keyboard, interrupts and responsiveness.' },
  { id: 'windows', label: 'Windows', description: 'Telemetry, background features, visual effects and updates.' },
  { id: 'services', label: 'Services', description: 'Curated service tweaks plus a full service manager.' },
  { id: 'debloat', label: 'Debloat', description: 'Preinstalled apps and consumer features.' },
  { id: 'power', label: 'Power', description: 'Power plans and power-saving behavior.' },
  { id: 'storage', label: 'Storage', description: 'TRIM, NTFS behavior, link power and cleanup.' },
  { id: 'usb', label: 'USB & Peripherals', description: 'Selective suspend and device power management.' },
  { id: 'boot', label: 'Boot', description: 'Boot configuration, timers and startup behavior.' },
  { id: 'advanced', label: 'Advanced', description: 'Security hardening, crash handling and shell configuration.' },
];

export type ToolId = 'startup' | 'services' | 'registry' | 'bcd' | 'diagnostics' | 'benchmark' | 'history';
export const TOOL_SECTIONS: { id: ToolId; label: string; keywords: string; description: string }[] = [
  { id: 'history', label: 'History', keywords: 'rollback undo restore changes', description: 'Every change, with one-click rollback.' },
  { id: 'startup', label: 'Startup Apps', keywords: 'autorun run key login apps', description: 'Apps that start at sign-in.' },
  { id: 'services', label: 'Services', keywords: 'service manager startup type', description: 'All Windows services with snapshotted startup-type changes.' },
  { id: 'registry', label: 'Registry', keywords: 'regedit key value', description: 'Browse and edit registry values with snapshots.' },
  { id: 'bcd', label: 'Boot Configuration', keywords: 'bcdedit boot configuration data', description: 'Boot Configuration Data editor.' },
  { id: 'diagnostics', label: 'Diagnostics', keywords: 'logs hardware report health', description: 'Hardware details, health checks and logs.' },
  { id: 'benchmark', label: 'Benchmarking', keywords: 'fps presentmon frametime compare', description: 'Frame-time capture, baselines and comparisons.' },
];

/** Where a tweak category lives in the navigation. */
export function locationOfCategory(c: Category): { route: RouteId; sub?: string } {
  if (c === 'gpu') return { route: 'gpu' };
  if (c === 'cpu' || c === 'ram') return { route: 'cpuram', sub: c };
  if (c === 'network') return { route: 'network' };
  return { route: 'tweaks', sub: c };
}

/** Legacy single-level routes (#/cpu, #/history …) map onto the new sections. */
export function parseHash(hash: string): { route: RouteId; sub: string | null } {
  const [head = '', sub = null] = hash.replace(/^#\/?/, '').split('/') as [string?, string?];
  if (NAV.some((n) => n.id === head)) return { route: head as RouteId, sub: sub || null };
  if (TOOL_SECTIONS.some((t) => t.id === head)) return { route: 'tools', sub: head };
  if (head === 'quick') return { route: 'profiles', sub: null };
  const cat = TWEAK_SECTIONS.find((t) => t.id === head)?.id ?? (['cpu', 'ram', 'gpu', 'network'].includes(head) ? (head as Category) : null);
  if (cat) {
    const loc = locationOfCategory(cat);
    return { route: loc.route, sub: loc.sub ?? null };
  }
  return { route: 'dashboard', sub: null };
}
