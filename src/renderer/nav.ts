import {
  Cpu,
  Gamepad2,
  Gauge,
  LayoutDashboard,
  MonitorSmartphone,
  Network,
  Settings,
  SlidersHorizontal,
  Waypoints,
  Wrench,
  type LucideIcon,
} from 'lucide-react';
import type { TweakDefinition } from '../engine/types';

export type RouteId = 'dashboard' | 'optimizer' | 'profiles' | 'cpu' | 'lab' | 'gpu' | 'benchmark' | 'network' | 'tools' | 'settings';

export interface NavItem {
  id: RouteId;
  label: string;
  icon: LucideIcon;
  keywords: string;
  description: string;
}

/** Top-level sections, in Ctrl+1 … Ctrl+0 order. */
export const NAV: NavItem[] = [
  { id: 'dashboard', label: 'Overview', icon: LayoutDashboard, keywords: 'home dashboard monitor status', description: 'Live hardware, applied optimizations and recent changes.' },
  { id: 'optimizer', label: 'Optimizer', icon: SlidersHorizontal, keywords: 'tweaks optimize windows services debloat gaming latency storage power usb boot', description: 'Every optimization by area, with its current state, trade-offs and one-click revert.' },
  { id: 'profiles', label: 'Profiles', icon: Gamepad2, keywords: 'gaming profiles preset competitive fps latency balanced debloat custom', description: 'Apply a reviewed set of optimizations, undo it, or restore everything.' },
  { id: 'cpu', label: 'CPU Tuning', icon: Cpu, keywords: 'processor cores clocks topology overclock pbo boost ram memory', description: 'Per-core load and clocks, topology, a CPU benchmark and safe tuning options.' },
  { id: 'lab', label: 'Affinity Lab', icon: Waypoints, keywords: 'gpu affinity cpu sets cores process interrupt smt game', description: 'Measure which CPU cores a game runs best on, and save the result per game.' },
  { id: 'gpu', label: 'GPU', icon: MonitorSmartphone, keywords: 'graphics nvidia amd intel radeon geforce driver', description: 'Adapter telemetry, driver settings and GPU optimizations.' },
  { id: 'benchmark', label: 'Benchmark', icon: Gauge, keywords: 'fps frametime frame time capture compare presentmon csv', description: 'Record real frame times and compare before with after.' },
  { id: 'network', label: 'Network', icon: Network, keywords: 'tcp dns adapter nagle ping wifi ethernet', description: 'Adapters, throughput and network optimizations.' },
  { id: 'tools', label: 'Tools', icon: Wrench, keywords: 'registry bcd startup services diagnostics history', description: 'History, startup apps, services, registry, boot configuration and diagnostics.' },
  { id: 'settings', label: 'Settings', icon: Settings, keywords: 'mode live simulation accent theme dark light glass', description: 'Mode, safety and appearance.' },
];

export const navById = (id: RouteId) => NAV.find((n) => n.id === id) ?? NAV[0]!;

export type AreaId = 'gaming' | 'cpu' | 'gpu' | 'memory' | 'power' | 'background' | 'startup' | 'visual' | 'storage' | 'input' | 'debloat' | 'network' | 'system';

export interface Area {
  id: AreaId;
  label: string;
  description: string;
}

/** Optimizer areas. Network has its own page. */
export const AREAS: Area[] = [
  { id: 'gaming', label: 'Gaming', description: 'Game Mode, capture and fullscreen behavior.' },
  { id: 'cpu', label: 'CPU', description: 'Scheduling, boost, core parking and platform security features.' },
  { id: 'gpu', label: 'GPU', description: 'GPU scheduling, presentation and driver settings.' },
  { id: 'memory', label: 'Memory', description: 'Page file, compression and memory-manager behavior.' },
  { id: 'power', label: 'Power', description: 'Power plans, sleep and link power saving.' },
  { id: 'background', label: 'Background Apps', description: 'Services, tasks and apps that run while you play.' },
  { id: 'startup', label: 'Startup', description: 'What happens between power-on and a ready desktop.' },
  { id: 'visual', label: 'Visual Effects', description: 'Animations, transparency and menu delays.' },
  { id: 'storage', label: 'Storage', description: 'TRIM, file-system behavior and cleanup.' },
  { id: 'input', label: 'Input', description: 'Mouse, keyboard and USB responsiveness.' },
  { id: 'debloat', label: 'Windows Debloat', description: 'Suggestions, telemetry and preinstalled apps.' },
  { id: 'system', label: 'System', description: 'Updates, Explorer, boot options and security hardening.' },
];
const NETWORK_AREA: Area = { id: 'network', label: 'Network', description: 'TCP/IP, DNS and adapter behavior.' };
export const areaById = (id: AreaId): Area => (id === 'network' ? NETWORK_AREA : AREAS.find((a) => a.id === id)!);

const BY_CATEGORY: Partial<Record<TweakDefinition['category'], AreaId>> = {
  gaming: 'gaming', cpu: 'cpu', gpu: 'gpu', ram: 'memory', power: 'power', services: 'background', storage: 'storage', latency: 'input', usb: 'input', debloat: 'debloat', network: 'network', advanced: 'system', boot: 'system',
};
const EXCEPTIONS: Record<string, AreaId> = {
  'ram.disable-application-prelaunch': 'background',
  'ram.disable-chrome-background': 'background',
  'latency.menu-show-delay': 'visual',
  'latency.gpu-msi-mode': 'gpu',
  'latency.mmcss-no-lazy-mode': 'cpu',
  'advanced.defender-scan-cpu-limit': 'background',
  'advanced.defender-low-cpu-priority': 'background',
  'boot.no-startup-app-delay': 'startup',
  'boot.menu-timeout-3s': 'startup',
  'boot.quiet-boot': 'startup',
  'boot.disable-first-logon-animation': 'startup',
  'boot.disable-automatic-repair': 'startup',
  'windows.disable-fast-startup': 'startup',
  'windows.disable-window-animations': 'visual',
  'windows.disable-taskbar-animations': 'visual',
  'windows.disable-transparency': 'visual',
  'windows.menu-show-delay': 'visual',
  'windows.disable-background-apps': 'background',
  'windows.disable-edge-background': 'background',
  'windows.disable-widgets': 'background',
  'windows.disable-news-and-interests': 'background',
  'windows.disable-toast-notifications': 'background',
  'windows.disable-error-reporting': 'background',
  'windows.disable-wer-queue-task': 'background',
  'windows.disable-compatibility-appraiser-task': 'background',
  'windows.defer-feature-updates': 'system',
  'windows.exclude-wu-drivers': 'system',
  'windows.no-auto-reboot-logged-on': 'system',
  'windows.explorer-show-file-extensions': 'system',
  'windows.explorer-open-this-pc': 'system',
  'windows.explorer-hide-recent': 'system',
};

/** The area an optimization is listed under. */
export function areaOf(t: Pick<TweakDefinition, 'id' | 'category'>): AreaId {
  return EXCEPTIONS[t.id] ?? BY_CATEGORY[t.category] ?? 'debloat';
}

export function locationOfArea(a: AreaId): { route: RouteId; sub: string | null } {
  if (a === 'gpu') return { route: 'gpu', sub: null };
  if (a === 'network') return { route: 'network', sub: null };
  return { route: 'optimizer', sub: a };
}

export type ToolId = 'startup' | 'services' | 'registry' | 'bcd' | 'diagnostics' | 'history';
export const TOOL_SECTIONS: { id: ToolId; label: string; keywords: string; description: string }[] = [
  { id: 'history', label: 'History', keywords: 'rollback undo restore changes', description: 'Every change, with one-click rollback.' },
  { id: 'startup', label: 'Startup Apps', keywords: 'autorun run key login apps', description: 'Apps that start at sign-in.' },
  { id: 'services', label: 'Services', keywords: 'service manager startup type', description: 'All Windows services with snapshotted startup-type changes.' },
  { id: 'registry', label: 'Registry', keywords: 'regedit key value', description: 'Browse and edit registry values with snapshots.' },
  { id: 'bcd', label: 'Boot Configuration', keywords: 'bcdedit boot configuration data', description: 'Boot Configuration Data editor.' },
  { id: 'diagnostics', label: 'Diagnostics', keywords: 'logs hardware report health', description: 'Hardware details, health checks and logs.' },
];

export function parseHash(hash: string): { route: RouteId; sub: string | null } {
  const [head = '', sub = null] = hash.replace(/^#\/?/, '').split('/') as [string?, string?];
  if (NAV.some((n) => n.id === head)) return { route: head as RouteId, sub: sub || null };
  if (TOOL_SECTIONS.some((t) => t.id === head)) return { route: 'tools', sub: head };
  if (AREAS.some((a) => a.id === head)) return { route: 'optimizer', sub: head };
  return { route: 'dashboard', sub: null };
}
