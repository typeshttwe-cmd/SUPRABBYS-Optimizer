import { BUILTIN_PROFILES } from '../../src/profiles/builtin';
import { TWEAKS } from '../../src/tweaks';
import { findConflicts } from '../../src/engine/conflicts';

describe('built-in profiles', () => {
  it('cover the required presets', () => {
    const names = BUILTIN_PROFILES.map((p) => p.name);
    for (const n of ['Maximum Gaming Performance', 'Competitive Gaming', 'Low Latency', 'Windows Debloat', 'Balanced']) expect(names).toContain(n);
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
      expect(t.tags, `${t.id}: presets must stay anti-cheat safe`).not.toContain('Anti-cheat caution');
      expect(t.impact, `${t.id}: presets must not include experimental tweaks`).not.toBe('Experimental');
    }
  });

  it('no preset weakens security, updates or hardware support', () => {
    const forbidden = /hypervisor|memory-integrity|spectre|exclude-wu|defer-feature|disable-spooler|bluetooth-power|disable-bluetooth|biometrics|xbox-services|disable-diagnostic-policy|toast-notifications/;
    for (const p of BUILTIN_PROFILES) for (const id of p.tweakIds) expect(id).not.toMatch(forbidden);
  });

  it('optional items exist and never overlap the default selection', () => {
    for (const p of BUILTIN_PROFILES)
      for (const id of p.optionalIds ?? []) {
        expect(TWEAKS.some((t) => t.id === id), id).toBe(true);
        expect(p.tweakIds).not.toContain(id);
      }
  });

  it('Balanced avoids laptop-caution tweaks', () => {
    const p = BUILTIN_PROFILES.find((x) => x.id === 'builtin.balanced')!;
    for (const id of p.tweakIds) expect(TWEAKS.find((t) => t.id === id)!.tags).not.toContain('Laptop caution');
  });
});
