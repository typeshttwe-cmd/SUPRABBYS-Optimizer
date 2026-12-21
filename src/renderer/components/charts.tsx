import { memo, useId, useState } from 'react';
import type { ReactNode } from 'react';

export interface Series {
  label: string;
  values: Array<number | null>;
  color: string;
}

/**
 * Lightweight SVG line chart for live telemetry: fixed time window, horizontal
 * grid, area fill under the first series. Gaps (null) break the line.
 */
export const LineChart = memo(function LineChart({
  series,
  max,
  height = 120,
  points = 60,
  unit = '',
  ariaLabel,
}: {
  series: Series[];
  /** Fixed upper bound; omitted = auto from data (rounded up). */
  max?: number;
  height?: number;
  points?: number;
  unit?: string;
  ariaLabel: string;
}) {
  const gid = useId().replace(/:/g, '');
  const [hover, setHover] = useState<number | null>(null);
  const w = 600;
  const all = series.flatMap((s) => s.values.filter((v): v is number => v != null));
  const top = max ?? niceMax(Math.max(1, ...all));
  const step = w / (points - 1);
  const y = (v: number) => height - (Math.min(v, top) / top) * (height - 6) - 3;
  const path = (vals: Array<number | null>) => {
    const pad = points - vals.length;
    let d = '';
    let pen = false;
    vals.forEach((v, i) => {
      if (v == null) {
        pen = false;
        return;
      }
      d += `${pen ? 'L' : 'M'}${((i + pad) * step).toFixed(1)},${y(v).toFixed(1)}`;
      pen = true;
    });
    return d;
  };
  const first = series[0];
  const area = first ? areaPath(first.values, points, step, y, height) : '';
  return (
    <figure
      className="chart-fig"
      aria-label={ariaLabel}
      role="img"
      onPointerMove={(e) => {
        const r = e.currentTarget.getBoundingClientRect();
        setHover(Math.max(0, Math.min(points - 1, Math.round(((e.clientX - r.left) / r.width) * (points - 1)))));
      }}
      onPointerLeave={() => setHover(null)}
    >
      <svg className="chart" viewBox={`0 0 ${w} ${height}`} preserveAspectRatio="none" style={{ height }}>
        <defs>
          <linearGradient id={`g${gid}`} x1="0" x2="0" y1="0" y2="1">
            <stop offset="0%" stopColor={first?.color ?? 'var(--accent)'} stopOpacity="0.22" />
            <stop offset="100%" stopColor={first?.color ?? 'var(--accent)'} stopOpacity="0" />
          </linearGradient>
        </defs>
        {[0.25, 0.5, 0.75].map((f) => (
          <line key={f} x1="0" x2={w} y1={height * f} y2={height * f} className="grid-line" vectorEffect="non-scaling-stroke" />
        ))}
        {area ? <path d={area} fill={`url(#g${gid})`} /> : null}
        {series.map((s) => (
          <path key={s.label} d={path(s.values)} fill="none" stroke={s.color} strokeWidth="1.6" vectorEffect="non-scaling-stroke" strokeLinejoin="round" />
        ))}
        {hover !== null ? <line x1={hover * step} x2={hover * step} y1="0" y2={height} className="cursor" vectorEffect="non-scaling-stroke" /> : null}
      </svg>
      {hover !== null ? <Tip series={series} points={points} at={hover} unit={unit} /> : null}
      <span className="chart-max num">
        {fmtAxis(top)}
        {unit}
      </span>
    </figure>
  );
});

/** Values under the pointer. Samples are one second apart and end at "now". */
function Tip({ series, points, at, unit }: { series: Series[]; points: number; at: number; unit: string }) {
  const rows = series.map((s) => ({ ...s, v: s.values[at - (points - s.values.length)] })).filter((r) => r.v != null);
  if (!rows.length) return null;
  const ago = points - 1 - at;
  return (
    <span className="chart-tip" style={{ left: `clamp(60px, ${(at / (points - 1)) * 100}%, calc(100% - 60px))` }}>
      <span className="faint">{ago ? `${ago} s ago` : 'Now'}</span>
      {rows.map((r) => (
        <span key={r.label} style={{ marginLeft: 8 }}>
          <i style={{ background: r.color }} />
          {fmtAxis(Math.round(r.v! * 10) / 10)}
          {unit}
        </span>
      ))}
    </span>
  );
}

function areaPath(vals: Array<number | null>, points: number, step: number, y: (v: number) => number, h: number) {
  const pad = points - vals.length;
  const pts = vals.map((v, i) => (v == null ? null : [(i + pad) * step, y(v)] as const)).filter((p): p is readonly [number, number] => !!p);
  if (pts.length < 2) return '';
  return `M${pts[0]![0]},${h} ${pts.map((p) => `L${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(' ')} L${pts.at(-1)![0]},${h} Z`;
}

function niceMax(v: number) {
  const p = 10 ** Math.floor(Math.log10(v));
  for (const m of [1, 2, 2.5, 5, 10]) if (v <= m * p) return m * p;
  return 10 * p;
}

function fmtAxis(v: number) {
  if (v >= 1e9) return `${(v / 1e9).toFixed(v % 1e9 ? 1 : 0)}G`;
  if (v >= 1e6) return `${(v / 1e6).toFixed(v % 1e6 ? 1 : 0)}M`;
  if (v >= 1e3) return `${(v / 1e3).toFixed(v % 1e3 ? 1 : 0)}K`;
  return String(v);
}

/** Compact metric with label, value and an optional unsupported note. */
export function Metric({ label, value, unit, sub, unsupported, id }: { label: string; value: ReactNode; unit?: string; sub?: ReactNode; unsupported?: string; id?: string }) {
  return (
    <div className="metric" id={id}>
      <div className="metric-label">{label}</div>
      {unsupported ? (
        <div className="metric-na" title={unsupported}>
          Not available
        </div>
      ) : (
        <div className="metric-value num">
          {value}
          {unit ? <small>{unit}</small> : null}
        </div>
      )}
      {unsupported ? <div className="metric-sub">{unsupported}</div> : sub ? <div className="metric-sub">{sub}</div> : null}
    </div>
  );
}
