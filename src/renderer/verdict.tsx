import type { MetricComparison } from '../engine/benchmark';

export const VERDICT: Record<MetricComparison['verdict'], { cls: string; label: string }> = {
  improved: { cls: 'ok', label: 'Improved' },
  regressed: { cls: 'danger', label: 'Worse' },
  'within-noise': { cls: 'outline', label: 'No real difference' },
  'insufficient-data': { cls: 'outline', label: 'No data' },
};

const HEADLINE = ['Average FPS', '1% low', '0.1% low', '99th pct frame time'];
const names = (l: MetricComparison[]) => l.map((m) => `${m.metric} ${m.deltaPct! > 0 ? '+' : ''}${m.deltaPct}%`).join(', ');

/** One honest sentence for a whole comparison. */
export function overall(cmp: MetricComparison[]): { title: string; detail: string; tone: 'ok' | 'danger' | 'neutral'; confidence: MetricComparison['confidence'] } {
  const m = cmp.filter((c) => HEADLINE.includes(c.metric) && c.verdict !== 'insufficient-data');
  const better = m.filter((c) => c.verdict === 'improved');
  const worse = m.filter((c) => c.verdict === 'regressed');
  const confidence = m[0]?.confidence ?? 'none';
  if (!m.length) return { title: 'Not enough data', detail: 'Record at least one run in each group.', tone: 'neutral', confidence };
  if (better.length && worse.length) return { title: 'Mixed result', detail: `Better: ${names(better)}. Worse: ${names(worse)}.`, tone: 'neutral', confidence };
  if (worse.length) return { title: 'Measurably worse', detail: `${names(worse)}. Consider undoing the change.`, tone: 'danger', confidence };
  if (better.length) return { title: 'Measurably better', detail: `${names(better)}.`, tone: 'ok', confidence };
  return { title: 'No measurable benefit', detail: 'Every difference is within normal run-to-run variation.', tone: 'neutral', confidence };
}

export function Confidence({ level }: { level: MetricComparison['confidence'] }) {
  const n = { none: 0, low: 1, medium: 2, high: 3 }[level];
  return (
    <span className="conf" title="Based on the number of runs and how much they vary">
      {[1, 2, 3].map((i) => (
        <i key={i} className={i <= n ? 'on' : undefined} />
      ))}
      <span style={{ marginLeft: 4 }}>{level === 'none' ? 'No confidence' : `${level[0]!.toUpperCase()}${level.slice(1)} confidence`}</span>
    </span>
  );
}
