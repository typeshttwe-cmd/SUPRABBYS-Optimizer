/**
 * Pre-apply safety review. Before any change runs, the user sees conflicts,
 * high-risk and irreversible items, restart requirements, and whether the
 * changes are real (live) or simulated. Nothing irreversible runs silently.
 */
import { findConflicts } from '../engine/conflicts';
import type { TweakDefinition } from '../engine/types';
import type { BatchResult } from '../backend/api';
import { TWEAK_MAP } from './tweak-data';
import { confirmDialog } from './components/confirm';
import { useStore } from './store';

export async function requestApply(ids: string[]): Promise<BatchResult | null> {
  const { settings, status, states, applyTweaks } = useStore.getState();
  const live = settings?.mode === 'live';
  const defs = ids.map((id) => TWEAK_MAP.get(id)).filter((t): t is TweakDefinition => !!t);
  const todo = defs.filter((t) => states[t.id]?.status !== 'Applied' && states[t.id]?.status !== 'Unsupported');
  if (!todo.length) {
    useStore.getState().toast({ kind: 'info', title: 'Nothing to apply', body: 'Every selected tweak is already applied or unsupported on this system.' });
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
      title: 'Conflicting tweaks selected',
      confirmLabel: 'Review Selection',
      cancelLabel: 'Close',
      body: (
        <>
          <p>These tweaks change the same setting in different ways. Deselect one of each pair:</p>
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
      title: live ? `Apply ${todo.length} change${todo.length === 1 ? '' : 's'} to this PC?` : `Simulate ${todo.length} change${todo.length === 1 ? '' : 's'}?`,
      confirmLabel: live ? (irreversible.length ? 'Apply, Including Irreversible' : 'Apply Changes') : 'Run Simulation',
      tone: high.length || irreversible.length || antiCheat.length ? 'danger' : 'primary',
      wide: todo.length > 6,
      body: (
        <>
          {live ? (
            <div className="banner warn" style={{ margin: 0 }}>
              Live mode — these changes will be written to Windows. Previous values are snapshotted first and can be restored from History.
              {settings?.createRestorePoint && todo.length > 1 ? ' A System Restore point will be requested first.' : ''}
            </div>
          ) : (
            <div className="banner sim" style={{ margin: 0 }}>Simulation mode — nothing will be written to Windows. Results are shown as “Simulated”.</div>
          )}
          {live && !status?.isAdmin ? <div className="banner danger" style={{ margin: 0 }}>SUPRABBYS is not running as administrator. Machine-wide changes (HKLM, services, BCD, power) will fail.</div> : null}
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
                    {t.name} — {t.warning}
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
                    {t.warning ? ` — ${t.warning}` : ''}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          {laptop.length ? <div className="small">⚠ {laptop.length} tweak(s) reduce battery life and raise temperatures on this laptop.</div> : null}
          {restart.length ? <div className="small muted">{restart.length} change(s) take full effect after a restart.</div> : null}
          {todo.length <= 12 ? (
            <ul className="small muted" style={{ margin: 0 }}>
              {todo.map((t) => (
                <li key={t.id}>{t.name}</li>
              ))}
            </ul>
          ) : (
            <div className="small muted">{todo.length} tweaks selected.</div>
          )}
        </>
      ),
    });
    if (!ok) return null;
  }
  return applyTweaks(
    todo.map((t) => t.id),
    { confirmIrreversible: irreversible.length > 0 },
  );
}

export async function requestRevert(id: string) {
  const t = TWEAK_MAP.get(id);
  const { settings, revertTweak } = useStore.getState();
  if (settings?.mode === 'live') {
    const ok = await confirmDialog({
      title: `Revert “${t?.name ?? id}”?`,
      confirmLabel: 'Revert',
      body: <p>The values recorded before this tweak was applied will be restored. If no snapshot exists, Windows defaults are restored instead.</p>,
    });
    if (!ok) return;
  }
  await revertTweak(id);
}
