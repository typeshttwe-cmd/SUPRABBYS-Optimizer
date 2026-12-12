import { memo, type ReactNode } from 'react';
import { CheckCircle2, CircleAlert, Info, FlaskConical, TriangleAlert, X, Loader2 } from 'lucide-react';
import type { Impact, Risk, TweakStatus } from '../../engine/types';
import { useStore } from '../store';

export const nf = new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 });
export const nf0 = new Intl.NumberFormat(undefined, { maximumFractionDigits: 0 });
export const dtf = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
export const tf = new Intl.DateTimeFormat(undefined, { timeStyle: 'medium' });

export function fmtBytes(bps: number | null | undefined, perSec = false) {
  if (bps === null || bps === undefined) return '—';
  const units = ['B', 'KB', 'MB', 'GB'];
  let v = bps;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${nf.format(v)} ${units[i]}${perSec ? '/s' : ''}`;
}

export const fmt = (v: number | null | undefined, unit = '', digits = 0) =>
  v === null || v === undefined ? '—' : `${new Intl.NumberFormat(undefined, { maximumFractionDigits: digits }).format(v)}${unit ? ` ${unit}` : ''}`;

const IMPACT_TONE: Record<Impact, string> = { 'Very High': 'accent', High: 'accent', Medium: 'outline', Low: 'outline', Experimental: 'warn' };
const RISK_TONE: Record<Risk, string> = { Low: 'ok', Moderate: 'warn', High: 'danger' };

export function ImpactBadge({ impact }: { impact: Impact }) {
  return <span className={`badge ${IMPACT_TONE[impact]}`} title="Performance impact">{impact === 'Experimental' ? 'Experimental' : `${impact} impact`}</span>;
}
export function RiskBadge({ risk }: { risk: Risk }) {
  return <span className={`badge ${RISK_TONE[risk]}`} title="Risk">{risk} risk</span>;
}

const STATUS_DOT: Record<TweakStatus | 'Simulated', string> = {
  Applied: 'ok',
  Simulated: 'sim',
  'Not Applied': '',
  Partial: 'warn',
  Failed: 'danger',
  Unsupported: '',
  Unknown: '',
};

export const StatusIndicator = memo(function StatusIndicator({ status, simulated, busy }: { status: TweakStatus | undefined; simulated: boolean; busy?: boolean }) {
  if (busy)
    return (
      <span className="status" aria-live="polite">
        <Loader2 size={13} className="spin" aria-hidden="true" /> Working…
      </span>
    );
  if (!status)
    return (
      <span className="status">
        <span className="dot" /> Checking…
      </span>
    );
  const label = status === 'Applied' && simulated ? 'Simulated' : status;
  return (
    <span className="status">
      <span className={`dot ${STATUS_DOT[label as TweakStatus]}`} /> {label}
    </span>
  );
});

export function Switch({ checked, onChange, label, disabled, sim }: { checked: boolean; onChange(v: boolean): void; label: string; disabled?: boolean; sim?: boolean }) {
  return <button type="button" role="switch" aria-checked={checked} aria-label={label} className={`switch${sim ? ' sim' : ''}`} disabled={disabled} onClick={() => onChange(!checked)} />;
}

export function Sparkline({ values, max = 100, color = 'var(--accent)', height = 34, className = 'spark' }: { values: Array<number | null>; max?: number; color?: string; height?: number; className?: string }) {
  const pts = values.map((v) => v ?? 0);
  if (pts.length < 2) return null;
  const w = 200;
  const m = Math.max(max, ...pts, 1);
  const step = w / (pts.length - 1);
  const line = pts.map((v, i) => `${(i * step).toFixed(1)},${(height - (v / m) * (height - 2) - 1).toFixed(1)}`).join(' ');
  return (
    <svg className={className} viewBox={`0 0 ${w} ${height}`} preserveAspectRatio="none" aria-hidden="true">
      <polygon points={`0,${height} ${line} ${w},${height}`} fill={color} opacity="0.1" />
      <polyline points={line} fill="none" stroke={color} strokeWidth="1.4" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

export function EmptyState({ icon, title, children }: { icon?: ReactNode; title: string; children?: ReactNode }) {
  return (
    <div className="empty">
      {icon}
      <strong>{title}</strong>
      {children ? <div className="small">{children}</div> : null}
    </div>
  );
}

const TOAST_ICON = { ok: CheckCircle2, error: CircleAlert, info: Info, sim: FlaskConical, warn: TriangleAlert };
const TOAST_COLOR = { ok: 'var(--ok)', error: 'var(--danger)', info: 'var(--accent)', sim: 'var(--sim)', warn: 'var(--warn)' };

export function Toasts() {
  const toasts = useStore((s) => s.toasts);
  const dismiss = useStore((s) => s.dismissToast);
  return (
    <div className="toasts" aria-live="polite" role="status">
      {toasts.map((t) => {
        const Icon = TOAST_ICON[t.kind];
        return (
          <div className="toast" key={t.id}>
            <Icon size={16} color={TOAST_COLOR[t.kind]} aria-hidden="true" style={{ marginTop: 1, flex: 'none' }} />
            <div style={{ flex: 1, minWidth: 0 }}>
              <div className="t-title">{t.title}</div>
              {t.body ? <div className="t-body" style={{ whiteSpace: 'pre-line' }}>{t.body}</div> : null}
            </div>
            <button className="btn ghost icon sm" aria-label="Dismiss notification" onClick={() => dismiss(t.id)}>
              <X size={14} aria-hidden="true" />
            </button>
          </div>
        );
      })}
    </div>
  );
}

export function PageHead({ title, description, actions }: { title: string; description?: ReactNode; actions?: ReactNode }) {
  return (
    <header className="page-head">
      <div style={{ minWidth: 0 }}>
        <h1>{title}</h1>
        {description ? <p>{description}</p> : null}
      </div>
      {actions ? <div className="actions">{actions}</div> : null}
    </header>
  );
}
