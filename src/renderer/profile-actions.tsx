import { create } from 'zustand';
import type { ProfileRun } from '../backend/api';
import type { RevertResult } from '../engine/types';
import { api } from './bridge';
import { confirmDialog } from './components/confirm';
import { useStore } from './store';

/** The profile that "Undo Last Profile" would take back. */
export const useLastProfile = create<{ run: ProfileRun | null }>(() => ({ run: null }));
export const refreshLastProfile = async () => useLastProfile.setState({ run: await api().getLastProfile() });

async function report(results: RevertResult[], done: string) {
  const failed = results.filter((r) => !r.ok);
  useStore.getState().toast({
    kind: failed.length ? 'error' : results.some((r) => r.simulated) ? 'sim' : 'ok',
    title: failed.length ? `${failed.length} of ${results.length} changes could not be restored` : done,
    body: failed.length ? failed.slice(0, 3).map((f) => `${f.id}: ${f.error}`).join('\n') : `${results.length} ${results.length === 1 ? 'change' : 'changes'} restored from snapshots.`,
  });
  await Promise.all([refreshLastProfile(), useStore.getState().refreshStatus()]);
  await useStore.getState().refreshStates();
}

const fail = (title: string, e: unknown) => useStore.getState().toast({ kind: 'error', title, body: (e as Error).message });

export async function undoLastProfile() {
  await refreshLastProfile();
  const { run } = useLastProfile.getState();
  if (!run) {
    useStore.getState().toast({ kind: 'info', title: 'There is no profile to undo' });
    return;
  }
  const ok = await confirmDialog({
    title: `Undo “${run.name}”?`,
    confirmLabel: 'Undo Profile',
    body: (
      <p>
        The {run.count} {run.count === 1 ? 'setting' : 'settings'} this profile changed go back to the values saved before it was applied. Settings that were already in place stay as they are.
      </p>
    ),
  });
  if (!ok) return;
  try {
    const { profile, results } = await api().undoLastProfile();
    await report(results, `“${profile.name}” undone`);
  } catch (e) {
    fail('The profile could not be undone', e);
  }
}

export async function restoreDefaults() {
  const ok = await confirmDialog({
    title: 'Restore everything SUPRABBYS changed?',
    tone: 'danger',
    confirmLabel: 'Restore Defaults',
    body: (
      <>
        <p>Every recorded change goes back to the value saved before it: profiles, single optimizations and manual edits. Per-game affinity settings are turned off.</p>
        <p>Apps you removed are not reinstalled. Settings you changed outside SUPRABBYS are not touched.</p>
      </>
    ),
  });
  if (!ok) return;
  try {
    const results = await api().restoreDefaults();
    if (results.length) await report(results, 'Original settings restored');
    else useStore.getState().toast({ kind: 'info', title: 'There are no recorded changes to restore' });
  } catch (e) {
    fail('Restore failed', e);
  }
}
