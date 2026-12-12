// Dev helper: list tweaks that touch the same resource (registry value, service, element, power setting, task, ps detect script).
import { TWEAKS } from '../src/tweaks';
import { targetText } from '../src/engine/actions';
import type { TweakAction } from '../src/engine/types';

const key = (a: TweakAction) => {
  switch (a.kind) {
    case 'registry': return `reg:${a.path.toLowerCase()}\\${a.name.toLowerCase()}`;
    case 'service': return `svc:${a.name.toLowerCase()}`;
    case 'bcd': return `bcd:${a.element.toLowerCase()}`;
    case 'powercfg': return `pwr:${a.subgroup.toLowerCase()}/${a.setting.toLowerCase()}`;
    case 'scheduledTask': return `task:${a.task.toLowerCase()}`;
    case 'appx': return `appx:${a.package.toLowerCase()}`;
    case 'powershell': return `ps:${a.detect.replace(/\s+/g, ' ').trim()}`;
  }
};
const m = new Map<string, string[]>();
for (const t of TWEAKS) for (const a of t.actions) { const k = key(a); m.set(k, [...(m.get(k) ?? []), `${t.id} → ${targetText(a)}`]); }
for (const [k, v] of m) if (new Set(v.map((x) => x.split(' → ')[0])).size > 1) console.log(k.slice(0, 110), '\n   ', v.join('\n    '));
console.log('total tweaks', TWEAKS.length);
const counts: Record<string, number> = {};
for (const t of TWEAKS) counts[t.category] = (counts[t.category] ?? 0) + 1;
console.log(counts);
