import { useMemo } from 'react';
import type { Category } from '../../engine/types';
import { TWEAK_SECTIONS } from '../nav';
import { useStore } from '../store';
import { byCategoryCount } from '../selectors';
import { PageHead } from '../components/ui';
import CategoryPage from './CategoryPage';

/** All Windows tweak categories with a category rail. */
export default function WindowsTweaksPage() {
  const sub = useStore((s) => s.sub);
  const navigate = useStore((s) => s.navigate);
  const states = useStore((s) => s.states);
  const counts = useMemo(() => byCategoryCount(states), [states]);
  const current = TWEAK_SECTIONS.find((t) => t.id === sub) ?? TWEAK_SECTIONS[0]!;

  return (
    <>
      <PageHead title="Windows Tweaks" description={current.description} />
      <div className="segmented" role="tablist" aria-label="Tweak categories">
        {TWEAK_SECTIONS.map((t) => {
          const c = counts[t.id as Category];
          return (
            <button key={t.id} role="tab" aria-selected={t.id === current.id} className="seg" onClick={() => navigate('tweaks', t.id)}>
              {t.label}
              {c ? (
                <span className="seg-count num">
                  {c.applied}/{c.total}
                </span>
              ) : null}
            </button>
          );
        })}
      </div>
      <CategoryPage key={current.id} category={current.id} />
    </>
  );
}
