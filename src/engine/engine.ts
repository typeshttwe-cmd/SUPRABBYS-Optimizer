/**
 * TweakEngine — applies, verifies and reverts tweaks with write-ahead snapshots.
 *
 * Guarantees:
 *  - The previous state of every action is captured and persisted BEFORE it is changed.
 *  - A tweak is applied atomically: if action N fails, actions 0..N-1 are restored.
 *  - Already-applied tweaks are skipped (unless `force`).
 *  - Incompatible / unsupported tweaks are never applied.
 *  - Irreversible actions (AppX removal) require explicit confirmation.
 *  - Results produced by a simulated executor are always flagged `simulated`.
 */
import { actionMatches, applyAction, isReversible, readAction, restoreAction, restoreDefault, targetText, describeAction, type ReadResult } from './actions';
import { checkCompatibility, UNKNOWN_PROFILE, type SystemProfile } from './compat';
import { findConflicts, type Conflict } from './conflicts';
import type { SystemExecutor } from './executor';
import type { HistoryStore } from './history';
import type { ActionSnapshot, ApplyResult, HistoryRecord, LogEntry, LogLevel, RevertResult, TweakDefinition, TweakState, TweakStatus } from './types';

export interface ApplyOptions {
  batchId?: string;
  force?: boolean;
  /** Required for tweaks containing irreversible actions. */
  confirmIrreversible?: boolean;
}

let idCounter = 0;
export const newId = (prefix: string) => `${prefix}-${Date.now().toString(36)}-${(idCounter++).toString(36)}${Math.random().toString(36).slice(2, 6)}`;

async function mapLimit<T, R>(items: T[], limit: number, fn: (t: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]!);
    }
  });
  await Promise.all(workers);
  return out;
}

export class TweakEngine {
  private readonly byId: Map<string, TweakDefinition>;
  private records: HistoryRecord[] | null = null;
  private readonly logs: LogEntry[] = [];
  private readonly listeners = new Set<(e: LogEntry) => void>();
  /** Serializes history writes and mutating operations. */
  private queue: Promise<unknown> = Promise.resolve();

  constructor(
    private exec: SystemExecutor,
    readonly tweaks: TweakDefinition[],
    private readonly history: HistoryStore,
    private profile: SystemProfile = UNKNOWN_PROFILE,
  ) {
    this.byId = new Map(tweaks.map((t) => [t.id, t]));
    if (this.byId.size !== tweaks.length) throw new Error('Duplicate tweak ids in database');
  }

  get executor() {
    return this.exec;
  }
  setExecutor(exec: SystemExecutor) {
    this.exec = exec;
    this.log('info', `Executor switched to ${exec.name}${exec.simulated ? ' (simulation — no system changes)' : ''}`);
  }
  setProfile(p: SystemProfile) {
    this.profile = p;
  }
  getProfile() {
    return this.profile;
  }

  get(id: string): TweakDefinition {
    const t = this.byId.get(id) ?? this.adhoc.get(id);
    if (!t) throw new Error(`Unknown tweak: ${id}`);
    return t;
  }

  private readonly adhoc = new Map<string, TweakDefinition>();

  /**
   * Apply a change built at runtime (manager pages). The definition is stored in
   * the history record so it stays revertible across restarts.
   */
  async applyAdHoc(def: TweakDefinition, opts: ApplyOptions = {}): Promise<ApplyResult> {
    if (this.byId.has(def.id)) throw new Error(`Ad-hoc id collides with database tweak: ${def.id}`);
    this.adhoc.set(def.id, def);
    return this.apply(def.id, opts);
  }

  // ─────────── logging ───────────
  onLog(fn: (e: LogEntry) => void) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }
  getLogs() {
    return [...this.logs];
  }
  private log(level: LogLevel, message: string, tweakId?: string, sink?: LogEntry[]) {
    const e: LogEntry = { at: new Date().toISOString(), level, message, tweakId };
    this.logs.push(e);
    if (this.logs.length > 5000) this.logs.splice(0, this.logs.length - 5000);
    sink?.push(e);
    for (const l of this.listeners) l(e);
  }

  // ─────────── history ───────────
  async getHistory(): Promise<HistoryRecord[]> {
    if (!this.records) {
      this.records = await this.history.load();
      for (const r of this.records) if (r.adhoc && !this.byId.has(r.adhoc.id)) this.adhoc.set(r.adhoc.id, r.adhoc);
    }
    return this.records;
  }
  private async persist() {
    await this.history.save(this.records ?? []);
  }
  private serialize<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.queue.then(fn, fn);
    this.queue = run.catch(() => undefined);
    return run;
  }

  // ─────────── detection ───────────
  async detect(id: string): Promise<TweakState> {
    const t = this.get(id);
    const compat = checkCompatibility(t.compatibility, this.profile);
    const reads = await Promise.all(
      t.actions.map((a) => readAction(this.exec, a).catch((e: Error): ReadResult => ({ supported: false, value: null, display: `Error: ${e.message}` }))),
    );
    const actions = t.actions.map((a, index) => {
      let r = reads[index]!;
      // Without elevation many probes (DISM, Get-MmAgent, Get-MpPreference, bcdedit…) fail with
      // access denied. Never report that as "unsupported hardware" — it is simply unknown.
      if (compat.compatible && !this.profile.isAdmin && !r.supported && (a.kind === 'powershell' || a.kind === 'bcd') && this.profile.os !== 'unknown') {
        r = { ...r, display: 'Error: requires administrator rights to check — restart SUPRABBYS as administrator' };
      }
      return {
        index,
        description: describeAction(a),
        current: r.display,
        target: targetText(a),
        matches: actionMatches(a, r),
        supported: r.supported,
        error: r.display.startsWith('Error:') ? r.display : undefined,
      };
    });
    return {
      id,
      status: this.statusFrom(actions, compat.compatible),
      actions,
      compatible: compat.compatible,
      compatibilityReason: compat.reason ?? compat.caution,
      checkedAt: new Date().toISOString(),
    };
  }

  private statusFrom(actions: Array<{ matches: boolean; supported: boolean; error?: string }>, compatible: boolean): TweakStatus {
    const supported = actions.filter((a) => a.supported);
    if (supported.length === 0) return actions.some((a) => a.error) ? 'Unknown' : 'Unsupported';
    if (!compatible) return 'Unsupported';
    const matched = supported.filter((a) => a.matches).length;
    if (matched === supported.length) return 'Applied';
    if (matched === 0) return 'Not Applied';
    return 'Partial';
  }

  async detectAll(ids: string[] = this.tweaks.map((t) => t.id), concurrency = 6): Promise<TweakState[]> {
    return mapLimit(ids, concurrency, (id) => this.detect(id));
  }

  // ─────────── apply ───────────
  apply(id: string, opts: ApplyOptions = {}): Promise<ApplyResult> {
    return this.serialize(() => this.applyInner(id, opts));
  }

  private async applyInner(id: string, opts: ApplyOptions): Promise<ApplyResult> {
    const t = this.get(id);
    const log: LogEntry[] = [];
    const simulated = this.exec.simulated;
    const result = (r: Omit<ApplyResult, 'id' | 'simulated' | 'log'>): ApplyResult => ({ id, simulated, log, ...r });

    const compat = checkCompatibility(t.compatibility, this.profile);
    if (!compat.compatible) {
      this.log('warn', `Skipped (incompatible): ${compat.reason}`, id, log);
      return result({ ok: false, status: 'Unsupported', skipped: 'incompatible', error: compat.reason, verified: false });
    }

    if (t.actions.some((a) => !isReversible(a)) && !opts.confirmIrreversible) {
      this.log('warn', 'Skipped: contains an irreversible action and was not explicitly confirmed', id, log);
      return result({ ok: false, status: 'Not Applied', skipped: 'requires-confirmation', error: 'Irreversible change requires confirmation', verified: false });
    }

    // 1. Read current state of every action.
    let reads: ReadResult[];
    try {
      reads = await Promise.all(t.actions.map((a) => readAction(this.exec, a)));
    } catch (e) {
      const msg = `Could not read current state: ${(e as Error).message}`;
      this.log('error', msg, id, log);
      return result({ ok: false, status: 'Failed', error: msg, verified: false });
    }

    const supportedIdx = t.actions.map((_, i) => i).filter((i) => reads[i]!.supported);
    if (supportedIdx.length === 0) {
      this.log('warn', 'Skipped: no action is supported on this system', id, log);
      return result({ ok: false, status: 'Unsupported', skipped: 'unsupported', verified: false });
    }
    const toChange = supportedIdx.filter((i) => !actionMatches(t.actions[i]!, reads[i]!));
    if (toChange.length === 0 && !opts.force) {
      this.log('info', 'Already applied — nothing to do', id, log);
      return result({ ok: true, status: 'Applied', skipped: 'already-applied', verified: true });
    }
    const indices = opts.force ? supportedIdx : toChange;

    // 2. Write-ahead snapshot.
    const snapshots: ActionSnapshot[] = indices.map((i) => ({ index: i, previous: reads[i]!.value, captured: true }));
    const record: HistoryRecord = {
      recordId: newId('rec'),
      tweakId: id,
      tweakName: t.name,
      appliedAt: new Date().toISOString(),
      batchId: opts.batchId ?? newId('batch'),
      simulated,
      snapshots,
      outcome: 'pending',
      adhoc: this.byId.has(id) ? undefined : t,
    };
    const records = await this.getHistory();
    records.push(record);
    await this.persist();
    this.log('info', `${simulated ? '[SIMULATION] ' : ''}Applying "${t.name}" (${indices.length} change${indices.length === 1 ? '' : 's'})`, id, log);

    // 3. Apply sequentially; on failure roll back what was done.
    const done: number[] = [];
    for (const i of indices) {
      const a = t.actions[i]!;
      try {
        await applyAction(this.exec, a, reads[i]!);
        done.push(i);
        this.log('debug', `✓ ${describeAction(a)}`, id, log);
      } catch (e) {
        const msg = `${describeAction(a)} failed: ${(e as Error).message}`;
        this.log('error', msg, id, log);
        const rolledBack: number[] = [];
        for (const j of [...done].reverse()) {
          try {
            await restoreAction(this.exec, t.actions[j]!, reads[j]!.value);
            rolledBack.push(j);
          } catch (re) {
            this.log('error', `Rollback of action ${j} failed: ${(re as Error).message}`, id, log);
          }
        }
        if (rolledBack.length) this.log('warn', `Rolled back ${rolledBack.length} earlier change(s)`, id, log);
        record.outcome = rolledBack.length === done.length ? 'failed' : 'revert-failed';
        record.error = msg;
        await this.persist();
        return result({ ok: false, status: 'Failed', error: msg, rolledBack, verified: false });
      }
    }

    // 4. Verify by reading back.
    const state = await this.detect(id);
    const verified = indices.every((i) => state.actions[i]?.matches);
    record.outcome = 'applied';
    if (!verified) record.error = 'Verification mismatch after apply';
    await this.persist();
    if (verified) this.log('info', `${simulated ? '[SIMULATION] ' : ''}Applied and verified`, id, log);
    else this.log('warn', 'Applied, but read-back verification did not match (a policy or driver may override this value)', id, log);
    return result({ ok: verified, status: verified ? 'Applied' : 'Failed', verified, error: verified ? undefined : 'Verification failed' });
  }

  async applyMany(ids: string[], opts: Omit<ApplyOptions, 'batchId'> = {}): Promise<{ batchId: string; results: ApplyResult[]; conflicts: Conflict[] }> {
    const batchId = newId('batch');
    const conflicts = this.conflicts(ids);
    const results: ApplyResult[] = [];
    this.log('info', `Batch ${batchId}: applying ${ids.length} tweak(s)`);
    for (const id of ids) {
      try {
        results.push(await this.apply(id, { ...opts, batchId }));
      } catch (e) {
        results.push({ id, ok: false, status: 'Failed', simulated: this.exec.simulated, error: (e as Error).message, verified: false, log: [] });
      }
    }
    const ok = results.filter((r) => r.ok && !r.skipped).length;
    this.log('info', `Batch ${batchId}: ${ok} applied, ${results.filter((r) => r.skipped).length} skipped, ${results.filter((r) => !r.ok && !r.skipped).length} failed`);
    return { batchId, results, conflicts };
  }

  // ─────────── revert ───────────
  revert(id: string): Promise<RevertResult> {
    return this.serialize(() => this.revertInner(id));
  }

  private async revertInner(id: string, record?: HistoryRecord): Promise<RevertResult> {
    const records = await this.getHistory(); // also restores ad-hoc definitions after a restart
    const t = this.get(id);
    const log: LogEntry[] = [];
    const simulated = this.exec.simulated;
    const rec =
      record ??
      [...records].reverse().find((r) => r.tweakId === id && r.simulated === simulated && (r.outcome === 'applied' || r.outcome === 'revert-failed'));

    const errors: string[] = [];
    let usedDefaults = false;
    if (rec) {
      this.log('info', `${simulated ? '[SIMULATION] ' : ''}Reverting "${t.name}" from snapshot ${rec.recordId}`, id, log);
      for (const s of [...rec.snapshots].reverse()) {
        const a = t.actions[s.index];
        if (!a) continue;
        try {
          await restoreAction(this.exec, a, s.previous);
          this.log('debug', `↺ restored: ${describeAction(a)}`, id, log);
        } catch (e) {
          errors.push((e as Error).message);
          this.log('error', `Restore failed: ${(e as Error).message}`, id, log);
        }
      }
      rec.outcome = errors.length ? 'revert-failed' : 'reverted';
      rec.revertedAt = new Date().toISOString();
      if (errors.length) rec.error = errors.join('; ');
      await this.persist();
    } else {
      this.log('info', `No snapshot for "${t.name}" — restoring Windows defaults`, id, log);
      usedDefaults = true;
      for (const a of [...t.actions].reverse()) {
        try {
          const r = await readAction(this.exec, a);
          if (!r.supported) continue;
          const ok = await restoreDefault(this.exec, a);
          if (!ok) errors.push(`No known default for: ${describeAction(a)}`);
        } catch (e) {
          errors.push((e as Error).message);
        }
      }
      for (const e of errors) this.log('warn', e, id, log);
    }
    return { id, ok: errors.length === 0, simulated, usedDefaults, error: errors.length ? errors.join('; ') : undefined, log };
  }

  /** Revert every still-applied record of a batch (newest first). */
  revertBatch(batchId: string): Promise<RevertResult[]> {
    return this.serialize(async () => {
      const records = (await this.getHistory()).filter((r) => r.batchId === batchId && r.outcome === 'applied').reverse();
      const out: RevertResult[] = [];
      for (const r of records) out.push(await this.revertInner(r.tweakId, r));
      return out;
    });
  }

  /** Revert all applied records for the current executor mode (newest first). */
  revertAll(): Promise<RevertResult[]> {
    return this.serialize(async () => {
      const simulated = this.exec.simulated;
      const records = (await this.getHistory()).filter((r) => r.outcome === 'applied' && r.simulated === simulated).reverse();
      const out: RevertResult[] = [];
      for (const r of records) out.push(await this.revertInner(r.tweakId, r));
      return out;
    });
  }

  async clearSimulatedHistory() {
    const records = await this.getHistory();
    this.records = records.filter((r) => !r.simulated);
    await this.persist();
  }

  conflicts(ids: string[]): Conflict[] {
    return findConflicts(ids.map((id) => this.get(id)));
  }
}
