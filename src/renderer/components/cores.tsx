import type { CpuTopology } from '../../backend/api';
import type { MonitorSample } from '../../engine/monitor';

/**
 * The CPU as Windows sees it: one tile per physical core, one cell per logical
 * processor. With `selected`, cells show an affinity; with `onToggle` it can be edited.
 */
export function CoreMap({ topology, sample, selected, onToggle, mini, label = 'CPU cores' }: { topology: CpuTopology; sample?: MonitorSample; selected?: number[]; onToggle?(lp: number): void; mini?: boolean; label?: string }) {
  const live = sample?.cpu.cores;
  return (
    <div className={`cores${mini ? ' mini' : ''}`} role={mini ? 'img' : 'group'} aria-label={label}>
      {topology.cores.map((c) => {
        const clocks = c.lps.map((lp) => live?.[lp]?.clockMHz).filter((v): v is number => v != null);
        return (
          <div className="core" key={c.index}>
            <div className="core-head">
              <span>Core {c.index}</span>
              <span>{clocks.length ? `${(Math.max(...clocks) / 1000).toFixed(2)} GHz` : null}</span>
            </div>
            <div className="core-lps">
              {c.lps.map((lp) => {
                const on = selected?.includes(lp);
                const cls = `lp${selected ? (on ? ' on' : ' off') : ''}`;
                const usage = live?.[lp]?.usage;
                const body = (
                  <>
                    {usage != null ? <i style={{ transform: `scaleY(${usage / 100})` }} /> : null}
                    <span>{usage != null && !onToggle ? `${Math.round(usage)}%` : `T${lp}`}</span>
                  </>
                );
                return onToggle ? (
                  <button key={lp} type="button" className={cls} aria-pressed={!!on} aria-label={`Thread ${lp} on core ${c.index}`} onClick={() => onToggle(lp)}>
                    {body}
                  </button>
                ) : (
                  <div key={lp} className={cls} title={`Thread ${lp}`}>
                    {body}
                  </div>
                );
              })}
            </div>
          </div>
        );
      })}
    </div>
  );
}
