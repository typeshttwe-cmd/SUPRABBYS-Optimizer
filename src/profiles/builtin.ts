/**
 * Built-in optimization profiles. Each is an explicit, reviewed list of tweak
 * ids (validated by tests: ids exist, no internal conflicts, no irreversible
 * actions). Profiles are starting points — users can copy and customize them.
 */
import type { Profile } from '../backend/api';

const T = '2026-01-01T00:00:00.000Z';

const BASE_GAMING = [
  'cpu.win32-priority-separation',
  'cpu.mmcss-system-responsiveness',
  'cpu.mmcss-games-task',
  'gpu.hags-enable',
  'gpu.windowed-game-optimizations',
  'gaming.enable-game-mode',
  'gaming.disable-game-dvr',
  'gaming.disable-audio-ducking',
  'gaming.hide-gamebar-startup-panel',
  'latency.disable-mouse-acceleration',
  'latency.disable-accessibility-hotkeys',
  'network.tcp-autotuning-normal',
  'network.rss-enable',
  'network.disable-network-throttling',
  'network.delivery-optimization-http-only',
  'storage.trim-enabled',
  'boot.remove-useplatformclock',
  'boot.remove-cpu-memory-limits',
  'advanced.defender-scan-cpu-limit',
  'advanced.defender-low-cpu-priority',
];

/** NVIDIA driver settings (skipped automatically on other GPUs). */
const NV_PERF = ['gpu.nv-power-prefer-max', 'gpu.nv-shader-cache-on'];
const NV_LATENCY = [...NV_PERF, 'gpu.nv-low-latency-on'];

const POWER_PERF = ['power.high-performance-plan', 'cpu.disable-power-throttling', 'cpu.unpark-cores', 'cpu.boost-mode-aggressive', 'cpu.epp-performance', 'usb.selective-suspend-off'];

const BACKGROUND_QUIET = [
  'windows.telemetry-policy-minimum',
  'windows.disable-compatibility-appraiser-task',
  'windows.disable-ceip-tasks',
  'windows.disable-edge-background',
  'windows.disable-start-suggestions',
  'windows.disable-tips-suggestions',
  'services.disable-diagtrack',
  'ram.disable-application-prelaunch',
  'debloat.disable-silent-app-installs',
];

const LATENCY = [
  'latency.mouse-sensitivity-1to1',
  'usb.hub-power-management-off',
  'usb.hid-power-management-off',
  'network.adapter-eee-disable',
  'network.adapter-power-management-off',
  'power.pcie-aspm-off',
  'cpu.min-processor-state-100',
];

export const BUILTIN_PROFILES: Profile[] = [
  {
    id: 'builtin.balanced',
    name: 'Balanced',
    description: 'Low-risk, broadly beneficial settings: gaming defaults, less background telemetry, healthy storage and network defaults. Safe for laptops.',
    builtin: true,
    createdAt: T,
    icon: 'scale',
    tweakIds: [
      'cpu.win32-priority-separation',
      'cpu.mmcss-system-responsiveness',
      'gpu.hags-enable',
      'gpu.windowed-game-optimizations',
      'gaming.enable-game-mode',
      'gaming.disable-game-dvr',
      'latency.disable-accessibility-hotkeys',
      'network.tcp-autotuning-normal',
      'network.rss-enable',
      'network.delivery-optimization-http-only',
      'storage.trim-enabled',
      'storage.scheduled-optimization-enabled',
      'ram.enable-memory-compression',
      'ram.pagefile-system-managed',
      'boot.remove-useplatformclock',
      'boot.remove-cpu-memory-limits',
      'advanced.defender-scan-cpu-limit',
      'gpu.nv-shader-cache-on',
      ...BACKGROUND_QUIET,
    ],
  },
  {
    id: 'builtin.max-fps',
    name: 'Maximum FPS',
    description: 'Prioritizes sustained clocks and frame throughput: high-performance power plan, no CPU throttling or parking, HAGS, and reduced background load.',
    builtin: true,
    createdAt: T,
    icon: 'gauge',
    tweakIds: [...BASE_GAMING, ...POWER_PERF, ...NV_PERF, ...BACKGROUND_QUIET, 'services.disable-sysmain', 'ram.disable-fault-tolerant-heap'],
  },
  {
    id: 'builtin.min-latency',
    name: 'Minimum Input Latency',
    description: 'Removes power-saving transitions on the input and network path (USB, PCIe, NIC, CPU idle floor) and keeps input raw.',
    builtin: true,
    createdAt: T,
    icon: 'mouse-pointer',
    tweakIds: [...BASE_GAMING, ...POWER_PERF, ...NV_LATENCY, ...LATENCY, 'network.adapter-interrupt-moderation-off', 'network.tcp-ack-frequency'],
  },
  {
    id: 'builtin.competitive',
    name: 'Competitive Gaming',
    description: 'Maximum FPS plus the latency path, with notifications and background apps quieted. Desktop-oriented.',
    builtin: true,
    createdAt: T,
    icon: 'crosshair',
    tweakIds: [...BASE_GAMING, ...POWER_PERF, ...NV_LATENCY, ...LATENCY, ...BACKGROUND_QUIET, 'windows.disable-background-apps', 'services.disable-sysmain', 'power.wifi-max-performance', 'power.disk-never-sleep'],
  },
  {
    id: 'builtin.responsiveness',
    name: 'Maximum Responsiveness',
    description: 'Snappier desktop: no menu delay or animations, quiet background, fast startup apps, and performance power settings.',
    builtin: true,
    createdAt: T,
    icon: 'zap',
    tweakIds: [
      'cpu.win32-priority-separation',
      'cpu.disable-power-throttling',
      'cpu.unpark-cores',
      'power.high-performance-plan',
      'latency.menu-show-delay',
      'latency.keyboard-repeat-fast',
      'windows.disable-window-animations',
      'windows.disable-taskbar-animations',
      'windows.disable-transparency',
      'boot.no-startup-app-delay',
      'ram.disable-application-prelaunch',
      ...BACKGROUND_QUIET.filter((x) => x !== 'ram.disable-application-prelaunch'),
      'windows.disable-widgets',
      'windows.disable-bing-search',
    ],
  },
  {
    id: 'builtin.privacy',
    name: 'Privacy & Quiet Background',
    description: 'Telemetry, suggestions, ads and cloud features off. Low performance impact — mainly fewer background wake-ups and network calls.',
    builtin: true,
    createdAt: T,
    icon: 'shield',
    tweakIds: [
      'windows.telemetry-policy-minimum',
      'windows.disable-feedback-prompts',
      'windows.disable-advertising-id',
      'windows.disable-activity-history',
      'windows.disable-tailored-experiences',
      'windows.disable-inking-typing-personalization',
      'windows.disable-compatibility-appraiser-task',
      'windows.disable-ceip-tasks',
      'windows.disable-feedback-tasks',
      'windows.disable-start-suggestions',
      'windows.disable-tips-suggestions',
      'windows.disable-lockscreen-tips',
      'windows.disable-bing-search',
      'windows.disable-search-highlights',
      'windows.disable-widgets',
      'windows.disable-copilot-policy',
      'windows.disable-recall-snapshots',
      'services.disable-diagtrack',
      'services.disable-dmwappushservice',
      'debloat.disable-silent-app-installs',
      'network.llmnr-disable',
      'advanced.disable-remote-assistance',
    ],
  },
];
