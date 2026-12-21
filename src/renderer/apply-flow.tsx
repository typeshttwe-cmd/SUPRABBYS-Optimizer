/**
 * Pre-apply safety review. Before any change runs, the user sees conflicts,
 * high-risk and irreversible items, restart requirements, and whether the
 * changes are real (live) or simulated. Nothing irreversible runs silently.
 */
import { describeAction } from '../engine/actions';
import { findConflicts } from '../engine/conflicts';
import type { TweakDefinition } from '../engine/types';
import type { BatchResult } from '../backend/api';
import { TWEAK_MAP } from './tweak-data';
import { confirmDialog } from './components/confirm';
import { useStore } from './store';

export async function requestApply(ids: string[], profile?: { id: string; name: string }): Promise<BatchResult | null> {
  const { settings, status, states, applyTweaks } = useStore.getState();
  const live = settings?.mode === 'live';
  const defs = ids.map((id) => TWEAK_MAP.get(id)).filter((t): t is TweakDefinition => !!t);
  const todo = defs.filter((t) => states[t.id]?.status !== 'Applied' && states[t.id]?.status !== 'Unsupported');
  if (!todo.length) {
    useStore.getState().toast({ kind: 'info', title: 'Nothing to apply', body: 'Everything selected is already set or not supported on this PC.' });
    return null;
  }
  const conflicts = findConflicts(todo);
  const high = todo.filter((t) => t.risk === 'High');
  const irreversible = todo.filter((t) => t.tags.includes('Irreversible'));
  const restart = todo.filter((t) => t.restart !== 'None');
  const antiCheat = todo.filter((t) => t.tags.includes('Anti-cheat caution'));
  const risky = todo.filter((t) => t.risk !== 'Low');
  const laptop = status?.profile.hasBattery ? todo.filter((t) => t.tags.includes('Laptop caution')) : [];
  const needsDialog = live || conflicts.length > 0 || risky.length > 0 || antiCheat.length > 0 || irreversible.length > 0 || todo.length > 1;

  if (conflicts.length) {
    await confirmDialog({
      title: 'These settings contradict each other',
      confirmLabel: 'Review Selection',
      cancelLabel: 'Close',
      body: (
        <>
          <p>They change the same setting in different ways. Deselect one of each pair:</p>
          <ul>
            {conflicts.map((c) => (
              <li key={`${c.a}|${c.b}`}>
                <strong>{TWEAK_MAP.get(c.a)?.name}</strong> ↔ <strong>{TWEAK_MAP.get(c.b)?.name}</strong>
                <div className="small muted">{c.explanation}</div>
              </li>
            ))}
          </ul>
        </>
      ),
    });
    return null;
  }

  if (needsDialog) {
    const ok = await confirmDialog({
      title: live ? `Apply ${profile ? `“${profile.name}”: ` : ''}${todo.length} change${todo.length === 1 ? '' : 's'} to this PC?` : `Simulate ${todo.length} change${todo.length === 1 ? '' : 's'}?`,
      confirmLabel: live ? (irreversible.length ? 'Apply, Including Irreversible' : 'Apply Changes') : 'Run Simulation',
      tone: high.length || irreversible.length || antiCheat.length ? 'danger' : 'primary',
      wide: true,
      body: (
        <>
          {live ? (
            <div className="banner warn" style={{ margin: 0 }}>
              These changes are written to Windows. The current values are saved first, so you can undo them at any time.
              {settings?.createRestorePoint && todo.length > 1 ? ' Windows is also asked for a restore point.' : ''}
            </div>
          ) : (
            <div className="banner sim" style={{ margin: 0 }}>Simulation mode: nothing is written to Windows.</div>
          )}
          {live && !status?.elevated ? <div className="banner info" style={{ margin: 0 }}>Windows asks once for administrator permission if one of these changes needs it.</div> : null}
          {antiCheat.length ? (
            <div className="banner danger" style={{ margin: 0, display: 'block' }}>
              <strong>Anti-cheat and platform security ({antiCheat.length})</strong>
              <ul className="small" style={{ margin: '6px 0 0' }}>
                {antiCheat.map((t) => (
                  <li key={t.id}>{t.name}</li>
                ))}
              </ul>
              <div className="small" style={{ marginTop: 6 }}>
                FACEIT AC and Riot Vanguard can require Memory Integrity (HVCI), virtualization-based security or the Windows hypervisor and may refuse to start
                without them. Re-enable (revert) before playing those games. SUPRABBYS never changes TPM or Secure Boot.
              </div>
            </div>
          ) : null}
          {irreversible.length ? (
            <div>
              <strong style={{ color: 'var(--danger)' }}>Irreversible ({irreversible.length})</strong>
              <ul className="small">
                {irreversible.map((t) => (
                  <li key={t.id}>
                    {t.name}: {t.warning}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          {high.length ? (
            <div>
              <strong style={{ color: 'var(--danger)' }}>High risk ({high.length})</strong>
              <ul className="small">
                {high.map((t) => (
                  <li key={t.id}>
                    {t.name}
                    {t.warning ? `: ${t.warning}` : ''}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          {laptop.length ? <div className="small">{laptop.length} of these reduce battery life and raise temperatures on this laptop.</div> : null}
          {restart.length ? <div className="small muted">{restart.length} of these take full effect after a restart.</div> : null}
          <div className="changes" aria-label="Exact changes" role="list" tabIndex={0}>
            {todo.map((t) => (
              <div key={t.id} role="listitem">
                {t.name}
                {(states[t.id]?.actions ?? []).map((a, i) =>
                  a.supported && !a.matches ? (
                    <div className="mono" key={i}>
                      {t.actions[i] ? describeAction(t.actions[i]) : null}: {a.current} → {a.target}
                    </div>
                  ) : null,
                )}
              </div>
            ))}
          </div>
        </>
      ),
    });
    if (!ok) return null;
  }
  return applyTweaks(
    todo.map((t) => t.id),
    { confirmIrreversible: irreversible.length > 0, profile },
  );
}

export async function requestRevert(id: string) {
  const t = TWEAK_MAP.get(id);
  const { settings, revertTweak } = useStore.getState();
  if (settings?.mode === 'live') {
    const ok = await confirmDialog({
      title: `Revert “${t?.name ?? id}”?`,
      confirmLabel: 'Revert',
      body: <p>The values saved before it was applied are restored. If none were saved, the Windows defaults are used.</p>,
    });
    if (!ok) return;
  }
  await revertTweak(id);
}
