import { TWEAKS } from '../../src/tweaks';
import { INSIGHT_IDS, insightOf } from '../../src/tweaks/insights';

describe('optimization insights', () => {
  it('states a benefit and a side effect for every tweak', () => {
    for (const t of TWEAKS) {
      const i = insightOf(t.id);
      expect(i, t.id).not.toBeNull();
      expect(i!.benefit.length, t.id).toBeGreaterThan(10);
      expect(i!.sideEffect.length, t.id).toBeGreaterThan(5);
    }
  });

  it('has no entry for a tweak that does not exist', () => {
    const ids = new Set(TWEAKS.map((t) => t.id));
    expect(INSIGHT_IDS.filter((id) => !ids.has(id))).toEqual([]);
  });
});
