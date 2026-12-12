import type { ApplyResult } from '../engine/types';
import { confirmDialog } from './components/confirm';
import { useStore } from './store';

/** Run a manual (manager-page) change: confirm in live mode, then report the verified outcome. */
export async function guardedManual(title: string, body: string, run: () => Promise<ApplyResult>, opts: { danger?: boolean; alwaysConfirm?: boolean } = {}): Promise<ApplyResult | null> {
  const { settings, toast } = useStore.getState();
  if (settings?.mode === 'live' || opts.alwaysConfirm) {
    const ok = await confirmDialog({
      title,
      tone: opts.danger ? 'danger' : 'primary',
      confirmLabel: settings?.mode === 'live' ? 'Apply Change' : 'Simulate Change',
      body: <p>{body} The previous value is snapshotted first and can be restored from History.</p>,
    });
    if (!ok) return null;
  }
  try {
    const r = await run();
    toast({
      kind: r.ok ? (r.simulated ? 'sim' : 'ok') : 'error',
      title: r.ok ? (r.skipped === 'already-applied' ? 'Already set' : r.simulated ? 'Simulated change' : 'Change applied & verified') : 'Change failed',
      body: r.error,
    });
    return r;
  } catch (e) {
    toast({ kind: 'error', title: 'Change failed', body: (e as Error).message });
    return null;
  }
}
