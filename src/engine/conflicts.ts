import { targetText } from './actions';
import type { TweakAction, TweakDefinition } from './types';

export interface Conflict {
  a: string;
  b: string;
  kind: 'declared' | 'same-target';
  /** The resource both tweaks touch (registry value, service, element...). */
  resource?: string;
  explanation: string;
}

function resourceKey(a: TweakAction): string | null {
  switch (a.kind) {
    case 'registry':
      return `reg:${a.path.toLowerCase()}\\${a.name.toLowerCase()}`;
    case 'service':
      return `svc:${a.name.toLowerCase()}`;
    case 'bcd':
      return `bcd:${a.element.toLowerCase()}`;
    case 'powercfg':
      return `pwr:${a.subgroup.toLowerCase()}/${a.setting.toLowerCase()}`;
    case 'scheduledTask':
      return `task:${a.task.toLowerCase()}`;
    case 'appx':
      return `appx:${a.package.toLowerCase()}`;
    case 'nvidiaDrs':
      return `nvdrs:${(a.app ?? 'global').toLowerCase()}/${a.settingId.toString(16).padStart(8, '0')}`;
    case 'powershell':
      return null; // opaque script; rely on declared conflicts
  }
}

/** Find conflicts among a selection of tweaks (declared + two tweaks writing different values to the same resource). */
export function findConflicts(tweaks: TweakDefinition[]): Conflict[] {
  const out: Conflict[] = [];
  const ids = new Set(tweaks.map((t) => t.id));
  const seen = new Set<string>();
  const pair = (a: string, b: string) => [a, b].sort().join('|');

  for (const t of tweaks) {
    for (const c of t.conflicts ?? []) {
      if (!ids.has(c)) continue;
      const key = pair(t.id, c);
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ a: t.id, b: c, kind: 'declared', explanation: `"${t.name}" and "${tweaks.find((x) => x.id === c)?.name ?? c}" are mutually exclusive.` });
    }
  }

  const byResource = new Map<string, Array<{ t: TweakDefinition; target: string }>>();
  for (const t of tweaks) {
    for (const a of t.actions) {
      const k = resourceKey(a);
      if (!k) continue;
      const list = byResource.get(k) ?? [];
      list.push({ t, target: targetText(a) });
      byResource.set(k, list);
    }
  }
  for (const [res, list] of byResource) {
    for (let i = 0; i < list.length; i++) {
      for (let j = i + 1; j < list.length; j++) {
        const x = list[i]!;
        const y = list[j]!;
        if (x.t.id === y.t.id || x.target === y.target) continue;
        const key = pair(x.t.id, y.t.id);
        if (seen.has(key)) continue;
        seen.add(key);
        out.push({
          a: x.t.id,
          b: y.t.id,
          kind: 'same-target',
          resource: res.slice(res.indexOf(':') + 1),
          explanation: `Both change ${res.slice(res.indexOf(':') + 1)} to different values (${x.target} vs ${y.target}); the one applied last wins.`,
        });
      }
    }
  }
  return out;
}
