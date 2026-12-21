import { useMemo } from 'react';
import { AREAS } from '../nav';
import { useStore } from '../store';
import { byAreaCount } from '../selectors';
import { PageHead } from '../components/ui';
import CategoryPage from './CategoryPage';

/** Every optimization, one area at a time. */
export default function OptimizerPage() {
  const sub = useStore((s) => s.sub);
  const navigate = useStore((s) => s.navigate);
  const states = useStore((s) => s.states);
  const counts = useMemo(() => byAreaCount(states), [states]);
  const current = AREAS.find((a) => a.id === sub) ?? AREAS[0]!;
  return (
    <>
      <PageHead title="Optimizer" description={current.description} />
      <div className="segmented" role="tablist" aria-label="Areas">
        {AREAS.map((a) => (
          <button key={a.id} role="tab" aria-selected={a.id === current.id} className="seg" onClick={() => navigate('optimizer', a.id)}>
            {a.label}
            <span className="seg-count num">
              {counts[a.id]?.applied ?? 0}/{counts[a.id]?.total ?? 0}
            </span>
          </button>
        ))}
      </div>
      <CategoryPage key={current.id} area={current.id} />
    </>
  );
}
