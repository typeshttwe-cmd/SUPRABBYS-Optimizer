import {
  Activity,
  BarChart3,
  Boxes,
  Cpu,
  Database,
  Gamepad2,
  Gauge,
  HardDrive,
  History,
  LayoutDashboard,
  Layers,
  ListChecks,
  MemoryStick,
  MonitorSmartphone,
  MousePointerClick,
  Network,
  Power,
  Rocket,
  Rows3,
  Settings,
  ShieldCheck,
  Stethoscope,
  Trash2,
  Usb,
  Wrench,
  Zap,
  type LucideIcon,
} from 'lucide-react';
import type { Category } from '../engine/types';

export type RouteId =
  | 'dashboard'
  | 'quick'
  | Category
  | 'startup'
  | 'registry'
  | 'bcd'
  | 'diagnostics'
  | 'benchmark'
  | 'profiles'
  | 'history'
  | 'settings';

export interface NavItem {
  id: RouteId;
  label: string;
  icon: LucideIcon;
  /** Tweak category shown on this page, if any. */
  category?: Category;
  keywords?: string;
  description?: string;
}

export interface NavGroup {
  label: string;
  items: NavItem[];
}

export const NAV: NavGroup[] = [
  {
    label: 'Overview',
    items: [
      { id: 'dashboard', label: 'Dashboard', icon: LayoutDashboard, keywords: 'home monitor overview', description: 'System overview, live monitor and recommendations.' },
      { id: 'quick', label: 'Quick Optimize', icon: Rocket, keywords: 'one click preset apply', description: 'Pick a profile, review every change, apply in one step.' },
    ],
  },
  {
    label: 'Hardware',
    items: [
      { id: 'cpu', label: 'CPU', icon: Cpu, category: 'cpu', keywords: 'processor scheduling parking timer', description: 'Scheduling, power states, core parking, timers and mitigations.' },
      { id: 'gpu', label: 'GPU', icon: MonitorSmartphone, category: 'gpu', keywords: 'graphics nvidia amd intel hags', description: 'GPU scheduling, presentation, driver and vendor-specific settings.' },
      { id: 'ram', label: 'RAM', icon: MemoryStick, category: 'ram', keywords: 'memory paging compression pagefile', description: 'Memory manager, paging file and compression.' },
      { id: 'storage', label: 'Storage', icon: HardDrive, category: 'storage', keywords: 'ssd nvme trim ntfs disk', description: 'TRIM, NTFS behavior, link power and cleanup.' },
      { id: 'usb', label: 'USB & Peripherals', icon: Usb, category: 'usb', keywords: 'usb suspend hid mouse keyboard bluetooth', description: 'Selective suspend and device power management.' },
      { id: 'power', label: 'Power Management', icon: Power, category: 'power', keywords: 'power plan ultimate performance sleep', description: 'Power plans and power-saving behavior.' },
    ],
  },
  {
    label: 'Performance',
    items: [
      { id: 'gaming', label: 'Gaming', icon: Gamepad2, category: 'gaming', keywords: 'game mode dvr game bar fullscreen', description: 'Game Mode, capture, Game Bar and fullscreen behavior.' },
      { id: 'latency', label: 'Input Latency', icon: MousePointerClick, category: 'latency', keywords: 'mouse keyboard acceleration msi interrupt', description: 'Mouse, keyboard, interrupts and responsiveness.' },
      { id: 'network', label: 'Network', icon: Network, category: 'network', keywords: 'tcp dns adapter nagle ping', description: 'TCP/IP, adapter, DNS and background traffic.' },
    ],
  },
  {
    label: 'System',
    items: [
      { id: 'windows', label: 'Windows', icon: Layers, category: 'windows', keywords: 'privacy telemetry visual effects updates', description: 'Telemetry, background features, visual effects and updates.' },
      { id: 'services', label: 'Services', icon: Boxes, category: 'services', keywords: 'service manager startup type', description: 'Curated service tweaks plus a full service manager.' },
      { id: 'debloat', label: 'Debloat', icon: Trash2, category: 'debloat', keywords: 'appx remove apps bloat', description: 'Preinstalled apps and consumer features.' },
      { id: 'boot', label: 'Boot', icon: Zap, category: 'boot', keywords: 'bcd boot timer hpet', description: 'Boot configuration, timers and startup behavior.' },
      { id: 'startup', label: 'Startup Manager', icon: ListChecks, keywords: 'autorun run key login apps', description: 'Apps that start at sign-in.' },
    ],
  },
  {
    label: 'Tools',
    items: [
      { id: 'registry', label: 'Registry', icon: Database, keywords: 'regedit key value', description: 'Browse and edit registry values with snapshots.' },
      { id: 'bcd', label: 'BCD', icon: Rows3, keywords: 'bcdedit boot configuration data', description: 'Boot Configuration Data editor.' },
      { id: 'advanced', label: 'Advanced Tweaks', icon: Wrench, category: 'advanced', keywords: 'defender powershell crash dump security', description: 'Security hardening, crash handling and shell configuration.' },
      { id: 'diagnostics', label: 'Diagnostics', icon: Stethoscope, keywords: 'logs hardware report health', description: 'Hardware details, health checks and logs.' },
      { id: 'benchmark', label: 'Benchmarking', icon: BarChart3, keywords: 'fps presentmon frametime compare', description: 'Frame-time capture, baselines and comparisons.' },
    ],
  },
  {
    label: 'Manage',
    items: [
      { id: 'profiles', label: 'Profiles', icon: Gauge, keywords: 'preset competitive fps latency', description: 'Built-in and custom optimization profiles.' },
      { id: 'history', label: 'History', icon: History, keywords: 'rollback undo restore', description: 'Every change, with one-click rollback.' },
      { id: 'settings', label: 'Settings', icon: Settings, keywords: 'mode live simulation accent', description: 'Execution mode, safety and appearance.' },
    ],
  },
];

export const ALL_NAV: NavItem[] = NAV.flatMap((g) => g.items);
export const navById = (id: RouteId) => ALL_NAV.find((n) => n.id === id) ?? ALL_NAV[0]!;
export const ShieldIcon = ShieldCheck;
export const ActivityIcon = Activity;
