import { BUILTIN_PROFILES } from '../../src/profiles/builtin';
import { TWEAKS } from '../../src/tweaks';
import { findConflicts } from '../../src/engine/conflicts';

describe('built-in profiles', () => {
  it('cover the required presets', () => {
    const names = BUILTIN_PROFILES.map((p) => p.name);
    for (const n of ['Maximum FPS', 'Minimum Input Latency', 'Competitive Gaming', 'Balanced', 'Maximum Responsiveness']) expect(names).toContain(n);
  });

  it.each(BUILTIN_PROFILES.map((p) => [p.name, p] as const))('%s is valid', (_n, p) => {
    expect(new Set(p.tweakIds).size, 'no duplicate ids').toBe(p.tweakIds.length);
    const defs = p.tweakIds.map((id) => {
      const t = TWEAKS.find((x) => x.id === id);
      expect(t, `unknown tweak ${id}`).toBeTruthy();
      return t!;
    });
    expect(findConflicts(defs)).toEqual([]);
    for (const t of defs) {
      expect(t.tags, `${t.id}: presets must not include irreversible tweaks`).not.toContain('Irreversible');
      expect(t.risk, `${t.id}: presets must not include high-risk tweaks`).not.toBe('High');
      expect(t.impact, `${t.id}: presets must not include experimental tweaks`).not.toBe('Experimental');
    }
  });

  it('Balanced avoids laptop-caution tweaks', () => {
    const p = BUILTIN_PROFILES.find((x) => x.id === 'builtin.balanced')!;
    for (const id of p.tweakIds) expect(TWEAKS.find((t) => t.id === id)!.tags).not.toContain('Laptop caution');
  });
});
