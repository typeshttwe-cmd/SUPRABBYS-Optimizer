import type { Category, TweakDefinition } from '../engine/types';
import advanced from './advanced';
import boot from './boot';
import cpu from './cpu';
import debloat from './debloat';
import gaming from './gaming';
import gpu from './gpu';
import latency from './latency';
import network from './network';
import nvidia from './nvidia';
import power from './power';
import ram from './ram';
import services from './services';
import storage from './storage';
import usb from './usb';
import windows from './windows';

export const TWEAKS: TweakDefinition[] = [
  ...cpu,
  ...gpu,
  ...nvidia,
  ...ram,
  ...gaming,
  ...latency,
  ...network,
  ...windows,
  ...services,
  ...debloat,
  ...storage,
  ...boot,
  ...usb,
  ...power,
  ...advanced,
];

export const CATEGORY_LABELS: Record<Category, string> = {
  cpu: 'CPU',
  gpu: 'GPU',
  ram: 'RAM',
  gaming: 'Gaming',
  latency: 'Input Latency',
  network: 'Network',
  windows: 'Windows',
  services: 'Services',
  debloat: 'Debloat',
  storage: 'Storage',
  boot: 'Boot',
  usb: 'USB & Peripherals',
  power: 'Power Management',
  advanced: 'Advanced Tweaks',
};

export const byCategory = (c: Category) => TWEAKS.filter((t) => t.category === c);
