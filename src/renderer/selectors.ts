import type { TweakState } from '../engine/types';
import { areaOf, type AreaId } from './nav';
import { TWEAKS } from './tweak-data';

export function byAreaCount(states: Record<string, TweakState>) {
  const out: Partial<Record<AreaId, { applied: number; total: number }>> = {};
  for (const t of TWEAKS) {
    const c = (out[areaOf(t)] ??= { applied: 0, total: 0 });
    c.total++;
    if (states[t.id]?.status === 'Applied') c.applied++;
  }
  return out;
}

export function statusSummary(states: Record<string, TweakState>) {
  const s = { applied: 0, notApplied: 0, partial: 0, unsupported: 0, unknown: 0 };
  for (const t of TWEAKS) {
    switch (states[t.id]?.status) {
      case 'Applied':
        s.applied++;
        break;
      case 'Not Applied':
        s.notApplied++;
        break;
      case 'Partial':
        s.partial++;
        break;
      case 'Unsupported':
        s.unsupported++;
        break;
      default:
        s.unknown++;
    }
  }
  return s;
}
