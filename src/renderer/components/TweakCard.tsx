import { memo, useState } from 'react';
import { ChevronDown, ChevronRight, RotateCcw, TriangleAlert } from 'lucide-react';
import { describeAction, implementationTypes, rollbackText, verificationText } from '../../engine/actions';
import { compatibilityLabel } from '../../engine/compat';
import type { TweakDefinition, TweakState } from '../../engine/types';
import { insightOf } from '../../tweaks/insights';
import { areaById, areaOf } from '../nav';
import { ImpactBadge, RiskBadge, StatusIndicator, Switch } from './ui';

const TAG_TONE: Record<string, string> = {
  Recommended: 'accent',
  Experimental: 'warn',
  Irreversible: 'danger',
  'Laptop caution': 'warn',
  'Potentially conflicting': 'warn',
  'Anti-cheat caution': 'danger',
};

interface Props {
  tweak: TweakDefinition;
  state: TweakState | undefined;
  simulated: boolean;
  busy: boolean;
  selected: boolean;
  onSelect(id: string, v: boolean): void;
  onApply(id: string): void;
  onRevert(id: string): void;
}

export const TweakCard = memo(function TweakCard({ tweak: t, state, simulated, busy, selected, onSelect, onApply, onRevert }: Props) {
  const [open, setOpen] = useState(false);
  const status = state?.status;
  const applied = status === 'Applied';
  const unsupported = status === 'Unsupported';
  const detailId = `detail-${t.id}`;

  return (
    <article className={`tweak${selected ? ' selected' : ''}`} aria-label={t.name} id={`tweak-${t.id}`}>
      <div className="tweak-row">
        <label className="check-hit" title={unsupported ? state?.compatibilityReason ?? 'Not supported on this system' : 'Select'}>
          <input type="checkbox" className="check" checked={selected} disabled={unsupported} onChange={(e) => onSelect(t.id, e.target.checked)} aria-label={`Select ${t.name}`} />
        </label>
        <div className="tweak-main">
          <div className="tweak-title">
            <button className="btn ghost icon sm" aria-expanded={open} aria-controls={detailId} aria-label={open ? 'Hide details' : 'Show details'} onClick={() => setOpen((o) => !o)} style={{ marginLeft: -6 }}>
              {open ? <ChevronDown size={14} aria-hidden="true" /> : <ChevronRight size={14} aria-hidden="true" />}
            </button>
            <strong className="truncate">{t.name}</strong>
            {t.warning ? <TriangleAlert size={13} color="var(--warn)" aria-label="Has warning" /> : null}
          </div>
          <div className="tweak-desc" title={t.description}>
            {t.description}
          </div>
          <CurrentToTarget state={state} />
          <div className="tweak-meta">
            <ImpactBadge impact={t.impact} />
            <RiskBadge risk={t.risk} />
            {t.restart !== 'None' ? <span className="badge outline">Restart {t.restart.toLowerCase()}</span> : null}
            {t.tags
              .filter((x) => x !== 'Requires restart' && !(x === 'Experimental' && t.impact === 'Experimental'))
              .slice(0, 4)
              .map((tag) => (
                <span key={tag} className={`badge ${TAG_TONE[tag] ?? 'outline'}`}>
                  {tag}
                </span>
              ))}
          </div>
        </div>
        <div className="tweak-side">
          <span title={status === 'Unknown' || status === 'Unsupported' ? (state?.actions.find((a) => a.error)?.current ?? state?.compatibilityReason ?? state?.actions.find((a) => !a.supported)?.current)?.replace(/^Error:\s*/, '') : undefined}>
            <StatusIndicator status={status} simulated={simulated} busy={busy} />
          </span>
          {applied ? (
            <button className="btn sm ghost" onClick={() => onRevert(t.id)} disabled={busy} aria-label={`Revert ${t.name}`}>
              <RotateCcw size={13} aria-hidden="true" /> Revert
            </button>
          ) : null}
          <Switch checked={applied} sim={simulated} disabled={busy || unsupported || !state} label={applied ? `Revert ${t.name}` : `Apply ${t.name}`} onChange={(v) => (v ? onApply(t.id) : onRevert(t.id))} />
        </div>
      </div>
      {open ? <TweakDetail tweak={t} state={state} id={detailId} /> : null}
    </article>
  );
});

/** The first setting that differs, so the row itself shows what would change. */
function CurrentToTarget({ state }: { state: TweakState | undefined }) {
  if (!state || state.status === 'Unsupported' || !state.actions.length) return null;
  const a = state.actions.find((x) => x.supported && !x.matches) ?? state.actions[0]!;
  const more = state.actions.length - 1;
  return (
    <div className="change">
      <span>Current</span>
      <b title={a.current}>{a.current}</b>
      <span>Recommended</span>
      <b className="to" title={a.target}>
        {a.target}
      </b>
      {more ? <span>and {more} more</span> : null}
    </div>
  );
}

function TweakDetail({ tweak: t, state, id }: { tweak: TweakDefinition; state: TweakState | undefined; id: string }) {
  const insight = insightOf(t.id);
  return (
    <div className="tweak-detail" id={id}>
      <div className="tradeoff">
        <div>
          <strong>Possible benefit</strong>
          {insight?.benefit}
        </div>
        <div>
          <strong>Side effects</strong>
          {insight?.sideEffect}
        </div>
      </div>
      <p>{t.technical}</p>
      {t.warning ? (
        <div className="banner warn" style={{ margin: 0 }}>
          <TriangleAlert size={14} aria-hidden="true" /> {t.warning}
        </div>
      ) : null}
      <dl className="kv">
        <dt>ID</dt>
        <dd className="mono" translate="no">{t.id}</dd>
        <dt>Category</dt>
        <dd>
          {areaById(areaOf(t)).label}, {t.subcategory}
        </dd>
        <dt>Implementation</dt>
        <dd>{implementationTypes(t.actions).join(', ')}</dd>
        <dt>Compatibility</dt>
        <dd>
          {compatibilityLabel(t)}
          {state && !state.compatible ? <span className="badge danger" style={{ marginLeft: 8 }}>{state.compatibilityReason}</span> : state?.compatibilityReason ? <span className="badge warn" style={{ marginLeft: 8 }}>{state.compatibilityReason}</span> : null}
        </dd>
        <dt>Restart</dt>
        <dd>{t.restart}</dd>
        <dt>Labels</dt>
        <dd className="row wrap">{t.tags.length ? t.tags.map((x) => <span key={x} className="badge outline">{x}</span>) : <span className="muted">—</span>}</dd>
        {t.conflicts?.length ? (
          <>
            <dt>Conflicts with</dt>
            <dd className="mono">{t.conflicts.join(', ')}</dd>
          </>
        ) : null}
      </dl>
      <table className="actions-table">
        <thead>
          <tr>
            <th style={{ width: '42%' }}>Exact change</th>
            <th>Current</th>
            <th>Recommended</th>
          </tr>
        </thead>
        <tbody>
          {t.actions.map((a, i) => {
            const s = state?.actions[i];
            return (
              <tr key={i}>
                <td className="mono">{describeAction(a)}</td>
                <td className="mono" style={{ color: s ? (s.matches ? 'var(--ok)' : s.supported ? 'var(--text-2)' : 'var(--faint)') : undefined }}>{s?.current ?? '…'}</td>
                <td className="mono">{s?.target ?? '…'}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <dl className="kv">
        <dt>Verification</dt>
        <dd>{t.actions.map((a, i) => <div key={i}>{verificationText(a)}</div>)}</dd>
        <dt>Rollback</dt>
        <dd>{[...new Set(t.actions.map(rollbackText))].map((r) => <div key={r}>{r}</div>)}</dd>
        {t.references?.length ? (
          <>
            <dt>References</dt>
            <dd>
              {t.references.map((r) => (
                <div key={r} className="truncate">
                  <a href={r} target="_blank" rel="noreferrer">
                    {r}
                  </a>
                </div>
              ))}
            </dd>
          </>
        ) : null}
      </dl>
    </div>
  );
}
