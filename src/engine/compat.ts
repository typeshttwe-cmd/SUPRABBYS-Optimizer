import type { Compatibility, TweakDefinition, Vendor } from './types';

/** Facts about the machine used for compatibility checks and recommendations. */
export interface SystemProfile {
  os: 'win10' | 'win11' | 'unknown';
  build: number;
  cpuVendor: 'intel' | 'amd' | 'other';
  gpuVendors: Vendor[];
  hasBattery: boolean;
  systemDiskSsd: boolean | null;
  isAdmin: boolean;
}

export const UNKNOWN_PROFILE: SystemProfile = {
  os: 'unknown',
  build: 0,
  cpuVendor: 'other',
  gpuVendors: [],
  hasBattery: false,
  systemDiskSsd: null,
  isAdmin: false,
};

export interface CompatResult {
  compatible: boolean;
  /** Hard incompatibility reason (tweak will not be applied). */
  reason?: string;
  /** Soft caution (applies, but user is warned). */
  caution?: string;
}

export function checkCompatibility(c: Compatibility, p: SystemProfile): CompatResult {
  if (p.os !== 'unknown' && c.os && !c.os.includes(p.os)) {
    return { compatible: false, reason: `Requires ${c.os.map((o) => (o === 'win10' ? 'Windows 10' : 'Windows 11')).join(' or ')}` };
  }
  if (p.build > 0 && c.minBuild && p.build < c.minBuild) return { compatible: false, reason: `Requires Windows build ${c.minBuild} or newer (this is ${p.build})` };
  if (p.build > 0 && c.maxBuild && p.build > c.maxBuild) return { compatible: false, reason: `Not applicable after build ${c.maxBuild}` };
  if (c.gpuVendor && p.gpuVendors.length > 0 && !c.gpuVendor.some((v) => p.gpuVendors.includes(v))) {
    return { compatible: false, reason: `Requires a ${c.gpuVendor.map(vendorName).join('/')} GPU` };
  }
  if (c.cpuVendor && p.cpuVendor !== 'other' && !c.cpuVendor.includes(p.cpuVendor)) {
    return { compatible: false, reason: `Requires an ${c.cpuVendor.map(vendorName).join('/')} CPU` };
  }
  if (c.requiresSsd && p.systemDiskSsd === false) return { compatible: false, reason: 'Requires an SSD system drive' };
  if (c.desktopOnly && p.hasBattery) return { compatible: true, caution: 'Designed for desktops — increases power draw and heat on battery devices' };
  return { compatible: true };
}

export const vendorName = (v: string): string => ({ nvidia: 'NVIDIA', amd: 'AMD', intel: 'Intel' })[v] ?? v;

export function compatibilityLabel(t: TweakDefinition): string {
  const c = t.compatibility;
  const parts: string[] = [];
  parts.push(c.os ? c.os.map((o) => (o === 'win10' ? 'Windows 10' : 'Windows 11')).join(' / ') : 'Windows 10 / 11');
  if (c.minBuild) parts.push(`build ${c.minBuild}+`);
  if (c.gpuVendor) parts.push(`${c.gpuVendor.map(vendorName).join('/')} GPU`);
  if (c.cpuVendor) parts.push(`${c.cpuVendor.map(vendorName).join('/')} CPU`);
  if (c.requiresSsd) parts.push('SSD');
  if (c.desktopOnly) parts.push('desktop');
  if (c.note) parts.push(c.note);
  return parts.join(' · ');
}
